import { describe, expect, it } from 'vitest';
import { lessons } from './index';

/**
 * Sites that are nobody's official documentation: books, blogs and explainers. Fine as an extra link, never as a
 * lesson's only one (step 201). A new such site belongs in this list.
 */
const EXTRAS = [
  'linuxcommand.org',
  'developer.mozilla.org',
  'www.cloudflare.com',
  'github.com/donnemartin',
  'www.brendangregg.com',
  'martinfowler.com',
  'opengitops.dev',
  'wiki.archlinux.org',
  'linux.die.net',
  'www.openintro.org',
  'greenteapress.com',
  'd2l.ai',
  'www.3blue1brown.com',
  '12factor.net',
];

describe('Further reading', () => {
  it('every lesson links at least one official document of the tool or practice it teaches', () => {
    const missing = lessons.filter((l) => !(l.reading ?? []).some((r) => !EXTRAS.some((e) => r.url.startsWith(`https://${e}`))));
    expect(missing.map((l) => l.id)).toEqual([]);
  });
});
