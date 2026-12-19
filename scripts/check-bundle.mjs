// Fails when the first-load JavaScript (the chunks index.html references: the app shell, and since the prerender
// (step 133b) the landing page's own chunks, which `/` fetches before its first render) grows past the budget.
// Run after `npm run build`. The simulators and lesson texts are separate chunks loaded on demand.
import { readdirSync, readFileSync, statSync } from 'node:fs';

const BUDGET_KB = 300;
const html = readFileSync('dist/index.html', 'utf8');
const files = [...html.matchAll(/(?:src|href)="\.?\/?(assets\/[^"]+\.js)"/g)].map((m) => m[1]);
if (!files.length) {
  console.error('check-bundle: no entry script found in dist/index.html');
  process.exit(1);
}
const total = files.reduce((sum, f) => sum + statSync(`dist/${f}`).size, 0) / 1000;
console.log(`first-load JavaScript: ${total.toFixed(0)} kB (budget ${BUDGET_KB} kB) — ${files.join(', ')}`);
if (total > BUDGET_KB) {
  console.error('check-bundle: the first load is over budget. Did the app shell or the landing page start importing the simulators, lesson content or exam definitions?');
  process.exit(1);
}

// The status snapshot quotes the first load (docs guard, step 156): keep it within 1 kB of what the build measures.
const row = /^\|\s*First load\s*\|([^|]*)\|/m.exec(readFileSync('docs/STATUS.md', 'utf8'))?.[1] ?? '';
const quoted = Number(/([\d.]+)\s*kB/.exec(row)?.[1]);
if (!(Math.abs(quoted - total) <= 1)) {
  console.error(`check-bundle: docs/STATUS.md's "First load" row says ${row.trim() || 'nothing'}; the build measures ${total.toFixed(0)} kB. Update the row.`);
  process.exit(1);
}

// The component gallery (/dev/components, step 122) is for the dev server only; it must never ship.
const leaked = readdirSync('dist/assets').filter((f) => /\.(js|css)$/.test(f) && readFileSync(`dist/assets/${f}`, 'utf8').includes('dq-gallery'));
if (leaked.length) {
  console.error(`check-bundle: the dev-only component gallery is in the production build: ${leaked.join(', ')}`);
  process.exit(1);
}
console.log('dev-only component gallery: not in the build');
