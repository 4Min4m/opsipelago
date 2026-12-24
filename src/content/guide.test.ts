import { describe, expect, it } from 'vitest';
import { guideProblems } from '../game/guide';
import { ROADMAPS } from '../game/roadmaps';
import { guideCatalog } from './guideCatalog';
import { guides, lessons } from './index';
import { branchLessons, lessonsOfRoadmap } from '../game/library';
import { loadGuide } from './load';
import { parseGuide } from './parse';

describe('"Start here" guides', () => {
  it('every roadmap with lessons has one', () => {
    for (const r of ROADMAPS) if (lessonsOfRoadmap(r, lessons).length) expect(guides.map((g) => g.roadmap), r.id).toContain(r.id);
  });

  it('point only at things that exist, in an order that unlocks', () => {
    for (const g of guides) {
      const roadmap = ROADMAPS.find((r) => r.id === g.roadmap)!;
      // Every track that has lessons (its own or borrowed) gets a reading list.
      const tracks = roadmap.tracks.map((t) => t.id).filter((t) => roadmap.branches.some((b) => b.track === t && branchLessons(roadmap, b, lessons).length));
      expect(guideProblems(g, guideCatalog(g.roadmap), tracks), g.roadmap).toEqual([]);
    }
  });

  it('the DevOps guide has a path per goal and covers the exams', () => {
    const g = guides.find((x) => x.roadmap === 'devops')!;
    expect(g.paths.map((p) => p.id)).toEqual(['first-job', 'lfcs', 'cka', 'ckad', 'cks', 'cloud']);
    const named = new Set(g.paths.flatMap((p) => p.steps.map((s) => ('exam' in s ? s.exam : 'examSim' in s ? s.examSim : ''))));
    for (const e of [...guideCatalog('devops').exams, ...guideCatalog('devops').examSims]) expect(named, e.id).toContain(e.id);
  });

  it('the SRE, Platform, Cloud and Linux guides walk the whole role in an order that unlocks', () => {
    for (const id of ['sre', 'platform', 'cloud', 'linux', 'openshift', 'ai-engineer'] as const) {
      const g = guides.find((x) => x.roadmap === id)!;
      const inPath = new Set(g.paths[0].steps.map((s) => ('lesson' in s ? s.lesson : 'capstone' in s ? s.capstone : 'exam' in s ? s.exam : s.examSim)));
      const cat = guideCatalog(id);
      for (const x of [...cat.lessons, ...cat.capstones, ...cat.exams, ...cat.examSims]) expect(inPath, `${id}: ${x.id}`).toContain(x.id);
    }
  });

  it('loads on demand', async () => {
    expect((await loadGuide('devops'))?.title).toBe('Start here');
  });

  it('reports schema problems', () => {
    expect(() => parseGuide('title: x\nintro: y\nhowItWorks: z\npaths: []\nreading: []', 't.yaml')).toThrow(/at least one path/);
    expect(() =>
      parseGuide(
        'title: x\nintro: y\nhowItWorks: z\npaths:\n  - {id: a, title: A, icon: x, goal: g, summary: s, steps: [{lesson: a, exam: b}, {lesson: c}]}\nreading:\n  - {track: t, before: b, links: [{title: x, url: "http://x"}]}',
        't.yaml',
      ),
    ).toThrow(/exactly one of[\s\S]*https URLs/);
  });
});
