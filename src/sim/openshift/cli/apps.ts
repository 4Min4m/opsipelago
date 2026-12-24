/** `oc new-app` (from an image or an image stream), `oc status`. */
import { authorize, KubectlError, namespaceOf, parseFlags, selectorMatches, type Flags, type KCtx } from '../../kube/cli/common';
import { getObj, infoOf, listObjs, parseIso } from '../../kube/cluster';
import { isPodReady } from '../../kube/controllers';
import { fullRef, resolveImage } from '../../kube/images';
import { kyaml } from '../../kube/printers';
import type { J, KObj } from '../../kube/types';
import { humanAge } from '../kinds';
import { backendsOf } from '../router';
import { DISPLAY } from '../projects';
import { apiServer } from '../types';
import { buildsOf, finished, fromOf, numberOf, strategyOf } from '../build/controller';
import { digestOf, latestImage, pullSpec, REGISTRY, streamController, TRIGGERS, triggersOf } from '../build/streams';
import { createAll, isSource, sourceApp } from './builds';
import { createObject } from './store';
import { appFromTemplate, storedTemplate } from '../selfservice/templates';

// ------------------------------------------------------------------ new-app

/** What the image's own labels say (`io.k8s.display-name`, …), shown by new-app. */
const LABELS: Record<string, { name: string; description?: string; tags?: string }> = {
  'registry.access.redhat.com/ubi9/httpd-24': { name: 'Apache httpd 2.4', description: 'Apache httpd 2.4 available as container, is a powerful, efficient, and extensible web server.', tags: 'builder, httpd, httpd-24' },
  'registry.access.redhat.com/ubi9/ubi': { name: 'Red Hat Universal Base Image 9', description: 'The Universal Base Image is designed and engineered to be the base layer for all of your containerized applications, middleware and utilities.', tags: 'base rhel9' },
};
const HOSTS: Record<string, string> = { 'docker.io': 'Docker Hub' };

/** Images that declare a volume (`VOLUME` in their Dockerfile). */
const VOLUMES: Record<string, string[]> = { postgres: ['/var/lib/postgresql/data'], mysql: ['/var/lib/mysql'], mariadb: ['/var/lib/mysql'], redis: ['/data'], mongo: ['/data/configdb', '/data/db'] };

const digest = digestOf;

export function newApp(k: KCtx, argv: string[]): number {
  const f = parseFlags('new-app', argv, {
    bool: ['L', 'list', 'S', 'search', 'allow-missing-images', 'dry-run', 'insecure-registry', 'as-deployment-config'],
    value: ['image', 'docker-image', 'i', 'image-stream', 'name', 'e', 'env', 'l', 'labels', 'o', 'output', 'template', 'code', 'strategy', 'context-dir', 'f', 'file', 'p', 'param', 'env-file', 'import-mode', 'param-file'],
    alias: { i: 'image-stream', e: 'env', l: 'labels', o: 'output', f: 'file', p: 'param', L: 'list', S: 'search' },
  });
  for (const x of ['list', 'search', 'as-deployment-config', 'env-file']) if (f.flags[x] !== undefined) throw new KubectlError(`opsipelago: 'oc new-app --${x}' is real, but not simulated; use --image=IMAGE or --image-stream=NAME`);
  const env = [...(f.multi.env ?? []), ...f.args.filter((a) => /^[A-Za-z_]\w*=/.test(a))];
  const components = f.args.filter((a) => !/^[A-Za-z_]\w*=/.test(a));
  if (f.flags.template || f.flags.file) return appFromTemplate(k, f, f.flags.template as string | undefined);
  if (f.flags.code || f.flags.strategy || components.some((c) => isSource(c))) return fromSource(k, f, components, env);
  const stream = f.flags['image-stream'] as string | undefined;
  const given = (f.flags.image ?? f.flags['docker-image'] ?? components[0]) as string | undefined;
  if (!given && !stream) throw new KubectlError("error: You must specify one or more images, image streams, templates, or source code locations to create an application.\n\nTo list all local templates and image streams, use:\n\n  oc new-app -L\n\nTo search templates, image streams, and container images that match the arguments provided, use:\n\n  oc new-app -S php\n  oc new-app -S --template=rails");
  const ns = namespaceOf(k, f);
  if (!getObj(k.ks, 'Namespace', undefined, ns)) throw new KubectlError(`Error from server (NotFound): namespaces "${ns}" not found`);

  // An image stream tag of this project, or a container image from a registry.
  let ref = given ?? '';
  let tag = 'latest';
  let found: string;
  let isName = '';
  const isWord = stream ?? (/^[a-z0-9.-]+(:[\w.-]+)?$/.test(ref) && !f.flags.image && !f.flags['docker-image'] ? ref : '');
  const [streamName, streamTag = 'latest'] = isWord.split(':');
  const at = [ns, 'openshift'].find((x) => isWord && getObj(k.ks, 'ImageStream', x, streamName)) ?? ns;
  const is = isWord ? getObj(k.ks, 'ImageStream', at, streamName) : undefined;
  if (isWord && !is && !stream && !isWord.includes(':') && storedTemplate(k, isWord, ns, true)) return appFromTemplate(k, f, isWord);
  if (stream && !is) throw new KubectlError(`error: unable to locate any images in image streams with name "${streamName}"\n\nThe 'oc new-app' command will match arguments to the following types:\n\n  1. Images tagged into image streams in the current project or the 'openshift' project\n     - if you don't specify a tag, we'll add ':latest'\n  2. Images in the container storage, on remote registries, or on the local container engine\n  3. Templates in the current project or the 'openshift' project\n  4. Git repository URLs or local paths that point to Git repositories\n\n--allow-missing-images can be used to point to an image that does not exist yet.\n\nSee 'oc new-app -h' for examples.`);
  if (is) {
    const item = latestImage(k.ks, at, `${streamName}:${streamTag}`);
    if (!item) throw new KubectlError(`error: multiple images or templates matched "${isWord}": 0\n\nThe argument "${isWord}" could apply to the following container images, OpenShift image streams, or templates:\n\n* Image stream "${streamName}" (tag "${streamTag}" not found)`);
    ref = pullSpec(k.ks, item);
    tag = streamTag;
    isName = streamName;
    const built = item.dockerImageReference.startsWith(REGISTRY);
    found = `Found image ${item.image.slice(7, 14)} (${built ? humanAge(k.now - parseIso(item.created)).toLowerCase() : '4 months'} old) in image stream "${at === ns ? '' : `${at}/`}${streamName}" under tag "${tag}" for "${isWord}"`;
  } else {
    const full = fullRef(ref);
    const m = /^(.*?):([^:/@]+)$/.exec(full.replace(/@sha256.*$/, ''));
    tag = m?.[2] ?? 'latest';
    const host = full.split('/')[0];
    found = `Found container image ${digest(full).slice(0, 7)} (4 months old) from ${HOSTS[host] ?? host} for "${ref}"`;
  }
  const image = resolveImage(k.ks, ref);
  if (!image.ok) throw new KubectlError(`error: unable to locate any local docker images with name "${ref}"\n\nThe 'oc new-app' command will match arguments to the following types:\n\n  1. Images tagged into image streams in the current project or the 'openshift' project\n     - if you don't specify a tag, we'll add ':latest'\n  2. Images in the container storage, on remote registries, or on the local container engine\n  3. Templates in the current project or the 'openshift' project\n  4. Git repository URLs or local paths that point to Git repositories\n\n--allow-missing-images can be used to point to an image that does not exist yet.\n\nSee 'oc new-app -h' for examples.`);
  const repo = fullRef(ref).replace(/@sha256.*$/, '').replace(/:[^:/]+$/, '');
  const name = (f.flags.name as string | undefined) ?? (is ? streamName : repo.split('/').pop()!);
  if (!/^[a-z]([-a-z0-9]*[a-z0-9])?$/.test(name) || name.length > 63) throw new KubectlError(`error: invalid name: ${name}. Must be an a lower case alphanumeric (a-z, and 0-9) string with a maximum length of 58 characters, where the first character is a letter (a-z), and the '-' character is allowed anywhere except the first or last character.`);
  isName ||= name;

  const ports = image.image.spec.listen ?? [];
  const labels = f.flags.labels ? Object.fromEntries((f.flags.labels as string).split(',').map((p) => p.split('=') as [string, string])) : { app: name, 'app.kubernetes.io/component': name, 'app.kubernetes.io/instance': name };
  const by = { 'openshift.io/generated-by': 'OpenShiftNewApp' };
  const envList = env.map((e) => ({ name: e.slice(0, e.indexOf('=')), value: e.slice(e.indexOf('=') + 1) }));
  const volumes = VOLUMES[repo.replace(/^docker\.io\/(library\/)?/, '')] ?? [];
  const objs: J[] = [];
  if (!is) objs.push({ apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name: isName, labels, annotations: by }, spec: { lookupPolicy: { local: false }, tags: [{ annotations: { 'openshift.io/imported-from': ref }, from: { kind: 'DockerImage', name: ref }, generation: null, importPolicy: { importMode: 'Legacy' }, name: tag, referencePolicy: { type: 'Source' } }] } });
  objs.push({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, labels, annotations: { ...by, 'image.openshift.io/triggers': JSON.stringify([{ from: { kind: 'ImageStreamTag', name: `${isName}:${tag}`, ...(at === ns ? {} : { namespace: at }) }, fieldPath: `spec.template.spec.containers[?(@.name=="${name}")].image` }]) } },
    spec: { replicas: 1, selector: { matchLabels: { deployment: name } }, template: { metadata: { labels: { deployment: name }, annotations: by }, spec: { containers: [{ name, image: ref, ...(envList.length ? { env: envList } : {}), ...(ports.length ? { ports: ports.map((p) => ({ containerPort: p, protocol: 'TCP' })) } : {}), resources: {}, ...(volumes.length ? { volumeMounts: volumes.map((v, i) => ({ mountPath: v, name: `${name}-volume-${i + 1}` })) } : {}) }], ...(volumes.length ? { volumes: volumes.map((_, i) => ({ name: `${name}-volume-${i + 1}`, emptyDir: {} })) } : {}) } } },
  });
  if (ports.length) objs.push({ apiVersion: 'v1', kind: 'Service', metadata: { name, labels, annotations: by }, spec: { ports: ports.map((p) => ({ name: `${p}-tcp`, port: p, protocol: 'TCP', targetPort: p })), selector: { deployment: name } } });
  if (f.flags.output) {
    if (f.flags.output !== 'yaml' && f.flags.output !== 'json') throw new KubectlError(`error: unable to match a printer suitable for the output format "${String(f.flags.output)}"`);
    const doc = { apiVersion: 'v1', items: objs, kind: 'List', metadata: {} };
    k.out(f.flags.output === 'yaml' ? kyaml(doc) : JSON.stringify(doc, null, 4) + '\n');
    return 0;
  }
  const about = LABELS[repo];
  k.out(`--> ${found}\n\n`);
  if (about) k.out(`    ${about.name} \n    ${'-'.repeat(about.name.length)} \n${about.description ? `    ${about.description}\n\n` : ''}${about.tags ? `    Tags: ${about.tags}\n\n` : ''}`);
  if (!is) k.out(`    * An image stream tag will be created as "${isName}:${tag}" that will track this image\n`);
  if (ports.length) k.out(`    * Port${ports.length > 1 ? 's' : ''} ${ports.map((p) => `${p}/tcp`).join(', ')} will be load balanced by service "${name}"\n      * Other containers can access this service through the hostname "${name}"\n`);
  if (volumes.length) k.out('    * This image declares volumes and will default to use non-persistent, host-local storage.\n      You can add persistent volumes later by running \'oc set volume deployment/' + name + " --add ...'\n");
  if (!image.image.spec.user) k.note(`    * WARNING: Image "${ref}" runs as the 'root' user which may not be permitted by your cluster administrator\n`);
  k.out(`\n--> Creating resources${f.flags['dry-run'] ? ' (dry run)' : ''} ...\n`);
  let failed = 0;
  const made: string[] = [];
  for (const o of objs) {
    const what = { ImageStream: 'imagestream.image.openshift.io', Deployment: 'deployment.apps', Service: 'service' }[o.kind as string]!;
    if (f.flags['dry-run']) {
      k.out(`    ${what} "${o.metadata.name}" created (dry run)\n`);
      continue;
    }
    try {
      createObject(k, o, ns);
      made.push(o.kind);
      if (o.kind === 'ImageStream') streamController(k.ks, k.now);
      k.out(`    ${what} "${o.metadata.name}" created\n`);
    } catch (e) {
      if (!(e instanceof KubectlError)) throw e;
      failed++;
      k.err(`    error: ${e.message.replace(/^(error|Error from server \([^)]*\)|Error from server): /, '')}\n`);
    }
  }
  if (failed) {
    k.out('--> Failed\n');
    return 1;
  }
  k.out(`--> Success${f.flags['dry-run'] ? ' (dry run)' : ''}\n`);
  if (ports.length) k.out(`    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:\n     'oc expose service/${name}' \n`);
  k.out("    Run 'oc status' to view your app.\n");
  return 0;
}

/** `oc new-app` with source code: a build, and a deployment that follows the image it makes. */
function fromSource(k: KCtx, f: Flags, components: string[], env: string[]): number {
  const ns = namespaceOf(k, f);
  if (!getObj(k.ks, 'Namespace', undefined, ns)) throw new KubectlError(`Error from server (NotFound): namespaces "${ns}" not found`);
  const r = sourceApp(k, f, components, env, 'new-app');
  const { name, ports } = r;
  const labels = r.objs[r.objs.length - 1].metadata.labels;
  const by = { 'openshift.io/generated-by': 'OpenShiftNewApp' };
  const envList = env.map((e) => ({ name: e.slice(0, e.indexOf('=')), value: e.slice(e.indexOf('=') + 1) }));
  r.objs.push({
    apiVersion: 'apps/v1',
    kind: 'Deployment',
    metadata: { name, labels, annotations: { ...by, [TRIGGERS]: JSON.stringify([{ from: { kind: 'ImageStreamTag', name: r.output }, fieldPath: `spec.template.spec.containers[?(@.name=="${name}")].image` }]) } },
    spec: { replicas: 1, selector: { matchLabels: { deployment: name } }, template: { metadata: { labels: { deployment: name }, annotations: by }, spec: { containers: [{ name, image: ' ', ...(envList.length ? { env: envList } : {}), ...(ports.length ? { ports: ports.map((p) => ({ containerPort: p, protocol: 'TCP' })) } : {}), resources: {} }] } } },
  });
  if (ports.length) r.objs.push({ apiVersion: 'v1', kind: 'Service', metadata: { name, labels, annotations: by }, spec: { ports: ports.map((p) => ({ name: `${p}-tcp`, port: p, protocol: 'TCP', targetPort: p })), selector: { deployment: name } } });
  if (f.flags.output) {
    const doc = { apiVersion: 'v1', items: r.objs, kind: 'List', metadata: {} };
    k.out(f.flags.output === 'yaml' ? kyaml(doc) : JSON.stringify(doc, null, 4) + '\n');
    return 0;
  }
  k.out(r.text + '\n');
  const dry = !!f.flags['dry-run'];
  if (!createAll(k, r.objs, ns, dry)) return 1;
  if (dry) return 0;
  k.out(`    Build scheduled, use 'oc logs -f buildconfig/${name}' to track its progress.\n`);
  if (ports.length) k.out(`    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:\n     'oc expose service/${name}' \n`);
  k.out("    Run 'oc status' to view your app.\n");
  return 0;
}

// ------------------------------------------------------------------ status

const ago = (now: number, o: KObj) => humanAge(now - parseIso(o.metadata.creationTimestamp)).toLowerCase();

function podSummary(ready: number, wanted: number, restarts: number): string {
  const warn = restarts ? ` (warning: ${restarts} restarts)` : '';
  if (ready !== wanted) return `${ready}/${wanted} pods${warn}`;
  return `${ready} pod${ready === 1 ? '' : 's'}${warn}`;
}

function exposed(r: KObj): string {
  const c = r.status?.ingress?.[0]?.conditions?.[0];
  if (c?.status === 'False') return `route/${r.metadata.name} not accepted: ${c.reason}: ${c.message}`;
  const t = r.spec.tls;
  const extra = !t ? '' : t.termination === 'passthrough' ? ' (passthrough)' : t.termination === 'reencrypt' ? ' (reencrypt)' : t.insecureEdgeTerminationPolicy === 'Redirect' ? ' (redirects)' : t.insecureEdgeTerminationPolicy === 'Allow' ? ' (and http)' : '';
  return `${t ? 'https' : 'http'}://${r.spec.host}${extra}${r.spec.port ? ` to pod port ${r.spec.port.targetPort}` : ''}`;
}

function servicePorts(s: KObj): string {
  const ports = (s.spec.ports ?? []) as J[];
  const out = (p: J) => String(s.spec.type === 'NodePort' ? p.nodePort : p.port);
  if (!ports.length) return ' no ports';
  if (ports.length === 1) return `:${out(ports[0])}${s.spec.clusterIP === 'None' || String(ports[0].targetPort) === out(ports[0]) ? '' : ` -> ${ports[0].targetPort}`}`;
  return ` ports ${ports.map((p) => (p.port === p.targetPort ? p.targetPort : `${out(p)}->${p.targetPort}`)).join(', ')}`;
}

export function status(k: KCtx, argv: string[]): number {
  const f = parseFlags('status', argv, { bool: ['suggest', 'v', 'all'], value: ['o', 'output'], alias: { o: 'output' } });
  if (f.flags.output || f.flags['all-namespaces']) throw new KubectlError(`opsipelago: 'oc status ${f.flags.output ? '-o' : '--all-namespaces'}' is not simulated; use oc status -n PROJECT`);
  const { ks, now } = k;
  const ns = namespaceOf(k, f);
  const project = getObj(ks, 'Namespace', undefined, ns);
  authorize(k, 'get', infoOf('Project'), ns, ns);
  if (!project) throw new KubectlError(`Error from server (NotFound): namespaces "${ns}" not found`);
  authorize(k, 'list', infoOf('Pod'), ns);
  const display = project.metadata.annotations?.[DISPLAY];
  const lines = [`In project ${display && display !== ns ? `${display} (${ns})` : ns} on server ${apiServer(ks.openshift!)}`];
  const services = listObjs(ks, 'Service', ns);
  const deployments = listObjs(ks, 'Deployment', ns);
  const sets = listObjs(ks, 'StatefulSet', ns);
  const daemons = listObjs(ks, 'DaemonSet', ns);
  const jobs = listObjs(ks, 'Job', ns);
  const pods = listObjs(ks, 'Pod', ns).filter((p) => !p.metadata.deletionTimestamp);
  const routes = listObjs(ks, 'Route', ns);
  const images = (spec: J) => ((spec?.containers ?? []) as J[]).map((c) => c.image).join(',');
  const restarts = (ps: KObj[]) => Math.max(0, ...ps.flatMap((p) => ((p.status?.containerStatuses ?? []) as J[]).map((c) => c.restartCount ?? 0)));
  const owned = (o: KObj) => pods.filter((p) => (p.metadata.ownerReferences ?? []).some((r: J) => r.uid === o.metadata.uid));
  const builders = listObjs(ks, 'BuildConfig', ns);
  const shown = new Set<KObj>();
  const pipeline = (bc: KObj): string => {
    const src = bc.spec.source as J;
    const from = fromOf(bc.spec.strategy);
    const what = src.git ? `${src.git.uri}${src.git.ref ? `#${src.git.ref}` : ''}` : src.dockerfile !== undefined ? 'Dockerfile' : 'uploaded code';
    return `bc/${bc.metadata.name} ${strategyOf(bc.spec.strategy).toLowerCase()} builds ${what}${from ? ` on ${from.kind === 'ImageStreamTag' ? (from.namespace && from.namespace !== ns ? `${from.namespace}/${from.name}` : `istag/${from.name}`) : from.name}` : ''}`;
  };
  const wrap = (l: string) => (l.length > 120 && l.includes(' <- ') ? [l.split(' <- ')[0] + ' <-', l.slice(l.indexOf(' <- ') + 4)] : [l]);
  const phase = (b: KObj): string => {
    const p = b.status?.phase as string;
    const t = b.status?.completionTimestamp ?? b.status?.startTimestamp ?? b.metadata.creationTimestamp;
    const time = humanAge(now - parseIso(t)).toLowerCase();
    const r = b.spec.revision?.git;
    const rev = r ? ` - ${String(r.commit).slice(0, 7)}${r.message ? `: ${r.message}${r.author ? ` (${r.author.name} <${r.author.email}>)` : ''}` : ''}` : '';
    return `build #${numberOf(b)} ${p === 'Complete' ? `succeeded ${time} ago` : p === 'Error' ? `stopped with an error ${time} ago` : p === 'Failed' ? `failed ${time} ago` : `${p.toLowerCase()} for ${time}`}${rev}`;
  };
  const buildLines = (bc: KObj): string[] => {
    const all = buildsOf(ks, bc);
    const good = all.find((b) => b.status?.phase === 'Complete');
    const bad = all.find((b) => ['Failed', 'Error', 'Cancelled'].includes(b.status?.phase));
    const active = all.filter((b) => !finished(b));
    const later = bad && (!good || numberOf(bad) > numberOf(good));
    const past = active.length ? (later ? [bad, good] : [good, bad]) : later ? [bad] : [];
    const out = [...active, ...past].filter((b): b is KObj => !!b).map(phase);
    return out.length || good ? out : ['not built yet'];
  };
  const describeDeployment = (d: KObj): string[] => {
    const rss = listObjs(ks, 'ReplicaSet', ns)
      .filter((r) => (r.metadata.ownerReferences ?? []).some((x: J) => x.uid === d.metadata.uid))
      .map((r) => ({ r, n: Number(r.metadata.annotations?.['deployment.kubernetes.io/revision'] ?? 1) }))
      .sort((a, b) => b.n - a.n);
    const from = triggersOf(d)[0]?.from;
    const bc = from && builders.find((b) => b.spec.output?.to?.name === from.name && (b.spec.output.to.namespace ?? ns) === (from.namespace ?? ns));
    if (bc) shown.add(bc);
    const istag = from ? (from.namespace && from.namespace !== ns ? `${from.namespace}/${from.name}` : `istag/${from.name}`) : '';
    return [
      ...(from ? wrap(`deployment/${d.metadata.name} deploys ${istag}${bc ? ` <- ${pipeline(bc)}` : ''} `) : [`deployment/${d.metadata.name} deploys ${images(d.spec.template.spec)}`]),
      ...(bc ? buildLines(bc).map((l) => `  ${l}`) : []),
      ...rss.slice(0, 2).map(({ r, n }, i) => {
        const mine = owned(r);
        const want = r.spec.replicas ?? 0;
        if (i > 0 && !want && !mine.length) return `  deployment #${n} deployed ${ago(now, r)} ago`;
        const ready = mine.filter(isPodReady).length;
        const change = want > mine.length ? ` growing to ${want}` : want < mine.length ? ` reducing to ${want}` : '';
        return `  deployment #${n} ${i === 0 && d.status?.updatedReplicas !== d.spec.replicas ? 'running' : 'running'} for ${ago(now, r)}${want || mine.length ? ` - ${podSummary(ready, want, restarts(mine))}${change}` : ''}`;
      }),
    ];
  };
  const describeSet = (o: KObj, word: string): string[] => {
    const mine = owned(o);
    const want = o.kind === 'DaemonSet' ? o.status?.desiredNumberScheduled ?? 0 : o.spec.replicas ?? 1;
    return [`${word}/${o.metadata.name} manages ${images(o.spec.template.spec)}`, `  created ${ago(now, o)} ago - ${podSummary(mine.filter(isPodReady).length, want, restarts(mine))}`];
  };
  const covered = new Set<KObj>();
  const selects = (s: KObj, labels: Record<string, string> | undefined) => Object.keys(s.spec.selector ?? {}).length > 0 && selectorMatches(labels, Object.entries(s.spec.selector).map(([a, b]) => `${a}=${b}`).join(','));
  for (const s of services) {
    const lead = routes.filter((r) => backendsOf(r).some((b) => b.name === s.metadata.name)).map(exposed).sort();
    lines.push('');
    const name = `svc/${s.metadata.name}`;
    if (lead.length) lines.push(`${lead[0]} (${name})`, ...lead.slice(1).map((l) => `  ${l}`));
    else if (s.spec.type === 'NodePort') lines.push(`${name} (all nodes)${servicePorts(s)}`);
    else if (s.spec.clusterIP === 'None') lines.push(`${name} (headless)${servicePorts(s)}`);
    else if (s.spec.externalName) lines.push(`${name} - ${s.spec.externalName}`);
    else lines.push(`${name} - ${s.spec.clusterIP}${servicePorts(s)}`);
    const add = (o: KObj, text: string[]) => {
      covered.add(o);
      lines.push(...text.map((t) => `  ${t}`));
    };
    for (const o of sets.filter((x) => selects(s, x.spec.template.metadata?.labels))) add(o, describeSet(o, 'statefulset'));
    for (const o of deployments.filter((x) => selects(s, x.spec.template.metadata?.labels))) add(o, describeDeployment(o));
    for (const o of daemons.filter((x) => selects(s, x.spec.template.metadata?.labels))) add(o, describeSet(o, 'daemonset'));
    for (const p of pods.filter((x) => !(x.metadata.ownerReferences ?? []).length && selects(s, x.metadata.labels))) add(p, [`pod/${p.metadata.name} runs ${images(p.spec)}`]);
  }
  const alone = (text: string[]) => lines.push('', ...text);
  for (const d of deployments) if (!covered.has(d)) alone(describeDeployment(d));
  for (const o of sets) if (!covered.has(o)) alone(describeSet(o, 'statefulset'));
  for (const o of daemons) if (!covered.has(o)) alone(describeSet(o, 'daemonset'));
  for (const bc of builders)
    if (!shown.has(bc)) {
      const to = bc.spec.output?.to;
      alone([pipeline(bc), ...(to ? [`-> ${to.kind === 'ImageStreamTag' ? `istag/${to.name}` : to.name}`] : []), ...buildLines(bc).map((l) => `  ${l}`)]);
    }
  for (const j of jobs) alone([`job/${j.metadata.name} manages ${images(j.spec.template.spec)}`, `  created ${ago(now, j)} ago ${j.status?.succeeded ?? 0}/${j.spec.completions ?? 1} completed ${j.status?.active ?? 0} running`]);
  for (const p of pods) if (!(p.metadata.ownerReferences ?? []).length && !covered.has(p)) alone([`pod/${p.metadata.name} runs ${images(p.spec)}`]);

  // What `oc status` finds wrong.
  const errors: string[][] = [];
  const warnings: string[][] = [];
  const infos: string[][] = [];
  for (const p of pods)
    for (const c of (p.status?.containerStatuses ?? []) as J[]) {
      const at = (p.spec.containers ?? []).length > 1 ? `container "${c.name}" in ` : '';
      const nonRoot = Number(p.spec.containers.find((x: J) => x.name === c.name)?.securityContext?.runAsUser ?? p.spec.securityContext?.runAsUser ?? 0) > 0;
      if (c.state?.waiting?.reason === 'CrashLoopBackOff')
        errors.push([
          `${at}pod/${p.metadata.name} is crash-looping`,
          'The container is starting and exiting repeatedly. This usually means the container is unable\nto start, misconfigured, or limited by security restrictions. Check the container logs with\n\n' +
            `  oc logs ${p.metadata.name} -c ${c.name}\n` +
            (nonRoot ? `\nCurrent security policy prevents your containers from being run as the root user. Some images\nmay fail expecting to be able to change ownership or permissions on directories. Your admin\ncan grant you access to run containers that need to run as the root user with this command:\n\n  oc adm policy add-scc-to-user anyuid -n ${ns} -z ${p.spec.serviceAccountName ?? 'default'}\n` : ''),
        ]);
      else if ((c.restartCount ?? 0) > 5) warnings.push([`${at}pod/${p.metadata.name} has restarted ${c.restartCount} times`]);
      else if (c.restartCount && c.lastState?.terminated && now - parseIso(c.lastState.terminated.finishedAt) < 600_000) warnings.push([`${at}pod/${p.metadata.name} has restarted within the last 10 minutes`]);
    }
  for (const r of routes) {
    const svc = getObj(ks, 'Service', ns, r.spec.to.name);
    if (!svc) warnings.push([`route/${r.metadata.name} is supposed to route traffic to svc/${r.spec.to.name} but svc/${r.spec.to.name} doesn't exist.`]);
  }
  for (const o of [...deployments, ...sets, ...daemons]) if (((o.spec.template.spec.containers ?? []) as J[]).every((c) => !c.livenessProbe)) infos.push([`${o.kind.toLowerCase()}/${o.metadata.name} has no liveness probe to verify pods are still running.`, `oc set probe ${o.kind.toLowerCase()}/${o.metadata.name} --liveness ...`]);
  lines.push('');
  const suggest = !!f.flags.suggest;
  const block = (title: string, xs: string[][], show: boolean) => {
    if (!xs.length) return;
    if (show) lines.push(title);
    for (const [message, advice] of xs) {
      if (show) lines.push(`  * ${message}`);
      if (!suggest || !advice) continue;
      if (advice.includes('\n')) lines.push('', ...advice.split('\n').map((l) => `    ${l}`));
      else lines.push(`    try: ${advice}`);
    }
    if (show) lines.push('');
  };
  block('Errors:', errors, true);
  block('Warnings:', warnings, suggest);
  block('Info:', infos, suggest);
  if (!services.length && !deployments.length && !sets.length && !daemons.length && !jobs.length && !pods.length) lines.push('You have no services, deployment configs, or build configs.', "Run 'oc new-app' to create an application.");
  else if (!suggest && errors.length + warnings.length + infos.length) {
    const n = (c: number, w: string) => (c ? [`${c} ${w}${c === 1 ? '' : 's'}`] : []);
    lines.push(`${[...n(errors.length, 'error'), ...n(warnings.length, 'warning'), ...n(infos.length, 'info')].join(', ')} identified, use 'oc status --suggest' to see details.`);
  } else lines.push("View details with 'oc describe <resource>/<name>' or list resources with 'oc get all'.");
  k.out(lines.map((l) => l.trimEnd()).join('\n') + '\n');
  return 0;
}
