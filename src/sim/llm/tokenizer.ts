/**
 * The lab's tokenizer: simple rules, no vocabulary file. Its counts behave like a real model's (a little over
 * one token per English word, more for long words, numbers, code and other scripts) without matching any one of them.
 */

const PIECE = /\n+|[ \t]+(?=[ \t])|\d{1,3}| ?[\p{L}\p{M}]+| ?[^\s\p{L}\p{M}\d]+|\s/gu;

/** Longest piece of a word that stays one token, by script. */
function wordPieces(word: string): string[] {
  const lead = word.startsWith(' ') ? ' ' : '';
  const body = word.slice(lead.length);
  const cut = (parts: string[]) => parts.map((p, i) => (i ? p : lead + p));
  if (/^[A-Za-z]+$/.test(body)) {
    // "orderNumber" is two words to a tokenizer; "internationalization" is several pieces.
    const words = body.match(/[A-Z]+(?![a-z])|[A-Z]?[a-z]+|[A-Z]+/g) ?? [body];
    return cut(words.flatMap((w) => (w.length <= 8 ? [w] : (w.match(/.{1,6}/g) as string[]))));
  }
  const size = /^[\p{Script=Latin}\p{M}]+$/u.test(body) ? 3 : /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(body) ? 1 : 2;
  const chars = [...body];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(''));
  return cut(out);
}

/** The tokens of a text; joined together they give the text back. */
export function pieces(text: string): string[] {
  return (text.match(PIECE) ?? []).flatMap((p) => {
    if (/[\p{L}\p{M}]/u.test(p)) return wordPieces(p);
    const chars = [...p];
    if (/^\s|^\d/.test(p) && !/[^\s\d]/.test(p)) return [p];
    // Punctuation and symbols: runs of up to three characters; an emoji is a token of its own.
    const out: string[] = [];
    let cur = '';
    for (const c of chars) {
      if (cur.trim().length >= 3 || c.codePointAt(0)! > 0x7f) {
        if (cur) out.push(cur);
        cur = '';
      }
      cur += c;
    }
    if (cur) out.push(cur);
    return out;
  });
}

export const countTokens = (text: string): number => pieces(text).length;

/** A stable number for a token, as a vocabulary would give it. */
export function tokenId(piece: string): number {
  let h = 2166136261;
  for (let i = 0; i < piece.length; i++) h = Math.imul(h ^ piece.charCodeAt(i), 16777619);
  return 1000 + ((h >>> 0) % 31000);
}

export interface ChatMessage {
  role: string;
  content: string;
}

/** The prompt as the model sees it: the ChatML template many open models use. */
export function renderChat(messages: ChatMessage[]): string[] {
  const out: string[] = [];
  for (const m of messages) out.push('<|im_start|>', m.role, '\n', ...pieces(m.content), '<|im_end|>', '\n');
  out.push('<|im_start|>', 'assistant', '\n');
  return out;
}
