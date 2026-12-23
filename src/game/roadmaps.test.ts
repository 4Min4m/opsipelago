import { STORE_VERSION } from '../storage';
import { describe, expect, it } from 'vitest';
import { lessons, lessonsOf, parseLesson } from '../content';
import * as P from './progress';
import { ROADMAPS } from './roadmaps';
import { exportSave, importSave, initialSave } from './saves';
import type { SessionStats } from './session';
import { createProgressStore, STORAGE_KEY } from './store';
import type { Lesson, Mission } from './types';
import { importJson } from '../storage/importFile';

const stats: SessionStats = { commands: 1, par: 3, hintsUsed: 0, hintXpCost: 0, mistakes: 0, failedChecks: 0 };
const now = new Date('2026-11-16T10:00:00');

function memory() {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
}

const mission = (id: string): Mission => ({ ...lessons[0].missions[0], id });
const mlLesson: Lesson = { ...lessons[0], id: 'python-intro', roadmap: 'ml-engineer', branch: 'python-basics', prerequisites: [], missions: [mission('py-1')] };

describe('roadmaps', () => {
  it('have unique track and branch ids, and every branch sits in a track', () => {
    for (const r of ROADMAPS) {
      expect(new Set(r.branches.map((b) => b.id)).size, r.id).toBe(r.branches.length);
      expect(r.branches.every((b) => r.tracks.some((t) => t.id === b.track)), r.id).toBe(true);
    }
  });

  it('group the lessons by content folder', () => {
    expect(lessonsOf('devops')).toHaveLength(77);
    expect(lessons.every((l) => ROADMAPS.some((r) => r.id === l.roadmap))).toBe(true);
    expect(lessonsOf('sre').map((l) => l.id)).toEqual(['sre-slos', 'sre-oncall', 'sre-tracing']);
    const ml = ROADMAPS.find((r) => r.id === 'ml-engineer')!;
    expect(P.skillTree(P.initialProgress(), lessonsOf('ml-engineer'), ml).every((b) => b.status !== 'coming-soon')).toBe(true);
  });

  it('validates a lesson branch against its own roadmap', () => {
    const yaml = (branch: string) => `id: x\ntitle: X\nbranch: ${branch}\nprerequisites: []\ntheory: t\nmissions:\n  - id: q\n    title: Q\n    type: quiz\n    prompt: p\n    xp: 10\n    questions:\n      - kind: single\n        prompt: p\n        options: [a, b]\n        answer: 0\n        explain: e\n`;
    expect(parseLesson(yaml('python-basics'), 'a.yaml', 'ml-engineer').roadmap).toBe('ml-engineer');
    expect(() => parseLesson(yaml('python-basics'), 'a.yaml', 'devops')).toThrow(/unknown branch 'python-basics'/);
    expect(() => parseLesson(yaml('linux-basics'), 'a.yaml', 'ml-engineer')).toThrow(/unknown branch 'linux-basics'/);
  });
});

describe('shared progress (save v4)', () => {
  it('keeps one profile: switching role keeps XP and every finished mission', () => {
    const store = createProgressStore(memory(), [...lessons, mlLesson]);
    store.getState().completeMission(lessons[0].missions[0], stats, now);
    const devopsXp = store.getState().progress.xp;
    expect(devopsXp).toBeGreaterThan(0);

    store.getState().setRoadmap('ml-engineer');
    expect(store.getState().progress.xp).toBe(devopsXp);
    store.getState().completeMission(mlLesson.missions[0], stats, now);
    expect(Object.keys(store.getState().progress.missions).sort()).toEqual([lessons[0].missions[0].id, 'py-1'].sort());
    expect(Object.keys(store.getState().progress.badges)).toContain('first-mission');

    store.getState().setRoadmap('devops');
    expect(store.getState().progress.xp).toBeGreaterThan(devopsXp);
  });

  it('resets everything', () => {
    const store = createProgressStore(memory(), [...lessons, mlLesson]);
    store.getState().completeMission(lessons[0].missions[0], stats, now);
    store.getState().setRoadmap('ml-engineer');
    store.getState().reset();
    expect(store.getState().progress).toEqual(P.initialProgress());
  });

  it('persists the shared profile and the active role', () => {
    const storage = memory();
    const a = createProgressStore(storage, [...lessons, mlLesson]);
    a.getState().completeMission(lessons[0].missions[0], stats, now);
    a.getState().setRoadmap('ml-engineer');
    a.getState().completeMission(mlLesson.missions[0], stats, now);
    const saved = JSON.parse(storage.data.get(STORAGE_KEY) ?? '{}');
    expect(saved.version).toBe(STORE_VERSION);
    expect(saved.state.shared.xp).toBe(a.getState().progress.xp);

    const b = createProgressStore(storage, [...lessons, mlLesson]);
    expect(b.getState().active).toBe('ml-engineer');
    expect(b.getState().progress).toEqual(a.getState().progress);
  });
});

describe('save migration', () => {
  /** What version 2 of the app left in localStorage. */
  function v2Storage() {
    const old = createProgressStore(memory(), lessons);
    old.getState().completeMission(lessons[0].missions[0], stats, now);
    const progress = old.getState().progress;
    const storage = memory();
    storage.setItem(STORAGE_KEY, JSON.stringify({ state: { progress }, version: 2 }));
    return { storage, progress };
  }

  /** Two profiles as version 3 kept them: DevOps and ML Engineer. */
  function v3Profiles() {
    const devops = createProgressStore(memory(), lessons);
    devops.getState().completeMission(lessons[0].missions[0], stats, now);
    devops.getState().loseHeart(lessons[1].id);
    const ml = createProgressStore(memory(), [mlLesson]);
    ml.getState().setRoadmap('ml-engineer');
    ml.getState().completeMission(mlLesson.missions[0], stats, new Date('2026-11-18T10:00:00'));
    return { devops: devops.getState().progress, ml: ml.getState().progress };
  }

  it('turns a version 2 save into the shared profile without losing anything', () => {
    const { storage, progress } = v2Storage();
    const store = createProgressStore(storage, lessons);
    expect(store.getState().active).toBe('devops');
    expect(store.getState().progress).toEqual(progress);
    store.getState().loseHeart(lessons[0].id);
    const saved = JSON.parse(storage.data.get(STORAGE_KEY) ?? '{}');
    expect(saved.version).toBe(STORE_VERSION);
    expect(saved.state.shared.xp).toBe(progress.xp);
  });

  it('merges the per-roadmap profiles of a version 3 save', () => {
    const { devops, ml } = v3Profiles();
    const storage = memory();
    storage.setItem(STORAGE_KEY, JSON.stringify({ state: { active: 'ml-engineer', roadmaps: { devops, 'ml-engineer': ml } }, version: 3 }));
    const p = createProgressStore(storage, [...lessons, mlLesson]).getState();
    expect(p.active).toBe('ml-engineer');
    expect(p.progress.xp).toBe(devops.xp + ml.xp);
    expect(Object.keys(p.progress.missions).sort()).toEqual([lessons[0].missions[0].id, 'py-1'].sort());
    expect(p.progress.hearts).toEqual(devops.hearts);
    // The later streak day wins; the best streak is kept.
    expect(p.progress.streak.lastDay).toBe('2026-11-18');
    expect(p.progress.streak.best).toBe(Math.max(devops.streak.best, ml.streak.best));
    expect(Object.keys(p.progress.badges)).toContain('first-mission');
  });

  it('imports version 2 and 3 export files and round-trips version 4 files', () => {
    const { progress } = v2Storage();
    expect(importSave(P.exportProgress(progress)).progress).toEqual(progress);

    const { devops, ml } = v3Profiles();
    const v3 = JSON.stringify({ app: 'devops-quest', version: 3, active: 'devops', roadmaps: { devops, 'ml-engineer': ml } });
    expect(importSave(v3).progress.xp).toBe(devops.xp + ml.xp);

    const save = { ...initialSave(), active: 'ml-engineer' as const, progress };
    const file = exportSave(save);
    expect(JSON.parse(file)).toMatchObject({ app: 'opsipelago', version: 4, active: 'ml-engineer' });
    expect(importSave(file)).toEqual(save);
  });

  it('replaces the progress on import, and rejects foreign files', () => {
    const { progress } = v2Storage();
    const store = createProgressStore(memory(), [...lessons, mlLesson]);
    store.getState().setRoadmap('ml-engineer');
    store.getState().completeMission(mlLesson.missions[0], stats, now);
    importJson(store, P.exportProgress(progress));
    expect(store.getState().progress).toEqual(progress);
    expect(() => importJson(store, '{"app":"other"}')).toThrow('This is not an Opsipelago progress file.');
    expect(() => importJson(store, 'nope')).toThrow('This file is not valid JSON.');
    expect(() => importJson(store, '{"app":"devops-quest","version":9,"roadmaps":{}}')).toThrow('Unsupported progress version: 9.');
    expect(() => importJson(store, '{"app":"devops-quest","version":3,"shared":{}}')).toThrow('Unsupported progress version: 3.');
  });
});
