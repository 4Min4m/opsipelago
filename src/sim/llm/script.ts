/**
 * A model folder: `config.json`, optionally `generation_config.json`, and `replies.yaml`, the scripted replies that
 * stand in for the weights. No neural network runs: the script says what the model could answer and how likely each
 * answer is; temperature, top_p and the seed then choose among them the way they do for a real model.
 */
import { parse as parseYaml } from 'yaml';

export interface Candidate {
  text: string;
  /** Probability at temperature 1 (they need not add up to 1). */
  p?: number;
  /** The same answer as fields, for JSON output. */
  data?: Record<string, unknown>;
  /** Tools the model asks for instead of answering. `unoffered`: also one the request does not list (models do that). */
  calls?: { name: string; arguments: Record<string, unknown>; unoffered?: boolean }[];
}

export interface Entry {
  /** Words of the last user message, all needed; `a|b` = either. Case doesn't matter. */
  ask: string[];
  /** Words of the tool results the model has just been given. Entries without it answer a user, never a tool. */
  after?: string[];
  /** Words that must be anywhere in the prompt (a document the answer comes from). */
  needs?: string[];
  say: Candidate[];
}

export interface Script {
  replies: Entry[];
}

export const NOT_SCRIPTED = "opsipelago: scripted replies. This question is not in the lab model's script, so there is no answer to show.";
/** `system_fingerprint` of every answer: a real field of the API, used here to say what answered. */
export const FINGERPRINT = 'opsipelago-scripted-replies';

const cache = new Map<string, Script | string>();

export function parseScript(text: string): Script | string {
  const hit = cache.get(text);
  if (hit !== undefined) return hit;
  let out: Script | string;
  try {
    const doc = parseYaml(text) as { replies?: unknown } | null;
    const list = doc?.replies;
    if (!Array.isArray(list)) out = "replies.yaml needs a list 'replies'";
    else {
      const bad = list.findIndex((e: Partial<Entry>) => !Array.isArray(e?.ask) || !Array.isArray(e?.say) || !e.say.length || e.say.some((c) => typeof c?.text !== 'string' && !Array.isArray(c?.calls)));
      out = bad >= 0 ? `replies.yaml: reply ${bad + 1} needs 'ask' (words) and 'say' (a list with 'text' or 'calls')` : { replies: (list as Entry[]).map((e) => ({ ...e, say: e.say.map((c) => ({ ...c, text: c.text ?? '' })) })) };
    }
  } catch (e) {
    out = `replies.yaml: ${(e as Error).message.split('\n')[0]}`;
  }
  if (cache.size > 20) cache.clear();
  cache.set(text, out);
  return out;
}

const has = (text: string, words: string[]) => words.every((w) => String(w).toLowerCase().split('|').some((x) => text.includes(x.trim())));

/** The first entry that fits the question, the rest of the prompt and the tool results, when those came last. */
export function findEntry(script: Script, question: string, prompt: string, results: string | null = null): Entry | undefined {
  const q = question.toLowerCase();
  const all = prompt.toLowerCase();
  const r = results?.toLowerCase();
  return script.replies.find((e) => (r === undefined ? !e.after : !!e.after && has(r, e.after)) && has(q, e.ask) && has(all, e.needs ?? []));
}

/** A number in [0, 1) from a seed (mulberry32). */
export function random(seed: number): number {
  let t = (seed + 0x6d2b79f5) | 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

/** Probabilities after temperature (p^(1/T), normalized) and top_p (the smallest set of likely answers that reaches it). */
export function weights(cands: Candidate[], temperature: number, topP = 1): number[] {
  const p = cands.map((c) => c.p ?? 1);
  if (temperature === 0) {
    const best = p.indexOf(Math.max(...p));
    return p.map((_, i) => (i === best ? 1 : 0));
  }
  // vLLM raises temperatures between 0 and 0.01 to 0.01. Dividing by the largest keeps the powers finite.
  const t = Math.max(temperature, 0.01);
  const max = Math.max(...p);
  const w = p.map((x) => (x / max) ** (1 / t));
  const sum = w.reduce((a, b) => a + b, 0);
  const norm = w.map((x) => x / sum);
  if (topP >= 1) return norm;
  const order = norm.map((_, i) => i).sort((a, b) => norm[b] - norm[a]);
  const keep = new Set<number>();
  let acc = 0;
  for (const i of order) {
    keep.add(i);
    acc += norm[i];
    if (acc >= topP) break;
  }
  return norm.map((x, i) => (keep.has(i) ? x / acc : 0));
}

export function sample(cands: Candidate[], temperature: number, topP: number, seed: number): Candidate {
  const w = weights(cands, temperature, topP);
  let r = random(seed);
  for (let i = 0; i < w.length; i++) {
    r -= w[i];
    if (r < 0) return cands[i];
  }
  return cands[w.lastIndexOf(Math.max(...w))];
}
