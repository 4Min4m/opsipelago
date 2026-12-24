import { describe, expect, it } from 'vitest';
import '../../../game/packs/kube';
import { buildInitialState } from '../../../game/initialState';
import { apiCall, browse, type WebPage } from '../../browser';
import { createShell } from '../../index';
import type { OpenShiftSeed } from '../cluster';
import { groupObject, namespaceObject, subscriptionObject } from './forms';

const CONSOLE = 'https://console-openshift-console.apps.ocp4.example.com';
/* eslint-disable @typescript-eslint/no-explicit-any */
const OAUTH = 'https://oauth-openshift.apps.ocp4.example.com';
const LOGIN = 'oc login https://api.ocp4.example.com:6443';
const K = '/api/kubernetes/apis';
const FIO = 'openshift-file-integrity';
const CV = `${K}/config.openshift.io/v1/clusterversions/version?patchType=merge`;

function signIn(user: string, password: string, seed: OpenShiftSeed = {}) {
  const sh = createShell(buildInitialState({ openshift: seed }));
  const open = (url: string): WebPage & Record<string, any> => {
    const v = browse(sh.state, url.startsWith('http') ? url : CONSOLE + url);
    if (v.kind !== 'page') throw new Error(JSON.stringify(v));
    return v.page as WebPage & Record<string, any>;
  };
  const p = open('/');
  const r = apiCall(sh.state, OAUTH, 'POST', `/login/htpasswd_provider?then=${encodeURIComponent(p.then)}`, { username: user, password });
  open(OAUTH + (r.data as { then: string }).then);
  return { open, run: (l: string) => sh.run(l, '').output.map((c) => c.text).join(''), call: (m: string, path: string, body?: unknown) => apiCall(sh.state, CONSOLE, m, path, body) };
}
const admin = (seed?: OpenShiftSeed) => signIn('admin', 'redhatocp', seed);

describe('operators in the console', () => {
  it('installs one from the catalogue, creates its object and takes it out again', () => {
    const { open, call, run } = admin();
    expect(open('/catalog/all-namespaces').packages.map((p: any) => p.name)).toContain('file-integrity-operator');
    const form = open('/operatorhub/subscribe?pkg=file-integrity-operator&catalog=redhat-operators&catalogNamespace=openshift-marketplace');
    expect(form).toMatchObject({ page: 'subscribe', pkg: { suggested: FIO, defaultChannel: 'stable' } });
    expect(call('POST', '/api/kubernetes/api/v1/namespaces', namespaceObject(FIO))).toMatchObject({ ok: true });
    expect(call('POST', `${K}/operators.coreos.com/v1/namespaces/${FIO}/operatorgroups`, groupObject(FIO))).toMatchObject({ ok: true });
    expect(call('POST', `${K}/operators.coreos.com/v1alpha1/namespaces/${FIO}/subscriptions`, subscriptionObject({ pkg: 'file-integrity-operator', csv: 'file-integrity-operator', ns: FIO, channel: 'stable', approval: 'Manual', startingCSV: '1.3.6' }))).toMatchObject({ ok: true });
    run('sleep 60');
    const list = open(`/installed-operators/ns/${FIO}`);
    expect(list.rows[0].cells[2].text).toBe('Requires approval');
    const waiting = open(list.rows[0].link);
    expect(waiting.plan.csv).toBe('file-integrity-operator.v1.3.6');
    const approve = (name: string) => call('PATCH', `${K}/operators.coreos.com/v1alpha1/namespaces/${FIO}/installplans/${name}?patchType=merge`, { spec: { approved: true } });
    expect(approve(waiting.plan.name)).toMatchObject({ ok: true });
    run('sleep 180');
    const at = `/installed-operators/ns/${FIO}/file-integrity-operator.v1.3.6`;
    expect(open(at)).toMatchObject({ phase: 'Succeeded', plan: { csv: 'file-integrity-operator.v1.4.0' }, subscription: { status: { text: 'Upgrade available' } } });
    approve(open(at).plan.name);
    run('sleep 180');
    // The old address now shows the version that replaced it.
    expect(open(at)).toMatchObject({ version: '1.4.0', phase: 'Succeeded', subscription: { status: { text: 'Up to date' } } });
    expect(open(at).plan).toBeUndefined();
    expect(call('POST', `${K}/fileintegrity.openshift.io/v1alpha1/namespaces/${FIO}/fileintegrities`, { apiVersion: 'fileintegrity.openshift.io/v1alpha1', kind: 'FileIntegrity', metadata: { name: 'nodes', namespace: FIO }, spec: { config: { gracePeriod: 60 } } })).toMatchObject({ ok: true });
    run('sleep 240');
    expect(open(`/k8s/ns/${FIO}/fileintegrities/nodes`).fields.find((f: string[]) => f[0] === 'Node statuses')[1]).toContain('worker-1: Succeeded');
    expect(call('DELETE', `${K}/operators.coreos.com/v1alpha1/namespaces/${FIO}/subscriptions/file-integrity-operator`)).toMatchObject({ ok: true });
    expect(call('DELETE', `${K}/operators.coreos.com/v1alpha1/namespaces/${FIO}/clusterserviceversions/file-integrity-operator.v1.4.0`)).toMatchObject({ ok: true });
    expect(open(`/installed-operators/ns/${FIO}`).rows.map((r: any) => r.namespace)).not.toContain(FIO);
  }, 15_000);

  it('a developer may look, not install', () => {
    const { open } = signIn('developer', 'developer');
    expect(open('/catalog/all-namespaces').may).toBe(false);
    expect(open('/operatorhub/subscribe?pkg=file-integrity-operator')).toMatchObject({ page: 'restricted' });
    expect(open('/installed-operators/all-namespaces')).toMatchObject({ page: 'restricted' });
    expect(open('/settings/oauth')).toMatchObject({ page: 'restricted' });
  });
});

describe('cluster settings', () => {
  it('chooses a channel, updates and shows how far it is', () => {
    const { open, call, run } = admin({ version: '4.21.14', channel: 'stable-4.21' });
    expect(open('/settings/cluster')).toMatchObject({ version: '4.21.14', progressing: false, update: { available: ['4.21.17'], status: { text: 'Available updates' }, may: true } });
    expect(call('PATCH', CV, { spec: { channel: 'stable-4.22' } })).toMatchObject({ ok: true });
    run('sleep 60');
    const u = open('/settings/cluster').update;
    expect(u.available).toContain('4.22.4');
    expect(u.conditional.map((c: any) => c.version)).toEqual(['4.22.5']);
    expect(call('PATCH', CV, { spec: { desiredUpdate: { version: '4.22.4' } } })).toMatchObject({ ok: true });
    run('sleep 900');
    const mid = open('/settings/cluster');
    expect(mid).toMatchObject({ progressing: true, pace: 60, update: { updating: true, status: { text: 'Update to 4.22.4 in progress' } } });
    expect(mid.update.bars.pools).toMatchObject([{ name: 'master', done: 0 }, { name: 'worker', done: 0 }]);
    expect(mid.update.bars.operators.done).toBeGreaterThan(0);
    expect(mid.update.bars.operators.done).toBeLessThan(mid.update.bars.operators.total);
    run('sleep 3000');
    expect(open('/settings/cluster')).toMatchObject({ version: '4.22.4', progressing: false, update: { updating: false } });
    expect(open('/settings/cluster').update.bars).toBeUndefined();
    expect(call('GET', '/api/console/version').data).toEqual({ version: '4.22.4' });
  }, 20_000);

  it('says what holds the next minor version, and which pool is paused', () => {
    const held = admin({ version: '4.21.14', channel: 'stable-4.22', operators: [{ package: 'file-integrity-operator', version: '1.3.6', approval: 'Manual' }] });
    expect(held.open('/settings/cluster').update.notUpgradeable).toContain('file-integrity-operator.v1.3.6');
    const { open, call, run } = admin({ version: '4.21.14', updatedTo: '4.22.3', paused: ['worker'] });
    expect(open('/settings/cluster')).toMatchObject({ progressing: false, update: { bars: { pools: [{ name: 'master', done: 3 }, { name: 'worker', done: 0, total: 2, paused: true }] } } });
    expect(open('/k8s/cluster/machineconfigpools').rows.map((r: any) => r.cells[1].text)).toEqual(['Up to date', 'Paused']);
    const pool = open('/k8s/cluster/machineconfigpools/worker');
    expect(pool.poolPaused).toBe(true);
    call('PATCH', `${pool.apiPath}?patchType=merge`, { spec: { paused: false } });
    run('sleep 60');
    expect(open('/k8s/cluster/machineconfigpools')).toMatchObject({ progressing: true });
    run('sleep 1200');
    expect(open('/settings/cluster').update.bars).toBeUndefined();
  }, 20_000);

  it('closes and opens a node for new pods', () => {
    const { open, call, run } = admin();
    const node = open('/k8s/cluster/nodes/worker-1');
    expect(node.unschedulable).toBe(false);
    expect(call('PATCH', `${node.apiPath}?patchType=merge`, { spec: { unschedulable: true } })).toMatchObject({ ok: true });
    run(`${LOGIN} -u admin -p redhatocp`);
    expect(run('oc get node worker-1')).toContain('Ready,SchedulingDisabled');
    expect(run(`oc get node worker-1 -o jsonpath='{.spec.taints[*].key}'`)).toContain('node.kubernetes.io/unschedulable');
    expect(open('/k8s/cluster/nodes').rows.find((r: any) => r.name === 'worker-1').cells[0].text).toBe('Ready, Scheduling disabled');
    call('PATCH', `${node.apiPath}?patchType=merge`, { spec: { unschedulable: null } });
    run('sleep 5');
    expect(run(`oc get node worker-1 -o jsonpath='{.spec.taints[*].key}'`)).toBe('');
  });

  it('adds an identity provider that people can log in with', () => {
    const { open, call, run } = admin();
    expect(open('/settings/oauth').providers).toMatchObject([{ name: 'htpasswd_provider', type: 'HTPasswd' }]);
    const line = run('htpasswd -nbB nadia welcome-2026').trim();
    expect(call('POST', '/api/kubernetes/api/v1/namespaces/openshift-config/secrets', { apiVersion: 'v1', kind: 'Secret', metadata: { name: 'htpasswd-new', namespace: 'openshift-config' }, type: 'Opaque', stringData: { htpasswd: `${line}\n` } })).toMatchObject({ ok: true });
    const oauth = `${K}/config.openshift.io/v1/oauths/cluster`;
    const old = (call('GET', oauth).data as any).spec.identityProviders;
    expect(call('PATCH', `${oauth}?patchType=merge`, { spec: { identityProviders: [...old, { name: 'staff', type: 'HTPasswd', mappingMethod: 'claim', htpasswd: { fileData: { name: 'htpasswd-new' } } }] } })).toMatchObject({ ok: true });
    run('sleep 120');
    expect(open('/settings/oauth').providers).toHaveLength(2);
    expect(run(`${LOGIN} -u nadia -p welcome-2026`)).toContain('Login successful.');
  });
});

describe('quotas in the console', () => {
  it('lists cluster quotas with the project ones, for administrators and for a project', () => {
    const { open, run, call } = admin();
    run(`${LOGIN} -u developer -p developer`);
    run('oc new-project shop');
    const quota = { apiVersion: 'quota.openshift.io/v1', kind: 'ClusterResourceQuota', metadata: { name: 'per-user' }, spec: { quota: { hard: { services: '1' } }, selector: { annotations: { 'openshift.io/requester': 'developer' } } } };
    expect(call('POST', `${K}/quota.openshift.io/v1/clusterresourcequotas`, quota)).toMatchObject({ ok: true });
    run('oc create quota own --hard=pods=5');
    run('oc create service clusterip a --tcp=80');
    const all = open('/k8s/all-namespaces/resourcequotas').rows.find((r: any) => r.name === 'per-user');
    expect(all).toMatchObject({ link: '/k8s/cluster/clusterresourcequotas/per-user', tone: 'warn' });
    expect(all.cells[2].text).toBe('1 resource reached quota');
    expect(open(all.link).name).toBe('per-user');
    expect(open('/k8s/ns/shop/resourcequotas').rows.map((r: any) => r.name)).toContain('per-user');
    expect(open('/k8s/ns/shop/import').kinds.filter((k: any) => k.kind === 'Project').map((k: any) => k.group)).toEqual(['project.openshift.io', 'config.openshift.io']);
  });
});
