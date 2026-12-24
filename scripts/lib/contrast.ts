import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * WCAG 2.1 AA contrast for every text/background pair the design uses (step 119, brief 3.4), in both themes,
 * read from the tokens (`src/ui/design/tokens.css`). `npm run contrast` writes docs/prelaunch/contrast-report.md.
 * A failing pair is reported with a proposed value; token values are never changed here (checkpoint C3).
 */

export type Theme = 'dark' | 'light';
/** text = normal text (4.5:1) · large = 24px+ or 18.66px+ bold (3:1) · ui = icons, borders, focus (3:1). */
export type Kind = 'text' | 'large' | 'ui';

export interface Pair {
  fg: string;
  bg: string;
  kind: Kind;
  /** Where the design uses it (components.md). */
  use: string;
  /** Literal colours from components.md that are not tokens, by theme. */
  literal?: Partial<Record<Theme, string>>;
}

export const MIN: Record<Kind, number> = { text: 4.5, large: 3, ui: 3 };

const ISLANDS = ['basecamp', 'devops', 'cloud', 'sre', 'platform', 'linux', 'devsecops', 'dbre', 'openshift', 'ml', 'ai'];

/** The pairs, from components.md and the screens. Background `console` = the console panel's literal colour. */
export const PAIRS: Pair[] = [
  ...['text', 'text-2', 'text-muted'].flatMap((t) =>
    ['bg', 'surface', 'surface-2'].map((b) => ({ fg: t, bg: b, kind: 'text' as Kind, use: `${t} text on ${b}` })),
  ),
  { fg: 'primary', bg: 'bg', kind: 'text', use: 'links, kickers, active tab text' },
  { fg: 'primary', bg: 'surface', kind: 'text', use: 'links and kickers on cards' },
  { fg: 'on-primary', bg: 'primary', kind: 'text', use: 'primary button label, selected tab' },
  { fg: 'on-success', bg: 'success', kind: 'text', use: 'success chip, filled pod tile' },
  { fg: 'on-warning', bg: 'warning', kind: 'text', use: 'exam and badge context buttons' },
  ...['success', 'warning', 'danger', 'info'].flatMap((c) =>
    ['bg', 'surface', 'surface-2'].map((b) => ({ fg: c, bg: b, kind: 'text' as Kind, use: `${c} status text on ${b}` })),
  ),
  { fg: 'simulated-text', bg: 'bg', kind: 'text', use: 'SIMULATED badge text (11–12px 600)' },
  { fg: 'simulated-text', bg: 'surface', kind: 'text', use: 'SIMULATED badge on a panel' },
  { fg: 'terminal-badge-text', bg: 'terminal-bg', kind: 'text', use: 'SIMULATED badge on the terminal header' },
  { fg: 'terminal-header', bg: 'terminal-bg', kind: 'text', use: 'terminal header row' },
  ...['terminal-text', 'terminal-prompt', 'terminal-ok', 'terminal-err', 'terminal-sys'].map((t) => ({
    fg: t,
    bg: 'terminal-bg',
    kind: 'text' as Kind,
    use: `terminal line: ${t.replace('terminal-', '')}`,
  })),
  { fg: 'warning', bg: 'surface', kind: 'text', use: 'coach note lead "Close."' },
  { fg: 'text-muted', bg: 'console', kind: 'text', use: 'console panel title', literal: { dark: '#1a1611' } },
  { fg: 'text', bg: 'console', kind: 'text', use: 'console panel text', literal: { dark: '#1a1611' } },
  ...['success', 'warning', 'danger'].map((c) => ({ fg: c, bg: 'console', kind: 'text' as Kind, use: `${c} status chip / pod tile text in the console`, literal: { dark: '#1a1611' } })),
  { fg: 'success', bg: 'island-basecamp-fill', kind: 'text', use: 'terminal success panel title "Mission complete"' },
  { fg: 'text', bg: 'island-basecamp-fill', kind: 'text', use: 'terminal success panel text' },
  // Landing page (step 123).
  ...['primary', 'success', 'warning', 'info', 'island-sre'].map((fg) => ({ fg, bg: 'surface', kind: 'text' as Kind, use: `landing section label in ${fg} on a card` })),
  { fg: 'text', bg: 'island-sre-fill', kind: 'text', use: 'landing boss card title' },
  { fg: 'text-muted', bg: 'island-sre-fill', kind: 'text', use: 'landing boss card caption' },
  { fg: 'text', bg: 'island-cloud-fill', kind: 'text', use: 'landing web console chip' },
  { fg: 'text-2', bg: 'island-cloud-fill', kind: 'text', use: 'landing web console chip, "(simulated …)"' },
  { fg: 'warning', bg: 'bg', kind: 'text', use: 'landing exam timer and flag pill' },
  { fg: 'on-primary', bg: 'island-cloud', kind: 'large', use: 'landing "How it works" step number on cloud' },
  { fg: 'on-success', bg: 'success', kind: 'text', use: 'landing honesty strip' },
  ...ISLANDS.map((i) => ({ fg: 'text', bg: `island-${i}-fill`, kind: 'text' as Kind, use: `boss HUD and island label on the ${i} fill` })),
  ...ISLANDS.map((i) => ({ fg: `island-${i}`, bg: `island-${i}-fill`, kind: 'large' as Kind, use: `${i} island name / stat in stroke colour` })),
  ...ISLANDS.map((i) => ({ fg: 'text-2', bg: `island-${i}-fill`, kind: 'text' as Kind, use: `boss win card kicker and stat labels on the ${i} fill` })),
  ...ISLANDS.map((i) => ({ fg: `island-${i}`, bg: `island-${i}-fill`, kind: 'ui' as Kind, use: `boss intro art and win card border on the ${i} fill` })),
  { fg: 'danger', bg: 'bg', kind: 'ui', use: 'hearts on the boss intro' },
  ...ISLANDS.map((i) => ({ fg: 'on-primary', bg: `island-${i}`, kind: 'text' as Kind, use: `context button on the ${i} colour` })),
  // Non-text (WCAG 1.4.11): boundaries a user needs to see.
  { fg: 'focus', bg: 'bg', kind: 'ui', use: 'focus ring on the page' },
  { fg: 'focus', bg: 'surface', kind: 'ui', use: 'focus ring on a card' },
  { fg: 'border-input', bg: 'bg', kind: 'ui', use: 'text input border' },
  { fg: 'border-input', bg: 'surface', kind: 'ui', use: 'text input border inside a card' },
  { fg: 'border-input', bg: 'surface-2', kind: 'ui', use: 'text input border on a raised panel' },
  { fg: 'border-input', bg: 'surface', kind: 'ui', use: 'open objective ring in the lesson panel' },
  { fg: 'success', bg: 'surface', kind: 'ui', use: 'done objective tick in the lesson panel' },
  { fg: 'warning', bg: 'surface-2', kind: 'ui', use: 'used-hint pips on the hint panel' },
  { fg: 'simulated', bg: 'bg', kind: 'ui', use: 'SIMULATED badge border' },
  { fg: 'terminal-badge', bg: 'terminal-bg', kind: 'ui', use: 'SIMULATED badge border on the terminal' },
  { fg: 'primary', bg: 'bg', kind: 'ui', use: 'primary button shape, in-progress waypoint' },
  { fg: 'fog-border', bg: 'bg', kind: 'ui', use: 'locked waypoint (dashed)' },
  { fg: 'fog-border', bg: 'surface', kind: 'ui', use: 'locked card (dashed)' },
  { fg: 'text', bg: 'map-sea', kind: 'ui', use: 'available waypoint ring on the map' },
  { fg: 'text-muted', bg: 'fog', kind: 'text', use: 'island in the fog: name and "clears after" caption' },
  { fg: 'fog-border', bg: 'map-sea', kind: 'ui', use: 'fogged island outline and dotted trail on the sea' },
  ...ISLANDS.map((i) => ({ fg: 'text-muted', bg: `island-${i}-fill`, kind: 'ui' as Kind, use: `locked waypoint (dashed) on the ${i} island` })),
  { fg: 'text-muted', bg: 'fog', kind: 'ui', use: 'locked waypoint (dashed) on a fogged island' },
  ...ISLANDS.map((i) => ({ fg: `island-${i}`, bg: 'map-sea', kind: 'ui' as Kind, use: `${i} island outline and trail on the sea` })),
  // Simulated consoles (step 127a): chart series, topology text and outlines, and the browser's own page.
  ...['island-cloud', 'island-devops', 'island-ml', 'island-sre'].map((fg) => ({ fg, bg: 'console', kind: 'ui' as Kind, use: `chart series line (${fg}) on the console panel`, literal: { dark: '#1a1611' } })),
  { fg: 'text-2', bg: 'surface', kind: 'text', use: 'topology box detail line' },
  { fg: 'text-muted', bg: 'surface', kind: 'text', use: 'topology box kind and column labels' },
  ...['success', 'warning', 'danger', 'text-muted'].map((fg) => ({ fg, bg: 'console', kind: 'ui' as Kind, use: `topology box outline (${fg}) against the console panel`, literal: { dark: '#1a1611' } })),
  { fg: 'on-primary', bg: 'info', kind: 'text', use: 'selected console tab, web page section tab, Go and Run buttons' },
  { fg: 'text', bg: 'bg', kind: 'text', use: 'browser address bar and simulated web page text' },
  { fg: 'danger', bg: 'bg', kind: 'text', use: 'web page error text (target errors, failed reloads)' },
  // Cloud and Dashboards consoles (step 127b).
  { fg: 'on-primary', bg: 'danger', kind: 'text', use: 'danger button and error badge in the Cloud and Dashboards consoles' },
  { fg: 'on-primary', bg: 'primary', kind: 'text', use: 'primary button in the Cloud and Dashboards consoles' },
  { fg: 'info', bg: 'surface', kind: 'text', use: 'links and link buttons on a console panel' },
  { fg: 'info', bg: 'bg', kind: 'text', use: 'links on a console page' },
  { fg: 'text', bg: 'console', kind: 'text', use: 'Cloud console top bar and code blocks', literal: { dark: '#1a1611' } },
  { fg: 'text-muted', bg: 'surface', kind: 'text', use: 'secondary text on a console panel' },
  ...['island-ml', 'danger', 'warning', 'success', 'info', 'text-2', 'text-muted'].map((fg) => ({ fg, bg: 'surface', kind: 'text' as Kind, use: `log level name (${fg}) in Explore's log details` })),
  // GitOps and Cluster Explorer consoles (step 127c).
  { fg: 'text', bg: 'console', kind: 'text', use: 'GitOps and Cluster Explorer side menus, log panes', literal: { dark: '#1a1611' } },
  { fg: 'text-2', bg: 'console', kind: 'text', use: 'side menu items (GitOps, Cluster Explorer)', literal: { dark: '#1a1611' } },
  { fg: 'text-muted', bg: 'console', kind: 'text', use: 'side menu section labels and version', literal: { dark: '#1a1611' } },
  { fg: 'on-primary', bg: 'text-muted', kind: 'text', use: 'GitOps resource tree node icon, unknown badge' },
  { fg: 'on-primary', bg: 'success', kind: 'text', use: 'success toast (GitOps, Cluster Explorer)' },
  { fg: 'bg', bg: 'text', kind: 'text', use: 'Cluster Explorer toast' },
  { fg: 'success', bg: 'surface', kind: 'text', use: 'diff added line, Running status' },
  { fg: 'warning', bg: 'surface', kind: 'text', use: 'warning text and Pending status on a console card' },
  // Secrets and Code Hosting consoles (step 127d).
  { fg: 'on-primary', bg: 'island-ml', kind: 'text', use: 'Code Hosting "Merged" pull request pill' },
  { fg: 'island-ml', bg: 'bg', kind: 'text', use: 'Code Hosting merged pull request icon' },
  { fg: 'warning', bg: 'bg', kind: 'text', use: 'Code Hosting warning text and pending check' },
  { fg: 'success', bg: 'bg', kind: 'text', use: 'Code Hosting passing check and added line count' },
  { fg: 'danger', bg: 'surface', kind: 'text', use: 'Secrets "bad" badge and failing step on a card' },
  { fg: 'text-2', bg: 'surface-2', kind: 'text', use: 'Secrets neutral badge' },
  // Exam simulator (step 128a, design 05). Tints = color-mix(warning 12 % / 14 %, bg).
  { fg: 'text', bg: 'notice', kind: 'text', use: 'exam notice main line on its warning tint', literal: { dark: '#2f2819', light: '#e6d9bf' } },
  { fg: 'text-2', bg: 'notice', kind: 'text', use: 'exam notice trademark line on its warning tint', literal: { dark: '#2f2819', light: '#e6d9bf' } },
  { fg: 'text', bg: 'flag-on', kind: 'text', use: 'exam simulator "Flagged" button and current task', literal: { dark: '#332c1b', light: '#e4d7bb' } },
  { fg: 'warning', bg: 'bg', kind: 'large', use: 'exam simulator timer' },
  { fg: 'primary', bg: 'bg', kind: 'large', use: 'exam simulator timer, last 10 minutes' },
  { fg: 'text-muted', bg: 'bg', kind: 'text', use: 'exam simulator "Time left", notes and honest line' },
  { fg: 'success', bg: 'surface-2', kind: 'ui', use: 'results bar fill for an area at or over the pass mark' },
  { fg: 'warning', bg: 'surface-2', kind: 'ui', use: 'results bar fill for an area under the pass mark' },
  { fg: 'text-muted', bg: 'surface', kind: 'text', use: 'exam facts labels ("tasks", "hours")' },
  // Exams, projects and knowledge checks (step 128b). Tints = color-mix(<status> 8–12 %, surface or bg).
  { fg: 'success', bg: 'quiz-right', kind: 'text', use: 'knowledge check "Correct" on its feedback tint', literal: { dark: '#2d2e1f', light: '#e8e8d6' } },
  { fg: 'text', bg: 'quiz-right', kind: 'text', use: 'knowledge check explanation after a right answer', literal: { dark: '#2d2e1f', light: '#e8e8d6' } },
  { fg: 'text', bg: 'quiz-wrong', kind: 'text', use: 'knowledge check "Not quite" and the correct answer', literal: { dark: '#33261e', light: '#f4e6da' } },
  { fg: 'text', bg: 'option-selected', kind: 'text', use: 'knowledge check option, selected', literal: { dark: '#202724', light: '#d9dacc' } },
  { fg: 'text', bg: 'option-right', kind: 'text', use: 'knowledge check option, right answer', literal: { dark: '#262a1a', light: '#dddbc2' } },
  { fg: 'text', bg: 'option-wrong', kind: 'text', use: 'knowledge check option, wrong answer', literal: { dark: '#2d211a', light: '#ebd8c6' } },
  { fg: 'text-2', bg: 'option-selected', kind: 'text', use: 'knowledge check option key number, selected', literal: { dark: '#202724', light: '#d9dacc' } },
  { fg: 'info', bg: 'bg', kind: 'ui', use: 'knowledge check option border, hover and selected' },
  { fg: 'border-input', bg: 'bg', kind: 'ui', use: 'knowledge check option and move-button border' },
  { fg: 'text-muted', bg: 'bg', kind: 'text', use: 'practice exam task chip not opened yet' },
  { fg: 'on-primary', bg: 'success', kind: 'text', use: 'project stage done mark' },
  // Progress safety (step 129a, design 08). Tints = color-mix(<status> 10–12 %, bg or surface).
  { fg: 'text', bg: 'backup-ok', kind: 'text', use: 'Backup & restore message after an export or import', literal: { dark: '#262a1a', light: '#dddbc2' } },
  { fg: 'text', bg: 'backup-error', kind: 'text', use: 'Backup & restore error message', literal: { dark: '#32231d', light: '#e9d4c2' } },
  { fg: 'text', bg: 'backup-warn', kind: 'text', use: 'move panel: progress too large for a link', literal: { dark: '#2f2819', light: '#e6d9bf' } },
  { fg: 'text-2', bg: 'backup-drop', kind: 'text', use: 'import drop zone text while a file is dragged over', literal: { dark: '#37271b', light: '#f4e4d4' } },
  { fg: 'on-success', bg: 'success', kind: 'text', use: 'first-visit notice tile and a done move step' },
  { fg: 'border-input', bg: 'surface', kind: 'ui', use: 'first-visit notice outline, import drop zone dashed border, move step number ring' },
  { fg: 'warning', bg: 'surface', kind: 'ui', use: 'move panel border' },
  // Report a mistake (step 129b): the dialog on the surface.
  { fg: 'text-muted', bg: 'surface', kind: 'text', use: 'report dialog labels (Where, Lesson, Step, App version) and its privacy line' },
  { fg: 'text', bg: 'surface-2', kind: 'text', use: 'report dialog: the commands that will be included' },
  { fg: 'primary', bg: 'surface', kind: 'ui', use: 'report dialog checkbox "Include my last commands"' },
  // Moments (step 126b, design 07).
  { fg: 'on-primary', bg: 'primary', kind: 'large', use: 'level-up medallion: "Level" and the number' },
  { fg: 'primary', bg: 'surface-2', kind: 'ui', use: 'level-up XP bar fill on its track' },
  { fg: 'warning', bg: 'surface', kind: 'large', use: 'streak moment day count' },
  { fg: 'info', bg: 'surface', kind: 'text', use: 'badge moment label "Badge unlocked"' },
  { fg: 'on-primary', bg: 'info', kind: 'ui', use: 'badge patch stitch line' },
  { fg: 'info', bg: 'surface', kind: 'ui', use: 'badge patch outline on the card' },
];

/** Token name → value for each theme, from tokens.css (dark = :root, light = :root[data-theme="light"]). */
export function readTokens(css: string): Record<Theme, Record<string, string>> {
  const block = (sel: string) => {
    const i = css.indexOf(sel);
    if (i < 0) throw new Error(`no ${sel} block in tokens.css`);
    const body = css.slice(css.indexOf('{', i) + 1, css.indexOf('\n}', i));
    const out: Record<string, string> = {};
    for (const m of body.matchAll(/--dq-([\w-]+):\s*([^;]+);/g)) out[m[1]] = m[2].trim();
    return out;
  };
  const dark = block(':root {');
  return { dark, light: { ...dark, ...block(':root[data-theme="light"] {') } };
}

function rgb(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) throw new Error(`not a #rrggbb colour: ${hex}`);
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG 2.1 contrast ratio of two #rrggbb colours. */
export function ratio(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
}

/** Mixes a colour towards black or white in 1 % steps until it reaches `min` against `bg` (the proposal). */
export function propose(fg: string, bg: string, min: number): string | null {
  const towards = luminance(bg) > 0.18 ? [0, 0, 0] : [255, 255, 255];
  const [r, g, b] = rgb(fg);
  for (let p = 1; p <= 100; p++) {
    const mix = [r, g, b].map((c, k) => Math.round(c + ((towards[k] - c) * p) / 100));
    const hex = `#${mix.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
    if (ratio(hex, bg) >= min) return hex;
  }
  return null;
}

export interface Result {
  theme: Theme;
  pair: Pair;
  fg: string;
  bg: string;
  ratio: number;
  pass: boolean;
  proposal?: string | null;
}

export function check(tokens: Record<Theme, Record<string, string>>): Result[] {
  const out: Result[] = [];
  for (const theme of ['dark', 'light'] as Theme[]) {
    for (const pair of PAIRS) {
      const bg = pair.literal ? pair.literal[theme] : tokens[theme][pair.bg];
      if (!bg) continue; // a literal used in one theme only
      const fg = tokens[theme][pair.fg];
      if (!fg) throw new Error(`unknown token --dq-${pair.fg}`);
      const r = ratio(fg, bg);
      const pass = r >= MIN[pair.kind];
      out.push({ theme, pair, fg, bg, ratio: r, pass, ...(pass ? {} : { proposal: propose(fg, bg, MIN[pair.kind]) }) });
    }
  }
  return out;
}

export function loadResults(root: string): Result[] {
  return check(readTokens(readFileSync(join(root, 'src/ui/design/tokens.css'), 'utf8')));
}

export function report(results: Result[]): string {
  const fails = results.filter((r) => !r.pass);
  const L: string[] = [
    '# Contrast report (WCAG 2.1 AA)',
    '',
    'Generated by `npm run contrast` (`scripts/lib/contrast.ts`) from `src/ui/design/tokens.css`. Normal text needs 4.5:1;',
    'large text (24 px, or 18.66 px bold) and non-text boundaries (focus rings, borders, badge outlines) need 3:1.',
    'Pairs come from `design/handoff/components.md`. A failing pair gets a proposed value (the nearest colour, mixed',
    'towards black or white, that passes). **No token is changed by this script**; any change is the owner\'s call',
    '(checkpoint C3).',
    '',
    `**${results.length - fails.length} of ${results.length} pairs pass.**`,
    '',
  ];
  if (fails.length) {
    L.push('## Failing pairs', '', '| Theme | Foreground | Background | Ratio | Needs | Use | Proposal |', '|---|---|---|---|---|---|---|');
    for (const r of fails) {
      L.push(`| ${r.theme} | \`--dq-${r.pair.fg}\` ${r.fg} | ${r.pair.literal ? 'literal' : `\`--dq-${r.pair.bg}\``} ${r.bg} | ${r.ratio.toFixed(2)} | ${MIN[r.pair.kind]} | ${r.pair.use} | ${r.proposal ? `\`--dq-${r.pair.fg}: ${r.proposal}\` (${ratio(r.proposal, r.bg).toFixed(2)}:1)` : 'none'} |`);
    }
    L.push('');
  }
  for (const theme of ['dark', 'light'] as Theme[]) {
    L.push(`## ${theme === 'dark' ? 'Dark' : 'Light'} theme`, '', '| Foreground | Background | Ratio | Needs | Result | Use |', '|---|---|---|---|---|---|');
    for (const r of results.filter((x) => x.theme === theme)) {
      const bgName = r.pair.literal ? `console panel (literal)` : `\`${r.pair.bg}\``;
      L.push(`| \`${r.pair.fg}\` ${r.fg} | ${bgName} ${r.bg} | ${r.ratio.toFixed(2)} | ${MIN[r.pair.kind]} | ${r.pass ? 'pass' : '**FAIL**'} | ${r.pair.use} |`);
    }
    L.push('');
  }
  return `${L.join('\n').trimEnd()}\n`;
}
