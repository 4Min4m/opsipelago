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
}

/** What an admission plugin decides: deny (with how kubectl reports it) and/or warnings. */
export interface AdmissionVerdict {
  /** Webhook: an admission webhook's own message (`admission webhook "…" denied the request: …`). */
  deny?: { message: string; reason: 'Invalid' | 'Forbidden' | 'Webhook' };
  warnings?: string[];
}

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
