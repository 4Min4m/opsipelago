import { onContext } from '../sim/kubeContext';
import { httpRequest, parseUrl } from '../sim/net';
import { isPackLoaded, PackId } from '../sim/registry';
import type { SimState } from '../sim/state';
import { diskUsage, mountFor } from '../sim/disk';
import { unitName } from '../sim/systemd/unitfile';
import { sudoDecision } from '../sim/users/sudoers';
import { createShell } from '../sim/core';
import { asUser } from '../sim/commands/linux/sudo';
import { decodeSnapshot, encodeSnapshot } from '../sim/snapshot';
import { findMachine, reach } from '../sim/machines';
import { askDnsServer, dnsLookup } from '../sim/netsim/resolve';
import type { RecordType } from '../sim/netsim/types';
import { normalize } from '../sim/vfs/path';
import type { FsNode } from '../sim/vfs/types';
import { Vfs } from '../sim/vfs/vfs';
import { ALL_CHECK_TYPES, packOfCheck } from './checkTypes';
import { hostState } from './hosts';
import type { Check, Validator } from './types';

/** How a pack describes and evaluates its own check types. */
export interface CheckHandler {
  describe(check: Check): string;
  evaluate(check: Check, state: SimState): boolean;
}

const handlers = new Map<PackId, CheckHandler>();

/** Called by a pack when it loads (see `src/game/packs/`). */
export function registerChecks(pack: PackId, handler: CheckHandler): void {
  handlers.set(pack, handler);
}

/** The handler of a check type that belongs to a pack. */
function handlerFor(check: Check): CheckHandler {
  const pack = packOfCheck(check.type);
  const handler = pack && isPackLoaded(pack) ? handlers.get(pack) : undefined;
  if (!handler) throw new Error(`check '${check.type}' needs the '${pack ?? '?'}' pack, which is not loaded`);
  return handler;
}

/** What a validator can look at: the final machine plus what the learner saw. */
export interface ValidationContext {
  state: SimState;
  /** stdout of every command line run during the mission, in order. */
  outputs: string[];
}

export interface CheckResult {
  check: Check;
  passed: boolean;
  /** Feedback for the learner, phrased as the goal ("... should ..."). */
  message: string;
}

export interface ValidationResult {
  passed: boolean;
  results: CheckResult[];
}

/** Validators see the real machine, unrestricted by the learner's permissions. */
function lookup(state: SimState, path: string): FsNode | undefined {
  try {
    return new Vfs(state.fs, { name: 'root', groups: ['root'] }).lookup(normalize(path));
  } catch {
    return undefined;
  }
}

function procMatches(command: string, match: string): boolean {
  return command.includes(match);
}

/** Default goal-style description of a check, used when the content gives no message. */
export function describe(check: Check): string {
  switch (check.type) {
    case 'fileExists':
      return `\`${check.path}\` should exist${check.kind ? ` as a ${check.kind === 'dir' ? 'directory' : 'file'}` : ''}`;
    case 'fileMissing':
      return `\`${check.path}\` should not exist`;
    case 'fileContains':
      return `\`${check.path}\` should ${check.equals !== undefined ? 'have exactly the expected content' : 'contain the expected content'}`;
    case 'fileMode':
      return `\`${check.path}\` should have mode ${check.mode}`;
    case 'fileOwner':
      return `\`${check.path}\` should be owned by ${[check.owner, check.group].filter(Boolean).join(':')}`;
    case 'cwd':
      return `your current directory should be \`${check.path}\``;
    case 'varEquals':
      return `variable \`${check.name}\` should be \`${check.value}\`${check.exported ? ' and exported' : ''}`;
    case 'processRunning':
      return `a process matching \`${check.match}\` should be running`;
    case 'processAbsent':
      return `no process matching \`${check.match}\` should be running`;
    case 'commandUsed':
      return `use \`${[check.command, ...(check.argsInclude ?? [])].join(' ')}\``;
    case 'outputContains':
      return 'the expected answer should appear in your terminal output';
    case 'anyOf':
      return check.checks.map(describe).join(', or ');
    case 'not':
      return `not: ${describe(check.check)}`;
    case 'onHost':
      return `on \`${check.host}\`: ${describe(check.check)}`;
    case 'onCluster':
      return `in context \`${check.context}\`: ${describe(check.check)}`;
    case 'httpResponds':
      return `${check.url} should respond${check.contains ? ` with \`${check.contains}\`` : ''}`;
    case 'portState':
      return `${check.proto === 'udp' ? 'udp' : 'tcp'} port ${check.port} on \`${check.host}\`${check.from ? ` (from \`${check.from}\`)` : ''} should ${check.state === 'ok' ? 'be reachable' : check.state === 'timeout' ? 'be dropped (time out)' : 'be refused'}`;
    case 'pyCheck':
      return `\`${check.expr}\` should be true`;
    case 'nginxUpstream':
      return `nginx on \`${check.host}\` should have loaded upstream \`${check.name}\` with ${check.servers.join(', ')}${check.backup?.length ? ` (backup: ${check.backup.join(', ')})` : ''} — reload it after editing`;
    case 'dnsAnswer':
      return check.none ? `\`dig @${check.server} ${check.name}\` should find no ${check.recordType ?? 'A'} record` : `\`dig @${check.server} ${check.name} ${check.recordType ?? 'A'}\` should answer${check.value ? ` \`${check.value}\`` : ''}`;
    case 'sudoCan':
      return `\`${check.user}\` should ${check.allowed === false ? 'not ' : ''}be allowed to run \`sudo ${check.runAs ? `-u ${check.runAs} ` : ''}${check.command}\``;
    case 'commandResult':
      return `\`${check.command}\` should ${check.exitCode !== undefined ? `exit with ${check.exitCode}` : 'work'}${check.stdout !== undefined ? ` and print what the task asks for` : ''}`;
    case 'serviceActive':
      return `\`${unitName(check.unit)}\` should be ${check.state ?? 'active'}`;
    case 'serviceEnabled':
      return `\`${unitName(check.unit)}\` should be ${check.enabled === false ? 'disabled' : 'enabled'} at boot`;
    case 'diskUsageBelow':
      return `the filesystem holding \`${check.mount}\` should be under ${check.percent}% full`;
    case 'inodeUsageBelow':
      return `the filesystem holding \`${check.mount}\` should use under ${check.percent}% of its inodes`;
    default:
      return handlerFor(check).describe(check);
  }
}

function evaluate(check: Check, ctx: ValidationContext): boolean {
  const { state } = ctx;
  switch (check.type) {
    case 'fileExists': {
      const node = lookup(state, check.path);
      if (!node) return false;
      return !check.kind || (check.kind === 'dir' ? node.type === 'dir' : node.type === 'file');
    }
    case 'fileMissing':
      return lookup(state, check.path) === undefined;
    case 'fileContains': {
      const node = lookup(state, check.path);
      if (!node || node.type !== 'file') return false;
      if (check.equals !== undefined && node.content !== check.equals) return false;
      if (check.text !== undefined && !node.content.includes(check.text)) return false;
      if (check.regex !== undefined && !new RegExp(check.regex).test(node.content)) return false;
      return true;
    }
    case 'fileMode': {
      const node = lookup(state, check.path);
      return !!node && node.mode === parseInt(check.mode, 8);
    }
    case 'fileOwner': {
      const node = lookup(state, check.path);
      if (!node) return false;
      return (!check.owner || node.owner === check.owner) && (!check.group || node.group === check.group);
    }
    case 'cwd':
      return state.cwd === normalize(check.path);
    case 'varEquals':
      return state.vars[check.name] === check.value && (!check.exported || state.exported.includes(check.name));
    case 'processRunning':
      return state.processes.some((p) => procMatches(p.command, check.match));
    case 'processAbsent':
      return !state.processes.some((p) => procMatches(p.command, check.match));
    case 'commandUsed':
      return state.commandLog.some(
        (e) =>
          e.argv[0] === check.command &&
          (!check.succeeded || e.exitCode === 0) &&
          (check.argsInclude ?? []).every((a) => e.argv.slice(1).includes(a)),
      );
    case 'outputContains': {
      const re = check.regex !== undefined ? new RegExp(check.regex) : null;
      return ctx.outputs.some((o) => (re ? re.test(o) : check.text !== undefined && o.includes(check.text)));
    }
    case 'anyOf':
      return check.checks.some((c) => evaluate(c, ctx));
    case 'not':
      return !evaluate(check.check, ctx);
    case 'onHost': {
      const m = hostState(state, check.host);
      return !!m && evaluate(check.check, { ...ctx, state: m });
    }
    case 'onCluster':
      return onContext(state, check.context, (found) => found && evaluate(check.check, ctx));
    case 'httpResponds': {
      const req = parseUrl(check.url);
      if (!req) return false;
      const r = httpRequest(state, req, { silent: true });
      if (r.kind !== 'response') return false;
      if (check.status !== undefined ? r.res.status !== check.status : r.res.status >= 400) return false;
      for (const [name, want] of Object.entries(check.headers ?? {})) {
        const v = Object.entries(r.res.headers ?? {}).find(([k]) => k.toLowerCase() === name.toLowerCase())?.[1];
        if (v === undefined || !String(v).includes(want)) return false;
      }
      return check.contains === undefined || r.res.body.includes(check.contains);
    }
    case 'portState': {
      const m = findMachine(state, check.host);
      if (!m?.machine) return false;
      const from = check.from ? findMachine(state, check.from)?.machine?.ip : undefined;
      if (check.from && !from) return false;
      return reach(state, m, m.machine.ip, check.port, from, check.proto ?? 'tcp') === check.state;
    }
    // Evaluated by NotebookSession against the Python namespace; there is no Python in a machine.
    case 'pyCheck':
      return false;
    case 'nginxUpstream': {
      const up = hostState(state, check.host)?.nginxLoaded?.upstreams[check.name];
      if (!up) return false;
      const names = (backup: boolean) => up.servers.filter((s) => s.backup === backup && !s.down).map((s) => s.host).sort().join(',');
      return names(false) === [...check.servers].sort().join(',') && names(true) === [...(check.backup ?? [])].sort().join(',');
    }
    case 'dnsAnswer': {
      const answer = askDnsServer(state, check.server);
      if (!answer || answer.kind !== 'ok' || !answer.authoritative(check.name.replace(/\.$/, '').toLowerCase())) return false;
      const r = dnsLookup(state, check.name, (check.recordType ?? 'A') as RecordType, answer.records);
      const values = [...(r?.chain ?? []), ...(r?.answers ?? [])].filter((x) => x.type === (check.recordType ?? 'A')).map((x) => x.value);
      if (check.none) return values.length === 0;
      return check.value === undefined ? values.length > 0 : values.includes(check.value.replace(/\.$/, ''));
    }
    case 'sudoCan': {
      if (!state.users.some((u) => u.name === check.user)) return false;
      return sudoDecision(state, check.user, check.runAs ?? 'root', check.command.split(/\s+/)).allowed === (check.allowed ?? true);
    }
    case 'commandResult': {
      const user = check.user ?? state.user;
      if (!state.users.some((u) => u.name === user)) return false;
      // A copy: the command runs for real (scripts, sudo, services) but nothing it changes is kept.
      const copy = decodeSnapshot<SimState>(encodeSnapshot(state));
      const as = user === copy.user ? copy : asUser(copy, user);
      as.cwd = copy.users.find((u) => u.name === user)!.home;
      const r = createShell(copy).spawn(as).run(check.command);
      const out = (stream: 'stdout' | 'stderr') => r.output.filter((c) => c.stream === stream && !c.note).map((c) => c.text).join('');
      if (check.exitCode !== undefined && r.exitCode !== check.exitCode) return false;
      if (check.stdout !== undefined && !new RegExp(check.stdout).test(out('stdout'))) return false;
      if (check.stderr !== undefined && !new RegExp(check.stderr).test(out('stderr'))) return false;
      return true;
    }
    case 'serviceActive': {
      const rt = state.systemd?.units[unitName(check.unit)];
      return (rt?.active ?? 'inactive') === (check.state ?? 'active');
    }
    case 'serviceEnabled': {
      const rt = state.systemd?.units[unitName(check.unit)];
      return (rt?.enabled ?? false) === (check.enabled ?? true);
    }
    case 'diskUsageBelow':
    case 'inodeUsageBelow': {
      const d = mountFor(state.disks, normalize(check.mount));
      if (!d) return false;
      const u = diskUsage(state, d);
      const pct = check.type === 'diskUsageBelow' ? (u.usedKb / (u.usedKb + u.availKb)) * 100 : (u.inodesUsed / u.inodes) * 100;
      return pct < check.percent;
    }
    default:
      return handlerFor(check).evaluate(check, state);
  }
}

export function runCheck(check: Check, ctx: ValidationContext): CheckResult {
  return { check, passed: evaluate(check, ctx), message: check.message ?? describe(check) };
}

export function validate(validator: Validator, ctx: ValidationContext): ValidationResult {
  const results = validator.checks.map((c) => runCheck(c, ctx));
  return { passed: results.every((r) => r.passed), results };
}

/** Guards that are currently broken. */
export function brokenGuards(validator: Validator, ctx: ValidationContext): CheckResult[] {
  return (validator.guards ?? []).map((c) => runCheck(c, ctx)).filter((r) => !r.passed);
}

export const CHECK_TYPES: readonly Check['type'][] = ALL_CHECK_TYPES;
