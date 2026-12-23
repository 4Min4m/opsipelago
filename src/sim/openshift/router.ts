/**
 * The OpenShift router (HAProxy): host names for routes, admission (one host belongs to the oldest route), TLS
 * termination edge / passthrough / re-encrypt with the cluster's wildcard certificate, traffic splitting, and
 * the "Application is not available" page.
 */
import { getObj, iso, listObjs, newMeta, parseIso, putObj, removeObj } from '../kube/cluster';
import { containerPort, isPodReady, podHttp, reconcile } from '../kube/controllers';
import { podWeb } from '../kube/extensions';
import { connectionAllowed } from '../kube/netpol';
import { pickEndpoint } from '../kube/net';
import type { J, KObj, KubeState } from '../kube/types';
import { resolveImage } from '../kube/images';
import { registerHttpProvider, type HttpResult, type Request, type RequestOptions } from '../net';
import { registerDnsSource } from '../netsim/resolve';
import { curlTlsMessage, keyPem, makeCert, pem, registerRemoteTls, verifyCert } from '../security/tls';
import type { SimState } from '../state';
import { apiHost, API_VIP, appsDomain, INGRESS_VIP } from './types';

const DAY = 86400_000;
const YEAR = 365 * DAY;

// ------------------------------------------------------------------ certificates

/** The ingress operator's own CA and the wildcard certificate it signs for the apps domain. */
export function wildcardCert(ks: KubeState): { cert: string; key: string; ca: string } {
  const from = parseIso(getObj(ks, 'Namespace', undefined, 'default')!.metadata.creationTimestamp);
  const issuer = { CN: `ingress-operator@${Math.floor(from / 1000)}` };
  const apps = appsDomain(ks.openshift!);
  const cert = makeCert({ subject: { CN: `*.${apps}` }, issuer, sans: [`*.${apps}`], days: (2 * YEAR) / DAY, from, keyId: 'ocp-router-default', issuerKeyId: 'ocp-ingress-ca' });
  const ca = makeCert({ subject: issuer, days: (2 * YEAR) / DAY, from, keyId: 'ocp-ingress-ca', isCA: true });
  return { cert: pem('cert', cert), key: keyPem('ocp-router-default'), ca: pem('cert', ca) };
}

/** The certificate a client sees for this host: the route's own, the pod's (passthrough) or the wildcard one. */
export function certFor(ks: KubeState, host: string): string {
  const route = routesFor(ks, host)[0];
  const tls = route?.spec.tls;
  if (tls?.termination === 'passthrough') return podCert(ks, route) ?? wildcardCert(ks).cert;
  return tls?.certificate ? tls.certificate + (tls.caCertificate ? `\n${tls.caCertificate}` : '') : wildcardCert(ks).cert;
}

/** The certificate file of a TLS app, from the Secret mounted over it. */
function podCert(ks: KubeState, route: KObj): string | undefined {
  const pod = backendPods(ks, route)[0];
  for (const c of pod?.spec.containers ?? []) {
    const img = resolveImage(ks, c.image);
    const at = img.ok ? img.image.spec.tls?.cert : undefined;
    if (!at) continue;
    for (const m of c.volumeMounts ?? []) {
      if (!at.startsWith(m.mountPath.replace(/\/$/, '') + '/')) continue;
      const v = (pod!.spec.volumes ?? []).find((x: J) => x.name === m.name);
      const s = v?.secret && getObj(ks, 'Secret', pod!.metadata.namespace, v.secret.secretName);
      const data = s?.data?.[at.slice(at.lastIndexOf('/') + 1)] as string | undefined;
      if (data) return atob(data);
    }
  }
  return undefined;
}

// ------------------------------------------------------------------ admission

const admitted = (r: KObj) => (r.status?.ingress ?? []).some((i: J) => (i.conditions ?? []).some((c: J) => c.type === 'Admitted' && c.status === 'True'));

/** The name the API server gives a route without a host. */
export const defaultHost = (ks: KubeState, name: string, ns: string) => `${name}-${ns}.${appsDomain(ks.openshift!)}`;

function admission(ks: KubeState, r: KObj): { reason: string; message: string } | undefined {
  const age = (x: KObj) => parseIso(x.metadata.creationTimestamp);
  const older = (a: KObj, b: KObj) => age(a) < age(b) || (age(a) === age(b) && a.metadata.uid < b.metadata.uid);
  const same = listObjs(ks, 'Route').filter((o) => o !== r && o.spec.host === r.spec.host && older(o, r));
  const other = same.find((o) => o.metadata.namespace !== r.metadata.namespace);
  if (other) return { reason: 'HostAlreadyClaimed', message: `a route in another namespace holds ${r.spec.host} and is older than ${r.metadata.name}` };
  const own = same.find((o) => (o.spec.path ?? '') === (r.spec.path ?? ''));
  if (own) return { reason: 'HostAlreadyClaimed', message: `route ${own.metadata.name} already exposes ${r.spec.host} and is older` };
  if (r.spec.tls && r.spec.tls.termination !== 'passthrough' && r.spec.tls.certificate && !/BEGIN CERTIFICATE/.test(r.spec.tls.certificate)) return { reason: 'ExtendedValidationFailed', message: 'spec.tls.certificate: Invalid value: "redacted certificate data": tls: failed to find any PEM data in certificate input' };
  return undefined;
}

/** Host names, the router's verdict on each route, and a route for every Ingress. */
export function routeController(ks: KubeState, now: number): void {
  ingressRoutes(ks, now);
  for (const r of listObjs(ks, 'Route')) {
    if (!r.spec.host) {
      r.spec.host = defaultHost(ks, r.metadata.name, r.metadata.namespace!);
      r.metadata.annotations = { ...(r.metadata.annotations ?? {}), 'openshift.io/host.generated': 'true' };
    }
    const bad = admission(ks, r);
    const prev = r.status?.ingress?.[0];
    const c = prev?.conditions?.[0];
    if (c && prev.host === r.spec.host && c.status === (bad ? 'False' : 'True') && (c.message ?? '') === (bad?.message ?? '')) continue;
    r.status = {
      ingress: [
        {
          host: r.spec.host,
          routerName: 'default',
          routerCanonicalHostname: `router-default.${appsDomain(ks.openshift!)}`,
          wildcardPolicy: r.spec.wildcardPolicy ?? 'None',
          conditions: [{ type: 'Admitted', status: bad ? 'False' : 'True', ...(bad ?? {}), lastTransitionTime: iso(now) }],
        },
      ],
    };
  }
}

/** The ingress-to-route controller: every rule of an Ingress becomes a route the Ingress owns. */
function ingressRoutes(ks: KubeState, now: number): void {
  const live = new Set<KObj>();
  for (const ing of listObjs(ks, 'Ingress')) {
    const ns = ing.metadata.namespace!;
    if (ing.spec.ingressClassName && ing.spec.ingressClassName !== 'openshift-default') continue;
    const termination = ing.metadata.annotations?.['route.openshift.io/termination'];
    for (const rule of (ing.spec.rules ?? []) as J[]) {
      for (const p of (rule.http?.paths ?? []) as J[]) {
        const svcName = p.backend?.service?.name;
        const svc = getObj(ks, 'Service', ns, svcName);
        const tlsEntry = (ing.spec.tls ?? []).find((t: J) => !t.hosts?.length || t.hosts.includes(rule.host));
        const secret = tlsEntry?.secretName && getObj(ks, 'Secret', ns, tlsEntry.secretName);
        // A Service or a TLS Secret that doesn't exist: no route is made.
        if (!rule.host || !svc || (tlsEntry?.secretName && !secret)) continue;
        const want = p.backend.service.port ?? {};
        const sp = (svc.spec.ports ?? []).find((x: J) => (want.number !== undefined ? x.port === want.number : x.name === want.name));
        if (!sp) continue;
        const tls = tlsEntry ? { termination: termination ?? 'edge', insecureEdgeTerminationPolicy: 'Redirect', ...(secret ? { certificate: atob(String(secret.data?.['tls.crt'] ?? '')), key: atob(String(secret.data?.['tls.key'] ?? '')) } : {}) } : undefined;
        const spec: J = { host: rule.host, ...(p.path ? { path: p.path } : {}), port: { targetPort: sp.name ?? sp.targetPort ?? sp.port }, ...(tls ? { tls } : {}), to: { kind: 'Service', name: svcName, weight: 100 }, wildcardPolicy: 'None' };
        let r = listObjs(ks, 'Route', ns).find((x) => !live.has(x) && x.metadata.ownerReferences?.[0]?.uid === ing.metadata.uid && x.spec.host === rule.host && (x.spec.path ?? '') === (p.path ?? ''));
        if (!r) {
          r = { apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: newMeta(ks, now, `${ing.metadata.name}-${newMeta(ks, now, '', ns).uid.slice(0, 5).replace(/[01ae]/g, 'x')}`, ns, { labels: ing.metadata.labels, ownerReferences: [{ apiVersion: 'networking.k8s.io/v1', controller: true, blockOwnerDeletion: true, kind: 'Ingress', name: ing.metadata.name, uid: ing.metadata.uid }] }), spec, status: {} };
          putObj(ks, r);
        } else if (JSON.stringify(r.spec) !== JSON.stringify(spec)) r.spec = spec;
        live.add(r);
      }
    }
  }
  for (const r of listObjs(ks, 'Route')) if (r.metadata.ownerReferences?.[0]?.kind === 'Ingress' && !live.has(r)) removeObj(ks, r);
}

// ------------------------------------------------------------------ requests

/** Admitted routes of a host, the longest path first. */
export function routesFor(ks: KubeState, host: string): KObj[] {
  const h = host.toLowerCase().replace(/:\d+$/, '');
  const wild = `.${h.split('.').slice(1).join('.')}`;
  return listObjs(ks, 'Route')
    .filter((r) => admitted(r) && (r.spec.host === h || (r.spec.wildcardPolicy === 'Subdomain' && r.spec.host.slice(r.spec.host.indexOf('.')) === wild)))
    .sort((a, b) => (b.spec.path ?? '').length - (a.spec.path ?? '').length);
}

const underPath = (route: KObj, path: string) => {
  const p = (route.spec.path ?? '').replace(/\/$/, '');
  const q = path.split('?')[0];
  return !p || q === p || q.startsWith(p + '/');
};

export const backendsOf = (r: KObj): J[] => [r.spec.to, ...(r.spec.alternateBackends ?? [])];
const weightOf = (b: J) => b.weight ?? 100;

function backendPods(ks: KubeState, r: KObj): KObj[] {
  return backendsOf(r).flatMap((b) => {
    const svc = getObj(ks, 'Service', r.metadata.namespace, b.name);
    const pod = svc && pickEndpoint(ks, svc, true);
    return pod ? [pod] : [];
  });
}

/** The page the router answers with when no route or no pod takes the request. */
export const NOT_AVAILABLE = `<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Application is not available</title>
  </head>
  <body>
    <div>
      <h1>Application is not available</h1>
      <p>The application is currently not serving requests at this endpoint. It may not have been started or is still starting.</p>
      <div class="alert alert-info">
        <p class="info">
          Possible reasons you are seeing this page:
        </p>
        <ul>
          <li>
            <strong>The host doesn't exist.</strong>
            Make sure the hostname was typed correctly and that a route matching this hostname exists.
          </li>
          <li>
            <strong>The host exists, but doesn't have a matching path.</strong>
            Check if the URL path was typed correctly and that the route was created using the desired path.
          </li>
          <li>
            <strong>Route and path matches, but all pods are down.</strong>
            Make sure that the resources exposed by this route (pods, services, deployment configs, etc) have at least one pod running.
          </li>
        </ul>
      </div>
    </div>
  </body>
</html>
`;

const unavailable = (): HttpResult => ({ kind: 'response', res: { status: 503, body: NOT_AVAILABLE, headers: { Pragma: 'no-cache', 'Cache-Control': 'private, max-age=0, no-cache, no-store', 'Content-Type': 'text/html' } } });
const badGateway = (status: 502 | 504): HttpResult => {
  const text = status === 502 ? '502 Bad Gateway' : '504 Gateway Time-out';
  return { kind: 'response', res: { status, body: `<html><body><h1>${text}</h1>\nThe server ${status === 502 ? 'returned an invalid or incomplete response' : "didn't respond in time"}.\n</body></html>\n`, headers: { 'Content-Type': 'text/html' } } };
};
const refused = (req: Request): HttpResult => ({ kind: 'error', code: 7, message: `Failed to connect to ${req.host} port ${req.port} after 2 ms: Couldn't connect to server` });

function pickBackend(ks: KubeState, r: KObj, silent: boolean): { svc: KObj; pod: KObj } | undefined {
  const live = backendsOf(r).flatMap((b) => {
    const svc = getObj(ks, 'Service', r.metadata.namespace, b.name);
    return svc && weightOf(b) > 0 && pickEndpoint(ks, svc, true) ? [{ svc, weight: weightOf(b) }] : [];
  });
  if (!live.length) return undefined;
  const total = live.reduce((n, b) => n + b.weight, 0);
  // Smooth weighted round robin (75/25 = 3 of every 4 requests), at the turn this route has reached.
  const turns = (ks.openshift!.turns ??= {});
  const turn = (turns[r.metadata.uid] ?? 0) % total;
  const owed = live.map(() => 0);
  let best = live[0];
  for (let i = 0; i <= turn; i++) {
    live.forEach((b, j) => (owed[j] += b.weight));
    const j = owed.indexOf(Math.max(...owed));
    owed[j] -= total;
    best = live[j];
  }
  if (!silent && live.length > 1) turns[r.metadata.uid] = turn + 1;
  const pod = pickEndpoint(ks, best.svc, silent)!;
  return { svc: best.svc, pod };
}

/** The pod port behind a route: its `port.targetPort` names a Service port or gives the pod's number. */
export function routeTarget(route: KObj, svc: KObj, pod: KObj): number | undefined {
  const want = route.spec.port?.targetPort;
  const ports: J[] = svc.spec.ports ?? [];
  const sp = want === undefined ? ports[0] : ports.find((p) => p.name === want || String(p.targetPort ?? p.port) === String(want) || containerPort(pod, p.targetPort ?? p.port) === Number(want));
  return sp ? containerPort(pod, sp.targetPort ?? sp.port) ?? sp.port : undefined;
}

const usesTls = (ks: KubeState, pod: KObj, port: number) =>
  (pod.spec.containers ?? []).some((c: J) => {
    const i = resolveImage(ks, c.image);
    return i.ok && i.image.spec.tls?.port === port;
  });

export function routerPods(ks: KubeState): KObj[] {
  return listObjs(ks, 'Pod', 'openshift-ingress').filter((p) => p.status?.phase === 'Running' && isPodReady(p) && !p.metadata.deletionTimestamp);
}

/** One request at the router, after TLS. */
export function viaRouter(host: SimState, ks: KubeState, req: Request, opts: RequestOptions, https: boolean): HttpResult {
  const router = routerPods(ks)[0];
  if (!router) return refused(req);
  const name = (req.headers?.host ?? req.host).replace(/:\d+$/, '').toLowerCase();
  const path = req.path || '/';
  const route = routesFor(ks, name).find((r) => underPath(r, path) && (https ? !!r.spec.tls : true));
  if (!route) return unavailable();
  const tls = route.spec.tls;
  if (!https && tls) {
    const policy = tls.insecureEdgeTerminationPolicy;
    if (policy === 'Redirect') return { kind: 'response', res: { status: 302, body: '', headers: { 'cache-control': 'no-cache', location: `https://${name}${path}` } } };
    if (policy !== 'Allow' || tls.termination === 'passthrough') return unavailable();
  }
  const to = pickBackend(ks, route, !!opts.silent);
  if (!to) return unavailable();
  const port = routeTarget(route, to.svc, to.pod);
  if (port === undefined) return unavailable();
  if (!connectionAllowed(ks, { pod: router }, to.pod, port)) return badGateway(504);
  const speaks = usesTls(ks, to.pod, port);
  if (tls?.termination === 'passthrough' && !speaks && !to.pod.metadata.namespace!.startsWith('openshift')) return { kind: 'error', code: 35, message: 'OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number' };
  if (tls?.termination === 'reencrypt' && !speaks && !to.pod.metadata.namespace!.startsWith('openshift')) return unavailable();
  if (tls?.termination !== 'passthrough' && tls?.termination !== 'reencrypt' && speaks) return { kind: 'response', res: { status: 400, body: '<html>\n<head><title>400 The plain HTTP request was sent to HTTPS port</title></head>\n<body>\n<center><h1>400 Bad Request</h1></center>\n<center>The plain HTTP request was sent to HTTPS port</center>\n</body>\n</html>\n', headers: { 'Content-Type': 'text/html' } } };
  const web = podWeb(host, ks, to.pod, port, req, opts);
  if (web) return web;
  const r = podHttp(ks, to.pod, port, path, host.clock, { log: opts.silent ? undefined : router.status?.podIP });
  if (r.error) return r.errorCode === 52 ? badGateway(502) : unavailable();
  return { kind: 'response', res: { status: r.status ?? 200, body: r.body ?? '', headers: { 'Content-Type': 'text/html' } } };
}

/** A request as a learner's client would send it, for checks (no access log, TLS not verified). */
export function routeRequest(host: SimState, ks: KubeState, url: string): HttpResult {
  const m = /^(https?):\/\/([^/:]+)(?::\d+)?(\/.*)?$/.exec(url);
  if (!m) return { kind: 'error', code: 3, message: 'URL rejected' };
  const https = m[1] === 'https';
  return viaRouter(host, ks, { key: url, host: m[2], port: https ? 443 : 80, path: m[3] ?? '/', method: 'GET', headers: {} }, { silent: true }, https);
}

export function wireRouter(): void {
  registerDnsSource({
    records: (state) => {
      const os = (state.context?.host ?? state).kube?.openshift;
      if (!os) return [];
      return [
        { name: apiHost(os), type: 'A', value: API_VIP, ttl: 300 },
        { name: `*.${appsDomain(os)}`, type: 'A', value: INGRESS_VIP, ttl: 300 },
      ];
    },
  });
  registerHttpProvider((state, req, opts) => {
    const host = state.context?.host ?? state;
    const ks = host.kube;
    if (!ks?.openshift) return undefined;
    const apps = appsDomain(ks.openshift);
    const name = (req.headers?.host ?? req.host).replace(/:\d+$/, '').toLowerCase();
    const ours = req.resolved === INGRESS_VIP || req.host === INGRESS_VIP || req.host.toLowerCase().endsWith(`.${apps}`);
    if (!ours) return undefined;
    reconcile(host);
    if (req.port !== 80 && req.port !== 443) return refused(req);
    const https = req.key.startsWith('https:');
    if (!routerPods(ks).length) return refused(req);
    if (req.port === 80 && https) return { kind: 'error', code: 35, message: 'OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number' };
    if (req.port === 443 && !https) return { kind: 'error', code: 52, message: 'Empty reply from server' };
    // The browser asked about the unknown certificate once, and was told to go on.
    const browser = !!req.headers?.['user-agent']?.startsWith('Opsipelago-Browser');
    if (https && !req.insecure && !browser) {
      const err = verifyCert(state, certFor(ks, name), req.host, req.cacert);
      if (err) return { kind: 'error', code: err.code, message: curlTlsMessage(err, req.host) };
    }
    return viaRouter(host, ks, req, opts, https);
  }, -7);
  registerRemoteTls((state, host, port, serverName) => {
    const ks = (state.context?.host ?? state).kube;
    if (!ks?.openshift || port !== 443) return undefined;
    if (host !== INGRESS_VIP && !host.toLowerCase().endsWith(`.${appsDomain(ks.openshift)}`)) return undefined;
    return { pem: certFor(ks, serverName ?? host) };
  });
}
