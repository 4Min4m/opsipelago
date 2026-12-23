/**
 * Gateway VPC endpoints for S3: a route (to the service's prefix list) in the chosen route tables that keeps
 * traffic to S3 inside AWS, so a subnet without any way to the internet still reaches buckets. Free. Bucket
 * policies can name the endpoint (`aws:SourceVpce`).
 */
import { authorize, AwsError, type Caller, newId, routeTableFor, rtOf, vpcOf } from './api';
import { evaluate, parsePolicy } from './iam';
import { iso, tagList } from './shapes';
import type { AwsState, Instance, Tags } from './types';
import { egressPath, tcpRule } from './vpc';

export interface VpcEndpoint {
  id: string;
  vpcId: string;
  service: string;
  /** Endpoint policy (JSON); undefined = full access. */
  policy?: string;
  created: number;
  tags: Tags;
  region: string;
}

const S3_PREFIX_LISTS: Record<string, string> = { 'us-east-1': 'pl-63a5400a', 'us-east-2': 'pl-7ba54012', 'us-west-2': 'pl-68a54001', 'eu-west-1': 'pl-6da54004', 'eu-central-1': 'pl-6ea54007', 'ap-southeast-1': 'pl-6fa54006' };
const FULL_ACCESS = JSON.stringify({ Version: '2008-10-17', Statement: [{ Effect: 'Allow', Principal: '*', Action: '*', Resource: '*' }] });

export const endpointsOf = (aws: AwsState): VpcEndpoint[] => (aws.endpoints ??= []);
export const prefixList = (e: VpcEndpoint) => S3_PREFIX_LISTS[e.region];
/** The route tables an endpoint has its route in. */
export const tablesOf = (aws: AwsState, e: VpcEndpoint): string[] => aws.routeTables.filter((r) => r.routes.some((x) => x.target === e.id)).map((r) => r.id);

function checkPolicy(policy: string | undefined, op: string): void {
  if (policy === undefined) return;
  try {
    parsePolicy(policy);
  } catch {
    throw new AwsError('InvalidPolicyDocument', 'The policy document is not valid JSON or has an unsupported element', op);
  }
}

function addRoutes(c: Caller, e: VpcEndpoint, tables: string[], op: string): void {
  const rts = tables.map((id) => rtOf(c, id, op));
  for (const rt of rts) {
    if (rt.vpcId !== e.vpcId) throw new AwsError('InvalidParameter', `Route table ${rt.id} does not belong to VPC ${e.vpcId}`, op);
    if (rt.routes.some((r) => r.dest === prefixList(e))) throw new AwsError('RouteAlreadyExists', `route table ${rt.id} already has a route with destination-prefix-list-id ${prefixList(e)}`, op);
  }
  for (const rt of rts) rt.routes.push({ dest: prefixList(e), target: e.id });
}

export function createVpcEndpoint(c: Caller, o: { vpcId: string; service: string; type?: string; routeTableIds?: string[]; policy?: string; tags?: Tags }): VpcEndpoint {
  const op = 'CreateVpcEndpoint';
  authorize(c, 'ec2:CreateVpcEndpoint', op);
  vpcOf(c, o.vpcId, op);
  const known = [`com.amazonaws.${c.region}.s3`, `com.amazonaws.${c.region}.dynamodb`];
  if ((o.type ?? 'Gateway') !== 'Gateway') throw new AwsError('InvalidParameter', `opsipelago: ${o.type} endpoints are not simulated (Gateway only)`, op);
  if (!known.includes(o.service)) throw new AwsError('InvalidServiceName', `The Vpc Endpoint Service '${o.service}' does not exist`, op);
  if (o.service !== known[0]) throw new AwsError('InvalidParameter', `opsipelago: only the S3 gateway endpoint (${known[0]}) is simulated`, op);
  checkPolicy(o.policy, op);
  const e: VpcEndpoint = { id: '', vpcId: o.vpcId, service: o.service, policy: o.policy, created: c.state.clock, tags: o.tags ?? {}, region: c.region };
  // Check the route tables before anything is made.
  e.id = 'vpce-check';
  addRoutes(c, e, o.routeTableIds ?? [], op);
  e.id = newId(c.aws, 'vpce');
  for (const rt of c.aws.routeTables) for (const r of rt.routes) if (r.target === 'vpce-check') r.target = e.id;
  endpointsOf(c.aws).push(e);
  return e;
}

export function endpointOf(c: Caller, id: string, op: string): VpcEndpoint {
  const e = endpointsOf(c.aws).find((x) => x.id === id && x.region === c.region);
  if (!e) throw new AwsError('InvalidVpcEndpointId.NotFound', `The Vpc Endpoint Id '${id}' does not exist`, op);
  return e;
}

export function modifyVpcEndpoint(c: Caller, id: string, o: { add?: string[]; remove?: string[]; policy?: string; resetPolicy?: boolean }): void {
  const op = 'ModifyVpcEndpoint';
  authorize(c, 'ec2:ModifyVpcEndpoint', op);
  const e = endpointOf(c, id, op);
  checkPolicy(o.policy, op);
  const gone = (o.remove ?? []).map((t) => rtOf(c, t, op));
  addRoutes(c, e, o.add ?? [], op);
  for (const rt of gone) rt.routes = rt.routes.filter((r) => r.target !== e.id);
  if (o.resetPolicy) delete e.policy;
  if (o.policy !== undefined) e.policy = o.policy;
}

export function deleteVpcEndpoint(c: Caller, id: string): void {
  const op = 'DeleteVpcEndpoints';
  authorize(c, 'ec2:DeleteVpcEndpoints', op);
  const e = endpointOf(c, id, op);
  for (const rt of c.aws.routeTables) rt.routes = rt.routes.filter((r) => r.target !== e.id);
  c.aws.endpoints = endpointsOf(c.aws).filter((x) => x !== e);
}

/** How an instance reaches S3 in `region`: through an endpoint of its subnet's route table, the internet, or not at all. */
export function s3Path(aws: AwsState, inst: Instance, region: string, port: number, now: number): { via: 'endpoint'; endpoint: VpcEndpoint } | { via: 'internet' } | { reason: string } {
  const target = routeTableFor(aws, inst.subnetId)?.routes.find((r) => r.target.startsWith('vpce-'))?.target;
  const endpoint = region === inst.region ? aws.endpoints?.find((e) => e.id === target) : undefined;
  if (endpoint) {
    const out = inst.sgIds.some((id) => aws.securityGroups.find((g) => g.id === id)?.egress.some((r) => tcpRule(r, port) && r.cidrs.includes('0.0.0.0/0')));
    return out ? { via: 'endpoint', endpoint } : { reason: `no security group rule allows outbound tcp/${port}` };
  }
  const reason = egressPath(aws, inst, now, port);
  return reason ? { reason } : { via: 'internet' };
}

/** Does the endpoint's own policy let this request pass? */
export const endpointAllows = (e: VpcEndpoint, action: string, resource: string): boolean => !e.policy || evaluate([parsePolicy(e.policy)], action, resource, { region: e.region, sourceVpce: e.id, sourceVpc: e.vpcId }) === 'allowed';

export function endpointShape(aws: AwsState, e: VpcEndpoint) {
  return {
    VpcEndpointId: e.id,
    VpcEndpointType: 'Gateway',
    VpcId: e.vpcId,
    ServiceName: e.service,
    State: 'available',
    PolicyDocument: e.policy ?? FULL_ACCESS,
    RouteTableIds: tablesOf(aws, e),
    SubnetIds: [] as string[],
    Groups: [] as string[],
    PrivateDnsEnabled: false,
    RequesterManaged: false,
    NetworkInterfaceIds: [] as string[],
    DnsEntries: [] as string[],
    CreationTimestamp: iso(e.created),
    ...(tagList(e.tags) ? { Tags: tagList(e.tags) } : {}),
    OwnerId: aws.account,
  };
}
