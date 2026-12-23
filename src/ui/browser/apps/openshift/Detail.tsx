import { useState } from 'react';
import { parse as parseYaml } from 'yaml';
import { Graph, rebuild, runAgain, RunLogs, startBuild, StartPipeline, StreamTags, Webhooks } from './Builds';
import { Alert, Card, Dialog, Events, Kind, Link, Menu, PairList, patchJson, Pick, send, Status, Table, Text, type Ctx } from './common';
import { Conditions, Grid } from './Pages';
import { scaleTo } from './Topology';

const TAB: Record<string, string> = { details: 'Details', yaml: 'YAML', environment: 'Environment', logs: 'Logs', events: 'Events', terminal: 'Terminal', pods: 'Pods', replicasets: 'ReplicaSets', rolebindings: 'RoleBindings', builds: 'Builds', history: 'History', pipelineruns: 'PipelineRuns', taskruns: 'TaskRuns' };
const RESTARTABLE = ['Deployment', 'StatefulSet', 'DaemonSet'];

/** One object: its actions, and a tab for each view the console has of it. */
export function Detail({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [dialog, setDialog] = useState<'scale' | 'delete' | 'workload' | 'users' | 'start'>();
  const base = p.namespace ? `/k8s/ns/${p.namespace}/${p.plural}/${p.name}` : `/k8s/cluster/${p.plural}/${p.name}`;
  const go = (tab: string) => ctx.navigate(tab === 'details' ? base : `${base}/${tab}`);
  const close = () => setDialog(undefined);
  const stop = (status: string) => void send(ctx, 'PATCH', `${p.apiPath}?patchType=merge`, { spec: { status } });
  const items = [
    ...(p.kind === 'BuildConfig' && p.start && !p.binary ? [{ text: 'Start build', run: () => startBuild(ctx, p.namespace, p.name) }] : []),
    ...(p.kind === 'Build' && p.mayRebuild ? [{ text: 'Rebuild', run: () => rebuild(ctx) }] : []),
    ...(p.kind === 'Build' && p.mayCancel ? [{ text: 'Cancel build', run: () => void send(ctx, 'PATCH', patchJson(p.apiPath), [{ op: 'add', path: '/status/cancelled', value: true }]) }] : []),
    ...(p.startForm ? [{ text: 'Start', run: () => setDialog('start') }, ...(p.startForm.last ? [{ text: 'Start last run', run: () => runAgain(ctx, p.startForm.last) }] : [])] : []),
    ...(p.mayRerun ? [{ text: 'Rerun', run: () => runAgain(ctx, p.again) }] : []),
    ...(p.kind === 'PipelineRun' && p.mayCancel ? [{ text: 'Cancel', run: () => stop('CancelledRunFinally') }, { text: 'Stop', run: () => stop('StoppedRunFinally') }] : []),
    ...(p.can.scale ? [{ text: 'Edit Pod count', run: () => setDialog('scale') }] : []),
    ...(p.can.edit && RESTARTABLE.includes(p.kind)
      ? [{ text: 'Restart rollout', run: () => void send(ctx, 'PATCH', `${p.apiPath}?patchType=merge`, { spec: { template: { metadata: { annotations: { 'openshift.openshift.io/restartedAt': p.now } } } } }) }]
      : []),
    ...(p.can.edit && p.kind === 'Deployment' ? [{ text: p.paused ? 'Resume rollouts' : 'Pause rollouts', run: () => void send(ctx, 'PATCH', `${p.apiPath}?patchType=merge`, { spec: { paused: p.paused ? null : true } }) }] : []),
    ...(p.can.edit && p.kind === 'Node' ? [{ text: p.unschedulable ? 'Mark as schedulable' : 'Mark as unschedulable', run: () => void send(ctx, 'PATCH', `${p.apiPath}?patchType=merge`, { spec: { unschedulable: p.unschedulable ? null : true } }) }] : []),
    ...(p.can.edit && p.kind === 'MachineConfigPool' ? [{ text: p.poolPaused ? 'Resume updates' : 'Pause updates', run: () => void send(ctx, 'PATCH', `${p.apiPath}?patchType=merge`, { spec: { paused: !p.poolPaused } }) }] : []),
    ...(p.can.edit && p.kind === 'Group' ? [{ text: 'Add Users', run: () => setDialog('users') }] : []),
    ...(p.can.edit ? [{ text: `Edit ${p.kind}`, run: () => go(p.kind === 'Route' ? 'form' : 'yaml') }] : []),
    ...(p.can.delete ? [{ text: `Delete ${p.kind}`, run: () => setDialog('delete'), danger: true }] : []),
  ];
  return (
    <>
      <nav className="ocp-crumbs" aria-label="Breadcrumb">
        <Link ctx={ctx} to={p.listPath}>{p.label}</Link> <span aria-hidden>›</span> {p.kind} details
      </nav>
      <div className="ocp-head">
        <h1>
          <Kind kind={p.kind} /> {p.name} {p.badge && <small><Status tone={p.badge.tone}>{p.badge.text}</Status></small>}
        </h1>
        <div className="ocp-row">
          {p.kind === 'Secret' && p.workloads.length > 0 && (
            <button type="button" className="ocp-btn" onClick={() => setDialog('workload')}>
              Add Secret to workload
            </button>
          )}
          <Menu name="Actions" label="Actions ▾" items={items} />
        </div>
      </div>
      <div className="ocp-tabs" role="tablist">
        {(p.tabs as string[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={t === p.tab} onClick={() => go(t)}>
            {TAB[t]}
          </button>
        ))}
      </div>
      {p.paused && <Alert tone="info" title={`${p.name} is paused`}>This will stop any new rollouts or triggers from running until resumed.</Alert>}
      <Tab ctx={ctx} />
      {dialog === 'scale' && <ScaleDialog ctx={ctx} onClose={close} />}
      {dialog === 'delete' && <DeleteDialog ctx={ctx} kind={p.kind} name={p.name} apiPath={p.apiPath} onClose={close} onDone={() => ctx.navigate(p.listPath)} />}
      {dialog === 'workload' && <WorkloadDialog ctx={ctx} onClose={close} />}
      {dialog === 'start' && <StartPipeline ctx={ctx} onClose={close} />}
      {dialog === 'users' && <UsersDialog ctx={ctx} onClose={close} />}
    </>
  );
}

function Tab({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  switch (p.tab) {
    case 'yaml':
      return <YamlTab key={p.path} ctx={ctx} />;
    case 'environment':
      return <Environment ctx={ctx} />;
    case 'logs':
      return p.log ? <RunLogs ctx={ctx} /> : <Logs ctx={ctx} />;
    case 'history':
      return p.history.length ? <Grid head={['Tag', 'Image', 'Created']} rows={p.history} /> : <p className="ocp-empty">No images yet</p>;
    case 'events':
      return <Events ctx={ctx} events={p.events} />;
    case 'terminal':
      return (
        <Alert tone="info" title="The console's own terminal is not simulated">
          Open a shell in this pod from the terminal next to this page: <code>{`oc rsh -n ${p.namespace} ${p.name}`}</code>
        </Alert>
      );
    case 'pods':
      return p.pods.error ? <Alert tone="error" title={p.pods.error} /> : <Table ctx={ctx} head={p.pods.head} rows={p.pods.rows} kind="Pod" empty="No Pods found" />;
    case 'replicasets':
    case 'builds':
    case 'pipelineruns':
    case 'taskruns':
    case 'rolebindings':
      return (
        <>
          {p.tab === 'rolebindings' && p.can.edit && (
            <p>
              <button type="button" className="ocp-btn primary" onClick={() => ctx.navigate(`/k8s/ns/${p.name}/rolebindings/~new`)}>
                Create RoleBinding
              </button>
            </p>
          )}
          {p.table.error ? <Alert tone="error" title={p.table.error} /> : <Table ctx={ctx} head={p.table.head} rows={p.table.rows} kind={TAB[p.tab].replace(/s$/, '')} empty={`No ${TAB[p.tab]} found`} />}
        </>
      );
  }
  return <Details ctx={ctx} />;
}

function Labels({ map }: { map: Record<string, string> }) {
  const all = Object.entries(map);
  if (!all.length) return <>-</>;
  return (
    <ul className="ocp-labels">
      {all.map(([k, v]) => (
        <li key={k}>{v ? `${k}=${v}` : k}</li>
      ))}
    </ul>
  );
}

function Details({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [annotations, setAnnotations] = useState(false);
  return (
    <>
      {p.failed && <Alert tone="error" title={p.failed} />}
      {p.graph && <Graph ctx={ctx} />}
      <Card title={`${p.kind} details`}>
        <PairList pairs={[['Name', p.name], ...(p.namespace ? ([['Namespace', p.namespace]] as [string, string][]) : []), ...p.fields, ['Created', `${String(p.created).replace('T', ' ').replace(/(\.\d+)?Z$/, '')} (${p.age} ago)`]]}>
          <div>
            <dt>Labels</dt>
            <dd>
              <Labels map={p.labels} />
            </dd>
          </div>
          <div>
            <dt>Annotations</dt>
            <dd>
              <button type="button" className="ocp-link" aria-expanded={annotations} onClick={() => setAnnotations(!annotations)}>
                {Object.keys(p.annotations).length} annotations
              </button>
              {annotations && <Labels map={p.annotations} />}
            </dd>
          </div>
          {p.owner.map((o: { kind: string; name: string; link?: string }) => (
            <div key={o.name}>
              <dt>Owner</dt>
              <dd>
                <Kind kind={o.kind} /> <Link ctx={ctx} to={o.link}>{o.name}</Link>
              </dd>
            </div>
          ))}
        </PairList>
        {p.can.scale && (
          <div className="ocp-scale">
            <span>Pod count: {p.replicas}</span>
            <button type="button" className="ocp-btn" aria-label="Increase the Pod count" onClick={() => scaleTo(ctx, p.apiPath, p.replicas + 1)}>
              ▲
            </button>
            <button type="button" className="ocp-btn" aria-label="Decrease the Pod count" disabled={p.replicas === 0} onClick={() => scaleTo(ctx, p.apiPath, p.replicas - 1)}>
              ▼
            </button>
          </div>
        )}
      </Card>
      {p.tags && <StreamTags ctx={ctx} />}
      {p.webhooks?.length > 0 && <Webhooks ctx={ctx} />}
      {p.route && <RouteCards ctx={ctx} />}
      {p.containers && (
        <Card title="Containers">
          {p.containers.map((c: { name: string; image: string; state: string; reason?: string; message?: string; exitCode?: number; restarts: number; ports: string[]; last?: { reason?: string; exitCode?: number } }) => (
            <div key={c.name} className="ocp-item">
              <strong>{c.name}</strong>
              <Status tone={c.state === 'running' ? 'ok' : c.reason === 'ContainerCreating' || c.exitCode === 0 ? 'warn' : 'error'}>{c.state === 'running' ? 'Running' : c.reason}</Status>
              <small className="ocp-muted">
                {c.image} · {c.restarts} restarts{c.ports.length ? ` · ${c.ports.join(', ')}` : ''}
              </small>
              {c.message && <small>{c.message}</small>}
              {c.exitCode !== undefined && <small>Exit code: {c.exitCode}</small>}
              {c.last && (
                <small>
                  Last state: {c.last.reason} (exit code {c.last.exitCode})
                </small>
              )}
            </div>
          ))}
        </Card>
      )}
      {p.data && <Data data={p.data} secret={p.kind === 'Secret'} />}
      {p.users && (
        <Card title="Users">
          {p.users.length ? (
            <ul className="ocp-plain">
              {p.users.map((u: string) => (
                <li key={u}>
                  <Kind kind="User" /> {u}{' '}
                  {p.can.edit && (
                    <button type="button" className="ocp-link" onClick={() => send(ctx, 'PATCH', `${p.apiPath}?patchType=merge`, { users: p.users.filter((x: string) => x !== u) })}>
                      Remove {u}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="ocp-empty">No Users found</p>
          )}
        </Card>
      )}
      {p.rules && (
        <Card title="Rules">
          <Grid head={['Actions', 'API groups', 'Resources', 'Resource names']} rows={p.rules} />
        </Card>
      )}
      {p.conditions.length > 0 && (
        <Card title="Conditions">
          <Conditions rows={p.conditions} />
        </Card>
      )}
    </>
  );
}

function RouteCards({ ctx }: { ctx: Ctx }) {
  const r = ctx.p.route;
  return (
    <>
      <Card title="Location">
        <p>
          <Status tone={r.status.tone}>{r.status.text}</Status> {r.status.tone === 'ok' ? <Link ctx={ctx} to={r.location}>{r.location} ↗</Link> : r.location}
        </p>
        {r.status.message && <Alert tone="error" title="The route is not accepted by the router yet.">{r.status.message}</Alert>}
      </Card>
      <Card title="TLS settings">{r.tls ? <PairList pairs={[['Termination type', r.tls.termination], ['Insecure traffic', r.tls.insecure || 'None']]} /> : <p>TLS is not enabled.</p>}</Card>
      <Card title="Traffic">
        <p className="ocp-muted">This route splits traffic across the services below.</p>
        <div className="ocp-table-wrap">
          <table className="ocp-table">
            <thead>
              <tr>
                <th>Service</th>
                <th>Weight</th>
                <th>Percent</th>
              </tr>
            </thead>
            <tbody>
              {r.backends.map((b: { name: string; weight: number; percent: number; link?: string }) => (
                <tr key={b.name}>
                  <td>
                    <Kind kind="Service" /> <Link ctx={ctx} to={b.link}>{b.name}</Link>
                  </td>
                  <td>{b.weight}</td>
                  <td>{b.percent}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

function Data({ data, secret }: { data: Record<string, string>; secret: boolean }) {
  const [shown, setShown] = useState(!secret);
  return (
    <Card title="Data">
      {secret && (
        <button type="button" className="ocp-link" onClick={() => setShown(!shown)}>
          {shown ? 'Hide values' : 'Reveal values'}
        </button>
      )}
      {Object.entries(data).map(([k, v]) => (
        <div key={k} className="ocp-item">
          <strong>{k}</strong>
          <pre>{shown ? v : '••••••••'}</pre>
        </div>
      ))}
      {!Object.keys(data).length && <p className="ocp-empty">No data</p>}
    </Card>
  );
}

function YamlTab({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [text, setText] = useState<string>(p.yaml);
  const [error, setError] = useState('');
  const save = () => {
    let obj: unknown;
    try {
      obj = parseYaml(text);
    } catch (e) {
      return setError(`Error parsing YAML: ${(e as Error).message}`);
    }
    const r = ctx.api('PUT', p.apiPath, obj);
    setError(r.ok ? '' : r.error);
    if (r.ok) ctx.notify(`${p.name} has been updated.`, 'success');
  };
  return (
    <>
      <textarea className="ocp-editor" aria-label="YAML editor" value={text} readOnly={!p.can.edit} onChange={(e) => setText(e.target.value)} spellCheck={false} />
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      {text !== p.yaml && <p className="ocp-muted">Reload to see the version on the server; your changes would be lost.</p>}
      <div className="ocp-actions">
        {p.can.edit && (
          <button type="button" className="ocp-btn primary" onClick={save}>
            Save
          </button>
        )}
        <button
          type="button"
          className="ocp-btn"
          onClick={() => {
            setText(p.yaml);
            setError('');
          }}
        >
          Reload
        </button>
      </div>
    </>
  );
}

function Logs({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [container, setContainer] = useState<string>(p.containers[0]?.name ?? '');
  const [which, setWhich] = useState('Current log');
  if (!p.can.logs) return <Alert tone="error" title="Restricted access">You don't have access to this section due to cluster policy</Alert>;
  const r = ctx.api('GET', `${p.apiPath}/log?container=${encodeURIComponent(container)}${which === 'Previous log' ? '&previous=true' : ''}`, undefined, { read: true });
  return (
    <>
      <div className="ocp-row">
        {p.containers.length > 1 && <Pick label="Container" value={container} set={setContainer} options={p.containers.map((c: { name: string }) => c.name)} />}
        <Pick label="Log" value={which} set={setWhich} options={['Current log', 'Previous log']} />
      </div>
      <pre className="ocp-log" aria-label="Log" tabIndex={0}>
        {r.ok ? String(typeof r.data === 'string' ? r.data : JSON.stringify(r.data)) || 'No log lines yet.' : r.error}
      </pre>
    </>
  );
}

interface EnvVar {
  name: string;
  value?: string;
  valueFrom?: Record<string, { name?: string; key?: string; fieldPath?: string }>;
}
interface Source {
  kind: 'ConfigMap' | 'Secret';
  name: string;
  keys: string[];
}
type EnvFrom = { prefix?: string; configMapRef?: { name: string }; secretRef?: { name: string } };

/** The environment editor: plain values, single keys of a ConfigMap or Secret, and whole ones (envFrom). */
function Environment({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [index, setIndex] = useState(0);
  const c = p.envs[index] as { container: string; env: EnvVar[]; envFrom: EnvFrom[] };
  const [draft, setDraft] = useState<{ env: EnvVar[]; envFrom: EnvFrom[] }>();
  const [error, setError] = useState('');
  const env = draft?.env ?? c.env;
  const envFrom = draft?.envFrom ?? c.envFrom;
  const sources = (p.sources ?? []) as Source[];
  // A pod's containers can't change once it runs: the console shows them only.
  const editable = p.can.edit && p.kind !== 'Pod' && !p.owner.length;
  const set = (next: Partial<{ env: EnvVar[]; envFrom: EnvFrom[] }>) => setDraft({ env, envFrom, ...next });
  const change = (i: number, v: Partial<EnvVar>) => set({ env: env.map((e, j) => (i === j ? { ...e, ...v } : e)) });
  const refOf = (e: EnvVar) => e.valueFrom?.secretKeyRef ?? e.valueFrom?.configMapKeyRef;
  const save = () => {
    const at = `/spec/template/spec/containers/${index}`;
    const value = env.filter((e) => e.name);
    const own = p.envs[index].path as string | undefined;
    const r = ctx.api('PATCH', patchJson(p.apiPath), own ? [{ op: 'add', path: own, value }] : [{ op: 'add', path: `${at}/env`, value }, { op: 'add', path: `${at}/envFrom`, value: envFrom }]);
    setError(r.ok ? '' : r.error);
    if (r.ok) {
      setDraft(undefined);
      ctx.notify('Successfully updated the environment variables.', 'success');
    }
  };
  return (
    <>
      {p.envs.length > 1 && (
        <Pick
          label="Container"
          value={String(index)}
          set={(v) => {
            setIndex(Number(v));
            setDraft(undefined);
          }}
          options={p.envs.map((x: { container: string }, i: number) => [String(i), x.container])}
        />
      )}
      {!editable && <Alert tone="info" title={p.owner.length ? `Environment variables set from parent ${p.owner[0].name}` : 'These values are read-only'} />}
      <Card title="Single values (env)">
        {env.map((e, i) => {
          const ref = refOf(e);
          return (
            <div key={i} className="ocp-env">
              <input aria-label={`Name ${i + 1}`} placeholder="Name" value={e.name} readOnly={!editable} onChange={(x) => change(i, { name: x.target.value })} spellCheck={false} autoCapitalize="off" />
              {ref ? (
                <select
                  aria-label={`Value of ${e.name || i + 1}`}
                  disabled={!editable}
                  value={`${e.valueFrom?.secretKeyRef ? 'Secret' : 'ConfigMap'}/${ref.name}/${ref.key}`}
                  onChange={(x) => {
                    const [kind, name, ...key] = x.target.value.split('/');
                    change(i, { valueFrom: { [kind === 'Secret' ? 'secretKeyRef' : 'configMapKeyRef']: { name, key: key.join('/') } } });
                  }}
                >
                  <option value={`${e.valueFrom?.secretKeyRef ? 'Secret' : 'ConfigMap'}/${ref.name}/${ref.key}`}>{ref.name ? `${ref.name} / ${ref.key}` : 'Select a resource and key'}</option>
                  {sources.flatMap((s) => s.keys.map((k) => <option key={`${s.kind}${s.name}${k}`} value={`${s.kind}/${s.name}/${k}`}>{`${s.kind} ${s.name} / ${k}`}</option>))}
                </select>
              ) : e.valueFrom ? (
                <span>{JSON.stringify(e.valueFrom)}</span>
              ) : (
                <input aria-label={`Value ${i + 1}`} placeholder="Value" value={e.value ?? ''} readOnly={!editable} onChange={(x) => change(i, { value: x.target.value })} spellCheck={false} autoCapitalize="off" />
              )}
              {editable && (
                <button type="button" className="ocp-icon" aria-label={`Delete ${e.name || `row ${i + 1}`}`} onClick={() => set({ env: env.filter((_, j) => j !== i) })}>
                  ⊖
                </button>
              )}
            </div>
          );
        })}
        {!env.length && <p className="ocp-empty">No environment variables</p>}
        {editable && (
          <div className="ocp-row">
            <button type="button" className="ocp-link" onClick={() => set({ env: [...env, { name: '', value: '' }] })}>
              ⊕ Add more
            </button>
            {sources.length > 0 && (
              <button type="button" className="ocp-link" onClick={() => set({ env: [...env, { name: '', valueFrom: { configMapKeyRef: { name: '', key: '' } } }] })}>
                ⊕ Add from ConfigMap or Secret
              </button>
            )}
          </div>
        )}
      </Card>
      {!p.envs[index].path && <Card title="All values from existing ConfigMaps or Secrets (envFrom)">
        {envFrom.map((e, i) => (
          <div key={i} className="ocp-env">
            <span>
              <Kind kind={e.secretRef ? 'Secret' : 'ConfigMap'} /> {(e.secretRef ?? e.configMapRef)?.name}
              {e.prefix ? ` (prefix ${e.prefix})` : ''}
            </span>
            {editable && (
              <button type="button" className="ocp-icon" aria-label={`Remove ${(e.secretRef ?? e.configMapRef)?.name}`} onClick={() => set({ envFrom: envFrom.filter((_, j) => j !== i) })}>
                ⊖
              </button>
            )}
          </div>
        ))}
        {editable && (
          <Pick
            label="Add all from ConfigMap or Secret"
            value=""
            set={(v) => {
              const [kind, name] = v.split('/');
              if (name) set({ envFrom: [...envFrom, kind === 'Secret' ? { secretRef: { name } } : { configMapRef: { name } }] });
            }}
            options={[['', 'Select a resource'], ...sources.map((s): [string, string] => [`${s.kind}/${s.name}`, `${s.kind} ${s.name}`])]}
          />
        )}
      </Card>}
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      {editable && (
        <div className="ocp-actions">
          <button type="button" className="ocp-btn primary" disabled={!draft} onClick={save}>
            Save
          </button>
          <button type="button" className="ocp-btn" disabled={!draft} onClick={() => setDraft(undefined)}>
            Reload
          </button>
        </div>
      )}
    </>
  );
}

function ScaleDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [n, setN] = useState(String(ctx.p.replicas));
  return (
    <Dialog title="Edit Pod count" submit="Save" disabled={!/^\d+$/.test(n)} onClose={onClose} onSubmit={() => scaleTo(ctx, ctx.p.apiPath, Number(n)) && onClose()}>
      <p>{ctx.p.kind}s maintain the desired number of healthy pods.</p>
      <Text label="Pod count" type="number" value={n} set={setN} />
    </Dialog>
  );
}

/** Deleting a project takes everything in it along, so the console asks for its name. */
export function DeleteDialog({ ctx, kind, name, apiPath, onClose, onDone }: { ctx: Ctx; kind: string; name: string; apiPath: string; onClose: () => void; onDone: () => void }) {
  const [typed, setTyped] = useState('');
  const whole = kind === 'Project' || kind === 'Namespace';
  return (
    <Dialog
      title={`Delete ${kind}?`}
      submit="Delete"
      danger
      disabled={whole && typed !== name}
      onClose={onClose}
      onSubmit={() => {
        if (!send(ctx, 'DELETE', apiPath)) return;
        onClose();
        onDone();
      }}
    >
      {whole ? (
        <>
          <p>
            This action cannot be undone. It will destroy all pods, services and other objects in the namespace <strong>{name}</strong>.
          </p>
          <Text label={`Confirm deletion by typing ${name} below:`} value={typed} set={setTyped} />
        </>
      ) : (
        <p>
          Are you sure you want to delete <strong>{name}</strong>?
        </p>
      )}
    </Dialog>
  );
}

function UsersDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [text, setText] = useState('');
  const names = text.split(/[\s,]+/).filter(Boolean);
  return (
    <Dialog title="Add Users" submit="Save" disabled={!names.length} onClose={onClose} onSubmit={() => send(ctx, 'PATCH', `${ctx.p.apiPath}?patchType=merge`, { users: [...new Set([...ctx.p.users, ...names])] }) && onClose()}>
      <p>Add new Users to Group {ctx.p.name}.</p>
      <Text label="Users" value={text} set={setText} />
    </Dialog>
  );
}

function WorkloadDialog({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const p = ctx.p;
  const [to, setTo] = useState('');
  const [as, setAs] = useState('env');
  const [prefix, setPrefix] = useState('');
  const [mount, setMount] = useState('');
  const save = () => {
    const r = ctx.api('GET', to, undefined, { read: true });
    if (!r.ok) return ctx.notify(r.error);
    const spec = (r.data as { spec: { template: { spec: { containers: Record<string, unknown[]>[]; volumes?: unknown[] } } } }).spec.template.spec;
    const at = '/spec/template/spec';
    const each = (key: string, value: unknown) => spec.containers.map((c, i) => ({ op: 'add', path: `${at}/containers/${i}/${key}`, value: [...(c[key] ?? []), value] }));
    const ops = as === 'env' ? each('envFrom', { ...(prefix ? { prefix } : {}), secretRef: { name: p.name } }) : [{ op: 'add', path: `${at}/volumes`, value: [...(spec.volumes ?? []), { name: p.name, secret: { secretName: p.name } }] }, ...each('volumeMounts', { name: p.name, readOnly: true, mountPath: mount })];
    if (!send(ctx, 'PATCH', patchJson(to), ops)) return;
    onClose();
    const w = p.workloads.find((x: { apiPath: string }) => x.apiPath === to);
    ctx.navigate(`/k8s/ns/${p.namespace}/${w.kind.toLowerCase()}s/${w.name}/environment`);
  };
  return (
    <Dialog title="Add secret to workload" submit="Save" disabled={!to || (as === 'volume' && !mount.startsWith('/'))} onClose={onClose} onSubmit={save}>
      <p>Add all values from {p.name} to a workload as environment variables or a volume.</p>
      <Pick label="Add this secret to workload" value={to} set={setTo} options={[['', 'Select a workload'], ...p.workloads.map((w: { apiPath: string; kind: string; name: string }): [string, string] => [w.apiPath, `${w.kind} ${w.name}`])]} />
      <Pick label="Add secret as" value={as} set={setAs} options={[['env', 'Environment variables'], ['volume', 'Volume']]} />
      {as === 'env' ? <Text label="Prefix" value={prefix} set={setPrefix} /> : <Text label="Mount path" value={mount} set={setMount} />}
    </Dialog>
  );
}
