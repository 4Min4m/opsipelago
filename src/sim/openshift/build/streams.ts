/**
 * Image streams and the integrated registry: `image-registry.openshift-image-registry.svc:5000/PROJECT/NAME`.
 * A stream's status keeps every image its tags pointed at (newest first). The images themselves are AppSpecs in
 * `ks.images`, under the registry's digest reference.
 */
import { getObj, iso, listObjs, newMeta, putObj, uid } from '../../kube/cluster';
import { registerImageSource, resolveImage, fullRef, type PullResult } from '../../kube/images';
import { registerPullCheck } from '../../kube/extensions';
import { allowed } from '../../kube/rbac';
import type { AppSpec, J, KObj, KubeState } from '../../kube/types';

export const REGISTRY = 'image-registry.openshift-image-registry.svc:5000';
export const repoOf = (ns: string, name: string) => `${REGISTRY}/${ns}/${name}`;
/** 64 hex digits from a seed (an image id). */
export const digestOf = (seed: string) => (uid(`image-${seed}`) + uid(`image2-${seed}`)).replace(/-/g, '').slice(0, 64);

export interface TagItem {
  created: string;
  dockerImageReference: string;
  generation: number;
  image: string;
}

/** "shop:prod" → name and tag (default `latest`). */
export function splitTag(s: string): [string, string] {
  const [name, tag = 'latest'] = s.split(':');
  return [name, tag];
}

export function tagItems(ks: KubeState, ns: string, name: string, tag: string): TagItem[] {
  const is = getObj(ks, 'ImageStream', ns, name);
  return ((is?.status?.tags ?? []) as J[]).find((t) => t.tag === tag)?.items ?? [];
}

/** What a tag points at now. */
export function latestImage(ks: KubeState, ns: string, ref: string): TagItem | undefined {
  const [name, tag] = splitTag(ref);
  return tagItems(ks, ns, name, tag)[0];
}

export function newStream(ks: KubeState, now: number, ns: string, name: string, extra: { labels?: Record<string, string>; annotations?: Record<string, string> } = {}): KObj {
  const o: KObj = { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: newMeta(ks, now, name, ns, { generation: 1, ...extra }), spec: { lookupPolicy: { local: false } }, status: { dockerImageRepository: repoOf(ns, name) } };
  putObj(ks, o);
  return o;
}

/** A tag moves to an image: a new entry on top of its history (the same image again changes nothing). */
export function moveTag(is: KObj, now: number, tag: string, ref: string, image: string): boolean {
  is.status = { ...(is.status ?? {}), dockerImageRepository: repoOf(is.metadata.namespace!, is.metadata.name) };
  const tags = (is.status.tags ??= []) as J[];
  let t = tags.find((x) => x.tag === tag);
  if (!t) {
    tags.push((t = { tag, items: [] }));
    tags.sort((a, b) => (a.tag < b.tag ? -1 : 1));
  }
  delete t.conditions;
  if (t.items[0]?.image === image && t.items[0]?.dockerImageReference === ref) return false;
  is.metadata.generation = (is.metadata.generation ?? 1) + 1;
  t.items.unshift({ created: iso(now), dockerImageReference: ref, generation: is.metadata.generation, image });
  return true;
}

export function setSpecTag(is: KObj, tag: string, from: J, extra: J = {}): void {
  const spec = (is.spec ??= {}) as J;
  const tags = ((spec.tags ??= []) as J[]).filter((t) => t.name !== tag);
  tags.push({ annotations: null, from, generation: (is.metadata.generation ?? 1) + 1, importPolicy: { importMode: 'Legacy' }, name: tag, referencePolicy: { type: 'Source' }, ...extra });
  spec.tags = tags.sort((a, b) => (a.name < b.name ? -1 : 1));
}

/** Import a tag from an outside registry: the digest it has there right now. */
export function importTag(ks: KubeState, now: number, is: KObj, tag: string, from: string): { ok: true } | { ok: false; message: string } {
  const r = resolveImage(ks, from);
  const status = (is.status ??= {}) as J;
  if (!r.ok) {
    const message = /denied|authoriz/.test(r.message) ? 'you may not have access to the container image' : 'dockerimage.image.openshift.io "' + from + '" not found';
    const tags = (status.tags ??= []) as J[];
    let t = tags.find((x) => x.tag === tag);
    if (!t) tags.push((t = { tag, items: null }));
    t.conditions = [{ type: 'ImportSuccess', status: 'False', reason: 'NotFound', message, lastTransitionTime: iso(now), generation: is.metadata.generation ?? 1 }];
    return { ok: false, message };
  }
  const repo = fullRef(from).replace(/@sha256.*$/, '').replace(/:[^:/]+$/, '');
  const given = /@(sha256:[0-9a-f]+)$/.exec(from)?.[1];
  const id = given ?? `sha256:${digestOf(from)}`;
  (ks.openshift!.imported ??= {})[`${repo}@${id}`] = from;
  moveTag(is, now, tag, `${repo}@${id}`, id);
  return { ok: true };
}

/** What a workload's image is set to for a tag: the image by digest (an imported image keeps its own name). */
export const pullSpec = (ks: KubeState, item: TagItem) => ks.openshift?.imported?.[item.dockerImageReference] ?? item.dockerImageReference;

export function storeImage(ks: KubeState, ns: string, name: string, id: string, app: AppSpec): string {
  const ref = `${repoOf(ns, name)}@${id}`;
  ks.images[ref] = app;
  return ref;
}

// ------------------------------------------------------------------ pulling

function parse(ref: string): { ns: string; name: string; tag?: string; id?: string } | undefined {
  if (!ref.startsWith(`${REGISTRY}/`)) return undefined;
  const m = /^([^/]+)\/([^/@:]+)(?::([^@]+))?(?:@(sha256:[0-9a-f]+))?$/.exec(ref.slice(REGISTRY.length + 1));
  return m ? { ns: m[1], name: m[2], tag: m[3] ?? (m[4] ? undefined : 'latest'), id: m[4] } : undefined;
}

const cannot = (ref: string, what: string, why: string) => `initializing source docker://${ref}: reading manifest ${what} in ${ref.replace(/(:[^:/@]+)?(@sha256:.*)?$/, '')}: ${why}`;

function resolve(ks: KubeState, ref: string): PullResult | undefined {
  if (!ks.openshift) return undefined;
  const known = ks.openshift.imported?.[ref];
  if (known && known !== ref) return resolveImage(ks, known);
  const p = parse(ref);
  if (!p) return undefined;
  const is = getObj(ks, 'ImageStream', p.ns, p.name);
  const items = p.tag ? tagItems(ks, p.ns, p.name, p.tag) : ((is?.status?.tags ?? []) as J[]).flatMap((t) => (t.items ?? []) as TagItem[]).filter((i) => i.image === p.id);
  if (p.id && ks.images[ref]) return { ok: true, image: { spec: ks.images[ref], size: 214_310_027 } };
  const item = items[0];
  if (!item) return { ok: false, message: cannot(ref, p.tag ?? p.id!, is ? 'manifest unknown' : 'name unknown') };
  if (item.dockerImageReference === ref) return { ok: false, message: cannot(ref, p.id ?? '', 'manifest unknown') };
  return resolveImage(ks, item.dockerImageReference);
}

/** Every project's images are private to it: a pod's service account needs `get imagestreams/layers` there. */
function mayPull(ks: KubeState, pod: KObj, ref: string): string | undefined {
  if (!ks.openshift) return undefined;
  const p = parse(ref);
  if (!p || p.ns === 'openshift') return undefined;
  const ns = pod.metadata.namespace!;
  const sa = pod.spec.serviceAccountName ?? 'default';
  const ok = allowed(ks, { user: `system:serviceaccount:${ns}:${sa}`, groups: ['system:serviceaccounts', `system:serviceaccounts:${ns}`, 'system:authenticated'] }, { verb: 'get', resource: 'imagestreams/layers', group: 'image.openshift.io', namespace: p.ns, name: p.name });
  return ok ? undefined : cannot(ref, p.tag ?? p.id!, 'authentication required');
}

// ------------------------------------------------------------------ controllers

/** Tags declared in a stream's spec: imports from registries, and tags that follow another tag. */
export function streamController(ks: KubeState, now: number): void {
  for (const is of listObjs(ks, 'ImageStream')) {
    const ns = is.metadata.namespace!;
    if (!is.status?.dockerImageRepository) is.status = { ...(is.status ?? {}), dockerImageRepository: repoOf(ns, is.metadata.name) };
    for (const t of (is.spec?.tags ?? []) as J[]) {
      if (!t.from) continue;
      const have = tagItems(ks, ns, is.metadata.name, t.name)[0];
      const st = ((is.status!.tags ?? []) as J[]).find((x) => x.tag === t.name);
      if (t.from.kind === 'DockerImage') {
        const failed = st?.conditions?.[0]?.status === 'False';
        const other = have && ks.openshift!.imported?.[have.dockerImageReference] !== t.from.name;
        const wait = failed && now - Date.parse(st!.conditions[0].lastTransitionTime) < 60_000;
        if ((!have || other) && !wait) importTag(ks, now, is, t.name, t.from.name);
      } else if (t.from.kind === 'ImageStreamTag') {
        const src = latestImage(ks, t.from.namespace ?? ns, t.from.name);
        if (src && src.image !== have?.image) moveTag(is, now, t.name, src.dockerImageReference, src.image);
      }
    }
  }
}

export const TRIGGERS = 'image.openshift.io/triggers';

export interface ImageTrigger {
  from: { kind: string; name: string; namespace?: string };
  fieldPath: string;
  paused?: boolean | string;
}

export function triggersOf(o: KObj): ImageTrigger[] {
  try {
    return JSON.parse(o.metadata.annotations?.[TRIGGERS] ?? '[]') as ImageTrigger[];
  } catch {
    return [];
  }
}

export const triggerContainer = (t: ImageTrigger) => /@\.name==\\?["']([^"'\\]+)\\?["']/.exec(t.fieldPath)?.[1];

/** The image trigger controller: a workload that follows a tag gets the tag's new image, which rolls it out. */
export function imageTriggerController(ks: KubeState): void {
  for (const kind of ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob']) {
    for (const o of listObjs(ks, kind)) {
      if (!o.metadata.annotations?.[TRIGGERS] || o.spec.paused) continue;
      const spec: J = kind === 'CronJob' ? o.spec.jobTemplate.spec.template.spec : o.spec.template.spec;
      for (const t of triggersOf(o)) {
        if (t.paused === true || t.paused === 'true') continue;
        const item = latestImage(ks, t.from.namespace ?? o.metadata.namespace!, t.from.name);
        const c = ((spec.containers ?? []) as J[]).find((x) => x.name === triggerContainer(t));
        if (!item || !c) continue;
        const image = pullSpec(ks, item);
        if (c.image === image) continue;
        c.image = image;
        o.metadata.generation = (o.metadata.generation ?? 1) + 1;
      }
    }
  }
}

/** A tag's image by hand (`oc tag`): the destination stream, made when it is missing. */
export function pointTag(ks: KubeState, now: number, ns: string, ref: string, item: { dockerImageReference: string; image: string }, from: J, extra: J = {}): void {
  const [name, tag] = splitTag(ref);
  const is = getObj(ks, 'ImageStream', ns, name) ?? newStream(ks, now, ns, name);
  setSpecTag(is, tag, from, extra);
  moveTag(is, now, tag, item.dockerImageReference, item.image);
}

let wired = false;
export function wireStreams(): void {
  if (wired) return;
  wired = true;
  registerImageSource(resolve);
  registerPullCheck(mayPull);
}

