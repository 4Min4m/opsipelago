/**
 * alertmanager.yml: parsed and validated the way Alertmanager 0.27 does it (the same error texts, which
 * `amtool check-config`, a failed start and a failed reload all print), plus the routing tree: which routes
 * an alert's labels land in (first matching child, unless `continue`), with group settings inherited.
 */
import { parse as parseYaml } from 'yaml';

export type MatchOp = '=' | '!=' | '=~' | '!~';
export type Matcher = [name: string, op: MatchOp, value: string];

export interface RouteConf {
  receiver?: string;
  groupBy?: string[];
  groupWait?: number;
  groupInterval?: number;
  repeatInterval?: number;
  matchers: Matcher[];
  continue: boolean;
  routes: RouteConf[];
}

export interface EmailConf {
  to: string;
  from?: string;
  smarthost?: string;
  requireTls?: boolean;
  sendResolved: boolean;
}
export interface WebhookConf {
  url: string;
  sendResolved: boolean;
  maxAlerts: number;
}
export interface ReceiverConf {
  name: string;
  email: EmailConf[];
  webhook: WebhookConf[];
  /** Integrations that are valid but not simulated (slack, pagerduty...): kind per config. */
  other: string[];
}
export interface InhibitRule {
  source: Matcher[];
  target: Matcher[];
  equal: string[];
}
export interface AmConfig {
  global: { resolveTimeout: number; smtpSmarthost?: string; smtpFrom?: string; smtpRequireTls: boolean };
  route: RouteConf;
  receivers: ReceiverConf[];
  inhibit: InhibitRule[];
  templates: string[];
}

export const AM_CONFIG = '/etc/alertmanager/alertmanager.yml';
export const ROUTE_DEFAULTS = { groupWait: 30, groupInterval: 300, repeatInterval: 14400 };

const KEYS = {
  top: ['global', 'route', 'receivers', 'inhibit_rules', 'templates', 'time_intervals', 'mute_time_intervals'],
  global: ['resolve_timeout', 'smtp_from', 'smtp_smarthost', 'smtp_hello', 'smtp_auth_username', 'smtp_auth_password', 'smtp_auth_password_file', 'smtp_auth_identity', 'smtp_auth_secret', 'smtp_require_tls', 'slack_api_url', 'slack_api_url_file', 'pagerduty_url', 'opsgenie_api_url', 'opsgenie_api_key', 'wechat_api_url', 'victorops_api_url', 'telegram_api_url', 'webex_api_url', 'http_config'],
  route: ['receiver', 'group_by', 'continue', 'match', 'match_re', 'matchers', 'group_wait', 'group_interval', 'repeat_interval', 'mute_time_intervals', 'active_time_intervals', 'routes'],
  email: ['to', 'from', 'smarthost', 'hello', 'auth_username', 'auth_password', 'auth_password_file', 'auth_secret', 'auth_identity', 'require_tls', 'tls_config', 'send_resolved', 'headers', 'html', 'text'],
  webhook: ['url', 'url_file', 'send_resolved', 'max_alerts', 'http_config', 'timeout'],
  inhibit: ['source_match', 'source_match_re', 'source_matchers', 'target_match', 'target_match_re', 'target_matchers', 'equal'],
};
/** Integrations Alertmanager knows; email and webhook are simulated, the others are accepted and not sent. */
const INTEGRATIONS = ['email', 'webhook', 'slack', 'pagerduty', 'opsgenie', 'wechat', 'pushover', 'victorops', 'sns', 'telegram', 'discord', 'webex', 'msteams', 'msteamsv2', 'jira', 'rocketchat'];

export class ConfigError extends Error {}

/** "5m", "1h30m" (Prometheus duration syntax) → seconds. */
export function amDuration(v: unknown): number {
  const s = String(v);
  if (!/^(\d+y)?(\d+w)?(\d+d)?(\d+h)?(\d+m)?(\d+s)?(\d+ms)?$/.test(s) || !s) throw new ConfigError(`not a valid duration string: "${s}"`);
  const mul: Record<string, number> = { y: 31536000, w: 604800, d: 86400, h: 3600, m: 60, s: 1, ms: 0.001 };
  let t = 0;
  for (const m of s.matchAll(/(\d+)(ms|y|w|d|h|m|s)/g)) t += Number(m[1]) * mul[m[2]];
  return t;
}

/** Go's model.Duration text: 300 → "5m", 14400 → "4h", 90 → "1m30s". */
export function fmtAmDuration(sec: number): string {
  if (!sec) return '0s';
  let out = '';
  let rest = Math.round(sec);
  for (const [u, n] of [['w', 604800], ['d', 86400], ['h', 3600], ['m', 60], ['s', 1]] as const) {
    if (rest >= n) {
      out += `${Math.floor(rest / n)}${u}`;
      rest %= n;
    }
  }
  return out;
}

const NAME = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

/** One matcher, as in `matchers:` lists, amtool arguments and silences: `a="b"`, `a=~b`, `a!="c"`. */
export function parseMatcher(raw: string): Matcher {
  const m = /^\s*([^\s=!~"]+)\s*(=~|!~|!=|=)\s*(.*?)\s*$/.exec(raw);
  if (!m) throw new ConfigError(`bad matcher format: ${raw}`);
  let value = m[3];
  if (value.startsWith('"')) {
    if (!value.endsWith('"') || value.length < 2) throw new ConfigError(`bad matcher format: ${raw}`);
    value = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  }
  if (!NAME.test(m[1])) throw new ConfigError(`bad matcher format: ${raw}`);
  const op = m[2] as MatchOp;
  if (op === '=~' || op === '!~') {
    try {
      new RegExp(`^(?:${value})$`);
    } catch {
      throw new ConfigError(`error parsing regexp: invalid regular expression: \`${value}\``);
    }
  }
  return [m[1], op, value];
}

/** `{a="b", c=~"d"}` or `a="b",c=~"d"` → matchers. */
export function parseMatchers(raw: string): Matcher[] {
  const body = raw.trim().replace(/^\{/, '').replace(/\}$/, '');
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < body.length; i++) {
    const c = body[i];
    if (c === '"' && body[i - 1] !== '\\') quoted = !quoted;
    if (c === ',' && !quoted) {
      parts.push(cur);
      cur = '';
    } else cur += c;
  }
  if (cur.trim()) parts.push(cur);
  return parts.filter((p) => p.trim()).map(parseMatcher);
}

export function matcherOk([name, op, value]: Matcher, labels: Record<string, string>): boolean {
  const v = labels[name] ?? '';
  if (op === '=') return v === value;
  if (op === '!=') return v !== value;
  const re = new RegExp(`^(?:${value})$`);
  return op === '=~' ? re.test(v) : !re.test(v);
}
export const matchesAll = (ms: Matcher[], labels: Record<string, string>) => ms.every((m) => matcherOk(m, labels));

const quote = (v: string) => JSON.stringify(v);
export const fmtMatcher = ([n, op, v]: Matcher) => `${n}${op}${quote(v)}`;
export const fmtMatchers = (ms: Matcher[]) => `{${ms.map(fmtMatcher).join(', ')}}`;

function lineOf(text: string, key: string): number {
  const re = new RegExp(`^\\s*(?:-\\s+)?${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*:`);
  const i = text.split('\n').findIndex((l) => re.test(l));
  return i < 0 ? 1 : i + 1;
}

type Obj = Record<string, unknown>;

/** Parse and validate; throws ConfigError with Alertmanager's message. */
export function parseConfig(text: string): AmConfig {
  let doc: unknown;
  try {
    doc = parseYaml(text);
  } catch (e) {
    const msg = (e as Error).message.split('\n')[0];
    const line = /at line (\d+)/.exec(msg)?.[1] ?? '1';
    throw new ConfigError(`yaml: line ${line}: ${msg.replace(/ at line \d+, column \d+:?/, '').replace(/^./, (c) => c.toLowerCase())}`);
  }
  if (doc === null || doc === undefined) doc = {};
  if (typeof doc !== 'object' || Array.isArray(doc)) throw new ConfigError('yaml: unmarshal errors:\n  line 1: cannot unmarshal !!str into config.plain');
  const unknown = (o: Obj, allowed: string[], extra: (k: string) => boolean = () => false) => {
    for (const k of Object.keys(o)) if (!allowed.includes(k) && !extra(k)) throw new ConfigError(`yaml: unmarshal errors:\n  line ${lineOf(text, k)}: field ${k} not found in type config.plain`);
  };
  const d = doc as Obj;
  unknown(d, KEYS.top);
  const g = (d.global ?? {}) as Obj;
  unknown(g, KEYS.global);
  const global = {
    resolveTimeout: g.resolve_timeout !== undefined ? amDuration(g.resolve_timeout) : 300,
    smtpSmarthost: g.smtp_smarthost !== undefined ? String(g.smtp_smarthost) : undefined,
    smtpFrom: g.smtp_from !== undefined ? String(g.smtp_from) : undefined,
    smtpRequireTls: g.smtp_require_tls === undefined ? true : g.smtp_require_tls === true,
  };

  const matchersOf = (o: Obj, matchKey: string, reKey: string, listKey: string): Matcher[] => {
    const out: Matcher[] = [];
    for (const [k, v] of Object.entries((o[matchKey] ?? {}) as Obj)) {
      if (!NAME.test(k)) throw new ConfigError(`invalid label name "${k}"`);
      out.push([k, '=', String(v)]);
    }
    for (const [k, v] of Object.entries((o[reKey] ?? {}) as Obj)) {
      if (!NAME.test(k)) throw new ConfigError(`invalid label name "${k}"`);
      try {
        new RegExp(`^(?:${String(v)})$`);
      } catch {
        throw new ConfigError(`error parsing regexp: invalid regular expression: \`${String(v)}\``);
      }
      out.push([k, '=~', String(v)]);
    }
    const list = o[listKey];
    if (list !== undefined && !Array.isArray(list)) throw new ConfigError(`yaml: unmarshal errors:\n  line ${lineOf(text, listKey)}: cannot unmarshal !!str into []string`);
    for (const m of (list ?? []) as unknown[]) out.push(...parseMatchers(String(m)));
    return out;
  };

  const route = (o: Obj, root: boolean): RouteConf => {
    unknown(o, KEYS.route);
    const r: RouteConf = { matchers: matchersOf(o, 'match', 'match_re', 'matchers'), continue: o.continue === true, routes: [] };
    if (o.receiver !== undefined) r.receiver = String(o.receiver);
    if (o.group_by !== undefined) {
      const by = (o.group_by as unknown[]).map(String);
      const seen = new Set<string>();
      for (const l of by) {
        if (seen.has(l)) throw new ConfigError(`duplicated label "${l}" in group_by`);
        seen.add(l);
        if (l !== '...' && !NAME.test(l)) throw new ConfigError(`invalid label name "${l}" in group_by list`);
      }
      if (by.includes('...') && by.length > 1) throw new ConfigError('cannot have wildcard group_by (`...`) and other other labels at the same time');
      r.groupBy = by;
    }
    if (o.group_wait !== undefined) r.groupWait = amDuration(o.group_wait);
    if (o.group_interval !== undefined) {
      r.groupInterval = amDuration(o.group_interval);
      if (r.groupInterval === 0) throw new ConfigError('group_interval cannot be zero');
    }
    if (o.repeat_interval !== undefined) {
      r.repeatInterval = amDuration(o.repeat_interval);
      if (r.repeatInterval === 0) throw new ConfigError('repeat_interval cannot be zero');
    }
    if (root) {
      if (!r.receiver) throw new ConfigError('root route must specify a default receiver');
      if (r.matchers.length) throw new ConfigError('root route must not have any matchers');
      if (o.mute_time_intervals) throw new ConfigError('root route must not have any mute time intervals');
      if (r.continue) throw new ConfigError('cannot have continue in root route');
    }
    r.routes = ((o.routes ?? []) as Obj[]).map((c) => route(c ?? {}, false));
    return r;
  };
  if (!d.route) throw new ConfigError('no routes provided');
  const rootRoute = route(d.route as Obj, true);

  const receivers: ReceiverConf[] = [];
  const names = new Set<string>();
  for (const raw of (d.receivers ?? []) as Obj[]) {
    const o = raw ?? {};
    unknown(o, ['name'], (k) => INTEGRATIONS.includes(k.replace(/_configs$/, '')) && k.endsWith('_configs'));
    if (!o.name) throw new ConfigError('missing name in receiver');
    const name = String(o.name);
    if (names.has(name)) throw new ConfigError(`notification config name "${name}" is not unique`);
    names.add(name);
    const rc: ReceiverConf = { name, email: [], webhook: [], other: [] };
    for (const e of (o.email_configs ?? []) as Obj[]) {
      unknown(e, KEYS.email);
      if (!e.to) throw new ConfigError('missing to address in email config');
      const smarthost = e.smarthost !== undefined ? String(e.smarthost) : global.smtpSmarthost;
      const from = e.from !== undefined ? String(e.from) : global.smtpFrom;
      if (!smarthost) throw new ConfigError('no global SMTP smarthost set');
      if (!from) throw new ConfigError('no global SMTP from set');
      rc.email.push({ to: String(e.to), from, smarthost, requireTls: e.require_tls === undefined ? global.smtpRequireTls : e.require_tls === true, sendResolved: e.send_resolved === true });
    }
    for (const w of (o.webhook_configs ?? []) as Obj[]) {
      unknown(w, KEYS.webhook);
      if (!w.url && !w.url_file) throw new ConfigError('one of url or url_file must be configured');
      if (w.url && w.url_file) throw new ConfigError('at most one of url & url_file must be configured');
      const url = String(w.url ?? '');
      const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(url)?.[1] ?? '';
      if (scheme !== 'http' && scheme !== 'https') throw new ConfigError(`unsupported scheme "${scheme}" for URL`);
      rc.webhook.push({ url, sendResolved: w.send_resolved !== false, maxAlerts: Number(w.max_alerts ?? 0) });
    }
    for (const k of Object.keys(o)) {
      const kind = k.replace(/_configs$/, '');
      if (k.endsWith('_configs') && kind !== 'email' && kind !== 'webhook') for (const _ of (o[k] ?? []) as unknown[]) rc.other.push(kind);
    }
    receivers.push(rc);
  }
  const check = (r: RouteConf) => {
    if (r.receiver && !names.has(r.receiver)) throw new ConfigError(`undefined receiver "${r.receiver}" used in route`);
    r.routes.forEach(check);
  };
  check(rootRoute);

  const inhibit = ((d.inhibit_rules ?? []) as Obj[]).map((o): InhibitRule => {
    unknown(o, KEYS.inhibit);
    return {
      source: matchersOf(o, 'source_match', 'source_match_re', 'source_matchers'),
      target: matchersOf(o, 'target_match', 'target_match_re', 'target_matchers'),
      equal: ((o.equal ?? []) as unknown[]).map(String),
    };
  });
  return { global, route: rootRoute, receivers, inhibit, templates: ((d.templates ?? []) as unknown[]).map(String) };
}

/** A route with its inherited settings, and its key (`{}` for the root, `{}/{team="db"}` below it). */
export interface EffRoute {
  key: string;
  /** Index path from the root ("" for the root, "0.1" ...). */
  path: string;
  receiver: string;
  groupBy: string[];
  groupWait: number;
  groupInterval: number;
  repeatInterval: number;
  continue: boolean;
  matchers: Matcher[];
}

function inherit(parent: EffRoute | null, r: RouteConf, path: string): EffRoute {
  return {
    key: parent ? `${parent.key}/${fmtMatchers(r.matchers)}` : '{}',
    path,
    receiver: r.receiver ?? parent!.receiver,
    groupBy: r.groupBy ?? parent?.groupBy ?? [],
    groupWait: r.groupWait ?? parent?.groupWait ?? ROUTE_DEFAULTS.groupWait,
    groupInterval: r.groupInterval ?? parent?.groupInterval ?? ROUTE_DEFAULTS.groupInterval,
    repeatInterval: r.repeatInterval ?? parent?.repeatInterval ?? ROUTE_DEFAULTS.repeatInterval,
    continue: r.continue,
    matchers: r.matchers,
  };
}

function match(r: RouteConf, eff: EffRoute, labels: Record<string, string>): EffRoute[] | null {
  if (!matchesAll(r.matchers, labels)) return null;
  const all: EffRoute[] = [];
  for (const [i, c] of r.routes.entries()) {
    const found = match(c, inherit(eff, c, eff.path ? `${eff.path}.${i}` : String(i)), labels);
    if (found) all.push(...found);
    if (found && !c.continue) break;
  }
  return all.length ? all : [eff];
}

/** The routes (with their receivers) an alert's labels land in. */
export function routesFor(c: AmConfig, labels: Record<string, string>): EffRoute[] {
  return match(c.route, inherit(null, c.route, ''), labels) ?? [];
}

/** Every route, depth first, with its inherited settings (the UI's and `routes show`'s tree). */
export function allRoutes(c: AmConfig): { route: EffRoute; depth: number; last: boolean[] }[] {
  const out: { route: EffRoute; depth: number; last: boolean[] }[] = [];
  const walk = (r: RouteConf, eff: EffRoute, depth: number, last: boolean[]) => {
    out.push({ route: eff, depth, last });
    r.routes.forEach((c, i) => walk(c, inherit(eff, c, eff.path ? `${eff.path}.${i}` : String(i)), depth + 1, [...last, i === r.routes.length - 1]));
  };
  walk(c.route, inherit(null, c.route, ''), 0, [true]);
  return out;
}

/** `amtool config routes show`: the routing tree (treeprint's drawing). */
export function routesTree(c: AmConfig): string {
  const lines = ['Routing tree:'];
  for (const { route, last } of allRoutes(c)) {
    const prefix = last
      .slice(0, -1)
      .map((l) => (l ? '    ' : '│   '))
      .join('');
    const slug = `${route.matchers.length ? fmtMatchers(route.matchers) : 'default-route'}${route.continue ? '  continue: true' : ''}  receiver: ${route.receiver}`;
    lines.push(`${prefix}${last[last.length - 1] ? '└── ' : '├── '}${slug}`);
  }
  return lines.join('\n') + '\n\n';
}

/** Group labels of an alert under a route (`...` = every label). */
export const groupLabels = (by: string[], labels: Record<string, string>): Record<string, string> =>
  by.includes('...') ? { ...labels } : Object.fromEntries(by.filter((k) => labels[k] !== undefined && labels[k] !== '').sort().map((k) => [k, labels[k]]));

/** `amtool check-config`'s summary of a valid file. */
export function summary(c: AmConfig): string[] {
  // Alertmanager fills in a default global block, so amtool always reports one.
  return [' - global config', ' - route', ` - ${c.inhibit.length} inhibit rules`, ` - ${c.receivers.length} receivers`, ` - ${c.templates.length} templates`];
}
