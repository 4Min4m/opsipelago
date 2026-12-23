import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { APP_NAME, SITE_HOST } from '../../src/config/site';
import { findAchievementPage } from '../../src/game/achievementPages';
import { ISLAND_NAMES, ISLAND_TONES } from '../../src/game/archipelago';
import { findRoadmap } from '../../src/game/roadmaps';
import { PAGE_TITLES } from '../../src/ui/pages/titles';
import { prerenderRoutes } from '../../src/ui/prerenderRoutes';
import { Route, routePath } from '../../src/ui/router';
import { OG_SIZE, ogFileName } from '../../src/ui/ogImage';

/**
 * Share images (step 133c, brief §4.13): one 1200×630 PNG per prerendered page, from the design's OG template
 * (`design/handoff/og-template.html`, dark): logo, kicker (≤ 28 characters), headline (≤ 2 lines), the footer line
 * and the site host (on a line of its own: a long address would wrap mid-line), the emblem, the island colour on path pages. `npm run og` renders them with the Playwright
 * browser the e2e suite uses into `public/og/` (committed: host builds have no browser) and stamps
 * `scripts/og-hash.txt`; `og.test.ts` fails when a source changed since. Fonts are the self-hosted ones.
 */

export interface OgSpec {
  /** The page path. */
  path: string;
  file: string;
  kicker: string;
  headline: string;
  /** An island tone (`--dq-island-<tone>`) for path pages; else the primary colour. */
  tone?: string;
  /** Alternative text for `og:image:alt`. */
  alt: string;
}

export const KICKER_MAX = 28;

/** A path whose title takes three lines on the card even at the smallest size gets a shorter headline (step 179). */
const PATH_HEADLINES: Record<string, string> = { dbre: 'Database Reliability' };

function spec(route: Route): Omit<OgSpec, 'path' | 'file' | 'alt'> {
  switch (route.view) {
    case 'home':
      return { kicker: 'Free · no account', headline: 'Learn DevOps and more.' };
    case 'page':
      return { kicker: `About ${APP_NAME}`, headline: PAGE_TITLES[route.page] };
    case 'lessons':
      return { kicker: 'Lesson index', headline: 'Every lesson' };
    case 'start': {
      const r = findRoadmap(route.roadmap);
      return { kicker: ISLAND_NAMES[r.id], headline: PATH_HEADLINES[r.id] ?? r.title, tone: ISLAND_TONES[r.id] };
    }
    case 'achievement': {
      const a = findAchievementPage(route.id)!;
      return { kicker: a.kind === 'badge' ? 'Badge' : 'Achievement', headline: a.title };
    }
    default:
      throw new Error(`og: no image for ${routePath(route)}`);
  }
}

/** One image per prerendered page. */
export function ogSpecs(): OgSpec[] {
  return prerenderRoutes().map((route) => {
    const path = routePath(route);
    const s = spec(route);
    return { path, file: ogFileName(path), ...s, alt: `${s.kicker}: ${s.headline.replace(/\.$/, '')}. ${APP_NAME}, practice in a simulated terminal.` };
  });
}

/**
 * The repository's social preview (step 139, brief §Phase 6): GitHub's 1280×640, from the same template. Rendered by
 * `npm run og` to `.github/social-preview.png`; the owner uploads it under Settings → Social preview.
 */
export const SOCIAL_SIZE = { width: 1280, height: 640 } as const;
export const SOCIAL_FILE = '.github/social-preview.png';
export const SOCIAL_SPEC: OgSpec = {
  path: '/',
  file: SOCIAL_FILE,
  kicker: 'Free · no account',
  headline: 'Learn DevOps and more.',
  alt: `${APP_NAME}: learn DevOps and more by doing, in a simulated terminal.`,
};

/** The dark theme's values the images use, from tokens.css (dark is the default theme). */
export function ogTokens(root: string): Record<string, string> {
  const css = readFileSync(join(root, 'src/ui/design/tokens.css'), 'utf8');
  const dark = css.slice(0, css.indexOf(':root[data-theme="light"]'));
  const out: Record<string, string> = {};
  for (const m of dark.matchAll(/--dq-(bg|text|primary|success|island-[a-z]+):\s*(#[0-9a-fA-F]{6})/g)) out[m[1]] ??= m[2].toLowerCase();
  for (const k of ['bg', 'text', 'primary', 'success']) if (!out[k]) throw new Error(`og: no --dq-${k} in tokens.css`);
  return out;
}

const FONTS = { archivo: 'src/ui/design/fonts/archivo-latin-var.woff2', mono: 'src/ui/design/fonts/red-hat-mono-latin-var.woff2' };
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * The page a browser screenshots for one image: the template's dark layout with its own values (`--mu`, the grain) and
 * the tokens; `headlineSize` is lowered by the renderer only when a headline would take a third line at 76 px.
 */
export function ogPage(root: string, s: OgSpec, headlineSize = 76, size: { width: number; height: number } = OG_SIZE): string {
  const t = ogTokens(root);
  const accent = s.tone ? (t[`island-${s.tone}`] ?? t.primary) : t.primary;
  const font = (f: string) => `data:font/woff2;base64,${readFileSync(join(root, f)).toString('base64')}`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>
@font-face{font-family:Archivo;src:url(${font(FONTS.archivo)}) format('woff2');font-weight:400 800;font-stretch:100% 125%}
@font-face{font-family:'Red Hat Mono';src:url(${font(FONTS.mono)}) format('woff2');font-weight:400 600}
*{box-sizing:border-box}body{margin:0}
.og{--bg:${t.bg};--tx:${t.text};--mu:#dcd0bb;--pr:${accent};--ok:${t.success};--flag:${t.text};--grain:#ffffff06;
width:${size.width}px;height:${size.height}px;padding:72px;display:grid;grid-template-columns:1fr 360px;gap:48px;overflow:hidden;position:relative;
background-image:radial-gradient(var(--grain) 1px,transparent 1px);background-size:5px 5px;background-color:var(--bg);color:var(--tx);font-family:Archivo,sans-serif}
.og-l{display:flex;flex-direction:column;gap:22px;min-width:0}
.og-logo{display:flex;align-items:center;gap:14px;font-weight:800;font-stretch:125%;font-size:26px}
.og-kick{font:600 20px 'Red Hat Mono',monospace;color:var(--ok);letter-spacing:.06em;text-transform:uppercase}
.og-h{font-weight:800;font-stretch:125%;font-size:${headlineSize}px;line-height:.92;text-transform:uppercase;overflow-wrap:break-word}
.og-foot{margin-top:auto;font:600 20px 'Red Hat Mono',monospace;color:var(--mu)}
.og-em{align-self:center;width:340px;height:340px;border-radius:50%;background:var(--pr);position:relative;overflow:hidden;box-shadow:0 0 0 18px var(--bg),0 0 0 22px color-mix(in srgb,var(--pr) 35%,transparent),0 0 0 44px var(--bg),0 0 0 48px color-mix(in srgb,var(--pr) 20%,transparent)}
.og-em i{position:absolute;display:block}
.og-em .h{left:-10%;right:-10%;bottom:-22%;height:60%;border-radius:50% 50% 0 0;background:var(--bg)}
.og-em .p{left:46%;top:20%;width:6%;height:50%;background:var(--bg)}
.og-em .f{left:52%;top:20%;width:30%;height:20%;background:var(--flag);clip-path:polygon(0 0,100% 50%,0 100%)}
</style></head><body><div class="og">
<div class="og-l"><div class="og-logo"><svg width="44" height="44" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="22" fill="${t.primary}"/><path d="M6 36 A18 10 0 0 1 42 36 Z" fill="${t.bg}"/><rect x="22" y="10" width="3" height="22" fill="${t.bg}"/><path d="M25 10 L37 15 L25 20 Z" fill="${t.text}"/></svg><span>${esc(APP_NAME.toUpperCase())}</span></div>
<div class="og-kick">${esc(s.kicker)}</div><div class="og-h">${esc(s.headline)}</div>
<div class="og-foot">Free · Simulated · Unofficial<br>${esc(SITE_HOST)}</div></div>
<div class="og-em"><i class="h"></i><i class="p"></i><i class="f"></i></div></div></body></html>`;
}

/** Changes whenever what the images are drawn from changes: the specs, the layout, the tokens, the fonts, the host. */
export function ogHash(root: string): string {
  const h = createHash('sha256');
  h.update(JSON.stringify([...ogSpecs(), SOCIAL_SPEC, SOCIAL_SIZE]));
  h.update(ogPage(root, ogSpecs()[0]).replace(/data:font\/woff2;base64,[^)]+/g, ''));
  for (const f of Object.values(FONTS)) h.update(readFileSync(join(root, f)));
  return h.digest('hex').slice(0, 16);
}
