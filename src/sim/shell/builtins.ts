import { aliasBuiltin, unaliasBuiltin } from './aliases';
import { ArithError, evalArith } from './arith';
import { umaskBuiltin } from './umask';
import { arrayOf, cloneArrays, declareLine, declareScalar, ELEMENT_RE, ensureArray } from './arrays';
import { ExpansionError } from './expand';
import { resolvePath } from '../vfs/path';
import { isVfsError } from '../vfs/types';
import { jobLine, type Job, type Scope, type Shell } from './shell';
import { ExitSignal, LoopSignal, ReturnSignal } from './signals';

/** A command implemented by the shell itself: it can change variables, positional parameters and control flow. */
export type Builtin = (sh: Shell, args: string[], name: string) => number;

const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHELL_INTERPRETERS = new Set(['sh', 'bash', 'dash', 'ash']);

const out = (sh: Shell, text: string) => sh.emit('stdout', text);
const err = (sh: Shell, text: string) => sh.emit('stderr', text);

function setVar(sh: Shell, name: string, value: string): void {
  sh.state.vars[name] = value;
  sh.autoExport(name);
}

/** Read a script file, or print bash's error and return the exit status. */
function readScript(sh: Shell, path: string): string | number {
  const abs = resolvePath(sh.state.cwd, path);
  try {
    const node = sh.vfs().lookup(abs);
    if (node.type === 'dir') {
      err(sh, `bash: ${path}: Is a directory\n`);
      return 126;
    }
    return sh.vfs().readFile(abs);
  } catch (e) {
    const message = isVfsError(e) ? e.message : 'No such file or directory';
    err(sh, `bash: ${path}: ${message}\n`);
    return message === 'Permission denied' ? 126 : 127;
  }
}

/** Run script text as a separate shell process: own options, positional parameters and variables. */
export function runProgram(sh: Shell, text: string, name: string, args: string[], opts: { errexit?: boolean; xtrace?: boolean } = {}): number {
  const script = sh.parseOrReport(text, `${name}: `);
  if (!script) return 2;
  const state = sh.state;
  return sh.subshell(() => {
    sh.opts = { errexit: !!opts.errexit, pipefail: false, xtrace: !!opts.xtrace };
    sh.scopes = [...sh.scopes, { name, args, locals: new Map() }];
    sh.depth = { ...sh.depth, func: 0, loop: 0, cond: 0 };
    sh.exitTrap = null;
    // A script is a new bash process: option parsing starts over.
    state.vars.OPTIND = '1';
    sh.getoptsPos = { optind: 1, pos: 1 };
    try {
      sh.runScript(script);
    } catch (e) {
      if (e instanceof ExpansionError) {
        err(sh, e.message.replace(/^bash: /, `${name}: `) + '\n');
        state.lastExit = 1;
      } else if (e instanceof ExitSignal) state.lastExit = e.code;
      else throw e;
    }
    const trap = sh.exitTrap;
    if (trap) {
      sh.exitTrap = null;
      const code = state.lastExit;
      const handler = sh.parseOrReport(trap, 'bash: ');
      if (handler) sh.runScript(handler);
      state.lastExit = code;
    }
  });
}

/** `./script.sh`: honour the `#!` line (only shell interpreters are simulated). */
export function runExecutable(sh: Shell, path: string, args: string[]): number {
  const text = readScript(sh, path);
  if (typeof text === 'number') return text;
  const shebang = /^#!\s*(\S+)(?:\s+(\S+))?/.exec(text);
  if (shebang) {
    const program = (shebang[1].endsWith('/env') ? shebang[2] ?? '' : shebang[1]).split('/').pop() ?? '';
    if (!SHELL_INTERPRETERS.has(program)) {
      err(sh, `opsipelago: ${path}: the interpreter '${program}' is not simulated (only shell scripts run here)\n`);
      return 126;
    }
  }
  return runProgram(sh, text, path, args);
}

const shellCommand: Builtin = (sh, args, name) => {
  if (args[0] === '--version' && name === 'bash') {
    out(
      sh,
      'GNU bash, version 5.2.21(1)-release (x86_64-pc-linux-gnu)\nCopyright (C) 2022 Free Software Foundation, Inc.\n' +
        'License GPLv3+: GNU GPL version 3 or later <http://gnu.org/licenses/gpl.html>\n\n' +
        'This is free software; you are free to change and redistribute it.\nThere is NO WARRANTY, to the extent permitted by law.\n',
    );
    return 0;
  }
  const opts = { errexit: false, xtrace: false };
  let check = false;
  let i = 0;
  for (; i < args.length && /^[-+][a-zA-Z]+$/.test(args[i]) && args[i] !== '-c'; i++) {
    for (const flag of args[i].slice(1)) {
      if (flag === 'e') opts.errexit = args[i][0] === '-';
      else if (flag === 'x') opts.xtrace = args[i][0] === '-';
      else if (flag === 'n') check = true;
      else if (flag === 'c') {
        err(sh, `opsipelago: ${name}: put -c on its own, before the command string\n`);
        return 2;
      } else if (!'us'.includes(flag)) {
        err(sh, `opsipelago: ${name}: option -${flag} is not simulated\n`);
        return 2;
      }
    }
  }
  if (args[i] === '-c') {
    if (args[i + 1] === undefined) {
      err(sh, `${name}: -c: option requires an argument\n`);
      return 2;
    }
    return runProgram(sh, args[i + 1], args[i + 2] ?? name, args.slice(i + 3), opts);
  }
  if (args[i] === '--') i++;
  let text: string | number;
  let label = name;
  if (args[i] !== undefined) {
    text = readScript(sh, args[i]);
    label = args[i];
  } else {
    const stdin = sh.stdinBuffer();
    if (!stdin.text) {
      err(sh, `opsipelago: an interactive '${name}' inside the terminal is not simulated — run '${name} FILE' or '${name} -c "commands"'\n`);
      return 1;
    }
    text = stdin.text;
    stdin.text = '';
  }
  if (typeof text === 'number') return text;
  if (check) return sh.parseOrReport(text, `${label}: `) ? 0 : 2;
  return runProgram(sh, text, label, args.slice(i + 1), opts);
};

const source: Builtin = (sh, args, name) => {
  if (!args.length) {
    err(sh, `bash: ${name}: filename argument required\n${name}: usage: ${name} filename [arguments]\n`);
    return 2;
  }
  const text = readScript(sh, args[0]);
  if (typeof text === 'number') return 1;
  const script = sh.parseOrReport(text, `${args[0]}: `);
  if (!script) return 2;
  if (args.length > 1) sh.scopes.push({ name: sh.getVar('0') ?? 'bash', args: args.slice(1), locals: new Map() });
  sh.depth.func++;
  try {
    sh.runScript(script);
    return sh.state.lastExit;
  } catch (e) {
    if (e instanceof ReturnSignal) return e.code;
    throw e;
  } finally {
    sh.depth.func--;
    if (args.length > 1) sh.scopes.pop();
  }
};

const state = (sh: Shell) => sh.state;

/** `%1`, `%%`, `%+`, `%-` or a pid: the job it names. */
function findJob(sh: Shell, spec: string): Job | undefined {
  const byId = [...sh.jobs].sort((a, b) => b.id - a.id);
  if (spec === '%%' || spec === '%+' || spec === '%') return byId[0];
  if (spec === '%-') return byId[1];
  if (spec.startsWith('%')) return sh.jobs.find((j) => String(j.id) === spec.slice(1));
  return sh.jobs.find((j) => String(j.pid) === spec);
}

/** Wait for a job: the clock moves to when it finished, and it is forgotten. */
function reap(sh: Shell, j: Job): number {
  sh.state.clock = Math.max(sh.state.clock, j.finishAt);
  sh.jobs = sh.jobs.filter((x) => x !== j);
  return j.code;
}

const wait: Builtin = (sh, args) => {
  if (args[0] === '-n') {
    const next = [...sh.jobs].sort((a, b) => a.finishAt - b.finishAt)[0];
    return next ? reap(sh, next) : 127;
  }
  if (!args.length) {
    for (const j of [...sh.jobs]) reap(sh, j);
    return 0;
  }
  let code = 0;
  for (const a of args) {
    const j = findJob(sh, a);
    if (j) code = reap(sh, j);
    else if (sh.jobStatus.has(Number(a))) code = sh.jobStatus.get(Number(a))!;
    else {
      err(sh, a.startsWith('%') ? `bash: wait: ${a}: no such job\n` : /^\d+$/.test(a) ? `bash: wait: pid ${a} is not a child of this shell\n` : `bash: wait: \`${a}': not a pid or valid job spec\n`);
      code = 127;
    }
  }
  return code;
};

const jobsCmd: Builtin = (sh, args) => {
  const pidsOnly = args.includes('-p');
  const long = args.includes('-l');
  const now = sh.state.clock;
  for (const j of [...sh.jobs].sort((a, b) => a.id - b.id)) out(sh, pidsOnly ? `${j.pid}\n` : jobLine(j, sh.jobs, now, long) + '\n');
  // Finished jobs are reported once, then forgotten.
  if (!pidsOnly) {
    for (const j of sh.jobs) if (j.finishAt <= now) sh.jobStatus.set(j.pid, j.code);
    sh.jobs = sh.jobs.filter((j) => j.finishAt > now);
  }
  return 0;
};

const fg: Builtin = (sh, args, name) => {
  const j = findJob(sh, args[0] ?? '%%');
  if (!j) {
    err(sh, `bash: ${name}: ${args[0] ?? 'current'}: no such job\n`);
    return 1;
  }
  if (name === 'bg') {
    err(sh, `bash: bg: job ${j.id} already in background\n`);
    return 0;
  }
  out(sh, j.text + '\n');
  return reap(sh, j);
};

/** `getopts optstring name [args]`: the next option from the positional parameters (or `args`). */
const getopts: Builtin = (sh, args) => {
  if (args.length < 2) {
    err(sh, 'bash: getopts: usage: getopts optstring name [arg ...]\n');
    return 2;
  }
  const [spec, name, ...given] = args;
  if (!NAME_RE.test(name)) {
    err(sh, `bash: getopts: \`${name}': not a valid identifier\n`);
    return 1;
  }
  const params = given.length ? given : sh.scopes[sh.scopes.length - 1]?.args ?? [];
  const silent = spec.startsWith(':');
  const letters = silent ? spec.slice(1) : spec;
  const prog = sh.getVar('0') ?? 'bash';
  let optind = Math.max(1, Number(sh.getVar('OPTIND') ?? '1') || 1);
  // Position inside a bundle like `-abc`; starts over when OPTIND was reset (`OPTIND=1`).
  let pos = sh.getoptsPos.optind === optind ? sh.getoptsPos.pos : 1;
  const save = () => {
    sh.setVar('OPTIND', String(optind));
    sh.getoptsPos = { optind, pos };
  };
  const arg = params[optind - 1];
  if (arg === undefined || arg === '-' || !arg.startsWith('-') || (arg === '--' && pos === 1)) {
    if (arg === '--') optind++;
    pos = 1;
    save();
    sh.setVar(name, '?');
    delete sh.state.vars.OPTARG;
    return 1;
  }
  const ch = arg[pos];
  const last = pos + 1 >= arg.length;
  const next = () => {
    if (last) {
      optind++;
      pos = 1;
    } else pos++;
  };
  const at = ch === ':' ? -1 : letters.indexOf(ch);
  if (at < 0) {
    next();
    save();
    sh.setVar(name, '?');
    if (silent) sh.setVar('OPTARG', ch);
    else {
      delete sh.state.vars.OPTARG;
      err(sh, `${prog}: illegal option -- ${ch}\n`);
    }
    return 0;
  }
  if (letters[at + 1] !== ':') {
    next();
    save();
    sh.setVar(name, ch);
    delete sh.state.vars.OPTARG;
    return 0;
  }
  // The option takes an argument: the rest of this word (`-ofile`) or the next word (`-o file`).
  if (!last) {
    sh.setVar('OPTARG', arg.slice(pos + 1));
    optind++;
  } else if (params[optind] !== undefined) {
    sh.setVar('OPTARG', params[optind]);
    optind += 2;
  } else {
    optind++;
    pos = 1;
    save();
    if (silent) {
      sh.setVar(name, ':');
      sh.setVar('OPTARG', ch);
    } else {
      sh.setVar(name, '?');
      delete sh.state.vars.OPTARG;
      err(sh, `${prog}: option requires an argument -- ${ch}\n`);
    }
    return 0;
  }
  pos = 1;
  save();
  sh.setVar(name, ch);
  return 0;
};

/** `mapfile` / `readarray`: standard input into an array, one line per element. */
const mapfile: Builtin = (sh, args, cmd) => {
  let trim = false;
  let count = 0;
  let skip = 0;
  let target = 'MAPFILE';
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-t') trim = true;
    else if (a === '-n') count = Number(args[++i]);
    else if (a === '-s') skip = Number(args[++i]);
    else if (a.startsWith('-')) {
      err(sh, `opsipelago: ${cmd}: option ${a} is not simulated\n`);
      return 2;
    } else target = a;
  }
  if (!NAME_RE.test(target)) {
    err(sh, `bash: ${cmd}: \`${target}': not a valid identifier\n`);
    return 1;
  }
  const stdin = sh.stdinBuffer();
  const text = stdin.text;
  stdin.text = '';
  let lines: string[] = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  lines = lines.slice(skip, count > 0 ? skip + count : undefined);
  if (sh.state.arrays) delete sh.state.arrays[target];
  delete sh.state.vars[target];
  sh.assignList(target, lines.map((l) => ({ value: trim ? l.replace(/\n$/, '') : l })), false);
  return 0;
};

const read: Builtin = (sh, args) => {
  let raw = false;
  let arrayName: string | null = null;
  const names: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '-r') raw = true;
    else if (a === '-a' || a === '-ra' || a === '-ar') {
      raw ||= a.includes('r');
      arrayName = args[++i] ?? '';
      if (!NAME_RE.test(arrayName)) {
        err(sh, `bash: read: \`${arrayName}': not a valid identifier\n`);
        return 1;
      }
    }
    else if (a === '-s' || a === '-e') continue;
    else if (a === '-p' || a === '-t' || a === '-n' || a === '-d') i++;
    else if (/^-[a-zA-Z]+$/.test(a) && !names.length) {
      if (/^-[rs]+$/.test(a)) raw ||= a.includes('r');
      else {
        err(sh, `opsipelago: read: option ${a} is not simulated\n`);
        return 2;
      }
    } else if (!NAME_RE.test(a)) {
      err(sh, `bash: read: \`${a}': not a valid identifier\n`);
      return 1;
    } else names.push(a);
  }
  const stdin = sh.stdinBuffer();
  if (!stdin.text) {
    if (!sh.hasStdin()) err(sh, 'opsipelago: read: the simulator cannot wait for typed input — give it some, e.g. read name <<< "value" or cmd | while read line\n');
    for (const n of names.length ? names : ['REPLY']) setVar(sh, n, '');
    return 1;
  }
  const nl = stdin.text.indexOf('\n');
  let line = nl < 0 ? stdin.text : stdin.text.slice(0, nl);
  stdin.text = nl < 0 ? '' : stdin.text.slice(nl + 1);
  if (!raw) line = line.replace(/\\(.)/g, '$1');
  if (arrayName !== null) {
    const ifs = sh.state.vars.IFS ?? ' \t\n';
    const fields = ifs === '' ? [line] : line.split(new RegExp(`[${ifs.replace(/[\]\\^-]/g, '\\$&')}]+`)).filter((f, k, all) => f !== '' || (k > 0 && k < all.length - 1));
    if (state(sh).arrays) delete state(sh).arrays![arrayName];
    sh.assignList(arrayName, fields.map((value) => ({ value })), false);
    return nl < 0 ? 1 : 0;
  }
  if (!names.length) {
    setVar(sh, 'REPLY', line);
    return nl < 0 ? 1 : 0;
  }
  const ifs = sh.state.vars.IFS ?? ' \t\n';
  const white = [...ifs].filter((c) => ' \t\n'.includes(c)).join('');
  const isSep = (c: string) => ifs.includes(c);
  const strip = (s: string) => {
    let a = 0;
    let b = s.length;
    while (a < b && white.includes(s[a])) a++;
    while (b > a && white.includes(s[b - 1])) b--;
    return s.slice(a, b);
  };
  let rest = strip(line);
  names.forEach((n, k) => {
    if (k === names.length - 1) return setVar(sh, n, rest);
    let end = 0;
    while (end < rest.length && !isSep(rest[end])) end++;
    setVar(sh, n, rest.slice(0, end));
    // One separator ends the field; whitespace around it is skipped.
    let next = end;
    while (next < rest.length && white.includes(rest[next])) next++;
    if (next < rest.length && isSep(rest[next]) && !white.includes(rest[next])) next++;
    while (next < rest.length && white.includes(rest[next])) next++;
    rest = rest.slice(next);
  });
  return nl < 0 ? 1 : 0;
};

/** `local`, `declare`, `typeset`, `readonly`: assign variables and arrays (function-local for `local`). */
const declare: Builtin = (sh, args, name) => {
  const scope: Scope | undefined = sh.depth.func > 0 ? sh.scopes[sh.scopes.length - 1] : undefined;
  if (name === 'local' && !scope) {
    err(sh, 'bash: local: can only be used in a function\n');
    return 1;
  }
  const { state } = sh;
  let code = 0;
  const flags = new Set<string>();
  const names: string[] = [];
  for (const a of args) {
    if (/^[-+][a-zA-Z]+$/.test(a)) for (const f of a.slice(1)) flags.add(f);
    else names.push(a);
  }
  const global = flags.has('g') || name === 'readonly';
  const local = scope && !global && (name === 'local' || name === 'declare' || name === 'typeset') ? scope : undefined;
  if (flags.has('p')) {
    const list = names.length ? names : [...Object.keys(state.vars), ...Object.keys(state.arrays ?? {})].sort();
    for (const n of list) {
      const arr = arrayOf(state, n);
      if (arr) out(sh, declareLine(n, arr, state.exported.includes(n)) + '\n');
      else if (state.vars[n] !== undefined) out(sh, declareScalar(n, state.vars[n], state.exported.includes(n)) + '\n');
      else {
        err(sh, `bash: declare: ${n}: not found\n`);
        code = 1;
      }
    }
    return code;
  }
  for (const a of names) {
    const eq = a.indexOf('=');
    const key = eq < 0 ? a : a.slice(0, eq);
    if (!NAME_RE.test(key)) {
      err(sh, `bash: ${name}: \`${a}': not a valid identifier\n`);
      code = 1;
      continue;
    }
    if (local && !local.locals.has(key)) {
      local.locals.set(key, state.vars[key]);
      (local.arrayLocals ??= new Map()).set(key, cloneArrays(state.arrays)?.[key]);
      if (eq < 0 && !sh.pendingArrays.has(key)) {
        delete state.vars[key];
        if (state.arrays) delete state.arrays[key];
      }
    }
    const existing = arrayOf(state, key);
    if (flags.has('A') && existing && !existing.assoc) {
      err(sh, `bash: ${name}: ${key}: cannot convert indexed to associative array\n`);
      code = 1;
      continue;
    }
    if (flags.has('A') || flags.has('a')) ensureArray(state, key, flags.has('A'));
    const pending = sh.pendingArrays.get(key);
    if (pending) sh.assignList(key, pending.elems, pending.append);
    else if (eq >= 0) sh.setVar(key, a.slice(eq + 1));
    if (flags.has('x') && !state.exported.includes(key)) state.exported.push(key);
  }
  return code;
};

const numberArg = (sh: Shell, name: string, arg: string | undefined, fallback: number): number | null => {
  if (arg === undefined) return fallback;
  if (/^-?\d+$/.test(arg)) return Number(arg);
  err(sh, `bash: ${name}: ${arg}: numeric argument required\n`);
  return null;
};

const loopControl: Builtin = (sh, args, name) => {
  if (sh.depth.loop === 0) {
    err(sh, `bash: ${name}: only meaningful in a \`for', \`while', or \`until' loop\n`);
    return 0;
  }
  const n = numberArg(sh, name, args[0], 1);
  if (n === null) return 128;
  if (n < 1) {
    err(sh, `bash: ${name}: ${n}: loop count out of range\n`);
    return 1;
  }
  throw new LoopSignal(name as 'break' | 'continue', Math.min(n, sh.depth.loop));
};

const returnCmd: Builtin = (sh, args) => {
  if (sh.depth.func === 0) {
    err(sh, "bash: return: can only `return' from a function or sourced script\n");
    return 1;
  }
  const n = numberArg(sh, 'return', args[0], sh.state.lastExit);
  throw new ReturnSignal(n === null ? 2 : n & 255);
};

const exitCmd: Builtin = (sh, args) => {
  const n = numberArg(sh, 'exit', args[0], sh.state.lastExit);
  throw new ExitSignal(n === null ? 2 : n & 255);
};

const shift: Builtin = (sh, args) => {
  const n = numberArg(sh, 'shift', args[0], 1);
  const scope = sh.scopes[sh.scopes.length - 1];
  if (n === null || n < 0 || n > (scope?.args.length ?? 0)) return 1;
  scope?.args.splice(0, n);
  return 0;
};

const set: Builtin = (sh, args) => {
  if (!args.length) {
    for (const k of Object.keys(sh.state.vars).sort()) out(sh, `${k}=${sh.state.vars[k]}\n`);
    return 0;
  }
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--' || !/^[-+]/.test(a)) {
      const rest = args.slice(a === '--' ? i + 1 : i);
      const scope = sh.scopes[sh.scopes.length - 1];
      if (scope) scope.args = rest;
      else sh.scopes.push({ name: 'bash', args: rest, locals: new Map() });
      return 0;
    }
    const on = a[0] === '-';
    for (const flag of a.slice(1)) {
      if (flag === 'e') sh.opts.errexit = on;
      else if (flag === 'x') sh.opts.xtrace = on;
      else if (flag === 'a') sh.opts.allexport = on;
      else if (flag === 'o') {
        const opt = args[++i];
        if (opt === 'pipefail') sh.opts.pipefail = on;
        else if (opt === 'errexit') sh.opts.errexit = on;
        else if (opt === 'xtrace') sh.opts.xtrace = on;
        else if (opt === 'allexport') sh.opts.allexport = on;
        else if (opt !== 'nounset') {
          err(sh, `bash: set: ${opt ?? ''}: invalid option name\n`);
          return 2;
        }
      } else if (!'uEfC'.includes(flag)) {
        err(sh, `bash: set: ${a[0]}${flag}: invalid option\n`);
        return 2;
      }
    }
  }
  return 0;
};

const evalCmd: Builtin = (sh, args) => {
  const script = sh.parseOrReport(args.join(' '), 'bash: eval: ');
  if (!script) return 2;
  sh.runScript(script);
  return sh.state.lastExit;
};

const trap: Builtin = (sh, args) => {
  const [action, ...signals] = args[0] === '--' ? args.slice(1) : args;
  if (action === undefined || !signals.length) return 0;
  if (signals.includes('EXIT') || signals.includes('0')) sh.exitTrap = action === '-' || action === '' ? null : action;
  return 0;
};

const letCmd: Builtin = (sh, args) => {
  let value = 0;
  try {
    for (const a of args) value = evalArith(a, { get: sh.getVar, set: (n, v) => setVar(sh, n, v) });
  } catch (e) {
    if (!(e instanceof ArithError)) throw e;
    err(sh, `bash: let: ${e.message}\n`);
    return 1;
  }
  return value !== 0 ? 0 : 1;
};

const unset: Builtin = (sh, args) => {
  const { state } = sh;
  let code = 0;
  let functions = false;
  for (const a of args) {
    if (a === '-f') functions = true;
    else if (a === '-v') functions = false;
    else if (functions) delete state.functions?.[a];
    else if (ELEMENT_RE.test(a)) {
      // `unset 'a[1]'`: one element.
      const [, n, sub] = ELEMENT_RE.exec(a)!;
      const arr = arrayOf(state, n);
      const k = arr ? sh.arrayKey(n, sub) : null;
      if (arr && k !== null) delete arr.items[k];
    } else if (!NAME_RE.test(a)) {
      err(sh, `bash: unset: \`${a}': not a valid identifier\n`);
      code = 1;
    } else {
      delete state.vars[a];
      if (state.arrays) delete state.arrays[a];
      state.exported = state.exported.filter((e) => e !== a);
    }
  }
  return code;
};

/** Commands that are builtins in bash although the simulator registers them like programs. */
const BASH_BUILTINS = new Set(['cd', 'pwd', 'echo', 'printf', 'export', 'test', '[', 'true', 'false', 'history', 'kill', 'help', 'exit', 'ulimit']);

/** What a command name refers to, for `type`, `command -v` and `which`. */
function describe(sh: Shell, name: string): 'function' | 'builtin' | 'file' | null {
  if (sh.state.functions?.[name]) return 'function';
  if ((BUILTINS[name] && name !== 'which' && name !== 'bash' && name !== 'sh') || (BASH_BUILTINS.has(name) && sh.has(name))) return 'builtin';
  return sh.has(name) || BUILTINS[name] ? 'file' : null;
}

const locate: Builtin = (sh, args, name) => {
  let names = args;
  if (name === 'command') {
    if (args[0] !== '-v' && args[0] !== '-V') {
      err(sh, "opsipelago: 'command' is only simulated as 'command -v NAME'\n");
      return 2;
    }
    names = args.slice(1);
  }
  let code = 0;
  for (const n of names.filter((a) => !a.startsWith('-'))) {
    const aliased = sh.state.aliases?.[n];
    if (aliased !== undefined && name !== 'which') {
      out(sh, name === 'type' ? `${n} is aliased to \`${aliased}'\n` : `alias ${n}='${aliased}'\n`);
      continue;
    }
    const kind = describe(sh, n);
    if (!kind || (name === 'which' && kind !== 'file')) {
      if (name === 'type') err(sh, `bash: type: ${n}: not found\n`);
      code = 1;
    } else if (name === 'type') {
      out(sh, kind === 'function' ? `${n} is a function\n` : kind === 'builtin' ? `${n} is a shell builtin\n` : `${n} is /usr/bin/${n}\n`);
    } else out(sh, kind === 'file' ? `/usr/bin/${n}\n` : `${n}\n`);
  }
  return code;
};

const umask: Builtin = (sh, args) => umaskBuiltin(sh.state, args, (t) => out(sh, t), (t) => err(sh, t));
const alias: Builtin = (sh, args) => aliasBuiltin(sh.state, args, (t) => out(sh, t), (t) => err(sh, t));
const unalias: Builtin = (sh, args) => unaliasBuiltin(sh.state, args, (t) => err(sh, t));

export const BUILTINS: Record<string, Builtin> = {
  umask,
  alias,
  unalias,
  bash: shellCommand,
  sh: shellCommand,
  source,
  '.': source,
  read,
  getopts,
  mapfile,
  readarray: mapfile,
  local: declare,
  declare,
  typeset: declare,
  readonly: declare,
  break: loopControl,
  continue: loopControl,
  return: returnCmd,
  exit: exitCmd,
  shift,
  set,
  eval: evalCmd,
  trap,
  let: letCmd,
  unset,
  type: locate,
  command: locate,
  which: locate,
  ':': () => 0,
  wait,
  jobs: jobsCmd,
  fg,
  bg: fg,
};
