/** OpenShift's resource kinds: projects, routes, security context constraints, users, identities, groups and cluster configuration. */
import { getObj, parseIso } from '../kube/cluster';
import { registerKind, type KindExt } from '../kube/extensions';
import type { J, KObj, KubeState } from '../kube/types';
import { listObjs } from '../kube/cluster';
import { backendsOf } from './router';
import { DESCRIPTION, DISPLAY, NODE_SELECTOR } from './projects';
import { tabbed } from './tabwriter';

const kind = (k: string, plural: string, group: string, namespaced: boolean, short: string[] = [], singular = k.toLowerCase()) => ({ kind: k, plural, singular, short, apiVersion: `${group}/v1`, namespaced, crd: `${plural}.${group}` });

const INFOS = [
  kind('Project', 'projects', 'project.openshift.io', false),
  kind('Route', 'routes', 'route.openshift.io', true),
  kind('SecurityContextConstraints', 'securitycontextconstraints', 'security.openshift.io', false, ['scc']),
  kind('User', 'users', 'user.openshift.io', false),
  kind('Identity', 'identities', 'user.openshift.io', false),
  kind('Group', 'groups', 'user.openshift.io', false),
  kind('ImageStream', 'imagestreams', 'image.openshift.io', true, ['is']),
  kind('OAuth', 'oauths', 'config.openshift.io', false),
  kind('ClusterVersion', 'clusterversions', 'config.openshift.io', false),
  kind('ClusterOperator', 'clusteroperators', 'config.openshift.io', false, ['co']),
];

export const CRDS = INFOS.map((i) => i.crd);

// ------------------------------------------------------------------ text helpers

/** "3 minutes", "About an hour", "2 days" (docker's units.HumanDuration, as `oc describe` words ages). */
export function humanAge(ms: number): string {
  const s = Math.floor(ms / 1000);
  if (s < 1) return 'Less than a second';
  if (s === 1) return '1 second';
  if (s < 60) return `${s} seconds`;
  const m = Math.floor(s / 60);
  if (m === 1) return 'About a minute';
  if (m < 60) return `${m} minutes`;
  const h = Math.round(ms / 3_600_000);
  if (h === 1) return 'About an hour';
  if (h < 48) return `${h} hours`;
  if (h < 24 * 7 * 2) return `${Math.floor(h / 24)} days`;
  if (h < 24 * 30 * 2) return `${Math.floor(h / 24 / 7)} weeks`;
  return `${Math.floor(h / 24 / 30)} months`;
}

const line = (label: string, v: string) => `${label}:\t${v.split('\n').join('\n\t')}\n`;

function mapLines(label: string, m: Record<string, string> | undefined): string {
  const keys = Object.keys(m ?? {}).sort();
  if (!keys.length) return line(label, '<none>');
  return keys.map((k, i) => (i ? `\t${k}=${m![k]}\n` : `${label}:\t${k}=${m![k]}\n`)).join('');
}

function meta(o: KObj, now: number): string {
  const m = o.metadata;
  const ann = { ...(m.annotations ?? {}) };
  const description = ann.description;
  delete ann.description;
  const at = `${humanAge(now - parseIso(m.creationTimestamp))} ago`;
  return line('Name', m.name) + (m.namespace ? line('Namespace', m.namespace) : '') + line('Created', at[0].toLowerCase() + at.slice(1)) + mapLines('Labels', m.labels) + (description ? line('Description', description) : '') + mapLines('Annotations', ann);
}

const none = (s: string | undefined | null) => s || '<none>';
const list = (xs: string[] | undefined | null) => none((xs ?? []).join(','));

// ------------------------------------------------------------------ routes

const ACCEPTED_TERMINATIONS = ['edge', 'passthrough', 'reencrypt'];

function routeHost(r: KObj): string {
  const c = r.status?.ingress?.[0]?.conditions?.[0];
  return c?.status === 'False' ? c.reason : r.spec.host ?? '';
}

function routeServices(r: KObj): string {
  const all = backendsOf(r);
  const total = all.reduce((n, b) => n + (b.weight ?? 0), 0);
  if (all.length === 1) return all[0].weight === 0 ? `${all[0].name}(0%)` : all[0].name;
  return all.map((b) => `${b.name}(${total ? Math.floor(((b.weight ?? 0) * 100) / total) : 0}%)`).join(',');
}

const routeColumns: KindExt['columns'] = (objs) => ({
  head: ['NAME', 'HOST/PORT', 'PATH', 'SERVICES', 'PORT', 'TERMINATION', 'WILDCARD'],
  rows: objs.map((r) => {
    const tls = r.spec.tls;
    return { obj: r, cells: [r.metadata.name, routeHost(r), r.spec.path ?? '', routeServices(r), String(r.spec.port?.targetPort ?? '<all>'), tls ? tls.termination + (tls.insecureEdgeTerminationPolicy ? `/${tls.insecureEdgeTerminationPolicy}` : '') : '', r.spec.wildcardPolicy ?? 'None'] };
  }),
});

function validateRoute(o: J, ks: KubeState): string[] {
  const s = o.spec ?? {};
  const errs: string[] = [];
  s.to = { kind: 'Service', weight: 100, ...(s.to ?? {}) };
  for (const b of (s.alternateBackends ?? []) as J[]) {
    b.kind ??= 'Service';
    b.weight ??= 100;
  }
  s.wildcardPolicy ??= 'None';
  o.spec = s;
  // A route that is applied again keeps the host it was given.
  const old = getObj(ks, 'Route', o.metadata?.namespace, o.metadata?.name);
  if (!s.host && old) s.host = old.spec.host;
  if (s.host && !/^(?=.{1,253}$)[a-z0-9]([-a-z0-9]*[a-z0-9])?(\.[a-z0-9]([-a-z0-9]*[a-z0-9])?)*$/.test(s.host)) errs.push(`spec.host: Invalid value: "${s.host}": host must conform to DNS 952 subdomain conventions`);
  if (s.path && !String(s.path).startsWith('/')) errs.push(`spec.path: Invalid value: "${s.path}": path must begin with /`);
  if (!s.to.name) errs.push('spec.to.name: Required value');
  for (const b of backendsOf(o as KObj)) if (b.weight < 0 || b.weight > 256) errs.push(`spec.${b === s.to ? 'to' : 'alternateBackends'}.weight: Invalid value: ${b.weight}: weight must be an integer between 0 and 256`);
  if ((s.alternateBackends ?? []).length > 3) errs.push('spec.alternateBackends: Required value: cannot specify more than 3 alternate backends');
  const t = s.tls;
  if (t) {
    if (!ACCEPTED_TERMINATIONS.includes(t.termination)) errs.push(`spec.tls.termination: Invalid value: "${t.termination ?? ''}": invalid value for termination, acceptable values are edge, passthrough, reencrypt, or empty (no tls specified)`);
    if (t.termination === 'passthrough') {
      for (const f of ['certificate', 'key', 'caCertificate', 'destinationCACertificate']) if (t[f]) errs.push(`spec.tls.${f}: Invalid value: "redacted ${f === 'key' ? 'key' : 'certificate'} data": passthrough termination does not support certificates`);
      if (s.path) errs.push('spec.path: Invalid value: "' + s.path + '": passthrough termination does not support paths');
      if (t.insecureEdgeTerminationPolicy === 'Allow') errs.push('spec.tls.insecureEdgeTerminationPolicy: Invalid value: "Allow": invalid value for InsecureEdgeTerminationPolicy option Allow, acceptable values are None, Redirect, or empty');
    }
    if (t.termination === 'edge' && t.destinationCACertificate) errs.push('spec.tls.destinationCACertificate: Invalid value: "redacted certificate data": edge termination does not support destination certificates');
    if (t.insecureEdgeTerminationPolicy && !['None', 'Allow', 'Redirect'].includes(t.insecureEdgeTerminationPolicy)) errs.push(`spec.tls.insecureEdgeTerminationPolicy: Invalid value: "${t.insecureEdgeTerminationPolicy}": invalid value for InsecureEdgeTerminationPolicy option ${t.insecureEdgeTerminationPolicy}, acceptable values are None, Allow, Redirect, or empty`);
  }
  return errs;
}

function describeRoute(r: KObj, ks: KubeState, now: number): string {
  const s = r.spec;
  let out = meta(r, now);
  out += line('Requested Host', none(s.host));
  for (const i of (r.status?.ingress ?? []) as J[]) {
    const c = i.conditions?.[0] ?? {};
    const ago = humanAge(now - parseIso(c.lastTransitionTime)).toLowerCase();
    const host = i.routerCanonicalHostname ? ` (host ${i.routerCanonicalHostname})` : '';
    if (c.status === 'True') out += `\t   exposed on router ${i.routerName}${host} ${ago} ago\n`;
    else out += `\trejected by router ${i.routerName}: ${host}${c.reason} (${ago} ago)\n${c.message ? `\t  ${c.message}\n` : ''}`;
  }
  out += line('Path', none(s.path)) + line('TLS Termination', none(s.tls?.termination)) + line('Insecure Policy', none(s.tls?.insecureEdgeTerminationPolicy)) + line('Endpoint Port', s.port ? String(s.port.targetPort) : '<all endpoint ports>');
  const all = backendsOf(r);
  const total = all.reduce((n, b) => n + (b.weight ?? 0), 0);
  for (const b of all) {
    out += '\n' + line('Service', b.name) + (b.weight > 0 ? line('Weight', `${b.weight} (${Math.floor((b.weight * 100) / total)}%)`) : line('Weight', '0'));
    const ep = getObj(ks, 'Endpoints', r.metadata.namespace, b.name);
    if (!ep) out += line('Endpoints', `<error: endpoints "${b.name}" not found>`);
    else {
      const want = s.port?.targetPort;
      const eps = ((ep.subsets ?? []) as J[]).flatMap((x) => (x.ports ?? []).filter((p: J) => want === undefined || String(want) === p.name || Number(want) === p.port).flatMap((p: J) => (x.addresses ?? []).map((a: J) => `${a.ip}:${p.port}`)));
      out += line('Endpoints', ep.subsets?.length ? eps.slice(0, 3).join(', ') + (eps.length > 3 ? ` + ${eps.length - 3} more...` : '') : '<none>');
    }
  }
  return tabbed(out);
}

// ------------------------------------------------------------------ SCC

const NO_VALUE = '<no value>';
const jsonList = (xs: string[] | null | undefined) => (xs ? JSON.stringify(xs) : NO_VALUE);

const sccColumns: KindExt['columns'] = (objs) => ({
  head: ['NAME', 'PRIV', 'CAPS', 'SELINUX', 'RUNASUSER', 'FSGROUP', 'SUPGROUP', 'PRIORITY', 'READONLYROOTFS', 'VOLUMES'],
  rows: objs.map((o) => {
    const s = o as unknown as J;
    return { obj: o, cells: [o.metadata.name, String(!!s.allowPrivilegedContainer), jsonList(s.allowedCapabilities), s.seLinuxContext?.type ?? NO_VALUE, s.runAsUser?.type ?? NO_VALUE, s.fsGroup?.type ?? NO_VALUE, s.supplementalGroups?.type ?? NO_VALUE, s.priority ? String(s.priority) : NO_VALUE, String(!!s.readOnlyRootFilesystem), jsonList(s.volumes)] };
  }),
});

function validateScc(s: J): string[] {
  const errs: string[] = [];
  const uid = s.runAsUser?.type;
  if (!['MustRunAs', 'MustRunAsNonRoot', 'MustRunAsRange', 'RunAsAny'].includes(uid)) errs.push(`runAsUser.type: Invalid value: "${uid ?? ''}": invalid strategy type.  Valid values are MustRunAs, MustRunAsNonRoot, MustRunAsRange, RunAsAny`);
  if (uid === 'MustRunAs' && s.runAsUser.uid === undefined) errs.push('runAsUser.uid: Required value');
  if (!['MustRunAs', 'RunAsAny'].includes(s.seLinuxContext?.type)) errs.push(`seLinuxContext.type: Invalid value: "${s.seLinuxContext?.type ?? ''}": invalid strategy type.  Valid values are MustRunAs, RunAsAny`);
  for (const f of ['fsGroup', 'supplementalGroups']) if (!['MustRunAs', 'RunAsAny'].includes(s[f]?.type)) errs.push(`${f}.type: Unsupported value: "${s[f]?.type ?? ''}": supported values: "MustRunAs", "RunAsAny"`);
  if (s.priority !== undefined && s.priority !== null && s.priority < 0) errs.push(`priority: Invalid value: ${s.priority}: priority cannot be negative`);
  return errs;
}

function describeScc(o: KObj): string {
  const s = o as unknown as J;
  const ranges = (g: J | undefined) => none((g?.ranges ?? []).map((r: J) => `${r.min}-${r.max}`).join(','));
  const se = s.seLinuxContext?.seLinuxOptions ?? {};
  const uid = s.runAsUser ?? {};
  const num = (v: unknown) => (v === undefined || v === null ? '<none>' : String(v));
  return tabbed(
    `Name:\t${o.metadata.name}\nPriority:\t${num(s.priority)}\nAccess:\t\n  Users:\t${list(s.users)}\n  Groups:\t${list(s.groups)}\nSettings:\t\n` +
      `  Allow Privileged:\t${!!s.allowPrivilegedContainer}\n  Allow Privilege Escalation:\t${num(s.allowPrivilegeEscalation)}\n  Default Add Capabilities:\t${list(s.defaultAddCapabilities)}\n  Required Drop Capabilities:\t${list(s.requiredDropCapabilities)}\n  Allowed Capabilities:\t${list(s.allowedCapabilities)}\n  Allowed Seccomp Profiles:\t${list(s.seccompProfiles)}\n  Allowed Volume Types:\t${list(s.volumes)}\n  Allowed Flexvolumes:\t<all>\n  Allowed Unsafe Sysctls:\t${list(s.allowedUnsafeSysctls)}\n  Forbidden Sysctls:\t${list(s.forbiddenSysctls)}\n` +
      `  Allow Host Network:\t${!!s.allowHostNetwork}\n  Allow Host Ports:\t${!!s.allowHostPorts}\n  Allow Host PID:\t${!!s.allowHostPID}\n  Allow Host IPC:\t${!!s.allowHostIPC}\n  Read Only Root Filesystem:\t${!!s.readOnlyRootFilesystem}\n` +
      `  Run As User Strategy: ${uid.type}\t\n    UID:\t${num(uid.uid)}\n    UID Range Min:\t${num(uid.uidRangeMin)}\n    UID Range Max:\t${num(uid.uidRangeMax)}\n` +
      `  SELinux Context Strategy: ${s.seLinuxContext?.type}\t\n    User:\t${none(se.user)}\n    Role:\t${none(se.role)}\n    Type:\t${none(se.type)}\n    Level:\t${none(se.level)}\n` +
      `  FSGroup Strategy: ${s.fsGroup?.type}\t\n    Ranges:\t${ranges(s.fsGroup)}\n  Supplemental Groups Strategy: ${s.supplementalGroups?.type}\t\n    Ranges:\t${ranges(s.supplementalGroups)}\n`,
  );
}

// ------------------------------------------------------------------ users, projects, configuration

function describeProject(p: KObj, ks: KubeState, now: number): string {
  const a = p.metadata.annotations ?? {};
  let out = meta(p, now) + line('Display Name', none(a[DISPLAY])) + line('Description', none(a[DESCRIPTION])) + line('Status', p.status?.phase ?? 'Active') + line('Node Selector', none(a[NODE_SELECTOR]));
  const quotas = listObjs(ks, 'ResourceQuota', p.metadata.name);
  if (!quotas.length) out += line('Quota', '<none>');
  else {
    out += 'Quota:\n';
    for (const q of quotas) {
      const hard: J = q.status?.hard ?? q.spec?.hard ?? {};
      out += `\tName:\t${q.metadata.name}\n\tResource\tUsed\tHard\n\t--------\t----\t----\n` + Object.keys(hard).sort().map((k) => `\t${k}\t${q.status?.used?.[k] ?? '0'}\t${hard[k]}\n`).join('');
    }
  }
  const limits = listObjs(ks, 'LimitRange', p.metadata.name);
  if (!limits.length) out += line('Resource limits', '<none>');
  else {
    out += 'Resource limits:\n';
    for (const l of limits) {
      out += `\tName:\t${l.metadata.name}\n\tType\tResource\tMin\tMax\tDefault Request\tDefault Limit\tMax Limit/Request Ratio\n\t----\t--------\t---\t---\t---------------\t-------------\t-----------------------\n`;
      for (const i of (l.spec.limits ?? []) as J[]) {
        const keys = [...new Set(['max', 'min', 'default', 'defaultRequest', 'maxLimitRequestRatio'].flatMap((f) => Object.keys(i[f] ?? {})))];
        for (const k of keys) out += `\t${i.type}\t${k}\t${i.min?.[k] ?? '-'}\t${i.max?.[k] ?? '-'}\t${i.defaultRequest?.[k] ?? '-'}\t${i.default?.[k] ?? '-'}\t${i.maxLimitRequestRatio?.[k] ?? '-'}\n`;
      }
    }
  }
  return tabbed(out);
}

const listed = (label: string, xs: string[]) => (xs.length ? `${label}:\t${xs[0]}\n${xs.slice(1).map((x) => `           \t${x}\n`).join('')}` : `${label}:\t<none>\n`);

function describeUser(u: KObj, ks: KubeState, now: number): string {
  const ids = ((u.identities ?? []) as unknown as string[]).map((i) => {
    const o = getObj(ks, 'Identity', undefined, i);
    if (!o) return `${i} (Error: Identity does not exist)`;
    if (o.user?.name !== u.metadata.name) return `${i} (Error: Identity maps to user name '${o.user?.name ?? ''}')`;
    return o.user?.uid !== u.metadata.uid ? `${i} (Error: Identity maps to user UID '${o.user?.uid ?? ''}')` : i;
  });
  return tabbed(meta(u, now) + (u.fullName ? line('Full Name', String(u.fullName)) : '') + listed('Identities', ids));
}

const status = (o: KObj, type: string): J => (o.status?.conditions ?? []).find((c: J) => c.type === type) ?? {};
const short = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  if (m < 1) return `${Math.max(0, Math.floor(ms / 1000))}s`;
  if (m < 180) return `${m}m`;
  return m < 48 * 60 ? `${Math.floor(m / 60)}h` : `${Math.floor(m / 1440)}d`;
};

let clock = 0;
/** The time `SINCE` columns count from (set by the controllers and before each command). */
export const setKindsClock = (now: number) => {
  clock = now;
};

let registered = false;

export function registerOpenShiftKinds(): void {
  if (registered) return;
  registered = true;
  const info = (k: string) => INFOS.find((i) => i.kind === k)!;
  registerKind({
    info: info('Project'),
    columns: (objs) => ({ head: ['NAME', 'DISPLAY NAME', 'STATUS'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.metadata.annotations?.[DISPLAY] ?? '', o.status?.phase ?? 'Active'] })) }),
    describe: describeProject,
  });
  registerKind({ info: info('Route'), columns: routeColumns, validate: validateRoute, describe: describeRoute });
  registerKind({ info: info('SecurityContextConstraints'), columns: sccColumns, validate: validateScc, describe: describeScc });
  registerKind({ info: info('User'), columns: (objs) => ({ head: ['NAME', 'UID', 'FULL NAME', 'IDENTITIES'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.metadata.uid, String(o.fullName ?? ''), ((o.identities ?? []) as unknown as string[]).join(',')] })) }), describe: describeUser });
  registerKind({ info: info('Identity'), columns: (objs) => ({ head: ['NAME', 'IDP NAME', 'IDP USER NAME', 'USER NAME', 'USER UID'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, String(o.providerName ?? ''), String(o.providerUserName ?? ''), o.user?.name ?? '', o.user?.uid ?? ''] })) }) });
  registerKind({
    info: info('Group'),
    columns: (objs) => ({ head: ['NAME', 'USERS'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, ((o.users ?? []) as unknown as string[]).join(', ')] })) }),
    describe: (g, _ks, now) => tabbed(meta(g, now) + listed('Users', (g.users ?? []) as unknown as string[])),
  });
  registerKind({
    info: info('ImageStream'),
    columns: (objs) => ({ head: ['NAME', 'IMAGE REPOSITORY', 'TAGS', 'UPDATED'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.status?.dockerImageRepository ?? '', (o.spec?.tags ?? []).map((t: J) => t.name).join(','), `${humanAge(clock - parseIso(o.metadata.creationTimestamp))} ago`] })) }),
  });
  registerKind({ info: info('OAuth'), columns: (objs, age) => ({ head: ['NAME', 'AGE'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, age(o)] })) }), validate: validateOAuth });
  registerKind({
    info: info('ClusterVersion'),
    columns: (objs) => ({ head: ['NAME', 'VERSION', 'AVAILABLE', 'PROGRESSING', 'SINCE', 'STATUS'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, o.status?.history?.[0]?.version ?? '', status(o, 'Available').status, status(o, 'Progressing').status, short(clock - parseIso(status(o, 'Progressing').lastTransitionTime)), status(o, 'Progressing').message ?? ''] })) }),
  });
  registerKind({
    info: info('ClusterOperator'),
    columns: (objs) => ({
      head: ['NAME', 'VERSION', 'AVAILABLE', 'PROGRESSING', 'DEGRADED', 'SINCE', 'MESSAGE'],
      rows: objs.map((o) => {
        const say = [status(o, 'Degraded'), status(o, 'Progressing')].find((c) => c.status === 'True')?.message ?? '';
        return { obj: o, cells: [o.metadata.name, o.status?.versions?.[0]?.version ?? '', status(o, 'Available').status, status(o, 'Progressing').status, status(o, 'Degraded').status, short(clock - Math.max(...(o.status?.conditions ?? []).map((c: J) => parseIso(c.lastTransitionTime)))), say] };
      }),
    }),
  });
}

function validateOAuth(o: J): string[] {
  const errs: string[] = [];
  const seen = new Set<string>();
  if (o.metadata?.name !== 'cluster') errs.push(`metadata.name: Invalid value: "${o.metadata?.name}": must be cluster`);
  ((o.spec?.identityProviders ?? []) as J[]).forEach((p, i) => {
    const at = `spec.identityProviders[${i}]`;
    if (!p.name) errs.push(`${at}.name: Required value`);
    else if (seen.has(p.name)) errs.push(`${at}.name: Invalid value: "${p.name}": must have a unique name`);
    seen.add(p.name);
    if (!p.type) errs.push(`${at}.type: Required value`);
    else if (p.type !== 'HTPasswd') errs.push(`${at}.type: opsipelago: only HTPasswd identity providers are simulated, not ${p.type}`);
    else if (!p.htpasswd?.fileData?.name) errs.push(`${at}.htpasswd.fileData.name: Required value`);
    p.mappingMethod ??= 'claim';
    if (!['claim', 'lookup', 'add'].includes(p.mappingMethod)) errs.push(`${at}.mappingMethod: Invalid value: "${p.mappingMethod}": not a valid mapping method`);
  });
  return errs;
}

/** Ready pods over wanted pods of a selector (for `oc status`). */

/** Real OpenShift types that are not simulated: said plainly instead of "doesn't have a resource type". */
export const NOT_SIMULATED: Record<string, string> = Object.fromEntries(
  [
    ['DeploymentConfig', 'dc', 'deploymentconfig', 'deploymentconfigs'],
    ['BuildConfig', 'bc', 'buildconfig', 'buildconfigs'],
    ['Build', 'build', 'builds'],
    ['ImageStreamTag', 'istag', 'imagestreamtag', 'imagestreamtags'],
    ['Template', 'template', 'templates'],
    ['Machine', 'machine', 'machines'],
    ['MachineSet', 'machineset', 'machinesets'],
    ['MachineConfig', 'mc', 'machineconfig', 'machineconfigs'],
    ['MachineConfigPool', 'mcp', 'machineconfigpool', 'machineconfigpools'],
    ['Subscription', 'sub', 'subs', 'subscription', 'subscriptions'],
    ['ClusterServiceVersion', 'csv', 'csvs', 'clusterserviceversion', 'clusterserviceversions'],
    ['OperatorGroup', 'og', 'operatorgroup', 'operatorgroups'],
    ['CatalogSource', 'catsrc', 'catalogsource', 'catalogsources'],
    ['PackageManifest', 'packagemanifest', 'packagemanifests'],
    ['ClusterResourceQuota', 'clusterresourcequota', 'clusterresourcequotas'],
    ['EgressIP', 'eip', 'egressip', 'egressips'],
  ].flatMap(([kind, ...words]) => words.map((w) => [w, kind])),
);
