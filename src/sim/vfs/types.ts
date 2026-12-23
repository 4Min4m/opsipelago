/**
 * Virtual filesystem node types. Everything here is plain, JSON-serializable data
 * so a mission can ship a pre-built filesystem as part of its `initialState`.
 */

export interface NodeMeta {
  /** Permission bits only, e.g. 0o644. */
  mode: number;
  owner: string;
  group: string;
  /** Modification time, ms since epoch. */
  mtime: number;
}

export interface FileNode extends NodeMeta {
  type: 'file';
  content: string;
  /**
   * Apparent size in bytes when it differs from the content (e.g. a 9 GB log whose
   * content is just a sample). Cleared when the file is overwritten.
   */
  size?: number;
}

export interface DirNode extends NodeMeta {
  type: 'dir';
  children: Record<string, FsNode>;
}

/** A symbolic link: `target` is stored as given (absolute, or relative to the link's directory). */
export interface LinkNode extends NodeMeta {
  type: 'link';
  target: string;
}

export type FsNode = FileNode | DirNode | LinkNode;

export type VfsErrorCode =
  | 'ENOENT'
  | 'ENOTDIR'
  | 'EISDIR'
  | 'EEXIST'
  | 'EACCES'
  | 'EPERM'
  | 'ENOTEMPTY'
  | 'EINVAL'
  | 'ENOSPC'
  | 'ELOOP'
  | 'EROFS'
  | 'ESTALE'
  | 'EIO';

/** Human messages exactly as libc's strerror() prints them. */
export const ERROR_MESSAGES: Record<VfsErrorCode, string> = {
  ENOENT: 'No such file or directory',
  ENOTDIR: 'Not a directory',
  EISDIR: 'Is a directory',
  EEXIST: 'File exists',
  EACCES: 'Permission denied',
  EPERM: 'Operation not permitted',
  ENOTEMPTY: 'Directory not empty',
  EINVAL: 'Invalid argument',
  ENOSPC: 'No space left on device',
  ELOOP: 'Too many levels of symbolic links',
  EROFS: 'Read-only file system',
  ESTALE: 'Stale file handle',
  EIO: 'Input/output error',
};

export class VfsError extends Error {
  constructor(
    public readonly code: VfsErrorCode,
    public readonly path: string,
  ) {
    super(ERROR_MESSAGES[code]);
    this.name = 'VfsError';
  }
}

export function isVfsError(e: unknown): e is VfsError {
  return e instanceof VfsError;
}
