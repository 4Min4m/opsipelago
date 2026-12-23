/**
 * Shareable achievements after a mission (brief 4.9, design 06), by tier:
 * 1 a lesson complete (a toast only), 2 hands-on mission milestones (a toast that offers a card),
 * 3 a stage of a path complete (a track of the active path: "Containers" on the DevOps island; a button on the win
 * screen), 4 a whole path complete (a step in the results). Pure: progress before and after the mission.
 * Projects (tier 3) are finished in the project screen; streaks, badges, bosses and exam simulators have their own.
 */
import { branchLessons } from './library';
import { isLessonComplete, type ProgressState } from './progress';
import type { Roadmap, RoadmapId } from './roadmaps';
import type { LessonMeta } from './types';

/** Hands-on missions that earn a milestone (tier 2). */
export const MISSION_MILESTONES = [10, 50, 100];

/** What a group of lessons holds, for a card's stats. */
export interface LessonCounts {
  lessons: number;
  missions: number;
  bosses: number;
}

export interface TrackAchievement {
  kind: 'track';
  roadmap: RoadmapId;
  roadmapTitle: string;
  /** The track's id and title. */
  trackId: string;
  track: string;
  counts: LessonCounts;
}

export interface PathAchievement {
  kind: 'path';
  roadmap: RoadmapId;
  roadmapTitle: string;
  counts: LessonCounts;
}

export type Achievement = { kind: 'lesson'; title: string } | { kind: 'missions'; count: number } | TrackAchievement | PathAchievement;

export function countLessons(lessons: LessonMeta[]): LessonCounts {
  const missions = lessons.flatMap((l) => l.missions);
  return { lessons: lessons.length, missions: missions.length, bosses: missions.filter((m) => m.type === 'boss').length };
}

/** Completed missions that are hands-on (not knowledge checks), by the catalog's mission types. */
export function handsOnDone(p: ProgressState, library: LessonMeta[]): number {
  let n = 0;
  for (const l of library) for (const m of l.missions) if (m.type !== 'quiz' && p.missions[m.id]) n++;
  return n;
}

export interface AchievementInput {
  before: ProgressState;
  after: ProgressState;
  /** The lesson of the mission just finished. */
  lesson: LessonMeta;
  /** The active path and its lessons. */
  roadmap: Roadmap;
  roadmapLessons: LessonMeta[];
  /** Every lesson (for hands-on mission counts). */
  library: LessonMeta[];
}

/**
 * What finishing a mission earned, in the order it is shown: the lesson, a milestone, then the path when it is
 * complete, or else the stages (tracks) it completed. A recall challenge or a mission done before earns nothing.
 */
export function achievementsAfter({ before, after, lesson, roadmap, roadmapLessons, library }: AchievementInput): Achievement[] {
  const out: Achievement[] = [];
  const newLesson = !isLessonComplete(before, lesson) && isLessonComplete(after, lesson);
  if (newLesson) out.push({ kind: 'lesson', title: lesson.title });
  const was = handsOnDone(before, library);
  const now = handsOnDone(after, library);
  const milestone = MISSION_MILESTONES.find((x) => was < x && now >= x);
  if (milestone) out.push({ kind: 'missions', count: milestone });
  if (!newLesson) return out;

  const done = (p: ProgressState, ls: LessonMeta[]) => ls.length > 0 && ls.every((l) => isLessonComplete(p, l));
  if (roadmapLessons.some((l) => l.id === lesson.id) && done(after, roadmapLessons) && !done(before, roadmapLessons)) {
    out.push({ kind: 'path', roadmap: roadmap.id, roadmapTitle: roadmap.title, counts: countLessons(roadmapLessons) });
    return out;
  }
  for (const t of roadmap.tracks) {
    const ls = roadmap.branches.filter((b) => b.track === t.id).flatMap((b) => branchLessons(roadmap, b, roadmapLessons));
    if (!ls.some((l) => l.id === lesson.id) || !done(after, ls) || done(before, ls)) continue;
    out.push({ kind: 'track', roadmap: roadmap.id, roadmapTitle: roadmap.title, trackId: t.id, track: t.title, counts: countLessons(ls) });
  }
  return out;
}
