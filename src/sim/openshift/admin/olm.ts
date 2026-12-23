/**
 * Operator Lifecycle Manager: a Subscription follows a channel of the catalogue, an InstallPlan is approved (by hand or by
 * itself), a ClusterServiceVersion goes Pending → InstallReady → Installing → Succeeded, and the operator is there.
 */
import { certManagerInstalled, installCertManager } from '../../certmanager/kinds';
import { emit, getObj, iso, listObjs, newMeta, parseIso, putObj, removeObj, suffix } from '../../kube/cluster';
import { registerKind } from '../../kube/extensions';
import type { J, KObj, KubeState } from '../../kube/types';
import { annotateProject } from '../projects';
import { kind } from '../kinds';
import { bundleImage, bundleOf, csvName, packageOf, PACKAGES, type Bundle, type Package } from './catalog';
import { dropCondition, operatorStatus, setCondition } from './operators';
import { minorOf, nextMinor } from './versions';

const GROUP = 'operators.coreos.com';
export const MARKET = 'openshift-marketplace';
const INFOS = {
  sub: kind('Subscription', 'subscriptions', GROUP, true, ['sub', 'subs'], 'subscription', 'v1alpha1'),
  csv: kind('ClusterServiceVersion', 'clusterserviceversions', GROUP, true, ['csv', 'csvs'], 'clusterserviceversion', 'v1alpha1'),
  ip: kind('InstallPlan', 'installplans', GROUP, true, ['ip'], 'installplan', 'v1alpha1'),
  og: kind('OperatorGroup', 'operatorgroups', GROUP, true, ['og']),
  cat: kind('CatalogSource', 'catalogsources', GROUP, true, ['catsrc'], 'catalogsource', 'v1alpha1'),
  pkg: kind('PackageManifest', 'packagemanifests', 'packages.operators.coreos.com', true),
};
export const OLM_CRDS = Object.values(INFOS).map((i) => i.crd);
const GLOBAL = 'openshift-operators';
const COPIED = 'olm.copiedFrom';

const platform = (ns: string) => /^(openshift|kube)(-|$)/.test(ns);
const isCopy = (o: KObj) => !!o.metadata.labels?.[COPIED];
const groupsIn = (ks: KubeState, ns: string) => listObjs(ks, 'OperatorGroup', ns);
const allNamespaces = (og: KObj) => !(og.spec?.targetNamespaces ?? []).length && !og.spec?.selector;

// ------------------------------------------------------------------ what a new cluster has

const CATALOGS: [string, string, string][] = [
  ['certified-operators', 'Certified Operators', 'Red Hat'],
  ['community-operators', 'Community Operators', 'Red Hat'],
  ['redhat-operators', 'Red Hat Operators', 'Red Hat'],
];

function manifest(ks: KubeState, t0: number, p: Package, ns: string): KObj {
  return {
    apiVersion: 'packages.operators.coreos.com/v1',
    kind: 'PackageManifest',
    metadata: newMeta(ks, t0, p.name, ns, { labels: { catalog: p.source, 'catalog-namespace': MARKET } }),
    spec: {},
    status: {
      catalogSource: p.source,
      catalogSourceDisplayName: 'Red Hat Operators',
      catalogSourceNamespace: MARKET,
      catalogSourcePublisher: 'Red Hat',
      channels: Object.entries(p.channels).map(([name, bundles]) => ({
        currentCSV: csvName(p, bundles[0].version),
        currentCSVDesc: { displayName: p.display, description: p.description, installModes: modesOf(p), provider: { name: p.provider }, version: bundles[0].version, annotations: { categories: p.categories.join(', '), ...(p.suggestedNamespace ? { 'operatorframework.io/suggested-namespace': p.suggestedNamespace } : {}) } },
        entries: bundles.map((b) => ({ name: csvName(p, b.version), version: b.version })),
        name,
      })),
      defaultChannel: p.defaultChannel,
      packageName: p.name,
      provider: { name: p.provider },
    },
  } as KObj;
}

const modesOf = (p: Package) => (['OwnNamespace', 'SingleNamespace', 'MultiNamespace', 'AllNamespaces'] as const).map((type) => ({ supported: p.modes.includes(type), type }));

export interface OperatorSeed {
  package: string;
  namespace?: string;
  channel?: string;
  version?: string;
  approval?: 'Automatic' | 'Manual';
}

export function installOlm(ks: KubeState, t0: number): void {
  for (const [name, displayName, publisher] of CATALOGS)
    putObj(ks, {
      apiVersion: `${GROUP}/v1alpha1`,
      kind: 'CatalogSource',
      metadata: newMeta(ks, t0, name, MARKET, {}),
      spec: { displayName, image: `registry.redhat.io/redhat/${name.replace('operators', 'operator')}-index:v4.22`, priority: -100, publisher, sourceType: 'grpc', updateStrategy: { registryPoll: { interval: '10m' } } },
      status: { connectionState: { address: `${name}.${MARKET}.svc:50051`, lastConnect: iso(t0 + 600_000), lastObservedState: 'READY' } },
    });
  for (const p of PACKAGES) putObj(ks, manifest(ks, t0, p, MARKET));
  putObj(ks, { apiVersion: `${GROUP}/v1`, kind: 'OperatorGroup', metadata: newMeta(ks, t0, 'global-operators', GLOBAL, { annotations: { 'olm.providedAPIs': '' } }), spec: { upgradeStrategy: 'Default' }, status: { lastUpdated: iso(t0), namespaces: [''] } });
  seedOperator(ks, t0, { package: 'openshift-pipelines-operator-rh' });
}

/** An operator that was installed long ago. */
export function seedOperator(ks: KubeState, t0: number, s: OperatorSeed): void {
  const p = packageOf(s.package);
  if (!p) throw new Error(`openshift.operators: unknown package ${s.package}`);
  const ns = s.namespace ?? p.suggestedNamespace ?? GLOBAL;
  const channel = s.channel ?? p.defaultChannel;
  const bundle = s.version ? p.channels[channel].find((b) => b.version === s.version) : p.channels[channel][0];
  if (!bundle) throw new Error(`openshift.operators: ${s.package} has no version ${s.version} in channel ${channel}`);
  if (!getObj(ks, 'Namespace', undefined, ns)) {
    putObj(ks, { apiVersion: 'v1', kind: 'Namespace', metadata: newMeta(ks, t0, ns, undefined, { labels: { 'kubernetes.io/metadata.name': ns } }), spec: { finalizers: ['kubernetes'] }, status: { phase: 'Active' } });
    annotateProject(ks, getObj(ks, 'Namespace', undefined, ns)!);
  }
  if (!groupsIn(ks, ns).length) putObj(ks, { apiVersion: `${GROUP}/v1`, kind: 'OperatorGroup', metadata: newMeta(ks, t0, `${ns}-${suffix(`og-${ns}`, 5)}`, ns, {}), spec: { targetNamespaces: [ns], upgradeStrategy: 'Default' }, status: { lastUpdated: iso(t0), namespaces: [ns] } });
  const sub: KObj = { apiVersion: `${GROUP}/v1alpha1`, kind: 'Subscription', metadata: newMeta(ks, t0, p.name, ns, {}), spec: { channel, installPlanApproval: s.approval ?? 'Automatic', name: p.name, source: p.source, sourceNamespace: MARKET, startingCSV: csvName(p, bundle.version) }, status: {} };
  putObj(ks, sub);
  const plan = makePlan(ks, sub, csvName(p, bundle.version), t0);
  plan.spec.approved = true;
  plan.status = { phase: 'Complete', conditions: [{ lastTransitionTime: iso(t0), lastUpdateTime: iso(t0), status: 'True', type: 'Installed' }] };
  const csv = makeCsv(ks, sub, p, bundle, t0);
  deploy(ks, csv, p, bundle, t0);
  phase(csv, t0 + 60_000, 'Succeeded', 'InstallSucceeded', 'install strategy completed with no errors');
  Object.assign(sub.status, { currentCSV: csv.metadata.name, installedCSV: csv.metadata.name, state: 'AtLatestKnown', lastUpdated: iso(t0) });
}

// ------------------------------------------------------------------ the pieces

function makePlan(ks: KubeState, sub: KObj, csv: string, now: number): KObj {
  const manual = sub.spec.installPlanApproval === 'Manual';
  const n = listObjs(ks, 'InstallPlan', sub.metadata.namespace).length;
  const plan: KObj = {
    apiVersion: `${GROUP}/v1alpha1`,
    kind: 'InstallPlan',
    metadata: newMeta(ks, now, `install-${suffix(`plan-${sub.metadata.uid}-${n}-${now}`, 5)}`, sub.metadata.namespace, { generateName: 'install-', generation: 1, ownerReferences: [{ apiVersion: sub.apiVersion, blockOwnerDeletion: false, controller: false, kind: 'Subscription', name: sub.metadata.name, uid: sub.metadata.uid }] }),
    spec: { approval: manual ? 'Manual' : 'Automatic', approved: !manual, clusterServiceVersionNames: [csv], generation: n + 1 },
    status: { phase: manual ? 'RequiresApproval' : 'Installing' },
  };
  putObj(ks, plan);
  Object.assign((sub.status ??= {}), { currentCSV: csv, installPlanGeneration: n + 1, installPlanRef: { apiVersion: plan.apiVersion, kind: 'InstallPlan', name: plan.metadata.name, namespace: sub.metadata.namespace, uid: plan.metadata.uid }, installplan: { apiVersion: plan.apiVersion, kind: 'InstallPlan', name: plan.metadata.name, uuid: plan.metadata.uid }, state: 'UpgradePending', lastUpdated: iso(now) });
  return plan;
}

function makeCsv(ks: KubeState, sub: KObj, p: Package, b: Bundle, now: number, replaces?: string): KObj {
  const csv: KObj = {
    apiVersion: `${GROUP}/v1alpha1`,
    kind: 'ClusterServiceVersion',
    metadata: newMeta(ks, now, csvName(p, b.version), sub.metadata.namespace, {
      annotations: { capabilities: 'Seamless Upgrades', categories: p.categories.join(','), ...(b.maxOpenShift ? { 'olm.properties': `[{"type": "olm.maxOpenShiftVersion", "value": "${b.maxOpenShift}"}]` } : {}) },
      labels: { [`operators.coreos.com/${p.name}.${sub.metadata.namespace}`.slice(0, 84)]: '' },
    }),
    spec: {
      customresourcedefinitions: { owned: p.crds.map((c) => ({ description: c.description, displayName: c.display, kind: c.kind, name: c.name })) },
      description: p.description,
      displayName: p.display,
      install: { spec: { deployments: p.deployments.map((d) => ({ name: d.name })) }, strategy: 'deployment' },
      installModes: modesOf(p),
      maturity: 'stable',
      provider: { name: p.provider },
      ...(replaces ? { replaces } : {}),
      version: b.version,
    },
    status: {},
  };
  putObj(ks, csv);
  return csv;
}

/** Phases as OLM records them: the newest in `status`, all of them in `status.conditions`. */
function phase(csv: KObj, at: number, name: string, reason: string, message: string): void {
  const last = csv.status?.conditions?.at(-1);
  if (last?.phase === name && last.reason === reason && last.message === message) return;
  const c = { lastTransitionTime: iso(at), lastUpdateTime: iso(at), message, phase: name, reason };
  const all = [...(csv.status?.conditions ?? []), c].slice(-20);
  csv.status = { ...c, conditions: all };
}

function deploy(ks: KubeState, csv: KObj, p: Package, b: Bundle, now: number): void {
  const ns = csv.metadata.namespace!;
  ks.crds = [...new Set([...(ks.crds ?? []), ...p.crds.map((c) => c.name)])];
  for (const d of p.deployments) {
    const image = bundleImage(d.image, b.version);
    ks.images[image] = { process: `/usr/bin/${d.name}`, ...d.app };
    const old = getObj(ks, 'Deployment', ns, d.name);
    const labels = { name: d.name, 'olm.owner': csv.metadata.name, 'olm.owner.kind': 'ClusterServiceVersion', 'olm.owner.namespace': ns };
    const spec = { progressDeadlineSeconds: 600, replicas: d.replicas, revisionHistoryLimit: 1, selector: { matchLabels: { name: d.name } }, strategy: { type: 'RollingUpdate', rollingUpdate: { maxSurge: '25%', maxUnavailable: '25%' } }, template: { metadata: { labels: { name: d.name } }, spec: { restartPolicy: 'Always', terminationGracePeriodSeconds: 10, dnsPolicy: 'ClusterFirst', schedulerName: 'default-scheduler', securityContext: {}, serviceAccountName: 'default', serviceAccount: 'default', containers: [{ name: d.name, image, imagePullPolicy: 'IfNotPresent', resources: { requests: { cpu: '10m', memory: '20Mi' } }, terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'File' }] } } };
    if (old) {
      Object.assign(old.metadata.labels!, labels);
      old.spec = spec;
      old.metadata.generation = (old.metadata.generation ?? 1) + 1;
    } else putObj(ks, { apiVersion: 'apps/v1', kind: 'Deployment', metadata: newMeta(ks, now, d.name, ns, { labels, generation: 1 }), spec, status: {} });
  }
}

// ------------------------------------------------------------------ the controllers

const RETRY = 10_000;

function resolve(ks: KubeState, sub: KObj, now: number): void {
  const ns = sub.metadata.namespace!;
  const s = sub.spec;
  const st: J = (sub.status ??= {});
  const p = s.source === packageOf(s.name)?.source && s.sourceNamespace === MARKET ? packageOf(s.name) : undefined;
  const source = getObj(ks, 'CatalogSource', s.sourceNamespace, s.source);
  const bundles = p?.channels[s.channel ?? p.defaultChannel];
  const installed = st.installedCSV as string | undefined;
  const why = !source
    ? `no operators found from catalog ${s.source} in namespace ${s.sourceNamespace} referenced by subscription ${sub.metadata.name}`
    : !p
      ? `no operators found in package ${s.name} in the catalog referenced by subscription ${sub.metadata.name}`
      : !bundles
        ? `no operators found in channel ${s.channel} of package ${s.name} in the catalog referenced by subscription ${sub.metadata.name}`
        : !installed && s.startingCSV && !bundles.some((b) => csvName(p, b.version) === s.startingCSV)
          ? `no operators found with name ${s.startingCSV} in channel ${s.channel ?? p.defaultChannel} of package ${s.name} in the catalog referenced by subscription ${sub.metadata.name}`
          : undefined;
  if (why) {
    const text = `constraints not satisfiable: ${why}, subscription ${sub.metadata.name} exists`;
    const n = getObj(ks, 'Namespace', undefined, ns);
    if (n && !(st.conditions ?? []).some((c: J) => c.type === 'ResolutionFailed' && c.message === text)) emit(ks, now, n, 'Warning', 'ResolutionFailed', text, 'operator-lifecycle-manager');
    setCondition(sub, now, 'ResolutionFailed', true, 'ConstraintsNotSatisfiable', text);
    return;
  }
  dropCondition(sub, 'ResolutionFailed');
  setCondition(sub, parseIso(sub.metadata.creationTimestamp), 'CatalogSourcesUnhealthy', false, 'AllCatalogSourcesHealthy', 'all available catalogsources are healthy');
  if (!groupsIn(ks, ns).length) return;
  const want = !installed && s.startingCSV ? bundles!.find((b) => csvName(p!, b.version) === s.startingCSV)! : bundles![0];
  const target = csvName(p!, want.version);
  if (installed === target) {
    st.state = 'AtLatestKnown';
    st.currentCSV = target;
    return;
  }
  const plan = st.installplan && getObj(ks, 'InstallPlan', ns, st.installplan.name);
  if (plan && plan.spec.clusterServiceVersionNames.includes(target)) {
    st.state = 'UpgradePending';
    st.currentCSV = target;
    const pending = plan.status.phase === 'RequiresApproval';
    if (pending) setCondition(sub, parseIso(plan.metadata.creationTimestamp), 'InstallPlanPending', true, 'RequiresApproval', '');
    else dropCondition(sub, 'InstallPlanPending');
    if (pending && !plan.spec.approved) return;
    const have = getObj(ks, 'ClusterServiceVersion', ns, target);
    if (!have) {
      if (plan.status.phase === 'Complete') return;
      if (now - parseIso(plan.metadata.creationTimestamp) < 4000 && plan.spec.approval === 'Automatic') return;
      plan.status = { phase: 'Complete', conditions: [{ lastTransitionTime: iso(now), lastUpdateTime: iso(now), status: 'True', type: 'Installed' }] };
      makeCsv(ks, sub, p!, want, now, installed);
      if (installed) {
        const old = getObj(ks, 'ClusterServiceVersion', ns, installed);
        if (old) phase(old, now, 'Replacing', 'BeingReplaced', `being replaced by csv: ${target}`);
      }
    }
    return;
  }
  if (now - parseIso(sub.metadata.creationTimestamp) < RETRY) return;
  makePlan(ks, sub, target, now);
}

/** Why a CSV can't be installed where it is. */
function misplaced(ks: KubeState, csv: KObj): [string, string] | undefined {
  const ogs = groupsIn(ks, csv.metadata.namespace!);
  if (!ogs.length) return ['NoOperatorGroup', 'csv in namespace with no operatorgroups'];
  if (ogs.length > 1) return ['TooManyOperatorGroups', "csv created in namespace with multiple operatorgroups, can't pick one automatically"];
  const mode = allNamespaces(ogs[0]) ? 'AllNamespaces' : ogs[0].spec.targetNamespaces?.length > 1 ? 'MultiNamespace' : ogs[0].spec.targetNamespaces?.[0] === csv.metadata.namespace ? 'OwnNamespace' : 'SingleNamespace';
  if ((csv.spec.installModes as J[]).find((m) => m.type === mode)?.supported) return undefined;
  return ['UnsupportedOperatorGroup', `${mode} InstallModeType not supported, cannot configure to watch ${mode === 'AllNamespaces' ? 'all namespaces' : mode === 'OwnNamespace' ? 'own namespace' : `${ogs[0].spec.targetNamespaces.length} namespaces`}`];
}

function reconcileCsv(ks: KubeState, csv: KObj, now: number): void {
  const known = bundleOf(csv.metadata.name);
  if (!known) {
    phase(csv, now, 'Failed', 'NotSimulated', 'opsipelago: only operators of the simulated catalogue can be installed (oc get packagemanifests -n openshift-marketplace)');
    return;
  }
  const { pkg, bundle } = known;
  const ns = csv.metadata.namespace!;
  for (;;) {
    const at = csv.status?.lastTransitionTime ? parseIso(csv.status.lastTransitionTime) : now;
    const p = csv.status?.phase;
    if (p === 'Replacing') {
      const next = listObjs(ks, 'ClusterServiceVersion', ns).find((c) => c.spec.replaces === csv.metadata.name);
      if (next?.status?.phase === 'Succeeded' && now - parseIso(next.status.lastTransitionTime) >= 2000) removeObj(ks, csv);
      return;
    }
    const wrong = misplaced(ks, csv);
    if (wrong) return phase(csv, now, 'Failed', ...wrong);
    if (!p || (p === 'Failed' && ['NoOperatorGroup', 'TooManyOperatorGroups', 'UnsupportedOperatorGroup'].includes(csv.status.reason))) {
      phase(csv, now, 'Pending', 'RequirementsUnknown', 'requirements not yet checked');
      return;
    }
    if (p === 'Pending') {
      if (now < at + 3000) return;
      phase(csv, at + 3000, 'InstallReady', 'AllRequirementsMet', 'all requirements found, attempting install');
      continue;
    }
    if (p === 'InstallReady') {
      if (now < at + 2000) return;
      deploy(ks, csv, pkg, bundle, now);
      phase(csv, now, 'Installing', 'InstallSucceeded', 'waiting for install components to report healthy');
      return;
    }
    const waiting = pkg.deployments.find((d) => {
      const o = getObj(ks, 'Deployment', ns, d.name);
      return !o || (o.status?.observedGeneration ?? 0) < (o.metadata.generation ?? 1) || (o.status?.updatedReplicas ?? 0) < d.replicas || (o.status?.availableReplicas ?? 0) < d.replicas;
    });
    if (p === 'Installing') {
      if (waiting) {
        const m = `installing: waiting for deployment ${waiting.name} to become ready: deployment "${waiting.name}" not available: Deployment does not have minimum availability.`;
        if (now - at > 3000) csv.status.message = m;
        return;
      }
      if (now < at + 5000) return;
      phase(csv, now, 'Succeeded', 'InstallSucceeded', 'install strategy completed with no errors');
      emit(ks, now, csv, 'Normal', 'InstallSucceeded', 'install strategy completed with no errors', 'operator-lifecycle-manager');
      for (const sub of listObjs(ks, 'Subscription', ns)) if (sub.status?.currentCSV === csv.metadata.name) Object.assign(sub.status, { installedCSV: csv.metadata.name, state: 'AtLatestKnown', lastUpdated: iso(now) });
      return;
    }
    if (p === 'Succeeded') {
      for (const d of pkg.deployments) if (!getObj(ks, 'Deployment', ns, d.name)) phase(csv, now, 'Failed', 'ComponentUnhealthy', `installing: waiting for deployment ${d.name} to become ready: deployments.apps "${d.name}" not found`);
      if (pkg.name === 'openshift-cert-manager-operator' && now - at > 15_000 && !(certManagerInstalled(ks) && getObj(ks, 'Namespace', undefined, 'cert-manager'))) {
        installCertManager(ks, now);
        const n = getObj(ks, 'Namespace', undefined, 'cert-manager');
        if (n) annotateProject(ks, n);
      }
      return;
    }
    if (p === 'Failed' && csv.status.reason === 'ComponentUnhealthy') {
      if (now < at + 5000) return;
      phase(csv, now, 'Pending', 'NeedsReinstall', `installing: waiting for deployment to become ready`);
      return;
    }
    return;
  }
}

/** An operator that watches every namespace is shown in each of them; packages are too. */
function copies(ks: KubeState, now: number): void {
  const csvs = listObjs(ks, 'ClusterServiceVersion');
  const wide = csvs.filter((c) => !isCopy(c) && groupsIn(ks, c.metadata.namespace!).some(allNamespaces));
  for (const c of csvs) if (isCopy(c) && !wide.some((w) => w.metadata.name === c.metadata.name && w.metadata.namespace === c.metadata.labels![COPIED])) removeObj(ks, c);
  for (const n of listObjs(ks, 'Namespace')) {
    const ns = n.metadata.name;
    if (platform(ns) || n.status?.phase === 'Terminating' || n.metadata.deletionTimestamp) continue;
    for (const w of wide) {
      if (w.metadata.namespace === ns) continue;
      const have = getObj(ks, 'ClusterServiceVersion', ns, w.metadata.name);
      if (!have) putObj(ks, { ...structuredClone(w), metadata: newMeta(ks, now, w.metadata.name, ns, { labels: { [COPIED]: w.metadata.namespace! }, annotations: w.metadata.annotations }), status: { ...structuredClone(w.status), reason: 'Copied', message: `The operator is running in ${w.metadata.namespace} but is managing this namespace` } });
      else if (have.status.phase !== w.status.phase) have.status = { ...structuredClone(w.status), reason: 'Copied', message: have.status.message };
    }
    for (const p of PACKAGES) if (!getObj(ks, 'PackageManifest', ns, p.name)) putObj(ks, manifest(ks, parseIso(n.metadata.creationTimestamp), p, ns));
  }
}

/** Installed operators that do not run on the next minor version hold the cluster at this one. */
function gate(ks: KubeState, now: number): void {
  const at = minorOf(getObj(ks, 'ClusterVersion', undefined, 'version')?.status?.desired?.version ?? '4.22');
  const held = listObjs(ks, 'ClusterServiceVersion').flatMap((c) => {
    const max = !isCopy(c) && /maxOpenShiftVersion", "value": "([\d.]+)"/.exec(c.metadata.annotations?.['olm.properties'] ?? '')?.[1];
    return max && Number(max.split('.')[1]) <= Number(at.split('.')[1]) ? [`- maximum supported OCP version for ${c.metadata.namespace}/${c.metadata.name} is ${max}`] : [];
  });
  operatorStatus(ks, now, 'operator-lifecycle-manager', 'Upgradeable', !held.length, held.length ? 'IncompatibleOperatorsInstalled' : 'AsExpected', held.length ? `ClusterServiceVersions blocking minor version upgrades to ${nextMinor(at)}.0 or higher:\n${held.join('\n')}` : '');
}

export function olmController(ks: KubeState, now: number): void {
  for (const og of listObjs(ks, 'OperatorGroup')) if (!og.status?.namespaces) og.status = { lastUpdated: iso(now), namespaces: allNamespaces(og) ? [''] : [...og.spec.targetNamespaces] };
  for (const sub of listObjs(ks, 'Subscription')) {
    // Uninstalled by hand: the subscription is what would bring it back.
    const at = sub.status?.installedCSV;
    if (at && !getObj(ks, 'ClusterServiceVersion', sub.metadata.namespace, at) && sub.status.currentCSV === at) continue;
    resolve(ks, sub, now);
  }
  for (const csv of listObjs(ks, 'ClusterServiceVersion')) if (!isCopy(csv)) reconcileCsv(ks, csv, now);
  for (const d of listObjs(ks, 'Deployment')) {
    const owner = d.metadata.labels?.['olm.owner'];
    if (owner && !getObj(ks, 'ClusterServiceVersion', d.metadata.namespace, owner)) removeObj(ks, d);
  }
  copies(ks, now);
  gate(ks, now);
}

// ------------------------------------------------------------------ kinds

const need = (o: J, ...paths: string[]) => paths.filter((p) => !p.split('.').reduce((x: J, k) => x?.[k], o)).map((p) => `${p}: Required value`);

export function registerOlmKinds(): void {
  const cols = (info: (typeof INFOS)[keyof typeof INFOS], head: string[], cells: (o: KObj, age: (o: KObj) => string) => string[], validate?: (o: J, ks: KubeState) => string[]) =>
    registerKind({ info, validate, columns: (objs, age) => ({ head, rows: objs.map((o) => ({ obj: o, cells: cells(o, age) })) }) });
  cols(INFOS.sub, ['NAME', 'PACKAGE', 'SOURCE', 'CHANNEL'], (o) => [o.metadata.name, o.spec.name, o.spec.source, o.spec.channel ?? ''], (o) => {
    if (o.spec && !o.spec.installPlanApproval) o.spec.installPlanApproval = 'Automatic';
    const e = need(o, 'spec.name', 'spec.source', 'spec.sourceNamespace');
    if (o.spec && !['Automatic', 'Manual'].includes(o.spec.installPlanApproval)) e.push(`spec.installPlanApproval: Unsupported value: "${o.spec.installPlanApproval}": supported values: "Automatic", "Manual"`);
    return e;
  });
  cols(INFOS.ip, ['NAME', 'CSV', 'APPROVAL', 'APPROVED'], (o) => [o.metadata.name, o.spec.clusterServiceVersionNames?.[0] ?? '', o.spec.approval, String(!!o.spec.approved)]);
  cols(INFOS.csv, ['NAME', 'DISPLAY', 'VERSION', 'RELEASE', 'REPLACES', 'PHASE'], (o) => [o.metadata.name, o.spec?.displayName ?? '', o.spec?.version ?? '', '', o.spec?.replaces ?? '', o.status?.phase ?? '']);
  cols(INFOS.og, ['NAME', 'AGE'], (o, age) => [o.metadata.name, age(o)], (o) => ((o.spec ??= {}), (o.spec.upgradeStrategy ??= 'Default'), []));
  cols(INFOS.cat, ['NAME', 'DISPLAY', 'TYPE', 'PUBLISHER', 'AGE'], (o, age) => [o.metadata.name, o.spec?.displayName ?? '', o.spec?.sourceType ?? '', o.spec?.publisher ?? '', age(o)], () => ['spec.image: opsipelago: other catalogue images are not simulated; the operators are in redhat-operators']);
  cols(INFOS.pkg, ['NAME', 'CATALOG', 'AGE'], (o, age) => [o.metadata.name, o.status?.catalogSourceDisplayName ?? '', age(o)]);
}

