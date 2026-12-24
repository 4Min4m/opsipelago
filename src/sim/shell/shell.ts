import type { ShellArray, SimState } from '../state';
import { resolvePath } from '../vfs/path';
import { isVfsError } from '../vfs/types';
import { spaceGuard } from '../disk';
import { Vfs } from '../vfs/vfs';
import { wordText } from './ast';
import type { Assignment, Command, ListItem, Pipeline, Redirect, Script, SimpleCommand, Word } from './ast';
import { arrayOf, cloneArrays, ELEMENT_RE, ensureArray, nextIndex, resolveIndex } from './arrays';
import { ArithError, evalArith } from './arith';
import { complete, Completion } from './complete';
import { Builtin, BUILTINS, runExecutable } from './builtins';
import { expandAliases } from './aliases';
import { notSimulated, REAL_PROGRAMS, typoOf } from './similar';
import { runCompound } from './control';
import { ExpandContext, ExpansionError, expandString, expandWord } from './expand';
import type { GlobFs } from './glob';
import { homeOf, identityOf } from './identity';
import { asAssignment, needsMoreInput, parse, ParseError } from './parser';
import { storageHooks } from '../storagehook';
import { isPackLoaded, packOfCommand, runTicks } from '../registry';
import { ExitSignal, LoopLimit, LoopSignal, MAX_ITERATIONS, ReturnSignal } from './signals';
import type { CommandContext, CommandDef, EditRequest, OutputChunk, RunResult, ShellApi, Stream } from './types';

/** A background job (`cmd &`). */
export interface Job {
  id: number;
  pid: number;
  /** The command as `jobs` shows it. */
  text: string;
  code: number;
  /** Simulated time at which it finished. */
  finishAt: number;
}

/** A command list as text, roughly as typed (for `jobs`). */
export function listText(script: Script): string {
  const cmdText = (c: Command): string => {
    if (c.kind === 'simple') return [...c.assignments.map((a) => `${a.name}=${wordText(a.value)}`), ...c.words.map(wordText), ...c.redirects.map((r) => `${r.op === '<<' ? '<<' : (r.fd === 1 && r.op[0] === '>') || (r.fd === 0 && r.op === '<') ? '' : r.fd}${r.op} ${wordText(r.target)}`)].join(' ');
    if (c.kind === 'group') return c.subshell ? `( ${listText(c.body)} )` : `{ ${listText(c.body)}; }`;
    return c.kind;
  };
  return script.items.map((it, k) => (k ? ` ${it.op} ` : '') + (it.pipeline.negate ? '! ' : '') + it.pipeline.commands.map(cmdText).join(' | ')).join('');
}

/** One line of `jobs` / the "Done" notice: `[1]+  Running                 sleep 10 &`. */
export function jobLine(j: Job, all: Job[], now: number, withPid = false): string {
  const sorted = [...all].sort((a, b) => b.id - a.id);
  const mark = sorted[0] === j ? '+' : sorted[1] === j ? '-' : ' ';
  const running = j.finishAt > now;
  const status = running ? 'Running' : j.code === 0 ? 'Done' : `Exit ${j.code}`;
  return `[${j.id}]${mark}  ${withPid ? `${j.pid} ` : ''}${status.padEnd(24)}${j.text}${running ? ' &' : ''}`;
}

const DECLARATIONS = new Set(['declare', 'local', 'typeset', 'readonly', 'export']);

/** `[key]=value` inside an array literal: the key and value words, or null. */
function keyedElement(w: Word): { key: Word; value: Word } | null {
  const first = w.parts[0];
  if (!first || first.quote !== 'none' || first.sub || first.arith || !first.text.startsWith('[')) return null;
  const key: Word['parts'] = [];
  for (let i = 0; i < w.parts.length; i++) {
    const part = i === 0 ? { ...first, text: first.text.slice(1) } : w.parts[i];
    const close = part.quote === 'none' && !part.sub && !part.arith ? part.text.indexOf(']=') : -1;
    if (close < 0) {
      key.push(part);
      continue;
    }
    if (close > 0) key.push({ text: part.text.slice(0, close), quote: 'none' });
    const rest = part.text.slice(close + 2);
    return { key: { parts: key }, value: { parts: [...(rest ? [{ text: rest, quote: 'none' as const }] : []), ...w.parts.slice(i + 1)] } };
  }
  return null;
}

/** Where a file descriptor's bytes end up. */
type Sink =
  | { kind: 'terminal'; stream: Stream }
  | { kind: 'pipe' }
  | { kind: 'null' }
  | { kind: 'file'; path: string };

/** Real commands we deliberately don't simulate (yet): say so instead of "not found". */
/** Where a command's output goes and where its input comes from, for everything run inside it. */
export interface Frame {
  out?: (text: string) => void;
  err?: (text: string, note: boolean) => void;
  /** Unread standard input: `read` consumes it line by line. */
  stdin?: { text: string };
}

/** Positional parameters and local variables of a function call or script. */
export interface Scope {
  /** `$0` */
  name: string;
  args: string[];
  /** Values to restore when the function returns (`local`). */
  locals: Map<string, string | undefined>;
  /** Arrays to restore when the function returns (`local -a`, `local x=(...)`). */
  arrayLocals?: Map<string, ShellArray | undefined>;
}

export interface ShellOptions {
  errexit: boolean;
  pipefail: boolean;
  xtrace: boolean;
  /** `set -a`: every variable that is assigned is exported too. */
  allexport?: boolean;
}

/** Commands that don't exist inside containers. */
const HOST_ONLY = new Set(['docker', 'git', 'kubectl', 'helm', 'gh', 'glab', 'argocd']);

/** Tools installed only on the workstation, not on the servers it manages. */
const WORKSTATION_ONLY = ['docker', 'kubectl', 'helm', 'gh', 'glab', 'argocd', 'ansible', 'ansible-playbook', 'ansible-inventory', 'ansible-galaxy', 'terraform', 'aws'];

/** Pseudo-PID of the interactive shell (`$$`). */
const SHELL_PID = 1001;

export class Shell {
  private readonly commands = new Map<string, CommandDef>();
  private output: OutputChunk[] = [];
  private clearRequested = false;
  private editRequest: EditRequest | undefined;
  /** Interactive nested shell (docker exec -it) that currently owns the terminal. */
  private nested: { shell: Shell; onExit: (code: number) => void } | null = null;

  constructor(public state: SimState, commands: CommandDef[] = []) {
    for (const c of commands) this.register(c);
  }

  register(def: CommandDef): void {
    this.commands.set(def.name, def);
  }

  /** Add commands that became available after this shell was created (a pack finished loading). */
  addMissing(defs: CommandDef[]): void {
    for (const d of defs) if (!this.commands.has(d.name)) this.register(d);
  }

  has(name: string): boolean {
    return this.commands.has(name);
  }

  commandNames(): string[] {
    return [...this.commands.keys()].sort();
  }

  /** The shell that currently receives typed input (innermost nested shell). */
  get active(): Shell {
    return this.nested ? this.nested.shell.active : this;
  }

  /** Machine state of the active shell — what the prompt should describe. */
  get activeState(): SimState {
    return this.active.state;
  }

  /** A new shell over `state` with the same commands (minus host-only ones inside containers). */
  spawn(state: SimState): Shell {
    const missing = new Set(state.context ? [...HOST_ONLY, ...state.context.lacks] : state.machine ? WORKSTATION_ONLY : []);
    const defs = [...this.commands.values()].filter((d) => !missing.has(d.name));
    return new Shell(state, defs);
  }

  /** Tab completion for the interactive terminal. */
  complete(line: string, cursor: number): Completion {
    if (this.nested) return this.nested.shell.complete(line, cursor);
    return complete(line, cursor, {
      commands: this.commandNames(),
      vfs: this.vfs(),
      cwd: this.state.cwd,
      home: homeOf(this.state),
    });
  }

  /** True when `text` is unfinished (open quote, here-document...) and the terminal should read another line. */
  needsMore(text: string): boolean {
    return this.nested ? this.nested.shell.needsMore(text) : needsMoreInput(text);
  }

  /** Standard input for the current line (e.g. what `echo x | sudo tee f` hands to the inner shell). */
  private lineStdin = { text: '' };
  private frames: Frame[] = [];
  /** Function calls and scripts being run (innermost last). */
  scopes: Scope[] = [];
  opts: ShellOptions = { errexit: false, pipefail: false, xtrace: false };

  /** With `set -a`, an assignment also exports. */
  autoExport(name: string): void {
    if (this.opts.allexport && !this.state.exported.includes(name)) this.state.exported.push(name);
  }
  /** Nesting counters: loops (for `break`), functions (`return`), scripts and subshells (`exit`), conditions (`set -e`). */
  depth = { loop: 0, func: 0, script: 0, cond: 0 };
  private iterations = 0;
  /** Command of `trap ... EXIT` in the script being run. */
  exitTrap: string | null = null;

  /** True when some enclosing command supplies standard input (a pipe, a redirect, a here-document). */
  hasStdin(): boolean {
    return this.frames.some((f) => f.stdin) || this.lineStdin.text !== '';
  }

  /** The last command of this line that was not found (for the "did you mean" hint). */
  private unknown?: string;

  /** Execute one line of input exactly like an interactive bash prompt would. */
  run(line: string, stdin = ''): RunResult {
    if (this.nested) return this.runNested(line);
    this.lineStdin = { text: stdin };
    this.output = [];
    this.frames = [];
    this.scopes = [];
    this.depth = { loop: 0, func: 0, script: 0, cond: 0 };
    this.iterations = 0;
    this.clearRequested = false;
    this.editRequest = undefined;
    this.unknown = undefined;
    const state = this.state;
    if (line.trim()) state.history.push(line);
    state.clock += 1000;

    const tick = () => runTicks(state, (s) => this.spawn(s));
    tick();
    const script = this.parseOrReport(expandAliases(line, state.aliases), 'bash: ');
    if (!script) return this.result();
    try {
      this.runScript(script);
      // After the real error, a hint of ours: only for one command typed at the workstation's own prompt.
      const shown = this.output.some((o) => o.stream === 'stderr' && o.text.includes(`${this.unknown}: command not found`));
      if (this.unknown && shown && line.trim().startsWith(this.unknown) && script.items.length === 1 && !state.context && !state.machine) {
        const meant = typoOf(this.unknown, this.commandNames());
        if (meant) this.emit('stderr', `opsipelago: did you mean '${meant}'?\n`, true);
      }
    } catch (e) {
      this.frames = [];
      if (e instanceof LoopLimit) {
        this.emit('stderr', `opsipelago: stopped after ${MAX_ITERATIONS} loop iterations (an infinite loop?)\n`);
        state.lastExit = 130;
      } else if (e instanceof ExpansionError) {
        // Like bash, a failed expansion abandons the rest of the command line.
        this.emit('stderr', e.message + '\n');
        state.lastExit = 1;
      } else if (e instanceof ExitSignal || e instanceof ReturnSignal) state.lastExit = e.code;
      else if (!(e instanceof LoopSignal)) throw e;
    }
    // Time may have moved while the line ran (`sleep 120`): let cron catch up before the prompt returns.
    tick();
    this.reportJobs();
    this.removeProcFiles();
    return this.result();
  }

  /** Parse `text`; on a syntax error print it (with `prefix` in place of `bash: `) and set `$?` to 2. */
  parseOrReport(text: string, prefix: string): Script | null {
    try {
      const script = parse(text);
      for (const w of script.warnings ?? []) this.emit('stderr', w.replace(/^bash: /, prefix) + '\n');
      return script;
    } catch (e) {
      if (!(e instanceof ParseError)) throw e;
      this.emit('stderr', e.message.replace(/^bash: /, prefix) + '\n');
      this.state.lastExit = 2;
      return null;
    }
  }

  runScript(script: Script): void {
    const state = this.state;
    const items = script.items;
    for (let start = 0; start < items.length; ) {
      // The and-or list starting here (`a && b || c`): a trailing `&` sends all of it to the background.
      let end = start;
      while (end + 1 < items.length && (items[end + 1].op === '&&' || items[end + 1].op === '||')) end++;
      if (items[end].background) {
        this.background(items.slice(start, end + 1));
        start = end + 1;
        continue;
      }
      for (let i = start; i <= end; i++) {
        const item = items[i];
        if (item.op === '&&' && state.lastExit !== 0) continue;
        if (item.op === '||' && state.lastExit === 0) continue;
        state.lastExit = this.runPipeline(item.pipeline);
        const chained = items[i + 1]?.op;
        if (state.lastExit !== 0 && this.opts.errexit && this.depth.script > 0 && this.depth.cond === 0 && !item.pipeline.negate && chained !== '&&' && chained !== '||') {
          throw new ExitSignal(state.lastExit);
        }
      }
      start = end + 1;
    }
  }

  /** Background jobs of this shell (finished ones stay until reported or waited for). */
  jobs: Job[] = [];
  /** `$!` */
  lastBgPid: number | null = null;
  /** Exit statuses of reported jobs, by pid: `wait $!` still returns them (bash's saved statuses). */
  jobStatus = new Map<number, number>();

  /**
   * `cmd &`. The simulator is synchronous, so the job runs to completion right away, in a subshell,
   * but off the clock: time it spends (`sleep 5 &`) is only waited for by `wait` / `fg`, so
   * `sleep 5 & sleep 5 & wait` takes 5 seconds, as with real concurrency.
   */
  private background(items: ListItem[]): void {
    const state = this.state;
    const pid = state.nextPid++;
    const id = this.jobs.reduce((m, j) => Math.max(m, j.id), 0) + 1;
    if (this.depth.script === 0) this.emit('stderr', `[${id}] ${pid}\n`);
    const start = state.clock;
    const list: Script = { items: items.map((it, k) => ({ op: k === 0 ? null : it.op, pipeline: it.pipeline })) };
    const code = this.subshell(() => this.runScript(list));
    this.jobs.push({ id, pid, text: listText(list), code, finishAt: state.clock });
    state.clock = start;
    this.lastBgPid = pid;
    state.lastExit = 0;
  }

  private removeProcFiles(): void {
    if (!this.procFiles.length) return;
    const root = new Vfs(this.state.fs, { name: 'root', groups: ['root'] }, () => this.state.clock);
    for (const p of this.procFiles) {
      try {
        root.remove(p);
      } catch {
        /* already gone */
      }
    }
    this.procFiles = [];
  }

  /** Before the next prompt, an interactive bash reports jobs that finished (`[1]+  Done   sleep 5`). */
  private reportJobs(): void {
    if (this.depth.script > 0) return;
    const done = this.jobs.filter((j) => j.finishAt <= this.state.clock);
    for (const j of done) {
      this.emit('stderr', jobLine(j, this.jobs, this.state.clock) + '\n');
      this.jobStatus.set(j.pid, j.code);
    }
    this.jobs = this.jobs.filter((j) => !done.includes(j));
  }

  /** Run a list whose status is being tested (`if`, `while`, `!`): `set -e` does not apply inside. */
  runCondition(script: Script): number {
    this.depth.cond++;
    try {
      this.runScript(script);
    } finally {
      this.depth.cond--;
    }
    return this.state.lastExit;
  }

  /** Count one loop iteration; stops runaway loops. */
  tick(): void {
    if (++this.iterations > MAX_ITERATIONS) throw new LoopLimit();
  }

  /** Run `fn` with output and input routed through `frame`. */
  withFrame<T>(frame: Frame, fn: () => T): T {
    this.frames.push(frame);
    const level = this.frames.length;
    try {
      return fn();
    } finally {
      this.frames.length = level - 1;
    }
  }

  /** Run `fn` as a subshell: its variables, functions, options and cwd don't leak out. Returns its exit status. */
  subshell(fn: () => void): number {
    const state = this.state;
    const saved = { vars: { ...state.vars }, arrays: cloneArrays(state.arrays), exported: [...state.exported], cwd: state.cwd, functions: { ...state.functions } };
    const shell = { opts: { ...this.opts }, scopes: this.scopes, depth: { ...this.depth }, exitTrap: this.exitTrap };
    this.depth.script++;
    try {
      fn();
      return state.lastExit;
    } catch (e) {
      if (e instanceof ExitSignal) return e.code;
      throw e;
    } finally {
      Object.assign(state, saved);
      Object.assign(this, shell);
    }
  }

  /** Where `getopts` is inside a bundle of options (`-abc`): for OPTIND `optind`, at character `pos`. */
  getoptsPos = { optind: 1, pos: 1 };

  /** Array literals handed to a declaration builtin (`local xs=(a b)`), by name. */
  pendingArrays = new Map<string, { append: boolean; elems: { key?: string; value: string }[] }>();

  /** Exit status of the last command substitution of the command being expanded (`x=$(false)` fails). */
  private subExit: number | null = null;

  /** How deep in `$(...)` the shell is: `set -x` prints one `+` per level, like bash's PS4. */
  private subDepth = 0;

  /** The `set -x` prefix for the current level. */
  ps4(): string {
    return '+'.repeat(this.subDepth + 1) + ' ';
  }

  /** Files made for `<(cmd)` during this line, removed when it ends. */
  private procFiles: string[] = [];

  /** `<(cmd)`: the output lands in /dev/fd/N (63, 62, ... like bash) for the command to read. */
  private processSubstitution(script: Script): string {
    const text = this.substitute(script, false);
    const root = new Vfs(this.state.fs, { name: 'root', groups: ['root'] }, () => this.state.clock);
    root.mkdir('/dev/fd', { parents: true });
    let fd = 63;
    while (root.exists(`/dev/fd/${fd}`)) fd--;
    const path = `/dev/fd/${fd}`;
    root.writeFile(path, text);
    root.chmod(path, 0o644);
    this.procFiles.push(path);
    return path;
  }

  /** `$(...)`: run in a subshell and return what it printed. */
  private substitute(script: Script, recordExit = true): string {
    const lastExit = this.state.lastExit;
    let text = '';
    this.subDepth++;
    let code: number;
    try {
      code = this.withFrame({ out: (t) => (text += t) }, () => this.subshell(() => this.runScript(script)));
    } finally {
      this.subDepth--;
    }
    if (recordExit) this.subExit = code;
    this.state.lastExit = lastExit;
    return text;
  }

  /** The unread standard input of the innermost command that has one. */
  stdinBuffer(): { text: string } {
    for (let i = this.frames.length - 1; i >= 0; i--) {
      const s = this.frames[i].stdin;
      if (s) return s;
    }
    return this.lineStdin;
  }

  private runNested(line: string): RunResult {
    const nested = this.nested!;
    // Let deeper nesting handle its own `exit` first.
    if (!nested.shell.nested) {
      const m = /^\s*exit(?:\s+(\d+))?\s*$/.exec(line);
      if (m) {
        const code = m[1] !== undefined ? Number(m[1]) : nested.shell.state.lastExit;
        this.nested = null;
        nested.onExit(code);
        this.state.history.push(line);
        this.state.lastExit = code;
        return { output: [{ stream: 'stdout', text: 'exit\n' }], exitCode: code, clear: false };
      }
    }
    return nested.shell.run(line);
  }

  private result(): RunResult {
    const r: RunResult = { output: this.output, exitCode: this.state.lastExit, clear: this.clearRequested };
    if (this.editRequest) r.edit = this.editRequest;
    return r;
  }

  /** Write to the current stdout/stderr: the innermost frame below `level` that redirects it, else the terminal. */
  emit(stream: Stream, text: string, note = false, level = this.frames.length): void {
    if (!text) return;
    for (let i = level - 1; i >= 0; i--) {
      const f = this.frames[i];
      if (stream === 'stdout' && f.out) return f.out(text);
      if (stream === 'stderr' && f.err) return f.err(text, note);
    }
    const last = this.output[this.output.length - 1];
    if (last && last.stream === stream && !!last.note === note) last.text += text;
    else this.output.push(note ? { stream, text, note } : { stream, text });
  }

  private scope(): Scope | undefined {
    return this.scopes[this.scopes.length - 1];
  }

  getVar = (name: string): string | undefined => {
    const scope = this.scope();
    switch (name) {
      case '?':
        return String(this.state.lastExit);
      case '$':
        return String(SHELL_PID);
      case '!':
        return this.lastBgPid === null ? '' : String(this.lastBgPid);
      case '0':
        return scope?.name ?? 'bash';
      case '#':
        return String(scope?.args.length ?? 0);
      case '@':
      case '*':
        return (scope?.args ?? []).join(' ');
    }
    if (/^\d+$/.test(name)) return scope?.args[Number(name) - 1];
    const el = ELEMENT_RE.exec(name);
    if (el) return this.element(el[1], el[2]);
    const v = this.state.vars[name];
    // `$a` of an array is its element 0.
    return v !== undefined ? v : arrayOf(this.state, name)?.items['0'];
  };

  /** The key `raw` (an expanded subscript) names in array `name`: arithmetic for indexed arrays. */
  arrayKey(name: string, raw: string): string | null {
    const arr = arrayOf(this.state, name);
    if (arr?.assoc) return raw;
    let n: number;
    try {
      n = raw.trim() === '' ? NaN : evalArith(raw, { get: this.getVar, set: (k, v) => this.setVar(k, v) });
    } catch (e) {
      if (e instanceof ArithError) throw new ExpansionError(`bash: ${e.message}`);
      throw e;
    }
    if (Number.isNaN(n)) throw new ExpansionError(`bash: ${name}[${raw}]: bad array subscript`);
    return arr ? resolveIndex(arr, n) : n < 0 ? null : String(n);
  }

  /** `${name[raw]}` */
  element(name: string, raw: string): string | undefined {
    if (raw === '@' || raw === '*') {
      const arr = arrayOf(this.state, name);
      return arr ? Object.values(arr.items).join(' ') : this.state.vars[name];
    }
    const key = this.arrayKey(name, raw);
    if (key === null) return undefined;
    const arr = arrayOf(this.state, name);
    return arr ? arr.items[key] : key === '0' ? this.state.vars[name] : undefined;
  }

  /** Assign `name` or `name[sub]` (arithmetic `a[i]=1`, `${x:=v}`, `read`): arrays keep their shape. */
  setVar = (name: string, value: string, append = false): void => {
    const el = ELEMENT_RE.exec(name);
    if (el) return this.setElement(el[1], el[2], value, append);
    const arr = arrayOf(this.state, name);
    if (arr) {
      arr.items['0'] = append ? (arr.items['0'] ?? '') + value : value;
      return;
    }
    this.state.vars[name] = append ? (this.state.vars[name] ?? '') + value : value;
    this.autoExport(name);
  };

  setElement(name: string, raw: string, value: string, append = false): void {
    const key = this.arrayKey(name, raw);
    if (key === null) throw new ExpansionError(`bash: ${name}[${raw}]: bad array subscript`);
    const arr = ensureArray(this.state, name);
    arr.items[key] = append ? (arr.items[key] ?? '') + value : value;
  }

  /** `name=(a b c)` / `name+=(...)` / `m=([k]=v ...)`: elements already split into words. */
  assignList(name: string, elems: { key?: string; value: string }[], append: boolean): void {
    const existing = arrayOf(this.state, name);
    const assoc = !!existing?.assoc;
    const arr = ensureArray(this.state, name, assoc);
    if (!append) arr.items = {};
    let next = assoc ? 0 : nextIndex(arr);
    for (const e of elems) {
      if (assoc) {
        if (e.key === undefined) {
          this.emit('stderr', `bash: ${name}: ${e.value}: must use subscript when assigning associative array
`);
          continue;
        }
        arr.items[e.key] = e.value;
        continue;
      }
      const key = e.key !== undefined ? this.arrayKey(name, e.key) : String(next);
      if (key === null) throw new ExpansionError(`bash: ${name}[${e.key}]: bad array subscript`);
      arr.items[key] = e.value;
      next = Number(key) + 1;
    }
  }

  /** Expand the elements of an array literal: `[k]=v` keeps one word, others split and glob. */
  arrayElements(words: Word[], ectx: ExpandContext): { key?: string; value: string }[] {
    const out: { key?: string; value: string }[] = [];
    for (const w of words) {
      const keyed = keyedElement(w);
      if (keyed) out.push({ key: expandString(keyed.key, ectx), value: expandString(keyed.value, ectx) });
      else for (const v of expandWord(w, ectx)) out.push({ value: v });
    }
    return out;
  }

  /** Carry out one assignment of a simple command. */
  assign(a: Assignment, ectx: ExpandContext): void {
    const list = a.value.parts.length === 1 ? a.value.parts[0].array : undefined;
    if (list) return this.assignList(a.name, this.arrayElements(list, ectx), !!a.append);
    const value = expandString(a.value, ectx);
    if (a.index) return this.setElement(a.name, expandString(a.index, ectx), value, a.append);
    this.setVar(a.name, value, a.append);
  }

  vfs(): Vfs {
    const state = this.state;
    // Containers have their own filesystem; disk quotas apply to the host's mounts.
    return new Vfs(state.fs, identityOf(state), () => state.clock, state.context ? undefined : spaceGuard(state), state.context ? undefined : storageHooks(state)?.mountPolicy(state));
  }

  expandCtx(vfs: Vfs = this.vfs()): ExpandContext {
    const fs: GlobFs = {
      readdir: (abs) => {
        try {
          return vfs.readdir(abs);
        } catch {
          return null;
        }
      },
      exists: (abs) => vfs.exists(abs),
    };
    return {
      getVar: this.getVar,
      home: homeOf(this.state),
      cwd: this.state.cwd,
      fs,
      setVar: (name, value) => this.setVar(name, value),
      getArray: (name) => arrayOf(this.state, name),
      runSub: (script) => this.substitute(script),
      procSub: (script) => this.processSubstitution(script),
      args: this.scope()?.args ?? [],
    };
  }

  private runPipeline(pipeline: Pipeline): number {
    if (pipeline.negate) this.depth.cond++;
    let stdin: string | null = null;
    let code = 0;
    let failed = 0;
    try {
      // As in bash, every command of a real pipeline runs in a subshell: `cmd | while read x; do n=...; done`
      // does not change `n` afterwards, and `cd` in a pipeline does not move the shell.
      const inSubshell = pipeline.commands.length > 1;
      pipeline.commands.forEach((cmd, i) => {
        const isLast = i === pipeline.commands.length - 1;
        let res = { code: 0, piped: '' };
        if (inSubshell) res.code = this.subshell(() => void (res = this.runCommand(cmd, stdin, isLast)));
        else res = this.runCommand(cmd, stdin, isLast);
        stdin = res.piped;
        code = res.code;
        if (res.code !== 0) failed = res.code;
      });
    } finally {
      if (pipeline.negate) this.depth.cond--;
    }
    if (this.opts.pipefail && code === 0) code = failed;
    return pipeline.negate ? Number(code === 0) : code;
  }

  /** Run one command of a pipeline. `stdin` is null when it inherits the surrounding input. */
  runCommand(cmd: Command, stdin: string | null, isLast: boolean): { code: number; piped: string } {
    return cmd.kind === 'simple' ? this.execSimple(cmd, stdin, isLast) : this.execCompound(cmd, stdin, isLast);
  }

  /** stdout/stderr of a command: the terminal (or the surrounding frame), a pipe, or redirect targets. */
  private openOutput(redirects: Redirect[], isLast: boolean, vfs: Vfs, ectx: ExpandContext, setStdin: (s: string) => void) {
    const level = this.frames.length;
    const io = { piped: '', writeError: null as string | null, failed: null as number | null, tty: false, write: (_fd: 1 | 2, _text: string, _note = false) => {} };
    const sinks: Sink[] = [{ kind: 'null' }, isLast ? { kind: 'terminal', stream: 'stdout' } : { kind: 'pipe' }, { kind: 'terminal', stream: 'stderr' }];
    io.failed = this.applyRedirects(redirects, sinks, vfs, ectx, setStdin);
    io.tty = sinks[1].kind === 'terminal' && !this.frames.some((f) => f.out);
    io.write = (fd, text, note = false) => {
      const sink = sinks[fd];
      switch (sink.kind) {
        case 'terminal':
          this.emit(sink.stream, text, note, level);
          break;
        case 'pipe':
          io.piped += text;
          break;
        case 'file':
          try {
            vfs.writeFile(sink.path, text, { append: true });
          } catch (e) {
            // A full disk is reported once the command finishes; a vanished target is dropped like a closed fd.
            if (isVfsError(e) && e.code === 'ENOSPC') io.writeError ??= e.message;
          }
          break;
        case 'null':
          break;
      }
    };
    return io;
  }

  private execCompound(cmd: Exclude<Command, SimpleCommand>, stdin: string | null, isLast: boolean): { code: number; piped: string } {
    if (cmd.kind === 'function') {
      (this.state.functions ??= {})[cmd.name] = cmd.body;
      return { code: 0, piped: '' };
    }
    if (isLast && stdin === null && !cmd.redirects.length) return { code: runCompound(this, cmd), piped: '' };
    const vfs = this.vfs();
    let input = stdin;
    const io = this.openOutput(cmd.redirects, isLast, vfs, this.expandCtx(vfs), (s) => (input = s));
    if (io.failed !== null) return { code: io.failed, piped: '' };
    const frame: Frame = { out: (t) => io.write(1, t), err: (t, note) => io.write(2, t, note) };
    if (input !== null) frame.stdin = { text: input };
    const code = this.withFrame(frame, () => runCompound(this, cmd));
    return { code, piped: io.piped };
  }

  /** Call a shell function with `args` as its positional parameters. */
  callFunction(body: Command, args: string[]): number {
    const scope: Scope = { name: this.scope()?.name ?? 'bash', args, locals: new Map() };
    this.scopes.push(scope);
    this.depth.func++;
    try {
      return this.runCommand(body, null, true).code;
    } catch (e) {
      if (e instanceof ReturnSignal) return e.code;
      throw e;
    } finally {
      this.depth.func--;
      this.scopes.pop();
      for (const [name, value] of scope.locals) {
        if (value === undefined) delete this.state.vars[name];
        else this.state.vars[name] = value;
      }
      for (const [name, arr] of scope.arrayLocals ?? []) {
        if (arr) (this.state.arrays ??= {})[name] = arr;
        else if (this.state.arrays) delete this.state.arrays[name];
      }
    }
  }

  private execSimple(cmd: SimpleCommand, stdin: string | null, isLast: boolean): { code: number; piped: string } {
    const state = this.state;
    const vfs = this.vfs();
    const ectx = this.expandCtx(vfs);

    this.subExit = null;
    // Declaration builtins take array literals as arguments: `local -a xs=(a b)`, `declare -A m=([k]=v)`.
    this.pendingArrays.clear();
    const declaring = cmd.words.length > 0 && DECLARATIONS.has(wordText(cmd.words[0]));
    const argv = cmd.words.flatMap((w) => {
      const asg = declaring ? asAssignment(w) : null;
      const list = asg && !asg.index && asg.value.parts.length === 1 ? asg.value.parts[0].array : undefined;
      if (asg && list) {
        this.pendingArrays.set(asg.name, { append: !!asg.append, elems: this.arrayElements(list, ectx) });
        return [asg.name];
      }
      return expandWord(w, ectx);
    });
    // Without a command, assignments happen left to right (`a=1 b=$a`); before a command they are its environment.
    const prefix = argv.length === 0 ? [] : cmd.assignments.filter((a) => !a.index && !(a.value.parts.length === 1 && a.value.parts[0].array));
    const assignments = prefix.map((a) => ({ name: a.name, value: (a.append ? this.getVar(a.name) ?? '' : '') + expandString(a.value, ectx) }));

    // --- set up file descriptors: 0 = stdin, 1 = stdout, 2 = stderr
    let input = stdin;
    const io = this.openOutput(cmd.redirects, isLast, vfs, ectx, (s) => (input = s));
    if (io.failed !== null) return { code: io.failed, piped: '' };
    const write = io.write;

    if (argv.length === 0) {
      for (const a of cmd.assignments) {
        const traced = this.opts.xtrace && !a.index && !(a.value.parts.length === 1 && a.value.parts[0].array);
        const before = traced ? this.getVar(a.name) ?? '' : '';
        this.assign(a, ectx);
        // Trace the value that was assigned: expanding the word again would run a `$(...)` twice.
        if (traced) {
          const after = this.getVar(a.name) ?? '';
          this.emit('stderr', `${this.ps4()}${a.name}${a.append ? '+=' : '='}${xtraceWord(a.append ? after.slice(before.length) : after)}\n`, true);
        }
      }
      return { code: this.subExit ?? 0, piped: io.piped };
    }
    if (this.opts.xtrace) this.emit('stderr', `${this.ps4()}${[...assignments.map((a) => `${a.name}=${xtraceWord(a.value)}`), ...argv.map(xtraceWord)].join(' ')}\n`, true);

    const name = argv[0];
    const fn = state.functions?.[name];
    // `exit` at the main prompt keeps its friendly message; shells an image lacks are not builtins there.
    const isBuiltin = !fn && (name !== 'exit' || this.depth.script > 0) && !(state.context?.lacks ?? []).includes(name);
    // A program outside $PATH, called by its full path (/usr/lib/postgresql/16/bin/pg_ctl).
    const byPath = !fn && name.includes('/') ? this.commands.get(name.split('/').pop()!) : undefined;
    const pathProgram = byPath?.path && byPath.path === resolvePath(state.cwd, name) && this.isExecutable(name, vfs) ? byPath : undefined;
    const script = !fn && !pathProgram && name.includes('/') && this.isExecutable(name, vfs);
    const builtin: Builtin | undefined = script ? (sh, args) => runExecutable(sh, name, args) : isBuiltin ? BUILTINS[name] : undefined;
    let def = this.commands.get(name);
    // A program outside $PATH runs only by its full path, and only where it is installed.
    if (def?.path) def = undefined;
    if (pathProgram) def = pathProgram;
    let code: number;
    if (fn || builtin) {
      // Functions and shell builtins run inside the shell: their commands share this command's redirections.
      const frame: Frame = { out: (t) => write(1, t), err: (t, note) => write(2, t, note) };
      if (input !== null) frame.stdin = { text: input };
      const saved = assignments.map((a) => [a.name, state.vars[a.name]] as const);
      for (const a of assignments) state.vars[a.name] = a.value;
      try {
        code = this.withFrame(frame, () => (fn ? this.callFunction(fn as Command, argv.slice(1)) : builtin!(this, argv.slice(1), name)));
      } finally {
        for (const [k, v] of saved) {
          if (v === undefined) delete state.vars[k];
          else state.vars[k] = v;
        }
      }
    } else if (!def) {
      code = this.commandNotFound(name, vfs, (t) => write(2, t));
    } else {
      const env: Record<string, string> = {};
      for (const k of state.exported) if (state.vars[k] !== undefined) env[k] = state.vars[k];
      for (const a of assignments) env[a.name] = a.value;
      const shellApi: ShellApi = {
        listCommands: () => this.commandNames().map((n) => this.commands.get(n)!),
        requestClear: () => {
          this.clearRequested = true;
        },
        edit: (req) => {
          this.editRequest = req;
        },
        exec: (words, text = '') => {
          const frame: Frame = { out: (t) => write(1, t), err: (t, note) => write(2, t, note), stdin: { text } };
          const simple: SimpleCommand = { kind: 'simple', assignments: [], words: words.map((w) => ({ parts: [{ text: w, quote: 'literal' }] })), redirects: [] };
          return this.withFrame(frame, () => this.runCommand(simple, null, true).code);
        },
        spawn: (s) => this.spawn(s),
        attach: (s, onExit) => {
          this.nested = { shell: this.spawn(s), onExit };
        },
      };
      const ctx: CommandContext = {
        name,
        args: argv.slice(1),
        stdin: input ?? this.stdinBuffer().text,
        stdoutIsTTY: io.tty,
        env,
        state,
        vfs,
        out: (t) => write(1, t),
        err: (t) => write(2, t),
        note: (t) => write(2, t, true),
        resolve: (p) => resolvePath(state.cwd, p),
        shell: shellApi,
      };
      const before = state.clock;
      try {
        code = def.run(ctx);
      } catch (e) {
        write(2, `${name}: internal simulator error: ${(e as Error).message}\n`);
        code = 1;
      }
      // `sleep 60; aws s3 ls`: background work (cron, controllers) catches up before the next command.
      if (state.clock !== before) runTicks(state, (s) => this.spawn(s));
    }
    if (io.writeError !== null) {
      const shellBuiltin = name === 'echo' || name === 'printf';
      this.emit('stderr', shellBuiltin ? `bash: ${name}: write error: ${io.writeError}\n` : `${name}: write error: ${io.writeError}\n`);
      if (code === 0) code = 1;
    }
    state.commandLog.push(state.context ? { argv, exitCode: code, container: state.context.containerName } : { argv, exitCode: code });
    return { code, piped: io.piped };
  }

  private isExecutable(name: string, vfs: Vfs): boolean {
    try {
      const node = vfs.lookup(resolvePath(this.state.cwd, name));
      return node.type === 'file' && vfs.can(node, 1);
    } catch {
      return false;
    }
  }

  private commandNotFound(name: string, vfs: Vfs, err: (t: string) => void): number {
    if (name.includes('/')) {
      const abs = resolvePath(this.state.cwd, name);
      try {
        const node = vfs.lookup(abs);
        if (node.type === 'dir') {
          err(`bash: ${name}: Is a directory\n`);
          return 126;
        }
        if (!vfs.can(node, 1)) {
          err(`bash: ${name}: Permission denied\n`);
          return 126;
        }
        err(`bash: ${name}: cannot execute: required file not found\n`);
        return 127;
      } catch (e) {
        err(`bash: ${name}: ${isVfsError(e) ? e.message : 'No such file or directory'}\n`);
        return 127;
      }
    }
    const pack = packOfCommand(name);
    if (pack && !isPackLoaded(pack) && !this.state.context && !this.state.machine) {
      err(`opsipelago: '${name}' is not loaded yet — type it directly at the prompt (not inside a script) and it will load\n`);
      return 127;
    }
    if (Object.hasOwn(REAL_PROGRAMS, name)) {
      err(notSimulated(name, REAL_PROGRAMS[name]));
      return 127;
    }
    // busybox/dash style shells word it differently from bash.
    if (this.state.context?.promptStyle === 'sh') err(`sh: ${name}: not found\n`);
    else err(`bash: ${name}: command not found\n`);
    this.unknown = name;
    return 127;
  }

  /** Returns null on success, or the exit status when a redirect failed (command is skipped). */
  private applyRedirects(
    redirects: Redirect[],
    sinks: Sink[],
    vfs: Vfs,
    ectx: ExpandContext,
    setStdin: (s: string) => void,
  ): number | null {
    for (const r of redirects) {
      if (r.op === '<<' || r.op === '<<<') {
        const text = expandString(r.target, ectx);
        setStdin(r.op === '<<' ? text : text + '\n');
        continue;
      }
      const target = this.redirectTarget(r.target, ectx);
      if (target === null) {
        this.emit('stderr', `bash: ${wordText(r.target)}: ambiguous redirect\n`);
        return 1;
      }
      if (r.op === '>&' && /^\d+$/.test(target)) {
        const src = Number(target);
        if (src > 2) {
          this.emit('stderr', `bash: ${target}: Bad file descriptor\n`);
          return 1;
        }
        if (r.fd <= 2) sinks[r.fd] = { ...sinks[src] };
        continue;
      }
      if (r.op === '<') {
        try {
          setStdin(target === '/dev/null' ? '' : vfs.readFile(resolvePath(this.state.cwd, target)));
        } catch (e) {
          this.emit('stderr', `bash: ${target}: ${isVfsError(e) ? e.message : String(e)}\n`);
          return 1;
        }
        continue;
      }
      const both = r.op === '&>' || r.op === '&>>' || r.op === '>&';
      const append = r.op === '>>' || r.op === '&>>';
      let sink: Sink;
      if (target === '/dev/null') {
        sink = { kind: 'null' };
      } else {
        const path = resolvePath(this.state.cwd, target);
        try {
          if (append) vfs.writeFile(path, '', { append: true });
          else vfs.writeFile(path, '');
        } catch (e) {
          this.emit('stderr', `bash: ${target}: ${isVfsError(e) ? e.message : String(e)}\n`);
          return 1;
        }
        sink = { kind: 'file', path };
      }
      if (both) {
        sinks[1] = sink;
        sinks[2] = { ...sink };
      } else if (r.fd === 1 || r.fd === 2) {
        sinks[r.fd] = sink;
      }
    }
    return null;
  }

  private redirectTarget(word: Word, ectx: ExpandContext): string | null {
    const fields = expandWord(word, ectx);
    return fields.length === 1 ? fields[0] : null;
  }
}

/** How `set -x` prints a word: as is when it is plain, in single quotes otherwise (like bash). */
export function xtraceWord(w: string): string {
  if (w === '') return "''";
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(w) ? w : `'${w.replace(/'/g, `'\\''`)}'`;
}
