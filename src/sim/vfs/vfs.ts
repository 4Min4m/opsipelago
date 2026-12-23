import { basename, dirname, joinPath, normalize, splitPath } from './path';
import { DirNode, FileNode, FsNode, LinkNode, VfsError, VfsErrorCode } from './types';

export interface Identity {
  name: string;
  /** All groups the user belongs to (primary group first). */
  groups: string[];
  /** File-creation mask of the process acting as this user (default UMASK). */
  umask?: number;
}

export const UMASK = 0o022;
export const DIR_SIZE = 4096;

const R = 4;
const W = 2;
const X = 1;

export function makeDir(owner: string, group: string, mtime: number, mode = 0o755): DirNode {
  return { type: 'dir', mode, owner, group, mtime, children: {} };
}

export function makeFile(
  content: string,
  owner: string,
  group: string,
  mtime: number,
  mode = 0o644,
): FileNode {
  return { type: 'file', mode, owner, group, mtime, content };
}

export function nodeSize(node: FsNode): number {
  if (node.type === 'dir') return DIR_SIZE;
  if (node.type === 'link') return new TextEncoder().encode(node.target).length;
  return node.size ?? new TextEncoder().encode(node.content).length;
}

/**
 * Optional space accounting: asked before a new inode is created or a file grows.
 * Return false to make the operation fail with ENOSPC ("No space left on device").
 */
export type SpaceGuard = (path: string, need: { inodes: number; bytes: number }) => boolean;

/**
 * What the mount a path is on allows (read-only mounts, NFS): refuse writes, act as `nobody` on the server
 * (root_squash), or fail altogether. Undefined: an ordinary filesystem.
 */
export interface MountAccess {
  readOnly?: boolean;
  squash?: boolean;
  error?: VfsErrorCode;
}
export type MountPolicy = (path: string) => MountAccess | undefined;

/** The user squashed NFS clients become. */
const NOBODY: Identity = { name: 'nobody', groups: ['nogroup'] };

export function cloneNode<T extends FsNode>(node: T): T {
  return structuredClone(node);
}

/**
 * Operations over a filesystem tree on behalf of one user.
 * Paths passed in must be absolute and normalized (see `resolvePath`).
 * Every failure throws a `VfsError` carrying the errno-style code.
 */
export class Vfs {
  constructor(
    public readonly root: DirNode,
    public readonly user: Identity,
    private readonly now: () => number = Date.now,
    private readonly space?: SpaceGuard,
    private readonly mounts?: MountPolicy,
  ) {}

  /** The view to use for `path`: this one, or the same tree as `nobody` where the mount squashes the user. */
  private on(path: string, write = false): Vfs {
    const a = this.mounts?.(path);
    if (!a) return this;
    if (a.error) throw new VfsError(a.error, path);
    if (write && a.readOnly) throw new VfsError('EROFS', path);
    return a.squash && this.user.name !== NOBODY.name ? new Vfs(this.root, NOBODY, this.now, this.space, this.mounts) : this;
  }

  private reserve(path: string, inodes: number, bytes: number): void {
    if (this.space && (inodes > 0 || bytes > 0) && !this.space(path, { inodes, bytes })) {
      throw new VfsError('ENOSPC', path);
    }
  }

  get isRoot(): boolean {
    return this.user.name === 'root';
  }

  /** Does the current user have the given permission bit (r=4, w=2, x=1) on `node`? */
  can(node: FsNode, bit: number): boolean {
    if (this.isRoot) {
      // root bypasses rwx, except it still needs at least one x bit to execute a file.
      return bit !== X || node.type === 'dir' || (node.mode & 0o111) !== 0;
    }
    let bits: number;
    if (node.owner === this.user.name) bits = (node.mode >> 6) & 7;
    else if (this.user.groups.includes(node.group)) bits = (node.mode >> 3) & 7;
    else bits = node.mode & 7;
    return (bits & bit) !== 0;
  }

  // ---------- lookup ----------

  /**
   * Return the node at `path`, enforcing search (x) permission on every ancestor. Symbolic links are
   * followed on the way, and at the end unless `follow` is false (lstat).
   */
  lookup(path: string, follow = true): FsNode {
    const v = this.on(path);
    if (v !== this) return v.lookup(path, follow);
    return this.resolve(path, follow, 0).node;
  }

  /** The node at `path` without following a final symlink. */
  lstat(path: string): FsNode {
    return this.lookup(path, false);
  }

  /** The canonical path (every symlink resolved), like `realpath`. */
  realpath(path: string): string {
    return this.resolve(path, true, 0).path;
  }

  private resolve(path: string, follow: boolean, depth: number): { node: FsNode; path: string } {
    if (depth > 40) throw new VfsError('ELOOP', path);
    let node: FsNode = this.root;
    let cur = '/';
    const segs = splitPath(path);
    for (const [i, seg] of segs.entries()) {
      if (node.type !== 'dir') throw new VfsError('ENOTDIR', path);
      if (!this.can(node, X)) throw new VfsError('EACCES', path);
      const next: FsNode | undefined = node.children[seg];
      if (!next) throw new VfsError('ENOENT', path);
      const here = joinPath(cur, seg);
      if (next.type === 'link' && (i < segs.length - 1 || follow)) {
        const base = next.target.startsWith('/') ? next.target : joinPath(cur, next.target);
        const rest = segs.slice(i + 1).join('/');
        try {
          return this.resolve(normalize(rest ? `${base}/${rest}` : base), follow, depth + 1);
        } catch (e) {
          // Errors name the path the user asked for.
          if (e instanceof VfsError && e.code !== 'ELOOP') throw new VfsError(e.code, path);
          throw e;
        }
      }
      node = next;
      cur = here;
    }
    return { node, path: cur };
  }

  /** Where a symlink at `path` points, as an absolute path (null when `path` is not a link). */
  private linkTargetPath(path: string): string | null {
    let node: FsNode;
    try {
      node = this.lstat(path);
    } catch {
      return null;
    }
    if (node.type !== 'link') return null;
    return normalize(node.target.startsWith('/') ? node.target : joinPath(dirname(path), node.target));
  }

  /** `ln -s target path` */
  symlink(target: string, path: string): void {
    const v = this.on(path, true);
    if (v !== this) return v.symlink(target, path);
    const parent = this.parentDir(path);
    const name = basename(path);
    if (parent.children[name]) throw new VfsError('EEXIST', path);
    this.requireWritableDir(parent, path);
    this.reserve(path, 1, 0);
    const link: LinkNode = { type: 'link', target, mode: 0o777, owner: this.user.name, group: this.user.groups[0], mtime: this.now() };
    parent.children[name] = link;
    parent.mtime = this.now();
  }

  readlink(path: string): string {
    const node = this.lstat(path);
    if (node.type !== 'link') throw new VfsError('EINVAL', path);
    return node.target;
  }

  exists(path: string): boolean {
    try {
      this.lookup(path);
      return true;
    } catch {
      return false;
    }
  }

  stat(path: string): FsNode {
    return this.lookup(path);
  }

  isDir(path: string): boolean {
    try {
      return this.lookup(path).type === 'dir';
    } catch {
      return false;
    }
  }

  /** Look up the parent directory of `path`, for creating or removing entries. */
  private parentDir(path: string): DirNode {
    const parent = this.lookup(dirname(path));
    if (parent.type !== 'dir') throw new VfsError('ENOTDIR', path);
    return parent;
  }

  private requireWritableDir(dir: DirNode, path: string): void {
    if (!this.can(dir, W) || !this.can(dir, X)) throw new VfsError('EACCES', path);
  }

  // ---------- files ----------

  readFile(path: string): string {
    const v = this.on(path);
    if (v !== this) return v.readFile(path);
    const node = this.lookup(path);
    if (node.type === 'dir') throw new VfsError('EISDIR', path);
    if (node.type === 'link') throw new VfsError('ELOOP', path);
    if (!this.can(node, R)) throw new VfsError('EACCES', path);
    return node.content;
  }

  writeFile(path: string, content: string, opts: { append?: boolean } = {}, depth = 0): void {
    const v = this.on(path, true);
    if (v !== this) return v.writeFile(path, content, opts, depth);
    // Writing through a symlink writes its target (creating it if the link dangles).
    const target = this.linkTargetPath(path);
    if (target !== null) {
      if (depth > 40) throw new VfsError('ELOOP', path);
      return this.writeFile(target, content, opts, depth + 1);
    }
    const parent = this.parentDir(path);
    const name = basename(path);
    const existing = parent.children[name];
    if (existing) {
      if (existing.type === 'dir') throw new VfsError('EISDIR', path);
      if (existing.type === 'link') throw new VfsError('ELOOP', path);
      if (!this.can(existing, W)) throw new VfsError('EACCES', path);
      const added = new TextEncoder().encode(content).length;
      const growth = opts.append ? added : added - nodeSize(existing);
      this.reserve(path, 0, growth);
      if (opts.append) {
        if (existing.size !== undefined) existing.size += added;
        existing.content += content;
      } else {
        delete existing.size;
        existing.content = content;
      }
      existing.mtime = this.now();
      return;
    }
    this.requireWritableDir(parent, path);
    this.reserve(path, 1, new TextEncoder().encode(content).length);
    parent.children[name] = makeFile(
      content,
      this.user.name,
      this.user.groups[0],
      this.now(),
      0o666 & ~(this.user.umask ?? UMASK),
    );
    parent.mtime = this.now();
  }

  /** `touch`: create an empty file, or bump mtime of an existing node. */
  touch(path: string): void {
    const v = this.on(path, true);
    if (v !== this) return v.touch(path);
    const target = this.linkTargetPath(path);
    if (target !== null && target !== path) return this.touch(target);
    const parent = this.parentDir(path);
    const existing = parent.children[basename(path)];
    if (existing) {
      if (!this.can(existing, W) && existing.owner !== this.user.name && !this.isRoot) {
        throw new VfsError('EACCES', path);
      }
      existing.mtime = this.now();
      return;
    }
    this.writeFile(path, '');
  }

  // ---------- directories ----------

  readdir(path: string): string[] {
    const v = this.on(path);
    if (v !== this) return v.readdir(path);
    const node = this.lookup(path);
    if (node.type !== 'dir') throw new VfsError('ENOTDIR', path);
    if (!this.can(node, R)) throw new VfsError('EACCES', path);
    return Object.keys(node.children).sort();
  }

  mkdir(path: string, opts: { parents?: boolean } = {}): void {
    const v = this.on(path, true);
    if (v !== this) return v.mkdir(path, opts);
    if (opts.parents) {
      let cur = '/';
      const segs = splitPath(path);
      for (const [i, seg] of segs.entries()) {
        cur = joinPath(cur, seg);
        const parent = this.parentDir(cur);
        const existing = parent.children[seg];
        if (existing) {
          if (existing.type !== 'dir') throw new VfsError(i === segs.length - 1 ? 'EEXIST' : 'ENOTDIR', path);
          continue;
        }
        this.requireWritableDir(parent, cur);
        this.reserve(cur, 1, 0);
        parent.children[seg] = makeDir(this.user.name, this.user.groups[0], this.now(), 0o777 & ~(this.user.umask ?? UMASK));
        parent.mtime = this.now();
      }
      return;
    }
    const parent = this.parentDir(path);
    const name = basename(path);
    if (parent.children[name]) throw new VfsError('EEXIST', path);
    this.requireWritableDir(parent, path);
    this.reserve(path, 1, 0);
    parent.children[name] = makeDir(this.user.name, this.user.groups[0], this.now(), 0o777 & ~(this.user.umask ?? UMASK));
    parent.mtime = this.now();
  }

  // ---------- structural changes ----------

  /** Remove a node. Directories need `recursive` unless empty-dir removal is requested. */
  remove(path: string, opts: { recursive?: boolean; dirOnlyIfEmpty?: boolean } = {}): void {
    const v = this.on(path, true);
    if (v !== this) return v.remove(path, opts);
    if (path === '/') throw new VfsError('EPERM', path);
    const parent = this.parentDir(path);
    const name = basename(path);
    const node = parent.children[name];
    if (!node) throw new VfsError('ENOENT', path);
    if (node.type === 'dir') {
      if (opts.dirOnlyIfEmpty) {
        if (Object.keys(node.children).length > 0) throw new VfsError('ENOTEMPTY', path);
      } else if (!opts.recursive) {
        throw new VfsError('EISDIR', path);
      } else {
        // Removing a tree requires permission to empty every directory in it.
        for (const child of Object.keys(node.children)) {
          if (!this.can(node, W) || !this.can(node, X) || !this.can(node, R)) {
            throw new VfsError('EACCES', joinPath(path, child));
          }
          this.remove(joinPath(path, child), { recursive: true });
        }
      }
    }
    this.requireWritableDir(parent, path);
    delete parent.children[name];
    parent.mtime = this.now();
  }

  /** Place `node` at `path` (parent must exist; replaces an existing file). */
  insert(path: string, node: FsNode): void {
    const v = this.on(path, true);
    if (v !== this) return v.insert(path, node);
    const parent = this.parentDir(path);
    const name = basename(path);
    const existing = parent.children[name];
    if (existing && existing.type === 'dir' && node.type !== 'dir') throw new VfsError('EISDIR', path);
    if (existing && existing.type !== 'dir' && node.type === 'dir') throw new VfsError('ENOTDIR', path);
    this.requireWritableDir(parent, path);
    parent.children[name] = node;
    parent.mtime = this.now();
  }

  /** Rename/move. Caller is responsible for the "into a directory" decision. */
  move(src: string, dst: string): void {
    this.on(src, true);
    const srcParent = this.parentDir(src);
    const name = basename(src);
    const node = srcParent.children[name];
    if (!node) throw new VfsError('ENOENT', src);
    this.requireWritableDir(srcParent, src);
    this.insert(dst, node);
    if (srcParent.children[name] === node && src !== dst) delete srcParent.children[name];
    srcParent.mtime = this.now();
  }

  // ---------- metadata ----------

  chmod(path: string, mode: number): void {
    const v = this.on(path, true);
    if (v !== this) return v.chmod(path, mode);
    const node = this.lookup(path);
    if (!this.isRoot && node.owner !== this.user.name) throw new VfsError('EPERM', path);
    node.mode = mode & 0o7777;
  }

  chown(path: string, owner: string | undefined, group: string | undefined): void {
    const v = this.on(path, true);
    if (v !== this) return v.chown(path, owner, group);
    const node = this.lookup(path);
    if (!this.isRoot) {
      // Non-root may only change the group of their own file to a group they belong to.
      const ownerChange = owner !== undefined && owner !== node.owner;
      const groupOk = group === undefined || this.user.groups.includes(group);
      if (ownerChange || node.owner !== this.user.name || !groupOk) {
        throw new VfsError('EPERM', path);
      }
    }
    if (owner !== undefined) node.owner = owner;
    if (group !== undefined) node.group = group;
  }

  /** Visit every node below (and including) `path`, depth-first, sorted. */
  walk(path: string, visit: (path: string, node: FsNode, depth: number) => void, depth = 0, node: FsNode = this.lookup(path)): void {
    visit(path, node, depth);
    // Symlinks below the starting point are reported, not followed (like find's default -P).
    if (node.type === 'dir' && this.can(node, R) && this.can(node, X)) {
      for (const name of Object.keys(node.children).sort()) {
        this.walk(joinPath(path, name), visit, depth + 1, node.children[name]);
      }
    }
  }
}
