import ogHash from '../../scripts/og-hash.txt?raw';
import { SITE_URL } from '../config/site';

/**
 * The share image of a page (step 133c): `/og/<name>.png`, 1200×630, rendered by `npm run og` (scripts/lib/og.ts) for
 * every prerendered page. Other paths use the landing page's image. The address carries the images' hash (step 208):
 * LinkedIn and others keep an image by its address, so a changed picture needs a new one.
 */
export const OG_SIZE = { width: 1200, height: 630 } as const;

/** Changes whenever `npm run og` renders different images. */
export const OG_VERSION = ogHash.trim().slice(0, 8);

/** The image file name of a page path: `/` → home.png, `/paths/sre` → paths-sre.png. */
export const ogFileName = (path: string): string => `${path === '/' ? 'home' : path.replace(/^\//, '').replace(/\//g, '-')}.png`;

/** The absolute URL of a page's share image; `known` = the paths that have their own. */
export function ogImageUrl(path: string, known: (path: string) => boolean): string {
  return `${SITE_URL}/og/${ogFileName(known(path) ? path : '/')}?v=${OG_VERSION}`;
}
