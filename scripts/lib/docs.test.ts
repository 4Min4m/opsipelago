import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { docsProblems, newestStep, statusFirstLoad, type DocsInput } from './docs';

const root = resolve(__dirname, '../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const count = (dir: string, re: RegExp): number =>
  (readdirSync(join(root, dir), { recursive: true }) as string[]).filter((f) => re.test(f) && !f.includes('node_modules')).length;

describe('the status documents keep up with the work (step 156)', () => {
  it('STATUS, LAUNCH-READINESS and the next-session prompt are current', () => {
    const problems = docsProblems({
      plan: read('docs/prelaunch/PLAN.md'),
      status: read('docs/STATUS.md'),
      readiness: read('docs/LAUNCH-READINESS.md'),
      nextPrompt: read('docs/NEXT_SESSION_PROMPT.md'),
      checkpoint: read('docs/CHECKPOINT.md'),
      unitTestFiles: count('src', /\.test\.ts$/) + count('scripts', /\.test\.ts$/),
      e2eFiles: count('e2e', /\.e2e\.ts$/),
    });
    expect(problems, `Update the documents for the step you just finished:\n- ${problems.join('\n- ')}`).toEqual([]);
  });
});

describe('docsProblems', () => {
  const ok: DocsInput = {
    plan: '- [x] **154 · A.**\n- [x] **156 · B.**\n- [ ] **157 · C.**',
    status: '## Status snapshot (2026-12-20, after steps 155–156)\n| Tests | Vitest: 3 test files; Playwright: 2 spec files |\n| First load | 283 kB of 300 kB |',
    readiness: 'Status on 2026-12-20, after step 156. More.',
    nextPrompt: 'the top of `docs/CHECKPOINT.md` (Checkpoint 15); continuing the numbering from **step 157**.',
    checkpoint: '# Checkpoints\n\n## Checkpoint 15 — x\n\n## Checkpoint 14 — y',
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
    expect(p).toHaveLength(3);
    expect(p[0]).toMatch(/^STATUS\.md: .*newest step in PLAN\.md is 157/);
    expect(p[1]).toMatch(/^LAUNCH-READINESS\.md: .*157/);
    expect(p[2]).toMatch(/should be step 158/);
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
    expect(docsProblems({ ...ok, checkpoint: '## Checkpoint 16 — z\n## Checkpoint 15' })).toEqual([expect.stringMatching(/Checkpoint 15; the newest in CHECKPOINT\.md is 16/)]);
  });
});
