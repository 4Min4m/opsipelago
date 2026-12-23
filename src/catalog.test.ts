import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildCatalog, buildSimulatedLists } from '../scripts/lib/catalog';

describe('docs/CATALOG.md', () => {
  it('is up to date (run `npm run catalog` after changing commands, content or simulators)', () => {
    const onDisk = readFileSync(resolve(__dirname, '../docs/CATALOG.md'), 'utf8');
    expect(onDisk === buildCatalog()).toBe(true);
  });

  it('the "What\'s simulated" page lists are up to date (`npm run catalog`)', () => {
    const onDisk = readFileSync(resolve(__dirname, 'content/pages/simulated-lists.md'), 'utf8');
    expect(onDisk === buildSimulatedLists()).toBe(true);
  });
});
