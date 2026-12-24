import { TRACK_DESCRIPTIONS } from './trackTexts';
import { describe, expect, it } from 'vitest';
import { capstones, examSims, lessons } from '../content';
import { capstonesOf, examSimsOf } from '../content/catalog';
import { EXAMS, examsOf } from './exams';
import { branchLessons, branchTitle, lessonsOfRoadmap, roadmapExtrasProblems, roadmapIncludes, roadmapProblems } from './library';
import * as P from './progress';
import { Roadmap, ROADMAPS } from './roadmaps';
import type { SessionStats } from './session';

const stats: SessionStats = { commands: 1, par: 3, hintsUsed: 0, hintXpCost: 0, mistakes: 0, failedChecks: 0 };

/** A role that borrows lessons from the DevOps folder (the shape the SRE role will have). */
const ROLE: Roadmap = {
  id: 'ml-engineer',
  title: 'Test role',
  icon: '🧪',
  description: 'borrows lessons',
  tracks: [{ id: 't', title: 'T' }],
  branches: [
    { id: 'shell', title: 'Shell', icon: '🐧', track: 't', lessons: ['linux-basics', 'files-permissions'] },
    { id: 'theory', title: 'SRE', icon: '📈', track: 't', lessons: ['sre'] },
    { id: 'empty', title: 'Soon', icon: '…', track: 't', lessons: [] },
  ],
};

describe('lesson library', () => {
  it('names a lesson by its home branch title', () => {
    const find = (id: string) => lessons.find((l) => l.id === id)!;
    expect(branchTitle(find('cl-iam'))).toBe('IAM & Least Privilege');
    expect(branchTitle({ ...find('cl-iam'), branch: 'no-such-branch' })).toBe('no such branch');
  });

  it('every real roadmap references existing lessons and shows its whole folder', () => {
    for (const r of ROADMAPS) expect(roadmapProblems(r, lessons), r.id).toEqual([]);
  });

  it('every track has its description in trackTexts.ts, and nothing else is there (step 188)', () => {
    const ids = ROADMAPS.flatMap((r) => r.tracks.map((t) => t.id));
    expect(new Set(ids).size, 'track ids are unique across roadmaps').toBe(ids.length);
    expect(Object.keys(TRACK_DESCRIPTIONS).sort()).toEqual([...ids].sort());
    for (const id of ids) expect(TRACK_DESCRIPTIONS[id].length, id).toBeGreaterThan(5);
  });

  it('keeps the course order of a folder roadmap', () => {
    const devops = ROADMAPS.find((r) => r.id === 'devops')!;
    // Step 187: DevOps also shows the Junior folder's first-job, listed in its own branch.
    expect(lessonsOfRoadmap(devops, lessons).filter((l) => l.roadmap === 'devops').map((l) => l.id)).toEqual(lessons.filter((l) => l.roadmap === 'devops').map((l) => l.id));
  });

  it('lets a role borrow lessons from another folder, in branch order', () => {
    expect(lessonsOfRoadmap(ROLE, lessons).map((l) => l.id)).toEqual(['linux-basics', 'files-permissions', 'sre']);
    expect(branchLessons(ROLE, ROLE.branches[1], lessons).map((l) => l.id)).toEqual(['sre']);
    expect(roadmapIncludes(ROLE, 'sre', lessons)).toBe(true);
    expect(roadmapIncludes(ROLE, 'docker-basics', lessons)).toBe(false);
    expect(roadmapProblems(ROLE, lessons).filter((x) => !x.includes('folder'))).toEqual([]);
  });

  it('shares progress: a lesson finished in one role shows complete in the other', () => {
    const linux = lessons.find((l) => l.id === 'linux-basics')!;
    let p = P.initialProgress();
    for (const m of linux.missions) p = P.completeMission(p, m, stats, new Date('2026-11-30T10:00:00')).progress;
    const tree = P.skillTree(p, lessons, ROLE);
    expect(tree[0].lessons.map((n) => [n.lesson.id, n.status])).toEqual([
      ['linux-basics', 'complete'],
      ['files-permissions', 'available'],
    ]);
    expect(tree[2].status).toBe('coming-soon');
    expect(P.lessonsInTreeOrder(lessonsOfRoadmap(ROLE, lessons), ROLE).map((l) => l.id)).toEqual(['linux-basics', 'files-permissions', 'sre']);
  });

  it('roadmaps borrow capstones, exams and exam simulators that exist', () => {
    for (const r of ROADMAPS) expect(roadmapExtrasProblems(r, { capstones, exams: EXAMS, examSims }), r.id).toEqual([]);
    expect(capstonesOf('sre').map((c) => c.id)).toEqual(['incident-week', 'build-a-server', 'kube-platform', 'slow-database']);
    expect(capstonesOf('dbre').map((c) => c.id)).toEqual(['slow-database', 'build-a-server', 'three-tier']);
    expect(examsOf('sre').map((e) => e.id)).toEqual(['sre-practice', 'observability', 'lfcs', 'cka']);
    expect(examSimsOf('sre').map((e) => e.id)).toEqual(['cka-sim']);
    expect(capstonesOf('platform').map((c) => c.id)).toEqual(['kube-platform', 'ship-the-shop']);
    expect(examsOf('platform').map((e) => e.id)).toEqual(['platform-practice', 'cka', 'terraform']);
    expect(capstonesOf('openshift').map((c) => c.id)).toEqual(['moving-in', 'kube-platform']);
    expect(examsOf('openshift').map((e) => e.id)).toEqual(['openshift-practice', 'cka']);
    expect(examSimsOf('openshift').map((e) => e.id)).toEqual(['openshift-admin-sim', 'cka-sim']);
    expect(examsOf('dbre').map((e) => e.id)).toEqual(['databases', 'lfcs', 'aws']);
    expect(examsOf('cloud').map((e) => e.id)).toEqual(['aws', 'terraform', 'lfcs']);
    expect(capstonesOf('cloud').map((c) => c.id)).toEqual(['landing-zone', 'three-tier', 'build-a-server']);
    expect(examsOf('devops').map((e) => e.id)).toEqual(['lfcs', 'cka', 'ckad', 'cks', 'terraform', 'aws', 'observability']);
    const bad: Roadmap = { ...ROLE, id: 'sre', capstones: ['nope', 'build-a-server', 'build-a-server'], exams: ['lfcs'], examSims: ['nope'] };
    expect(roadmapExtrasProblems(bad, { capstones, exams: EXAMS, examSims })).toEqual([
      "unknown capstone 'nope'",
      "capstone 'build-a-server' is listed twice",
      "unknown exam simulator 'nope'",
    ]);
  });

  it('reports broken references', () => {
    const broken: Roadmap = { ...ROLE, branches: [{ id: 'b', title: 'B', icon: '', track: 't', lessons: ['files-permissions', 'nope', 'files-permissions'] }] };
    const problems = roadmapProblems(broken, lessons);
    expect(problems).toContain("branch 'b': unknown lesson 'nope'");
    expect(problems).toContain("branch 'b': lesson 'files-permissions' is listed twice");
    expect(problems).toContain("lesson 'files-permissions' needs 'linux-basics', which this roadmap doesn't show");
  });
});
