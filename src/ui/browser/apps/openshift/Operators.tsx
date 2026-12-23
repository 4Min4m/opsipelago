import { useState } from 'react';
import { groupObject, namespaceObject, subscriptionObject } from '../../../../sim/openshift/console/forms';
import { Alert, Card, Check, Dialog, Link, Menu, PairList, Pick, send, Status, Table, Text, type Ctx, type Tone } from './common';
import { collection } from './Forms';
import { Conditions } from './Pages';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Pkg = Record<string, any> & { name: string; display: string };

/** The catalogue: a tile per operator, and one operator's description before it is installed. */
export function Catalog({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [filter, setFilter] = useState('');
  const chosen = (p.packages as Pkg[]).find((x) => x.name === p.selected);
  if (chosen) return <PackageDetails ctx={ctx} pkg={chosen} />;
  const words = filter.trim().toLowerCase();
  const shown = (p.packages as Pkg[]).filter((x) => `${x.display} ${x.name} ${x.short} ${x.categories.join(' ')}`.toLowerCase().includes(words));
  return (
    <>
      <h1>Software Catalog</h1>
      <p className="ocp-muted">Add shared applications, services, event sources, or source-to-image builders to your project. Cluster administrators install operators here.</p>
      <Alert tone="info" title="A small catalogue">
        The real catalogue has hundreds of operators and templates. This one has the three operators that do something in the simulator.
      </Alert>
      <div className="ocp-row">
        <input aria-label="Filter by keyword" placeholder="Filter by keyword…" value={filter} onChange={(e) => setFilter(e.target.value)} spellCheck={false} autoCapitalize="off" />
        <span className="ocp-muted">{shown.length} items</span>
      </div>
      <div className="ocp-tiles">
        {shown.map((x) => (
          <button key={x.name} type="button" className="ocp-tile" onClick={() => ctx.navigate(`${p.path}?selected=${x.name}`)}>
            <b>{x.display}</b>
            <small>Provided by {x.provider}</small>
            <span>{x.short}</span>
            {x.installed.length > 0 && <Status tone="ok">Installed</Status>}
          </button>
        ))}
      </div>
      {!shown.length && <p className="ocp-empty">No Results Match the Filter Criteria</p>}
    </>
  );
}

function PackageDetails({ ctx, pkg }: { ctx: Ctx; pkg: Pkg }) {
  const p = ctx.p;
  const there = pkg.installed[0] as string | undefined;
  return (
    <>
      <nav className="ocp-crumbs" aria-label="Breadcrumb">
        <Link ctx={ctx} to={p.path}>Software Catalog</Link> <span aria-hidden>›</span> Operator details
      </nav>
      <div className="ocp-head">
        <h1>{pkg.display}</h1>
        {there ? (
          <button type="button" className="ocp-btn" onClick={() => ctx.navigate(`/installed-operators/ns/${there}`)}>
            View installed operator
          </button>
        ) : (
          p.may && (
            <button type="button" className="ocp-btn primary" onClick={() => ctx.navigate(`/operatorhub/subscribe?pkg=${pkg.name}&catalog=redhat-operators&catalogNamespace=openshift-marketplace`)}>
              Install
            </button>
          )
        )}
      </div>
      {there && <Alert tone="info" title="Installed Operator">This Operator has been installed in the {there} namespace.</Alert>}
      {!there && !p.may && <Alert tone="info" title="Only a cluster administrator can install operators here">You may look at the catalogue; installing needs the right to create subscriptions.</Alert>}
      <Card title="Description">
        <p>{pkg.description}</p>
      </Card>
      <Card title="Details">
        <PairList pairs={[['Channel', pkg.defaultChannel], ['Version', pkg.latest], ['Capability level', pkg.capability], ['Source', pkg.source], ['Provider', pkg.provider], ['Categories', pkg.categories.join(', ')]]} />
      </Card>
    </>
  );
}

/** The install form: a namespace and an operator group where they are missing, then the subscription. */
export function Subscribe({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const pkg = p.pkg as Pkg;
  const [channel, setChannel] = useState<string>(pkg.defaultChannel);
  const versions = (pkg.channels as { name: string; versions: string[] }[]).find((c) => c.name === channel)!.versions;
  const [version, setVersion] = useState(versions[0]);
  const [mode, setMode] = useState(pkg.suggested && pkg.one ? 'one' : pkg.all ? 'all' : 'one');
  const [ns, setNs] = useState<string>(pkg.suggested ?? '');
  const [approval, setApproval] = useState('Automatic');
  const [error, setError] = useState('');
  const target = mode === 'all' ? 'openshift-operators' : ns;
  const known = (p.projects as string[]).includes(target);
  const install = () => {
    const post = (o: Record<string, any>, plural: string) => {
      const r = ctx.api('POST', collection(o.apiVersion, plural, o.metadata.namespace), o);
      if (!r.ok) setError(r.error);
      return r.ok;
    };
    if (!known && !post(namespaceObject(target), 'namespaces')) return;
    if (!p.groups[target] && !post(groupObject(target), 'operatorgroups')) return;
    if (post(subscriptionObject({ pkg: pkg.name, ns: target, channel, approval, startingCSV: version === versions[0] ? undefined : version, csv: pkg.name === 'openshift-cert-manager-operator' ? 'cert-manager-operator' : pkg.name }), 'subscriptions')) ctx.navigate(`/installed-operators/ns/${target}`);
  };
  return (
    <form
      className="ocp-form"
      onSubmit={(e) => {
        e.preventDefault();
        if (target) install();
      }}
    >
      <h1>Install Operator</h1>
      <p className="ocp-muted">Install your Operator by subscribing to one of the update channels to keep the Operator up to date. The strategy determines either manual or automatic updates.</p>
      <h2>{pkg.display}</h2>
      <Pick
        label="Update channel"
        value={channel}
        set={(c) => {
          setChannel(c);
          setVersion((pkg.channels as { name: string; versions: string[] }[]).find((x) => x.name === c)!.versions[0]);
        }}
        options={pkg.channels.map((c: { name: string }) => c.name)}
      />
      <Pick label="Version" value={version} set={setVersion} options={versions} />
      <Pick
        label="Installation mode"
        value={mode}
        set={setMode}
        options={[...(pkg.all ? [['all', 'All namespaces on the cluster (default)'] as [string, string]] : []), ...(pkg.one ? [['one', 'A specific namespace on the cluster'] as [string, string]] : [])]}
        help={mode === 'all' ? 'Operator will be available in all Namespaces.' : 'Operator will be available in a single Namespace only.'}
      />
      {mode === 'one' ? <Text label="Installed Namespace" value={ns} set={setNs} help={known || !ns ? undefined : `Namespace ${ns} does not exist and will be created.`} /> : <PairList pairs={[['Installed Namespace', 'openshift-operators']]} />}
      <Pick label="Update approval" value={approval} set={setApproval} options={['Automatic', 'Manual']} help={approval === 'Manual' ? 'Every update, the first installation included, waits until somebody approves it.' : 'New versions in the channel are installed by themselves.'} />
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
      <div className="ocp-actions">
        <button type="submit" className="ocp-btn primary" disabled={!target}>
          Install
        </button>
        <button type="button" className="ocp-btn plain" onClick={() => ctx.navigate('/catalog/all-namespaces')}>
          Cancel
        </button>
      </div>
    </form>
  );
}

export function InstalledOperators({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  return (
    <>
      <h1>Installed Operators</h1>
      <p className="ocp-muted">Installed Operators are represented by ClusterServiceVersions within this Namespace.</p>
      <Table ctx={ctx} head={p.head} rows={p.rows} empty="No Operators found" />
    </>
  );
}

const SAMPLE: Record<string, string> = { FileIntegrity: 'example-fileintegrity' };

export function Operator({ ctx }: { ctx: Ctx }) {
  const p = ctx.p;
  const [dialog, setDialog] = useState<string>();
  const s = p.subscription;
  const olm = (plural: string, name: string) => `${collection('operators.coreos.com/v1alpha1', plural, p.namespace)}/${name}`;
  const change = (spec: object) => send(ctx, 'PATCH', `${olm('subscriptions', s.name)}?patchType=merge`, { spec });
  const list = `/installed-operators/ns/${p.namespace}`;
  return (
    <>
      <nav className="ocp-crumbs" aria-label="Breadcrumb">
        <Link ctx={ctx} to={list}>Installed Operators</Link> <span aria-hidden>›</span> Operator details
      </nav>
      <div className="ocp-head">
        <h1>
          {p.title} {p.phase && <small><Status tone={p.tone as Tone}>{p.phase}</Status></small>}
        </h1>
        <Menu name="Actions" label="Actions ▾" items={p.may.remove && s ? [{ text: 'Uninstall Operator', run: () => setDialog('remove'), danger: true }] : []} />
      </div>
      {p.plan && (
        <Alert tone="warn" title={`InstallPlan ${p.plan.name} requires approval`}>
          <p>Version {p.plan.csv} is ready to be installed and waits for an administrator.</p>
          {p.may.approve && (
            <button type="button" className="ocp-btn primary" onClick={() => send(ctx, 'PATCH', `${olm('installplans', p.plan.name)}?patchType=merge`, { spec: { approved: true } })}>
              Approve
            </button>
          )}
        </Alert>
      )}
      {p.phase === 'Failed' && <Alert tone="error" title="The operator is not running">{p.message}</Alert>}
      {s?.status.message && <Alert tone="error" title="The subscription can't be resolved">{s.status.message}</Alert>}
      <div className="ocp-cols two">
        <Card title="Details">
          <PairList pairs={[['Version', p.version ?? '-'], ['Provider', p.provider ?? '-'], ['Namespace', p.namespace], ['Created', `${p.age} ago`]]} />
          <p>{p.description}</p>
        </Card>
        {s && (
          <Card title="Subscription">
            <PairList pairs={[['Update approval', s.approval], ['Installed version', s.installed], ['Starting version', s.starting], ['CatalogSource', s.source]]}>
              <div>
                <dt>Upgrade status</dt>
                <dd><Status tone={s.status.tone}>{s.status.text}</Status></dd>
              </div>
            </PairList>
            {p.may.edit && (
              <>
                <Pick label="Update channel" value={s.channel} set={(channel) => change({ channel })} options={s.channels.includes(s.channel) ? s.channels : [s.channel, ...s.channels]} />
                <Pick label="Update approval" value={s.approval} set={(installPlanApproval) => change({ installPlanApproval })} options={['Automatic', 'Manual']} />
              </>
            )}
          </Card>
        )}
      </div>
      {p.phase === 'Succeeded' && (
        <Card title="Provided APIs">
          {(p.apis as any[]).map((a) => (
            <div key={a.kind} className="ocp-api">
              <b>{a.display}</b>
              <p className="ocp-muted">{a.description}</p>
              {a.instances && a.instances.length > 0 && <Table ctx={ctx} head={['Name', 'Status']} rows={a.instances.map((i: any) => ({ name: i.name, link: i.link, cells: [i.status] }))} kind={a.kind} empty="" />}
              {SAMPLE[a.kind] && a.instances && (
                <button type="button" className="ocp-btn" onClick={() => setDialog(a.kind)}>
                  Create instance
                </button>
              )}
            </div>
          ))}
        </Card>
      )}
      <Card title="Conditions">
        <Conditions rows={p.conditions} />
      </Card>
      {dialog === 'remove' && (
        <Dialog
          title="Uninstall Operator?"
          submit="Uninstall"
          danger
          onClose={() => setDialog(undefined)}
          onSubmit={() => {
            if (send(ctx, 'DELETE', olm('subscriptions', s.name)) && (!p.name || send(ctx, 'DELETE', olm('clusterserviceversions', p.name)))) ctx.navigate(list);
          }}
        >
          <p>This will remove Operator {p.title} from {p.namespace}. Removing the Operator will not remove any of its custom resource definitions or managed resources.</p>
        </Dialog>
      )}
      {dialog === 'FileIntegrity' && <CreateIntegrity ctx={ctx} onClose={() => setDialog(undefined)} />}
    </>
  );
}

function CreateIntegrity({ ctx, onClose }: { ctx: Ctx; onClose: () => void }) {
  const [name, setName] = useState(SAMPLE.FileIntegrity);
  const [grace, setGrace] = useState('900');
  const [masters, setMasters] = useState(true);
  const [error, setError] = useState('');
  const ns = ctx.p.namespace;
  return (
    <Dialog
      title="Create FileIntegrity"
      submit="Create"
      onClose={onClose}
      disabled={!name}
      onSubmit={() => {
        const o = { apiVersion: 'fileintegrity.openshift.io/v1alpha1', kind: 'FileIntegrity', metadata: { name, namespace: ns }, spec: { config: { gracePeriod: Number(grace) || 900 }, ...(masters ? {} : { nodeSelector: { 'node-role.kubernetes.io/worker': '' } }) } };
        const r = ctx.api('POST', collection(o.apiVersion, 'fileintegrities', ns), o);
        if (!r.ok) return setError(r.error);
        onClose();
        ctx.navigate(`/k8s/ns/${ns}/fileintegrities/${name}`);
      }}
    >
      <Text label="Name" value={name} set={setName} />
      <Text label="Grace period" value={grace} set={setGrace} help="Seconds between two checks of a node (at least 10)." />
      <Check label="Check the control-plane nodes too" value={masters} set={setMasters} />
      {error && <Alert tone="error" title="An error occurred">{error}</Alert>}
    </Dialog>
  );
}
