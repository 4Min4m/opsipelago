/**
 * `kubectl debug`: an ephemeral container in a running pod (optionally sharing a target container's processes),
 * a copy of a pod with changes (`--copy-to`), or a pod on a node with the node's filesystem at /host.
 */
import { emit, getObj, infoOf, listObjs, putObj, removeObj } from '../cluster';
import { advance } from '../controllers';
import { imageFs, processLine, ResolvedImage, resolveImage } from '../images';
import { admit, AdmissionError } from '../manifest';
import { nodeRoot } from '../nodefs';
import { podState } from '../podshell';
import type { J, KObj } from '../types';
import type { Process, SimState } from '../../state';
import { authorize, findOne, KCtx, KubectlError, namespaceOf, parseFlags, resolveResource } from './common';
import { containerShell } from './pods';

const SHELLS = ['sh', '/bin/sh', 'bash', '/bin/bash', 'ash', '/bin/ash'];
const ALPHA = 'bcdfghjklmnpqrstvwxz2456789';
const PROFILES = ['legacy', 'general', 'baseline', 'restricted', 'netadmin', 'sysadmin'];

/** Five random-looking characters, as `utilrand.String(5)` makes them (deterministic here). */
export function rand5(k: KCtx, seed: string): string {
  let h = 2166136261;
  for (const ch of `${seed}:${k.ks.seq++}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  let out = '';
  for (let i = 0; i < 5; i++) {
    out += ALPHA[h % ALPHA.length];
    h = Math.imul(h ^ (h >>> 13), 2246822519) >>> 0;
  }
  return out;
}

const off = (v: string | true | undefined) => v === 'false';
const on = (v: string | true | undefined, dflt = false) => (v === undefined ? dflt : v !== 'false');

function profileSecurity(profile: string): J | undefined {
  switch (profile) {
    case 'netadmin':
      return { capabilities: { add: ['NET_ADMIN', 'NET_RAW'] } };
    case 'sysadmin':
      return { privileged: true };
    case 'restricted':
      return { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] }, runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } };
    case 'baseline':
    case 'general':
    case 'legacy':
    default:
      return undefined;
  }
}

export function kubectlDebug(k: KCtx, argv: string[]): number {
  const f = parseFlags('debug', argv, {
    bool: ['i', 'stdin', 't', 'tty', 'q', 'quiet', 'attach', 'share-processes', 'same-node', 'replace', 'keep-labels', 'keep-annotations', 'keep-liveness', 'keep-readiness', 'keep-startup', 'keep-init-containers', 'arguments-only'],
    value: ['image', 'c', 'container', 'target', 'copy-to', 'set-image', 'profile', 'image-pull-policy', 'env', 'custom', 'f', 'filename'],
    alias: { i: 'stdin', t: 'tty', c: 'container', q: 'quiet', f: 'filename' },
  });
  if (f.flags.filename || f.flags.custom) throw new KubectlError(`opsipelago: 'kubectl debug ${f.flags.filename ? '-f' : '--custom'}' is not simulated; name the pod or node`);
  const ref = f.args[0];
  if (!ref) throw new KubectlError("error: NAME is required for debug\nSee 'kubectl debug -h' for help and examples");
  const profile = (f.flags.profile as string | undefined) ?? 'legacy';
  if (!PROFILES.includes(profile)) throw new KubectlError(`error: unknown profile: ${profile}`);
  if (f.flags.tty && !f.flags.stdin) throw new KubectlError('error: -i/--stdin is required for containers with -t/--tty=true');
  const image = f.flags.image as string | undefined;
  const ns = namespaceOf(k, f);
  const [type, name] = ref.includes('/') ? ref.split('/') : ['pod', ref];
  const res = resolveResource(type);
  if (res.kind === 'Node') return debugNode(k, f.flags, name, image, ns, profile, f.rest);
  if (res.kind !== 'Pod') {
    findOne(k, res, ns, name);
    throw new KubectlError(`error: "${res.apiVersion.includes('/') ? res.apiVersion : `/${res.apiVersion}`}, Kind=${res.kind}" not supported by debug`);
  }
  const pod = findOne(k, res, ns, name);
  if (f.flags['copy-to']) return debugCopy(k, f.flags, pod, image, profile, f.rest);
  if (!image) throw new KubectlError('error: --image is required for ephemeral containers');
  return debugEphemeral(k, f.flags, pod, image, profile, f.rest);
}

// ------------------------------------------------------------------ ephemeral containers

function debugEphemeral(k: KCtx, flags: Record<string, string | true>, pod: KObj, image: string, profile: string, rest: string[] | null): number {
  const ns = pod.metadata.namespace!;
  authorize(k, 'patch', infoOf('Pod'), ns, pod.metadata.name, 'ephemeralcontainers');
  const all = [...(pod.spec.containers ?? []), ...(pod.spec.initContainers ?? []), ...(pod.spec.ephemeralContainers ?? [])].map((c: J) => c.name);
  const target = flags.target as string | undefined;
  if (target && !(pod.spec.containers ?? []).some((c: J) => c.name === target)) {
    throw new KubectlError(`The Pod "${pod.metadata.name}" is invalid: spec.ephemeralContainers[${(pod.spec.ephemeralContainers ?? []).length}].targetContainerName: Not found: "${target}"`);
  }
  let cname = flags.container as string | undefined;
  if (cname && all.includes(cname)) throw new KubectlError(`The Pod "${pod.metadata.name}" is invalid: spec.ephemeralContainers[${(pod.spec.ephemeralContainers ?? []).length}].name: Duplicate value: "${cname}"`);
  if (!cname) {
    do cname = `debugger-${rand5(k, pod.metadata.uid)}`;
    while (all.includes(cname));
    k.note(`Defaulting debug container name to ${cname}.\n`);
  }
  if (target) k.note(`Targeting container "${target}". If you don't see processes from this container it may be because the container runtime doesn't support this feature.\n`);
  const sec = profileSecurity(profile);
  const ec: J = {
    image,
    imagePullPolicy: (flags['image-pull-policy'] as string) ?? 'IfNotPresent',
    name: cname,
    resources: {},
    ...(sec ? { securityContext: sec } : {}),
    ...(flags.stdin ? { stdin: true } : {}),
    ...(rest?.length ? (flags['arguments-only'] ? { args: rest } : { command: rest }) : {}),
    ...(target ? { targetContainerName: target } : {}),
    terminationMessagePath: '/dev/termination-log',
    terminationMessagePolicy: 'File',
    ...(flags.tty ? { tty: true } : {}),
  };
  (pod.spec.ephemeralContainers ??= []).push(ec);
  pod.metadata.resourceVersion = String(Number(pod.metadata.resourceVersion ?? 0) + 1);
  // The kubelet pulls the image and starts it (or fails to).
  advance(k.ctx.state, 2000);
  const now = k.ctx.state.clock;
  const live = getObj(k.ks, 'Pod', ns, pod.metadata.name) ?? pod;
  const pulled = resolveImage(k.ks, image);
  const rt = (k.ks.runtime[live.metadata.uid] ??= { containers: {} });
  if (!pulled.ok) {
    emit(k.ks, now, live, 'Warning', 'Failed', `Failed to pull image "${image}": ${pulled.message}`, 'kubelet');
    if (flags.stdin) {
      k.err(`error: timed out waiting for the condition\n`);
      return 1;
    }
    return 0;
  }
  emit(k.ks, now, live, 'Normal', 'Pulled', `Container image "${image}" already present on machine`, 'kubelet');
  emit(k.ks, now, live, 'Normal', 'Created', `Created container ${cname}`, 'kubelet');
  emit(k.ks, now, live, 'Normal', 'Started', `Started container ${cname}`, 'kubelet');
  const eph = ((rt.ephemeral ??= {})[cname] = { state: 'running' as 'running' | 'terminated', startedAt: now, logs: [] as { time: number; text: string }[] });
  const state = ephemeralState(k, live, cname, pulled.image, target);
  const finish = (code: number) => {
    const e = k.ks.runtime[live.metadata.uid]?.ephemeral?.[cname!];
    if (!e) return;
    e.state = 'terminated';
    e.exitCode = code;
    e.finishedAt = k.ctx.state.clock;
  };
  const cmd = rest?.length ? rest : pulled.image.catalog ? defaultCmd(pulled.image) : [];
  const shell = !cmd.length || (cmd.length === 1 && SHELLS.includes(cmd[0]));
  if (shell) {
    if (!flags.stdin) {
      // A shell with no stdin reads EOF and exits at once.
      finish(0);
      return 0;
    }
    if (!flags.tty) {
      k.err('error: the shell needs a terminal; use -it\n');
      return 1;
    }
    k.note("If you don't see a command prompt, try pressing enter.\n");
    k.ctx.shell.attach(state, (code) => finish(code));
    return 0;
  }
  // A command: it runs to the end; its output is the container's log.
  const r = k.ctx.shell.spawn(state).run(cmdLine(cmd), '');
  for (const chunk of r.output) {
    for (const line of chunk.text.split('\n').filter((l, i, a) => l !== '' || i < a.length - 1)) eph.logs.push({ time: k.ctx.state.clock, text: line });
    if (flags.stdin) (chunk.stream === 'stdout' ? k.out : k.err)(chunk.text);
  }
  finish(r.exitCode);
  return 0;
}

export const cmdLine = (cmd: string[]) => (SHELLS.includes(cmd[0]) && cmd[1] === '-c' ? cmd.slice(2).join(' ') : cmd.map((a) => (/^[\w@%+=:,./-]+$/.test(a) ? a : `'${a.replace(/'/g, `'\\''`)}'`)).join(' '));

function defaultCmd(image: { spec: { entrypoint?: string[]; cmd?: string[] } }): string[] {
  return [...(image.spec.entrypoint ?? []), ...(image.spec.cmd ?? [])];
}

/** The debug container's shell: its own image, plus the target's processes and its root at /proc/1/root. */
function ephemeralState(k: KCtx, pod: KObj, cname: string, image: ResolvedImage, target?: string): SimState {
  const fs = imageFs(image, k.ctx.state.clock);
  const state = podState(k.ctx.state, pod, cname, fs, envOf(image), image);
  if (!target) {
    state.processes = [];
    return state;
  }
  const c = (pod.spec.containers ?? []).find((x: J) => x.name === target);
  const timg = resolveImage(k.ks, c?.image ?? '');
  const app = timg.ok ? processLine(timg.image, c) : '/app/server';
  state.processes = [proc(1, 'root', app)];
  const targetFs = k.ks.runtime[pod.metadata.uid]?.fs;
  if (targetFs) fs.children.proc = { type: 'dir', mode: 0o555, owner: 'root', group: 'root', mtime: k.ctx.state.clock, children: { '1': { type: 'dir', mode: 0o555, owner: 'root', group: 'root', mtime: k.ctx.state.clock, children: { root: targetFs } } } };
  return state;
}

function envOf(image: { spec: { env?: Record<string, string> } }): Record<string, string> {
  return { ...(image.spec.env ?? {}) };
}

function proc(pid: number, user: string, command: string): Process {
  return { pid, ppid: 0, user, command, tty: '?', stat: 'Ssl', cpu: 0.2, mem: 0.4, vsz: 712_340, rss: 18_220, start: '09:00', time: '0:01' };
}

// ------------------------------------------------------------------ --copy-to

function setImages(spec: J, raw: string): void {
  for (const pair of raw.split(',')) {
    const [cname, img] = pair.split('=');
    if (!img) throw new KubectlError(`error: --set-image takes CONTAINER=IMAGE pairs, got "${pair}"`);
    for (const c of [...(spec.containers ?? []), ...(spec.initContainers ?? [])]) if (cname === '*' || c.name === cname) c.image = img;
  }
}

function debugCopy(k: KCtx, flags: Record<string, string | true>, pod: KObj, image: string | undefined, profile: string, rest: string[] | null): number {
  const ns = pod.metadata.namespace!;
  const copyTo = flags['copy-to'] as string;
  const setImage = flags['set-image'] as string | undefined;
  const cname = flags.container as string | undefined;
  const existing = cname ? (pod.spec.containers ?? []).find((c: J) => c.name === cname) : undefined;
  if (!image && !setImage && !(existing && rest?.length)) throw new KubectlError('error: you must specify --image, --set-image or --container with a command when using --copy-to');
  authorize(k, 'create', infoOf('Pod'), ns);
  if (getObj(k.ks, 'Pod', ns, copyTo) && !flags.replace) throw new KubectlError(`Error from server (AlreadyExists): pods "${copyTo}" already exists`);
  const spec: J = JSON.parse(JSON.stringify(pod.spec));
  delete spec.ephemeralContainers;
  if (!on(flags['same-node'])) delete spec.nodeName;
  if (off(flags['keep-init-containers'])) delete spec.initContainers;
  for (const c of spec.containers ?? []) {
    if (!on(flags['keep-liveness'])) delete c.livenessProbe;
    if (!on(flags['keep-readiness'])) delete c.readinessProbe;
    if (!on(flags['keep-startup'])) delete c.startupProbe;
  }
  if (setImage) setImages(spec, setImage);
  if (on(flags['share-processes'], true)) spec.shareProcessNamespace = true;
  let attachTo: string | undefined;
  if (existing) {
    const c = spec.containers.find((x: J) => x.name === cname);
    if (image) c.image = image;
    if (rest?.length) {
      if (flags['arguments-only']) c.args = rest;
      else {
        c.command = rest;
        delete c.args;
      }
    }
    if (flags.stdin) c.stdin = true;
    if (flags.tty) c.tty = true;
    attachTo = c.name;
  } else if (image) {
    let name = cname;
    if (!name) {
      name = `debugger-${rand5(k, copyTo)}`;
      k.note(`Defaulting debug container name to ${name}.\n`);
    }
    const sec = profileSecurity(profile);
    spec.containers.push({
      image,
      imagePullPolicy: (flags['image-pull-policy'] as string) ?? 'IfNotPresent',
      name,
      resources: {},
      ...(sec ? { securityContext: sec } : {}),
      ...(flags.stdin ? { stdin: true } : {}),
      ...(rest?.length ? { command: rest } : {}),
      terminationMessagePath: '/dev/termination-log',
      terminationMessagePolicy: 'File',
      ...(flags.tty ? { tty: true } : {}),
    });
    attachTo = name;
  }
  const metadata: J = { name: copyTo, namespace: ns };
  if (on(flags['keep-labels']) && pod.metadata.labels) metadata.labels = { ...pod.metadata.labels };
  if (on(flags['keep-annotations']) && pod.metadata.annotations) metadata.annotations = { ...pod.metadata.annotations };
  if (flags.replace) {
    removeObj(k.ks, pod);
    const old = getObj(k.ks, 'Pod', ns, copyTo);
    if (old) removeObj(k.ks, old);
  }
  try {
    const r = admit(k.ks, { apiVersion: 'v1', kind: 'Pod', metadata, spec }, k.now, { source: 'STDIN', mode: 'create', namespace: ns });
    for (const w of r.warnings ?? []) k.note(`Warning: ${w}\n`);
    putObj(k.ks, r.obj);
  } catch (e) {
    if (e instanceof AdmissionError) throw new KubectlError(e.message.replace(/error when creating "STDIN": /, ''));
    throw e;
  }
  if (!flags.stdin || !attachTo) return 0;
  return waitAndAttach(k, ns, copyTo, attachTo, !!flags.tty);
}

/** Wait for the container to run (as `kubectl debug` does before attaching), then give its shell. */
export function waitAndAttach(k: KCtx, ns: string, podName: string, cname: string, tty: boolean, extra?: (s: SimState, pod: KObj) => void): number {
  let pod = getObj(k.ks, 'Pod', ns, podName)!;
  const st = () => (pod.status?.containerStatuses ?? []).find((s: J) => s.name === cname)?.state;
  for (let i = 0; i < 30; i++) {
    advance(k.ctx.state, 1000);
    pod = getObj(k.ks, 'Pod', ns, podName)!;
    const s = st();
    if (s?.running || s?.terminated || /Err|BackOff|Error/.test(s?.waiting?.reason ?? '')) break;
  }
  if (!st()?.running) {
    k.err(`error: timed out waiting for the condition\n`);
    return 1;
  }
  if (!tty) {
    k.err('error: the shell needs a terminal; use -it\n');
    return 1;
  }
  const { state } = containerShell(k, pod, cname);
  extra?.(state, pod);
  k.note("If you don't see a command prompt, try pressing enter.\n");
  k.ctx.shell.attach(state, () => {});
  return 0;
}

// ------------------------------------------------------------------ node/NAME

function debugNode(k: KCtx, flags: Record<string, string | true>, node: string, image: string | undefined, ns: string, profile: string, rest: string[] | null): number {
  authorize(k, 'get', infoOf('Node'), undefined, node);
  if (!getObj(k.ks, 'Node', undefined, node)) throw new KubectlError(`Error from server (NotFound): nodes "${node}" not found`);
  if (!image) throw new KubectlError('error: --image is required for node debugging');
  authorize(k, 'create', infoOf('Pod'), ns);
  const podName = `node-debugger-${node}-${rand5(k, node)}`;
  k.note(`Creating debugging pod ${podName} with container debugger on node ${node}.\n`);
  const sec = profileSecurity(profile);
  const container: J = {
    image,
    imagePullPolicy: (flags['image-pull-policy'] as string) ?? 'IfNotPresent',
    name: 'debugger',
    resources: {},
    ...(sec ? { securityContext: sec } : {}),
    ...(flags.stdin ? { stdin: true } : {}),
    ...(rest?.length ? { command: rest } : {}),
    terminationMessagePath: '/dev/termination-log',
    terminationMessagePolicy: 'File',
    ...(flags.tty ? { tty: true } : {}),
    volumeMounts: [{ mountPath: '/host', name: 'host-root' }],
  };
  const doc: J = {
    apiVersion: 'v1',
    kind: 'Pod',
    metadata: { name: podName, namespace: ns },
    spec: {
      containers: [container],
      hostIPC: true,
      hostNetwork: true,
      hostPID: true,
      nodeName: node,
      restartPolicy: 'Never',
      tolerations: [{ operator: 'Exists' }],
      volumes: [{ hostPath: { path: '/', type: '' }, name: 'host-root' }],
    },
  };
  try {
    const r = admit(k.ks, doc, k.now, { source: 'STDIN', mode: 'create', namespace: ns });
    for (const w of r.warnings ?? []) k.note(`Warning: ${w}\n`);
    putObj(k.ks, r.obj);
  } catch (e) {
    if (e instanceof AdmissionError) throw new KubectlError(e.message.replace(/error when creating "STDIN": /, ''));
    throw e;
  }
  if (!flags.stdin) return 0;
  return waitAndAttach(k, ns, podName, 'debugger', !!flags.tty, (state, pod) => {
    // hostPath / at /host: the node's own files (written through), and the node's processes (hostPID).
    state.fs.children.host = nodeRoot(k.ctx.state, k.ks, node, k.ctx.state.clock);
    state.hostname = node;
    state.processes = nodeProcesses(k, node, pod);
  });
}

export function nodeProcesses(k: KCtx, node: string, self: KObj): Process[] {
  const list: Process[] = k.ks.openshift
    ? [proc(1, 'root', '/usr/lib/systemd/systemd --switched-root --system --deserialize=28'), proc(95, 'root', '/usr/bin/crio'), proc(212, 'root', '/usr/bin/kubelet --config=/etc/kubernetes/kubelet.conf --kubeconfig=/var/lib/kubelet/kubeconfig --container-runtime-endpoint=/var/run/crio/crio.sock')]
    : [proc(1, 'root', '/sbin/init'), proc(95, 'root', '/usr/local/bin/containerd'), proc(212, 'root', '/usr/bin/kubelet --bootstrap-kubeconfig=/etc/kubernetes/bootstrap-kubelet.conf --kubeconfig=/etc/kubernetes/kubelet.conf --config=/var/lib/kubelet/config.yaml --container-runtime-endpoint=unix:///run/containerd/containerd.sock')];
  let pid = 400;
  for (const pod of listObjs(k.ks, 'Pod')) {
    if (pod.spec?.nodeName !== node || pod === self) continue;
    for (const c of pod.spec.containers ?? []) {
      if (k.ks.runtime[pod.metadata.uid]?.containers[c.name]?.state !== 'running') continue;
      const img = resolveImage(k.ks, c.image);
      list.push(proc(pid, 'root', img.ok ? processLine(img.image, c) : c.name));
      pid += 37;
    }
  }
  return list;
}
