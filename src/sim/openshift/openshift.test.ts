import { beforeEach, describe, expect, it } from 'vitest';
import '../../game/packs/kube';
import { buildInitialState } from '../../game/initialState';
import { runCheck } from '../../game/validators';
import type { Check, InitialStateSpec } from '../../game/types';
import { createShell } from '../index';
import type { SimState } from '../state';

const HELLO = 'quay.io/redhattraining/hello-world-nginx:v1.0';

let state: SimState;
let run: (line: string) => { code: number; out: string; err: string };

function start(spec: InitialStateSpec = { openshift: { login: 'developer' } }) {
  state = buildInitialState(spec);
  const shell = createShell(state);
  run = (line) => {
    const r = shell.run(line, '');
    const pick = (s: string) => r.output.filter((c) => (c.stream === 'stdout') === (s === 'stdout')).map((c) => c.text).join('');
    return { code: r.exitCode, out: pick('stdout'), err: pick('stderr') };
  };
}
const holds = (c: Check) => runCheck(c, { state, outputs: [] }).passed;
const asAdmin = () => run('oc login -u admin -p redhatocp');
const asDev = () => run('oc login -u developer -p developer');

beforeEach(() => start());

describe('logging in', () => {
  it('knows who you are, and what a wrong password says', () => {
    expect(run('oc whoami').out).toBe('developer\n');
    expect(run('oc whoami -t').out).toMatch(/^sha256~\S+\n$/);
    expect(run('oc whoami --show-server').out).toBe('https://api.ocp4.example.com:6443\n');
    const r = run('oc login -u developer -p nope');
    expect(r).toEqual({ code: 1, out: 'Login failed (401 Unauthorized)\nVerify you have provided the correct credentials.\n', err: '' });
    expect(run('oc whoami').out).toBe('developer\n');
  });

  it('greets a user with the projects they can use', () => {
    expect(asDev().out).toBe("Login successful.\n\nYou don't have any projects. You can try to create a new project, by running\n\n    oc new-project <projectname>\n\n");
    run('oc new-project one');
    expect(asDev().out).toBe('Login successful.\n\nYou have one project on this server: "one"\n\nUsing project "one".\n');
    run('oc new-project two');
    expect(asDev().out).toContain("'oc project <projectname>':\n\n    one\n  * two\n\nUsing project \"two\".\n");
  });

  it('needs a login first, and forgets the token at logout', () => {
    start({ openshift: {} });
    expect(run('oc get pods').err).toContain('error: Missing or incomplete configuration info.');
    expect(run('oc login -u developer -p developer https://api.ocp4.example.com:6443').out).toContain("Welcome! See 'oc help' to get started.\n");
    expect(run('oc logout').out).toBe('Logged "developer" out on "https://api.ocp4.example.com:6443"\n');
    expect(run('oc whoami').err).toContain('User "system:anonymous" cannot get resource "users"');
    expect(run('oc get pods').err).toContain('pods is forbidden: User "system:anonymous"');
    expect(run('oc whoami -t').err).toBe('error: no token is currently in use for this session\n');
  });

  it('logs in with a token, and says when a server is wrong', () => {
    const token = run('oc whoami -t').out.trim();
    asAdmin();
    expect(run(`oc login --token=${token}`).out).toContain('Logged into "https://api.ocp4.example.com:6443" as "developer" using the token provided.\n');
    expect(run('oc login --token=sha256~x').err).toContain('error: The token provided is invalid or expired.');
    expect(run('oc login -u a -p b https://api.nowhere.example.com:6443').err).toContain('no such host');
    expect(run('oc login -u a').err).toContain('opsipelago: this shell');
    expect(run(`oc get projects --token=${token}`).code).toBe(0);
  });

  it('expires tokens after a day', () => {
    run('sleep 90000');
    expect(run('oc get pods').err).toBe('error: You must be logged in to the server (Unauthorized)\n');
  });

  it("uses the installer's kubeconfig as system:admin", () => {
    expect(run('KUBECONFIG=~/ocp4/auth/kubeconfig oc whoami').out).toBe('system:admin\n');
    expect(run('oc whoami --kubeconfig ~/ocp4/auth/kubeconfig').out).toBe('system:admin\n');
    expect(run('cat ~/ocp4/auth/kubeadmin-password; echo').out).toMatch(/^\w{5}-\w{5}-\w{5}-\w{5}\n$/);
    expect(run('oc login -u kubeadmin -p $(cat ~/ocp4/auth/kubeadmin-password)').code).toBe(0);
    expect(run('oc whoami').out).toBe('kube:admin\n');
    expect(run('oc auth can-i "*" "*" -A').out).toContain('yes');
  });

  it('keeps contexts per project in the kubeconfig', () => {
    run('oc new-project one');
    expect(run('oc config current-context').out).toBe('one/api-ocp4-example-com:6443/developer\n');
    asAdmin();
    expect(run('oc config use-context one/api-ocp4-example-com:6443/developer').code).toBe(0);
    expect(run('kubectl get pods').err).toContain('No resources found in one namespace.');
    expect(run('cat ~/.kube/config').out).toContain('current-context: one/api-ocp4-example-com:6443/developer');
    expect(run('oc config use-context nope').err).toBe('error: no context exists with the name: "nope"\n');
    expect(run('oc config view').out).toContain('token: REDACTED');
  });
});

describe('projects', () => {
  it('makes you its administrator, with ranges for user ids', () => {
    expect(run('oc new-project shop --display-name="The shop"').out).toContain('Now using project "shop" on server "https://api.ocp4.example.com:6443".\n');
    expect(run('oc get projects').out).toBe('NAME   DISPLAY NAME   STATUS\nshop   The shop       Active\n');
    expect(run('oc get rolebinding admin -o jsonpath={.subjects[0].name}').out).toBe('developer');
    expect(run('oc describe project shop').out).toMatch(/openshift.io\/sa.scc.uid-range=10\d{8}\/10000/);
    expect(run('oc project').out).toBe('Using project "shop" on server "https://api.ocp4.example.com:6443".\n');
    expect(run('oc new-project shop').err).toBe('Error from server (AlreadyExists): project.project.openshift.io "shop" already exists\n');
    expect(run('oc new-project openshift-mine').code).toBe(1);
    expect(run('oc new-project Bad_Name').err).toContain('RFC 1123');
    expect(run('oc new-project').err).toContain('must have exactly one argument');
  });

  it("hides other people's projects", () => {
    expect(run('oc get projects').err + run('oc get projects').out).toContain('No resources found');
    expect(run('oc get project openshift-config').err).toContain('cannot get resource "projects"');
    expect(run('oc project openshift-config').err).toContain('You are not a member of project "openshift-config".');
    expect(run('oc project nope').err).toContain('A project named "nope" does not exist');
    expect(run('oc get namespaces').err).toContain('cannot list resource "namespaces"');
  });

  it('deletes the namespace with the project', () => {
    run('oc new-project gone');
    expect(run('oc delete project gone').out).toBe('project.project.openshift.io "gone" deleted\n');
    asAdmin();
    run('sleep 10');
    expect(run('oc get namespace gone').err).toContain('not found');
  });

  it('lets an admin stop self-service projects', () => {
    asAdmin();
    expect(run('oc adm policy remove-cluster-role-from-group self-provisioner system:authenticated:oauth').out).toContain('self-provisioner removed: "system:authenticated:oauth"');
    asDev();
    expect(run('oc new-project mine').err).toBe('Error from server (Forbidden): You may not request a new project via this API.\n');
    asAdmin();
    expect(run('oc adm new-project team-a --admin=developer').out).toBe('Created project team-a\n');
    expect(run('oc adm new-project team-a').err).toBe('error: project team-a already exists\n');
    expect(asDev().out).toContain('You have one project on this server: "team-a"');
  });
});

describe('apps and routes', () => {
  beforeEach(() => {
    run('oc new-project demo');
    run(`oc new-app --name=hello --image=${HELLO}`);
    run('sleep 20');
  });

  it('creates an app from an image and exposes it', () => {
    expect(run('oc get deployment,service,imagestream -o name').out).toBe('deployment.apps/hello\nservice/hello\nimagestream.image.openshift.io/hello\n');
    expect(run('oc expose service/hello').out).toBe('route.route.openshift.io/hello exposed\n');
    expect(run('oc get route hello --no-headers').out).toMatch(/^hello +hello-demo.apps.ocp4.example.com +hello +8080-tcp +None\n$/);
    expect(run('curl -s http://hello-demo.apps.ocp4.example.com').out).toContain('Hello, world from nginx!');
    expect(run('curl -s http://other.apps.ocp4.example.com').out).toContain('Application is not available');
    expect(holds({ type: 'routeHttp', url: 'http://hello-demo.apps.ocp4.example.com/', contains: 'Hello, world' })).toBe(true);
    expect(holds({ type: 'routeHttp', url: 'http://other.apps.ocp4.example.com/', status: 503 })).toBe(true);
    expect(run('oc status').out).toContain('http://hello-demo.apps.ocp4.example.com to pod port 8080-tcp (svc/hello)\n  deployment/hello deploys istag/hello:v1.0');
    expect(run('oc delete all -l app=hello').out).toContain('route.route.openshift.io "hello" deleted');
    run('sleep 40');
    expect(run('oc get all').err).toContain('No resources found');
  });

  it('answers 503 when no pod is ready', () => {
    run('oc expose service/hello');
    run('oc scale deployment/hello --replicas=0');
    run('sleep 10');
    expect(run('curl -s -o /dev/null -w "%{http_code}" http://hello-demo.apps.ocp4.example.com').out).toBe('503');
  });

  it('terminates TLS at the edge and redirects', () => {
    expect(run('oc create route edge --service=hello --insecure-policy=Redirect').out).toBe('route.route.openshift.io/hello created\n');
    const r = run('curl -sI http://hello-demo.apps.ocp4.example.com').out;
    expect(r).toContain('302 Found');
    expect(r).toContain('location: https://hello-demo.apps.ocp4.example.com/');
    expect(run('curl -s https://hello-demo.apps.ocp4.example.com').code).toBe(60);
    expect(run('curl -sk https://hello-demo.apps.ocp4.example.com').out).toContain('Hello, world');
    expect(holds({ type: 'routeHttp', url: 'http://hello-demo.apps.ocp4.example.com/', status: 302 })).toBe(true);
    expect(run('oc get route hello --no-headers').out).toContain('edge/Redirect');
  });

  it('refuses what a route cannot do', () => {
    expect(run('oc create route edge').err).toContain('you need to provide a service name via --service');
    expect(run('oc create route edge x --service=nope').err).toContain('--port when exposing a non-existent service');
    expect(run('oc create route sideways').err).toContain('edge, passthrough or reencrypt');
    expect(run('oc create route passthrough --service=hello --path=/x').err).toContain('unknown flag: --path');
    expect(run('oc expose service/nope').err).toContain('services "nope" not found');
    expect(run('oc create route edge --service=hello --insecure-policy=Maybe').err).toContain('acceptable values are None, Allow, Redirect, or empty');
    // Passthrough needs a pod that speaks TLS.
    run('oc create route passthrough pt --service=hello');
    expect(run('curl -sk https://pt-demo.apps.ocp4.example.com').code).not.toBe(0);
  });

  it('gives a host to the oldest route', () => {
    run('oc expose service/hello --hostname=shop.apps.ocp4.example.com');
    run('oc expose service/hello --name=second --hostname=shop.apps.ocp4.example.com');
    expect(run('oc get route second --no-headers').out).toContain('HostAlreadyClaimed');
    expect(run('oc describe route second').out).toContain('route hello already exposes shop.apps.ocp4.example.com and is older');
    run('oc delete route hello');
    expect(run('oc get route second --no-headers').out).toContain('shop.apps.ocp4.example.com');
  });

  it('splits traffic between services', () => {
    run('oc new-app --name=green --image=openshift/hello-openshift');
    run('sleep 20');
    run('oc expose service/hello');
    expect(run('oc set route-backends hello hello=75 green=25').out).toBe('route.route.openshift.io/hello backends updated\n');
    const seen = Array.from({ length: 8 }, () => (run('curl -s http://hello-demo.apps.ocp4.example.com').out.includes('Hello OpenShift!') ? 'green' : 'blue'));
    expect(seen.filter((x) => x === 'green')).toHaveLength(2);
    expect(run('oc set route-backends hello').out).toBe('NAME           KIND      TO      WEIGHT\nroutes/hello   Service   hello   75 (75%)\nroutes/hello   Service   green   25 (25%)\n');
    run('oc set route-backends hello --adjust green=+25%');
    expect(run('oc get route hello --no-headers').out).toContain('hello(50%),green(50%)');
    expect(run('oc set route-backends hello green=300').err).toContain('between 0 and 256');
  });

  it('makes a route for an Ingress', () => {
    run('oc create ingress web --rule="web.apps.ocp4.example.com/*=hello:8080"');
    run('sleep 5');
    expect(run('curl -s http://web.apps.ocp4.example.com').out).toContain('Hello, world');
    expect(run('oc get route -o name').out).toMatch(/route.route.openshift.io\/web-/);
  });

  it('explains itself when an image or a feature is missing', () => {
    expect(run('oc new-app --image=quay.io/none/such').err).toContain('unable to locate any local docker images with name "quay.io/none/such"');
    expect(run('oc new-app https://github.com/example/app.git').err).toContain('error: unable to load source repository "https://github.com/example/app.git"');
    expect(run('oc new-app').err).toContain('You must specify one or more images');
    expect(run('oc start-build x').err).toContain('buildconfigs.build.openshift.io "x" not found');
    expect(run('oc adm must-gather').err).toContain('not simulated');
    expect(run('oc get dc').err).toBe('opsipelago: DeploymentConfig is a real OpenShift resource, but it is not simulated yet\n');
    expect(run('oc bogus').err).toContain('error: unknown command "bogus" for "oc"');
    expect(run('kubectl new-project x').err).toContain('unknown command "new-project" for "kubectl"');
  });
});

describe('security context constraints', () => {
  beforeEach(() => {
    run('oc new-project demo');
    run('oc new-app --name=web --image=nginx');
    run('sleep 60');
  });

  it('runs containers as a user of the project range, so a root image fails', () => {
    expect(run('oc get pods --no-headers').out).toMatch(/CrashLoopBackOff|Error/);
    expect(run('oc logs deployment/web').out).toContain('mkdir() "/var/cache/nginx/client_temp" failed (13: Permission denied)');
    const uid = run("oc get pod -l deployment=web -o jsonpath='{.items[0].spec.containers[0].securityContext.runAsUser}'").out;
    expect(Number(uid)).toBeGreaterThan(1_000_000_000);
    expect(run('oc debug deployment/web -- id -u').out).toBe(`${uid}\n`);
    expect(run('oc status --suggest').out).toContain('oc adm policy add-scc-to-user anyuid -n demo -z default');
    expect(holds({ type: 'podScc', selector: 'deployment=web', namespace: 'demo', scc: 'restricted-v2' })).toBe(true);
  });

  it('lets only a cluster admin give another SCC, to a service account of its own', () => {
    run('oc create serviceaccount web-sa');
    expect(run('oc adm policy add-scc-to-user anyuid -z web-sa').err).toContain('is attempting to grant RBAC permissions not currently held');
    asAdmin();
    expect(run('oc adm policy scc-subject-review -z web-sa deployment/web -n demo').out).toContain('restricted-v2');
    expect(run('oc adm policy add-scc-to-user anyuid -z web-sa -n demo').out).toBe('clusterrole.rbac.authorization.k8s.io/system:openshift:scc:anyuid added: "web-sa"\n');
    expect(run('oc adm policy scc-subject-review -z web-sa deployment/web -n demo').out).toContain('anyuid');
    asDev();
    expect(run('oc set serviceaccount deployment/web web-sa').out).toBe('deployment.apps/web serviceaccount updated\n');
    run('sleep 30');
    expect(run('oc get pods --no-headers').out).toMatch(/1\/1 +Running/);
    expect(run('oc rsh deployment/web id -u').out).toBe('0\n');
    expect(holds({ type: 'podScc', selector: 'deployment=web', namespace: 'demo', scc: 'anyuid' })).toBe(true);
    asAdmin();
    expect(run('oc adm policy remove-scc-from-user anyuid -z web-sa -n demo').code).toBe(0);
    expect(run('oc adm policy scc-subject-review -z web-sa deployment/web -n demo').out).toContain('restricted-v2');
  });

  it('binds an SCC in one project only with -n, as oc does', () => {
    asAdmin();
    run('oc project demo');
    run('oc adm policy add-scc-to-user nonroot-v2 -z default');
    expect(run('oc get clusterrolebinding system:openshift:scc:nonroot-v2 -o jsonpath={.subjects[0].namespace}').out).toBe('demo');
    expect(run('oc adm policy who-can use scc nonroot-v2').out).toContain('system:serviceaccount:demo:default');
    expect(run('oc adm policy remove-scc-from-user nonroot-v2 -z default -n demo').code).toBe(1);
    expect(holds({ type: 'kubeCanI', as: 'system:serviceaccount:demo:default', verb: 'use', resource: 'scc', resourceName: 'nonroot-v2', namespace: 'demo', allowed: true })).toBe(true);
    expect(run('oc adm policy remove-scc-from-user nonroot-v2 -z default').code).toBe(0);
    expect(holds({ type: 'kubeCanI', as: 'system:serviceaccount:demo:default', verb: 'use', resource: 'scc', resourceName: 'nonroot-v2', namespace: 'demo', allowed: false })).toBe(true);
  });

  it('refuses a pod that asks for more than any SCC it may use', () => {
    const r = run('oc debug deployment/web --as-root -- id');
    expect(r.code).toBe(1);
    expect(r.err).toContain('unable to validate against any security context constraint: [provider "anyuid": Forbidden: not usable by user or serviceaccount, provider restricted-v2: .containers[0].runAsUser: Invalid value: 0: must be in the ranges: [');
    run(`oc patch deployment web -p '{"spec":{"template":{"spec":{"containers":[{"name":"web","securityContext":{"privileged":true}}]}}}}'`);
    run('sleep 5');
    expect(run('oc get events').out).toMatch(/FailedCreate.*Error creating: pods "web-[a-z0-9]+-" is forbidden: unable to validate/);
  });

  it('lists the default SCCs to admins only', () => {
    expect(run('oc get scc').err).toContain('cannot list resource "securitycontextconstraints"');
    asAdmin();
    expect(run('oc get scc -o name').out.trim().split('\n')).toHaveLength(13);
    expect(run('oc describe scc restricted-v2').out).toContain('  Run As User Strategy: MustRunAsRange');
  });
});

describe('users, groups and roles', () => {
  it('adds a user through the htpasswd secret', () => {
    asAdmin();
    run('oc extract secret/htpasswd-secret -n openshift-config --to=.');
    expect(run('oc extract secret/htpasswd-secret -n openshift-config --to=.').err).toContain('file exists, pass --confirm to overwrite');
    expect(run('htpasswd -B -b htpasswd alice s3cret').err).toBe('Adding password for user alice\n');
    expect(holds({ type: 'openshiftUser', user: 'alice', password: 's3cret', exists: false })).toBe(true);
    expect(run('oc set data secret/htpasswd-secret --from-file=htpasswd -n openshift-config').out).toBe('secret/htpasswd-secret data updated\n');
    run('sleep 90');
    expect(holds({ type: 'openshiftUser', user: 'alice', password: 's3cret' })).toBe(true);
    expect(run('oc get user alice').code).toBe(1);
    expect(run('oc login -u alice -p s3cret').code).toBe(0);
    asAdmin();
    expect(run('oc get identity htpasswd_provider:alice --no-headers').out).toContain('alice');
    // Deleting only the user leaves the identity pointing at nobody.
    run('oc delete user alice');
    expect(run('oc login -u alice -p s3cret').err).toContain('unexpected response: 500');
    run('oc delete identity htpasswd_provider:alice');
    expect(run('oc login -u alice -p s3cret').code).toBe(0);
  });

  it('gives rights to groups', () => {
    run('oc new-project shop');
    asAdmin();
    expect(run('oc adm groups new devs developer').out).toBe('group.user.openshift.io/devs created\n');
    expect(run('oc adm groups new devs').err).toContain('already exists');
    expect(run('oc adm groups add-users devs').err).toContain('at least two arguments');
    run('oc adm new-project team');
    expect(run('oc adm policy add-role-to-group edit devs -n team').out).toBe('clusterrole.rbac.authorization.k8s.io/edit added: "devs"\n');
    expect(run('oc adm policy add-role-to-user edit ghost -n team').err).toBe("Warning: User 'ghost' not found\n");
    expect(holds({ type: 'kubeCanI', as: 'developer', verb: 'create', resource: 'deployments', namespace: 'team', allowed: true })).toBe(true);
    asDev();
    expect(run(`oc create deployment a --image=${HELLO} -n team`).code).toBe(0);
    expect(run('oc create rolebinding x --clusterrole=view --user=a -n team').code).toBe(1);
    asAdmin();
    run('oc adm groups remove-users devs developer');
    asDev();
    expect(run('oc get pods -n team').err).toContain('forbidden');
    expect(run('oc adm policy add-role-to-user').err).toContain('you must specify a role');
    expect(run('oc adm policy remove-role-from-user view nobody -n shop').err).toContain('unable to locate any RoleBinding for ClusterRole "view"');
    expect(run('oc adm policy who-can delete pods -n shop').out).toMatch(/Users: {2}admin\n {8}developer/);
  });

  it('refuses impersonation without the right to it', () => {
    expect(run('oc get pods --as admin').err).toContain('cannot impersonate resource "users"');
    asAdmin();
    expect(run('oc auth can-i list nodes --as developer').out).toContain('no');
  });
});

describe('volumes, probes and nodes', () => {
  beforeEach(() => {
    run('oc new-project demo');
    run(`oc new-app --name=hello --image=${HELLO}`);
    run('sleep 20');
  });

  it('adds a claim and keeps it over a rollout', () => {
    expect(run('oc set volume deployment/hello --add --name=data --claim-name=data --claim-size=1Gi --mount-path=/data').out).toBe('deployment.apps/hello volume updated\n');
    run('sleep 20');
    expect(run('oc set volume deployment/hello').out).toBe('Deployment hello\n  pvc/data (allocated 1GiB) as data\n    mounted at /data\n');
    expect(run('oc get pvc data -o jsonpath={.status.phase}').out).toBe('Bound');
    expect(run('oc set volume deployment/hello --add --name=data -t emptyDir -m /x').err).toContain("volume 'data' already exists. Use --overwrite to replace");
    expect(run('oc set volume deployment/hello --add -t secret').err).toContain('must provide --secret-name');
    run('oc set volume deployment/hello --remove --name=data');
    expect(run('oc set volume deployment/hello').out).toBe('Deployment hello\n');
  });

  it('sets and removes probes', () => {
    expect(run('oc set probe deployment/hello --readiness --get-url=http://:8080/').out).toBe('deployment.apps/hello probes updated\n');
    expect(run('oc get deployment hello -o jsonpath={.spec.template.spec.containers[0].readinessProbe.httpGet.port}').out).toBe('8080');
    run('sleep 30');
    expect(run('oc get pods --no-headers').out).toContain('1/1');
    run('oc set probe deployment/hello --readiness --remove');
    expect(run('oc get deployment hello -o yaml').out).not.toContain('readinessProbe');
    expect(run('oc set probe deployment/hello --get-url=http://:8080/').err).toContain('at least one of --readiness, --liveness, --startup');
    expect(run('oc set probe deployment/hello --liveness --open-tcp=1 -- ls').err).toContain('you may only set one of');
  });

  it("opens a node's files in a debug pod", () => {
    expect(run('oc debug node/worker-0 -- chroot /host cat /etc/os-release').err).toContain('cannot get resource "nodes"');
    asAdmin();
    const r = run('oc debug node/worker-0 -- chroot /host cat /etc/redhat-release');
    expect(r.out).toBe('Red Hat Enterprise Linux release 9.6 (Plow)\n');
    expect(r.err).toContain('Temporary namespace openshift-debug-');
    expect(r.err).toContain('Removing debug pod ...');
    expect(run('oc get projects').out).not.toContain('openshift-debug');
    expect(run('chroot /nowhere').err).toContain("chroot: cannot change root directory to '/nowhere': No such file or directory");
  });

  it('shows a healthy cluster', () => {
    asAdmin();
    expect(run('oc get clusterversion --no-headers').out).toMatch(/^version +4\.22\.3 +True +False/);
    expect(run('oc get clusteroperators --no-headers').out.trim().split('\n').every((l) => /True +False +False/.test(l))).toBe(true);
    expect(run('oc get pods -A --no-headers').out).not.toMatch(/CrashLoop|Pending|Error/);
    expect(run('oc version').out).toContain('Kubernetes Version: v1.35.2');
  });
});

describe('without OpenShift', () => {
  it('oc works as kubectl on a plain cluster, and says so for its own commands', () => {
    start({ kubeManifests: '' , kubeImages: {} });
    expect(run('oc get nodes').code).toBe(0);
    expect(run('kubectl get route').err).toContain('the server doesn\'t have a resource type "route"');
    expect(run('oc login -u a -p b').err).toContain('needs an OpenShift cluster');
  });

  it('survives saving and loading', () => {
    run('oc new-project keep');
    state = structuredClone(JSON.parse(JSON.stringify(state)));
    const shell = createShell(state);
    expect(shell.run('oc whoami', '').output.map((c) => c.text).join('')).toBe('developer\n');
    expect(shell.run('oc project -q', '').output.map((c) => c.text).join('')).toBe('keep\n');
  });
});

describe('environment from a Secret', () => {
  it('takes all keys or some, with a prefix that keeps its case', () => {
    run('oc new-project shop');
    run('oc create deployment web --image=' + HELLO);
    run('oc create secret generic pay --from-literal=token=x1 --from-literal=api.url=x2');
    expect(run('oc set env deployment/web --from=secret/pay --prefix=PAY_ --keys=api.url')).toMatchObject({ code: 0, out: 'deployment.apps/web env updated\n' });
    expect(run('oc set env deployment/web --list').out).toContain('# PAY_API_URL from secret pay, key api.url');
    expect(run('oc set env deployment/web --list').out).not.toContain('TOKEN');
  });

  it('tells only who may read the ClusterVersion which OpenShift this is', () => {
    expect(run('oc version').out).not.toContain('Server Version');
    asAdmin();
    expect(run('oc version').out).toContain('Server Version: 4.22');
  });
});
