import { describe, expect, it } from 'vitest';
import { byRole, scenarioMission, scenarioResult, scenariosOf, scoreScenario } from './interviewScenario';
import { recordInterview } from './interview';
import { initialProgress } from './progress';

const s = { xp: 200, minutes: 20 };

describe('interview scenario scoring', () => {
  it('gives full marks for a clean fix and every follow-up right', () => {
    const sc = scoreScenario(s, { passed: 3, total: 3, guardsBroken: 0 }, 3, 3, 10 * 60_000);
    expect(sc).toMatchObject({ percent: 100, passed: true, handsOn: 1, overTime: false, xp: 200 });
  });

  it('weighs the fix at 70 % and the follow-ups at 30 %', () => {
    expect(scoreScenario(s, { passed: 3, total: 3, guardsBroken: 0 }, 0, 3, 0).percent).toBe(70);
    expect(scoreScenario(s, { passed: 0, total: 3, guardsBroken: 0 }, 3, 3, 0)).toMatchObject({ percent: 30, passed: false, xp: 60 });
    expect(scoreScenario(s, { passed: 2, total: 3, guardsBroken: 0 }, 2, 3, 0).percent).toBe(67);
  });

  it('halves the fix when a guard is broken, and marks overtime without a penalty', () => {
    const sc = scoreScenario(s, { passed: 3, total: 3, guardsBroken: 1 }, 3, 3, 21 * 60_000);
    expect(sc).toMatchObject({ handsOn: 0.5, percent: 65, passed: false, overTime: true });
  });

  it('records attempts and XP but never the random replay best time', () => {
    const p = initialProgress();
    const win = scenarioResult(scoreScenario(s, { passed: 3, total: 3, guardsBroken: 0 }, 2, 3, 5_000));
    expect(win).toMatchObject({ solved: 3, total: 4, passed: true, scenario: true });
    const after = recordInterview(p, win);
    expect(after.interviews).toEqual({ attempts: 1, passed: 1, bestMs: p.interviews.bestMs });
    expect(after.xp).toBe(p.xp + win.xp);
  });

  it('turns the hands-on part into a free mission with no hints', () => {
    const m = scenarioMission({
      id: 'x', roadmap: 'devops', title: 'X', role: 'R', roadmaps: ['devops', 'sre'], minutes: 5, xp: 10, summary: '', opening: '', prompt: 'p',
      initialState: {}, validator: { checks: [] }, par: 2, solution: ['true'], followUps: [], rubric: [], debrief: 'd',
    });
    expect(m).toMatchObject({ id: 'interview-x', type: 'free', hints: [], explain: 'd', par: 2 });
    expect(scenariosOf('sre', [{ roadmaps: ['devops', 'sre'] }, { roadmaps: ['cloud'] }])).toHaveLength(1);
  });

  it('groups scenarios by role, first job first', () => {
    const g = byRole([{ id: 'a', role: 'Cloud engineer' }, { id: 'b', role: 'Junior DevOps engineer' }, { id: 'c', role: 'Something new' }, { id: 'd', role: 'Cloud engineer' }]);
    expect(g.map((x) => [x.role, x.scenarios.map((s) => s.id)])).toEqual([['Junior DevOps engineer', ['b']], ['Cloud engineer', ['a', 'd']], ['Something new', ['c']]]);
  });
});
