import { describe, expect, it } from 'vitest';
import { runCheck } from '../../../game/validators';
import type { Check, InitialStateSpec } from '../../../game/types';
import type { OpenShiftSeed } from '../cluster';
import { world } from '../testing/web';

const cluster = (seed: OpenShiftSeed = {}, more: InitialStateSpec = {}) => {
  const w = world({ spec: { openshift: { login: 'admin', ...seed }, ...more } });
  return { ...w, holds: (c: Check) => runCheck(c, { state: w.state, outputs: [] }).passed };
};
const WEB = 'quay.io/redhattraining/hello-world-nginx:v1.0';
const OLD: OpenShiftSeed = { version: '4.21.14', channel: 'stable-4.21' };
const FIO = 'openshift-file-integrity';
const motd = (role: string, text: string) => `apiVersion: machineconfiguration.openshift.io/v1
kind: MachineConfig
metadata:
  name: 99-motd
  labels: {machineconfiguration.openshift.io/role: ${role}}
spec:
  config:
    ignition: {version: 3.4.0}
    storage:
      files: [{path: /etc/motd, mode: 0644, overwrite: true, contents: {source: "data:,${text}%0A"}}]
`;

describe('cluster updates', () => {
  it('offers what the channel holds, and refuses the rest', () => {
    const { run } = cluster(OLD);
    expect(run('oc adm upgrade').out).toContain('Channel: stable-4.21');
    expect(run('oc adm upgrade').out).toMatch(/Recommended updates:\n\n {2}VERSION {5}IMAGE\n {2}4\.21\.17 /);
    expect(run('oc adm upgrade').out).not.toContain('4.22.3 ');
    expect(run('oc adm upgrade --to=4.22.3')).toMatchObject({ code: 1 });
    expect(run('oc adm upgrade --to=9.9.9').err).toContain('is not one of the possible targets: 4.21.17');
    run('oc adm upgrade channel stable-4.22');
    run('sleep 60');
    expect(run('oc adm upgrade').out).toContain('4.22.4 ');
    expect(run('oc adm upgrade recommend').err).toContain('not simulated');
  });

  it('takes the control plane and the nodes to the new release', () => {
    const { run, holds } = cluster({ ...OLD, channel: 'stable-4.22' });
    expect(run('oc adm upgrade --to=4.22.3').code).toBe(0);
    run('sleep 600');
    expect(run('oc adm upgrade').out).toContain('An upgrade is in progress');
    expect(run('oc adm upgrade status').out).toContain('Target Version:  4.22.3 (from 4.21.14)');
    expect(holds({ type: 'clusterVersion', version: '4.22' })).toBe(false);
    run('sleep 3600');
    expect(holds({ type: 'clusterVersion', version: '4.22', nodes: true })).toBe(true);
    expect(holds({ type: 'clusterVersion', version: '4.2' })).toBe(false);
    expect(run('oc get nodes').out).not.toContain('v1.34');
    expect(run('oc version').out).toContain('Server Version: 4.22.3');
  }, 20_000);

  it('leaves a paused pool behind, and goes on when it is resumed', () => {
    const { run, holds } = cluster({ version: '4.21.14', updatedTo: '4.22.3', paused: ['worker'] });
    expect(holds({ type: 'clusterVersion', version: '4.22.3' })).toBe(true);
    expect(holds({ type: 'clusterVersion', version: '4.22.3', nodes: true })).toBe(false);
    expect(holds({ type: 'machineConfigPool', name: 'worker', updated: false, paused: true })).toBe(true);
    run(`oc patch mcp/worker --type merge -p '{"spec":{"paused":false}}'`);
    expect(run('oc wait mcp/worker --for=condition=Updated --timeout=40m').out).toContain('condition met');
    expect(holds({ type: 'clusterVersion', version: '4.22.3', nodes: true })).toBe(true);
  }, 20_000);
});

describe('machine configs', () => {
  it('reach the nodes of their pool, one after the other', () => {
    const { run, holds } = cluster({}, { files: { '/home/student/m.yaml': motd('worker', 'hello') } });
    run('oc apply -f m.yaml');
    run('sleep 45');
    expect(run('oc get nodes').out.match(/SchedulingDisabled/g)).toHaveLength(1);
    expect(run('oc wait mcp/worker --for=condition=Updated --timeout=30m').code).toBe(0);
    expect(holds({ type: 'nodeFile', pool: 'worker', path: '/etc/motd', contains: 'hello' })).toBe(true);
    expect(holds({ type: 'nodeFile', pool: 'master', path: '/etc/motd', contains: 'hello' })).toBe(false);
    expect(holds({ type: 'nodeFile', pool: 'worker', path: '/etc/no-such-file', contains: null })).toBe(true);
    // Somebody edits the declared file by hand: the pool says so.
    run(`oc debug node/worker-0 -- chroot /host sh -c 'echo me > /etc/motd'`);
    run('sleep 120');
    expect(run('oc get mcp worker').out).toMatch(/worker .*True +2 /);
    expect(run('oc describe node worker-0').out).toContain('content mismatch for file "/etc/motd"');
  }, 20_000);

  it('wait at a disruption budget that lets no pod go', () => {
    const { run, holds } = cluster({}, { files: { '/home/student/m.yaml': motd('worker', 'hello') } });
    run('oc new-project shop');
    run(`oc create deployment web --image=${WEB} --replicas=2`);
    run('oc create pdb web --selector=app=web --min-available=2');
    run('sleep 40');
    run('oc apply -f m.yaml');
    run('sleep 1200');
    expect(holds({ type: 'machineConfigPool', name: 'worker', updated: false })).toBe(true);
    expect(run('oc get pods').out.match(/Running/g)).toHaveLength(2);
    run(`oc patch pdb web --type merge -p '{"spec":{"minAvailable":1}}'`);
    run('sleep 900');
    expect(holds({ type: 'machineConfigPool', name: 'worker', updated: true, paused: false })).toBe(true);
  }, 20_000);
});

describe('operators from the catalogue', () => {
  const sub = (approval: string) => `apiVersion: operators.coreos.com/v1alpha1
kind: Subscription
metadata: {name: file-integrity-operator, namespace: ${FIO}}
spec: {channel: stable, installPlanApproval: ${approval}, name: file-integrity-operator, source: redhat-operators, sourceNamespace: openshift-marketplace}
`;
  const group = `apiVersion: operators.coreos.com/v1
kind: OperatorGroup
metadata: {name: fio, namespace: ${FIO}}
spec: {targetNamespaces: [${FIO}]}
`;

  it('need an operator group, and an approval when somebody asked for one', () => {
    const { run, holds } = cluster({}, { files: { '/home/student/sub.yaml': sub('Manual'), '/home/student/group.yaml': group } });
    run(`oc create namespace ${FIO}`);
    run('oc apply -f sub.yaml');
    run('sleep 120');
    expect(run(`oc get installplan -n ${FIO}`).all).toContain('No resources found');
    run('oc apply -f group.yaml');
    run('sleep 60');
    expect(run(`oc get installplan -n ${FIO}`).out).toMatch(/Manual +false/);
    expect(holds({ type: 'operatorInstalled', name: 'file-integrity-operator' })).toBe(false);
    run(`oc patch $(oc get installplan -n ${FIO} -o name) -n ${FIO} --type merge -p '{"spec":{"approved":true}}'`);
    run('sleep 120');
    expect(holds({ type: 'operatorInstalled', name: 'file-integrity-operator', namespace: FIO, version: '1.4.0' })).toBe(true);
    expect(holds({ type: 'operatorInstalled', name: 'file-integrity-operator', version: '1.3.6' })).toBe(false);
  });

  it('may hold back the next minor version', () => {
    const { run } = cluster({ ...OLD, channel: 'stable-4.22', operators: [{ package: 'file-integrity-operator', version: '1.3.6', approval: 'Manual' }] });
    expect(run('oc adm upgrade').out).toContain(`maximum supported OCP version for ${FIO}/file-integrity-operator.v1.3.6 is 4.21`);
    run('oc adm upgrade --to=4.22.3');
    run('sleep 300');
    expect(run('oc get clusterversion').out).toContain('4.21.14');
    // A patch release of the same minor version is not held.
    expect(run('oc adm upgrade').out).toContain('4.21.17');
  });

  it('file integrity finds the node that was changed', () => {
    const { run } = cluster({ operators: [{ package: 'file-integrity-operator' }] }, {
      files: { '/home/student/fi.yaml': `apiVersion: fileintegrity.openshift.io/v1alpha1\nkind: FileIntegrity\nmetadata: {name: nodes, namespace: ${FIO}}\nspec: {config: {gracePeriod: 60}}\n` },
    });
    run('oc apply -f fi.yaml');
    run('sleep 240');
    const results = () => run(`oc get fileintegritynodestatuses -n ${FIO}`).out;
    expect(results().match(/Succeeded/g)).toHaveLength(5);
    run(`oc debug node/worker-1 -- chroot /host sh -c 'echo "10.0.0.66 x" >> /etc/hosts'`);
    run('sleep 150');
    expect(results()).toMatch(/nodes-worker-1 +worker-1 +Failed/);
    expect(results().match(/Succeeded/g)).toHaveLength(4);
    expect(run(`oc get cm aide-nodes-worker-1-failed -n ${FIO} -o yaml`).out).toContain('/etc/hosts');
  });
});
