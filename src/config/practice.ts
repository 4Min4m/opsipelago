/**
 * "Try it on a real system" (step 201): free places to practise outside the simulator, per track of a path. Data in
 * `practice.json`, which `npm run check:links` reads too. Plain addresses only: no referral or tracking parameters.
 */
import type { Roadmap } from '../game/roadmaps';
import data from './practice.json';
import { APP_NAME } from './site';

export interface PracticeResource {
  id: string;
  name: string;
  url: string;
  /** What a learner does there. */
  what: string;
  /** What it costs or needs. */
  needs: string;
}

export const PRACTICE_RESOURCES: PracticeResource[] = data.resources;
export const PRACTICE_TRACKS: Record<string, string[]> = data.tracks;

export const PRACTICE_NOTE = `Independent resources, not affiliated with ${APP_NAME}. Their terms and prices can change.`;

/** The places for one track (stage), best first. */
export function practiceForTrack(track: string): PracticeResource[] {
  return (PRACTICE_TRACKS[track] ?? []).flatMap((id) => PRACTICE_RESOURCES.filter((r) => r.id === id));
}

/** Every place a path uses, in track order, each once, with the titles of the tracks it suits. */
export function practiceForRoadmap(roadmap: Roadmap): { resource: PracticeResource; tracks: string[] }[] {
  const out = new Map<string, { resource: PracticeResource; tracks: string[] }>();
  for (const t of roadmap.tracks)
    for (const resource of practiceForTrack(t.id)) {
      const entry = out.get(resource.id) ?? { resource, tracks: [] };
      entry.tracks.push(t.title);
      out.set(resource.id, entry);
    }
  return [...out.values()];
}
