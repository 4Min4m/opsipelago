import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { APP_NAME, SITE_URL } from '../../src/config/site';
import { ACHIEVEMENT_PAGES } from '../../src/game/achievementPages';
import { ROADMAPS } from '../../src/game/roadmaps';
import { applyMeta, routeMeta } from '../../src/ui/meta';
import { prerenderRoutes } from '../../src/ui/prerenderRoutes';
import { PAGE_IDS, parsePath, routePath } from '../../src/ui/router';
import { contentSecurityPolicy } from './headers';
import { fileFor, headTags, pageAssets, pageHtml, robotsTxt, sitemapXml, STALE_SCRIPT, staleScriptSource } from './prerender';

const TEMPLATE = `<!doctype html>
<html lang="en">
  <head>
    <meta name="description" content="old" />
    <title>Opsipelago</title>
  </head>
  <body>
    <div id="root"></div>
  </body>
</html>`;

describe('prerender (step 133b)', () => {
  it('prerenders the landing, the content pages, the lesson index, every path guide and every achievement page', () => {
    const paths = prerenderRoutes().map(routePath);
    expect(paths).toEqual(['/', ...PAGE_IDS.map((p) => `/${p}`), '/lessons', ...ROADMAPS.map((r) => `/paths/${r.id}`), ...ACHIEVEMENT_PAGES.map((a) => `/achievements/${a.id}`)]);
    expect(new Set(paths).size).toBe(paths.length);
    // Every path is the route it was made from (the app draws the same page there).
    for (const r of prerenderRoutes()) expect(parsePath(routePath(r))).toEqual(r);
  });

  it('writes each path to the file both hosts and vite preview serve for it', () => {
    expect(fileFor('/')).toBe('index.html');
    expect(fileFor('/about')).toBe('about.html');
    expect(fileFor('/paths/sre')).toBe('paths/sre.html');
    expect(fileFor('/achievements/boss')).toBe('achievements/boss.html');
  });

  it('every page has its own title and description, and a canonical URL on the site address', () => {
    const metas = prerenderRoutes().map(routeMeta);
    expect(new Set(metas.map((m) => m.title)).size).toBe(metas.length);
    expect(new Set(metas.map((m) => m.description)).size).toBe(metas.length);
    for (const m of metas) {
      expect(m.title).toContain(APP_NAME);
      expect(m.url.startsWith(SITE_URL + '/')).toBe(true);
      expect(m.description.length).toBeGreaterThan(50);
      // Search engines cut descriptions past ~160 characters; they still read, but say it early.
      expect(m.description.length).toBeLessThan(300);
    }
    expect(routeMeta({ view: 'home' }).url).toBe(`${SITE_URL}/`);
    expect(routeMeta({ view: 'page', page: 'about' }).url).toBe(`${SITE_URL}/about`);
  });

  it('puts the page, its path, its head and the stale check into the built index.html', () => {
    const meta = { title: 'About & disclaimers · Opsipelago', description: 'Say "what" <it> is', url: `${SITE_URL}/about` };
    const html = pageHtml(TEMPLATE, { path: '/about', meta, html: '<main>Hello</main>' });
    expect(html).toContain('<html lang="en" data-path="/about">');
    expect(html).toContain('<title>About &amp; disclaimers · Opsipelago</title>');
    expect(html).not.toContain('content="old"');
    expect(html).toContain('<meta name="description" content="Say &quot;what&quot; &lt;it&gt; is" />');
    expect(html).toContain(`<link rel="canonical" href="${SITE_URL}/about" />`);
    expect(html).toContain('<meta property="og:title" content="About &amp; disclaimers · Opsipelago" />');
    expect(html).toContain('<meta name="twitter:card" content="summary" />');
    expect(html).toContain(`<script>${STALE_SCRIPT}</script>`);
    expect(html).toContain('<div id="root"><main>Hello</main></div>');
    expect(headTags(meta).match(/og:/g)).toHaveLength(6);
  });

  it("links a page's own chunks and styles, not what index.html already loads", () => {
    const manifest = {
      'index.html': { file: 'assets/index-1.js', css: ['assets/index-1.css'], imports: ['_shared.js'], isEntry: true },
      '_shared.js': { file: 'assets/shared-1.js' },
      '_terminal.js': { file: 'assets/Terminal-1.js', css: ['assets/Terminal-1.css'], imports: ['_shared.js'] },
      'src/ui/landing/Landing.tsx': { file: 'assets/Landing-1.js', css: ['assets/Landing-1.css', 'assets/index-1.css'], imports: ['_terminal.js', '_shared.js'] },
    };
    expect(pageAssets(manifest, 'src/ui/landing/Landing.tsx')).toEqual({
      css: ['/assets/Landing-1.css', '/assets/Terminal-1.css'],
      js: ['/assets/Landing-1.js', '/assets/Terminal-1.js'],
    });
    expect(() => pageAssets(manifest, 'src/nope.tsx')).toThrow(/no chunk/);
    const html = pageHtml(TEMPLATE, { path: '/', meta: routeMeta({ view: 'home' }), html: '', css: ['/a.css'], js: ['/a.js'] });
    expect(html).toContain('<link rel="modulepreload" crossorigin href="/a.js">\n    <link rel="stylesheet" crossorigin href="/a.css">\n  </head>');
  });

  it('adds the share image when the page has one', () => {
    const tags = headTags({ title: 't', description: 'd', url: `${SITE_URL}/x`, image: { url: `${SITE_URL}/og/x.png`, alt: 'X' } });
    expect(tags).toContain(`<meta property="og:image" content="${SITE_URL}/og/x.png" />`);
    expect(tags).toContain('<meta property="og:image:width" content="1200" />');
    expect(tags).toContain('<meta property="og:image:height" content="630" />');
    expect(tags).toContain('<meta property="og:image:alt" content="X" />');
    expect(tags).toContain('<meta name="twitter:card" content="summary_large_image" />');
    expect(tags).toContain(`<meta name="twitter:image" content="${SITE_URL}/og/x.png" />`);
  });

  it('refuses a template it cannot place the page in', () => {
    expect(() => pageHtml('<html><body></body></html>', { path: '/', meta: routeMeta({ view: 'home' }), html: '' })).toThrow(/no/);
  });

  it('the stale check is allowed by the Content-Security-Policy by its hash, and nothing else inline', () => {
    const hash = `'sha256-${createHash('sha256').update(STALE_SCRIPT).digest('base64')}'`;
    expect(staleScriptSource()).toBe(hash);
    const scriptSrc = contentSecurityPolicy().match(/script-src ([^;]*)/)![1];
    expect(scriptSrc).toContain(hash);
    expect(scriptSrc.match(/'sha256-/g)).toHaveLength(1);
  });

  it('the stale check marks a page shown at another address only', () => {
    const run = (dataPath: string | null, pathname: string) => {
      const classes = new Set<string>();
      const d = { getAttribute: () => dataPath, classList: { add: (c: string) => classes.add(c) } };
      new Function('document', 'location', STALE_SCRIPT)({ documentElement: d }, { pathname });
      return classes.has('dq-stale');
    };
    expect(run('/', '/')).toBe(false);
    expect(run('/about', '/about')).toBe(false);
    expect(run('/about', '/about/')).toBe(false);
    expect(run('/', '/map')).toBe(true);
    expect(run('/', '/lessons/linux-basics/2')).toBe(true);
    // The dev server's index.html is not prerendered.
    expect(run(null, '/map')).toBe(false);
  });

  it('robots.txt allows everything but the development pages and points to the sitemap', () => {
    expect(robotsTxt()).toContain('User-agent: *\nAllow: /\nDisallow: /dev/');
    expect(robotsTxt()).toContain(`Sitemap: ${SITE_URL}/sitemap.xml`);
  });

  it('sitemap.xml lists the prerendered pages on the site address', () => {
    const xml = sitemapXml(prerenderRoutes().map(routePath));
    expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">')).toBe(true);
    expect(xml).toContain(`<loc>${SITE_URL}/</loc>`);
    expect(xml).toContain(`<loc>${SITE_URL}/achievements/boss</loc>`);
    expect(xml.match(/<url>/g)).toHaveLength(prerenderRoutes().length);
    expect(xml).not.toContain('/dev/');
  });

  it('the app keeps the head in step on navigation', () => {
    const tags = new Map<string, Record<string, string>>();
    const el = (key: string) => ({ setAttribute: (k: string, v: string) => tags.set(key, { ...tags.get(key), [k]: v }) });
    const doc = {
      title: '',
      head: { querySelector: (sel: string) => el(sel), appendChild: () => undefined },
      createElement: () => ({}),
    } as unknown as Document;
    applyMeta({ view: 'lessons' }, doc);
    expect(doc.title).toBe(`Every lesson · ${APP_NAME}: learn DevOps and more`);
    expect(tags.get('link[rel="canonical"]')).toEqual({ href: `${SITE_URL}/lessons` });
    expect(tags.get('meta[property="og:url"]')).toEqual({ content: `${SITE_URL}/lessons` });
  });
});
