/**
 * amtool 0.27: alert query/add, silence add/query/expire/import-less, check-config, config show, config routes
 * show/test. It talks to the Alertmanager on localhost:9093 (or `--alertmanager.url`), so a stopped Alertmanager
 * answers "connection refused"; `check-config` and `config routes --config.file` read files only.
 */
import { parse as parseYaml, stringify } from 'yaml';
import type { CommandContext, CommandDef } from '../../shell/types';
import { ALERTMANAGER_BUILD, buildInfo } from '../buildinfo';
import { amProcess } from '../prometheus';
import { amDuration, fmtMatcher, parseMatcher, parseMatchers, routesFor, routesTree, summary, type AmConfig, type Matcher } from './config';
import { alertJson, listAlerts, postSilence, silenceJson } from './api';
import { advanceAm, ensureAm, expireSilence, receive, amState, runningConfig, silenceMatchers, silences, silenceState, tryConfig } from './engine';

const USAGE = `usage: amtool [<flags>] <command> [<args> ...]

View and modify the current Alertmanager state.

Commands:
  help [<command>...]
  alert query [<flags>] [<matcher-groups>...]
  alert add [<flags>] [<labels>...]
  silence add [<flags>] [<matcher-groups>...]
  silence query [<flags>] [<matcher-groups>...]
  silence expire [<silence-ids>...]
  check-config [<check-files>...]
  config show
  config routes show
  config routes test [<flags>] [<labels>...]
`;

const VALUED = new Set(['alertmanager.url', 'output', 'o', 'comment', 'c', 'author', 'a', 'duration', 'd', 'start', 'end', 'config.file', 'verify.receivers', 'annotation', 'within', 'receiver', 'r', 'generator-url']);
const SHORT: Record<string, string> = { o: 'output', c: 'comment', a: 'author', d: 'duration', q: 'quiet', r: 'receiver', s: 'silenced', i: 'inhibited', e: 'expired' };

function parseArgs(args: string[]): { flags: Record<string, string[]>; pos: string[] } {
  const flags: Record<string, string[]> = {};
  const pos: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    const m = /^--?([\w.-]+)(?:=(.*))?$/.exec(x);
    if (!m || x === '-') {
      pos.push(x);
      continue;
    }
    let name = x.startsWith('--') ? m[1] : (SHORT[m[1]] ?? m[1]);
    let value = m[2];
    if (name.startsWith('no-')) {
      name = name.slice(3);
      value = 'false';
    }
    if (value === undefined && VALUED.has(m[1])) value = args[++i] ?? '';
    (flags[SHORT[name] ?? name] ??= []).push(value ?? 'true');
  }
  return { flags, pos };
}

const time = (s: number) => new Date(s * 1000).toISOString().replace('T', ' ').replace(/\.\d+Z/, ' UTC');
function table(rows: string[][]): string {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((c, i) => (c ?? '').padEnd(w[i])).join('  ').trimEnd()).join('\n') + '\n';
}

/** amtool's matcher arguments: the first may be a bare alert name. */
function matcherArgs(pos: string[]): Matcher[] {
  return pos.flatMap((p, i) => (i === 0 && /^[\w:]+$/.test(p) ? [['alertname', '=', p] as Matcher] : parseMatchers(p)));
}

function unreachable(ctx: CommandContext, url: string, path: string): boolean {
  const m = /^https?:\/\/([^/:]+)(?::(\d+))?/.exec(url);
  const host = m?.[1] ?? '';
  const port = Number(m?.[2] ?? 80);
  const local = ['localhost', '127.0.0.1', ctx.state.hostname].includes(host);
  if (local && port === 9093 && amProcess(ctx.state)) return false;
  ctx.err(`amtool: error: Get "${url.replace(/\/$/, '')}/api/v2/${path}": dial tcp ${local ? '127.0.0.1' : host}:${port}: connect: connection refused\n`);
  return true;
}

function checkConfig(ctx: CommandContext, files: string[]): number {
  if (!files.length) {
    ctx.err('amtool: error: required argument \'check-files\' not provided, try --help\n');
    return 1;
  }
  let failed = 0;
  for (const f of files) {
    let text: string;
    try {
      text = ctx.vfs.readFile(ctx.resolve(f));
    } catch {
      ctx.out(`Checking '${f}'  FAILED: open ${f}: no such file or directory\n\n`);
      failed++;
      continue;
    }
    const c = tryConfig(text);
    if (typeof c === 'string') {
      ctx.out(`Checking '${f}'  FAILED: ${c}\n\n`);
      failed++;
    } else ctx.out(`Checking '${f}'  SUCCESS\nFound:\n${summary(c).join('\n')}\n\n`);
  }
  if (failed) {
    ctx.err(`amtool: error: failed to validate ${failed} file(s)\n`);
    return 1;
  }
  return 0;
}

/** The config as Alertmanager marshals it back (defaults filled in, secrets hidden). */
export function configYaml(text: string): string {
  const c = tryConfig(text);
  if (typeof c === 'string') return text;
  const doc = (parseYaml(text) ?? {}) as Record<string, unknown>;
  const g = (doc.global ?? {}) as Record<string, unknown>;
  doc.global = {
    resolve_timeout: '5m',
    http_config: { follow_redirects: true, enable_http2: true },
    smtp_hello: 'localhost',
    smtp_require_tls: true,
    pagerduty_url: 'https://events.pagerduty.com/v2/enqueue',
    opsgenie_api_url: 'https://api.opsgenie.com/',
    wechat_api_url: 'https://qyapi.weixin.qq.com/cgi-bin/',
    victorops_api_url: 'https://alert.victorops.com/integrations/generic/20131114/alert/',
    telegram_api_url: 'https://api.telegram.org',
    webex_api_url: 'https://webexapis.com/v1/messages',
    ...g,
    ...(g.smtp_auth_password ? { smtp_auth_password: '<secret>' } : {}),
  };
  for (const r of (doc.receivers ?? []) as Record<string, unknown>[]) for (const w of (r.webhook_configs ?? []) as Record<string, unknown>[]) if (w.url) w.url = '<secret>';
  doc.templates ??= [];
  return stringify(doc, { lineWidth: 0 });
}

export const amtool: CommandDef = {
  name: 'amtool',
  summary: 'Alertmanager CLI: alerts, silences, check-config, config routes show/test',
  run(ctx) {
    const { flags, pos } = parseArgs(ctx.args);
    if (flags.version) {
      ctx.out(buildInfo('amtool', ALERTMANAGER_BUILD));
      return 0;
    }
    const url = flags['alertmanager.url']?.[0] ?? 'http://localhost:9093';
    const output = flags.output?.[0] ?? 'simple';
    const [cmd, sub, ...rest] = pos;
    const one = (k: string) => flags[k]?.[flags[k].length - 1];
    try {
      if (!cmd || cmd === 'help' || flags.help) {
        ctx.out(USAGE);
        return 0;
      }
      if (cmd === 'check-config') return checkConfig(ctx, pos.slice(1));

      if (cmd === 'config') {
        const file = one('config.file');
        let c: AmConfig | undefined;
        let text = '';
        if (file && sub === 'routes') {
          try {
            text = ctx.vfs.readFile(ctx.resolve(file));
          } catch {
            ctx.err(`amtool: error: failed to load config: open ${file}: no such file or directory\n`);
            return 1;
          }
          const r = tryConfig(text);
          if (typeof r === 'string') {
            ctx.err(`amtool: error: failed to load config: ${r}\n`);
            return 1;
          }
          c = r;
        } else {
          if (unreachable(ctx, url, 'status')) return 1;
          c = runningConfig(ctx.state);
          text = ensureAm(ctx.state)?.config ?? '';
        }
        if (!sub || sub === 'show') {
          ctx.out(configYaml(text));
          return 0;
        }
        if (sub === 'routes' && c) {
          const [what, ...labels] = rest;
          if (!what || what === 'show') {
            ctx.out(routesTree(c));
            return 0;
          }
          if (what === 'test') {
            const ls = Object.fromEntries(labels.map((l) => parseMatcher(l)).map(([k, , v]) => [k, v]));
            const got = routesFor(c, ls).map((r) => r.receiver);
            ctx.out(got.join(',') + '\n');
            const want = one('verify.receivers');
            if (want !== undefined && want !== got.join(',')) {
              ctx.out('WARNING: Expected receivers did not match resolved receivers.\n');
              return 1;
            }
            return 0;
          }
        }
        ctx.err(USAGE);
        return 1;
      }

      if (cmd === 'alert') {
        const action = sub && !sub.includes('=') && ['query', 'add'].includes(sub) ? sub : 'query';
        const args = action === sub ? rest : pos.slice(1);
        if (unreachable(ctx, url, 'alerts')) return 1;
        if (action === 'add') {
          const ms = matcherArgs(args);
          if (!ms.length) throw new Error('no labels specified');
          const labels = Object.fromEntries(ms.map(([k, , v]) => [k, v]));
          const annotations = Object.fromEntries((flags.annotation ?? []).map((a) => parseMatcher(a)).map(([k, , v]) => [k, v]));
          const a = amState(ctx.state)!;
          advanceAm(ctx.state);
          const c = runningConfig(ctx.state);
          const t = Math.floor(ctx.state.clock / 1000);
          const end = one('end') ? Math.floor(Date.parse(one('end')!) / 1000) : undefined;
          receive(a, c, labels, annotations, t, { expiresAt: end ?? t + (c?.global.resolveTimeout ?? 300), generatorURL: one('generator-url') ?? '' });
          return 0;
        }
        const ms = matcherArgs(args);
        const q = new URL('http://x/api/v2/alerts');
        for (const m of ms) q.searchParams.append('filter', fmtMatcher(m));
        const anyState = flags.active || flags.silenced || flags.inhibited;
        q.searchParams.set('active', String(!anyState || flags.active?.[0] === 'true'));
        q.searchParams.set('silenced', String(flags.silenced?.[0] === 'true'));
        q.searchParams.set('inhibited', String(flags.inhibited?.[0] === 'true'));
        if (one('receiver')) q.searchParams.set('receiver', one('receiver')!);
        const list = listAlerts(ctx.state, q);
        if (output === 'json') {
          ctx.out(JSON.stringify(list.map(alertJson)) + '\n');
          return 0;
        }
        if (output === 'extended') {
          ctx.out(table([['Labels', 'Annotations', 'Starts At', 'Ends At', 'Generator URL', 'State'], ...list.map((a) => [Object.entries(a.labels).map(([k, v]) => `${k}="${v}"`).join(' '), Object.entries(a.annotations).map(([k, v]) => `${k}="${v}"`).join(' '), time(a.startsAt), time(a.endsAt ?? a.seenAt + 240), a.generatorURL, a.state])]));
          return 0;
        }
        ctx.out(table([['Alertname', 'Starts At', 'Summary', 'State'], ...list.map((a) => [a.labels.alertname ?? '', time(a.startsAt), a.annotations.summary ?? '', a.state])]));
        return 0;
      }

      if (cmd === 'silence') {
        const action = sub && ['add', 'query', 'expire', 'update', 'import'].includes(sub) ? sub : 'query';
        const args = action === sub ? rest : pos.slice(1);
        if (unreachable(ctx, url, 'silences')) return 1;
        advanceAm(ctx.state);
        if (action === 'add') {
          const ms = matcherArgs(args);
          if (!ms.length) throw new Error('no matchers specified');
          const comment = one('comment');
          if (!comment) {
            ctx.err('amtool: error: comment required by config\n');
            return 1;
          }
          const start = one('start') ? Date.parse(one('start')!) : ctx.state.clock;
          const end = one('end') ? Date.parse(one('end')!) : start + amDuration(one('duration') ?? '1h') * 1000;
          const r = postSilence(ctx.state, {
            matchers: ms.map(([name, op, value]) => ({ name, value, isRegex: op.includes('~'), isEqual: !op.startsWith('!') })),
            startsAt: new Date(start).toISOString(),
            endsAt: new Date(end).toISOString(),
            createdBy: one('author') ?? ctx.state.user,
            comment,
          });
          if ('error' in r) {
            ctx.err(`amtool: error: [POST /silences][${r.status}] postSilences${r.status === 400 ? 'BadRequest' : 'UnprocessableEntity'}  ${JSON.stringify(r.error)}\n`);
            return 1;
          }
          ctx.out(r.id + '\n');
          return 0;
        }
        if (action === 'expire') {
          if (!args.length) throw new Error('no silence IDs specified');
          for (const id of args) {
            const r = expireSilence(ctx.state, id);
            if (r === 'not found') {
              ctx.err(`amtool: error: [DELETE /silence/{silenceID}][404] deleteSilenceNotFound \n`);
              return 1;
            }
            if (r === 'expired') {
              ctx.err(`amtool: error: [DELETE /silence/{silenceID}][500] deleteSilenceInternalServerError  "silence ${id} already expired"\n`);
              return 1;
            }
          }
          return 0;
        }
        if (action === 'update' || action === 'import') {
          ctx.err(`opsipelago: amtool silence ${action} is not simulated (expire the silence and add a new one)\n`);
          return 1;
        }
        const ms = matcherArgs(args);
        const expired = flags.expired?.[0] === 'true';
        const list = silences(ctx.state).filter((s) => (expired ? silenceState(s, ctx.state.clock) === 'expired' : silenceState(s, ctx.state.clock) !== 'expired') && ms.every(([n, op, v]) => silenceMatchers(s).some((m) => m[0] === n && (op === '=' ? m[2] === v : new RegExp(`^(?:${v})$`).test(m[2])))));
        if (flags.quiet) {
          ctx.out(list.map((s) => s.id + '\n').join(''));
          return 0;
        }
        if (output === 'json') {
          ctx.out(JSON.stringify(list.map((s) => silenceJson(ctx.state, s))) + '\n');
          return 0;
        }
        ctx.out(table([['ID', 'Matchers', 'Ends At', 'Created By', 'Comment'], ...list.map((s) => [s.id, silenceMatchers(s).map(fmtMatcher).join(' '), time(Math.floor(s.endsAt / 1000)), s.createdBy, s.comment])]));
        return 0;
      }
    } catch (e) {
      ctx.err(`amtool: error: ${(e as Error).message}\n`);
      return 1;
    }
    ctx.err(`amtool: error: expected command but got "${cmd}"\n`);
    return 1;
  },
};
