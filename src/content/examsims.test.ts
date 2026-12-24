import { describe, expect, it } from 'vitest';
import { ExamSim, ExamSimSession, packsForExamSim } from '../game/examSim';
import { withOnlyPacks } from '../sim/registry';
import { examSimCatalog, examSimsOf } from './catalog';
import { examSims } from './index';
import { loadExamSim } from './load';
import { parseExamSim } from './parse';

const stderrOf = (r: { output: { stream: string; text: string; note?: boolean }[] }) => r.output.filter((c) => c.stream === 'stderr' && !c.note).map((c) => c.text).join('');

describe('exam simulator catalog', () => {
  it('lists the simulators, matching the full content', () => {
    expect(examSimCatalog).toEqual(
      examSims.map((e) => ({
        id: e.id,
        roadmap: e.roadmap,
        file: expect.stringMatching(new RegExp(`^\\./${e.roadmap}/exams/.*\\.yaml$`)),
        title: e.title,
        modelledOn: e.modelledOn,
        minutes: e.minutes,
        passPercent: e.passPercent,
        xp: e.xp,
        tasks: e.tasks.length,
      })),
    );
    expect(examSimsOf('devops').map((e) => e.id)).toEqual(['cka-sim', 'ckad-sim', 'cks-sim', 'terraform-sim', 'lfcs-sim']);
    expect(examSimsOf('openshift').map((e) => e.id)).toEqual(['openshift-admin-sim', 'cka-sim']);
    expect(examSimsOf('linux').map((e) => e.id)).toEqual(['lfcs-sim']);
    expect(examSimsOf('cloud').map((e) => e.id)).toEqual(['cloud-ops-sim', 'terraform-sim', 'lfcs-sim']);
  });

  it('loads one simulator on demand', async () => {
    expect((await loadExamSim('cka-sim')).tasks.length).toBeGreaterThanOrEqual(15);
    await expect(loadExamSim('nope')).rejects.toThrow("Unknown exam simulator 'nope'");
  });

  it('rejects malformed simulators with every problem listed', () => {
    expect(() => parseExamSim('id: x\ntitle: X\nmodelledOn: Y\nsummary: s\nintro: i\nminutes: 10\npassPercent: 50\nxp: 10\ninitialState: {}\ntasks:\n  - {id: a, title: A, prompt: p, domain: d, weight: 40, solution: [ls], validator: {checks: [{type: teleport}]}}\n  - {id: b, title: B, prompt: p, domain: d, weight: 50, solution: [ls], validator: {checks: [{type: cwd, path: /}]}}\n', 'bad.yaml')).toThrow(
      /unknown check type 'teleport'[\s\S]*task weights add up to 90, not 100/,
    );
  });
});

describe.each(examSims.map((e) => [e.id, e] as const))('exam simulator %s', (_id, exam: ExamSim) => {
  const packs = packsForExamSim(exam);

  it(
    'every task starts unsolved; the reference solutions, played in order on one machine, score 100%',
    () =>
      withOnlyPacks(packs, () => {
        const s = new ExamSimSession(exam, undefined, 0);
        for (const t of exam.tasks) expect(s.scoreTask(t).fraction, `${t.id} should start at 0`).toBe(0);
        expect(s.finish(0).percent).toBe(0);
        const solved: string[] = [];
        for (const t of exam.tasks) {
          for (const line of t.solution) {
            const r = s.run(line);
            expect(r.exitCode, `${t.id}: exit code of '${line}'\n${r.output.map((c) => c.text).join('')}`).toBe(0);
            if (!/\|\| true$/.test(line)) expect(stderrOf(r), `${t.id}: stderr of '${line}'`).toBe('');
          }
          const score = s.scoreTask(t);
          expect(score, `${t.id} should be solved by its reference solution`).toMatchObject({ fraction: 1, guardsBroken: 0 });
          solved.push(t.id);
          // Solving a task must not undo an earlier one.
          for (const id of solved) expect(s.scoreTask(exam.tasks.find((x) => x.id === id)!).fraction, `${id} after solving ${t.id}`).toBe(1);
        }
        const result = s.finish(60 * 60_000);
        expect(result.percent).toBe(100);
        expect(result.passed).toBe(true);
        expect(result.domains.every((d) => d.percent === 100)).toBe(true);
      }),
    120_000,
  );

  it('a saved sitting restores with its clusters, nodes and answers', () =>
    withOnlyPacks(packs, () => {
      const s = new ExamSimSession(exam, undefined, 1000);
      const stdout = (r: { output: { stream: string; text: string }[] }) => r.output.filter((c) => c.stream === 'stdout').map((c) => c.text).join('');
      if (exam.initialState.openshift) {
        // An OpenShift cluster: the login, the projects and what was made in them come back.
        s.run('oc new-project kept-across-a-save');
        s.flagged.add(exam.tasks[1].id);
        const r = new ExamSimSession(exam, JSON.parse(JSON.stringify(s.snapshot(new Date(5000)))));
        expect([...r.flagged]).toEqual([exam.tasks[1].id]);
        expect(stdout(r.run('oc project -q'))).toBe('kept-across-a-save\n');
        expect(stdout(r.run('oc get nodes'))).toBe(stdout(s.run('oc get nodes')));
        return;
      }
      if (!exam.initialState.kubeClusters?.length && !exam.initialState.machines?.length) {
        // A cloud exam: the account comes back with what was done in it.
        s.run('aws s3 mb s3://kept-across-a-save');
        s.run('echo kept > ~/.kept');
        s.flagged.add(exam.tasks[1].id);
        const r = new ExamSimSession(exam, JSON.parse(JSON.stringify(s.snapshot(new Date(5000)))));
        expect([...r.flagged]).toEqual([exam.tasks[1].id]);
        expect(stdout(r.run("aws s3api list-buckets --query 'Buckets[].Name' --output text"))).toContain('kept-across-a-save');
        expect(stdout(r.run('cat ~/.kept'))).toBe('kept\n');
        return;
      }
      if (!exam.initialState.kubeClusters?.length) {
        // A machine exam: the servers come back with what was done on them.
        const host = exam.initialState.machines![0].hostname;
        s.run(`ssh ${host} 'echo kept | sudo tee /root/mark > /dev/null'`);
        s.flagged.add(exam.tasks[1].id);
        const r = new ExamSimSession(exam, JSON.parse(JSON.stringify(s.snapshot(new Date(5000)))));
        expect([...r.flagged]).toEqual([exam.tasks[1].id]);
        expect(stdout(r.run(`ssh ${host} sudo cat /root/mark`))).toBe('kept\n');
        expect(stdout(r.run('lsblk -dn -o NAME'))).toBe(stdout(s.run('lsblk -dn -o NAME')));
        return;
      }
      const contexts = s.run('kubectl config get-contexts -o name').output.map((c) => c.text).join('');
      s.run(exam.tasks[0].solution[0]);
      s.flagged.add(exam.tasks[1].id);
      const snap = JSON.parse(JSON.stringify(s.snapshot(new Date(5000))));
      const r = new ExamSimSession(exam, snap);
      expect(r.startedAt).toBe(1000);
      expect([...r.flagged]).toEqual([exam.tasks[1].id]);
      expect(r.run('kubectl config get-contexts -o name').output.map((c) => c.text).join('')).toBe(contexts);
      const node = `${contexts.split('\n')[0]}-node1`;
      expect(r.run(`ssh ${node} hostname`).output.filter((c) => c.stream === 'stdout').map((c) => c.text).join('')).toBe(`${node}\n`);
    }), 60_000);
});
