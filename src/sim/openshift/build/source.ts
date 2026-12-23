/**
 * What an application's own source does once it runs: a small reader for simple Node.js (Express or `http`), Python
 * (Flask) and static sites. The result is an AppSpec, so a commit that changes a page or a port really changes the
 * running application. Code it can't read answers with a line that says so.
 */
import type { AppSpec } from '../../kube/types';

/** A source tree: path → content. */
export type Files = Record<string, string>;

export type Language = 'nodejs' | 'python' | 'php' | 'httpd' | 'nginx' | 'java' | 'ruby' | 'golang' | 'dotnet' | 'perl';

/** The language `oc new-app` detects (source-to-image's own rules). */
export function detectLanguage(files: Files): Language | undefined {
  const has = (...names: string[]) => names.some((n) => n in files);
  if (has('pom.xml')) return 'java';
  if (has('app.json', 'package.json')) return 'nodejs';
  if (has('cpanfile', 'index.pl')) return 'perl';
  if (has('composer.json', 'index.php')) return 'php';
  if (has('requirements.txt', 'setup.py', 'Pipfile')) return 'python';
  if (has('config.ru', 'Gemfile', 'Rakefile')) return 'ruby';
  if (Object.keys(files).some((f) => /^[^/]+\.csproj$/.test(f)) || has('project.json')) return 'dotnet';
  if (has('main.go') || 'go.mod' in files) return 'golang';
  return undefined;
}

const UNREAD = "opsipelago: this handler's code is not simulated (it reads res.send, res.json, res.end and simple values)\n";

// ------------------------------------------------------------------ expressions

type Value = string | number | boolean | null | Value[] | { [k: string]: Value };
const UNKNOWN = Symbol('unknown');

/** Evaluates literals, templates, `+`, `||`, `??`, objects, arrays, `process.env.X`, constants and a few calls. */
class Expr {
  private i = 0;
  constructor(
    private readonly s: string,
    private readonly scope: Scope,
  ) {}

  private ws(): void {
    for (;;) {
      const m = /^(\s+|\/\/[^\n]*\n|\/\*[^]*?\*\/)/.exec(this.s.slice(this.i));
      if (!m) return;
      this.i += m[0].length;
    }
  }
  private eat(t: string): boolean {
    this.ws();
    if (!this.s.startsWith(t, this.i)) return false;
    this.i += t.length;
    return true;
  }
  private fail(): never {
    throw UNKNOWN;
  }

  value(): Value {
    let v = this.sum();
    for (;;) {
      if (!this.eat('||') && !this.eat('??')) return v;
      const other = this.sum();
      const env = typeof v === 'string' ? /^\$\{([A-Za-z_]\w*)\}$/.exec(v) : null;
      if (env) this.scope.defaults[env[1]] ??= text(other);
      else if (v === '' || v === null || v === false || v === 0) v = other;
    }
  }
  private sum(): Value {
    let v = this.atom();
    while (this.eat('+')) {
      const r = this.atom();
      v = typeof v === 'number' && typeof r === 'number' ? v + r : text(v) + text(r);
    }
    return v;
  }
  private atom(): Value {
    this.ws();
    const c = this.s[this.i];
    if (c === "'" || c === '"') return this.string(c);
    if (c === '`') return this.template();
    if (c === '{') return this.object();
    if (c === '[') return this.array();
    if (this.eat('(')) {
      const v = this.value();
      if (!this.eat(')')) this.fail();
      return this.tail(v);
    }
    const num = /^-?\d[\d_]*(\.\d+)?/.exec(this.s.slice(this.i));
    if (num) {
      this.i += num[0].length;
      return Number(num[0].replace(/_/g, ''));
    }
    const f = /^f(["'])/.exec(this.s.slice(this.i));
    if (f) {
      this.i++;
      return this.string(f[1], true);
    }
    const id = /^[A-Za-z_$][\w$]*(\s*\.\s*[A-Za-z_$][\w$]*)*/.exec(this.s.slice(this.i));
    if (!id) this.fail();
    this.i += id![0].length;
    return this.name(id![0].replace(/\s/g, ''));
  }
  /** `.trim()`, `.toString()` after a value change nothing here. */
  private tail(v: Value): Value {
    while (/^\s*\.(trim|toString)\(\)/.test(this.s.slice(this.i))) this.i += /^\s*\.(trim|toString)\(\)/.exec(this.s.slice(this.i))![0].length;
    return v;
  }
  private name(id: string): Value {
    const parts = id.split('.');
    if (id === 'true' || id === 'True') return true;
    if (id === 'false' || id === 'False') return false;
    if (id === 'null' || id === 'undefined' || id === 'None') return null;
    if (id.startsWith('process.env.') && parts.length === 3) return this.tail(`\${${parts[2]}}`);
    if (/^(os\.)?hostname$|^socket\.gethostname$/.test(id) && this.eat('(')) return this.eat(')') ? this.tail('{pod}') : this.fail();
    if (/^os\.(environ\.get|getenv)$/.test(id) && this.eat('(')) {
      const k = this.value();
      let def: Value = '';
      if (this.eat(',')) def = this.value();
      if (!this.eat(')')) this.fail();
      this.scope.defaults[text(k)] ??= text(def);
      return `\${${text(k)}}`;
    }
    if (id === 'os.environ' && this.eat('[')) {
      const k = this.value();
      return this.eat(']') ? `\${${text(k)}}` : this.fail();
    }
    if (/^(Number|String|parseInt|int|str|jsonify|JSON\.stringify)$/.test(id) && this.eat('(')) {
      if (id === 'jsonify' && /^\s*\w+\s*=/.test(this.s.slice(this.i))) return this.kwargs();
      const v = this.value();
      while (this.eat(',')) this.value();
      if (!this.eat(')')) this.fail();
      return id === 'JSON.stringify' ? json(v) : v;
    }
    if (id === 'require' && this.eat('(')) {
      const path = text(this.value()).replace(/^\.\//, '');
      if (!this.eat(')')) this.fail();
      const file = this.scope.files[path] ?? this.scope.files[`${path}.json`];
      let v: Value;
      try {
        v = JSON.parse(file ?? '') as Value;
      } catch {
        return this.fail();
      }
      return this.members(v);
    }
    let v = this.scope.vars[parts[0]];
    if (v === undefined) this.fail();
    for (const p of parts.slice(1)) {
      if (v && typeof v === 'object' && !Array.isArray(v) && p in v) v = v[p];
      else this.fail();
    }
    return this.tail(this.members(v!));
  }
  private members(v: Value): Value {
    let x = v;
    for (;;) {
      const m = /^\s*(?:\.([A-Za-z_$][\w$]*)(?!\w|\()|\[\s*(?:'([^']*)'|"([^"]*)"|(\d+))\s*\])/.exec(this.s.slice(this.i));
      if (!m || !x || typeof x !== 'object') return x;
      const k = m[1] ?? m[2] ?? m[3] ?? m[4];
      const next = (x as Record<string, Value>)[k];
      if (next === undefined) this.fail();
      this.i += m[0].length;
      x = next;
    }
  }
  private kwargs(): Value {
    const o: Record<string, Value> = {};
    while (!this.eat(')')) {
      const m = /^\s*(\w+)\s*=\s*/.exec(this.s.slice(this.i));
      if (!m) this.fail();
      this.i += m![0].length;
      o[m![1]] = this.value();
      this.eat(',');
    }
    return o;
  }
  private escape(): string {
    const e = this.s[++this.i];
    this.i++;
    return e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : e;
  }
  private string(q: string, format = false): string {
    this.i++;
    let out = '';
    while (this.i < this.s.length && this.s[this.i] !== q) {
      if (this.s[this.i] === '\\') out += this.escape();
      else if (format && this.s[this.i] === '{') {
        this.i++;
        out += text(this.value());
        if (!this.eat('}')) this.fail();
      } else out += this.s[this.i++];
    }
    this.i++;
    return out;
  }
  private template(): string {
    this.i++;
    let out = '';
    while (this.i < this.s.length && this.s[this.i] !== '`') {
      if (this.s[this.i] === '\\') out += this.escape();
      else if (this.s.startsWith('${', this.i)) {
        this.i += 2;
        out += text(this.value());
        if (!this.eat('}')) this.fail();
      } else out += this.s[this.i++];
    }
    this.i++;
    return out;
  }
  private object(): Value {
    this.i++;
    const o: Record<string, Value> = {};
    while (!this.eat('}')) {
      this.ws();
      const m = /^(?:'([^']*)'|"([^"]*)"|([A-Za-z_$][\w$]*))/.exec(this.s.slice(this.i));
      if (!m) this.fail();
      this.i += m![0].length;
      const k = m![1] ?? m![2] ?? m![3];
      o[k] = this.eat(':') ? this.value() : (this.scope.vars[k] ?? this.fail());
      if (!this.eat(',')) {
        if (!this.eat('}')) this.fail();
        break;
      }
    }
    return o;
  }
  private array(): Value {
    this.i++;
    const a: Value[] = [];
    while (!this.eat(']')) {
      a.push(this.value());
      if (!this.eat(',')) {
        if (!this.eat(']')) this.fail();
        break;
      }
    }
    return a;
  }
}

interface Scope {
  files: Files;
  vars: Record<string, Value>;
  defaults: Record<string, string>;
}

const text = (v: Value): string => (typeof v === 'string' ? v : v === null ? 'null' : typeof v === 'object' ? json(v) : String(v));
const json = (v: Value) => JSON.stringify(v);

function evaluate(src: string, scope: Scope): Value | undefined {
  try {
    return new Expr(src, scope).value();
  } catch (e) {
    if (e === UNKNOWN) return undefined;
    throw e;
  }
}

// ------------------------------------------------------------------ JavaScript

/** The index just after the bracket that closes the one at `open` (strings and comments skipped), or -1. */
export function closing(s: string, open: number): number {
  const pair: Record<string, string> = { '(': ')', '{': '}', '[': ']' };
  const stack: string[] = [];
  for (let i = open; i < s.length; i++) {
    const c = s[i];
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      for (i++; i < s.length && s[i] !== q; i++) if (s[i] === '\\') i++;
      continue;
    }
    if (c === '/' && s[i + 1] === '/') {
      i = s.indexOf('\n', i);
      if (i < 0) return -1;
      continue;
    }
    if (c === '/' && s[i + 1] === '*') {
      i = s.indexOf('*/', i) + 1;
      if (i < 1) return -1;
      continue;
    }
    if (pair[c]) stack.push(pair[c]);
    else if (c === stack[stack.length - 1]) {
      stack.pop();
      if (!stack.length) return i + 1;
    } else if (c === ')' || c === '}' || c === ']') return -1;
  }
  return -1;
}

/** A program Node.js refuses to load: brackets that don't match. */
function syntaxError(src: string): boolean {
  return closing(`(${src}\n)`, 0) !== src.length + 3;
}

/** What one request handler answers. */
function handler(code: string, scope: Scope): { status?: number; body: string } {
  // Whatever the second argument is called (`(q, r) => r.send(…)`), it is the response.
  const name = /^[^{]*?\(\s*\w+\s*,\s*(\w+)/.exec(code)?.[1];
  const body = name && name !== 'res' ? code.replace(new RegExp(`\\b${name}\\b(?=\\s*[.,)])`, 'g'), 'res') : code;
  const local: Scope = { ...scope, vars: { ...scope.vars } };
  constants(body, local, true);
  const thrown = /\bthrow new Error\(/.exec(body);
  const call = /\bres\s*(?:\.\s*(?:status|writeHead|set|type|header|setHeader)\([^)]*\)\s*;?\s*(?:res\s*)?)*\.\s*(send|json|end|sendStatus|render|sendFile)\(/.exec(body);
  if (thrown && (!call || thrown.index < call.index)) {
    const why = evaluate(body.slice(thrown.index + thrown[0].length), local);
    return { status: 500, body: `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${why === undefined ? 'Internal Server Error' : `Error: ${text(why)}`}</pre>\n</body>\n</html>\n` };
  }
  if (!call) return { status: 501, body: UNREAD };
  const st = /\.(?:status|writeHead|sendStatus)\(\s*(\d{3})/.exec(body.slice(call.index)) ?? /\.(?:status|writeHead)\(\s*(\d{3})/.exec(body.slice(0, call.index)) ?? /statusCode\s*=\s*(\d{3})/.exec(body.slice(0, call.index));
  const status = st ? { status: Number(st[1]) } : {};
  if (call[1] === 'sendStatus') return { ...status, body: Number(st?.[1]) === 200 ? 'OK' : `${st?.[1] ?? ''}` };
  const from = call.index + call[0].length;
  if (/^\s*\)/.test(body.slice(from))) return { ...status, body: '' };
  const v = evaluate(body.slice(from), local);
  if (v === undefined) return { status: 501, body: UNREAD };
  return { ...status, body: call[1] === 'json' || (typeof v === 'object' && v !== null) ? json(v) : text(v) };
}

/** `const x = …` lines whose value can be read. */
function constants(src: string, scope: Scope, any = false): void {
  for (const m of src.matchAll(/(^|\n|;|\{)([ \t]*)(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*/g)) {
    if (!any && m[2]) continue;
    const v = evaluate(src.slice(m.index! + m[0].length), scope);
    if (v !== undefined) scope.vars[m[3]] = v;
  }
}

const BUILTIN = new Set('assert buffer child_process cluster crypto dns events fs http http2 https net os path perf_hooks process querystring readline stream string_decoder timers tls url util v8 vm worker_threads zlib'.split(' '));

interface Pkg {
  name?: string;
  version?: string;
  main?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export function packageJson(files: Files): Pkg | undefined {
  try {
    return JSON.parse(files['package.json'] ?? '') as Pkg;
  } catch {
    return undefined;
  }
}

/** The process an npm start script runs: `node server.js`. */
export function nodeApp(files: Files, o: { root?: string; entry?: string } = {}): AppSpec {
  const root = o.root ?? '/opt/app-root/src';
  const pkg = packageJson(files) ?? {};
  const start = pkg.scripts?.start;
  const head = o.entry ? [] : ['', `> ${pkg.name ?? 'app'}@${pkg.version ?? '1.0.0'} start`, `> ${start ?? ''}`, ''];
  const crash = (logs: string[]): AppSpec => ({ logs: [...head, ...logs], exitCode: 1 });
  if (!o.entry && start === undefined) {
    if (!('server.js' in files)) return { logs: ['npm error Missing script: "start"', 'npm error', 'npm error To see a list of scripts, run:', 'npm error   npm run'], exitCode: 1 };
    head[2] = '> node server.js';
  }
  const entry = (o.entry ?? /\bnode\s+(?:--\S+\s+)*(\S+)/.exec(start ?? 'node server.js')?.[1] ?? pkg.main ?? 'index.js').replace(/^\.\//, '');
  const src = files[entry] ?? files[`${entry}.js`] ?? files[`${entry.replace(/\/$/, '')}/index.js`];
  const at = [`    at Module._compile (node:internal/modules/cjs/loader:1554:14)`, `    at Object..js (node:internal/modules/cjs/loader:1706:10)`, '    at node:internal/main/run_main_module:36:49'];
  if (src === undefined) return crash(['node:internal/modules/cjs/loader:1404', '  throw err;', '  ^', '', `Error: Cannot find module '${root}/${entry}'`, ...at, " {", "  code: 'MODULE_NOT_FOUND',", '  requireStack: []', '}', '', 'Node.js v22.16.0']);
  if (syntaxError(src)) return crash([`${root}/${entry}:${src.trimEnd().split('\n').length}`, src.trimEnd().split('\n').pop()!, '', 'SyntaxError: Unexpected end of input', ...at, '', 'Node.js v22.16.0']);
  const code = src.replace(/^#!.*/, '');
  for (const m of code.matchAll(/\brequire\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s+(?:[\w{},*\s]+from\s+)?['"]([^'"]+)['"]/gm)) {
    const mod = (m[1] ?? m[2]).replace(/^node:/, '');
    const known = mod.startsWith('.')
      ? ['', '.js', '.json', '/index.js'].some((x) => join(dirname(entry), mod) + x in files)
      : BUILTIN.has(mod.split('/')[0]) || (mod.startsWith('@') ? mod.split('/').slice(0, 2).join('/') : mod.split('/')[0]) in (pkg.dependencies ?? {});
    if (!known) return crash(['node:internal/modules/cjs/loader:1404', '  throw err;', '  ^', '', `Error: Cannot find module '${mod}'`, 'Require stack:', `- ${root}/${entry}`, ...at, ' {', "  code: 'MODULE_NOT_FOUND',", `  requireStack: [ '${root}/${entry}' ]`, '}', '', 'Node.js v22.16.0']);
  }
  const scope: Scope = { files, vars: {}, defaults: {} };
  constants(code, scope);
  const spec: AppSpec = { memMi: 48, cpuM: 2, process: o.entry ? `node ${entry}` : 'node ' + entry };
  // `if (!process.env.X) { console.error('…'); process.exit(1) }`
  for (const m of code.matchAll(/if\s*\(\s*!\s*process\.env\.([A-Za-z_]\w*)\s*\)\s*/g)) {
    const from = m.index! + m[0].length;
    const block = code[from] === '{' ? code.slice(from, closing(code, from)) : code.slice(from, code.indexOf('\n', from));
    if (!/process\.exit|throw/.test(block)) continue;
    (spec.requireEnv ??= []).push(m[1]);
    const say = /console\.(?:error|log)\(|new Error\(/.exec(block);
    const why = say && evaluate(block.slice(say.index + say[0].length), scope);
    spec.requireEnvMessage = [...head, why ? text(why) : `Error: ${m[1]} is not set`].join('\n');
  }
  const http: NonNullable<AppSpec['http']> = {};
  for (const m of code.matchAll(/(?:\(\s*['"](\/[^'"]*)['"]\s*,\s*)?\bexpress\.static\(\s*(?:path\.join\(\s*__dirname\s*,\s*)?['"]([^'"]+)['"]/g)) {
    const at = (m[1] ?? '').replace(/\/$/, '');
    const dir = m[2].replace(/^\.?\//, '').replace(/\/$/, '');
    for (const [f, content] of Object.entries(files)) {
      if (!f.startsWith(`${dir}/`)) continue;
      const p = at + f.slice(dir.length);
      http[p] = { body: content, raw: true };
      if (p.endsWith('/index.html')) http[p.slice(0, -10)] = { body: content, raw: true };
    }
  }
  for (const m of code.matchAll(/\b\w+\.(get|use|all)\(\s*(['"])([^'"]*)\2\s*,/g)) {
    const open = code.indexOf('(', m.index!);
    const end = closing(code, open);
    if (m[3].startsWith('/')) http[m[3]] ??= handler(code.slice(m.index! + m[0].length, end), scope);
  }
  const server = /createServer\(\s*(?:\w+\s*,\s*)?(?=\(|async|function|\w+\s*=>)/.exec(code);
  if (server && !Object.keys(http).length) Object.assign(http, bareServer(code.slice(server.index, closing(code, code.indexOf('(', server.index))), scope));
  const listen = /\.listen\(/.exec(code);
  if (!listen) return { ...spec, logs: head, exitCode: 0 };
  const args = code.slice(listen.index + listen[0].length);
  const port = evaluate(args, scope);
  const env = typeof port === 'string' ? /^\$\{(\w+)\}$/.exec(port)?.[1] : undefined;
  const n = env ? Number(scope.defaults[env] ?? 0) : Number(port);
  if (env) spec.portEnv = env;
  if (n) {
    spec.listen = [n];
    if (n < 1024) {
      // Only root (or a capability) may open a port below 1024.
      spec.needsRoot = [...head, 'node:events:497', "      throw er; // Unhandled 'error' event", '      ^', '', `Error: listen EACCES: permission denied 0.0.0.0:${n}`, '    at Server.setupListenHandle [as _listen2] (node:net:1915:21)', '', 'Node.js v22.16.0'];
    }
  }
  const boot: string[] = [];
  const startup = code.replace(/\b\w+\.(get|post|put|delete|use|all)\(\s*['"]/g, '\u0001$&').split('\u0001').map((part, i) => (i ? part.slice(Math.max(0, closing(part, part.indexOf('(')))) : part)).join('\n');
  for (const m of startup.matchAll(/console\.log\(/g)) {
    const before = startup.slice(0, m.index!);
    if (/createServer\([^]*$/.test(before) && !/\.listen\(/.test(before)) continue;
    const v = evaluate(startup.slice(m.index! + m[0].length), scope);
    if (v !== undefined) boot.push(...text(v).split('\n'));
  }
  return { ...spec, logs: [...head, ...boot], http, defaults: scope.defaults };
}

/** `http.createServer((req, res) => { if (req.url === '/x') {…} … res.end('…') })`. */
function bareServer(src: string, scope: Scope): NonNullable<AppSpec['http']> {
  const http: NonNullable<AppSpec['http']> = {};
  let rest = src;
  for (const m of src.matchAll(/if\s*\(\s*(?:req|request)\.url\s*===?\s*['"]([^'"]+)['"]\s*\)\s*\{/g)) {
    const open = m.index! + m[0].length - 1;
    const block = src.slice(open, closing(src, open));
    http[m[1]] = handler(block.replace(/\bresponse\b/g, 'res'), scope);
    rest = rest.replace(m[0].slice(0, -1) + block, '');
  }
  http['/'] ??= handler(rest.replace(/\bresponse\b/g, 'res'), scope);
  return http;
}

const dirname = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
function join(dir: string, rel: string): string {
  const out: string[] = [];
  for (const s of `${dir}/${rel}`.split('/')) {
    if (s === '..') out.pop();
    else if (s && s !== '.') out.push(s);
  }
  return out.join('/');
}

// ------------------------------------------------------------------ Python

export const requirements = (files: Files) => (files['requirements.txt'] ?? '').split('\n').map((l) => l.replace(/#.*/, '').trim()).filter(Boolean);

export function pythonApp(files: Files, o: { root?: string; entry?: string } = {}): AppSpec {
  const root = o.root ?? '/opt/app-root/src';
  const entry = o.entry ?? ['app.sh', 'wsgi.py', 'app.py'].find((f) => f in files) ?? (files['.s2i/environment'] ? /^APP_FILE=(.+)$/m.exec(files['.s2i/environment'])?.[1] : undefined);
  if (!entry || !(entry in files)) {
    if (o.entry) return { logs: [`python: can't open file '${root}/${o.entry}': [Errno 2] No such file or directory`], exitCode: 2 };
    return { logs: ["ERROR: don't know how to run your application.", 'Please set either APP_MODULE, APP_FILE or APP_SCRIPT environment variables, or create a file \'app.py\' to launch your application.'], exitCode: 1 };
  }
  let src = files[entry];
  const from = /^from (\w+) import (?:app|application)\b/m.exec(src);
  if (from && `${from[1]}.py` in files) src = files[`${from[1]}.py`] + '\n' + src;
  const deps = requirements(files).map((r) => r.split(/[=<>~![; ]/)[0].toLowerCase().replace(/_/g, '-'));
  for (const m of src.matchAll(/^(?:from|import)\s+(\w+)/gm)) {
    const local = `${m[1]}.py` in files || `${m[1]}/__init__.py` in files;
    const std = /^(os|sys|json|time|datetime|socket|logging|random|re|math|http|pathlib|typing|collections|functools|subprocess|threading|uuid|hashlib|base64)$/.test(m[1]);
    if (!local && !std && !deps.includes(m[1].toLowerCase().replace(/_/g, '-'))) return { logs: ['Traceback (most recent call last):', `  File "${root}/${entry}", line 1, in <module>`, `    ${m[0]}${m[0].startsWith('from') ? ' import …' : ''}`, `ModuleNotFoundError: No module named '${m[1]}'`], exitCode: 1 };
  }
  const scope: Scope = { files, vars: {}, defaults: {} };
  for (const m of src.matchAll(/^([A-Za-z_]\w*)\s*=\s*(.+)$/gm)) {
    const v = evaluate(m[2], scope);
    if (v !== undefined) scope.vars[m[1]] = v;
  }
  const http: NonNullable<AppSpec['http']> = {};
  for (const m of src.matchAll(/^@\w+\.(?:route|get)\(\s*(['"])([^'"]+)\1[^\n]*\)\s*\n(?:@[^\n]*\n)*def \w+\([^)]*\)[^\n]*:\n((?:[ \t]+[^\n]*\n?|\n)+)/gm)) {
    const local: Scope = { ...scope, vars: { ...scope.vars } };
    for (const a of m[3].matchAll(/^\s+([A-Za-z_]\w*)\s*=\s*(.+)$/gm)) {
      const v = evaluate(a[2], local);
      if (v !== undefined) local.vars[a[1]] = v;
    }
    const ret = /^\s+return\s+([^]+)/m.exec(m[3]);
    const v = ret ? evaluate(ret[1], local) : undefined;
    const status = /,\s*(\d{3})\s*$/m.exec(ret?.[1].split('\n')[0] ?? '')?.[1];
    http[m[2]] = v === undefined ? { status: 501, body: UNREAD } : { ...(status ? { status: Number(status) } : {}), body: typeof v === 'object' && v !== null ? json(v) + '\n' : text(v) };
  }
  const gunicorn = deps.includes('gunicorn') && !o.entry;
  const run = /\.run\(([^)]*(?:\([^)]*\)[^)]*)*)\)/.exec(src)?.[1] ?? '';
  const given = /port\s*=\s*([^]+)/.exec(run);
  const port = gunicorn ? 8080 : given ? evaluate(given[1], scope) : 5000;
  const env = typeof port === 'string' ? /^\$\{(\w+)\}$/.exec(port)?.[1] : undefined;
  const n = env ? Number(scope.defaults[env] ?? 5000) : Number(port ?? 5000);
  const logs = gunicorn
    ? [`---> Serving application with gunicorn (${entry.replace(/\.py$/, '')}) ...`, '[INFO] Starting gunicorn 23.0.0', '[INFO] Listening at: http://0.0.0.0:8080 (1)', '[INFO] Using worker: sync', '[INFO] Booting worker with pid: 21']
    : [...(o.entry ? [] : [`---> Running application from Python script (${entry}) ...`]), ` * Serving Flask app '${entry.replace(/\.py$/, '')}'`, ' * Debug mode: off', 'WARNING: This is a development server. Do not use it in a production deployment. Use a production WSGI server instead.', ' * Running on all addresses (0.0.0.0)', ` * Running on http://127.0.0.1:${n}`, 'Press CTRL+C to quit'];
  return { listen: [n], ...(env ? { portEnv: env } : {}), http, logs, defaults: scope.defaults, memMi: 34, cpuM: 1, process: gunicorn ? `gunicorn ${entry.replace(/\.py$/, '')} --bind=0.0.0.0:8080` : `python ${entry}` };
}

// ------------------------------------------------------------------ static sites

const HTTPD = ["AH00558: httpd: Could not reliably determine the server's fully qualified domain name, using {ip}. Set the 'ServerName' directive globally to suppress this message", '[mpm_event:notice] [pid 1:tid 1] AH00489: Apache/2.4.62 (Red Hat Enterprise Linux) OpenSSL/3.2.2 configured -- resuming normal operations', "[core:notice] [pid 1:tid 1] AH00094: Command line: 'httpd -D FOREGROUND'"];

export function staticSite(server: 'httpd' | 'nginx' | 'php', root: string): AppSpec {
  return { listen: server === 'httpd' ? [8080, 8443] : [8080], staticRoot: root, logs: server === 'nginx' ? ['---> Running nginx'] : HTTPD, memMi: server === 'nginx' ? 5 : 22, cpuM: 1, process: server === 'nginx' ? 'nginx: master process nginx -g daemon off;' : 'httpd -D FOREGROUND' };
}

// ------------------------------------------------------------------ packages that don't exist

const NPM = 'axios bcrypt body-parser chalk commander compression cookie-parser cors date-fns debug dotenv ejs eslint express fastify helmet ioredis jest jsonwebtoken koa lodash mocha moment mongoose morgan mysql2 next node-fetch nodemon passport pg pino prom-client react redis request semver sequelize socket.io supertest typescript uuid vite vitest webpack winston ws yargs zod'.split(' ');
const PIP = 'alembic boto3 celery click cryptography django fastapi flask gunicorn jinja2 kafka-python markupsafe numpy pandas pillow prometheus-client psycopg2 psycopg2-binary pydantic pymongo pytest python-dotenv pyyaml redis requests scikit-learn sqlalchemy starlette uvicorn werkzeug'.split(' ');

/** A package name one slip away from a well-known one: the registry doesn't have it. (Any other name is taken as real.) */
export function missingPackage(names: string[], registry: 'npm' | 'pypi'): string | undefined {
  const known = registry === 'npm' ? NPM : PIP;
  return names.find((n) => !known.includes(n) && known.some((k) => k.length > 3 && slip(n, k)));
}

/** One letter missing, added, changed or two swapped. */
function slip(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  const [x, y] = [a.slice(i), b.slice(i)];
  return x.slice(1) === y || x === y.slice(1) || x.slice(1) === y.slice(1) || (x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2));
}
