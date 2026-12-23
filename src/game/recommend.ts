/**
 * Personal recommendations, computed locally from what went wrong so far: hints taken, failed
 * checks, broken guards and failed recall challenges per mission. Nothing leaves the browser.
 */
import type { ProgressState, Struggle } from './progress';
import type { LessonMeta } from './types';

/** How much a mission still needs practice: mistakes weigh more than hints; clean recalls wear it down. */
export function struggleScore(s: Struggle | undefined): number {
  if (!s) return 0;
  return Math.max(0, s.hints + s.failedChecks + 2 * s.mistakes + 3 * s.failedReviews - 2 * s.cleanReviews);
}

/** "2 hints, 3 failed checks" */
export function struggleText(s: Struggle): string {
  const part = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  return [
    ...part(s.hints, 'hint', 'hints'),
    ...part(s.failedChecks, 'failed check', 'failed checks'),
    ...part(s.mistakes, 'lost heart', 'lost hearts'),
    ...part(s.failedReviews, 'failed recall', 'failed recalls'),
  ].join(', ');
}

export interface Recommendation {
  missionId: string;
  lessonId: string;
  lessonTitle: string;
  branch: string;
  score: number;
  /** Why it is recommended, e.g. "2 hints, 1 lost heart". */
  reason: string;
}

/** Finished missions worth practising again, the weakest first. */
export function recommend(p: ProgressState, lessons: LessonMeta[], limit = 3): Recommendation[] {
  const out: Recommendation[] = [];
  for (const lesson of lessons) {
    for (const m of lesson.missions) {
      const s = p.struggles[m.id];
      const score = struggleScore(s);
      if (!s || score < 2 || !(m.id in p.missions)) continue;
      out.push({ missionId: m.id, lessonId: lesson.id, lessonTitle: lesson.title, branch: lesson.branch, score, reason: struggleText(s) });
    }
  }
  return out.sort((a, b) => b.score - a.score || (a.missionId < b.missionId ? -1 : 1)).slice(0, limit);
}

export interface WeakArea {
  branch: string;
  score: number;
  /** Missions of the branch with a struggle on record. */
  missions: number;
  totals: Struggle;
}

/** Branches by how much trouble their missions gave, the weakest first (branches without trouble are left out). */
export function weakAreas(p: ProgressState, lessons: LessonMeta[]): WeakArea[] {
  const areas = new Map<string, WeakArea>();
  for (const lesson of lessons) {
    for (const m of lesson.missions) {
      const s = p.struggles[m.id];
      const score = struggleScore(s);
      if (!s || score === 0) continue;
      const area = areas.get(lesson.branch) ?? { branch: lesson.branch, score: 0, missions: 0, totals: { hints: 0, failedChecks: 0, mistakes: 0, failedReviews: 0, cleanReviews: 0 } };
      area.score += score;
      area.missions++;
      for (const k of Object.keys(area.totals) as (keyof Struggle)[]) area.totals[k] += s[k];
      areas.set(lesson.branch, area);
    }
  }
  return [...areas.values()].sort((a, b) => b.score - a.score || (a.branch < b.branch ? -1 : 1));
}
