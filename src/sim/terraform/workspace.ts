/**
 * Terraform workspaces (step 186): the current workspace comes from TF_WORKSPACE or .terraform/environment; each
 * workspace has its own state: terraform.tfstate.d/<name>/terraform.tfstate locally, `env:/<name>/<key>` in S3
 * (`workspace_key_prefix` changes the prefix). `default` keeps the plain paths.
 */
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { Backend, localBackend, s3Backend } from './state';

export const DEFAULT_WS = 'default';

export function currentWorkspace(vfs: Vfs, dir: string, env: Record<string, string> = {}): string {
  if (env.TF_WORKSPACE) return env.TF_WORKSPACE;
  try {
    const t = vfs.readFile(`${dir}/.terraform/environment`).trim();
    return t || DEFAULT_WS;
  } catch {
    return DEFAULT_WS;
  }
}

export interface S3Settings {
  bucket: string;
  key: string;
  region?: string;
  workspace_key_prefix?: string;
}

/** The backend holding one workspace's state. */
export function workspaceBackend(state: SimState, dir: string, ws: string, s3?: S3Settings): Backend {
  if (s3) {
    const key = ws === DEFAULT_WS ? s3.key : `${s3.workspace_key_prefix ?? 'env:'}/${ws}/${s3.key}`;
    return s3Backend(state, { bucket: s3.bucket, key, region: s3.region });
  }
  return ws === DEFAULT_WS ? localBackend(state, dir) : localBackend(state, `${dir}/terraform.tfstate.d/${ws}`);
}

/** Every workspace that exists, `default` first. */
export function listWorkspaces(state: SimState, vfs: Vfs, dir: string, s3?: S3Settings): string[] {
  const names = new Set<string>([DEFAULT_WS]);
  if (s3) {
    const prefix = `${s3.workspace_key_prefix ?? 'env:'}/`;
    for (const k of Object.keys(state.aws?.buckets[s3.bucket]?.objects ?? {})) {
      if (!k.startsWith(prefix) || !k.endsWith('/' + s3.key)) continue;
      const name = k.slice(prefix.length, k.length - s3.key.length - 1);
      if (name && !name.includes('/')) names.add(name);
    }
  } else {
    try {
      for (const d of vfs.readdir(`${dir}/terraform.tfstate.d`)) if (vfs.isDir(`${dir}/terraform.tfstate.d/${d}`)) names.add(d);
    } catch {
      /* none yet */
    }
  }
  return [DEFAULT_WS, ...[...names].filter((n) => n !== DEFAULT_WS).sort()];
}

export const VALID_WS = /^[A-Za-z0-9_.-]+$/;
