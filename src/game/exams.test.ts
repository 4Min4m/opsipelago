import { PRACTICE_EXAM_COUNT } from './examCount';
import { describe, expect, it } from 'vitest';
import { lessons } from '../content';
import { findRoadmap } from './roadmaps';
import { EXAMS, examPool, examsOf, findExam, HISTORY_LIMIT, isChoice, pickExam, pickQuestions, QUESTION_WEIGHT, quizPool, recordExam, scoreExam, scoreQuestion, TaskScore, trend, WEB_UI_LESSONS } from './exams';
import { creditedChecks, scoreTask } from './examScore';
import * as P from './progress';
import { MissionSession } from './session';
import { createProgressStore } from './store';

const missionOf = (id: string) => lessons.flatMap((l) => l.missions).find((m) => m.id === id)!;
const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
};

describe('practice exams', () => {
  it('are well formed and have enough tasks in their pool', () => {
    expect(new Set(EXAMS.map((e) => e.id)).size).toBe(EXAMS.length);
    for (const e of EXAMS) {
      const branches = findRoadmap(e.roadmap).branches.map((b) => b.id);
      expect(e.branches.every((b) => branches.includes(b)), e.id).toBe(true);
      const pool = examPool(e, lessons);
      expect(pool.length, e.id).toBeGreaterThanOrEqual(e.tasks * 2);
      expect(pool.every((t) => missionOf(t.missionId).type !== 'quiz'), e.id).toBe(true);
      expect(e.passPercent).toBeGreaterThan(50);
    }
    expect(examsOf('devops').map((e) => e.id)).toEqual(['lfcs', 'cka', 'ckad', 'cks', 'terraform', 'aws', 'observability']);
    expect(examsOf('ml-engineer')).toEqual([]);
    expect(examsOf('sre').map((e) => e.id)).toEqual(['sre-practice', 'observability', 'lfcs', 'cka']);
    expect(examsOf('platform').map((e) => e.id)).toEqual(['platform-practice', 'cka', 'terraform']);
  });

  it('never draws a task that needs the Browser, and fills every domain of a borrowing roadmap (step 162)', () => {
    for (const e of EXAMS) {
      for (const t of examPool(e, lessons)) {
        const m = missionOf(t.missionId);
        const text = [m.prompt, ...m.hints.map((h) => h.text)].join('\n');
        expect(/🌐|\bBrowser\b/.test(text), `${e.id}: ${t.missionId} needs the Browser`).toBe(false);
      }
    }
    for (const id of ['sre-practice', 'platform-practice', 'databases']) {
      const e = findExam(id)!;
      const pool = examPool(e, lessons);
      for (const b of e.branches) expect(pool.some((t) => t.branch === b), `${id}: ${b}`).toBe(true);
      expect(new Set(pickExam(e, lessons, 3).map((t) => t.branch)).size).toBe(e.tasks);
    }
    expect(findExam('nope')).toBeUndefined();
  });

  it('the observability exam: hands-on tasks from three domains, terminal missions of the tracing lesson, and questions (step 182)', () => {
    const e = findExam('observability')!;
    const pool = examPool(e, lessons);
    for (const b of e.branches) expect(pool.some((t) => t.branch === b), b).toBe(true);
    expect(pool.filter((t) => t.branch === 'sre-tracing').map((t) => t.missionId).sort()).toEqual(['tr-collector', 'tr-logs', 'tr-traceql']);
    // No mission of the other web-UI lessons of the domain (Prometheus UI, Grafana, Loki Explore).
    const lessonOf = (id: string) => lessons.find((l) => l.missions.some((m) => m.id === id))!.id;
    expect(pool.filter((t) => WEB_UI_LESSONS.includes(lessonOf(t.missionId))).map((t) => t.missionId).sort()).toEqual(['tr-collector', 'tr-logs', 'tr-traceql']);
    const quizzes = quizPool(e, lessons);
    // Knowledge checks of web-UI lessons count: a question needs no machine.
    expect(quizzes.length).toBeGreaterThanOrEqual(6);
    const loaded = quizzes.map((q) => missionOf(q.missionId));
    const choice = loaded.flatMap((m) => m.questions ?? []).filter(isChoice).length;
    expect(choice).toBeGreaterThanOrEqual(e.questions! * 2);
    const qs = pickQuestions(e, quizzes, loaded, 7);
    expect(qs).toHaveLength(e.questions!);
    expect(pickQuestions(e, quizzes, loaded, 7)).toEqual(qs);
    expect(new Set(qs.map((q) => `${q.missionId}#${q.question}`)).size).toBe(qs.length);
    expect(new Set(qs.map((q) => q.branch))).toEqual(new Set(e.branches));
    for (const q of qs) {
      const question = missionOf(q.missionId).questions![q.question!];
      expect(isChoice(question)).toBe(true);
      expect(q.weight).toBe(QUESTION_WEIGHT);
      expect(q.title).toBe(question.prompt);
    }
    // An exam without questions draws none.
    expect(quizPool(findExam('cka')!, lessons)).toEqual([]);
  });

  it('the database exam: one task each from PostgreSQL, replication, migrations, Redis and Kafka, and questions (step 206)', () => {
    const e = findExam('databases')!;
    const pool = examPool(e, lessons);
    // Kafka tasks come from the terminal lesson, its questions also from the web console's.
    expect(pool.filter((t) => t.branch === 'dbre-streaming').map((t) => t.missionId).sort()).toEqual(['boss-kafka', 'kafka-produce-consume', 'kafka-replay', 'kafka-topic']);
    const quizzes = quizPool(e, lessons);
    expect(quizzes.map((q) => q.missionId)).toContain('kafka-ui-check');
    const loaded = quizzes.map((q) => missionOf(q.missionId));
    expect(loaded.flatMap((m) => m.questions ?? []).filter(isChoice).length).toBeGreaterThanOrEqual(e.questions! * 2);
    for (const seed of [1, 2, 3]) {
      expect(new Set(pickExam(e, lessons, seed).map((t) => t.branch))).toEqual(new Set(e.branches));
      const qs = pickQuestions(e, quizzes, loaded, seed);
      expect(qs).toHaveLength(e.questions!);
      expect(new Set(qs.map((q) => q.branch))).toEqual(new Set(e.branches));
    }
    // Opening a task and doing nothing earns nothing, though a check of six of them holds from the start.
    for (const t of pool) expect(scoreTask(t, missionOf(t.missionId), new MissionSession(missionOf(t.missionId))).fraction, t.missionId).toBe(0);
  }, 20_000);

  it('the OpenShift exam: a task from each of the terminal lessons, questions from all five (step 214)', () => {
    const e = findExam('openshift-practice')!;
    const pool = examPool(e, lessons);
    expect(new Set(pool.map((t) => t.branch))).toEqual(new Set(['ocp-routes', 'ocp-scc', 'ocp-builds', 'ocp-admin']));
    const quizzes = quizPool(e, lessons);
    const loaded = quizzes.map((q) => missionOf(q.missionId));
    expect(loaded.flatMap((m) => m.questions ?? []).filter(isChoice).length).toBeGreaterThanOrEqual(e.questions! * 2);
    for (const seed of [1, 2, 3]) {
      const tasks = pickExam(e, lessons, seed);
      expect(tasks).toHaveLength(e.tasks);
      expect(new Set(tasks.map((t) => t.branch)).size).toBe(4);
      expect(new Set(pickQuestions(e, quizzes, loaded, seed).map((q) => q.branch))).toEqual(new Set(e.branches));
    }
  });

  it('scores a question: every right option and no other', () => {
    const task = { missionId: 'q', title: 'q', branch: 'b', weight: QUESTION_WEIGHT, question: 0 };
    const single = { kind: 'single' as const, prompt: 'p', options: ['a', 'b'], answer: 1 };
    const multi = { kind: 'multi' as const, prompt: 'p', options: ['a', 'b', 'c'], answers: [0, 2] };
    expect(scoreQuestion(task, single, [1]).fraction).toBe(1);
    expect(scoreQuestion(task, single, [0]).fraction).toBe(0);
    expect(scoreQuestion(task, single, undefined)).toMatchObject({ passed: 0, total: 1, fraction: 0 });
    expect(scoreQuestion(task, multi, [2, 0]).fraction).toBe(1);
    expect(scoreQuestion(task, multi, [0]).fraction).toBe(0);
    expect(scoreQuestion(task, multi, [0, 1, 2]).fraction).toBe(0);
  });

  it('draws a different set per seed, the same set for the same seed, spread over the domains', () => {
    const cka = findExam('cka')!;
    const a = pickExam(cka, lessons, 1);
    expect(a).toHaveLength(cka.tasks);
    expect(pickExam(cka, lessons, 1)).toEqual(a);
    expect(new Set(a.map((t) => t.missionId)).size).toBe(a.length);
    // Seven domains, six tasks: no domain is used twice.
    expect(new Set(a.map((t) => t.branch)).size).toBe(6);
    const different = [2, 3, 4, 5].some((seed) => pickExam(cka, lessons, seed).map((t) => t.missionId).join() !== a.map((t) => t.missionId).join());
    expect(different).toBe(true);
    // Two domains, five tasks: both are covered.
    expect(new Set(pickExam(findExam('terraform')!, lessons, 7).map((t) => t.branch)).size).toBe(2);
  });

  it('gives partial credit per requirement and halves a task whose guard was broken', () => {
    const id = lessons.find((l) => l.id === 'files-permissions')!.missions.find((m) => m.type !== 'quiz' && m.validator.checks.length > 1)!.id;
    const mission = missionOf(id);
    const task = { missionId: id, title: mission.title, branch: 'files-permissions', weight: mission.xp };
    expect(scoreTask(task, mission, null)).toMatchObject({ passed: 0, total: mission.validator.checks.length, fraction: 0 });
    const untouched = new MissionSession(mission);
    expect(scoreTask(task, mission, untouched).fraction).toBeLessThan(1);
    const solved = new MissionSession(mission);
    for (const line of mission.solution) solved.run(line);
    expect(scoreTask(task, mission, solved)).toMatchObject({ passed: mission.validator.checks.length, guardsBroken: 0, fraction: 1 });
    // One step short of the full solution earns something in between when it meets some requirements.
    const partial = new MissionSession(mission);
    for (const line of mission.solution.slice(0, -1)) partial.run(line);
    const score = scoreTask(task, mission, partial);
    expect(score.fraction).toBeLessThan(1);
    expect(score.fraction).toBe(score.passed / score.total);
  });

  it('gives no credit for requirements that already held, until the rest is done (step 206)', () => {
    const mission = missionOf('pg-remote');
    const task = { missionId: mission.id, title: mission.title, branch: 'dbre-postgres', weight: mission.xp };
    const s = new MissionSession(mission);
    expect(s.heldAtStart).toEqual([1]);
    expect(scoreTask(task, mission, s)).toMatchObject({ passed: 0, total: 2, fraction: 0 });
    for (const line of mission.solution) s.run(line);
    expect(scoreTask(task, mission, s)).toMatchObject({ passed: 2, fraction: 1 });
    expect(creditedChecks([true, true, false], [0])).toBe(1);
    expect(creditedChecks([true, false, false], [0])).toBe(0);
    expect(creditedChecks([true, true, true], [0])).toBe(3);
    // Broke what held, did the rest.
    expect(creditedChecks([false, true, true], [0])).toBe(2);
    expect(creditedChecks([true, true], [0, 1])).toBe(2);
  });

  const scores = (fractions: [branch: string, weight: number, fraction: number][]): TaskScore[] =>
    fractions.map(([branch, weight, fraction], i) => ({ missionId: `m${i}`, title: `Task ${i}`, branch, weight, passed: 0, total: 1, guardsBroken: 0, fraction }));

  it('weights tasks, scores each domain and lists the weak ones', () => {
    const cka = findExam('cka')!;
    const r = scoreExam(cka, scores([['kubernetes', 40, 1], ['k8s-storage', 60, 0.5], ['k8s-rbac-helm', 100, 0], ['kubernetes', 40, 0.5]]), 600_000);
    expect(r.percent).toBe(38); // (40 + 30 + 0 + 20) / 240
    expect(r.passed).toBe(false);
    expect(r.domains).toEqual([
      { branch: 'kubernetes', percent: 75 },
      { branch: 'k8s-storage', percent: 50 },
      { branch: 'k8s-rbac-helm', percent: 0 },
    ]);
    expect(r.weak).toEqual(['k8s-rbac-helm', 'k8s-storage']);
    expect(scoreExam(cka, scores([['kubernetes', 40, 1], ['k8s-storage', 60, 0.5]]), 1).passed).toBe(true); // 70%
    expect(scoreExam(cka, [], 1)).toMatchObject({ percent: 0, passed: false, domains: [] });
  });

  it('records attempts and pays XP only for a better best score', () => {
    const cka = findExam('cka')!;
    const result = (percent: number) => ({ ...scoreExam(cka, [], 1), percent, passed: percent >= cka.passPercent });
    let r = recordExam(P.initialProgress(), cka, result(50), new Date('2026-11-17T10:00:00Z'));
    expect(r.xp).toBe(100);
    expect(r.progress.exams.cka).toEqual({ attempts: 1, passes: 0, best: 50, last: 50, lastAt: '2026-11-17T10:00:00.000Z', history: [{ at: '2026-11-17T10:00:00.000Z', percent: 50, passed: false }] });
    r = recordExam(r.progress, cka, result(40), new Date('2026-11-18T10:00:00Z'));
    expect(r.xp).toBe(0);
    expect(r.progress.exams.cka).toMatchObject({ attempts: 2, best: 50, last: 40 });
    r = recordExam(r.progress, cka, result(80), new Date('2026-11-19T10:00:00Z'));
    expect(r.xp).toBe(60);
    expect(r.progress.exams.cka).toMatchObject({ attempts: 3, passes: 1, best: 80 });
    expect(r.progress.exams.cka.history!.map((h) => h.percent)).toEqual([50, 40, 80]);
    expect(trend(r.progress.exams.cka)).toBe(40);
    expect(trend(undefined)).toBeNull();
    expect(r.progress.xp).toBe(160);
    expect(P.importProgress(P.exportProgress(r.progress)).exams).toEqual(r.progress.exams);
    // Only the latest attempts are kept.
    for (let i = 0; i < 25; i++) r = recordExam(r.progress, cka, result(i), new Date(Date.UTC(2026, 11, 1 + i)));
    expect(r.progress.exams.cka.history).toHaveLength(HISTORY_LIMIT);
    expect(r.progress.exams.cka.history![HISTORY_LIMIT - 1].percent).toBe(24);
  });

  it('awards the badge through the store on the first pass', () => {
    const cka = findExam('cka')!;
    const store = createProgressStore(memory(), lessons);
    const failed = store.getState().recordExam(cka, { ...scoreExam(cka, [], 1), percent: 10 });
    expect(failed.badges).toEqual([]);
    const passed = store.getState().recordExam(cka, { ...scoreExam(cka, [], 1), percent: 90, passed: true });
    expect(passed.badges.map((b) => b.id)).toContain('certified');
    expect(passed.xp).toBe(160);
  });
});

describe('practice exam count (step 133b)', () => {
  it("the landing page's count is the number of practice exams", () => {
    expect(PRACTICE_EXAM_COUNT).toBe(EXAMS.length);
  });
});
