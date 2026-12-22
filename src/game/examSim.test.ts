import { describe, expect, it } from 'vitest';
import '../sim';
import { ExamSim, ExamSimSession, savedUsedMs, type ExamSimSnapshot } from './examSim';

const exam: ExamSim = {
  id: 'mini',
  title: 'Mini',
  modelledOn: 'Nothing',
  summary: 's',
  intro: 'i',
  minutes: 10,
  passPercent: 60,
  xp: 50,
  initialState: { files: { '/home/student/keep.txt': 'keep\n' } },
  tasks: [
    {
      id: 'a',
      title: 'Write a file and keep another',
      weight: 60,
      domain: 'Files',
      prompt: 'p',
      validator: {
        checks: [
          { type: 'fileContains', path: '/home/student/out.txt', text: 'done' },
          { type: 'fileExists', path: '/home/student/keep.txt' },
        ],
        guards: [{ type: 'fileExists', path: '/home/student/keep.txt' }],
      },
      solution: ['echo done > out.txt'],
    },
    { id: 'b', title: 'A directory', weight: 40, domain: 'Dirs', prompt: 'p', setup: ['mkdir -p /tmp/x'], validator: { checks: [{ type: 'fileExists', path: '/home/student/d', kind: 'dir' }] }, solution: ['mkdir d'] },
  ],
};

describe('ExamSimSession', () => {
  it('a check that held at the start only counts once the rest of the task is done', () => {
    const s = new ExamSimSession(exam, undefined, 0);
    expect(s.scoreTask(exam.tasks[0])).toMatchObject({ passed: 0, total: 2, fraction: 0 });
    s.run('echo done > out.txt');
    expect(s.scoreTask(exam.tasks[0])).toMatchObject({ passed: 2, fraction: 1, points: 60 });
  });

  it('a broken guard halves the task; weights make the score; setup is hidden from history', () => {
    const s = new ExamSimSession(exam, undefined, 0);
    expect(s.shell.state.history).toEqual([]);
    s.run('echo done > out.txt');
    s.run('rm keep.txt');
    expect(s.scoreTask(exam.tasks[0])).toMatchObject({ passed: 1, guardsBroken: 1, fraction: 0.25, points: 15 });
    s.run('mkdir d');
    const r = s.finish(5 * 60_000);
    expect(r).toMatchObject({ percent: 55, passed: false, elapsedMs: 300_000 });
    expect(r.domains).toEqual([{ domain: 'Files', percent: 25 }, { domain: 'Dirs', percent: 100 }]);
  });

  it('the clock: remaining time, and elapsed time is capped at the limit', () => {
    const s = new ExamSimSession(exam, undefined, 1_000);
    expect(s.remaining(61_000)).toBe(540_000);
    expect(s.finish(10_000_000).elapsedMs).toBe(600_000);
  });

  it('the clock pauses, and a saved sitting keeps the time used, not the time since it started', () => {
    const s = new ExamSimSession(exam, undefined, 0);
    s.pause(60_000);
    expect(s.paused).toBe(true);
    expect(s.remaining(500_000)).toBe(540_000);
    s.resume(500_000);
    expect(s.remaining(530_000)).toBe(510_000);
    expect(s.finish(530_000).elapsedMs).toBe(90_000);
    // Saved at 530 s, reopened an hour later: the clock picks up where it stopped.
    const snap = JSON.parse(JSON.stringify(s.snapshot(new Date(530_000)))) as ExamSimSnapshot;
    expect(snap.usedMs).toBe(90_000);
    const back = new ExamSimSession(exam, snap, 4_000_000);
    expect(back.remaining(4_000_000)).toBe(510_000);
  });

  it('the clock record is newer than the last snapshot when the learner only read', () => {
    const s = new ExamSimSession(exam, undefined, 0);
    const snap = JSON.parse(JSON.stringify(s.snapshot(new Date(10_000)))) as ExamSimSnapshot;
    const clock = s.clock(70_000);
    expect(savedUsedMs(snap, clock, 9_000_000)).toBe(70_000);
    expect(savedUsedMs(snap, { ...clock, startedAt: 1 }, 9_000_000)).toBe(10_000);
    expect(new ExamSimSession(exam, snap, 9_000_000, clock).remaining(9_000_000)).toBe(530_000);
  });

  it('a save from before the pausable clock counts the wall clock, as it did', () => {
    const s = new ExamSimSession(exam, undefined, 0);
    const snap = JSON.parse(JSON.stringify(s.snapshot(new Date(10_000)))) as ExamSimSnapshot;
    delete snap.usedMs;
    expect(new ExamSimSession(exam, snap, 100_000).remaining(100_000)).toBe(500_000);
  });

  it('snapshots keep the machine, flags, notes and the baseline', () => {
    const s = new ExamSimSession(exam, undefined, 0);
    s.run('echo done > out.txt');
    s.flagged.add('b');
    s.notes = 'n';
    const r = new ExamSimSession(exam, JSON.parse(JSON.stringify(s.snapshot())));
    expect(r.scoreTask(exam.tasks[0]).fraction).toBe(1);
    expect([...r.flagged]).toEqual(['b']);
    expect(r.notes).toBe('n');
    r.run('rm out.txt');
    expect(r.scoreTask(exam.tasks[0]).passed).toBe(0);
  });

  it('a task on a server runs its setup there, as root; commandResult runs on a copy and keeps nothing', () => {
    const onServer: ExamSim = {
      ...exam,
      id: 'servers',
      initialState: { machines: [{ hostname: 'web1', ip: '10.0.9.10', user: 'student' }] },
      tasks: [
        {
          id: 'srv',
          title: 'On web1',
          host: 'web1',
          weight: 50,
          domain: 'Servers',
          prompt: 'p',
          setup: ['mkdir -p /etc/app', 'echo broken > /etc/app/mode'],
          validator: { checks: [{ type: 'onHost', host: 'web1', check: { type: 'fileContains', path: '/etc/app/mode', text: 'fixed' } }] },
          solution: ["ssh web1 'echo fixed | sudo tee /etc/app/mode'"],
        },
        {
          id: 'script',
          title: 'A script',
          weight: 50,
          domain: 'Scripts',
          prompt: 'p',
          validator: { checks: [{ type: 'commandResult', command: './hello.sh world && touch /home/student/made-by-check', exitCode: 0, stdout: '^hello world\\n$' }] },
          solution: ["printf '#!/bin/bash\\necho hello $1\\n' > hello.sh", 'chmod +x hello.sh'],
        },
      ],
    };
    const s = new ExamSimSession(onServer, undefined, 0);
    const out = (line: string) => s.run(line).output.filter((c) => c.stream === 'stdout').map((c) => c.text).join('');
    expect(out('ssh web1 cat /etc/app/mode')).toBe('broken\n');
    expect(out('ssh web1 ls -l /etc/app/mode')).toContain(' root root ');
    expect(out('ssh web1 history')).not.toContain('broken');
    expect(s.scoreTask(onServer.tasks[0]).fraction).toBe(0);
    s.run(onServer.tasks[0].solution[0]);
    expect(s.scoreTask(onServer.tasks[0]).fraction).toBe(1);
    expect(s.scoreTask(onServer.tasks[1]).fraction).toBe(0);
    for (const l of onServer.tasks[1].solution) s.run(l);
    expect(s.scoreTask(onServer.tasks[1]).fraction).toBe(1);
    expect(out('ls /home/student')).not.toContain('made-by-check');
  });
});
