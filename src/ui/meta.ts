import { APP_NAME, APP_TAGLINE, SITE_URL } from '../config/site';
import { catalog } from '../content/catalog';
import { findAchievementPage } from '../game/achievementPages';
import { findRoadmap, ROADMAPS } from '../game/roadmaps';
import { PAGE_TITLES } from './pages/titles';
import { ogImageUrl } from './ogImage';
import { prerenderRoutes } from './prerenderRoutes';
import { PageId, Route, routePath } from './router';

/**
 * Each route's head (step 133b): the title, the description and the canonical address. One source for the prerendered
 * pages (scripts/prerender.tsx), their Open Graph and Twitter tags, and the running app, which updates the head on
 * every navigation (`applyMeta`). No number here that the catalog does not give.
 */
export interface PageMeta {
  title: string;
  description: string;
  /** The canonical address: `SITE_URL` + the route's path. */
  url: string;
}

const PAGE_TEXT: Record<PageId, string> = {
  about: `What ${APP_NAME} is, what it simulates, what it is not, and who makes it.`,
  privacy: `What ${APP_NAME} keeps (your progress, in your own browser), the anonymous visitor counter and how to turn it off.`,
  simulated: `What ${APP_NAME} simulates and what it doesn't: the commands, web consoles, Kubernetes kinds and AWS services you can use.`,
  terms: `The terms for using ${APP_NAME}: free, no account, simulated tools, practice that is not an official certification.`,
  sources: `Where ${APP_NAME}'s lessons come from and the official documentation they point to.`,
  license: `${APP_NAME}'s licences: the code is source-available (FSL-1.1-MIT), the lessons are CC BY-NC-SA 4.0.`,
};

const HOME_DESCRIPTION = `${APP_TAGLINE} Free, no account, runs entirely in your browser.`;
/**
 * Step 160 (the owner's LinkedIn Post Inspector check): every title says what the site is for, and every description
 * is at least 100 characters (LinkedIn warns below that); `meta.test.ts` holds both for every prerendered page.
 */
export const TITLE_SUFFIX = `${APP_NAME}: learn DevOps and more`;
const MORE = `Learn DevOps and more on ${APP_NAME}: free, no account, in your browser.`;
const titled = (t: string) => `${t} · ${TITLE_SUFFIX}`;

export function routeMeta(route: Route): PageMeta {
  const url = SITE_URL + routePath(route);
  switch (route.view) {
    case 'home':
      return { title: `${TITLE_SUFFIX}, by doing`, description: HOME_DESCRIPTION, url };
    case 'page':
      return { title: titled(PAGE_TITLES[route.page]), description: `${PAGE_TEXT[route.page]} ${MORE}`, url };
    case 'lessons':
      return {
        title: titled('Every lesson'),
        description: `All ${catalog.length} ${APP_NAME} lessons in ${ROADMAPS.length} career paths, by stage: a short theory and missions in a simulated terminal or web console.`,
        url,
      };
    case 'start': {
      const r = findRoadmap(route.roadmap);
      return { title: titled(`${r.title}: start here`), description: `${r.description} Learning paths per goal, in order, and what to read before each stage.`, url };
    }
    case 'achievement': {
      const a = findAchievementPage(route.id);
      return a ? { title: titled(a.title), description: `${a.text} A practice achievement on ${APP_NAME}, not an official certification. ${MORE}`, url } : { title: TITLE_SUFFIX, description: HOME_DESCRIPTION, url };
    }
    case 'tree':
      return { title: titled(route.roadmap ? findRoadmap(route.roadmap).title : 'Map'), description: HOME_DESCRIPTION, url };
    case 'profile':
      return { title: titled('Profile'), description: HOME_DESCRIPTION, url };
    case 'sandbox':
      return { title: titled('Sandbox'), description: HOME_DESCRIPTION, url };
    case 'interview':
      return { title: titled('Interview Mode'), description: HOME_DESCRIPTION, url };
    case 'exams':
      return { title: titled('Practice exams'), description: HOME_DESCRIPTION, url };
    case 'projects':
      return { title: titled('Projects'), description: HOME_DESCRIPTION, url };
    case 'notfound':
      return { title: titled('Page not found'), description: HOME_DESCRIPTION, url };
    default:
      return { title: TITLE_SUFFIX, description: HOME_DESCRIPTION, url };
  }
}

function setTag(doc: Document, selector: string, make: () => HTMLElement, attr: string, value: string): void {
  let el = doc.head.querySelector<HTMLElement>(selector);
  if (!el) {
    el = make();
    doc.head.appendChild(el);
  }
  el.setAttribute(attr, value);
}

/** Puts a route's head into the document: title, description, canonical link, and the OG/Twitter tags present. */
export function applyMeta(route: Route, doc: Document = document): void {
  const m = routeMeta(route);
  doc.title = m.title;
  const meta = (name: string) => () => Object.assign(doc.createElement('meta'), { name });
  setTag(doc, 'meta[name="description"]', meta('description'), 'content', m.description);
  setTag(doc, 'link[rel="canonical"]', () => Object.assign(doc.createElement('link'), { rel: 'canonical' }), 'href', m.url);
  // The social tags are only in prerendered pages; a page reached later keeps them in step when they are there.
  const set = (sel: string, v: string) => doc.head.querySelector(sel)?.setAttribute('content', v);
  set('meta[property="og:title"]', m.title);
  set('meta[property="og:description"]', m.description);
  set('meta[property="og:url"]', m.url);
  set('meta[name="twitter:title"]', m.title);
  set('meta[name="twitter:description"]', m.description);
  const image = ogImageUrl(routePath(route), (p) => withImage().has(p));
  set('meta[property="og:image"]', image);
  set('meta[name="twitter:image"]', image);
  set('meta[property="og:image:alt"]', m.title);
  set('meta[name="twitter:image:alt"]', m.title);
}

let imagePaths: Set<string> | undefined;
/** The paths with a share image of their own: the prerendered pages (`npm run og`). */
const withImage = () => (imagePaths ??= new Set(prerenderRoutes().map(routePath)));
