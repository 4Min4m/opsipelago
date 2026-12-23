/** `oc rsh`, `oc debug` (a copy of a pod with a shell, or a pod on a node) and `chroot` (for `/host`). */
import { authorize, findOne, KubectlError, namespaceOf, parseFlags, resolveResource, type KCtx } from '../../kube/cli/common';
import { cmdLine, nodeProcesses, rand5 } from '../../kube/cli/debug';
import { containerShell, kubectlExec } from '../../kube/cli/pods';
import { templateOf } from '../../kube/cli/workloads';
import { getObj, infoOf, listObjs, putObj, removeObj } from '../../kube/cluster';
import { advance } from '../../kube/controllers';
import { admit, AdmissionError } from '../../kube/manifest';
import { nodeRoot } from '../../kube/nodefs';
import type { J, KObj } from '../../kube/types';
import type { CommandDef } from '../../shell/types';
import type { SimState } from '../../state';
import type { DirNode } from '../../vfs/types';
import { createProject } from '../projects';
import { release } from '../images';

const SH = '/bin/sh';

export function rsh(k: KCtx, argv: string[]): number {
  // Everything after the pod is the command: flags there belong to it.
  const own: string[] = [];
  let i = 0;
  for (; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('-')) break;
    own.push(a);
    if (/^(-c|--container|-n|--namespace|--shell|--timeout|--kubeconfig)$/.test(a)) own.push(argv[++i] ?? '');
  }
  const f = parseFlags('rsh', own, { bool: ['t', 'tty', 'T', 'no-tty'], value: ['c', 'container', 'shell', 'timeout'], alias: { t: 'tty', c: 'container', T: 'no-tty' } });
  const ref = argv[i];
  if (!ref) throw new KubectlError("error: expected 'rsh [-c CONTAINER] [flags] (POD | TYPE/NAME) COMMAND [args...]'.\nPOD or TYPE/NAME is a required argument for the rsh command\nSee 'oc rsh -h' for help and examples");
  if (f.flags.tty && f.flags['no-tty']) throw new KubectlError("error: you may not specify -t and -T together\nSee 'oc rsh -h' for help and examples");
  let cmd = argv.slice(i + 1);
  // The session's global flags (`oc -n web rsh …`) are moved to the end: take them back out of the command.
  const lead: string[] = [];
  for (let j = cmd.length - 2; j >= 0 && /^(-n|--namespace|--kubeconfig)$/.test(cmd[j]) && k.ctx.args[0] !== 'rsh'; j -= 2) {
    lead.push(...cmd.slice(j));
    cmd = cmd.slice(0, j);
  }
  if (cmd[0] === '--') cmd = cmd.slice(1);
  const pass = [ref, ...lead, ...(f.flags.container ? ['-c', f.flags.container as string] : []), ...(f.flags.namespace ? ['-n', f.flags.namespace as string] : [])];
  return kubectlExec(k, cmd.length ? [...pass, '-i', '--', ...cmd] : [...pass, '-it', '--', (f.flags.shell as string | undefined) ?? SH]);
}

export function debug(k: KCtx, argv: string[]): number {
  const f = parseFlags('debug', argv, {
    bool: ['as-root', 'one-container', 'keep-annotations', 'keep-labels', 'keep-liveness', 'keep-readiness', 'keep-startup', 'keep-init-containers', 't', 'tty', 'T', 'no-tty', 'I', 'no-stdin', 'q', 'quiet', 'preserve-pod'],
    value: ['image', 'image-stream', 'c', 'container', 'as-user', 'node-name', 'to-namespace', 'f', 'filename', 'dry-run', 'o', 'output'],
    alias: { c: 'container', t: 'tty', T: 'no-tty', I: 'no-stdin', q: 'quiet', f: 'filename', o: 'output' },
  });
  if (f.flags.filename || f.flags.output || f.flags['image-stream'] || f.flags['dry-run']) throw new KubectlError("opsipelago: 'oc debug -f/-o/--image-stream/--dry-run' is not simulated; name a pod, a workload or a node");
  const words = f.args[0]?.includes('/') ? f.args[0].split('/') : f.args.length > 1 ? f.args : ['pod', f.args[0]];
  if (!words[1]) throw new KubectlError("error: at least one resource must be specified to use debug\nSee 'oc debug -h' for help and examples");
  const say = (t: string) => {
    if (!f.flags.quiet) k.note(t);
  };
  const res = resolveResource(words[0]);
  const command = f.rest?.length ? f.rest : f.args.slice(f.args[0].includes('/') ? 1 : 2);
  let ns = (f.flags['to-namespace'] as string | undefined) ?? namespaceOf(k, f);
  let temp: string | undefined;
  let pod: J;
  let node: string | undefined;
  if (res.kind === 'Node') {
    node = words[1];
    authorize(k, 'get', res, undefined, node);
    findOne(k, res, ns, node);
    authorize(k, 'create', infoOf('Namespace'), undefined);
    if (!f.flags['to-namespace']) {
      temp = `openshift-debug-${rand5(k, node)}`;
      createProject(k.ks, k.now, temp, { nodeSelector: '', privileged: true });
      ns = temp;
      say(`Temporary namespace ${temp} is created for debugging node...\n`);
    }
    pod = {
      metadata: { name: `${node.replace(/\./g, '')}-debug-${rand5(k, `${node}p`)}`, namespace: ns },
      spec: { nodeName: node, hostNetwork: true, hostPID: true, hostIPC: true, restartPolicy: 'Never', tolerations: [{ operator: 'Exists' }], volumes: [{ name: 'host', hostPath: { path: '/', type: 'Directory' } }], containers: [{ name: 'container-00', image: (f.flags.image as string | undefined) ?? release('tools'), command: [SH], stdin: true, tty: true, resources: {}, securityContext: { privileged: true, runAsUser: 0 }, volumeMounts: [{ mountPath: '/host', name: 'host' }] }] },
    };
  } else {
    authorize(k, 'get', res, namespaceOf(k, f), words[1]);
    const o = findOne(k, res, namespaceOf(k, f), words[1]);
    const spec: J = JSON.parse(JSON.stringify(templateOf(o).spec));
    const cs = spec.containers as J[];
    const want = f.flags.container as string | undefined;
    const c = want ? cs.find((x) => x.name === want) : cs[0];
    if (!c) throw new KubectlError(`error: the container "${want}" is not a valid container name; must be one of [${cs.map((x) => x.name).join(' ')}]`);
    if (!want && cs.length > 1) say(`Defaulting container name to ${c.name}.\nUse 'oc describe ${res.singular}/${words[1]} -n ${ns}' to see all of the containers in this pod.\n\n`);
    if (!f.flags['keep-init-containers']) delete spec.initContainers;
    for (const [flag, probe] of [['keep-liveness', 'livenessProbe'], ['keep-readiness', 'readinessProbe'], ['keep-startup', 'startupProbe']] as const) if (!f.flags[flag]) for (const x of cs) delete x[probe];
    if (o.kind === 'Pod') {
      // What an SCC filled in is not carried over: the copy is admitted again.
      delete spec.securityContext;
      for (const x of cs) delete x.securityContext;
    }
    delete spec.nodeName;
    delete spec.hostname;
    delete spec.ephemeralContainers;
    if (f.flags['node-name']) spec.nodeName = f.flags['node-name'];
    if (f.flags['one-container']) spec.containers = [c];
    c.command = [SH];
    delete c.args;
    c.stdin = true;
    c.tty = true;
    if (f.flags.image) c.image = f.flags.image;
    if (f.flags['as-root']) c.securityContext = { ...(c.securityContext ?? {}), runAsUser: 0, runAsNonRoot: undefined };
    if (f.flags['as-user']) c.securityContext = { ...(c.securityContext ?? {}), runAsUser: Number(f.flags['as-user']) };
    c.securityContext = JSON.parse(JSON.stringify(c.securityContext ?? {}));
    if (!Object.keys(c.securityContext).length) delete c.securityContext;
    spec.restartPolicy = 'Never';
    pod = { metadata: { name: `${o.metadata.name}-debug-${rand5(k, o.metadata.uid)}`, namespace: ns, annotations: { 'debug.openshift.io/source-container': c.name, 'debug.openshift.io/source-resource': `${res.plural}/${o.metadata.name}` }, ...(f.flags['keep-labels'] ? { labels: (o.kind === 'Pod' ? o.metadata.labels : templateOf(o).metadata?.labels) ?? {} } : {}) }, spec };
    pod.debugged = c.name;
  }
  const cname: string = pod.debugged ?? 'container-00';
  delete pod.debugged;
  authorize(k, 'create', infoOf('Pod'), ns);
  const name: string = pod.metadata.name;
  const cleanup = (text = true) => {
    const p = getObj(k.ks, 'Pod', ns, name);
    if (p) removeObj(k.ks, p);
    if (p && text) say('\nRemoving debug pod ...\n');
    const t = temp && getObj(k.ks, 'Namespace', undefined, temp);
    if (t) {
      removeObj(k.ks, t);
      const project = getObj(k.ks, 'Project', undefined, temp!);
      if (project) removeObj(k.ks, project);
      for (const kind of ['ServiceAccount', 'ConfigMap', 'Secret', 'RoleBinding']) for (const o of listObjs(k.ks, kind, temp)) removeObj(k.ks, o);
      if (text) say(`Temporary namespace ${temp} was removed.\n`);
    }
  };
  try {
    const r = admit(k.ks, { apiVersion: 'v1', kind: 'Pod', ...pod }, k.now, { source: 'STDIN', mode: 'create', namespace: ns });
    for (const w of r.warnings ?? []) say(`Warning: ${w}\n`);
    putObj(k.ks, r.obj);
  } catch (e) {
    cleanup(false);
    if (e instanceof AdmissionError) throw new KubectlError(e.message.replace(/error when creating "STDIN": /, ''));
    throw e;
  }
  const inPod = command.length > 0;
  say(inPod ? `Starting pod/${name}, command was: ${command.join(' ')}\n` : `Starting pod/${name} ...\n`);
  if (node) say('To use host binaries, run `chroot /host`. Instead, if you need to access host namespaces, run `nsenter -a -t 1`.\n');
  let live = getObj(k.ks, 'Pod', ns, name)!;
  const st = () => (live.status?.containerStatuses ?? []).find((s: J) => s.name === cname)?.state;
  for (let i = 0; i < 30 && !st()?.running; i++) {
    advance(k.ctx.state, 1000);
    const p = getObj(k.ks, 'Pod', ns, name);
    if (!p) break;
    live = p;
    if (st()?.terminated || /Err|BackOff|Error/.test(st()?.waiting?.reason ?? '')) break;
  }
  if (!st()?.running) {
    const why = st()?.waiting;
    cleanup();
    k.err(`error: unable to start the debug pod${why?.reason ? `: container "${cname}" is waiting: ${why.reason}` : ''}\n`);
    return 1;
  }
  const { state } = containerShell(k, live, cname);
  if (node) {
    state.fs.children.host = nodeRoot(k.ctx.state, k.ks, node, k.ctx.state.clock);
    state.hostname = node;
    state.processes = nodeProcesses(k, node, live as KObj);
  }
  const shell = command.length === 1 && [SH, 'sh', 'bash', '/bin/bash'].includes(command[0]);
  if (inPod && !shell) {
    const r = k.ctx.shell.spawn(state).run(cmdLine(command), '');
    for (const c of r.output) (c.stream === 'stdout' ? k.out : k.err)(c.text);
    cleanup();
    return r.exitCode;
  }
  say(`Pod IP: ${live.status?.podIP}\nIf you don't see a command prompt, try pressing enter.\n`);
  k.ctx.shell.attach(state, () => cleanup(false));
  return 0;
}

/** `chroot /host`: a shell (or one command) with that directory as `/`. */
export const chroot: CommandDef = {
  name: 'chroot',
  summary: 'run a command with another root directory',
  run(ctx) {
    const [dir, ...cmd] = ctx.args;
    if (!dir) {
      ctx.err("chroot: missing operand\nTry 'chroot --help' for more information.\n");
      return 125;
    }
    if (dir.startsWith('-')) {
      ctx.err(`opsipelago: chroot options (${dir}) are not simulated; use chroot DIR [COMMAND]\n`);
      return 125;
    }
    const path = ctx.resolve(dir);
    if (!ctx.vfs.exists(path) || !ctx.vfs.isDir(path)) {
      ctx.err(`chroot: cannot change root directory to '${dir}': ${ctx.vfs.exists(path) ? 'Not a directory' : 'No such file or directory'}\n`);
      return 125;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`chroot: cannot change root directory to '${dir}': Operation not permitted\n`);
      return 125;
    }
    const root = path.split('/').filter(Boolean).reduce<DirNode>((d, n) => d.children[n] as DirNode, ctx.state.fs);
    if (!root.children.bin && !root.children.usr) {
      ctx.err(`chroot: failed to run command '${cmd[0] ?? '/bin/bash'}': No such file or directory\n`);
      return 127;
    }
    const state: SimState = { ...ctx.state, fs: root, cwd: '/', vars: { ...ctx.state.vars, PWD: '/' }, commandLog: [] };
    if (cmd.length && !/^(\/(usr\/)?bin\/)?(ba)?sh$/.test(cmd[0])) {
      const r = ctx.shell.spawn(state).run(cmdLine(cmd), ctx.stdin);
      for (const c of r.output) (c.stream === 'stdout' ? ctx.out : ctx.err)(c.text);
      return r.exitCode;
    }
    if (cmd.length > 2 && cmd[1] === '-c') {
      const r = ctx.shell.spawn(state).run(cmd.slice(2).join(' '), ctx.stdin);
      for (const c of r.output) (c.stream === 'stdout' ? ctx.out : ctx.err)(c.text);
      return r.exitCode;
    }
    ctx.shell.attach(state, () => {});
    return 0;
  },
};
