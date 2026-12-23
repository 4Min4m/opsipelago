/** `oc expose`, `oc create route`, `oc set route-backends`. */
import { authorize, findOne, KubectlError, namespaceOf, parseFlags, targets, type Flags, type KCtx } from '../../kube/cli/common';
import { createRoute as store } from './store';
import { getObj, infoOf, listObjs, qualified } from '../../kube/cluster';
import { kubectlExpose } from '../../kube/cli/workloads';
import { table } from '../../kube/printers';
import type { J, KObj } from '../../kube/types';
import { backendsOf } from '../router';

/** The port a route points at when none is asked for: the Service port's name, or (for unnamed ports) its target. */
function defaultPort(svc: KObj, force: boolean): J | undefined {
  const tcp = ((svc.spec.ports ?? []) as J[]).filter((p) => (p.protocol ?? 'TCP') === 'TCP');
  if (!tcp.length) throw new KubectlError(`error: service "${svc.metadata.name}" doesn't support TCP`);
  const p = tcp[0];
  if (p.name) return { targetPort: p.name };
  return tcp.length > 1 || force ? { targetPort: p.targetPort ?? p.port } : { targetPort: p.targetPort ?? p.port };
}

const portValue = (v: string) => (/^\d+$/.test(v) ? Number(v) : v);

export function expose(k: KCtx, argv: string[]): number {
  const word = argv.find((a) => !a.startsWith('-')) ?? '';
  if (!/^(svc|service|services)(\/|$)/.test(word)) {
    if (argv.some((a) => /^--(hostname|path)/.test(a))) throw new KubectlError(`error: cannot use --hostname or --path when exposing a ${word.split('/')[0]}: expose the service it makes`);
    return kubectlExpose(k, argv);
  }
  const f = parseFlags('expose', argv, { value: ['hostname', 'path', 'port', 'name', 'wildcard-policy', 'type', 'target-port', 'protocol', 'l', 'labels', 'generator', 'dry-run', 'o', 'output'], alias: { l: 'labels', o: 'output' } });
  // With a type or a target port the user wants another Service, as kubectl makes it.
  if (f.flags.type) throw new KubectlError('error: cannot use --type when exposing route');
  if (f.flags['target-port']) throw new KubectlError('error: cannot use --target-port when exposing route');
  if (f.flags.protocol) throw new KubectlError('error: cannot use --protocol when exposing route');
  const wild = (f.flags['wildcard-policy'] as string | undefined) ?? 'None';
  if (!['None', 'Subdomain'].includes(wild)) throw new KubectlError('error: only "Subdomain" or "None" are supported for wildcard-policy');
  const ns = namespaceOf(k, f);
  const t = targets(f.args)[0];
  if (!t?.names.length) throw new KubectlError('error: you must provide one or more resources by argument or filename');
  authorize(k, 'get', t.res, ns, t.names[0]);
  const svc = findOne(k, t.res, ns, t.names[0]);
  const labels = f.flags.labels ? Object.fromEntries((f.flags.labels as string).split(',').map((p) => p.split('=') as [string, string])) : svc.metadata.labels;
  const port = f.flags.port ? { targetPort: portValue(f.flags.port as string) } : defaultPort(svc, true);
  const name = (f.flags.name as string | undefined) ?? svc.metadata.name;
  return store(k, f, { apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: { name, ...(labels ? { labels } : {}) }, spec: { ...(f.flags.hostname ? { host: f.flags.hostname } : {}), ...(f.flags.path ? { path: f.flags.path } : {}), port, to: { kind: 'Service', name: svc.metadata.name, weight: 100 }, ...(wild !== 'None' ? { wildcardPolicy: wild } : {}) } }, ns, 'exposed');
}

const TYPES = ['edge', 'passthrough', 'reencrypt'];

function pemFile(k: KCtx, f: Flags, flag: string): string | undefined {
  const path = f.flags[flag] as string | undefined;
  if (!path) return undefined;
  try {
    return k.ctx.vfs.readFile(k.ctx.resolve(path));
  } catch {
    throw new KubectlError(`error: open ${path}: no such file or directory`);
  }
}

export function createRouteCommand(k: KCtx, argv: string[]): number {
  const [type, ...rest] = argv;
  if (!type || !TYPES.includes(type)) throw new KubectlError(`error: ${type ? `unknown command "${type}"` : 'must specify the type of route'} (edge, passthrough or reencrypt)\nSee 'oc create route -h' for help and examples`);
  const f = parseFlags(`create route ${type}`, rest, { value: ['service', 'hostname', 'path', 'port', 'insecure-policy', 'cert', 'key', 'ca-cert', 'dest-ca-cert', 'wildcard-policy', 'dry-run', 'o', 'output'], alias: { o: 'output' } });
  const only: Record<string, string[]> = { edge: ['dest-ca-cert'], passthrough: ['cert', 'key', 'ca-cert', 'dest-ca-cert', 'path'], reencrypt: [] };
  const wrong = only[type].find((x) => f.flags[x] !== undefined);
  if (wrong) throw new KubectlError(`error: unknown flag: --${wrong}\nSee 'oc create route ${type} --help' for usage.`);
  const ns = namespaceOf(k, f);
  const name = f.flags.service as string | undefined;
  if (!name) throw new KubectlError('error: you need to provide a service name via --service');
  const svc = getObj(k.ks, 'Service', ns, name);
  let port = f.flags.port ? { targetPort: portValue(f.flags.port as string) } : undefined;
  if (!port) {
    if (!svc) throw new KubectlError('error: you need to provide a route port via --port when exposing a non-existent service');
    port = defaultPort(svc, false) as { targetPort: string | number };
  }
  const certificate = pemFile(k, f, 'cert');
  const key = pemFile(k, f, 'key');
  const caCertificate = pemFile(k, f, 'ca-cert');
  const destinationCACertificate = pemFile(k, f, 'dest-ca-cert');
  const tls = { termination: type, ...(certificate ? { certificate } : {}), ...(key ? { key } : {}), ...(caCertificate ? { caCertificate } : {}), ...(destinationCACertificate ? { destinationCACertificate } : {}), ...(f.flags['insecure-policy'] ? { insecureEdgeTerminationPolicy: f.flags['insecure-policy'] } : {}) };
  const wild = f.flags['wildcard-policy'] as string | undefined;
  return store(k, f, { apiVersion: 'route.openshift.io/v1', kind: 'Route', metadata: { name: f.args[0] ?? name, ...(svc?.metadata.labels ? { labels: svc.metadata.labels } : {}) }, spec: { ...(f.flags.hostname ? { host: f.flags.hostname } : {}), ...(f.flags.path ? { path: f.flags.path } : {}), port, tls, to: { kind: 'Service', name, weight: 100 }, ...(wild ? { wildcardPolicy: wild } : {}) } }, ns, 'created');
}

/** `oc set route-backends web a=80 b=20 | --adjust b=+10% | --zero | --equal` */
export function routeBackends(k: KCtx, argv: string[]): number {
  const f = parseFlags('set route-backends', argv, { bool: ['adjust', 'zero', 'equal', 'all', 'local', 'no-headers'], value: ['dry-run', 'o', 'output', 'l', 'selector'], alias: { o: 'output', l: 'selector' } });
  const ns = namespaceOf(k, f);
  const pairs = f.args.filter((a) => a.includes('='));
  const names = f.args.filter((a) => !a.includes('='));
  const info = infoOf('Route');
  if (!names.length && !f.flags.all) throw new KubectlError('error: one or more routes must be specified');
  const routes = names.length ? names.flatMap((n) => (/^routes?$/.test(n) ? [] : [findOne(k, info, ns, n.replace(/^routes?(\.route\.openshift\.io)?\//, ''))])) : listObjs(k.ks, 'Route', ns);
  if (!pairs.length && !f.flags.zero && !f.flags.equal) {
    authorize(k, 'get', info, ns, routes[0]?.metadata.name);
    const rows = routes.flatMap((r) => {
      const all = backendsOf(r);
      const total = all.reduce((n, b) => n + (b.weight ?? 0), 0);
      return all.map((b, i) => [`routes/${r.metadata.name}`, b.kind, b.name, total ? `${b.weight} (${Math.floor((b.weight * 100) / total)}%)` : '0', i === 0 ? '' : ''].slice(0, 4));
    });
    k.out(table([['NAME', 'KIND', 'TO', 'WEIGHT'], ...rows]));
    return 0;
  }
  if (f.flags.adjust && pairs.length !== 1) throw new KubectlError('error: only one backend may be specified when adjusting');
  for (const r of routes) {
    authorize(k, 'patch', info, ns, r.metadata.name);
    let all = backendsOf(r).map((b) => ({ kind: 'Service', name: b.name as string, weight: (b.weight ?? 100) as number }));
    if (f.flags.zero) all.forEach((b) => (b.weight = 0));
    else if (f.flags.equal) all.forEach((b) => (b.weight = 100));
    else {
      const asked = pairs.map((p) => {
        const m = /^([^=]+)=([+-]?)(\d+)(%?)$/.exec(p);
        if (!m) throw new KubectlError(`error: invalid argument "${p}": expected NAME=WEIGHT, or NAME=[+|-]PERCENT% with --adjust`);
        return { name: m[1], sign: m[2], n: Number(m[3]), pct: m[4] === '%' };
      });
      if (f.flags.adjust) {
        const a = asked[0];
        const b = all.find((x) => x.name === a.name);
        if (!b) throw new KubectlError(`error: backend ${a.name} is not in route ${r.metadata.name}`);
        const total = all.reduce((n, x) => n + x.weight, 0) || 100;
        const others = all.filter((x) => x !== b);
        const cur = b.weight / total;
        const next = Math.min(1, Math.max(0, a.sign ? cur + ((a.sign === '-' ? -1 : 1) * a.n) / 100 : a.n / 100));
        if (!a.pct) b.weight = Math.max(0, a.sign ? b.weight + (a.sign === '-' ? -a.n : a.n) : a.n);
        else {
          const rest = others.reduce((n, x) => n + x.weight, 0);
          b.weight = Math.round(next * 100);
          for (const o of others) o.weight = Math.round((1 - next) * 100 * (rest ? o.weight / rest : 1 / others.length));
        }
      } else {
        // Backends that aren't named leave the route.
        const seen = new Set<string>();
        for (const a of asked) {
          if (seen.has(a.name)) throw new KubectlError(`error: backend name ${a.name} may only be specified once`);
          seen.add(a.name);
          if (a.n > 256) throw new KubectlError(`The Route "${r.metadata.name}" is invalid: spec.to.weight: Invalid value: ${a.n}: weight must be an integer between 0 and 256`);
        }
        all = asked.map((a) => ({ kind: 'Service', name: a.name, weight: a.n }));
      }
    }
    if (all.length > 4) throw new KubectlError(`The Route "${r.metadata.name}" is invalid: spec.alternateBackends: Required value: cannot specify more than 3 alternate backends`);
    const [to, ...alternates] = all;
    r.spec.to = to;
    if (alternates.length) r.spec.alternateBackends = alternates;
    else delete r.spec.alternateBackends;
    k.out(`${qualified('Route', r.metadata.name)} backends updated\n`);
  }
  return 0;
}
