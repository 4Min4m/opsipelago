import { useState } from 'react';
import { pipelineRunObject, type WorkspaceChoice } from '../../../../sim/openshift/console/forms';
import { Alert, Card, Dialog, Link, MARK, Pick, Status, Text, type Ctx, type Tone } from './common';
import { Grid } from './Pages';

const BUILDS = '/api/kubernetes/apis/build.openshift.io/v1/namespaces';
const RUNS = '/api/kubernetes/apis/tekton.dev/v1/namespaces';

/** "Start build": a POST to the BuildConfig's `instantiate`; opens the new build when asked to. */
export function startBuild(ctx: Ctx, ns: string, name: string, open = true): void {
  const r = ctx.api('POST', `${BUILDS}/${ns}/buildconfigs/${name}/instantiate`, { kind: 'BuildRequest', apiVersion: 'build.openshift.io/v1', metadata: { name, namespace: ns }, triggeredBy: [{ message: 'Triggered by OpenShift web console' }] });
  if (!r.ok) return ctx.notify(r.error);
  const made = (r.data as { metadata: { name: string } }).metadata.name;
  if (open) ctx.navigate(`/k8s/ns/${ns}/builds/${made}`);
  else ctx.notify(`Build ${made} started.`, 'success');
}

export function rebuild(ctx: Ctx): void {
  const p = ctx.p;
  const r = ctx.api('POST', `${BUILDS}/${p.namespace}/builds/${p.name}/clone`, { kind: 'BuildRequest', apiVersion: 'build.openshift.io/v1', metadata: { name: p.name, namespace: p.namespace } });
  if (!r.ok) return ctx.notify(r.error);
  ctx.navigate(`/k8s/ns/${p.namespace}/builds/${(r.data as { metadata: { name: string } }).metadata.name}`);
}

/** "Rerun" and "Start last run": the same run again under a new name. */
export function runAgain(ctx: Ctx, object: unknown): void {
  const o = object as { metadata: { name: string; namespace: string } };
  const r = ctx.api('POST', `${RUNS}/${o.metadata.namespace}/pipelineruns`, o);
  if (!r.ok) return ctx.notify(r.error);
  ctx.navigate(`/k8s/ns/${o.metadata.namespace}/pipelineruns/${o.metadata.name}`);
}

interface GraphNode {
  name: string;
  level: number;
  after: string[];
  final: boolean;
  task: string;
  when: boolean;
  status?: string;
  tone?: Tone;
  duration?: string;
  steps?: { name: string; tone?: Tone; text: string }[];
}

const W = 168;
const H = 54;
const GAP_X = 46;
const GAP_Y = 16;

/** The pipeline as columns of tasks with a line for each "runs after"; the finally tasks stand in a dashed frame. */
export function Graph({ ctx }: { ctx: Ctx }) {
  const nodes = ctx.p.graph as GraphNode[];
  if (!nodes.length) return null;
  const run = ctx.p.kind === 'PipelineRun';
  const row = new Map<string, number>();
  const count: number[] = [];
  for (const n of nodes) {
    row.set(n.name, count[n.level] ?? 0);
    count[n.level] = (count[n.level] ?? 0) + 1;
  }
  const x = (n: GraphNode) => 12 + n.level * (W + GAP_X);
  const y = (n: GraphNode) => 12 + row.get(n.name)! * (H + GAP_Y);
  const width = 24 + Math.max(...nodes.map((n) => n.level)) * (W + GAP_X) + W;
  const height = 24 + Math.max(...count.map((c) => c ?? 0)) * (H + GAP_Y) - GAP_Y;
  const finals = nodes.filter((n) => n.final);
  return (
    <div className="ocp-dag-wrap" tabIndex={0} role="group" aria-label="Pipeline graph">
      <div className="ocp-dag" style={{ width, height }}>
        <svg width={width} height={height} aria-hidden>
          {nodes.flatMap((n) =>
            n.after.map((a) => {
              const from = nodes.find((m) => m.name === a)!;
              const [x1, y1, x2, y2] = [x(from) + W, y(from) + H / 2, x(n), y(n) + H / 2];
              const mid = x2 - GAP_X / 2;
              return <path key={`${a}-${n.name}`} d={`M${x1} ${y1} H${mid} V${y2} H${x2}`} />;
            }),
          )}
          {finals.length > 0 && <rect x={x(finals[0]) - 8} y={4} width={W + 16} height={finals.length * (H + GAP_Y) - GAP_Y + 16} rx={8} />}
        </svg>
        {nodes.map((n) => {
          const label = `${n.final ? 'Finally task' : 'Task'} ${n.name}${n.status ? `, ${n.status}` : ''}`;
          const inside = (
            <>
              <b>
                {n.tone && n.status && <i aria-hidden className={n.tone}>{n.status === 'Skipped' ? '»' : n.status === 'Pending' ? '○' : MARK[n.tone]}</i>} {n.name}
              </b>
              <small>{n.status ? `${n.status}${n.duration && n.duration !== '-' ? ` · ${n.duration}` : ''}` : n.task}{n.when ? ' · when' : ''}</small>
            </>
          );
          const at = { left: x(n), top: y(n), width: W, height: H };
          const opens = run && n.steps;
          return opens ? (
            <button key={n.name} type="button" className={`ocp-dag-node ${n.tone ?? ''}`} style={at} aria-label={label} title={n.steps!.map((s) => `${s.name}: ${s.text}`).join('\n')} onClick={() => ctx.navigate(`/k8s/ns/${ctx.p.namespace}/pipelineruns/${ctx.p.name}/logs?task=${n.name}`)}>
              {inside}
            </button>
          ) : (
            <div key={n.name} className="ocp-dag-node" style={at} role="img" aria-label={label}>
              {inside}
            </div>
          );
        })}
      </div>
      {finals.length > 0 && <small className="ocp-muted">The dashed frame holds the finally tasks: they run last, whatever happened before.</small>}
    </div>
  );
}

/** The log of a build, a task run, or a pipeline run (one task at a time). */
export function RunLogs({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  if (p.log.denied) return <Alert tone="error" title="Restricted access">You don't have access to this section due to cluster policy</Alert>;
  const tasks = p.logTasks as { name: string; tone: Tone; status: string }[] | undefined;
  return (
    <div className={tasks ? 'ocp-runlog' : undefined}>
      {tasks && (
        <ul className="ocp-plain" aria-label="Tasks">
          {tasks.map((t) => (
            <li key={t.name}>
              <button type="button" className="ocp-link" aria-current={t.name === p.logTask || undefined} onClick={() => ctx.navigate(`${p.path}?task=${t.name}`)}>
                <Status tone={t.tone}>{t.name}</Status>
              </button>
            </li>
          ))}
        </ul>
      )}
      <pre className="ocp-log" aria-label={p.logTask ? `Log of ${p.logTask}` : 'Log'} tabIndex={0}>
        {p.log.text || (p.log.gone ? 'The build has no pod, so there is no log.' : 'No log lines yet.')}
      </pre>
    </div>
  );
}

export function StreamTags({ ctx }: { ctx: Ctx }) {
  const tags = ctx.p.tags as string[][];
  return <Card title="Tags">{tags.length ? <Grid head={['Name', 'From', 'Identifier', 'Last updated', 'Error']} rows={tags} /> : <p className="ocp-empty">No tags</p>}</Card>;
}

export function Webhooks({ ctx }: { ctx: Ctx }) {
  const [shown, setShown] = useState<string>();
  return (
    <Card title="Webhooks">
      {(ctx.p.webhooks as { type: string; url: string; full?: string }[]).map((w) => (
        <div key={w.type} className="ocp-item">
          <strong>{w.type}</strong>
          {w.full && (
            <button type="button" className="ocp-link" onClick={() => setShown(shown === w.type ? undefined : w.type)}>
              {shown === w.type ? 'Hide secret' : 'Show URL with secret'}
            </button>
          )}
          <pre>{shown === w.type ? w.full : w.url}</pre>
        </div>
      ))}
    </Card>
  );
}

const TYPES: [WorkspaceChoice['type'], string][] = [['EmptyDirectory', 'Empty Directory'], ['PersistentVolumeClaim', 'PersistentVolumeClaim'], ['VolumeClaimTemplate', 'VolumeClaimTemplate'], ['ConfigMap', 'ConfigMap'], ['Secret', 'Secret']];

interface StartForm {
  name: string;
  params: { name: string; description: string; array: boolean; value: string; optional: boolean }[];
  workspaces: { name: string; description: string; optional: boolean }[];
  PersistentVolumeClaim: string[];
  Secret: string[];
  ConfigMap: string[];
}

export function StartPipeline({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const p = ctx.p;
  const f = p.startForm as StartForm;
  const [params, setParams] = useState(f.params.map((x) => x.value));
  const [spaces, setSpaces] = useState<WorkspaceChoice[]>(f.workspaces.map((w) => ({ name: w.name, type: 'EmptyDirectory', source: '' })));
  const [error, setError] = useState('');
  const change = (i: number, v: Partial<WorkspaceChoice>) => setSpaces(spaces.map((s, j) => (i === j ? { ...s, ...v } : s)));
  const named = (t: WorkspaceChoice['type']): t is 'PersistentVolumeClaim' | 'Secret' | 'ConfigMap' => t === 'PersistentVolumeClaim' || t === 'Secret' || t === 'ConfigMap';
  const ready = f.params.every((x, i) => x.optional || params[i].trim()) && spaces.every((s) => !named(s.type) || s.source);
  return (
    <Dialog
      title="Start Pipeline"
      submit="Start"
      onClose={onClose}
      disabled={!ready}
      onSubmit={() => {
        const o = pipelineRunObject({ name: f.name, namespace: p.namespace, pipeline: p.name, params: f.params.map((x, i) => ({ name: x.name, value: params[i], array: x.array })), workspaces: spaces });
        const r = ctx.api('POST', `${RUNS}/${p.namespace}/pipelineruns`, o);
        if (!r.ok) return setError(r.error);
        onClose();
        ctx.navigate(`/k8s/ns/${p.namespace}/pipelineruns/${f.name}`);
      }}
    >
      {f.params.length > 0 && <h3>Parameters</h3>}
      {f.params.map((x, i) => (
        <Text key={x.name} label={x.name} value={params[i]} set={(v) => setParams(params.map((y, j) => (i === j ? v : y)))} help={`${x.description}${x.array ? ' Separate the values with commas.' : ''}`.trim() || undefined} />
      ))}
      {f.workspaces.length > 0 && <h3>Workspaces</h3>}
      {f.workspaces.map((w, i) => {
        const t = spaces[i].type;
        return (
          <div key={w.name}>
            <Pick label={w.name} value={t} set={(v) => change(i, { type: v as WorkspaceChoice['type'], source: '' })} options={TYPES} help={w.description || undefined} />
            {named(t) && <Pick label={`${t} for ${w.name}`} value={spaces[i].source} set={(source) => change(i, { source })} options={[['', `Select a ${t}`], ...f[t]]} />}
          </div>
        );
      })}
      {!f.params.length && !f.workspaces.length && <p>This Pipeline has no parameters or workspaces.</p>}
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
    </Dialog>
  );
}

interface BuildInfo {
  name: string;
  link: string;
  git?: string;
  start: boolean;
  last?: { name: string; link: string; phase: string; tone: Tone; age: string };
}

/** The Builds part of a workload's panel in Topology. */
export function PanelBuilds({ ctx, builds }: { ctx: Ctx; builds: BuildInfo[] }) {
  if (!builds.length) return null;
  return (
    <>
      <h3>Builds</h3>
      {builds.map((b) => (
        <div key={b.name} className="ocp-item">
          <Link ctx={ctx} to={b.link}>{b.name}</Link>
          {b.start && (
            <button type="button" className="ocp-link" onClick={() => startBuild(ctx, ctx.p.scope, b.name, false)}>
              Start build
            </button>
          )}
          {b.last ? (
            <small>
              <Status tone={b.last.tone}>{b.last.phase}</Status> <Link ctx={ctx} to={b.last.link}>{b.last.name}</Link> ({b.last.age} ago) <Link ctx={ctx} to={`${b.last.link}/logs`}>View logs</Link>
            </small>
          ) : (
            <small className="ocp-muted">No builds yet</small>
          )}
        </div>
      ))}
    </>
  );
}
