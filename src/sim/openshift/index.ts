/**
 * OpenShift on the Kubernetes core: projects, routes, security context constraints, logins and users, and the
 * `oc` command. Loaded by the kube pack; it acts only on clusters with `ks.openshift`.
 */
import { kubectlCordon, kubectlDrain, kubectlTaint } from '../kube/cli/admin';
import { authorize, KubectlError, namespaceOf, parseFlags, selectorMatches, type KCtx } from '../kube/cli/common';
import { kubectlGet } from '../kube/cli/get';
import { kubectlTop } from '../kube/cli/pods';
import { table } from '../kube/printers';
import { dumpOrCreate, kubectlDelete } from '../kube/cli/workloads';
import { registerController, registerDistribution, registerUnsimulatedKinds, type Distribution } from '../kube/extensions';
import { ADMIN } from '../kube/rbac';
import type { J, KObj } from '../kube/types';
import { infoOf, listObjs, resourceFor, RESOURCES } from '../kube/cluster';
import { oauthController, userOfToken } from './auth';
import { newApp, status } from './cli/apps';
import { admNewProject, groups, policy } from './cli/policy';
import { createRouteCommand, expose, routeBackends } from './cli/routes';
import { login, logout, newProject, project, projects, version, whoami } from './cli/session';
import { debug, rsh } from './cli/shells';
import { upgrade, waitForStable } from './cli/upgrade';
import { extract, setData, setProbe, setServiceAccount, setVolume } from './cli/setcmds';
import { isOpenShift } from './cluster';
import { config, session } from './kubeconfig';
import { NOT_SIMULATED, registerOpenShiftKinds, setKindsClock } from './kinds';
import { mayRead, projectsOf, syncProjects } from './projects';
import { buildController, wireBuilds } from './build/controller';
import { tektonController, wireTekton } from './tekton/engine';
import { registerTektonKinds, setTektonClock } from './tekton/kinds';
import { wireWebhooks } from './build/webhooks';
import { registerBuildKinds, setBuildClock, syncTags } from './build/kinds';
import { imageTriggerController, streamController, wireStreams } from './build/streams';
import { cancelBuild, logs, newBuild, setBuildHook, setTriggers, startBuild } from './cli/builds';
import { createImageStream, importImage, tag } from './cli/images';
import { wireOpenShiftConsole } from './console/server';
import { routeController, wireRouter } from './router';
import { wireScc } from './scc';
import { apiServer } from './types';
import { knowRelease } from './images';
import { registerMachineConfigKinds } from './admin/machineconfig';
import { machineConfigController } from './admin/pools';
import { versionController } from './admin/upgrade';
import { registerOlmKinds, olmController } from './admin/olm';
import { registerIntegrityKinds, integrityController } from './admin/integrity';
import { RELEASES } from './admin/versions';
import { clusterQuotaController, createClusterQuota, registerClusterQuota } from './selfservice/clusterquota';
import { noSamples, processCommand, registerTemplates } from './selfservice/templates';
import { bootstrapCommand, projectConfigController, registerProjectConfig } from './selfservice/projectrequest';

const NOT_YET: Record<string, string> = {
  image: 'image mirroring', registry: 'the integrated registry', rollback: 'DeploymentConfigs (use oc rollout undo)', idle: 'idling', secrets: 'linking secrets', rsync: 'rsync (use oc cp)', observe: 'observe', 'get-token': 'external logins', plugin: 'plugins', proxy: 'the API proxy', attach: 'attach', completion: 'completion', events: 'oc events (use oc get events)', certificate: 'certificate requests',
};

function adm(k: KCtx, args: string[]): number {
  const [sub, ...rest] = args;
  switch (sub) {
    case 'policy':
      return policy(k, rest);
    case 'groups':
      return groups(k, rest);
    case 'new-project':
      return admNewProject(k, rest);
    case 'top':
      return kubectlTop(k, rest);
    case 'cordon':
    case 'uncordon':
      return kubectlCordon(k, rest, sub === 'cordon');
    case 'drain':
      return kubectlDrain(k, rest);
    case 'taint':
      return kubectlTaint(k, rest);
    case 'upgrade':
      return upgrade(k, rest);
    case 'create-bootstrap-project-template':
      return bootstrapCommand(k, rest);
    case 'wait-for-stable-cluster':
      return waitForStable(k, rest);
    case undefined:
    case '-h':
    case '--help':
      k.out('Administrative Commands\n\n Actions for administering an OpenShift cluster are exposed here.\n\nUsage:\n  oc adm [flags]\n\nCluster Management:\n  upgrade                   Upgrade a cluster or adjust the upgrade channel\n  top                       Show usage statistics of resources on the server\n  wait-for-stable-cluster   Wait for the platform operators to become stable\n\nNode Management:\n  cordon        Mark node as unschedulable\n  drain         Drain node in preparation for maintenance\n  taint         Update the taints on one or more nodes\n  uncordon      Mark node as schedulable\n\nSecurity and Policy:\n  groups        Manage groups\n  new-project   Create a new project\n  policy        Manage cluster authorization and security policy\n');
      return 0;
  }
  if (['must-gather', 'inspect', 'node-logs', 'release', 'prune', 'certificate', 'pod-network', 'catalog', 'ocp-certificates', 'reboot-machine-config-pool', 'migrate'].includes(sub)) throw new KubectlError(`opsipelago: 'oc adm ${sub}' is real, but not simulated yet`);
  throw new KubectlError(`error: unknown command "${sub}"\nSee 'oc adm -h' for help and examples`);
}

function apiResources(k: KCtx): number {
  const group = (v: string) => (v.includes('/') ? v.split('/')[0] : '');
  const rows = RESOURCES.filter((r) => !r.crd || (k.ks.crds ?? []).includes(r.crd))
    .sort((a, b) => (group(a.apiVersion) === group(b.apiVersion) ? (a.plural < b.plural ? -1 : 1) : group(a.apiVersion) < group(b.apiVersion) ? -1 : 1))
    .map((r) => [r.plural, r.short.join(','), r.apiVersion, String(!!r.namespaced), r.kind]);
  k.out(table([['NAME', 'SHORTNAMES', 'APIVERSION', 'NAMESPACED', 'KIND'], ...rows]));
  k.note('opsipelago: these are the resources simulated so far\n');
  return 0;
}

const ALL_KINDS = ['Pod', 'Service', 'DaemonSet', 'Deployment', 'ReplicaSet', 'StatefulSet', 'HorizontalPodAutoscaler', 'CronJob', 'Job', 'BuildConfig', 'Build', 'ImageStream', 'Route'];

/** `oc delete all --all` / `-l app=x`: every kind of the `all` category that has something to delete. */
function deleteAll(k: KCtx, args: string[]): number {
  const f = parseFlags('delete', args, { bool: ['all', 'force', 'now', 'ignore-not-found', 'wait'], value: ['l', 'selector', 'grace-period', 'cascade', 'o', 'output'], alias: { l: 'selector', o: 'output' } });
  if (f.args.length > 1) throw new KubectlError(`error: you may not specify individual resources by name along with the 'all' category`);
  if (!f.flags.all && !f.flags.selector) throw new KubectlError('error: resource(s) were provided, but no name was specified');
  const ns = namespaceOf(k, f);
  const kinds = ALL_KINDS.filter((kind) => listObjs(k.ks, kind, ns).some((o) => !f.flags.selector || selectorMatches(o.metadata.labels, f.flags.selector as string)));
  if (!kinds.length) {
    authorize(k, 'list', infoOf('Pod'), ns);
    k.err('No resources found\n');
    return 0;
  }
  return kubectlDelete(k, [kinds.map((x) => infoOf(x).plural).join(','), ...args.filter((a) => a !== 'all')]);
}

const isProject = (w: string | undefined) => /^projects?(\.project\.openshift\.io)?(\/|$)/.test(w ?? '');

/** Projects are filtered to the ones the user may see; a named one is asked for in its own namespace. */
function getProjects(k: KCtx, args: string[]): number {
  const f = parseFlags('get', args, { bool: ['show-labels', 'w', 'watch', 'no-headers', 'ignore-not-found'], value: ['o', 'output', 'l', 'selector', 'field-selector', 'sort-by'], alias: { o: 'output', l: 'selector', w: 'watch' } });
  const names = f.args[0].includes('/') ? f.args.map((a) => a.split('/')[1]) : f.args.slice(1);
  if (k.id.user === 'system:anonymous') throw new KubectlError('Error from server (Forbidden): projects.project.openshift.io is forbidden: User "system:anonymous" cannot list resource "projects" in API group "project.openshift.io" at the cluster scope');
  for (const n of names) if (!mayRead(k.ks, k.id, n)) throw new KubectlError(`Error from server (Forbidden): projects.project.openshift.io "${n}" is forbidden: User "${k.id.user}" cannot get resource "projects" in API group "project.openshift.io" in the namespace "${n}"`);
  const seen = Object.fromEntries(projectsOf(k.ks, k.id).map((p) => [p.metadata.name, p]));
  const objects = { ...k.ks.objects };
  const all = objects.Project as unknown as Record<string, KObj> | undefined;
  (objects as J).Project = Object.fromEntries(Object.entries(all ?? {}).filter(([, p]) => seen[p.metadata.name]));
  return kubectlGet({ ...k, id: ADMIN, ks: { ...k.ks, objects } }, args);
}

const openshift: Distribution = {
  is: isOpenShift,
  open: (sub, args) => ['login', 'config'].includes(sub) || (sub === 'whoami' && args.some((a) => /^(-t|-c|--show-(token|context|server))$/.test(a))),
  session,
  token: (ks, token, now) => (token?.startsWith('sha256~') ? userOfToken(ks, token, now) : undefined),
  command(k, sub, args, tool) {
    const { ks, ctx } = k;
    setKindsClock(k.now);
    setBuildClock(k.now);
    setTektonClock(k.now);
    syncTags(ks, k.now);
    const words = args.filter((a) => !a.startsWith('-'));
    switch (sub) {
      case 'config':
        return config(k, args, tool);
      case 'version':
        return version(k, tool);
      case 'cluster-info':
        k.out(`Kubernetes control plane is running at ${apiServer(ks.openshift!)}\n\nTo further debug and diagnose cluster problems, use '${tool} cluster-info dump'.\n`);
        return 0;
      case 'get':
        if (isProject(args.find((a) => !a.startsWith('-')))) return getProjects(k, args);
        noSamples(k, args);
        return undefined;
      case 'label':
      case 'annotate':
      case 'edit':
      case 'patch':
        if (isProject(words[0])) throw new KubectlError(`opsipelago: a project's settings live on its namespace: oc ${sub} namespace ${words[0].split('/')[1] ?? words[1] ?? 'NAME'} …`);
        return undefined;
      case 'api-resources':
        return apiResources(k);
      case 'delete':
        if (words[0] === 'all') return deleteAll(k, args);
    }
    if (tool !== 'oc') return undefined;
    switch (sub) {
      case 'login':
        return login(ctx, ks, args);
      case 'logout':
        return logout(ctx, ks, args);
      case 'whoami':
        return whoami(ctx, ks, args, () => k);
      case 'project':
        return project(k, args);
      case 'projects':
        return projects(k, args);
      case 'new-project':
        return newProject(k, args);
      case 'new-app':
        return newApp(k, args);
      case 'new-build':
        return newBuild(k, args);
      case 'start-build':
        return startBuild(k, args);
      case 'cancel-build':
        return cancelBuild(k, args);
      case 'logs':
        return logs(k, args);
      case 'tag':
        return tag(k, args);
      case 'import-image':
        return importImage(k, args);
      case 'status':
        return status(k, args);
      case 'process':
        return processCommand(k, args);
      case 'expose':
        return expose(k, args);
      case 'rsh':
        return rsh(k, args);
      case 'debug':
        return debug(k, args);
      case 'extract':
        return extract(k, args);
      case 'adm':
        return adm(k, args);
      case 'policy':
        return policy(k, args);
      case 'create': {
        if (args[0] === 'route') return createRouteCommand(k, args.slice(1));
        if (args[0] === 'clusterresourcequota' || args[0] === 'clusterquota') return createClusterQuota(k, args.slice(1));
        if (args[0] === 'user' || args[0] === 'identity') return createUser(k, args);
        if (args[0] === 'imagestream' || args[0] === 'is') return createImageStream(k, args.slice(1));
        if (args[0] === 'deploymentconfig' || args[0] === 'build' || args[0] === 'imagestreamtag' || args[0] === 'istag') throw new KubectlError(`opsipelago: 'oc create ${args[0]}' is not simulated yet`);
        return undefined;
      }
      case 'set': {
        if (args[0] === 'volume' || args[0] === 'volumes') return setVolume(k, args.slice(1));
        if (args[0] === 'probe') return setProbe(k, args.slice(1));
        if (args[0] === 'serviceaccount' || args[0] === 'sa') return setServiceAccount(k, args.slice(1));
        if (args[0] === 'data') return setData(k, args.slice(1));
        if (args[0] === 'route-backends') return routeBackends(k, args.slice(1));
        if (args[0] === 'triggers') return setTriggers(k, args.slice(1));
        if (args[0] === 'build-hook') return setBuildHook(k, args.slice(1));
        if (['build-secret', 'deployment-hook', 'image-lookup', 'subject'].includes(args[0])) throw new KubectlError(`opsipelago: 'oc set ${args[0]}' is real, but not simulated yet`);
        return undefined;
      }
      case 'delete':
      case 'describe':
        if (words[0] && ['dc', 'deploymentconfig'].includes(words[0].split('/')[0]) && !resourceFor(words[0])) throw new KubectlError(`opsipelago: ${words[0]} is not simulated yet (Deployments are)`);
        return undefined;
    }
    if (NOT_YET[sub]) throw new KubectlError(`opsipelago: 'oc ${sub}' is real, but ${NOT_YET[sub]} ${/s$/.test(NOT_YET[sub]) ? 'are' : 'is'} not simulated yet`);
    return undefined;
  },
};

function createUser(k: KCtx, argv: string[]): number {
  const [what, ...rest] = argv;
  const f = parseFlags(`create ${what}`, rest, { value: ['full-name', 'dry-run', 'o', 'output'], alias: { o: 'output' } });
  const name = f.args[0];
  if (what === 'user') {
    if (!name) throw new KubectlError('error: username is required');
    return dumpOrCreate(k, f, { apiVersion: 'user.openshift.io/v1', kind: 'User', metadata: { name }, ...(f.flags['full-name'] ? { fullName: f.flags['full-name'] } : {}), groups: null, identities: null });
  }
  if (!name) throw new KubectlError('error: identity is required');
  const m = /^([^:]+):(.+)$/.exec(name);
  if (!m) throw new KubectlError('error: identity must be of the form <identity-provider-name>:<user-name-from-the-identity-provider>');
  return dumpOrCreate(k, f, { apiVersion: 'user.openshift.io/v1', kind: 'Identity', metadata: { name }, providerName: m[1], providerUserName: m[2], user: {} });
}

let wired = false;

export function wireOpenShift(): void {
  if (wired) return;
  wired = true;
  for (const r of RELEASES) knowRelease(r.version);
  registerOpenShiftKinds();
  registerMachineConfigKinds();
  registerOlmKinds();
  registerIntegrityKinds();
  registerBuildKinds();
  registerClusterQuota();
  registerTemplates();
  registerProjectConfig();
  wireStreams();
  wireBuilds();
  wireWebhooks();
  registerTektonKinds();
  wireTekton();
  registerUnsimulatedKinds('routes.route.openshift.io', NOT_SIMULATED);
  wireScc();
  wireRouter();
  wireOpenShiftConsole();
  registerDistribution(openshift);
  registerController((host, ks, now) => {
    if (!isOpenShift(ks)) return;
    setKindsClock(now);
    setBuildClock(now);
    setTektonClock(now);
    syncProjects(ks);
    projectConfigController(ks, now);
    streamController(ks, now);
    buildController(ks, now);
    tektonController(host, ks, now);
    imageTriggerController(ks);
    syncTags(ks, now);
    oauthController(ks, now);
    routeController(ks, now);
    olmController(ks, now);
    versionController(ks, now);
    machineConfigController(host, ks, now);
    integrityController(host, ks, now);
    clusterQuotaController(ks);
  });
}
