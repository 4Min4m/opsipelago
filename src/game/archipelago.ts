/**
 * The quest map (step 124, decision D2): Base Camp holds the lessons most career paths share, and each path (roadmap)
 * is an island with the rest of its lessons. Pure: built from the catalog, the roadmaps and the progress profile.
 */
import { isLessonComplete, isLessonUnlocked, lessonProgress, lessonsInTreeOrder, nextMissionIndex, ProgressState } from './progress';
import { ROADMAPS, Roadmap, RoadmapId } from './roadmaps';
import type { LessonMeta } from './types';

/** A lesson is on Base Camp when at least this many career paths show it. */
export const BASE_CAMP_SHARED_BY = 5;

export type IslandId = 'basecamp' | RoadmapId;
export type IslandTone = 'basecamp' | 'devops' | 'cloud' | 'sre' | 'platform' | 'linux' | 'devsecops' | 'dbre' | 'openshift' | 'ml' | 'ai';
export type WaypointState = 'locked' | 'available' | 'in-progress' | 'done';
export type IslandState = 'fog' | 'available' | 'exploring' | 'summit';

export const ISLAND_NAMES: Record<IslandId, string> = {
  basecamp: 'Base Camp',
  devops: 'DevOps Isle',
  sre: 'SRE Isle',
  platform: 'Platform Isle',
  cloud: 'Cloud Isle',
  linux: 'Linux Isle',
  devsecops: 'DevSecOps Isle',
  dbre: 'Database Isle',
  openshift: 'OpenShift Isle',
  'ml-engineer': 'ML Isle',
  'ai-engineer': 'AI Isle',
  junior: 'Base Camp',
};
export const ISLAND_TONES: Record<IslandId, IslandTone> = { basecamp: 'basecamp', devops: 'devops', sre: 'sre', platform: 'platform', cloud: 'cloud', linux: 'linux', devsecops: 'devsecops', dbre: 'dbre', openshift: 'openshift', 'ml-engineer': 'ml', 'ai-engineer': 'ai', junior: 'basecamp' };

export interface Waypoint {
  lessonId: string;
  title: string;
  island: IslandId;
  state: WaypointState;
  /** Hands-on: has a mission other than a knowledge check (theory lessons are open any time and stay off the trail). */
  handsOn: boolean;
  missions: number;
  bosses: number;
  missionsDone: number;
  /** The mission to open (0-based): the first one not done. */
  next: number;
  /** Locked: the prerequisite still to finish. */
  opensAfter?: { lessonId: string; title: string };
}

export interface IslandModel {
  id: IslandId;
  roadmap?: RoadmapId;
  name: string;
  tone: IslandTone;
  state: IslandState;
  /** Every lesson of the island, in its path's skill-tree order. */
  lessons: Waypoint[];
  /** The hands-on lessons: the waypoints drawn on the map. */
  trail: Waypoint[];
  done: number;
  total: number;
  percent: number;
  /** In the fog: the lesson that clears it. */
  clearsAfter?: { lessonId: string; title: string };
}

export interface Archipelago {
  baseCamp: IslandModel;
  islands: IslandModel[];
}

/** The ids of the Base Camp lessons, in the DevOps skill-tree order. */
export function baseCampIds(catalogOf: (r: RoadmapId) => LessonMeta[], roadmaps: Roadmap[] = ROADMAPS): string[] {
  const count = new Map<string, number>();
  for (const r of roadmaps) if (r.island !== false) for (const l of catalogOf(r.id)) count.set(l.id, (count.get(l.id) ?? 0) + 1);
  const first = roadmaps[0];
  return lessonsInTreeOrder(catalogOf(first.id), first)
    .filter((l) => (count.get(l.id) ?? 0) >= BASE_CAMP_SHARED_BY)
    .map((l) => l.id);
}

function waypoint(p: ProgressState, l: LessonMeta, island: IslandId, all: LessonMeta[]): Waypoint {
  const { done, total } = lessonProgress(p, l);
  const complete = total > 0 && isLessonComplete(p, l);
  const unlocked = isLessonUnlocked(p, l, all);
  const state: WaypointState = complete ? 'done' : !unlocked ? 'locked' : done > 0 ? 'in-progress' : 'available';
  const missing = unlocked ? undefined : l.prerequisites.map((id) => all.find((x) => x.id === id)).find((x) => x && !isLessonComplete(p, x));
  return {
    lessonId: l.id,
    title: l.title,
    island,
    state,
    handsOn: l.missions.some((m) => m.type !== 'quiz'),
    missions: total,
    bosses: l.missions.filter((m) => m.type === 'boss').length,
    missionsDone: done,
    next: nextMissionIndex(p, l),
    opensAfter: missing ? { lessonId: missing.id, title: missing.title } : undefined,
  };
}

function island(id: IslandId, lessons: LessonMeta[], p: ProgressState, all: LessonMeta[], roadmap?: RoadmapId): IslandModel {
  const points = lessons.map((l) => waypoint(p, l, id, all));
  const trail = points.filter((w) => w.handsOn);
  const done = points.filter((w) => w.state === 'done').length;
  const state: IslandState =
    points.length > 0 && done === points.length
      ? 'summit'
      : points.some((w) => w.missionsDone > 0)
        ? 'exploring'
        : trail.some((w) => w.state !== 'locked')
          ? 'available'
          : 'fog';
  const gate = state === 'fog' ? trail[0]?.opensAfter : undefined;
  return {
    id,
    roadmap,
    name: ISLAND_NAMES[id],
    tone: ISLAND_TONES[id],
    state,
    lessons: points,
    trail,
    done,
    total: points.length,
    percent: points.length ? Math.round((done / points.length) * 100) : 0,
    clearsAfter: gate,
  };
}

export function archipelago(p: ProgressState, all: LessonMeta[], catalogOf: (r: RoadmapId) => LessonMeta[], roadmaps: Roadmap[] = ROADMAPS): Archipelago {
  const camp = baseCampIds(catalogOf, roadmaps);
  const byId = new Map(all.map((l) => [l.id, l]));
  const baseCamp = island(
    'basecamp',
    camp.map((id) => byId.get(id)!).filter(Boolean),
    p,
    all,
  );
  const islands = roadmaps.filter((r) => r.island !== false).map((r) =>
    island(
      r.id,
      lessonsInTreeOrder(catalogOf(r.id), r).filter((l) => !camp.includes(l.id)),
      p,
      all,
      r.id,
    ),
  );
  return { baseCamp, islands };
}

/**
 * Up to `size` waypoints around the one to play next (the window an island shows on the map): the first in progress,
 * else the first open, else the first not done. A path's lessons branch, so an open one can sit after locked ones.
 */
export function trailWindow(trail: Waypoint[], size = 5): Waypoint[] {
  const first = (s: WaypointState) => trail.findIndex((w) => w.state === s);
  const at = [first('in-progress'), first('available'), trail.findIndex((w) => w.state !== 'done')].find((i) => i >= 0) ?? -1;
  const cur = at < 0 ? trail.length - 1 : at;
  const start = Math.max(0, Math.min(cur - 2, trail.length - size));
  return trail.slice(start, start + size);
}

/** "You are here": the first lesson in progress on Base Camp then the active path's island, else the first open one. */
export function currentWaypoint(map: Archipelago, active: RoadmapId): Waypoint | undefined {
  const isle = map.islands.find((i) => i.id === active);
  const trail = [...map.baseCamp.trail, ...(isle?.trail ?? [])];
  return trail.find((w) => w.state === 'in-progress') ?? trail.find((w) => w.state === 'available');
}

/** The islands whose fog lifts when this lesson is done. */
export function clearsFogOf(map: Archipelago, lessonId: string): IslandModel[] {
  return map.islands.filter((i) => i.state === 'fog' && i.clearsAfter?.lessonId === lessonId);
}

/** Boss fights within reach (their lesson open, not yet won), the active path's island first. */
export function summitsInSight(map: Archipelago, lessons: LessonMeta[], p: ProgressState, active: RoadmapId, max = 3): { missionId: string; island: string }[] {
  const order = [map.islands.find((i) => i.id === active), map.baseCamp, ...map.islands.filter((i) => i.id !== active)].filter((i): i is IslandModel => !!i);
  const byId = new Map(lessons.map((l) => [l.id, l]));
  const out: { missionId: string; island: string }[] = [];
  const seen = new Set<string>();
  for (const isle of order)
    for (const w of isle.trail) {
      if (w.state === 'locked' || w.state === 'done') continue;
      for (const m of byId.get(w.lessonId)?.missions ?? []) {
        if (m.type !== 'boss' || m.id in p.missions || seen.has(m.id)) continue;
        seen.add(m.id);
        out.push({ missionId: m.id, island: isle.name });
        if (out.length >= max) return out;
      }
    }
  return out;
}

const campCache = new WeakMap<object, Set<string>>();

/** The island a lesson is on for a learner on path `active`: Base Camp when the paths share it, else that path's. */
export function islandOf(lessonId: string, active: RoadmapId, catalogOf: (r: RoadmapId) => LessonMeta[]): IslandId {
  let camp = campCache.get(catalogOf);
  if (!camp) campCache.set(catalogOf, (camp = new Set(baseCampIds(catalogOf))));
  return camp.has(lessonId) ? 'basecamp' : active;
}
