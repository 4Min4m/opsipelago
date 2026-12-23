/**
 * HTTP-01 validation as Let's Encrypt does it: resolve the name in public DNS (no /etc/hosts), connect to
 * port 80 of that address from the internet (firewalls and security groups apply), fetch
 * /.well-known/acme-challenge/<token>, follow a redirect to HTTPS without checking the certificate, and
 * compare the body with the key authorization. Also the CA's rate limits.
 */
import { reach, worldOf } from '../machines';
import type { HttpResult, Request } from '../net';
import { dnsLookup } from '../netsim/resolve';
import { fwAllows } from '../security/hardening';
import { inputVerdict } from '../fw/iptables';
import type { SimState } from '../state';
import { answerOnMachine } from '../systemd';
import { DAY } from './lineage';

/** Where the CA's validation requests come from (a documentation address: the simulated internet). */
export const VALIDATION_IP = '198.51.100.7';

declare module '../state' {
  interface SimState {
    /** The simulated ACME CA's memory (kept on the workstation): issued certificates and failed authorizations. */
    acme?: { issued: { names: string; at: number; staging: boolean }[]; failed: { name: string; at: number; staging: boolean }[] };
  }
}

export type Problem = { domain: string; type: 'dns' | 'connection' | 'unauthorized'; detail: string };

const world = (state: SimState) => worldOf(state) ?? state;

/** The machine the internet reaches at `ip`: the workstation (its `net.publicIp`) or a machine with that public IP. */
function hostAt(state: SimState, ip: string): SimState | undefined {
  const w = world(state);
  if (w.net?.publicIp === ip) return w;
  return Object.values(w.machines ?? {}).find((m) => m.machine?.publicIp === ip);
}

/** Can a connection from the internet reach port 80/443 of `host`? */
function connect(state: SimState, host: SimState, ip: string, port: number, standalone: boolean): 'ok' | 'timeout' | 'refused' {
  if (host.machine) {
    const r = reach(world(state), host, ip, port, VALIDATION_IP);
    return r === 'refused' && standalone ? 'ok' : r;
  }
  if (!fwAllows(host.firewall, port, VALIDATION_IP)) return 'timeout';
  const v = inputVerdict(host.iptables, port, VALIDATION_IP);
  if (v === 'DROP') return 'timeout';
  if (v === 'REJECT') return 'refused';
  if (standalone) return 'ok';
  return host.processes.some((p) => p.ports?.includes(port)) ? 'ok' : 'refused';
}

function get(host: SimState, port: number, domain: string, path: string): HttpResult | undefined {
  const scheme = port === 443 ? 'https' : 'http';
  const req: Request = { key: `${scheme}://${domain}${path}`, host: domain, port, path, method: 'GET', headers: { host: domain, 'user-agent': "Mozilla/5.0 (compatible; Let's Encrypt validation server; +https://www.letsencrypt.org)" }, insecure: true };
  return answerOnMachine(host, port, path, req, host);
}

/**
 * Validate one name. `serve`: what answers the token on port 80 — 'server' (the web server that runs there:
 * webroot and nginx authenticators) or 'standalone' (certbot's own server, so port 80 must be free).
 */
export function validate(state: SimState, domain: string, token: string, keyAuth: string, serve: 'server' | 'standalone'): Problem | null {
  const path = `/.well-known/acme-challenge/${token}`;
  const url = `http://${domain}${path}`;
  const a = dnsLookup(world(state), domain, 'A');
  const ip = a?.answers[0]?.value;
  if (!ip) {
    const nx = `DNS problem: NXDOMAIN looking up A for ${domain} - check that a DNS record exists for this domain`;
    return { domain, type: 'dns', detail: `${nx}; ${nx.replace('looking up A', 'looking up AAAA')}` };
  }
  const host = hostAt(state, ip);
  const timeout = { domain, type: 'connection' as const, detail: `${ip}: Fetching ${url}: Timeout during connect (likely firewall problem)` };
  if (!host) return timeout;
  const c = connect(state, host, ip, 80, serve === 'standalone');
  if (c === 'timeout') return timeout;
  if (c === 'refused') return { domain, type: 'connection', detail: `${ip}: Fetching ${url}: Connection refused` };
  if (serve === 'standalone') return null;
  let r = get(host, 80, domain, path);
  // The CA follows redirects to HTTP or HTTPS (on 80/443) and does not check the certificate.
  for (let hops = 0; r?.kind === 'response' && [301, 302, 303, 307, 308].includes(r.res.status) && hops < 10; hops++) {
    const loc = r.res.headers?.Location ?? r.res.headers?.location ?? '';
    const m = /^(https?):\/\/([^/:]+)(?::(\d+))?(\/.*)?$/.exec(loc);
    if (!m) break;
    const port = m[3] ? Number(m[3]) : m[1] === 'https' ? 443 : 80;
    if (port !== 80 && port !== 443) return { domain, type: 'connection', detail: `${ip}: Fetching ${loc}: Invalid port in redirect target. Only ports 80 and 443 are supported, not ${port}` };
    const c2 = connect(state, host, ip, port, false);
    if (c2 !== 'ok') return { domain, type: 'connection', detail: `${ip}: Fetching ${loc}: ${c2 === 'timeout' ? 'Timeout during connect (likely firewall problem)' : 'Connection refused'}` };
    r = get(host, port, m[2], m[4] ?? '/');
  }
  if (!r || r.kind === 'error') return { domain, type: 'connection', detail: `${ip}: Fetching ${url}: Connection reset by peer` };
  if (r.res.status !== 200) return { domain, type: 'unauthorized', detail: `${ip}: Invalid response from ${url}: ${r.res.status}` };
  const body = r.res.body.trim();
  if (body !== keyAuth) {
    const shown = body.length > 128 ? body.slice(0, 128) : body;
    return { domain, type: 'unauthorized', detail: `${ip}: Invalid response from ${url}: ${JSON.stringify(shown)}` };
  }
  return null;
}

const acmeOf = (state: SimState) => (world(state).acme ??= { issued: [], failed: [] });

/** 2026-12-23 10:15:42 UTC */
const utc = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC');

/**
 * The limits that refuse a new order: failed authorizations per name per hour (5; 200 on staging) and
 * certificates for the exact same set of names per week (5; 30 000 on staging).
 */
export function rateLimited(state: SimState, names: string[], staging: boolean): string | null {
  const now = state.clock;
  const a = acmeOf(state);
  const failLimit = staging ? 200 : 5;
  for (const n of names) {
    const recent = a.failed.filter((f) => f.name === n && f.staging === staging && now - f.at < 3_600_000);
    if (recent.length >= failLimit) {
      return `There were too many requests of a given type :: too many failed authorizations (${failLimit}) for "${n}" in the last 1h0m0s, retry after ${utc(recent[0].at + 3_600_000)}: see https://letsencrypt.org/docs/rate-limits/#authorization-failures-per-identifier-per-account`;
    }
  }
  const key = [...names].sort().join(',');
  const dupLimit = staging ? 30000 : 5;
  const dups = a.issued.filter((i) => i.names === key && i.staging === staging && now - i.at < 7 * DAY);
  if (dups.length >= dupLimit) {
    return `There were too many requests of a given type :: too many certificates (${dupLimit}) already issued for this exact set of identifiers in the last 168h0m0s, retry after ${utc(dups[0].at + 7 * DAY)}: see https://letsencrypt.org/docs/rate-limits/#new-certificates-per-exact-set-of-identifiers`;
  }
  return null;
}

export function recordFailure(state: SimState, name: string, staging: boolean): void {
  acmeOf(state).failed.push({ name, at: state.clock, staging });
}

export function recordIssued(state: SimState, names: string[], staging: boolean): void {
  acmeOf(state).issued.push({ names: [...names].sort().join(','), at: state.clock, staging });
}
