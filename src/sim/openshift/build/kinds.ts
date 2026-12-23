/** BuildConfig, Build, ImageStream and ImageStreamTag as `oc get` and `oc describe` show them. */
import { eventsFor, getObj, listObjs, newMeta, parseIso, putObj, removeObj } from '../../kube/cluster';
import { registerKind, type KindExt } from '../../kube/extensions';
import type { J, KObj, KubeState } from '../../kube/types';
import { humanAge, kind, line, meta, none } from '../kinds';
import { tabbed } from '../tabwriter';
import { apiServer } from '../types';
import { buildsOf, fromOf, strategyOf } from './controller';
import { splitTag, type TagItem } from './streams';

const INFOS = [kind('BuildConfig', 'buildconfigs', 'build.openshift.io', true, ['bc']), kind('Build', 'builds', 'build.openshift.io', true), kind('ImageStream', 'imagestreams', 'image.openshift.io', true, ['is']), kind('ImageStreamTag', 'imagestreamtags', 'image.openshift.io', true, ['istag'])];
export const BUILD_CRDS = INFOS.map((i) => i.crd);

const secs = (ms: number) => Math.max(0, Math.round(ms / 1000));
/** Go's Duration.String() in whole seconds: 1m5s. */
export function goDuration(ms: number): string {
  const s = secs(ms);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}h` : ''}${h || m ? `${m}m` : ''}${s % 60}s`;
}

export function buildDuration(b: KObj, now: number): string {
  const st = b.status ?? {};
  const made = parseIso(b.metadata.creationTimestamp);
  const start = st.startTimestamp ? parseIso(st.startTimestamp) : undefined;
  const end = st.completionTimestamp ? parseIso(st.completionTimestamp) : undefined;
  if (start === undefined) return end !== undefined ? `waited for ${goDuration(end - made)}` : `waiting for ${goDuration(now - made)}`;
  return end === undefined ? `running for ${goDuration(now - start)}` : goDuration(end - start);
}

function source(spec: J | undefined): string {
  const s = spec?.source ?? {};
  const out: string[] = [];
  if (s.binary) return 'Binary';
  if (s.dockerfile !== undefined) out.push('Dockerfile');
  if (s.git) {
    const c = spec?.revision?.git?.commit as string | undefined;
    out.push(`Git${c ? `@${c.slice(0, 7)}` : s.git.ref ? `@${s.git.ref}` : ''}`);
  }
  if (s.images?.length) out.push('Image');
  return out.join(',');
}

export const statusOf = (b: KObj) => `${b.status?.phase ?? 'New'}${b.status?.reason ? ` (${b.status.reason})` : ''}`;
const since = (o: KObj, now: number, t?: string) => `${humanAge(now - parseIso(t ?? o.metadata.creationTimestamp))} ago`.replace(/^./, (c) => c);

let now = 0;
export const setBuildClock = (t: number) => {
  now = t;
};

const buildColumns: KindExt['columns'] = (objs) => ({
  head: ['NAME', 'TYPE', 'FROM', 'STATUS', 'STARTED', 'DURATION'],
  rows: [...objs].sort((a, b) => a.metadata.creationTimestamp.localeCompare(b.metadata.creationTimestamp)).map((b) => ({
    obj: b,
    cells: [b.metadata.name, strategyOf(b.spec.strategy), source(b.spec), statusOf(b), b.status?.startTimestamp ? since(b, now, b.status.startTimestamp) : '', b.status?.startTimestamp && b.status.completionTimestamp ? goDuration(parseIso(b.status.completionTimestamp) - parseIso(b.status.startTimestamp)) : ''],
  })),
});

const named = (r: J) => `${r.kind} ${r.namespace ? `${r.namespace}/` : ''}${r.name}`;

function common(s: J): string {
  let out = '\n' + line('Strategy', strategyOf(s.strategy));
  const src = s.source ?? {};
  if (src.git) {
    out += line('URL', src.git.uri) + (src.git.ref ? line('Ref', src.git.ref) : '') + (src.contextDir ? line('ContextDir', src.contextDir) : '') + (src.sourceSecret ? line('Source Secret', src.sourceSecret.name) : '');
    const r = s.revision?.git;
    if (r) {
      out += line('Commit', `${String(r.commit).slice(0, 7)}${r.message ? ` (${r.message})` : ''}`);
      if (r.author) out += line(r.author.name === r.committer?.name ? 'Author/Committer' : 'Author', r.author.name) + (r.author.name === r.committer?.name || !r.committer ? '' : line('Committer', r.committer.name));
    }
  }
  if (src.dockerfile !== undefined) out += `Dockerfile:\n${String(src.dockerfile).split('\n').map((l) => `  ${l}\n`).join('')}`;
  const from = fromOf(s.strategy);
  if (from) out += line('From Image', named(from));
  if (s.strategy?.dockerStrategy?.dockerfilePath) out += line('Dockerfile Path', s.strategy.dockerStrategy.dockerfilePath);
  if (s.output?.to) out += line('Output to', named(s.output.to));
  if (src.binary) out += line('Binary', src.binary.asFile ? `provided as file ${JSON.stringify(src.binary.asFile)} on build` : 'provided on build');
  if (!src.git && !src.binary) out += line('Empty Source', 'no input source provided');
  const h = s.postCommit as J | undefined;
  if (h && (h.script || h.command || h.args)) out += line('Post Commit Hook', `[${(h.script ? ['/bin/sh', '-ic', h.script, ...(h.args ?? [])] : [...(h.command ?? ['<image-entrypoint>']), ...(h.args ?? [])]).map((x: string) => JSON.stringify(x)).join(', ')}]`);
  if (s.output?.pushSecret) out += line('Push Secret', s.output.pushSecret.name);
  return out;
}

function events(ks: KubeState, objs: (KObj | undefined)[]): string {
  const evs = objs.flatMap((o) => (o ? eventsFor(ks, o) : []));
  if (!evs.length) return 'Events:\t<none>\n';
  const age = (e: J) => goAge(now - (e.last as number));
  return `Events:\n  Type\tReason\tAge\tFrom\tMessage\n  ----\t------\t----\t----\t-------\n${(evs as unknown as J[]).map((e) => `  ${e.type}\t${e.reason}\t${age(e)}${e.count > 1 ? ` (x${e.count} over ${goAge(now - e.first)})` : ''}\t${e.source ?? ''}\t${e.message}\n`).join('')}`;
}
const goAge = (ms: number) => {
  const s = secs(ms);
  return s < 120 ? `${s}s` : s < 600 ? `${Math.floor(s / 60)}m${s % 60 ? `${s % 60}s` : ''}` : s < 10_800 ? `${Math.floor(s / 60)}m` : `${Math.floor(s / 3600)}h`;
};

function describeBuild(b: KObj, ks: KubeState, at: number): string {
  now = at;
  const st = b.status ?? {};
  let out = meta(b, at) + '\n' + line('Status', `${st.phase}${st.message ? ` (${st.message})` : ''}`);
  if (st.startTimestamp) out += line('Started', new Date(parseIso(st.startTimestamp)).toUTCString().replace('GMT', 'UTC'));
  out += line('Duration', buildDuration(b, at));
  for (const s of (st.stages ?? []) as J[]) out += line(`  ${s.name}`, `  ${goDuration(s.durationMilliseconds)}`);
  out += '\n' + (st.config ? line('Build Config', st.config.name) : '') + line('Build Pod', `${b.metadata.name}-build`) + (st.output?.to?.imageDigest ? line('Image Digest', st.output.to.imageDigest) : '');
  out += common(b.spec);
  for (const c of (b.spec.triggeredBy ?? []) as J[]) {
    out += '\n' + line('Build trigger cause', c.message);
    if (c.imageChangeBuild) out += line('Image ID', c.imageChangeBuild.imageID) + line('Image Name/Kind', `${c.imageChangeBuild.fromRef.name} / ${c.imageChangeBuild.fromRef.kind}`);
    const hook = c.genericWebHook ?? c.githubWebHook ?? c.gitlabWebHook;
    if (hook) out += line('Secret', hook.secret);
  }
  out += '\n' + (st.logSnippet ? line('Log Tail', st.logSnippet) : '');
  return tabbed(out + events(ks, [b, getObj(ks, 'Pod', b.metadata.namespace, `${b.metadata.name}-build`)]));
}

export const webhookUrl = (ks: KubeState, bc: KObj, type: string, secret = '<secret>') => `${apiServer(ks.openshift!)}/apis/build.openshift.io/v1/namespaces/${bc.metadata.namespace}/buildconfigs/${bc.metadata.name}/webhooks/${secret}/${type}`;

function describeBuildConfig(bc: KObj, ks: KubeState, at: number): string {
  now = at;
  const s = bc.spec;
  let out = meta(bc, at) + line('Latest Version', bc.status?.lastVersion ? String(bc.status.lastVersion) : 'Never built') + common(s) + '\n' + line('Build Run Policy', s.runPolicy ?? 'Serial');
  const ts = (s.triggers ?? []) as J[];
  const shown = ts.filter((t) => ['ConfigChange', 'ImageChange'].includes(t.type)).map((t) => (t.type === 'ConfigChange' ? 'Config' : t.imageChange?.from?.name ? `Image(${t.imageChange.from.kind} ${t.imageChange.from.name})` : 'ImageChange'));
  out += line('Triggered by', ts.length ? shown.join(', ') : '<none>');
  for (const [type, label, path] of [['GitHub', 'GitHub', 'github'], ['GitLab', 'GitLab', 'gitlab'], ['Generic', 'Generic', 'generic']]) {
    const t = ts.find((x) => x.type === type);
    if (t) out += `Webhook ${label}:\n\tURL:\t${webhookUrl(ks, bc, path)}\n${type === 'Generic' ? `\tAllowEnv:\t${!!t.generic?.allowEnv}\n` : ''}`;
  }
  out += `Builds History Limit:\n\tSuccessful:\t${s.successfulBuildsHistoryLimit ?? 5}\n\tFailed:\t${s.failedBuildsHistoryLimit ?? 5}\n`;
  const builds = buildsOf(ks, bc).slice(0, 10);
  if (builds.length) out += `\nBuild\tStatus\tDuration\tCreation Time\n${builds.map((b) => `${b.metadata.name} \t${String(b.status?.phase).toLowerCase()} \t${buildDuration(b, at)} \t${b.metadata.creationTimestamp.replace('T', ' ').replace('Z', ' +0000 UTC')}\n`).join('')}`;
  return tabbed(out + '\n' + events(ks, [bc]));
}

// ------------------------------------------------------------------ image streams

function tagOrder(is: KObj): string[] {
  const status = ((is.status?.tags ?? []) as J[]).map((t) => t.tag as string);
  const all = [...status, ...((is.spec?.tags ?? []) as J[]).map((t) => t.name as string).filter((t) => !status.includes(t))];
  return all.sort((a, b) => (a === 'latest' ? -1 : b === 'latest' ? 1 : a.localeCompare(b, undefined, { numeric: true })));
}

export function describeImageStream(is: KObj, _ks: KubeState, at: number): string {
  const st = (is.status?.tags ?? []) as J[];
  const spec = (is.spec?.tags ?? []) as J[];
  let out = meta(is, at) + line('Image Repository', is.status?.dockerImageRepository ?? '') + line('Image Lookup', `local=${!!is.spec?.lookupPolicy?.local}`);
  const tags = tagOrder(is);
  if (!tags.length) return tabbed(out + 'Tags:\t<none>\n');
  const unique = new Set(st.flatMap((t) => ((t.items ?? []) as TagItem[]).map((i) => i.image)));
  out += `Unique Images:\t${unique.size}\nTags:\t${tags.length}\n\n`;
  // Tags that follow another tag of the same stream are named beside it.
  const follows = (t: J) => t.from?.kind === 'ImageStreamTag' && (!t.from.namespace || t.from.namespace === is.metadata.namespace) && splitTag(t.from.name)[0] === is.metadata.name;
  const locals = spec.filter(follows);
  out += tags
    .filter((t) => !locals.some((l) => l.name === t))
    .map((tag) => {
      const s = spec.find((x) => x.name === tag);
      const also = locals.filter((l) => splitTag(l.from.name)[1] === tag).map((l) => l.name);
      let x = `${tag}${also.length ? ` (${also.join(', ')})` : ''}\n`;
      const from = s?.from as J | undefined;
      const name = from ? (from.namespace && from.namespace !== is.metadata.namespace ? `${from.namespace}/${from.name}` : from.name) : '';
      const auto = s?.importPolicy?.scheduled;
      x += !s ? '  no spec tag\n' : !from ? '  tag without source image\n' : s.reference ? `  reference to ${from.kind === 'DockerImage' ? 'registry ' : from.kind === 'ImageStreamImage' ? 'image ' : ''}${name}\n` : auto ? `  updates automatically from ${from.kind === 'DockerImage' ? 'registry ' : ''}${name}\n` : `  tagged from ${name}\n`;
      if (s?.referencePolicy?.type === 'Local') x += '    prefer registry pullthrough when referencing this tag\n';
      x += '\n';
      const an = (s?.annotations ?? {}) as Record<string, string>;
      const extra = (an.description ? `  ${an.description}\n` : '') + (an.tags ? `  Tags: ${an.tags.split(',').join(', ')}\n` : '') + (an.sampleRepo ? `  Example Repo: ${an.sampleRepo}\n` : '');
      if (extra) x += extra + '\n';
      const t = st.find((y) => y.tag === tag);
      for (const c of (t?.conditions ?? []) as J[]) if (c.status === 'False') x += `  ! error: Import failed (${c.reason}): ${c.message}\n      ${humanAge(at - parseIso(c.lastTransitionTime))} ago\n`;
      for (const [i, item] of ((t?.items ?? []) as TagItem[]).entries()) x += `  ${i ? ' ' : '*'} ${item.dockerImageReference}\n      ${humanAge(at - parseIso(item.created))} ago\n`;
      return x;
    })
    .join('\n');
  return tabbed(out);
}

/** ImageStreamTags are views of the streams: kept in step with them, and deleting one deletes the tag. */
export function syncTags(ks: KubeState, at: number): void {
  const os = ks.openshift!;
  const known = new Set(os.istags ?? []);
  const want = new Map<string, { is: KObj; tag: string; item: TagItem }>();
  for (const is of listObjs(ks, 'ImageStream')) {
    for (const t of [...((is.status?.tags ?? []) as J[])]) {
      const item = (t.items as TagItem[] | null)?.[0];
      if (!item) continue;
      const name = `${is.metadata.name}:${t.tag}`;
      const key = `${is.metadata.namespace}/${name}`;
      if (known.has(key) && !getObj(ks, 'ImageStreamTag', is.metadata.namespace, name)) dropTag(is, t.tag);
      else want.set(key, { is, tag: t.tag, item });
    }
  }
  for (const o of listObjs(ks, 'ImageStreamTag')) if (!want.has(`${o.metadata.namespace}/${o.metadata.name}`)) removeObj(ks, o);
  for (const { is, tag, item } of want.values()) {
    const name = `${is.metadata.name}:${tag}`;
    const old = getObj(ks, 'ImageStreamTag', is.metadata.namespace, name);
    if (old && (old.image as unknown as J)?.metadata?.name === item.image && old.metadata.creationTimestamp === item.created) continue;
    putObj(ks, { apiVersion: 'image.openshift.io/v1', kind: 'ImageStreamTag', metadata: { ...(old?.metadata ?? newMeta(ks, at, name, is.metadata.namespace)), creationTimestamp: item.created, labels: is.metadata.labels }, generation: item.generation, lookupPolicy: { local: false }, tag: ((is.spec?.tags ?? []) as J[]).find((t) => t.name === tag) ?? null, image: { metadata: { name: item.image, creationTimestamp: item.created }, dockerImageReference: item.dockerImageReference } } as unknown as KObj);
  }
  os.istags = [...want.keys()];
}

export function dropTag(is: KObj, tag: string): boolean {
  const had = [...((is.status?.tags ?? []) as J[]).map((t) => t.tag), ...((is.spec?.tags ?? []) as J[]).map((t) => t.name)].includes(tag);
  if (is.status?.tags) is.status.tags = (is.status.tags as J[]).filter((t) => t.tag !== tag);
  if (is.spec?.tags) is.spec.tags = (is.spec.tags as J[]).filter((t) => t.name !== tag);
  return had;
}

/** Fields the server fills in, and what it refuses. */
function validateBuildConfig(o: J): string[] {
  const s = (o.spec ??= {}) as J;
  s.runPolicy ??= 'Serial';
  s.nodeSelector ??= null;
  s.successfulBuildsHistoryLimit ??= 5;
  s.failedBuildsHistoryLimit ??= 5;
  s.output ??= {};
  s.source ??= {};
  s.triggers ??= [];
  const errs: string[] = [];
  const st = s.strategy as J | undefined;
  if (!st || !(st.sourceStrategy || st.dockerStrategy || st.customStrategy || st.jenkinsPipelineStrategy || st.type)) return ['spec.strategy: Invalid value: "": must provide a value for exactly one of sourceStrategy, customStrategy, dockerStrategy, or jenkinsPipelineStrategy'];
  if (st.customStrategy || st.jenkinsPipelineStrategy) errs.push(`spec.strategy: opsipelago: ${st.customStrategy ? 'custom' : 'Jenkins pipeline'} builds are not simulated; use sourceStrategy or dockerStrategy`);
  if (st.type === 'Docker') st.dockerStrategy ??= {};
  st.type = strategyOf(st);
  if (st.sourceStrategy && !st.sourceStrategy.from?.name) errs.push('spec.strategy.sourceStrategy.from.name: Required value');
  if (s.source.git && !s.source.git.uri) errs.push('spec.source.git.uri: Required value');
  if (s.source.git) s.source.type = 'Git';
  else if (s.source.binary) s.source.type = 'Binary';
  else if (s.source.dockerfile !== undefined) s.source.type = 'Dockerfile';
  if (s.source.images?.length || s.source.secrets?.length || s.source.configMaps?.length) errs.push('spec.source: opsipelago: image, secret and config map inputs of builds are not simulated');
  if (st.sourceStrategy && !s.source.git && !s.source.binary) errs.push('spec.source: Invalid value: "": must provide a value for at least one source input(git, binary, dockerfile, images).');
  if (!['Serial', 'Parallel', 'SerialLatestOnly'].includes(s.runPolicy)) errs.push(`spec.runPolicy: Unsupported value: "${s.runPolicy}": supported values: "Parallel", "Serial", "SerialLatestOnly"`);
  for (const [i, t] of (s.triggers as J[]).entries()) {
    const known = ['ConfigChange', 'ImageChange', 'Generic', 'GitHub', 'GitLab', 'Bitbucket'];
    if (!known.includes(t.type)) errs.push(`spec.triggers[${i}].type: Invalid value: "${t.type ?? ''}": invalid trigger type`);
    if (t.type === 'ImageChange') t.imageChange ??= {};
  }
  if (s.output.to && !['ImageStreamTag', 'DockerImage'].includes(s.output.to.kind)) errs.push(`spec.output.to.kind: Invalid value: "${s.output.to.kind ?? ''}": the target of build output must be an 'ImageStreamTag' or 'DockerImage'`);
  if (s.output.to?.kind === 'ImageStreamTag' && !/^[^:]+:[^:]+$/.test(s.output.to.name ?? '')) errs.push('spec.output.to.name: Invalid value: "' + (s.output.to.name ?? '') + '": ImageStreamTag object references must be in the form <name>:<tag>');
  return errs;
}

let registered = false;
export function registerBuildKinds(): void {
  if (registered) return;
  registered = true;
  const info = (k: string) => INFOS.find((i) => i.kind === k)!;
  registerKind({
    info: info('BuildConfig'),
    columns: (objs) => ({ head: ['NAME', 'TYPE', 'FROM', 'LATEST'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, strategyOf(o.spec.strategy), source(o.spec), String(o.status?.lastVersion ?? 0)] })) }),
    validate: validateBuildConfig,
    describe: describeBuildConfig,
  });
  registerKind({ info: info('Build'), columns: buildColumns, describe: describeBuild });
  registerKind({
    info: info('ImageStream'),
    columns: (objs) => ({
      head: ['NAME', 'IMAGE REPOSITORY', 'TAGS', 'UPDATED'],
      rows: objs.map((o) => {
        const tags = tagOrder(o);
        const newest = Math.max(0, ...((o.status?.tags ?? []) as J[]).flatMap((t) => ((t.items ?? []) as TagItem[]).map((i) => parseIso(i.created))));
        return { obj: o, cells: [o.metadata.name, o.status?.dockerImageRepository ?? '', tags.length > 4 ? `${tags.slice(0, 3).join(',')} + ${tags.length - 3} more...` : tags.join(','), newest ? `${humanAge(now - newest)} ago` : ''] };
      }),
    }),
    describe: describeImageStream,
  });
  registerKind({
    info: info('ImageStreamTag'),
    columns: (objs) => ({ head: ['NAME', 'IMAGE REFERENCE', 'UPDATED'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, String((o.image as unknown as J)?.dockerImageReference ?? ''), `${humanAge(now - parseIso(o.metadata.creationTimestamp))} ago`] })) }),
    describe: (o, _ks, at) => tabbed(line('Image Name', none((o.image as unknown as J).metadata.name)) + line('Docker Image', (o.image as unknown as J).dockerImageReference) + line('Name', (o.image as unknown as J).metadata.name) + line('Created', `${humanAge(at - parseIso(o.metadata.creationTimestamp))} ago`)),
  });
}
