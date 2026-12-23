/**
 * The simulated GitLab on the web: https://gitlab.com serves page models for the browser (an HTML shell for curl)
 * and its REST API under /api/v4 (`rest.ts`), which the pages' buttons call. Only the hosted GitLab projects of
 * the starting state exist; the learner is signed in as `student`, a maintainer. Code pages share GitHub's models.
 */
import { PAGE_TYPE, registerWebApp, wantsPage } from '../../browser';
import { registerHttpProvider, type HttpResult, type Request } from '../../net';
import type { SimState } from '../../state';
import { findPull } from '../pulls';
import { settleMrs } from '../mrs';
import { blobPage, branchesPage, commitPage, commitsPage, splitRef, treePage } from '../web/code';
import { defaultBranch, type RepoCtx } from '../web/common';
import { GL_HOST, GL_USER, GL_WEB_TOKEN, gitlabProjects, projectCtx } from './common';
import { dashboardPage, environmentPage, environmentsPage, jobPage, jobsPage, MR_TABS, mrPage, mrsPage, newMrPage, newPipelinePage, pipelinePage, pipelinesPage, SETTINGS, settingsPage } from './pages';
import { gitlabApi } from './rest';

type J = Record<string, unknown>;

const SHELL = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>GitLab</title><meta name="viewport" content="width=device-width, initial-scale=1"></head>\n<body><div id="js-app"></div><noscript>JavaScript is required to use this site.</noscript></body></html>\n';
const html = (status = 200): HttpResult => ({ kind: 'response', res: { status, body: SHELL, headers: { 'Content-Type': 'text/html; charset=utf-8' } } });
const redirect = (to: string, status = 302): HttpResult => ({ kind: 'response', res: { status, body: `<html><body>You are being <a href="${to}">redirected</a>.</body></html>`, headers: { Location: to, 'Content-Type': 'text/html; charset=utf-8' } } });

function page(state: SimState, data: J, status = 200): HttpResult {
  const body = { app: 'gitlab', user: GL_USER, api: `https://${GL_HOST}/api/v4`, token: GL_WEB_TOKEN, now: state.clock, ...data };
  return { kind: 'response', res: { status, body: JSON.stringify(body), headers: { 'Content-Type': PAGE_TYPE } } };
}

function route(c: RepoCtx, parts: string[], q: URLSearchParams): J | string | null {
  const [section, ...rest] = parts;
  const def = defaultBranch(c.remote);
  if (!section) return c.remote.heads[def] ? treePage(c, def, c.remote.heads[def], '') : { page: 'empty', title: c.slug, repo: { owner: c.owner, name: c.name, slug: c.slug, tab: 'code' }, cloneUrl: c.url };
  const at = (path: string) => `/${c.slug}/-/${path}`;
  switch (section) {
    case 'tree':
    case 'blob': {
      const hit = splitRef(c, rest);
      return hit && (section === 'tree' ? treePage : blobPage)(c, hit.ref, hit.sha, hit.path);
    }
    case 'commits': {
      const hit = rest.length ? splitRef(c, rest) : { ref: def, sha: c.remote.heads[def], path: '' };
      return hit?.sha ? commitsPage(c, hit.ref, hit.sha, hit.path) : null;
    }
    case 'commit': {
      const sha = rest[0]?.length >= 7 && Object.keys(c.remote.objects.commits).find((s) => s.startsWith(rest[0]));
      return sha ? commitPage(c, sha) : null;
    }
    case 'branches':
      return branchesPage(c);
    case 'merge_requests': {
      if (!rest.length) return mrsPage(c, q);
      if (rest[0] === 'new') return newMrPage(c, q);
      const mr = findPull(c.repo, Number(rest[0]));
      const tab = rest[1] ?? 'overview';
      return mr && (MR_TABS as readonly string[]).includes(tab) ? mrPage(c, mr, tab) : null;
    }
    case 'pipelines': {
      if (!rest.length) return pipelinesPage(c, q);
      if (rest[0] === 'new') return newPipelinePage(c, q);
      const run = c.repo.runs.find((r) => String(r.id) === rest[0]);
      const tab = rest[1] ?? 'graph';
      return run && ['graph', 'builds', 'failures'].includes(tab) ? pipelinePage(c, run, tab) : null;
    }
    case 'jobs': {
      if (!rest.length) return jobsPage(c, q);
      for (const run of c.repo.runs) {
        const job = run.jobs.find((j) => String(j.id) === rest[0]);
        if (job) return jobPage(c, run, job);
      }
      return null;
    }
    case 'environments':
      return rest.length ? environmentPage(c, Number(rest[0])) : environmentsPage(c);
    case 'settings':
      if (!rest.length) return at('settings/ci_cd');
      return (SETTINGS as readonly string[]).includes(rest[0]) ? settingsPage(c, rest[0]) : null;
  }
  return null;
}

/** One request to gitlab.com (already on https). */
export function gitlabWeb(state: SimState, req: Request): HttpResult {
  const url = new URL(req.key);
  const path = decodeURIComponent(url.pathname).replace(/\/+$/, '');
  if (path === '/api/v4' || path.startsWith('/api/v4/')) return gitlabApi(state, req);
  // "/group/project/-/pipelines/1": the part before "/-/" is the project's full path.
  const [before, after = ''] = path.split(/\/-(?:\/|$)/, 2);
  const slug = before.replace(/^\//, '').replace(/\.git$/, '');
  const sign = slug === 'users/sign_in' || slug === '';
  // Private projects look missing to anyone who isn't signed in: curl is sent to the sign-in page, as GitLab does.
  if (!wantsPage(req.headers)) return sign ? html() : redirect(`https://${GL_HOST}/users/sign_in`);
  settleMrs(state);
  if (slug === '') return page(state, dashboardPage(state));
  if (sign) return redirect('/');
  const missing = page(state, { page: 'not-found', title: 'Not Found', what: slug }, 404);
  const c = projectCtx(state, slug);
  if (!c) return missing;
  if (c.slug !== slug) return redirect(`/${c.slug}${after ? `/-/${after}` : ''}${url.search}`, 301);
  const hit = route(c, after.split('/').filter(Boolean), url.searchParams);
  return !hit ? missing : typeof hit === 'string' ? redirect(hit) : page(state, hit);
}

/** Requests to gitlab.com from the workstation (while it has hosted GitLab projects). */
export function wireGitlabWeb(): void {
  registerHttpProvider((state, req): HttpResult | undefined => {
    const host = req.host.toLowerCase();
    if (host !== GL_HOST && host !== `www.${GL_HOST}`) return undefined;
    if (state.context || !gitlabProjects(state).length) return undefined;
    if (req.port === 80) return redirect(req.key.replace(/^http:\/\/(www\.)?/, 'https://'), 301);
    if (host !== GL_HOST) return redirect(req.key.replace('://www.', '://'), 301);
    return gitlabWeb(state, req);
  }, 2);
  registerWebApp({ id: 'gitlab', title: 'GitLab', icon: '⛓️', homes: (state) => (!state.context && gitlabProjects(state).length ? [`https://${GL_HOST}/`] : []) });
}
