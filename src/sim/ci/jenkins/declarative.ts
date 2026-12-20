/**
 * Declarative Pipeline: the `pipeline { … }` model read from a parsed Jenkinsfile, validated the way the
 * pipeline-model-definition plugin does it (its error texts, every error at once, positions with a caret).
 */
import type { JenkinsParam } from './types';
import { Block, Expr, GroovyError, parseGroovy, Pos, Stmt } from './groovy';

export type Agent =
  | { kind: 'any' }
  | { kind: 'none' }
  | { kind: 'label'; label: string }
  | { kind: 'docker'; image: string; args?: string; label?: string; reuseNode?: boolean };

export type Cond =
  | { k: 'branch'; pattern: string; comparator?: string }
  | { k: 'environment'; name: string; value: string }
  | { k: 'expression'; block: Block }
  | { k: 'not'; c: Cond }
  | { k: 'allOf'; cs: Cond[] }
  | { k: 'anyOf'; cs: Cond[] }
  | { k: 'equals'; expected: Expr; actual: Expr }
  | { k: 'tag'; pattern: string }
  | { k: 'buildingTag' }
  | { k: 'changeRequest'; target?: string }
  | { k: 'triggeredBy'; cause: string };

export interface When {
  conds: Cond[];
  beforeAgent: boolean;
}

export const POST_CONDITIONS = ['always', 'changed', 'fixed', 'regression', 'aborted', 'success', 'unsuccessful', 'unstable', 'failure', 'notBuilt', 'cleanup'] as const;
export type PostCondition = (typeof POST_CONDITIONS)[number];
export type Post = Partial<Record<PostCondition, Block>>;

export interface EnvEntry {
  name: string;
  value: Expr;
  pos: Pos;
}

export interface Option {
  name: string;
  args: Record<string, Expr>;
  positional: Expr[];
  pos: Pos;
}

export interface Stage {
  name: string;
  pos: Pos;
  agent?: Agent;
  environment: EnvEntry[];
  when?: When;
  steps?: Block;
  stages?: Stage[];
  parallel?: Stage[];
  failFast?: boolean;
  post: Post;
  tools: { type: string; name: string }[];
  options: Option[];
}

export interface Pipeline {
  agent: Agent;
  environment: EnvEntry[];
  options: Option[];
  parameters: JenkinsParam[];
  triggers: string[];
  tools: { type: string; name: string }[];
  stages: Stage[];
  post: Post;
  /** Top-level statements before `pipeline { }` (`def version = '1.0'`). */
  prelude: Stmt[];
}

export interface CompileError {
  message: string;
  pos: Pos;
}

const TOP_SECTIONS = ['agent', 'environment', 'libraries', 'options', 'parameters', 'post', 'stages', 'tools', 'triggers'];
const STAGE_SECTIONS = ['agent', 'environment', 'failFast', 'input', 'options', 'parallel', 'post', 'stages', 'steps', 'tools', 'when', 'matrix'];
const AGENT_TYPES = ['any', 'docker', 'dockerfile', 'kubernetes', 'label', 'none', 'node'];
const CONDITIONALS = ['allOf', 'anyOf', 'branch', 'buildingTag', 'changeRequest', 'changelog', 'changeset', 'environment', 'equals', 'expression', 'isRestartedRun', 'not', 'tag', 'triggeredBy'];
const PARAM_TYPES = ['booleanParam', 'choice', 'credentials', 'file', 'text', 'password', 'run', 'string'];
const TRIGGER_TYPES = ['cron', 'githubPush', 'pollSCM', 'upstream'];
const OPTION_TYPES = ['buildDiscarder', 'checkoutToSubdirectory', 'disableConcurrentBuilds', 'disableResume', 'durabilityHint', 'newContainerPerStage', 'overrideIndexTriggers', 'parallelsAlwaysFailFast', 'preserveStashes', 'quietPeriod', 'rateLimitBuilds', 'retry', 'skipDefaultCheckout', 'skipStagesAfterUnstable', 'timeout', 'timestamps', 'ansiColor'];
const STAGE_OPTION_TYPES = ['checkoutToSubdirectory', 'retry', 'skipDefaultCheckout', 'timeout', 'timestamps'];
export const TOOL_TYPES = ['git', 'jdk', 'maven', 'nodejs', 'gradle'];

/** The parsed Jenkinsfile: a pipeline, or Jenkins' compile errors. */
export function compile(src: string, tools: Record<string, string> = {}): Pipeline | { errors: CompileError[] } {
  let prog: Block;
  try {
    prog = parseGroovy(src);
  } catch (e) {
    if (e instanceof GroovyError) return { errors: [{ message: e.message, pos: e.pos }] };
    throw e;
  }
  const errors: CompileError[] = [];
  const err = (message: string, pos: Pos) => errors.push({ message, pos });
  const prelude: Stmt[] = [];
  let pipe: Extract<Expr, { k: 'call' }> | null = null;
  for (const s of prog.stmts) {
    if (s.k === 'expr' && s.e.k === 'call' && s.e.callee.k === 'id' && s.e.callee.name === 'pipeline') {
      if (pipe) err('Only one pipeline { ... } block can be defined in a Jenkinsfile', s.pos);
      pipe = s.e;
    } else if (!pipe) prelude.push(s);
  }
  if (!pipe) {
    const node = prog.stmts.find((s) => s.k === 'expr' && s.e.k === 'call' && s.e.callee.k === 'id' && s.e.callee.name === 'node');
    return { errors: [{ message: node ? 'opsipelago: scripted pipelines (`node { … }`) are not simulated; write a declarative `pipeline { … }`' : 'opsipelago: no `pipeline { … }` block found (only declarative pipelines are simulated)', pos: prog.pos }] };
  }
  if (!pipe.closure) return { errors: [{ message: 'Missing required section "agent"', pos: pipe.pos }] };
  const sections = blockCalls(pipe.closure, err, (name) => `Undefined section "${name}"`, TOP_SECTIONS);
  const p: Pipeline = { agent: { kind: 'none' }, environment: [], options: [], parameters: [], triggers: [], tools: [], stages: [], post: {}, prelude };
  const agent = sections.get('agent');
  if (!agent) err('Missing required section "agent"', pipe.pos);
  else p.agent = readAgent(agent, err) ?? p.agent;
  const stages = sections.get('stages');
  if (!stages) err('Missing required section "stages"', pipe.pos);
  else p.stages = readStages(stages, err, tools);
  if (sections.get('environment')) p.environment = readEnv(sections.get('environment')!, err);
  if (sections.get('options')) p.options = readOptions(sections.get('options')!, err, OPTION_TYPES);
  if (sections.get('parameters')) p.parameters = readParams(sections.get('parameters')!, err);
  if (sections.get('triggers')) p.triggers = readTriggers(sections.get('triggers')!, err);
  if (sections.get('tools')) p.tools = readTools(sections.get('tools')!, err, tools);
  if (sections.get('post')) p.post = readPost(sections.get('post')!, err);
  // Duplicate stage names anywhere in the pipeline.
  const seen = new Set<string>();
  const walk = (list: Stage[]) => {
    for (const s of list) {
      if (seen.has(s.name)) err(`Duplicate stage name: "${s.name}"`, s.pos);
      seen.add(s.name);
      walk(s.stages ?? []);
      walk(s.parallel ?? []);
    }
  };
  walk(p.stages);
  errors.sort((a, b) => a.pos.line - b.pos.line || a.pos.col - b.pos.col);
  return errors.length ? { errors } : p;
}

type Call = Extract<Expr, { k: 'call' }>;
type Err = (message: string, pos: Pos) => void;

function calleeName(c: Call): string {
  return c.callee.k === 'id' ? c.callee.name : c.callee.k === 'prop' ? c.callee.name : '';
}

/** The calls in a section block, by name (the first of each); anything else is an error. */
function blockCalls(b: Block, err: Err, unknown: (name: string, pos: Pos) => string, allowed: string[]): Map<string, Call> {
  const out = new Map<string, Call>();
  for (const s of b.stmts) {
    const c = s.k === 'expr' && s.e.k === 'call' ? s.e : s.k === 'expr' && s.e.k === 'id' ? ({ k: 'call', callee: s.e, args: [], parens: false, pos: s.e.pos } as Call) : null;
    if (!c) {
      err(unknown(s.k === 'assign' && s.target.k === 'id' ? s.target.name : s.k, s.pos), s.pos);
      continue;
    }
    const name = calleeName(c);
    if (!allowed.includes(name)) {
      err(unknown(name, c.pos), c.pos);
      continue;
    }
    if (out.has(name)) err(`Multiple occurrences of the ${name} section`, c.pos);
    else out.set(name, c);
  }
  return out;
}

function stringish(e: Expr | undefined): string | null {
  if (!e) return null;
  if (e.k === 'str') return e.parts.map((p) => (typeof p === 'string' ? p : '')).join('');
  if (e.k === 'num' || e.k === 'bool') return String(e.v);
  return null;
}

function readAgent(c: Call, err: Err): Agent | null {
  const arg = c.args[0]?.value;
  if (arg && arg.k === 'id') {
    if (arg.name === 'any') return { kind: 'any' };
    if (arg.name === 'none') return { kind: 'none' };
    err(`Invalid agent type "${arg.name}" specified. Must be one of [${AGENT_TYPES.join(', ')}]`, arg.pos);
    return null;
  }
  if (!c.closure) {
    err(`No agent type specified. Must be one of [${AGENT_TYPES.join(', ')}]`, c.pos);
    return null;
  }
  const inner = c.closure.stmts.map((s) => (s.k === 'expr' && s.e.k === 'call' ? s.e : null));
  const first = inner[0];
  if (!first) {
    err(`No agent type specified. Must be one of [${AGENT_TYPES.join(', ')}]`, c.pos);
    return null;
  }
  const type = calleeName(first);
  if (!AGENT_TYPES.includes(type)) {
    err(`Invalid agent type "${type}" specified. Must be one of [${AGENT_TYPES.join(', ')}]`, first.pos);
    return null;
  }
  if (type === 'label') {
    const l = stringish(first.args[0]?.value);
    if (l === null) err('Expected a label', first.pos);
    return { kind: 'label', label: l ?? '' };
  }
  if (type === 'node') {
    const kv = closureArgs(first);
    return { kind: 'label', label: stringish(kv.label) ?? '' };
  }
  if (type === 'docker') {
    const direct = stringish(first.args[0]?.value);
    if (direct !== null && !first.args[0].name) return { kind: 'docker', image: direct };
    const kv = { ...closureArgs(first), ...Object.fromEntries(first.args.filter((a) => a.name).map((a) => [a.name!, a.value])) };
    const image = stringish(kv.image);
    if (image === null) {
      err('Missing required parameter: "image"', first.pos);
      return null;
    }
    return { kind: 'docker', image, args: stringish(kv.args) ?? undefined, label: stringish(kv.label) ?? undefined, reuseNode: kv.reuseNode?.k === 'bool' ? kv.reuseNode.v : undefined };
  }
  err(`opsipelago: agent type "${type}" is not simulated (use any, label, node or docker)`, first.pos);
  return null;
}

/** `{ image 'x'; args '-v …' }` → {image, args}. */
function closureArgs(c: Call): Record<string, Expr> {
  const out: Record<string, Expr> = {};
  for (const s of c.closure?.stmts ?? []) if (s.k === 'expr' && s.e.k === 'call' && s.e.args[0]) out[calleeName(s.e)] = s.e.args[0].value;
  return out;
}

function readEnv(c: Call, err: Err): EnvEntry[] {
  const out: EnvEntry[] = [];
  for (const s of c.closure?.stmts ?? []) {
    if (s.k !== 'assign' || s.target.k !== 'id') {
      err('Expected name=value pairs', s.pos);
      continue;
    }
    const v = s.value;
    const ok = v.k === 'str' || v.k === 'call' || (v.k === 'prop' && v.obj.k === 'call') || v.k === 'bin';
    if (!ok) {
      err('Environment variable values must either be single quoted, double quoted, or function calls.', v.pos);
      continue;
    }
    out.push({ name: s.target.name, value: v, pos: s.pos });
  }
  return out;
}

function readOptions(c: Call, err: Err, allowed: string[]): Option[] {
  const out: Option[] = [];
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : s.k === 'expr' && s.e.k === 'id' ? ({ k: 'call', callee: s.e, args: [], parens: false, pos: s.pos } as Call) : null;
    if (!call) {
      err('Options cannot be defined as maps', s.pos);
      continue;
    }
    const name = calleeName(call);
    if (!allowed.includes(name)) {
      err(`Invalid option type "${name}". Valid option types: [${allowed.join(', ')}]`, call.pos);
      continue;
    }
    out.push({ name, args: Object.fromEntries(call.args.filter((a) => a.name).map((a) => [a.name!, a.value])), positional: call.args.filter((a) => !a.name).map((a) => a.value), pos: call.pos });
  }
  return out;
}

function readParams(c: Call, err: Err): JenkinsParam[] {
  const out: JenkinsParam[] = [];
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : null;
    if (!call) {
      err('Expected a parameter definition', s.pos);
      continue;
    }
    const type = calleeName(call);
    if (!PARAM_TYPES.includes(type)) {
      err(`Invalid parameter type "${type}". Valid parameter types: [${PARAM_TYPES.join(', ')}]`, call.pos);
      continue;
    }
    const kv = Object.fromEntries(call.args.filter((a) => a.name).map((a) => [a.name!, a.value]));
    const name = stringish(kv.name);
    if (!name) {
      err(`Missing required parameter: "name"`, call.pos);
      continue;
    }
    const desc = stringish(kv.description) ?? undefined;
    if (type === 'booleanParam') out.push({ type: 'boolean', name, default: kv.defaultValue?.k === 'bool' ? String(kv.defaultValue.v) : 'false', description: desc });
    else if (type === 'choice') {
      const ch = kv.choices;
      const list = ch?.k === 'list' ? ch.items.map((x) => stringish(x) ?? '') : (stringish(ch) ?? '').split('\n');
      out.push({ type: 'choice', name, default: list[0] ?? '', choices: list, description: desc });
    } else if (type === 'string' || type === 'text' || type === 'password') out.push({ type, name, default: stringish(kv.defaultValue) ?? '', description: desc });
    else err(`opsipelago: ${type} parameters are not simulated`, call.pos);
  }
  return out;
}

function readTriggers(c: Call, err: Err): string[] {
  const out: string[] = [];
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : s.k === 'expr' && s.e.k === 'id' ? ({ k: 'call', callee: s.e, args: [], parens: false, pos: s.pos } as Call) : null;
    const name = call ? calleeName(call) : '';
    if (!call || !TRIGGER_TYPES.includes(name)) {
      err(`Invalid trigger type "${name || s.k}". Valid trigger types: [${TRIGGER_TYPES.join(', ')}]`, s.pos);
      continue;
    }
    out.push(name);
  }
  return out;
}

function readTools(c: Call, err: Err, configured: Record<string, string>): { type: string; name: string }[] {
  const out: { type: string; name: string }[] = [];
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : null;
    const type = call ? calleeName(call) : '';
    if (!call || !TOOL_TYPES.includes(type)) {
      err(`Invalid tool type "${type}". Valid tool types: [${TOOL_TYPES.join(', ')}]`, s.pos);
      continue;
    }
    const name = stringish(call.args[0]?.value) ?? '';
    if (type !== 'nodejs') {
      err(`opsipelago: only nodejs tools are simulated (Global Tool Configuration has no ${type} installations)`, call.pos);
      continue;
    }
    if (!(name in configured)) {
      const names = Object.keys(configured);
      err(`Tool type "${type}" does not have an install of "${name}" configured - did you mean "${closest(name, names) ?? 'null'}"?`, call.args[0]?.value.pos ?? call.pos);
      continue;
    }
    out.push({ type, name });
  }
  return out;
}

function closest(name: string, names: string[]): string | null {
  let best: string | null = null;
  let score = Infinity;
  for (const n of names) {
    const d = distance(name, n);
    if (d < score) {
      score = d;
      best = n;
    }
  }
  return best;
}

function distance(a: string, b: string): number {
  const dp = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) dp[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return dp[a.length][b.length];
}

function readPost(c: Call, err: Err): Post {
  const out: Post = {};
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : null;
    const name = call ? calleeName(call) : '';
    if (!call || !call.closure || !(POST_CONDITIONS as readonly string[]).includes(name)) {
      err(`The 'post' section can only contain build condition names with code blocks. Valid condition names are [${POST_CONDITIONS.join(', ')}]`, s.pos);
      continue;
    }
    out[name as PostCondition] = call.closure;
  }
  return out;
}

function readStages(c: Call, err: Err, tools: Record<string, string>): Stage[] {
  const out: Stage[] = [];
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : null;
    if (!call || calleeName(call) !== 'stage') {
      err('Expected a stage', s.pos);
      continue;
    }
    const st = readStage(call, err, tools);
    if (st) out.push(st);
  }
  if (!out.length && !(c.closure?.stmts.length ?? 0)) err('No stages specified', c.pos);
  return out;
}

function readStage(call: Call, err: Err, tools: Record<string, string>): Stage | null {
  const name = stringish(call.args[0]?.value);
  if (name === null) {
    err('Expected a stage', call.pos);
    return null;
  }
  const st: Stage = { name, pos: call.pos, environment: [], post: {}, tools: [], options: [] };
  if (!call.closure) {
    err(`Expected one of "steps", "stages", or "parallel" for stage "${name}"`, call.pos);
    return st;
  }
  const secs = blockCalls(call.closure, err, (n) => `Unknown stage section "${n}". Starting with version 0.5, steps in a stage must be in a ‘steps’ block.`, STAGE_SECTIONS);
  if (secs.get('agent')) st.agent = readAgent(secs.get('agent')!, err) ?? undefined;
  if (secs.get('environment')) st.environment = readEnv(secs.get('environment')!, err);
  if (secs.get('when')) st.when = readWhen(secs.get('when')!, err);
  if (secs.get('post')) st.post = readPost(secs.get('post')!, err);
  if (secs.get('tools')) st.tools = readTools(secs.get('tools')!, err, tools);
  if (secs.get('options')) st.options = readOptions(secs.get('options')!, err, STAGE_OPTION_TYPES);
  if (secs.get('failFast')) st.failFast = secs.get('failFast')!.args[0]?.value.k === 'bool' && (secs.get('failFast')!.args[0].value as { v: boolean }).v;
  if (secs.get('input')) err('opsipelago: `input` (waiting for a person to approve) is not simulated', secs.get('input')!.pos);
  if (secs.get('matrix')) err('opsipelago: `matrix` stages are not simulated', secs.get('matrix')!.pos);
  const kinds = ['steps', 'stages', 'parallel'].filter((k) => secs.has(k));
  if (!kinds.length && !secs.has('matrix')) err(`Expected one of "steps", "stages", or "parallel" for stage "${name}"`, call.pos);
  else if (kinds.length > 1) err(`Only one of "matrix", "parallel", "stages", or "steps" allowed for stage "${name}"`, call.pos);
  if (secs.get('steps')) {
    const b = secs.get('steps')!.closure;
    if (!b || !b.stmts.length) err('No steps specified for branch', secs.get('steps')!.pos);
    else st.steps = b;
  }
  if (secs.get('stages')) st.stages = readStages(secs.get('stages')!, err, tools);
  if (secs.get('parallel')) st.parallel = readStages(secs.get('parallel')!, err, tools);
  return st;
}

function readWhen(c: Call, err: Err): When {
  const w: When = { conds: [], beforeAgent: false };
  for (const s of c.closure?.stmts ?? []) {
    const call = s.k === 'expr' && s.e.k === 'call' ? s.e : null;
    if (call && calleeName(call) === 'beforeAgent') {
      w.beforeAgent = call.args[0]?.value.k === 'bool' && (call.args[0].value as { v: boolean }).v;
      continue;
    }
    if (call && (calleeName(call) === 'beforeInput' || calleeName(call) === 'beforeOptions')) continue;
    const cond = readCond(s, err);
    if (cond) w.conds.push(cond);
  }
  if (!(c.closure?.stmts.length ?? 0)) err('Empty when closure, remove the property or add some content.', c.pos);
  return w;
}

function readCond(s: Stmt, err: Err): Cond | null {
  const call = s.k === 'expr' && s.e.k === 'call' ? s.e : s.k === 'expr' && s.e.k === 'id' ? ({ k: 'call', callee: s.e, args: [], parens: false, pos: s.pos } as Call) : null;
  const name = call ? calleeName(call) : '';
  if (!call || !CONDITIONALS.includes(name)) {
    err(`Unknown conditional ${name || s.k}. Valid conditionals are: ${CONDITIONALS.join(', ')}`, s.pos);
    return null;
  }
  const kv = Object.fromEntries(call.args.filter((a) => a.name).map((a) => [a.name!, a.value]));
  const first = call.args.find((a) => !a.name)?.value;
  const inner = () => (call.closure?.stmts ?? []).map((x) => readCond(x, err)).filter((x): x is Cond => !!x);
  switch (name) {
    case 'branch': {
      const pattern = stringish(first ?? kv.pattern);
      if (pattern === null) {
        err('Missing required parameter: "pattern"', call.pos);
        return null;
      }
      return { k: 'branch', pattern, comparator: stringish(kv.comparator) ?? undefined };
    }
    case 'tag':
      return { k: 'tag', pattern: stringish(first ?? kv.pattern) ?? '*' };
    case 'environment': {
      const n = stringish(kv.name);
      const v = stringish(kv.value);
      if (n === null || v === null) {
        err(`Missing required parameter: "${n === null ? 'name' : 'value'}"`, call.pos);
        return null;
      }
      return { k: 'environment', name: n, value: v };
    }
    case 'expression':
      if (!call.closure) {
        err('Missing required parameter: "expression"', call.pos);
        return null;
      }
      return { k: 'expression', block: call.closure };
    case 'not': {
      const cs = inner();
      if (cs.length !== 1) {
        err('Multiple conditions found in "not" block. "not" must only contain a single condition', call.pos);
        return null;
      }
      return { k: 'not', c: cs[0] };
    }
    case 'allOf':
    case 'anyOf':
      return { k: name, cs: inner() };
    case 'equals':
      if (!kv.expected || !kv.actual) {
        err(`Missing required parameter: "${kv.expected ? 'actual' : 'expected'}"`, call.pos);
        return null;
      }
      return { k: 'equals', expected: kv.expected, actual: kv.actual };
    case 'buildingTag':
      return { k: 'buildingTag' };
    case 'changeRequest':
      return { k: 'changeRequest', target: stringish(kv.target) ?? undefined };
    case 'triggeredBy':
      return { k: 'triggeredBy', cause: stringish(first ?? kv.cause) ?? '' };
  }
  err(`opsipelago: the \`${name}\` condition is not simulated`, call.pos);
  return null;
}

/** Jenkins' text for compile errors: each with the source line and a caret, then the count. */
export function formatErrors(errors: CompileError[], src: string): string[] {
  const lines = src.split('\n');
  const out: string[] = [];
  for (const e of errors) {
    const text = lines[e.pos.line - 1] ?? '';
    out.push(`WorkflowScript: ${e.pos.line}: ${e.message} @ line ${e.pos.line}, column ${e.pos.col}.`);
    out.push(`   ${text}`, `   ${' '.repeat(Math.max(0, e.pos.col - 1))}^`, '');
  }
  out.push(`${errors.length} error${errors.length === 1 ? '' : 's'}`);
  return out;
}

/** `when { branch 'release-*' }`: Ant-style patterns (`*`, `?`), or REGEXP / EQUALS comparators. */
export function branchMatches(pattern: string, branch: string, comparator = 'GLOB'): boolean {
  if (comparator === 'EQUALS') return pattern === branch;
  if (comparator === 'REGEXP') return new RegExp(`^(?:${pattern})$`).test(branch);
  const re = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*\*/g, '\0').replace(/\*/g, '[^/]*').replace(/\?/g, '.').replace(/\0/g, '.*');
  return new RegExp(`^${re}$`).test(branch);
}
