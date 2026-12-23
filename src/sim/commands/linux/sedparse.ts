/** Parsing of GNU sed scripts: addresses, commands, blocks, labels, and their arguments. */
import { posixToJs } from './grep';

export type Addr =
  | { kind: 'line'; n: number }
  | { kind: 'last' }
  | { kind: 're'; re: RegExp }
  /** first~step */
  | { kind: 'step'; first: number; step: number }
  /** addr1,+N (as the second address) */
  | { kind: 'plus'; n: number }
  /** addr1,~N (as the second address): up to the next multiple of N */
  | { kind: 'mult'; n: number };

export interface SedCmd {
  a1?: Addr;
  a2?: Addr;
  /** `0,/re/`: the range may end on the first line. */
  zero?: boolean;
  negate: boolean;
  op: string;
  // s
  re?: RegExp;
  repl?: string;
  global?: boolean;
  nth?: number;
  print?: boolean;
  /** text for a/i/c, file for r/w (and the s///w flag), label for b/t/T, exit code for q/Q */
  arg?: string;
  /** y: source and destination characters */
  from?: string;
  to?: string;
  /** For `{`: index of the matching `}`. For b/t/T: index of the label (or -1 = end of script). */
  jump?: number;
  // range state
  active?: boolean;
  endAt?: number;
}

export class SedError extends Error {
  constructor(
    message: string,
    public char: number,
  ) {
    super(message);
  }
}

const SUPPORTED = 'sed commands in opsipelago: s y d D p P n N q Q a i c r w = h H g G x b t T : { } !';

export function parseScript(script: string, extended: boolean): SedCmd[] {
  const cmds: SedCmd[] = [];
  const labels = new Map<string, number>();
  const blocks: number[] = [];
  let i = 0;
  const fail = (msg: string): never => {
    throw new SedError(msg, i);
  };
  const peek = () => script[i];
  const skipSpaces = () => {
    while (i < script.length && (script[i] === ' ' || script[i] === '\t')) i++;
  };
  const skipSeparators = () => {
    while (i < script.length && /[\s;]/.test(script[i])) i++;
  };
  /** Up to an unescaped delimiter; `\delim` becomes `delim` (for regexes, `\n` stays an escape). */
  const readDelimited = (delim: string, what: string): string => {
    let out = '';
    while (i < script.length && script[i] !== delim) {
      if (script[i] === '\\' && i + 1 < script.length) {
        out += script[i + 1] === delim ? delim : script[i] + script[i + 1];
        i += 2;
      } else if (script[i] === '\n' && what !== 'regex') fail(`unterminated \`${what}' command`);
      else out += script[i++];
    }
    if (script[i] !== delim) fail(what === 'regex' ? 'unterminated address regex' : `unterminated \`${what}' command`);
    i++;
    return out;
  };
  let lastRe: RegExp | undefined;
  const toRe = (src: string, flags = ''): RegExp => {
    // An empty regex means the last regex used (`s//new/` after an address).
    if (src === '') {
      if (!lastRe) return fail('no previous regular expression');
      return new RegExp(lastRe.source, flags || lastRe.flags);
    }
    try {
      lastRe = new RegExp(posixToJs(src, extended).replace(/\\n/g, '\n'), flags);
      return lastRe;
    } catch {
      return fail(`Invalid preceding regular expression`);
    }
  };
  const readNum = (): number => {
    let n = '';
    while (/\d/.test(peek() ?? '')) n += script[i++];
    return Number(n);
  };
  const readRegexAddr = (): Addr => {
    let delim = '/';
    if (peek() === '\\') {
      i++;
      delim = script[i++];
    } else i++;
    const src = readDelimited(delim, 'regex');
    let flags = '';
    while (peek() === 'I' || peek() === 'M') flags += script[i++] === 'I' ? 'i' : 'm';
    return { kind: 're', re: toRe(src, flags) };
  };
  const readAddr = (second: boolean): Addr | undefined => {
    if (/\d/.test(peek() ?? '')) {
      const n = readNum();
      if (peek() === '~' && !second) {
        i++;
        return { kind: 'step', first: n, step: readNum() };
      }
      return { kind: 'line', n };
    }
    if (peek() === '$') {
      i++;
      return { kind: 'last' };
    }
    if (peek() === '/' || peek() === '\\') return readRegexAddr();
    if (second && (peek() === '+' || peek() === '~')) {
      const kind = script[i++] === '+' ? 'plus' : 'mult';
      return { kind, n: readNum() };
    }
    return undefined;
  };
  /** Text argument of a/i/c: GNU one-liner (`a text`) or the classic `a\` + newline form. */
  const readText = (): string => {
    skipSpaces();
    // `a\` + newline + text, or GNU's `a\  text` (which keeps the leading spaces).
    if (peek() === '\\') {
      i++;
      if (peek() === '\n') i++;
    }
    let out = '';
    while (i < script.length && script[i] !== '\n') {
      if (script[i] === '\\' && i + 1 < script.length) {
        const n = script[i + 1];
        out += n === '\n' || n === 'n' ? '\n' : n === 't' ? '\t' : n;
        i += 2;
      } else out += script[i++];
    }
    return out;
  };
  /** A filename or label: the rest of the line (labels also stop at `;`). */
  const readWord = (label: boolean): string => {
    skipSpaces();
    let out = '';
    while (i < script.length && script[i] !== '\n' && !(label && (script[i] === ';' || script[i] === '}'))) out += script[i++];
    return label ? out.trim() : out;
  };

  skipSeparators();
  while (i < script.length) {
    const cmd: SedCmd = { negate: false, op: '' };
    cmd.a1 = readAddr(false);
    if (cmd.a1 && peek() === ',') {
      i++;
      skipSpaces();
      cmd.a2 = readAddr(true);
      if (!cmd.a2) fail("unexpected `,'");
      if (cmd.a1.kind === 'line' && cmd.a1.n === 0) {
        if (cmd.a2?.kind !== 're') fail('invalid usage of line address 0');
        cmd.zero = true;
      }
    } else if (cmd.a1?.kind === 'line' && cmd.a1.n === 0) fail('invalid usage of line address 0');
    skipSpaces();
    while (peek() === '!') {
      cmd.negate = true;
      i++;
      skipSpaces();
    }
    const op = script[i++];
    if (op === undefined) fail('missing command');
    cmd.op = op;
    switch (op) {
      case 's': {
        const delim = script[i++];
        if (!delim || delim === '\\' || delim === '\n') fail("unterminated `s' command");
        const pattern = readDelimited(delim, 's');
        const repl = readDelimited(delim, 's');
        let flags = '';
        while (i < script.length && /[gipImMe0-9]/.test(script[i])) flags += script[i++];
        if (flags.includes('e')) fail("opsipelago: the `e' flag of s (run a command) is not simulated");
        cmd.global = flags.includes('g');
        cmd.print = flags.includes('p');
        const nth = /\d+/.exec(flags);
        if (nth) cmd.nth = Number(nth[0]);
        if (nth && Number(nth[0]) === 0) fail("number option to `s' command may not be zero");
        cmd.re = toRe(pattern, 'g' + (/[iI]/.test(flags) ? 'i' : '') + (/[mM]/.test(flags) ? 'm' : ''));
        cmd.repl = repl;
        skipSpaces();
        if (peek() === 'w') {
          i++;
          cmd.arg = readWord(false);
          if (!cmd.arg) fail('missing filename in r/R/w/W commands');
        }
        break;
      }
      case 'y': {
        const delim = script[i++];
        if (!delim || delim === '\\' || delim === '\n') fail("unterminated `y' command");
        const unesc = (s: string) => s.replace(/\\n/g, '\n').replace(/\\\\/g, '\\');
        cmd.from = unesc(readDelimited(delim, 'y'));
        cmd.to = unesc(readDelimited(delim, 'y'));
        if ([...cmd.from].length !== [...cmd.to].length) fail("strings for `y' command are different lengths");
        break;
      }
      case 'a':
      case 'i':
      case 'c':
        cmd.arg = readText();
        if (!cmd.arg && script[i - 1] !== '\\') fail('expected \\ after `a\', `c\' or `i\'');
        break;
      case 'r':
      case 'R':
      case 'w':
      case 'W':
        cmd.arg = readWord(false);
        if (!cmd.arg) fail('missing filename in r/R/w/W commands');
        if (op === 'R' || op === 'W') fail(`opsipelago: sed \`${op}' is not simulated (use ${op.toLowerCase()})`);
        break;
      case 'q':
      case 'Q':
        skipSpaces();
        cmd.arg = /\d/.test(peek() ?? '') ? String(readNum()) : '';
        if (cmd.a2) fail('command only uses one address');
        break;
      case 'b':
      case 't':
      case 'T':
        cmd.arg = readWord(true);
        break;
      case ':': {
        if (cmd.a1) fail(': doesn\'t want any addresses');
        const name = readWord(true);
        if (!name) fail('":" lacks a label');
        labels.set(name, cmds.length);
        break;
      }
      case '{':
        blocks.push(cmds.length);
        break;
      case '}':
        if (cmd.a1) fail('unexpected `}\'');
        if (!blocks.length) fail('unexpected `}\'');
        cmds[blocks.pop()!].jump = cmds.length;
        break;
      case '=':
      case 'd':
      case 'D':
      case 'p':
      case 'P':
      case 'n':
      case 'N':
      case 'h':
      case 'H':
      case 'g':
      case 'G':
      case 'x':
      case 'z':
        break;
      case 'l':
      case 'e':
      case 'F':
      case 'v':
        fail(`opsipelago: sed \`${op}' is not simulated (${SUPPORTED})`);
        break;
      default:
        fail(`unknown command: \`${op}'`);
    }
    cmds.push(cmd);
    skipSpaces();
    if (i < script.length && !/[;\n}#]/.test(script[i]) && !['a', 'i', 'c', 'r', 'w', 'b', 't', 'T', ':', '{'].includes(op)) {
      if (script[i] !== '}') fail(`extra characters after command`);
    }
    if (peek() === '#') while (i < script.length && script[i] !== '\n') i++;
    skipSeparators();
  }
  if (blocks.length) throw new SedError("unmatched `{'", script.length);
  for (const c of cmds) {
    if (c.op === 'b' || c.op === 't' || c.op === 'T') {
      if (!c.arg) c.jump = -1;
      else if (labels.has(c.arg)) c.jump = labels.get(c.arg)!;
      else throw new SedError(`can't find label for jump to \`${c.arg}'`, script.length);
    }
  }
  return cmds;
}
