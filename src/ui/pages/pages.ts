/**
 * The content pages (About & disclaimers, What's simulated, Privacy, Terms, Sources, License): their text lives in
 * `src/content/pages/*.md`; placeholders are filled from the config and the code here, so the pages say what the
 * app actually does (storage names, counted events, versions) and never a hard-coded copy of it.
 */
import about from '../../content/pages/about.md?raw';
import author from '../../content/pages/author.md?raw';
import license from '../../content/pages/license.md?raw';
import privacy from '../../content/pages/privacy.md?raw';
import simulated from '../../content/pages/simulated.md?raw';
import simulatedLists from '../../content/pages/simulated-lists.md?raw';
import sources from '../../content/pages/sources.md?raw';
import terms from '../../content/pages/terms.md?raw';
import versions from '../../content/pages/versions.md?raw';
import { APP_NAME, AUTHOR, COUNTER_URL, HOSTING_PROVIDER, REPORT_EMAIL } from '../../config/site';
import { STORAGE } from '../../config/storage';
import { EVENTS } from '../../counterEvents';
import type { PageId } from '../router';

export { PAGE_TITLES } from './titles';

const TEXT: Record<PageId, string> = { about, simulated, privacy, terms, sources, license };

/** Where the page splits to show the visitor-counter switch (Privacy only). */
export const OPT_OUT_MARK = '{OPT_OUT}';

const host = (url: string) => (url ? new URL(url).host : '');

/** A link that shows its address without the scheme, `www.` and the trailing slash; empty for no address. */
const readableLink = (url: string) => (url ? `[${url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')}](${url})` : '');

/** The author section: the name and readable LinkedIn and website links filled in, the editing comment dropped. */
export function authorMarkdown(text: string, a: { name: string; linkedin: string; website?: string }): string {
  return text
    .replace(/<!--[\s\S]*?-->\s*/g, '')
    .replace(/\{NAME\}/g, a.name)
    .replace(/\{LINKEDIN\}/g, readableLink(a.linkedin))
    .replace(/\{WEBSITE\}/g, readableLink(a.website ?? ''));
}

export function pageValues(): Record<string, string> {
  return {
    APP_NAME,
    AUTHOR_NAME: AUTHOR.name,
    AUTHOR: authorMarkdown(author, AUTHOR).trim(),
    REPORT_EMAIL: `[${REPORT_EMAIL}](mailto:${REPORT_EMAIL})`,
    KEY_PROGRESS: STORAGE.progress,
    KEY_UNREADABLE: STORAGE.corruptPrefix,
    IDB_NAME: STORAGE.indexedDb,
    CACHE_PREFIX: STORAGE.cachePrefix,
    KEY_NO_COUNT: STORAGE.counterOptOut,
    COUNTER_HOST: host(COUNTER_URL),
    EVENTS: Object.entries(EVENTS)
      .map(([name, e]) => `  - \`${name}\`${'param' in e ? ` (followed by \`:\` and ${e.param})` : ''}: ${e.title.charAt(0).toLowerCase()}${e.title.slice(1)}.`)
      .join('\n'),
    HOSTING_PROVIDER,
    SIMULATED_LISTS: simulatedLists.replace(/<!--[\s\S]*?-->\s*/g, '').trim(),
    VERSIONS: versions.replace(/<!--[\s\S]*?-->\s*/g, '').trim(),
  };
}

/** A page's markdown with every placeholder filled (OPT_OUT stays: the component puts the switch there). */
export function pageMarkdown(page: PageId, values = pageValues()): string {
  // AUTHOR goes first: the author text holds {APP_NAME} placeholders of its own.
  const text = TEXT[page].replace(/\{AUTHOR\}/g, values.AUTHOR);
  return text.replace(/\{([A-Z_]+)\}/g, (all, key: string) => (key === 'OPT_OUT' ? all : (values[key] ?? all)));
}
