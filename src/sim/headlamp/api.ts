/**
 * The Kubernetes API as Headlamp's backend proxies it (`/clusters/main/...`): every request carries the user's
 * bearer token and runs as that ServiceAccount. Reads check RBAC and return the API server's JSON; writes go
 * through kubectl's own code (scale, patch, delete, replace, create) with the token's identity, so permissions,
 * validation and error texts are exactly the terminal's. Errors come back as `Status` objects.
 */
import { clusterOf, eventsFor, getObj, infoOf, iso, listObjs, matches, RESOURCES, type ResourceInfo } from '../kube/cluster';
import { authorize, kctx, KubectlError } from '../kube/cli/common';
import { kubectlLogs } from '../kube/cli/pods';
import { kubectlPatch } from '../kube/cli/patch';
import { kubectlCreate, kubectlDelete, kubectlReplace, kubectlScale } from '../kube/cli/workloads';
import { reconcile, settle } from '../kube/controllers';
import { syncKinds } from '../kube/extensions';
import { apiUp } from '../kube/nodes/health';
import { clean } from '../kube/printers';
import { allowed, groupOf, type Identity } from '../kube/rbac';
import type { J, KObj, KubeState } from '../kube/types';
import type { CommandContext } from '../shell/types';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';

export class StatusError extends Error {
  constructor(
    readonly code: number,
    readonly reason: string,
    message: string,
  ) {
    super(message);
  }
}

const REASONS: Record<string, number> = { Forbidden: 403, NotFound: 404, AlreadyExists: 409, Conflict: 409, Invalid: 422, BadRequest: 400, Unauthorized: 401, MethodNotAllowed: 405, InternalError: 500 };

/** A Kubernetes `Status` failure object. */
export function status(code: number, reason: string, message: string): J {
  return { kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Failure', message, reason, code };
}

/** Turn kubectl's error text ("Error from server (Forbidden): ...") into the API server's Status. */
function fromKubectl(e: KubectlError): StatusError {
  const m = /^Error from server \((\w+)\): (?:error when \w+ "[^"]*": )?([\s\S]*)$/.exec(e.message.trim());
  if (m) return new StatusError(REASONS[m[1]] ?? 500, m[1], m[2]);
  const invalid = /^The \w+ "[^"]*" is invalid: /.test(e.message.trim());
  if (invalid) return new StatusError(422, 'Invalid', e.message.trim().replace(/^The /, ''));
  return new StatusError(400, 'BadRequest', e.message.trim().replace(/^error: /, ''));
}

/** Run one kubectl sub-command as `id`, with `stdin` for `-f -`; returns stdout, throws a StatusError. */
export function asUser(host: SimState, id: Identity, run: (k: ReturnType<typeof kctx>) => number, stdin = ''): string {
  let out = '';
  let err = '';
  const ctx = {
    name: 'kubectl',
    args: [],
    stdin,
    stdoutIsTTY: false,
    env: {},
    state: host,
    vfs: new Vfs(host.fs, { name: 'root', groups: ['root'] }, () => host.clock),
    out: (t: string) => (out += t),
    err: (t: string) => (err += t),
    note: () => undefined,
    resolve: (p: string) => p,
    shell: undefined as unknown as CommandContext['shell'],
  } as CommandContext;
  try {
    const code = run(kctx(ctx, id));
    if (code !== 0) throw new KubectlError(err.trim() || 'error: request failed');
    return out;
  } catch (e) {
    if (e instanceof KubectlError) throw fromKubectl(e);
    throw e;
  } finally {
    settle(host);
  }
}

/** May `id` do `verb` on this resource? (SelfSubjectAccessReview; what Headlamp asks before showing a button.) */
export function can(ks: KubeState, id: Identity, verb: string, res: ResourceInfo, ns?: string, name?: string, sub?: string): boolean {
  return allowed(ks, id, { verb, resource: sub ? `${res.plural}/${sub}` : res.plural, group: groupOf(res), namespace: res.namespaced ? ns : undefined, name });
}

/** Throws the API server's Forbidden Status unless `id` may do it. */
export function check(ks: KubeState, id: Identity, verb: string, res: ResourceInfo, ns?: string, name?: string, sub?: string): void {
  const k = { ks, id } as ReturnType<typeof kctx>;
  try {
    authorize(k, verb, res, ns, name, sub);
  } catch (e) {
    if (e instanceof KubectlError) throw fromKubectl(e);
    throw e;
  }
}

const resourceByPlural = (ks: KubeState, group: string, plural: string): ResourceInfo | undefined => (syncKinds(ks), RESOURCES).find((r) => r.plural === plural && groupOf(r) === group && (!r.crd || (ks.crds ?? []).includes(r.crd)));

/** The objects `id` may list (namespace undefined = all namespaces), sorted by namespace and name. */
export function listAs(ks: KubeState, id: Identity, res: ResourceInfo, ns?: string, selector?: J): KObj[] {
  check(ks, id, 'list', res, ns);
  const objs = res.namespaced ? listObjs(ks, res.kind, ns) : listObjs(ks, res.kind);
  return objs.filter((o) => !selector || matches(o.metadata.labels, selector)).sort((a, b) => (a.metadata.namespace ?? '').localeCompare(b.metadata.namespace ?? '') || a.metadata.name.localeCompare(b.metadata.name));
}

function parseSelector(q: string | null): J | undefined {
  if (!q) return undefined;
  const matchLabels: Record<string, string> = {};
  for (const part of q.split(',')) {
    const [k, v] = part.split('=').map((x) => x.trim());
    if (k) matchLabels[k] = v ?? '';
  }
  return { matchLabels };
}

interface Target {
  res: ResourceInfo;
  ns?: string;
  name?: string;
  sub?: string;
}

/** `/api/v1/namespaces/default/pods/web/log` → pods, default, web, log. */
function target(ks: KubeState, segs: string[]): Target | undefined {
  let group = '';
  let rest: string[];
  if (segs[0] === 'api' && segs[1] === 'v1') rest = segs.slice(2);
  else if (segs[0] === 'apis' && segs.length >= 3) {
    group = segs[1];
    rest = segs.slice(3);
  } else return undefined;
  let ns: string | undefined;
  if (rest[0] === 'namespaces' && rest.length >= 3) {
    ns = rest[1];
    rest = rest.slice(2);
  }
  const res = resourceByPlural(ks, group, rest[0] ?? '');
  if (!res) return undefined;
  return { res, ns: res.namespaced ? ns : undefined, name: rest[1], sub: rest[2] };
}

const listKind = (res: ResourceInfo) => `${res.kind}List`;

/**
 * One request to the proxied API. Returns [status code, JSON body or text]. `id` is the token's identity.
 */
export function kubeApi(host: SimState, id: Identity, method: string, path: string, query: URLSearchParams, body: string, contentType: string): [number, unknown] {
  const ks = clusterOf(host);
  if (!apiUp(ks)) return [503, status(503, 'ServiceUnavailable', 'the server is currently unable to handle the request')];
  reconcile(host);
  const segs = path.split('/').filter(Boolean).map(decodeURIComponent);
  if (segs[0] === 'version') return [200, { major: '1', minor: '31', gitVersion: 'v1.31.2', platform: 'linux/amd64' }];
  if (method === 'POST' && segs.join('/') === 'apis/authorization.k8s.io/v1/selfsubjectaccessreviews') {
    const a = (JSON.parse(body || '{}') as J).spec?.resourceAttributes ?? {};
    const res = resourceByPlural(ks, a.group ?? '', a.resource ?? '');
    const ok = !!res && can(ks, id, a.verb ?? 'get', res, a.namespace, a.name, a.subresource);
    return [201, { kind: 'SelfSubjectAccessReview', apiVersion: 'authorization.k8s.io/v1', metadata: { creationTimestamp: null }, spec: { resourceAttributes: a }, status: { allowed: ok } }];
  }
  const t = target(ks, segs);
  if (!t) return [404, status(404, 'NotFound', 'the server could not find the requested resource')];
  const { res, ns, name, sub } = t;
  const nsArgs = ns ? ['-n', ns] : [];
  try {
    if (method === 'GET') {
      if (!name) {
        const items = listAs(ks, id, res, ns, parseSelector(query.get('labelSelector'))).map(clean);
        return [200, { kind: listKind(res), apiVersion: res.apiVersion, metadata: { resourceVersion: String(ks.seq) }, items }];
      }
      if (sub === 'log') {
        const args = [name, ...nsArgs];
        if (query.get('container')) args.push('-c', query.get('container')!);
        if (query.get('previous') === 'true') args.push('--previous');
        if (query.get('tailLines')) args.push(`--tail=${query.get('tailLines')}`);
        return [200, asUser(host, id, (k) => kubectlLogs(k, args))];
      }
      check(ks, id, 'get', res, ns, name, sub);
      const obj = getObj(ks, res.kind, ns, name);
      if (!obj) throw new StatusError(404, 'NotFound', `${res.plural}${groupOf(res) ? '.' + groupOf(res) : ''} "${name}" not found`);
      if (sub === 'scale') return [200, { kind: 'Scale', apiVersion: 'autoscaling/v1', metadata: { name, namespace: ns }, spec: { replicas: obj.spec.replicas ?? 1 }, status: { replicas: obj.status?.replicas ?? 0 } }];
      return [200, clean(obj)];
    }
    if (method === 'DELETE' && name) {
      asUser(host, id, (k) => kubectlDelete(k, [res.plural + (groupOf(res) ? '.' + groupOf(res) : ''), name, ...nsArgs, '--wait=false']));
      return [200, { kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Success', details: { name, kind: res.plural } }];
    }
    if (method === 'PATCH' && name && sub === 'scale') {
      const replicas = Number((JSON.parse(body || '{}') as J).spec?.replicas);
      if (!Number.isInteger(replicas) || replicas < 0) throw new StatusError(422, 'Invalid', `Scale.autoscaling "${name}" is invalid: spec.replicas: Invalid value: ${replicas}: must be greater than or equal to 0`);
      asUser(host, id, (k) => kubectlScale(k, [`${res.plural}/${name}`, `--replicas=${replicas}`, ...nsArgs]));
      return [200, { kind: 'Scale', apiVersion: 'autoscaling/v1', metadata: { name, namespace: ns }, spec: { replicas } }];
    }
    if (method === 'PATCH' && name && !sub) {
      const type = contentType.includes('json-patch') ? 'json' : contentType.includes('strategic') ? 'strategic' : 'merge';
      asUser(host, id, (k) => kubectlPatch(k, [res.plural + (groupOf(res) ? '.' + groupOf(res) : ''), name, ...nsArgs, '--type', type, '-p', body || '{}']));
      return [200, clean(getObj(ks, res.kind, ns, name)!)];
    }
    if (method === 'PUT' && name && !sub) {
      const obj = JSON.parse(body || '{}') as J;
      if (obj.metadata?.name !== name) throw new StatusError(400, 'BadRequest', `the name of the object (${obj.metadata?.name ?? ''}) does not match the name on the URL (${name})`);
      asUser(host, id, (k) => kubectlReplace(k, ['-f', '-', ...nsArgs]), body);
      return [200, clean(getObj(ks, res.kind, ns, name)!)];
    }
    if (method === 'POST' && !name) {
      asUser(host, id, (k) => kubectlCreate(k, ['-f', '-', ...nsArgs]), body);
      const obj = JSON.parse(body || '{}') as J;
      return [201, clean(getObj(ks, res.kind, ns ?? obj.metadata?.namespace, obj.metadata?.name) ?? obj)];
    }
    return [405, status(405, 'MethodNotAllowed', 'the server does not allow this method on the requested resource')];
  } catch (e) {
    if (e instanceof StatusError) return [e.code, status(e.code, e.reason, e.message)];
    if (e instanceof SyntaxError) return [400, status(400, 'BadRequest', `the body of the request was in an unknown format - accepted media types include: application/json, application/yaml`)];
    throw e;
  }
}

/** Events about one object, newest first (for detail pages). */
export function eventRows(ks: KubeState, o: KObj): J[] {
  return eventsFor(ks, o)
    .reverse()
    .map((e) => ({ type: e.type, reason: e.reason, message: e.message, count: e.count, last: iso(e.last), source: e.source }));
}

export { infoOf };
