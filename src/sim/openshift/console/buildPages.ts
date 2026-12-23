/**
 * The console's Builds and Pipelines pages: columns, one build or run with its log, the pipeline's graph, and what the
 * "Import from Git" and "Start Pipeline" forms need to know. (Imported by `pages.ts` only.)
 */
import { can, check } from '../../headlamp/api';
import { getObj, infoOf, listObjs, parseIso, suffix } from '../../kube/cluster';
import { humanDuration } from '../../kube/quantity';
import type { Identity } from '../../kube/rbac';
import type { J, KObj, KubeState } from '../../kube/types';
import type { SimState } from '../../state';
import { buildsOf, finished, fromOf, podOf, strategyOf } from '../build/controller';
import { buildDuration, webhookUrl } from '../build/kinds';
import { checkout, subdir } from '../build/plan';
import { SAMPLES } from '../build/samples';
import { detectLanguage } from '../build/source';
import { triggersOf, type TagItem } from '../build/streams';
import { runsOf, orderedTaskRuns, stepLogs } from '../tekton/logs';
import { dependencies, ended, statusWord, stepName } from '../tekton/model';
import { taskNameOf, taskRunsOf } from '../tekton/engine';
import { linkTo, type Cell, type Tone } from './pages';

type Columns = { head: string[]; row: (o: KObj, now: number, ks: KubeState) => Cell[]; tone?: (o: KObj) => Tone | undefined };

const age = (o: KObj, now: number) => humanDuration(now - parseIso(o.metadata.creationTimestamp));
const toneOf = (word: string): Tone => (/^(Succeeded|Complete)/.test(word) ? 'ok' : /^(Failed|Error|Cancelled)/.test(word) ? 'error' : 'warn');
const buildTone = (b: KObj): Tone => toneOf(String(b.status?.phase ?? 'New'));
const runTone = (r: KObj): Tone => toneOf(statusWord(r));
/** The console shows the word without the reason in brackets. */
const word = (r: KObj) => (statusWord(r) === '---' ? '-' : statusWord(r).replace(/\(.*$/, ''));
const link = (kind: string, ns: string | undefined, name: string | undefined): Cell => (name ? { text: name, link: linkTo(kind, ns, name) } : '-');
const statusCell = (o: KObj, tone: Tone, text: string): Cell => ({ text, tone, link: `${linkTo(o.kind, o.metadata.namespace, o.metadata.name)}/logs` });
const pipelineOf = (r: KObj): string | undefined => r.spec.pipelineRef?.name ?? r.metadata.labels?.['tekton.dev/pipeline'];

function lasted(r: KObj, now: number): string {
  if (!r.status?.startTime) return '-';
  return humanDuration((r.status.completionTime ? parseIso(r.status.completionTime) : now) - parseIso(r.status.startTime));
}

/** How the tasks of a run ended, as the list's bar counts them. */
function taskCount(ks: KubeState, r: KObj): string {
  const total = ((r.status?.pipelineSpec?.tasks ?? []) as J[]).length + ((r.status?.pipelineSpec?.finally ?? []) as J[]).length;
  const words = taskRunsOf(ks, r).map(word);
  const n = (w: string) => words.filter((x) => x === w).length;
  const parts = [[n('Succeeded'), 'succeeded'], [n('Failed'), 'failed'], [n('Cancelled'), 'cancelled'], [n('Running') + n('Pending'), 'running'], [((r.status?.skippedTasks ?? []) as J[]).length, 'skipped']] as [number, string][];
  return total ? `${parts.filter(([x]) => x).map(([x, t]) => `${x} ${t}`).join(', ') || '0 started'} of ${total}` : '-';
}

export function buildColumns(kind: string): Columns | undefined {
  switch (kind) {
    case 'BuildConfig':
      return {
        head: ['Last run', 'Last run status', 'Last run duration', 'Labels'],
        row: (o, now, ks) => {
          const b = buildsOf(ks, o)[0];
          return b ? [link('Build', o.metadata.namespace, b.metadata.name), { text: b.status?.phase ?? 'New', tone: buildTone(b) }, buildDuration(b, now), labels(o)] : ['-', '-', '-', labels(o)];
        },
      };
    case 'Build':
      return { head: ['Status', 'BuildConfig', 'Duration', 'Created'], row: (o, now) => [statusCell(o, buildTone(o), o.status?.phase ?? 'New'), link('BuildConfig', o.metadata.namespace, o.status?.config?.name), buildDuration(o, now), age(o, now)], tone: buildTone };
    case 'ImageStream':
      return { head: ['Tags', 'Labels', 'Created'], row: (o, now) => [((o.status?.tags ?? []) as J[]).map((t) => t.tag).join(', ') || '-', labels(o), age(o, now)] };
    case 'Pipeline':
      return {
        head: ['Last run', 'Task status', 'Last run status', 'Last run time'],
        row: (o, now, ks) => {
          const r = runsOf(ks, o.metadata.namespace!, 'PipelineRun', o.metadata.name)[0];
          return r ? [link('PipelineRun', o.metadata.namespace, r.metadata.name), taskCount(ks, r), { text: word(r), tone: runTone(r) }, `${age(r, now)} ago`] : ['-', '-', '-', '-'];
        },
      };
    case 'PipelineRun':
      return { head: ['Status', 'Task status', 'Started', 'Duration'], row: (o, now, ks) => [statusCell(o, runTone(o), word(o)), taskCount(ks, o), o.status?.startTime ? `${humanDuration(now - parseIso(o.status.startTime))} ago` : '-', lasted(o, now)], tone: runTone };
    case 'Task':
      return { head: ['Description', 'Created'], row: (o, now) => [String(o.spec.description ?? '-').split('\n')[0], age(o, now)] };
    case 'TaskRun':
      return { head: ['Task', 'Status', 'Pod', 'Started', 'Duration'], row: (o, now) => [taskNameOf(o), statusCell(o, runTone(o), word(o)), link('Pod', o.metadata.namespace, o.status?.podName), o.status?.startTime ? `${humanDuration(now - parseIso(o.status.startTime))} ago` : '-', lasted(o, now)], tone: runTone };
  }
  return undefined;
}

const labels = (o: KObj) => Object.entries(o.metadata.labels ?? {}).map(([k, v]) => `${k}=${v}`).join(', ') || 'No labels';

/** Kinds whose newest objects come first in a list. */
export const NEWEST_FIRST = ['Build', 'PipelineRun', 'TaskRun'];
export const byNewest = (a: KObj, b: KObj) => parseIso(b.metadata.creationTimestamp) - parseIso(a.metadata.creationTimestamp) || b.metadata.name.localeCompare(a.metadata.name, undefined, { numeric: true });

/** A build or a pipeline run of the project is on its way. */
export const working = (ks: KubeState, ns: string): boolean => listObjs(ks, 'Build', ns).some((b) => !finished(b)) || listObjs(ks, 'PipelineRun', ns).some((r) => !ended(r) && r.spec.status !== 'PipelineRunPending') || listObjs(ks, 'TaskRun', ns).some((r) => !ended(r));

// ------------------------------------------------------------------ the graph

export interface GraphNode {
  name: string;
  /** Which column: one more than the last task it waits for. */
  level: number;
  after: string[];
  final: boolean;
  task: string;
  when: boolean;
  status?: string;
  tone?: Tone;
  duration?: string;
  steps?: { name: string; tone: Tone | undefined; text: string }[];
}

export function graphOf(ks: KubeState, spec: J, run: KObj | undefined, now: number): GraphNode[] {
  const tasks = (spec.tasks ?? []) as J[];
  const levels = new Map<string, number>();
  const after = (t: J) => {
    const d = dependencies(t);
    return [...new Set([...d.order, ...d.data])].filter((n) => tasks.some((x) => x.name === n));
  };
  const level = (n: string): number => {
    if (!levels.has(n)) {
      levels.set(n, 0); // (a circle is refused when the pipeline is made)
      levels.set(n, Math.max(-1, ...after(tasks.find((t) => t.name === n)!).map(level)) + 1);
    }
    return levels.get(n)!;
  };
  const trs = run ? taskRunsOf(ks, run) : [];
  const skipped = (run?.status?.skippedTasks ?? []) as J[];
  const node = (t: J, final: boolean, at: number): GraphNode => {
    const base = { name: t.name as string, level: at, after: final ? [] : after(t), final, task: t.taskRef ? String(t.taskRef.name ?? ((t.taskRef.params ?? []) as J[]).find((p) => p.name === 'name')?.value ?? '') : 'in this pipeline', when: !!t.when?.length };
    if (!run) return base;
    const tr = trs.find((x) => taskNameOf(x) === t.name);
    if (!tr) return { ...base, ...(skipped.some((s) => s.name === t.name) ? { status: 'Skipped', tone: 'info' as Tone } : { status: ended(run) ? 'Cancelled' : 'Pending', tone: 'info' as Tone }) };
    const done = (tr.status?.steps ?? []) as J[];
    return {
      ...base, status: word(tr), tone: runTone(tr), duration: lasted(tr, now),
      steps: ((tr.status?.taskSpec?.steps ?? []) as J[]).map((s, i) => {
        const x = done[i]?.terminated as J | undefined;
        return { name: stepName(s, i), tone: x ? (x.exitCode && x.reason !== 'Continued' ? (x.reason === 'Skipped' ? 'info' : 'error') : 'ok') : done[i]?.running ? 'warn' : undefined, text: x ? x.reason : done[i]?.running ? 'Running' : 'Waiting' };
      }),
    };
  };
  const main = tasks.map((t) => node(t, false, level(t.name)));
  const last = Math.max(0, ...main.map((n) => n.level)) + 1;
  return [...main, ...((spec.finally ?? []) as J[]).map((t) => node(t, true, last))];
}

// ------------------------------------------------------------------ one object

const triggeredBy = (b: KObj) => ((b.spec.triggeredBy ?? []) as J[]).map((c) => c.message).join(', ') || '-';

/** The facts of a build or pipeline object, in the order the console lists them. */
export function buildFields(o: KObj, now: number): [string, string][] | undefined {
  const git = o.spec?.source?.git as J | undefined;
  const from = fromOf(o.spec?.strategy);
  const source: [string, string][] = [['Type', strategyOf(o.spec?.strategy)], ...(git ? ([['Git repository', git.uri], ...(git.ref ? [['Git ref', git.ref]] : []), ...(o.spec.source.contextDir ? [['Context dir', o.spec.source.contextDir]] : [])] as [string, string][]) : [['Source', o.spec?.source?.type ?? '-'] as [string, string]])];
  const build: [string, string][] = [...(from ? ([['Build from', `${from.namespace ? `${from.namespace}/` : ''}${from.name}`]] as [string, string][]) : []), ...(o.spec?.output?.to ? ([['Output to', `${o.spec.output.to.namespace ? `${o.spec.output.to.namespace}/` : ''}${o.spec.output.to.name}`]] as [string, string][]) : [])];
  switch (o.kind) {
    case 'BuildConfig':
      return [...source, ...build, ['Run policy', o.spec.runPolicy ?? 'Serial'], ['Triggers', ((o.spec.triggers ?? []) as J[]).map((t) => t.type).join(', ') || '-']];
    case 'Build': {
      const c = o.spec.revision?.git as J | undefined;
      return [['Status', `${o.status?.phase ?? 'New'}${o.status?.message ? `: ${o.status.message}` : ''}`], ['Triggered by', triggeredBy(o)], ['Started', o.status?.startTimestamp?.replace('T', ' ').replace(/Z$/, '') ?? '-'], ['Duration', buildDuration(o, now)], ...source, ...(c ? ([['Git commit', `${String(c.commit).slice(0, 7)} ${c.message ?? ''}${c.author ? ` (${c.author.name})` : ''}`]] as [string, string][]) : []), ...build, ...(o.status?.output?.to?.imageDigest ? ([['Image digest', o.status.output.to.imageDigest]] as [string, string][]) : [])];
    }
    case 'ImageStream':
      return [['Image repository', o.status?.dockerImageRepository ?? ''], ['Image count', String(new Set(((o.status?.tags ?? []) as J[]).flatMap((t) => ((t.items ?? []) as TagItem[]).map((i) => i.image))).size)]];
    case 'Pipeline':
      return [['Tasks', String(((o.spec.tasks ?? []) as J[]).length + ((o.spec.finally ?? []) as J[]).length)], ['Parameters', ((o.spec.params ?? []) as J[]).map((p) => p.name).join(', ') || '-'], ['Workspaces', ((o.spec.workspaces ?? []) as J[]).map((p) => p.name).join(', ') || '-']];
    case 'PipelineRun':
    case 'TaskRun':
      return [
        ['Status', word(o)], ['Message', (o.status?.conditions as J[] | undefined)?.[0]?.message || '-'],
        ...((o.kind === 'PipelineRun' ? [['Pipeline', pipelineOf(o) ?? 'in this run']] : [['Task', o.spec.taskRef?.name ?? taskNameOf(o)], ['Pod', o.status?.podName ?? '-']]) as [string, string][]),
        ['Started', o.status?.startTime?.replace('T', ' ').replace(/Z$/, '') ?? '-'], ['Duration', lasted(o, now)],
        ['Parameters', ((o.spec.params ?? []) as J[]).map((p) => `${p.name}=${Array.isArray(p.value) ? p.value.join(',') : p.value}`).join(', ') || '-'],
        ['Workspaces', ((o.spec.workspaces ?? []) as J[]).map((w) => `${w.name} (${w.persistentVolumeClaim ? `PVC ${w.persistentVolumeClaim.claimName}` : w.volumeClaimTemplate ? 'a new PVC' : w.emptyDir ? 'empty directory' : w.secret ? `Secret ${w.secret.secretName}` : w.configMap ? `ConfigMap ${w.configMap.name}` : 'other'})`).join(', ') || '-'],
        ...(o.status?.results ?? o.status?.taskResults ? ([['Results', ((o.status!.results ?? o.status!.taskResults) as J[]).map((r) => `${r.name}=${String(r.value).trim()}`).join(', ')]] as [string, string][]) : []),
      ];
  }
  return undefined;
}

/** What only these pages carry: the log, the graph, the tags, webhooks, and what the buttons may do. */
export function buildDetail(ks: KubeState, id: Identity, o: KObj, tab: string, task: string | null, now: number): J {
  const ns = o.metadata.namespace!;
  const out: J = {};
  const mayLog = can(ks, id, 'get', infoOf('Pod'), ns, undefined, 'log');
  switch (o.kind) {
    case 'BuildConfig': {
      const hook = (t: J) => {
        const type = String(t.type).toLowerCase();
        const own = t[type] as J | undefined;
        const ref = own?.secretReference?.name as string | undefined;
        const secret = ref && can(ks, id, 'get', infoOf('Secret'), ns, ref) ? atobSafe(getObj(ks, 'Secret', ns, ref)?.data?.WebHookSecretKey) : own?.secret;
        return { type: t.type, url: webhookUrl(ks, o, type), full: secret ? webhookUrl(ks, o, type, secret) : undefined };
      };
      out.webhooks = ((o.spec.triggers ?? []) as J[]).filter((t) => ['Generic', 'GitHub', 'GitLab', 'Bitbucket'].includes(t.type)).map(hook);
      out.start = can(ks, id, 'create', infoOf('BuildConfig'), ns, o.metadata.name, 'instantiate');
      out.binary = !!o.spec.source?.binary;
      break;
    }
    case 'Build':
      out.badge = { text: o.status?.phase ?? 'New', tone: buildTone(o) };
      out.failed = buildTone(o) === 'error' ? o.status?.message : undefined;
      out.mayRebuild = can(ks, id, 'create', infoOf('Build'), ns, o.metadata.name, 'clone') && !o.spec.source?.binary;
      out.mayCancel = !finished(o) && can(ks, id, 'update', infoOf('Build'), ns, o.metadata.name);
      if (tab === 'logs') {
        const pod = podOf(ks, o);
        out.log = !mayLog ? { denied: true } : { text: pod ? (ks.runtime[pod.metadata.uid]?.containers[pod.spec.containers[0].name]?.runs.at(-1)?.logs ?? []).filter((l) => l.time <= now).map((l) => l.text).join('\n') : (o.status?.logSnippet ?? ''), gone: !pod };
      }
      break;
    case 'ImageStream': {
      const spec = (o.spec?.tags ?? []) as J[];
      const items = (t: J) => (t.items ?? []) as TagItem[];
      const from = (tag: string) => {
        const f = spec.find((s) => s.name === tag)?.from as J | undefined;
        return f ? `${f.namespace && f.namespace !== ns ? `${f.namespace}/` : ''}${f.name}` : 'pushed image';
      };
      const status = (o.status?.tags ?? []) as J[];
      out.tags = status.map((t) => [t.tag, from(t.tag), items(t)[0]?.image ?? '-', items(t)[0] ? `${humanDuration(now - parseIso(items(t)[0].created))} ago` : '-', ((t.conditions ?? []) as J[]).find((c) => c.status === 'False')?.message ?? '']);
      out.history = status.flatMap((t) => items(t).map((i, n) => ({ at: i.created, row: [`${o.metadata.name}:${t.tag}${n ? '' : ' (current)'}`, i.image, i.created.replace('T', ' ').replace(/Z$/, '')] }))).sort((a, b) => b.at.localeCompare(a.at)).map((x) => x.row);
      break;
    }
    case 'Pipeline':
      out.graph = graphOf(ks, o.spec as J, undefined, now);
      if (can(ks, id, 'create', infoOf('PipelineRun'), ns)) out.startForm = startForm(ks, id, o, now);
      break;
    case 'PipelineRun': {
      out.badge = { text: word(o), tone: runTone(o) };
      out.failed = runTone(o) === 'error' ? (o.status?.conditions as J[])[0].message : undefined;
      out.graph = graphOf(ks, (o.status?.pipelineSpec ?? o.spec.pipelineSpec ?? {}) as J, o, now);
      out.mayRerun = can(ks, id, 'create', infoOf('PipelineRun'), ns);
      out.mayCancel = !ended(o) && can(ks, id, 'update', infoOf('PipelineRun'), ns, o.metadata.name);
      out.again = again(ks, o, now);
      if (tab === 'logs') {
        const trs = orderedTaskRuns(ks, o);
        // The log opens on the task that failed, else on the newest one.
        const tr = trs.find((t) => taskNameOf(t) === task) ?? trs.find((t) => runTone(t) === 'error') ?? trs.at(-1);
        out.logTasks = trs.map((t) => ({ name: taskNameOf(t), tone: runTone(t), status: word(t) }));
        out.logTask = tr && taskNameOf(tr);
        out.log = !mayLog ? { denied: true } : { text: tr ? logText(ks, tr, now) : '' };
      }
      break;
    }
    case 'TaskRun':
      out.badge = { text: word(o), tone: runTone(o) };
      out.failed = runTone(o) === 'error' ? (o.status?.conditions as J[])[0].message : undefined;
      if (tab === 'logs') out.log = !mayLog ? { denied: true } : { text: logText(ks, o, now) };
      break;
  }
  return out;
}

const atobSafe = (v: unknown): string | undefined => {
  try {
    return typeof v === 'string' ? atob(v) : undefined;
  } catch {
    return undefined;
  }
};

/** Each step that ran under its own heading, also one that printed nothing. */
const logText = (ks: KubeState, tr: KObj, now: number) => stepLogs(ks, tr, now).filter((s) => s.lines.length || s.done).map((s) => `STEP-${s.step.toUpperCase()}\n\n${s.lines.map((l) => `${l.text}\n`).join('')}`).join('\n');

/** The object "Rerun" and "Start last run" send: the same run under a new name. */
function again(ks: KubeState, r: KObj, now: number): J {
  const name = pipelineOf(r) ?? r.metadata.name;
  const spec = structuredClone(r.spec) as J;
  delete spec.status;
  return { apiVersion: r.apiVersion, kind: 'PipelineRun', metadata: { name: `${name}-${suffix(`${r.metadata.uid}/${ks.seq}/${now}`, 6)}`, namespace: r.metadata.namespace, labels: Object.fromEntries(Object.entries(r.metadata.labels ?? {}).filter(([k]) => k.startsWith('tekton.dev/') || k.startsWith('app.'))) }, spec };
}

/** "Start Pipeline": the parameters and workspaces it asks for. */
function startForm(ks: KubeState, id: Identity, p: KObj, now: number): J {
  const ns = p.metadata.namespace!;
  const names = (kind: string) => (can(ks, id, 'list', infoOf(kind), ns) ? listObjs(ks, kind, ns).map((o) => o.metadata.name) : []);
  const last = runsOf(ks, ns, 'PipelineRun', p.metadata.name)[0];
  return {
    name: `${p.metadata.name}-${suffix(`${p.metadata.uid}/${ks.seq}/${now}`, 6)}`,
    params: ((p.spec.params ?? []) as J[]).map((x) => ({ name: x.name, description: x.description ?? '', array: x.type === 'array' || Array.isArray(x.default), value: Array.isArray(x.default) ? x.default.join(',') : (x.default ?? ''), optional: x.default !== undefined })),
    workspaces: ((p.spec.workspaces ?? []) as J[]).map((w) => ({ name: w.name, description: w.description ?? '', optional: !!w.optional })),
    PersistentVolumeClaim: names('PersistentVolumeClaim'), Secret: names('Secret'), ConfigMap: names('ConfigMap'),
    last: last && again(ks, last, now),
  };
}

// ------------------------------------------------------------------ Import from Git

/** The builder images of the cluster that this simulator can build with, newest first. */
const builders = () => Object.entries(SAMPLES).map(([name, s]) => ({ name, title: s.title('latest').replace(/ latest$/, ''), tags: Object.keys(s.images).reverse() }));

export function importPage(ks: KubeState, id: Identity, ns: string | undefined, applications: string[]): J {
  if (ns) check(ks, id, 'create', infoOf('BuildConfig'), ns);
  return { page: 'import-git', title: 'Import from Git', applications, builders: builders() };
}

/** What the form finds behind a Git URL: a Dockerfile, or the language and the builder for it. */
export function readRepository(host: SimState, url: string, ref: string, dir: string): J {
  const r = checkout(host, url, ref || undefined);
  if ('error' in r) return { error: /pathspec/.test(r.error) ? `The branch, tag or commit "${ref}" was not found in this repository.` : 'URL is valid but cannot be reached. If this is a private repository, enter a source Secret in advanced Git options.' };
  const files = subdir(r.files, dir);
  if (!files) return { error: `The context directory "${dir}" does not exist in this repository.` };
  const language = detectLanguage(files);
  const builder = language && SAMPLES[language] ? language : undefined;
  return { ok: true, docker: 'Dockerfile' in files, language, builder };
}

/** Builds and pipeline runs beside a workload in Topology: found by the image its trigger follows, or by the instance label. */
export function buildsFor(ks: KubeState, id: Identity, o: KObj, now: number): J[] {
  const ns = o.metadata.namespace!;
  if (!can(ks, id, 'list', infoOf('BuildConfig'), ns)) return [];
  const tags = triggersOf(o).map((t) => `${t.from.namespace ?? ns}/${t.from.name}`);
  return listObjs(ks, 'BuildConfig', ns)
    .filter((bc) => bc.spec.output?.to?.kind === 'ImageStreamTag' && tags.includes(`${bc.spec.output.to.namespace ?? ns}/${bc.spec.output.to.name}`))
    .map((bc) => {
      const b = buildsOf(ks, bc)[0];
      return {
        name: bc.metadata.name, link: linkTo('BuildConfig', ns, bc.metadata.name), git: bc.spec.source?.git?.uri,
        start: can(ks, id, 'create', infoOf('BuildConfig'), ns, bc.metadata.name, 'instantiate') && !bc.spec.source?.binary,
        last: b && { name: b.metadata.name, link: linkTo('Build', ns, b.metadata.name), phase: b.status?.phase ?? 'New', tone: buildTone(b), age: age(b, now) },
      };
    });
}

