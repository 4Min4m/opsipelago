import { describe, expect, it } from 'vitest';
import { achievementsAfter, countLessons, handsOnDone, MISSION_MILESTONES } from './achievements';
import { initialProgress, type ProgressState } from './progress';
import type { Roadmap } from './roadmaps';
import type { LessonMeta, MissionMeta } from './types';

const m = (id: string, type: MissionMeta['type'] = 'guided'): MissionMeta => ({ id, type, xp: 10 });
const lesson = (id: string, branch: string, missions: MissionMeta[]): LessonMeta => ({ id, roadmap: 'devops', title: `Lesson ${id}`, branch, prerequisites: [], missions });

const a = lesson('a', 'b1', [m('a1'), m('a2', 'boss')]);
const b = lesson('b', 'b2', [m('b1'), m('b2', 'quiz')]);
const c = lesson('c', 'b3', [m('c1')]);
const lessons = [a, b, c];
const roadmap: Roadmap = {
  id: 'devops',
  title: 'DevOps Engineer',
  icon: '',
  description: '',
  tracks: [
    { id: 't1', title: 'Linux' },
    { id: 't2', title: 'Containers' },
  ],
  branches: [
    { id: 'b1', title: 'B1', icon: '', track: 't1' },
    { id: 'b2', title: 'B2', icon: '', track: 't1' },
    { id: 'b3', title: 'B3', icon: '', track: 't2' },
  ],
};

function done(...ids: string[]): ProgressState {
  const p = initialProgress();
  for (const id of ids) p.missions[id] = { bestXp: 10, completions: 1, firstCompletedAt: '2026-12-15T00:00:00Z', noHints: true, onPar: true };
  return p;
}
const after = (before: string[], add: string, l: LessonMeta, library = lessons) =>
  achievementsAfter({ before: done(...before), after: done(...before, add), lesson: l, roadmap, roadmapLessons: lessons, library });

describe('achievementsAfter', () => {
  it('earns nothing for a mission that leaves its lesson open', () => {
    expect(after([], 'a1', a)).toEqual([]);
  });

  it('a lesson complete is tier 1', () => {
    expect(after(['a1'], 'a2', a)).toEqual([{ kind: 'lesson', title: 'Lesson a' }]);
  });

  it('a stage (track) of the path when its last lesson is done', () => {
    const r = after(['a1', 'a2', 'b1'], 'b2', b);
    expect(r).toEqual([
      { kind: 'lesson', title: 'Lesson b' },
      { kind: 'track', roadmap: 'devops', roadmapTitle: 'DevOps Engineer', trackId: 't1', track: 'Linux', counts: { lessons: 2, missions: 4, bosses: 1 } },
    ]);
  });

  it('the whole path replaces the stage it finishes', () => {
    const r = after(['a1', 'a2', 'b1', 'b2'], 'c1', c);
    expect(r.map((x) => x.kind)).toEqual(['lesson', 'path']);
    expect(r[1]).toEqual({ kind: 'path', roadmap: 'devops', roadmapTitle: 'DevOps Engineer', counts: { lessons: 3, missions: 5, bosses: 1 } });
  });

  it('nothing again for a lesson that was already complete (a replay)', () => {
    expect(after(['a1', 'a2'], 'a2', a)).toEqual([]);
  });

  it('counts hands-on missions only, and each milestone once', () => {
    expect(MISSION_MILESTONES).toEqual([10, 50, 100]);
    const many = lesson('many', 'b9', Array.from({ length: 12 }, (_, i) => m(`x${i}`, i === 0 ? 'quiz' : 'free')));
    const library = [...lessons, many];
    // x0 is a knowledge check: nine hands-on missions before x10, ten after.
    const before = Array.from({ length: 10 }, (_, i) => `x${i}`);
    expect(handsOnDone(done(...before), library)).toBe(9);
    const r = achievementsAfter({ before: done(...before), after: done(...before, 'x10'), lesson: many, roadmap, roadmapLessons: lessons, library });
    expect(r).toEqual([{ kind: 'missions', count: 10 }]);
    const again = achievementsAfter({ before: done(...before, 'x10'), after: done(...before, 'x10', 'x11'), lesson: many, roadmap, roadmapLessons: lessons, library });
    // No second milestone; x11 finishes the lesson.
    expect(again).toEqual([{ kind: 'lesson', title: 'Lesson many' }]);
  });

  it('a lesson outside the active path completes no stage of it', () => {
    const other = lesson('o', 'elsewhere', [m('o1')]);
    expect(after([], 'o1', other, [...lessons, other])).toEqual([{ kind: 'lesson', title: 'Lesson o' }]);
  });

  it('counts a group of lessons', () => {
    expect(countLessons(lessons)).toEqual({ lessons: 3, missions: 5, bosses: 1 });
  });
});
