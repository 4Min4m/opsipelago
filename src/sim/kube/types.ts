/**
 * Simulated Kubernetes cluster. API objects are kept as plain JSON (exactly what
 * `kubectl get -o yaml` shows); kubelet bookkeeping lives next to them in `runtime`.
 */
import type { DirNode } from '../vfs/types';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** A manifest-shaped value (the API is schemaless JSON from kubectl's point of view). */
export type J = any;

export interface Meta {
  name: string;
  namespace?: string;
  uid: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
  creationTimestamp: string;
  resourceVersion: string;
  generation?: number;
  ownerReferences?: { apiVersion: string; kind: string; name: string; uid: string; controller: boolean; blockOwnerDeletion: boolean }[];
  deletionTimestamp?: string;
  generateName?: string;
  finalizers?: string[];
}

export interface KObj {
  apiVersion: string;
  kind: string;
  metadata: Meta;
  spec?: J;
  status?: J;
  data?: Record<string, string>;
  type?: string;
  [k: string]: J;
}

/** What a container image does when it runs (catalog images map onto these too). */
export interface AppSpec {
  /** Ports the process listens on. */
  listen?: number[];
  /** Env var that overrides the (first) listen port. */
  portEnv?: string;
  /** Env vars that must be set (non-empty), or the process exits 1. */
  requireEnv?: string[];
  /** Custom message for a missing env var (default "Error: environment variable X is required"). */
  requireEnvMessage?: string;
  /** Files that must exist in the container (e.g. a mounted ConfigMap), or it exits 1. */
  requireFiles?: string[];
  /** Lines logged at startup; ${VAR} expands env, {port} the listen port. */
  logs?: string[];
  /** The process exits with this code right after logging (a crashing app). */
  exitCode?: number;
  /** Seconds after start before it exits with `exitCode` (default: immediately). */
  exitAfter?: number;
  /** Working set in MiB; above the memory limit the container is OOMKilled. */
  memMi?: number;
  /** CPU use in millicores (for kubectl top). */
  cpuM?: number;
  /** Seconds after start before the HTTP endpoints answer (slow starters). */
  warmupSec?: number;
  /** HTTP routes; bodies expand ${VAR} and {pod}. Missing route → 404. */
  http?: Record<string, { status?: number; body: string; /** A file served as it is: nothing in it is expanded. */ raw?: boolean }>;
  /** Serve files from this directory (nginx / httpd style). */
  staticRoot?: string;
  /** Image defaults. */
  env?: Record<string, string>;
  /** What the app's own code uses for an environment variable that is not set (`process.env.NAME || 'x'`). */
  defaults?: Record<string, string>;
  /** The app needs root (it writes to root-owned paths): what it logs, before exiting 1, when it runs as another user. Read on OpenShift, where containers get a random UID. */
  needsRoot?: string[];
  /** The app speaks TLS on this port, with the certificate mounted at `cert` (a `tls.crt` of a Secret). */
  tls?: { port: number; cert: string };
  /** UID the image runs as (Dockerfile USER); unset = root. */
  user?: number;
  /** Image ENTRYPOINT (replaced by the pod's `command`). */
  entrypoint?: string[];
  /** Image CMD (replaced by the pod's `args`). */
  cmd?: string[];
  /** A shell-like image: the command decides what happens. */
  shellImage?: boolean;
  /** Static web server log line per request (nginx access log). */
  accessLog?: boolean;
  /** A distroless image: no shell and no tools; `kubectl exec` can only start the app binary. */
  noShell?: boolean;
  /** Files baked into the image (path → content), e.g. the app's own config. */
  files?: Record<string, string>;
  /** The app's process as `ps` shows it (default: the entrypoint + cmd, else `/app/server`). */
  process?: string;
}

export interface LogLine {
  time: number;
  text: string;
}

export interface ContainerRun {
  startedAt: number;
  finishedAt?: number;
  exitCode?: number;
  reason?: string;
  logs: LogLine[];
}

export interface ContainerRuntime {
  /** waiting / running / terminated */
  state: 'waiting' | 'running' | 'terminated';
  reason: string;
  message?: string;
  restartCount: number;
  runs: ContainerRun[];
  imagePulled: boolean;
  pullStartedAt?: number;
  pullFailures: number;
  /** Earliest time the next (re)start or pull may happen. */
  nextAttemptAt: number;
  ready: boolean;
  started: boolean;
  /** Probe bookkeeping. */
  liveFails: number;
  readyFails: number;
  startupOk: boolean;
  startupFails: number;
  nextProbeAt: Record<string, number>;
  /** Ports listening in the current run, and when they start answering. */
  listen: number[];
  answersFrom: number;
  /** Env the current run started with. */
  env: Record<string, string>;
}

export interface PodRuntime {
  containers: Record<string, ContainerRuntime>;
  /** Root filesystem of the pod's (first) container, for exec and static servers. */
  fs?: DirNode;
  lastMountWarn?: number;
  lastConfigWarn?: number;
  /** Chaos Mesh pod-failure: the container runs pause instead of the app until `until` (null: until the experiment is deleted). */
  chaos?: { experiment: string; until: number | null };
  /** Chaos Mesh NetworkChaos on this pod's interface: delay, loss or partition (towards `targets` pod uids, or every peer). */
  netChaos?: { experiment: string; action: 'delay' | 'loss' | 'partition'; latencyMs: number; lossPct: number; targets?: string[] };
  /** Chaos Mesh StressChaos: extra CPU (millicores) and memory (MiB) that stress-ng burns in the pod. */
  stress?: { experiment: string; cpuM: number; memMi: number };
  /** emptyDir volumes: one directory per volume, linked at every container's mount path. */
  emptyDirs?: Record<string, DirNode>;
  /** Init containers, by name, run in order before the app containers. */
  init?: Record<string, InitRun>;
  /** Ephemeral containers added by `kubectl debug`, by name (they never restart). */
  ephemeral?: Record<string, { state: 'running' | 'terminated'; startedAt: number; finishedAt?: number; exitCode?: number; logs: LogLine[] }>;
  /** All init containers completed successfully. */
  initDone?: boolean;
}

export interface InitRun {
  state: 'waiting' | 'running' | 'terminated';
  reason: string;
  message?: string;
  exitCode?: number;
  restartCount: number;
  nextAttemptAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** A long-running init container exits at this time. */
  exitAt?: number;
  logs: LogLine[];
  imagePulled?: boolean;
}

export interface KEvent {
  namespace: string;
  /** e.g. "Pod/web-7c9f8d6b5d-x2k9p" */
  involved: { kind: string; name: string; uid: string };
  type: 'Normal' | 'Warning';
  reason: string;
  message: string;
  source: string;
  first: number;
  last: number;
  count: number;
}

export interface PortForward {
  localPort: number;
  namespace: string;
  /** pod/NAME or svc/NAME */
  target: string;
  remotePort: number;
}

export interface NodeSpec {
  name: string;
  ip: string;
  cidr: string;
  controlPlane: boolean;
}

export interface ClusterSpec {
  name: string;
  nodes: NodeSpec[];
  /** kind clusters (the default), kubeadm clusters on VMs (exam clusters: node machines you can ssh to) or OpenShift. */
  flavor?: 'kind' | 'kubeadm' | 'openshift';
}

export interface KubeState {
  /** All API objects by kind, keyed "namespace/name" (or "name" when cluster-scoped). */
  objects: Record<string, Record<string, KObj>>;
  runtime: Record<string, PodRuntime>;
  events: KEvent[];
  /** Image references each node already has. */
  nodeImages: Record<string, string[]>;
  /** Mission-defined images in the registry (beyond the Docker catalog). */
  images: Record<string, AppSpec>;
  currentContext: string;
  /** Name and nodes of this cluster; unset = the kind cluster `opsipelago` (NODES). */
  cluster?: ClusterSpec;
  /** kubeadm clusters: the node directory etcd keeps its data in (default /var/lib/etcd). */
  etcdDir?: string;
  /** API server audit logging, as loaded when it last started: the policy and the log file on the node. */
  audit?: { rules: J[]; logPath: string } | null;
  /** Encryption at rest for Secrets, as loaded when the API server last started (first provider). */
  encryption?: { provider: string; key: string } | null;
  /** Secrets stored encrypted ("ns/name" → "aescbc:key1"), as written last. */
  encrypted?: Record<string, string>;
  /** Monotonic counter for audit IDs. */
  auditSeq?: number;
  /** Namespace of the current context. */
  namespace: string;
  /** Simulation time the controllers have caught up to. */
  lastTick: number;
  seq: number;
  forwards: PortForward[];
  /** Data of PersistentVolumes, by PV name (mounted into pods by reference). */
  volumes?: Record<string, DirNode>;
  /** Extra CPU demand in millicores on workloads ("ns/name"), e.g. traffic for the HPA. */
  load?: Record<string, number>;
  /** Image references pushed to the registry (full refs); wildcard images (`repo:*`) need one. */
  pushed?: string[];
  /** Installed CustomResourceDefinitions ("applications.argoproj.io"). */
  crds?: string[];
  /** Requests routed by the mesh so far (weights and fault percentages). */
  meshSeq?: number;
  /** Argo CD's controller cache per Application ("ns/name"). */
  argo?: Record<string, J>;
  /** argocd-server's login sessions (the web UI and its API). */
  argoWeb?: { seq: number; sessions: Record<string, { user: string; exp: number }> };
  /** Service-account tokens issued by `kubectl create token` (the token → its account, uid and expiry in ms). */
  saTokens?: Record<string, { ns: string; name: string; uid: string; exp: number }>;
  /** Crossplane providers' last successful sync per managed resource uid: when, and the spec it saw. */
  xpSync?: Record<string, { at: number; spec: string }>;
  /** Connections tried through NetworkChaos loss so far (a deterministic stand-in for random drops). */
  chaosSeq?: number;
  /** kind nodes' own filesystems (kubeadm nodes are machines), as `kubectl debug node/…` mounts them at /host. */
  nodeFs?: Record<string, DirNode>;
  /** An OpenShift cluster: its addresses, logins and what its operators last applied (`src/sim/openshift/`). */
  openshift?: import('../openshift/types').OpenShiftState;
  /** Private registries that resolve only through each node's /etc/hosts: host → IP. */
  registryHosts?: Record<string, string>;
  /** Graphics cards in the nodes, by node name (`gpu.ts`). */
  gpus?: Record<string, import('./gpu').NodeGpus>;
  /** Model servers in pods and the traffic they get (`src/sim/llm/kube.ts`). */
  llm?: import('../llm/kube').LlmCluster;
  /** KEDA's memory per ScaledObject ("ns/name"). */
  keda?: Record<string, { activeAt: number; error?: string; errorAt?: number }>;
}
