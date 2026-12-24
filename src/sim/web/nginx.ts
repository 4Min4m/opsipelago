/**
 * nginx as a web server, reverse proxy and load balancer on a simulated machine. The configuration is
 * read when nginx starts or reloads (a broken file keeps the old one running on reload, and stops a
 * start); requests pick a server block by port and Host, a location by prefix, and then serve files,
 * return a fixed response, or proxy to an upstream (round-robin with weights, backups and failover).
 */
import { attachWorld, reach, worldOf } from '../machines';
import { httpRequest } from '../net';
import type { HttpResult, Request } from '../net';
import { resolveHost } from '../netsim/resolve';
import type { CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { appHandlers, appStart, reloadHooks } from '../systemd/hooks';
import { unpem, type Cert } from '../security/tls';
import { joinPath, normalize } from '../vfs/path';
import { Vfs } from '../vfs/vfs';
import { CLIENT, limit, logAccess, logError } from './nginxlimit';
import { listenPorts, loadNginxConfig, Location, MAIN_CONF, NginxConfError, NginxConfig, Server, UpstreamServer } from './nginxconf';

declare module '../state' {
  interface SimState {
    /** The configuration the running nginx loaded. */
    nginxLoaded?: NginxConfig;
    /** Round-robin position per upstream. */
    nginxRR?: Record<string, number>;
  }
}

const SERVER = 'nginx/1.24.0 (Ubuntu)';
const rootVfs = (state: SimState) => new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);

function page(code: number, reason: string): HttpResult {
  return {
    kind: 'response',
    res: { status: code, body: `<html>\r\n<head><title>${code} ${reason}</title></head>\r\n<body>\r\n<center><h1>${code} ${reason}</h1></center>\r\n<hr><center>nginx/1.24.0 (Ubuntu)</center>\r\n</body>\r\n</html>\r\n`, headers: { Server: SERVER, 'Content-Type': 'text/html' } },
  };
}

const REASONS: Record<number, string> = { 200: 'OK', 301: 'Moved Permanently', 302: 'Found', 403: 'Forbidden', 404: 'Not Found', 429: 'Too Many Requests', 500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Temporarily Unavailable', 504: 'Gateway Time-out' };

/** Where `proxy_pass` hosts and upstream servers live: a neighbour machine, or this machine itself. */
function target(state: SimState, host: string): { machine: SimState; ip: string } | null {
  if (host === 'localhost' || host === '127.0.0.1' || host === state.hostname) return { machine: state, ip: '127.0.0.1' };
  const world = worldOf(state);
  const ip = resolveHost(world ?? state, host) ?? resolveHost(state, host);
  if (!ip) return null;
  if (ip === state.machine?.ip) return { machine: state, ip };
  const machine = Object.values(world?.machines ?? {}).find((m) => m.machine?.ip === ip || m.machine?.publicIp === ip);
  return machine ? { machine, ip } : null;
}

/** Hosts in the configuration must resolve when nginx starts, as with real nginx. */
function checkHosts(state: SimState, cfg: NginxConfig): string | null {
  // Without a known network (a machine never looked up from the workstation) names cannot be checked.
  if (!worldOf(state) && !state.machine) return null;
  for (const up of Object.values(cfg.upstreams)) {
    for (const s of up.servers) if (!target(state, s.host) && !/^\d+\.\d+\.\d+\.\d+$/.test(s.host)) return `[emerg] host not found in upstream "${s.host}:${s.port}" in ${s.at}`;
  }
  for (const srv of cfg.servers) {
    for (const loc of srv.locations) {
      if (!loc.proxyPass) continue;
      const host = new URL(loc.proxyPass).hostname;
      if (!cfg.upstreams[host] && !target(state, host) && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) return `[emerg] host not found in upstream "${host}" in ${loc.proxyAt}`;
    }
  }
  return null;
}

/** Port → server name ('' = the port's default server) → certificate PEM. */
export type TlsPorts = Record<string, Record<string, string>>;

const sslError = (path: string) => `BIO_new_file() failed (SSL: error:80000002:system library::No such file or directory:calling fopen(${path}, r) error:10000080:BIO routines::no such file)`;

/** Load every `listen ... ssl` server's certificate and key, as nginx does at start (and -t). */
function loadTls(state: SimState, cfg: NginxConfig): { tls: TlsPorts } | { error: string } {
  const vfs = rootVfs(state);
  const read = (p: string) => {
    try {
      return vfs.readFile(p);
    } catch {
      return null;
    }
  };
  const tls: TlsPorts = {};
  for (const srv of cfg.servers) {
    if (!srv.ssl.length) continue;
    if (!srv.sslCertificate) return { error: `[emerg] no "ssl_certificate" is defined for the "listen ... ssl" directive in ${srv.sslAt}` };
    const certText = read(srv.sslCertificate);
    if (certText === null) return { error: `[emerg] cannot load certificate "${srv.sslCertificate}": ${sslError(srv.sslCertificate)}` };
    const [cert] = (() => {
      try {
        return unpem<Cert>('cert', certText);
      } catch {
        return [];
      }
    })();
    if (!cert) return { error: `[emerg] cannot load certificate "${srv.sslCertificate}": PEM_read_bio_X509_AUX() failed (SSL: error:0480006C:PEM routines::no start line:Expecting: TRUSTED CERTIFICATE)` };
    if (!srv.sslCertificateKey) return { error: `[emerg] no "ssl_certificate_key" is defined for certificate "${srv.sslCertificate}"` };
    const keyText = read(srv.sslCertificateKey);
    if (keyText === null) return { error: `[emerg] cannot load certificate key "${srv.sslCertificateKey}": ${sslError(srv.sslCertificateKey)}` };
    const [key] = (() => {
      try {
        return unpem<{ keyId: string }>('key', keyText);
      } catch {
        return [];
      }
    })();
    if (!key) return { error: `[emerg] cannot load certificate key "${srv.sslCertificateKey}": PEM_read_bio_PrivateKey() failed (SSL: error:1E08010C:DECODER routines::unsupported:No supported data to decode.)` };
    if (key.keyId !== cert.keyId) return { error: `[emerg] SSL_CTX_use_PrivateKey("${srv.sslCertificateKey}") failed (SSL: error:05800074:x509 certificate routines::key values mismatch)` };
    for (const port of srv.ssl) {
      const byName = (tls[String(port)] ??= {});
      for (const n of srv.names) byName[n] ??= certText;
      const isDefault = srv.defaultServer || !cfg.servers.some((o) => o !== srv && o.ssl.includes(port) && (o.defaultServer || cfg.servers.indexOf(o) < cfg.servers.indexOf(srv)));
      if (isDefault) byName[''] = certText;
    }
  }
  return { tls };
}

/** Load and check the configuration: the model, or nginx's error line. */
export function testConfig(state: SimState): { cfg: NginxConfig; tls: TlsPorts } | { error: string } {
  try {
    const cfg = loadNginxConfig(rootVfs(state));
    const hosts = checkHosts(state, cfg);
    if (hosts) return { error: hosts };
    const t = loadTls(state, cfg);
    return 'error' in t ? t : { cfg, tls: t.tls };
  } catch (e) {
    if (e instanceof NginxConfError) return { error: e.message };
    throw e;
  }
}

appStart.nginx = (state) => {
  const r = testConfig(state);
  if ('error' in r) return { error: [`nginx: ${r.error}`] };
  state.nginxLoaded = r.cfg;
  state.nginxRR = {};
  state.nginxLimits = {};
  return { ports: listenPorts(r.cfg), tlsPorts: r.tls };
};

/** `nginx -s reload` / `systemctl reload nginx`: a good file is applied, a bad one is refused and the old one keeps running. */
function reload(state: SimState): { msg: string; prio: number }[] {
  const r = testConfig(state);
  if ('error' in r) return [{ msg: `nginx: ${r.error}`, prio: 3 }];
  state.nginxLoaded = r.cfg;
  state.nginxRR = {};
  const proc = state.processes.find((p) => p.command.startsWith('/usr/sbin/nginx'));
  if (proc) {
    proc.ports = listenPorts(r.cfg);
    if (Object.keys(r.tls).length) proc.tlsPorts = r.tls;
    else delete proc.tlsPorts;
  }
  return [{ msg: 'signal process started', prio: 6 }];
}

reloadHooks.push((state, _unit, exe) => (/\/nginx$/.test(exe) ? reload(state) : undefined));

function pickServer(cfg: NginxConfig, port: number, host: string): Server | undefined {
  const onPort = cfg.servers.filter((s) => s.listen.includes(port));
  const name = host.split(':')[0];
  return onPort.find((s) => s.names.includes(name)) ?? onPort.find((s) => s.defaultServer) ?? onPort[0];
}

function pickLocation(srv: Server, path: string): Location | undefined {
  const exact = srv.locations.find((l) => l.match === 'exact' && l.path === path);
  if (exact) return exact;
  return srv.locations.filter((l) => l.match === 'prefix' && path.startsWith(l.path)).sort((a, b) => b.path.length - a.path.length)[0];
}

function serveFiles(state: SimState, root: string, index: string[], path: string, headers: Record<string, string>): HttpResult {
  const vfs = rootVfs(state);
  const clean = normalize(joinPath(root, path.split('?')[0]));
  const candidates = vfs.isDir(clean) ? index.map((i) => joinPath(clean, i)) : [clean];
  for (const c of candidates) {
    try {
      return { kind: 'response', res: { status: 200, body: vfs.readFile(c), headers: { Server: SERVER, 'Content-Type': c.endsWith('.html') ? 'text/html' : 'text/plain', ...headers } } };
    } catch {
      /* next */
    }
  }
  return page(404, 'Not Found');
}

/** Upstream servers in the order to try: weighted round-robin among the primaries, then the backups. */
function order(state: SimState, name: string, servers: UpstreamServer[]): UpstreamServer[] {
  const live = servers.filter((s) => !s.down);
  const primaries = live.filter((s) => !s.backup).flatMap((s) => Array.from({ length: s.weight }, () => s));
  const rr = (state.nginxRR ??= {});
  const start = primaries.length ? (rr[name] ?? 0) % primaries.length : 0;
  rr[name] = start + 1;
  const rotated = [...primaries.slice(start), ...primaries.slice(0, start)];
  const unique = rotated.filter((s, i) => rotated.indexOf(s) === i);
  return [...unique, ...live.filter((s) => s.backup)];
}

/** The client's headers with those of proxy_set_header in place; an empty value removes one. */
function sentHeaders(srv: Server, loc: Location, req: Request, proxyHost: string): Record<string, string> | undefined {
  const set = loc.sendHeaders ?? srv.sendHeaders;
  if (!set) return req.headers;
  const own = req.headers ?? {};
  const host = own.host ?? req.host;
  const forwarded = own['x-forwarded-for'];
  const value = (name: string): string => {
    if (name.startsWith('http_')) return name === 'http_host' ? host : (own[name.slice(5).replace(/_/g, '-')] ?? '');
    const known: Record<string, string> = { host: host.split(':')[0], scheme: req.key.split(':')[0], request_uri: req.path, uri: req.path.split('?')[0], remote_addr: CLIENT, server_name: srv.names[0] ?? '', server_port: String(req.port), proxy_host: proxyHost, proxy_add_x_forwarded_for: forwarded ? `${forwarded}, ${CLIENT}` : CLIENT };
    return known[name] ?? '';
  };
  const out = { ...own };
  for (const [k, v] of Object.entries(set)) {
    const text = v.replace(/\$\{?(\w+)\}?/g, (_, name: string) => value(name));
    if (text) out[k] = text;
    else delete out[k];
  }
  return out;
}

function proxy(state: SimState, srv: Server, loc: Location, req: Request): HttpResult {
  const url = new URL(loc.proxyPass as string);
  const cfg = state.nginxLoaded as NginxConfig;
  const up = cfg.upstreams[url.hostname];
  const servers = up ? order(state, up.name, up.servers) : [{ host: url.hostname, port: Number(url.port) || 80, weight: 1, backup: false, down: false, at: '' }];
  // proxy_pass with a URI replaces the matched location prefix; without one the path is passed as is.
  const uri = url.pathname !== '/' || (loc.proxyPass as string).replace(/^https?:\/\/[^/]+/, '') === '/' ? url.pathname : '';
  const path = uri ? normalize(uri + req.path.slice(loc.path.length)) || '/' : req.path;
  const world = worldOf(state);
  let timedOut = false;
  for (const s of servers) {
    const t = target(state, s.host);
    if (!t) continue;
    const r = t.machine === state ? 'ok' : reach(world ?? state, t.machine, t.ip, s.port, state.machine?.ip);
    if (r === 'timeout') timedOut = true;
    if (r !== 'ok') continue;
    const to: Request = { ...req, headers: sentHeaders(srv, loc, req, url.host), path, port: s.port, host: s.host, key: `http://${s.host}:${s.port}${path}` };
    const listening = t.machine.processes.some((p) => p.ports?.includes(s.port));
    // A port on this machine that no local process holds may be a container's published port, a kind node port, …
    const answer = listening ? answerer?.(t.machine, s.port, path, to) : t.machine === state ? httpRequest(state, { ...to, host: 'localhost' }, { silent: req.silent }) : undefined;
    if (!answer || answer.kind === 'error') continue;
    // nginx shows its own Server header and passes the rest of the upstream's response through.
    return { kind: 'response', res: { ...answer.res, headers: { ...(answer.res.headers ?? {}), Server: SERVER, ...loc.headers } } };
  }
  return timedOut && servers.length === 1 ? page(504, 'Gateway Time-out') : page(502, 'Bad Gateway');
}

/**
 * Answers nginx gives while certbot's nginx authenticator has a challenge in place (it adds a location for
 * the token and reloads, then takes it out again): the key authorization, or undefined.
 */
export const nginxChallenges: ((state: SimState, host: string, path: string) => string | undefined)[] = [];

/** Set by the machines module: how a machine answers HTTP on a port (avoids an import cycle with systemd). */
let answerer: ((m: SimState, port: number, path: string, req: Request) => HttpResult | undefined) | undefined;
export function setNginxAnswerer(f: typeof answerer): void {
  answerer = f;
}

function substitute(text: string, req: Request): string {
  return text.replace(/\$host/g, (req.headers?.host ?? req.host).split(':')[0]).replace(/\$request_uri/g, req.path).replace(/\$scheme/g, req.key.split(':')[0]);
}

appHandlers.nginx = (state, req) => {
  const world = worldOf(state);
  if (world) attachWorld(world);
  const cfg = state.nginxLoaded;
  if (!cfg) return page(500, 'Internal Server Error');
  const r = answer(state, cfg, req);
  const log = pickServer(cfg, req.port, req.headers?.host ?? req.host)?.accessLog;
  if (r.kind === 'response') logAccess(state, log === undefined ? (cfg.accessLog ?? null) : log, req, ...((req.giveUpMs !== undefined && (r.res.firstMs ?? r.res.latencyMs ?? 0) > req.giveUpMs ? [499, 0] : [r.res.status, new TextEncoder().encode(r.res.body).length]) as [number, number]));
  return r;
};

/** Limits come before the content (nginx's preaccess phase), so a refused request never reaches the upstream. */
function limited(state: SimState, cfg: NginxConfig, srv: Server, loc: Location | undefined, req: Request): HttpResult | number {
  const rules = loc?.limits ?? srv.limits ?? cfg.limits;
  if (!rules) return 0;
  const r = limit(state, cfg.limitZones ?? [], rules, req);
  if ('delayMs' in r) return r.delayMs;
  logError(state, cfg.errorLog ?? null, req, srv.names[0] ?? '', r.refused);
  const status = loc?.limitStatus ?? srv.limitStatus ?? cfg.limitStatus ?? 503;
  const at = (loc?.errorPages ?? srv.errorPages)?.[status];
  const named = at ? srv.locations.find((l) => l.match === 'named' && l.path === at) : undefined;
  const plain = page(status, REASONS[status] ?? '');
  if (!named) return plain.kind === 'response' ? { kind: 'response', res: { ...plain.res, headers: { ...plain.res.headers, ...(loc?.always ?? {}) } } } : plain;
  if (named.ret?.text === undefined) return plain;
  return { kind: 'response', res: { status, body: substitute(named.ret.text, req), headers: { Server: SERVER, 'Content-Type': named.defaultType ?? 'text/plain', ...(named.always ?? {}) } } };
}

function answer(state: SimState, cfg: NginxConfig, req: Request): HttpResult {
  const srv = pickServer(cfg, req.port, req.headers?.host ?? req.host);
  if (!srv) return { kind: 'error', code: 52, message: 'Empty reply from server' };
  const host = (req.headers?.host ?? req.host).split(':')[0];
  for (const c of nginxChallenges) {
    const body = c(state, host, req.path);
    if (body !== undefined) return { kind: 'response', res: { status: 200, body, headers: { Server: SERVER, 'Content-Type': 'text/plain' } } };
  }
  const loc = pickLocation(srv, req.path);
  const hostIf = srv.hostIfs?.find((h) => h.host === host)?.ret;
  const ret = hostIf ?? loc?.ret ?? (loc ? undefined : srv.ret);
  if (ret) {
    if (ret.code >= 301 && ret.code <= 308 && ret.text) {
      return { kind: 'response', res: { status: ret.code, body: page(ret.code, REASONS[ret.code] ?? '').kind === 'response' ? (page(ret.code, REASONS[ret.code] ?? 'Redirect') as { res: { body: string } }).res.body : '', headers: { Server: SERVER, Location: substitute(ret.text, req), 'Content-Type': 'text/html' } } };
    }
    if (ret.text !== undefined) return { kind: 'response', res: { status: ret.code, body: substitute(ret.text, req), headers: { Server: SERVER, 'Content-Type': 'text/plain' } } };
    return page(ret.code, REASONS[ret.code] ?? '');
  }
  const wait = limited(state, cfg, srv, loc, req);
  if (typeof wait !== 'number') return wait;
  if (loc?.proxyPass) {
    const r = proxy(state, srv, loc, req);
    return wait && r.kind === 'response' ? { kind: 'response', res: { ...r.res, latencyMs: (r.res.latencyMs ?? 0) + wait, ...(r.res.firstMs !== undefined ? { firstMs: r.res.firstMs + wait } : {}) } } : r;
  }
  const root = loc?.root ?? srv.root ?? '/usr/share/nginx/html';
  return serveFiles(state, root, loc?.index ?? srv.index ?? ['index.html', 'index.htm'], req.path, { ...srv.headers, ...(loc?.headers ?? {}) });
}

/** The `nginx` binary itself: -t / -T test the configuration, -s reload signals the running server, -v prints the version. */
export const nginxCommand: CommandDef = {
  name: 'nginx',
  summary: 'nginx: -t (test the configuration), -T (test and print it), -s reload, -v',
  run(ctx) {
    const { state } = ctx;
    const installed = !!state.systemd?.binaries['/usr/sbin/nginx'];
    if (!installed) {
      ctx.err("Command 'nginx' not found, but can be installed with:\nsudo apt install nginx\n");
      return 127;
    }
    const a = ctx.args;
    if (a[0] === '-v' || a[0] === '-V') {
      ctx.note('nginx version: nginx/1.24.0 (Ubuntu)\n');
      return 0;
    }
    if (a[0] === '-t' || a[0] === '-T') {
      if (state.user !== 'root') {
        ctx.err(`nginx: [alert] could not open error log file: open() "/var/log/nginx/error.log" failed (13: Permission denied)\n`);
      }
      const r = testConfig(state);
      if ('error' in r) {
        ctx.err(`nginx: ${r.error}\nnginx: configuration file ${MAIN_CONF} test failed\n`);
        return 1;
      }
      if (state.user !== 'root') {
        ctx.err(`nginx: [emerg] open() "/run/nginx.pid" failed (13: Permission denied)\nnginx: configuration file ${MAIN_CONF} test failed\n`);
        return 1;
      }
      ctx.note(`nginx: the configuration file ${MAIN_CONF} syntax is ok\nnginx: configuration file ${MAIN_CONF} test is successful\n`);
      if (a[0] === '-T') ctx.out(`# configuration file ${MAIN_CONF}:\n${rootVfs(state).readFile(MAIN_CONF)}\n`);
      return 0;
    }
    if (a[0] === '-s' && a[1] === 'reload') {
      if (state.user !== 'root') {
        ctx.err(`nginx: [alert] kill(…, 1) failed (1: Operation not permitted)\n`);
        return 1;
      }
      if (state.systemd?.units['nginx.service']?.active !== 'active') {
        ctx.err('nginx: [error] invalid PID number "" in "/run/nginx.pid"\n');
        return 1;
      }
      const lines = reload(state);
      const err = lines.find((l) => l.prio === 3);
      if (err) {
        ctx.err(err.msg + '\n');
        return 1;
      }
      return 0;
    }
    ctx.err(`opsipelago: nginx runs as the nginx service (systemctl start nginx); here use nginx -t, nginx -T, nginx -s reload or nginx -v\n`);
    return 1;
  },
};
