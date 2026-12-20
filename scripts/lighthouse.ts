import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { LIGHTHOUSE_PAGES, LIGHTHOUSE_VERSION, lighthouseReport, medianRun, PERF_RUNS, type PageResult } from './lib/lighthouse';

/**
 * Step 137 (brief 5.3): Lighthouse, mobile, on the landing page (every category) and the main pages (accessibility,
 * best practices, SEO), with the pre-installed Chromium. Writes docs/prelaunch/lighthouse-report.md and fails when
 * a score is under its budget. Needs the production build served: `npx vite preview --port 4173` (or `BASE_URL`).
 * Lighthouse runs through npx at a pinned version: it is an authoring tool, not a dependency of the app.
 * The visitor counter's host is blocked, so audits never count a visit.
 */
const root = join(__dirname, '..');
const base = process.env.BASE_URL ?? 'http://localhost:4173';
const out = join(root, '.cache/lighthouse');
mkdirSync(out, { recursive: true });

/** One Lighthouse run of a page. */
function audit(page: (typeof LIGHTHOUSE_PAGES)[number], run: number): PageResult {
  const file = join(out, `${page.path.replace(/\W+/g, '_') || 'root'}${run ? `-${run}` : ''}.json`);
  execFileSync(
    'npx',
    [
      '-y',
      `lighthouse@${LIGHTHOUSE_VERSION}`,
      base + page.path,
      '--quiet',
      '--form-factor=mobile',
      `--only-categories=${page.categories.join(',')}`,
      '--blocked-url-patterns=*goatcounter*',
      '--chrome-flags=--headless=new --no-sandbox --disable-component-update --no-first-run',
      '--output=json',
      `--output-path=${file}`,
    ],
    { env: { ...process.env, CHROME_PATH: chromium.executablePath() }, stdio: 'inherit' },
  );
  const lhr = JSON.parse(readFileSync(file, 'utf8'));
  const scores = Object.fromEntries(Object.values<{ id: string; score: number }>(lhr.categories).map((c) => [c.id, Math.round(c.score * 100)]));
  const failing = Object.values<{ id: string; title: string; score: number | null; scoreDisplayMode: string }>(lhr.audits)
    .filter((a) => a.score !== null && a.score < 1 && ['binary', 'numeric', 'metricSavings'].includes(a.scoreDisplayMode))
    .map((a) => a.id);
  const metrics = page.categories.includes('performance')
    ? Object.fromEntries(['first-contentful-paint', 'largest-contentful-paint', 'total-blocking-time', 'cumulative-layout-shift', 'speed-index'].map((k) => [k, lhr.audits[k].displayValue as string]))
    : undefined;
  console.log(`lighthouse: ${page.path} ${Object.entries(scores).map(([k, v]) => `${k} ${v}`).join(' · ')}`);
  return { path: page.path, scores, failing, metrics };
}

// Step 160: performance moves by several points between runs (the live check's landing page scored 89 once), so a
// page measured for performance runs PERF_RUNS times and the run with the median performance score counts.
const results: PageResult[] = LIGHTHOUSE_PAGES.map((page) =>
  page.categories.includes('performance') ? medianRun(Array.from({ length: PERF_RUNS }, (_, i) => audit(page, i + 1))) : audit(page, 0),
);
// Against another address (BASE_URL, e.g. the live site in the live checks workflow) the report goes to REPORT, or
// .cache/lighthouse/report.md: docs/prelaunch/lighthouse-report.md stays the local build's measured report.
const local = !process.env.BASE_URL || /^https?:\/\/localhost\b/.test(base);
const { markdown, problems } = lighthouseReport(results, local ? undefined : base);
const reportFile = process.env.REPORT ?? (local ? join(root, 'docs/prelaunch/lighthouse-report.md') : join(out, 'report.md'));
writeFileSync(reportFile, markdown);
if (problems.length) {
  console.error(`lighthouse: under budget:\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`lighthouse: every page within budget (${reportFile})`);
