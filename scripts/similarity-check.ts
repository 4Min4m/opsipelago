// Similarity check (brief §1.3): does any Opsipelago prose reproduce official documentation?
//   npm run similarity                 compare with the sources in .cache/similarity, write the report
//   npm run similarity -- --fetch      shallow-clone (or refresh) the sources first
//   npm run similarity -- --strict     exit 1 when anything is flagged and not on the allow-list
// Ours: every prose string in src/content/**/*.yaml (theory, Learn, prompts, hints, explanations, quiz text,
// capstones, exam simulators, guides) and the Markdown pages in src/content/. Commands, solutions, starting
// states, validators, outputs and URLs are never compared. Rules: scripts/lib/similarity.ts.
// Report: docs/prelaunch/similarity-report.md. Reviewed exceptions: scripts/similarity-allow.json.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { parse } from 'yaml';
import { longestRun, normalize, OVERLAP, overlap, RUN_WORDS, SHINGLE, shingles } from './lib/similarity';

const CACHE = '.cache/similarity';
const REPORT = 'docs/prelaunch/similarity-report.md';
const ALLOW = 'scripts/similarity-allow.json';

interface Source {
  repo: string;
  /** Sparse-checkout paths; a function picks them from the repository's tree (newest versioned folder). */
  paths: string[] | ((dir: string) => string[]);
  licence: string;
}

const newest = (dir: string, parent: string) => {
  const out = execFileSync('git', ['-C', dir, 'ls-tree', '-d', '--name-only', 'HEAD', `${parent}/`], { encoding: 'utf8' })
    .split('\n')
    .filter((d) => /\/v\d+\.\d+\.x$/.test(d))
    .sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));
  return `/${out[out.length - 1]}/`;
};

export const SOURCES: Source[] = [
  { repo: 'kubernetes/website', paths: ['/content/en/'], licence: 'CC BY 4.0' },
  { repo: 'docker/docs', paths: ['/content/'], licence: 'Apache-2.0' },
  { repo: 'prometheus/docs', paths: ['/docs/', '/content/'], licence: 'Apache-2.0' },
  { repo: 'prometheus/prometheus', paths: ['/docs/'], licence: 'Apache-2.0' },
  { repo: 'prometheus/alertmanager', paths: ['/docs/', '/README.md'], licence: 'Apache-2.0' },
  { repo: 'certbot/certbot', paths: ['/certbot/docs/'], licence: 'Apache-2.0' },
  { repo: 'letsencrypt/website', paths: ['/content/en/docs/'], licence: 'MPL-2.0' },
  { repo: 'argoproj/argo-cd', paths: ['/docs/'], licence: 'Apache-2.0' },
  { repo: 'ansible/ansible-documentation', paths: ['/docs/docsite/rst/'], licence: 'GPL-3.0 (docs)' },
  { repo: 'helm/helm-www', paths: ['/content/en/docs/', '/docs/'], licence: 'Apache-2.0 / CC BY 4.0' },
  { repo: 'grafana/grafana', paths: ['/docs/sources/'], licence: 'AGPL-3.0 (docs: CC BY-SA 4.0)' },
  { repo: 'grafana/loki', paths: ['/docs/sources/'], licence: 'AGPL-3.0 (docs: CC BY-SA 4.0)' },
  { repo: 'grafana/tempo', paths: ['/docs/sources/'], licence: 'AGPL-3.0' },
  { repo: 'open-telemetry/opentelemetry.io', paths: ['/content/en/docs/'], licence: 'CC BY 4.0 (docs), Apache-2.0 (code)' },
  {
    repo: 'hashicorp/web-unified-docs',
    paths: (dir) => [newest(dir, 'content/terraform'), newest(dir, 'content/vault'), newest(dir, 'content/packer')],
    licence: 'MPL-2.0 / BUSL-1.1',
  },
  { repo: 'openshift/openshift-docs', paths: ['/modules/', '/authentication/', '/applications/', '/networking/'], licence: 'Apache-2.0' },
  { repo: 'git/git', paths: ['/Documentation/'], licence: 'GPL-2.0' },
  { repo: 'jenkins-infra/jenkins.io', paths: ['/content/doc/'], licence: 'MIT (code) / CC BY-SA 4.0 (content)' },
];

const dirOf = (s: Source) => join(CACHE, s.repo.replace('/', '_'));
const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

function fetchSources(): void {
  for (const s of SOURCES) {
    const dir = dirOf(s);
    try {
      if (!existsSync(dir)) {
        execFileSync('git', ['clone', '-q', '--depth', '1', '--filter=blob:none', '--sparse', `https://github.com/${s.repo}.git`, dir], { stdio: 'inherit' });
      } else {
        git(dir, 'fetch', '-q', '--depth', '1', 'origin', 'HEAD');
        git(dir, 'reset', '-q', '--hard', 'FETCH_HEAD');
      }
      const paths = typeof s.paths === 'function' ? s.paths(dir) : s.paths;
      git(dir, 'sparse-checkout', 'set', '--no-cone', ...paths);
      console.log(`similarity: ${s.repo} at ${git(dir, 'rev-parse', '--short', 'HEAD')}`);
    } catch (e) {
      console.error(`similarity: could not fetch ${s.repo}: ${(e as Error).message.split('\n')[0]}`);
    }
  }
}

function walk(dir: string, keep: (f: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name.startsWith('.')) return [];
    const path = join(dir, name);
    if (lstatSync(path).isSymbolicLink()) return []; // openshift-docs links every folder to the same modules
    return statSync(path).isDirectory() ? walk(path, keep) : keep(path) ? [path] : [];
  });
}

// ---------- our prose ----------
/** Keys whose values are never prose: commands, states, checks, machine output, links, authoring notes. */
const SKIP = new Set(['id', 'cmd', 'solution', 'initialState', 'setup', 'validator', 'output', 'files', 'cells', 'url', 'reading', 'sources', 'notebook', 'packages', 'context', 'answer', 'branch', 'prerequisites', 'lessons', 'from', 'domain', 'kind', 'type', 'icon', 'modelledOn']);

interface Passage {
  file: string;
  where: string;
  words: string[];
}

function proseOf(value: unknown, file: string, where: string, out: Passage[]): void {
  if (typeof value === 'string') {
    const words = normalize(value);
    if (words.length >= SHINGLE) out.push({ file, where, words });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => proseOf(v, file, `${where}[${i}]`, out));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) if (!SKIP.has(k)) proseOf(v, file, where ? `${where}.${k}` : k, out);
  }
}

function ourPassages(): Passage[] {
  const out: Passage[] = [];
  for (const f of walk('src/content', (p) => p.endsWith('.yaml')).sort()) proseOf(parse(readFileSync(f, 'utf8')), relative('src/content', f), '', out);
  for (const f of walk('src/content', (p) => p.endsWith('.md')).sort()) {
    const words = normalize(readFileSync(f, 'utf8'));
    if (words.length >= SHINGLE) out.push({ file: relative('src/content', f), where: '(page)', words });
  }
  return out;
}

// ---------- compare ----------
interface Allow {
  phrase: string;
  reason: string;
}
interface RunHit {
  passage: Passage;
  source: string;
  words: number;
  excerpt: string;
  others: number;
  allowed?: Allow;
}
interface OverlapHit {
  file: string;
  source: string;
  share: number;
}

function main(): void {
  if (process.argv.includes('--fetch')) fetchSources();
  const allow: Allow[] = existsSync(ALLOW) ? JSON.parse(readFileSync(ALLOW, 'utf8')).allow : [];
  const passages = ourPassages();

  // Index our shingles: shingle → passages that contain it.
  const index = new Map<string, number[]>();
  const pageShingles = new Map<string, Set<string>>();
  passages.forEach((p, i) => {
    const page = pageShingles.get(p.file) ?? new Set<string>();
    for (const s of shingles(p.words)) {
      const at = index.get(s);
      if (!at) index.set(s, [i]);
      else if (at[at.length - 1] !== i) at.push(i);
      page.add(s);
    }
    pageShingles.set(p.file, page);
  });

  const reached: { repo: string; commit: string; files: number; words: number; licence: string }[] = [];
  const missing: string[] = [];
  const runs = new Map<number, RunHit>();
  /** Runs of 8 to 11 words: below the threshold, shown so a reader sees how close the prose comes. */
  const near = new Map<number, RunHit>();
  const overlaps: OverlapHit[] = [];

  for (const s of SOURCES) {
    const dir = dirOf(s);
    const files = walk(dir, (f) => /\.(md|mdx|markdown|rst|adoc|txt)$/i.test(f));
    if (!files.length) {
      missing.push(s.repo);
      continue;
    }
    let words = 0;
    for (const f of files) {
      const w = normalize(readFileSync(f, 'utf8'), f.endsWith('.rst') ? 'rst' : 'md');
      words += w.length;
      const matched = new Set<string>();
      for (const sh of shingles(w)) if (index.has(sh)) matched.add(sh);
      if (!matched.size) continue;
      const source = `${s.repo}/${relative(dir, f)}`;
      // (a) consecutive shared words, per passage
      const candidates = new Set<number>();
      for (const sh of matched) for (const i of index.get(sh)!) candidates.add(i);
      for (const i of candidates) {
        const run = longestRun(passages[i].words, matched);
        if (run.words < RUN_WORDS) {
          const n = near.get(i);
          if (run.words >= SHINGLE && (!n || run.words > n.words)) near.set(i, { passage: passages[i], source, words: run.words, excerpt: passages[i].words.slice(run.start, run.start + run.words).join(' '), others: 0 });
          continue;
        }
        const prev = runs.get(i);
        if (!prev || run.words > prev.words) {
          runs.set(i, { passage: passages[i], source, words: run.words, excerpt: passages[i].words.slice(run.start, run.start + run.words).join(' '), others: prev ? prev.others + 1 : 0 });
        } else prev.others++;
      }
      // (b) share of a lesson's shingles in this one page
      const files = new Set([...candidates].map((i) => passages[i].file));
      for (const file of files) {
        const share = overlap([...pageShingles.get(file)!], matched);
        if (share > OVERLAP) overlaps.push({ file, source, share });
      }
    }
    reached.push({ repo: s.repo, commit: git(dir, 'rev-parse', '--short', 'HEAD'), files: files.length, words, licence: s.licence });
  }

  const hits = [...runs.values()].sort((a, b) => b.words - a.words || a.passage.file.localeCompare(b.passage.file) || a.passage.where.localeCompare(b.passage.where));
  for (const h of hits) h.allowed = allow.find((a) => h.excerpt.includes(a.phrase.toLowerCase()));
  const open = hits.filter((h) => !h.allowed);

  const ourWords = passages.reduce((n, p) => n + p.words.length, 0);
  const L: string[] = [];
  L.push('# Similarity report', '');
  L.push('<!-- Generated by `npm run similarity` (scripts/similarity-check.ts). Re-run after changing lesson text or the sources. -->', '');
  L.push(
    `Brief §1.3: does any Opsipelago prose reproduce official documentation? Our side: ${passages.length} prose passages`,
    `(${ourWords} words) from \`src/content\`. Both sides are normalised (lower case; code blocks, inline code, URLs, markup, flags`,
    `and technical tokens removed) and cut into word ${SHINGLE}-gram shingles. A passage is **flagged** when it shares`,
    `**${RUN_WORDS} or more consecutive words** with one source page; a lesson file is flagged when **more than ${OVERLAP * 100} %** of`,
    'its shingles are in one source page.',
    '',
  );
  L.push('## Sources compared', '', '| Repository | Commit | Files | Words | Licence |', '|---|---|---|---|---|');
  for (const r of reached) L.push(`| ${r.repo} | ${r.commit} | ${r.files} | ${r.words} | ${r.licence} |`);
  L.push('');
  if (missing.length) L.push(`**Not reached** (run with \`--fetch\`): ${missing.join(', ')}.`, '');
  L.push('Not compared: AWS documentation (no public source repository of the current guides), PostgreSQL, Kafka, Redis, Istio,', 'cert-manager, Vault/Terraform versions other than the newest.', '');
  L.push('## Summary', '', `- Passages with a run of ${RUN_WORDS}+ shared words: **${hits.length}** (${open.length} open, ${hits.length - open.length} on the allow-list).`, `- Lesson files over ${OVERLAP * 100} % shingle overlap with one page: **${overlaps.length}**.`, '');
  L.push('## Runs of shared words', '');
  if (!hits.length) L.push('None.');
  else {
    L.push('| Ours | Words | Source page | Shared text | Status |', '|---|---|---|---|---|');
    for (const h of hits) {
      const status = h.allowed ? `allowed: ${h.allowed.reason}` : 'open';
      L.push(`| \`${h.passage.file}\` ${h.passage.where} | ${h.words} | ${h.source}${h.others ? ` (+${h.others} more)` : ''} | ${h.excerpt} | ${status} |`);
    }
  }
  L.push('', '## Overlap with one page', '');
  if (!overlaps.length) L.push('None.');
  else {
    L.push('| Ours | Source page | Share |', '|---|---|---|');
    for (const o of overlaps.sort((a, b) => b.share - a.share)) L.push(`| \`${o.file}\` | ${o.source} | ${(o.share * 100).toFixed(1)} % |`);
  }
  const closest = [...near.entries()].filter(([i]) => !runs.has(i)).map(([, h]) => h).sort((a, b) => b.words - a.words || a.excerpt.localeCompare(b.excerpt));
  L.push('', `## Closest passages below the threshold`, '', `${closest.length} passages share ${SHINGLE}–${RUN_WORDS - 1} consecutive words with some page (not flagged). The ${Math.min(20, closest.length)} longest:`, '');
  if (closest.length) {
    L.push('| Ours | Words | Source page | Shared text |', '|---|---|---|---|');
    for (const h of closest.slice(0, 20)) L.push(`| \`${h.passage.file}\` ${h.passage.where} | ${h.words} | ${h.source} | ${h.excerpt} |`);
  }
  writeFileSync(REPORT, `${L.join('\n')}\n`);
  console.log(`similarity: ${passages.length} passages, ${reached.length}/${SOURCES.length} sources; ${hits.length} run(s) (${open.length} open), ${overlaps.length} overlap(s) → ${REPORT}`);
  if (process.argv.includes('--strict') && (open.length || overlaps.length)) process.exit(1);
}

main();
