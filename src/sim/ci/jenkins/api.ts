/**
 * What the Jenkins controller does for a signed-in user, shared by the CLI (`java -jar jenkins-cli.jar`)
 * and the REST API: authentication (passwords and API tokens), CSRF crumbs, permissions, jobs, builds,
 * nodes, credentials and the declarative linter.
 */
import type { SimState } from '../../state';
import { compile, formatErrors } from './declarative';
import { allTargets, findTarget, scan, schedule, settleJenkins } from './jobs';
import type { Target } from './run';
import type { JenkinsCredential, JenkinsJob, JenkinsState, JenkinsUser } from './types';
import { applyNodeXml, jobXml, parseCredentialXml, parseJobXml, XmlError } from './xml';

export class JenkinsError extends Error {
  constructor(
    message: string,
    public status = 400,
  ) {
    super(message);
  }
}

export type Who = { user: string; info: JenkinsUser; via: 'password' | 'token' | 'session' } | { user: 'anonymous'; info?: undefined; via?: undefined };

/** `user:secret` → who it is (a password or one of the user's API tokens), or a 401. */
export function authenticate(j: JenkinsState, user: string | undefined, secret: string | undefined): Who {
  if (user === undefined) return { user: 'anonymous' };
  const u = j.users[user];
  if (u && secret !== undefined) {
    if (Object.values(u.tokens).includes(secret)) return { user, info: u, via: 'token' };
    if (u.password === secret) return { user, info: u, via: 'password' };
  }
  throw new JenkinsError(`Invalid password/token for user: ${user}`, 401);
}

export function canRead(j: JenkinsState, who: Who): boolean {
  return who.user !== 'anonymous' || j.anonymousRead;
}

export function requireRead(j: JenkinsState, who: Who): void {
  if (!canRead(j, who)) throw new JenkinsError(`${who.user} is missing the Overall/Read permission`, 403);
}

export function requireBuild(j: JenkinsState, who: Who, t: Target): void {
  requireRead(j, who);
  if (who.user === 'anonymous') throw new JenkinsError(`anonymous is missing the Job/Build permission`, 403);
  void t;
}

export function requireAdmin(j: JenkinsState, who: Who, what = 'Overall/Administer'): void {
  requireRead(j, who);
  if (!who.info?.admin) throw new JenkinsError(`${who.user} is missing the ${what} permission`, 403);
}

/** A crumb for this user (the same one until the controller restarts). */
export function crumbFor(j: JenkinsState, user: string): string {
  if (!j.crumbs[user]) {
    let h = 0x811c9dc5;
    for (const c of `${user}:${Object.keys(j.crumbs).length}:${j.version}`) h = Math.imul(h ^ c.charCodeAt(0), 0x01000193) >>> 0;
    j.crumbs[user] = Array.from({ length: 8 }, (_, i) => ((h * (i + 7)) >>> (i % 3)).toString(16).padStart(8, '0').slice(0, 8)).join('');
  }
  return j.crumbs[user];
}

/** `No such job ‘shp’; perhaps you meant ‘shop’?` */
export function target(j: JenkinsState, name: string): Target {
  const t = findTarget(j, name);
  if (t) return t;
  const names = [...Object.keys(j.jobs), ...Object.values(j.jobs).flatMap((x) => Object.keys(x.branches ?? {}).map((b) => `${x.name}/${b}`))];
  const near = names.find((n) => distance(n, name) <= 2);
  throw new JenkinsError(near ? `No such job ‘${name}’; perhaps you meant ‘${near}’?` : `No such job ‘${name}’ exists.`, 404);
}

function distance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let k = 1; k <= b.length; k++) dp[0][k] = k;
  for (let i = 1; i <= a.length; i++) for (let k = 1; k <= b.length; k++) dp[i][k] = Math.min(dp[i - 1][k] + 1, dp[i][k - 1] + 1, dp[i - 1][k - 1] + (a[i - 1] === b[k - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

/** Start a build (or, for a multibranch project, a scan). Checks the parameters against the job's. */
export function startBuild(host: SimState, who: Who, name: string, params: Record<string, string> | null, cause: string, quiet: number) {
  const j = host.jenkins!;
  settleJenkins(host);
  const t = target(j, name);
  requireBuild(j, who, t);
  if (t.job.type === 'multibranch') {
    scan(host, t.job, 'index');
    return { scanned: true as const, t };
  }
  if (t.job.disabled) throw new JenkinsError(`${t.fullName} is disabled`, 409);
  if (params && Object.keys(params).length) {
    if (!t.job.params.length) throw new JenkinsError(`${t.fullName} is not parameterized but the -p option was specified.`);
    for (const k of Object.keys(params)) if (!t.job.params.some((p) => p.name === k)) throw new JenkinsError(`No such parameter definition: ${k}`);
    for (const p of t.job.params) {
      const v = params[p.name];
      if (v !== undefined && p.type === 'choice' && !p.choices?.includes(v)) throw new JenkinsError(`Illegal choice for parameter ${p.name}: ${v}`);
    }
  }
  const r = schedule(host, t, { cause, params: params ?? {}, quiet });
  return { scanned: false as const, t, ...r };
}

export function getJobXml(j: JenkinsState, who: Who, name: string): string {
  const t = target(j, name);
  requireAdmin(j, who, 'Job/ExtendedRead');
  return jobXml(t.job);
}

export function createJob(host: SimState, who: Who, name: string, xml: string): void {
  const j = host.jenkins!;
  requireAdmin(j, who, 'Job/Create');
  if (!/^[\w.-]+$/.test(name)) throw new JenkinsError(`‘${name.match(/[^\w.-]/)?.[0] ?? name}’ is an unsafe character`);
  if (j.jobs[name]) throw new JenkinsError(`A job already exists with the name ‘${name}’`);
  j.jobs[name] = parse(name, xml);
  if (j.jobs[name].type === 'multibranch') scan(host, j.jobs[name], 'index');
}

export function updateJob(host: SimState, who: Who, name: string, xml: string): void {
  const j = host.jenkins!;
  const t = target(j, name);
  requireAdmin(j, who, 'Job/Configure');
  if (t.parent) throw new JenkinsError(`${t.fullName} is a branch of a multibranch project: its configuration comes from the parent`);
  const next = parse(t.job.name, xml, t.job);
  if (next.type !== t.job.type) throw new JenkinsError(`Cannot change the type of ${t.fullName} (delete it and create it again)`);
  j.jobs[t.job.name] = next;
  if (next.type === 'multibranch') scan(host, next, 'index');
}

function parse(name: string, xml: string, prev?: JenkinsJob): JenkinsJob {
  try {
    return parseJobXml(name, xml, prev);
  } catch (e) {
    if (e instanceof XmlError) throw new JenkinsError(e.message);
    throw e;
  }
}

export function deleteJob(j: JenkinsState, who: Who, name: string): void {
  const t = target(j, name);
  requireAdmin(j, who, 'Job/Delete');
  if (t.parent) delete t.parent.branches![t.job.name];
  else delete j.jobs[t.job.name];
}

export function setDisabled(j: JenkinsState, who: Who, name: string, disabled: boolean): void {
  const t = target(j, name);
  requireAdmin(j, who, 'Job/Configure');
  t.job.disabled = disabled;
}

export function node(j: JenkinsState, name: string) {
  const n = j.nodes.find((x) => x.name === (name === '(built-in)' || name === 'master' ? 'built-in' : name));
  if (!n) throw new JenkinsError(`No such node ‘${name}’`, 404);
  return n;
}

export function updateNode(j: JenkinsState, who: Who, name: string, xml: string): void {
  requireAdmin(j, who, 'Agent/Configure');
  try {
    applyNodeXml(node(j, name), xml);
  } catch (e) {
    if (e instanceof XmlError) throw new JenkinsError(e.message);
    throw e;
  }
}

export function setOnline(j: JenkinsState, who: Who, name: string, online: boolean, reason?: string): void {
  requireAdmin(j, who, online ? 'Agent/Connect' : 'Agent/Disconnect');
  const n = node(j, name);
  n.online = online;
  n.offlineReason = online ? undefined : reason ?? `Disconnected by ${who.user}`;
}

export function credential(j: JenkinsState, id: string): JenkinsCredential {
  const c = j.credentials[id];
  if (!c) throw new JenkinsError(`No such credential with id ${id}`, 404);
  return c;
}

export function putCredential(j: JenkinsState, who: Who, xml: string, replaceId?: string): JenkinsCredential {
  requireAdmin(j, who, 'Credentials/Create');
  let c: JenkinsCredential;
  try {
    c = parseCredentialXml(xml);
  } catch (e) {
    if (e instanceof XmlError) throw new JenkinsError(e.message);
    throw e;
  }
  if (replaceId) {
    credential(j, replaceId);
    if (c.id !== replaceId) delete j.credentials[replaceId];
  } else if (j.credentials[c.id]) throw new JenkinsError(`No change: credentials with id ${c.id} already exist`, 409);
  j.credentials[c.id] = c;
  return c;
}

export function deleteCredential(j: JenkinsState, who: Who, id: string): void {
  requireAdmin(j, who, 'Credentials/Delete');
  credential(j, id);
  delete j.credentials[id];
}

/** The declarative linter's answer (`declarative-linter`, `/pipeline-model-converter/validate`). */
export function lint(j: JenkinsState, src: string): { ok: boolean; text: string } {
  const r = compile(src, j.tools);
  if (!('errors' in r)) return { ok: true, text: 'Jenkinsfile successfully validated.\n' };
  const lines = formatErrors(r.errors, src);
  lines.pop();
  return { ok: false, text: `Errors encountered validating Jenkinsfile:\n${lines.join('\n')}\n` };
}

/** A new API token for the signed-in user (only with a password: a token can't make tokens). */
export function newToken(who: Who, name: string): string {
  if (!who.info) throw new JenkinsError('anonymous cannot generate API tokens', 403);
  let h = 0x2545f491;
  for (const c of `${who.user}:${name}:${Object.keys(who.info.tokens).length}`) h = Math.imul(h ^ c.charCodeAt(0), 0x5bd1e995) >>> 0;
  const value = `11${Array.from({ length: 4 }, (_, i) => ((h * (i + 3) + i * 0x9e3779b1) >>> 0).toString(16).padStart(8, '0')).join('')}`.slice(0, 34);
  who.info.tokens[name || `token-${Object.keys(who.info.tokens).length + 1}`] = value;
  return value;
}

export { allTargets };
