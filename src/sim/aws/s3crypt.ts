/**
 * S3: how objects are encrypted (SSE-S3 always, SSE-KMS when the request or the bucket's default says so) and
 * what bucket policies say about a request: anonymous reads, requests through a VPC endpoint, explicit denies.
 */
import { AwsError, type Caller, callerArn, publicRead } from './api';
import { evaluate, parsePolicy, type RequestContext, type Statement } from './iam';
import { findKey, managedKey, useKey } from './kms';
import type { Bucket, S3Object } from './types';

/** `--sse` / `--server-side-encryption` and its key. */
export interface SseOptions {
  sse?: string;
  key?: string;
}

/** The KMS key ARN a new object is encrypted with (undefined: SSE-S3), after checking the caller may use it. */
export function encryptFor(c: Caller, b: Bucket, o: SseOptions, op: string): string | undefined {
  if (o.sse && !['AES256', 'aws:kms'].includes(o.sse)) throw new AwsError('InvalidArgument', o.sse === 'aws:kms:dsse' ? "opsipelago: 'aws:kms:dsse' is not simulated (AES256, aws:kms)" : 'The encryption method specified is not supported', op);
  if (o.key && o.sse !== 'aws:kms') throw new AwsError('InvalidArgument', 'Server Side Encryption with AWS KMS managed key requires HTTP header x-amz-server-side-encryption : aws:kms', op);
  if (o.sse === 'AES256' || (!o.sse && !b.encryption)) return undefined;
  const ref = o.key ?? b.encryption?.key;
  const key = ref ? findKey(c.aws, ref, b.region, c.state.clock) : managedKey({ ...c, region: b.region }, 's3');
  if (!key) throw new AwsError('KMS.NotFoundException', ref!.includes('alias/') ? `Alias ${ref!.startsWith('arn:') ? ref : `arn:aws:kms:${b.region}:${c.aws.account}:${ref}`} is not found.` : `Key '${ref!.startsWith('arn:') ? ref : `arn:aws:kms:${b.region}:${c.aws.account}:key/${ref}`}' does not exist`, op);
  useKey({ ...c, region: b.region }, key, 'kms:GenerateDataKey', op, 'KMS.', `s3.${b.region}.amazonaws.com`);
  return key.arn;
}

/** Reading an object encrypted with KMS needs the key as well as the object. */
export function decryptFor(c: Caller, b: Bucket, o: S3Object, op: string): void {
  if (!o.kmsKey) return;
  const key = findKey(c.aws, o.kmsKey, b.region, c.state.clock);
  if (!key) throw new AwsError('KMS.NotFoundException', `Key '${o.kmsKey}' does not exist`, op);
  useKey({ ...c, region: b.region }, key, 'kms:Decrypt', op, 'KMS.', `s3.${b.region}.amazonaws.com`);
}

/** The encryption fields of an object in API results. */
export const sseShape = (o: S3Object) => (o.kmsKey ? { ServerSideEncryption: 'aws:kms', SSEKMSKeyId: o.kmsKey } : { ServerSideEncryption: 'AES256' });

/** What `put-bucket-encryption` stores, from its rules. */
export function encryptionRule(conf: Record<string, unknown>, op: string): Bucket['encryption'] {
  const rules = conf.Rules as { ApplyServerSideEncryptionByDefault?: { SSEAlgorithm?: string; KMSMasterKeyID?: string }; BucketKeyEnabled?: unknown }[] | undefined;
  const d = rules?.[0]?.ApplyServerSideEncryptionByDefault;
  if (!d?.SSEAlgorithm || rules!.length > 1 || !['AES256', 'aws:kms'].includes(d.SSEAlgorithm)) throw new AwsError('MalformedXML', 'The XML you provided was not well-formed or did not validate against our published schema', op);
  if (d.SSEAlgorithm === 'AES256') {
    if (d.KMSMasterKeyID) throw new AwsError('InvalidArgument', 'a KMSMasterKeyID is not applicable if the default sse algorithm is not aws:kms or aws:kms:dsse', op);
    return undefined;
  }
  return { ...(d.KMSMasterKeyID ? { key: d.KMSMasterKeyID } : {}), bucketKey: String(rules![0].BucketKeyEnabled) === 'true' };
}

export const encryptionShape = (b: Bucket) => ({ ServerSideEncryptionConfiguration: { Rules: [{ ApplyServerSideEncryptionByDefault: b.encryption ? { SSEAlgorithm: 'aws:kms', ...(b.encryption.key ? { KMSMasterKeyID: b.encryption.key } : {}) } : { SSEAlgorithm: 'AES256' }, BucketKeyEnabled: b.encryption?.bucketKey ?? false }] } });

// ------------------------------------------------------------------ bucket policies

const list = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

function policyDecision(b: Bucket, who: string[], action: string, resource: string, ctx: RequestContext) {
  if (!b.policy) return 'implicitDeny';
  try {
    const doc = parsePolicy(b.policy);
    const mine = (s: Statement) => s.Principal === '*' || list(s.Principal?.AWS).some((p) => p === '*' || who.includes(p));
    return evaluate([{ Statement: list(doc.Statement).filter(mine).map((s) => ({ ...s, Principal: undefined })) }], action, resource, ctx);
  } catch {
    return 'implicitDeny';
  }
}

/** A Deny in the bucket policy beats every permission the caller has. */
export function checkBucketDeny(c: Caller, b: Bucket, action: string, op: string, key?: string): void {
  if (!b.policy || (!c.role && !c.aws.users[c.user])) return;
  const resource = `arn:aws:s3:::${b.name}${key === undefined ? '' : `/${key}`}`;
  const who = [callerArn(c), `arn:aws:iam::${c.aws.account}:root`, c.aws.account, ...(c.role ? [`arn:aws:iam::${c.aws.account}:role/${c.role.name}`] : [])];
  if (policyDecision(b, who, action, resource, { region: c.region, username: c.user }) === 'explicitDeny') throw new AwsError('AccessDenied', `User: ${callerArn(c)} is not authorized to perform: ${action} on resource: "${resource}" with an explicit deny in a resource-based policy`, op);
}

/** May someone without credentials read the object (`curl`), from the internet or through a VPC endpoint? */
export function anonymousRead(b: Bucket, key: string, from?: { vpceId: string; vpcId: string }): boolean {
  const d = policyDecision(b, [], 's3:GetObject', `arn:aws:s3:::${b.name}/${key}`, { sourceVpce: from?.vpceId, sourceVpc: from?.vpcId });
  if (d === 'explicitDeny') return false;
  if (publicRead(b)) return true;
  // A policy that only allows one endpoint is not public, so Block Public Access leaves it alone.
  return !!from && d === 'allowed' && !(b.blockPublic && publicRead({ ...b, blockPublic: false }));
}
