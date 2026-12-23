/** Pull requests in a mission's starting state (`initialState.pullRequests`). */
import type { SimState } from '../state';
import { addReview, openPull } from './pulls';
import { approveMr, openMr } from './mrs';
import { kindOf, nextId } from '../forge';

export interface PullSeed {
  title: string;
  head: string;
  base?: string;
  body?: string;
  author?: string;
  draft?: boolean;
  labels?: string[];
  reviewers?: string[];
  reviews?: { user: string; state: 'APPROVED' | 'CHANGES_REQUESTED' | 'COMMENTED'; body?: string }[];
  comments?: { user: string; body: string }[];
  ageMinutes?: number;
}

export function seedPulls(state: SimState, url: string, pulls: PullSeed[]): void {
  const remote = state.git?.remotes[url];
  if (!remote) throw new Error(`pullRequests: ${url} is not a hosted repository (add it to gitHosted)`);
  const now = state.clock;
  for (const s of pulls) {
    // Opened in the past, so its checks have run by the time the learner arrives.
    state.clock = now - (s.ageMinutes ?? 30) * 60_000;
    const base = s.base ?? ('branch' in remote.head ? remote.head.branch : 'main');
    const spec = { title: s.title, body: s.body ?? '', head: s.head, base, author: s.author ?? 'alex-dev', reviewers: s.reviewers, labels: s.labels };
    const gitlab = kindOf(url) === 'gitlab';
    const pr = gitlab ? openMr(state, url, remote, { ...spec, title: s.draft ? `Draft: ${s.title}` : s.title, seeded: true }) : openPull(state, url, remote, { ...spec, draft: s.draft });
    if (typeof pr === 'string') throw new Error(`pullRequests: ${s.head} → ${base}: ${pr}`);
    state.clock = Math.min(now, state.clock + 5 * 60_000);
    if (gitlab) for (const r of s.reviews ?? []) approveMr(state, pr, r.user);
    else for (const r of s.reviews ?? []) addReview(state, pr, r.user, r.state, r.body ?? '');
    for (const c of s.comments ?? []) pr.comments.push({ id: nextId(state, 2_400_000_000), user: c.user, body: c.body, at: state.clock });
  }
  state.clock = now;
}
