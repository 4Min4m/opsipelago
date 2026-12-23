/**
 * What a build does from its source to the image: fetching (Git or an upload), source-to-image and Dockerfile builds,
 * the post-commit hook. Everything is worked out at once when the build's pod starts; the log lines carry the moment
 * they appear, so a followed log and the build's phases take the time a build takes.
 */
import { BuildError, parseDockerfile, type Instruction } from '../../docker/build';
import { joinPath, normalize } from '../../vfs/path';
import type { DirNode } from '../../vfs/types';
import { Vfs } from '../../vfs/vfs';
import { gitDate } from '../../git/cli/basic';
import { commitTree } from '../../git/repo';
import { subject } from '../../git/objects';
import { segmentToRegExp } from '../../shell/glob';
import { imageFs, resolveImage, type ResolvedImage } from '../../kube/images';
import { podShell, podState } from '../../kube/podshell';
import type { AppSpec, J, KObj, KubeState } from '../../kube/types';
import type { SimState } from '../../state';
import { missingPackage, nodeApp, packageJson, pythonApp, requirements, staticSite, type Files } from './source';
import { digestOf } from './streams';

export interface CommitInfo {
  sha: string;
  author: { name: string; email: string };
  committer: { name: string; email: string };
  message: string;
  time: number;
}

export interface BuildResult {
  ok: boolean;
  reason?: string;
  message?: string;
  app?: AppSpec;
  /** sha256:… of the new image. */
  digest?: string;
  commit?: CommitInfo;
  /** Seconds each stage took (`oc describe build`). */
  stages: { name: string; at: number; ms: number }[];
}

export class BuildFail extends Error {
  constructor(
    public readonly reason: string,
    message: string,
    public readonly exitCode = 1,
  ) {
    super(message);
  }
}

/** Log lines with the moment (ms after the start) they appear. */
export class Log {
  lines: { at: number; text: string }[] = [];
  t = 0;
  say(...texts: string[]): void {
    for (const x of texts) for (const l of x.split('\n')) this.lines.push({ at: this.t, text: l });
  }
  /** Program output: no empty line for the final newline. */
  out(text: string): void {
    if (text) this.say(text.replace(/\n$/, ''));
  }
  pause(seconds: number): void {
    this.t += seconds * 1000;
  }
}

/** Where commands of a build or a pipeline step run. */
export interface Place {
  host: SimState;
  ks: KubeState;
  pod: KObj;
  container: string;
  now: number;
}

const root = (fs: DirNode, now: number) => new Vfs(fs, { name: 'root', groups: ['root'] }, () => now);

/** Run a script in an image's filesystem; the time it takes is added to the log's clock. */
export function runIn(p: Place, fs: DirNode, image: ResolvedImage, script: string, o: { env?: Record<string, string>; cwd?: string; lacks?: string[]; adds?: string[] } = {}): { code: number; text: string; seconds: number; state: SimState } {
  const st = podState(p.host, p.pod, p.container, fs, o.env ?? {}, image);
  st.user = 'root';
  st.projects = p.host.projects;
  if (o.cwd) {
    st.cwd = o.cwd;
    st.vars.PWD = o.cwd;
  }
  const add = new Set(o.adds ?? []);
  st.context!.lacks = [...(st.context!.lacks ?? []), ...(o.lacks ?? [])].filter((x) => !add.has(x));
  st.clock = p.now;
  const shell = podShell(st);
  if (!shell) return { code: 0, text: '', seconds: 1, state: st };
  const r = shell.run(script);
  return { code: r.exitCode, text: r.output.map((c) => c.text).join(''), seconds: Math.max(1, Math.round((st.clock - p.now) / 1000)), state: st };
}

export function writeFiles(fs: DirNode, dir: string, files: Files, now: number): void {
  const v = root(fs, now);
  for (const [f, content] of Object.entries(files)) {
    const path = joinPath(dir, f);
    v.mkdir(path.slice(0, path.lastIndexOf('/')) || '/', { parents: true });
    v.writeFile(path, content);
  }
}

export function readFiles(fs: DirNode, dir: string, now: number): Files {
  const v = root(fs, now);
  const out: Files = {};
  if (!v.isDir(dir)) return out;
  const base = dir === '/' ? 1 : dir.length + 1;
  v.walk(dir, (path, node) => {
    if (node.type === 'file') out[path.slice(base)] = node.content;
  });
  return out;
}

// ------------------------------------------------------------------ source

const norm = (u: string) => u.replace(/\/$/, '').replace(/\.git$/, '');

export function findRemote(host: SimState, url: string) {
  const all = host.git?.remotes ?? {};
  const key = Object.keys(all).find((k) => norm(k) === norm(url));
  return key ? all[key] : undefined;
}

/** The commit a branch, tag or id names, and its files. */
export function checkout(host: SimState, url: string, ref?: string): { files: Files; commit: CommitInfo; branch: string } | { error: string } {
  const repo = findRemote(host, url);
  if (!repo) {
    const m = /^https?:\/\/([^/:]+)/.exec(url);
    const knows = m && (Object.keys(host.git?.remotes ?? {}).some((k) => k.includes(`//${m[1]}/`)) || /^(github|gitlab)\.com$/.test(m[1]));
    if (m && !knows) return { error: `fatal: unable to access '${norm(url)}/': Could not resolve host: ${m[1]}` };
    if (m) return { error: `remote: Repository not found.\nfatal: repository '${url.replace(/\/?$/, '/')}' not found` };
    return { error: 'fatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.' };
  }
  const branch = ref || ('branch' in repo.head ? repo.head.branch : 'main');
  const tag = repo.tags[branch];
  const sha = repo.heads[branch] ?? (tag ? (repo.objects.tags[tag]?.object ?? tag) : Object.keys(repo.objects.commits).find((s) => branch.length >= 7 && s.startsWith(branch)));
  if (!sha) return { error: ref ? `error: pathspec '${ref}' did not match any file(s) known to git` : 'fatal: the remote repository is empty' };
  const c = repo.objects.commits[sha];
  const tree = commitTree(repo, sha);
  return {
    files: Object.fromEntries(Object.entries(tree).map(([p, e]) => [p, repo.objects.blobs[e.sha] ?? ''])),
    commit: { sha, author: { name: c.author.name, email: c.author.email }, committer: { name: c.committer.name, email: c.committer.email }, message: subject(c.message), time: c.author.time * 1000 },
    branch,
  };
}

function fetchGit(p: Place, spec: J, log: Log, pinned?: string): { files: Files; commit: CommitInfo } {
  const { uri, ref } = spec.git as { uri: string; ref?: string };
  log.say(`Cloning "${uri}" ...`);
  log.pause(3);
  const r = checkout(p.host, uri, pinned ?? ref);
  if ('error' in r) {
    log.say(`error: ${r.error}`);
    throw new BuildFail('FetchSourceFailed', 'Failed to fetch the input source.');
  }
  const c = r.commit;
  log.say(`\tCommit:\t${c.sha} (${c.message})`, `\tAuthor:\t${c.author.name} <${c.author.email}>`, `\tDate:\t${gitDate(new Date(c.time))}`);
  return r;
}

export function subdir(files: Files, dir: string | undefined): Files | undefined {
  const d = (dir ?? '').replace(/^\.?\/+|\/+$/g, '');
  if (!d || d === '.') return files;
  const inside = Object.entries(files).filter(([f]) => f.startsWith(`${d}/`));
  return inside.length ? Object.fromEntries(inside.map(([f, c]) => [f.slice(d.length + 1), c])) : undefined;
}

// ------------------------------------------------------------------ source-to-image

/** The builder a repository name stands for: `ubi9/nodejs-22` → nodejs. */
export function builderOf(ref: string): 'nodejs' | 'python' | 'php' | 'httpd' | 'nginx' | undefined {
  const name = ref.replace(/@.*$/, '').split('/').pop()!.replace(/:.*$/, '');
  return (['nodejs', 'python', 'php', 'httpd', 'nginx'] as const).find((b) => name === b || name.startsWith(`${b}-`) || new RegExp(`^${b}\\d*$`).test(name));
}

const SRC = '/opt/app-root/src';

/** The assemble script of a builder image: puts the source in place and installs what it needs. */
export function assemble(p: Place, kind: NonNullable<ReturnType<typeof builderOf>>, image: ResolvedImage, files: Files, env: Record<string, string>, log: Log): AppSpec {
  const fs = imageFs(image, p.now);
  log.say('---> Installing application source ...');
  log.pause(1);
  const fail = (step = 'RUN /usr/libexec/s2i/assemble', code = 1): never => {
    log.say(`error: build error: building at STEP "${step}": while running runtime: exit status ${code}`);
    throw new BuildFail('GenericBuildFailed', 'Generic Build failure - check logs for details.');
  };
  if (kind === 'nodejs') {
    const lines = (text: string) => log.out(text);
    writeFiles(fs, SRC, files, p.now);
    const pkg = packageJson(files);
    log.say('---> Installing all dependencies');
    const gone = pkg && missingPackage(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }), 'npm');
    if (gone) {
      log.pause(4);
      const range = pkg?.dependencies?.[gone] ?? pkg?.devDependencies?.[gone];
      log.say('npm error code E404', `npm error 404 Not Found - GET https://registry.npmjs.org/${gone} - Not found`, 'npm error 404', `npm error 404  '${gone}@${range}' is not in this registry.`, 'npm error 404', 'npm error 404 Note that you can also install from a', 'npm error 404 tarball, folder, http url, or git folder.', 'npm error A complete log of this run can be found in: /opt/app-root/src/.npm/_logs/debug-0.log');
      fail();
    }
    const run = (cmd: string) => {
      const r = runIn(p, fs, image, cmd, { env: { ...env, HOME: SRC }, cwd: SRC });
      log.pause(r.seconds);
      lines(r.text);
      if (r.code) fail(undefined, r.code);
    };
    run('npm install');
    log.say('---> Building in production mode');
    if (pkg?.scripts?.build) run('npm run build');
    log.say('---> Pruning the development dependencies');
    log.pause(2);
    log.say('', 'up to date, audited 313 packages in 1s', '', 'found 0 vulnerabilities', '---> Cleaning the npm cache /opt/app-root/src/.npm', '---> Cleaning the /tmp/npm-*');
    const built = readFiles(fs, SRC, p.now);
    const app = nodeApp({ ...built, ...files });
    return { ...app, user: 1001, env: { ...env }, files: under(SRC, built) };
  }
  if (kind === 'python') {
    const deps = requirements(files);
    if (deps.length) {
      log.say('---> Installing dependencies ...');
      const gone = missingPackage(deps.map((d) => d.split(/[=<>~![; ]/)[0].toLowerCase()), 'pypi');
      for (const d of deps) {
        const name = d.split(/[=<>~![; ]/)[0];
        log.pause(1);
        if (gone && name.toLowerCase() === gone) {
          log.say(`ERROR: Could not find a version that satisfies the requirement ${d} (from versions: none)`, `ERROR: No matching distribution found for ${d}`);
          fail();
        }
        log.say(`Collecting ${d}`, `  Downloading ${name.replace(/-/g, '_')}-py3-none-any.whl (102 kB)`);
      }
      log.say(`Installing collected packages: ${deps.map((d) => d.split(/[=<>~![; ]/)[0]).join(', ')}`);
      log.pause(3);
      log.say(`Successfully installed ${deps.map((d) => d.replace('==', '-')).join(' ')}`);
    }
    return { ...pythonApp(files), user: 1001, env: { ...env }, files: under(SRC, files) };
  }
  const dir = kind === 'httpd' ? '/var/www/html' : SRC;
  if (kind === 'php') log.say('=> sourcing 20-copy-config.sh ...', '---> Processing additional arbitrary httpd configuration provided by s2i ...');
  if (kind === 'php' && Object.keys(files).some((f) => f.endsWith('.php'))) log.say('opsipelago: PHP code is served as plain text here; only static pages are simulated');
  return { ...staticSite(kind, dir), user: 1001, env: { ...env }, files: under(dir, files) };
}

const under = (dir: string, files: Files): Files => Object.fromEntries(Object.entries(files).map(([f, c]) => [joinPath(dir, f), c]));

const copying = (log: Log, seed: string) => log.say('Getting image source signatures', `Copying blob sha256:${digestOf(`${seed}-a`)}`, `Copying blob sha256:${digestOf(`${seed}-b`)}`, `Copying config sha256:${digestOf(`${seed}-c`)}`, 'Writing manifest to image destination');

// ------------------------------------------------------------------ Dockerfile builds

const vars = (s: string, env: Record<string, string>) => s.replace(/\\\$|\$\{(\w+)(?::-([^}]*))?\}|\$(\w+)/g, (m, a, d, b) => (m === '\\$' ? '$' : env[a ?? b] || d || ''));

function words(args: string): string[] {
  if (args.trim().startsWith('[')) {
    try {
      return JSON.parse(args) as string[];
    } catch {
      /* not JSON: the shell form */
    }
  }
  return args.split(/\s+/).filter(Boolean);
}

const execForm = (args: string): string[] => (args.trim().startsWith('[') ? words(args) : ['/bin/sh', '-c', args]);

interface Stage {
  name?: string;
  image: ResolvedImage;
  fs: DirNode;
}

export interface DockerOptions {
  /** Replaces the last FROM (the strategy's `from`). */
  from?: string;
  dockerfile?: string;
  args?: Record<string, string>;
  env?: Record<string, string>;
  /** Lines around the steps: OpenShift builds and the buildah task word failures differently. */
  fail: (step: string, code: number, log: Log) => never;
}

/** A path of an instruction: absolute, or from the working directory. */
const fromCwd = (cwd: string, path: string) => normalize(path.startsWith('/') ? path : joinPath(cwd, path));

export function dockerBuild(p: Place, files: Files, log: Log, o: DockerOptions): AppSpec {
  const path = (o.dockerfile ?? 'Dockerfile').replace(/^\.\//, '');
  const text = files[path] ?? (o.dockerfile ? undefined : files.Containerfile);
  if (text === undefined) {
    log.say(`error: open /tmp/build/inputs/${path}: no such file or directory`);
    throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
  }
  let steps: Instruction[];
  try {
    steps = parseDockerfile(text);
  } catch (e) {
    if (!(e instanceof BuildError)) throw e;
    log.say(`error: ${e.message}`);
    throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
  }
  const froms = steps.filter((s) => s.cmd === 'FROM');
  const stages: Stage[] = [];
  let cur: Stage | undefined;
  let env: Record<string, string> = {};
  let args: Record<string, string> = {};
  let cwd = '/';
  let cmd: string[] | undefined;
  let entrypoint: string[] | undefined;
  let user: number | undefined;
  let expose: number[] = [];
  let changed = false;
  let n = 0;
  const stageSteps = (from: number) => {
    const rest = steps.slice(from + 1).findIndex((s) => s.cmd === 'FROM');
    return rest < 0 ? steps.length - from : rest + 1;
  };
  let total = 0;
  for (const [i, s] of steps.entries()) {
    if (s.cmd === 'ARG' && !cur) {
      const [k, v = ''] = s.args.split('=');
      args[k] = o.args?.[k] ?? v;
      continue;
    }
    if (s.cmd === 'FROM') {
      n = 0;
      total = stageSteps(i);
      let [ref, , as] = vars(s.args, args).split(/\s+/);
      if (o.from && s === froms[froms.length - 1]) ref = o.from;
      const earlier = stages.find((x) => x.name === ref);
      const head = froms.length > 1 ? `[${stages.length + 1}/${froms.length}] ` : '';
      log.say(`${head}STEP 1/${total}: FROM ${ref}${as ? ` AS ${as}` : ''}`);
      n = 1;
      if (earlier) cur = { ...earlier, name: as, fs: structuredClone(earlier.fs) };
      else {
        const r = resolveImage(p.ks, ref);
        if (!r.ok) {
          log.say(`Trying to pull ${ref}...`);
          log.pause(2);
          log.say(`error: build error: creating build container: ${/no such host/.test(r.message) ? r.message.replace(/^.*?: /, '') : `unable to copy from source docker://${ref}: ${/^initializing/.test(r.message) ? r.message : `initializing source docker://${ref}: reading manifest ${/:([^:/]+)$/.exec(ref)?.[1] ?? 'latest'} in ${ref.replace(/:[^:/]+$/, '')}: manifest unknown`}`}`);
          throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
        }
        log.say(`Trying to pull ${ref}...`);
        log.pause(3);
        copying(log, ref);
        cur = { name: as, image: r.image, fs: imageFs(r.image, p.now) };
      }
      stages.push(cur);
      env = { ...(cur.image.spec.env ?? {}) };
      cwd = builderOf(ref) ? SRC : '/';
      user = cur.image.spec.user;
      cmd = entrypoint = undefined;
      expose = [];
      changed = false;
      continue;
    }
    if (!cur) continue;
    n++;
    const raw = vars(s.raw, s.cmd === 'RUN' ? {} : { ...args, ...env });
    log.say(`${froms.length > 1 ? `[${stages.length}/${froms.length}] ` : ''}STEP ${n}/${total}: ${raw}`);
    const v = root(cur.fs, p.now);
    const step = raw;
    const a = vars(s.args, { ...args, ...env });
    switch (s.cmd) {
      case 'ENV':
      case 'ARG': {
        const pairs = [...a.matchAll(/([A-Za-z_]\w*)=("([^"]*)"|'([^']*)'|\S*)/g)].map((m) => [m[1], m[3] ?? m[4] ?? m[2]]);
        if (!pairs.length) pairs.push([a.split(/\s+/)[0], s.cmd === 'ARG' ? '' : a.split(/\s+/).slice(1).join(' ')]);
        for (const [k, x] of pairs) if (s.cmd === 'ENV') env[k] = x;
        else args[k] = o.args?.[k] ?? args[k] ?? x;
        break;
      }
      case 'WORKDIR':
        cwd = fromCwd(cwd, a);
        v.mkdir(cwd, { parents: true });
        break;
      case 'USER': {
        const u = a.split(':')[0];
        user = u === 'root' || u === '0' ? undefined : /^\d+$/.test(u) ? Number(u) : 1001;
        break;
      }
      case 'EXPOSE':
        expose = a.split(/\s+/).map((x) => Number(x.split('/')[0])).filter(Boolean);
        break;
      case 'CMD':
        cmd = execForm(a);
        changed = true;
        break;
      case 'ENTRYPOINT':
        entrypoint = execForm(a);
        cmd = undefined;
        changed = true;
        break;
      case 'COPY':
      case 'ADD': {
        const from = /--from=(\S+)/.exec(a)?.[1];
        const list = words(a.replace(/--\S+/g, '').trim());
        const dest = list.pop() ?? '.';
        const source = from ? stages.find((x) => x.name === from) ?? stages[Number(from)] : undefined;
        if (from && !source) {
          log.say(`error: build error: building at STEP "${step}": no stage or image found with that name`);
          throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
        }
        const all = source ? readFiles(source.fs, '/', p.now) : files;
        const target = fromCwd(cwd, dest);
        for (const src of list) {
          const key = normalize(joinPath('/', src)).slice(1);
          const rx = /[*?[]/.test(key) ? new RegExp(`^${key.split('/').map((x) => segmentToRegExp({ text: x, active: [...x].map(() => true) }).source.replace(/^\^|\$$/g, '')).join('/')}$`) : undefined;
          const hits = rx ? Object.keys(all).filter((f) => rx.test(f)) : key in all ? [key] : [];
          const inside = hits.length ? [] : Object.keys(all).filter((f) => !key || f.startsWith(`${key}/`));
          if (!hits.length && !inside.length) {
            log.say(`error: build error: building at STEP "${step}": checking on sources under "/tmp/build/inputs": copier: stat: "/${key}": no such file or directory`);
            throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
          }
          const into = dest.endsWith('/') || dest === '.' || hits.length > 1 || v.isDir(target);
          for (const f of hits) writeFiles(cur.fs, '/', { [(into ? joinPath(target, f.split('/').pop()!) : target).slice(1)]: all[f] }, p.now);
          for (const f of inside) writeFiles(cur.fs, target, { [key ? f.slice(key.length + 1) : f]: all[f] }, p.now);
        }
        log.pause(1);
        break;
      }
      case 'RUN': {
        const script = a.trim().startsWith('[') ? words(s.args).join(' ') : s.args;
        const pkgFile = root(cur.fs, p.now);
        const manifest = joinPath(cwd, 'package.json');
        if (/npm (ci|install|i)\b/.test(script) && pkgFile.exists(manifest)) {
          const pkg = packageJson({ 'package.json': pkgFile.readFile(manifest) });
          const gone = pkg && missingPackage(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }), 'npm');
          if (gone) {
            log.pause(3);
            log.say('npm error code E404', `npm error 404 Not Found - GET https://registry.npmjs.org/${gone} - Not found`, `npm error 404  '${gone}@${pkg?.dependencies?.[gone] ?? pkg?.devDependencies?.[gone]}' is not in this registry.`);
            o.fail(step, 1, log);
          }
        }
        if (/^\s*pip3? install|&&\s*pip3? install|^\s*(microdnf|dnf|yum|apk|apt-get)\b/.test(script)) {
          // Package installs from the network: they succeed without a word-for-word transcript.
          log.pause(6);
          log.say(/pip/.test(script) ? 'Successfully installed the requirements' : 'Complete!');
          break;
        }
        const r = runIn(p, cur.fs, cur.image, script, { env: { ...env, HOME: user ? SRC : '/root' }, cwd });
        log.pause(r.seconds);
        log.out(r.text);
        if (r.code) o.fail(step, r.code, log);
        break;
      }
    }
  }
  if (!cur) throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
  log.pause(2);
  return imageApp(p, cur, { cmd, entrypoint, env: { ...env, ...(o.env ?? {}) }, user, expose, cwd, changed });
}

/** What the finished image does when it runs, from its command and its files. */
function imageApp(p: Place, s: Stage, o: { cmd?: string[]; entrypoint?: string[]; env: Record<string, string>; user?: number; expose: number[]; cwd: string; changed: boolean }): AppSpec {
  const base = s.image.spec;
  const now = p.now;
  const before = readFiles(imageFs(s.image, now), '/', now);
  const files: Files = Object.fromEntries(Object.entries(readFiles(s.fs, '/', now)).filter(([f, c]) => before[f] !== c || f.slice(1) in (base.files ?? {}) || `/${f}` in (base.files ?? {})).map(([f, c]) => [`/${f}`, c]));
  const entrypoint = o.entrypoint ?? base.entrypoint;
  const cmd = o.cmd ?? (o.entrypoint ? undefined : base.cmd);
  const common: AppSpec = { env: o.env, files, ...(o.user !== undefined ? { user: o.user } : {}), ...(o.expose.length ? { listen: o.expose } : {}) };
  const argv = [...(entrypoint ?? []), ...(cmd ?? [])];
  const line = (argv[0] === '/bin/sh' && argv[1] === '-c' ? argv.slice(2).join(' ') : argv.join(' ')).replace(/^exec /, '');
  const here = readFiles(s.fs, o.cwd, now);
  const node = /^(?:\/\S*\/)?node\s+(?:--\S+\s+)*(\S+)$/.exec(line);
  const rel = (x: string) => (x.startsWith(o.cwd + '/') ? x.slice(o.cwd.length + 1) : x.replace(/^\.\//, ''));
  const program = node ? nodeApp(here, { root: o.cwd, entry: rel(node[1]) }) : /^npm (run )?start$/.test(line) ? nodeApp(here, { root: o.cwd }) : /^python3?\s+\S+\.py$/.test(line) ? pythonApp(here, { root: o.cwd, entry: rel(line.split(/\s+/)[1]) }) : /^gunicorn\b|^flask\b/.test(line) ? pythonApp(here, { root: o.cwd }) : undefined;
  if (program) return { ...program, ...common, listen: program.listen, env: o.env };
  const web = /run-httpd|httpd/.test(line) ? 'httpd' : /nginx/.test(line) ? 'nginx' : undefined;
  if (web || (base.http && !o.changed) || (base.staticRoot && !o.changed)) {
    const roots = ['/var/www/html', '/usr/share/nginx/html', '/usr/local/apache2/htdocs', SRC];
    const root = base.staticRoot ?? roots.find((r) => Object.keys(files).some((f) => f.startsWith(`${r}/`)));
    if (root && Object.keys(files).some((f) => f.startsWith(`${root}/`))) {
      const { http: _http, ...rest } = base;
      void _http;
      return { ...rest, ...common, listen: base.listen ?? common.listen ?? [8080], staticRoot: root };
    }
    return { ...base, ...common, listen: base.listen ?? common.listen };
  }
  if (base.shellImage || o.changed) return { shellImage: true, memMi: 4, cpuM: 0, ...common, listen: undefined, entrypoint, cmd };
  return { ...base, ...common, listen: base.listen };
}

// ------------------------------------------------------------------ a whole build

/** The builder or base image of a build: the reference its strategy resolved to. */
export function planBuild(p: Place, build: KObj, uploaded: Files | undefined): BuildResult & { log: Log; exitCode: number } {
  const log = new Log();
  const spec = build.spec as J;
  const stages: BuildResult['stages'] = [];
  const stage = <T>(name: string, fn: () => T): T => {
    const at = log.t;
    try {
      return fn();
    } finally {
      stages.push({ name, at, ms: log.t - at });
    }
  };
  let commit: CommitInfo | undefined;
  try {
    let files: Files = {};
    stage('FetchInputs', () => {
      if (spec.source?.binary) {
        log.say('Receiving source from STDIN as archive ...');
        log.pause(2);
        files = uploaded ?? {};
      } else if (spec.source?.git) {
        const r = fetchGit(p, spec.source, log, spec.revision?.git?.commit);
        files = r.files;
        commit = r.commit;
      }
      const sub = subdir(files, spec.source?.contextDir);
      if (!sub) {
        log.say(`error: provided context directory does not exist: ${spec.source.contextDir}`);
        throw new BuildFail('InvalidContextDirectory', 'The supplied context directory does not exist.');
      }
      files = sub;
      if (spec.source?.dockerfile) files = { ...files, Dockerfile: spec.source.dockerfile };
    });
    const strategy = spec.strategy as J;
    const env = Object.fromEntries(((strategy.sourceStrategy ?? strategy.dockerStrategy)?.env ?? []).filter((e: J) => e.value !== undefined).map((e: J) => [e.name, String(e.value)])) as Record<string, string>;
    const out = build.status?.outputDockerImageReference as string | undefined;
    const temp = `temp.builder.openshift.io/${build.metadata.namespace}/${build.metadata.name}:${digestOf(build.metadata.uid).slice(0, 8)}`;
    let app: AppSpec;
    if (strategy.sourceStrategy) {
      const from = strategy.sourceStrategy.from.name as string;
      const image = resolveImage(p.ks, from);
      stage('PullImages', () => {
        log.say(`Generating dockerfile with builder image ${from}`, 'Caching blobs under "/var/cache/blobs".', '', `Pulling image ${from} ...`, `Trying to pull ${from}...`);
        log.pause(6);
        if (!image.ok) {
          log.say(`error: failed to pull image: ${image.message}`);
          throw new BuildFail('PullBuilderImageFailed', 'Failed pulling builder image.');
        }
        copying(log, from);
      });
      if (!image.ok) throw new Error('unreachable');
      const kind = builderOf(p.ks.openshift?.imported?.[from] ?? from);
      app = stage('Build', () => {
        const c = commit;
        const total = env && Object.keys(env).length ? 9 : 8;
        log.say(`STEP 1/${total}: FROM ${from}`);
        log.say(`STEP 2/${total}: LABEL "io.openshift.build.image"="${from}"${c ? ` "io.openshift.build.commit.author"="${c.author.name} <${c.author.email}>" "io.openshift.build.commit.id"="${c.sha}" "io.openshift.build.commit.message"="${c.message}"` : ''}`);
        let n = 3;
        const extra = Object.entries(env);
        if (extra.length) log.say(`STEP ${n++}/${total}: ENV ${extra.map(([k, v]) => `${k}="${v}"`).join(' ')}`);
        log.say(`STEP ${n++}/${total}: USER root`, `STEP ${n++}/${total}: COPY upload/src /tmp/src`, `STEP ${n++}/${total}: RUN chown -R 1001:0 /tmp/src`, `STEP ${n++}/${total}: USER 1001`, `STEP ${n++}/${total}: RUN /usr/libexec/s2i/assemble`);
        if (!kind) {
          log.say(`opsipelago: the builder image ${from} is not simulated (nodejs, python, httpd, nginx and php are)`);
          throw new BuildFail('GenericBuildFailed', 'Generic Build failure - check logs for details.');
        }
        const fileEnv = Object.fromEntries((files['.s2i/environment'] ?? '').split('\n').filter((l) => /^\w+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
        const a = assemble(p, kind, image.image, files, { ...fileEnv, ...env }, log);
        log.say(`STEP ${n}/${total}: CMD /usr/libexec/s2i/run`, `COMMIT ${temp}`);
        log.pause(3);
        copying(log, build.metadata.uid);
        return a;
      });
    } else {
      const docker = strategy.dockerStrategy ?? {};
      app = stage('Build', () => {
        const a = dockerBuild(p, files, log, {
          from: docker.from?.name,
          dockerfile: docker.dockerfilePath,
          env,
          args: Object.fromEntries((docker.buildArgs ?? []).map((x: J) => [x.name, x.value])),
          fail: (step, code, l) => {
            l.say(`error: build error: building at STEP "${step}": while running runtime: exit status ${code}`);
            throw new BuildFail('DockerBuildFailed', 'Dockerfile build strategy has failed.');
          },
        });
        log.say(`COMMIT ${temp}`);
        copying(log, build.metadata.uid);
        return a;
      });
    }
    log.say(`Successfully tagged ${temp}`);
    const hook = spec.postCommit as J | undefined;
    const script = hook?.script ?? [...(hook?.command ?? []), ...(hook?.args ?? [])].join(' ');
    if (script) {
      stage('PostCommit', () => {
        log.say('Running post commit hook ...');
        const image: ResolvedImage = { spec: app, size: 1 };
        const r = runIn(p, imageFs(image, p.now), image, script, { env: { ...(app.env ?? {}), HOME: SRC }, cwd: app.files?.[`${SRC}/package.json`] !== undefined || strategy.sourceStrategy ? SRC : '/' });
        log.pause(r.seconds);
        log.out(r.text);
        if (r.code) {
          log.say(`error: running container: exit status ${r.code}`);
          throw new BuildFail('PostCommitHookFailed', 'Build failed because of post commit hook.');
        }
      });
    }
    const digest = `sha256:${digestOf(`built-${build.metadata.uid}`)}`;
    if (!out) {
      log.say('Build complete, no image push requested');
      return { ok: true, app, commit, stages, log, exitCode: 0 };
    }
    stage('PushImage', () => {
      log.say('', `Pushing image ${out} ...`);
      log.pause(4);
      const refused = pushRefused(p.ks, build, out);
      if (refused) {
        log.say(`Warning: Push failed, retrying in 5s ...`, `error: build error: Failed to push image: ${refused}`);
        throw new BuildFail('PushImageToRegistryFailed', 'Failed to push the image to the registry.');
      }
      copying(log, build.metadata.uid);
      log.say(`Successfully pushed ${out.replace(/:[^:/]+$/, '')}@${digest}`, 'Push successful');
    });
    return { ok: true, app, digest, commit, stages, log, exitCode: 0 };
  } catch (e) {
    if (!(e instanceof BuildFail)) throw e;
    return { ok: false, reason: e.reason, message: e.message, commit, stages, log, exitCode: e.exitCode };
  }
}

let pushRefused: (ks: KubeState, build: KObj, ref: string) => string | undefined = () => undefined;
export const setPushCheck = (f: typeof pushRefused) => {
  pushRefused = f;
};
