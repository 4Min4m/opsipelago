/**
 * The lab's embedding model: a small classical method, no neural network. A model folder holds `words.yaml`, lists of
 * words that mean about the same (written for the lab). Every word gets a direction of its own from its letters, and
 * the words of one list also share a direction; a text's vector is the sum over its words, scaled to length 1. So
 * two texts are close when they use the same words or words of the same lists. The numbers are really computed;
 * what the lists don't say, the model does not know.
 */
import { parse as parseYaml } from 'yaml';
import { random } from './script';

export interface EmbedModel {
  dims: number;
  /** Stem → the lists it is on. */
  words: Map<string, number[]>;
  /** Phrases of more than one word, as stems. */
  phrases: { stems: string[]; list: number }[];
}

/** Words that say nothing about the subject. */
const STOP = new Set('a an and are as at be been but by can could did do does for from had has have he her his how i if in into is it its just me my no not of on or our she should so than that the their them then there they this to us was we were what when where which who why will with would you your'.split(' '));
/** How much more a shared list counts than the word itself. */
const SHARED = 2;

/** "Returned", "returns" → "return": the endings of English, cut off by rule. */
export function stem(word: string): string {
  const w = word.toLowerCase();
  if (w.length <= 3) return w;
  let s = w.replace(/ies$/, 'y').replace(/(ss|us|is)$/, '$1_').replace(/s$/, '').replace(/_$/, '');
  s = s.replace(/(ing|ed)$/, (m) => (s.length - m.length >= 3 ? '' : m));
  if (/([bdfgmnprt])\1$/.test(s)) s = s.slice(0, -1);
  return s.length > 3 ? s.replace(/e$/, '') : s;
}

const stems = (text: string) => (text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);

const cache = new Map<string, EmbedModel | string>();

export function parseWords(text: string, dims: number): EmbedModel | string {
  const key = `${dims}\n${text}`;
  const hit = cache.get(key);
  if (hit !== undefined) return hit;
  let out: EmbedModel | string;
  try {
    const lists = (parseYaml(text) as { same?: unknown } | null)?.same;
    if (!Array.isArray(lists) || !lists.every((l) => Array.isArray(l) && l.length)) out = "words.yaml needs a list 'same' of word lists";
    else {
      const m: EmbedModel = { dims, words: new Map(), phrases: [] };
      (lists as unknown[][]).forEach((l, list) => {
        for (const w of l) {
          const s = stems(String(w));
          if (s.length === 1) m.words.set(s[0], [...(m.words.get(s[0]) ?? []), list]);
          else if (s.length) m.phrases.push({ stems: s, list });
        }
      });
      out = m;
    }
  } catch (e) {
    out = `words.yaml: ${(e as Error).message.split('\n')[0]}`;
  }
  if (cache.size > 20) cache.clear();
  cache.set(key, out);
  return out;
}

const directions = new Map<string, Float64Array>();

/** A fixed pseudo-random direction for a name: +1 or -1 in every dimension. */
function direction(name: string, dims: number): Float64Array {
  const key = `${dims}/${name}`;
  let d = directions.get(key);
  if (!d) {
    let h = 2166136261;
    for (const c of name) h = Math.imul(h ^ c.codePointAt(0)!, 16777619);
    d = Float64Array.from({ length: dims }, (_, i) => (random(h + i * 2654435) < 0.5 ? -1 : 1));
    if (directions.size > 5000) directions.clear();
    directions.set(key, d);
  }
  return d;
}

export function embed(m: EmbedModel, text: string): number[] {
  const all = stems(text);
  const v = new Float64Array(m.dims);
  const add = (name: string, by: number) => direction(name, m.dims).forEach((x, i) => (v[i] += by * x));
  for (const s of all) {
    const lists = m.words.get(s) ?? [];
    if (!lists.length && STOP.has(s)) continue;
    add(`word ${s}`, 1);
    for (const l of lists) add(`list ${l}`, SHARED);
  }
  for (const p of m.phrases) if (all.some((_, i) => p.stems.every((s, k) => all[i + k] === s))) add(`list ${p.list}`, SHARED);
  // A text without a single word still gets a vector.
  if (v.every((x) => x === 0)) add('nothing', 1);
  const norm = Math.sqrt(v.reduce((n, x) => n + x * x, 0));
  return Array.from(v, (x) => Math.round((x / norm) * 1e8) / 1e8);
}
