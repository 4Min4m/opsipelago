/** The security context constraints a new OpenShift 4.22 cluster ships with (cluster-kube-apiserver-operator). */
import type { J } from '../kube/types';

const BASE = ['configMap', 'csi', 'downwardAPI', 'emptyDir', 'ephemeral', 'image', 'persistentVolumeClaim', 'projected', 'secret'];
const withVolumes = (...more: string[]) => [...BASE, ...more].sort();
const LEGACY_DROP = ['KILL', 'MKNOD', 'SETUID', 'SETGID'];

interface Def {
  description: string;
  host?: ('dir' | 'ipc' | 'network' | 'pid' | 'ports')[];
  escalate?: boolean;
  privileged?: boolean;
  caps?: string[] | null;
  drop?: string[] | null;
  uid: J;
  selinux?: J;
  fsGroup?: J;
  supGroups?: J;
  seccomp?: string[];
  volumes?: string[];
  users?: string[];
  groups?: string[];
  priority?: number;
  userNamespace?: boolean;
}

const RANGE = { type: 'MustRunAsRange' };
const ANY = { type: 'RunAsAny' };
const MUST = { type: 'MustRunAs' };
const V2 = { escalate: false, caps: ['NET_BIND_SERVICE'], drop: ['ALL'], seccomp: ['runtime/default'] };

const DEFS: Record<string, Def> = {
  anyuid: { description: 'anyuid provides all features of the restricted SCC but allows users to run with any UID and any GID.', drop: ['MKNOD'], uid: ANY, fsGroup: ANY, groups: ['system:cluster-admins'], priority: 10 },
  hostaccess: { description: 'hostaccess allows access to all host namespaces but still requires pods to be run with a UID and SELinux context that are allocated to the namespace. WARNING: this SCC allows host access to namespaces, file systems, and PIDS.  It should only be used by trusted pods.  Grant with caution.', host: ['dir', 'ipc', 'network', 'pid', 'ports'], drop: LEGACY_DROP, uid: RANGE, volumes: withVolumes('hostPath') },
  'hostmount-anyuid': { description: 'hostmount-anyuid provides all the features of the restricted SCC but allows host mounts and any UID by a pod.  This is primarily used by the persistent volume recycler. WARNING: this SCC allows host file system access as any UID, including UID 0.  Grant with caution.', host: ['dir'], drop: ['MKNOD'], uid: ANY, fsGroup: ANY, volumes: withVolumes('hostPath', 'nfs'), users: ['system:serviceaccount:openshift-infra:pv-recycler-controller'] },
  'hostmount-anyuid-v2': { description: 'hostmount-anyuid-v2 provides all the features of the restricted SCC but allows host mounts any UID, and any SELinux label by a pod.  This is primarily used by the persistent volume recycler. WARNING: this SCC allows host file system access as any UID, including UID 0.  Grant with caution.', host: ['dir'], drop: ['MKNOD'], uid: ANY, selinux: ANY, fsGroup: ANY, volumes: withVolumes('hostPath', 'nfs') },
  hostnetwork: { description: 'hostnetwork allows using host networking and host ports but still requires pods to be run with a UID and SELinux context that are allocated to the namespace.', host: ['network', 'ports'], drop: LEGACY_DROP, uid: RANGE, supGroups: MUST },
  'hostnetwork-v2': { description: "hostnetwork allows using host networking and host ports but still requires pods to be run with a UID and SELinux context that are allocated to the namespace. On top of the legacy 'hostnetwork' SCC, it also requires to drop ALL capabilities and does not allow privilege escalation binaries. It will also default the seccomp profile to runtime/default if unset, otherwise this seccomp profile is required.", ...V2, host: ['network', 'ports'], uid: RANGE, supGroups: MUST },
  'nested-container': { description: 'nested-container is specially tailored for running nested containers: it requires a user namespace, allows SETUID and SETGID and any user within the range of 0-65534.', caps: ['SETUID', 'SETGID'], drop: null, uid: { ...RANGE, uidRangeMin: 0, uidRangeMax: 65534 }, selinux: { ...MUST, seLinuxOptions: { type: 'container_engine_t' } }, fsGroup: { ...MUST, ranges: [{ min: 0, max: 65534 }] }, supGroups: { ...MUST, ranges: [{ min: 0, max: 65534 }] }, seccomp: ['*'], userNamespace: true },
  nonroot: { description: 'nonroot provides all features of the restricted SCC but allows users to run with any non-root UID.  The user must specify the UID or it must be specified on the by the manifest of the container runtime.', drop: LEGACY_DROP, uid: { type: 'MustRunAsNonRoot' }, fsGroup: ANY },
  'nonroot-v2': { description: "nonroot provides all features of the restricted SCC but allows users to run with any non-root UID.  The user must specify the UID or it must be specified on the by the manifest of the container runtime. On top of the legacy 'nonroot' SCC, it also requires to drop ALL capabilities and does not allow privilege escalation binaries. It will also default the seccomp profile to runtime/default if unset, otherwise this seccomp profile is required.", ...V2, uid: { type: 'MustRunAsNonRoot' }, fsGroup: ANY },
  privileged: { description: 'privileged allows access to all privileged and host features and the ability to run as any user, any group, any fsGroup, and with any SELinux context.  WARNING: this is the most relaxed SCC and should be used only for cluster administration. Grant with caution.', host: ['dir', 'ipc', 'network', 'pid', 'ports'], privileged: true, caps: ['*'], drop: null, uid: ANY, selinux: ANY, fsGroup: ANY, seccomp: ['*'], volumes: ['*'], users: ['system:admin', 'system:serviceaccount:openshift-infra:build-controller'], groups: ['system:cluster-admins', 'system:nodes', 'system:masters'] },
  restricted: { description: 'restricted denies access to all host features and requires pods to be run with a UID, and SELinux context that are allocated to the namespace.', drop: LEGACY_DROP, uid: RANGE },
  'restricted-v2': { description: "restricted-v2 denies access to all host features and requires pods to be run with a UID, and SELinux context that are allocated to the namespace. This is the most restrictive SCC and it is used by default for authenticated users. On top of the legacy 'restricted' SCC, it also requires to drop ALL capabilities and does not allow privilege escalation binaries. It will also default the seccomp profile to runtime/default if unset, otherwise this seccomp profile is required.", ...V2, uid: RANGE },
  'restricted-v3': { description: "restricted-v3 denies access to all host features and requires pods to be run with user namespace (and may not be root within that user namespace), and SELinux context that are allocated to the namespace. On top of the legacy 'restricted-v2' SCC, it requires a pod runs in a user namespace.", ...V2, uid: { ...RANGE, uidRangeMin: 1000, uidRangeMax: 65534 }, fsGroup: { ...MUST, ranges: [{ min: 1000, max: 65534 }] }, supGroups: { ...MUST, ranges: [{ min: 1000, max: 65534 }] }, userNamespace: true },
};

export const DEFAULT_SCCS = Object.keys(DEFS);

/** The manifest of a default SCC. */
export function defaultScc(name: string): J {
  const d = DEFS[name];
  const host = (h: NonNullable<Def['host']>[number]) => !!d.host?.includes(h);
  return {
    apiVersion: 'security.openshift.io/v1',
    kind: 'SecurityContextConstraints',
    metadata: { name, annotations: { 'kubernetes.io/description': d.description } },
    allowHostDirVolumePlugin: host('dir'),
    allowHostIPC: host('ipc'),
    allowHostNetwork: host('network'),
    allowHostPID: host('pid'),
    allowHostPorts: host('ports'),
    allowPrivilegeEscalation: d.escalate ?? true,
    allowPrivilegedContainer: !!d.privileged,
    allowedCapabilities: d.caps ?? null,
    defaultAddCapabilities: null,
    fsGroup: d.fsGroup ?? MUST,
    groups: d.groups ?? [],
    priority: d.priority ?? null,
    readOnlyRootFilesystem: false,
    requiredDropCapabilities: d.drop ?? null,
    runAsUser: d.uid,
    seLinuxContext: d.selinux ?? MUST,
    ...(d.seccomp ? { seccompProfiles: d.seccomp } : {}),
    supplementalGroups: d.supGroups ?? ANY,
    ...(d.userNamespace ? { userNamespaceLevel: 'RequirePodLevel' } : {}),
    users: d.users ?? [],
    volumes: d.volumes ?? BASE,
  };
}
