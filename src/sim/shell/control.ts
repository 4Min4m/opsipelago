import type { CompoundCommand, CondExpr, Script } from './ast';
import { evalCond } from './cond';
import { evalArithParts, expandArithText, expandPattern, expandString, expandWord, ExpandContext } from './expand';
import { segmentToRegExp } from './glob';
import { xtraceWord, type Shell } from './shell';
import { LoopSignal } from './signals';

/** Run `body` while `next()` says so, honouring `break` and `continue`. */
function loop(sh: Shell, next: () => boolean, body: Script): number {
  let code = 0;
  sh.depth.loop++;
  try {
    while (next()) {
      sh.tick();
      try {
        sh.runScript(body);
        code = sh.state.lastExit;
      } catch (e) {
        if (!(e instanceof LoopSignal)) throw e;
        if (e.levels > 1) {
          e.levels--;
          throw e;
        }
        code = 0;
        if (e.kind === 'break') break;
      }
    }
  } finally {
    sh.depth.loop--;
  }
  sh.state.lastExit = code;
  return code;
}

/** Execute `if`, loops, `case`, groups, `[[ ]]` and `(( ))`. Returns the exit status. */
export function runCompound(sh: Shell, cmd: Exclude<CompoundCommand, { kind: 'function' }>): number {
  const state = sh.state;
  switch (cmd.kind) {
    case 'if': {
      for (const clause of cmd.clauses) {
        if (sh.runCondition(clause.cond) === 0) {
          sh.runScript(clause.body);
          return state.lastExit;
        }
      }
      if (cmd.else) {
        sh.runScript(cmd.else);
        return state.lastExit;
      }
      return (state.lastExit = 0);
    }
    case 'for': {
      const ectx = sh.expandCtx();
      const values = cmd.words ? cmd.words.flatMap((w) => expandWord(w, ectx)) : [...(ectx.args ?? [])];
      let i = 0;
      return loop(
        sh,
        () => {
          if (i >= values.length) return false;
          state.vars[cmd.name] = values[i++];
          return true;
        },
        cmd.body,
      );
    }
    case 'cfor': {
      evalArithParts(cmd.init, sh.expandCtx());
      let first = true;
      const hasCond = cmd.cond.some((p) => p.sub || p.arith || p.text.trim());
      return loop(
        sh,
        () => {
          if (!first) evalArithParts(cmd.step, sh.expandCtx());
          first = false;
          return !hasCond || evalArithParts(cmd.cond, sh.expandCtx()) !== 0;
        },
        cmd.body,
      );
    }
    case 'while':
      return loop(sh, () => (sh.runCondition(cmd.cond) === 0) !== cmd.until, cmd.body);
    case 'case': {
      const ectx = sh.expandCtx();
      const word = expandString(cmd.word, ectx);
      for (const clause of cmd.clauses) {
        if (!clause.patterns.some((p) => segmentToRegExp(expandPattern(p, ectx)).test(word))) continue;
        if (!clause.body.items.length) break;
        sh.runScript(clause.body);
        return state.lastExit;
      }
      return (state.lastExit = 0);
    }
    case 'group':
      if (cmd.subshell) return sh.subshell(() => sh.runScript(cmd.body));
      sh.runScript(cmd.body);
      return state.lastExit;
    case 'cond': {
      const vfs = sh.vfs();
      const ectx = sh.expandCtx(vfs);
      if (sh.opts.xtrace) sh.emit('stderr', `${sh.ps4()}[[ ${traceCond(cmd.expr, ectx)} ]]\n`, true);
      return evalCond(cmd.expr, { ectx, vfs, cwd: state.cwd }) ? 0 : 1;
    }
    case 'arith': {
      const ectx = sh.expandCtx();
      if (sh.opts.xtrace) sh.emit('stderr', `${sh.ps4()}(( ${expandArithText(cmd.expr, ectx).trim()} ))\n`, true);
      return evalArithParts(cmd.expr, ectx) !== 0 ? 0 : 1;
    }
  }
}

/** A `[[ ]]` test as `set -x` prints it: words expanded, operators kept. */
function traceCond(e: CondExpr, ectx: ExpandContext): string {
  const w = (word: Parameters<typeof expandString>[0]) => xtraceWord(expandString(word, ectx));
  switch (e.op) {
    case 'not':
      return `! ${traceCond(e.a, ectx)}`;
    case 'and':
    case 'or':
      return `${traceCond(e.a, ectx)} ${e.op === 'and' ? '&&' : '||'} ${traceCond(e.b, ectx)}`;
    case 'unary':
      return `${e.test} ${w(e.word)}`;
    case 'binary': {
      if (!['==', '=', '!=', '=~'].includes(e.test)) return `${w(e.left)} ${e.test} ${w(e.right)}`;
      // A pattern prints bare; its quoted characters get a backslash (`a\ b*`).
      const p = expandPattern(e.right, ectx);
      const right = [...p.text].map((ch, i) => (!p.active[i] && /[\s*?[\]'"\\]/.test(ch) ? `\\${ch}` : ch)).join('');
      return `${w(e.left)} ${e.test} ${right || "''"}`;
    }
    case 'word':
      return w(e.word);
  }
}
