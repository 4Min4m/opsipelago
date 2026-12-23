import { useEffect, useState } from 'react';
import { isRoadmapId, RoadmapId } from '../game/roadmaps';

/**
 * Path router (step 121, decision D4): readable, stable URLs (`/lessons/linux-basics/2`) that prerendering, canonical
 * links and the sitemap can use. Both hosts serve `index.html` for any path that is not a file (Cloudflare Pages:
 * single-page mode, because the build ships no top-level 404.html; Netlify: the rewrite in netlify.toml). Links from
 * the hash-router years (`/#/lesson/x/2`) are rewritten to their path on load.
 */
export type Route =
  /** The landing page (step 123): what Opsipelago is, a live mini-sandbox, the ways in. */
  | { view: 'home' }
  /** The archipelago (step 124): Base Camp and one island per career path; with `roadmap`, that path's full trail. */
  | { view: 'tree'; roadmap?: RoadmapId }
  /** The "Start here" guide of a roadmap (the active one when none is given). */
  | { view: 'start'; roadmap?: RoadmapId }
  /** The profile; `badge` = a badge to point at (`/profile/<badge>`). */
  | { view: 'profile'; badge?: string }
  /** The public page of an achievement type (step 133a): what a shared link opens. */
  | { view: 'achievement'; id: string }
  /** Every lesson of every path, by path and stage (step 133a). */
  | { view: 'lessons' }
  /** A content page: About & disclaimers, Privacy, Terms, Sources, License (text in src/content/pages/). */
  | { view: 'page'; page: PageId }
  /** The sandbox, optionally starting from a preset machine. */
  | { view: 'sandbox'; preset?: string }
  | { view: 'interview' }
  /** The list of practice exams, or one exam. */
  | { view: 'exams'; examId?: string }
  /** An exam simulator sitting. */
  | { view: 'exam-sim'; id: string }
  /** The list of capstone projects, or one project. */
  | { view: 'projects'; projectId?: string }
  | { view: 'review'; missionId: string }
  | { view: 'lesson'; lessonId: string; mission: number }
  /** A boss fight by its mission id: resolved to its lesson and mission. */
  | { view: 'boss'; missionId: string }
  /** Development pages (`/dev/components`, step 122): shown by the dev server only; a production build answers 404. */
  | { view: 'dev'; page: 'components' }
  /** No such page. */
  | { view: 'notfound'; path: string };

/** The content pages, linked from the footer. */
export const PAGE_IDS = ['about', 'simulated', 'privacy', 'terms', 'sources', 'license'] as const;
export type PageId = (typeof PAGE_IDS)[number];

const isPage = (s: string | undefined): s is PageId => (PAGE_IDS as readonly string[]).includes(s ?? '');
const lessonRoute = (id: string, n: string | undefined): Route => {
  const i = Number(n ?? '1');
  return { view: 'lesson', lessonId: id, mission: Number.isInteger(i) && i >= 1 ? i - 1 : 0 };
};

function segments(path: string): string[] | null {
  try {
    return path.split('/').filter(Boolean).map(decodeURIComponent);
  } catch {
    return null;
  }
}

/** The route of a path (`location.pathname`). */
export function parsePath(pathname: string): Route {
  const p = segments(pathname.replace(/\/index\.html$/, '/'));
  const notFound: Route = { view: 'notfound', path: pathname };
  if (!p) return notFound;
  const [a, b, c, ...rest] = p;
  const one = (r: Route) => (c === undefined ? r : notFound);
  if (a === undefined) return { view: 'home' };
  if (a === 'map') return b === undefined ? { view: 'tree' } : isRoadmapId(b) && c === undefined ? { view: 'tree', roadmap: b } : notFound;
  if (rest.length) return notFound;
  if (a === 'paths') return b === undefined ? { view: 'start' } : isRoadmapId(b) && c === undefined ? { view: 'start', roadmap: b } : notFound;
  if (a === 'lessons' && b) return lessonRoute(b, c);
  if (a === 'bosses' && b) return one({ view: 'boss', missionId: b });
  if (a === 'review' && b) return one({ view: 'review', missionId: b });
  if (a === 'projects') return one(b ? { view: 'projects', projectId: b } : { view: 'projects' });
  if (a === 'exams') return one(b ? { view: 'exams', examId: b } : { view: 'exams' });
  if (a === 'exam-sims' && b) return one({ view: 'exam-sim', id: b });
  if (a === 'achievements') return one(b ? { view: 'achievement', id: b } : { view: 'profile' });
  if (a === 'profile') return one(b ? { view: 'profile', badge: b } : { view: 'profile' });
  if (a === 'sandbox') return one(b ? { view: 'sandbox', preset: b } : { view: 'sandbox' });
  if (a === 'dev' && b === 'components') return one({ view: 'dev', page: 'components' });
  if (b !== undefined) return notFound;
  if (a === 'lessons') return { view: 'lessons' };
  if (a === 'interview') return { view: 'interview' };
  if (isPage(a)) return { view: 'page', page: a };
  return notFound;
}

/** The path of a route. */
export function routePath(r: Route): string {
  const e = encodeURIComponent;
  switch (r.view) {
    case 'home':
      return '/';
    case 'tree':
      return r.roadmap ? `/map/${r.roadmap}` : '/map';
    case 'start':
      return r.roadmap ? `/paths/${r.roadmap}` : '/paths';
    case 'profile':
      return r.badge ? `/profile/${e(r.badge)}` : '/profile';
    case 'achievement':
      return `/achievements/${e(r.id)}`;
    case 'lessons':
      return '/lessons';
    case 'page':
      return `/${r.page}`;
    case 'sandbox':
      return r.preset ? `/sandbox/${e(r.preset)}` : '/sandbox';
    case 'interview':
      return '/interview';
    case 'projects':
      return r.projectId ? `/projects/${e(r.projectId)}` : '/projects';
    case 'exam-sim':
      return `/exam-sims/${e(r.id)}`;
    case 'exams':
      return r.examId ? `/exams/${e(r.examId)}` : '/exams';
    case 'review':
      return `/review/${e(r.missionId)}`;
    case 'lesson':
      return `/lessons/${e(r.lessonId)}/${r.mission + 1}`;
    case 'boss':
      return `/bosses/${e(r.missionId)}`;
    case 'dev':
      return `/dev/${r.page}`;
    case 'notfound':
      return r.path;
  }
}

/**
 * A route of the hash-router years (`#/lesson/x/2`, `#/exam-sim/y`, `#/author`...), for old links and bookmarks.
 * Null when the hash is not one (`#section` anchors and other fragments are left alone).
 */
export function legacyHashRoute(hash: string): Route | null {
  if (!hash.startsWith('#/')) return null;
  const p = segments(hash.slice(2)) ?? [];
  const [a, b, c] = p;
  if (a === undefined || a === 'tree') return { view: 'tree' };
  if (a === 'start') return { view: 'start' };
  if (a === 'profile') return { view: 'profile' };
  if (isPage(a)) return { view: 'page', page: a };
  if (a === 'author') return { view: 'page', page: 'about' };
  if (a === 'sandbox') return b ? { view: 'sandbox', preset: b } : { view: 'sandbox' };
  if (a === 'interview') return { view: 'interview' };
  if (a === 'projects') return b ? { view: 'projects', projectId: b } : { view: 'projects' };
  if (a === 'exam-sim' && b) return { view: 'exam-sim', id: b };
  if (a === 'exams') return b ? { view: 'exams', examId: b } : { view: 'exams' };
  if (a === 'review' && b) return { view: 'review', missionId: b };
  if (a === 'lesson' && b) return lessonRoute(b, c);
  // The hash router showed the skill tree for anything it did not know.
  return { view: 'tree' };
}

/** Fired after every in-app navigation (the visitor counter listens). */
export const ROUTE_EVENT = 'opsipelago:route';

function current(): Route {
  return parsePath(window.location.pathname);
}

/** Go to a route; `replace` rewrites the current history entry (redirects) instead of adding one. */
export function navigate(r: Route, opts: { replace?: boolean } = {}): void {
  const path = routePath(r);
  if (path !== window.location.pathname || window.location.hash) {
    if (opts.replace) window.history.replaceState(null, '', path);
    else window.history.pushState(null, '', path);
  }
  window.dispatchEvent(new Event(ROUTE_EVENT));
  if (!opts.replace) window.scrollTo(0, 0);
}

/** Old `#/…` links become their path, once, before the app reads the route. */
export function upgradeLegacyUrl(): void {
  const legacy = legacyHashRoute(window.location.hash);
  if (legacy && (window.location.pathname === '/' || window.location.pathname === '/index.html')) {
    window.history.replaceState(null, '', routePath(legacy));
  }
}

/** Paths that are files the host serves, not app routes (the click handler lets the browser load them). */
const FILE = /\.[a-z0-9]+$|^\/sw-off\/?$/i;

/**
 * Same-tab clicks on links to app paths navigate in place (no reload). New tabs, downloads, modified clicks,
 * other origins and files are left to the browser.
 */
export function interceptLinks(doc: Document = document): () => void {
  const onClick = (e: MouseEvent) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = (e.target as Element | null)?.closest?.('a');
    if (!a || !a.href || (a.target && a.target !== '_self') || a.hasAttribute('download')) return;
    const url = new URL(a.href);
    if (url.origin !== window.location.origin || FILE.test(url.pathname)) return;
    const legacy = legacyHashRoute(url.hash);
    const route = legacy && url.pathname === '/' ? legacy : parsePath(url.pathname);
    if (url.hash && !legacy) return; // an anchor within a page
    e.preventDefault();
    navigate(route);
  };
  doc.addEventListener('click', onClick);
  return () => doc.removeEventListener('click', onClick);
}

export function useRoute(): Route {
  const [route, setRoute] = useState(current);
  useEffect(() => {
    const onChange = () => setRoute(current());
    window.addEventListener('popstate', onChange);
    window.addEventListener(ROUTE_EVENT, onChange);
    return () => {
      window.removeEventListener('popstate', onChange);
      window.removeEventListener(ROUTE_EVENT, onChange);
    };
  }, []);
  return route;
}
