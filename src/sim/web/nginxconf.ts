/**
 * nginx configuration: a tokenizer and parser for the directive/block syntax (with `include`), and the
 * model the simulator serves from — server blocks, locations, upstreams. Errors are worded like nginx's
 * `[emerg]` messages, with the file and line.
 */
import { expandGlob } from '../shell/glob';
import type { Vfs } from '../vfs/vfs';
import { LIMIT_KEY, type LimitRule, type LimitZone } from './nginxlimit';

export const MAIN_CONF = '/etc/nginx/nginx.conf';

export interface UpstreamServer {
  host: string;
  port: number;
  weight: number;
  backup: boolean;
  down: boolean;
  /** `file:line`, for error messages. */
  at: string;
}

export interface Upstream {
  name: string;
  servers: UpstreamServer[];
  /** `least_conn` / `ip_hash` are accepted; the simulator balances round-robin either way. */
  method: 'round-robin' | 'least_conn' | 'ip_hash';
}

export interface Location {
  /** `=` exact, `^~` / plain prefix, `@name` (regex locations are not simulated). */
  match: 'exact' | 'prefix' | 'named';
  path: string;
  proxyPass?: string;
  /** `file:line` of proxy_pass. */
  proxyAt?: string;
  ret?: { code: number; text?: string };
  root?: string;
  index?: string[];
  headers: Record<string, string>;
  /** proxy_set_header; a location with one of its own takes none from the server block. */
  sendHeaders?: Record<string, string>;
  /** Headers added with `always`: on error answers too. */
  always?: Record<string, string>;
  defaultType?: string;
  limits?: LimitRule[];
  limitStatus?: number;
  errorPages?: Record<number, string>;
}

export interface Server {
  listen: number[];
  defaultServer: boolean;
  names: string[];
  root?: string;
  index?: string[];
  ret?: { code: number; text?: string };
  locations: Location[];
  headers: Record<string, string>;
  sendHeaders?: Record<string, string>;
  /** `file:line` of each `listen ... default_server`, for the duplicate check. */
  defaultAt?: string;
  /** Ports listened with `ssl`, and where (`file:line`), for nginx's TLS errors. */
  ssl: number[];
  sslAt?: string;
  sslCertificate?: string;
  sslCertificateKey?: string;
  /** `if ($host = name) { return ...; }` blocks (what certbot's redirect writes), checked before locations. */
  limits?: LimitRule[];
  limitStatus?: number;
  /** Status → the named location that answers instead (`error_page 429 @slow;`). */
  errorPages?: Record<number, string>;
  accessLog?: string | null;
  hostIfs?: { host: string; ret: { code: number; text?: string } }[];
}

/** Variables proxy_set_header may use here. */
const SEND_VARS = /^(host|scheme|request_uri|uri|remote_addr|server_name|server_port|proxy_host|proxy_add_x_forwarded_for|connection_upgrade|http_[a-z0-9_]+)$/;

export interface NginxConfig {
  servers: Server[];
  upstreams: Record<string, Upstream>;
  limitZones?: LimitZone[];
  /** The http block's own `limit_req`, for servers without one. */
  limits?: LimitRule[];
  limitStatus?: number;
  /** null = off. */
  accessLog?: string | null;
  errorLog?: string | null;
}

interface Directive {
  name: string;
  args: string[];
  file: string;
  line: number;
  block?: Directive[];
}

export class NginxConfError extends Error {}

const emerg = (msg: string, file: string, line: number) => new NginxConfError(`[emerg] ${msg} in ${file}:${line}`);

/** Split a file into directives and blocks. */
function parseFile(text: string, file: string, vfs: Vfs, depth: number): Directive[] {
  let i = 0;
  let line = 1;
  const word = (): { text: string; quoted: boolean } | null => {
    while (i < text.length) {
      const c = text[i];
      if (c === '\n') line++;
      if (c === '#') {
        while (i < text.length && text[i] !== '\n') i++;
      } else if (/\s/.test(c)) i++;
      else break;
    }
    if (i >= text.length) return null;
    const c = text[i];
    if (c === '{' || c === '}' || c === ';') {
      i++;
      return { text: c, quoted: false };
    }
    if (c === '"' || c === "'") {
      // nginx understands \" \' \\ \n \r \t inside quotes.
      let t = '';
      let k = i + 1;
      for (; k < text.length && text[k] !== c; k++) {
        if (text[k] === '\\' && k + 1 < text.length) {
          const n = text[++k];
          t += n === 'n' ? '\n' : n === 'r' ? '\r' : n === 't' ? '\t' : n;
        } else {
          if (text[k] === '\n') line++;
          t += text[k];
        }
      }
      if (k >= text.length) throw emerg('unexpected end of file, expecting ";" or "}"', file, line);
      i = k + 1;
      return { text: t, quoted: true };
    }
    let t = '';
    while (i < text.length && !/[\s;{}]/.test(text[i])) t += text[i++];
    return { text: t, quoted: false };
  };

  const block = (inside: boolean): Directive[] => {
    const out: Directive[] = [];
    for (;;) {
      const first = word();
      if (!first) {
        if (inside) throw emerg('unexpected end of file, expecting "}"', file, line);
        return out;
      }
      if (first.text === '}' && !first.quoted) {
        if (!inside) throw emerg('unexpected "}"', file, line);
        return out;
      }
      if ((first.text === ';' || first.text === '{') && !first.quoted) throw emerg(`unexpected "${first.text}"`, file, line);
      const d: Directive = { name: first.text, args: [], file, line };
      for (;;) {
        const w = word();
        if (!w) throw emerg('unexpected end of file, expecting ";" or "}"', file, line);
        if (!w.quoted && w.text === ';') break;
        if (!w.quoted && w.text === '{') {
          d.block = block(true);
          break;
        }
        if (!w.quoted && w.text === '}') throw emerg(`directive "${d.name}" is not terminated by ";"`, file, d.line);
        d.args.push(w.text);
      }
      if (d.name === 'include' && !d.block) {
        out.push(...include(d, vfs, depth));
        continue;
      }
      out.push(d);
    }
  };
  return block(false);
}

function include(d: Directive, vfs: Vfs, depth: number): Directive[] {
  if (d.args.length !== 1) throw emerg('invalid number of arguments in "include" directive', d.file, d.line);
  if (depth > 8) throw emerg('include nesting is too deep', d.file, d.line);
  const pattern = d.args[0];
  const files = /[*?[]/.test(pattern)
    ? expandGlob({ text: pattern, active: Array.from(pattern, () => true) }, '/etc/nginx', { readdir: (p) => (vfs.exists(p) && vfs.isDir(p) ? vfs.readdir(p) : null), exists: (p) => vfs.exists(p) })
    : [pattern.startsWith('/') ? pattern : `/etc/nginx/${pattern}`];
  const out: Directive[] = [];
  for (const f of files) {
    if (!vfs.exists(f)) {
      if (/[*?[]/.test(pattern)) continue;
      throw emerg(`open() "${f}" failed (2: No such file or directory)`, d.file, d.line);
    }
    if (vfs.isDir(f)) continue;
    out.push(...parseFile(vfs.readFile(f), f, vfs, depth + 1));
  }
  return out;
}

/** Directives that are accepted (and mostly ignored) in each context. */
const KNOWN = new Set([
  'user', 'worker_processes', 'pid', 'events', 'worker_connections', 'http', 'sendfile', 'tcp_nopush', 'types_hash_max_size',
  'access_log', 'error_log', 'default_type', 'types', 'gzip', 'keepalive_timeout', 'server', 'upstream', 'listen', 'server_name',
  'root', 'index', 'location', 'try_files', 'proxy_pass', 'proxy_set_header', 'proxy_connect_timeout', 'proxy_read_timeout',
  'proxy_next_upstream', 'proxy_http_version', 'return', 'add_header', 'keepalive', 'least_conn', 'ip_hash', 'client_max_body_size',
  'ssl_certificate', 'ssl_certificate_key', 'ssl_protocols', 'include_subdomains', 'server_tokens', 'charset', 'expires',
  'if', 'ssl_session_cache', 'ssl_session_timeout', 'ssl_session_tickets', 'ssl_prefer_server_ciphers', 'ssl_ciphers', 'ssl_dhparam',
  'ssl_stapling', 'ssl_stapling_verify', 'ssl_trusted_certificate', 'limit_req_zone', 'limit_req', 'limit_req_status', 'error_page',
  'proxy_buffering',
]);

/** `if ($host = name) { return ...; }`: the only form of `if` simulated. */
function parseHostIf(d: Directive): { host: string; ret: { code: number; text?: string } } {
  const cond = d.args.join(' ');
  if (!cond.startsWith('(') || !cond.endsWith(')')) throw emerg('invalid condition "' + cond + '"', d.file, d.line);
  const m = /^\(\s*\$host\s*=\s*([^\s)]+)\s*\)$/.exec(cond);
  const ret = (d.block ?? []).find((c) => c.name === 'return');
  if (!m || !ret || (d.block ?? []).length !== 1) throw new NginxConfError(`[emerg] opsipelago: only "if ($host = name) { return ...; }" is simulated in ${d.file}:${d.line}`);
  return { host: m[1], ret: parseReturn(ret) };
}

const parsePort = (text: string): number | null => {
  const m = /^(?:\[[^\]]*\]:|[\w.-]+:)?(\d+)$/.exec(text);
  return m ? Number(m[1]) : /^[\w.-]+$/.test(text) && !/^\d+$/.test(text) ? 80 : null;
};

function parseReturn(d: Directive): { code: number; text?: string } {
  const [code, text] = d.args;
  if (!/^\d{3}$/.test(code ?? '')) {
    if (code && /^https?:\/\//.test(code) && d.args.length === 1) return { code: 302, text: code };
    throw emerg(`invalid return code "${code ?? ''}"`, d.file, d.line);
  }
  return text === undefined ? { code: Number(code) } : { code: Number(code), text };
}

function check(d: Directive, min: number, max = min): void {
  if (d.args.length < min || d.args.length > max) throw emerg(`invalid number of arguments in "${d.name}" directive`, d.file, d.line);
}

/** `limit_req_zone $key zone=name:10m rate=5r/s;` */
function parseZone(d: Directive): LimitZone {
  if (d.args.length !== 3) throw emerg('invalid number of arguments in "limit_req_zone" directive', d.file, d.line);
  const [key, ...rest] = d.args;
  if (!LIMIT_KEY.test(key)) throw new NginxConfError(`[emerg] opsipelago: limit_req_zone counts by $binary_remote_addr, $host, $request_uri or a header ($http_NAME) here, not by "${key}" in ${d.file}:${d.line}`);
  let name = '';
  let rate = 1000;
  for (const a of rest) {
    const z = /^zone=(.*)$/.exec(a);
    const r = /^rate=(.*)$/.exec(a);
    if (z) {
      const m = /^([^:]+):(\d+)([kKmM]?)$/.exec(z[1]);
      if (!m) throw emerg(`invalid zone size "${a}"`, d.file, d.line);
      if (Number(m[2]) * (/k/i.test(m[3]) ? 1024 : /m/i.test(m[3]) ? 1048576 : 1) < 32768) throw emerg(`zone "${m[1]}" is too small`, d.file, d.line);
      name = m[1];
    } else if (r) {
      const m = /^(\d+)r\/([sm])$/.exec(r[1]);
      if (!m || Number(m[1]) <= 0) throw emerg(`invalid rate "${a}"`, d.file, d.line);
      rate = Math.floor((Number(m[1]) * 1000) / (m[2] === 'm' ? 60 : 1));
    } else throw emerg(`invalid parameter "${a}"`, d.file, d.line);
  }
  if (!name) throw emerg('"limit_req_zone" must have "zone" parameter', d.file, d.line);
  return { name, key, rate };
}

/** The directives every block may have for limits: `limit_req`, `limit_req_status`, `error_page`. */
function limitDirective(d: Directive, into: { limits?: LimitRule[]; limitStatus?: number; errorPages?: Record<number, string> }): void {
  if (d.name === 'limit_req') {
    const rule: LimitRule = { zone: '', burst: 0, nodelay: false, at: `${d.file}:${d.line}` };
    for (const a of d.args) {
      const m = /^(zone|burst|delay)=(.*)$/.exec(a);
      if (a === 'nodelay') rule.nodelay = true;
      else if (m?.[1] === 'zone') rule.zone = m[2];
      else if (m?.[1] === 'burst') {
        if (!/^[1-9]\d*$/.test(m[2])) throw emerg(`invalid burst value "${a}"`, d.file, d.line);
        rule.burst = Number(m[2]);
      } else if (m) throw new NginxConfError(`[emerg] opsipelago: limit_req's delay= is not simulated (nodelay is) in ${d.file}:${d.line}`);
      else throw emerg(`invalid parameter "${a}"`, d.file, d.line);
    }
    if (!rule.zone) throw emerg('"limit_req" must have "zone" parameter', d.file, d.line);
    (into.limits ??= []).push(rule);
  } else if (d.name === 'limit_req_status') {
    check(d, 1);
    const n = Number(d.args[0]);
    if (!Number.isInteger(n)) throw emerg('invalid value', d.file, d.line);
    if (n < 400 || n > 599) throw emerg('value must be between 400 and 599', d.file, d.line);
    into.limitStatus = n;
  } else if (d.name === 'error_page') {
    const to = d.args[d.args.length - 1];
    // Pages from files stay ignored, as before; a named location answers.
    if (to?.startsWith('@')) for (const c of d.args.slice(0, -1)) (into.errorPages ??= {})[Number(c)] = to;
  }
}

/** Read and interpret the configuration the way `nginx -t` does. Throws NginxConfError. */
export function loadNginxConfig(vfs: Vfs, main = MAIN_CONF): NginxConfig {
  if (!vfs.exists(main)) throw new NginxConfError(`[emerg] open() "${main}" failed (2: No such file or directory)`);
  const top = parseFile(vfs.readFile(main), main, vfs, 0);
  const cfg: NginxConfig = { servers: [], upstreams: {} };
  const unknown = (d: Directive) => {
    if (!KNOWN.has(d.name)) throw emerg(`unknown directive "${d.name}"`, d.file, d.line);
  };
  const walkLocation = (d: Directive, srv: Server): Location => {
    const exact = d.args[0] === '=';
    const prefixArgs = d.args[0] === '=' || d.args[0] === '^~' ? d.args.slice(1) : d.args;
    if (d.args[0] === '~' || d.args[0] === '~*') throw new NginxConfError(`[emerg] opsipelago: regex locations (location ~ ...) are not simulated in ${d.file}:${d.line}`);
    if (prefixArgs.length !== 1) throw emerg('invalid number of arguments in "location" directive', d.file, d.line);
    const loc: Location = { match: exact ? 'exact' : prefixArgs[0].startsWith('@') ? 'named' : 'prefix', path: prefixArgs[0], headers: {} };
    for (const c of d.block ?? []) {
      unknown(c);
      if (c.name === 'proxy_pass') {
        check(c, 1);
        if (!/^https?:\/\//.test(c.args[0])) throw emerg(`invalid URL prefix in "${c.args[0]}"`, c.file, c.line);
        loc.proxyPass = c.args[0];
        loc.proxyAt = `${c.file}:${c.line}`;
      } else if (c.name === 'return') loc.ret = parseReturn(c);
      else if (c.name === 'root') {
        check(c, 1);
        loc.root = c.args[0];
      } else if (c.name === 'index') loc.index = c.args;
      else if (c.name === 'add_header') {
        check(c, 2, 3);
        loc.headers[c.args[0]] = c.args[1];
        if (c.args[2] === 'always') (loc.always ??= {})[c.args[0]] = c.args[1];
      } else if (c.name === 'proxy_set_header') setHeader(c, loc);
      else if (c.name === 'default_type') {
        check(c, 1);
        loc.defaultType = c.args[0];
      } else if (['listen', 'server_name', 'upstream', 'server', 'http', 'events'].includes(c.name)) throw emerg(`"${c.name}" directive is not allowed here`, c.file, c.line);
      else limitDirective(c, loc);
    }
    void srv;
    return loc;
  };
  const setHeader = (c: Directive, to: { sendHeaders?: Record<string, string> }) => {
    check(c, 2);
    for (const [, name] of c.args[1].matchAll(/\$\{?(\w+)/g)) if (!SEND_VARS.test(name)) throw emerg(`unknown "${name}" variable`, c.file, c.line);
    (to.sendHeaders ??= {})[c.args[0].toLowerCase()] = c.args[1];
  };
  const walkServer = (d: Directive): Server => {
    const srv: Server = { listen: [], defaultServer: false, names: [], locations: [], headers: {}, ssl: [] };
    for (const c of d.block ?? []) {
      unknown(c);
      if (c.name === 'listen') {
        if (!c.args.length) throw emerg('invalid number of arguments in "listen" directive', c.file, c.line);
        const port = parsePort(c.args[0]);
        if (port === null || port < 1 || port > 65535) throw emerg(`invalid port in "${c.args[0]}" of the "listen" directive`, c.file, c.line);
        if (!c.args[0].startsWith('[')) srv.listen.push(port);
        if (c.args.includes('ssl') && !srv.ssl.includes(port)) {
          srv.ssl.push(port);
          srv.sslAt ??= `${c.file}:${c.line}`;
        }
        if (c.args.includes('default_server')) {
          srv.defaultServer = true;
          srv.defaultAt = `${c.file}:${c.line}`;
        }
      } else if (c.name === 'server_name') srv.names.push(...c.args);
      else if (c.name === 'root') {
        check(c, 1);
        srv.root = c.args[0];
      } else if (c.name === 'index') srv.index = c.args;
      else if (c.name === 'return') srv.ret = parseReturn(c);
      else if (c.name === 'if') (srv.hostIfs ??= []).push(parseHostIf(c));
      else if (c.name === 'location') srv.locations.push(walkLocation(c, srv));
      else if (c.name === 'add_header') srv.headers[c.args[0]] = c.args[1];
      else if (c.name === 'proxy_set_header') setHeader(c, srv);
      else if (c.name === 'ssl_certificate') {
        check(c, 1);
        srv.sslCertificate = c.args[0];
      } else if (c.name === 'ssl_certificate_key') {
        check(c, 1);
        srv.sslCertificateKey = c.args[0];
      } else if (c.name === 'proxy_pass') throw emerg('"proxy_pass" directive is not allowed here', c.file, c.line);
      else if (['upstream', 'http', 'events', 'limit_req_zone'].includes(c.name)) throw emerg(`"${c.name}" directive is not allowed here`, c.file, c.line);
      else if (c.name === 'access_log') srv.accessLog = c.args[0] === 'off' ? null : c.args[0];
      else limitDirective(c, srv);
    }
    if (!srv.listen.length) srv.listen.push(80);
    return srv;
  };
  const walkUpstream = (d: Directive): Upstream => {
    check(d, 1);
    const up: Upstream = { name: d.args[0], servers: [], method: 'round-robin' };
    for (const c of d.block ?? []) {
      unknown(c);
      if (c.name === 'least_conn' || c.name === 'ip_hash') up.method = c.name;
      else if (c.name === 'server') {
        if (!c.args.length) throw emerg('invalid number of arguments in "server" directive', c.file, c.line);
        const [addr, ...params] = c.args;
        const m = /^([\w.-]+)(?::(\d+))?$/.exec(addr);
        if (!m) throw emerg(`invalid host in upstream "${addr}"`, c.file, c.line);
        const s: UpstreamServer = { host: m[1], port: m[2] ? Number(m[2]) : 80, weight: 1, backup: false, down: false, at: `${c.file}:${c.line}` };
        for (const p of params) {
          if (p === 'backup') s.backup = true;
          else if (p === 'down') s.down = true;
          else if (/^weight=\d+$/.test(p)) s.weight = Math.max(1, Number(p.slice(7)));
          else if (/^(max_fails|fail_timeout)=\w+$/.test(p)) continue;
          else throw emerg(`invalid parameter "${p}"`, c.file, c.line);
        }
        up.servers.push(s);
      } else if (c.name !== 'keepalive') throw emerg(`"${c.name}" directive is not allowed here`, c.file, c.line);
    }
    if (!up.servers.length) throw emerg(`no servers are inside upstream`, d.file, d.line);
    return up;
  };
  const walkHttp = (list: Directive[]) => {
    // ssl_certificate(_key) at http level are inherited by servers that don't set their own.
    const httpCert = list.find((d) => d.name === 'ssl_certificate')?.args[0];
    const httpKey = list.find((d) => d.name === 'ssl_certificate_key')?.args[0];
    for (const d of list) {
      unknown(d);
      if (d.name === 'server') {
        if (!d.block) throw emerg('directive "server" has no opening "{"', d.file, d.line);
        const srv = walkServer(d);
        srv.sslCertificate ??= httpCert;
        srv.sslCertificateKey ??= httpKey;
        cfg.servers.push(srv);
      } else if (d.name === 'upstream') {
        if (!d.block) throw emerg('directive "upstream" has no opening "{"', d.file, d.line);
        const up = walkUpstream(d);
        if (cfg.upstreams[up.name]) throw emerg(`duplicate upstream "${up.name}"`, d.file, d.line);
        cfg.upstreams[up.name] = up;
      } else if (d.name === 'limit_req_zone') {
        const z = parseZone(d);
        if (cfg.limitZones?.some((o) => o.name === z.name)) throw emerg(`limit_req_zone "${z.name}" is already bound to key "${z.key}"`, d.file, d.line);
        (cfg.limitZones ??= []).push(z);
      } else if (d.name === 'access_log') cfg.accessLog = d.args[0] === 'off' ? null : d.args[0];
      else if (d.name === 'error_log') cfg.errorLog = d.args[0];
      else if (d.name === 'limit_req' || d.name === 'limit_req_status') limitDirective(d, cfg);
      else if (['location', 'listen', 'proxy_pass', 'server_name'].includes(d.name)) throw emerg(`"${d.name}" directive is not allowed here`, d.file, d.line);
    }
  };
  for (const d of top) {
    unknown(d);
    if (d.name === 'http') walkHttp(d.block ?? []);
    else if (['server', 'location', 'upstream', 'listen', 'proxy_pass'].includes(d.name)) throw emerg(`"${d.name}" directive is not allowed here`, d.file, d.line);
  }
  // A limit needs its zone.
  for (const r of [...(cfg.limits ?? []), ...cfg.servers.flatMap((s) => [...(s.limits ?? []), ...s.locations.flatMap((l) => l.limits ?? [])])]) {
    if (!cfg.limitZones?.some((z) => z.name === r.zone)) throw new NginxConfError(`[emerg] zero size shared memory zone "${r.zone}"`);
  }
  // Only one server block per port may be the default.
  const defaults = new Map<number, Server>();
  for (const srv of cfg.servers) {
    if (!srv.defaultServer) continue;
    for (const port of srv.listen) {
      if (defaults.has(port)) throw new NginxConfError(`[emerg] a duplicate default server for 0.0.0.0:${port} in ${srv.defaultAt}`);
      defaults.set(port, srv);
    }
  }
  // proxy_pass to a name that is neither an upstream nor a resolvable host is checked by the caller.
  return cfg;
}

/** The ports a configuration listens on. */
export const listenPorts = (cfg: NginxConfig): number[] => [...new Set(cfg.servers.flatMap((s) => s.listen))].sort((a, b) => a - b);
