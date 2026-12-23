/** The workstation's kubeconfig on an OpenShift cluster: contexts are PROJECT/SERVER/USER, as `oc login` and `oc project` write them. */
import { KubectlError } from '../kube/cli/common';
import { kyaml, table } from '../kube/printers';
import type { KCtx } from '../kube/cli/common';
import { getObj } from '../kube/cluster';
import { saIdentity } from './scc';
import type { Identity } from '../kube/rbac';
import type { KubeState } from '../kube/types';
import type { CommandContext } from '../shell/types';
import { parseFlags } from '../kube/cli/common';
import { ANONYMOUS, identityOf, userOfToken } from './auth';
import { apiHost, apiServer, type OpenShiftState } from './types';

/** `api-ocp4-example-com:6443`: the cluster's name in the file. */
export const nickname = (os: OpenShiftState) => `${apiHost(os).replace(/\./g, '-')}:6443`;
export const contextName = (os: OpenShiftState, project: string, user: string) => `${project}/${nickname(os)}/${user}`;

/** Does this command use the installer's kubeconfig (system:admin)? */
export function usesAdminConfig(ctx: CommandContext, args: string[] = []): boolean {
  let path = ctx.env.KUBECONFIG ?? '';
  args.forEach((a, i) => {
    if (a === '--kubeconfig') path = args[i + 1] ?? '';
    else if (a.startsWith('--kubeconfig=')) path = a.slice(13);
  });
  return /(^|\/)auth\/kubeconfig$/.test(path);
}

type Config = OpenShiftState['kubeconfig'];

/** The file in use: the installer's (one context, `admin`) or the user's own. */
export function configOf(ctx: CommandContext, ks: KubeState, args: string[] = []): Config {
  const os = ks.openshift!;
  if (!usesAdminConfig(ctx, args)) return os.kubeconfig;
  return (os.adminConfig ??= { current: 'admin', contexts: { admin: { user: 'system:admin', namespace: 'default' } }, tokens: {} });
}

export const NO_CONFIG = `error: Missing or incomplete configuration info.  Please point to an existing, complete config file:


  1. Via the command-line flag --kubeconfig
  2. Via the KUBECONFIG environment variable
  3. In your home directory as ~/.kube/config

To view or setup config directly use the 'config' command.`;

/** Who the kubeconfig's current user is to the API server; the current project becomes the default namespace. */
export function session(ctx: CommandContext, ks: KubeState, args: string[] = []): Identity {
  const pod = ctx.state.context?.kubePod;
  if (pod) {
    // Inside a pod: its service account, in its own project.
    ks.namespace = pod.namespace;
    return saIdentity(pod.namespace, getObj(ks, 'Pod', pod.namespace, pod.name)?.spec.serviceAccountName ?? 'default');
  }
  const c = configOf(ctx, ks, args);
  const cur = c.contexts[c.current ?? ''];
  if (!cur) throw new KubectlError(NO_CONFIG);
  ks.namespace = cur.namespace || 'default';
  if (cur.user === 'system:admin') return identityOf(ks, 'system:admin')!;
  const token = c.tokens[cur.user];
  if (!token) return ANONYMOUS;
  const id = userOfToken(ks, token, ctx.state.clock);
  if (!id) throw new KubectlError('error: You must be logged in to the server (Unauthorized)');
  return id;
}

/** Point the current context at another project (a new context per project, as `oc project` does). */
export function switchProject(ctx: CommandContext, ks: KubeState, args: string[], project: string, user?: string): void {
  const c = configOf(ctx, ks, args);
  const who = user ?? c.contexts[c.current ?? '']?.user ?? '';
  ks.namespace = project || 'default';
  if (who === 'system:admin') {
    c.contexts[c.current!].namespace = project;
    return;
  }
  const name = contextName(ks.openshift!, project, who);
  c.contexts[name] = { user: who, namespace: project };
  c.current = name;
  writeFile(ctx, ks);
}

const userKey = (os: OpenShiftState, user: string) => (user === 'system:admin' ? 'admin' : `${user}/${nickname(os)}`);

function yamlOf(os: OpenShiftState, c: Config, names: string[], redact: boolean): string {
  const users = [...new Set(names.map((n) => c.contexts[n].user))];
  const cluster = c.contexts[names[0] ?? '']?.user === 'system:admin' ? os.name : nickname(os);
  return kyaml({
    apiVersion: 'v1',
    clusters: names.length ? [{ cluster: { server: apiServer(os) }, name: cluster }] : null,
    contexts: names.length ? names.map((n) => ({ context: { cluster, ...(c.contexts[n].namespace ? { namespace: c.contexts[n].namespace } : {}), user: userKey(os, c.contexts[n].user) }, name: n })) : null,
    'current-context': c.current ?? '',
    kind: 'Config',
    preferences: {},
    users: users.length ? users.map((u) => ({ name: userKey(os, u), user: u === 'system:admin' ? { 'client-certificate-data': 'DATA+OMITTED', 'client-key-data': 'DATA+OMITTED' } : c.tokens[u] ? { token: redact ? 'REDACTED' : c.tokens[u] } : {} })) : null,
  });
}

/** Keep ~/.kube/config readable as a file too. */
export function writeFile(ctx: Pick<CommandContext, 'vfs' | 'env' | 'state'>, ks: KubeState): void {
  const os = ks.openshift!;
  const home = ctx.env.HOME ?? `/home/${ctx.state.user}`;
  try {
    ctx.vfs.mkdir(`${home}/.kube`, { parents: true });
    ctx.vfs.writeFile(`${home}/.kube/config`, yamlOf(os, os.kubeconfig, Object.keys(os.kubeconfig.contexts).sort(), false));
    ctx.vfs.chmod(`${home}/.kube/config`, 0o600);
  } catch {
    /* a home directory that can't be written: the login still works */
  }
}

/** `oc config …` */
export function config(k: KCtx, argv: string[], tool: string): number {
  const [sub, ...rest] = argv;
  const f = parseFlags(`config ${sub}`, rest, { bool: ['current', 'minify', 'raw', 'flatten', 'no-headers'], value: ['o', 'output'], alias: { o: 'output' } });
  const os = k.ks.openshift!;
  const c = configOf(k.ctx, k.ks, argv);
  const names = Object.keys(c.contexts).sort();
  switch (sub) {
    case 'current-context':
      if (!c.current) throw new KubectlError('error: current-context is not set');
      k.out(`${c.current}\n`);
      return 0;
    case 'get-contexts': {
      if (f.flags.output === 'name') {
        k.out(names.map((n) => `${n}\n`).join(''));
        return 0;
      }
      const missing = f.args.find((n) => !names.includes(n));
      if (missing) throw new KubectlError(`error: context ${missing} not found`);
      const rows = (f.args.length ? f.args : names).map((n) => [n === c.current ? '*' : '', n, c.contexts[n].user === 'system:admin' ? os.name : nickname(os), userKey(os, c.contexts[n].user), c.contexts[n].namespace ?? '']);
      k.out(table(f.flags['no-headers'] ? rows : [['CURRENT', 'NAME', 'CLUSTER', 'AUTHINFO', 'NAMESPACE'], ...rows]));
      return 0;
    }
    case 'use-context':
    case 'use': {
      const name = f.args[0];
      if (!name) throw new KubectlError(`error: Unexpected args: []\nSee '${tool} config use-context -h' for help and examples`);
      if (!c.contexts[name]) throw new KubectlError(`error: no context exists with the name: "${name}"`);
      c.current = name;
      writeFile(k.ctx, k.ks);
      k.out(`Switched to context "${name}".\n`);
      return 0;
    }
    case 'set-context': {
      const name = f.flags.current ? c.current : f.args[0];
      if (!name || !c.contexts[name]) throw new KubectlError(name ? `opsipelago: creating new contexts is not simulated (existing: ${names.join(', ')})` : f.flags.current ? 'error: no current context is set' : 'error: you must specify a non-empty context name or --current');
      if (typeof f.flags.namespace === 'string') c.contexts[name].namespace = f.flags.namespace;
      writeFile(k.ctx, k.ks);
      k.out(`Context "${name}" modified.\n`);
      return 0;
    }
    case 'get-clusters':
      k.out(['NAME', ...(names.length ? [nickname(os)] : [])].join('\n') + '\n');
      return 0;
    case 'get-users':
      k.out(['NAME', ...new Set(names.map((n) => userKey(os, c.contexts[n].user)))].join('\n') + '\n');
      return 0;
    case 'view':
      k.out(yamlOf(os, c, f.flags.minify && c.current ? [c.current] : names, !f.flags.raw));
      return 0;
  }
  throw new KubectlError(`opsipelago: ${tool} config ${sub ?? ''} is not simulated (try current-context, get-contexts, use-context, set-context, view)`);
}
