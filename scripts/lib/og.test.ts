import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SITE_HOST, SITE_URL } from '../../src/config/site';
import { ogFileName, ogImageUrl, OG_SIZE, OG_VERSION } from '../../src/ui/ogImage';
import { prerenderRoutes } from '../../src/ui/prerenderRoutes';
import { routePath } from '../../src/ui/router';
import { KICKER_MAX, ogHash, ogPage, ogSpecs, ogTokens } from './og';

const root = join(__dirname, '../..');
const dir = join(root, 'public/og');

function pngSize(file: string): [number, number] {
  const b = readFileSync(join(dir, file));
  expect(b.subarray(1, 4).toString('ascii')).toBe('PNG');
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
}

describe('share images (step 133c)', () => {
  it('the committed images were rendered from the current pages, tokens, fonts and address (npm run og)', () => {
    expect(readFileSync(join(root, 'scripts/og-hash.txt'), 'utf8').trim()).toBe(ogHash(root));
    for (const s of ogSpecs()) expect(pngSize(s.file)).toEqual([OG_SIZE.width, OG_SIZE.height]);
    expect(readdirSync(dir).sort()).toEqual(ogSpecs().map((s) => s.file).sort());
  });

  it('one image per prerendered page, with a short kicker and a headline', () => {
    const specs = ogSpecs();
    expect(specs.map((s) => s.path)).toEqual(prerenderRoutes().map(routePath));
    expect(new Set(specs.map((s) => s.file)).size).toBe(specs.length);
    for (const s of specs) {
      expect(s.kicker.length).toBeLessThanOrEqual(KICKER_MAX);
      expect(s.headline.trim()).not.toBe('');
      expect(s.alt).toContain(s.headline);
    }
    // Path pages wear their island's colour.
    expect(specs.find((s) => s.path === '/paths/sre')).toMatchObject({ kicker: 'SRE Isle', tone: 'sre' });
    expect(ogPage(root, specs.find((s) => s.path === '/paths/sre')!)).toContain(`--pr:${ogTokens(root)['island-sre']}`);
  });

  it('the image says what the app is, with the site address, in the self-hosted fonts only', () => {
    const page = ogPage(root, ogSpecs()[0]);
    expect(page).toContain('Free · Simulated · Unofficial');
    expect(page).toContain(SITE_HOST);
    expect(page).not.toMatch(/https?:\/\//);
    expect(page).toContain('font-size:76px');
    expect(ogPage(root, ogSpecs()[0], 60)).toContain('font-size:60px');
  });

  it('names files from paths and falls back to the landing image', () => {
    expect(ogFileName('/')).toBe('home.png');
    expect(ogFileName('/paths/sre')).toBe('paths-sre.png');
    expect(ogFileName('/achievements/boss')).toBe('achievements-boss.png');
    expect(OG_VERSION).toMatch(/^[0-9a-f]{8}$/);
    expect(ogImageUrl('/about', () => true)).toBe(`${SITE_URL}/og/about.png?v=${OG_VERSION}`);
    expect(ogImageUrl('/map', () => false)).toBe(`${SITE_URL}/og/home.png?v=${OG_VERSION}`);
    expect(existsSync(join(dir, 'home.png'))).toBe(true);
  });
});
