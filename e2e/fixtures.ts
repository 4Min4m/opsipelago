import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, type Locator, type Page } from '@playwright/test';
import { parse } from 'yaml';

/**
 * Every test: the visitor counter is opted out (no page views from CI), and the app may not ask for any host
 * but its own — Opsipelago makes no runtime network calls, so any other request fails the test. A Content Security
 * Policy violation fails it too.
 */
export const test = base.extend<{ localOnly: void }>({
  localOnly: [
    async ({ page }, use) => {
      await page.addInitScript(() => localStorage.setItem('opsipelago-no-count', '1'));
      // E2E_CPU_SLOWDOWN=4 runs the page on a CPU four times slower, closer to a CI runner: races between timers and
      // the test show up here first (2026-12-15).
      const slowdown = Number(process.env.E2E_CPU_SLOWDOWN ?? 0);
      if (slowdown > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slowdown });
      const external: string[] = [];
      await page.route(
        (url) => url.hostname !== 'localhost' && url.protocol !== 'data:' && url.protocol !== 'blob:',
        (route) => {
          external.push(route.request().url());
          return route.abort();
        },
      );
      // Level-up, streak and badge moments cover the screen for up to 4 s: skip each one the moment it opens, as a
      // player would (Esc). A locator handler is not enough: it runs only before Playwright's next action, so a moment
      // could still open between two key presses or between filling a field and clicking (CI, 2026-12-15). The
      // dialog's own cancel event closes it through the app, and the focus goes back where it was. A test about
      // moments calls keepMoments() first.
      await page.addInitScript(() => {
        const skip = () => {
          if ((window as { dqKeepMoments?: boolean }).dqKeepMoments) return;
          for (const d of document.querySelectorAll('dialog.dq-moment[open]')) d.dispatchEvent(new Event('cancel', { cancelable: true }));
        };
        new MutationObserver(skip).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
      });
      // The first-visit notice ("Your progress is saved in this browser") follows the first command: dismiss it as a
      // player would. The backup tests call keepNotice() first.
      await page.addLocatorHandler(firstVisitNotice(page), () => firstVisitNotice(page).getByRole('button', { name: 'Got it' }).click());
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      // Zero console errors on every flow (step 137), a Content Security Policy violation included: the preview server
      // sends the production policy (scripts/lib/headers.ts). A test that causes an error on purpose (offline, a
      // refused request) lists what it expects with allowConsoleErrors().
      // What explains an error (step 158): WebKit and Firefox print an Error argument as a bare message or "JSHandle@object",
      // so the error's own stack is read from the page, and failed requests (a chunk that didn't load) are listed.
      const detail: Promise<string>[] = [];
      const failed: string[] = [];
      page.on('requestfailed', (r) => failed.push(`${r.url()} (${r.failure()?.errorText ?? 'failed'}) at ${page.url()}`));
      page.on('console', (m) => {
        if (m.type() !== 'error') return;
        const text = `${m.text()} ${m.location().url ?? ''}`.trim();
        if (allowed.get(page)?.some((re) => re.test(text))) return;
        errors.push(`console.error: ${text}`);
        detail.push(
          Promise.all(m.args().map((a) => a.evaluate((v) => (v instanceof Error ? `${v.name}: ${v.message}\n${v.stack ?? ''}` : String(v))).catch(() => '(gone)')))
            .then((parts) => `${text}\n  at ${page.url()}\n  ${parts.join('\n  ')}`)
            .catch(() => text),
        );
      });
      await use();
      expect(external, 'requests to other hosts').toEqual([]);
      const why = errors.length ? `\n${(await Promise.all(detail)).join('\n')}\nfailed requests:\n${failed.join('\n') || '(none)'}` : '';
      expect(errors, `uncaught errors in the page${why}`).toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

const allowed = new WeakMap<Page, RegExp[]>();

/** Console errors a test causes on purpose (offline, a refused request): matched against the message and its URL. */
export function allowConsoleErrors(page: Page, ...patterns: RegExp[]): void {
  allowed.set(page, [...(allowed.get(page) ?? []), ...patterns]);
}

/** An open moment dialog (level-up, streak, badge). */
export function moments(page: Page): Locator {
  return page.locator('dialog.dq-moment[open]');
}

/**
 * Skip every queued moment and wait until no next one follows (they come 300 ms apart), so a key pressed after this
 * reaches the page, not a moment that appeared in between.
 */
export async function skipMoments(page: Page): Promise<void> {
  await expect
    .poll(async () => {
      if (await moments(page).count()) {
        await page.keyboard.press('Escape');
        return false;
      }
      await page.waitForTimeout(600);
      return (await moments(page).count()) === 0;
    })
    .toBe(true);
}

/** The first-visit notice about where progress is saved. */
export function firstVisitNotice(page: Page): Locator {
  return page.getByRole('region', { name: 'Your progress is saved in this browser' });
}

/** Let the first-visit notice stay on screen (the fixture dismisses it otherwise). */
export async function keepNotice(page: Page): Promise<void> {
  await page.removeLocatorHandler(firstVisitNotice(page));
}

/** Let moments stay on screen (the fixture skips them otherwise). */
export async function keepMoments(page: Page): Promise<void> {
  await page.addInitScript(() => ((window as { dqKeepMoments?: boolean }).dqKeepMoments = true));
  await page.evaluate(() => ((window as { dqKeepMoments?: boolean }).dqKeepMoments = true));
}

const PROMPT = /\$\s*$/;

/** The terminal's visible text, one string per row. */
async function rows(page: Page): Promise<string[]> {
  return page.locator('.xterm-rows > div').allInnerTexts();
}

/** Whole visible terminal text, wrapped rows joined. */
export async function screen(page: Page): Promise<string> {
  return (await rows(page)).join('\n');
}

/** A phone layout's tab (Lessons / Task / Terminal). */
export function phoneTab(page: Page, name: string): Locator {
  return page.getByRole('tab', { name, exact: true }).or(page.getByRole('button', { name, exact: true })).first();
}

/** On a phone the terminal and the task are tabs: show the terminal. */
async function showTerminal(page: Page): Promise<Locator> {
  const term = page.locator('.xterm').first();
  if (!(await term.isVisible())) await phoneTab(page, 'Terminal').click();
  return term;
}

/** Type a command and wait until the prompt is back. */
export async function sh(page: Page, cmd: string): Promise<void> {
  const term = await showTerminal(page);
  const before = await screen(page);
  await term.click();
  await page.keyboard.type(cmd);
  await page.keyboard.press('Enter');
  await expect
    .poll(async () => {
      const text = await screen(page);
      const last = text.split('\n').filter((l) => l.trim()).pop() ?? '';
      return text !== before && PROMPT.test(last) && !last.includes(cmd.slice(0, 20));
    })
    .toBe(true);
}

/** Print `cmd`'s output between markers and return it (whitespace removed: rows wrap). */
export async function capture(page: Page, cmd: string): Promise<string> {
  await sh(page, `echo "<<$(${cmd})>>"`);
  const text = (await screen(page)).replace(/\s/g, '');
  const m = [...text.matchAll(/<<([^<>]*)>>/g)].pop();
  if (!m) throw new Error(`no output from ${cmd}`);
  return m[1];
}

/** Open a sandbox preset and wait until its setup has run. */
export async function sandbox(page: Page, preset: string): Promise<void> {
  await page.goto(`/sandbox/${preset}`);
  // A notebook mission has cells instead of a prompt.
  if (await page.locator('.notebook').count()) return;
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await expect.poll(async () => PROMPT.test((await screen(page)).split('\n').filter((l) => l.trim()).pop() ?? ''), { timeout: 60_000 }).toBe(true);
}

/** Open the 🌐 Browser view (and, with `app`, that bookmark). */
export async function browser(page: Page, app?: RegExp): Promise<Locator> {
  const views = page.getByRole('tab', { name: 'Browser', exact: true });
  // Missions keep the views in the Console pane: a tab under 1024 px, a drawer from 1024 to 1279 px.
  if (!(await views.isVisible())) {
    const pane = page.getByRole('tab', { name: 'Console', exact: true }).or(page.getByRole('button', { name: 'Console', exact: true })).first();
    if (await pane.isVisible()) await pane.click();
    else await phoneTab(page, 'Terminal').click();
  }
  await views.click();
  const pane = page.locator('.browser').first();
  if (app) await pane.getByRole('button', { name: app }).first().click();
  return pane;
}

export interface IndexedLesson {
  id: string;
  /** Its folder under src/content/. */
  roadmap: string;
  branch: string;
  prerequisites: string[];
  missions: string[];
  /** Mission type by id. */
  types: Record<string, string>;
}

/** Every lesson's id, folder, branch, prerequisites and missions, read from the content files. */
export function lessonIndex(): Map<string, IndexedLesson> {
  const out = new Map<string, IndexedLesson>();
  const root = join(process.cwd(), 'src', 'content');
  for (const dir of readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    for (const f of readdirSync(join(root, dir.name)).filter((x) => x.endsWith('.yaml'))) {
      const l = parse(readFileSync(join(root, dir.name, f), 'utf8')) as { id?: string; branch?: string; prerequisites?: string[]; missions?: { id: string; type: string }[] };
      if (l?.id && l.missions)
        out.set(l.id, {
          id: l.id,
          roadmap: dir.name,
          branch: l.branch ?? '',
          prerequisites: l.prerequisites ?? [],
          missions: l.missions.map((m) => m.id),
          types: Object.fromEntries(l.missions.map((m) => [m.id, m.type])),
        });
    }
  }
  return out;
}

/**
 * Open mission `n` (1-based) of a lesson as a learner who finished everything before it: every
 * mission of its prerequisite chain and its earlier missions are marked done in the saved profile.
 */
/**
 * Opens a mission; a boss fight's intro is passed with "Face the boss" unless `intro` keeps it on screen. `done` marks
 * more missions done; `active` switches the path being played.
 */
export async function openMission(page: Page, lesson: string, n: number, { intro = false, done: more = [] as string[], active = '' } = {}): Promise<void> {
  const index = lessonIndex();
  const done = new Set<string>();
  const walk = (id: string) => {
    const l = index.get(id);
    if (!l) throw new Error(`unknown lesson ${id}`);
    for (const p of l.prerequisites) walk(p);
    if (id !== lesson) l.missions.forEach((m) => done.add(m));
  };
  walk(lesson);
  index.get(lesson)!.missions.slice(0, n - 1).forEach((m) => done.add(m));
  more.forEach((m) => done.add(m));
  await page.goto('/');
  await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), STORAGE_KEY)).not.toBeNull();
  await page.evaluate(([k, ids, role]) => {
    const saved = JSON.parse(localStorage.getItem(k as string)!);
    if (role) saved.state.active = role;
    const shared = saved.state.shared ?? saved.state.progress;
    for (const id of ids as string[]) shared.missions[id] = { bestXp: 0, completions: 1, firstCompletedAt: new Date().toISOString(), noHints: true, onPar: true };
    localStorage.setItem(k as string, JSON.stringify(saved));
  }, [STORAGE_KEY, [...done], active] as const);
  // Reload before navigating: opening another roadmap's lesson saves the store, which would write the old profile back.
  await page.reload();
  await page.goto(`/lessons/${lesson}/${n}`);
  const face = page.getByRole('button', { name: 'Face the boss' });
  await face.or(page.locator('.xterm, .notebook').first()).first().waitFor({ state: 'attached', timeout: 60_000 });
  if (await face.isVisible()) {
    if (intro) return;
    await face.click();
    await page.locator('.xterm, .notebook').first().waitFor({ state: 'attached', timeout: 60_000 });
  }
  // A notebook mission has cells instead of a prompt.
  if (await page.locator('.notebook').count()) return;
  await page.locator('.xterm').first().waitFor({ state: 'attached', timeout: 60_000 });
  await expect.poll(async () => PROMPT.test((await screen(page)).split('\n').filter((l) => l.trim()).pop() ?? ''), { timeout: 60_000 }).toBe(true);
}

export const STORAGE_KEY = 'opsipelago-progress';
