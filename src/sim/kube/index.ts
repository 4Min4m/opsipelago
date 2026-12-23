import { useContext } from './contexts';
import { closest } from '../shell/similar';
import { clusterOf } from './cluster';
import { apiUp, controlPlaneNode } from './nodes/health';
import './nodes/lifecycle';
import './podsec-runtime';
import './vap';
import './quota';
import './runtimeclass';
import { falco } from '../falco';
import './nodes/audit';
import { nodeCommands } from './nodes/tools';
import { kubectlWait } from './cli/wait';
import type { CommandContext, CommandDef } from '../shell/types';
import { settle } from './controllers';
import { KubectlError, kctx } from './cli/common';
import { impersonate, kubectlAuth, kubectlAutoscale, kubectlCordon, kubectlDrain, kubectlTaint, takeImpersonation } from './cli/admin';
import { ADMIN, allowed } from './rbac';
import { distributionOf, setRequester } from './extensions';
import { tokenIdentity } from './tokens';
import { kubectlPatch } from './cli/patch';
import { kubectlDebug } from './cli/debug';
import { kubectlCp } from './cli/cp';
import { kubectlDiff } from './cli/diff';
import { kubectlExplain } from './cli/explaincmd';
import { runnerClusterAccess } from '../ci/access';
import { kubectlDescribe, kubectlGet } from './cli/get';
import { kubectlApiResources, kubectlClusterInfo, kubectlConfig, kubectlExec, kubectlLogs, kubectlPortForward, kubectlTop, kubectlVersion } from './cli/pods';
import { kubectlApply, kubectlReplace, kubectlCreate, kubectlDelete, kubectlEdit, kubectlExpose, kubectlLabel, kubectlRollout, kubectlRun, kubectlScale, kubectlSet, kubectlKustomize } from './cli/workloads';
import './net';
import { istioctl } from './istioctl';
import { kustomize } from './kustomize';

export type * from './types';
export { reconcile, advance } from './controllers';
export { clusterOf } from './cluster';
export { setPodShellFactory } from './podshell';

const HELP = `kubectl controls the Kubernetes cluster manager.

Basic Commands (Beginner):
  create          Create a resource from a file or from stdin
  expose          Take a replication controller, service, deployment or pod and expose it as a new Kubernetes service
  run             Run a particular image on the cluster
  set             Set specific features on objects

Basic Commands (Intermediate):
  explain         Get documentation for a resource
  get             Display one or many resources
  edit            Edit a resource on the server
  delete          Delete resources by file names, stdin, resources and names, or by resources and label selector

Deploy Commands:
  rollout         Manage the rollout of a resource
  scale           Set a new size for a deployment, replica set, or replication controller
  autoscale       Auto-scale a deployment, replica set, stateful set, or replication controller

Cluster Management Commands:
  cluster-info    Display cluster information
  top             Display resource (CPU/memory) usage
  cordon          Mark node as unschedulable
  uncordon        Mark node as schedulable
  drain           Drain node in preparation for maintenance
  taint           Update the taints on one or more nodes

Troubleshooting and Debugging Commands:
  describe        Show details of a specific resource or group of resources
  logs            Print the logs for a container in a pod
  exec            Execute a command in a container
  port-forward    Forward one or more local ports to a pod
  cp              Copy files and directories to and from containers
  debug           Create debugging sessions for troubleshooting workloads and nodes
  wait            Experimental: Wait for a specific condition on one or many resources

Advanced Commands:
  diff            Diff the live version against a would-be applied version
  apply           Apply a configuration to a resource by file name or stdin
  kustomize       Build a kustomization target from a directory

Settings Commands:
  label           Update the labels on a resource
  annotate        Update the annotations on a resource

Other Commands:
  auth            Inspect authorization
  api-resources   Print the supported API resources on the server
  config          Modify kubeconfig files
  version         Print the client and server version information

Usage:
  kubectl [flags] [options]
`;

const OC_ONLY = new Set(['login', 'logout', 'whoami', 'project', 'projects', 'new-project', 'new-app', 'status', 'adm', 'policy', 'rsh', 'extract']);

const OC_HELP = `OpenShift Client

This client helps you develop, build, deploy, and run your applications on any
OpenShift or Kubernetes cluster. It also includes the administrative
commands for managing a cluster under the 'adm' subcommand.

Basic Commands:
  login             Log in to a server
  new-project       Request a new project
  new-app           Create a new application
  status            Show an overview of the current project
  project           Switch to another project
  projects          Display existing projects
  explain           Get documentation for a resource

Build and Deploy Commands:
  rollout           Manage the rollout of one of the supported resources

Application Management Commands:
  create            Create a resource from a file or from stdin
  apply             Apply a configuration to a resource by file name or stdin
  get               Display one or many resources
  describe          Show details of a specific resource or group of resources
  edit              Edit a resource on the server
  set               Commands that help set specific features on objects
  label             Update the labels on a resource
  annotate          Update the annotations on a resource
  expose            Expose a replicated application as a service or route
  delete            Delete resources by file names, stdin, resources and names, or by resources and label selector
  scale             Set a new size for a deployment, replica set, or replication controller
  autoscale         Autoscale a deployment config, deployment, replica set, stateful set, or replication controller

Troubleshooting and Debugging Commands:
  logs              Print the logs for a container in a pod
  rsh               Start a shell session in a container
  port-forward      Forward one or more local ports to a pod
  debug             Launch a new instance of a pod for debugging
  exec              Execute a command in a container
  cp                Copy files and directories to and from containers

Advanced Commands:
  adm               Tools for managing a cluster
  replace           Replace a resource by file name or stdin
  patch             Update fields of a resource
  extract           Extract secrets or config maps to disk
  auth              Inspect authorization
  wait              Wait for a specific condition on one or many resources
  kustomize         Build a kustomization target from a directory or URL

Settings Commands:
  logout            End the current server session
  config            Modify kubeconfig files
  whoami            Return information about the current session

Other Commands:
  api-resources     Print the supported API resources on the server
  cluster-info      Display cluster information
  version           Print the client and server version information

Usage:
  oc [flags]
`;

/** The simulated commands, for "Did you mean this?". */
const KUBECTL_COMMANDS = 'annotate api-resources apply auth autoscale cluster-info config cordon cp create debug delete describe diff drain edit exec explain expose get kustomize label logs patch port-forward replace rollout run scale set taint top uncordon version wait'.split(' ');

const NOT_SIMULATED = new Set(['certificate', 'attach', 'proxy', 'plugin', 'events', 'completion', 'options', 'alpha', 'convert', 'kuberc']);

/** Pull `--context X` / `--context=X` out of kubectl's arguments (before a `--`). */
function takeContext(args: string[]): { context?: string; rest: string[] } {
  const rest: string[] = [];
  let context: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      rest.push(...args.slice(i));
      break;
    }
    if (a === '--context') context = args[++i] ?? '';
    else if (a.startsWith('--context=')) context = a.slice(10);
    else rest.push(a);
  }
  return { context, rest };
}

/** `oc` says its own name where kubectl's messages say kubectl. */
const asOc = (t: string) => t.replace(/\bkubectl\b(?!\.kubernetes|-)/g, 'oc');

export const kubectl: CommandDef = {
  name: 'kubectl',
  summary: 'control the (simulated) Kubernetes cluster',
  run: (ctx) => runTool(ctx, 'kubectl'),
};

/** OpenShift's command: kubectl's commands and its own (`src/sim/openshift/`). */
export const oc: CommandDef = {
  name: 'oc',
  summary: 'control the (simulated) OpenShift cluster',
  run: (ctx) => runTool({ ...ctx, err: (t) => ctx.err(asOc(t)), note: (t) => ctx.note(asOc(t)) }, 'oc'),
};

function runTool(ctx: CommandContext, tool: 'kubectl' | 'oc'): number {
    // --context NAME (anywhere) runs this one command against another cluster of the kubeconfig.
    const { context, rest: all } = takeContext(ctx.args);
    // Global flags may come before the subcommand (`kubectl -n prod get pods`): move them after it.
    const lead: string[] = [];
    while (all.length && all[0].startsWith('-') && !['-h', '--help'].includes(all[0])) {
      const f = all.shift()!;
      lead.push(f);
      if (['-n', '--namespace', '--kubeconfig', '--cluster', '--user', '-s', '--server', '--as', '--as-group', '--token', '--request-timeout', '-v'].includes(f) && all.length) lead.push(all.shift()!);
    }
    const [sub, ...afterSub] = all;
    // ...at the end, but before a `--` (kubectl -n x exec pod -- cmd; kubectl -n x rollout status ...).
    const dash = afterSub.indexOf('--');
    const rest = dash < 0 ? [...afterSub, ...lead] : [...afterSub.slice(0, dash), ...lead, ...afterSub.slice(dash)];
    if (!sub || sub === 'help' || sub === '--help' || sub === '-h') {
      ctx.out(tool === 'oc' ? OC_HELP : HELP);
      return 0;
    }
    if (sub === 'version' && rest.includes('--client')) {
      ctx.out(tool === 'oc' ? 'Client Version: 4.22.3\nKustomize Version: v5.7.1\n' : 'Client Version: v1.31.2\nKustomize Version: v5.4.2\n');
      return 0;
    }
    const cluster = ctx.state.context?.host?.kube ?? ctx.state.kube;
    const dist = cluster && distributionOf(cluster);
    if (tool === 'oc' && !dist && OC_ONLY.has(sub)) {
      ctx.err(`opsipelago: 'oc ${sub}' needs an OpenShift cluster, and this machine has ${cluster ? 'a plain Kubernetes one (kubectl works)' : 'none'}. The sandbox's OpenShift preset starts one.\n`);
      return 1;
    }
    let switched: string | undefined;
    try {
      if (context !== undefined) {
        if (!context) throw new KubectlError('error: flag needs an argument: --context');
        if (dist) throw new KubectlError(`opsipelago: --context is not simulated on OpenShift; use ${tool} config use-context ${context}`);
        switched = clusterOf(ctx.state.context?.host ?? ctx.state).currentContext;
        if (switched === context) switched = undefined;
        else {
          try {
            useContext(ctx.state, context);
          } catch {
            switched = undefined;
            throw new KubectlError(`error: context was not found for specified context: ${context}`);
          }
        }
      }
      return dispatch(ctx, sub, rest, tool);
    } catch (e) {
      if (e instanceof KubectlError) {
        ctx.err(e.message.endsWith('\n') ? e.message : e.message + '\n');
        return e.code;
      }
      throw e;
    } finally {
      setRequester();
      if (ctx.state.kube || ctx.state.context?.host?.kube) settle(ctx.state);
      if (switched) useContext(ctx.state, switched);
    }
}

/** kubectl's global --token flag (a bearer token instead of the kubeconfig's credentials). */
function takeToken(args: string[]): { args: string[]; token?: string } {
  const out: string[] = [];
  let token: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--') {
      out.push(...args.slice(i));
      break;
    }
    const m = /^--token(?:=(.*))?$/.exec(a);
    if (!m) {
      out.push(a);
      continue;
    }
    token = m[1] ?? args[++i];
    if (token === undefined) throw new KubectlError('error: flag needs an argument: --token');
  }
  return { args: out, token };
}

function dispatch(ctx: CommandContext, sub: string, rawArgs: string[], tool: 'kubectl' | 'oc'): number {
      const denied = runnerClusterAccess(ctx, 'kubectl');
      if (denied) {
        ctx.err(denied + '\n');
        return 1;
      }
      const live = clusterOf(ctx.state);
      const dist = distributionOf(live);
      // `oc login --token` is the login's own flag.
      const tok = dist?.open(sub, rawArgs) ? { args: rawArgs, token: undefined } : takeToken(rawArgs);
      const imp = takeImpersonation(tok.args);
      const args = imp.args;
      const me = !dist ? ADMIN : dist.open(sub, rawArgs) ? { user: '', groups: [] } : (dist.token?.(live, tok.token, ctx.state.clock) ?? dist.session(ctx, live, rawArgs));
      if (dist && imp.as !== null) {
        // On a cluster with real users, acting as somebody else is a right of its own.
        const sa = /^system:serviceaccount:([^:]+):(.+)$/.exec(imp.as);
        const req = { verb: 'impersonate', resource: sa ? 'serviceaccounts' : 'users', group: '', name: sa ? sa[2] : imp.as, namespace: sa?.[1] };
        if (!allowed(live, me, req)) throw new KubectlError(`Error from server (Forbidden): ${req.resource} "${req.name}" is forbidden: User "${me.user}" cannot impersonate resource "${req.resource}" in API group "" ${sa ? `in the namespace "${sa[1]}"` : 'at the cluster scope'}`);
      }
      let id = imp.as === null ? me : impersonate(imp.as, imp.groups);
      if (tok.token !== undefined && !dist?.token?.(live, tok.token, ctx.state.clock) && sub !== 'config' && sub !== 'kustomize') {
        // A bearer token replaces the kubeconfig's client certificate: the request runs as its ServiceAccount.
        const who = tokenIdentity(clusterOf(ctx.state), tok.token, ctx.state.clock);
        if (!who) throw new KubectlError('error: You must be logged in to the server (Unauthorized)');
        if (imp.as === null) id = who;
      }
      if (dist) setRequester(id);
      const k = kctx(ctx, id);
      // A kubeadm cluster whose API server (or etcd) is down refuses every request.
      // kubectl kustomize only reads files: it works with the API server down.
      if (sub === 'kustomize') return kubectlKustomize(k, args);
      if (sub !== 'config' && !apiUp(k.ks)) {
        if (sub === 'version') ctx.out('Client Version: v1.31.2\nKustomize Version: v5.4.2\n');
        throw new KubectlError(`The connection to the server ${controlPlaneNode(k.ks).ip}:6443 was refused - did you specify the right host or port?`);
      }
      const own = dist?.command(k, sub, args, tool);
      if (own !== undefined) return own;
      switch (sub) {
        case 'get':
          return kubectlGet(k, args);
        case 'describe':
          return kubectlDescribe(k, args);
        case 'apply':
          return kubectlApply(k, args);
        case 'create':
          return kubectlCreate(k, args);
        case 'delete':
          return kubectlDelete(k, args);
        case 'edit':
          return kubectlEdit(k, args);
        case 'run':
          return kubectlRun(k, args);
        case 'expose':
          return kubectlExpose(k, args);
        case 'scale':
          return kubectlScale(k, args);
        case 'set':
          return kubectlSet(k, args);
        case 'rollout':
          return kubectlRollout(k, args);
        case 'wait':
          return kubectlWait(k, args);
        case 'label':
          return kubectlLabel(k, args);
        case 'annotate':
          return kubectlLabel(k, args, true);
        case 'logs':
          return kubectlLogs(k, args);
        case 'exec':
          return kubectlExec(k, args);
        case 'port-forward':
          return kubectlPortForward(k, args);
        case 'top':
          return kubectlTop(k, args);
        case 'config':
          return kubectlConfig(k, args);
        case 'version':
          return kubectlVersion(k, args);
        case 'cluster-info':
          return kubectlClusterInfo(k);
        case 'api-resources':
          return kubectlApiResources(k);
        case 'cordon':
        case 'uncordon':
          return kubectlCordon(k, args, sub === 'cordon');
        case 'drain':
          return kubectlDrain(k, args);
        case 'taint':
          return kubectlTaint(k, args);
        case 'autoscale':
          return kubectlAutoscale(k, args);
        case 'auth':
          return kubectlAuth(k, args);
        case 'patch':
          return kubectlPatch(k, args);
        case 'replace':
          return kubectlReplace(k, args);
        case 'debug':
          return kubectlDebug(k, args);
        case 'cp':
          return kubectlCp(k, args);
        case 'diff':
          return kubectlDiff(k, args);
        case 'explain':
          return kubectlExplain(k, args);
      }
      if (NOT_SIMULATED.has(sub)) {
        ctx.err(`opsipelago: 'kubectl ${sub}' is real, but not simulated (see 'kubectl --help' for the simulated commands)\n`);
        return 1;
      }
const meant = closest(sub, KUBECTL_COMMANDS, 2);
      ctx.err(`error: unknown command "${sub}" for "kubectl"\n${meant ? `\nDid you mean this?\n\t${meant}\n` : ''}`);
      return 1;
}

export const kubeCommands = [kubectl, oc, istioctl, kustomize, falco, ...nodeCommands];
