/** Shared pieces of the Terraform providers: schema types, errors, AWS error wording and tags. */
import { AwsError } from '../aws/api';
import type { Caller } from '../aws/api';
import type { CommandContext } from '../shell/types';
import type { SimState } from '../state';

export type Attrs = Record<string, unknown>;

export interface AttrSchema {
  type: 'string' | 'number' | 'bool' | 'list' | 'set' | 'map' | 'any';
  required?: boolean;
  optional?: boolean;
  computed?: boolean;
  forceNew?: boolean;
  sensitive?: boolean;
  default?: unknown;
  /** Nested block (repeated); its attributes. */
  block?: Record<string, AttrSchema>;
  maxItems?: number;
}

export interface ProviderCtx {
  state: SimState;
  cmd: CommandContext;
  /** Provider configuration (region, default_tags...). */
  config: Attrs;
  /** Directory of the module (local_file paths). */
  dir: string;
  /** Deterministic randomness per resource address. */
  seed: number;
  aws(): Caller;
}

export interface ResourceType {
  /** Name used in error messages, e.g. "S3 Bucket". */
  label: string;
  schema: Record<string, AttrSchema>;
  create(p: ProviderCtx, cfg: Attrs): Attrs;
  /** Current attributes, or null when the object no longer exists. */
  read(p: ProviderCtx, prior: Attrs): Attrs | null;
  update?(p: ProviderCtx, prior: Attrs, cfg: Attrs): Attrs;
  delete(p: ProviderCtx, prior: Attrs): void;
  importer?(p: ProviderCtx, id: string): Attrs | null;
  /** Computed values that can be known at plan time. */
  plan?(p: ProviderCtx, cfg: Attrs, prior?: Attrs | null): Attrs;
  /** Seconds the create takes (progress lines). */
  createSeconds?: number;
}

export interface DataType {
  schema: Record<string, AttrSchema>;
  read(p: ProviderCtx, cfg: Attrs): Attrs;
}

export class ProviderError extends Error {
  constructor(public summary: string, public detail = '') {
    super(summary);
  }
}

export const STATUS: Record<string, number> = { NoSuchBucket: 404, BucketAlreadyExists: 409, BucketAlreadyOwnedByYou: 409, BucketNotEmpty: 409, AccessDenied: 403, UnauthorizedOperation: 403 };

/** Wrap an AWS API error the way the AWS provider (SDK v2) reports it. */
export function awsCall<T>(what: string, service: string, op: string, f: () => T): T {
  try {
    return f();
  } catch (e) {
    if (e instanceof AwsError) {
      const status = STATUS[e.code] ?? (e.code.includes('NotFound') ? 400 : 400);
      throw new ProviderError(`${what}: operation error ${service}: ${e.op || op}, https response error StatusCode: ${status}, RequestID: 2b4f6a8c-1d3e-4f5a-9b7c-0e1d2c3b4a59, api error ${e.code}: ${e.message}`);
    }
    throw e;
  }
}

export const tagsOf = (p: ProviderCtx, cfg: Attrs) => ({ ...((p.config.default_tags as Attrs[] | undefined)?.[0]?.tags as Record<string, string> | undefined), ...((cfg.tags as Record<string, string>) ?? {}) });
export const TAGS: Record<string, AttrSchema> = { tags: { type: 'map', optional: true }, tags_all: { type: 'map', computed: true } };

export const b = (v: unknown, d = false) => (v === undefined || v === null ? d : v === true || v === 'true');
export const block = (cfg: Attrs, name: string): Attrs | undefined => (cfg[name] as Attrs[] | undefined)?.[0];


export function diffTags(_prior: Record<string, string> | null, real: Record<string, string>, p: ProviderCtx): Record<string, string> | null {
  const defaults = ((p.config.default_tags as Attrs[] | undefined)?.[0]?.tags as Record<string, string>) ?? {};
  const own = Object.fromEntries(Object.entries(real).filter(([k, v]) => defaults[k] !== v));
  return Object.keys(own).length ? own : null;
}
