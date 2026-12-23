/** `oc adm policy`, `oc policy`, `oc adm groups` and `oc adm new-project`. */
import { authorize, KubectlError, parseFlags, resolveResource, type Flags, type KCtx } from '../../kube/cli/common';
import { readManifests } from '../../kube/cli/workloads';
import { getObj, infoOf, listObjs, newMeta, putObj, removeObj, resourceFor } from '../../kube/cluster';
import { table } from '../../kube/printers';
import { allowed, groupOf, impersonate } from '../../kube/rbac';
import type { J, KObj, KubeState } from '../../kube/types';
import { groupsOf } from '../auth';
import { createProject } from '../projects';
import { admitPod, exempt } from '../scc';

const RBAC = 'rbac.authorization.k8s.io';

interface Subject {
  kind: 'User' | 'Group' | 'ServiceAccount';
  name: string;
  namespace?: string;
}

const subjectObj = (s: Subject): J => (s.kind === 'ServiceAccount' ? { kind: s.kind, name: s.name, namespace: s.namespace } : { apiGroup: RBAC, kind: s.kind, name: s.name });
const same = (a: J, s: Subject) => a.kind === s.kind && a.name === s.name && (s.kind !== 'ServiceAccount' || a.namespace === s.namespace);
const quoted = (xs: string[]) => (xs.length === 1 ? `"${xs[0]}"` : `[${xs.map((x) => `"${x}"`).join(' ')}]`);

/** Users as arguments (`system:serviceaccount:ns:name` is a service account) and `-z` short names. */
function usersOf(k: KCtx, f: Flags, names: string[], ns: string): Subject[] {
  const out: Subject[] = names.map((n) => {
    const m = /^system:serviceaccount:([^:]+):([^:]+)$/.exec(n);
    return m ? { kind: 'ServiceAccount', name: m[2], namespace: m[1] } : { kind: 'User', name: n };
  });
  for (const z of f.multi.serviceaccount ?? []) {
    if (z.includes(':')) throw new KubectlError('error: --serviceaccount (-z) should only be used with short-form serviceaccount names (e.g. `default`)');
    out.push({ kind: 'ServiceAccount', name: z, namespace: ns });
  }
  void k;
  return out;
}

function warnMissing(k: KCtx, subjects: Subject[]): void {
  for (const s of subjects) {
    if (s.kind === 'User' && !/^(system|kube):/.test(s.name) && !getObj(k.ks, 'User', undefined, s.name)) k.note(`Warning: User '${s.name}' not found\n`);
    if (s.kind === 'ServiceAccount' && !getObj(k.ks, 'ServiceAccount', s.namespace, s.name)) k.note(`Warning: ServiceAccount '${s.name}' not found\n`);
    if (s.kind === 'Group' && !s.name.startsWith('system:') && !getObj(k.ks, 'Group', undefined, s.name)) k.note(`Warning: Group '${s.name}' not found\n`);
  }
}

const FLAGS = { bool: [], value: ['z', 'serviceaccount', 'role-namespace', 'rolebinding-name', 'dry-run', 'o', 'output'], alias: { z: 'serviceaccount', o: 'output' } };

interface Change {
  role: string;
  roleKind: 'ClusterRole' | 'Role';
  subjects: Subject[];
  /** The binding's namespace; undefined = cluster-wide. */
  ns?: string;
  /** Name of the binding to use, else the role's (with -0, -1 when it is taken). */
  binding?: string;
}

/** Bindings that already grant this role here. */
const bindingsOf = (ks: KubeState, c: Change) => listObjs(ks, c.ns === undefined ? 'ClusterRoleBinding' : 'RoleBinding', c.ns).filter((b) => b.roleRef.name === c.role && b.roleRef.kind === c.roleKind);

function add(k: KCtx, c: Change, dry: string): void {
  const kind = c.ns === undefined ? 'ClusterRoleBinding' : 'RoleBinding';
  authorize(k, 'list', infoOf(kind), c.ns);
  const mine = c.binding ? bindingsOf(k.ks, c).filter((b) => b.metadata.name === c.binding) : bindingsOf(k.ks, c);
  // Everybody is bound already: nothing to write.
  const todo = c.subjects.filter((s) => !mine.some((b) => (b.subjects ?? []).some((x: J) => same(x, s))));
  if (dry) return;
  if (!todo.length) return;
  const target = mine.find((b) => b.metadata.annotations?.['rbac.authorization.kubernetes.io/autoupdate'] !== 'true');
  if (target) {
    authorize(k, 'patch', infoOf(kind), c.ns, target.metadata.name);
    target.subjects = [...(target.subjects ?? []), ...todo.map(subjectObj)];
    return;
  }
  authorize(k, 'create', infoOf(kind), c.ns);
  let name = c.binding ?? c.role;
  for (let i = 0; getObj(k.ks, kind, c.ns, name); i++) name = `${c.binding ?? c.role}-${i}`;
  putObj(k.ks, { apiVersion: `${RBAC}/v1`, kind, metadata: newMeta(k.ks, k.now, name, c.ns), roleRef: { apiGroup: RBAC, kind: c.roleKind, name: c.role }, subjects: c.subjects.map(subjectObj) } as KObj);
}

function remove(k: KCtx, c: Change, dry: string): void {
  const kind = c.ns === undefined ? 'ClusterRoleBinding' : 'RoleBinding';
  authorize(k, 'list', infoOf(kind), c.ns);
  const all = bindingsOf(k.ks, c).filter((b) => !c.binding || b.metadata.name === c.binding);
  if (!all.length) throw new KubectlError(`error: unable to locate any ${kind} for ${c.roleKind} "${c.role}"`);
  const gone = c.subjects.filter((s) => !all.some((b) => (b.subjects ?? []).some((x: J) => same(x, s))));
  if (gone.length === c.subjects.length) throw new KubectlError(`error: unable to find target [${gone.map((s) => s.name).join(' ')}]`);
  if (dry) return;
  for (const b of all) {
    const left = (b.subjects ?? []).filter((x: J) => !c.subjects.some((s) => same(x, s)));
    if (left.length === (b.subjects ?? []).length) continue;
    authorize(k, left.length ? 'patch' : 'delete', infoOf(kind), c.ns, b.metadata.name);
    if (b.metadata.annotations?.['rbac.authorization.kubernetes.io/autoupdate'] === 'true') k.note(`Warning: Your changes may get lost whenever a master is restarted, unless you prevent reconciliation of this rolebinding using the following command: oc annotate ${kind.toLowerCase()}.rbac ${b.metadata.name} 'rbac.authorization.kubernetes.io/autoupdate=false' --overwrite\n`);
    if (left.length) b.subjects = left;
    else removeObj(k.ks, b);
  }
}

const dryText = (f: Flags) => (f.flags['dry-run'] === undefined || f.flags['dry-run'] === 'none' ? '' : f.flags['dry-run'] === 'server' ? ' (server dry run)' : ' (dry run)');

/** add-role-to-user, remove-cluster-role-from-group, … */
function roleCommand(k: KCtx, sub: string, argv: string[]): number {
  const m = /^(add|remove)-(cluster-)?role-(?:to|from)-(user|group)$/.exec(sub)!;
  const [, verb, cluster, who] = m;
  const f = parseFlags(`adm policy ${sub}`, argv, FLAGS);
  const ns = (f.flags.namespace as string | undefined) ?? k.ks.namespace;
  const [role, ...names] = f.args;
  if (who === 'group' && f.args.length < 2) throw new KubectlError(`error: you must specify at least two arguments: <role> <group> [group]...\nSee 'oc adm policy ${sub} -h' for help and examples`);
  if (!role) throw new KubectlError(`error: you must specify a role\nSee 'oc adm policy ${sub} -h' for help and examples`);
  const subjects: Subject[] = who === 'group' ? names.map((name) => ({ kind: 'Group', name })) : usersOf(k, f, names, ns);
  if (!subjects.length) throw new KubectlError(`error: you must specify at least one user or service account\nSee 'oc adm policy ${sub} -h' for help and examples`);
  const roleKind = f.flags['role-namespace'] ? 'Role' : 'ClusterRole';
  const change: Change = { role, roleKind, subjects, ns: cluster ? undefined : ns, binding: f.flags['rolebinding-name'] as string | undefined };
  const dry = dryText(f);
  if (verb === 'add') {
    if (!getObj(k.ks, roleKind, roleKind === 'Role' ? (f.flags['role-namespace'] as string) : undefined, role)) k.note(`Warning: role '${role}' not found\n`);
    warnMissing(k, subjects);
    add(k, change, dry);
  } else remove(k, change, dry);
  k.out(`${roleKind.toLowerCase()}.${RBAC}/${role} ${verb === 'add' ? 'added' : 'removed'}: ${quoted(subjects.map((s) => s.name))}${dry}\n`);
  return 0;
}

/** add-scc-to-user / -group and the removals: a cluster role that may `use` the SCC, bound to the subjects. */
function sccCommand(k: KCtx, sub: string, argv: string[]): number {
  const [, verb, who] = /^(add|remove)-scc-(?:to|from)-(user|group)$/.exec(sub)!;
  const f = parseFlags(`adm policy ${sub}`, argv, FLAGS);
  const ns = (f.flags.namespace as string | undefined) ?? k.ks.namespace;
  const [scc, ...names] = f.args;
  if (!scc) throw new KubectlError(`error: you must specify a scc\nSee 'oc adm policy ${sub} -h' for help and examples`);
  const subjects: Subject[] = who === 'group' ? names.map((name) => ({ kind: 'Group', name })) : usersOf(k, f, names, ns);
  if (!subjects.length) throw new KubectlError(`error: you must specify at least one ${who === 'group' ? 'group' : 'user or service account'}\nSee 'oc adm policy ${sub} -h' for help and examples`);
  const role = `system:openshift:scc:${scc}`;
  // As in oc: only an explicit -n makes a RoleBinding; without it, even `-z` gets a ClusterRoleBinding.
  const local = f.flags.namespace !== undefined;
  const dry = dryText(f);
  if (verb === 'add') {
    if (!getObj(k.ks, 'ClusterRole', undefined, role)) {
      authorize(k, 'create', infoOf('ClusterRole'), undefined);
      if (!dry) putObj(k.ks, { apiVersion: `${RBAC}/v1`, kind: 'ClusterRole', metadata: newMeta(k.ks, k.now, role, undefined), rules: [{ apiGroups: ['security.openshift.io'], resourceNames: [scc], resources: ['securitycontextconstraints'], verbs: ['use'] }] } as unknown as KObj);
    }
    // Giving a right away needs the right to give it: a project's admin can't hand out an SCC.
    if (!allowed(k.ks, k.id, { verb: 'use', resource: 'securitycontextconstraints', group: 'security.openshift.io', namespace: local ? ns : undefined, name: scc })) {
      const kind = local ? 'rolebindings' : 'clusterrolebindings';
      throw new KubectlError(`Error from server (Forbidden): ${kind}.${RBAC} "${role}" is forbidden: user "${k.id.user}" (groups=[${k.id.groups.map((g) => `"${g}"`).join(' ')}]) is attempting to grant RBAC permissions not currently held:\n{APIGroups:["security.openshift.io"], Resources:["securitycontextconstraints"], ResourceNames:["${scc}"], Verbs:["use"]}`);
    }
    warnMissing(k, subjects.filter((s) => s.kind === 'ServiceAccount'));
    add(k, { role, roleKind: 'ClusterRole', subjects, ns: local ? ns : undefined, binding: role }, dry);
  } else remove(k, { role, roleKind: 'ClusterRole', subjects, ns: local ? ns : undefined }, dry);
  k.out(`clusterrole.${RBAC}/${role} ${verb === 'add' ? 'added' : 'removed'}: ${quoted(subjects.map((s) => s.name))}${dry}\n`);
  return 0;
}

function whoCan(k: KCtx, argv: string[]): number {
  const f = parseFlags('adm policy who-can', argv, {});
  const [verb, what, name] = f.args;
  if (!verb || !what) throw new KubectlError("error: you must specify two or three arguments: verb, resource, and optional resourceName");
  const [word, subres] = what.split('/');
  const info = resourceFor(word);
  if (!info) k.note(`Warning: the server doesn't have a resource type '${word}'\n`);
  const all = !!f.flags['all-namespaces'] || (info && !info.namespaced);
  const ns = all ? undefined : (f.flags.namespace as string | undefined) ?? k.ks.namespace;
  const resource = (info?.plural ?? word) + (subres ? `/${subres}` : '');
  const group = info ? groupOf(info) : '';
  if (k.id.user === 'system:anonymous' || !allowed(k.ks, k.id, { verb: 'create', resource: 'resourceaccessreviews', group: 'authorization.openshift.io', namespace: ns })) {
    if (!allowed(k.ks, k.id, { verb: 'create', resource: 'rolebindings', group: RBAC, namespace: ns })) throw new KubectlError(`Error from server (Forbidden): ${ns ? 'local' : ''}resourceaccessreviews.authorization.openshift.io is forbidden: User "${k.id.user}" cannot create resource "${ns ? 'local' : ''}resourceaccessreviews" in API group "authorization.openshift.io" ${ns ? `in the namespace "${ns}"` : 'at the cluster scope'}`);
  }
  const users = new Set<string>();
  const groups = new Set<string>(['system:masters']);
  const bindings = [...listObjs(k.ks, 'ClusterRoleBinding'), ...(ns ? listObjs(k.ks, 'RoleBinding', ns) : [])];
  for (const b of bindings) {
    for (const s of (b.subjects ?? []) as J[]) {
      const id = s.kind === 'Group' ? { user: '', groups: [s.name] } : { user: s.kind === 'ServiceAccount' ? `system:serviceaccount:${s.namespace ?? b.metadata.namespace}:${s.name}` : s.name, groups: [] };
      if (!allowed(k.ks, id, { verb, resource, group, namespace: ns, name })) continue;
      if (s.kind === 'Group') groups.add(s.name);
      else users.add(id.user);
    }
  }
  const lines = (label: string, xs: Set<string>) => `${label}${[...xs].sort().join('\n        ')}\n`;
  k.out(`resourceaccessreviewresponse.authorization.openshift.io/<unknown> \n\nNamespace: ${ns ?? '<all>'}\nVerb:      ${verb}\nResource:  ${resource}${group ? `.${group}` : ''}\n\n${users.size ? lines('Users:  ', users) : 'Users:  none\n'}${groups.size ? lines('Groups: ', groups) : 'Groups: none\n'}\n`);
  return 0;
}

/** scc-subject-review: which SCC admits this pod (or pod template) for a user or service account. */
function sccReview(k: KCtx, argv: string[]): number {
  const f = parseFlags('adm policy scc-subject-review', argv, { value: ['f', 'filename', 'u', 'user', 'g', 'groups', 'z', 'serviceaccount', 'o', 'output'], bool: ['no-headers', 'R', 'recursive'], alias: { f: 'filename', u: 'user', g: 'groups', z: 'serviceaccount', o: 'output', R: 'recursive' } });
  if (f.flags.user && f.flags.serviceaccount) throw new KubectlError('error: --user and --serviceaccount are mutually exclusive');
  const ns = (f.flags.namespace as string | undefined) ?? k.ks.namespace;
  let objs: J[];
  if (f.multi.filename?.length) objs = readManifests(k, f.multi.filename, !!f.flags.recursive).map((d) => (d as unknown as { doc: J }).doc ?? d);
  else {
    const [type, name] = f.args[0]?.includes('/') ? f.args[0].split('/') : f.args;
    if (!type || !name) throw new KubectlError("error: one or more resources must be specified as <resource> <name> or <resource>/<name>");
    const res = resolveResource(type);
    authorize(k, 'get', res, ns, name);
    const o = getObj(k.ks, res.kind, ns, name);
    if (!o) throw new KubectlError(`Error from server (NotFound): ${res.plural}${groupOf(res) ? `.${groupOf(res)}` : ''} "${name}" not found`);
    objs = [o];
  }
  const rows: string[][] = [];
  for (const o of objs) {
    const spec = o.kind === 'Pod' ? o.spec : o.kind === 'CronJob' ? o.spec?.jobTemplate?.spec?.template?.spec : o.spec?.template?.spec;
    if (!spec) {
      k.err(`error: ${o.kind}.${String(o.apiVersion).split('/')[0]} "${o.metadata?.name}" doesn't contain a pod template\n`);
      continue;
    }
    const sa = f.flags.serviceaccount as string | undefined;
    const user = f.flags.user as string | undefined;
    const clean: J = JSON.parse(JSON.stringify(spec));
    // The question is about the pod as written, not as an SCC already changed it.
    if (o.kind === 'Pod' && o.metadata?.annotations?.['openshift.io/scc']) {
      delete clean.securityContext;
      for (const c of clean.containers ?? []) delete c.securityContext;
    }
    const pod = { metadata: { name: o.metadata?.name, namespace: ns, annotations: {} }, spec: { ...clean, ...(sa ? { serviceAccountName: sa.split(':').pop() } : {}) } };
    const groups = ((f.multi.groups ?? []) as string[]).flatMap((g) => g.split(','));
    const id = user ? impersonate(user, [...groups, ...groupsOf(k.ks, user)]) : sa ? undefined : k.id;
    const v = exempt(ns) ? undefined : admitPod(k.ks, pod, id);
    rows.push([`${o.kind}/${o.metadata?.name}`, v && 'scc' in v ? v.scc : '<none>']);
  }
  const head = [['RESOURCE', 'ALLOWED BY']];
  k.out(table(f.flags['no-headers'] ? rows : [...head, ...rows]));
  return 0;
}

export function policy(k: KCtx, argv: string[]): number {
  const [sub, ...rest] = argv;
  if (!sub || sub === '--help' || sub === '-h') {
    k.out('Manage cluster policy: roles, bindings and security context constraints.\n\nUsage:\n  oc adm policy [command]\n\nDiscover:\n  who-can                         List who can perform the specified action on a resource\n  scc-subject-review              Check whether a user or a service account can create a pod\n\nManage project membership:\n  add-role-to-user, add-role-to-group, remove-role-from-user, remove-role-from-group\n\nAssign roles for the cluster:\n  add-cluster-role-to-user, add-cluster-role-to-group, remove-cluster-role-from-user, remove-cluster-role-from-group\n\nManage policy on pods and containers:\n  add-scc-to-user, add-scc-to-group, remove-scc-from-user, remove-scc-from-group\n');
    return 0;
  }
  if (/^(add|remove)-(cluster-)?role-(to|from)-(user|group)$/.test(sub)) return roleCommand(k, sub, rest);
  if (/^(add|remove)-scc-(to|from)-(user|group)$/.test(sub)) return sccCommand(k, sub, rest);
  if (sub === 'who-can') return whoCan(k, rest);
  if (sub === 'scc-subject-review') return sccReview(k, rest);
  if (['scc-review', 'remove-user', 'remove-group', 'can-i'].includes(sub)) throw new KubectlError(`opsipelago: 'oc adm policy ${sub}' is real, but not simulated (try scc-subject-review, remove-role-from-user, or oc auth can-i)`);
  throw new KubectlError(`error: unknown command "${sub}"\nSee 'oc adm policy -h' for help and examples`);
}

export function groups(k: KCtx, argv: string[]): number {
  const [sub, ...rest] = argv;
  const f = parseFlags(`adm groups ${sub}`, rest, { value: ['o', 'output', 'dry-run'], alias: { o: 'output' } });
  const [name, ...users] = f.args;
  const info = infoOf('Group');
  if (sub === 'new') {
    if (!name) throw new KubectlError(`error: You must specify at least one argument: GROUP [USER ...]\nSee 'oc adm groups new -h' for help and examples`);
    authorize(k, 'create', info, undefined);
    if (getObj(k.ks, 'Group', undefined, name)) throw new KubectlError(`Error from server (AlreadyExists): groups.user.openshift.io "${name}" already exists`);
    putObj(k.ks, { apiVersion: 'user.openshift.io/v1', kind: 'Group', metadata: newMeta(k.ks, k.now, name, undefined), users: [...new Set(users)] } as KObj);
    k.out(`group.user.openshift.io/${name} created\n`);
    return 0;
  }
  if (sub === 'add-users' || sub === 'remove-users') {
    if (!users.length) throw new KubectlError(`error: you must specify at least two arguments: GROUP USER [USER ...]\nSee 'oc adm groups ${sub} -h' for help and examples`);
    authorize(k, 'update', info, undefined, name);
    const g = getObj(k.ks, 'Group', undefined, name);
    if (!g) throw new KubectlError(`Error from server (NotFound): groups.user.openshift.io "${name}" not found`);
    const now = (g.users ?? []) as unknown as string[];
    (g as J).users = sub === 'add-users' ? [...new Set([...now, ...users])] : now.filter((u) => !users.includes(u));
    k.out(`group.user.openshift.io/${name} ${sub === 'add-users' ? 'added' : 'removed'}: ${quoted(users)}\n`);
    return 0;
  }
  if (sub === 'sync' || sub === 'prune') throw new KubectlError(`opsipelago: 'oc adm groups ${sub}' (LDAP) is real, but not simulated`);
  throw new KubectlError(`error: unknown command "${sub ?? ''}" for "oc adm groups" (new, add-users, remove-users)`);
}

export function admNewProject(k: KCtx, argv: string[]): number {
  const f = parseFlags('adm new-project', argv, { value: ['display-name', 'description', 'admin', 'admin-role', 'node-selector'] });
  if (f.args.length !== 1) throw new KubectlError(`error: you must specify one argument: project name\nSee 'oc adm new-project -h' for help and examples`);
  const name = f.args[0];
  authorize(k, 'create', infoOf('Namespace'), undefined);
  if (getObj(k.ks, 'Namespace', undefined, name)) throw new KubectlError(`error: project ${name} already exists`);
  createProject(k.ks, k.now, name, { display: f.flags['display-name'] as string, description: f.flags.description as string, admin: f.flags.admin as string, nodeSelector: f.flags['node-selector'] as string });
  k.out(`Created project ${name}\n`);
  return 0;
}
