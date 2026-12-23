/**
 * The OpenShift web console (the `console` pods) and the OAuth server's pages (the `oauth-openshift` pods),
 * both behind their routes: signing in goes console → OAuth server → back with a one-time code. The console
 * holds no rights: every page and every button uses the signed-in user's token against the API.
 */
import { PAGE_TYPE, registerWebApp, wantsPage } from '../../browser';
import { asUser, kubeApi, status, StatusError } from '../../headlamp/api';
import { getObj, suffix } from '../../kube/cluster';
import { authorize } from '../../kube/cli/common';
import { isPodReady, reconcile } from '../../kube/controllers';
import { registerPodWeb, setRequester } from '../../kube/extensions';
import { resolveImage } from '../../kube/images';
import { clean } from '../../kube/printers';
import type { Identity } from '../../kube/rbac';
import type { J, KubeState } from '../../kube/types';
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { identityOf, issueToken, KUBEADMIN, signIn, userOfToken } from '../auth';
import { newProject } from '../cli/session';
import { cancelBuild, startBuild } from '../cli/builds';
import { projectsOf } from '../projects';
import { apiServer, appsDomain, consoleUrl } from '../types';
import { can } from '../../headlamp/api';
import { readRepository } from './buildPages';
import { infoOf } from '../../kube/cluster';
import { catalogPage, oauthPage, operatorPage, operatorsPage, subscribePage } from './adminPages';
import { versionNow } from '../admin/upgrade';
import { addPage, bindingFormPage, clusterSettings, detailPage, eventsPage, isPlatform, listPage, moving, navOf, NOT_HERE, overviewPage, routeFormPage, topologyPage } from './pages';

export const SESSION = 'openshift-session-token';
const SSN = 'ssn';
const SHELL = '<!DOCTYPE html>\n<html lang="en" class="no-js">\n<head><base href="/"><meta charset="utf-8"><title>Red Hat OpenShift</title></head>\n<body><noscript>JavaScript must be enabled.</noscript><div id="app"></div></body>\n</html>\n';

const respond = (code: number, body: string, headers: Record<string, string>): HttpResult => ({ kind: 'response', res: { status: code, body, headers } });
const json = (o: unknown, code = 200, headers: Record<string, string> = {}) => respond(code, typeof o === 'string' ? o : JSON.stringify(o), { 'Content-Type': typeof o === 'string' ? 'text/plain; charset=utf-8' : 'application/json', ...headers });
const redirect = (to: string, headers: Record<string, string> = {}) => respond(302, '', { Location: to, ...headers });
const page = (data: J) => respond(200, JSON.stringify({ app: 'openshift-console', ...data }), { 'Content-Type': PAGE_TYPE });
const cookie = (req: Request, name: string) => (req.headers?.cookie ?? '').split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);
const oauthUrl = (ks: KubeState) => `https://oauth-openshift.${appsDomain(ks.openshift!)}`;
const webOf = (ks: KubeState) => (ks.openshift!.web ??= { codes: {}, sso: {}, last: {} });

function bodyOf(req: Request): J {
  try {
    return req.body ? JSON.parse(req.body) : {};
  } catch {
    return {};
  }
}

// ------------------------------------------------------------------ the OAuth server

/** One request to an oauth-openshift pod. */
export function oauthServer(host: SimState, ks: KubeState, req: Request): HttpResult {
  const now = host.clock;
  const url = new URL(req.key);
  const web = webOf(ks);
  const known = web.sso[cookie(req, SSN) ?? ''];
  const kubeadmin = !!getObj(ks, 'Secret', 'kube-system', 'kubeadmin');
  const user = known && (known === KUBEADMIN ? kubeadmin : identityOf(ks, known)) ? known : undefined;
  const providers = [...(kubeadmin ? ['kube:admin'] : []), ...ks.openshift!.oauth.providers.map((p) => p.name)];
  const back = (path: string, params: Record<string, string>) => `${path}?${new URLSearchParams(params)}`;
  if (url.pathname === '/healthz') return json('ok');
  const login = /^\/login\/(.+)$/.exec(url.pathname);
  if (login && req.method === 'POST') {
    const { username = '', password = '' } = bodyOf(req) as { username?: string; password?: string };
    if (!username.trim()) return json({ message: 'Login is required. Please try again.' }, 401);
    const provider = decodeURIComponent(login[1]);
    // Each provider checks its own users: kubeadmin only exists for kube:admin.
    const mine = provider === 'kube:admin' ? username === 'kubeadmin' : username !== 'kubeadmin' && ks.openshift!.oauth.providers.some((p) => p.name === provider && p.users[username]);
    const r = mine ? signIn(ks, username, password, now) : { error: 'unauthorized' as const };
    if ('error' in r) return json({ message: r.error === 'mapping' ? 'Could not create user.' : 'Invalid login or password. Please try again.' }, 401);
    const ssn = suffix(`ssn-${r.user}-${++ks.seq}`, 32);
    web.sso[ssn] = r.user;
    return json({ then: url.searchParams.get('then') || '/oauth/token/request' }, 200, { 'Set-Cookie': `${SSN}=${ssn}; Path=/; HttpOnly; Secure` });
  }
  if (url.pathname === '/oauth/token/display' && req.method === 'POST') {
    if (!user) return json({ message: 'unauthorized' }, 401);
    return json({ token: issueToken(ks, user, now), server: apiServer(ks.openshift!) });
  }
  if (url.pathname === '/logout') {
    delete web.sso[cookie(req, SSN) ?? ''];
    return redirect(url.searchParams.get('then') || '/', { 'Set-Cookie': `${SSN}=; Path=/; Max-Age=0` });
  }
  if (!wantsPage(req.headers)) {
    if (url.pathname === '/oauth/authorize' && !user) return redirect(back('/login', { then: url.pathname + url.search }));
    return respond(200, '<!DOCTYPE html>\n<html><head><title>Log in</title></head><body><div id="app"></div></body></html>\n', { 'Content-Type': 'text/html' });
  }
  const base = { host: 'oauth', version: versionNow(ks) };
  if (url.pathname === '/oauth/authorize') {
    if (!user) return redirect(back('/login', { then: url.pathname + url.search }));
    const code = `sha256~${suffix(`code-${user}-${++ks.seq}`, 43)}`;
    web.codes[code] = user;
    const to = url.searchParams.get('redirect_uri') || `${consoleUrl(ks.openshift!)}/auth/callback`;
    // The code only ever goes to the console: any other address is refused, as for an unregistered client.
    if (!to.startsWith(`${consoleUrl(ks.openshift!)}/auth/callback`)) return json({ error: 'unauthorized_client', error_description: 'The client is not authorized to request a token using this method.' }, 400);
    return redirect(back(to, { code, state: url.searchParams.get('state') ?? '/' }));
  }
  if (url.pathname === '/oauth/token/request') {
    if (!user) return redirect(back('/login', { then: '/oauth/token/request' }));
    return page({ ...base, page: 'token', title: 'Display Token', user });
  }
  if (url.pathname === '/login' || login) {
    const then = url.searchParams.get('then') ?? '/oauth/token/request';
    const provider = login ? decodeURIComponent(login[1]) : providers.length === 1 ? providers[0] : undefined;
    return page({ ...base, page: 'login', title: provider ? 'Log in to your account' : 'Log in', then, providers, provider });
  }
  return respond(404, '404 page not found\n', { 'Content-Type': 'text/plain' });
}

// ------------------------------------------------------------------ the console

/** One API request of the user, with admission plugins seeing who asks (SCCs depend on it). */
function api(host: SimState, ks: KubeState, id: Identity, req: Request, url: URL): HttpResult {
  const path = url.pathname.slice('/api/kubernetes'.length);
  const type = Object.entries(req.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '';
  // The browser helper sends JSON as application/json; the pages name the patch type in the query.
  const patch = url.searchParams.get('patchType');
  setRequester(id);
  try {
    if (path === '/apis/project.openshift.io/v1/projectrequests' && req.method === 'POST') {
      const b = bodyOf(req);
      const args = [String(b.metadata?.name ?? ''), '--skip-config-write', ...(b.displayName ? [`--display-name=${b.displayName}`] : []), ...(b.description ? [`--description=${b.description}`] : [])];
      asUser(host, id, (k) => newProject(k, args));
      return json({ kind: 'Project', apiVersion: 'project.openshift.io/v1', metadata: { name: args[0] } }, 201);
    }
    const isi = /^\/apis\/image\.openshift\.io\/v1\/namespaces\/([^/]+)\/imagestreamimports$/.exec(path);
    if (isi && req.method === 'POST') {
      asUser(host, id, (k) => (authorize(k, 'create', { kind: 'ImageStreamImport', plural: 'imagestreamimports', singular: 'imagestreamimport', apiVersion: 'image.openshift.io/v1', namespaced: true, short: [] }, isi[1]), 0));
      const ref = String(bodyOf(req).image ?? '').trim();
      const r = resolveImage(ks, ref);
      if (!r.ok) return json(status(404, 'NotFound', `Internal error occurred: ${ref}: ${/unauthorized|denied/i.test(r.message ?? '') ? 'unauthorized: access to the requested resource is not authorized' : 'manifest unknown'}`), 404);
      return json({ kind: 'ImageStreamImport', status: { images: [{ status: { status: 'Success' }, ports: r.image.spec.listen ?? [], root: !r.image.spec.user }] } }, 201);
    }
    const act = /^\/apis\/build\.openshift\.io\/v1\/namespaces\/([^/]+)\/(buildconfigs|builds)\/([^/]+)(?:\/(instantiate|clone))?$/.exec(path);
    // Start build and Rebuild are POSTs to a subresource; Cancel build sets status.cancelled.
    if (act && (act[4] ? req.method === 'POST' : req.method === 'PATCH' && act[2] === 'builds' && /cancelled/.test(req.body ?? ''))) {
      const [, ns, , name, sub] = act;
      let made = name;
      asUser(host, id, (k) => {
        const run = !sub ? cancelBuild : startBuild;
        const args = !sub ? [name, '-n', ns] : sub === 'clone' ? ['--from-build', name, '-n', ns, '-o', 'name'] : [name, '-n', ns, '-o', 'name'];
        const code = run({ ...k, out: (t: string) => (made = /build\.build\.openshift\.io\/(\S+)/.exec(t)?.[1] ?? made) } as typeof k, args);
        return code;
      });
      return json(clean(getObj(ks, 'Build', ns, made)!), sub ? 201 : 200);
    }
    const [code, body] = kubeApi(host, id, req.method, path, url.searchParams, req.body ?? '', patch ? `application/${patch}-patch+json` : type);
    return json(body, code);
  } catch (e) {
    if (e instanceof StatusError) return json(status(e.code, e.reason, e.message), e.code);
    throw e;
  } finally {
    setRequester();
  }
}

/** Which project a page is about, from its address: `/k8s/ns/shop/pods`, `/topology/ns/shop`; null = all projects. */
function projectOf(path: string): string | null | undefined {
  if (/\/all-namespaces(\/|$)/.test(path)) return null;
  const m = /\/ns\/([^/]+)/.exec(path) ?? /^\/k8s\/cluster\/projects\/([^/]+)/.exec(path);
  return m ? decodeURIComponent(m[1]) : undefined;
}

function consolePage(host: SimState, ks: KubeState, id: Identity, url: URL): HttpResult {
  const now = host.clock;
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const web = webOf(ks);
  const mine = projectsOf(ks, id).map((p) => p.metadata.name);
  const here = projectOf(path);
  if (here !== undefined) web.last[id.user] = here ?? '';
  const last = web.last[id.user];
  const ns = last && mine.includes(last) ? last : here || undefined;
  const nav = navOf(ks, id, ns);
  const isAdmin = nav[0].items[0].label === 'Overview';
  if (path === '/') return redirect(isAdmin ? '/dashboards' : ns ? `/topology/ns/${ns}` : '/k8s/cluster/projects');
  const base = {
    host: 'console', version: versionNow(ks), path, now: new Date(now).toISOString().replace(/\.\d+Z$/, 'Z'), user: id.user, nav, project: ns, scope: here,
    projects: mine.filter((n) => !isPlatform(n) || n === ns), platformProjects: mine.filter(isPlatform),
    temporary: id.user === KUBEADMIN, tokenUrl: `${oauthUrl(ks)}/oauth/token/request`,
  };
  // Time passes for the whole project, whatever page is open: a rollout goes on after you leave its page.
  const show = (m: J) => page({ ...base, ...m, title: m.title, progressing: !!m.progressing || (['list', 'detail', 'topology', 'events'].includes(m.page) && !!here && can(ks, id, 'list', infoOf('Pod'), here) && moving(ks, here)) });
  const parts = path.split('/').slice(1).map(decodeURIComponent);
  if (NOT_HERE[path]) return show({ page: 'not-here', title: nav.flatMap((s) => s.items).find((i) => i.to === path)?.label ?? 'Not simulated', what: NOT_HERE[path] });
  switch (parts[0]) {
    case 'dashboards':
      return isAdmin ? show(overviewPage(ks, id, now)) : redirect('/k8s/cluster/projects');
    case 'settings':
      if (parts[1] === 'oauth' || (parts[1] === 'idp' && parts[2] === 'htpasswd')) return show(oauthPage(ks, id, parts[1] === 'idp' ? 'htpasswd' : undefined));
      if (parts[1] === 'cluster') return show(clusterSettings(ks, id, parts[2] ?? 'details', now));
      break;
    case 'topology':
      return show(topologyPage(ks, id, here ?? undefined, url.searchParams.get('view') === 'list' ? 'list' : 'graph', now));
    case 'add':
      return show(addPage(ks, id, here ?? undefined, 'add'));
    case 'deploy-image':
      return show(addPage(ks, id, here ?? undefined, 'deploy-image'));
    case 'import':
      return show(addPage(ks, id, here ?? undefined, 'import-git'));
    case 'catalog':
      return show(catalogPage(ks, id, here ?? undefined, url.searchParams.get('selected')));
    case 'operatorhub':
      if (parts[1] === 'subscribe') return show(subscribePage(ks, id, url.searchParams.get('pkg'), mine));
      break;
    case 'installed-operators':
      if (here && parts[3]) return show(operatorPage(ks, id, here, parts[3], parts[4], now));
      return show(operatorsPage(ks, id, here ?? undefined, now));
    case 'command-line-tools':
      return show({ page: 'tools', title: 'Command Line Tools' });
    case 'k8s': {
      const cluster = parts[1] === 'cluster';
      const rest = cluster ? parts.slice(2) : parts[1] === 'ns' ? parts.slice(3) : parts[1] === 'all-namespaces' ? parts.slice(2) : [];
      const [plural, name, tab = 'details'] = rest;
      const scope = parts[1] === 'ns' ? parts[2] : undefined;
      if (!plural) break;
      if (plural === 'import') return show(addPage(ks, id, scope, 'import-yaml'));
      if (plural === 'events') return show(eventsPage(ks, id, scope, now));
      if (plural === 'routes' && scope && (name === '~new' || tab === 'form')) return show(routeFormPage(ks, id, scope, name === '~new' ? undefined : name));
      if (plural === 'rolebindings' && name === '~new') return show(bindingFormPage(ks, id, scope));
      if (!name) return show(listPage(ks, id, plural, scope, url.searchParams.get('platform') === '1', now));
      return show(detailPage(ks, id, plural, scope, name, tab, now, url.searchParams.get('task')));
    }
  }
  return show({ page: 'not-found', title: 'Page Not Found (404)' });
}

/** One request to a console pod. */
export function consoleServer(host: SimState, ks: KubeState, req: Request): HttpResult {
  const url = new URL(req.key);
  const path = url.pathname;
  const web = webOf(ks);
  if (path === '/health') return json('ok');
  const token = cookie(req, SESSION);
  const id = token ? userOfToken(ks, token, host.clock) : undefined;
  if (path === '/auth/callback') {
    const code = url.searchParams.get('code') ?? '';
    const user = web.codes[code];
    delete web.codes[code];
    if (!user) return redirect('/auth/login');
    const to = url.searchParams.get('state') ?? '/';
    return redirect(/^\/(?!\/)/.test(to) ? to : '/', { 'Set-Cookie': `${SESSION}=${issueToken(ks, user, host.clock)}; Path=/; HttpOnly; Secure` });
  }
  const start = (state: string) => redirect(`${oauthUrl(ks)}/oauth/authorize?${new URLSearchParams({ client_id: 'console', redirect_uri: `${consoleUrl(ks.openshift!)}/auth/callback`, response_type: 'code', scope: 'user:full', state })}`);
  if (path === '/auth/login') return start('/');
  if (path.startsWith('/api/')) {
    if (!id) return json(status(401, 'Unauthorized', 'Unauthorized'), 401);
    if (path === '/api/console/logout' && req.method === 'POST') {
      delete ks.openshift!.tokens[token!];
      return json({ next: `${oauthUrl(ks)}/logout?then=${encodeURIComponent(consoleUrl(ks.openshift!) + '/')}` }, 200, { 'Set-Cookie': `${SESSION}=; Path=/; Max-Age=0` });
    }
    if (path === '/api/console/version') return json({ version: versionNow(ks) });
    // The form asks what is behind a Git URL (the real console asks the Git host's API).
    if (path === '/api/console/git') return json(readRepository(host, url.searchParams.get('url') ?? '', url.searchParams.get('ref') ?? '', url.searchParams.get('dir') ?? ''));
    if (path.startsWith('/api/kubernetes/')) return api(host, ks, id, req, url);
    return json('not found', 404);
  }
  if (!wantsPage(req.headers)) return respond(200, SHELL, { 'Content-Type': 'text/html; charset=utf-8' });
  if (!id) return start(path + url.search);
  return consolePage(host, ks, id, url);
}

/** Wire both servers into the cluster network and the console into the browser's bookmarks. */
export function wireOpenShiftConsole(): void {
  registerPodWeb((host, ks, pod, port, req) => {
    if (!ks.openshift) return undefined;
    const which = pod.metadata.namespace === 'openshift-console' && port === 8443 ? consoleServer : pod.metadata.namespace === 'openshift-authentication' && port === 6443 ? oauthServer : undefined;
    if (!which || !isPodReady(pod)) return undefined;
    reconcile(host);
    return which(host, ks, req);
  });
  registerWebApp({ id: 'openshift-console', title: 'OpenShift', icon: '🧩', homes: (state) => (state.kube?.openshift ? [`${consoleUrl(state.kube.openshift)}/`] : []) });
}
