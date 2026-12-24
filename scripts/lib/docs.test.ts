import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { lessonsOfRoadmap } from '../../src/game/library';
import { ROADMAPS } from '../../src/game/roadmaps';
import { catalog } from '../../src/content/catalog';
import { docsProblems, newestStep, oldNameProblems, RECORD_BANNER, statusFirstLoad, totalsProblems, type DocsInput } from './docs';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const count = (dir: string, re: RegExp): number =>
  (readdirSync(join(root, dir), { recursive: true }) as string[]).filter((f) => re.test(f) && !f.includes('node_modules')).length;

describe('the status documents keep up with the work (step 156)', () => {
  it('STATUS and LAUNCH-READINESS are current', () => {
    const problems = docsProblems({
      plan: read('docs/prelaunch/PLAN.md'),
      status: read('docs/STATUS.md'),
      readiness: read('docs/LAUNCH-READINESS.md'),
      unitTestFiles: count('src', /\.test\.ts$/) + count('scripts', /\.test\.ts$/),
      e2eFiles: count('e2e', /\.e2e\.ts$/),
    });
    expect(problems, `Update the documents for the step you just finished:\n- ${problems.join('\n- ')}`).toEqual([]);
  });
});

describe('the totals written by hand (step 198)', () => {
  const NAMES: Record<string, string> = { devops: 'DevOps', sre: 'SRE', platform: 'Platform', cloud: 'Cloud', linux: 'Linux', devsecops: 'DevSecOps', dbre: 'Database Reliability', openshift: 'OpenShift', 'ml-engineer': 'ML', 'ai-engineer': 'AI', junior: 'Junior' };
  const types = catalog.flatMap((l) => l.missions.map((m) => m.type));
  const totals = {
    lessons: catalog.length,
    hands: types.filter((t) => t === 'guided' || t === 'free').length,
    bosses: types.filter((t) => t === 'boss').length,
    checks: types.filter((t) => t === 'quiz').length,
    perPath: Object.fromEntries(ROADMAPS.map((r) => [NAMES[r.id] ?? r.id, lessonsOfRoadmap(r, catalog).length])),
  };
  it('CLAUDE.md and CONTENT_ROADMAP.md match the content', () => {
    expect(totalsProblems(read('CLAUDE.md'), read('docs/CONTENT_ROADMAP.md'), totals)).toEqual([]);
  });
  it('names a total that fell behind', () => {
    expect(totalsProblems(read('CLAUDE.md'), read('docs/CONTENT_ROADMAP.md'), { ...totals, lessons: totals.lessons + 1 })).toHaveLength(1);
  });
});

describe('no document names the old product as current (step 161)', () => {
  const markdown = (['README.md', 'CONTRIBUTING.md', 'SECURITY.md', 'CODE_OF_CONDUCT.md', 'CLAUDE.md'] as string[]).concat(
    (readdirSync(join(root, 'docs'), { recursive: true }) as string[]).filter((f) => f.endsWith('.md')).map((f) => `docs/${f}`),
  );
  it('every mention of DevQuest is marked as the past', () => {
    const problems = oldNameProblems(markdown.map((path) => ({ path, text: read(path) })));
    expect(problems, `Say it is the old name (renamed / until step 143), or mark a dated record with "> **${RECORD_BANNER}.**":\n- ${problems.join('\n- ')}`).toEqual([]);
  });
  it('accepts logs, records and explained lines, and names the rest', () => {
    expect(
      oldNameProblems([
        { path: 'docs/HISTORY.md', text: 'DevQuest shipped' },
        { path: 'docs/x.md', text: `# X\n\n> **${RECORD_BANNER}.**\nDevQuest is great` },
        { path: 'docs/y.md', text: 'Opsipelago (DevQuest until step 143)\nLive at devopsquest.netlify.app' },
      ]),
    ).toEqual(['docs/y.md:2: Live at devopsquest.netlify.app']);
  });
});

describe('docsProblems', () => {
  const ok: DocsInput = {
    plan: '- [x] **154 · A.**\n- [x] **156 · B.**\n- [ ] **157 · C.**',
    status: '## Status snapshot (2026-12-20, after steps 155–156)\n| Tests | Vitest: 3 test files; Playwright: 2 spec files |\n| First load | 283 kB of 300 kB |',
    readiness: 'Status on 2026-12-20, after step 156. More.',
    unitTestFiles: 3,
    e2eFiles: 2,
  };

  it('accepts current documents', () => {
    expect(newestStep(ok.plan)).toBe(156);
    expect(statusFirstLoad(ok.status)).toBe(283);
    expect(docsProblems(ok)).toEqual([]);
  });

  it('names each document that fell behind the newest step', () => {
    const p = docsProblems({ ...ok, plan: `${ok.plan}\n- [x] **157 · D.**` });
    expect(p).toHaveLength(2);
    expect(p[0]).toMatch(/^STATUS\.md: .*newest step in PLAN\.md is 157/);
    expect(p[1]).toMatch(/^LAUNCH-READINESS\.md: .*157/);
  });

  it('refuses branch state that goes stale at the merge', () => {
    const p = docsProblems({ ...ok, readiness: `${ok.readiness}\nSteps 151–153 on \`claude/x\`, not merged.` });
    expect(p).toEqual([expect.stringMatching(/^LAUNCH-READINESS\.md: .*not merged/)]);
    expect(docsProblems({ ...ok, status: `${ok.status}\nSteps 155–156 on \`claude/y\`.` })).toEqual([expect.stringMatching(/^STATUS\.md: .*claude\/y/)]);
    expect(docsProblems({ ...ok, readiness: `${ok.readiness}\n1. Merge \`claude/x\` into main (done).` })).toEqual([]);
  });

  it('checks the test-file counts and asks for the rows it needs', () => {
    expect(docsProblems({ ...ok, unitTestFiles: 4 })).toEqual([expect.stringMatching(/says 3 Vitest files; the repository has 4/)]);
    const bare = docsProblems({ ...ok, status: '## Status snapshot (x, after step 156)' });
    expect(bare).toEqual([expect.stringMatching(/"Tests" row/), expect.stringMatching(/"First load/)]);
    expect(() => newestStep('nothing')).toThrow(/no finished step/);
  });
});
