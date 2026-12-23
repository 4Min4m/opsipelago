/** Shared pieces of the simulated GitHub on the web (github.com pages and api.github.com). */
import { findBySlug, forgeRepo, isHosted, kindOf, slugOf } from '../../forge';
import type { BranchProtection, ForgeRepo } from '../../forge/types';
import type { Repo } from '../../git/types';
import type { SimState } from '../../state';
import { GH_USER } from '../ghpr';
import { isProtectedRef } from '../gitlab';
import { protectionFor } from '../pulls';

export const WEB_HOST = 'github.com';
export const API_HOST = 'api.github.com';
export { GH_USER };

/** The token the web UI's script sends to api.github.com (the browser is signed in as the learner). */
export const WEB_TOKEN = 'opsipelago_web_session_student';

export interface RepoCtx {
  state: SimState;
  url: string;
  remote: Repo;
  repo: ForgeRepo;
  owner: string;
  name: string;
  slug: string;
  now: number;
}

/** A hosted GitHub repository by owner and name (case-insensitive, as GitHub). */
export function repoCtx(state: SimState, owner: string, name: string): RepoCtx | null {
  const hit = findBySlug(state, `${owner}/${name}`, 'github');
  if (!hit) return null;
  const slug = slugOf(hit.url);
  const [o, n] = slug.split('/');
  return { state, url: hit.url, remote: hit.remote, repo: forgeRepo(state, hit.url), owner: o, name: n, slug, now: state.clock };
}

/** Every hosted GitHub repository on this machine's network. */
export function githubRepos(state: SimState): string[] {
  return Object.keys(state.git?.remotes ?? {}).filter((u) => isHosted(u) && kindOf(u) === 'github' && /^https?:\/\/github\.com\//.test(u));
}

export function defaultBranch(remote: Repo): string {
  if ('branch' in remote.head && remote.heads[remote.head.branch]) return remote.head.branch;
  return remote.heads.main ? 'main' : Object.keys(remote.heads)[0] ?? 'main';
}

/** Branch rules, including the plain "protected" branches of older starting states (pull requests required). */
export function rulesOf(c: RepoCtx): Record<string, BranchProtection> {
  const out: Record<string, BranchProtection> = {};
  for (const b of c.remote.protectedBranches ?? []) out[b] = { requirePullRequest: true };
  return { ...out, ...(c.repo.protection ?? {}) };
}

export function ruleFor(c: RepoCtx, branch: string): BranchProtection | undefined {
  if (c.repo.kind === 'gitlab') return isProtectedRef(c.repo, c.remote, branch) ? {} : undefined;
  return protectionFor(c.repo, branch) ?? (c.remote.protectedBranches?.includes(branch) ? { requirePullRequest: true } : undefined);
}

export const shortSha = (sha: string) => sha.slice(0, 7);
