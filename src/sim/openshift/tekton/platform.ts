/** The tasks Red Hat OpenShift Pipelines installs in `openshift-pipelines`, and what their steps do. */
import { getObj, newMeta, putObj } from '../../kube/cluster';
import { allowed } from '../../kube/rbac';
import { resolveImage } from '../../kube/images';
import type { AppSpec, J, KubeState } from '../../kube/types';
import type { DirNode } from '../../vfs/types';
import { assemble, BuildFail, builderOf, checkout, dockerBuild, readFiles, runIn, writeFiles, type Log, type Place } from '../build/plan';
import { digestOf, latestImage, moveTag, newStream, REGISTRY, storeImage } from '../build/streams';
import { saIdentity } from '../scc';
import { PLATFORM, TEKTON, type Values } from './model';

const GIT_INIT = 'registry.redhat.io/openshift-pipelines/pipelines-git-init-rhel9:v1.20';
const BUILDAH = 'registry.redhat.io/rhel9/buildah:latest';
const S2I = 'registry.redhat.io/source-to-image/source-to-image-rhel9:latest';
const CLI = `${REGISTRY}/openshift/cli:latest`;
const tool: AppSpec = { shellImage: true, entrypoint: [], cmd: ['/bin/sh'], memMi: 60, cpuM: 40 };
/** The images of these tasks (Red Hat's registry). */
export const PIPELINE_IMAGES: Record<string, AppSpec> = { [GIT_INIT]: tool, [BUILDAH]: tool, [S2I]: tool };

const p = (name: string, description: string, def?: string | string[]): J => ({ name, type: Array.isArray(def) ? 'array' : 'string', description, ...(def === undefined ? {} : { default: def }) });
const buildParams = [
  p('CONTEXT', 'Path to the directory to use as context.', '.'),
  p('STORAGE_DRIVER', 'Set buildah storage driver to reflect the currrent cluster node\'s settings.', 'vfs'),
  p('FORMAT', 'The format of the built container, oci or docker', 'oci'),
  p('BUILD_EXTRA_ARGS', 'Extra parameters passed for the build command when building images.', ''),
  p('PUSH_EXTRA_ARGS', 'Extra parameters passed for the push command when pushing images.', ''),
  p('SKIP_PUSH', 'Skip pushing the image to the container registry.', 'false'),
  p('TLS_VERIFY', 'Sets the TLS verification flag, true is recommended.', 'true'),
  p('VERBOSE', 'Turns on verbose logging, all commands executed will be printed out.', 'false'),
];
const imageResults = [
  { name: 'IMAGE_URL', type: 'string', description: 'Fully qualified image name.' },
  { name: 'IMAGE_DIGEST', type: 'string', description: 'SHA256 digest of the image just built.' },
];
const source = { name: 'source', description: 'Container build context, like for instance a application source code followed by a `Dockerfile`.' };

const s2i = (builder: string, version: string): J => ({
  description: `Builds the source code using the s2i's ${builder} builder-image`,
  workspaces: [{ ...source, description: 'Application source code, the build context for S2I workflow.' }, { name: 'dockerconfig', optional: true, description: 'An optional workspace that allows providing a .docker/config.json file.' }],
  params: [p('IMAGE', 'Fully qualified container image name to be built by s2i.'), p('VERSION', 'The tag of the imagestream for the corresponding language version', version), p('IMAGE_SCRIPTS_URL', 'Specify a URL containing the default assemble and run scripts for the builder image', 'image:///usr/libexec/s2i'), p('ENV_VARS', 'Array containing string of Environment Variables as "KEY=VALUE"', []), ...buildParams],
  results: imageResults,
  steps: [
    { name: 's2i-generate', image: S2I, workingDir: '$(workspaces.source.path)', script: '#!/usr/bin/env bash\n/scripts/s2i-generate.sh\n' },
    { name: 's2i-build', image: BUILDAH, script: '#!/usr/bin/env bash\n/scripts/s2i-build.sh\n' },
  ],
});

const TASKS: Record<string, J> = {
  buildah: {
    description: 'Buildah task builds source into a container image and\nthen pushes it to a container registry.',
    workspaces: [source, { name: 'dockerconfig', optional: true, description: 'An optional workspace that allows providing a .docker/config.json file.' }],
    params: [p('IMAGE', 'Fully qualified container image name to be built by buildah.'), p('DOCKERFILE', 'Path to the `Dockerfile` (or `Containerfile`) relative to the `source` workspace.', './Dockerfile'), p('BUILD_ARGS', 'Dockerfile build arguments, array of key=value', ['']), ...buildParams],
    results: imageResults,
    steps: [{ name: 'build', image: BUILDAH, workingDir: '$(workspaces.source.path)', script: '#!/usr/bin/env bash\n/scripts/buildah-bud.sh\n' }],
  },
  'git-clone': {
    description: 'This Task represents Git and is able to initialize and clone a remote repository on the informed Workspace.',
    workspaces: [{ name: 'output', description: 'The Git repository directory, data will be placed on the root of the Workspace,\nor on the relative path defined by the SUBDIRECTORY parameter.' }, { name: 'ssh-directory', optional: true, description: 'A `.ssh` directory with private key, known_hosts, config, etc.' }, { name: 'basic-auth', optional: true, description: 'A Workspace containing a `.gitconfig` and `.git-credentials` files.' }],
    params: [p('CRT_FILENAME', 'Certificate Authority (CA) bundle filename on the `ssl-ca-directory` Workspace.', 'ca-bundle.crt'), p('HTTP_PROXY', 'HTTP proxy server (non-TLS requests).', ''), p('HTTPS_PROXY', 'HTTPS proxy server (TLS requests).', ''), p('NO_PROXY', 'Opt out of proxying HTTP/HTTPS requests.', ''), p('SUBDIRECTORY', 'Relative path to the `output` Workspace where the repository will be cloned.', ''), p('USER_HOME', 'Absolute path to the Git user home directory.', '/home/git'), p('DELETE_EXISTING', 'Clean out the contents of the default workspace directory before cloning.', 'true'), p('VERBOSE', 'Log the commands executed.', 'false'), p('SSL_VERIFY', 'Sets the global `http.sslVerify` value.', 'true'), p('URL', 'Git repository URL.'), p('REVISION', 'Revision to checkout, an branch, tag, sha, ref, etc...', 'main'), p('REFSPEC', 'Repository `refspec` to fetch before checking out the revision.', ''), p('SUBMODULES', 'Initialize and fetch Git submodules.', 'true'), p('DEPTH', 'Number of commits to fetch, a "shallow clone" is a single commit.', '1'), p('SPARSE_CHECKOUT_DIRECTORIES', 'List of directory patterns split by comma to perform "sparse checkout".', '')],
    results: [{ name: 'COMMIT', type: 'string', description: 'The precise commit SHA digest cloned.' }, { name: 'COMMITTER_DATE', type: 'string', description: 'The epoch timestamp of the commit cloned.' }, { name: 'URL', type: 'string', description: 'The precise repository URL.' }],
    steps: [{ name: 'prepare-and-run', image: GIT_INIT, workingDir: '$(workspaces.output.path)', script: '#!/usr/bin/env sh\n/scripts/prepare.sh\n/scripts/git-run.sh\n/scripts/report.sh\n' }],
  },
  'openshift-client': {
    description: 'This task runs commands against the cluster provided by user and if not provided then where the Task is being executed.\nOpenShift is a Kubernetes distribution from Red Hat which provides oc, the OpenShift CLI that complements kubectl for simplifying deployment and configuration applications on OpenShift.',
    workspaces: [{ name: 'manifest_dir', optional: true, description: 'The workspace which contains kubernetes manifests which we want to apply on the cluster.' }, { name: 'kubeconfig_dir', optional: true, description: 'The workspace which contains the the kubeconfig file if in case we want to run the oc command on another cluster.' }],
    params: [p('SCRIPT', 'The OpenShift CLI arguments to run', 'oc help'), p('VERSION', 'The OpenShift Version to use', 'latest')],
    steps: [{ name: 'oc', image: CLI, script: '#!/usr/bin/env bash\n/scripts/oc-client.sh\n' }],
  },
  's2i-nodejs': s2i('nodejs', 'latest'),
  's2i-python': s2i('python', 'latest'),
  's2i-php': s2i('php', 'latest'),
};

export function installPipelines(ks: KubeState, t0: number): void {
  for (const [name, spec] of Object.entries(TASKS))
    putObj(ks, { apiVersion: `${TEKTON}/v1`, kind: 'Task', metadata: newMeta(ks, t0, name, PLATFORM, { labels: { 'app.kubernetes.io/version': '0.6.0', 'operator.tekton.dev/operand-name': 'openshift-pipelines-addons', 'operator.tekton.dev/provider-type': 'redhat' } }), spec: structuredClone(spec) });
}

/** What a platform step gets: the pod's place, its volume tree, parameters and workspace paths. */
export interface StepIn {
  place: Place;
  fs: DirNode;
  params: Values;
  workspaces: Record<string, string>;
  log: Log;
  ns: string;
  sa: string;
}
export interface StepOut {
  code: number;
  results?: Record<string, string>;
}
type Native = (s: StepIn) => StepOut;

const str = (v: string | string[] | undefined) => (Array.isArray(v) ? v.join(' ') : v ?? '');
const under = (base: string, dir: string) => (!dir || dir === '.' ? base : dir.startsWith('/') ? dir : `${base}/${dir.replace(/^\.\//, '').replace(/\/$/, '')}`);

/** Push to the internal registry as the pod's service account; the stream is made on the first push. */
export function push(s: StepIn, image: string, app: AppSpec, seed: string): { digest: string } | { error: string } {
  const { ks, now } = s.place;
  if (!image.startsWith(`${REGISTRY}/`)) return { error: `Error: pushing image "${image}" to "docker://${image}": trying to reuse blob at destination: checking whether a blob exists in ${image.replace(/:[^:/]+$/, '')}: authentication required` };
  const m = /^([^/]+)\/([^:/]+)(?::([^:/]+))?$/.exec(image.slice(REGISTRY.length + 1));
  if (!m) return { error: `Error: invalid image reference "${image}"` };
  const [, ns, name, tag = 'latest'] = m;
  const id = saIdentity(s.ns, s.sa);
  const may = (verb: string, resource: string) => allowed(ks, id, { verb, resource, group: 'image.openshift.io', namespace: ns, name });
  const have = getObj(ks, 'ImageStream', ns, name);
  if (!may('update', 'imagestreams/layers') || (!have && !may('create', 'imagestreams'))) return { error: `Error: pushing image "${image}" to "docker://${image}": trying to reuse blob at destination: checking whether a blob exists in ${REGISTRY}/${ns}/${name}: authentication required` };
  const digest = `sha256:${digestOf(seed)}`;
  moveTag(have ?? newStream(ks, now, ns, name), now, tag, storeImage(ks, ns, name, digest, app), digest);
  return { digest };
}

function finishImage(s: StepIn, image: string, app: AppSpec): StepOut {
  const { log } = s;
  if (str(s.params.SKIP_PUSH) === 'true') {
    log.say(`---> Phase: Skipping pushing '${image}' to the container registry!...`);
    return { code: 0 };
  }
  log.say(`---> Phase: Pushing '${image}' to the container registry...`, 'Getting image source signatures');
  log.pause(4);
  const r = push(s, image, app, `tekton-${s.place.pod.metadata.uid}`);
  if ('error' in r) {
    log.say(r.error);
    return { code: 125 };
  }
  log.say(`Copying blob sha256:${digestOf(`blob-${r.digest}`)}`, `Copying config sha256:${digestOf(`config-${r.digest}`)}`, 'Writing manifest to image destination', "---> Phase: Inspecting digest report ('/tmp/buildah-digest.txt')...", `---> Phase: Successfuly built container image '${image}' ('${r.digest}')...`, `${image}${r.digest}`);
  return { code: 0, results: { IMAGE_URL: image, IMAGE_DIGEST: r.digest } };
}

const attempt = (fn: () => StepOut): StepOut => {
  try {
    return fn();
  } catch (e) {
    if (!(e instanceof BuildFail)) throw e;
    return { code: e.exitCode };
  }
};

export const NATIVE: Record<string, Native> = {
  '/scripts/prepare.sh': (s) => {
    const { log, place, fs } = s;
    const url = str(s.params.URL);
    const root = s.workspaces.output;
    const dir = under(root, str(s.params.SUBDIRECTORY));
    log.say('---> Phase: Preparing the filesystem before cloning the repository...');
    if (str(s.params.DELETE_EXISTING) === 'true') {
      log.say(`---> Phase: Deleting all contents of checkout-dir '${dir}'...`);
      runIn(place, fs, { spec: tool, size: 1 }, `rm -rf ${dir}/* ${dir}/.[!.]*`);
    }
    log.say(`---> Phase: Setting output workspace as safe directory ('${root}')...`);
    for (const x of ['HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY']) log.say(`---> Phase: Setting up ${x}='${str(s.params[x])}'...`);
    log.say(`---> Phase: Cloning '${url}' into '${dir}'...`);
    log.pause(3);
    const revision = str(s.params.REVISION);
    const r = checkout(place.host, url, revision || undefined);
    const line = (level: string, caller: string, msg: string) => log.say(JSON.stringify({ level, ts: (place.now + log.t) / 1000, caller, msg }));
    if ('error' in r) {
      const missing = /pathspec|empty/.test(r.error);
      line('error', 'git/git.go:53', `Error running git [fetch --recurse-submodules=yes --depth=1 origin --update-head-ok --force ${revision}]: exit status 128\n${missing ? `fatal: couldn't find remote ref ${revision}` : r.error}\n`);
      line('fatal', 'git-init/main.go:53', 'Error fetching git repository: failed to fetch ["' + revision + '"]: exit status 128');
      return { code: 1 };
    }
    writeFiles(fs, dir, r.files, place.now);
    line('info', 'git/git.go:176', `Successfully cloned ${url} @ ${r.commit.sha} (grafted, HEAD) in path ${dir}`);
    log.say(`---> Phase: Collecting cloned repository information ('${dir}')...`, `---> Phase: Reporting last commit date '${Math.floor(r.commit.time / 1000)}'...`, `---> Phase: Reporting parsed revision SHA '${r.commit.sha}'...`, `---> Phase: Reporting repository URL '${url}'...`);
    return { code: 0, results: { COMMIT: r.commit.sha, COMMITTER_DATE: String(Math.floor(r.commit.time / 1000)), URL: url } };
  },
  '/scripts/buildah-bud.sh': (s) => {
    const { log, place, fs } = s;
    const root = s.workspaces.source;
    const image = str(s.params.IMAGE);
    const context = under(root, str(s.params.CONTEXT));
    const file = str(s.params.DOCKERFILE).replace(/^\.\//, '');
    const all = readFiles(fs, root, place.now);
    const files = readFiles(fs, context, place.now);
    const dockerfile = all[file] ?? files[file];
    if (dockerfile === undefined) {
      log.say('ERROR: unable to find the Dockerfile, DOCKERFILE may have an incorrect location');
      return { code: 1 };
    }
    const full = file in all ? `${root}/./${file}` : `${context}/${file}`;
    log.say(`---> Phase: Inspecting source workspace '${root}' (PWD='${root}')...`, `---> Phase: Asserting the dockerfile/containerfile '${full}' exists...`, `---> Phase: Inspecting context '${str(s.params.CONTEXT)}'...`, '---> Phase: Building build args...', `---> Phase: Building '${image}' based on '${full}'...`);
    return attempt(() => {
      const args = (Array.isArray(s.params.BUILD_ARGS) ? s.params.BUILD_ARGS : []).filter(Boolean).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]);
      const app = dockerBuild(place, { ...files, Dockerfile: dockerfile }, log, {
        args: Object.fromEntries(args),
        fail: (step, code, l) => {
          l.say(`Error: building at STEP "${step}": while running runtime: exit status ${code}`);
          throw new BuildFail('DockerBuildFailed', 'build failed', code);
        },
      });
      log.say(`COMMIT ${image}`, `Successfully tagged ${image}`);
      return finishImage(s, image, app);
    });
  },
  '/scripts/s2i-generate.sh': (s) => {
    const root = s.workspaces.source;
    s.log.say(`---> Phase: Inspecting source workspace '${root}' (PWD='${root}')...`, `---> Phase: Inspecting context '${str(s.params.CONTEXT)}'...`, "---> Phase: Adding the environment variables to '/s2i-generate/env'...", "---> Phase: Generating the Dockerfile for S2I builder image...", 'Application dockerfile generated in /s2i-generate/Dockerfile.gen', "---> Phase: Inspecting the Dockerfile generated at '/s2i-generate/Dockerfile.gen'...");
    s.log.pause(1);
    return { code: 0 };
  },
  '/scripts/s2i-build.sh': (s) => {
    const { log, place, fs } = s;
    const kind = s.place.pod.metadata.labels?.['tekton.dev/task']?.replace('s2i-', '') ?? '';
    const ref = `${REGISTRY}/openshift/${kind}:${str(s.params.VERSION)}`;
    const image = str(s.params.IMAGE);
    log.say("---> Phase: Building the Dockerfile '/s2i-generate/Dockerfile.gen' with buildah...", `---> Phase: Building '${image}' based on '/s2i-generate/Dockerfile.gen'...`, `STEP 1/9: FROM ${ref}`, `Trying to pull ${ref}...`);
    log.pause(4);
    const item = latestImage(place.ks, 'openshift', `${kind}:${str(s.params.VERSION)}`);
    const got = item && resolveImage(place.ks, `${REGISTRY}/openshift/${kind}@${item.image}`);
    const builder = builderOf(kind);
    if (!got?.ok || !builder) {
      log.say(`Error: creating build container: initializing source docker://${ref}: reading manifest ${str(s.params.VERSION)} in ${REGISTRY}/openshift/${kind}: manifest unknown`);
      return { code: 125 };
    }
    log.say('STEP 2/9: USER root', 'STEP 3/9: COPY upload/src /tmp/src', 'STEP 4/9: RUN chown -R 1001:0 /tmp/src', 'STEP 5/9: USER 1001', 'STEP 6/9: RUN /usr/libexec/s2i/assemble');
    const env = Object.fromEntries((Array.isArray(s.params.ENV_VARS) ? s.params.ENV_VARS : []).filter(Boolean).map((a) => [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)]));
    return attempt(() => {
      const app = assemble(place, builder, got.image, readFiles(fs, under(s.workspaces.source, str(s.params.CONTEXT)), place.now), env, log);
      log.say('STEP 7/9: CMD /usr/libexec/s2i/run', `COMMIT ${image}`, `Successfully tagged ${image}`);
      return finishImage(s, image, app);
    });
  },
};
