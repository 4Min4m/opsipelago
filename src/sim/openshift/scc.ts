/**
 * Security context constraints: the admission plugin that picks an SCC for every pod (by priority, then the most
 * restrictive first), fills in the user id, SELinux level and capabilities it asks for, or refuses the pod.
 * Follows openshift/apiserver-library-go (sccadmission, sccmatching), messages included.
 */
import { getObj, listObjs } from '../kube/cluster';
import { registerAdmission, registerStartCheck, type AdmissionRequest } from '../kube/extensions';
import { resolveImage } from '../kube/images';
import { containerUid } from '../kube/podshell';
import { allowed, impersonate, type Identity } from '../kube/rbac';
import type { J, KObj, KubeState } from '../kube/types';

export const SCC_GROUP = 'security.openshift.io';
export const UID_RANGE = 'openshift.io/sa.scc.uid-range';
export const SUP_GROUPS = 'openshift.io/sa.scc.supplemental-groups';
export const MCS = 'openshift.io/sa.scc.mcs';
const SCC_USED = 'openshift.io/scc';
const REQUIRED = 'openshift.io/required-scc';

// ------------------------------------------------------------------ order

const POINTS: Record<string, number> = { RunAsAny: 40_000, MustRunAsNonRoot: 30_000, MustRunAsRange: 20_000, MustRunAs: 10_000 };
const TRIVIAL = ['secret', 'configMap', 'emptyDir', 'downwardAPI', 'projected', 'none'];

/** How lax an SCC is: the lower, the more restrictive. */
export function sccPoints(s: J): number {
  let p = 0;
  if (s.allowPrivilegedContainer) p += 1_600_000;
  const vols: string[] = s.volumes ?? [];
  if (vols.includes('hostPath') || vols.includes('*')) p += 200_000;
  else if (vols.some((v) => !TRIVIAL.includes(v))) p += 100_000;
  if (s.allowHostNetwork) p += 400_000;
  if (s.allowHostPorts) p += 800_000;
  const caps: string[] = s.allowedCapabilities ?? [];
  const drop: string[] = s.requiredDropCapabilities ?? [];
  let c = 5000 + 300 * (s.defaultAddCapabilities ?? []).length;
  c += caps.includes('*') || caps.includes('ALL') ? 4000 : 10 * caps.length;
  c += drop.includes('ALL') ? -3000 : -50 * drop.length;
  p += Math.min(9999, Math.max(0, c));
  return p + (POINTS[s.seLinuxContext?.type] ?? 0) + (POINTS[s.runAsUser?.type] ?? 0);
}

export function sortedSccs(ks: KubeState): KObj[] {
  return listObjs(ks, 'SecurityContextConstraints').sort(
    (a, b) => (b.priority ?? 0) - (a.priority ?? 0) || sccPoints(a) - sccPoints(b) || (a.metadata.name < b.metadata.name ? -1 : 1),
  );
}

// ------------------------------------------------------------------ who may use one

export function mayUse(ks: KubeState, scc: KObj, id: Identity, ns: string): boolean {
  if ((scc.users ?? []).includes(id.user)) return true;
  if (id.groups.some((g) => (scc.groups ?? []).includes(g))) return true;
  return allowed(ks, id, { verb: 'use', resource: 'securitycontextconstraints', group: SCC_GROUP, namespace: ns, name: scc.metadata.name });
}

export const saIdentity = (ns: string, sa: string): Identity => impersonate(`system:serviceaccount:${ns}:${sa}`, []);

// ------------------------------------------------------------------ one SCC against one pod

/** Defaults a pre-allocated range or level from the namespace's annotations. */
export function rangeOf(ns: KObj | undefined): { min: number; max: number } {
  const [start, size] = (ns?.metadata.annotations?.[UID_RANGE] ?? '1000000000/10000').split('/').map(Number);
  return { min: start, max: start + size - 1 };
}
function groupsOf(ns: KObj | undefined): { min: number; max: number } {
  const [start, size] = (ns?.metadata.annotations?.[SUP_GROUPS] ?? '1000000000/10000').split('/').map(Number);
  return { min: start, max: start + size - 1 };
}

const VOLUME_TYPES: Record<string, string> = { awsElasticBlockStore: 'awsElasticBlockStore', hostPath: 'hostPath', nfs: 'nfs', iscsi: 'iscsi', cephfs: 'cephFS', configMap: 'configMap', csi: 'csi', downwardAPI: 'downwardAPI', emptyDir: 'emptyDir', ephemeral: 'ephemeral', image: 'image', persistentVolumeClaim: 'persistentVolumeClaim', projected: 'projected', secret: 'secret' };


const show = (v: unknown): string => (typeof v === 'string' ? `"${v}"` : Array.isArray(v) ? `[]string{${v.map((x) => `"${x}"`).join(', ')}}` : v === undefined || v === null ? 'null' : typeof v === 'object' ? JSON.stringify(v) : String(v));
const invalid = (path: string, value: unknown, detail: string) => `${path}: Invalid value: ${show(value)}: ${detail}`;

/** The pod as this SCC would run it, or why it may not. */
export function assign(ks: KubeState, scc: KObj, input: J): { pod: J } | { errors: string[] } {
  const pod: J = JSON.parse(JSON.stringify(input));
  const nsObj = getObj(ks, 'Namespace', undefined, pod.metadata.namespace);
  const errors: string[] = [];
  const root = `provider ${scc.metadata.name}: `;
  const spec = pod.spec;
  const range = scc.runAsUser?.type === 'MustRunAsRange' ? (scc.runAsUser.uidRangeMin !== undefined ? { min: scc.runAsUser.uidRangeMin, max: scc.runAsUser.uidRangeMax } : rangeOf(nsObj)) : undefined;
  const groupRange = (g: J | undefined) => (g?.type !== 'MustRunAs' ? undefined : g.ranges?.length ? { min: g.ranges[0].min, max: g.ranges[g.ranges.length - 1].max } : groupsOf(nsObj));
  const level = nsObj?.metadata.annotations?.[MCS];
  // --- the pod's own security context
  const psc: J = { ...(spec.securityContext ?? {}) };
  const sup = groupRange(scc.supplementalGroups);
  const fs = groupRange(scc.fsGroup);
  if (sup && psc.supplementalGroups === undefined) psc.supplementalGroups = [sup.min];
  if (fs && psc.fsGroup === undefined) psc.fsGroup = fs.min;
  if (scc.seLinuxContext?.type === 'MustRunAs' && !psc.seLinuxOptions) psc.seLinuxOptions = { ...(level ? { level } : {}), ...(scc.seLinuxContext.seLinuxOptions ?? {}) };
  const profiles: string[] = scc.seccompProfiles ?? [];
  if (profiles.includes('runtime/default') && !psc.seccompProfile) psc.seccompProfile = { type: 'RuntimeDefault' };
  spec.securityContext = psc;
  const sc0 = `${root}.spec.securityContext`;
  if (fs && !(psc.fsGroup >= fs.min && psc.fsGroup <= fs.max)) errors.push(`${sc0}.fsGroup: Invalid value: []int64{${psc.fsGroup}}: ${psc.fsGroup} is not an allowed group`);
  for (const g of sup ? psc.supplementalGroups ?? [] : []) if (!(g >= sup!.min && g <= sup!.max)) errors.push(`${sc0}.supplementalGroups: Invalid value: []int64{${psc.supplementalGroups.join(', ')}}: ${g} is not an allowed group`);
  const seccomp = (profile: J | undefined, key: string) => {
    if (!profile || profiles.includes('*')) return;
    const name = profile.type === 'RuntimeDefault' ? 'runtime/default' : profile.type === 'Unconfined' ? 'unconfined' : `localhost/${profile.localhostProfile}`;
    const path = `metadata.annotations[${key}]`;
    if (!profiles.length) errors.push(`${path}: Forbidden: seccomp may not be set`);
    else if (!profiles.includes(name)) errors.push(`${path}: Forbidden: ${name} is not an allowed seccomp profile. Valid values are [${profiles.join(' ')}]`);
  };
  seccomp(psc.seccompProfile, 'seccomp.security.alpha.kubernetes.io/pod');
  const wantLevel = scc.seLinuxContext?.type === 'MustRunAs' ? level : undefined;
  const seErrors = (se: J | undefined, path: string) => {
    if (wantLevel && se?.level !== undefined && se.level !== wantLevel) errors.push(invalid(`${path}.level`, se.level, `must be ${wantLevel}`));
    for (const f of ['role', 'type', 'user'] as const) {
      const want = scc.seLinuxContext?.seLinuxOptions?.[f] ?? '';
      if (scc.seLinuxContext?.type === 'MustRunAs' && (se?.[f] ?? '') !== want) errors.push(invalid(`${path}.${f}`, se?.[f] ?? '', `must be ${want}`));
    }
  };
  seErrors(psc.seLinuxOptions, `${sc0}.seLinuxOptions`);
  const hostRules = [
    ['hostNetwork', scc.allowHostNetwork, 'Host network'],
    ['hostPID', scc.allowHostPID, 'Host PID'],
    ['hostIPC', scc.allowHostIPC, 'Host IPC'],
  ] as const;
  for (const [f, ok, what] of hostRules) if (spec[f] && !ok) errors.push(invalid(`${sc0.replace('.securityContext', '')}.${f}`, true, `${what} is not allowed to be used`));
  if (scc.userNamespaceLevel === 'RequirePodLevel' && spec.hostUsers !== false) errors.push(invalid(`${root}.spec.hostUsers`, spec.hostUsers, 'Host Users must be set to false'));
  const volumes: string[] = scc.volumes ?? [];
  (spec.volumes ?? []).forEach((v: J, i: number) => {
    const type = VOLUME_TYPES[Object.keys(v).find((x) => VOLUME_TYPES[x]) ?? ''] ?? 'emptyDir';
    // The kubelet's own service account token volume always passes.
    if (!volumes.includes('*') && !volumes.includes(type) && !(type === 'projected' && volumes.includes('secret'))) errors.push(invalid(`${root}.spec.volumes[${i}]`, type, `${type} volumes are not allowed to be used`));
  });
  // --- every container
  const each = (list: J[] | undefined, field: string) =>
    (list ?? []).forEach((c, i) => {
      const path = `${root}.${field}[${i}]`;
      const sc: J = { ...(c.securityContext ?? {}) };
      const eff = (f: string) => sc[f] ?? psc[f];
      if (eff('runAsUser') === undefined && range) sc.runAsUser = range.min;
      const uid = eff('runAsUser');
      if (eff('runAsNonRoot') === undefined && (uid === undefined ? scc.runAsUser?.type === 'MustRunAsNonRoot' : uid > 0)) sc.runAsNonRoot = true;
      const caps = capabilities(scc, sc.capabilities);
      if (caps) sc.capabilities = caps;
      if (scc.readOnlyRootFilesystem && sc.readOnlyRootFilesystem === undefined) sc.readOnlyRootFilesystem = true;
      if (scc.defaultAllowPrivilegeEscalation !== undefined && scc.defaultAllowPrivilegeEscalation !== null && sc.allowPrivilegeEscalation === undefined && !sc.privileged) sc.allowPrivilegeEscalation = scc.defaultAllowPrivilegeEscalation;
      if (scc.allowPrivilegeEscalation === false && sc.allowPrivilegeEscalation === undefined) sc.allowPrivilegeEscalation = false;
      if (range && !(uid >= range.min && uid <= range.max)) errors.push(invalid(`${path}.runAsUser`, uid, `must be in the ranges: [${range.min}, ${range.max}]`));
      if (scc.runAsUser?.type === 'MustRunAs' && uid !== scc.runAsUser.uid) errors.push(invalid(`${path}.runAsUser`, uid, `must be: ${scc.runAsUser.uid}`));
      if (scc.runAsUser?.type === 'MustRunAsNonRoot') {
        if (eff('runAsNonRoot') === false) errors.push(invalid(`${path}.runAsNonRoot`, false, 'must be true'));
        else if (uid === 0) errors.push(invalid(`${path}.runAsUser`, 0, 'running with the root UID is forbidden'));
      }
      if (sc.seLinuxOptions) seErrors(sc.seLinuxOptions, `${path}.seLinuxOptions`);
      seccomp(sc.seccompProfile ?? psc.seccompProfile, `container.seccomp.security.alpha.kubernetes.io/${c.name}`);
      if (sc.privileged && !scc.allowPrivilegedContainer) errors.push(invalid(`${path}.privileged`, true, 'Privileged containers are not allowed'));
      const may: string[] = [...(scc.allowedCapabilities ?? []), ...(scc.defaultAddCapabilities ?? [])];
      if (!may.includes('*')) for (const a of sc.capabilities?.add ?? []) if (!may.includes(a)) errors.push(invalid(`${path}.capabilities.add`, a, 'capability may not be added'));
      for (const [f, ok, what] of hostRules) if (spec[f] && !ok) errors.push(invalid(`${path}.${f}`, true, `${what} is not allowed to be used`));
      if (!scc.allowHostPorts) (spec.containers as J[]).forEach((o, j) => (o.ports ?? []).forEach((p: J) => p.hostPort && errors.push(invalid(`${path}.containers[${j}].hostPort`, p.hostPort, 'Host ports are not allowed to be used'))));
      if (scc.readOnlyRootFilesystem && sc.readOnlyRootFilesystem === false) errors.push(invalid(`${path}.readOnlyRootFilesystem`, false, 'ReadOnlyRootFilesystem must be set to true'));
      if (scc.allowPrivilegeEscalation === false && sc.allowPrivilegeEscalation) errors.push(invalid(`${path}.allowPrivilegeEscalation`, true, 'Allowing privilege escalation for containers is not allowed'));
      if (Object.keys(sc).length) c.securityContext = sc;
    });
  each(spec.initContainers, 'initContainers');
  each(spec.containers, 'containers');
  each(spec.ephemeralContainers, 'ephemeralContainers');
  return errors.length ? { errors } : { pod };
}

/** Capabilities after the SCC's defaults: its additions, and what it requires to be dropped. */
function capabilities(scc: J, own: J | undefined): J | undefined {
  const add = [...new Set<string>([...(own?.add ?? []), ...(scc.defaultAddCapabilities ?? [])])].sort();
  const drop = [...new Set<string>([...(own?.drop ?? []), ...(scc.requiredDropCapabilities ?? [])])].sort();
  if (!add.length && !drop.length) return own;
  return { ...(add.length ? { add } : {}), ...(drop.length ? { drop } : {}) };
}

// ------------------------------------------------------------------ the admission plugin

export type SccVerdict = { scc: string; via: 'serviceaccount' | 'user'; pod: J } | { errors: string[] };

/** The SCC a pod gets for this requester (the pod's service account counts too), with the pod it becomes. */
export function admitPod(ks: KubeState, pod: J, user: Identity | undefined): SccVerdict {
  const ns = pod.metadata.namespace;
  const sa = saIdentity(ns, pod.spec.serviceAccountName ?? pod.spec.serviceAccount ?? 'default');
  const want = pod.metadata.annotations?.[REQUIRED];
  if (want && !getObj(ks, 'SecurityContextConstraints', undefined, want)) return { errors: [`!failed to retrieve the required SCC "${want}": securitycontextconstraints.security.openshift.io "${want}" not found`] };
  const list = sortedSccs(ks).filter((s) => !want || s.metadata.name === want);
  const errors: string[] = [];
  const denied: string[] = [];
  for (const scc of list) {
    const via = mayUse(ks, scc, sa, ns) ? 'serviceaccount' : user && mayUse(ks, scc, user, ns) ? 'user' : undefined;
    if (!via) {
      denied.push(scc.metadata.name);
      errors.push(`provider "${scc.metadata.name}": Forbidden: not usable by user or serviceaccount`);
      continue;
    }
    const r = assign(ks, scc, pod);
    if ('pod' in r) return { scc: scc.metadata.name, via, pod: r.pod };
    errors.push(...r.errors);
  }
  const legacy = list.find((s) => s.metadata.name === 'restricted');
  if (denied.includes('restricted') && legacy && list.some((s) => s.metadata.name === 'restricted-v2') && 'pod' in assign(ks, legacy, pod)) {
    errors.push('no access to scc/restricted: Forbidden: the pod fails to validate against the `restricted-v2` security context constraint, but would validate successfully against the `restricted` security context constraint');
  }
  return { errors };
}

/** Namespaces the platform runs in are not checked: the API server skips SCC admission for them. */
export const exempt = (ns: string) => /^(default|openshift|kube-.*|openshift-.*)$/.test(ns);

export const sccDenial = (errors: string[]) => (errors[0]?.startsWith('!') ? errors[0].slice(1) : `unable to validate against any security context constraint: ${errors.length > 1 ? `[${errors.join(', ')}]` : errors[0]}`);

function sccHook(ks: KubeState, req: AdmissionRequest) {
  if (!ks.openshift || req.obj.kind !== 'Pod' || !req.obj.spec) return undefined;
  const ns = req.obj.metadata?.namespace;
  if (!ns || exempt(ns)) return undefined;
  if (req.operation === 'UPDATE') {
    keepAssigned(req.obj, req.old);
    return undefined;
  }
  const v = admitPod(ks, req.obj, req.groups ? { user: req.user, groups: req.groups } : undefined);
  if ('errors' in v) return { deny: { message: sccDenial(v.errors), reason: 'Forbidden' as const, unnamed: true } };
  req.obj.spec = v.pod.spec;
  req.obj.metadata.annotations = { ...(req.obj.metadata.annotations ?? {}), [SCC_USED]: v.scc, 'security.openshift.io/validated-scc-subject-type': v.via };
  return undefined;
}

/** A pod sent again (`oc apply`) without the fields its SCC filled in keeps them. */
function keepAssigned(obj: J, old: J | undefined): void {
  if (!old) return;
  if (!obj.spec.securityContext || !Object.keys(obj.spec.securityContext).length) obj.spec.securityContext = old.spec.securityContext;
  for (const c of obj.spec.containers ?? []) {
    const o = (old.spec.containers ?? []).find((x: J) => x.name === c.name);
    if (o?.securityContext) c.securityContext = { ...o.securityContext, ...(c.securityContext ?? {}) };
  }
  for (const k of [SCC_USED, 'security.openshift.io/validated-scc-subject-type']) if (old.metadata.annotations?.[k]) obj.metadata.annotations = { ...(obj.metadata.annotations ?? {}), [k]: old.metadata.annotations[k] };
}

// ------------------------------------------------------------------ images that expect root

const denied13 = (what: string) => `${what} failed (13: Permission denied)`;

/** What an image built to run as root logs when it gets a random user id. */
function rootOnly(repository: string, time: string): string[] | undefined {
  switch (repository) {
    case 'nginx':
      return [
        '/docker-entrypoint.sh: /docker-entrypoint.d/ is not empty, will attempt to perform configuration',
        '/docker-entrypoint.sh: Looking for shell scripts in /docker-entrypoint.d/',
        '/docker-entrypoint.sh: Launching /docker-entrypoint.d/10-listen-on-ipv6-by-default.sh',
        '10-listen-on-ipv6-by-default.sh: info: can not modify /etc/nginx/conf.d/default.conf (read-only file system?)',
        '/docker-entrypoint.sh: Configuration complete; ready for start up',
        `${time} [warn] 1#1: the "user" directive makes sense only if the master process runs with super-user privileges, ignored in /etc/nginx/nginx.conf:2`,
        'nginx: [warn] the "user" directive makes sense only if the master process runs with super-user privileges, ignored in /etc/nginx/nginx.conf:2',
        `${time} [emerg] 1#1: ${denied13('mkdir() "/var/cache/nginx/client_temp"')}`,
        `nginx: [emerg] ${denied13('mkdir() "/var/cache/nginx/client_temp"')}`,
      ];
    case 'httpd':
      return ['(13)Permission denied: AH00072: make_sock: could not bind to address [::]:80', '(13)Permission denied: AH00072: make_sock: could not bind to address 0.0.0.0:80', 'no listening sockets available, shutting down', 'AH00015: Unable to open logs'];
    case 'postgres':
      return ["chmod: changing permissions of '/var/lib/postgresql/data': Operation not permitted", 'initdb: error: could not change permissions of directory "/var/lib/postgresql/data": Operation not permitted'];
    case 'mysql':
      return ["chown: changing ownership of '/var/lib/mysql/': Operation not permitted"];
  }
  return undefined;
}

registerStartCheck((_host, ks, pod, c, now) => {
  if (!ks.openshift || c.command?.length) return undefined;
  const r = resolveImage(ks, c.image);
  if (!r.ok) return undefined;
  const uid = containerUid(pod, c.name, r.image);
  if (uid === 0) return undefined;
  const time = new Date(now).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '/');
  const logs = r.image.spec.needsRoot ?? (r.image.catalog ? rootOnly(r.image.catalog.repository, time) : undefined);
  if (logs) return { exitCode: 1, logs };
  // Ports below 1024 need NET_BIND_SERVICE, which no default SCC adds by itself.
  const low = (r.image.spec.listen ?? []).find((p) => p < 1024);
  const override = r.image.spec.portEnv && (c.env ?? []).some((e: J) => e.name === r.image.spec.portEnv);
  const bind = (c.securityContext?.capabilities?.add ?? []).includes('NET_BIND_SERVICE');
  if (low !== undefined && !override && !bind && r.image.spec.user === undefined) return { exitCode: 1, logs: [`Error: listen tcp :${low}: bind: permission denied`] };
  return undefined;
});

export function wireScc(): void {
  registerAdmission(sccHook, 'mutating');
}
