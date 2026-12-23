/** Shared pieces of the simulated GitLab on the web (gitlab.com pages and its REST API under /api/v4). */
import { findBySlug, forgeRepo, isHosted, kindOf, slugOf } from '../../forge';
import type { SimState } from '../../state';
import type { RepoCtx } from '../web/common';
import { GL_USER } from '../mrs';

export const GL_HOST = 'gitlab.com';
export { GL_USER };

/** The token the pages' script sends (the browser is signed in as the learner). */
export const GL_WEB_TOKEN = 'opsipelago_gitlab_session_student';

/** A hosted GitLab project by its full path (groups may be nested), case-insensitive. */
export function projectCtx(state: SimState, path: string): RepoCtx | null {
  const hit = findBySlug(state, path.replace(/\.git$/, ''), 'gitlab');
  if (!hit) return null;
  const slug = slugOf(hit.url);
  const i = slug.lastIndexOf('/');
  return { state, url: hit.url, remote: hit.remote, repo: forgeRepo(state, hit.url), owner: slug.slice(0, i), name: slug.slice(i + 1), slug, now: state.clock };
}

export function gitlabProjects(state: SimState): string[] {
  return Object.keys(state.git?.remotes ?? {}).filter((u) => isHosted(u) && kindOf(u) === 'gitlab' && u.startsWith(`https://${GL_HOST}/`));
}

/** A project's numeric id: stable, made from its path. */
export function projectId(slug: string): number {
  let h = 7;
  for (const ch of slug.toLowerCase()) h = (h * 31 + ch.charCodeAt(0)) % 9_000_000;
  return 50_000_000 + h;
}

export interface EnvRow {
  id: number;
  name: string;
}

/** Environments in the order they first got a deployment (or were defined in the starting state). */
export function environmentsOf(c: RepoCtx): EnvRow[] {
  const names = new Set([...Object.keys(c.repo.environments), ...(c.repo.deployments ?? []).filter((d) => d.startedAt <= c.now).map((d) => d.environment)]);
  return [...names].map((name, i) => ({ id: i + 1, name }));
}
