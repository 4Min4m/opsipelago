/**
 * Running one Jenkins build: the declarative pipeline on agents (runner machines that share the host's
 * remotes, forge and registry), stage by stage, with Jenkins' console log (`[Pipeline] …` lines, `+ cmd`
 * traces, errors at the end), credentials binding and masking, workspaces kept between builds.
 */
import type { SimState } from '../../state';
import { commitTree } from '../../git/repo';
import { blobText } from '../../git/ops';
import { joinPath } from '../../vfs/path';
import { collectFiles, makeRunner, Runner, writeFiles } from '../runner';
import { Agent, branchMatches, compile, Cond, EnvEntry, formatErrors, Option, Pipeline, Post, PostCondition, Stage } from './declarative';
import { Arg, Block, Expr, evaluate, GroovyRuntimeError, Interp, ReturnSignal, runBlock, Scope, str, truthy, Value } from './groovy';
import { BUILT_IN, displayName, nodeLabels, pickNode, workspacePath } from './nodes';
import type { BuildResult, JenkinsBuild, JenkinsCredential, JenkinsJob, JenkinsNode, JenkinsState, QueueItem, StageStatus } from './types';

/** The build waits for an agent; it runs again from the start once one is free. */
class WaitSignal {
  constructor(public why: string) {}
}

/** A failing step: the message is printed as `ERROR: …` at the end of the log. */
class StepError extends Error {
  constructor(
    message: string,
    public result: BuildResult = 'FAILURE',
    /** Printed as is (an exception), not as `ERROR: …`. */
    public raw = false,
  ) {
    super(message);
  }
}

const RANK: Record<BuildResult, number> = { SUCCESS: 0, UNSTABLE: 1, FAILURE: 2, NOT_BUILT: 3, ABORTED: 4 };
const worse = (a: BuildResult, b: BuildResult): BuildResult => (RANK[b] > RANK[a] ? b : a);

/** Steps Jenkins lists in its NoSuchMethodError (the core and common plugins). */
const KNOWN_STEPS = ['archiveArtifacts', 'bat', 'build', 'catchError', 'checkout', 'cleanWs', 'deleteDir', 'dir', 'echo', 'emailext', 'error', 'fileExists', 'git', 'input', 'isUnix', 'junit', 'mail', 'node', 'pwd', 'readFile', 'retry', 'script', 'sh', 'sleep', 'stage', 'stash', 'timeout', 'tool', 'unstable', 'unstash', 'waitUntil', 'warnError', 'withCredentials', 'withEnv', 'writeFile', 'ws'];
const NOT_SIMULATED = ['bat', 'build', 'emailext', 'input', 'mail', 'node', 'slackSend', 'sshagent', 'waitUntil', 'ws', 'parallel', 'stage', 'tool', 'docker', 'kubernetesDeploy', 'publishHTML'];

export interface Target {
  job: JenkinsJob;
  /** `shop` or `shop/main`. */
  fullName: string;
  /** URL path of the job: `job/shop/` or `job/shop/job/main/`. */
  urlPath: string;
  /** Multibranch parent (its repo and Jenkinsfile path). */
  parent?: JenkinsJob;
}

interface NodeCtx {
  node: JenkinsNode;
  runner: Runner;
  ws: string;
  /** The node's Node.js (the agent's own, a `tools` install or a docker image's). */
  nodeVersion?: string;
  dockerImage?: string;
}

interface Ctx {
  host: SimState;
  j: JenkinsState;
  t: Target;
  build: JenkinsBuild;
  pipeline: Pipeline;
  log: string[];
  /** Secret values to mask. */
  secrets: string[];
  /** Environment names bound to credentials (for the interpolation warning). */
  credVars: Set<string>;
  /** Environment layers, outermost first. */
  env: Record<string, string>[];
  /** Variables assigned without `def` in the Jenkinsfile (the script binding). */
  globals: Map<string, Value>;
  node?: NodeCtx;
  /** `dir()` stack, relative to the workspace. */
  dirs: string[];
  result: BuildResult;
  errors: string[];
  stashes: Record<string, Record<string, string>>;
  clock: number;
  scm?: { url: string; sha: string; branchLabel: string };
  skipDefaultCheckout: boolean;
  /** The build's previous completed result (for post `changed`, `fixed`, `regression`). */
  previous?: BuildResult;
  /** The stage being run (its status can be set by catchError / unstable). */
  stageResult?: { v: BuildResult };
  touched?: Set<string>;
}

// ------------------------------------------------------------------ entry point

/** Where the Jenkinsfile comes from for this job: inline, or a file in a hosted repository at a commit. */
function jenkinsfile(host: SimState, t: Target, item: QueueItem): { src: string; from?: string } | { error: string } {
  const def = t.job.definition;
  if (def?.kind === 'script') return { src: def.script };
  if (def?.kind === 'scm') {
    const remote = host.git?.remotes[def.repo];
    const sha = item.sha;
    if (!remote || !sha) return { error: `ERROR: Error cloning remote repo 'origin'\nhudson.plugins.git.GitException: Command "git fetch --tags --force --progress -- ${def.repo} +refs/heads/*:refs/remotes/origin/*" returned status code 128:\nstdout: \nstderr: remote: Repository not found.\nfatal: repository '${def.repo}/' not found` };
    const path = t.parent?.scriptPath ?? def.scriptPath;
    const entry = commitTree(remote, sha)[path];
    if (!entry) return { error: t.parent ? `ERROR: ${path} not found` : `ERROR: Unable to find ${path} from git ${def.repo}` };
    return { src: blobText(remote, entry.sha), from: t.parent ? `Obtained ${path} from ${sha}` : `Obtained ${path} from git ${def.repo}` };
  }
  return { error: 'ERROR: The pipeline has no definition (configure a script or an SCM)' };
}

/** Run (or re-run, after waiting for an agent) the build `number` of a job for a queue item. */
export function runBuild(host: SimState, j: JenkinsState, t: Target, item: QueueItem, number: number): JenkinsBuild {
  const start = Math.max(item.notBefore, item.queuedAt);
  const build: JenkinsBuild = { number, cause: item.cause, queuedAt: item.queuedAt, startedAt: start, durationMs: 0, result: null, params: {}, log: [], stages: [], artifacts: {}, sha: item.sha, branch: item.branch };
  const log = build.log;
  log.push(item.cause);
  const src = jenkinsfile(host, t, item);
  const finish = (result: BuildResult, clock: number) => {
    build.result = result;
    build.durationMs = Math.max(1000, clock - start);
    build.log.push(`Finished: ${result}`);
    return build;
  };
  if ('error' in src) {
    log.push(...src.error.split('\n'));
    return finish('FAILURE', start + 1000);
  }
  if (src.from) log.push(src.from);
  const compiled = compile(src.src, j.tools);
  if ('errors' in compiled) {
    log.push('org.codehaus.groovy.control.MultipleCompilationErrorsException: startup failed:', ...formatErrors(compiled.errors, src.src), '', '\tat org.codehaus.groovy.control.ErrorCollector.failIfErrors(ErrorCollector.java:309)', '\tat org.codehaus.groovy.control.CompilationUnit.applyToPrimaryClassNodes(CompilationUnit.java:1107)', '\tat org.codehaus.groovy.control.CompilationUnit.doPhaseOperation(CompilationUnit.java:624)', '\tat org.jenkinsci.plugins.workflow.cps.CpsFlowExecution.parseScript(CpsFlowExecution.java:574)', '\tat org.jenkinsci.plugins.workflow.cps.CpsFlowExecution.start(CpsFlowExecution.java:526)', '\tat hudson.model.ResourceController.execute(ResourceController.java:101)', '\tat hudson.model.Executor.run(Executor.java:446)');
    return finish('FAILURE', start + 1000);
  }
  const p = compiled;
  // The Jenkinsfile's parameters and triggers become the job's (from this build on).
  t.job.params = p.parameters;
  t.job.declaredTriggers = p.triggers;
  const params: Record<string, string> = {};
  for (const prm of p.parameters) params[prm.name] = item.params[prm.name] ?? prm.default;
  build.params = params;
  const previous = [...t.job.builds].reverse().find((b) => b.number < number && b.result)?.result ?? undefined;
  const ctx: Ctx = {
    host,
    j,
    t,
    build,
    pipeline: p,
    log,
    secrets: [],
    credVars: new Set(),
    env: [baseEnv(j, t, number, params)],
    globals: new Map(),
    dirs: [],
    result: 'SUCCESS',
    errors: [],
    stashes: {},
    clock: start,
    skipDefaultCheckout: p.options.some((o) => o.name === 'skipDefaultCheckout'),
    previous,
  };
  if (t.job.definition?.kind === 'scm' && item.sha) ctx.scm = { url: t.job.definition.repo, sha: item.sha, branchLabel: t.parent ? t.job.source?.pr ? `PR-${t.job.source.pr.number}` : t.job.source?.branch ?? 'main' : `refs/remotes/origin/${item.branch ?? 'main'}` };
  if (p.triggers.includes('cron')) log.push('opsipelago: cron triggers are not simulated (builds start on a push or by hand)');
  log.push('[Pipeline] Start of Pipeline');
  try {
    const scope: Scope = { vars: new Map() };
    try {
      for (const s of p.prelude) runBlock({ stmts: [s], pos: s.pos, end: s.pos }, scope, interp(ctx));
    } catch (e) {
      fail(ctx, e);
    }
    if (ctx.result === 'SUCCESS') runTop(ctx, scope);
  } catch (e) {
    if (e instanceof WaitSignal) {
      log.push('Still waiting to schedule task', e.why);
      build.waiting = e.why;
      build.result = null;
      build.durationMs = 0;
      return build;
    }
    throw e;
  }
  log.push('[Pipeline] End of Pipeline');
  for (const e of ctx.errors) log.push(...e.split('\n'));
  if (t.parent) log.push('GitHub has been notified of this commit’s build result');
  build.log = log.map((l) => maskLine(l, ctx.secrets));
  return finish(ctx.result, ctx.clock);
}

function baseEnv(j: JenkinsState, t: Target, n: number, params: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {
    BUILD_NUMBER: String(n),
    BUILD_ID: String(n),
    BUILD_DISPLAY_NAME: `#${n}`,
    JOB_NAME: t.fullName,
    JOB_BASE_NAME: t.fullName.split('/').pop()!,
    BUILD_TAG: `jenkins-${t.fullName.replace(/\//g, '-')}-${n}`,
    JENKINS_URL: j.url,
    BUILD_URL: `${j.url}${t.urlPath}${n}/`,
    JOB_URL: `${j.url}${t.urlPath}`,
    EXECUTOR_NUMBER: '0',
    ...params,
  };
  const src = t.job.source;
  if (src) {
    env.BRANCH_NAME = src.pr ? `PR-${src.pr.number}` : src.branch;
    if (src.pr) {
      env.CHANGE_ID = String(src.pr.number);
      env.CHANGE_TARGET = src.pr.base;
      env.CHANGE_BRANCH = src.pr.head;
      env.CHANGE_TITLE = src.pr.title;
    }
  }
  return env;
}

function maskLine(line: string, secrets: string[]): string {
  let out = line;
  for (const s of [...secrets].filter((x) => x.length >= 3).sort((a, b) => b.length - a.length)) out = out.split(s).join('****');
  return out;
}

function currentEnv(ctx: Ctx): Record<string, string> {
  return Object.assign({}, ...ctx.env);
}

function withLayer<T>(ctx: Ctx, layer: Record<string, string>, fn: () => T): T {
  ctx.env.push(layer);
  try {
    return fn();
  } finally {
    ctx.env.pop();
  }
}

/** Record a failure: the build's result, and the error printed at the end of the log. */
function fail(ctx: Ctx, e: unknown, stageResult?: { v: BuildResult }): void {
  if (e instanceof WaitSignal || e instanceof ReturnSignal) throw e;
  if (e instanceof StepError) {
    ctx.result = worse(ctx.result, e.result);
    if (stageResult) stageResult.v = worse(stageResult.v, e.result);
    ctx.errors.push(e.raw ? e.message : `ERROR: ${e.message}`);
    return;
  }
  if (e instanceof GroovyRuntimeError) {
    ctx.result = worse(ctx.result, 'FAILURE');
    if (stageResult) stageResult.v = worse(stageResult.v, 'FAILURE');
    ctx.errors.push(e.message);
    return;
  }
  throw e;
}

// ------------------------------------------------------------------ top level and stages

function runTop(ctx: Ctx, scope: Scope): void {
  const p = ctx.pipeline;
  const inside = () =>
    withEnvironment(ctx, p.environment, scope, () => {
      withTools(ctx, p.tools, () => {
        try {
          withOptions(ctx, p.options, scope, () => {
            for (const st of p.stages) runStage(ctx, st, scope);
          });
        } catch (e) {
          fail(ctx, e);
        }
        runPost(ctx, p.post, scope, 'Declarative: Post Actions', ctx.result, true);
      });
    });
  if (p.agent.kind === 'none') inside();
  else withAgent(ctx, p.agent, inside);
}

/** `environment { }`: plain values and `credentials('id')` bindings, each able to use the ones before it. */
function withEnvironment(ctx: Ctx, entries: EnvEntry[], scope: Scope, fn: () => void): void {
  if (!entries.length) return fn();
  const layer: Record<string, string> = {};
  const credLayer: Record<string, string> = {};
  const masks: string[] = [];
  try {
    for (const e of entries) {
      const cred = credentialsCall(e.value);
      if (cred !== null) {
        const id = str(evaluate(cred, scope, interp(ctx)));
        const c = ctx.j.credentials[id];
        if (!c) throw new StepError(`${id}`);
        Object.assign(credLayer, bindEnvCredential(ctx, c, e.name));
        masks.push(e.name);
        continue;
      }
      const v = withLayer(ctx, { ...layer, ...credLayer }, () => str(evaluate(e.value, scope, interp(ctx))));
      layer[e.name] = v;
    }
  } catch (err) {
    fail(ctx, err);
    return;
  }
  ctx.log.push('[Pipeline] withEnv', '[Pipeline] {');
  withLayer(ctx, layer, () => {
    if (masks.length) {
      ctx.log.push('[Pipeline] withCredentials', `Masking supported pattern matches of ${masks.map((m) => `$${m}`).join(' or ')}`, '[Pipeline] {');
      withLayer(ctx, credLayer, fn);
      ctx.log.push('[Pipeline] }', '[Pipeline] // withCredentials');
    } else fn();
  });
  ctx.log.push('[Pipeline] }', '[Pipeline] // withEnv');
}

function credentialsCall(e: Expr): Expr | null {
  if (e.k === 'call' && e.callee.k === 'id' && e.callee.name === 'credentials' && e.args[0]) return e.args[0].value;
  return null;
}

/** `X = credentials('id')`: X (+ X_USR / X_PSW for a username and password, a file path for a file). */
function bindEnvCredential(ctx: Ctx, c: JenkinsCredential, name: string): Record<string, string> {
  ctx.credVars.add(name);
  switch (c.kind) {
    case 'secretText':
      ctx.secrets.push(c.secret);
      return { [name]: c.secret };
    case 'usernamePassword':
      ctx.secrets.push(c.password, `${c.username}:${c.password}`);
      ctx.credVars.add(name).add(`${name}_PSW`);
      return { [name]: `${c.username}:${c.password}`, [`${name}_USR`]: c.username, [`${name}_PSW`]: c.password };
    case 'file':
      return { [name]: secretFile(ctx, c.fileName, c.content) };
    case 'sshKey':
      return { [name]: secretFile(ctx, 'private_key', c.privateKey), [`${name}_USR`]: c.username };
  }
}

/** Secret files live next to the workspace (`…/shop@tmp/secretFiles/<id>/name`). */
function secretFile(ctx: Ctx, fileName: string, content: string): string {
  const base = ctx.node ? `${ctx.node.ws}@tmp` : '/tmp';
  const dir = `${base}/secretFiles/${hex(ctx, 8)}-${hex(ctx, 4)}`;
  if (ctx.node) {
    ctx.node.runner.vfs.mkdir(dir, { parents: true });
    ctx.node.runner.vfs.writeFile(`${dir}/${fileName}`, content);
  }
  return `${dir}/${fileName}`;
}

let hexSeq = 0;
function hex(ctx: Ctx, n: number): string {
  hexSeq = (hexSeq + 0x9e3779b1 + ctx.build.number * 7919 + ctx.log.length) >>> 0;
  return hexSeq.toString(16).padStart(8, '0').repeat(2).slice(0, n);
}

function withTools(ctx: Ctx, tools: { type: string; name: string }[], fn: () => void): void {
  if (!tools.length) return fn();
  const saved = ctx.node?.nodeVersion;
  for (const tl of tools) {
    ctx.log.push('[Pipeline] tool');
    if (ctx.node) ctx.node.nodeVersion = ctx.j.tools[tl.name];
  }
  ctx.log.push('[Pipeline] envVarsForTool', '[Pipeline] withEnv', '[Pipeline] {');
  try {
    fn();
  } finally {
    if (ctx.node) ctx.node.nodeVersion = saved;
    ctx.log.push('[Pipeline] }', '[Pipeline] // withEnv');
  }
}

function stageOpen(ctx: Ctx, name: string): number {
  ctx.log.push('[Pipeline] stage', `[Pipeline] { (${name})`);
  return ctx.log.length;
}

function stageClose(ctx: Ctx, name: string, status: StageStatus, from: number, startedAt: number, parent?: string): void {
  ctx.build.stages.push({ name, status, startedAt, durationMs: Math.max(0, ctx.clock - startedAt), logFrom: from, logTo: ctx.log.length, parent });
  ctx.log.push('[Pipeline] }', '[Pipeline] // stage');
}

const STATUS: Record<BuildResult, StageStatus> = { SUCCESS: 'SUCCESS', UNSTABLE: 'UNSTABLE', FAILURE: 'FAILED', ABORTED: 'ABORTED', NOT_BUILT: 'NOT_EXECUTED' };

function runStage(ctx: Ctx, st: Stage, scope: Scope, parent?: string): void {
  const startedAt = ctx.clock;
  const from = stageOpen(ctx, st.name);
  const skipUnstable = ctx.pipeline.options.some((o) => o.name === 'skipStagesAfterUnstable');
  if (ctx.result === 'FAILURE' || ctx.result === 'ABORTED' || (ctx.result === 'UNSTABLE' && skipUnstable)) {
    ctx.log.push(`Stage "${st.name}" skipped due to earlier failure(s)`, '[Pipeline] getContext');
    return stageClose(ctx, st.name, 'NOT_EXECUTED', from, startedAt, parent);
  }
  const stageResult = { v: 'SUCCESS' as BuildResult };
  const savedStage = ctx.stageResult;
  ctx.stageResult = stageResult;
  let skipped = false;
  const body = () => {
    if (st.when) {
      let ok: boolean;
      try {
        ok = whenHolds(ctx, st.when.conds, scope);
      } catch (e) {
        fail(ctx, e, stageResult);
        return;
      }
      if (!ok) {
        ctx.log.push(`Stage "${st.name}" skipped due to when conditional`, '[Pipeline] getContext');
        skipped = true;
        return;
      }
    }
    withEnvironment(ctx, st.environment, scope, () =>
      withTools(ctx, st.tools, () => {
        try {
          withOptions(ctx, st.options, scope, () => {
            if (st.steps) runSteps(ctx, st.steps, scope);
            for (const s of st.stages ?? []) runStage(ctx, s, scope, st.name);
            if (st.parallel?.length) runParallel(ctx, st.parallel, scope, st.name);
          });
        } catch (e) {
          fail(ctx, e, stageResult);
        }
        runPost(ctx, st.post, scope, null, stageResult.v, false, stageResult);
      }),
    );
  };
  // `when { beforeAgent true }` decides before the agent is allocated; otherwise the agent comes first.
  if (st.agent && st.when?.beforeAgent) {
    let ok = true;
    try {
      ok = whenHolds(ctx, st.when.conds, scope);
    } catch (e) {
      fail(ctx, e, stageResult);
      ok = false;
    }
    if (!ok) {
      if (stageResult.v === 'SUCCESS') ctx.log.push(`Stage "${st.name}" skipped due to when conditional`, '[Pipeline] getContext');
      ctx.stageResult = savedStage;
      return stageClose(ctx, st.name, stageResult.v === 'SUCCESS' ? 'SKIPPED' : STATUS[stageResult.v], from, startedAt, parent);
    }
    const when = st.when;
    st = { ...st, when: undefined };
    withAgent(ctx, st.agent!, body);
    st = { ...st, when };
  } else if (st.agent) withAgent(ctx, st.agent, body);
  else body();
  ctx.stageResult = savedStage;
  stageClose(ctx, st.name, skipped ? 'SKIPPED' : STATUS[stageResult.v], from, startedAt, parent);
}

function runParallel(ctx: Ctx, branches: Stage[], scope: Scope, parent: string): void {
  ctx.log.push('[Pipeline] parallel');
  for (const b of branches) ctx.log.push(`[Pipeline] { (Branch: ${b.name})`);
  // Branches run one after another here; Jenkins interleaves their lines.
  const result = ctx.result;
  let combined: BuildResult = result;
  // The parent stage shows its worst branch (an UNSTABLE test branch makes it UNSTABLE too).
  let branchesWorst: BuildResult = 'SUCCESS';
  const back: Partial<Record<StageStatus, BuildResult>> = { UNSTABLE: 'UNSTABLE', FAILED: 'FAILURE', ABORTED: 'ABORTED' };
  for (const b of branches) {
    ctx.result = result;
    runStage(ctx, b, scope, parent);
    combined = worse(combined, ctx.result);
    const rec = ctx.build.stages[ctx.build.stages.length - 1];
    if (rec && back[rec.status]) branchesWorst = worse(branchesWorst, back[rec.status]!);
    ctx.log.push('[Pipeline] }');
  }
  ctx.result = combined;
  ctx.log.push('[Pipeline] // parallel');
  if (ctx.stageResult) ctx.stageResult.v = worse(ctx.stageResult.v, branchesWorst);
}

/** `options { timeout(…); retry(…) }` of a stage or of the whole pipeline. */
function withOptions(ctx: Ctx, options: Option[], scope: Scope, fn: () => void): void {
  const ev = (e: Expr) => evaluate(e, scope, interp(ctx));
  const retry = options.find((o) => o.name === 'retry');
  const timeout = options.find((o) => o.name === 'timeout');
  const run = () => (timeout ? timeoutBlock(ctx, Object.fromEntries(Object.entries(timeout.args).map(([k, v]) => [k, ev(v)])), timeout.positional.map(ev), fn) : fn());
  if (!retry) return void run();
  retryBlock(ctx, Number(retry.positional[0] ? ev(retry.positional[0]) : 1), run);
}

function whenHolds(ctx: Ctx, conds: Cond[], scope: Scope): boolean {
  return conds.every((c) => cond(ctx, c, scope));
}

function cond(ctx: Ctx, c: Cond, scope: Scope): boolean {
  const env = currentEnv(ctx);
  switch (c.k) {
    case 'branch': {
      // Only multibranch jobs know their branch: in a plain pipeline job BRANCH_NAME is not set.
      const b = env.BRANCH_NAME;
      if (!b || ctx.t.job.source?.pr) return false;
      return branchMatches(c.pattern, b, c.comparator);
    }
    case 'environment':
      return env[c.name] === c.value;
    case 'expression': {
      try {
        return truthy(runBlock(c.block, { vars: new Map(), parent: scope }, interp(ctx)));
      } catch (e) {
        if (e instanceof ReturnSignal) return truthy(e.value);
        throw e;
      }
    }
    case 'not':
      return !cond(ctx, c.c, scope);
    case 'allOf':
      return c.cs.every((x) => cond(ctx, x, scope));
    case 'anyOf':
      return c.cs.some((x) => cond(ctx, x, scope));
    case 'equals':
      return str(evaluate(c.expected, scope, interp(ctx))) === str(evaluate(c.actual, scope, interp(ctx)));
    case 'tag':
    case 'buildingTag':
      return false;
    case 'changeRequest':
      return !!ctx.t.job.source?.pr && (!c.target || ctx.t.job.source.pr.base === c.target);
    case 'triggeredBy': {
      const cause = ctx.build.cause;
      const map: Record<string, RegExp> = { UserIdCause: /^Started (by user|from command line)/, SCMTrigger: /SCM change/, GitHubPushCause: /GitHub push/, BranchIndexingCause: /^Branch indexing/, BranchEventCause: /^Push event/ };
      return (map[c.cause] ?? /$^/).test(cause);
    }
  }
}

function runPost(ctx: Ctx, post: Post, scope: Scope, stageName: string | null, result: BuildResult, top: boolean, stageResult?: { v: BuildResult }): void {
  const order: PostCondition[] = ['always', 'changed', 'fixed', 'regression', 'aborted', 'failure', 'success', 'unstable', 'unsuccessful', 'notBuilt', 'cleanup'];
  const prev = top ? ctx.previous : undefined;
  const holds = (c: PostCondition): boolean => {
    switch (c) {
      case 'always':
      case 'cleanup':
        return true;
      case 'changed':
        return prev !== undefined && prev !== result;
      case 'fixed':
        return result === 'SUCCESS' && (prev === 'FAILURE' || prev === 'UNSTABLE');
      case 'regression':
        return (result === 'FAILURE' || result === 'UNSTABLE' || result === 'ABORTED') && prev === 'SUCCESS';
      case 'aborted':
        return result === 'ABORTED';
      case 'failure':
        return result === 'FAILURE';
      case 'success':
        return result === 'SUCCESS';
      case 'unstable':
        return result === 'UNSTABLE';
      case 'unsuccessful':
        return result !== 'SUCCESS';
      case 'notBuilt':
        return result === 'NOT_BUILT';
    }
  };
  const run = order.filter((c) => post[c] && holds(c));
  if (!run.length) return;
  const startedAt = ctx.clock;
  const from = stageName ? stageOpen(ctx, stageName) : 0;
  for (const c of run) {
    try {
      runSteps(ctx, post[c]!, scope);
    } catch (e) {
      fail(ctx, e, stageResult);
    }
  }
  if (stageName) stageClose(ctx, stageName, ctx.result === 'SUCCESS' ? 'SUCCESS' : STATUS[ctx.result], from, startedAt);
}

// ------------------------------------------------------------------ agents and workspaces

function withAgent(ctx: Ctx, agent: Agent, fn: () => void): void {
  if (agent.kind === 'none') return fn();
  const label = agent.kind === 'label' ? agent.label : agent.kind === 'docker' ? agent.label : undefined;
  ctx.log.push('[Pipeline] node');
  const pick = pickNode(ctx.j, label || undefined);
  if ('why' in pick) throw new WaitSignal(pick.why);
  const node = pick.node;
  const ws = workspacePath(node, ctx.t.fullName);
  ctx.log.push(`Running on ${displayName(node)} in ${ws}`, '[Pipeline] {');
  const runner = makeRunner(ctx.host, {
    kind: 'jenkins',
    job: ctx.t.fullName,
    clock: ctx.clock,
    workspace: ws,
    user: 'jenkins',
    home: node.name === BUILT_IN ? '/var/lib/jenkins' : node.remoteFS,
    hostname: node.name === BUILT_IN ? 'jenkins' : node.name,
    env: {},
    cluster: !!node.kube,
  });
  const saved = node.workspaces[ws];
  if (saved) writeFiles(runner.vfs, ws, saved);
  const outer = ctx.node;
  const nc: NodeCtx = { node, runner, ws, nodeVersion: node.node };
  ctx.node = nc;
  ctx.build.node ??= node.name;
  const nodeEnv = { NODE_NAME: displayName(node) === 'Jenkins' ? BUILT_IN : node.name, NODE_LABELS: nodeLabels(node).join(' '), WORKSPACE: ws, WORKSPACE_TMP: `${ws}@tmp` };
  try {
    withLayer(ctx, nodeEnv, () => {
      if (ctx.scm && !ctx.skipDefaultCheckout) {
        const startedAt = ctx.clock;
        const from = stageOpen(ctx, 'Declarative: Checkout SCM');
        const sr = { v: 'SUCCESS' as BuildResult };
        try {
          ctx.log.push('[Pipeline] checkout');
          const vars = checkout(ctx, ctx.scm.url, ctx.scm.sha, ctx.scm.branchLabel);
          Object.assign(ctx.env[0], vars);
        } catch (e) {
          fail(ctx, e, sr);
        }
        stageClose(ctx, 'Declarative: Checkout SCM', STATUS[sr.v], from, startedAt);
        if (sr.v !== 'SUCCESS') return;
      }
      if (agent.kind !== 'docker') return fn();
      // The container may not start (no docker on the agent): the stage, or the build, fails here.
      try {
        withDocker(ctx, agent, fn);
      } catch (e) {
        fail(ctx, e, ctx.stageResult);
      }
    });
  } finally {
    ctx.clock = Math.max(ctx.clock, runner.state.clock);
    node.workspaces[ws] = workspaceFiles(runner, ws);
    ctx.node = outer;
    ctx.log.push('[Pipeline] }', '[Pipeline] // node');
  }
}

function workspaceFiles(r: Runner, ws: string): Record<string, string> {
  const files = collectFiles(r.vfs, ws) ?? {};
  return Object.fromEntries(Object.entries(files).filter(([p]) => !p.startsWith('.git/') && p !== '.git'));
}

/** `agent { docker { image 'node:20' } }`: the steps run in a container on the agent. */
function withDocker(ctx: Ctx, agent: Extract<Agent, { kind: 'docker' }>, fn: () => void): void {
  const nc = ctx.node!;
  ctx.log.push('[Pipeline] isUnix', '[Pipeline] withEnv', '[Pipeline] {', '[Pipeline] sh');
  if (!nc.node.docker) {
    ctx.log.push(`+ docker inspect -f . ${agent.image}`, `${nc.ws}@tmp/durable-${hex(ctx, 8)}/script.sh.copy: 1: docker: not found`, '[Pipeline] }', '[Pipeline] // withEnv');
    throw new StepError('script returned exit code 127');
  }
  const id = hex(ctx, 8) + hex(ctx, 8);
  ctx.log.push(`+ docker inspect -f . ${agent.image}`, '.', '[Pipeline] }', '[Pipeline] // withEnv', '[Pipeline] withDockerContainer', `${displayName(nc.node)} does not seem to be running inside a container`, `$ docker run -t -d -u 1000:1000${agent.args ? ` ${agent.args}` : ''} -w ${nc.ws} -v ${nc.ws}:${nc.ws}:rw,z -v ${nc.ws}@tmp:${nc.ws}@tmp:rw,z -e ******** ${agent.image} cat`, `$ docker top ${id} -eo pid,comm`, '[Pipeline] {');
  const saved = { v: nc.nodeVersion, img: nc.dockerImage };
  const m = /^node:(\d+)/.exec(agent.image);
  nc.nodeVersion = m ? m[1] : undefined;
  nc.dockerImage = agent.image;
  try {
    fn();
  } finally {
    nc.nodeVersion = saved.v;
    nc.dockerImage = saved.img;
    ctx.log.push('[Pipeline] }', `$ docker stop --time=1 ${id}`, `$ docker rm -f --volumes ${id}`, '[Pipeline] // withDockerContainer');
  }
}

/** `checkout scm` / `git url:`: the git plugin fetches into the workspace and checks out the commit (detached). */
function checkout(ctx: Ctx, url: string, sha: string | null, branchLabel: string, branch?: string): Record<string, string> {
  const nc = need(ctx, 'checkout');
  const r = nc.runner;
  const dir = cwdOf(ctx);
  const before = collectFiles(r.vfs, dir) ?? {};
  const fresh = !Object.keys(before).length;
  const log = ctx.log;
  log.push('The recommended git tool is: NONE', 'No credentials specified');
  log.push(fresh ? 'Cloning the remote Git repository' : 'Fetching changes from the remote Git repository');
  if (fresh) log.push(`Cloning repository ${url}`, ` > git init ${dir} # timeout=10`, `Fetching upstream changes from ${url}`, ' > git --version # timeout=10', " > git --version # 'git version 2.43.0'", ` > git fetch --tags --force --progress -- ${url} +refs/heads/*:refs/remotes/origin/* # timeout=10`, ` > git config remote.origin.url ${url} # timeout=10`, ' > git config --add remote.origin.fetch +refs/heads/*:refs/remotes/origin/* # timeout=10', 'Avoid second fetch');
  else log.push(` > git rev-parse --resolve-git-dir ${dir}/.git # timeout=10`, ` > git config remote.origin.url ${url} # timeout=10`, `Fetching upstream changes from ${url}`, ' > git --version # timeout=10', " > git --version # 'git version 2.43.0'", ` > git fetch --tags --force --progress -- ${url} +refs/heads/*:refs/remotes/origin/* # timeout=10`);
  const remote = ctx.host.git?.remotes[url];
  if (!remote) throw new StepError(`Error cloning remote repo 'origin'\nhudson.plugins.git.GitException: Command "git fetch --tags --force --progress -- ${url} +refs/heads/*:refs/remotes/origin/*" returned status code 128:\nstdout: \nstderr: remote: Repository not found.\nfatal: repository '${url}/' not found`);
  const target = sha ?? (branch ? remote.heads[branch] : undefined);
  if (!target) throw new StepError(`Couldn't find any revision to build. Verify the repository and branch configuration for this job.`);
  const sh = (cmd: string, cwd: string) => {
    const saved = r.state.cwd;
    r.state.cwd = cwd;
    const res = r.shell.run(cmd);
    r.state.cwd = saved;
    return res.exitCode;
  };
  if (r.vfs.exists(dir)) r.vfs.remove(dir, { recursive: true });
  const parent = dir.replace(/\/[^/]+$/, '') || '/';
  if (!r.vfs.exists(parent)) r.vfs.mkdir(parent, { parents: true });
  sh(`git clone -q ${url} ${dir}`, parent);
  sh(`git checkout -q ${target}`, dir);
  // Files the build left behind that git does not track stay (Jenkins does not clean the workspace).
  const tracked = commitTree(remote, target);
  for (const [path, content] of Object.entries(before)) {
    if (path.startsWith('.git/') || path in tracked) continue;
    const abs = joinPath(dir, path);
    const pd = abs.replace(/\/[^/]+$/, '');
    if (!r.vfs.exists(pd)) r.vfs.mkdir(pd, { parents: true });
    r.vfs.writeFile(abs, content);
  }
  const prev = [...ctx.t.job.builds].reverse().find((b) => b.number < ctx.build.number && b.sha)?.sha;
  const msg = remote.objects.commits[target]?.message.split('\n')[0] ?? '';
  log.push(` > git rev-parse ${branchLabel}^{commit} # timeout=10`, `Checking out Revision ${target} (${branchLabel})`, ' > git config core.sparsecheckout # timeout=10', ` > git checkout -f ${target} # timeout=10`, `Commit message: "${msg}"`);
  log.push(prev ? ` > git rev-list --no-walk ${prev} # timeout=10` : 'First time build. Skipping changelog.');
  r.state.clock += 2000;
  ctx.clock = Math.max(ctx.clock, r.state.clock);
  const vars: Record<string, string> = { GIT_COMMIT: target, GIT_URL: url, GIT_BRANCH: ctx.t.parent ? branchLabel : `origin/${branch ?? ctx.build.branch ?? 'main'}` };
  if (prev) vars.GIT_PREVIOUS_COMMIT = prev;
  const prevOk = [...ctx.t.job.builds].reverse().find((b) => b.number < ctx.build.number && b.result === 'SUCCESS' && b.sha)?.sha;
  if (prevOk) vars.GIT_PREVIOUS_SUCCESSFUL_COMMIT = prevOk;
  return vars;
}

function need(ctx: Ctx, step: string): NodeCtx {
  if (!ctx.node) throw new StepError(`org.jenkinsci.plugins.workflow.steps.MissingContextVariableException: Required context class hudson.FilePath is missing\nPerhaps you forgot to surround the ${step} step with a step that provides this, such as: node`, 'FAILURE', true);
  return ctx.node;
}

function cwdOf(ctx: Ctx): string {
  const nc = ctx.node!;
  return ctx.dirs.reduce((acc, d) => (d.startsWith('/') ? d : joinPath(acc, d)), nc.ws);
}

// ------------------------------------------------------------------ steps

function interp(ctx: Ctx): Interp {
  const it: Interp = {
    touched: ctx.touched,
    global: (name) => {
      if (name === 'env') return envObject(ctx);
      if (name === 'params') return paramsObject(ctx);
      if (name === 'currentBuild') return currentBuild(ctx);
      if (name === 'scm') return { __class: 'hudson.plugins.git.GitSCM', toString: () => 'hudson.plugins.git.GitSCM' };
      if (ctx.globals.has(name)) return ctx.globals.get(name);
      const env = currentEnv(ctx);
      if (name in env) {
        ctx.touched?.add(name);
        return env[name];
      }
      throw new GroovyRuntimeError(`groovy.lang.MissingPropertyException: No such property: ${name} for class: groovy.lang.Binding`);
    },
    setGlobal: (name, value) => ctx.globals.set(name, value),
    call: (name, args, closure, scope) => step(ctx, name, args, closure, scope),
  };
  return it;
}

function envObject(ctx: Ctx): Value {
  return {
    __class: 'org.jenkinsci.plugins.workflow.cps.EnvActionImpl',
    __get: (k: string) => currentEnv(ctx)[k] ?? null,
    __set: (k: string, v: Value) => {
      ctx.env[0][k] = str(v);
    },
    toString: () => 'org.jenkinsci.plugins.workflow.cps.EnvActionImpl@1a2b3c4d',
  };
}

function paramsObject(ctx: Ctx): Value {
  const types = Object.fromEntries(ctx.pipeline.parameters.map((p) => [p.name, p.type]));
  return {
    __class: 'java.util.Collections$UnmodifiableMap',
    __get: (k: string) => {
      if (!(k in ctx.build.params)) return null;
      const v = ctx.build.params[k];
      return types[k] === 'boolean' ? v === 'true' : v;
    },
    __set: () => {
      throw new GroovyRuntimeError('java.lang.UnsupportedOperationException');
    },
    toString: () => `[${Object.entries(ctx.build.params).map(([k, v]) => `${k}:${v}`).join(', ')}]`,
  };
}

function currentBuild(ctx: Ctx): Value {
  return {
    __class: 'org.jenkinsci.plugins.workflow.support.steps.build.RunWrapper',
    __get: (k: string) => {
      switch (k) {
        case 'result':
          return ctx.result === 'SUCCESS' ? null : ctx.result;
        case 'currentResult':
          return ctx.result;
        case 'number':
          return ctx.build.number;
        case 'displayName':
          return `#${ctx.build.number}`;
        case 'fullDisplayName':
          return `${ctx.t.fullName.replace(/\//g, ' » ')} #${ctx.build.number}`;
        case 'durationString':
          return `${Math.round((ctx.clock - ctx.build.startedAt) / 1000)} sec and counting`;
        case 'previousBuild':
          return ctx.previous ? { result: ctx.previous } : null;
      }
      throw new GroovyRuntimeError(`groovy.lang.MissingPropertyException: No such property: ${k} for class: org.jenkinsci.plugins.workflow.support.steps.build.RunWrapper`);
    },
    __set: (k: string, v: Value) => {
      if (k === 'result') ctx.result = worse(ctx.result, str(v) as BuildResult);
      else if (k !== 'displayName' && k !== 'description') throw new GroovyRuntimeError(`groovy.lang.ReadOnlyPropertyException: Cannot set readonly property: ${k}`);
    },
  };
}

function runSteps(ctx: Ctx, block: Block, scope: Scope): void {
  try {
    runBlock(block, { vars: new Map(), parent: scope }, interp(ctx));
  } catch (e) {
    if (e instanceof ReturnSignal) return;
    throw e;
  }
}

/** Positional and named arguments, evaluated. A GString argument notes the names it used. */
function argsOf(ctx: Ctx, args: Arg[], scope: Scope): { pos: Value[]; named: Record<string, Value>; secretVars: string[] } {
  const pos: Value[] = [];
  const named: Record<string, Value> = {};
  const used = new Set<string>();
  for (const a of args) {
    const saved = ctx.touched;
    const t = new Set<string>();
    ctx.touched = a.value.k === 'str' && a.value.gstring ? t : saved;
    const it = interp(ctx);
    let v: Value;
    try {
      v = evaluate(a.value, scope, it);
    } finally {
      ctx.touched = saved;
    }
    for (const n of t) if (ctx.credVars.has(n)) used.add(n);
    if (a.name) named[a.name] = v;
    else pos.push(v);
  }
  return { pos, named, secretVars: [...used] };
}

function interpolationWarning(ctx: Ctx, step: string, vars: string[]): void {
  if (!vars.length) return;
  ctx.log.push(`Warning: A secret was passed to "${step}" using Groovy String interpolation, which is insecure.`, `\t\t Affected argument(s) used the following variable(s): [${vars.join(', ')}]`, '\t\t See https://jenkins.io/redirect/groovy-string-interpolation for details.');
}

function step(ctx: Ctx, name: string, rawArgs: Arg[], closure: Block | undefined, scope: Scope): Value {
  const { pos: args, named, secretVars } = argsOf(ctx, rawArgs, scope);
  const first = args[0] ?? null;
  const block = (label: string, fn: () => Value, preface: string[] = []): Value => {
    ctx.log.push(`[Pipeline] ${label}`, ...preface, '[Pipeline] {');
    try {
      return fn();
    } finally {
      ctx.log.push('[Pipeline] }', `[Pipeline] // ${label}`);
    }
  };
  const body = () => (closure ? runSteps(ctx, closure, scope) : null);
  switch (name) {
    case 'echo':
      ctx.log.push('[Pipeline] echo');
      interpolationWarning(ctx, 'echo', secretVars);
      ctx.log.push(...str(first ?? named.message ?? '').split('\n'));
      return null;
    case 'sh':
      return sh(ctx, first ?? named.script, named, secretVars);
    case 'error':
      ctx.log.push('[Pipeline] error');
      throw new StepError(str(first ?? named.message ?? ''));
    case 'script':
      return block('script', body);
    case 'dir': {
      need(ctx, 'dir');
      const d = str(first ?? named.path);
      const abs = d.startsWith('/') ? d : joinPath(cwdOf(ctx), d);
      if (!ctx.node!.runner.vfs.exists(abs)) ctx.node!.runner.vfs.mkdir(abs, { parents: true });
      return block('dir', () => {
        ctx.dirs.push(abs);
        try {
          return body();
        } finally {
          ctx.dirs.pop();
        }
      }, [`Running in ${abs}`]);
    }
    case 'pwd':
      ctx.log.push('[Pipeline] pwd');
      return ctx.node ? cwdOf(ctx) : need(ctx, 'pwd');
    case 'isUnix':
      ctx.log.push('[Pipeline] isUnix');
      return true;
    case 'withEnv': {
      const list = Array.isArray(first) ? first : [];
      const layer = Object.fromEntries(list.map((x: Value) => str(x)).map((x: string) => [x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)]));
      return block('withEnv', () => withLayer(ctx, layer, body));
    }
    case 'withCredentials':
      return withCredentials(ctx, Array.isArray(first) ? first : [], body);
    case 'string':
    case 'usernamePassword':
    case 'file':
    case 'sshUserPrivateKey':
    case 'usernameColonPassword':
      return { __binding: name, ...named };
    case 'checkout': {
      ctx.log.push('[Pipeline] checkout');
      if (first?.__class !== 'hudson.plugins.git.GitSCM') throw new StepError('opsipelago: only `checkout scm` is simulated (use `git url: …` for another repository)');
      if (!ctx.scm) throw new StepError('‘checkout scm’ is only available when using “Multibranch Pipeline” or “Pipeline script from SCM”');
      const vars = checkout(ctx, ctx.scm.url, ctx.scm.sha, ctx.scm.branchLabel);
      Object.assign(ctx.env[0], vars);
      return vars;
    }
    case 'git': {
      ctx.log.push('[Pipeline] git');
      const url = str(named.url ?? first);
      const branch = named.branch ? str(named.branch) : 'master';
      const vars = checkout(ctx, url, null, `refs/remotes/origin/${branch}`, branch);
      Object.assign(ctx.env[0], vars);
      return null;
    }
    case 'archiveArtifacts':
      return archive(ctx, str(named.artifacts ?? first), !!named.allowEmptyArchive);
    case 'junit':
      return junit(ctx, str(named.testResults ?? first), !!named.allowEmptyResults);
    case 'stash':
      return stash(ctx, str(named.name ?? first), named.includes ? str(named.includes) : '**');
    case 'unstash':
      return unstash(ctx, str(named.name ?? first));
    case 'deleteDir': {
      ctx.log.push('[Pipeline] deleteDir');
      const nc = need(ctx, 'deleteDir');
      const d = cwdOf(ctx);
      if (nc.runner.vfs.exists(d)) nc.runner.vfs.remove(d, { recursive: true });
      nc.runner.vfs.mkdir(d, { parents: true });
      return null;
    }
    case 'cleanWs': {
      ctx.log.push('[Pipeline] cleanWs');
      const nc = need(ctx, 'cleanWs');
      ctx.log.push('[WS-CLEANUP] Deleting project workspace...', '[WS-CLEANUP] Deferred wipeout is used...', '[WS-CLEANUP] done');
      if (nc.runner.vfs.exists(nc.ws)) nc.runner.vfs.remove(nc.ws, { recursive: true });
      nc.runner.vfs.mkdir(nc.ws, { parents: true });
      return null;
    }
    case 'writeFile': {
      ctx.log.push('[Pipeline] writeFile');
      const nc = need(ctx, 'writeFile');
      const path = joinPath(cwdOf(ctx), str(named.file ?? first));
      const pd = path.replace(/\/[^/]+$/, '');
      if (!nc.runner.vfs.exists(pd)) nc.runner.vfs.mkdir(pd, { parents: true });
      nc.runner.vfs.writeFile(path, str(named.text ?? args[1] ?? ''));
      return null;
    }
    case 'readFile': {
      ctx.log.push('[Pipeline] readFile');
      const nc = need(ctx, 'readFile');
      const path = joinPath(cwdOf(ctx), str(named.file ?? first));
      if (!nc.runner.vfs.exists(path)) throw new StepError(`java.nio.file.NoSuchFileException: ${path}`, 'FAILURE', true);
      return nc.runner.vfs.readFile(path);
    }
    case 'fileExists': {
      ctx.log.push('[Pipeline] fileExists');
      const nc = need(ctx, 'fileExists');
      return nc.runner.vfs.exists(joinPath(cwdOf(ctx), str(named.file ?? first)));
    }
    case 'sleep': {
      const n = Number(named.time ?? first ?? 0);
      const unit = str(named.unit ?? 'SECONDS');
      const secs = unit === 'MINUTES' ? n * 60 : unit === 'HOURS' ? n * 3600 : unit === 'MILLISECONDS' ? n / 1000 : n;
      ctx.log.push('[Pipeline] sleep', `Sleeping for ${secs >= 60 && secs % 60 === 0 ? `${secs / 60} min` : `${secs} sec`}`);
      ctx.clock += secs * 1000;
      if (ctx.node) ctx.node.runner.state.clock = Math.max(ctx.node.runner.state.clock, ctx.clock);
      return null;
    }
    case 'retry':
      return retryBlock(ctx, Number(named.count ?? first ?? 1), body);
    case 'timeout':
      return timeoutBlock(ctx, named, args, body);
    case 'catchError':
    case 'warnError': {
      const buildResult = (name === 'warnError' ? 'UNSTABLE' : str(named.buildResult ?? 'FAILURE')) as BuildResult;
      const stageResult = (name === 'warnError' ? 'UNSTABLE' : str(named.stageResult ?? buildResult)) as BuildResult;
      return block(name, () => {
        try {
          return body();
        } catch (e) {
          if (e instanceof WaitSignal || e instanceof ReturnSignal) throw e;
          const msg = e instanceof Error ? e.message : String(e);
          ctx.log.push(name === 'warnError' ? str(first ?? named.message ?? msg) : `ERROR: ${msg}`);
          ctx.result = worse(ctx.result, buildResult);
          if (ctx.stageResult) ctx.stageResult.v = worse(ctx.stageResult.v, stageResult);
          return null;
        }
      });
    }
    case 'unstable':
      ctx.log.push('[Pipeline] unstable', `WARNING: ${str(first ?? named.message ?? '')}`);
      ctx.result = worse(ctx.result, 'UNSTABLE');
      if (ctx.stageResult) ctx.stageResult.v = worse(ctx.stageResult.v, 'UNSTABLE');
      return null;
    case 'parameters':
    case 'properties':
      throw new StepError(`opsipelago: \`${name}\` inside steps is not simulated; declare parameters in the pipeline's \`parameters { }\` section`);
  }
  if (NOT_SIMULATED.includes(name)) throw new StepError(`opsipelago: the \`${name}\` step is not simulated`);
  throw new StepError(`java.lang.NoSuchMethodError: No such DSL method '${name}' found among steps [${KNOWN_STEPS.join(', ')}] or symbols [all, allOf, always, any, anyOf, buildDiscarder, credentials, file, git, string, usernamePassword]`, 'FAILURE', true);
}

/** The `sh` step: the script is written to `…@tmp/durable-<id>/script.sh` and run with `sh -xe` (or its shebang). */
function sh(ctx: Ctx, script: Value, named: Record<string, Value>, secretVars: string[]): Value {
  ctx.log.push('[Pipeline] sh');
  interpolationWarning(ctx, 'sh', secretVars);
  const nc = need(ctx, 'sh');
  const r = nc.runner;
  const text = str(script ?? '');
  const dir = `${nc.ws}@tmp/durable-${hex(ctx, 8)}`;
  r.vfs.mkdir(dir, { parents: true });
  r.vfs.writeFile(`${dir}/script.sh`, text);
  const env = currentEnv(ctx);
  if (nc.nodeVersion) env.OPSIPELAGO_NODE_VERSION = nc.nodeVersion;
  const s = r.state;
  const saved = { vars: { ...s.vars }, exported: [...s.exported], cwd: s.cwd };
  Object.assign(s.vars, env);
  s.exported = [...new Set([...s.exported, ...Object.keys(env)])];
  s.cwd = cwdOf(ctx);
  s.vars.PWD = s.cwd;
  const shebang = /^#!\s*(\S+)/.exec(text);
  const res = r.shell.run(shebang ? `${shebang[1].split('/').pop()} ${dir}/script.sh` : `sh -xe ${dir}/script.sh`);
  s.vars = saved.vars;
  s.exported = saved.exported;
  s.cwd = saved.cwd;
  s.vars.PWD = saved.cwd;
  r.vfs.remove(dir, { recursive: true });
  ctx.clock = Math.max(ctx.clock, r.state.clock);
  let stdout = '';
  const lines: string[] = [];
  for (const o of res.output) {
    if (named.returnStdout && o.stream === 'stdout') stdout += o.text;
    else lines.push(o.text);
  }
  const joined = lines.join('');
  if (joined) ctx.log.push(...joined.replace(/\n$/, '').split('\n'));
  if (named.returnStatus) return res.exitCode;
  if (res.exitCode !== 0) throw new StepError(`script returned exit code ${res.exitCode}`);
  return named.returnStdout ? stdout : null;
}

function withCredentials(ctx: Ctx, bindings: Value[], body: () => Value): Value {
  ctx.log.push('[Pipeline] withCredentials');
  const layer: Record<string, string> = {};
  const names: string[] = [];
  for (const b of bindings) {
    const id = str(b?.credentialsId);
    const c = ctx.j.credentials[id];
    if (!c) throw new StepError(`Could not find credentials entry with ID '${id}'`);
    const want: Record<string, JenkinsCredential['kind']> = { string: 'secretText', usernamePassword: 'usernamePassword', usernameColonPassword: 'usernamePassword', file: 'file', sshUserPrivateKey: 'sshKey' };
    const javaType: Record<JenkinsCredential['kind'], string> = { secretText: 'org.jenkinsci.plugins.plaincredentials.StringCredentials', usernamePassword: 'com.cloudbees.plugins.credentials.common.StandardUsernamePasswordCredentials', file: 'org.jenkinsci.plugins.plaincredentials.FileCredentials', sshKey: 'com.cloudbees.jenkins.plugins.sshcredentials.SSHUserPrivateKey' };
    const label: Record<JenkinsCredential['kind'], string> = { secretText: 'Secret text', usernamePassword: 'Username with password', file: 'Secret file', sshKey: 'SSH Username with private key' };
    const kind = want[b.__binding];
    if (c.kind !== kind) throw new StepError(`Credentials '${id}' is of type '${label[c.kind]}' where '${javaType[kind]}' was expected`);
    const bind = (name: string | undefined, value: string, secret = true) => {
      if (!name) return;
      layer[name] = value;
      names.push(name);
      ctx.credVars.add(name);
      if (secret) ctx.secrets.push(value);
    };
    if (c.kind === 'secretText') bind(b.variable, c.secret);
    else if (c.kind === 'usernamePassword') {
      if (b.__binding === 'usernameColonPassword') bind(b.variable, `${c.username}:${c.password}`);
      else {
        bind(b.usernameVariable, c.username, false);
        bind(b.passwordVariable, c.password);
      }
    } else if (c.kind === 'file') bind(b.variable, secretFile(ctx, c.fileName, c.content), false);
    else {
      bind(b.keyFileVariable, secretFile(ctx, 'private_key', c.privateKey), false);
      bind(b.usernameVariable, c.username, false);
    }
  }
  ctx.log.push(`Masking supported pattern matches of ${names.map((n) => `$${n}`).join(' or ')}`, '[Pipeline] {');
  try {
    return withLayer(ctx, layer, body);
  } finally {
    ctx.log.push('[Pipeline] }', '[Pipeline] // withCredentials');
  }
}

function retryBlock(ctx: Ctx, n: number, body: () => Value): Value {
  ctx.log.push('[Pipeline] retry', '[Pipeline] {');
  try {
    for (let i = 1; ; i++) {
      try {
        return body();
      } catch (e) {
        if (!(e instanceof StepError) || i >= n) throw e;
        ctx.log.push(`ERROR: ${e.message}`, '[Pipeline] }', 'Retrying', '[Pipeline] {');
      }
    }
  } finally {
    ctx.log.push('[Pipeline] }', '[Pipeline] // retry');
  }
}

function timeoutBlock(ctx: Ctx, named: Record<string, Value>, args: Value[], body: () => Value): Value {
  const time = Number(named.time ?? args[0] ?? 0);
  const unit = str(named.unit ?? 'MINUTES');
  const ms = time * (unit === 'SECONDS' ? 1000 : unit === 'HOURS' ? 3_600_000 : 60_000);
  ctx.log.push('[Pipeline] timeout', `Timeout set to expire in ${unit === 'SECONDS' ? `${time} sec` : unit === 'HOURS' ? `${time} hr` : `${time} min`}`, '[Pipeline] {');
  const start = ctx.clock;
  try {
    const v = body();
    if (ctx.clock - start > ms) {
      ctx.log.push('Cancelling nested steps due to timeout');
      throw new StepError('Timeout has been exceeded', 'ABORTED');
    }
    return v;
  } finally {
    ctx.log.push('[Pipeline] }', '[Pipeline] // timeout');
  }
}

/** Ant-style globs for archiveArtifacts, stash and junit: `dist/**`, `**\/*.xml`, comma-separated. */
function globMatch(patterns: string, path: string): boolean {
  return patterns
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)
    .some((p) => {
      const pat = p.endsWith('/') ? `${p}**` : p;
      let re = '';
      for (let i = 0; i < pat.length; i++) {
        const c = pat[i];
        if (c === '*' && pat[i + 1] === '*') {
          re += pat[i + 2] === '/' ? '(?:.*/)?' : '.*';
          i += pat[i + 2] === '/' ? 2 : 1;
        } else if (c === '*') re += '[^/]*';
        else if (c === '?') re += '[^/]';
        else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&');
      }
      return new RegExp(`^${re}$`).test(path);
    });
}

function workspaceMatches(ctx: Ctx, pattern: string): Record<string, string> {
  const nc = need(ctx, 'archiveArtifacts');
  const files = collectFiles(nc.runner.vfs, cwdOf(ctx)) ?? {};
  return Object.fromEntries(Object.entries(files).filter(([p]) => !p.startsWith('.git/') && globMatch(pattern, p)));
}

function archive(ctx: Ctx, pattern: string, allowEmpty: boolean): Value {
  ctx.log.push('[Pipeline] archiveArtifacts', 'Archiving artifacts');
  const hits = workspaceMatches(ctx, pattern);
  if (!Object.keys(hits).length) {
    if (allowEmpty) {
      ctx.log.push('No artifacts found that match the file pattern "' + pattern + '". Configuration error?');
      return null;
    }
    throw new StepError(`No artifacts found that match the file pattern "${pattern}". Configuration error?`);
  }
  Object.assign(ctx.build.artifacts, hits);
  return null;
}

function junit(ctx: Ctx, pattern: string, allowEmpty: boolean): Value {
  ctx.log.push('[Pipeline] junit', 'Recording test results');
  const hits = workspaceMatches(ctx, pattern);
  if (!Object.keys(hits).length) {
    if (allowEmpty) return null;
    throw new StepError('No test report files were found. Configuration error?');
  }
  let failed = 0;
  let total = 0;
  for (const xml of Object.values(hits)) {
    total += (xml.match(/<testcase\b/g) ?? []).length;
    failed += (xml.match(/<failure\b|<error\b/g) ?? []).length;
  }
  ctx.log.push('[Checks API] No suitable checks publisher found.');
  if (failed) {
    ctx.result = worse(ctx.result, 'UNSTABLE');
    if (ctx.stageResult) ctx.stageResult.v = worse(ctx.stageResult.v, 'UNSTABLE');
  }
  return { totalCount: total, failCount: failed, passCount: total - failed, skipCount: 0, __class: 'hudson.tasks.junit.pipeline.TestResultSummary' };
}

function stash(ctx: Ctx, name: string, includes: string): Value {
  ctx.log.push('[Pipeline] stash');
  const hits = workspaceMatches(ctx, includes);
  if (!Object.keys(hits).length) throw new StepError(`No files included in stash ‘${name}’`);
  ctx.stashes[name] = hits;
  ctx.log.push(`Stashed ${Object.keys(hits).length} file(s)`);
  return null;
}

function unstash(ctx: Ctx, name: string): Value {
  ctx.log.push('[Pipeline] unstash');
  const nc = need(ctx, 'unstash');
  const files = ctx.stashes[name];
  if (!files) throw new StepError(`No such saved stash ‘${name}’`);
  writeFiles(nc.runner.vfs, cwdOf(ctx), files);
  return null;
}

