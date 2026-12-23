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
import { ADMIN } from './rbac';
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

export const kubectl: CommandDef = {
  name: 'kubectl',
  summary: 'control the (simulated) Kubernetes cluster',
  run(ctx) {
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
      ctx.out(HELP);
      return 0;
    }
    if (sub === 'version' && rest.includes('--client')) {
      ctx.out('Client Version: v1.31.2\nKustomize Version: v5.4.2\n');
      return 0;
    }
    let switched: string | undefined;
    try {
      if (context !== undefined) {
        if (!context) throw new KubectlError('error: flag needs an argument: --context');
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
      return dispatch(ctx, sub, rest);
    } catch (e) {
      if (e instanceof KubectlError) {
        ctx.err(e.message.endsWith('\n') ? e.message : e.message + '\n');
        return e.code;
      }
      throw e;
    } finally {
      if (ctx.state.kube || ctx.state.context?.host?.kube) settle(ctx.state);
      if (switched) useContext(ctx.state, switched);
    }
  },
};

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

function dispatch(ctx: CommandContext, sub: string, rawArgs: string[]): number {
      const denied = runnerClusterAccess(ctx, 'kubectl');
      if (denied) {
        ctx.err(denied + '\n');
        return 1;
      }
      const tok = takeToken(rawArgs);
      const imp = takeImpersonation(tok.args);
      const args = imp.args;
      let id = imp.as === null ? ADMIN : impersonate(imp.as, imp.groups);
      if (tok.token !== undefined && sub !== 'config' && sub !== 'kustomize') {
        // A bearer token replaces the kubeconfig's client certificate: the request runs as its ServiceAccount.
        const who = tokenIdentity(clusterOf(ctx.state), tok.token, ctx.state.clock);
        if (!who) throw new KubectlError('error: You must be logged in to the server (Unauthorized)');
        if (imp.as === null) id = who;
      }
      const k = kctx(ctx, id);
      // A kubeadm cluster whose API server (or etcd) is down refuses every request.
      // kubectl kustomize only reads files: it works with the API server down.
      if (sub === 'kustomize') return kubectlKustomize(k, args);
      if (sub !== 'config' && !apiUp(k.ks)) {
        if (sub === 'version') ctx.out('Client Version: v1.31.2\nKustomize Version: v5.4.2\n');
        throw new KubectlError(`The connection to the server ${controlPlaneNode(k.ks).ip}:6443 was refused - did you specify the right host or port?`);
      }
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

export const kubeCommands = [kubectl, istioctl, kustomize, falco, ...nodeCommands];
