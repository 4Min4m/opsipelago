/**
 * Extension points for simulators that live in other packs (Crossplane): extra resource kinds with their
 * printers and validation, kinds that appear at run time (from objects in the cluster), and controllers
 * that join the tick loop. The kube core only calls these hooks; it never imports those simulators.
 */
import { RESOURCES, type ResourceInfo } from './cluster';
import type { J, KObj, KubeState } from './types';
import type { SimState } from '../state';

export interface KindExt {
  info: ResourceInfo;
  /** `kubectl get` columns (NAME first). */
  columns?: (objs: KObj[], age: (o: KObj) => string, wide: boolean) => { head: string[]; rows: { obj: KObj; cells: string[] }[] };
  /** Admission errors ("spec.x: Required value"), checked with access to the cluster. */
  validate?: (o: J, ks: KubeState) => string[];
  /** The errors come from this admission webhook, in its words, not from the API server's own schema check. */
  webhook?: { name: string; prefix: string };
  /** Fields the kind's schema doesn't know (strict decoding); also a place to apply schema defaults. */
  unknown?: (o: J, ks: KubeState) => string[];
  /** Older API versions also served. */
  altVersions?: string[];
  /** `kubectl describe` text (default: a generic dump). */
  describe?: (o: KObj, ks: KubeState, now: number) => string;
}

const kinds = new Map<string, KindExt>();

export function registerKind(ext: KindExt): void {
  kinds.set(ext.info.kind, ext);
  const i = RESOURCES.findIndex((r) => r.kind === ext.info.kind);
  if (i >= 0) RESOURCES[i] = ext.info;
  else RESOURCES.push(ext.info);
}

export function extKind(kind: string): KindExt | undefined {
  return kinds.get(kind);
}

type KindSource = (ks: KubeState) => void;
const sources: KindSource[] = [];

/** A function that registers kinds defined by objects in the cluster (e.g. Crossplane XRDs). */
export function registerKindSource(fn: KindSource): void {
  if (!sources.includes(fn)) sources.push(fn);
}

export function syncKinds(ks: KubeState): void {
  for (const fn of sources) fn(ks);
}

export type Controller = (host: SimState, ks: KubeState, now: number) => void;
const controllers: Controller[] = [];

export function registerController(fn: Controller): void {
  if (!controllers.includes(fn)) controllers.push(fn);
}

export function runExtensions(host: SimState, ks: KubeState, now: number): void {
  for (const c of controllers) c(host, ks, now);
}

/** A container about to start: return an outcome to stop it (a broken control-plane command), or undefined. */
export type StartCheck = (host: SimState, ks: KubeState, pod: KObj, container: J, now: number) => { exitCode: number; logs: string[] } | undefined;
const startChecks: StartCheck[] = [];

export function registerStartCheck(fn: StartCheck): void {
  if (!startChecks.includes(fn)) startChecks.push(fn);
}

export function runStartChecks(host: SimState, ks: KubeState, pod: KObj, container: J, now: number): { exitCode: number; logs: string[] } | undefined {
  for (const c of startChecks) {
    const r = c(host, ks, pod, container, now);
    if (r) return r;
  }
  return undefined;
}

/**
 * What a container's process does when a simulator plays it itself (an image build, a pipeline step): `logs` appear
 * at their offset (`at`, in ms after the start), the process exits at `exitAt` or runs on until the simulator ends it.
 */
export interface ProgramOutcome {
  logs: { at: number; text: string }[];
  exitAt?: number;
  exitCode?: number;
  /** Ports it listens on, and when it starts to answer there (a model server loads its weights first). */
  listen?: number[];
  answersFrom?: number;
}
export type ContainerProgram = (host: SimState, ks: KubeState, pod: KObj, container: J, now: number) => ProgramOutcome | undefined;
const programs: ContainerProgram[] = [];

export function registerContainerProgram(fn: ContainerProgram): void {
  if (!programs.includes(fn)) programs.push(fn);
}

export function containerProgram(host: SimState, ks: KubeState, pod: KObj, container: J, now: number): ProgramOutcome | undefined {
  for (const p of programs) {
    const r = p(host, ks, pod, container, now);
    if (r) return r;
  }
  return undefined;
}

/** May this pod pull this image? Return the registry's error to refuse. */
export type PullCheck = (ks: KubeState, pod: KObj, image: string) => string | undefined;
const pullChecks: PullCheck[] = [];

export function registerPullCheck(fn: PullCheck): void {
  if (!pullChecks.includes(fn)) pullChecks.push(fn);
}

export function pullRefused(ks: KubeState, pod: KObj, image: string): string | null {
  for (const c of pullChecks) {
    const r = c(ks, pod, image);
    if (r) return r;
  }
  return null;
}

/**
 * Waiting commands (`rollout status`, `start-build --wait`) inside a pipeline step: the step runs in the middle of a
 * controller tick, so time can't pass there. The command says what it waits for and the step stays open until it is so.
 */
export interface StepWait {
  kind: string;
  namespace: string;
  name: string;
  /** `kubectl wait`: the object's kind, the `--for` text and the moment it gives up. */
  resource?: string;
  for?: string;
  until?: number;
}
let waits: StepWait[] | undefined;

/** Run `fn` with waiting commands deferred, and return what they wait for. */
export function collectWaits(fn: () => void): StepWait[] {
  const before = waits;
  waits = [];
  try {
    fn();
    return waits;
  } finally {
    waits = before;
  }
}

/** True when the wait was taken over by the step (the command prints its first line and returns). */
export function deferWait(w: StepWait): boolean {
  if (!waits) return false;
  waits.push(w);
  return true;
}

/** A container about to be created: return a waiting reason and message to hold it (CreateContainerConfigError...). */
export type ContainerGate = (host: SimState, ks: KubeState, pod: KObj, container: J, image: import('./types').AppSpec) => { reason: string; message: string } | undefined;
const gates: ContainerGate[] = [];

export function registerContainerGate(fn: ContainerGate): void {
  if (!gates.includes(fn)) gates.push(fn);
}

export function runContainerGates(host: SimState, ks: KubeState, pod: KObj, container: J, image: import('./types').AppSpec): { reason: string; message: string } | undefined {
  for (const g of gates) {
    const r = g(host, ks, pod, container, image);
    if (r) return r;
  }
  return undefined;
}

/** An admission request as policies see it. */
export interface AdmissionRequest {
  operation: 'CREATE' | 'UPDATE';
  obj: J;
  old?: J;
  user: string;
  /** The requester's groups (absent for controllers). */
  groups?: string[];
}

/** What an admission plugin decides: deny (with how kubectl reports it) and/or warnings. */
export interface AdmissionVerdict {
  /** Webhook: an admission webhook's own message (`admission webhook "…" denied the request: …`). */
  deny?: { message: string; reason: 'Invalid' | 'Forbidden' | 'Webhook'; /** Refused before the pod got its random suffix: the message names it `web-5d8f7c-`. */ unnamed?: boolean };
  warnings?: string[];
}

/** Who sends the request being served (admission plugins ask); kubectl sets it for one command. */
let requesting: { user: string; groups?: string[] } = { user: 'kubernetes-admin' };
export const requester = () => requesting;
export function setRequester(id?: { user: string; groups?: string[] }): void {
  requesting = id ?? { user: 'kubernetes-admin' };
}

/**
 * A Kubernetes distribution with its own logins and commands (OpenShift). `session` is who the kubeconfig's
 * current user is; `command` may answer a subcommand (config, version, `oc`'s own) instead of the kubectl one.
 */
export interface Distribution {
  is: (ks: KubeState) => boolean;
  session: (ctx: import('../shell/types').CommandContext, ks: KubeState, args: string[]) => import('./rbac').Identity;
  command: (k: import('./cli/common').KCtx, sub: string, args: string[], tool: 'kubectl' | 'oc') => number | undefined;
  /** Who a `--token` belongs to, when it is one of the distribution's own. */
  token?: (ks: KubeState, token: string | undefined, now: number) => import('./rbac').Identity | undefined;
  /** Commands that work before a login. */
  open: (sub: string, args: string[]) => boolean;
}
const distributions: Distribution[] = [];

export function registerDistribution(d: Distribution): void {
  if (!distributions.includes(d)) distributions.push(d);
}

export const distributionOf = (ks: KubeState): Distribution | undefined => distributions.find((d) => d.is(ks));

export type AdmissionHook = (ks: KubeState, req: AdmissionRequest) => AdmissionVerdict | undefined;
const mutatingHooks: AdmissionHook[] = [];
const admissionHooks: AdmissionHook[] = [];

/** Mutating plugins (LimitRanger) run first and may change `req.obj`; validating ones see the result. */
export function registerAdmission(fn: AdmissionHook, kind: 'validating' | 'mutating' = 'validating'): void {
  const list = kind === 'mutating' ? mutatingHooks : admissionHooks;
  if (!list.includes(fn)) list.push(fn);
}

/** Every admission plugin's verdict: the first denial wins, warnings add up. */
export function runAdmission(ks: KubeState, req: AdmissionRequest): AdmissionVerdict {
  const warnings: string[] = [];
  for (const h of [...mutatingHooks, ...admissionHooks]) {
    const v = h(ks, req);
    if (!v) continue;
    warnings.push(...(v.warnings ?? []));
    if (v.deny) return { deny: v.deny, warnings };
  }
  return warnings.length ? { warnings } : {};
}

/**
 * A program in a pod with its own HTTP API (argocd-server): it answers the whole request (method, body,
 * headers, cookies) instead of the image's static routes. Return undefined to let the pod answer as usual.
 */
export type PodWeb = (host: SimState, ks: KubeState, pod: KObj, port: number, req: import('../net').Request, opts: import('../net').RequestOptions) => import('../net').HttpResult | undefined;
const podWebs: PodWeb[] = [];

export function registerPodWeb(fn: PodWeb): void {
  if (!podWebs.includes(fn)) podWebs.push(fn);
}

export function podWeb(host: SimState, ks: KubeState, pod: KObj, port: number, req: import('../net').Request, opts: import('../net').RequestOptions): import('../net').HttpResult | undefined {
  for (const w of podWebs) {
    const r = w(host, ks, pod, port, req, opts);
    if (r) return r;
  }
  return undefined;
}

/** Resource types a distribution really has, but that are not simulated (asked before "doesn't have a resource type"). */
const unsimulated: { crd: string; words: Record<string, string> }[] = [];
/** `crd`: a type only that distribution serves, so the words count on its clusters alone. */
export const registerUnsimulatedKinds = (crd: string, words: Record<string, string>) => void unsimulated.push({ crd, words });
export const unsimulatedKind = (word: string, installed: string[]) => unsimulated.find((u) => installed.includes(u.crd))?.words[word.toLowerCase().split('.')[0]];

/** The external metrics API (KEDA's metrics server): the value of an HPA's external metric, or the error the HPA reports. */
export type ExternalMetrics = (host: SimState, ks: KubeState, hpa: KObj, metric: J, now: number) => { value: number } | { error: string } | undefined;
const externals: ExternalMetrics[] = [];

export function registerExternalMetrics(fn: ExternalMetrics): void {
  if (!externals.includes(fn)) externals.push(fn);
}

export function externalMetric(host: SimState, ks: KubeState, hpa: KObj, metric: J, now: number): { value: number } | { error: string } {
  for (const e of externals) {
    const r = e(host, ks, hpa, metric, now);
    if (r) return r;
  }
  return { error: 'unable to fetch metrics from external metrics API: the server could not find the requested resource (get ' + metric.name + '.external.metrics.k8s.io)' };
}
