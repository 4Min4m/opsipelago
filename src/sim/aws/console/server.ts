/**
 * The AWS Management Console at https://console.aws.amazon.com. Sign-in (account, IAM user name, password from
 * the user's login profile), sessions (a cookie, 12 hours), Switch role, and the pages as page models. Every
 * action a page takes is one AWS API call through `invoke`, as the signed-in user or role: the same handlers,
 * IAM decisions, errors and bills as the aws CLI. curl gets a redirect to the sign-in page or the HTML shell.
 */
import { PAGE_TYPE, registerWebApp, wantsPage } from '../../browser';
import { registerHttpProvider, type HttpResult, type Request } from '../../net';
import type { CommandContext } from '../../shell/types';
import { homeOf, identityOf } from '../../shell/identity';
import { writeZip } from '../../commands/linux/zip';
import type { SimState } from '../../state';
import { Vfs } from '../../vfs/vfs';
import { AwsError, REGIONS, type Caller } from '../api';
import { CliError, invoke } from '../cli';
import { assumeRole, checkPassword } from '../iamcli';
import { catchUp } from '../monitor';
import { wireSnsLinks } from '../snslinks';
import { tidyRds } from '../rds';
import { buildPage, type ConsolePage } from './pages';
import { consoleOf, COOKIE, SESSION_MS, type ConsoleSession } from './session';

export const CONSOLE_HOST = 'console.aws.amazon.com';
export const CONSOLE_HOME = `https://${CONSOLE_HOST}/console/home`;
const BAD_LOGIN = 'Your authentication information is incorrect. Please try again.';
const BAD_ROLE = 'Invalid information in one or more fields. Check your information or contact your administrator.';

type Res = HttpResult;
const json = (status: number, data: unknown, headers: Record<string, string> = {}): Res => ({ kind: 'response', res: { status, body: JSON.stringify(data), headers: { 'Content-Type': 'application/json', ...headers } } });
const redirect = (to: string, status = 302, headers: Record<string, string> = {}): Res => ({ kind: 'response', res: { status, body: '', headers: { Location: to, ...headers } } });
const pageRes = (p: ConsolePage): Res => ({ kind: 'response', res: { status: 200, body: JSON.stringify(p), headers: { 'Content-Type': PAGE_TYPE } } });
const SHELL = '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><title>AWS Management Console</title></head>\n<body><div id="app"></div><noscript>You must enable JavaScript to use the AWS Management Console.</noscript></body></html>\n';
const html = (): Res => ({ kind: 'response', res: { status: 200, body: SHELL, headers: { 'Content-Type': 'text/html; charset=utf-8' } } });

const cookies = (req: Request): Record<string, string> =>
  Object.fromEntries((req.headers?.cookie ?? '').split(';').map((c) => c.trim().split('=')).filter((p) => p.length >= 2 && p[0]).map(([k, ...v]) => [k, v.join('=')]));
const setCookie = (id: string) => ({ 'Set-Cookie': `${COOKIE}=${id}; Path=/; Secure; HttpOnly; SameSite=Lax` });
const clearCookie = { 'Set-Cookie': `${COOKIE}=; Path=/; Max-Age=0` };

/** The learner's shell context, for API options such as `file://` paths and downloads. */
export function learnerCtx(state: SimState, args: string[] = []): CommandContext {
  const vfs = new Vfs(state.fs, identityOf(state), () => state.clock);
  const home = homeOf(state);
  return {
    name: 'aws-console',
    args,
    stdin: '',
    stdoutIsTTY: false,
    env: {},
    state,
    vfs,
    out() {},
    err() {},
    note() {},
    resolve: (p) => (p === '~' ? home : p.startsWith('/') ? p : p.startsWith('~/') ? `${home}/${p.slice(2)}` : `${home}/${p}`),
    shell: undefined as unknown as CommandContext['shell'],
  };
}

/** The signed-in session for a request (expired or unknown sessions are dropped). */
export function sessionOf(state: SimState, req: Request): ConsoleSession | undefined {
  const aws = state.aws;
  if (!aws) return undefined;
  const id = cookies(req)[COOKIE];
  const con = consoleOf(aws);
  const s = id ? con.sessions[id] : undefined;
  if (!s) return undefined;
  if (s.expires <= state.clock || !aws.users[s.user]) {
    delete con.sessions[s.id];
    return undefined;
  }
  return s;
}

export const callerOf = (state: SimState, s: ConsoleSession, region = s.region): Caller => ({ aws: state.aws!, user: s.user, region, state, ...(s.role ? { role: { name: s.role.name, session: s.role.session } } : {}) });

/** One API call as the session, the console's way: the result, or the error the page shows. */
export type CallResult = { result: unknown } | { error: { code: string; message: string } };
export function consoleCall(state: SimState, c: Caller, svc: string, op: string, params: Record<string, string | string[] | boolean | number> = {}, args: string[] = []): CallResult {
  try {
    return { result: invoke(c, svc, op, params, learnerCtx(state, args)) ?? {} };
  } catch (e) {
    if (e instanceof AwsError) return { error: { code: e.code, message: e.message } };
    if (e instanceof CliError) return { error: { code: 'ValidationError', message: e.message.trim().replace(/^aws: error: /, '') } };
    if (e instanceof SyntaxError) return { error: { code: 'MalformedInput', message: `Invalid JSON: ${e.message}` } };
    throw e;
  }
}

/** Monitoring, RDS and Auto Scaling catch up before the console answers (as before every CLI call). */
function catchUpAll(state: SimState): void {
  if (!state.aws) return;
  catchUp(state, state.aws);
  tidyRds(state, state.aws);
}

function newSession(state: SimState, user: string, mustChange: boolean): ConsoleSession {
  const con = consoleOf(state.aws!);
  con.seq = (con.seq ?? 0) + 1;
  const id = `${(state.clock / 1000).toString(16).replace('.', '')}${con.seq.toString(16).padStart(6, '0')}c0n5`;
  const s: ConsoleSession = { id, user, region: 'us-east-1', created: state.clock, expires: state.clock + SESSION_MS, recent: [], ...(mustChange ? { mustChange: true } : {}) };
  con.sessions[id] = s;
  return s;
}

const bodyOf = (req: Request): Record<string, unknown> => {
  try {
    const v = JSON.parse(req.body ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** The account the sign-in form names: the 12-digit id (dashes allowed). */
const sameAccount = (state: SimState, v: string) => v.replace(/-/g, '') === state.aws!.account;

function api(state: SimState, req: Request, path: string, params: URLSearchParams): Res {
  const aws = state.aws!;
  const b = bodyOf(req);
  if (path === '/api/signin' && req.method === 'POST') {
    const user = aws.users[str(b.username)];
    if (!sameAccount(state, str(b.account)) || !user?.login || user.login.password !== String(b.password ?? '')) return json(401, { message: BAD_LOGIN });
    const s = newSession(state, user.name, user.login.reset);
    const to = str(b.redirect).startsWith('/') && !str(b.redirect).startsWith('//') ? str(b.redirect) : '/console/home';
    return json(200, { redirect: s.mustChange ? `/signin/change-password?redirect_uri=${encodeURIComponent(to)}` : to }, setCookie(s.id));
  }
  const s = sessionOf(state, req);
  if (!s) return json(401, { message: 'Your session has expired. Please sign in again.' });
  if (path === '/api/change-password' && req.method === 'POST') {
    const u = aws.users[s.user];
    if (!u.login || u.login.password !== String(b.oldPassword ?? '')) return json(400, { message: 'The old password is incorrect.' });
    if (String(b.newPassword) !== String(b.confirmPassword)) return json(400, { message: 'The passwords you entered do not match.' });
    if (String(b.newPassword) === u.login.password) return json(400, { message: 'The new password must be different from the old password.' });
    try {
      checkPassword(String(b.newPassword ?? ''), 'ChangePassword');
    } catch (e) {
      return json(400, { message: (e as Error).message });
    }
    u.login = { ...u.login, password: String(b.newPassword), reset: false };
    delete s.mustChange;
    return json(200, { redirect: '/console/home' });
  }
  if (path === '/api/signout' && req.method === 'POST') {
    delete consoleOf(aws).sessions[s.id];
    return json(200, { redirect: '/signin' }, clearCookie);
  }
  if (s.mustChange) return json(403, { message: 'You must change your password before you continue.' });
  if (path === '/api/region' && req.method === 'POST') {
    const r = str(b.region);
    if (!REGIONS.includes(r)) return json(400, { message: `Unknown region ${r}` });
    s.region = r;
    return json(200, { region: r });
  }
  if (path === '/api/switchrole' && req.method === 'POST') {
    const account = str(b.account).replace(/-/g, '');
    const role = str(b.role);
    const display = str(b.display) || `${role} @ ${account}`;
    if (s.role) return json(400, { message: 'Switch back to your IAM user before you switch to another role.' });
    if (account !== aws.account || !role) return json(400, { message: BAD_ROLE });
    try {
      assumeRole(callerOf(state, s), `arn:aws:iam::${account}:role/${role}`, s.user, 'AssumeRole');
    } catch {
      return json(400, { message: BAD_ROLE });
    }
    s.role = { name: role, session: s.user, display, ...(str(b.color) ? { color: str(b.color) } : {}) };
    const con = consoleOf(aws);
    con.roleHistory = [{ account, role, display, color: s.role.color }, ...(con.roleHistory ?? []).filter((h) => h.role !== role)].slice(0, 5);
    return json(200, { redirect: '/console/home' });
  }
  if (path === '/api/switchback' && req.method === 'POST') {
    delete s.role;
    return json(200, { redirect: '/console/home' });
  }
  if (path === '/api/call' && req.method === 'POST') {
    catchUpAll(state);
    const region = REGIONS.includes(str(b.region)) ? str(b.region) : s.region;
    const params = { ...((b.params ?? {}) as Record<string, string>) };
    // Lambda's code editor sends source files; the browser packs them into the deployment package.
    if (b.files && typeof b.files === 'object') params['zip-file'] = writeZip(Object.entries(b.files as Record<string, unknown>).map(([p, content]) => ({ path: p, content: String(content), mode: 0o644, mtime: state.clock })));
    const r = consoleCall(state, callerOf(state, s, region), str(b.service), str(b.op), params);
    return 'error' in r ? json(400, { code: r.error.code, message: r.error.message }) : json(200, r.result);
  }
  // The browser saves a file in ~/Downloads (a key pair's .pem, an access key's .csv, an S3 object).
  if (path === '/api/download' && req.method === 'POST') {
    const name = str(b.name).replace(/[/\\]/g, '_');
    if (!name) return json(400, { message: 'No file name' });
    const ctx = learnerCtx(state);
    const dir = ctx.resolve('~/Downloads');
    if (str(b.bucket)) {
      ctx.vfs.mkdir(dir, { parents: true });
      const r = consoleCall(state, callerOf(state, s), 's3api', 'get-object', { bucket: str(b.bucket), key: str(b.key) }, [`${dir}/${name}`]);
      return 'error' in r ? json(400, r.error) : json(200, { path: `${dir}/${name}` });
    }
    ctx.vfs.mkdir(dir, { parents: true });
    ctx.vfs.writeFile(`${dir}/${name}`, String(b.content ?? ''));
    return json(200, { path: `${dir}/${name}` });
  }
  // The file dialog of an upload: the learner's files.
  if (path === '/api/files' && req.method === 'GET') {
    const ctx = learnerCtx(state);
    const dir = ctx.resolve(params.get('dir') || '~');
    try {
      const entries = ctx.vfs.readdir(dir).filter((n) => !n.startsWith('.')).map((n) => {
        const p = dir === '/' ? `/${n}` : `${dir}/${n}`;
        const isDir = ctx.vfs.isDir(p);
        return { name: n, path: p, dir: isDir, size: isDir ? 0 : ctx.vfs.readFile(p).length };
      });
      return json(200, { dir, parent: dir === '/' ? null : dir.replace(/\/[^/]+$/, '') || '/', entries });
    } catch (e) {
      return json(400, { message: (e as Error).message });
    }
  }
  return json(404, { message: 'Not Found' });
}

/** Handle a request to the console host (already on https). */
export function handleConsole(state: SimState, req: Request): Res {
  const url = new URL(req.key.replace(/^http:/, 'https:'));
  const path = url.pathname.replace(/\/+$/, '') || '/';
  if (path.startsWith('/api/')) return api(state, req, path, url.searchParams);
  if (path === '/') return redirect('/console/home');
  const s = sessionOf(state, req);
  const browser = wantsPage(req.headers);
  if (path === '/signin' || path === '/signin/change-password') {
    if (path === '/signin' && s && !s.mustChange) return redirect(url.searchParams.get('redirect_uri') || '/console/home');
    if (path === '/signin/change-password' && !s) return redirect('/signin');
    if (!browser) return html();
    const con = consoleOf(state.aws!);
    return pageRes({
      app: 'aws-console',
      title: path === '/signin' ? 'Sign in as IAM user' : 'Change password',
      page: path === '/signin' ? 'signin' : 'change-password',
      account: state.aws!.account,
      redirect: url.searchParams.get('redirect_uri') ?? '/console/home',
      prefill: url.searchParams.get('account') ?? '',
      ...(path === '/signin' && con.lab && state.aws!.users[con.lab.user]?.login?.password === con.lab.password ? { lab: con.lab } : {}),
      ...(s ? { user: s.user } : {}),
    } as ConsolePage);
  }
  if (!s) return redirect(`/signin?redirect_uri=${encodeURIComponent(path + url.search)}`);
  if (s.mustChange) return redirect(`/signin/change-password?redirect_uri=${encodeURIComponent(path + url.search)}`);
  if (!browser) return html();
  // The region in the address wins, as in the real console's ?region= parameter.
  const asked = url.searchParams.get('region');
  if (asked && REGIONS.includes(asked)) s.region = asked;
  catchUpAll(state);
  return pageRes(buildPage(state, s, path, url.searchParams));
}

/** Requests to console.aws.amazon.com and the sign-in hosts, from the workstation. */
export function wireConsole(): void {
  wireSnsLinks();
  registerHttpProvider((state, req): HttpResult | undefined => {
    if (state.context || !state.aws) return undefined;
    const host = req.host.toLowerCase();
    const signin = /^(?:([a-z0-9-]+)\.)?signin\.aws\.amazon\.com$/.exec(host);
    const regional = /^([a-z0-9-]+)\.console\.aws\.amazon\.com$/.exec(host);
    if (!signin && !regional && host !== CONSOLE_HOST && host !== 'aws.amazon.com' && host !== 'www.aws.amazon.com') return undefined;
    if (host === 'aws.amazon.com' || host === 'www.aws.amazon.com') return req.path.startsWith('/console') ? redirect(CONSOLE_HOME, 301) : undefined;
    if (signin) return redirect(`https://${CONSOLE_HOST}/signin${signin[1] ? `?account=${encodeURIComponent(signin[1])}` : ''}`);
    if (req.port === 80) return redirect(req.key.replace(/^http:/, 'https:'), 301);
    if (regional) {
      const u = new URL(req.key.replace(/^http:/, 'https:'));
      if (REGIONS.includes(regional[1]) && !u.searchParams.has('region')) u.searchParams.set('region', regional[1]);
      return redirect(`https://${CONSOLE_HOST}${u.pathname}${u.search}`, 301);
    }
    return handleConsole(state, req);
  }, 2);
  registerWebApp({ id: 'aws-console', title: 'AWS Console', icon: '☁️', homes: (state) => (state.aws && !state.context ? [CONSOLE_HOME] : []) });
}
