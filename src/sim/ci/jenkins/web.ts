/**
 * The Jenkins web UI on the controller's own address: sign-in with a browser session (cookie), page models for
 * the 🌐 Browser (`pages.ts`), and the form submissions its buttons send as JSON (configure, new item, nodes,
 * credentials). Every POST from a signed-in browser carries the crumb, as in Jenkins. Builds, scans, disable and
 * delete go through the same REST routes curl uses (`http.ts`).
 */
import { PAGE_TYPE } from '../../browser';
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { canRead, crumbFor, JenkinsError, node as nodeOf, requireAdmin, target, type Who } from './api';
import { consoleAt, pickBuild } from './http';
import { scan } from './jobs';
import { BUILT_IN } from './nodes';
import { buildPage, configurePage, consolePage, credentialFormPage, credentialsPage, dashboardPage, jobCrumbs, jobPage, managePage, newItemPage, nodePage, nodesPage, paramsPage } from './pages';
import type { JenkinsCredential, JenkinsJob, JenkinsState } from './types';

/** Jetty names its session cookie after the node: one fixed name is enough here. */
/** The lab's admin password, shown on the sign-in page until it is changed. */
export const LAB_PASSWORD = 'lab-password';
export const SESSION_COOKIE = 'JSESSIONID.6e0a1f2b';
const VERSION_HEADERS = { 'X-Jenkins': '2.479.2' };

const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResult => ({ kind: 'response', res: { status, body: JSON.stringify(body) + '\n', headers: { 'Content-Type': 'application/json;charset=utf-8', ...VERSION_HEADERS, ...headers } } });
const redirect = (to: string, headers: Record<string, string> = {}): HttpResult => ({ kind: 'response', res: { status: 302, body: '', headers: { Location: to, ...VERSION_HEADERS, ...headers } } });

function cookies(req: Request): Record<string, string> {
  return Object.fromEntries(
    (req.headers?.cookie ?? '')
      .split(';')
      .map((c) => c.trim().split('='))
      .filter((p) => p.length >= 2 && p[0])
      .map(([k, ...v]) => [k, v.join('=')]),
  );
}

/** The user a browser session belongs to (undefined: not signed in, or the session ended). */
export function sessionUser(j: JenkinsState, req: Request): Who | undefined {
  const id = cookies(req)[SESSION_COOKIE];
  const user = id ? j.sessions?.[id] : undefined;
  const info = user ? j.users[user] : undefined;
  return user && info ? { user, info, via: 'session' } : undefined;
}

function bodyOf(req: Request): Record<string, unknown> {
  const type = req.headers?.['content-type'] ?? '';
  if (type.includes('json')) {
    try {
      const v = JSON.parse(req.body ?? '{}');
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return Object.fromEntries(new URLSearchParams(req.body ?? ''));
}

/** POST /j_spring_security_check: the sign-in form. */
export function signIn(j: JenkinsState, req: Request, url: URL): HttpResult {
  const b = bodyOf(req);
  const user = String(b.j_username ?? '');
  const u = j.users[user];
  const asJson = (req.headers?.['content-type'] ?? '').includes('json');
  if (!u || u.password !== String(b.j_password ?? '')) return asJson ? json(401, { message: 'Invalid username or password' }) : redirect('/loginError');
  j.sessions ??= {};
  let h = 0x2f6b9d31 ^ Object.keys(j.sessions).length;
  for (const c of `${user}:${Object.keys(j.sessions).length}:${j.url}`) h = Math.imul(h ^ c.charCodeAt(0), 0x5bd1e995) >>> 0;
  const id = `node0${h.toString(36)}${Object.keys(j.sessions).length}`;
  j.sessions[id] = user;
  const from = String(b.from ?? url.searchParams.get('from') ?? '/');
  const cookie = { 'Set-Cookie': `${SESSION_COOKIE}=${id}; Path=/; HttpOnly` };
  return asJson ? json(200, { redirect: from.startsWith('/') ? from : '/' }, cookie) : redirect(from.startsWith('/') ? from : '/', cookie);
}

/** /logout: the session ends (and the user's crumb with it). */
export function signOut(j: JenkinsState, req: Request): HttpResult {
  const id = cookies(req)[SESSION_COOKIE];
  if (id && j.sessions?.[id]) {
    delete j.crumbs[j.sessions[id]];
    delete j.sessions[id];
  }
  return redirect('/', { 'Set-Cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0` });
}

/** A job's name and the rest of the path: /job/a/…, /job/a/job/b/… */
function jobPath(parts: string[]): { name: string; rest: string[] } {
  let name = parts[1];
  let rest = parts.slice(2);
  if (rest[0] === 'job' && rest[1]) {
    name = `${name}/${rest[1]}`;
    rest = rest.slice(2);
  }
  return { name, rest };
}

const CRED_PARTS = ['manage', 'credentials', 'store', 'system', 'domain', '_'];
const isCredPath = (parts: string[]) => CRED_PARTS.every((p, i) => parts[i] === p);

/**
 * A browser's GET for a page (`req` undefined), or a UI form POST (`req` given; undefined when the path is not
 * one of the UI's own, so the REST routes answer it).
 */
export function jenkinsWeb(state: SimState, j: JenkinsState, who: Who, url: URL, req?: Request): HttpResult | undefined {
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (req) return post(state, j, who, parts, req);
  const now = state.clock;
  const path = '/' + parts.join('/');
  const user = who.info ? { name: who.user, fullName: who.info.fullName ?? who.user, admin: who.info.admin } : null;
  const page = (data: Record<string, unknown>, status = 200) =>
    json(status, { app: 'jenkins', version: j.version, now, path, query: Object.fromEntries(url.searchParams), user, crumb: who.via === 'session' ? crumbFor(j, who.user) : null, ...data }, { 'Content-Type': PAGE_TYPE });

  if (parts[0] === 'login' || parts[0] === 'loginError') {
    if (user) return redirect(url.searchParams.get('from') ?? '/');
    return page({ page: 'login', title: 'Sign in [Jenkins]', error: parts[0] === 'loginError', from: url.searchParams.get('from') ?? '/', labLogin: j.users.admin?.password === LAB_PASSWORD ? { user: 'admin', password: LAB_PASSWORD } : null });
  }
  if (!canRead(j, who)) return redirect(`/login?from=${encodeURIComponent(url.pathname)}`);
  const notFound = (what = path) => page({ page: 'not-found', title: 'Not Found [Jenkins]', crumbs: [], what }, 404);
  const denied = (msg: string) => page({ page: 'denied', title: 'Access Denied [Jenkins]', crumbs: [], message: msg }, 403);
  try {
    if (!parts.length) return page(dashboardPage(j, now));
    if (parts[0] === 'manage' && parts.length === 1) {
      requireAdmin(j, who);
      return page(managePage(j));
    }
    if (parts[0] === 'manage' && parts[1] === 'credentials') {
      requireAdmin(j, who, 'Credentials/View');
      if (!isCredPath(parts)) return redirect(`/${CRED_PARTS.join('/')}/`);
      const rest = parts.slice(CRED_PARTS.length);
      if (!rest.length) return page(credentialsPage(j));
      if (rest[0] === 'newCredentials') return page(credentialFormPage(j));
      if (rest[0] === 'credential' && rest[1]) return j.credentials[rest[1]] ? page(credentialFormPage(j, rest[1])) : notFound();
      return notFound();
    }
    if (parts[0] === 'computer') {
      if (!parts[1]) return page(nodesPage(j, now));
      return page(nodePage(j, nodeOf(j, parts[1]), now));
    }
    if (parts[0] === 'newJob' || (parts[0] === 'view' && parts[2] === 'newJob')) {
      requireAdmin(j, who, 'Job/Create');
      return page(newItemPage());
    }
    if (parts[0] === 'job' && parts[1]) {
      const { name, rest } = jobPath(parts);
      const t = target(j, name);
      const [a, b] = rest;
      if (!a) return page(jobPage(j, t, now));
      if (a === 'build') return t.job.params.length ? page(paramsPage(t)) : redirect(`/${t.urlPath}`);
      if (a === 'configure') {
        requireAdmin(j, who, 'Job/Configure');
        if (t.parent) return redirect(`/job/${encodeURIComponent(t.parent.name)}/configure`);
        return page(configurePage(j, t));
      }
      if (a === 'indexing' && t.job.type === 'multibranch')
        return page({ page: 'indexing', title: `${t.fullName} Scan Repository Log [Jenkins]`, crumbs: [...jobCrumbs(t), { label: 'Scan Repository Log', href: `/${t.urlPath}indexing/` }], job: { fullName: t.fullName, href: `/${t.urlPath}` }, lines: t.job.indexLog ?? [], indexedAt: t.job.indexedAt ?? null });
      const build = pickBuild(t, a, now);
      if (!build) return notFound();
      if (!/^\d+$/.test(a)) return redirect(`/${t.urlPath}${build.number}/${rest.slice(1).join('/')}`);
      if (!b) return page(buildPage(t, build, now));
      if (b === 'console') return page(consolePage(t, build, consoleAt(build, now), now));
      return notFound();
    }
    return notFound();
  } catch (e) {
    if (e instanceof JenkinsError) return e.status === 403 ? denied(e.message) : e.status === 404 ? notFound(e.message) : page({ page: 'error', title: 'Error [Jenkins]', crumbs: [], message: e.message }, e.status);
    throw e;
  }
}

const str = (v: unknown) => (v === undefined || v === null ? '' : String(v));

function post(state: SimState, j: JenkinsState, who: Who, parts: string[], req: Request): HttpResult | undefined {
  const body = bodyOf(req);
  const isJson = (req.headers?.['content-type'] ?? '').includes('json');
  if (parts[0] === 'createItem' && isJson) {
    requireAdmin(j, who, 'Job/Create');
    const name = str(body.name).trim();
    if (!name) throw new JenkinsError('This field cannot be empty, please enter a valid name');
    if (!/^[\w.-]+$/.test(name)) throw new JenkinsError(`‘${name.match(/[^\w.-]/)?.[0]}’ is an unsafe character`);
    if (j.jobs[name]) throw new JenkinsError(`A job already exists with the name ‘${name}’`);
    const mode = str(body.mode);
    const job: JenkinsJob = { name, type: mode === 'multibranch' ? 'multibranch' : 'pipeline', params: [], builds: [], nextBuild: 1 };
    if (job.type === 'multibranch') {
      job.branches = {};
      job.scriptPath = 'Jenkinsfile';
    }
    j.jobs[name] = job;
    return json(200, { redirect: `/job/${encodeURIComponent(name)}/configure` });
  }
  if (parts[0] === 'job' && parts[1]) {
    const { name, rest } = jobPath(parts);
    if (rest[0] !== 'configSubmit') return undefined;
    const t = target(j, name);
    requireAdmin(j, who, 'Job/Configure');
    if (t.parent) throw new JenkinsError(`${t.fullName} is a branch of a multibranch project: configure ${t.parent.name} instead`);
    const job = t.job;
    job.description = str(body.description) || undefined;
    job.disabled = !!body.disabled;
    if (job.type === 'multibranch') {
      const repo = str(body.repo).trim();
      if (!repo) throw new JenkinsError('Repository HTTPS URL: this field is required');
      job.repo = repo;
      job.scriptPath = str(body.scriptPath).trim() || 'Jenkinsfile';
      scan(state, job, 'index');
      return json(200, { redirect: `/${t.urlPath}indexing/` });
    }
    job.pushTrigger = !!body.pushTrigger;
    const d = (body.definition ?? {}) as Record<string, unknown>;
    if (d.kind === 'scm') {
      const repo = str(d.repo).trim();
      if (!repo) throw new JenkinsError('Repository URL: please enter the Git repository');
      const cred = str(d.credentialsId);
      if (cred && !j.credentials[cred]) throw new JenkinsError(`No such credentials: ${cred}`);
      job.definition = { kind: 'scm', repo, branch: str(d.branch).trim() || '*/main', scriptPath: str(d.scriptPath).trim() || 'Jenkinsfile', credentialsId: cred || undefined };
    } else job.definition = { kind: 'script', script: str(d.script) };
    return json(200, { redirect: `/${t.urlPath}` });
  }
  if (parts[0] === 'computer' && parts[1]) {
    const n = nodeOf(j, parts[1]);
    if (parts[2] === 'toggleOffline') {
      requireAdmin(j, who, n.online ? 'Agent/Disconnect' : 'Agent/Connect');
      const msg = str(body.offlineMessage).trim();
      n.online = !n.online;
      n.offlineReason = n.online ? undefined : `Disconnected by ${who.user}${msg ? ` : ${msg}` : ''}`;
      return json(200, { online: n.online });
    }
    if (parts[2] === 'configSubmit') {
      requireAdmin(j, who, 'Agent/Configure');
      const ex = Number(body.executors);
      if (!Number.isInteger(ex) || ex < 0) throw new JenkinsError('Number of executors: not a non-negative integer');
      if (n.name !== BUILT_IN && ex < 1) throw new JenkinsError('Number of executors: must be at least 1 on an agent');
      n.executors = ex;
      n.labels = str(body.labels).split(/\s+/).filter(Boolean);
      return json(200, { redirect: `/computer/${encodeURIComponent(parts[1])}/` });
    }
    return undefined;
  }
  if (isCredPath(parts)) {
    const rest = parts.slice(CRED_PARTS.length);
    if (rest[0] === 'createCredentials') {
      requireAdmin(j, who, 'Credentials/Create');
      const c = credentialFrom(body);
      if (j.credentials[c.id]) throw new JenkinsError(`This ID is already in use`, 409);
      j.credentials[c.id] = c;
      return json(200, { redirect: `/${CRED_PARTS.join('/')}/` });
    }
    if (rest[0] === 'credential' && rest[1] && (rest[2] === 'updateSubmit' || rest[2] === 'doDelete')) {
      const old = j.credentials[rest[1]];
      if (!old) throw new JenkinsError(`No such credential with id ${rest[1]}`, 404);
      if (rest[2] === 'doDelete') {
        requireAdmin(j, who, 'Credentials/Delete');
        delete j.credentials[rest[1]];
      } else {
        requireAdmin(j, who, 'Credentials/Update');
        j.credentials[old.id] = credentialFrom({ ...body, id: old.id, kind: old.kind }, old);
      }
      return json(200, { redirect: `/${CRED_PARTS.join('/')}/` });
    }
  }
  return undefined;
}

/** A credential from the form; on update, an empty secret field keeps the stored one ("Concealed"). */
function credentialFrom(b: Record<string, unknown>, old?: JenkinsCredential): JenkinsCredential {
  const id = str(b.id).trim() || uuid(b);
  if (!/^[\w.-]+$/.test(id)) throw new JenkinsError('ID: only letters, digits, ‘_’, ‘-’ and ‘.’ are allowed');
  const description = str(b.description) || undefined;
  const keep = (field: string, prev: string | undefined) => (str(b[field]) === '' && prev !== undefined ? prev : str(b[field]));
  switch (str(b.kind)) {
    case 'secretText': {
      const secret = keep('secret', old?.kind === 'secretText' ? old.secret : undefined);
      if (!secret) throw new JenkinsError('Secret: this field is required');
      return { kind: 'secretText', id, description, secret };
    }
    case 'usernamePassword': {
      const username = str(b.username).trim();
      if (!username) throw new JenkinsError('Username: this field is required');
      return { kind: 'usernamePassword', id, description, username, password: keep('password', old?.kind === 'usernamePassword' ? old.password : undefined) };
    }
    case 'sshKey': {
      const username = str(b.username).trim();
      const privateKey = keep('privateKey', old?.kind === 'sshKey' ? old.privateKey : undefined);
      if (!privateKey) throw new JenkinsError('Private Key: enter the key directly');
      return { kind: 'sshKey', id, description, username, privateKey };
    }
    case 'file': {
      const fileName = str(b.fileName).trim() || (old?.kind === 'file' ? old.fileName : '');
      const content = keep('content', old?.kind === 'file' ? old.content : undefined);
      if (!fileName) throw new JenkinsError('File: choose a file');
      return { kind: 'file', id, description, fileName, content };
    }
  }
  throw new JenkinsError(`Unknown kind of credentials: ${str(b.kind)}`);
}

/** Jenkins gives a credential without an ID a random UUID; here one derived from the form. */
function uuid(b: Record<string, unknown>): string {
  let h = 0x9e3779b9;
  for (const c of JSON.stringify(b)) h = Math.imul(h ^ c.charCodeAt(0), 0x85ebca6b) >>> 0;
  const hex = Array.from({ length: 4 }, (_, i) => ((h * (i + 3) + i * 0x27d4eb2f) >>> 0).toString(16).padStart(8, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
