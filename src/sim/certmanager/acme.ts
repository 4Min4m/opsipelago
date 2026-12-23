/**
 * ACME issuance: Orders and HTTP-01 Challenges. A Challenge is solved by a solver pod, Service and
 * Ingress for /.well-known/acme-challenge/<token>; cert-manager self-checks the URL from inside the
 * cluster (public DNS, the ingress controller, NetworkPolicies) before the CA validates it.
 */
import { emit, getObj, listObjs, ownerRef, putObj, removeObj } from '../kube/cluster';
import { isPodReady } from '../kube/controllers';
import { ingressRequest } from '../kube/net';
import { admit } from '../kube/manifest';
import type { J, KObj, KubeState } from '../kube/types';
import { dnsLookup } from '../netsim/resolve';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { ACME_GROUP, b64, hash32, hexId, setCondition, suffix, unb64 } from './common';
import { unpem } from '../security/tls';
import { SOLVER_IMAGE } from './kinds';
import { signAcme, type Request } from './issuers';
import { orderName } from './certificates';

/** Where the ingress controller is reachable from the internet (its LoadBalancer address). */
export const CLUSTER_PUBLIC_IP = '203.0.113.10';

function create(ks: KubeState, now: number, doc: J): KObj {
  const r = admit(ks, doc, now, { source: 'cert-manager', mode: 'create' });
  putObj(ks, r.obj);
  return r.obj;
}

/** The order for an ACME CertificateRequest: create it, follow it, and copy the certificate back. */
export function orderFor(ks: KubeState, now: number, cr: KObj, _issuer: KObj, req: Request): void {
  const name = orderName(cr);
  const ns = cr.metadata.namespace!;
  let order = getObj(ks, 'Order', ns, name);
  if (!order) {
    order = create(ks, now, {
      apiVersion: `${ACME_GROUP}/v1`,
      kind: 'Order',
      metadata: { name, namespace: ns, ownerReferences: [ownerRef(cr)], annotations: { 'cert-manager.io/certificate-name': cr.metadata.annotations?.['cert-manager.io/certificate-name'] ?? '' } },
      spec: { dnsNames: req.dnsNames, issuerRef: cr.spec.issuerRef, request: cr.spec.request, ...(req.commonName ? { commonName: req.commonName } : {}), duration: cr.spec.duration },
    });
    emit(ks, now, cr, 'Normal', 'OrderCreated', `Created Order resource ${ns}/${name}`, 'cert-manager-certificaterequests-issuer-acme');
  }
  const state = order.status?.state ?? '';
  if (state === 'valid' && order.status.certificate) {
    cr.status.certificate = order.status.certificate;
    setCondition(cr, now, 'Ready', 'True', 'Issued', 'Certificate fetched from issuer successfully');
    emit(ks, now, cr, 'Normal', 'CertificateIssued', 'Certificate fetched from issuer successfully', 'cert-manager-certificaterequests-issuer-acme');
    return;
  }
  if (state === 'invalid' || state === 'errored') {
    const msg = `Failed to wait for order resource "${name}" to become ready: order is in "${state}" state: ${order.status.reason ?? ''}`;
    setCondition(cr, now, 'Ready', 'False', 'Failed', msg);
    cr.status.failureTime = new Date(now).toISOString().replace(/\.\d{3}Z$/, 'Z');
    emit(ks, now, cr, 'Warning', 'OrderFailed', msg, 'cert-manager-certificaterequests-issuer-acme');
    return;
  }
  setCondition(cr, now, 'Ready', 'False', 'Pending', `Waiting on certificate issuance from order ${ns}/${name}: "${state}"`);
}

/** The solver that can handle `domain` (an http01 solver never solves a wildcard). */
function solverFor(issuer: KObj, domain: string): J | undefined {
  if (domain.startsWith('*.')) return undefined;
  const ok = (sv: J) => {
    const sel = sv.selector;
    if (!sel) return true;
    if (sel.dnsNames?.length) return sel.dnsNames.includes(domain);
    if (sel.dnsZones?.length) return sel.dnsZones.some((z: string) => domain === z || domain.endsWith('.' + z));
    return true;
  };
  return (issuer.spec.acme.solvers ?? []).find((sv: J) => sv.http01?.ingress && ok(sv));
}

export function orderController(host: SimState, ks: KubeState, now: number, issuerOf: (o: KObj) => KObj | undefined): void {
  for (const order of listObjs(ks, 'Order')) {
    order.status ??= {};
    const st = order.status;
    if (st.state === 'valid' || st.state === 'invalid' || st.state === 'errored') continue;
    const issuer = issuerOf(order);
    if (!issuer?.spec.acme) continue;
    const server: string = issuer.spec.acme.server;
    const base = server.replace(/\/directory$/, '');
    const domains: string[] = order.spec.dnsNames ?? [];
    if (!st.state) {
      const id = hash32(order.metadata.uid ?? '');
      st.url = `${base}/acme/order/${id % 1_000_000_000}/${hash32(order.metadata.name)}`;
      st.finalizeURL = `${base}/acme/finalize/${id % 1_000_000_000}/${hash32(order.metadata.name)}`;
      st.authorizations = domains.map((d) => ({ url: `${base}/acme/authz-v3/${hash32(d + order.metadata.uid)}`, identifier: d.replace(/^\*\./, ''), wildcard: d.startsWith('*.'), initialState: 'pending', challenges: [{ type: 'http-01', token: tokenOf(order, d), url: `${base}/acme/chall-v3/${hash32(d + order.metadata.uid)}/${hash32(d)}` }] }));
      st.state = 'pending';
    }
    const unsolvable = domains.find((d) => !solverFor(issuer, d));
    if (unsolvable) {
      st.state = 'errored';
      st.reason = 'Failed to determine a valid solver configuration for the set of domains on the Order: no configured challenge solvers can be used for this challenge';
      emit(ks, now, order, 'Warning', 'Solver', st.reason, 'cert-manager-orders');
      continue;
    }
    const challenges = domains.map((d) => {
      const name = `${order.metadata.name}-${hash32(d)}`;
      let ch = getObj(ks, 'Challenge', order.metadata.namespace, name);
      if (!ch) {
        const token = tokenOf(order, d);
        ch = create(ks, now, {
          apiVersion: `${ACME_GROUP}/v1`,
          kind: 'Challenge',
          metadata: { name, namespace: order.metadata.namespace, ownerReferences: [ownerRef(order)], finalizers: ['finalizer.acme.cert-manager.io'] },
          spec: { authorizationURL: `${base}/acme/authz-v3/${hash32(d + order.metadata.uid)}`, dnsName: d, issuerRef: order.spec.issuerRef, key: `${token}.${hexId(`thumb/${issuer.metadata.uid}`, 43)}`, solver: solverFor(issuer, d), token, type: 'HTTP-01', url: `${base}/acme/chall-v3/${hash32(d + order.metadata.uid)}/${hash32(d)}`, wildcard: false },
        });
        emit(ks, now, order, 'Normal', 'Created', `Created Challenge resource "${name}" for domain "${d}"`, 'cert-manager-orders');
      }
      return ch;
    });
    if (challenges.some((c) => c.status?.state === 'invalid')) {
      st.state = 'invalid';
      st.reason = challenges.find((c) => c.status?.state === 'invalid')!.status.reason;
      continue;
    }
    if (challenges.every((c) => c.status?.state === 'valid')) {
      const csr = unpem<{ keyId: string }>('csr', unb64(order.spec.request))[0] ?? { keyId: '' };
      st.state = 'valid';
      st.certificate = b64(signAcme(server, { dnsNames: domains, keyId: csr.keyId, commonName: order.spec.commonName }, now));
      for (const c of challenges) removeChallenge(ks, c);
      emit(ks, now, order, 'Normal', 'Complete', 'Order completed successfully', 'cert-manager-orders');
    }
  }
  void host;
}

const tokenOf = (order: KObj, d: string) => b64(hexId(`token/${order.metadata.uid}/${d}`, 32)).replace(/[+/=]/g, '').slice(0, 43);

function solverName(ch: KObj): string {
  return `cm-acme-http-solver-${suffix(ch.metadata.uid ?? ch.metadata.name)}`;
}

function removeChallenge(ks: KubeState, ch: KObj): void {
  for (const kind of ['Pod', 'Service', 'Ingress']) {
    const o = getObj(ks, kind, ch.metadata.namespace, solverName(ch));
    if (o) removeObj(ks, o);
  }
  removeObj(ks, ch);
}

/** Present the challenge: the solver pod, its Service and an Ingress for the token path. */
function present(ks: KubeState, now: number, ch: KObj): void {
  const name = solverName(ch);
  const ns = ch.metadata.namespace!;
  const labels = { 'acme.cert-manager.io/http-domain': String(hash32(ch.spec.dnsName)), 'acme.cert-manager.io/http-token': String(hash32(ch.spec.token)), 'acme.cert-manager.io/http01-solver': 'true' };
  const own = { ownerReferences: [ownerRef(ch)] };
  create(ks, now, { apiVersion: 'v1', kind: 'Pod', metadata: { name, namespace: ns, labels, ...own }, spec: { containers: [{ name: 'acmesolver', image: SOLVER_IMAGE, args: ['--listen-port=8089', `--domain=${ch.spec.dnsName}`, `--token=${ch.spec.token}`, `--key=${ch.spec.key}`], ports: [{ containerPort: 8089, name: 'http' }] }], restartPolicy: 'OnFailure' } });
  create(ks, now, { apiVersion: 'v1', kind: 'Service', metadata: { name, namespace: ns, labels, ...own }, spec: { type: 'NodePort', selector: labels, ports: [{ name: 'http', port: 8089, targetPort: 8089, protocol: 'TCP' }] } });
  const ing = ch.spec.solver?.http01?.ingress ?? {};
  create(ks, now, {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'Ingress',
    metadata: { name, namespace: ns, labels, annotations: { 'nginx.ingress.kubernetes.io/whitelist-source-range': '0.0.0.0/0,::/0', ...(ing.class ? { 'kubernetes.io/ingress.class': ing.class } : {}) }, ...own },
    spec: { ...(ing.ingressClassName ? { ingressClassName: ing.ingressClassName } : {}), rules: [{ host: ch.spec.dnsName, http: { paths: [{ path: `/.well-known/acme-challenge/${ch.spec.token}`, pathType: 'ImplementationSpecific', backend: { service: { name, port: { number: 8089 } } } }] } }] },
  });
}

/** The solver answers the token with the key authorization (it serves files from /srv). */
function arm(ks: KubeState, ch: KObj): void {
  const pod = getObj(ks, 'Pod', ch.metadata.namespace, solverName(ch));
  const rt = pod ? ks.runtime[pod.metadata.uid!] : undefined;
  if (!rt?.fs) return;
  const v = new Vfs(rt.fs, { name: 'root', groups: ['root'] });
  const path = `/srv/.well-known/acme-challenge/${ch.spec.token}`;
  if (!v.exists(path)) {
    v.mkdir('/srv/.well-known/acme-challenge', { parents: true });
    v.writeFile(path, ch.spec.key);
  }
}

/** cert-manager's propagation self-check: what a client on the internet would get. */
function selfCheck(host: SimState, ks: KubeState, now: number, ch: KObj): string | null {
  const d: string = ch.spec.dnsName;
  const path = `/.well-known/acme-challenge/${ch.spec.token}`;
  const url = `http://${d}${path}`;
  const failed = (why: string) => `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request '${url}': Get "${url}": ${why}`;
  const ip = dnsLookup(host, d, 'A')?.answers[0]?.value;
  if (!ip) return failed(`dial tcp: lookup ${d} on 10.96.0.10:53: no such host`);
  if (ip !== CLUSTER_PUBLIC_IP) return failed(`dial tcp ${ip}:80: connect: connection timed out`);
  const r = ingressRequest(ks, d, path, now);
  if (r.kind !== 'response') return failed('EOF');
  if (r.res.status !== 200) return `Waiting for HTTP-01 challenge propagation: wrong status code '${r.res.status}', expected '200'`;
  if (r.res.body.trim() !== ch.spec.key) return `Waiting for HTTP-01 challenge propagation: did not get expected response when querying endpoint, expected "${ch.spec.key}" but got: ${r.res.body.slice(0, 40).replace(/\s+/g, ' ')}... (truncated)`;
  return null;
}

export function challengeController(host: SimState, ks: KubeState, now: number): void {
  for (const ch of listObjs(ks, 'Challenge')) {
    ch.status ??= {};
    const st = ch.status;
    if (st.state === 'valid' || st.state === 'invalid') continue;
    if (!st.state) {
      Object.assign(st, { processing: true, presented: false, state: 'pending', reason: '' });
      emit(ks, now, ch, 'Normal', 'Started', 'Challenge scheduled for processing', 'cert-manager-challenges');
      continue;
    }
    if (!st.presented) {
      present(ks, now, ch);
      st.presented = true;
      emit(ks, now, ch, 'Normal', 'Presented', 'Presented challenge using HTTP-01 challenge mechanism', 'cert-manager-challenges');
      continue;
    }
    arm(ks, ch);
    const pod = getObj(ks, 'Pod', ch.metadata.namespace, solverName(ch));
    const problem = pod && isPodReady(pod) ? selfCheck(host, ks, now, ch) : `Waiting for HTTP-01 challenge propagation: failed to perform self check GET request 'http://${ch.spec.dnsName}/.well-known/acme-challenge/${ch.spec.token}': the solver pod is not ready yet`;
    if (problem) {
      st.reason = problem;
      continue;
    }
    Object.assign(st, { processing: false, presented: false, state: 'valid', reason: 'Successfully authorized domain' });
    emit(ks, now, ch, 'Normal', 'DomainVerified', `Domain "${ch.spec.dnsName}" verified with "HTTP-01" validation`, 'cert-manager-challenges');
  }
}
