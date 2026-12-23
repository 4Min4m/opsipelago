import { describe, expect, it } from 'vitest';
import { findRoadmap, ROADMAPS } from '../game/roadmaps';
import { PRACTICE_RESOURCES, PRACTICE_TRACKS, practiceForRoadmap, practiceForTrack } from './practice';

/** Tracks with nothing to practise on a machine. */
const TALK_ONLY = /(^|-)theory$|^jr-week1$/;

describe('"Try it on a real system" (step 201)', () => {
  it('covers every hands-on track, and names only known tracks and resources', () => {
    const tracks = ROADMAPS.flatMap((r) => r.tracks.map((t) => t.id));
    expect(tracks.filter((t) => !TALK_ONLY.test(t) && practiceForTrack(t).length === 0)).toEqual([]);
    expect(Object.keys(PRACTICE_TRACKS).filter((t) => !tracks.includes(t))).toEqual([]);
    const ids = PRACTICE_RESOURCES.map((r) => r.id);
    const used = Object.values(PRACTICE_TRACKS).flat();
    expect(used.filter((id) => !ids.includes(id))).toEqual([]);
    expect(ids.filter((id) => !used.includes(id))).toEqual([]);
  });

  it('links plainly: https, no parameters, no fragments', () => {
    for (const r of PRACTICE_RESOURCES) {
      const u = new URL(r.url);
      expect([u.protocol, u.search, u.hash]).toEqual(['https:', '', '']);
      expect(r.what && r.needs).toBeTruthy();
    }
  });

  it('lists a place once per path, with every track it suits', () => {
    const list = practiceForRoadmap(findRoadmap('devops'));
    expect(new Set(list.map((x) => x.resource.id)).size).toBe(list.length);
    expect(list.find((x) => x.resource.id === 'killercoda')?.tracks).toEqual(['Linux', 'Kubernetes']);
  });
});
