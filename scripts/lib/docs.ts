/**
 * The docs guard (step 156): the hand-written status documents must keep up with the work. No test can tell whether
 * a sentence is true, but these slips can be caught, and each one has happened:
 *
 * - STATUS.md's heading and LAUNCH-READINESS.md's status line name the newest step, the
 *   highest `- [x] **N ·` entry in `docs/prelaunch/PLAN.md` (the step log since step 106; the next step is that + 1).
 *   A step that is committed without updating them fails the unit tests. (The next-session prompt was checked too
 *   until step 157, when it left the repository: the session gives it in the chat.)
 * - STATUS.md and LAUNCH-READINESS.md don't describe a branch as "not merged": that is true only until the merge, and
 *   then the merged text is wrong on `main`. Branch state is on GitHub; the documents describe what the newest step
 *   left.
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

/**
 * Old names (step 161): the product was DevQuest (`devopsquest.netlify.app`) until step 143. A document may still
 * name it, but only where a reader can tell it is the past: the step logs (HISTORY, CHECKPOINT, PLAN) are exempt;
 * a dated record carries the banner "Record, kept as written" near its top; anywhere else the line itself says so
 * (renamed, until/since step, formerly, old, kept on purpose, or one of the file markers kept for old saves).
 */
export const OLD_NAME = /devquest|devopsquest|devops[- ]quest/i;
const LOGS = ['docs/HISTORY.md', 'docs/CHECKPOINT.md', 'docs/prelaunch/PLAN.md'];
const EXPLAINED = /renam|until step|since step|formerly|\bold\b|kept|never create|goatcounter|devquest-(tar|gzip|zip|docker)|DEVQUEST-PICKLE/i;
export const RECORD_BANNER = 'Record, kept as written';

/** Lines naming the old product as if it were current, as "path:line: text". */
export function oldNameProblems(files: { path: string; text: string }[]): string[] {
  const out: string[] = [];
  for (const { path, text } of files) {
    if (LOGS.includes(path)) continue;
    const lines = text.split('\n');
    if (lines.slice(0, 15).some((l) => l.includes(RECORD_BANNER))) continue;
    lines.forEach((l, i) => {
      if (OLD_NAME.test(l) && !EXPLAINED.test(l)) out.push(`${path}:${i + 1}: ${l.trim().slice(0, 120)}`);
    });
  }
  return out;
}

export interface ContentTotals {
  lessons: number;
  hands: number;
  bosses: number;
  checks: number;
  /** Lessons per roadmap title, as CONTENT_ROADMAP.md writes them. */
  perPath: Record<string, number>;
}

/** The totals written by hand in CLAUDE.md and CONTENT_ROADMAP.md (step 198): each one that no longer matches the content. */
export function totalsProblems(claude: string, roadmap: string, t: ContentTotals): string[] {
  const out: string[] = [];
  const want = (file: string, text: string, phrase: string) => {
    if (!text.replace(/\s+/g, ' ').includes(phrase)) out.push(`${file}: expected "${phrase}" (the content changed: update the totals).`);
  };
  want('CLAUDE.md', claude, `${t.hands} guided/free missions, ${t.bosses} boss fights, ${t.checks} knowledge checks`);
  want('CONTENT_ROADMAP.md', roadmap, `${t.lessons} lessons in one library across ${Object.keys(t.perPath).length} roadmaps`);
  want('CONTENT_ROADMAP.md', roadmap, `${t.hands} hands-on missions, ${t.bosses} boss fights, ${t.checks} knowledge checks`);
  for (const [name, n] of Object.entries(t.perPath)) want('CONTENT_ROADMAP.md', roadmap, `${name} ${n}`);
  return out;
}
