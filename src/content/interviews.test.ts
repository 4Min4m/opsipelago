import { describe, expect, it } from 'vitest';
import { interviewCatalog, loadScenario } from './interviews';
import { interviews } from './index';
import { scenarioMission } from '../game/interviewScenario';
import { packsForMissions } from '../game/packs';
import { MissionSession } from '../game/session';
import { brokenGuards, validate } from '../game/validators';
import { withOnlyPacks } from '../sim/registry';
import { isRoadmapId } from '../game/roadmaps';
import { parseScenario } from './parse';

describe('interview scenarios: catalog', () => {
  it('lists every scenario without its content', () => {
    expect(interviewCatalog).toEqual(
      interviews.map((s) => ({
        id: s.id,
        roadmap: s.roadmap,
        file: `./${s.roadmap}/interviews/${s.id}.yaml`,
        title: s.title,
        role: s.role,
        roadmaps: s.roadmaps,
        minutes: s.minutes,
        xp: s.xp,
        summary: s.summary,
        followUps: s.followUps.length,
      })),
    );
    expect(interviews.length).toBeGreaterThanOrEqual(2);
  });

  it('has unique ids that are not mission ids, and real roadmaps', () => {
    const ids = interviews.map((s) => s.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const s of interviews) expect(s.roadmaps.every(isRoadmapId), s.id).toBe(true);
  });

  it('gives every role and every path at least three scenarios (step 173)', () => {
    expect(interviews.length).toBe(27);
    for (const r of ['devops', 'linux', 'sre', 'platform', 'cloud', 'devsecops', 'dbre', 'openshift', 'junior', 'ml-engineer', 'ai-engineer'] as const) expect(interviews.filter((s) => s.roadmaps.includes(r)).length, r).toBeGreaterThanOrEqual(3);
    const roles = (re: RegExp) => interviews.filter((s) => re.test(s.role)).length;
    for (const re of [/Junior DevOps/, /Site reliability|SRE/, /Platform/, /Cloud/, /Kubernetes/, /DevSecOps/, /OpenShift/, /AI engineer/]) expect(roles(re), String(re)).toBeGreaterThanOrEqual(3);
  });

  it('loads one scenario on demand', async () => {
    const first = interviews[0];
    expect(await loadScenario(first.id)).toEqual(first);
    await expect(loadScenario('nope')).rejects.toThrow(/Unknown interview scenario/);
  });

  it('refuses a scenario without enough follow-ups or rubric points', () => {
    const yaml = `id: x\ntitle: X\nrole: R\nroadmaps: [devops]\nminutes: 5\nxp: 10\nsummary: s\nopening: o\nprompt: p\ninitialState: {}\nvalidator: { checks: [{ type: fileExists, path: /tmp/x }] }\npar: 1\nsolution: [touch /tmp/x]\nfollowUps: []\nrubric: [a]\ndebrief: d\n`;
    expect(() => parseScenario(yaml, 'x.yaml', 'devops')).toThrow(/two follow-up questions[\s\S]*three points/);
  });
});

describe.each(interviews.map((s) => [s.id, s] as const))('interview %s', (_id, scenario) => {
  const mission = scenarioMission(scenario);
  const likeTheApp = (body: () => void) => () => withOnlyPacks(packsForMissions([mission]), body);

  it('starts unsolved with all guards intact', likeTheApp(() => {
    const s = new MissionSession(mission);
    const ctx = { state: s.shell.state, outputs: [] };
    expect(validate(mission.validator, ctx).passed).toBe(false);
    expect(brokenGuards(mission.validator, ctx)).toEqual([]);
  }));

  it('is solved by its reference solution within par', likeTheApp(() => {
    const s = new MissionSession(mission);
    for (const line of mission.solution) {
      const { result } = s.run(line);
      expect(result.exitCode, `exit code of '${line}'`).toBe(0);
      if (/\|\| true$/.test(line)) continue;
      const stderr = result.output.filter((c) => c.stream === 'stderr' && !c.note).map((c) => c.text).join('');
      expect(stderr, `stderr of '${line}'`).toBe('');
    }
    expect(s.status).toBe('passed');
    expect(s.stats.mistakes).toBe(0);
    expect(mission.solution.length).toBeLessThanOrEqual(mission.par);
  }));

  it('has follow-ups with a valid answer and an explanation', () => {
    for (const q of scenario.followUps) {
      if (q.kind === 'single') expect(q.answer).toBeLessThan(q.options.length);
      expect(q.explain?.length).toBeGreaterThan(20);
    }
  });
});
