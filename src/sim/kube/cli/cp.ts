/** `kubectl cp`: copy files and directories between the workstation and a container (through `tar` in the container). */
import type { DirNode, FsNode } from '../../vfs/types';
import { Vfs } from '../../vfs/vfs';
import { normalize } from '../../vfs/path';
import { infoOf } from '../cluster';
import { imageShell, resolveImage } from '../images';
import type { J } from '../types';
import { authorize, findOne, KCtx, KubectlError, parseFlags } from './common';
import { execNotFound, pickContainer } from './pods';

interface Spec {
  ns?: string;
  pod?: string;
  path: string;
}

function parseSpec(arg: string): Spec {
  const i = arg.indexOf(':');
  // "pod:/path" or "ns/pod:/path"; a local path never has ':' here (no Windows drive letters in the lab).
  if (i > 0) {
    const left = arg.slice(0, i);
    const path = arg.slice(i + 1);
    const [ns, pod] = left.includes('/') ? left.split('/') : [undefined, left];
    return { ns, pod, path };
  }
  return { path: arg };
}

function clone(node: FsNode, owner: string, group: string, now: number): FsNode {
  if (node.type === 'dir') {
    const out: DirNode = { type: 'dir', mode: node.mode, owner, group, mtime: now, children: {} };
    for (const [k, v] of Object.entries(node.children)) out.children[k] = clone(v, owner, group, now);
    return out;
  }
  return { ...node, owner, group, mtime: now } as FsNode;
}

const basename = (p: string) => normalize(p).split('/').filter(Boolean).pop() ?? '';

/** Put a copy of `node` at `dest`: into an existing directory (a file keeps its name), else as `dest` itself. */
function place(v: Vfs, node: FsNode, dest: string, srcPath: string, owner: string, group: string, now: number): void {
  const copy = clone(node, owner, group, now);
  if (v.exists(dest) && v.isDir(dest)) {
    if (copy.type === 'dir') {
      // A directory's contents are merged into the existing one (kubectl untars without the top directory).
      for (const [k, child] of Object.entries(copy.children)) v.insert(`${dest.replace(/\/$/, '')}/${k}`, child);
    } else v.insert(`${dest.replace(/\/$/, '')}/${basename(srcPath)}`, copy);
    return;
  }
  const parent = dest.replace(/\/[^/]+\/?$/, '') || '/';
  if (!v.exists(parent)) throw new KubectlError(`error: open ${dest}: no such file or directory`);
  v.insert(dest, copy);
}

export function kubectlCp(k: KCtx, argv: string[]): number {
  const f = parseFlags('cp', argv, { bool: ['no-preserve'], value: ['c', 'container', 'retries'], alias: { c: 'container' } });
  if (f.args.length !== 2) throw new KubectlError("error: source and destination are required\nSee 'kubectl cp -h' for help and examples");
  const src = parseSpec(f.args[0]);
  const dst = parseSpec(f.args[1]);
  if ((src.pod && dst.pod) || (!src.pod && !dst.pod)) throw new KubectlError("error: one of src or dest must be a local file specification\nSee 'kubectl cp -h' for help and examples");
  const remote = (src.pod ? src : dst) as Required<Spec>;
  const ns = remote.ns ?? (f.flags.namespace as string | undefined) ?? k.ks.namespace;
  if (!remote.path) throw new KubectlError('error: filepath can not be empty');
  const pod = findOne(k, infoOf('Pod'), ns, remote.pod);
  authorize(k, 'create', infoOf('Pod'), ns, pod.metadata.name, 'exec');
  const cname = pickContainer(k, pod, f, 'cp');
  const c = (pod.spec.containers ?? []).find((x: J) => x.name === cname);
  const rt = k.ks.runtime[pod.metadata.uid];
  if (rt?.containers[cname]?.state !== 'running' || !rt.fs) throw new KubectlError(`error: Internal error occurred: unable to upgrade connection: container not found ("${cname}")`);
  const img = resolveImage(k.ks, c.image);
  if (!img.ok || !imageShell(img.image).shells.length) throw execNotFound('tar');
  const inPod = new Vfs(rt.fs, { name: 'root', groups: ['root'] }, () => k.now);
  const local = k.ctx.vfs;
  const now = k.ctx.state.clock;
  if (src.pod) {
    const path = normalize(src.path.startsWith('/') ? src.path : `/${src.path}`);
    if (src.path.startsWith('/')) k.note("tar: removing leading '/' from member names\n");
    if (!inPod.exists(path)) {
      k.err(`tar: ${src.path.replace(/^\//, '')}: Cannot stat: No such file or directory\ntar: Exiting with failure status due to previous errors\n`);
      return 1;
    }
    const dest = k.ctx.resolve(dst.path);
    const me = k.ctx.state.users.find((u) => u.name === k.ctx.state.user);
    const group = k.ctx.state.groups.find((g) => g.gid === me?.gid)?.name ?? k.ctx.state.user;
    try {
      place(local, inPod.lookup(path), dest, path, k.ctx.state.user, group, now);
    } catch (e) {
      if (e instanceof KubectlError) throw e;
      throw new KubectlError(`error: ${(e as Error).message}`);
    }
    return 0;
  }
  const from = k.ctx.resolve(src.path);
  if (!local.exists(from)) throw new KubectlError(`error: ${src.path} doesn't exist in local filesystem`);
  const node = local.lookup(from);
  const target = normalize(dst.path.startsWith('/') ? dst.path : `/${dst.path}`);
  place(inPod, node, target, from, 'root', 'root', now);
  return 0;
}
