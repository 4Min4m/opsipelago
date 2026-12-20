/**
 * Interview scenarios for the app (step 164): the list from the build-time index, and one full scenario loaded when
 * it starts. Only the Interview page imports this, so neither is part of the first load.
 */
import scenarios from 'virtual:interview-index';
import type { InterviewScenario, InterviewScenarioMeta } from '../game/interviewScenario';
import { parseScenario, roadmapOfPath } from './parse';

export const interviewCatalog: InterviewScenarioMeta[] = scenarios;

const files = import.meta.glob('./*/interviews/*.yaml', { query: '?raw', import: 'default' }) as Record<string, () => Promise<string>>;

/** A full scenario (parsed and validated). */
export async function loadScenario(id: string): Promise<InterviewScenario> {
  const path = interviewCatalog.find((s) => s.id === id)?.file;
  if (!path || !files[path]) throw new Error(`Unknown interview scenario '${id}'`);
  return parseScenario(await files[path](), path, roadmapOfPath(path));
}
