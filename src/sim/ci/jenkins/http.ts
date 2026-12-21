/**
 * Jenkins' HTTP side for curl and the browser: the REST API with Basic auth (a password or a signed-in browser
 * session needs a CSRF crumb on POST, an API token does not), `config.xml`, `consoleText`, the stage view API,
 * the linter endpoint and the CLI jar download. Page models for the web UI come from `web.ts`.
 */
import { wantsPage } from '../../browser';
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { authenticate, createJob, crumbFor, deleteJob, getJobXml, JenkinsError, lint, newToken, requireRead, setDisabled, startBuild, target, updateJob, updateNode, Who, node as nodeOf } from './api';
import { isBuilding, settleJenkins } from './jobs';
import { buildJson, computerJson, computersJson, jobJson, queueJson, rootJson, wfapiDescribe } from './json';
import { nodeXml } from './xml';
import type { JenkinsBuild, JenkinsState } from './types';
import type { Target } from './run';
import { jenkinsWeb, sessionUser, signIn, signOut } from './web';

/** What `curl -O …/jnlpJars/jenkins-cli.jar` saves (the simulated `java -jar` checks for it). */
export const CLI_JAR = 'PK\u0003\u0004 opsipelago jenkins-cli.jar (simulated): run it with java -jar jenkins-cli.jar -s URL -auth user:token COMMAND\n';

/** host:port of the controller's URL. */
export function addressOf(j: JenkinsState): { host: string; port: number } {
  const u = new URL(j.url);
  return { host: u.hostname, port: u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80 };
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): HttpResult => ({ kind: 'response', res: { status, body: JSON.stringify(body) + '\n', headers: { 'Content-Type': 'application/json;charset=utf-8', 'X-Jenkins': '2.479.2', ...headers } } });
const text = (status: number, body: string, type = 'text/plain;charset=utf-8', headers: Record<string, string> = {}): HttpResult => ({ kind: 'response', res: { status, body, headers: { 'Content-Type': type, 'X-Jenkins': '2.479.2', ...headers } } });

/** The path of the request being answered (Jetty's error page shows it). */
let currentUri = '/';
/** Did the page's script ask (Accept: application/json)? Errors and redirects then answer in JSON. */
let currentJson = false;

function errorPage(status: number, message: string, who?: Who): HttpResult {
  const title = { 400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 409: 'Conflict' }[status] ?? 'Error';
  const headers: Record<string, string> = who ? { 'X-You-Are-Authenticated-As': who.user } : {};
  if (status === 401) headers['WWW-Authenticate'] = 'Basic realm="Jenkins"';
  if (currentJson) return json(status, { status, message }, headers);
  return text(status, `<html>\n<head>\n<meta http-equiv="Content-Type" content="text/html;charset=utf-8"/>\n<title>Error ${status} ${title}</title>\n</head>\n<body><h2>HTTP ERROR ${status} ${message}</h2>\n<table>\n<tr><th>URI:</th><td>${currentUri}</td></tr>\n<tr><th>STATUS:</th><td>${status}</td></tr>\n<tr><th>MESSAGE:</th><td>${message}</td></tr>\n</table>\n</body>\n</html>\n`, 'text/html;charset=iso-8859-1', headers);
}

/** A 302 for curl; the page's script gets JSON saying where to go. */
function moved(location: string): HttpResult {
  return currentJson ? json(200, { redirect: location }) : text(302, '', 'text/plain', { Location: location });
}

function basic(req: Request): { user?: string; secret?: string } {
  const h = req.headers?.authorization ?? '';
  const m = /^Basic\s+(\S+)/i.exec(h);
  if (!m) return {};
  let raw = '';
  try {
    raw = atob(m[1]);
  } catch {
    return {};
  }
  const i = raw.indexOf(':');
  return i < 0 ? { user: raw, secret: '' } : { user: raw.slice(0, i), secret: raw.slice(i + 1) };
}

function form(body: string | undefined): URLSearchParams {
  return new URLSearchParams(body ?? '');
}

/** The build a path segment names: a number, or lastBuild / lastSuccessfulBuild / … */
export function pickBuild(t: Target, seg: string, now: number): JenkinsBuild | undefined {
  const builds = t.job.builds;
  const done = builds.filter((b) => !isBuilding(b, now));
  switch (seg) {
    case 'lastBuild':
      return builds[builds.length - 1];
    case 'lastCompletedBuild':
      return done[done.length - 1];
    case 'lastSuccessfulBuild':
      return [...done].reverse().find((b) => b.result === 'SUCCESS' || b.result === 'UNSTABLE');
    case 'lastStableBuild':
      return [...done].reverse().find((b) => b.result === 'SUCCESS');
    case 'lastFailedBuild':
      return [...done].reverse().find((b) => b.result === 'FAILURE');
    case 'lastUnsuccessfulBuild':
      return [...done].reverse().find((b) => b.result !== 'SUCCESS');
  }
  return /^\d+$/.test(seg) ? builds.find((b) => b.number === Number(seg)) : undefined;
}

/** What a build's console shows now: the lines up to the clock while it runs. */
export function consoleAt(b: JenkinsBuild, now: number): string[] {
  if (!isBuilding(b, now) || b.waiting) return b.log;
  const frac = b.durationMs ? Math.max(0, Math.min(1, (now - b.startedAt) / b.durationMs)) : 0;
  return b.log.slice(0, Math.max(1, Math.floor((b.log.length - 1) * frac)));
}

export function jenkinsHttp(state: SimState, req: Request): HttpResult | undefined {
  const j = state.jenkins;
  if (!j || state.context) return undefined;
  const addr = addressOf(j);
  const host = req.host === 'localhost' || req.host === '127.0.0.1' ? null : req.host.toLowerCase();
  if (host !== addr.host || req.port !== addr.port) return undefined;
  settleJenkins(state);
  const url = new URL(req.key);
  currentUri = url.pathname;
  currentJson = (req.headers?.accept ?? '').startsWith('application/json');
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  const q = url.searchParams;
  const now = state.clock;
  let who: Who;
  const cred = basic(req);
  // The sign-in form and sign-out need no crumb (they start or end the session).
  if (parts[0] === 'j_spring_security_check' && req.method === 'POST') return signIn(j, req, url);
  if (parts[0] === 'logout') return signOut(j, req);
  try {
    who = cred.user !== undefined ? authenticate(j, cred.user, cred.secret) : sessionUser(j, req) ?? { user: 'anonymous' };
  } catch (e) {
    return errorPage(401, (e as Error).message);
  }
  // CSRF: a POST signed in with a password (or a browser session) needs the crumb; an API token does not.
  if (req.method === 'POST' && (who.via === 'password' || who.via === 'session')) {
    const crumb = req.headers?.['jenkins-crumb'];
    if (!crumb || crumb !== j.crumbs[who.user]) return errorPage(403, 'No valid crumb was included in the request', who);
  }
  try {
    if (req.method === 'GET' && wantsPage(req.headers)) return jenkinsWeb(state, j, who, url);
    const ui = req.method === 'POST' ? jenkinsWeb(state, j, who, url, req) : undefined;
    if (ui) return ui;
    if (parts[0] === 'jnlpJars' && parts[1] === 'jenkins-cli.jar') return text(200, CLI_JAR, 'application/java-archive');
    if (parts[0] === 'login') return text(200, '<!DOCTYPE html><html><head><title>Sign in [Jenkins]</title></head><body><h1>Sign in to Jenkins</h1><form method="post" action="j_spring_security_check"><input name="j_username"/><input name="j_password" type="password"/><button>Sign in</button></form></body></html>\n', 'text/html;charset=utf-8');
    if (parts[0] === 'whoAmI' && parts[1] === 'api') return json(200, { _class: 'hudson.security.WhoAmI', anonymous: who.user === 'anonymous', authenticated: who.user !== 'anonymous', authorities: who.user === 'anonymous' ? ['anonymous'] : ['authenticated'], name: who.user, toString: `Authentication: ${who.user}` });
    if (parts[0] === 'crumbIssuer' && parts[1] === 'api') {
      requireRead(j, who);
      return json(200, { _class: 'hudson.security.csrf.DefaultCrumbIssuer', crumb: crumbFor(j, who.user), crumbRequestField: 'Jenkins-Crumb' });
    }
    if (parts[0] === 'pipeline-model-converter' && parts[1] === 'validate') {
      if (req.method !== 'POST') return errorPage(405, 'Method Not Allowed', who);
      requireRead(j, who);
      const src = form(req.body).get('jenkinsfile');
      if (src === null) return text(200, 'did not contain the \'jenkinsfile\' parameter\n');
      return text(200, lint(j, src).text);
    }
    if (parts[0] === 'user' && parts[2] === 'descriptorByName' && parts[4] === 'generateNewToken') {
      if (req.method !== 'POST') return errorPage(405, 'Method Not Allowed', who);
      if (who.user !== parts[1]) return errorPage(403, `${who.user} is missing the Overall/Administer permission`, who);
      const name = form(req.body).get('newTokenName') ?? q.get('newTokenName') ?? '';
      const value = newToken(who, name);
      return json(200, { status: 'ok', data: { tokenName: name || 'Token created on ' + new Date(now).toISOString(), tokenUuid: `${value.slice(2, 10)}-${value.slice(10, 14)}-4${value.slice(15, 18)}-8${value.slice(19, 22)}-${value.slice(22, 34)}`, tokenValue: value } });
    }
    if (!parts.length || (parts[0] === 'api' && parts[1] === 'json')) {
      requireRead(j, who);
      if (!parts.length) return text(200, `<!DOCTYPE html><html><head><title>Dashboard [Jenkins]</title></head><body><h1>Dashboard</h1><ul>${Object.keys(j.jobs).sort().map((n) => `<li><a href="job/${n}/">${n}</a></li>`).join('')}</ul></body></html>\n`, 'text/html;charset=utf-8');
      return json(200, rootJson(j, now));
    }
    if (parts[0] === 'queue') {
      requireRead(j, who);
      return json(200, queueJson(j, now));
    }
    if (parts[0] === 'computer') {
      requireRead(j, who);
      if (parts[1] === 'api' || parts.length === 1) return json(200, computersJson(j));
      const n = nodeOf(j, parts[1]);
      if (parts[2] === 'config.xml') {
        if (req.method === 'POST') {
          updateNode(j, who, n.name, req.body ?? '');
          return text(200, '');
        }
        return text(200, nodeXml(n), 'application/xml');
      }
      return json(200, computerJson(n));
    }
    if (parts[0] === 'createItem') {
      if (req.method !== 'POST') return errorPage(405, 'Method Not Allowed', who);
      const name = q.get('name');
      if (!name) return errorPage(400, 'Query parameter \'name\' is required', who);
      createJob(state, who, name, req.body ?? '');
      return text(200, '');
    }
    if (parts[0] === 'job') return jobRoute(state, j, who, req, parts, q, now);
    return errorPage(404, 'Not Found', who);
  } catch (e) {
    if (e instanceof JenkinsError) {
      if (e.status === 403 && who.user === 'anonymous') return errorPage(403, 'Forbidden', who);
      return errorPage(e.status, e.message, who);
    }
    throw e;
  }
}

function jobRoute(state: SimState, j: JenkinsState, who: Who, req: Request, parts: string[], q: URLSearchParams, now: number): HttpResult {
  let name = parts[1];
  let rest = parts.slice(2);
  if (rest[0] === 'job' && rest[1]) {
    name = `${name}/${rest[1]}`;
    rest = rest.slice(2);
  }
  requireRead(j, who);
  const t = target(j, name);
  const post = req.method === 'POST';
  const [a, b, c] = rest;
  if (!a || (a === 'api' && b === 'json')) return json(200, jobJson(j, t, now));
  if (a === 'config.xml') {
    if (post) {
      updateJob(state, who, name, req.body ?? '');
      return text(200, '');
    }
    return text(200, getJobXml(j, who, name), 'application/xml');
  }
  if (a === 'build' || a === 'buildWithParameters') {
    if (!post) return errorPage(405, 'This URL requires POST', who);
    const params: Record<string, string> = {};
    if (a === 'buildWithParameters') {
      for (const [k, v] of q) if (k !== 'delay' && k !== 'token') params[k] = v;
      for (const [k, v] of form(req.body)) params[k] = v;
      if (!t.job.params.length && t.job.type !== 'multibranch') return errorPage(400, `${t.fullName} is not parameterized`, who);
    } else if (t.job.params.length) return errorPage(400, 'Nothing is submitted', who);
    const r = startBuild(state, who, name, params, `Started by user ${who.info?.fullName ?? who.user}`, 5);
    if (r.scanned) return currentJson ? json(200, { scanned: true }) : text(200, '');
    if (currentJson) return json(201, { queueItem: r.item.id, build: r.build.number }, { Location: `${j.url}queue/item/${r.item.id}/` });
    return text(201, '', 'text/plain', { Location: `${j.url}queue/item/${r.item.id}/` });
  }
  if (a === 'indexing' && t.job.type === 'multibranch') return text(200, (t.job.indexLog ?? []).join('\n') + '\n');
  if (a === 'doDelete' && post) {
    deleteJob(j, who, name);
    return moved(t.parent ? `${j.url}job/${encodeURIComponent(t.parent.name)}/` : j.url);
  }
  if ((a === 'disable' || a === 'enable') && post) {
    setDisabled(j, who, name, a === 'disable');
    return moved(`${j.url}${t.urlPath}`);
  }
  if (a === 'wfapi' && b === 'runs') return json(200, [...t.job.builds].reverse().map((x) => wfapiDescribe(t, x, now)));
  const build = pickBuild(t, a, now);
  if (!build) return errorPage(404, 'Not Found', who);
  if (!b || (b === 'api' && c === 'json')) return json(200, buildJson(j, t, build, now));
  if (b === 'consoleText') return text(200, consoleAt(build, now).join('\n') + '\n');
  if (b === 'wfapi' && c === 'describe') return json(200, wfapiDescribe(t, build, now));
  if (b === 'artifact') {
    const path = rest.slice(2).join('/');
    const f = isBuilding(build, now) ? undefined : build.artifacts[path];
    return f === undefined ? errorPage(404, 'Not Found', who) : text(200, f, 'application/octet-stream');
  }
  if (b === 'stop' && post) return errorPage(400, 'opsipelago: stopping builds is not simulated (they finish in simulated time)', who);
  return errorPage(404, 'Not Found', who);
}
