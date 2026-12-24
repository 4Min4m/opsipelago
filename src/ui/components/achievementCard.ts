import { ACHIEVEMENT_DISCLAIMER, APP_NAME, SITE_HOST as siteHost } from '../../config/site';
import type { IslandTone } from './Hud';

/**
 * components.md §9: the achievement card, drawn on a canvas and exported as a PNG at 1×. `layoutCard` is pure (it
 * measures text through the `Measure` it is given) and returns drawing operations; `paintCard` runs them on a
 * canvas. Cards use a fixed palette (taken from the tokens, checked by components.test.ts), so a card looks the
 * same whichever theme the visitor uses. The disclaimer line is always drawn, at 17 px or more at 1200 wide.
 */
export type CardFormat = 'landscape' | 'square' | 'story';
export type CardTier = 2 | 3 | 4;

export interface CardData {
  /** "Boss defeated · SRE Isle". */
  kicker: string;
  title: string;
  sub: string;
  stats: [CardStat, CardStat, CardStat];
  /** Optional, local only, cut to 32 characters. */
  name?: string;
  date: Date;
  tier: CardTier;
  /** Tier 3: the island whose colours carry the card. */
  island?: IslandTone;
}
export interface CardStat {
  value: string;
  label: string;
}

export const MAX_CARD_NAME = 32;

/** A post: one honest sentence about the achievement, then the fixed disclaimer and the site. */
export function postText(sentence: string): string {
  return `${sentence} ${ACHIEVEMENT_DISCLAIMER} ${siteHost}`;
}

export interface FormatSpec {
  width: number;
  height: number;
  padX: number;
  padY: number;
  emblem: number;
  title: number;
  kicker: number;
  name: number;
  sub: number;
  statLabel: number;
  statValue: number;
  foot: number;
  gap: number;
  bodyGap: number;
  /** Emblem beside the text (landscape) or above it. */
  row: boolean;
}

/** The spec's padding / emblem / title / stat value per format, and the design file's other sizes at 1×. */
export const FORMATS: Record<CardFormat, FormatSpec> = {
  landscape: { width: 1200, height: 627, padX: 64, padY: 64, emblem: 320, title: 76, kicker: 20, name: 30, sub: 22, statLabel: 18, statValue: 44, foot: 17, gap: 48, bodyGap: 14, row: true },
  square: { width: 1080, height: 1080, padX: 80, padY: 80, emblem: 360, title: 92, kicker: 22, name: 34, sub: 24, statLabel: 20, statValue: 52, foot: 19, gap: 48, bodyGap: 16, row: false },
  // 250 px safe area at the top and bottom for stories: the padding is 260.
  story: { width: 1080, height: 1920, padX: 90, padY: 260, emblem: 520, title: 112, kicker: 26, name: 40, sub: 30, statLabel: 24, statValue: 64, foot: 22, gap: 64, bodyGap: 22, row: false },
};

export interface CardPalette {
  bg: string;
  fg: string;
  accent: string;
  muted: string;
  flag: string;
  rings: boolean;
}

/** Dark-theme island strokes and fills (tokens.css `:root`). */
export const ISLAND_COLOURS: Record<IslandTone, { stroke: string; fill: string }> = {
  basecamp: { stroke: '#9ccf74', fill: '#22301a' },
  devops: { stroke: '#ff8a4c', fill: '#3b2618' },
  cloud: { stroke: '#67b7c9', fill: '#16303a' },
  sre: { stroke: '#f07f9a', fill: '#3a1a24' },
  platform: { stroke: '#e8c46a', fill: '#2b2414' },
  linux: { stroke: '#7ea6f0', fill: '#18233a' },
  devsecops: { stroke: '#4fd1a5', fill: '#133029' },
  dbre: { stroke: '#e48ae0', fill: '#351a34' },
  ai: { stroke: '#c79a7d', fill: '#33241a' },
  openshift: { stroke: '#cdd65c', fill: '#2b2d13' },
  ml: { stroke: '#b59cf0', fill: '#241d36' },
};
/** Tier 2 = the light theme's paper; tier 3 = an island's dark fill and stroke; tier 4 = the dark theme with sand. */
export const LIGHT = { bg: '#f3ead8', text: '#2a2117', text2: '#4d4031', primary: '#b4440f' };
export const DARK = { bg: '#16130e', text: '#f3ead9', text2: '#dcd0bb', warning: '#e8c46a' };

export function cardPalette(tier: CardTier, island: IslandTone = 'devops'): CardPalette {
  if (tier === 2) return { bg: LIGHT.bg, fg: LIGHT.text, accent: LIGHT.primary, muted: LIGHT.text2, flag: LIGHT.bg, rings: false };
  if (tier === 3) {
    const c = ISLAND_COLOURS[island];
    return { bg: c.fill, fg: DARK.text, accent: c.stroke, muted: DARK.text2, flag: DARK.text, rings: false };
  }
  return { bg: DARK.bg, fg: DARK.text, accent: DARK.warning, muted: DARK.text2, flag: DARK.bg, rings: true };
}

export const SANS = 'Archivo, system-ui, sans-serif';
export const MONO = '"Red Hat Mono", ui-monospace, monospace';

export interface TextOp {
  kind: 'text';
  text: string;
  x: number;
  y: number;
  font: string;
  size: number;
  color: string;
  align: 'left' | 'right';
  /** Letter spacing in px (the kicker). */
  spacing?: number;
}
export interface EmblemOp {
  kind: 'emblem';
  cx: number;
  cy: number;
  d: number;
}
export type CardOp = TextOp | EmblemOp;

/** Width of a text in a canvas font string. */
export type Measure = (text: string, font: string, spacing?: number) => number;

const font = (weight: number, size: number, family: string, expanded = false) => `${weight} ${expanded ? 'expanded ' : ''}${size}px ${family}`;

/** Breaks a text into lines that fit `width`; past `maxLines` the last line ends with "…". */
export function wrap(text: string, width: number, f: string, measure: Measure, maxLines = Infinity): string[] {
  const words = text.split(/\s+/).filter(Boolean);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (measure(next, f) <= width || !line) line = next;
    else {
      lines.push(line);
      line = w;
    }
  }
  if (line) lines.push(line);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  let last = kept[maxLines - 1];
  while (last.length > 1 && measure(`${last}…`, f) > width) last = last.slice(0, -1).trimEnd();
  kept[maxLines - 1] = `${last}…`;
  return kept;
}

export const cardDate = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
export const cardName = (name: string | undefined) => (name ?? '').trim().slice(0, MAX_CARD_NAME);
export const BRAND_LINE = `${APP_NAME.toUpperCase()} · ${siteHost}`;

export interface CardLayout {
  spec: FormatSpec;
  palette: CardPalette;
  ops: CardOp[];
  /** The title size used (the title shrinks, never below 60 %, when the text would not fit). */
  titleSize: number;
}

export function layoutCard(data: CardData, format: CardFormat, measure: Measure): CardLayout {
  const spec = FORMATS[format];
  const palette = cardPalette(data.tier, data.island);
  const { width: W, height: H, padX, padY, emblem: em, gap } = spec;
  const emblem: EmblemOp = spec.row ? { kind: 'emblem', cx: W - padX - em / 2, cy: H / 2, d: em } : { kind: 'emblem', cx: W / 2, cy: padY + em / 2, d: em };
  const x = padX;
  const bodyW = spec.row ? W - 2 * padX - em - gap : W - 2 * padX;
  const top = spec.row ? padY : padY + em + gap;
  const bottom = H - padY;

  // Footer, from the bottom up: the fixed disclaimer, then the brand line and date.
  const footFont = font(500, spec.foot, MONO);
  const disclaimer = wrap(ACHIEVEMENT_DISCLAIMER, bodyW, footFont, measure);
  const footLh = spec.foot * 1.4;
  const foot: TextOp[] = [];
  let fy = bottom - disclaimer.length * footLh;
  disclaimer.forEach((t, i) => foot.push({ kind: 'text', text: t, x, y: fy + i * footLh, font: footFont, size: spec.foot, color: palette.muted, align: 'left' }));
  fy -= footLh + spec.foot * 0.5;
  foot.push({ kind: 'text', text: BRAND_LINE, x, y: fy, font: font(700, spec.foot, MONO), size: spec.foot, color: palette.fg, align: 'left' });
  foot.push({ kind: 'text', text: cardDate(data.date), x: x + bodyW, y: fy, font: footFont, size: spec.foot, color: palette.muted, align: 'right' });
  const limit = fy - spec.bodyGap;

  const flow = (titleSize: number, subLines: number, titleLines = Infinity) => {
    const ops: TextOp[] = [];
    let y = top;
    const add = (text: string, f: string, size: number, color: string, lh: number, spacing?: number) => {
      ops.push({ kind: 'text', text, x, y, font: f, size, color, align: 'left', spacing });
      y += size * lh;
    };
    const kickerFont = font(600, spec.kicker, MONO);
    for (const t of wrap(data.kicker.toUpperCase(), bodyW, kickerFont, (s, f) => measure(s, f, spec.kicker * 0.08), 2)) add(t, kickerFont, spec.kicker, palette.accent, 1.3, spec.kicker * 0.08);
    y += spec.bodyGap;
    const name = cardName(data.name);
    if (name) {
      add(name, font(600, spec.name, SANS), spec.name, palette.fg, 1.2);
      y += spec.bodyGap;
    }
    const titleFont = font(800, titleSize, SANS, true);
    for (const t of wrap(title, bodyW, titleFont, measure, titleLines)) add(t, titleFont, titleSize, palette.fg, 0.98);
    y += spec.bodyGap;
    const subFont = font(400, spec.sub, SANS);
    for (const t of wrap(data.sub, bodyW, subFont, measure, subLines)) add(t, subFont, spec.sub, palette.muted, 1.35);
    y += spec.gap * 0.5;
    // Stats: three columns, value over label.
    // They close up, then shrink (never below 60 %), when they would not fit the column.
    const labelFont = font(600, spec.statLabel, MONO);
    const row = (size: number) => data.stats.map((s) => Math.max(measure(s.value, font(800, size, SANS, true)), measure(s.label, labelFont)));
    let valueSize = spec.statValue;
    let statGap = spec.gap;
    const total = () => row(valueSize).reduce((a, b) => a + b, 0) + statGap * Math.max(0, data.stats.length - 1);
    while (total() > bodyW && statGap > spec.gap * 0.5) statGap = Math.round(statGap * 0.9);
    while (total() > bodyW && valueSize > spec.statValue * 0.6) valueSize = Math.round(valueSize * 0.94);
    const valueFont = font(800, valueSize, SANS, true);
    let sx = x;
    row(valueSize).forEach((w, i) => {
      const s = data.stats[i];
      ops.push({ kind: 'text', text: s.value, x: sx, y, font: valueFont, size: valueSize, color: palette.fg, align: 'left' });
      ops.push({ kind: 'text', text: s.label, x: sx, y: y + valueSize * 1.1, font: labelFont, size: spec.statLabel, color: palette.muted, align: 'left' });
      sx += w + statGap;
    });
    y += valueSize * 1.1 + spec.statLabel * 1.3;
    return { ops, end: y };
  };

  // A title word wider than the column shrinks the title first (no floor but legibility).
  const title = data.title.toUpperCase();
  let titleSize = spec.title;
  const widest = (size: number) => Math.max(0, ...title.split(/\s+/).map((w) => measure(w, font(800, size, SANS, true))));
  while (widest(titleSize) > bodyW && titleSize > spec.kicker * 1.5) titleSize = Math.round(titleSize * 0.94);
  let subLines = 3;
  let body = flow(titleSize, subLines);
  while (body.end > limit && titleSize > spec.title * 0.6 && titleSize > spec.kicker * 1.5) {
    titleSize = Math.round(titleSize * 0.94);
    body = flow(titleSize, subLines);
  }
  while (body.end > limit && subLines > 1) body = flow(titleSize, --subLines);
  // Last resort for a very long title: fewer lines, ending with "…".
  for (let lines = 3; body.end > limit && lines >= 1; lines--) body = flow(titleSize, subLines, lines);
  return { spec, palette, ops: [emblem, ...body.ops, ...foot], titleSize };
}

/** A canvas measurer (fonts must be loaded first: `document.fonts.ready`). */
export function canvasMeasure(ctx: CanvasRenderingContext2D): Measure {
  return (text, f, spacing = 0) => {
    ctx.font = f;
    return ctx.measureText(text).width + spacing * text.length;
  };
}

function drawEmblem(ctx: CanvasRenderingContext2D, op: EmblemOp, p: CardPalette, width: number) {
  const r = op.d / 2;
  const x0 = op.cx - r;
  const y0 = op.cy - r;
  const d = op.d;
  if (p.rings) {
    const cq = width / 100;
    for (const [off, alpha] of [
      [1.6, '55'],
      [3.8, '33'],
    ] as const) {
      ctx.beginPath();
      ctx.arc(op.cx, op.cy, r + (off + 0.175) * cq, 0, Math.PI * 2);
      ctx.strokeStyle = p.accent + alpha;
      ctx.lineWidth = 0.35 * cq;
      ctx.stroke();
    }
  }
  ctx.save();
  // The hill (a half-ellipse rising from the bottom) is left out of the disc by the clip,
  // so each edge is drawn once: no seam where the disc's rim meets the background.
  ctx.beginPath();
  ctx.rect(x0 - d, y0 - d, 3 * d, 3 * d);
  ctx.moveTo(x0 - 0.1 * d, y0 + 0.92 * d);
  ctx.ellipse(op.cx, y0 + 0.92 * d, 0.6 * d, 0.3 * d, 0, Math.PI, 0);
  ctx.lineTo(x0 + 1.1 * d, y0 + 1.2 * d);
  ctx.lineTo(x0 - 0.1 * d, y0 + 1.2 * d);
  ctx.closePath();
  ctx.clip('evenodd');
  ctx.fillStyle = p.accent;
  ctx.beginPath();
  ctx.arc(op.cx, op.cy, r, 0, Math.PI * 2);
  ctx.fill();
  // The flag: a pole (cut out of the disc) and a pennant.
  ctx.fillStyle = p.bg;
  ctx.fillRect(x0 + 0.46 * d, y0 + 0.2 * d, 0.06 * d, 0.5 * d);
  ctx.fillStyle = p.flag;
  ctx.beginPath();
  ctx.moveTo(x0 + 0.52 * d, y0 + 0.2 * d);
  ctx.lineTo(x0 + 0.82 * d, y0 + 0.3 * d);
  ctx.lineTo(x0 + 0.52 * d, y0 + 0.4 * d);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

/** Draws a card on `canvas`, sized to the format's pixels. */
export function paintCard(canvas: HTMLCanvasElement, data: CardData, format: CardFormat): CardLayout {
  const ctx = canvas.getContext('2d')!;
  const layout = layoutCard(data, format, canvasMeasure(ctx));
  const { spec, palette } = layout;
  canvas.width = spec.width;
  canvas.height = spec.height;
  ctx.fillStyle = palette.bg;
  ctx.fillRect(0, 0, spec.width, spec.height);
  ctx.textBaseline = 'top';
  for (const op of layout.ops) {
    if (op.kind === 'emblem') {
      drawEmblem(ctx, op, palette, spec.width);
      continue;
    }
    ctx.font = op.font;
    ctx.fillStyle = op.color;
    ctx.textAlign = op.align;
    ctx.letterSpacing = `${op.spacing ?? 0}px`;
    ctx.fillText(op.text, op.x, op.y);
  }
  ctx.letterSpacing = '0px';
  return layout;
}

/** The PNG of a painted card. */
export function cardPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The card could not be drawn.'))), 'image/png'));
}

export const cardFileName = (data: CardData, format: CardFormat) =>
  `${APP_NAME.toLowerCase()}-${data.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')}-${FORMATS[format].width}x${FORMATS[format].height}.png`;
