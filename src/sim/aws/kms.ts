/**
 * AWS KMS: customer managed keys with a key policy, aliases, rotation and deletion after a waiting period, and
 * the AWS managed keys (aws/s3, aws/rds) created on first use. Services call `useKey` before they encrypt or
 * decrypt for a caller: the key must be enabled, and the caller allowed by the key policy (or, when the key
 * policy delegates to the account, by IAM).
 */
import { authorize, AwsError, type Caller, callerArn } from './api';
import { closeCharge } from './costs';
import { decide, evaluate, parsePolicy, type PolicyDocument, type Statement } from './iam';
import { uuidOf } from './ids';
import { HOURS_PER_MONTH, KMS_KEY_MONTH, SERVICE } from './prices';
import type { AwsState, Tags } from './types';

export interface KmsKey {
  id: string;
  arn: string;
  description: string;
  created: number;
  billedFrom: number;
  region: string;
  manager: 'CUSTOMER' | 'AWS';
  enabled: boolean;
  /** When it will be deleted (state PendingDeletion). */
  deletion?: number;
  rotation: boolean;
  policy: string;
  tags: Tags;
}

export interface KmsAlias {
  /** With the `alias/` prefix. */
  name: string;
  keyId: string;
  region: string;
  created: number;
}

export interface KmsState {
  keys: KmsKey[];
  aliases: KmsAlias[];
}

const DAY = 86_400_000;
/** The aws/rds key keeps the id encrypted databases have always shown here. */
const MANAGED_IDS: Record<string, string> = { 'us-east-1/alias/aws/rds': '5f1c2a4e-9b7d-4c3a-8e21-6d0f4b2a9c17' };

export function kmsOf(aws: AwsState): KmsState {
  return (aws.kms ??= { keys: [], aliases: [] });
}

export type KeyState = 'Enabled' | 'Disabled' | 'PendingDeletion';
export const keyState = (k: KmsKey): KeyState => (k.deletion !== undefined ? 'PendingDeletion' : k.enabled ? 'Enabled' : 'Disabled');

export const defaultKeyPolicy = (account: string) => JSON.stringify({ Version: '2012-10-17', Id: 'key-default-1', Statement: [{ Sid: 'Enable IAM User Permissions', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${account}:root` }, Action: 'kms:*', Resource: '*' }] });

/** Keys whose waiting period is over are gone for good. */
export function tidyKms(aws: AwsState, now: number): KmsState {
  const s = kmsOf(aws);
  const gone = s.keys.filter((k) => k.deletion !== undefined && k.deletion <= now);
  if (gone.length) {
    s.keys = s.keys.filter((k) => !gone.includes(k));
    s.aliases = s.aliases.filter((a) => !gone.some((k) => k.id === a.keyId));
  }
  return s;
}

/** Find a key by id, key ARN, alias name or alias ARN. */
export function findKey(aws: AwsState, ref: string, region: string, now: number): KmsKey | undefined {
  const s = tidyKms(aws, now);
  const arn = /^arn:aws:kms:([\w-]+):\d{12}:(key\/|alias\/)(.+)$/.exec(ref);
  const where = arn ? arn[1] : region;
  const name = arn ? (arn[2] === 'alias/' ? `alias/${arn[3]}` : arn[3]) : ref;
  const id = name.startsWith('alias/') ? s.aliases.find((a) => a.name === name && a.region === where)?.keyId : name;
  return s.keys.find((k) => k.id === id && k.region === where);
}

const fullRef = (c: Caller, ref: string) => (ref.startsWith('arn:') ? ref : `arn:aws:kms:${c.region}:${c.aws.account}:${ref.startsWith('alias/') ? ref : `key/${ref}`}`);

export function keyOf(c: Caller, ref: string, op: string, code = 'NotFoundException'): KmsKey {
  const k = findKey(c.aws, ref, c.region, c.state.clock);
  if (!k) throw new AwsError(code, ref.startsWith('alias/') || ref.includes(':alias/') ? `Alias ${fullRef(c, ref)} is not found.` : `Key '${fullRef(c, ref)}' does not exist`, op);
  return k;
}

function addKey(c: Caller, o: { id?: string; description: string; manager: KmsKey['manager']; policy: string; tags?: Tags }): KmsKey {
  const id = o.id ?? uuidOf(c.aws, 'kms-key');
  const k: KmsKey = { id, arn: `arn:aws:kms:${c.region}:${c.aws.account}:key/${id}`, description: o.description, created: c.state.clock, billedFrom: c.state.clock, region: c.region, manager: o.manager, enabled: true, rotation: o.manager === 'AWS', policy: o.policy, tags: o.tags ?? {} };
  kmsOf(c.aws).keys.push(k);
  return k;
}

/** The AWS managed key of a service (`aws/s3`), made the first time the account needs it. */
export function managedKey(c: Caller, service: 's3' | 'rds'): KmsKey {
  const name = `alias/aws/${service}`;
  const found = findKey(c.aws, name, c.region, c.state.clock);
  if (found) return found;
  const what = service === 's3' ? 'Default key that protects my S3 objects when no other key is defined' : 'Default key that protects my RDS database volumes when no other key is defined';
  const k = addKey(c, { id: MANAGED_IDS[`${c.region}/${name}`], description: what, manager: 'AWS', policy: defaultKeyPolicy(c.aws.account) });
  kmsOf(c.aws).aliases.push({ name, keyId: k.id, region: c.region, created: c.state.clock });
  return k;
}

// ------------------------------------------------------------------ permission to use a key

const list = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** The key policy's say for this caller, and whether it hands the decision to IAM (Principal = the account). */
function keyPolicySays(c: Caller, k: KmsKey, action: string, viaService?: string): { direct: ReturnType<typeof evaluate>; delegated: boolean } {
  const doc = parsePolicy(k.policy);
  const ctx = { region: c.region, username: c.user, viaService };
  const mine = c.role ? [callerArn(c), `arn:aws:iam::${c.aws.account}:role/${c.role.name}`] : [callerArn(c)];
  const root = [`arn:aws:iam::${c.aws.account}:root`, c.aws.account];
  const names = (s: Statement) => (s.Principal === '*' ? ['*'] : list(s.Principal?.AWS));
  const pick = (f: (p: string) => boolean): PolicyDocument => ({ Statement: list(doc.Statement).filter((s) => names(s).some(f)).map((s) => ({ ...s, Principal: undefined })) });
  return { direct: evaluate([pick((p) => p === '*' || mine.includes(p))], action, k.arn, ctx), delegated: evaluate([pick((p) => root.includes(p))], action, k.arn, ctx) === 'allowed' };
}

/** May the caller do `action` with the key? Returns AWS's reason when not. */
export function keyDenied(c: Caller, k: KmsKey, action: string, viaService?: string): string | null {
  if (!c.role && !c.aws.users[c.user]) return null;
  const who = `User: ${callerArn(c)} is not authorized to perform: ${action} on resource: ${k.arn}`;
  const iam = decide(c.aws, c.role ? { kind: 'role', name: c.role.name } : { kind: 'user', name: c.user }, action, k.arn, { region: c.region, viaService });
  const { direct, delegated } = keyPolicySays(c, k, action, viaService);
  if (iam === 'explicitDeny') return `${who} with an explicit deny in an identity-based policy`;
  if (direct === 'explicitDeny') return `${who} with an explicit deny in a resource-based policy`;
  if (direct === 'allowed' || (delegated && iam === 'allowed')) return null;
  return delegated ? `${who} because no identity-based policy allows the ${action} action` : `${who} because no resource-based policy allows the ${action} action`;
}

/** A KMS API call on a key: checked against the key policy and IAM. */
export function authorizeKey(c: Caller, k: KmsKey, action: string, op: string): void {
  c.aws.calls.push(action);
  const why = keyDenied(c, k, action);
  if (why) throw new AwsError('AccessDeniedException', why, op);
}

/** A service encrypts or decrypts with a key on behalf of the caller (`service` prefixes the error codes, as S3 does). */
export function useKey(c: Caller, k: KmsKey, action: 'kms:GenerateDataKey' | 'kms:Decrypt' | 'kms:CreateGrant', op: string, prefix = '', viaService?: string): void {
  // The key policy of an AWS managed key lets everyone who may use the service use the key through it.
  if (k.manager === 'AWS') return;
  c.aws.calls.push(action);
  const why = keyDenied(c, k, action, viaService);
  if (why) throw new AwsError('AccessDenied', why, op);
  if (k.deletion !== undefined) throw new AwsError(`${prefix}KMSInvalidStateException`, `${k.arn} is pending deletion.`, op);
  if (!k.enabled) throw new AwsError(`${prefix}DisabledException`, `${k.arn} is disabled.`, op);
}

// ------------------------------------------------------------------ operations

function checkPolicy(c: Caller, text: string, op: string): void {
  try {
    parsePolicy(text);
  } catch (e) {
    throw new AwsError('MalformedPolicyDocumentException', (e as Error).message, op);
  }
  // KMS refuses a policy that would lock the caller out of the key.
  const probe = { arn: `arn:aws:kms:${c.region}:${c.aws.account}:key/new`, policy: text } as KmsKey;
  if (keyDenied(c, probe, 'kms:PutKeyPolicy')) throw new AwsError('MalformedPolicyDocumentException', 'The new key policy will not allow you to update the key policy in the future.', op);
}

export function createKey(c: Caller, o: { description?: string; policy?: string; tags?: Tags } = {}): KmsKey {
  const op = 'CreateKey';
  authorize(c, 'kms:CreateKey', op);
  if (o.policy) checkPolicy(c, o.policy, op);
  return addKey(c, { description: o.description ?? '', manager: 'CUSTOMER', policy: o.policy ?? defaultKeyPolicy(c.aws.account), tags: o.tags });
}

/** The key a change applies to: AWS managed keys can't be changed, keys pending deletion only be cancelled. */
function changeable(c: Caller, ref: string, action: string, op: string, pendingOk = false): KmsKey {
  const k = keyOf(c, ref, op);
  authorizeKey(c, k, action, op);
  if (k.manager === 'AWS') throw new AwsError('AccessDeniedException', `User: ${callerArn(c)} is not authorized to perform: ${action} on resource: ${k.arn} because no resource-based policy allows the ${action} action`, op);
  if (k.deletion !== undefined && !pendingOk) throw new AwsError('KMSInvalidStateException', `${k.arn} is pending deletion.`, op);
  return k;
}

export function putKeyPolicy(c: Caller, ref: string, text: string): void {
  const op = 'PutKeyPolicy';
  const k = changeable(c, ref, 'kms:PutKeyPolicy', op);
  checkPolicy(c, text, op);
  k.policy = text;
}

export function setKeyEnabled(c: Caller, ref: string, enabled: boolean): void {
  changeable(c, ref, enabled ? 'kms:EnableKey' : 'kms:DisableKey', enabled ? 'EnableKey' : 'DisableKey').enabled = enabled;
}

export function setRotation(c: Caller, ref: string, on: boolean): void {
  changeable(c, ref, on ? 'kms:EnableKeyRotation' : 'kms:DisableKeyRotation', on ? 'EnableKeyRotation' : 'DisableKeyRotation').rotation = on;
}

export function scheduleDeletion(c: Caller, ref: string, days = 30): KmsKey {
  const op = 'ScheduleKeyDeletion';
  const k = changeable(c, ref, 'kms:ScheduleKeyDeletion', op);
  if (!(days >= 7 && days <= 30)) throw new AwsError('ValidationException', `1 validation error detected: Value '${days}' at 'pendingWindowInDays' failed to satisfy constraint: Member must have value ${days < 7 ? 'greater than or equal to 7' : 'less than or equal to 30'}`, op);
  closeCharge(c.aws, { service: SERVICE.kms, usageType: 'KMS-Keys', resource: k.arn, tags: k.tags, rate: KMS_KEY_MONTH / HOURS_PER_MONTH, from: k.billedFrom }, c.state.clock);
  k.deletion = c.state.clock + days * DAY;
  k.enabled = false;
  return k;
}

/** The key comes back disabled: `enable-key` makes it usable again. */
export function cancelDeletion(c: Caller, ref: string): KmsKey {
  const op = 'CancelKeyDeletion';
  const k = changeable(c, ref, 'kms:CancelKeyDeletion', op, true);
  if (k.deletion === undefined) throw new AwsError('KMSInvalidStateException', `${k.arn} is not pending deletion.`, op);
  k.deletion = undefined;
  k.billedFrom = c.state.clock;
  return k;
}

function aliasName(name: string, op: string): string {
  if (!/^alias\/[a-zA-Z0-9/_-]+$/.test(name)) throw new AwsError(name.startsWith('alias/') ? 'InvalidAliasNameException' : 'ValidationException', name.startsWith('alias/') ? 'Alias contains invalid characters. Alphanumeric, underscores, forward slashes and dashes only' : 'Invalid identifier', op);
  if (name.startsWith('alias/aws/')) throw new AwsError('NotAuthorizedException', '', op);
  return name;
}

export function createAlias(c: Caller, name: string, target: string): void {
  const op = 'CreateAlias';
  aliasName(name, op);
  const k = changeable(c, target, 'kms:CreateAlias', op);
  const s = kmsOf(c.aws);
  if (s.aliases.some((a) => a.name === name && a.region === c.region)) throw new AwsError('AlreadyExistsException', `An alias with the name arn:aws:kms:${c.region}:${c.aws.account}:${name} already exists`, op);
  s.aliases.push({ name, keyId: k.id, region: c.region, created: c.state.clock });
}

function aliasOf(c: Caller, name: string, op: string): KmsAlias {
  const a = kmsOf(c.aws).aliases.find((x) => x.name === name && x.region === c.region);
  if (!a) throw new AwsError('NotFoundException', `Alias arn:aws:kms:${c.region}:${c.aws.account}:${name} is not found.`, op);
  return a;
}

export function updateAlias(c: Caller, name: string, target: string): void {
  const op = 'UpdateAlias';
  aliasName(name, op);
  const k = changeable(c, target, 'kms:UpdateAlias', op);
  aliasOf(c, name, op).keyId = k.id;
}

export function deleteAlias(c: Caller, name: string): void {
  const op = 'DeleteAlias';
  aliasName(name, op);
  const a = aliasOf(c, name, op);
  authorize(c, 'kms:DeleteAlias', op);
  const s = kmsOf(c.aws);
  s.aliases = s.aliases.filter((x) => x !== a);
}

// ------------------------------------------------------------------ API shapes

const at = (ms: number) => new Date(ms).toISOString().replace('Z', '000+00:00');

export const keyShape = (c: Caller, k: KmsKey) => ({
  AWSAccountId: c.aws.account,
  KeyId: k.id,
  Arn: k.arn,
  CreationDate: at(k.created),
  Enabled: keyState(k) === 'Enabled',
  Description: k.description,
  KeyUsage: 'ENCRYPT_DECRYPT',
  KeyState: keyState(k),
  ...(k.deletion !== undefined ? { DeletionDate: at(k.deletion) } : {}),
  Origin: 'AWS_KMS',
  KeyManager: k.manager,
  CustomerMasterKeySpec: 'SYMMETRIC_DEFAULT',
  KeySpec: 'SYMMETRIC_DEFAULT',
  EncryptionAlgorithms: ['SYMMETRIC_DEFAULT'],
  MultiRegion: false,
});

export const aliasShape = (c: Caller, a: KmsAlias) => ({ AliasName: a.name, AliasArn: `arn:aws:kms:${a.region}:${c.aws.account}:${a.name}`, TargetKeyId: a.keyId, CreationDate: at(a.created), LastUpdatedDate: at(a.created) });
