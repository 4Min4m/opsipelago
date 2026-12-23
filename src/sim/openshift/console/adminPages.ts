/** Page models for whoever runs the cluster: the operator catalogue, installed operators, identity providers and cluster updates. */
import { can, check, listAs, StatusError } from '../../headlamp/api';
import { getObj, infoOf, listObjs, parseIso } from '../../kube/cluster';
import { humanDuration } from '../../kube/quantity';
import type { Identity } from '../../kube/rbac';
import type { J, KObj, KubeState } from '../../kube/types';
import { csvName, packageOf, PACKAGES, type Package } from '../admin/catalog';
import { versionOf } from '../admin/machineconfig';
import { condition } from '../admin/operators';
import { count } from '../admin/pools';
import { newest } from '../admin/versions';
import { operatorVersion } from '../admin/upgrade';
import type { Cell, Row, Tone } from './pages';

const denied = (title: string, e: unknown): J => {
  if (!(e instanceof StatusError)) throw e;
  return { page: 'restricted', title, details: e.message };
};
const COPIED = 'olm.copiedFrom';
const SUB = () => infoOf('Subscription');
const CSV = () => infoOf('ClusterServiceVersion');

// ------------------------------------------------------------------ the catalogue

function tile(ks: KubeState, p: Package): J {
  const subs = listObjs(ks, 'Subscription').filter((s) => s.spec.name === p.name);
  return {
    name: p.name, display: p.display, provider: p.provider, short: p.short, description: p.description, categories: p.categories, source: 'Red Hat Operators', capability: 'Seamless Upgrades',
    channels: Object.entries(p.channels).map(([name, b]) => ({ name, versions: b.map((x) => x.version) })), defaultChannel: p.defaultChannel,
    all: p.modes.includes('AllNamespaces'), one: p.modes.includes('OwnNamespace') || p.modes.includes('SingleNamespace'), suggested: p.suggestedNamespace, apis: p.crds.map((c) => ({ kind: c.kind, display: c.display, description: c.description })),
    installed: subs.map((s) => s.metadata.namespace), latest: p.channels[p.defaultChannel][0].version,
  };
}

export function catalogPage(ks: KubeState, id: Identity, ns: string | undefined, selected: string | null): J {
  const may = can(ks, id, 'create', SUB(), ns);
  return { page: 'catalog', title: 'Software Catalog', packages: PACKAGES.map((p) => tile(ks, p)), selected, may };
}

export function subscribePage(ks: KubeState, id: Identity, name: string | null, projects: string[]): J {
  const p = packageOf(name ?? '');
  if (!p) return { page: 'not-found', title: 'Page Not Found (404)' };
  const title = 'Install Operator';
  try {
    check(ks, id, 'create', SUB());
  } catch (e) {
    return denied(title, e);
  }
  return {
    page: 'subscribe', title, pkg: tile(ks, p), projects,
    // Namespaces with their operator groups: the form makes one only where there is none.
    groups: Object.fromEntries(listObjs(ks, 'OperatorGroup').map((g) => [g.metadata.namespace, g.spec.targetNamespaces ?? []])),
    mayNamespace: can(ks, id, 'create', infoOf('Namespace')),
  };
}

// ------------------------------------------------------------------ installed operators

const originals = (ks: KubeState, id: Identity, ns: string | undefined) => listAs(ks, id, CSV(), ns).filter((c) => ns || !c.metadata.labels?.[COPIED]);
const home = (c: KObj) => c.metadata.labels?.[COPIED] ?? c.metadata.namespace!;
const subOf = (ks: KubeState, c: KObj) => listObjs(ks, 'Subscription', home(c)).find((s) => s.status?.installedCSV === c.metadata.name || s.status?.currentCSV === c.metadata.name);
const pendingPlan = (ks: KubeState, s: KObj | undefined) => {
  const plan = s?.status?.installplan && getObj(ks, 'InstallPlan', s.metadata.namespace, s.status.installplan.name);
  return plan?.status?.phase === 'RequiresApproval' && !plan.spec.approved ? plan : undefined;
};

export const operatorLink = (c: KObj) => `/installed-operators/ns/${home(c)}/${c.metadata.name}`;
const phaseTone = (p: string | undefined): Tone => (p === 'Succeeded' ? 'ok' : p === 'Failed' ? 'error' : 'warn');

export function operatorsPage(ks: KubeState, id: Identity, ns: string | undefined, now: number): J {
  const title = 'Installed Operators';
  try {
    const csvs = originals(ks, id, ns);
    const waiting = listAs(ks, id, SUB(), ns).filter((s) => !s.status?.installedCSV && !csvs.some((c) => c.metadata.name === s.status?.currentCSV));
    const rows: Row[] = [
      ...csvs.map((c): Row => {
        const plan = pendingPlan(ks, subOf(ks, c));
        const wide = c.metadata.labels?.[COPIED] || listObjs(ks, 'OperatorGroup', c.metadata.namespace).some((g) => !(g.spec.targetNamespaces ?? []).length);
        const cells: Cell[] = [c.spec.version, wide ? 'All Namespaces' : c.metadata.namespace!, { text: `${c.status?.phase ?? 'Unknown'}${c.status?.phase === 'Succeeded' ? (plan ? ' · Upgrade available' : ' · Up to date') : ''}`, tone: plan ? 'warn' : phaseTone(c.status?.phase) }, humanDuration(now - parseIso(c.status?.lastUpdateTime ?? c.metadata.creationTimestamp)), (c.spec.customresourcedefinitions?.owned ?? []).map((o: J) => o.displayName).join(', ')];
        return { name: c.spec.displayName, namespace: home(c), link: operatorLink(c), cells };
      }),
      ...waiting.map((s): Row => {
        const plan = pendingPlan(ks, s);
        const failed = condition(s, 'ResolutionFailed');
        return { name: packageOf(s.spec.name)?.display ?? s.spec.name, namespace: s.metadata.namespace, link: `/installed-operators/ns/${s.metadata.namespace}/~sub/${s.metadata.name}`, cells: ['-', s.metadata.namespace!, failed ? { text: 'Cannot update', tone: 'error' } : plan ? { text: 'Requires approval', tone: 'warn' } : { text: 'Installing', tone: 'warn' }, humanDuration(now - parseIso(s.metadata.creationTimestamp)), '-'] };
      }),
    ];
    return { page: 'operators', title, head: ['Name', 'Namespace', 'Version', 'Managed Namespaces', 'Status', 'Last updated', 'Provided APIs'], rows, progressing: csvs.some((c) => !['Succeeded', 'Failed'].includes(c.status?.phase)) || waiting.some((s) => !pendingPlan(ks, s) && !condition(s, 'ResolutionFailed') && listObjs(ks, 'OperatorGroup', s.metadata.namespace).length > 0) };
  } catch (e) {
    return denied(title, e);
  }
}

/** One operator with its subscription; `~sub` = a subscription that has nothing installed yet. */
export function operatorPage(ks: KubeState, id: Identity, ns: string, name: string, sub: string | undefined, now: number): J {
  try {
    check(ks, id, 'get', name === '~sub' ? SUB() : CSV(), ns, name === '~sub' ? sub : name);
  } catch (e) {
    return denied(name, e);
  }
  const s = name === '~sub' ? getObj(ks, 'Subscription', ns, sub ?? '') : undefined;
  let csv = name === '~sub' ? (s && (getObj(ks, 'ClusterServiceVersion', ns, s.status?.installedCSV ?? '') ?? getObj(ks, 'ClusterServiceVersion', ns, s.status?.currentCSV ?? ''))) : getObj(ks, 'ClusterServiceVersion', ns, name);
  // After an update the old version is gone: show the one that took its place.
  csv ??= listObjs(ks, 'ClusterServiceVersion', ns).find((c) => c.spec.replaces === name);
  const own = s ?? (csv && subOf(ks, csv));
  if (!csv && !own) return { page: 'not-found', title: name, missing: `ClusterServiceVersion "${name}" not found` };
  const pkg = packageOf(own?.spec.name ?? '') ?? PACKAGES.find((p) => csv && csvName(p, csv.spec.version) === csv.metadata.name);
  const plan = pendingPlan(ks, own);
  const failed = own && condition(own, 'ResolutionFailed');
  const apis = (csv?.spec.customresourcedefinitions?.owned ?? []) as J[];
  const instances = (kind: string) => {
    const res = infoOf(kind);
    if (!res || !(ks.crds ?? []).includes(`${res.plural}.${res.apiVersion.split('/')[0]}`)) return undefined;
    return can(ks, id, 'list', res, ns) ? listObjs(ks, kind, ns).map((o) => ({ name: o.metadata.name, link: `/k8s/ns/${ns}/${res.plural}/${o.metadata.name}`, status: o.status?.phase ?? o.lastResult?.condition ?? '-' })) : undefined;
  };
  return {
    page: 'operator', title: csv?.spec.displayName ?? pkg?.display ?? name, namespace: ns, name: csv?.metadata.name,
    description: pkg?.description ?? csv?.spec.description, provider: pkg?.provider, version: csv?.spec.version,
    phase: csv?.status?.phase, tone: phaseTone(csv?.status?.phase), message: csv?.status?.message,
    age: humanDuration(now - parseIso((csv ?? own)!.metadata.creationTimestamp)),
    conditions: (csv?.status?.conditions ?? []).map((c: J) => ({ type: c.phase, status: '', reason: c.reason, message: c.message })),
    apis: apis.map((a) => ({ kind: a.kind, display: a.displayName, description: a.description, plural: infoOf(a.kind)?.plural, instances: instances(a.kind) })),
    subscription: own && {
      name: own.metadata.name, channel: own.spec.channel, approval: own.spec.installPlanApproval, source: own.spec.source, installed: own.status?.installedCSV ?? 'None', starting: own.spec.startingCSV ?? 'None', channels: Object.keys(pkg?.channels ?? {}),
      status: failed ? { text: 'Cannot update', tone: 'error', message: failed.message } : plan ? { text: 'Upgrade available', tone: 'warn' } : own.status?.state === 'AtLatestKnown' ? { text: 'Up to date', tone: 'ok' } : { text: 'Upgrading', tone: 'warn' },
    },
    plan: plan && { name: plan.metadata.name, csv: plan.spec.clusterServiceVersionNames[0] },
    may: { edit: can(ks, id, 'patch', SUB(), ns), approve: can(ks, id, 'patch', infoOf('InstallPlan'), ns), remove: can(ks, id, 'delete', SUB(), ns) && can(ks, id, 'delete', CSV(), ns) },
    progressing: csv ? !['Succeeded', 'Failed'].includes(csv.status?.phase) : !plan && !failed && listObjs(ks, 'OperatorGroup', ns).length > 0,
  };
}

// ------------------------------------------------------------------ cluster updates

/** What Cluster Settings shows about updates: what is offered, what stands in the way, and how far a running one is. */
export function updateModel(ks: KubeState, id: Identity, cv: KObj): J {
  const st = cv.status;
  const failing = condition(cv, 'Failing')?.status === 'True';
  const u = ks.openshift!.update;
  const accepted = condition(cv, 'ReleaseAccepted');
  const up = condition(cv, 'Upgradeable');
  const pools = listObjs(ks, 'MachineConfigPool').map((p) => {
    const c = count(ks, p);
    // Until the pool has its configuration of the new release, none of its nodes has begun.
    const waits = versionOf(getObj(ks, 'MachineConfig', undefined, p.spec.configuration?.name)) !== st.desired.version;
    return { name: p.metadata.name, done: waits ? 0 : c.updated, total: c.machines, paused: !!p.spec.paused, link: `/k8s/cluster/machineconfigpools/${p.metadata.name}`, moving: !p.spec.paused && condition(p, 'Updating')?.status === 'True' && condition(p, 'Degraded')?.status !== 'True' };
  });
  const ops = listObjs(ks, 'ClusterOperator');
  const available = ((st.availableUpdates ?? []) as J[]).map((r) => r.version).sort(newest);
  const conditional = ((st.conditionalUpdates ?? []) as J[]).map((c) => ({ version: c.release.version, reason: c.conditions[0].reason, message: c.conditions[0].message }));
  const status = failing ? { text: 'Failing', tone: 'error' } : accepted?.status === 'False' ? { text: `Unable to update to ${cv.spec.desiredUpdate?.version}`, tone: 'error' } : u ? { text: `Update to ${u.to} in progress`, tone: 'info' } : condition(cv, 'RetrievedUpdates')?.status === 'False' ? { text: 'Not retrieving updates', tone: 'warn' } : available.length ? { text: 'Available updates', tone: 'info' } : { text: 'Up to date', tone: 'ok' };
  const text = failing ? condition(cv, 'Failing')!.message : accepted?.status === 'False' ? accepted.message : u ? condition(cv, 'Progressing')!.message : condition(cv, 'RetrievedUpdates')?.status === 'False' ? condition(cv, 'RetrievedUpdates')!.message : '';
  const behind = pools.some((p) => p.done < p.total);
  return {
    status, text, available, conditional, channels: st.desired.channels ?? [],
    notUpgradeable: up?.status === 'False' ? up.message : undefined,
    bars: u || behind ? { operators: { done: ops.filter((o) => operatorVersion(o) === st.desired.version).length, total: ops.length }, pools } : undefined,
    updating: !!u, may: can(ks, id, 'patch', infoOf('ClusterVersion'), undefined, 'version'), mayPools: can(ks, id, 'patch', infoOf('MachineConfigPool')),
    moving: (!!u && !failing) || pools.some((p) => p.moving && p.done < p.total),
  };
}

// ------------------------------------------------------------------ identity providers

export function oauthPage(ks: KubeState, id: Identity, form: string | undefined): J {
  const res = infoOf('OAuth');
  try {
    check(ks, id, form ? 'update' : 'get', res, undefined, 'cluster');
  } catch (e) {
    return denied('OAuth', e);
  }
  const o = getObj(ks, 'OAuth', undefined, 'cluster')!;
  const providers = ((o.spec?.identityProviders ?? []) as J[]).map((p) => ({ name: p.name, type: p.type, mapping: p.mappingMethod ?? 'claim', secret: p.htpasswd?.fileData?.name }));
  const op = getObj(ks, 'ClusterOperator', undefined, 'authentication');
  if (form) return { page: 'idp-form', title: 'Add Identity Provider: HTPasswd', providers };
  return { page: 'oauth', title: 'cluster', providers, may: can(ks, id, 'update', res, undefined, 'cluster'), progressing: condition(op, 'Progressing')?.status === 'True' };
}
