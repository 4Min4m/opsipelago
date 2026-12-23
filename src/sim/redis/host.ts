/** A Redis server on its machine: the process, its log, and the other Redis servers it can see. */
import { findMachine, reach, worldOf } from '../machines';
import { resolveHost } from '../netsim/resolve';
import { isIp } from '../netsim/resolve';
import type { Process, SimState } from '../state';
import { Systemd } from '../systemd/manager';
import { rootVfs } from './persist';
import type { RedisServer } from './types';

export const UNIT = 'redis-server.service';

/** The running redis-server process of a machine. */
export const processOf = (m: SimState): Process | undefined => m.processes.find((p) => /(^|\/)redis-server\b/.test(p.command) && !!p.ports?.length);

/** The machine's server, when it is running. */
export const running = (m: SimState): RedisServer | undefined => (m.redis && processOf(m) ? m.redis : undefined);

export const portOf = (s: RedisServer): number => Number(s.config.port);
export const masterOf = (s: RedisServer): { host: string; port: number } | null => ((m) => (m ? { host: m[1], port: Number(m[2]) } : null))(/^(\S+) (\d+)$/.exec(s.config.replicaof));

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Lines of redis's own log ("# User requested shutdown..."): its logfile, or the journal when none is set. */
export function log(m: SimState, s: Pick<RedisServer, 'config' | 'pid'>, lines: string[], role?: 'M' | 'S' | 'C', at = m.clock): void {
  if (!lines.length) return;
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, '0');
  const stamp = `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())}:${two(d.getUTCSeconds())}.${String(d.getUTCMilliseconds()).padStart(3, '0')}`;
  const out = lines.map((l) => `${s.pid}:${role ?? (s.config.replicaof ? 'S' : 'M')} ${stamp} ${l}`);
  if (!s.config.logfile) {
    if (m.systemd) for (const l of out) new Systemd(m).log('redis-server', s.pid, UNIT, l);
    return;
  }
  const v = rootVfs(m);
  const file = s.config.logfile;
  try {
    const fresh = !v.exists(file);
    v.writeFile(file, out.join('\n') + '\n', { append: true });
    if (fresh) {
      v.chown(file, 'redis', 'adm');
      v.chmod(file, 0o660);
    }
  } catch {
    /* the log's directory is gone */
  }
}

/** Every machine of the simulated network that has a Redis server, this one included. */
export function redisMachines(m: SimState): SimState[] {
  const world = worldOf(m) ?? m;
  return [world, ...Object.values(world.machines ?? {})].filter((x) => x.redis);
}

export const addressOf = (m: SimState): string => m.machine?.ip ?? m.net?.interfaces.find((i) => i.name !== 'lo')?.ip ?? '127.0.0.1';

const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1']);

export type Dialed = { ok: true; machine: SimState; server: RedisServer; remote: boolean; from: string; to: string } | { ok: false; error: string };

/** Open a TCP connection to a Redis server from a machine. */
export function dial(client: SimState, host: string, port: number): Dialed {
  const refused = { ok: false as const, error: 'Connection refused' };
  const own = addressOf(client);
  let target: SimState | undefined;
  let ip = '127.0.0.1';
  if (LOOPBACK.has(host)) target = client;
  else {
    const world = worldOf(client) ?? client;
    const found = isIp(host) ? host : host === client.hostname ? own : resolveHost(client, host) ?? resolveHost(world, host);
    if (!found) return { ok: false, error: 'Name or service not known' };
    ip = found;
    target = ip === own || ip.startsWith('127.') ? client : findMachine(world, ip);
    if (!target) return refused;
    if (target !== client) {
      const r = reach(world, target, ip, port, client.machine?.ip);
      if (r !== 'ok') return r === 'timeout' ? { ok: false, error: 'Connection timed out' } : refused;
    }
  }
  const p = processOf(target);
  if (!p?.ports!.includes(port) || !target.redis) return refused;
  const bind = p.bind?.[port] ?? ['0.0.0.0'];
  if (!bind.some((a) => a === '0.0.0.0' || a === ip)) return refused;
  const local = LOOPBACK.has(host) || ip.startsWith('127.');
  return { ok: true, machine: target, server: target.redis, remote: !local && target !== client, from: local ? '127.0.0.1' : own, to: ip };
}

/** The replicas attached to a server right now. */
export function replicasOf(m: SimState): { machine: SimState; server: RedisServer; ip: string; port: number }[] {
  return redisMachines(m).flatMap((x) => {
    const s = running(x);
    const master = s && s.repl.link === 'up' ? masterOf(s) : null;
    if (!s || !master || x === m) return [];
    const d = dial(x, master.host, master.port);
    return d.ok && d.machine === m ? [{ machine: x, server: s, ip: addressOf(x), port: portOf(s) }] : [];
  });
}

/** The addresses `bind` opens ("-" marks one that may be missing). */
export function bindAddresses(bind: string): string[] {
  const list = bind.split(/\s+/).map((a) => a.replace(/^-/, ''));
  if (list.some((a) => a === '*' || a === '0.0.0.0')) return ['0.0.0.0'];
  return list.filter(isIp);
}
