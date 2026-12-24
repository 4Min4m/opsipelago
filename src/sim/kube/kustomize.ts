/**
 * Kustomize (as built into kubectl: `kubectl kustomize DIR`, `kubectl apply -k DIR`). A
 * kustomization.yaml lists resources (files or directories with their own kustomization — bases),
 * generators (configMapGenerator, secretGenerator) and transformations applied to everything it
 * collected: namespace, namePrefix/nameSuffix, labels, commonAnnotations, images, replicas and patches
 * (strategic merge or JSON 6902). Renamed ConfigMaps, Secrets and other objects are updated wherever
 * workloads refer to them.
 */
import { parse as parseYaml, parseAllDocuments, stringify } from 'yaml';
import { sha256 } from '../commands/linux/hash';
import { utf8 } from '../git/sha1';
import { joinPath, normalize, resolvePath } from '../vfs/path';
import type { CommandDef } from '../shell/types';
import type { Vfs } from '../vfs/vfs';
import { ATOMIC_LISTS, jsonPatch } from './cli/patch';
import { infoOf } from './cluster';
import type { J } from './types';

export class KustomizeError extends Error {}

const FILES = ['kustomization.yaml', 'kustomization.yml', 'Kustomization'];
const KNOWN = new Set([
  'apiVersion', 'kind', 'resources', 'bases', 'namespace', 'namePrefix', 'nameSuffix', 'commonLabels', 'labels', 'commonAnnotations',
  'images', 'replicas', 'patches', 'patchesStrategicMerge', 'patchesJson6902', 'configMapGenerator', 'secretGenerator', 'generatorOptions', 'components', 'metadata',
]);

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));
const id = (o: J) => `${o.kind}.${o.apiVersion?.includes('/') ? o.apiVersion.split('/').reverse().join('.') : `${o.apiVersion ?? 'v1'}`}/${o.metadata?.name}.${o.metadata?.namespace ?? '[noNs]'}`;
const namespaced = (kind: string) => infoOf(kind)?.namespaced ?? !['Namespace', 'ClusterRole', 'ClusterRoleBinding', 'PersistentVolume', 'StorageClass', 'CustomResourceDefinition', 'IngressClass', 'PriorityClass', 'Node'].includes(kind);

/** Kustomize's content hash suffix (sha256 of the object's data, first 10 hex digits, some letters swapped). */
function hashSuffix(o: J): string {
  const data = Object.fromEntries(Object.entries(o.data ?? {}).sort(([a], [b]) => (a < b ? -1 : 1)));
  const content = JSON.stringify({ data, kind: o.kind, name: o.metadata.name, ...(o.type ? { type: o.type } : {}) });
  return sha256(utf8(content))
    .slice(0, 10)
    .replace(/[013ae]/g, (c) => ({ '0': 'g', '1': 'h', '3': 'k', a: 'm', e: 't' })[c]!);
}

interface Res {
  obj: J;
  /** Name before this build's renames (patches and references use it). */
  orig: string;
  /** Generated objects get a hash suffix at the end (unless disabled). */
  hash?: boolean;
}

/** Workload pod specs, where references live. */
function podSpecs(o: J): J[] {
  if (o.kind === 'Pod') return [o.spec];
  if (o.kind === 'CronJob') return [o.spec?.jobTemplate?.spec?.template?.spec].filter(Boolean);
  return [o.spec?.template?.spec].filter(Boolean);
}

/** Rename references to ConfigMaps, Secrets, ServiceAccounts and PVCs (and Services in Ingresses). */
function fixReferences(all: Res[], renames: Map<string, string>): void {
  const ref = (kind: string, name: string | undefined) => (name !== undefined && renames.has(`${kind}/${name}`) ? renames.get(`${kind}/${name}`)! : name);
  for (const { obj } of all) {
    for (const spec of podSpecs(obj)) {
      if (spec.serviceAccountName) spec.serviceAccountName = ref('ServiceAccount', spec.serviceAccountName);
      for (const v of spec.volumes ?? []) {
        if (v.configMap) v.configMap.name = ref('ConfigMap', v.configMap.name);
        if (v.secret) v.secret.secretName = ref('Secret', v.secret.secretName);
        if (v.persistentVolumeClaim) v.persistentVolumeClaim.claimName = ref('PersistentVolumeClaim', v.persistentVolumeClaim.claimName);
        for (const src of v.projected?.sources ?? []) {
          if (src.configMap) src.configMap.name = ref('ConfigMap', src.configMap.name);
          if (src.secret) src.secret.name = ref('Secret', src.secret.name);
        }
      }
      for (const c of [...(spec.containers ?? []), ...(spec.initContainers ?? [])]) {
        for (const e of c.env ?? []) {
          if (e.valueFrom?.configMapKeyRef) e.valueFrom.configMapKeyRef.name = ref('ConfigMap', e.valueFrom.configMapKeyRef.name);
          if (e.valueFrom?.secretKeyRef) e.valueFrom.secretKeyRef.name = ref('Secret', e.valueFrom.secretKeyRef.name);
        }
        for (const e of c.envFrom ?? []) {
          if (e.configMapRef) e.configMapRef.name = ref('ConfigMap', e.configMapRef.name);
          if (e.secretRef) e.secretRef.name = ref('Secret', e.secretRef.name);
        }
      }
      for (const s of spec.imagePullSecrets ?? []) s.name = ref('Secret', s.name);
    }
    if (obj.kind === 'Ingress') {
      for (const rule of obj.spec?.rules ?? []) for (const p of rule.http?.paths ?? []) if (p.backend?.service) p.backend.service.name = ref('Service', p.backend.service.name);
      for (const t of obj.spec?.tls ?? []) t.secretName = ref('Secret', t.secretName);
    }
    if ((obj.kind === 'RoleBinding' || obj.kind === 'ClusterRoleBinding') && obj.roleRef) obj.roleRef.name = ref(obj.roleRef.kind, obj.roleRef.name);
    for (const s of obj.subjects ?? []) if (s.kind === 'ServiceAccount') s.name = ref('ServiceAccount', s.name);
    if (obj.kind === 'HorizontalPodAutoscaler' && obj.spec?.scaleTargetRef) obj.spec.scaleTargetRef.name = ref(obj.spec.scaleTargetRef.kind, obj.spec.scaleTargetRef.name);
  }
}

function setLabels(o: J, pairs: Record<string, string>, selectors: boolean): void {
  o.metadata.labels = { ...(o.metadata.labels ?? {}), ...pairs };
  if (!selectors) return;
  const withTemplate = ['Deployment', 'StatefulSet', 'DaemonSet', 'ReplicaSet', 'Job'];
  if (withTemplate.includes(o.kind)) {
    o.spec ??= {};
    if (o.kind !== 'Job') o.spec.selector = { ...(o.spec.selector ?? {}), matchLabels: { ...(o.spec.selector?.matchLabels ?? {}), ...pairs } };
    o.spec.template ??= {};
    o.spec.template.metadata = { ...(o.spec.template.metadata ?? {}), labels: { ...(o.spec.template.metadata?.labels ?? {}), ...pairs } };
  }
  if (o.kind === 'CronJob' && o.spec?.jobTemplate?.spec?.template) {
    const t = o.spec.jobTemplate.spec.template;
    t.metadata = { ...(t.metadata ?? {}), labels: { ...(t.metadata?.labels ?? {}), ...pairs } };
  }
  if (o.kind === 'Service') o.spec = { ...(o.spec ?? {}), selector: { ...(o.spec?.selector ?? {}), ...pairs } };
  if (o.kind === 'PodDisruptionBudget' || o.kind === 'NetworkPolicy') {
    const key = o.kind === 'NetworkPolicy' ? 'podSelector' : 'selector';
    o.spec ??= {};
    o.spec[key] = { ...(o.spec[key] ?? {}), matchLabels: { ...(o.spec[key]?.matchLabels ?? {}), ...pairs } };
  }
}

function setImage(o: J, img: { name: string; newName?: string; newTag?: string; digest?: string }): void {
  for (const spec of podSpecs(o)) {
    for (const c of [...(spec.containers ?? []), ...(spec.initContainers ?? [])]) {
      const image = String(c.image ?? '');
      const at = image.indexOf('@');
      const base = at >= 0 ? image.slice(0, at) : image.replace(/:[^:/]+$/, '');
      if (base !== img.name) continue;
      const tag = at >= 0 ? '' : image.slice(base.length);
      const name = img.newName ?? base;
      c.image = img.digest ? `${name}@${img.digest}` : img.newTag !== undefined ? `${name}:${img.newTag}` : `${name}${tag}`;
    }
  }
}

/** Data of a generator entry (literals, files, envs), as kubectl create configmap would build it. */
function generatorData(vfs: Vfs, dir: string, g: J, rel: (p: string) => string): Record<string, string> {
  const data: Record<string, string> = {};
  for (const l of g.literals ?? []) {
    const eq = String(l).indexOf('=');
    if (eq <= 0) throw new KustomizeError(`Error: invalid literal "${l}": must be in the form KEY=VALUE`);
    data[String(l).slice(0, eq)] = String(l).slice(eq + 1).replace(/^"(.*)"$/, '$1');
  }
  for (const f of g.files ?? []) {
    const eq = String(f).indexOf('=');
    const key = eq > 0 ? String(f).slice(0, eq) : String(f).split('/').pop()!;
    const path = eq > 0 ? String(f).slice(eq + 1) : String(f);
    data[key] = readOrFail(vfs, joinPath(dir, path), rel(path));
  }
  for (const e of [...(g.envs ?? []), ...(g.env ? [g.env] : [])]) {
    for (const line of readOrFail(vfs, joinPath(dir, e), rel(e)).split('\n')) {
      const t = line.trim();
      if (!t || t.startsWith('#')) continue;
      const eq = t.indexOf('=');
      if (eq > 0) data[t.slice(0, eq)] = t.slice(eq + 1);
    }
  }
  return data;
}

function readOrFail(vfs: Vfs, path: string, shown: string): string {
  try {
    return vfs.readFile(path);
  } catch {
    throw new KustomizeError(`Error: ${shown}: evalsymlink failure on '${path}' : lstat ${path}: no such file or directory`);
  }
}

function strategicPatch(target: J, patch: J): J {
  // Lists of objects merge by their key (name, or mountPath / containerPort); others replace.
  const keyed = (list: J[]) => list.every((x) => x && typeof x === 'object' && ('name' in x || 'mountPath' in x || 'containerPort' in x));
  const keyOf = (x: J) => x.name ?? x.mountPath ?? x.containerPort;
  const merge = (t: J, p: J): J => {
    if (Array.isArray(p) && Array.isArray(t) && keyed(p) && keyed(t)) {
      const out = [...t];
      for (const item of p) {
        const i = out.findIndex((x) => keyOf(x) === keyOf(item));
        if (item.$patch === 'delete') {
          if (i >= 0) out.splice(i, 1);
        } else if (i >= 0) out[i] = merge(out[i], item);
        else out.push(item);
      }
      return out;
    }
    if (p === null || typeof p !== 'object' || Array.isArray(p)) return p;
    const out: J = t && typeof t === 'object' && !Array.isArray(t) ? { ...t } : {};
    for (const [k, v] of Object.entries(p)) {
      if (v === null) delete out[k];
      else if (k !== '$patch') out[k] = ATOMIC_LISTS.has(k) ? v : merge(out[k], v);
    }
    return out;
  };
  return merge(target, patch);
}

interface Target {
  kind?: string;
  name?: string;
  namespace?: string;
  group?: string;
  version?: string;
  labelSelector?: string;
}

function matches(r: Res, t: Target): boolean {
  if (t.kind && r.obj.kind !== t.kind) return false;
  if (t.name && !new RegExp(`^${t.name}$`).test(r.orig) && !new RegExp(`^${t.name}$`).test(r.obj.metadata.name)) return false;
  if (t.namespace && r.obj.metadata.namespace !== t.namespace) return false;
  if (t.labelSelector) {
    for (const part of t.labelSelector.split(',')) {
      const [k, v] = part.split('=');
      if (r.obj.metadata.labels?.[k.trim()] !== v?.trim()) return false;
    }
  }
  return true;
}

function applyPatch(all: Res[], text: string, target: Target | undefined, where: string): void {
  let parsed: J;
  try {
    parsed = parseYaml(text);
  } catch (e) {
    throw new KustomizeError(`Error: trouble configuring builtin PatchTransformer with config: \`${where}\`: ${(e as Error).message.split('\n')[0]}`);
  }
  if (Array.isArray(parsed)) {
    // JSON 6902: needs a target.
    if (!target) throw new KustomizeError('Error: trouble configuring builtin PatchTransformer: must specify a target for JSON patch');
    const hits = all.filter((r) => matches(r, target));
    if (!hits.length) throw new KustomizeError(`Error: no resource matches the target of the patch ${where}`);
    for (const r of hits) r.obj = jsonPatch(r.obj, parsed);
    return;
  }
  for (const doc of parseAllDocuments(text).map((d) => d.toJS())) {
    if (!doc) continue;
    const t: Target = target ?? { kind: doc.kind, name: doc.metadata?.name, namespace: doc.metadata?.namespace };
    const hits = all.filter((r) => matches(r, t));
    if (!hits.length) {
      const want = `${doc.kind}.${doc.apiVersion?.includes('/') ? doc.apiVersion.split('/').reverse().join('.') : doc.apiVersion}/${doc.metadata?.name}.${doc.metadata?.namespace ?? '[noNs]'}`;
      throw new KustomizeError(`Error: no resource matches strategic merge patch "${want}": no matches for Id ${want}; failed to find unique target for patch ${want}`);
    }
    for (const r of hits) {
      const patch = clone(doc);
      if (target) {
        delete patch.metadata;
        delete patch.kind;
        delete patch.apiVersion;
      } else if (patch.metadata) {
        patch.metadata = { ...patch.metadata };
        delete patch.metadata.name;
        delete patch.metadata.namespace;
      }
      r.obj = strategicPatch(r.obj, patch);
    }
  }
}

/** Build a kustomization directory into resources (in kustomize's output order). */
export function kustomizeBuild(vfs: Vfs, dir: string, depth = 0): J[] {
  return build(vfs, normalize(dir), depth).map((r) => r.obj);
}

function build(vfs: Vfs, dir: string, depth: number): Res[] {
  if (depth > 10) throw new KustomizeError(`Error: cycle detected: candidate root '${dir}' contains visited root`);
  const file = FILES.find((f) => vfs.exists(joinPath(dir, f)));
  if (!vfs.exists(dir) || !vfs.isDir(dir)) throw new KustomizeError(`Error: must build at directory: not a valid directory: evalsymlink failure on '${dir}' : lstat ${dir}: no such file or directory`);
  if (!file) throw new KustomizeError(`Error: unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '${dir}'`);
  let k: J;
  try {
    k = parseYaml(vfs.readFile(joinPath(dir, file))) ?? {};
  } catch (e) {
    throw new KustomizeError(`Error: invalid Kustomization: ${(e as Error).message.split('\n')[0]}`);
  }
  const unknown = Object.keys(k).find((key) => !KNOWN.has(key));
  if (unknown) throw new KustomizeError(`Error: invalid Kustomization: json: unknown field "${unknown}"`);
  if (k.components?.length) throw new KustomizeError('opsipelago: kustomize components are not simulated');
  const rel = (p: string) => p;
  // ---- resources (files, or directories = bases built first)
  let all: Res[] = [];
  for (const r of [...(k.resources ?? []), ...(k.bases ?? [])]) {
    const path = normalize(joinPath(dir, String(r)));
    if (/^https?:\/\/|^github\.com\//.test(String(r))) throw new KustomizeError(`opsipelago: remote resources (${r}) are not simulated (no network): copy them into a directory`);
    if (vfs.exists(path) && vfs.isDir(path)) {
      all.push(...build(vfs, path, depth + 1).map((x) => ({ obj: x.obj, orig: x.obj.metadata.name, hash: x.hash })));
      continue;
    }
    if (!vfs.exists(path)) throw new KustomizeError(`Error: accumulating resources: accumulation err='accumulating resources from '${r}': open ${path}: no such file or directory': must build at directory: not a valid directory: evalsymlink failure on '${path}' : lstat ${path}: no such file or directory`);
    for (const d of parseAllDocuments(vfs.readFile(path))) {
      const o = d.toJS();
      if (!o) continue;
      if (o.kind === 'List') for (const it of o.items ?? []) all.push({ obj: it, orig: it.metadata?.name });
      else {
        if (!o.kind || !o.metadata?.name) throw new KustomizeError(`Error: accumulating resources: accumulation err='accumulating resources from '${r}': missing metadata.name in object {map[${o.kind ? `kind:${o.kind}` : ''}]}`);
        all.push({ obj: o, orig: o.metadata.name });
      }
    }
  }
  // Duplicates are an error (same kind, name and namespace).
  const seen = new Set<string>();
  for (const r of all) {
    const key = id(r.obj);
    if (seen.has(key)) throw new KustomizeError(`Error: accumulating resources: may not add resource with an already registered id: ${key}`);
    seen.add(key);
  }
  // ---- generators
  const opts = k.generatorOptions ?? {};
  for (const [kind, list] of [['ConfigMap', k.configMapGenerator ?? []], ['Secret', k.secretGenerator ?? []]] as const) {
    for (const g of list as J[]) {
      if (!g.name) throw new KustomizeError(`Error: a ${kind === 'ConfigMap' ? 'configMapGenerator' : 'secretGenerator'} entry needs a name`);
      const data = generatorData(vfs, dir, g, rel);
      const behavior = g.behavior ?? 'create';
      const existing = all.find((r) => r.obj.kind === kind && r.orig === g.name && (!g.namespace || r.obj.metadata.namespace === g.namespace));
      const encoded = kind === 'Secret' ? Object.fromEntries(Object.entries(data).map(([key, v]) => [key, btoa(unescape(encodeURIComponent(v)))])) : data;
      const disable = g.options?.disableNameSuffixHash ?? opts.disableNameSuffixHash ?? false;
      const labels = { ...(opts.labels ?? {}), ...(g.options?.labels ?? {}) };
      const annotations = { ...(opts.annotations ?? {}), ...(g.options?.annotations ?? {}) };
      if (behavior === 'merge' || behavior === 'replace') {
        if (!existing) throw new KustomizeError(`Error: merging from generator &{${g.name}}: id resid.ResId{Gvk:resid.Gvk{Group:"", Version:"v1", Kind:"${kind}"}, Name:"${g.name}", Namespace:""} does not exist; cannot merge or replace`);
        existing.obj.data = behavior === 'merge' ? { ...(existing.obj.data ?? {}), ...encoded } : encoded;
        continue;
      }
      if (existing) throw new KustomizeError(`Error: accumulating resources: may not add resource with an already registered id: ${kind}.v1.[noGrp]/${g.name}.[noNs]`);
      const obj: J = { apiVersion: 'v1', kind, metadata: { name: g.name, ...(g.namespace ? { namespace: g.namespace } : {}), ...(Object.keys(labels).length ? { labels } : {}), ...(Object.keys(annotations).length ? { annotations } : {}) }, data: encoded, ...(kind === 'Secret' ? { type: g.type ?? 'Opaque' } : {}) };
      all.push({ obj, orig: g.name, hash: !disable });
    }
  }
  // ---- patches (by original names, before this level's renames)
  for (const p of k.patches ?? []) {
    const text = p.patch ?? (p.path ? readOrFail(vfs, joinPath(dir, p.path), p.path) : undefined);
    if (text === undefined) throw new KustomizeError('Error: trouble configuring builtin PatchTransformer: must specify one of patch and path');
    applyPatch(all, text, p.target, p.path ?? 'inline patch');
  }
  for (const p of k.patchesStrategicMerge ?? []) {
    const text = /\n/.test(String(p)) ? String(p) : readOrFail(vfs, joinPath(dir, String(p)), String(p));
    applyPatch(all, text, undefined, String(p));
  }
  for (const p of k.patchesJson6902 ?? []) applyPatch(all, p.patch ?? readOrFail(vfs, joinPath(dir, p.path), p.path), p.target, p.path ?? 'inline patch');
  // ---- transformers
  const renames = new Map<string, string>();
  for (const r of all) {
    const o = r.obj;
    o.metadata ??= {};
    if (k.namespace && namespaced(o.kind)) o.metadata.namespace = k.namespace;
    if (k.namespace) for (const s of o.subjects ?? []) if (s.kind === 'ServiceAccount') s.namespace = k.namespace;
    if ((k.namePrefix || k.nameSuffix) && o.kind !== 'Namespace' && o.kind !== 'CustomResourceDefinition') {
      const before = o.metadata.name;
      o.metadata.name = `${k.namePrefix ?? ''}${before}${k.nameSuffix ?? ''}`;
      renames.set(`${o.kind}/${before}`, o.metadata.name);
    }
    if (k.commonLabels) setLabels(o, k.commonLabels, true);
    for (const l of k.labels ?? []) setLabels(o, l.pairs ?? {}, !!l.includeSelectors);
    if (k.commonAnnotations) {
      o.metadata.annotations = { ...(o.metadata.annotations ?? {}), ...k.commonAnnotations };
      for (const spec of [o.spec?.template, o.spec?.jobTemplate?.spec?.template].filter(Boolean)) spec.metadata = { ...(spec.metadata ?? {}), annotations: { ...(spec.metadata?.annotations ?? {}), ...k.commonAnnotations } };
    }
    for (const img of k.images ?? []) setImage(o, img);
    for (const rep of k.replicas ?? []) if (r.orig === rep.name || o.metadata.name === rep.name) if (['Deployment', 'StatefulSet', 'ReplicaSet'].includes(o.kind)) o.spec = { ...(o.spec ?? {}), replicas: Number(rep.count) };
  }
  // Generated objects get their content hash last (after prefixes), at the top-level build only.
  if (depth === 0) {
    for (const r of all) {
      if (!r.hash) continue;
      const before = r.obj.metadata.name;
      r.obj.metadata.name = `${before}-${hashSuffix(r.obj)}`;
      renames.set(`${r.obj.kind}/${before}`, r.obj.metadata.name);
    }
  }
  // References may point at the names of this level (prefixed) or of a base (original).
  const byOrig = new Map(renames);
  for (const r of all) if (r.orig !== r.obj.metadata.name) byOrig.set(`${r.obj.kind}/${r.orig}`, r.obj.metadata.name);
  fixReferences(all, byOrig);
  return depth === 0 ? order(all) : all;
}

const ORDER = ['Namespace', 'ResourceQuota', 'StorageClass', 'CustomResourceDefinition', 'ServiceAccount', 'PodSecurityPolicy', 'Role', 'ClusterRole', 'RoleBinding', 'ClusterRoleBinding', 'ConfigMap', 'Secret', 'Endpoints', 'Service', 'LimitRange', 'PriorityClass', 'PersistentVolume', 'PersistentVolumeClaim', 'Deployment', 'StatefulSet', 'CronJob', 'PodDisruptionBudget'];
const LAST = ['MutatingWebhookConfiguration', 'ValidatingWebhookConfiguration'];

function order(all: Res[]): Res[] {
  const rank = (kind: string) => (ORDER.includes(kind) ? ORDER.indexOf(kind) : LAST.includes(kind) ? 1000 + LAST.indexOf(kind) : 500);
  return [...all].sort((a, b) => rank(a.obj.kind) - rank(b.obj.kind) || (a.obj.kind < b.obj.kind ? -1 : a.obj.kind > b.obj.kind ? 1 : 0) || (a.obj.metadata.name < b.obj.metadata.name ? -1 : a.obj.metadata.name > b.obj.metadata.name ? 1 : 0));
}

/** YAML like kustomize prints it: apiVersion, kind, metadata first, documents separated by ---. */
export function kustomizeYaml(objs: J[]): string {
  const sortKeys = (v: J): J => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);
  return objs
    .map((o) => {
      const s = sortKeys(o);
      const { apiVersion, kind, metadata, ...rest } = s;
      return stringify({ apiVersion, kind, metadata, ...rest }, { lineWidth: 0 });
    })
    .join('---\n');
}

// ------------------------------------------------------------------ the standalone kustomize CLI


const KUSTOMIZE_HELP = `Manages declarative configuration of Kubernetes.
See https://sigs.k8s.io/kustomize

Usage:
  kustomize [command]

Available Commands:
  build       Build a kustomization target from a directory or URL
  create      Create a new kustomization in the current directory
  edit        Edits a kustomization file
  version     Prints the kustomize version
`;

function kustomizationPath(vfs: Vfs, dir: string): string | undefined {
  const f = FILES.find((n) => vfs.exists(joinPath(dir, n)));
  return f ? joinPath(dir, f) : undefined;
}

export const kustomize: CommandDef = {
  name: 'kustomize',
  summary: 'build Kubernetes manifests from a kustomization (bases, overlays, patches, generators)',
  run(ctx) {
    const [sub, ...rest] = ctx.args;
    if (!sub || sub === 'help' || sub === '-h' || sub === '--help') {
      ctx.out(KUSTOMIZE_HELP);
      return 0;
    }
    try {
      if (sub === 'version') {
        ctx.out('v5.4.2\n');
        return 0;
      }
      if (sub === 'build') {
        const args = rest.filter((a) => !a.startsWith('-'));
        const dir = resolvePath(ctx.state.cwd, args[0] ?? '.');
        const o = rest.indexOf('-o') >= 0 ? rest[rest.indexOf('-o') + 1] : rest.find((a) => a.startsWith('--output='))?.slice(9);
        const text = kustomizeYaml(kustomizeBuild(ctx.vfs, dir));
        if (o) ctx.vfs.writeFile(resolvePath(ctx.state.cwd, o), text);
        else ctx.out(text);
        return 0;
      }
      const dir = ctx.state.cwd;
      if (sub === 'create') {
        if (kustomizationPath(ctx.vfs, dir)) throw new KustomizeError('Error: kustomization file already exists');
        const resources: string[] = [];
        for (let i = 0; i < rest.length; i++) {
          if (rest[i] === '--resources') resources.push(...String(rest[++i] ?? '').split(',').filter(Boolean));
          else if (rest[i].startsWith('--resources=')) resources.push(...rest[i].slice(12).split(',').filter(Boolean));
          else if (rest[i] === '--autodetect') resources.push(...ctx.vfs.readdir(dir).filter((n) => /\.ya?ml$/.test(n) && !FILES.includes(n)).sort());
        }
        ctx.vfs.writeFile(joinPath(dir, 'kustomization.yaml'), stringify({ apiVersion: 'kustomize.config.k8s.io/v1beta1', kind: 'Kustomization', ...(resources.length ? { resources } : {}) }));
        return 0;
      }
      if (sub === 'edit') {
        const [action, what, ...values] = rest;
        const path = kustomizationPath(ctx.vfs, dir);
        if (!path) throw new KustomizeError(`Error: unable to find one of 'kustomization.yaml', 'kustomization.yml' or 'Kustomization' in directory '${dir}'`);
        const k: J = parseYaml(ctx.vfs.readFile(path)) ?? {};
        if (action === 'add' && what === 'resource') {
          k.resources = [...(k.resources ?? [])];
          for (const v of values) {
            if (!ctx.vfs.exists(resolvePath(dir, v))) throw new KustomizeError(`Error: ${v} has no match: must build at directory: not a valid directory: evalsymlink failure on '${resolvePath(dir, v)}' : lstat ${resolvePath(dir, v)}: no such file or directory`);
            if (!k.resources.includes(v)) k.resources.push(v);
          }
        } else if (action === 'set' && what === 'image') {
          k.images = [...(k.images ?? [])];
          for (const v of values) {
            const m = /^([^=]+?)(?:=([^:@]+))?(?::([^@]+))?(?:@(.+))?$/.exec(v);
            if (!m) throw new KustomizeError(`Error: invalid format of image, use one of the following options:\n- <image>=<newimage>:<newtag>\n- <image>=<newimage>@<newtag>\n- <image>=<newimage>\n- <image>:<newtag>\n- <image>@<digest>`);
            const [, name, newName, newTag, digest] = m;
            const img: J = { name, ...(newName ? { newName } : {}), ...(newTag ? { newTag } : {}), ...(digest ? { digest } : {}) };
            const i = k.images.findIndex((x: J) => x.name === name);
            if (i >= 0) k.images[i] = img;
            else k.images.push(img);
          }
        } else if (action === 'set' && (what === 'namespace' || what === 'nameprefix' || what === 'namesuffix')) {
          const key = { namespace: 'namespace', nameprefix: 'namePrefix', namesuffix: 'nameSuffix' }[what];
          k[key] = values[0];
        } else if (action === 'set' && what === 'replicas') {
          k.replicas = [...(k.replicas ?? [])];
          for (const v of values) {
            const [name, count] = v.split('=');
            const i = k.replicas.findIndex((x: J) => x.name === name);
            const r = { name, count: Number(count) };
            if (i >= 0) k.replicas[i] = r;
            else k.replicas.push(r);
          }
        } else throw new KustomizeError(`opsipelago: kustomize edit ${[action, what].filter(Boolean).join(' ')} is not simulated (add resource, set image|namespace|nameprefix|namesuffix|replicas are)`);
        ctx.vfs.writeFile(path, stringify(k));
        return 0;
      }
      ctx.err(`Error: unknown command "${sub}" for "kustomize"\nRun 'kustomize --help' for usage.\n`);
      return 1;
    } catch (e) {
      if (e instanceof KustomizeError) {
        ctx.err(e.message + '\n');
        return 1;
      }
      throw e;
    }
  },
};
