/**
 * The docs guard (step 156): the hand-written status documents must keep up with the work. No test can tell whether
 * a sentence is true, but these slips can be caught, and each one has happened:
 *
 * - STATUS.md's heading, LAUNCH-READINESS.md's status line and the next-session prompt name the newest step, the
 *   highest `- [x] **N ·` entry in `docs/prelaunch/PLAN.md` (the step log since step 106). A step that is committed
 *   without updating them fails the unit tests.
 * - STATUS.md and LAUNCH-READINESS.md don't describe a branch as "not merged": that is true only until the merge, and
 *   then the merged text is wrong on `main`. Branch state is on GitHub; the documents describe what the newest step
 *   left.
 * - The next-session prompt points at the newest checkpoint in CHECKPOINT.md.
 * - STATUS.md's test-file counts match the repository, and its first-load figure matches the build
 *   (`scripts/check-bundle.mjs` compares it with what it measures).
 *
 * Pure functions; `docs.test.ts` runs them on the repository, CI runs that test on every push (`docs.yml` also on
 * documentation-only pushes, which skip the main CI).
 */

/** The newest finished step in the step log. */
export function newestStep(plan: string): number {
  const steps = [...plan.matchAll(/^- \[x\] \*\*(\d+)\s*·/gm)].map((m) => Number(m[1]));
  if (!steps.length) throw new Error('docs: no finished step ("- [x] **N ·") in docs/prelaunch/PLAN.md');
  return Math.max(...steps);
}

/** The highest step number in a piece of text ("after steps 152–153" → 153). */
const highestStep = (text: string): number | null => {
  const ns = [...text.matchAll(/\b(\d{2,4})\b/g)].map((m) => Number(m[1])).filter((n) => n < 1900);
  return ns.length ? Math.max(...ns) : null;
};

/** The "First load" row of STATUS.md, in kB, or null when there is none. */
export function statusFirstLoad(status: string): number | null {
  const row = /^\|\s*First load\s*\|([^|]*)\|/m.exec(status)?.[1];
  const kb = row ? /([\d.]+)\s*kB/.exec(row)?.[1] : undefined;
  return kb ? Number(kb) : null;
}

export interface DocsInput {
  plan: string;
  status: string;
  readiness: string;
  nextPrompt: string;
  checkpoint: string;
  unitTestFiles: number;
  e2eFiles: number;
}

/** Everything out of step, one sentence each, with what to do; empty when the documents are current. */
export function docsProblems(d: DocsInput): string[] {
  const out: string[] = [];
  const step = newestStep(d.plan);

  const heading = /^## Status snapshot \(([^)]*)\)/m.exec(d.status)?.[1];
  if (!heading) out.push('STATUS.md: no "## Status snapshot (<date>, after step N)" heading.');
  else if (highestStep(heading) !== step) out.push(`STATUS.md: the heading says "${heading}", but the newest step in PLAN.md is ${step}. Update the snapshot for step ${step}.`);

  const line = /Status on ([^.]*?after steps? [^.(]*)/.exec(d.readiness)?.[1];
  if (!line) out.push('LAUNCH-READINESS.md: no "Status on <date>, after step N" line.');
  else if (highestStep(line) !== step) out.push(`LAUNCH-READINESS.md: the status line says "${line.trim()}", but the newest step in PLAN.md is ${step}. Update the checklist for step ${step}.`);

  const from = /numbering from \*\*step (\d+)\*\*/.exec(d.nextPrompt)?.[1];
  if (!from) out.push('NEXT_SESSION_PROMPT.md: no "numbering from **step N**" line.');
  else if (Number(from) !== step + 1) out.push(`NEXT_SESSION_PROMPT.md: the next session would continue from step ${from}; it should be step ${step + 1}.`);

  const newest = /^## Checkpoint (\d+)\b/m.exec(d.checkpoint)?.[1];
  const named = /docs\/CHECKPOINT\.md` \(Checkpoint (\d+)\)/.exec(d.nextPrompt)?.[1];
  if (newest && named !== newest) out.push(`NEXT_SESSION_PROMPT.md: it sends the next session to Checkpoint ${named ?? '(none)'}; the newest in CHECKPOINT.md is ${newest}.`);

  for (const [name, text] of [['STATUS.md', d.status], ['LAUNCH-READINESS.md', d.readiness]] as const) {
    const m = /[^.\n]*(\b(not merged|unmerged)\b|\bon `claude\/)[^.\n]*/i.exec(text);
    if (m) out.push(`${name}: "${m[0].trim()}": branch state goes stale at the merge. Describe what the newest step left on the branch as if merged (GitHub shows what is merged).`);
  }

  const tests = /^\|\s*Tests\s*\|([^|]*)\|/m.exec(d.status)?.[1] ?? '';
  const vitest = /Vitest:? (\d+) test files/.exec(tests)?.[1];
  const playwright = /Playwright:? (\d+) spec files/.exec(tests)?.[1];
  if (!vitest || !playwright) out.push('STATUS.md: the "Tests" row should read "Vitest: N test files; Playwright: M spec files ...".');
  else {
    if (Number(vitest) !== d.unitTestFiles) out.push(`STATUS.md: "Tests" says ${vitest} Vitest files; the repository has ${d.unitTestFiles}.`);
    if (Number(playwright) !== d.e2eFiles) out.push(`STATUS.md: "Tests" says ${playwright} Playwright files; the repository has ${d.e2eFiles}.`);
  }

  if (statusFirstLoad(d.status) === null) out.push('STATUS.md: no "First load | N kB of 300 kB" row (scripts/check-bundle.mjs checks it after a build).');
  return out;
}
