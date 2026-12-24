/** `oc login`, `logout`, `whoami`, `project`, `projects`, `new-project`, `version`. */
import { KubectlError, parseFlags, type KCtx } from '../../kube/cli/common';
import { getObj } from '../../kube/cluster';
import { allowed, type Identity } from '../../kube/rbac';
import type { KubeState } from '../../kube/types';
import type { CommandContext } from '../../shell/types';
import { issueToken, KUBEADMIN, signIn, userOfToken } from '../auth';
import { configOf, session, switchProject, usesAdminConfig, writeFile } from '../kubeconfig';
import { DISPLAY, mayRead, projectsOf } from '../projects';
import { refusal, requestProject } from '../selfservice/projectrequest';
import { completed } from '../admin/upgrade';
import { apiHost, apiServer, consoleUrl, OCP_K8S, OCP_VERSION } from '../types';

const out = (ks: KubeState) => apiServer(ks.openshift!);

// ------------------------------------------------------------------ login

/** The projects a user sees after logging in, and the one they land in. */
function greet(ctx: CommandContext, ks: KubeState, id: Identity, user: string, argv: string[]): void {
  const c = configOf(ctx, ks, argv);
  const names = projectsOf(ks, id).map((p) => p.metadata.name);
  if (!names.length) {
    const mayAsk = allowed(ks, id, { verb: 'create', resource: 'projectrequests', group: 'project.openshift.io' });
    ctx.out(mayAsk ? "You don't have any projects. You can try to create a new project, by running\n\n    oc new-project <projectname>\n\n" : "You don't have any projects. Contact your system administrator to request a project.\n");
    switchProject(ctx, ks, argv, '', user);
    return;
  }
  // The project this user worked in last, else `default`, else the first one.
  const last = Object.values(c.contexts).reverse().find((x) => x.user === user && names.includes(x.namespace ?? ''))?.namespace;
  const current = last ?? (names.includes('default') ? 'default' : names[0]);
  switchProject(ctx, ks, argv, current, user);
  if (names.length === 1) ctx.out(`You have one project on this server: "${names[0]}"\n\nUsing project "${names[0]}".\n`);
  else if (names.length > 50) ctx.out(`You have access to ${names.length} projects, the list has been suppressed. You can list all projects with 'oc projects'\n\nUsing project "${current}".\n`);
  else ctx.out(`You have access to the following projects and can switch between them with 'oc project <projectname>':\n\n${names.map((n) => `${n === current ? '  * ' : '    '}${n}\n`).join('')}\nUsing project "${current}".\n`);
}

export function login(ctx: CommandContext, ks: KubeState, argv: string[]): number {
  const f = parseFlags('login', argv, { bool: ['web', 'w'], value: ['u', 'username', 'p', 'password', 'token', 'certificate-authority', 'callback-port'], alias: { u: 'username', p: 'password' } });
  const os = ks.openshift!;
  const now = ctx.state.clock;
  if (f.flags.web || f.flags.w) throw new KubectlError('opsipelago: oc login --web needs a browser on this machine and is not simulated; use -u USER -p PASSWORD or --token');
  const c = configOf(ctx, ks, argv);
  const known = Object.keys(c.contexts).length > 0;
  const raw = (f.args[0] ?? (f.flags.server as string | undefined) ?? (f.flags.s as string | undefined) ?? (known ? apiServer(os) : 'https://localhost:8443')).replace(/\/$/, '');
  const url = /^(https?):\/\/([^/:]+)(?::(\d+))?/.exec(/^https?:/.test(raw) ? raw : `https://${raw}`);
  if (!url) throw new KubectlError(`error: The server URL specified "${raw}" is not valid`);
  const [, scheme, host, port = '443'] = url;
  if (host === 'localhost' || host === '127.0.0.1') throw new KubectlError(`error: dial tcp ${host === 'localhost' ? '[::1]' : host}:${port}: connect: connection refused - verify you have provided the correct host and port and that the server is currently running.`);
  if (host !== apiHost(os)) throw new KubectlError(`error: dial tcp: lookup ${host} on 192.168.50.1:53: no such host - verify you have provided the correct host and port and that the server is currently running.`);
  if (port !== '6443') throw new KubectlError(`error: dial tcp 192.168.50.10:${port}: connect: connection refused - verify you have provided the correct host and port and that the server is currently running.`);
  if (scheme === 'http') throw new KubectlError('error: The server uses the HTTPS protocol: use https:// in its address.');
  if (f.flags['insecure-skip-tls-verify']) ctx.note('WARNING: Using insecure TLS client config. Setting this option is not supported!\n\n');
  const first = !known;
  const finish = (user: string, token: string, id: Identity) => {
    c.tokens[user] = token;
    greet(ctx, ks, id, user, argv);
    if (first && !usesAdminConfig(ctx, argv)) ctx.out("Welcome! See 'oc help' to get started.\n");
    return 0;
  };
  if (typeof f.flags.token === 'string') {
    const id = userOfToken(ks, f.flags.token, now);
    if (!id) throw new KubectlError('error: The token provided is invalid or expired.\n\n');
    ctx.out(`Logged into "${apiServer(os)}" as "${id.user}" using the token provided.\n\n`);
    return finish(id.user, f.flags.token, id);
  }
  const user = f.flags.username as string | undefined;
  const password = f.flags.password as string | undefined;
  if (!user || (password === undefined && known)) {
    // No password: a token saved for this user (or the current one) still counts.
    const who = user === 'kubeadmin' ? KUBEADMIN : user ?? c.contexts[c.current ?? '']?.user;
    const token = who ? c.tokens[who] : undefined;
    const id = who === 'system:admin' && !user ? session(ctx, ks, argv) : token ? userOfToken(ks, token, now) : undefined;
    if (id && who) {
      ctx.out(`Logged into "${apiServer(os)}" as "${id.user}" using existing credentials.\n\n`);
      greet(ctx, ks, id, who, argv);
      return 0;
    }
  }
  if (!user || password === undefined) throw new KubectlError(`opsipelago: this shell can't ask for the ${user ? 'password' : 'user name and password'}: oc login -u ${user ?? 'USER'} -p PASSWORD ${apiServer(os)}`);
  const r = signIn(ks, user, password, now);
  if ('error' in r) {
    if (r.error === 'mapping') throw new KubectlError('Error from server (InternalError): Internal error occurred: unexpected response: 500');
    ctx.out('Login failed (401 Unauthorized)\nVerify you have provided the correct credentials.\n');
    return 1;
  }
  const token = issueToken(ks, r.user, now);
  ctx.out('Login successful.\n\n');
  return finish(r.user, token, userOfToken(ks, token, now)!);
}

export function logout(ctx: CommandContext, ks: KubeState, argv: string[]): number {
  parseFlags('logout', argv, {});
  const c = configOf(ctx, ks, argv);
  const id = session(ctx, ks, argv);
  const user = c.contexts[c.current!].user;
  const token = c.tokens[user];
  if (!token) throw new KubectlError('error: You must have a token in order to logout.');
  delete ks.openshift!.tokens[token];
  delete c.tokens[user];
  writeFile(ctx, ks);
  ctx.out(`Logged "${id.user}" out on "${apiServer(ks.openshift!)}"\n`);
  return 0;
}

export function whoami(ctx: CommandContext, ks: KubeState, argv: string[], k: () => KCtx): number {
  const f = parseFlags('whoami', argv, { bool: ['t', 'show-token', 'c', 'show-context', 'show-server', 'show-console'], alias: { t: 'show-token', c: 'show-context' } });
  const c = configOf(ctx, ks, argv);
  const cur = c.contexts[c.current ?? ''];
  if (f.flags['show-token']) {
    const token = cur && c.tokens[cur.user];
    if (!token) throw new KubectlError('error: no token is currently in use for this session');
    ctx.out(`${token}\n`);
    return 0;
  }
  if (f.flags['show-context']) {
    if (!c.current) throw new KubectlError('error: no context has been set');
    ctx.out(`${c.current}\n`);
    return 0;
  }
  if (f.flags['show-server']) {
    if (!cur) session(ctx, ks, argv);
    ctx.out(`${apiServer(ks.openshift!)}\n`);
    return 0;
  }
  const id = k().id;
  if (f.flags['show-console']) {
    ctx.out(`${consoleUrl(ks.openshift!)}\n`);
    return 0;
  }
  if (id.user === 'system:anonymous') throw new KubectlError('Error from server (Forbidden): users.user.openshift.io "~" is forbidden: User "system:anonymous" cannot get resource "users" in API group "user.openshift.io" at the cluster scope');
  ctx.out(`${id.user}\n`);
  return 0;
}

// ------------------------------------------------------------------ projects

const shown = (p: { metadata: { name: string; annotations?: Record<string, string> } }, sep: string) => {
  const d = p.metadata.annotations?.[DISPLAY];
  return d ? `${p.metadata.name}${sep}${d}` : p.metadata.name;
};

export function project(k: KCtx, argv: string[]): number {
  const f = parseFlags('project', argv, { bool: ['q', 'short'], alias: { q: 'short' } });
  if (f.args.length > 1) throw new KubectlError('error: Only one argument is supported (project name or context name).');
  const c = configOf(k.ctx, k.ks, argv);
  const server = out(k.ks);
  const current = c.contexts[c.current ?? '']?.namespace ?? '';
  const say = (text: string, short: string) => k.out(f.flags.short ? `${short}\n` : `${text}\n`);
  const want = f.args[0];
  const mine = projectsOf(k.ks, k.id);
  const yours = () => {
    if (!mine.length) return "\nYou are not a member of any projects. You can request a project to be created with the 'new-project' command.";
    if (mine.length === 1) return `\nYou have one project on this server: ${shown(mine[0], ' - ')}`;
    return `\nYour projects are:\n${mine.map((p) => `* ${p.metadata.name}${p.metadata.annotations?.[DISPLAY] ? ` (${p.metadata.annotations[DISPLAY]})` : ''}`).join('\n')}`;
  };
  const missing = (name: string) => new KubectlError(`error: ${getObj(k.ks, 'Namespace', undefined, name) ? `You are not a member of project "${name}".` : `A project named "${name}" does not exist on "${server}".`}${yours()}`);
  if (!want) {
    if (!current) throw new KubectlError(`error: No project has been set. Pass a project name to make that the default.${yours()}`);
    if (!getObj(k.ks, 'Namespace', undefined, current) || !mayRead(k.ks, k.id, current)) throw missing(current);
    say(`Using project "${current}" on server "${server}".`, current);
    return 0;
  }
  const ctxHit = c.contexts[want];
  if (ctxHit) {
    c.current = want;
    k.ks.namespace = ctxHit.namespace ?? 'default';
    writeFile(k.ctx, k.ks);
    say(`Now using project "${k.ks.namespace}" from context named "${want}" on server "${server}".`, k.ks.namespace);
    return 0;
  }
  if (!getObj(k.ks, 'Namespace', undefined, want) || !mayRead(k.ks, k.id, want)) throw missing(want);
  switchProject(k.ctx, k.ks, argv, want);
  say(want === current ? `Already on project "${want}" on server "${server}".` : `Now using project "${want}" on server "${server}".`, want);
  return 0;
}

export function projects(k: KCtx, argv: string[]): number {
  const f = parseFlags('projects', argv, { bool: ['q', 'short'], alias: { q: 'short' } });
  const mine = projectsOf(k.ks, k.id);
  const server = out(k.ks);
  if (f.flags.short) {
    k.out(mine.map((p) => `${p.metadata.name}\n`).join(''));
    return 0;
  }
  const current = k.ks.namespace;
  if (!mine.length) {
    k.out("You are not a member of any projects. You can request a project to be created with the 'new-project' command.\n");
    return 0;
  }
  if (mine.length === 1) {
    k.out(`You have one project on this server: "${shown(mine[0], ' - ')}".\n\nUsing project "${mine[0].metadata.name}" on server "${server}".\n`);
    return 0;
  }
  k.out(`You have access to the following projects and can switch between them with 'oc project <projectname>':\n\n${mine.map((p) => `${p.metadata.name === current ? '  * ' : '    '}${shown(p, ' - ')}\n`).join('')}\nUsing project "${current}" on server "${server}".\n`);
  return 0;
}

const DNS_LABEL = /^[a-z0-9]([-a-z0-9]{0,61}[a-z0-9])?$/;

export function newProject(k: KCtx, argv: string[]): number {
  const f = parseFlags('new-project', argv, { bool: ['skip-config-write'], value: ['display-name', 'description'] });
  if (f.args.length !== 1) throw new KubectlError('error: must have exactly one argument');
  const name = f.args[0];
  if (k.id.user === 'system:anonymous' || !allowed(k.ks, k.id, { verb: 'create', resource: 'projectrequests', group: 'project.openshift.io' })) throw new KubectlError(`Error from server (Forbidden): ${refusal(k.ks)}`);
  if (!DNS_LABEL.test(name)) throw new KubectlError(`The ProjectRequest "${name}" is invalid: metadata.name: Invalid value: "${name}": a lowercase RFC 1123 label must consist of lower case alphanumeric characters or '-', and must start and end with an alphanumeric character (e.g. 'my-name',  or '123-abc', regex used for validation is '[a-z0-9]([-a-z0-9]*[a-z0-9])?')`);
  if (/^(openshift|kube|kubernetes)-/.test(name) && !k.id.groups.some((g) => g === 'system:masters' || g === 'system:cluster-admins')) throw new KubectlError(`Error from server (Forbidden): project.project.openshift.io "${name}" is forbidden: cannot request a project starting with "${/^\w+-/.exec(name)![0]}"`);
  if (getObj(k.ks, 'Namespace', undefined, name)) throw new KubectlError(`Error from server (AlreadyExists): project.project.openshift.io "${name}" already exists`);
  requestProject(k.ks, k.now, name, { user: k.id.user, display: f.flags['display-name'] as string | undefined, description: f.flags.description as string | undefined });
  const server = out(k.ks);
  if (f.flags['skip-config-write']) {
    k.out(`Project "${name}" created on server "${server}".\n\nTo switch to this project and start adding applications, use:\n\n    oc project ${name}\n`);
    return 0;
  }
  switchProject(k.ctx, k.ks, argv, name);
  k.out(`Now using project "${name}" on server "${server}".\n\nYou can add applications to this project with the 'new-app' command. For example, try:\n\n    oc new-app rails-postgresql-example\n\nto build a new example application in Ruby. Or use kubectl to deploy a simple Kubernetes application:\n\n    kubectl create deployment hello-node --image=registry.k8s.io/e2e-test-images/agnhost:2.43 -- /agnhost serve-hostname\n\n`);
  return 0;
}

export const CLIENT = `Client Version: ${OCP_VERSION}\nKustomize Version: v5.7.1\n`;

export function version(k: KCtx, tool: string): number {
  const v = completed(k.ks) || OCP_VERSION;
  const server = getObj(k.ks, 'Node', undefined, 'master-0')?.status.nodeInfo.kubeletVersion ?? OCP_K8S;
  if (tool === 'kubectl') k.out(`Client Version: ${OCP_K8S}\nKustomize Version: v5.7.1\nServer Version: ${server}\n`);
  // Only who may read the ClusterVersion is told OpenShift's own version.
  else k.out(`${CLIENT}${allowed(k.ks, k.id, { verb: 'get', resource: 'clusterversions', group: 'config.openshift.io', name: 'version' }) ? `Server Version: ${v}\n` : ''}Kubernetes Version: ${server}\n`);
  return 0;
}
