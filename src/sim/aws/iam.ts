/**
 * IAM policies, roles and their evaluation, as in AWS: an explicit Deny in any policy wins, otherwise
 * an Allow in any policy allows, otherwise the request is implicitly denied. Users keep their simple
 * `allow` patterns (what older missions use); managed policies, inline policies and roles come on top.
 */
import type { AwsState } from './types';

export interface Statement {
  Sid?: string;
  Effect: 'Allow' | 'Deny';
  Action?: string | string[];
  NotAction?: string | string[];
  Resource?: string | string[];
  NotResource?: string | string[];
  Principal?: '*' | { AWS?: string | string[]; Service?: string | string[] };
  Condition?: Record<string, Record<string, string | string[]>>;
}

export interface PolicyDocument {
  Version?: string;
  Statement: Statement | Statement[];
}

export interface ManagedPolicy {
  name: string;
  arn: string;
  id: string;
  document: string;
  created: number;
  description?: string;
  tags?: Record<string, string>;
}

export interface Role {
  name: string;
  arn: string;
  id: string;
  created: number;
  /** The trust policy (who may assume the role), as JSON. */
  trust: string;
  attached: string[];
  inline: Record<string, string>;
  description?: string;
  maxSession?: number;
  tags?: Record<string, string>;
}

/** Temporary credentials from `sts assume-role`. */
export interface RoleSession {
  role: string;
  name: string;
  secret: string;
  token: string;
  expires: number;
  /** The IAM user who assumed it. */
  source: string;
}

export type Decision = 'allowed' | 'explicitDeny' | 'implicitDeny';

/** The IAM part of the mock account (created on first use). */
export interface IamState {
  policies: Record<string, ManagedPolicy>;
  roles: Record<string, Role>;
  sessions: Record<string, RoleSession>;
  /** user name → attached managed policy ARNs, inline policies. */
  userAttached: Record<string, string[]>;
  userInline: Record<string, Record<string, string>>;
}

export function iamOf(aws: AwsState): IamState {
  return (aws.iam ??= { policies: {}, roles: {}, sessions: {}, userAttached: {}, userInline: {} });
}

const awsArn = (name: string) => `arn:aws:iam::aws:policy/${name}`;

/** AWS managed policies the mock account knows. */
export const AWS_MANAGED: Record<string, PolicyDocument> = {
  AdministratorAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: '*', Resource: '*' }] },
  PowerUserAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', NotAction: ['iam:*', 'organizations:*', 'account:*'], Resource: '*' }, { Effect: 'Allow', Action: ['iam:CreateServiceLinkedRole', 'iam:ListRoles', 'organizations:DescribeOrganization'], Resource: '*' }] },
  ReadOnlyAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['*:Describe*', '*:Get*', '*:List*', '*:Head*', 'logs:FilterLogEvents'], Resource: '*' }] },
  AmazonS3FullAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['s3:*'], Resource: '*' }] },
  AmazonS3ReadOnlyAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['s3:Get*', 's3:List*'], Resource: '*' }] },
  AmazonEC2FullAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'ec2:*', Resource: '*' }] },
  AmazonEC2ReadOnlyAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: 'ec2:Describe*', Resource: '*' }] },
  'service-role/AWSLambdaBasicExecutionRole': { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['logs:CreateLogGroup', 'logs:CreateLogStream', 'logs:PutLogEvents'], Resource: '*' }] },
  CloudWatchReadOnlyAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['cloudwatch:Describe*', 'cloudwatch:Get*', 'cloudwatch:List*', 'logs:Get*', 'logs:List*', 'logs:Describe*', 'logs:FilterLogEvents', 'logs:StartQuery', 'sns:Get*', 'sns:List*'], Resource: '*' }] },
  AmazonSNSFullAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['sns:*'], Resource: '*' }] },
  IAMReadOnlyAccess: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['iam:Get*', 'iam:List*', 'iam:Generate*', 'iam:Simulate*'], Resource: '*' }] },
};

export const isAwsManaged = (arn: string) => arn.startsWith('arn:aws:iam::aws:policy/') && arn.slice(awsArn('').length) in AWS_MANAGED;

/** The document of a managed policy by ARN (AWS managed or customer managed), or undefined. */
export function managedDocument(aws: AwsState, arn: string): PolicyDocument | undefined {
  if (isAwsManaged(arn)) return AWS_MANAGED[arn.slice(awsArn('').length)];
  const p = Object.values(iamOf(aws).policies).find((x) => x.arn === arn);
  return p ? parsePolicy(p.document) : undefined;
}

export class PolicyError extends Error {}

/** Parse and validate a policy document the way IAM does (MalformedPolicyDocument). */
export function parsePolicy(text: string): PolicyDocument {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new PolicyError('This policy contains invalid Json');
  }
  if (!doc || typeof doc !== 'object' || !('Statement' in doc)) throw new PolicyError('Syntax errors in policy.');
  const d = doc as PolicyDocument;
  for (const s of list(d.Statement)) {
    if (s.Effect !== 'Allow' && s.Effect !== 'Deny') throw new PolicyError(`Policy statement must contain a valid Effect.`);
    if (!s.Action && !s.NotAction) throw new PolicyError('Policy statement must contain actions.');
  }
  return d;
}

const list = <T,>(v: T | T[] | undefined): T[] => (v === undefined ? [] : Array.isArray(v) ? v : [v]);

/** IAM wildcard match (`*` and `?`), case-insensitive for actions. */
export function wildcard(pattern: string, value: string, caseInsensitive = false): boolean {
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', caseInsensitive ? 'i' : '');
  return re.test(value);
}

/** The context condition keys can test. */
export interface RequestContext {
  region?: string;
  username?: string;
  /** Tags of the principal (`aws:PrincipalTag/...`). */
  principalTags?: Record<string, string>;
  /** The VPC endpoint and VPC a request came through (`aws:SourceVpce`, `aws:SourceVpc`). */
  sourceVpce?: string;
  sourceVpc?: string;
  /** The service that uses a KMS key for the caller (`kms:ViaService`). */
  viaService?: string;
}

function conditionKey(key: string, ctx: RequestContext): string | undefined {
  const k = key.toLowerCase();
  if (k === 'aws:requestedregion') return ctx.region;
  if (k === 'aws:username') return ctx.username;
  if (k === 'aws:sourcevpce') return ctx.sourceVpce;
  if (k === 'aws:sourcevpc') return ctx.sourceVpc;
  if (k === 'kms:viaservice') return ctx.viaService;
  if (k === 'kms:grantisforawsresource') return String(!!ctx.viaService);
  if (k.startsWith('aws:principaltag/')) return ctx.principalTags?.[key.slice('aws:PrincipalTag/'.length)];
  return undefined;
}

function conditionsHold(cond: Statement['Condition'], ctx: RequestContext): boolean {
  if (!cond) return true;
  return Object.entries(cond).every(([op, pairs]) =>
    Object.entries(pairs).every(([key, want]) => {
      const got = conditionKey(key, ctx);
      const wants = list(want);
      switch (op) {
        case 'StringEquals':
          return got !== undefined && wants.includes(got);
        case 'Bool':
          return got !== undefined && wants.some((w) => String(w).toLowerCase() === got);
        case 'StringNotEquals':
          return got === undefined || !wants.includes(got);
        case 'StringLike':
          return got !== undefined && wants.some((w) => wildcard(w, got));
        case 'StringNotLike':
          return got === undefined || !wants.some((w) => wildcard(w, got));
        default:
          return false; // unsupported operators never match (fail closed for Allow, open for Deny)
      }
    }),
  );
}

function statementMatches(s: Statement, action: string, resource: string, ctx: RequestContext): boolean {
  const actionOk = s.Action ? list(s.Action).some((a) => wildcard(a, action, true)) : !list(s.NotAction).some((a) => wildcard(a, action, true));
  if (!actionOk) return false;
  const resourceOk = s.NotResource ? !list(s.NotResource).some((r) => wildcard(r, resource)) : list(s.Resource ?? '*').some((r) => wildcard(r, resource));
  return resourceOk && conditionsHold(s.Condition, ctx);
}

/** Evaluate identity-based policies for one request. */
export function evaluate(docs: PolicyDocument[], action: string, resource = '*', ctx: RequestContext = {}): Decision {
  let allowed = false;
  for (const d of docs) {
    for (const s of list(d.Statement)) {
      if (!statementMatches(s, action, resource, ctx)) continue;
      if (s.Effect === 'Deny') return 'explicitDeny';
      allowed = true;
    }
  }
  return allowed ? 'allowed' : 'implicitDeny';
}

/** Every identity-based policy of a user: legacy allow patterns, attached and inline policies. */
export function userPolicies(aws: AwsState, user: string): PolicyDocument[] {
  const iam = iamOf(aws);
  const u = aws.users[user];
  const docs: PolicyDocument[] = [];
  if (u?.allow.length) docs.push({ Statement: [{ Effect: 'Allow', Action: u.allow, Resource: '*' }] });
  for (const arn of iam.userAttached[user] ?? []) {
    const d = managedDocument(aws, arn);
    if (d) docs.push(d);
  }
  for (const text of Object.values(iam.userInline[user] ?? {})) docs.push(parsePolicy(text));
  return docs;
}

export function rolePolicies(aws: AwsState, role: string): PolicyDocument[] {
  const r = iamOf(aws).roles[role];
  if (!r) return [];
  return [...r.attached.map((arn) => managedDocument(aws, arn)).filter((d): d is PolicyDocument => !!d), ...Object.values(r.inline).map(parsePolicy)];
}

/** May `principalArn` assume the role (its trust policy)? */
export function trustAllows(role: Role, principalArn: string, account: string): boolean {
  const doc = parsePolicy(role.trust);
  let allowed = false;
  for (const s of list(doc.Statement)) {
    if (!list(s.Action).some((a) => wildcard(a, 'sts:AssumeRole', true))) continue;
    const p = s.Principal;
    const aws = p === '*' ? ['*'] : list(p?.AWS);
    const hit = aws.some((a) => a === '*' || a === principalArn || a === `arn:aws:iam::${account}:root` || a === account);
    if (!hit) continue;
    if (s.Effect === 'Deny') return false;
    allowed = true;
  }
  return allowed;
}

/** Who a principal ARN names: `user/NAME` or `role/NAME` in this account. */
export function principalOf(aws: AwsState, arn: string): { kind: 'user' | 'role'; name: string } | undefined {
  const m = /^arn:aws:iam::(\d{12}):(user|role)\/(?:.*\/)?([\w+=,.@-]+)$/.exec(arn);
  if (!m || m[1] !== aws.account) return undefined;
  const kind = m[2] as 'user' | 'role';
  if (kind === 'user' ? !aws.users[m[3]] : !iamOf(aws).roles[m[3]]) return undefined;
  return { kind, name: m[3] };
}

/** The decision for a principal (user or role) — what `iam simulate-principal-policy` reports. */
export function decide(aws: AwsState, principal: { kind: 'user' | 'role'; name: string }, action: string, resource = '*', ctx: RequestContext = {}): Decision {
  const docs = principal.kind === 'user' ? userPolicies(aws, principal.name) : rolePolicies(aws, principal.name);
  return evaluate(docs, action, resource, { username: principal.kind === 'user' ? principal.name : undefined, ...ctx });
}
