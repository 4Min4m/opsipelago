import { describe, expect, it } from 'vitest';
import { world } from '../testing/web';

const WEB = 'quay.io/redhattraining/hello-world-nginx:v1.0';
const admin = (home: Record<string, string> = {}) => world({ home, spec: { openshift: { login: 'admin' } } });

const TEMPLATE = `apiVersion: template.openshift.io/v1
kind: Template
metadata:
  name: web
  annotations: {description: A small web server}
message: The password is \${PASSWORD}.
labels: {template: web}
objects:
- apiVersion: v1
  kind: Secret
  metadata: {name: "\${NAME}", namespace: elsewhere}
  stringData: {password: "\${PASSWORD}"}
- apiVersion: apps/v1
  kind: Deployment
  metadata: {name: "\${NAME}"}
  spec:
    replicas: \${{REPLICAS}}
    selector: {matchLabels: {app: "\${NAME}"}}
    template:
      metadata: {labels: {app: "\${NAME}"}}
      spec: {containers: [{name: web, image: "${WEB}", ports: [{containerPort: 8080}]}]}
parameters:
- {name: NAME, required: true}
- {name: REPLICAS, value: "2"}
- {name: PASSWORD, generate: expression, from: "[a-zA-Z0-9]{12}"}
`;

describe('templates', () => {
  it('oc process fills in values, defaults and generated ones', () => {
    const { run } = world({ home: { 'web.yaml': TEMPLATE } });
    expect(run('oc process -f web.yaml')).toMatchObject({ code: 1, err: 'error: unable to process template\n  Required value: template.parameters[0]: parameter NAME is required and must be specified\n' });
    expect(run('oc process -f web.yaml -p NAME=a -p NOPE=1').err).toBe('error: unknown parameter name "NOPE"\n');
    expect(run('oc process -f web.yaml NAME=a').code).toBe(0);
    const list = JSON.parse(run('oc process -f web.yaml -p NAME=a -l tier=front').out);
    expect(list.items[0]).toMatchObject({ metadata: { name: 'a', labels: { template: 'web', tier: 'front' } }, stringData: { password: expect.stringMatching(/^[a-zA-Z0-9]{12}$/) } });
    expect(list.items[0].metadata.namespace).toBeUndefined();
    expect(list.items[1].spec.replicas).toBe(2);
    expect(run('oc process -f web.yaml --parameters').out).toMatch(/^NAME +DESCRIPTION +GENERATOR +VALUE\n[\s\S]*PASSWORD +expression +\[a-zA-Z0-9\]\{12\}/);
    expect(run('oc process -f web.yaml -p NAME=a | oc apply -f -').out).toContain('deployment.apps/a created');
    expect(run('oc process -f nope.yaml').err).toBe('error: the path "nope.yaml" does not exist\n');
    expect(run('oc process').err).toBe('error: Must pass a filename or name of stored template\n');
  });

  it('a stored template is listed, processed by name and used by new-app', () => {
    const { run } = world({ home: { 'web.yaml': TEMPLATE } });
    expect(run('oc create -f web.yaml').out).toBe('template.template.openshift.io/web created\n');
    expect(run('oc get templates').out).toMatch(/web +A small web server +3 \(1 blank\) +2\n/);
    expect(run('oc describe template web').out).toMatch(/Name: +NAME\n[\s\S]*Required: +true/);
    expect(run('oc process nope').err).toBe('error: template "nope" could not be found\n');
    const r = run('oc new-app --template=web -p NAME=b');
    expect(r.out).toContain('--> Deploying template "shop/web" to project shop');
    expect(r.out).toMatch(/\* PASSWORD=[a-zA-Z0-9]{12} # generated/);
    run('sleep 20');
    expect(run('oc get deployment b').out).toContain('2/2');
    expect(run('oc new-app web -p NAME=c -p REPLICAS=1').code).toBe(0);
    expect(run('oc new-app --template=nope').code).toBe(1);
    expect(run('oc get templates -n openshift').all).toMatch(/not simulated|forbidden/i);
  });
});

describe('cluster resource quotas', () => {
  it('counts every project the selector picks together, and refuses what goes over', () => {
    const { run } = admin();
    run('oc new-project one');
    run('oc new-project two');
    expect(run('oc create clusterresourcequota all --hard=pods=3').err).toContain('at least one of "project-label-selector" or "project-annotation-selector" is required');
    expect(run('oc create clusterresourcequota all --project-annotation-selector=openshift.io/requester=admin --hard=pods=3,services=1').out).toBe('clusterresourcequota.quota.openshift.io/all created\n');
    run(`oc create deployment a -n one --image=${WEB} --replicas=2`);
    run(`oc create deployment b -n two --image=${WEB} --replicas=2`);
    run('sleep 10');
    expect(run('oc get deployment b -n two').out).toContain('1/2');
    expect(run('oc get events -n two').out).toContain('exceeded quota: all, requested: pods=1, used: pods=3, limited: pods=3');
    expect(run('oc describe clusterresourcequota all').out).toMatch(/\["one" "shop" "two"\][\s\S]*pods +3 +3/);
    expect(run('oc create service clusterip x --tcp=80 -n one').code).toBe(0);
    expect(run('oc create service clusterip y --tcp=80 -n two').err).toContain('exceeded quota: all, requested: services=1, used: services=1, limited: services=1');
    expect(run('oc patch clusterresourcequota all --type=merge -p \'{"spec":{"selector":{"annotations":null}}}\'').err).toContain('must restrict the selected projects');
  });

  it('selects by label too, and a project sees the quota that applies to it', () => {
    const { run } = admin();
    run('oc adm new-project team-a --admin=developer');
    run('oc label namespace team-a team=a');
    run('oc create clusterresourcequota a --project-label-selector=team=a --hard=configmaps=20');
    run('oc login -u developer -p developer');
    expect(run('oc get clusterresourcequota').err).toContain('forbidden');
    expect(run('oc describe appliedclusterresourcequota -n team-a').out).toMatch(/Label Selector: team=a[\s\S]*configmaps +\d+ +20/);
    run('oc login -u admin -p redhatocp');
    run('oc delete clusterresourcequota a');
    expect(run('oc get appliedclusterresourcequota -n team-a').all).toContain('No resources found');
  });
});

describe('the template of new projects', () => {
  const LIMITS = '- apiVersion: v1\n  kind: LimitRange\n  metadata: {name: defaults, namespace: "${PROJECT_NAME}"}\n  spec: {limits: [{type: Container, default: {cpu: 200m, memory: 128Mi}}]}\n';
  const configure = "oc patch projects.config.openshift.io cluster --type=merge -p '{\"spec\":{\"projectRequestTemplate\":{\"name\":\"project-request\"}}}'";

  it('counts for oc new-project once the API servers have restarted', () => {
    const { run } = admin();
    const text = run('oc adm create-bootstrap-project-template -o yaml').out.replace('parameters:\n', `${LIMITS}parameters:\n`);
    run(`cat > t.yaml <<'EOF'\n${text}EOF`);
    expect(run('oc create -f t.yaml -n openshift-config').out).toBe('template.template.openshift.io/project-request created\n');
    expect(run(configure).out).toBe('project.config.openshift.io/cluster patched\n');
    run('oc new-project early');
    expect(run('oc get limitrange -n early').all).toContain('No resources found');
    expect(run('oc get co openshift-apiserver').out).toMatch(/True +True +False/);
    run('sleep 90');
    expect(run('oc get co openshift-apiserver').out).toMatch(/True +False +False/);
    run('oc login -u developer -p developer');
    expect(run('oc new-project late --display-name="Late one"').code).toBe(0);
    expect(run('oc get limitrange').out).toContain('defaults');
    expect(run('oc get project late').out).toContain('Late one');
    expect(run('oc get rolebinding admin -o wide').out).toContain('developer');
    run('oc login -u admin -p redhatocp');
    run('oc adm new-project plain');
    expect(run('oc get limitrange -n plain').all).toContain('No resources found');
  });

  it('a template that is not there breaks requests; the message is for those who may not ask', () => {
    const { run } = admin();
    run(configure);
    run('sleep 90');
    expect(run('oc new-project x').err).toBe('Error from server (InternalError): Internal error occurred: template.template.openshift.io "project-request" not found\n');
    run("oc patch project.config.openshift.io/cluster --type=merge -p '{\"spec\":{\"projectRequestTemplate\":null,\"projectRequestMessage\":\"Ask the platform team.\"}}'");
    run('oc adm policy remove-cluster-role-from-group self-provisioner system:authenticated:oauth');
    run('sleep 90');
    run('oc login -u developer -p developer');
    expect(run('oc new-project x').err).toBe('Error from server (Forbidden): Ask the platform team.\n');
  });

  it('the setting is a Project of another group: read, changed and refused as such', () => {
    const { run } = admin();
    expect(run('oc get projects.config.openshift.io cluster -o yaml').out).toMatch(/^apiVersion: config\.openshift\.io\/v1\nkind: Project\n/);
    expect(run('oc get project.config.openshift.io/cluster -o yaml | oc apply -f -').code).toBe(0);
    expect(run('oc get projects').out).toContain('shop');
    expect(run("oc patch project.config.openshift.io cluster --type=merge -p '{\"spec\":{\"projectRequestTemplate\":\"x\"}}'").code).toBe(1);
  });

  it('oc auth can-i knows project requests, although nothing of that kind is ever listed', () => {
    const { run } = admin();
    const ask = 'oc auth can-i create projectrequests --as developer --as-group system:authenticated:oauth';
    expect(run(ask)).toMatchObject({ code: 0, out: 'yes\n', err: '' });
    run('oc adm policy remove-cluster-role-from-group self-provisioner system:authenticated:oauth');
    expect(run(ask)).toMatchObject({ code: 1, out: 'no\n' });
  });
});
