/**
 * What the landing page says about the content, computed from the build-time catalog (`virtual:lesson-index`) and the
 * game's own tables, so a new lesson or exam changes the numbers without anyone editing copy. Never invent a number.
 */
import { catalog, examSimCatalog } from '../../content/catalog';
import { PRACTICE_EXAM_COUNT } from '../../game/examCount';
import { findRoadmap, ROADMAPS, type RoadmapId } from '../../game/roadmaps';
import titles from 'virtual:landing-titles';
import type { LessonMeta } from '../../game/types';
import { FEATURED_BOSS, FIRST_LESSONS } from './picks';

export interface LandingNumbers {
  /** Guided and free missions (hands-on, in the terminal or a web console). */
  missions: number;
  bosses: number;
  lessons: number;
  /** Knowledge checks (quiz missions). */
  checks: number;
  /** Career paths (roadmaps), drawn as islands. */
  paths: number;
  examSims: number;
  practiceExams: number;
}

export function landingNumbers(lessons: LessonMeta[] = catalog, sims = examSimCatalog.length, exams = PRACTICE_EXAM_COUNT, paths = ROADMAPS.length): LandingNumbers {
  const missions = lessons.flatMap((l) => l.missions);
  const count = (...types: string[]) => missions.filter((m) => types.includes(m.type)).length;
  return { missions: count('guided', 'free'), bosses: count('boss'), lessons: lessons.length, checks: count('quiz'), paths, examSims: sims, practiceExams: exams };
}

/** Each path as a chip under the headline: its short name and its island's colour (`--dq-island-…`). */
const CHIPS: Record<RoadmapId, [name: string, tone: string]> = {
  devops: ['DevOps', 'devops'],
  'ml-engineer': ['ML Engineer', 'ml'],
  'ai-engineer': ['AI Engineer', 'ai'],
  sre: ['SRE', 'sre'],
  platform: ['Platform', 'platform'],
  cloud: ['Cloud', 'cloud'],
  linux: ['Linux', 'linux'],
  devsecops: ['DevSecOps', 'devsecops'],
  dbre: ['Databases', 'dbre'],
  openshift: ['OpenShift', 'openshift'],
  junior: ['Junior', 'basecamp'],
};

/** Every career path (step 199), DevOps and ML first: a phone shows the first few, the row scrolls. */
export const pathChips = (): { id: RoadmapId; name: string; tone: string; title: string }[] =>
  (Object.keys(CHIPS) as RoadmapId[]).map((id) => ({ id, name: CHIPS[id][0], tone: CHIPS[id][1], title: findRoadmap(id).title }));

export interface FirstStep {
  lessonId: string;
  title: string;
  missions: string[];
}

export function firstSteps(lessons: LessonMeta[] = catalog): FirstStep[] {
  return FIRST_LESSONS.map((id) => {
    const l = lessons.find((x) => x.id === id);
    if (!l) throw new Error(`landing: no lesson ${id}`);
    return { lessonId: id, title: l.title, missions: l.missions.filter((m) => m.type !== 'quiz').map((m) => titles[m.id]) };
  });
}

export function featuredBoss(lessons: LessonMeta[] = catalog): { id: string; title: string; path: string } {
  const lesson = lessons.find((l) => l.missions.some((m) => m.id === FEATURED_BOSS));
  const boss = lesson?.missions.find((m) => m.id === FEATURED_BOSS);
  if (!lesson || !boss) throw new Error(`landing: no boss ${FEATURED_BOSS}`);
  const path = ROADMAPS.find((r) => r.id === (lesson.roadmap ?? 'devops'))!;
  return { id: boss.id, title: titles[boss.id].replace(/^Boss:\s*/, ''), path: path.title };
}
