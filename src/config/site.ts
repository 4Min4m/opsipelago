/**
 * The site's identity and public links, in one place. Renaming the product, moving to another host or changing
 * the author's links is a change here (or, for the address, in the environment), and nowhere else:
 * `index.html` gets its title and description from this module at build time (`vite.config.ts`), and every
 * canonical URL, share link, OG tag, sitemap entry and the design's host placeholder comes from `SITE_URL`.
 *
 * `SITE_URL` is read from `VITE_SITE_URL`: the committed `.env` holds the current public address, and a host's
 * build environment (Cloudflare Pages, Netlify) can override it without a code change. A test
 * (`site.test.ts`) fails if any file in `src/` hard-codes a hosting address instead.
 */

export const APP_NAME = 'Opsipelago';
/** GitHub Discussions are on (since 2026-12-23): the "Ask the community" links show. Set to false if they are ever switched off. */
export const COMMUNITY_OPEN: boolean = true;

export const APP_TAGLINE = 'Learn DevOps and more by doing, in a simulated terminal.';

/** Used when `VITE_SITE_URL` is not set (a local build): never a public address. */
export const FALLBACK_SITE_URL = 'http://localhost:4173';

/**
 * A site address as the rest of the app expects it: absolute http(s), no trailing slash, no query or fragment.
 * Anything else (empty, relative, another scheme) gives the fallback.
 */
export function normalizeSiteUrl(raw: string | undefined, fallback = FALLBACK_SITE_URL): string {
  const text = raw?.trim();
  if (!text) return fallback;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return fallback;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return fallback;
  return `${url.origin}${url.pathname}`.replace(/\/+$/, '');
}

// `import.meta.env` is missing when this module is loaded by vite.config.ts itself (Node, before Vite runs).
const env = (import.meta as ImportMeta & { env?: Partial<ImportMetaEnv> }).env;

/** The public address of the site, e.g. `https://example.pages.dev` (no trailing slash). */
export const SITE_URL = normalizeSiteUrl(env?.VITE_SITE_URL);
/** Whether `SITE_URL` came from the environment (a production build must have it). */
export const SITE_URL_CONFIGURED = normalizeSiteUrl(env?.VITE_SITE_URL, '') !== '';
/** The host shown on cards, OG images and share text (the design files' host placeholder). */
export const SITE_HOST = new URL(SITE_URL).host;

/** An absolute URL on this site: `siteUrl('/lessons/linux-basics')`. */
export function siteUrl(path = '/', base = SITE_URL): string {
  return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

/** The repository: source and licence, and issues ("Report a mistake", "Suggest a lesson") once it is public. */
export const REPO_URL = 'https://github.com/4Min4m/opsipelago';
/**
 * Whether the repository is public: then the About page links its source and licence, and reports open a pre-filled
 * GitHub issue (email stays the fallback). While it is private, reports go by email only. Public since December 2026.
 */
export const REPO_PUBLIC = true;
/** Where "Report a mistake" and "Suggest a lesson" send a pre-filled email (while the repository is private, and as the fallback). */
export const REPORT_EMAIL = 'm.a.amini2011@gmail.com';

/** `0.1.0+abc1234`: the package version and the first 7 characters of the commit (just the version without one). */
export function appVersion(pkg: string, sha = ''): string {
  const short = sha.trim().slice(0, 7);
  return /^[0-9a-f]{7}$/i.test(short) ? `${pkg}+${short.toLowerCase()}` : pkg;
}
/** This build's version, named in reports. "dev" when the build did not set it. */
export const APP_VERSION = env?.VITE_APP_VERSION?.trim() || 'dev';

/** The primary host (owner's plan, step 115): Cloudflare Pages, with a mirror on Netlify. */
export const PRIMARY_HOST = 'Cloudflare Pages';
/** The hosts a build may name; anything else falls back to the primary host. */
export const HOSTS = ['Cloudflare Pages', 'Netlify'] as const;

/**
 * Who serves the files of this build, named on the Privacy page. `vite.config.ts` sets `VITE_HOSTING_PROVIDER`
 * from the host's own build variables (`CF_PAGES`, `NETLIFY`), so each host's copy names itself.
 */
export function hostingProvider(raw: string | undefined): string {
  return HOSTS.find((h) => h === raw?.trim()) ?? PRIMARY_HOST;
}
export const HOSTING_PROVIDER = hostingProvider(env?.VITE_HOSTING_PROVIDER);

/**
 * Offline support: the service worker (`scripts/lib/sw.ts`, `src/sw.ts`). The owner's kill switch: set it to false
 * and deploy; the build then ships a worker that clears its caches and removes itself, and the page unregisters
 * any worker it finds. A visitor can turn it off for their own browser at `/sw-off`.
 */
export const OFFLINE_SUPPORT = true;

/**
 * The author, for the footer and the "Who made it" section of the About page (text in
 * `src/content/pages/author.md`). An empty link is not shown.
 */
export const AUTHOR = {
  name: 'Amin Amini',
  linkedin: 'https://www.linkedin.com/in/mohammad-amin-amini/',
  github: 'https://github.com/4Min4m',
  /** The author's own website (footer, landing page, About). It is not a hosting address of this app. */
  website: 'https://aminam.netlify.app/',
};

/** The brief's notice, word for word: shown at the start of every practice exam and exam simulator. */
export const EXAM_NOTICE =
  'Exam-style practice written for Opsipelago. These are not real exam questions, and Opsipelago is not affiliated with the certification owner.';

/** Who owns the certification names the exams are modelled on, for the trademark line under the notice. */
const EXAM_TRADEMARKS: { names: string[]; owner: string }[] = [
  { names: ['LFCS', 'CKA', 'CKAD', 'CKS'], owner: 'The Linux Foundation' },
  { names: ['Terraform Associate', 'Terraform'], owner: 'HashiCorp, Inc.' },
  { names: ['OpenShift'], owner: 'Red Hat, Inc.' },
  { names: ['AWS'], owner: 'Amazon.com, Inc. or its affiliates' },
];

/** "CKA is a trademark of The Linux Foundation." for a `modelledOn` value; '' when no owner is known. */
export function examTrademark(modelledOn: string): string {
  const hit = EXAM_TRADEMARKS.find((t) => t.names.some((n) => modelledOn.includes(n)));
  if (!hit) return '';
  const named = hit.names.find((n) => modelledOn.includes(n))!;
  return `${named} is a trademark of ${hit.owner}, used here only to say what the practice is modelled on.`;
}

/** Shown wherever exams are listed. */
export const EXAM_DISCLAIMER =
  'Exam-style practice written for Opsipelago: no real exam questions, not affiliated with or endorsed by the certification owners. LFCS, CKA, CKAD and CKS are trademarks of The Linux Foundation; Terraform of HashiCorp, Inc.; OpenShift of Red Hat, Inc.; AWS of Amazon.com, Inc. or its affiliates.';

/** The fixed line on every achievement card (components.md §9): never removable. */
export const ACHIEVEMENT_DISCLAIMER = `Practice achievement on ${APP_NAME}. Not an official certification.`;

/**
 * Where the share sheet's text-only platform buttons open (components.md §10, brief 4.9): the platforms' own share
 * pages, opened by the visitor's click in a new tab. The app itself never contacts them, and no logos are used. Never
 * LinkedIn's "Add license or certification" flow: a practice achievement is not a certification.
 */
const q = encodeURIComponent;
/** Text and link in one, for platforms that take a single text. */
const both = (text: string, url: string) => q(`${text} ${url}`);
export const SHARE_TARGETS = {
  linkedin: (url: string) => `https://www.linkedin.com/sharing/share-offsite/?url=${q(url)}`,
  x: (text: string, url: string) => `https://x.com/intent/post?text=${q(text)}&url=${q(url)}`,
  bluesky: (text: string, url: string) => `https://bsky.app/intent/compose?text=${both(text, url)}`,
  reddit: (title: string, url: string) => `https://www.reddit.com/submit?url=${q(url)}&title=${q(title)}`,
  /** Mastodon has no central site: the visitor's own server (asked once, kept in this browser). */
  mastodon: (server: string, text: string, url: string) => `https://${server}/share?text=${both(text, url)}`,
  telegram: (text: string, url: string) => `https://t.me/share/url?url=${q(url)}&text=${q(text)}`,
  whatsapp: (text: string, url: string) => `https://wa.me/?text=${both(text, url)}`,
};

/** A Mastodon server as typed ("mastodon.social", "https://fosstodon.org/") → its host, or null when it is not one. */
export function mastodonServer(raw: string): string | null {
  const host = raw.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^@?[^@\s/]*@/, '').replace(/\/.*$/, '');
  return /^(?=.{4,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ? host : null;
}

/**
 * The privacy-friendly visitor counter (GoatCounter: no personal data): its `/count` endpoint, which our own sender
 * calls (`src/counter.ts`, decision D5: no third-party script). An empty string switches it off. It only runs in
 * production builds and honours Do Not Track, Global Privacy Control and the opt-out (Privacy page, Settings).
 */
export const COUNTER_URL = 'https://devquest.goatcounter.com/count';
