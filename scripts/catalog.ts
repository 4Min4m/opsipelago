/**
 * Writes docs/CATALOG.md and the lists of the "What's simulated" page from the code and the content (see scripts/lib/catalog.ts).
 *   npm run catalog
 */
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildCatalog, buildSimulatedLists } from './lib/catalog';

const path = resolve('docs/CATALOG.md');
writeFileSync(path, buildCatalog());
console.log(`wrote ${path}`);
const lists = resolve('src/content/pages/simulated-lists.md');
writeFileSync(lists, buildSimulatedLists());
console.log(`wrote ${lists}`);
