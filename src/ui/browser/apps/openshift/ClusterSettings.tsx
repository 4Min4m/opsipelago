import { useState } from 'react';
import { Alert, Card, Check, Dialog, Link, Menu, PairList, Pick, send, Status, Table, Text, type Ctx, type Tone } from './common';
import { collection } from './Forms';
import { Conditions, Grid } from './Pages';

const CV = '/api/kubernetes/apis/config.openshift.io/v1/clusterversions/version?patchType=merge';
const POOLS = '/api/kubernetes/apis/machineconfiguration.openshift.io/v1/machineconfigpools';

interface Pool {
  name: string;
  done: number;
  total: number;
  paused: boolean;
  link: string;
}
interface Update {
  status: { text: string; tone: Tone };
  text: string;
  available: string[];
  conditional: { version: string; reason: string; message: string }[];
  channels: string[];
  notUpgradeable?: string;
  bars?: { operators: { done: number; total: number }; pools: Pool[] };
  updating: boolean;
  may: boolean;
  mayPools: boolean;
}

const minor = (v: string) => v.split('.').slice(0, 2).join('.');

export function Settings({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const tab = (id: string, text: string) => (
    <button type="button" role="tab" aria-selected={p.tab === id} onClick={() => ctx.navigate(id === 'details' ? '/settings/cluster' : `/settings/cluster/${id}`)}>
      {text}
    </button>
  );
  return (
    <>
      <h1>Cluster Settings</h1>
      <div className="ocp-tabs" role="tablist">
        {tab('details', 'Details')}
        {tab('clusteroperators', 'ClusterOperators')}
        {tab('globalconfig', 'Configuration')}
      </div>
      {p.tab === 'clusteroperators' ? (
        <Table ctx={ctx} head={p.head} rows={p.rows} kind="ClusterOperator" empty="No ClusterOperators found" />
      ) : p.tab === 'globalconfig' ? (
        <>
          <p className="ocp-muted">Edit the following resources to manage the configuration of your cluster.</p>
          <Table ctx={ctx} head={['Configuration resource', 'Description']} rows={p.mayOAuth ? [{ name: 'OAuth', link: '/settings/oauth', cells: ['OAuth holds cluster-wide information about OAuth. It is used to configure the integrated OAuth server, for example its identity providers.'] }] : []} empty="You may not see any configuration resource" />
          <p className="ocp-muted">The other resources of this page (APIServer, Image, Ingress, Network, Proxy, …) are not simulated.</p>
        </>
      ) : (
        <Details ctx={ctx} />
      )}
    </>
  );
}

function Details({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const u = p.update as Update;
  const [dialog, setDialog] = useState<'channel' | 'update'>();
  const close = () => setDialog(undefined);
  const offered = u.available.length + u.conditional.length > 0;
  return (
    <>
      <div className="ocp-cols two">
        <Card title={`Current version ${p.version}`}>
          <PairList pairs={[['Cluster ID', p.clusterID]]}>
            <div>
              <dt>Channel</dt>
              <dd>
                {p.channel || 'Not configured'}{' '}
                {u.may && (
                  <button type="button" className="ocp-link" aria-label="Edit channel" onClick={() => setDialog('channel')}>
                    ✎
                  </button>
                )}
              </dd>
            </div>
          </PairList>
        </Card>
        <Card title="Update status">
          <p>
            <Status tone={u.status.tone}>{u.status.text}</Status>
          </p>
          {u.text && <p className="ocp-muted ocp-pre">{u.text}</p>}
          {u.may && offered && !u.updating && (
            <button type="button" className="ocp-btn primary" onClick={() => setDialog('update')}>
              Select a version
            </button>
          )}
        </Card>
      </div>
      {u.notUpgradeable && (
        <Alert tone="warn" title="This cluster should not be updated to the next minor version.">
          <span className="ocp-pre">{u.notUpgradeable}</span>
        </Alert>
      )}
      {u.bars && (
        <Card title={u.updating ? 'Update progress' : 'Node updates'}>
          <Bar label="Cluster Operators" done={u.bars.operators.done} total={u.bars.operators.total} />
          {u.bars.pools.map((x) => (
            <div key={x.name} className="ocp-row">
              <Bar label={`${x.name === 'master' ? 'Control plane' : x.name.charAt(0).toUpperCase() + x.name.slice(1)} Nodes`} done={x.done} total={x.total} note={x.paused ? 'Paused' : undefined} />
              <Link ctx={ctx} to={x.link}>{x.name}</Link>
              {u.mayPools && x.name !== 'master' && (
                <button type="button" className="ocp-btn" onClick={() => send(ctx, 'PATCH', `${POOLS}/${x.name}?patchType=merge`, { spec: { paused: !x.paused } })}>
                  {x.paused ? 'Resume update' : 'Pause update'}
                </button>
              )}
            </div>
          ))}
        </Card>
      )}
      <Card title="Conditions">
        <Conditions rows={p.conditions} />
      </Card>
      <Card title="Update history">
        <Grid head={['Version', 'State', 'Started', 'Completed']} rows={p.history} />
      </Card>
      {dialog === 'channel' && <ChannelDialog ctx={ctx} update={u} onClose={close} />}
      {dialog === 'update' && <UpdateDialog ctx={ctx} update={u} onClose={close} />}
    </>
  );
}

function Bar({ label, done, total, note }: { label: string; done: number; total: number; note?: string }) {
  const percent = total ? Math.floor((done * 100) / total) : 100;
  return (
    <div className="ocp-bar">
      <span>
        {label} {note && <em>({note})</em>}
      </span>
      <progress aria-label={label} max={100} value={percent} />
      <span>
        {percent}% ({done} of {total})
      </span>
    </div>
  );
}

function ChannelDialog({ ctx, update, onClose }: { ctx: Ctx; update: Update; onClose: () => void }) {
  const [channel, setChannel] = useState<string>(ctx.p.channel ?? '');
  return (
    <Dialog title="Select channel" submit="Save" onClose={onClose} onSubmit={() => send(ctx, 'PATCH', CV, { spec: { channel } }) && onClose()}>
      <p className="ocp-muted">The current version is available in the channels listed in the dropdown below. Select a channel that reflects the desired version. Critical security updates will be delivered to any vulnerable channels.</p>
      <Pick label="Channel" value={channel} set={setChannel} options={update.channels} />
    </Dialog>
  );
}

function UpdateDialog({ ctx, update, onClose }: { ctx: Ctx; update: Update; onClose: () => void }) {
  const p = ctx.p;
  const [risky, setRisky] = useState(false);
  const offered = [...update.available, ...(risky ? update.conditional.map((c) => c.version) : [])];
  const [version, setVersion] = useState(update.available[0] ?? '');
  const [partial, setPartial] = useState('full');
  const known = update.conditional.find((c) => c.version === version);
  const blocked = update.notUpgradeable && version && minor(version) !== minor(p.version);
  const start = () => {
    const pools = (update.bars?.pools ?? []).map((x) => x.name);
    for (const name of partial === 'partial' ? [...new Set(['worker', ...pools])].filter((n) => n !== 'master') : []) if (!send(ctx, 'PATCH', `${POOLS}/${name}?patchType=merge`, { spec: { paused: true } })) return;
    if (send(ctx, 'PATCH', CV, { spec: { desiredUpdate: { version } } })) onClose();
  };
  return (
    <Dialog title="Update cluster" submit="Update" onClose={onClose} disabled={!version} onSubmit={start}>
      <PairList pairs={[['Current version', p.version]]} />
      {update.conditional.length > 0 && <Check label="Include versions with known issues" value={risky} set={setRisky} />}
      <Pick label="Select new version" value={version} set={setVersion} options={offered.length ? offered : [['', 'No version']]} />
      {known && <Alert tone="warn" title={`Known issue: ${known.reason}`}>{known.message}</Alert>}
      {blocked && <Alert tone="warn" title="The cluster will refuse this update for now"><span className="ocp-pre">{update.notUpgradeable}</span></Alert>}
      <Pick
        label="Update options"
        value={partial}
        set={setPartial}
        options={[['full', 'Full cluster update'], ['partial', 'Partial cluster update']]}
        help={partial === 'full' ? 'Control plane, worker and custom pool nodes are updated together. The cluster works on; pods move while nodes restart.' : 'The worker pool is paused: its nodes keep the old version until somebody resumes it.'}
      />
    </Dialog>
  );
}

// ------------------------------------------------------------------ identity providers

const OAUTH = '/api/kubernetes/apis/config.openshift.io/v1/oauths/cluster';

export function OAuth({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  return (
    <>
      <nav className="ocp-crumbs" aria-label="Breadcrumb">
        <Link ctx={ctx} to="/settings/cluster/globalconfig">Configuration</Link> <span aria-hidden>›</span> OAuth details
      </nav>
      <h1>OAuth: cluster</h1>
      <Card title="Identity providers">
        <p className="ocp-muted">Identity providers determine how users log into the cluster.</p>
        {p.may && <Menu name="Add identity provider" label="Add ▾" items={[{ text: 'HTPasswd', run: () => ctx.navigate('/settings/idp/htpasswd') }]} />}
        {p.providers.length ? <Grid head={['Name', 'Type', 'Mapping method', 'Secret in openshift-config']} rows={p.providers.map((x: Record<string, string>) => [x.name, x.type, x.mapping, x.secret ?? '-'])} /> : <p className="ocp-empty">No identity providers</p>}
        <p className="ocp-muted">LDAP, GitHub, GitLab, Google, OpenID Connect and the other provider types are not simulated.</p>
      </Card>
    </>
  );
}

export function HtpasswdForm({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [name, setName] = useState('htpasswd');
  const [file, setFile] = useState('');
  const [error, setError] = useState('');
  const taken = p.providers.some((x: { name: string }) => x.name === name);
  const add = () => {
    const secret = `htpasswd-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 20)}-${p.providers.length + 1}`;
    const made = ctx.api('POST', collection('v1', 'secrets', 'openshift-config'), { apiVersion: 'v1', kind: 'Secret', metadata: { name: secret, namespace: 'openshift-config' }, type: 'Opaque', stringData: { htpasswd: file.endsWith('\n') ? file : `${file}\n` } });
    if (!made.ok) return setError(made.error);
    const old = ctx.api('GET', OAUTH, undefined, { read: true });
    const all = ((old.data as { spec?: { identityProviders?: unknown[] } })?.spec?.identityProviders ?? []) as unknown[];
    const r = ctx.api('PATCH', `${OAUTH}?patchType=merge`, { spec: { identityProviders: [...all, { name, type: 'HTPasswd', mappingMethod: 'claim', htpasswd: { fileData: { name: secret } } }] } });
    if (!r.ok) return setError(r.error);
    ctx.navigate('/settings/oauth');
  };
  return (
    <form
      className="ocp-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (name && file.includes(':') && !taken) add();
      }}
    >
      <h1>Add Identity Provider: HTPasswd</h1>
      <p className="ocp-muted">HTPasswd validates usernames and passwords against a flat file generated using the htpasswd command.</p>
      <Text label="Name" value={name} set={setName} help={taken ? 'Another identity provider has this name.' : 'Unique name of the new identity provider. This cannot be changed later.'} />
      <label className="ocp-field">
        <span>HTPasswd file</span>
        <textarea className="ocp-editor small" aria-label="HTPasswd file" value={file} onChange={(e) => setFile(e.target.value)} spellCheck={false} />
        <small>Paste the lines of a file made with htpasswd -B: one user:hash per line.</small>
      </label>
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      <div className="ocp-actions">
        <button type="submit" className="ocp-btn primary" disabled={!name || !file.includes(':') || taken}>
          Add
        </button>
        <button type="button" className="ocp-btn plain" onClick={() => ctx.navigate('/settings/oauth')}>
          Cancel
        </button>
      </div>
    </form>
  );
}
