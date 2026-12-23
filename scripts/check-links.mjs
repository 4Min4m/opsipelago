// Authoring-time check of every external link in the content: lessons' "Further reading" and the
// "Start here" guides' reading lists, and the "Try it on a real system" places. Never part of the app (the app makes no network requests).
// Usage: npm run check:links   (needs internet; exits 1 on a dead link: 404, 410 or an address that no longer exists;
// links a site refuses or throttles (403, 429, timeouts) are listed to open by hand, without failing)
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'yaml';
import { byHost, classify } from './lib/links.mjs';

const root = 'src/content';
const files = [];
const walk = (dir) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.yaml')) files.push(p);
  }
};
walk(root);

const links = new Map(); // url -> where it is used
const collect = (node, where) => {
  if (Array.isArray(node)) return node.forEach((n) => collect(n, where));
  if (node && typeof node === 'object') {
    if (typeof node.url === 'string' && /^https?:\/\//.test(node.url)) links.set(node.url, [...(links.get(node.url) ?? []), where]);
    for (const v of Object.values(node)) collect(v, where);
  }
};
for (const f of files) {
  const doc = parse(readFileSync(f, 'utf8'));
  collect(doc?.reading ?? [], f);
}
collect(JSON.parse(readFileSync('src/config/practice.json', 'utf8')), 'src/config/practice.json');

// Step 160: one request at a time per host (hosts in parallel), a longer wait, and only clearly dead links fail.
async function check(url) {
  let last = null;
  for (const method of ['HEAD', 'GET']) {
    try {
      const res = await fetch(url, { method, redirect: 'follow', signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'link-check' } });
      if (res.ok) return null;
      last = res.status;
      // Step 208: some sites answer HEAD with 404 for a page that opens (Kaggle), so GET has the last word.
    } catch (e) {
      last = String(e.cause?.code ?? e.name ?? e.message);
    }
  }
  return last;
}

const urls = [...links.keys()];
console.log(`Checking ${urls.length} links from ${files.length} files (one request at a time per site)...`);
const dead = [];
const unverified = [];
await Promise.all(
  byHost(urls).map(async (group) => {
    for (const u of group) {
      const result = await check(u);
      const kind = classify(result);
      if (kind === 'dead') dead.push([u, result]);
      if (kind === 'unverified') unverified.push([u, result]);
    }
  }),
);
// Most links failing at once means this machine's network, not the links (e.g. no DNS without a proxy).
if (dead.length + unverified.length > urls.length / 2) {
  console.log(`Only ${urls.length - dead.length - unverified.length} of ${urls.length} links answered (first error: ${(dead[0] ?? unverified[0])?.[1]}): check this machine's internet access; nothing is reported as dead.`);
  process.exit(1);
}
const show = ([u, why]) => `${typeof why === 'number' ? `HTTP ${why}` : why}  ${u}\n    used in: ${[...new Set(links.get(u))].join(', ')}`;
for (const l of dead) console.log(`✗ ${show(l)}`);
if (unverified.length) {
  console.log(`\nCould not verify ${unverified.length} (the site refused or throttled an automated check; open them by hand):`);
  for (const l of unverified) console.log(`? ${show(l)}`);
}
console.log(dead.length ? `\n${dead.length} dead of ${urls.length}.` : `\nNo dead links among ${urls.length}${unverified.length ? ` (${unverified.length} to open by hand)` : ''}.`);
process.exit(dead.length ? 1 : 0);
