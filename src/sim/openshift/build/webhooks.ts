/** The API server's own port, as far as builds need it: POST …/buildconfigs/NAME/webhooks/SECRET/TYPE starts a build. */
import { getObj, iso, parseIso } from '../../kube/cluster';
import { b64decode, reconcile } from '../../kube/controllers';
import { allowed, forbiddenMessage, type Identity } from '../../kube/rbac';
import type { J, KObj, KubeState } from '../../kube/types';
import { registerHttpProvider, type HttpResult } from '../../net';
import { curlTlsMessage, makeCert, pem, verifyCert } from '../../security/tls';
import { ANONYMOUS, userOfToken } from '../auth';
import { API_VIP, apiHost } from '../types';
import { instantiate } from './controller';

const TYPES: Record<string, { type: string; field: string; header?: string }> = {
  generic: { type: 'Generic', field: 'generic' },
  github: { type: 'GitHub', field: 'github', header: 'x-github-event' },
  gitlab: { type: 'GitLab', field: 'gitlab', header: 'x-gitlab-event' },
};

function apiCert(ks: KubeState): string {
  const from = parseIso(getObj(ks, 'Namespace', undefined, 'default')!.metadata.creationTimestamp);
  const host = apiHost(ks.openshift!);
  return pem('cert', makeCert({ subject: { CN: host }, issuer: { CN: 'kube-apiserver-lb-signer', OU: 'openshift' }, sans: [host], days: 30, from, keyId: 'ocp-api', issuerKeyId: 'ocp-api-signer' }));
}

const reply = (status: number, body: J): HttpResult => ({ kind: 'response', res: { status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body, null, 2) } });
const refuse = (code: number, reason: string, message: string): HttpResult => reply(code, { kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Failure', message, reason, code });

/** The secret a trigger expects: written in the build config, or in a Secret it names. */
function secretOf(ks: KubeState, ns: string, hook: J): string | undefined {
  if (!hook.secretReference) return hook.secret;
  const v = (getObj(ks, 'Secret', ns, hook.secretReference.name)?.data as Record<string, string> | undefined)?.WebHookSecretKey;
  return v && b64decode(v);
}

function call(ks: KubeState, now: number, id: Identity, req: { method: string; path: string; headers?: Record<string, string>; body?: string }): HttpResult {
  const m = /^\/apis\/build\.openshift\.io\/v1\/namespaces\/([^/]+)\/buildconfigs\/([^/]+)\/webhooks\/([^/]+)\/([^/?]+)/.exec(req.path);
  if (!m) {
    if (req.path === '/healthz' || req.path === '/readyz') return { kind: 'response', res: { status: 200, headers: { 'content-type': 'text/plain' }, body: 'ok' } };
    return refuse(403, 'Forbidden', `opsipelago: the API at ${req.path} is not simulated for curl (build webhooks are); use oc`);
  }
  const [, ns, name, secret, type] = m;
  const want = { verb: 'create', resource: 'buildconfigs/webhooks', group: 'build.openshift.io', namespace: ns, name };
  if (!allowed(ks, id, want)) return refuse(403, 'Forbidden', forbiddenMessage(id, want));
  const t = TYPES[type];
  if (!t) return refuse(404, 'NotFound', `buildconfighook.build.openshift.io "${type}" not found`);
  const no = refuse(401, 'Unauthorized', `the webhook ${JSON.stringify(type)} for ${JSON.stringify(name)} did not accept your secret`);
  const bc = getObj(ks, 'BuildConfig', ns, name);
  const hook = ((bc?.spec.triggers ?? []) as J[]).filter((x) => x.type === t.type).map((x) => x[t.field] ?? {}).find((h) => secretOf(ks, ns, h) === secret);
  if (!bc || !hook) return no;
  if (req.method !== 'POST') return refuse(405, 'MethodNotAllowed', `${req.method} is not supported on resources of kind "buildconfighook.build.openshift.io"`);
  const kind = (req.headers?.['content-type'] ?? '').split(';')[0];
  let data: J = {};
  if (t.header) {
    if (kind !== 'application/json') return refuse(400, 'BadRequest', `unsupported Content-Type ${kind}`);
    if (!req.headers?.[t.header]) return refuse(400, 'BadRequest', type === 'github' ? 'missing X-GitHub-Event or X-Gogs-Event' : 'missing X-Gitlab-Event');
    if (req.headers[t.header] === 'ping') return reply(200, {});
  }
  if (kind === 'application/json' && req.body) {
    try {
      data = JSON.parse(req.body) as J;
    } catch {
      if (t.header) return refuse(400, 'BadRequest', 'unexpected end of JSON input');
    }
  }
  const branch = (bc.spec.source?.git?.ref as string | undefined) ?? 'main';
  const ref = (data.ref ?? data.git?.ref) as string | undefined;
  if (ref && ref.replace(/^refs\/heads\//, '') !== branch) return reply(200, { kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Success', message: `skipping build. Branch reference from ${JSON.stringify(ref)} does not match configuration`, code: 200 });
  const commit = (data.head_commit?.id ?? data.checkout_sha ?? data.git?.commit) as string | undefined;
  const cause = { message: `${t.type} WebHook`, [`${t.field}WebHook`]: { ...(commit ? { revision: { type: 'Git', git: { commit } } } : {}), secret: '<secret>' } };
  const b: KObj = instantiate(ks, now, bc, { causes: [cause], commit, env: hook.allowEnv ? data.env : undefined });
  return reply(200, { kind: 'Build', apiVersion: b.apiVersion, metadata: { ...b.metadata, creationTimestamp: iso(now) }, spec: b.spec, status: b.status });
}

export function wireWebhooks(): void {
  registerHttpProvider((state, req) => {
    const host = state.context?.host ?? state;
    const ks = host.kube;
    if (!ks?.openshift || req.port !== 6443) return undefined;
    if (req.resolved !== API_VIP && req.host !== API_VIP && req.host.toLowerCase() !== apiHost(ks.openshift)) return undefined;
    reconcile(host);
    if (!req.key.startsWith('https:')) return { kind: 'response', res: { status: 400, headers: {}, body: 'Client sent an HTTP request to an HTTPS server.\n' } };
    if (!req.insecure) {
      const err = verifyCert(state, apiCert(ks), req.host, req.cacert);
      if (err) return { kind: 'error', code: err.code, message: curlTlsMessage(err, req.host) };
    }
    const token = /^Bearer (.+)$/i.exec(req.headers?.authorization ?? '')?.[1];
    const id = token ? userOfToken(ks, token, host.clock) : ANONYMOUS;
    if (!id) return refuse(401, 'Unauthorized', 'Unauthorized');
    return call(ks, host.clock, id, req);
  }, -7);
}
