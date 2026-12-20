/// <reference types="vitest/config" />
import { execSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { lessonIndex } from './scripts/lesson-index';
import { APP_NAME, APP_TAGLINE, AUTHOR } from './src/config/site';
import { headersFile, securityHeaders } from './scripts/lib/headers';
import { serviceWorkerSource, swOffFiles } from './scripts/lib/sw';
import { darkTokens, faviconSvg, webManifest } from './scripts/lib/icons';
import { versionJson } from './scripts/lib/drift';
import { appVersion, OFFLINE_SUPPORT } from './src/config/site';

// Each host's build names itself on the Privacy page: Cloudflare Pages sets CF_PAGES, Netlify sets NETLIFY.
process.env.VITE_HOSTING_PROVIDER ??= process.env.CF_PAGES ? 'Cloudflare Pages' : process.env.NETLIFY ? 'Netlify' : '';

// The app version in reports ("Report a mistake"): package version + the commit the hosts built (their variables)
// or the checkout's.
function commit(): string {
  const fromHost = process.env.CF_PAGES_COMMIT_SHA || process.env.COMMIT_REF || process.env.GITHUB_SHA;
  if (fromHost) return fromHost;
  try {
    return execSync('git rev-parse HEAD', { stdio: ['ignore', 'pipe', 'ignore'] }).toString();
  } catch {
    return '';
  }
}
const PKG_VERSION = (JSON.parse(readFileSync('package.json', 'utf8')) as { version: string }).version;
process.env.VITE_APP_VERSION ??= appVersion(PKG_VERSION, commit());

export default defineConfig({
  plugins: [
    react(),
    lessonIndex(),
    // The page title and description come from src/config/site.ts (one place to rename the app).
    { name: 'brand', transformIndexHtml: (html: string) => html.replace(/%APP_NAME%/g, APP_NAME).replace(/%APP_TAGLINE%/g, APP_TAGLINE).replace(/%APP_AUTHOR%/g, AUTHOR.name) },
    // The licences of everything shipped go out with the build (`npm run licenses` writes them); the License and
    // Sources pages link to it.
    {
      name: 'third-party-notices',
      apply: 'build',
      generateBundle() {
        if (existsSync('THIRD_PARTY_NOTICES.md')) this.emitFile({ type: 'asset', fileName: 'third-party-notices.txt', source: readFileSync('THIRD_PARTY_NOTICES.md', 'utf8') });
      },
    },
    // Preload the two self-hosted fonts (src/ui/design/fonts.css) so text does not reflow when they arrive.
    {
      name: 'preload-fonts',
      apply: 'build',
      transformIndexHtml: {
        order: 'post',
        handler(_html, ctx) {
          const fonts = Object.keys(ctx.bundle ?? {}).filter((f) => /^assets\/(archivo|red-hat-mono)-latin-var-[\w-]+\.woff2$/.test(f));
          return fonts.map((f) => ({ tag: 'link', attrs: { rel: 'preload', href: `/${f}`, as: 'font', type: 'font/woff2', crossorigin: '' }, injectTo: 'head' as const }));
        },
      },
    },
    // The tab icon and the install manifest (scripts/lib/icons.ts): drawn from the logo SVGs, named from the site config.
    {
      name: 'app-icons',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const file = appIconFiles()[(req.url ?? '').split('?')[0].replace(/^\//, '')];
          if (!file) return next();
          res.setHeader('Content-Type', file.type);
          res.end(file.source);
        });
      },
      generateBundle() {
        for (const [fileName, { source }] of Object.entries(appIconFiles())) this.emitFile({ type: 'asset', fileName, source });
      },
    },
    // Hosting files read by Cloudflare Pages and Netlify alike (scripts/lib/headers.ts).
    {
      name: 'hosting',
      apply: 'build',
      generateBundle() {
        this.emitFile({ type: 'asset', fileName: '_headers', source: headersFile() });
        // The commit this copy was built from, read by the drift check (step 152, scripts/drift.ts).
        this.emitFile({ type: 'asset', fileName: 'version.json', source: versionJson(PKG_VERSION, commit()) });
      },
    },
    // The service worker (scripts/lib/sw.ts): the files to start offline, every hashed file, the kill switch page.
    {
      name: 'service-worker',
      apply: 'build',
      generateBundle(_options, bundle) {
        const entry = Object.values(bundle).find((f) => f.type === 'chunk' && f.isEntry);
        const css = entry && 'viteMetadata' in entry ? [...(entry.viteMetadata?.importedCss ?? [])] : [];
        // The landing page is its own chunk (src/ui/landing/load.ts) but part of starting the app at `/`, offline too.
        const landing = Object.values(bundle).find((f) => f.type === 'chunk' && !!f.facadeModuleId?.endsWith('/src/ui/landing/Landing.tsx'));
        const landingFiles = landing && landing.type === 'chunk' ? [landing.fileName, ...landing.imports, ...(landing.viteMetadata?.importedCss ?? [])] : [];
        const shell = entry && entry.type === 'chunk' ? [...new Set(['./', entry.fileName, ...entry.imports, ...css, ...landingFiles, ...Object.keys(appIconFiles())])] : ['./'];
        const assets = Object.keys(bundle).filter((f) => f.startsWith('assets/')).sort();
        const pyodide = (JSON.parse(readFileSync('scripts/pyodide-packages.json', 'utf8')) as { version: string }).version;
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: serviceWorkerSource({ shell, assets, pyodide }, OFFLINE_SUPPORT) });
        const off = swOffFiles(APP_NAME);
        this.emitFile({ type: 'asset', fileName: 'sw-off.html', source: off.html });
        this.emitFile({ type: 'asset', fileName: 'sw-off.js', source: off.js });
      },
    },
  ],
  // `vite preview` (the e2e server) sends the production security headers, CSP included.
  preview: { headers: securityHeaders() },
  // Relative base so the build works at the site root (Netlify) and from any sub-path.
  // Path URLs (step 121): every file is addressed from the site root, whatever page is open.
  base: '/',
  // The build manifest (dist/.vite/manifest.json) tells the prerender which chunk and styles each page needs; the
  // prerender reads it and removes it (scripts/prerender.tsx).
  build: { manifest: true },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'scripts/**/*.test.ts'],
    // Tests run with every simulator pack registered; the app loads them on demand.
    setupFiles: ['src/game/packs/all.ts', 'src/testSetup.ts'],
  },
});

/** favicon.svg and manifest.webmanifest, built from the logo, the dark tokens and the site config. */
function appIconFiles(): Record<string, { source: string; type: string }> {
  const root = process.cwd();
  const t = darkTokens(root);
  return {
    'favicon.svg': { source: faviconSvg(root, t.lightPrimary, t.primary), type: 'image/svg+xml' },
    'manifest.webmanifest': { source: webManifest(root, APP_NAME, APP_TAGLINE), type: 'application/manifest+json' },
  };
}
