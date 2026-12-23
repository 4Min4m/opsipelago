/** Mock AWS: the aws CLI, public S3 endpoints, and EC2 networking rules for instances. */
import { registerHttpProvider } from '../net';
import type { HttpResult } from '../net';
import type { SimState } from '../state';
import { registerEgressGate, registerMachineGate, worldOf } from '../machines';
import { egressPath, instanceByIp, privatePath } from './vpc';
import { publicRead, WORKSTATION_PUBLIC_IP } from './api';
import { endpointAllows, s3Path } from './endpoints';
import { anonymousRead } from './s3crypt';
import { amazonRootPem } from './acm';
import { resolveHost } from '../netsim/resolve';
import { registerRemoteTls } from '../security/tls';
import './route53';
import { internetPath } from './shapes';
import { albRequest, lbTls } from './elb';
import { reconcileAsgs } from './asg';
import { registerTick } from '../registry';
import { asInstance, dbUp, tidyRds } from './rds';
import './monitor';

export { awsCommand } from './cli';
export { createAwsState } from './api';
export * as awsApi from './api';

const xmlError = (code: string, msg: string, extra = '') =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<Error><Code>${code}</Code><Message>${msg}</Message>${extra}<RequestId>8F2A3B4C5D6E7F80</RequestId><HostId>opsipelago</HostId></Error>`;

// EC2 instances are reachable only through an internet gateway route and an open security group.
// Inside a VPC, another instance reaches it by private IP when a security group allows the source
// (by CIDR or by security group) — the bastion pattern.
registerMachineGate((state, m, port, via, from) => {
  const id = m.machine?.ec2;
  if (!id || !state.aws) return null;
  const inst = state.aws.instances.find((i) => i.id === id);
  if (!inst) return 'timeout';
  if (via === 'private') {
    const src = instanceByIp(state.aws, from);
    return src && src.id !== inst.id && !privatePath(state.aws, src, inst, port) ? null : 'timeout';
  }
  return internetPath(state.aws, inst, port, WORKSTATION_PUBLIC_IP) ? 'timeout' : null;
});

// An RDS DB instance: up only in some statuses, then reached like an instance in its subnet (security
// groups; from the internet only when publicly accessible, through the VPC's internet gateway).
registerMachineGate((state, m, port, via, from) => {
  const id = m.machine?.rds;
  if (!id || !state.aws) return null;
  tidyRds(state, state.aws);
  const db = state.aws.rds?.instances.find((d) => d.id === id && d.machine && state.machines?.[d.machine] === m);
  // Only the database port is exposed (no SSH into a managed database).
  if (!db || !dbUp(db, state.clock) || port !== 5432) return 'timeout';
  const inst = asInstance(state, db);
  const src = instanceByIp(state.aws, from);
  // Inside the VPC the endpoint resolves to the private address (split-horizon DNS), even when public.
  if (src && src.vpcId === db.vpcId) return privatePath(state.aws, src, inst, port) ? 'timeout' : null;
  if (via === 'private') return 'timeout';
  return internetPath(state.aws, inst, port, src ? src.publicIp ?? '' : WORKSTATION_PUBLIC_IP) ? 'timeout' : null;
});

// An instance reaches the internet (package mirrors) through a public IP + internet gateway, or a NAT gateway.
registerEgressGate((m) => {
  const id = m.machine?.ec2;
  const world = worldOf(m);
  const inst = id && world?.aws ? world.aws.instances.find((i) => i.id === id) : undefined;
  if (!inst || !world?.aws) return null;
  return egressPath(world.aws, inst, Math.max(world.clock, m.clock), 80);
});

// Requests to an Application Load Balancer: its DNS name, or any name that resolves to one of its addresses
// (a Route 53 alias, /etc/hosts, `curl --resolve`), from the workstation or from an instance.
registerHttpProvider((state, req, opts): HttpResult | undefined => {
  if (state.context) return undefined;
  const own = req.host.toLowerCase().endsWith('.elb.amazonaws.com');
  const world = state.aws ? state : worldOf(state);
  if (!world?.aws) return own ? { kind: 'error', code: 6, message: `Could not resolve host: ${req.host}` } : undefined;
  if (!own && !world.aws.elb?.lbs.length) return undefined;
  const ip = req.resolved ?? (own ? undefined : resolveHost(state, req.host) ?? undefined);
  if (!own && !ip) return undefined;
  return albRequest(world, req, !!opts.silent, instanceOfMachine(world, state), ip, state);
}, 3);

/** The EC2 instance a machine's state belongs to. */
function instanceOfMachine(world: SimState, m: SimState) {
  const id = m.machine?.ec2;
  return id ? world.aws?.instances.find((i) => i.id === id) : undefined;
}

// `openssl s_client -connect` to a load balancer.
registerRemoteTls((state, host, port, serverName) => {
  const world = state.aws ? state : worldOf(state);
  const ip = world?.aws?.elb?.lbs.length ? resolveHost(state, host) : null;
  const r = world && ip ? lbTls(world, ip, port, serverName, instanceOfMachine(world, state)) : undefined;
  if (!r) return undefined;
  return r.result === 'cert' ? { pem: r.pem, roots: amazonRootPem(world!.clock) } : { failure: r.result };
});

// The Auto Scaling service keeps working between commands (instances come and go as time passes).
registerTick((state) => {
  const world = state.aws ? state : worldOf(state);
  if (world?.aws) reconcileAsgs(world);
});

registerHttpProvider((state, req): HttpResult | undefined => {
  if (state.context) return undefined;
  // "What is my public IP?" services (for /32 security-group rules).
  if (['checkip.amazonaws.com', 'ifconfig.me', 'api.ipify.org', 'icanhazip.com'].includes(req.host)) {
    return { kind: 'response', res: { status: 200, body: WORKSTATION_PUBLIC_IP + '\n', headers: { 'Content-Type': 'text/plain' } } };
  }
  const world = state.aws ? state : worldOf(state);
  const aws = world?.aws;
  if (!world || !aws) return undefined;
  // https://BUCKET.s3.amazonaws.com/KEY, https://BUCKET.s3.REGION.amazonaws.com/KEY, http://BUCKET.s3-website-REGION.amazonaws.com/
  const m = /^([a-z0-9.-]+)\.s3(?:[.-](website)?-?([a-z0-9-]+))?\.amazonaws\.com$/.exec(req.host);
  if (!m) return undefined;
  const [, name, website, region] = m;
  const b = aws.buckets[name];
  const key = decodeURIComponent(req.path.replace(/^\//, ''));
  const headers = { 'Content-Type': 'application/xml', Server: 'AmazonS3' };
  // An instance needs a way to S3: an internet route, or a gateway endpoint in its subnet's route table.
  const inst = instanceOfMachine(world, state);
  const path = inst ? s3Path(aws, inst, website ? '' : (region ?? b?.region ?? inst.region), req.port, world.clock) : undefined;
  if (path && 'reason' in path) return { kind: 'error', code: 28, message: `Failed to connect to ${req.host} port ${req.port} after 130000 ms: Couldn't connect to server` };
  const endpoint = path?.via === 'endpoint' ? path.endpoint : undefined;
  if (website) {
    if (!b) return { kind: 'response', res: { status: 404, body: `<html>\n<head><title>404 Not Found</title></head>\n<body>\n<h1>404 Not Found</h1>\n<ul>\n<li>Code: NoSuchBucket</li>\n<li>Message: The specified bucket does not exist</li>\n<li>BucketName: ${name}</li>\n</ul>\n</body>\n</html>\n`, headers: { 'Content-Type': 'text/html', Server: 'AmazonS3' } } };
    if (!b.website || (region && region !== b.region)) return { kind: 'response', res: { status: 404, body: `<html>\n<head><title>404 Not Found</title></head>\n<body>\n<h1>404 Not Found</h1>\n<ul>\n<li>Code: NoSuchWebsiteConfiguration</li>\n<li>Message: The specified bucket does not have a website configuration</li>\n<li>BucketName: ${name}</li>\n</ul>\n</body>\n</html>\n`, headers: { 'Content-Type': 'text/html', Server: 'AmazonS3' } } };
    if (!publicRead(b)) return { kind: 'response', res: { status: 403, body: `<html>\n<head><title>403 Forbidden</title></head>\n<body>\n<h1>403 Forbidden</h1>\n<ul>\n<li>Code: AccessDenied</li>\n<li>Message: Access Denied</li>\n</ul>\n</body>\n</html>\n`, headers: { 'Content-Type': 'text/html', Server: 'AmazonS3' } } };
    const k = !key || key.endsWith('/') ? key + b.website.index : key;
    const o = b.objects[k] ?? b.objects[k + '/' + b.website.index];
    if (o) return { kind: 'response', res: { status: 200, body: o.body, headers: { 'Content-Type': o.contentType ?? 'text/html', Server: 'AmazonS3', ETag: `"${o.etag}"` } } };
    const err = b.website.error ? b.objects[b.website.error] : undefined;
    if (err) return { kind: 'response', res: { status: 404, body: err.body, headers: { 'Content-Type': 'text/html', Server: 'AmazonS3' } } };
    return { kind: 'response', res: { status: 404, body: `<html>\n<head><title>404 Not Found</title></head>\n<body>\n<h1>404 Not Found</h1>\n<ul>\n<li>Code: NoSuchKey</li>\n<li>Message: The specified key does not exist.</li>\n<li>Key: ${k}</li>\n</ul>\n</body>\n</html>\n`, headers: { 'Content-Type': 'text/html', Server: 'AmazonS3' } } };
  }
  if (!b) return { kind: 'response', res: { status: 404, body: xmlError('NoSuchBucket', 'The specified bucket does not exist', `<BucketName>${name}</BucketName>`), headers } };
  if (!anonymousRead(b, key, endpoint && { vpceId: endpoint.id, vpcId: endpoint.vpcId }) || (endpoint && !endpointAllows(endpoint, 's3:GetObject', `arn:aws:s3:::${name}/${key}`))) return { kind: 'response', res: { status: 403, body: xmlError('AccessDenied', 'Access Denied'), headers } };
  const o = b.objects[key];
  if (!o) return { kind: 'response', res: { status: 404, body: xmlError('NoSuchKey', 'The specified key does not exist.', `<Key>${key}</Key>`), headers } };
  // Only a signed request can ask KMS for the key.
  if (o.kmsKey) return { kind: 'response', res: { status: 400, body: xmlError('InvalidArgument', 'Requests specifying Server Side Encryption with AWS KMS managed keys require AWS Signature Version 4.', '<ArgumentName>Authorization</ArgumentName><ArgumentValue>null</ArgumentValue>'), headers } };
  return { kind: 'response', res: { status: 200, body: o.body, headers: { 'Content-Type': o.contentType ?? 'binary/octet-stream', Server: 'AmazonS3', ETag: `"${o.etag}"` } } };
}, 4);
