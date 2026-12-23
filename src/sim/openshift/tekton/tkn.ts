/** `tkn`: OpenShift Pipelines' command line (pipelines, tasks and their runs). */
import { parse as parseYaml } from 'yaml';
import { authorize, kctx, KubectlError, namespaceOf, parseFlags, selectorMatches, type Flags, type KCtx } from '../../kube/cli/common';
import { clusterOf, getObj, infoOf, listObjs, parseIso, removeObj } from '../../kube/cluster';
import { advance, deletePod } from '../../kube/controllers';
import { distributionOf, setRequester } from '../../kube/extensions';
import { kyaml } from '../../kube/printers';
import type { J, KObj } from '../../kube/types';
import type { CommandContext, CommandDef } from '../../shell/types';
import { createObject } from '../cli/store';
import { tabbed } from '../tabwriter';
import { condition, durationMs, ended, goLong, params, statusWord, stepName, succeeded, TEKTON } from './model';
import { failure, orderedTaskRuns, runsOf, stepLogs, type StepLog } from './logs';
import { taskNameOf, taskRunsOf } from './engine';

type Kind = 'Pipeline' | 'Task' | 'PipelineRun' | 'TaskRun';
const GROUPS: Record<string, Kind> = { pipeline: 'Pipeline', p: 'Pipeline', pipelines: 'Pipeline', task: 'Task', t: 'Task', tasks: 'Task', pipelinerun: 'PipelineRun', pr: 'PipelineRun', pipelineruns: 'PipelineRun', taskrun: 'TaskRun', tr: 'TaskRun', taskruns: 'TaskRun' };
const NOT_SIMULATED = ['bundle', 'b', 'clustertriggerbinding', 'ctb', 'customrun', 'eventlistener', 'el', 'hub', 'triggerbinding', 'tb', 'triggertemplate', 'tt', 'chain', 'chains', 'pac', 'results', 'opc'];

const HELP = `CLI for tekton pipelines

Usage:
tkn [flags]
tkn [command]


Available Commands:
  pipeline*         Manage pipelines
  pipelinerun*      Manage PipelineRuns
  task*             Manage Tasks
  taskrun*          Manage TaskRuns

Other Commands:
  version*          Prints version information


Flags:
  -h, --help   help for tkn


Use "tkn [command] --help" for more information about a command.
`;

/** durafmt's first unit: "3 minutes ago". */
export function ago(now: number, t?: string): string {
  if (!t) return '---';
  const s = Math.max(0, Math.floor((now - parseIso(t)) / 1000));
  const [n, unit] = s >= 604_800 ? [s / 604_800, 'week'] : s >= 86_400 ? [s / 86_400, 'day'] : s >= 3600 ? [s / 3600, 'hour'] : s >= 60 ? [s / 60, 'minute'] : [s, 'second'];
  return `${Math.floor(n)} ${unit}${Math.floor(n) === 1 ? '' : 's'} ago`;
}
const took = (o: KObj) => (o.status?.startTime && o.status.completionTime ? goLong(parseIso(o.status.completionTime) - parseIso(o.status.startTime)) : '---');
const short = (d: string | undefined) => ((d ?? '').length > 20 ? `${d!.slice(0, 19)}...` : (d ?? ''));
const shown = (v: unknown) => (Array.isArray(v) ? `[${v.join(' ')}]` : String(v));
const table = (rows: string[][]) => tabbed(rows.map((r) => r.join('\t') + '\n').join(''), 3);

function binding(w: J): string {
  if (w.volumeClaimTemplate) return 'VolumeClaimTemplate';
  if (w.persistentVolumeClaim) return `PersistentVolumeClaim (claimName=${w.persistentVolumeClaim.claimName})`;
  if (w.emptyDir) return `EmptyDir (emptyDir=${w.emptyDir.medium ?? ''})`;
  if (w.configMap) return `ConfigMap (config=${w.configMap.name})`;
  if (w.secret) return `Secret (secret=${w.secret.secretName})`;
  return '---';
}

const section = (title: string, rows: string[][]) => (rows.length > 1 ? `\n${title}\n\n${rows.map((r) => ` ${r.join('\t')}`).join('\n')}\n` : '');
const head = (o: KObj, extra: [string, string | undefined][] = []) => [['Name', o.metadata.name], ['Namespace', o.metadata.namespace], ...extra].filter((x): x is [string, string] => !!x[1]).map(([a, b]) => `${a}:\t${b}\n`).join('');
const annotations = (o: KObj) => {
  const a = Object.entries(o.metadata.annotations ?? {}).filter(([k]) => k !== 'kubectl.kubernetes.io/last-applied-configuration');
  return a.length ? `Annotations:\n${a.map(([k, v]) => ` ${k}=${v}\n`).join('')}` : '';
};
const labels = (o: KObj) => {
  const l = Object.entries(o.metadata.labels ?? {}).sort();
  return l.length ? `Labels:\n${l.map(([k, v]) => ` ${k}=${v}\n`).join('')}` : '';
};
const declared = (ps: J[] | undefined) => section('Params', [['NAME', 'TYPE', 'DESCRIPTION', 'DEFAULT VALUE'], ...(ps ?? []).map((p) => [p.name, p.type ?? 'string', short(p.description), p.default === undefined ? '---' : shown(p.default)])]);
const spaces = (ws: J[] | undefined) => section('Workspaces', [['NAME', 'DESCRIPTION', 'OPTIONAL'], ...(ws ?? []).map((w) => [w.name, short(w.description), String(!!w.optional)])]);
const results = (rs: J[] | undefined) => section('Results', [['NAME', 'DESCRIPTION'], ...(rs ?? []).map((r) => [r.name, short(r.description)])]);
const refName = (t: J) => (t.taskSpec ? '---' : t.taskRef?.resolver ? '---' : (t.taskRef?.name ?? '---'));

/** Why a run failed, as `tkn … describe` puts it under Message. */
function message(k: KCtx, pr: KObj): string {
  if (!ended(pr) || succeeded(pr)) return '';
  const bad = taskRunsOf(k.ks, pr).filter((t) => ended(t) && !succeeded(t)).map((t) => t.metadata.name).sort();
  return condition(pr)!.message + (bad.length ? `\nTaskRun(s) cancelled: ${bad.join(', ')}` : '');
}

function describe(k: KCtx, kind: Kind, o: KObj): string {
  const { ks, now } = k;
  const s = o.spec as J;
  if (kind === 'Task') return head(o, [['Description', s.description]]) + annotations(o) + declared(s.params) + results(s.results) + spaces(s.workspaces) + (s.steps?.length ? `\nSteps\n\n${(s.steps as J[]).map((x, i) => ` ${stepName(x, i)}\n`).join('')}` : '') + section('Taskruns', [['NAME', 'STARTED', 'DURATION', 'STATUS'], ...runsOf(ks, o.metadata.namespace!, 'TaskRun', o.metadata.name).map((r) => [r.metadata.name, ago(now, r.status?.startTime), took(r), statusWord(r)])]);
  if (kind === 'Pipeline') {
    const uses = (t: J) => ((t.params ?? []) as J[]).map((p) => `${p.name}: ${shown(p.value)}`).join(', ');
    return head(o, [['Description', s.description]]) + annotations(o) + declared(s.params) + results(s.results) + spaces(s.workspaces) + section('Tasks', [['NAME', 'TASKREF', 'RUNAFTER', 'TIMEOUT', 'PARAMS'], ...((s.tasks ?? []) as J[]).map((t) => [t.name, refName(t), (t.runAfter ?? []).join(', '), t.timeout ?? '---', uses(t) || '---'])]) + section('PipelineRuns', [['NAME', 'STARTED', 'DURATION', 'STATUS'], ...runsOf(ks, o.metadata.namespace!, 'PipelineRun', o.metadata.name).map((r) => [r.metadata.name, ago(now, r.status?.startTime), took(r), statusWord(r)])]);
  }
  const given = section('Params', [['NAME', 'VALUE'], ...((s.params ?? []) as J[]).map((p) => [p.name, shown(p.value)])]);
  const made = section('Results', [['NAME', 'VALUE'], ...((o.status?.results ?? []) as J[]).map((r) => [r.name, shown(r.value)])]);
  const bound = section('Workspaces', [['NAME', 'SUB PATH', 'WORKSPACE BINDING'], ...((s.workspaces ?? []) as J[]).map((w) => [w.name, w.subPath ?? '---', binding(w)])]);
  if (kind === 'TaskRun') {
    const bad = ended(o) && !succeeded(o) ? `\nMessage\n\n${condition(o)!.message}\n` : '';
    const steps = ((o.status?.steps ?? []) as J[]).filter(Boolean).map((x) => [x.name, x.terminated ? x.terminated.reason : 'Running']);
    return head(o, [['Task Ref', s.taskRef?.name ?? s.taskRef?.params?.find((p: J) => p.name === 'name')?.value], ['Service Account', s.serviceAccountName], ['Timeout', s.timeout]]) + labels(o) + annotations(o) + `\nStatus\n\nSTARTED\tDURATION\tSTATUS\n${ago(now, o.status?.startTime)}\t${took(o)}\t${statusWord(o)}\n` + bad + given + made + bound + section('Steps', [['NAME', 'STATUS'], ...steps]);
  }
  const why = message(k, o);
  return (
    head(o, [['Pipeline Ref', s.pipelineRef?.name], ['Service Account', s.taskRunTemplate?.serviceAccountName]]) +
    labels(o) +
    annotations(o) +
    `\nStatus\n\nSTARTED\tDURATION\tSTATUS\n${ago(now, o.status?.startTime)}\t${took(o)}\t${statusWord(o)}\n` +
    (why ? `\nMessage\n\n${why}\n` : '') +
    (s.timeouts?.pipeline ? `\nTimeouts\n Pipeline:\t${goLong(durationMs(s.timeouts.pipeline, 3_600_000))}\n` : '') +
    given +
    made +
    bound +
    section('Taskruns', [['NAME', 'TASK NAME', 'STARTED', 'DURATION', 'STATUS'], ...orderedTaskRuns(ks, o).reverse().map((t) => [t.metadata.name, taskNameOf(t), ago(now, t.status?.startTime), took(t), statusWord(t)])]) +
    section('Skipped Tasks', [['NAME'], ...((o.status?.skippedTasks ?? []) as J[]).map((t) => [t.name])])
  );
}

// ------------------------------------------------------------------ logs

/** Print the logs of a run; with `follow`, time passes until it has finished. */
function logs(k: KCtx, run: KObj, follow: boolean, only?: string[]): void {
  const isPipeline = run.kind === 'PipelineRun';
  const seen = new Map<string, number>();
  const closed = new Set<string>();
  const clock = () => (k.ctx.state.context?.host ?? k.ctx.state).clock;
  const pump = () => {
    const trs = isPipeline ? orderedTaskRuns(k.ks, run).filter((t) => !only?.length || only.includes(taskNameOf(t))) : [run];
    for (const t of trs) {
      let open = false;
      for (const s of stepLogs(k.ks, t, clock()) as StepLog[]) {
        const id = `${t.metadata.uid}/${s.step}`;
        const from = seen.get(id) ?? 0;
        for (const l of s.lines.slice(from)) k.out(`[${isPipeline ? `${s.task} : ` : ''}${s.step}] ${l.text}\n`);
        seen.set(id, s.lines.length);
        if (s.done && !closed.has(id)) {
          closed.add(id);
          if (s.lines.length) k.out('\n');
        }
        open ||= !s.done;
      }
      const why = failure(t);
      if (why && !open && !closed.has(t.metadata.uid)) {
        closed.add(t.metadata.uid);
        k.err(`${why}\n`);
      }
    }
  };
  pump();
  for (let i = 0; follow && i < 1200 && !ended(run); i++) {
    advance(k.ctx.state, 1000);
    pump();
  }
  if (!follow && !ended(run)) k.out(isPipeline ? 'Pipeline still running ...\n' : '');
  const c = condition(run);
  if (isPipeline && c?.status === 'False' && !taskRunsOf(k.ks, run).length) k.err(`${c.message}\n`);
}

// ------------------------------------------------------------------ start

const PLACES: Record<string, (o: Record<string, string>) => J> = {
  emptyDir: (o) => ({ emptyDir: o.emptyDir ? { medium: o.emptyDir } : {} }),
  claimName: (o) => ({ persistentVolumeClaim: { claimName: o.claimName } }),
  config: (o) => ({ configMap: { name: o.config } }),
  secret: (o) => ({ secret: { secretName: o.secret } }),
};

function workspace(k: KCtx, text: string): J {
  const o = Object.fromEntries(text.split(',').map((p) => [p.split('=')[0], p.split('=').slice(1).join('=')]));
  if (!o.name) throw new KubectlError('Error: Name not found for workspace');
  if (o.volumeClaimTemplateFile) {
    const file = k.ctx.resolve(o.volumeClaimTemplateFile);
    if (!k.ctx.vfs.exists(file)) throw new KubectlError(`Error: open ${o.volumeClaimTemplateFile}: no such file or directory`);
    const doc = parseYaml(k.ctx.vfs.readFile(file)) as J;
    return { name: o.name, ...(o.subPath ? { subPath: o.subPath } : {}), volumeClaimTemplate: { metadata: doc.metadata ?? {}, spec: doc.spec } };
  }
  const kind = Object.keys(PLACES).find((x) => o[x] !== undefined);
  if (!kind) throw new KubectlError(`Error: invalid input format for workspace : ${text}`);
  return { name: o.name, ...(o.subPath ? { subPath: o.subPath } : {}), ...PLACES[kind](o) };
}

function start(k: KCtx, kind: 'Pipeline' | 'Task', argv: string[]): number {
  const f = parseFlags(`${kind.toLowerCase()} start`, argv, {
    bool: ['showlog', 'L', 'last', 'dry-run', 'use-param-defaults', 'skip-optional-workspace', 'E', 'exit-with-pipelinerun-error'],
    value: ['p', 'param', 'w', 'workspace', 's', 'serviceaccount', 'l', 'labels', 'prefix-name', 'use-pipelinerun', 'use-taskrun', 'o', 'output', 'pipeline-timeout', 'timeout', 'f', 'filename', 'pod-template', 'resolvertype'],
    alias: { p: 'param', w: 'workspace', s: 'serviceaccount', L: 'last', l: 'labels', E: 'exit-with-pipelinerun-error', o: 'output', f: 'filename' },
  });
  for (const x of ['filename', 'pod-template', 'resolvertype', 'use-taskrun']) if (f.flags[x] !== undefined) throw new KubectlError(`opsipelago: 'tkn ${kind.toLowerCase()} start --${x}' is real, but not simulated`);
  const ns = namespaceOf(k, f);
  const name = f.args[0];
  const runKind = kind === 'Pipeline' ? 'PipelineRun' : 'TaskRun';
  if (!name) throw new KubectlError(kind === 'Pipeline' ? 'Error: missing Pipeline name' : 'Error: either a Task name or a --filename argument must be supplied');
  authorize(k, 'get', infoOf(kind), ns, name);
  const def = getObj(k.ks, kind, ns, name);
  if (!def) throw new KubectlError(`Error: ${kind} name ${name} does not exist in namespace ${ns}`);
  let spec: J = kind === 'Pipeline' ? { pipelineRef: { name } } : { taskRef: { name } };
  if (f.flags.last || f.flags['use-pipelinerun']) {
    const old = f.flags.last ? runsOf(k.ks, ns, runKind, name)[0] : getObj(k.ks, 'PipelineRun', ns, String(f.flags['use-pipelinerun']));
    if (!old) throw new KubectlError(f.flags.last ? `Error: no ${kind.toLowerCase()}runs related to ${kind.toLowerCase()} ${name} found in namespace ${ns}` : `Error: pipelineruns.tekton.dev "${String(f.flags['use-pipelinerun'])}" not found`);
    spec = structuredClone(old.spec) as J;
    delete spec.status;
  }
  const decl = (def.spec.params ?? []) as J[];
  const given = new Map(((spec.params ?? []) as J[]).map((p) => [p.name as string, p.value]));
  for (const p of f.multi.param ?? []) {
    const i = p.indexOf('=');
    if (i < 0) throw new KubectlError(`Error: invalid input format for param parameter: ${p}`);
    const d = decl.find((x) => x.name === p.slice(0, i));
    if (!d) throw new KubectlError(`Error: param '${p.slice(0, i)}' not present in spec`);
    given.set(d.name, d.type === 'array' ? p.slice(i + 1).split(',') : p.slice(i + 1));
  }
  const lacks = params(decl, [...given].map(([n, value]) => ({ name: n, value }))).missing;
  if (lacks.length) {
    k.note(`opsipelago: tkn would ask for these values here; give them as options: ${lacks.map((n) => `-p ${n}=…`).join(' ')}\n`);
    throw new KubectlError(`Error: params string cannot be empty: ${lacks.join(', ')}`);
  }
  const ws = new Map(((spec.workspaces ?? []) as J[]).map((w) => [w.name as string, w]));
  for (const w of f.multi.workspace ?? []) {
    const x = workspace(k, w);
    ws.set(x.name, x);
  }
  const free = ((def.spec.workspaces ?? []) as J[]).filter((w) => !w.optional && !ws.has(w.name)).map((w) => w.name as string);
  if (free.length) {
    k.note(`opsipelago: tkn would ask for the workspaces here; give them as options, for example: ${free.map((n) => `-w name=${n},volumeClaimTemplateFile=pvc.yaml`).join(' ')}\n`);
    throw new KubectlError(`Error: missing workspace: ${free.join(', ')}`);
  }
  if (given.size) spec.params = [...given].map(([n, value]) => ({ name: n, value }));
  if (ws.size) spec.workspaces = [...ws.values()];
  if (f.flags.serviceaccount) {
    if (kind === 'Pipeline') spec.taskRunTemplate = { serviceAccountName: f.flags.serviceaccount };
    else spec.serviceAccountName = f.flags.serviceaccount;
  }
  const timeout = f.flags['pipeline-timeout'] ?? f.flags.timeout;
  if (timeout) {
    if (kind === 'Pipeline') spec.timeouts = { pipeline: timeout };
    else spec.timeout = timeout;
  }
  const own = f.flags.labels ? Object.fromEntries(String(f.flags.labels).split(',').map((p) => p.split('=') as [string, string])) : undefined;
  const run: J = { apiVersion: `${TEKTON}/v1`, kind: runKind, metadata: { generateName: `${(f.flags['prefix-name'] as string | undefined) ?? `${name}-run`}-`, namespace: ns, ...(own ? { labels: own } : {}) }, spec };
  if (f.flags['dry-run']) {
    k.out(f.flags.output === 'json' ? JSON.stringify(run, null, 4) + '\n' : kyaml(run));
    return 0;
  }
  const o = createObject(k, run, ns);
  if (f.flags.output === 'name') {
    k.out(`${o.metadata.name}\n`);
    return 0;
  }
  k.out(`${runKind} started: ${o.metadata.name}\n`);
  if (!f.flags.showlog) {
    k.out(`\nIn order to track the ${runKind} progress run:\ntkn ${runKind.toLowerCase()} logs ${o.metadata.name} -f -n ${ns}\n`);
    return 0;
  }
  k.out('Waiting for logs to be available...\n');
  logs(k, o, true);
  return f.flags['exit-with-pipelinerun-error'] && !succeeded(o) ? 1 : 0;
}

// ------------------------------------------------------------------ the command

const missing = (kind: Kind, name: string) => new KubectlError(`Error: ${infoOf(kind).plural}.${TEKTON} "${name}" not found`);

function pick(k: KCtx, f: Flags, kind: Kind, ns: string): KObj {
  const name = f.args[0];
  authorize(k, 'get', infoOf(kind), ns, name ?? '');
  if (f.flags.last || !name) {
    const all = kind === 'PipelineRun' || kind === 'TaskRun' ? runsOf(k.ks, ns, kind) : listObjs(k.ks, kind, ns);
    if (!all.length) throw new KubectlError(kind === 'TaskRun' ? 'Error: No TaskRuns found' : `Error: no ${kind}s found`);
    if (!f.flags.last && all.length > 1) throw new KubectlError(`opsipelago: tkn would show a menu of ${infoOf(kind).plural} here; name one: ${all.map((o) => o.metadata.name).join(', ')}`);
    return all[0];
  }
  const o = getObj(k.ks, kind, ns, name);
  if (!o) throw missing(kind, name);
  return o;
}

function list(k: KCtx, kind: Kind, argv: string[]): number {
  const f = parseFlags('list', argv, { bool: ['no-headers', 'reverse'], value: ['o', 'output', 'limit', 'label'], alias: { o: 'output' } });
  const every = !!f.flags['all-namespaces'];
  const ns = namespaceOf(k, f);
  authorize(k, 'list', infoOf(kind), every ? undefined : ns);
  const isRun = kind === 'PipelineRun' || kind === 'TaskRun';
  let all = isRun ? (every ? [...new Set(listObjs(k.ks, kind).map((o) => o.metadata.namespace!))].flatMap((n) => runsOf(k.ks, n, kind, f.args[0])) : runsOf(k.ks, ns, kind, f.args[0])) : listObjs(k.ks, kind, every ? undefined : ns);
  if (f.flags.label) all = all.filter((o) => selectorMatches(o.metadata.labels, String(f.flags.label)));
  if (f.flags.reverse) all.reverse();
  if (f.flags.limit) all = all.slice(0, Number(f.flags.limit));
  if (f.flags.output) {
    const doc = { apiVersion: `${TEKTON}/v1`, kind: `${kind}List`, metadata: {}, items: all };
    k.out(f.flags.output === 'name' ? all.map((o) => `${kind.toLowerCase()}.${TEKTON}/${o.metadata.name}\n`).join('') : f.flags.output === 'json' ? JSON.stringify(doc, null, 4) + '\n' : kyaml(doc));
    return 0;
  }
  if (!all.length) {
    k.out(`No ${kind}s found\n`);
    return 0;
  }
  const lead = (o: KObj) => (every ? [o.metadata.namespace!] : []);
  const top = every ? ['NAMESPACE'] : [];
  const { now } = k;
  const rows = isRun
    ? [[...top, 'NAME', 'STARTED', 'DURATION', 'STATUS'], ...all.map((o) => [...lead(o), o.metadata.name, ago(now, o.status?.startTime), took(o), statusWord(o)])]
    : kind === 'Task'
      ? [[...top, 'NAME', 'DESCRIPTION', 'AGE'], ...all.map((o) => [...lead(o), o.metadata.name, short(o.spec.description), ago(now, o.metadata.creationTimestamp)])]
      : [
          [...top, 'NAME', 'AGE', 'LAST RUN', 'STARTED', 'DURATION', 'STATUS'],
          ...all.map((o) => {
            const r = runsOf(k.ks, o.metadata.namespace!, 'PipelineRun', o.metadata.name)[0];
            return [...lead(o), o.metadata.name, ago(now, o.metadata.creationTimestamp), ...(r ? [r.metadata.name, ago(now, r.status?.startTime), took(r), statusWord(r)] : ['---', '---', '---', '---'])];
          }),
        ];
  k.out(table(f.flags['no-headers'] ? rows.slice(1) : rows));
  return 0;
}

function dispatch(k: KCtx, group: string, sub: string | undefined, rest: string[]): number {
  const kind = GROUPS[group];
  const isRun = kind === 'PipelineRun' || kind === 'TaskRun';
  const base = { bool: ['L', 'last', 'F', 'fzf'], value: ['o', 'output'], alias: { L: 'last', o: 'output' } };
  switch (sub) {
    case 'list':
    case 'ls':
      return list(k, kind, rest);
    case 'start':
      if (isRun) break;
      return start(k, kind as 'Pipeline' | 'Task', rest);
    case 'describe':
    case 'desc': {
      const f = parseFlags('describe', rest, base);
      const o = pick(k, f, kind, namespaceOf(k, f));
      k.out(f.flags.output === 'name' ? `${kind.toLowerCase()}.${TEKTON}/${o.metadata.name}\n` : f.flags.output === 'json' ? JSON.stringify(o, null, 4) + '\n' : f.flags.output ? kyaml(o) : tabbed(describe(k, kind, o), 3));
      return 0;
    }
    case 'logs': {
      const f = parseFlags('logs', rest, { bool: [...base.bool, 'f', 'follow', 'a', 'all', 'E', 'exit-with-pipelinerun-error', 'exit-with-taskrun-error'], value: ['t', 'task', 's', 'step', 'limit'], alias: { L: 'last', f: 'follow', a: 'all', t: 'task', E: 'exit-with-pipelinerun-error' } });
      const ns = namespaceOf(k, f);
      let run: KObj;
      if (isRun) run = pick(k, f, kind, ns);
      else {
        const name = f.args[0] ?? listObjs(k.ks, kind, ns)[0]?.metadata.name;
        if (!name) {
          k.out(`No ${kind}s found in namespace ${ns}\n`);
          return 0;
        }
        if (!getObj(k.ks, kind, ns, name)) throw missing(kind, name);
        run = (f.args[1] && getObj(k.ks, `${kind}Run`, ns, f.args[1])) || runsOf(k.ks, ns, `${kind}Run` as 'PipelineRun', name)[0];
        if (!run) {
          k.out(`No ${kind}Runs found for ${kind} ${name}\n`);
          return 0;
        }
      }
      authorize(k, 'get', infoOf('Pod'), ns, undefined, 'log');
      logs(k, run, !!f.flags.follow, f.multi.task);
      return (f.flags['exit-with-pipelinerun-error'] || f.flags['exit-with-taskrun-error']) && !succeeded(run) ? 1 : 0;
    }
    case 'cancel': {
      if (!isRun) break;
      const f = parseFlags('cancel', rest, { value: ['grace'] });
      const ns = namespaceOf(k, f);
      if (!f.args[0]) throw new KubectlError('Error: accepts 1 arg(s), received 0');
      const o = getObj(k.ks, kind, ns, f.args[0]);
      if (!o) throw new KubectlError(`Error: failed to find ${kind}: ${f.args[0]}`);
      if (ended(o)) throw new KubectlError(`Error: failed to cancel ${kind} ${f.args[0]}: ${kind} has already finished execution`);
      authorize(k, 'patch', infoOf(kind), ns, f.args[0]);
      o.spec.status = kind === 'PipelineRun' ? 'Cancelled' : 'TaskRunCancelled';
      k.out(`${kind} cancelled: ${f.args[0]}\n`);
      return 0;
    }
    case 'delete':
    case 'rm': {
      const f = parseFlags('delete', rest, { bool: ['f', 'force', 'all', 'prs', 'trs'], value: ['p', 'pipeline', 't', 'task', 'keep'], alias: { f: 'force', p: 'pipeline', t: 'task' } });
      const ns = namespaceOf(k, f);
      const of = (f.flags.pipeline ?? f.flags.task) as string | undefined;
      const keep = Number(f.flags.keep ?? 0);
      const names = f.flags.all || of || f.flags.keep ? (isRun ? runsOf(k.ks, ns, kind as 'PipelineRun', of).slice(keep) : listObjs(k.ks, kind, ns)).map((o) => o.metadata.name) : f.args;
      if (!names.length && !f.flags.all && !of) throw new KubectlError(`Error: must provide ${kind} name(s) or use --all flag with delete`);
      if (!f.flags.force) throw new KubectlError(`opsipelago: tkn asks "Are you sure you want to delete …? (y/n)" here, and this shell can't answer; add -f`);
      let code = 0;
      const gone: string[] = [];
      for (const n of names) {
        const o = getObj(k.ks, kind, ns, n);
        if (!o) {
          k.err(`failed to delete ${kind} ${JSON.stringify(n)}: ${infoOf(kind).plural}.${TEKTON} "${n}" not found\n`);
          code = 1;
          continue;
        }
        authorize(k, 'delete', infoOf(kind), ns, n);
        removeObj(k.ks, o);
        if (kind === 'TaskRun') for (const p of listObjs(k.ks, 'Pod', ns)) if (p.metadata.ownerReferences?.[0]?.uid === o.metadata.uid) deletePod(k.ks, k.now, p);
        if (f.flags.prs || f.flags.trs) for (const r of runsOf(k.ks, ns, `${kind}Run` as 'PipelineRun', n)) removeObj(k.ks, r);
        gone.push(n);
      }
      if (f.flags.all) k.out(`All ${kind}s deleted in namespace "${ns}"\n`);
      else if (gone.length) k.out(`${kind}s deleted: ${gone.map((n) => JSON.stringify(n)).join(', ')}\n`);
      return code;
    }
    case 'export':
    case 'sign':
    case 'verify':
      throw new KubectlError(`opsipelago: 'tkn ${group} ${sub}' is real, but not simulated`);
  }
  const subs = isRun ? 'cancel, delete, describe, list, logs' : 'delete, describe, list, logs, start';
  if (!sub || sub === '--help' || sub === '-h') {
    k.out(`Manage ${kind}s\n\nUsage:\n  tkn ${group} [flags]\n  tkn ${group} [command]\n\nAvailable Commands: ${subs}\n`);
    return 0;
  }
  throw new KubectlError(`Error: unknown command "${sub}" for "tkn ${kind.toLowerCase()}"\nRun 'tkn ${kind.toLowerCase()} --help' for usage.`);
}

function run(ctx: CommandContext): number {
  const args = [...ctx.args];
  const lead: string[] = [];
  while (args[0]?.startsWith('-') && !['-h', '--help'].includes(args[0])) {
    lead.push(args.shift()!);
    if (['-n', '--namespace', '--kubeconfig', '-k', '-c', '--context'].includes(lead[lead.length - 1]) && args.length) lead.push(args.shift()!);
  }
  const [group, sub, ...rest] = args;
  if (!group || ['help', '-h', '--help'].includes(group)) {
    ctx.out(HELP);
    return 0;
  }
  if (NOT_SIMULATED.includes(group)) {
    ctx.err(`opsipelago: 'tkn ${group}' is real, but not simulated (pipelines, tasks and their runs are)\n`);
    return 1;
  }
  const cluster = ctx.state.context?.host?.kube ?? ctx.state.kube;
  if (group === 'version') {
    ctx.out(`Client version: 0.42.0\n${cluster?.openshift ? 'Pipeline version: v1.3.2\nTriggers version: v0.33.0\nOperator version: v1.20.0\n' : ''}`);
    return 0;
  }
  if (!GROUPS[group]) {
    ctx.err(`Error: unknown command "${group}" for "tkn"\nRun 'tkn --help' for usage.\n`);
    return 1;
  }
  const dist = cluster && distributionOf(cluster);
  if (!dist) {
    ctx.err(`opsipelago: tkn needs an OpenShift cluster with OpenShift Pipelines, and this machine has ${cluster ? 'a plain Kubernetes one' : 'none'}. The sandbox's OpenShift preset starts one.\n`);
    return 1;
  }
  try {
    const all = [...rest, ...lead];
    const id = dist.session(ctx, clusterOf(ctx.state), all);
    setRequester(id);
    return dispatch(kctx(ctx, id), group, sub, all);
  } catch (e) {
    if (!(e instanceof KubectlError)) throw e;
    ctx.err(e.message.replace(/^Error from server[^:]*: /, 'Error: ').replace(/^error: /, 'Error: ') + '\n');
    return 1;
  } finally {
    setRequester(undefined);
  }
}

export const tkn: CommandDef = { name: 'tkn', summary: 'manage the (simulated) OpenShift Pipelines', run };
