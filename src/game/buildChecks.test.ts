import { describe, expect, it } from 'vitest';
import { WEB, world } from '../sim/openshift/testing/web';
import { evaluateKube, type KubeCheck } from './kubeChecks';

const PIPE = (script: string) => `apiVersion: tekton.dev/v1
kind: Pipeline
metadata: {name: p}
spec:
  params: [{name: rev, default: main}]
  tasks:
    - name: test
      taskSpec: {steps: [{name: s, image: registry.access.redhat.com/ubi9/ubi-minimal, script: '${script}'}]}
    - name: ship
      runAfter: [test]
      when: [{input: $(params.rev), operator: in, values: [main]}]
      taskSpec: {steps: [{name: s, image: registry.access.redhat.com/ubi9/ubi-minimal, script: 'echo ok'}]}
`;

describe('checks for builds and pipelines', () => {
  it('reads the newest build, its commit and the tag', () => {
    const { run, state } = world();
    const holds = (c: KubeCheck) => evaluateKube(c, state);
    expect(holds({ type: 'openshiftBuild', config: 'web', namespace: 'shop' })).toBe(false);
    run(`oc new-app nodejs~${WEB}`);
    run('oc logs -f bc/web');
    expect(holds({ type: 'openshiftBuild', config: 'web', namespace: 'shop' })).toBe(true);
    expect(holds({ type: 'openshiftBuild', config: 'web', namespace: 'shop', commit: 'no such commit' })).toBe(false);
    expect(holds({ type: 'openshiftBuild', config: 'web', namespace: 'shop', status: 'Failed' })).toBe(false);
    expect(holds({ type: 'imageTag', tag: 'web:live', namespace: 'shop' })).toBe(false);
    run('oc tag web:latest web:live');
    expect(holds({ type: 'imageTag', tag: 'web:live', namespace: 'shop', sameAs: 'shop/web:latest' })).toBe(true);
    run('oc start-build web --wait');
    expect(holds({ type: 'imageTag', tag: 'web:live', namespace: 'shop', sameAs: 'shop/web:latest' })).toBe(false);
  });

  it('reads how a pipeline run and its tasks ended', () => {
    const { run, state } = world({ home: { 'ok.yaml': PIPE('echo fine'), 'bad.yaml': PIPE('exit 1') } });
    const holds = (c: Omit<Extract<KubeCheck, { type: 'pipelineRun' }>, 'type' | 'pipeline'>) => evaluateKube({ type: 'pipelineRun', pipeline: 'p', namespace: 'shop', ...c }, state);
    run('oc apply -f ok.yaml');
    expect(holds({})).toBe(false);
    run('tkn pipeline start p -p rev=idea --showlog');
    expect(holds({ params: { rev: 'idea' }, tasks: { test: 'Succeeded', ship: 'Skipped', other: 'none' } })).toBe(true);
    expect(holds({ params: { rev: 'main' } })).toBe(false);
    run('tkn pipeline start p -p rev=main --showlog');
    expect(holds({ params: { rev: 'main' }, tasks: { ship: 'Succeeded' } })).toBe(true);
    expect(holds({ status: 'Failed' })).toBe(false);
    run('oc apply -f bad.yaml');
    run('tkn pipeline start p -p rev=main --showlog');
    expect(holds({ status: 'Failed', params: { rev: 'main' }, tasks: { test: 'Failed', ship: 'Skipped' } })).toBe(true);
  });
});
