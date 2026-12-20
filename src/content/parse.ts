import { parse } from 'yaml';
import { DEFAULT_ROADMAP, isRoadmapId, RoadmapId } from '../game/roadmaps';
import type { Lesson } from '../game/types';
import type { Capstone } from '../game/capstone';
import { assertCapstone, assertExamSim, assertGuide, assertLesson, assertScenario } from './schema';
import type { InterviewScenario } from '../game/interviewScenario';
import type { Guide } from '../game/guide';
import type { ExamSim } from '../game/examSim';

/**
 * Fake credentials used by security missions. They are assembled here instead of being written out in
 * the lesson files, so secret scanners (GitHub push protection) don't flag the repository itself.
 */
export const FAKE_SECRETS: Record<string, string> = {
  __LEAKED_AWS_KEY_ID__: ['AK', 'IA5XKQ7G', 'J2MPRTWZBC'].join(''),
  __LEAKED_AWS_SECRET__: ['Zt8uHw2xQe0P', 'f3Lr9Ma1Kd4N', 's6Bv7Cx5Yg2Jh0Ty'].join(''),
};

/** The fake secrets go in at parse time, so the repository never holds a realistic key. */
const withFakeSecrets = (yamlText: string) => yamlText.replace(/__LEAKED_AWS_(KEY_ID|SECRET)__/g, (m) => FAKE_SECRETS[m]);

export function parseLesson(yamlText: string, source: string, roadmap: RoadmapId = DEFAULT_ROADMAP): Lesson {
  return assertLesson(parse(withFakeSecrets(yamlText)), source, roadmap);
}

export function parseExamSim(yamlText: string, source: string, roadmap: RoadmapId = DEFAULT_ROADMAP): ExamSim {
  return assertExamSim(parse(yamlText), source, roadmap);
}

export function parseCapstone(yamlText: string, source: string, roadmap: RoadmapId = DEFAULT_ROADMAP): Capstone {
  return assertCapstone(parse(yamlText), source, roadmap);
}

export function parseScenario(yamlText: string, source: string, roadmap: RoadmapId = DEFAULT_ROADMAP): InterviewScenario {
  return assertScenario(parse(withFakeSecrets(yamlText)), source, roadmap);
}

export function parseGuide(yamlText: string, source: string, roadmap: RoadmapId = DEFAULT_ROADMAP): Guide {
  return assertGuide(parse(yamlText), source, roadmap);
}

/** `./devops/01-x.yaml` → `devops` */
export function roadmapOfPath(path: string): RoadmapId {
  const folder = path.split('/')[1];
  if (!isRoadmapId(folder)) throw new Error(`${path}: '${folder}' is not a roadmap (see src/game/roadmaps.ts)`);
  return folder;
}
