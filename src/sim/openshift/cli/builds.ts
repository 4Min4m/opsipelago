/** `oc new-build`, `start-build`, `cancel-build`, `logs bc/… build/…`, `set triggers` and `set build-hook`; the source side of `new-app`. */
import { authorize, findOne, KubectlError, namespaceOf, parseFlags, resolveResource, targets, type Flags, type KCtx } from '../../kube/cli/common';
import { getObj, infoOf, listObjs } from '../../kube/cluster';
import { advance } from '../../kube/controllers';
import { deferWait } from '../../kube/extensions';
import { resolveImage } from '../../kube/images';
import { kyaml, table } from '../../kube/printers';
import type { J, KObj } from '../../kube/types';
import { findRepo } from '../../git/repo';
import { resolvePath } from '../../vfs/path';
import { buildsOf, cancel, finished, instantiate, numberOf, podOf } from '../build/controller';
import { webhookUrl } from '../build/kinds';
import { builderOf, checkout, readFiles, subdir } from '../build/plan';
import { detectLanguage, type Files } from '../build/source';
import { digestOf, latestImage, REGISTRY, triggerContainer, TRIGGERS, triggersOf, type ImageTrigger } from '../build/streams';
import { SAMPLES } from '../build/samples';
import { createObject } from './store';

// ------------------------------------------------------------------ source components

const isUrl = (c: string) => /^(https?|git|ssh):\/\/|^git@/.test(c);
export const isSource = (c: string) => isUrl(c) || /\.git(#|$)|^\.{0,2}\/|^\.$|~/.test(c);

export interface SourceApp {
  name: string;
  /** The stream tag builds push to. */
  output: string;
  objs: J[];
  /** What the command prints before it creates anything. */
  text: string;
  ports: number[];
  /** A binary build waits for `oc start-build --from-dir`. */
  binary: boolean;
}

const NOT_FOUND = (what: string) => `error: unable to locate any images in image streams, templates loaded in accessible projects, template files, local docker images with name "${what}"\n\nThe 'oc new-app' command will match arguments to the following types:\n\n  1. Images tagged into image streams in the current project or the 'openshift' project\n     - if you don't specify a tag, we'll add ':latest'\n  2. Images in the container storage, on remote registries, or on the local container engine\n  3. Templates in the current project or the 'openshift' project\n  4. Git repository URLs or local paths that point to Git repositories\n\n--allow-missing-images can be used to point to an image that does not exist yet.\n\nSee 'oc new-app -h' for examples.`;

/** A builder named on the command line or detected: an image stream tag of the project or of `openshift`. */
function findBuilder(k: KCtx, ns: string, word: string): { ns: string; tag: string } | undefined {
  const [name, tag] = word.split(':');
  for (const at of [ns, 'openshift']) {
    const is = getObj(k.ks, 'ImageStream', at, name);
    if (!is) continue;
    const t = tag ?? (latestImage(k.ks, at, `${name}:latest`) ? followed(is, 'latest') : undefined);
    if (t && latestImage(k.ks, at, `${name}:${t}`)) return { ns: at, tag: `${name}:${t}` };
  }
  return undefined;
}

/** `latest` that only follows another tag: new-app names the tag it stands for. */
function followed(is: KObj, tag: string): string {
  const t = ((is.spec?.tags ?? []) as J[]).find((x) => x.name === tag);
  const from = t?.from;
  return from?.kind === 'ImageStreamTag' && !from.name.includes('/') && from.name.startsWith(`${is.metadata.name}:`) ? from.name.split(':')[1] : tag;
}

const short = (id: string) => id.replace(/^sha256:/, '').slice(0, 7);

/** The BuildConfig (and streams) `oc new-app` and `oc new-build` make for source code. */
export function sourceApp(k: KCtx, f: Flags, words: string[], env: string[], cmd: 'new-app' | 'new-build'): SourceApp {
  const ns = namespaceOf(k, f);
  const strategy = f.flags.strategy as string | undefined;
  if (strategy && !['docker', 'source'].includes(strategy)) throw new KubectlError(strategy === 'pipeline' ? "opsipelago: 'pipeline' builds (Jenkins) are not simulated; use OpenShift Pipelines (tkn)" : `error: invalid strategy: ${strategy}. Must be 'docker', 'pipeline' or 'source'.`);
  let given = (f.flags.code as string | undefined) ?? words.find(isSource);
  let builder = (f.flags['image-stream'] ?? f.flags.image ?? f.flags['docker-image'] ?? words.find((w) => !isSource(w))) as string | undefined;
  if (given?.includes('~')) {
    const at = given.indexOf('~');
    builder = given.slice(0, at);
    given = given.slice(at + 1);
  }
  const inline = f.flags.dockerfile as string | undefined;
  const binary = !!f.flags.binary;
  if (given && !isUrl(given)) {
    // A local repository: its origin is what gets built.
    const dir = resolvePath(k.ctx.state.cwd, given.replace(/#.*$/, ''));
    const repo = findRepo(k.ctx.state, k.ctx.vfs, dir);
    if (!k.ctx.vfs.exists(dir)) throw new KubectlError(`error: local file access failed with: stat ${given}: no such file or directory`);
    const origin = repo?.remotes.origin?.url;
    if (!origin || !isUrl(origin)) throw new KubectlError(`opsipelago: '${cmd} ${given}' builds a local repository's origin, and this directory has none; use a Git URL, or oc new-build --name=NAME --binary --strategy=source --image-stream=nodejs and oc start-build --from-dir`);
    const branch = 'branch' in repo!.head && repo!.head.branch !== 'main' && repo!.head.branch !== 'master' ? `#${repo!.head.branch}` : '';
    given = origin + branch;
  }
  const [uri, ref] = (given ?? '').split('#');
  const contextDir = f.flags['context-dir'] as string | undefined;
  let files: Files = {};
  if (given) {
    const r = checkout(k.ctx.state.context?.host ?? k.ctx.state, uri, ref);
    if ('error' in r) throw new KubectlError(`error: unable to load source repository ${JSON.stringify(uri)}: ${r.error.replace(/\n+/g, ' ')}`);
    const sub = subdir(r.files, contextDir);
    if (!sub) throw new KubectlError(`error: the context directory "${contextDir}" does not exist in the source repository`);
    files = sub;
  }
  if (inline !== undefined) files = { ...files, Dockerfile: inline === '-' ? k.ctx.stdin : inline };
  if (!given && inline === undefined && !binary) throw new KubectlError('error: you must specify at least one source repository URL, or provide a Dockerfile, or indicate you wish to use binary builds');
  const docker = strategy === 'docker' || (strategy !== 'source' && !builder && ('Dockerfile' in files || 'Containerfile' in files)) || inline !== undefined;
  if (docker && !binary && !('Dockerfile' in files) && !('Containerfile' in files)) throw new KubectlError(`error: No Dockerfile was found in the repository and the requested build strategy is 'docker'`);

  const name = (f.flags.name as string | undefined) ?? (given ? uri.replace(/\/$/, '').replace(/\.git$/, '').split('/').pop()!.toLowerCase().replace(/[^-a-z0-9]/g, '-') : builder?.split(/[/:]/).pop() ?? '');
  if (!name) throw new KubectlError('error: you must provide a name for the build with --name');
  if (!/^[a-z]([-a-z0-9]*[a-z0-9])?$/.test(name) || name.length > 63) throw new KubectlError(`error: invalid name: ${name}. Must be an a lower case alphanumeric (a-z, and 0-9) string with a maximum length of 58 characters, where the first character is a letter (a-z), and the '-' character is allowed anywhere except the first or last character.`);
  const to = (f.flags.to as string | undefined) ?? `${name}:latest`;
  const output = to.includes(':') ? to : `${to}:latest`;
  const labels = f.flags.labels ? Object.fromEntries((f.flags.labels as string).split(',').map((p) => p.split('=') as [string, string])) : cmd === 'new-build' ? { build: name } : { app: name, 'app.kubernetes.io/component': name, 'app.kubernetes.io/instance': name };
  const by = { 'openshift.io/generated-by': cmd === 'new-app' ? 'OpenShiftNewApp' : 'OpenShiftNewBuild' };
  const envList = env.map((e) => ({ name: e.slice(0, e.indexOf('=')), value: e.slice(e.indexOf('=') + 1) }));
  const objs: J[] = [];
  let head = '';
  let tracked = '';
  let trackNew = '';
  let from: J | undefined;
  let matches = '';
  let ports: number[] = [8080];
  if (docker) {
    const text = files.Dockerfile ?? files.Containerfile ?? '';
    const last = [...text.matchAll(/^\s*FROM\s+(\S+)/gim)].pop()?.[1] ?? '';
    const base = builder ?? last;
    const exposed = [...text.matchAll(/^\s*EXPOSE\s+(.+)$/gim)].flatMap((m) => m[1].split(/\s+/).map((p) => Number(p.split('/')[0]))).filter(Boolean);
    const image = base ? resolveImage(k.ks, base) : undefined;
    ports = exposed.length ? exposed : image?.ok ? image.image.spec.listen ?? [] : [];
    const stage = new RegExp(`\\sAS\\s+${base.replace(/[^\w-]/g, '')}\\s*$`, 'im').test(text);
    if (base && !stage && base !== 'scratch') {
      if (!image?.ok) {
        if (!f.flags['allow-missing-images']) throw new KubectlError(NOT_FOUND(base));
      } else if (!base.startsWith(REGISTRY)) {
        const repo = base.replace(/@.*$/, '').replace(/:[^:/]+$/, '');
        const isName = repo.split('/').pop()!;
        const tag = /:([^:/@]+)$/.exec(base)?.[1] ?? 'latest';
        head = `Found container image ${short(digestOf(base))} (4 months old) from ${base.split('/')[0].includes('.') ? base.split('/')[0] : 'Docker Hub'} for "${base}"`;
        tracked = trackNew = `${isName}:${tag}`;
        from = { kind: 'ImageStreamTag', name: tracked };
        const have = getObj(k.ks, 'ImageStream', ns, isName);
        if (!have) objs.push({ apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name: isName, labels, annotations: by }, spec: { lookupPolicy: { local: false }, tags: [{ annotations: { 'openshift.io/imported-from': base }, from: { kind: 'DockerImage', name: base }, generation: null, importPolicy: { importMode: 'Legacy' }, name: tag, referencePolicy: { type: 'Source' } }] } });
        else if (!latestImage(k.ks, ns, tracked)) from = undefined;
      }
    }
  } else {
    const language = builder ? undefined : detectLanguage(files);
    const word = builder ?? language;
    if (!word) throw new KubectlError(`error: ${binary ? 'you must provide a builder image: --image-stream=NAME or --strategy=docker' : `No language matched the source repository`}`);
    if (!binary && !builder) matches = language!;
    const b = findBuilder(k, ns, word);
    if (!b) {
      if (language && !SAMPLES[language]) throw new KubectlError(`opsipelago: the source looks like ${language}; its builder image is not simulated (nodejs, python, httpd, nginx and php are)`);
      throw new KubectlError(NOT_FOUND(word));
    }
    const item = latestImage(k.ks, b.ns, b.tag)!;
    if (!builderOf(k.ks.openshift?.imported?.[item.dockerImageReference] ?? item.dockerImageReference)) throw new KubectlError(`opsipelago: the image stream tag "${b.tag}" is not a builder image that is simulated (nodejs, python, httpd, nginx and php are)`);
    tracked = b.tag;
    from = { kind: 'ImageStreamTag', name: b.tag, ...(b.ns === ns ? {} : { namespace: b.ns }) };
    head = `Found image ${short(item.image)} (5 weeks old) in image stream "${b.ns === ns ? '' : `${b.ns}/`}${b.tag.split(':')[0]}" under tag "${b.tag.split(':')[1]}" for "${word}"`;
  }
  const own = { apiVersion: 'image.openshift.io/v1', kind: 'ImageStream', metadata: { name: output.split(':')[0], labels, annotations: by }, spec: { lookupPolicy: { local: false } } };
  if (!getObj(k.ks, 'ImageStream', ns, own.metadata.name) || cmd === 'new-app') objs.push(own);
  if (tracked && tracked === output) throw new KubectlError(`error: the image stream tag "${output}" is both the source and the output of the build: choose another name with --name or --to`);
  const secret = () => digestOf(`${ns}/${name}/${k.ks.seq++}`).slice(0, 20);
  objs.push({
    apiVersion: 'build.openshift.io/v1',
    kind: 'BuildConfig',
    metadata: { name, labels, annotations: by },
    spec: {
      nodeSelector: null,
      output: { to: { kind: 'ImageStreamTag', name: output } },
      source: { ...(contextDir ? { contextDir } : {}), ...(given ? { git: { uri, ...(ref ? { ref } : {}) } } : {}), ...(binary ? { binary: {} } : {}), ...(inline !== undefined ? { dockerfile: files.Dockerfile } : {}), type: given ? 'Git' : binary ? 'Binary' : 'Dockerfile' },
      strategy: docker ? { dockerStrategy: { ...(from ? { from } : {}), ...(envList.length ? { env: envList } : {}) }, type: 'Docker' } : { sourceStrategy: { from, ...(envList.length ? { env: envList } : {}) }, type: 'Source' },
      triggers: [{ github: { secret: secret() }, type: 'GitHub' }, { generic: { secret: secret() }, type: 'Generic' }, ...(binary ? [] : [{ type: 'ConfigChange' }, ...(from ? [{ imageChange: {}, type: 'ImageChange' }] : [])])],
    },
  });
  const about = SAMPLES[tracked.split(':')[0]];
  let text = head ? `--> ${head}\n\n` : '';
  if (!docker && about) {
    const title = about.title(tracked.split(':')[1]);
    text += `    ${title} \n    ${'-'.repeat(title.length)} \n    ${about.description}\n\n    Tags: ${about.tags.join(', ')}\n\n`;
  }
  if (trackNew) text += `    * An image stream tag will be created as "${trackNew}" that will track the source image\n`;
  if (matches) text += `    * The source repository appears to match: ${matches}\n`;
  text += `    * A ${docker ? 'Docker' : 'source'} build using ${binary ? 'binary input' : inline !== undefined ? 'a predefined Dockerfile' : `source code from ${given}`} will be created\n      * The resulting image will be pushed to image stream tag "${output}"\n`;
  text += binary ? "      * A binary build was created, use 'oc start-build --from-dir' to trigger a new build\n" : tracked && from ? (docker ? `      * Every time "${tracked}" changes a new build will be triggered\n` : "      * Use 'oc start-build' to trigger a new build\n") : "      * Use 'oc start-build' to trigger a new build\n";
  return { name, output, objs, text, ports, binary };
}

const KIND_NAME: Record<string, string> = { ImageStream: 'imagestream.image.openshift.io', BuildConfig: 'buildconfig.build.openshift.io', Deployment: 'deployment.apps', Service: 'service' };

/** "--> Creating resources": each object, with the errors new-app shows. */
export function createAll(k: KCtx, objs: J[], ns: string, dry: boolean, labels?: string): boolean {
  k.out(`--> Creating resources${labels ? ` with label ${labels}` : ''}${dry ? ' (dry run)' : ''} ...\n`);
  let ok = true;
  for (const o of objs) {
    if (dry) {
      k.out(`    ${KIND_NAME[o.kind]} "${o.metadata.name}" created (dry run)\n`);
      continue;
    }
    try {
      createObject(k, o, ns);
      k.out(`    ${KIND_NAME[o.kind]} "${o.metadata.name}" created\n`);
    } catch (e) {
      if (!(e instanceof KubectlError)) throw e;
      ok = false;
      k.err(`    error: ${e.message.replace(/^(error|Error from server \([^)]*\)|Error from server): /, '')}\n`);
    }
  }
  k.out(`--> ${ok ? 'Success' : 'Failed'}${dry && ok ? ' (dry run)' : ''}\n`);
  return ok;
}

export function newBuild(k: KCtx, argv: string[]): number {
  const f = parseFlags('new-build', argv, {
    bool: ['binary', 'allow-missing-images', 'dry-run', 'no-output', 'insecure-registry', 'push-secret'],
    value: ['name', 'image', 'docker-image', 'i', 'image-stream', 'to', 'e', 'env', 'l', 'labels', 'strategy', 'context-dir', 'code', 'D', 'dockerfile', 'build-arg', 'source-image', 'source-image-path', 'build-secret', 'build-config-map', 'o', 'output', 'source-secret'],
    alias: { i: 'image-stream', e: 'env', l: 'labels', D: 'dockerfile', o: 'output' },
  });
  for (const x of ['source-image', 'build-secret', 'build-config-map', 'source-secret', 'no-output', 'build-arg']) if (f.flags[x] !== undefined) throw new KubectlError(`opsipelago: 'oc new-build --${x}' is real, but not simulated`);
  const ns = namespaceOf(k, f);
  if (!getObj(k.ks, 'Namespace', undefined, ns)) throw new KubectlError(`Error from server (NotFound): namespaces "${ns}" not found`);
  const env = [...(f.multi.env ?? []), ...f.args.filter((a) => /^[A-Za-z_]\w*=/.test(a))];
  const r = sourceApp(k, f, f.args.filter((a) => !/^[A-Za-z_]\w*=/.test(a)), env, 'new-build');
  if (f.flags.output) {
    const doc = { apiVersion: 'v1', items: r.objs, kind: 'List', metadata: {} };
    k.out(f.flags.output === 'json' ? JSON.stringify(doc, null, 4) + '\n' : kyaml(doc));
    return 0;
  }
  if (getObj(k.ks, 'BuildConfig', ns, r.name)) throw new KubectlError(`error: buildconfigs.build.openshift.io "${r.name}" already exists`);
  k.out(r.text + '\n');
  const ok = createAll(k, r.objs, ns, !!f.flags['dry-run'], f.flags.labels ? (f.flags.labels as string) : `build=${r.name}`);
  if (ok && !f.flags['dry-run'] && !r.binary) k.out(`    Build configuration "${r.name}" created and build triggered.\n    Run 'oc logs -f buildconfig/${r.name}' to stream the build progress.\n`);
  return ok ? 0 : 1;
}

// ------------------------------------------------------------------ logs

const logLines = (k: KCtx, b: KObj) => {
  const pod = podOf(k.ks, b);
  const run = pod && k.ks.runtime[pod.metadata.uid]?.containers[pod.spec.containers[0].name]?.runs[0];
  return run ? run.logs.filter((l) => l.time <= (k.ctx.state.context?.host ?? k.ctx.state).clock) : [];
};

/** Print a build's log; with `follow`, let time pass until it has finished. */
export function buildLogs(k: KCtx, b: KObj, follow: boolean, tail?: number): void {
  let printed = 0;
  const pump = () => {
    const lines = logLines(k, b);
    for (const l of lines.slice(printed)) k.out(l.text + '\n');
    printed = lines.length;
  };
  if (!follow) {
    const lines = logLines(k, b);
    for (const l of tail === undefined ? lines : lines.slice(-tail || lines.length)) k.out(l.text + '\n');
    return;
  }
  pump();
  for (let i = 0; i < 600 && !finished(b); i++) {
    advance(k.ctx.state, 1000);
    pump();
  }
}

/** `oc logs bc/x`, `oc logs build/x-2`: undefined when it is about something else. */
export function logs(k: KCtx, argv: string[]): number | undefined {
  const word = argv.find((a) => /^(bc|buildconfigs?|builds?)(\.build\.openshift\.io)?\/./.test(a));
  if (!word) return undefined;
  const f = parseFlags('logs', argv, { bool: ['f', 'follow', 'timestamps'], value: ['tail', 'version', 'since', 'c', 'container'], alias: { f: 'follow', c: 'container' } });
  const ns = namespaceOf(k, f);
  const [type, name] = word.split('/');
  const res = resolveResource(type);
  authorize(k, 'get', infoOf('Build'), ns, name, 'log');
  const o = findOne(k, res, ns, name);
  let b = o;
  if (o.kind === 'BuildConfig') {
    const all = buildsOf(k.ks, o);
    if (!all.length) throw new KubectlError(`error: no builds found for "${name}"`);
    b = f.flags.version ? all.find((x) => numberOf(x) === Number(f.flags.version))! : all[0];
    if (!b) throw new KubectlError(`Error from server (NotFound): builds.build.openshift.io "${name}-${String(f.flags.version)}" not found`);
  }
  const waiting = () => !finished(b) && !logLines(k, b).length && b.status?.phase === 'New';
  if (waiting() && b.status?.reason) throw new KubectlError(`Error from server (BadRequest): build ${b.metadata.name} is in New phase: ${b.status.message}`);
  buildLogs(k, b, !!f.flags.follow || (!logLines(k, b).length && !finished(b)), f.flags.tail ? Number(f.flags.tail) : undefined);
  return 0;
}

// ------------------------------------------------------------------ start-build, cancel-build

function upload(k: KCtx, f: Flags): { files: Files; asFile?: string } | undefined {
  const dir = f.flags['from-dir'] as string | undefined;
  const file = f.flags['from-file'] as string | undefined;
  if (!dir && !file) return undefined;
  const given = (dir ?? file)!;
  const path = resolvePath(k.ctx.state.cwd, given);
  if (!k.ctx.vfs.exists(path)) throw new KubectlError(`error: stat ${given}: no such file or directory`);
  if (dir) {
    if (!k.ctx.vfs.isDir(path)) throw new KubectlError(`error: the path ${given} is not a directory`);
    const files = readFiles(k.ctx.state.fs, path, k.now);
    for (const p of Object.keys(files)) if (/^(\.git|node_modules)\//.test(p)) delete files[p];
    k.err(`Uploading directory ${JSON.stringify(given)} as binary input for the build ...\n.\nUploading finished\n`);
    return { files };
  }
  const name = given.split('/').pop()!;
  k.err(`Uploading file ${JSON.stringify(given)} as binary input for the build ...\n.\nUploading finished\n`);
  return { files: { [name]: k.ctx.vfs.readFile(path) }, asFile: name };
}

export function startBuild(k: KCtx, argv: string[]): number {
  const f = parseFlags('start-build', argv, {
    bool: ['F', 'follow', 'w', 'wait', 'incremental', 'no-cache'],
    value: ['from-build', 'from-dir', 'from-file', 'from-repo', 'from-archive', 'from-webhook', 'commit', 'e', 'env', 'build-arg', 'list-webhooks', 'o', 'output', 'build-loglevel', 'exclude', 'git-repository', 'git-post-receive'],
    alias: { F: 'follow', w: 'wait', e: 'env', o: 'output' },
  });
  for (const x of ['from-repo', 'from-archive', 'from-webhook', 'git-repository', 'git-post-receive', 'exclude']) if (f.flags[x] !== undefined) throw new KubectlError(`opsipelago: 'oc start-build --${x}' is real, but not simulated; use --from-dir, --commit, or curl for a webhook`);
  const ns = namespaceOf(k, f);
  let name = f.args[0];
  let clone: KObj | undefined;
  if (f.flags['from-build']) clone = findOne(k, infoOf('Build'), ns, String(f.flags['from-build']).replace(/^builds?\//, ''));
  else if (!name) throw new KubectlError('error: Must pass a name of a build config or specify build name with \'--from-build\' flag.\nUse "oc get buildconfig" to list all available build configs.');
  if (clone) name = clone.metadata.labels!['openshift.io/build-config.name'];
  if (name.includes('/')) {
    const [type, n] = name.split('/');
    const kind = resolveResource(type).kind;
    if (kind === 'Build') throw new KubectlError('error: use --from-build to rerun your builds');
    if (kind !== 'BuildConfig') throw new KubectlError(`error: invalid resource provided: ${type}`);
    name = n;
  }
  authorize(k, 'create', infoOf('BuildConfig'), ns, name, 'instantiate');
  const bc = findOne(k, infoOf('BuildConfig'), ns, name);
  if (f.flags['list-webhooks']) {
    for (const t of (bc.spec.triggers ?? []) as J[]) if (['Generic', 'GitHub', 'GitLab'].includes(t.type) && (f.flags['list-webhooks'] === 'all' || f.flags['list-webhooks'] === t.type.toLowerCase())) k.out(`${webhookUrl(k.ks, bc, t.type.toLowerCase())}\n`);
    return 0;
  }
  const up = upload(k, f);
  if (up && clone) throw new KubectlError("error: cannot use '--from-build' flag with binary builds");
  const src = (clone ?? bc).spec.source as J;
  if (!up && (src.binary || (!src.git && src.dockerfile === undefined))) throw new KubectlError(clone ? `error: build ${ns}/${clone.metadata.name} has no valid source inputs and '--from-build' cannot be used for binary builds` : `error: build configuration ${ns}/${name} has no valid source inputs, if this is a binary build you must specify one of '--from-dir', '--from-repo', or '--from-file'`);
  const pairs = (xs: string[] | undefined) => (xs ?? []).map((e) => ({ name: e.slice(0, e.indexOf('=')), value: e.slice(e.indexOf('=') + 1) }));
  const b = instantiate(k.ks, k.now, bc, { causes: [{ message: 'Manually triggered' }], env: pairs(f.multi.env), args: pairs(f.multi['build-arg']), commit: f.flags.commit as string | undefined, upload: up?.files, asFile: up?.asFile }, clone);
  k.out(f.flags.output === 'name' ? `build.build.openshift.io/${b.metadata.name}\n` : `build.build.openshift.io/${b.metadata.name} started\n`);
  if (!f.flags.follow && !f.flags.wait) return 0;
  if (deferWait({ kind: f.flags.follow ? 'build-logs' : 'build', namespace: ns, name: b.metadata.name })) return 0;
  if (f.flags.follow) buildLogs(k, b, true);
  for (let i = 0; i < 600 && !finished(b); i++) advance(k.ctx.state, 1000);
  if (f.flags.wait && b.status?.phase !== 'Complete') throw new KubectlError(`error: the build ${ns}/${b.metadata.name} status is ${JSON.stringify(b.status?.phase)}`);
  return 0;
}

export function cancelBuild(k: KCtx, argv: string[]): number {
  const f = parseFlags('cancel-build', argv, { bool: ['restart', 'dump-logs'], value: ['state'] });
  if (!f.args.length) throw new KubectlError('error: build or a buildconfig name is required');
  const ns = namespaceOf(k, f);
  const states = f.multi.state ?? ['new', 'pending', 'running'];
  let code = 0;
  const builds: KObj[] = [];
  for (const a of f.args) {
    const [type, n] = a.includes('/') ? a.split('/') : ['build', a];
    const kind = resolveResource(type).kind;
    if (kind === 'BuildConfig') builds.push(...buildsOf(k.ks, findOne(k, infoOf('BuildConfig'), ns, n)));
    else if (kind === 'Build') {
      const b = getObj(k.ks, 'Build', ns, n);
      if (b) builds.push(b);
      else {
        k.err(`error: build ${ns}/${n} not found\n`);
        code = 1;
      }
    } else throw new KubectlError(`error: invalid resource provided: ${type}`);
  }
  for (const b of builds) {
    authorize(k, 'update', infoOf('Build'), ns, b.metadata.name);
    if (finished(b) || !states.includes(String(b.status?.phase).toLowerCase())) continue;
    if (f.flags['dump-logs'] && b.status?.phase !== 'New') {
      k.out(`==== Build ${ns}/${b.metadata.name} logs ====\n`);
      buildLogs(k, b, false);
    }
    cancel(k.ks, k.now, b);
    k.out(`build.build.openshift.io/${b.metadata.name} marked for cancellation, waiting to be cancelled\nbuild.build.openshift.io/${b.metadata.name} cancelled\n`);
    if (f.flags.restart) {
      const bc = getObj(k.ks, 'BuildConfig', ns, b.metadata.labels!['openshift.io/build-config.name']);
      if (bc) instantiate(k.ks, k.now, bc, { causes: [{ message: 'Manually triggered' }] }, b);
      k.out(`build.build.openshift.io/${b.metadata.name} restarted\n`);
    }
  }
  if (code) throw new KubectlError('error: failure during the build cancellation');
  return 0;
}

// ------------------------------------------------------------------ set triggers, set build-hook

const plural = (o: KObj) => infoOf(o.kind).plural;
const word = (o: KObj) => `${o.kind === 'BuildConfig' ? 'buildconfig.build.openshift.io' : `${o.kind.toLowerCase()}.apps`}/${o.metadata.name}`;

export function setTriggers(k: KCtx, argv: string[]): number {
  const f = parseFlags('set triggers', argv, {
    bool: ['remove', 'remove-all', 'auto', 'manual', 'from-config', 'from-github', 'from-gitlab', 'from-webhook', 'from-webhook-allow-env', 'from-bitbucket', 'all', 'local'],
    value: ['from-image', 'c', 'containers', 'l', 'selector', 'dry-run', 'o', 'output'],
    alias: { c: 'containers', l: 'selector', o: 'output' },
  });
  const ns = namespaceOf(k, f);
  if (!f.args.length) throw new KubectlError('error: one or more resources must be specified as <resource> <name> or <resource>/<name>');
  const objs = targets(f.args).flatMap(({ res, names }) => (names.length ? names.map((n) => findOne(k, res, ns, n)) : listObjs(k.ks, res.kind, ns)));
  for (const o of objs) if (!['BuildConfig', 'Deployment', 'StatefulSet', 'DaemonSet', 'CronJob'].includes(o.kind)) throw new KubectlError(`error: ${plural(o)}/${o.metadata.name} does not support triggers`);
  if (f.flags.auto && f.flags.manual) throw new KubectlError('error: you must specify at most one of --auto or --manual');
  const hooks = (['from-github', 'from-gitlab', 'from-webhook'] as const).filter((x) => f.flags[x]);
  const image = f.flags['from-image'] as string | undefined;
  const acts = f.flags.remove || f.flags['remove-all'] || f.flags.auto || f.flags.manual || hooks.length || image || f.flags['from-config'];
  if (!acts) {
    const rows = [['NAME', 'TYPE', 'VALUE', 'AUTO']];
    for (const o of objs) {
      authorize(k, 'get', infoOf(o.kind), ns, o.metadata.name);
      const id = `${plural(o)}/${o.metadata.name}`;
      if (o.kind === 'BuildConfig') {
        const ts = (o.spec.triggers ?? []) as J[];
        rows.push([id, 'config', '', String(ts.some((t) => t.type === 'ConfigChange'))]);
        const from = o.spec.strategy?.sourceStrategy?.from ?? o.spec.strategy?.dockerStrategy?.from;
        for (const t of ts.filter((x) => x.type === 'ImageChange')) {
          const r = t.imageChange?.from ?? from;
          rows.push([id, 'image', r ? `${r.namespace ? `${r.namespace}/` : ''}${r.name}` : '', String(!t.imageChange?.paused)]);
        }
        for (const [type, w] of [['Generic', 'webhook'], ['GitHub', 'github'], ['GitLab', 'gitlab']]) for (const t of ts.filter((x) => x.type === type)) rows.push([id, w, `<secret>${t.generic?.allowEnv ? ', allowenv' : ''}`, '']);
      } else {
        const ts = triggersOf(o);
        rows.push([id, 'config', '', String(!o.spec.paused)]);
        for (const t of ts) rows.push([id, 'image', `${t.from.namespace && t.from.namespace !== ns ? `${t.from.namespace}/` : ''}${t.from.name} (${triggerContainer(t) ?? ''})`, String(!(t.paused === true || t.paused === 'true'))]);
      }
    }
    k.out(table(rows));
    return 0;
  }
  if (f.flags['remove-all'] && (image || hooks.length || f.flags['from-config'])) throw new KubectlError('error: --remove-all may not be used with any other flag');
  if (f.flags.remove && !image && !hooks.length && !f.flags['from-config']) throw new KubectlError('error: --remove requires a flag defining a trigger type to be specified');
  let ref: { name: string; namespace?: string } | undefined;
  if (image) {
    const [a, b] = image.includes('/') ? image.split('/') : [undefined, image];
    if (image.split('/').length > 2) throw new KubectlError('error: the value of --from-image must point to an image stream tag on this server');
    if (!b!.includes(':')) throw new KubectlError('error: the value of --from-image must include the tag you wish to pull from');
    ref = { name: b!, ...(a && a !== ns ? { namespace: a } : {}) };
  }
  for (const o of objs) {
    authorize(k, 'patch', infoOf(o.kind), ns, o.metadata.name);
    const before = JSON.stringify([o.spec.triggers, o.metadata.annotations]);
    if (o.kind === 'BuildConfig') {
      let ts = (o.spec.triggers ??= []) as J[];
      const type = image ? 'ImageChange' : f.flags['from-config'] ? 'ConfigChange' : hooks[0] === 'from-github' ? 'GitHub' : hooks[0] === 'from-gitlab' ? 'GitLab' : hooks[0] ? 'Generic' : undefined;
      if (f.flags['remove-all']) ts = [];
      else if (f.flags.remove) ts = ts.filter((t) => t.type !== type);
      else if (type && !ts.some((t) => t.type === type)) {
        const secret = digestOf(`${ns}/${o.metadata.name}/${k.ks.seq++}`).slice(0, 20);
        const from = o.spec.strategy?.sourceStrategy?.from ?? o.spec.strategy?.dockerStrategy?.from;
        ts.push(type === 'ImageChange' ? { type, imageChange: from?.name === ref!.name ? {} : { from: { kind: 'ImageStreamTag', ...ref } } } : type === 'ConfigChange' ? { type } : { type, [type.toLowerCase()]: { secret, ...(f.flags['from-webhook-allow-env'] ? { allowEnv: true } : {}) } });
      } else if (!type) for (const t of ts) if (t.type === 'ImageChange') (t.imageChange ??= {}).paused = !!f.flags.manual;
      o.spec.triggers = ts;
    } else {
      if (hooks.length) throw new KubectlError(`error: ${plural(o)}/${o.metadata.name} does not support web hooks`);
      let ts = triggersOf(o);
      const names = (f.flags.containers as string | undefined)?.split(',') ?? [];
      const containers = ((o.spec.template.spec.containers ?? []) as J[]).map((c) => c.name as string);
      if (f.flags['remove-all']) ts = [];
      else if (f.flags.remove) ts = ts.filter((t) => !image || t.from.name !== ref!.name);
      else if (image) {
        if (!names.length) throw new KubectlError('error: you must specify --containers when setting --from-image');
        for (const c of names) {
          if (!containers.includes(c)) throw new KubectlError(`error: not all container names exist: ${c} (accepts: ${containers.join(', ')})`);
          ts = ts.filter((t) => triggerContainer(t) !== c);
          ts.push({ from: { kind: 'ImageStreamTag', ...ref! }, fieldPath: `spec.template.spec.containers[?(@.name=="${c}")].image`, ...(f.flags.manual ? { paused: 'true' } : {}) });
        }
      } else ts = ts.map((t): ImageTrigger => (f.flags.manual ? { ...t, paused: 'true' } : { from: t.from, fieldPath: t.fieldPath }));
      const an = (o.metadata.annotations ??= {});
      if (ts.length) an[TRIGGERS] = JSON.stringify(ts);
      else delete an[TRIGGERS];
    }
    k.out(`${word(o)} ${before === JSON.stringify([o.spec.triggers, o.metadata.annotations]) ? 'patched (no change)' : 'triggers updated'}\n`);
  }
  return 0;
}

export function setBuildHook(k: KCtx, argv: string[]): number {
  const f = parseFlags('set build-hook', argv, { bool: ['post-commit', 'command', 'remove', 'all', 'local'], value: ['script', 'l', 'selector', 'dry-run', 'o', 'output'], alias: { l: 'selector', o: 'output' } });
  const ns = namespaceOf(k, f);
  if (!f.args.length) throw new KubectlError('error: one or more build configs must be specified as <name> or <resource>/<name>');
  if (!f.flags['post-commit']) throw new KubectlError('error: you must specify a type of hook to set');
  if (f.flags.script && f.flags.command) throw new KubectlError('error: --script and --command cannot be specified together');
  if (!f.flags.remove && !f.flags.script && !f.flags.command) throw new KubectlError('error: you must specify either a script or command for the build hook');
  for (const { res, names } of targets(f.args[0].includes('/') || f.args.length > 1 ? f.args : ['bc', f.args[0]]))
    for (const n of names) {
      const o = findOne(k, res, ns, n);
      if (o.kind !== 'BuildConfig') throw new KubectlError(`error: ${plural(o)}/${n} is not a build config`);
      authorize(k, 'patch', res, ns, n);
      o.spec.postCommit = f.flags.remove ? {} : f.flags.script ? { script: f.flags.script, ...(f.rest?.length ? { args: f.rest } : {}) } : { command: f.rest ?? [] };
      k.out(`${word(o)} hooks updated\n`);
    }
  return 0;
}
