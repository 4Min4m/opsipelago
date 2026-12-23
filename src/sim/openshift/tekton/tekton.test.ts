import { describe, expect, it } from 'vitest';
import { REG, WEB, world } from '../testing/web';

const cluster = (name: string) => `{resolver: cluster, params: [{name: kind, value: task}, {name: name, value: ${name}}, {name: namespace, value: openshift-pipelines}]}`;
const UBI = 'registry.access.redhat.com/ubi9/ubi-minimal';
const PVC = 'spec:\n  accessModes: [ReadWriteOnce]\n  resources: {requests: {storage: 1Gi}}\n';

const SHIP = `apiVersion: tekton.dev/v1
kind: Task
metadata: {name: npm-test}
spec:
  workspaces: [{name: source}]
  steps:
    - name: test
      image: registry.access.redhat.com/ubi9/nodejs-20:latest
      workingDir: $(workspaces.source.path)
      script: |
        npm install
        npm test
        echo tested
---
apiVersion: tekton.dev/v1
kind: Pipeline
metadata: {name: ship}
spec:
  params:
    - {name: image, type: string}
  workspaces: [{name: shared}]
  tasks:
    - name: fetch
      taskRef: ${cluster('git-clone')}
      params: [{name: URL, value: ${WEB}}]
      workspaces: [{name: output, workspace: shared}]
    - name: test
      runAfter: [fetch]
      taskRef: {name: npm-test}
      workspaces: [{name: source, workspace: shared}]
    - name: build
      runAfter: [test]
      taskRef: ${cluster('s2i-nodejs')}
      params: [{name: IMAGE, value: $(params.image)}]
      workspaces: [{name: source, workspace: shared}]
    - name: deploy
      taskRef: ${cluster('openshift-client')}
      params:
        - name: SCRIPT
          value: |
            oc create deployment web --image=$(params.image)@$(tasks.build.results.IMAGE_DIGEST)
            oc rollout status deployment/web
  finally:
    - name: tell
      taskSpec:
        steps: [{name: say, image: ${UBI}, script: 'echo "it ended: $(tasks.status)"'}]
`;
const start = (image = `${REG}/shop/web`) => `tkn pipeline start ship -p image=${image} -w name=shared,volumeClaimTemplateFile=pvc.yaml --showlog`;
const small = (tasks: string, more = '') => `apiVersion: tekton.dev/v1\nkind: Pipeline\nmetadata: {name: small}\nspec:\n${more}  tasks:\n${tasks}`;
const task = (name: string, script: string, more = '') => `    - name: ${name}\n${more}      taskSpec: {steps: [{name: s, image: ${UBI}, script: '${script}'}]}\n`;

describe('a pipeline from Git to a deployment', () => {
  it('fetches, tests, builds and deploys, one task after the other', () => {
    const { run } = world({ home: { 'ship.yaml': SHIP, 'pvc.yaml': PVC } });
    expect(run('oc apply -f ship.yaml').out).toBe('task.tekton.dev/npm-test created\npipeline.tekton.dev/ship created\n');
    const log = run(start()).out;
    expect(log).toMatch(/^PipelineRun started: ship-run-\w{5}\nWaiting for logs to be available\.\.\.\n\[fetch : prepare-and-run\] /);
    const at = ['[fetch : ', '[test : test] tested', '[build : s2i-build]', '[deploy : oc] deployment "web" successfully rolled out', '[tell : say] it ended: Succeeded'].map((x) => log.indexOf(x));
    expect(at.every((x, i) => x > (at[i - 1] ?? 0))).toBe(true);
    expect(run('oc get deploy web -o jsonpath="{.status.readyReplicas}"').out).toBe('1');
    expect(run('tkn pipelinerun list').out).toMatch(/^NAME +STARTED +DURATION +STATUS\nship-run-\w+ +\S+ \S+ ago +\S+ +Succeeded\n$/);
    expect(run('oc get pipelineruns --no-headers').out).toMatch(/True +Succeeded/);
    expect(run('oc get pvc --no-headers').out).toMatch(/^pvc-[0-9a-f]{10} +Bound/);
    // Deleting the run takes its task runs, pods and volume along.
    expect(run('tkn pr delete --all -f').out).toBe('All PipelineRuns deleted in namespace "shop"\n');
    run('sleep 40');
    expect(run('oc get taskruns,pvc').err).toContain('No resources found');
  });

  it('a failed test keeps the later tasks away, and finally still runs', () => {
    const { run } = world({ home: { 'ship.yaml': SHIP, 'pvc.yaml': PVC }, spec: { projects: { web: { tests: [{ suite: 'server.test.js', name: 'greets', file: 'server.js', regex: 'good morning', failure: 'Expected: good morning' }] } } } });
    run('oc apply -f ship.yaml');
    const r = run(start());
    expect(r.out).toContain('Expected: good morning');
    expect(r.err).toContain('task test has failed: "step-test" exited with code 1');
    expect(r.out).not.toContain('[build : ');
    expect(r.out).toContain('[tell : say] it ended: Failed');
    expect(run('tkn pr describe --last').out).toMatch(/Skipped Tasks\n\n NAME\n build\n deploy/);
  });

  it('pushes only where its service account may', () => {
    const { run } = world({ home: { 'ship.yaml': SHIP, 'pvc.yaml': PVC } });
    run('oc new-project other');
    run('oc project shop');
    run('oc apply -f ship.yaml');
    expect(run(start(`${REG}/other/web`)).all).toContain('authentication required');
    run('oc policy add-role-to-user system:image-builder system:serviceaccount:shop:pipeline -n other');
    expect(run(start(`${REG}/other/web`)).out).toContain('[build : s2i-build] ---> Phase: Successfuly built container image');
  });
});

describe('the graph', () => {
  it('skips a task whose when is false, and carries results', () => {
    const { run } = world({
      home: {
        'p.yaml': small(
          `    - name: version\n      taskSpec: {results: [{name: v}], steps: [{name: s, image: ${UBI}, script: 'printf 1.2 > $(results.v.path)'}]}\n` +
            task('prod', 'echo prod', '      runAfter: [version]\n      when: [{input: $(params.env), operator: in, values: [prod]}]\n') +
            task('after', 'echo v=$(tasks.version.results.v) env=$(params.env)', '      runAfter: [prod]\n'),
          '  params: [{name: env, default: dev}]\n',
        ),
      },
    });
    run('oc apply -f p.yaml');
    expect(run('tkn pipeline start small --showlog').out).toContain('[after : s] v=1.2 env=dev');
    expect(run('oc get pr --no-headers').out).toMatch(/True +Completed/);
    expect(run('tkn pipeline start small -p env=prod --showlog').out).toContain('[prod : s] prod');
  });

  it('tries again, times out and can be cancelled', () => {
    const { run } = world({ home: { 'p.yaml': small(task('flaky', 'exit 4', '      retries: 2\n')), 'q.yaml': small(task('long', 'sleep 600')).replace('small', 'slow') } });
    run('oc apply -f p.yaml -f q.yaml');
    run('tkn pipeline start small --showlog');
    expect(run('oc get pods --no-headers').out.match(/-pod/g)).toHaveLength(3);
    expect(run('tkn tr list').out).toContain('Failed');
    run('tkn pipeline start slow --pipeline-timeout 1m');
    run('sleep 80');
    expect(run('tkn pr describe --last').out).toMatch(/failed to finish within "1m0s"/);
    const name = /started: (\S+)/.exec(run('tkn pipeline start slow').out)![1];
    run('sleep 10');
    expect(run(`tkn pr cancel ${name}`).out).toBe(`PipelineRun cancelled: ${name}\n`);
    run('sleep 2');
    expect(run('tkn pr list').out).toMatch(new RegExp(`${name} .*Cancelled`));
    expect(run(`tkn pr cancel ${name}`).err).toBe(`Error: failed to cancel PipelineRun ${name}: PipelineRun has already finished execution\n`);
  });

  it('refuses a graph that cannot work, and names what is missing', () => {
    const { run } = world({ home: { 'circle.yaml': small(task('a', 'true', '      runAfter: [b]\n') + task('b', 'true', '      runAfter: [a]\n')), 'lost.yaml': small(task('a', 'true', '      runAfter: [zz]\n')), 'ghost.yaml': small('    - {name: a, taskRef: {name: nothing}}\n') } });
    expect(run('oc apply -f circle.yaml').err).toContain('admission webhook "validation.webhook.pipeline.tekton.dev" denied the request: validation failed: invalid value: cycle detected');
    expect(run('oc apply -f lost.yaml').err).toContain("task a depends on zz but zz wasn't present in Pipeline");
    run('oc apply -f ghost.yaml');
    run('tkn pipeline start small');
    run('sleep 2');
    expect(run('tkn pr list').out).toContain('Failed(CouldntGetTask)');
    expect(run('tkn pr describe --last').out).toContain(`Couldn't retrieve Task "nothing": tasks.tekton.dev "nothing" not found`);
  });
});

describe('tkn', () => {
  it('asks for what a pipeline needs and explains its edges', () => {
    const { run } = world({ home: { 'ship.yaml': SHIP } });
    run('oc apply -f ship.yaml');
    expect(run('tkn pipeline start ship').err).toContain('params string cannot be empty: image');
    expect(run('tkn pipeline start ship -p image=x').err).toContain('missing workspace: shared');
    expect(run('tkn pipeline start ship -p nope=x').err).toBe("Error: param 'nope' not present in spec\n");
    expect(run('tkn pipeline start gone').err).toBe('Error: Pipeline name gone does not exist in namespace shop\n');
    expect(run('tkn hub search git').err).toContain("opsipelago: 'tkn hub' is real, but not simulated");
    expect(run('tkn task list -n openshift-pipelines').out).toContain('git-clone');
    expect(run('tkn pipeline describe ship').out).toContain('NAME     TASKREF');
  });
});

describe('waiting inside a step', () => {
  const pipe = (script: string) => `apiVersion: tekton.dev/v1\nkind: Pipeline\nmetadata: {name: small}\nspec:\n  tasks:\n    - name: go\n      taskRef: ${cluster('openshift-client')}\n      params:\n        - name: SCRIPT\n          value: |\n${script.split('\n').map((l) => `            ${l}`).join('\n')}\n`;
  it('oc wait keeps the step open until the condition holds, or its time is up', () => {
    const { run } = world({ home: { 'a.yaml': pipe('oc create deployment web --image=registry.access.redhat.com/ubi9/httpd-24\noc wait --for=condition=Available deployment/web --timeout=2m'), 'b.yaml': pipe('oc create deployment bad --image=quay.io/none/none:1\noc wait --for=condition=Available deployment/bad --timeout=20s') } });
    run('oc apply -f a.yaml');
    expect(run('tkn pipeline start small --showlog').out).toContain('[go : oc] deployment.apps/web condition met');
    run('oc apply -f b.yaml');
    expect(run('tkn pipeline start small --showlog').all).toContain('timed out waiting for the condition on deployments/bad');
    expect(run('tkn pr list').out).toMatch(/Failed/);
  });
});
