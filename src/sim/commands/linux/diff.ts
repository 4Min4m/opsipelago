/** diff: normal and unified (-u) output, -q, -r for directories; exit 0 same, 1 different, 2 trouble. */
import type { CommandContext, CommandDef } from '../../shell/types';
import { joinPath } from '../../vfs/path';
import { errText, splitLines } from './util';

type Op = { kind: '=' | '-' | '+'; a: number; b: number; text: string };

/** Line edit script by longest common subsequence. */
export function diffLines(a: string[], b: string[]): Op[] {
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const ops: Op[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) ops.push({ kind: '=', a: i++, b: j++, text: a[i - 1] });
    // Deletions come before additions, as in GNU diff.
    else if (i < n && (j >= m || lcs[i + 1][j] >= lcs[i][j + 1])) ops.push({ kind: '-', a: i++, b: j, text: a[i - 1] });
    else ops.push({ kind: '+', a: i, b: j++, text: b[j - 1] });
  }
  return ops;
}

const range = (start: number, count: number) => (count === 1 ? `${start}` : `${start},${start + count - 1}`);

function normal(ops: Op[]): string {
  let out = '';
  for (let k = 0; k < ops.length; ) {
    if (ops[k].kind === '=') {
      k++;
      continue;
    }
    const dels: Op[] = [];
    const adds: Op[] = [];
    const first = ops[k];
    while (k < ops.length && ops[k].kind !== '=') (ops[k].kind === '-' ? dels : adds).push(ops[k++]);
    if (dels.length && adds.length) out += `${range(dels[0].a + 1, dels.length)}c${range(adds[0].b + 1, adds.length)}\n` + dels.map((d) => `< ${d.text}\n`).join('') + '---\n' + adds.map((d) => `> ${d.text}\n`).join('');
    else if (dels.length) out += `${range(dels[0].a + 1, dels.length)}d${first.b}\n` + dels.map((d) => `< ${d.text}\n`).join('');
    else out += `${first.a}a${range(adds[0].b + 1, adds.length)}\n` + adds.map((d) => `> ${d.text}\n`).join('');
  }
  return out;
}

export function unified(ops: Op[], context: number): string {
  let out = '';
  const changed = ops.map((o) => o.kind !== '=');
  for (let k = 0; k < ops.length; ) {
    if (!changed[k]) {
      k++;
      continue;
    }
    const start = Math.max(0, k - context);
    let end = k;
    // Extend the hunk while changes are within 2*context lines of each other.
    for (let p = k; p < ops.length; p++) {
      if (changed[p]) end = p;
      else if (p - end > context * 2) break;
    }
    const stop = Math.min(ops.length, end + context + 1);
    const hunk = ops.slice(start, stop);
    const aLines = hunk.filter((o) => o.kind !== '+');
    const bLines = hunk.filter((o) => o.kind !== '-');
    const aStart = aLines.length ? aLines[0].a + 1 : hunk[0].a;
    const bStart = bLines.length ? bLines[0].b + 1 : hunk[0].b;
    const r = (s: number, c: number) => (c === 1 ? `${s}` : `${c === 0 ? s : s},${c}`);
    out += `@@ -${r(aStart, aLines.length)} +${r(bStart, bLines.length)} @@\n`;
    out += hunk.map((o) => `${o.kind === '=' ? ' ' : o.kind}${o.text}\n`).join('');
    k = stop;
  }
  return out;
}

const stamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, '.000000000 +0000');

interface Opts {
  unified: boolean;
  context: number;
  brief: boolean;
  recursive: boolean;
  same: boolean;
}

function compareFiles(ctx: CommandContext, a: string, b: string, aAbs: string, bAbs: string, o: Opts): number {
  const ta = ctx.vfs.readFile(aAbs);
  const tb = ctx.vfs.readFile(bAbs);
  if (ta === tb) {
    if (o.same) ctx.out(`Files ${a} and ${b} are identical\n`);
    return 0;
  }
  if (o.brief) {
    ctx.out(`Files ${a} and ${b} differ\n`);
    return 1;
  }
  const ops = diffLines(splitLines(ta), splitLines(tb));
  let body = o.unified ? unified(ops, o.context) : normal(ops);
  // A missing newline at the end is reported like diff does.
  if ((ta && !ta.endsWith('\n')) || (tb && !tb.endsWith('\n'))) body += '\\ No newline at end of file\n';
  if (o.unified) ctx.out(`--- ${a}\t${stamp(ctx.vfs.lookup(aAbs).mtime)}\n+++ ${b}\t${stamp(ctx.vfs.lookup(bAbs).mtime)}\n`);
  ctx.out(body);
  return 1;
}

function compareDirs(ctx: CommandContext, a: string, b: string, aAbs: string, bAbs: string, o: Opts): number {
  const la = ctx.vfs.readdir(aAbs);
  const lb = ctx.vfs.readdir(bAbs);
  let code = 0;
  for (const name of [...new Set([...la, ...lb])].sort()) {
    if (!la.includes(name)) {
      ctx.out(`Only in ${b}: ${name}\n`);
      code = 1;
      continue;
    }
    if (!lb.includes(name)) {
      ctx.out(`Only in ${a}: ${name}\n`);
      code = 1;
      continue;
    }
    const pa = joinPath(aAbs, name);
    const pb = joinPath(bAbs, name);
    const da = ctx.vfs.isDir(pa);
    const db = ctx.vfs.isDir(pb);
    const na = `${a.replace(/\/$/, '')}/${name}`;
    const nb = `${b.replace(/\/$/, '')}/${name}`;
    if (da && db) {
      if (o.recursive) code = Math.max(code, compareDirs(ctx, na, nb, pa, pb, o));
      else ctx.out(`Common subdirectories: ${na} and ${nb}\n`);
    } else if (da !== db) {
      ctx.out(`File ${da ? na : nb} is a directory while file ${da ? nb : na} is a regular file\n`);
      code = 1;
    } else {
      const before = ctx.vfs.readFile(pa) !== ctx.vfs.readFile(pb);
      if (before && !o.brief) ctx.out(`diff ${o.unified ? `-u${o.recursive ? 'r' : ''} ` : o.recursive ? '-r ' : ''}${na} ${nb}\n`);
      code = Math.max(code, compareFiles(ctx, na, nb, pa, pb, o));
    }
  }
  return code;
}

export const diff: CommandDef = {
  name: 'diff',
  summary: 'compare files line by line (-u unified, -q brief, -r directories)',
  run(ctx) {
    const o: Opts = { unified: false, context: 3, brief: false, recursive: false, same: false };
    const files: string[] = [];
    for (let i = 0; i < ctx.args.length; i++) {
      const a = ctx.args[i];
      if (a === '--unified' || a === '-u') o.unified = true;
      else if (/^-U\d*$/.test(a)) {
        o.unified = true;
        o.context = Number(a.slice(2) || ctx.args[++i]);
      } else if (a === '--brief') o.brief = true;
      else if (a === '--recursive') o.recursive = true;
      else if (a === '--report-identical-files') o.same = true;
      else if (/^-[uqrsN]+$/.test(a)) {
        if (a.includes('u')) o.unified = true;
        if (a.includes('q')) o.brief = true;
        if (a.includes('r')) o.recursive = true;
        if (a.includes('s')) o.same = true;
      } else if (a.startsWith('-') && a !== '-') {
        ctx.err(`opsipelago: diff option ${a} is not simulated (supported: -u, -U N, -q, -r, -s)\n`);
        return 2;
      } else files.push(a);
    }
    if (files.length !== 2) {
      ctx.err(files.length < 2 ? `diff: missing operand after '${files[0] ?? 'diff'}'\ndiff: Try 'diff --help' for more information.\n` : `diff: extra operand '${files[2]}'\ndiff: Try 'diff --help' for more information.\n`);
      return 2;
    }
    const [a, b] = files;
    const aAbs = ctx.resolve(a);
    const bAbs = ctx.resolve(b);
    for (const [f, abs] of [[a, aAbs], [b, bAbs]] as const) {
      if (!ctx.vfs.exists(abs)) {
        ctx.err(`diff: ${f}: No such file or directory\n`);
        return 2;
      }
    }
    try {
      const da = ctx.vfs.isDir(aAbs);
      const db = ctx.vfs.isDir(bAbs);
      if (da && db) return compareDirs(ctx, a, b, aAbs, bAbs, o);
      if (da) return compareFiles(ctx, joinPath(a, b.split('/').pop()!), b, joinPath(aAbs, b.split('/').pop()!), bAbs, o);
      if (db) return compareFiles(ctx, a, joinPath(b, a.split('/').pop()!), aAbs, joinPath(bAbs, a.split('/').pop()!), o);
      return compareFiles(ctx, a, b, aAbs, bAbs, o);
    } catch (e) {
      ctx.err(`diff: ${errText(e)}\n`);
      return 2;
    }
  },
};
