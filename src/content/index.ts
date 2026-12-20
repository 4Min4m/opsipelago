import { lessonsOfRoadmap } from '../game/library';
import { ROADMAPS, RoadmapId } from '../game/roadmaps';
import type { Lesson } from '../game/types';
import type { Capstone } from '../game/capstone';
import { parseCapstone, parseExamSim, parseGuide, parseLesson, parseScenario, roadmapOfPath } from './parse';
import type { InterviewScenario } from '../game/interviewScenario';
import type { Guide } from '../game/guide';
import type { ExamSim } from '../game/examSim';
import { assertCatalog } from './schema';

export { FAKE_SECRETS, parseLesson } from './parse';

/**
 * Every lesson, parsed and validated eagerly. Used by the tests and tools; the app itself
 * imports `catalog.ts` (light index) and `load.ts` (one lesson at a time) so it starts fast.
 * Each roadmap has its own folder: `./devops/01-linux-basics.yaml`, `./ml-engineer/...`.
 */
const files = import.meta.glob('./*/*.yaml', { query: '?raw', import: 'default', eager: true }) as Record<
  string,
  string
>;

/** All lessons of all roadmaps; within a roadmap they are ordered by file name (01-, 02-, ...). */
export const lessons: Lesson[] = Object.keys(files)
  .sort()
  .map((path) => parseLesson(files[path], path, roadmapOfPath(path)));

const capstoneFiles = import.meta.glob('./*/capstones/*.yaml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Every capstone project, parsed and validated. */
export const capstones: Capstone[] = Object.keys(capstoneFiles)
  .sort()
  .map((path) => parseCapstone(capstoneFiles[path], path, roadmapOfPath(path)));

const examFiles = import.meta.glob('./*/exams/*.yaml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Every exam simulator, parsed and validated. */
export const examSims: ExamSim[] = Object.keys(examFiles)
  .sort()
  .map((path) => parseExamSim(examFiles[path], path, roadmapOfPath(path)));

const interviewFiles = import.meta.glob('./*/interviews/*.yaml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** Every interview scenario (step 164), parsed and validated. */
export const interviews: InterviewScenario[] = Object.keys(interviewFiles)
  .sort()
  .map((path) => parseScenario(interviewFiles[path], path, roadmapOfPath(path)));

const guideFiles = import.meta.glob('./*/guide/start.yaml', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** The "Start here" guide of each roadmap that has one. */
export const guides: Guide[] = Object.keys(guideFiles)
  .sort()
  .map((path) => parseGuide(guideFiles[path], path, roadmapOfPath(path)));

/** The lessons of one roadmap, in course order. */
export function lessonsOf(roadmap: RoadmapId): Lesson[] {
  return lessons.filter((l) => l.roadmap === roadmap);
}

// Lesson and mission ids are unique across roadmaps (they are URLs and progress keys); in every
// roadmap's course order (borrowed lessons included) prerequisites come first.
assertCatalog(lessons, false);
for (const r of ROADMAPS) assertCatalog(lessonsOfRoadmap(r, lessons));

export function findLesson(id: string): Lesson | undefined {
  return lessons.find((l) => l.id === id);
}
