/**
 * Elastic Load Balancing v2 — Application Load Balancers: load balancers in two or more subnets,
 * target groups with health checks, listeners with default actions and rules. Target health is computed
 * on demand from the live world (the instance runs, the security groups let the load balancer in, a
 * service answers the health check path with a matching code), so a fix shows at once. Requests through
 * the load balancer's DNS name go round robin to healthy targets (`albRequest`).
 */
import type { HttpResult, Request } from '../net';
import type { SimState } from '../state';
import { answerOnMachine } from '../systemd';
import { authorize, AwsError, type Caller, inCidr, ipToNum, newId, numToIp, subnetOf, vpcOf, WORKSTATION_PUBLIC_IP } from './api';
import { closeLoadBalancer } from './costs';
import { amazonRootPem, certStatus, type Certificate, settleAcm } from './acm';
import { hostMatches, unpem, verifyCert, curlTlsMessage, type Cert } from '../security/tls';
import { hash32 } from '../security/acmeca';
import { iso, tagList } from './shapes';
import type { AwsState, Instance, SecurityGroup, Tags } from './types';
import { defaultRoute, tcpRule } from './vpc';

export interface HealthCheck {
  enabled: boolean;
  path: string;
  /** `traffic-port` or a port number. */
  port: string;
  protocol: 'HTTP';
  interval: number;
  timeout: number;
  healthy: number;
  unhealthy: number;
  /** HTTP codes: `200`, `200,302` or `200-299`. */
  matcher: string;
}

export interface Target {
  id: string;
  port: number;
  registered: number;
  /** Deregistered: draining until `deregistered + deregistration delay`. */
  deregistered?: number;
}

export interface TargetGroup {
  arn: string;
  name: string;
  protocol: 'HTTP';
  port: number;
  vpcId: string;
  health: HealthCheck;
  targets: Target[];
  /** Deregistration delay (connection draining), seconds. */
  deregDelay: number;
  created: number;
  tags: Tags;
  region: string;
  /** Round-robin position (not part of the API). */
  rr?: number;
}

export interface Condition {
  field: 'path-pattern' | 'host-header';
  values: string[];
}

export interface Action {
  type: 'forward' | 'fixed-response' | 'redirect';
  targetGroupArn?: string;
  /** Redirect: parts left out keep the request's own (`#{host}`, `#{path}`...). */
  redirect?: { protocol?: string; port?: string; host?: string; path?: string; query?: string; statusCode: string };
  fixed?: { statusCode: string; contentType?: string; body?: string };
}

export interface Rule {
  arn: string;
  priority: number;
  conditions: Condition[];
  actions: Action[];
}

export interface Listener {
  arn: string;
  lbArn: string;
  port: number;
  protocol: 'HTTP' | 'HTTPS';
  /** HTTPS: ACM certificate ARNs, the default one first; the others are picked by the name asked for (SNI). */
  certificates?: string[];
  sslPolicy?: string;
  defaultActions: Action[];
  rules: Rule[];
}

export interface LoadBalancer {
  arn: string;
  name: string;
  dnsName: string;
  scheme: 'internet-facing' | 'internal';
  subnets: string[];
  sgIds: string[];
  vpcId: string;
  created: number;
  tags: Tags;
  region: string;
}

export interface ElbState {
  lbs: LoadBalancer[];
  tgs: TargetGroup[];
  listeners: Listener[];
}

/** A new Application Load Balancer is `provisioning` for its first two minutes. */
export const LB_PROVISION_MS = 120_000;

export const elbOf = (aws: AwsState): ElbState => (aws.elb ??= { lbs: [], tgs: [], listeners: [] });

export const lbState = (lb: LoadBalancer, now: number): 'provisioning' | 'active' => (now - lb.created >= LB_PROVISION_MS ? 'active' : 'provisioning');

const suffix = (aws: AwsState) => newId(aws, 'x', 17).slice(3);

const notFound = (code: string, msg: string, op: string) => new AwsError(code, msg, op);

// ------------------------------------------------------------------ load balancers

export interface CreateLbOptions {
  name: string;
  subnets: string[];
  sgIds?: string[];
  scheme?: string;
  type?: string;
  tags?: Tags;
}

export function createLoadBalancer(c: Caller, o: CreateLbOptions): LoadBalancer {
  const op = 'CreateLoadBalancer';
  authorize(c, 'elasticloadbalancing:CreateLoadBalancer', op);
  const elb = elbOf(c.aws);
  if ((o.type ?? 'application') !== 'application') throw new AwsError('ValidationError', `opsipelago: ${o.type} load balancers are not simulated (application only)`, op);
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,30}[a-zA-Z0-9])?$/.test(o.name) || o.name.startsWith('internal-')) {
    if (o.name.length > 32) throw new AwsError('ValidationError', "LoadBalancer name cannot be longer than '32' characters", op);
    throw new AwsError('ValidationError', `Load balancer name '${o.name}' cannot begin or end with '-', must contain only alphanumeric characters or hyphens, and cannot begin with 'internal-'`, op);
  }
  if (elb.lbs.some((l) => l.name === o.name && l.region === c.region)) throw new AwsError('DuplicateLoadBalancerName', `A load balancer with the same name '${o.name}' exists, but with different settings`, op);
  const scheme = (o.scheme ?? 'internet-facing') as LoadBalancer['scheme'];
  if (scheme !== 'internet-facing' && scheme !== 'internal') throw new AwsError('ValidationError', `'${o.scheme}' is not a valid scheme`, op);
  const subnets = o.subnets.map((id) => subnetOf(c, id, op));
  if (!subnets.length) throw new AwsError('ValidationError', 'At least two subnets in two different Availability Zones must be specified', op);
  const vpcId = subnets[0].vpcId;
  if (subnets.some((s) => s.vpcId !== vpcId)) throw new AwsError('InvalidConfigurationRequest', 'All subnets must belong to the same VPC', op);
  if (new Set(subnets.map((s) => s.az)).size < 2) throw new AwsError('ValidationError', 'At least two subnets in two different Availability Zones must be specified', op);
  if (new Set(subnets.map((s) => s.az)).size !== subnets.length) throw new AwsError('InvalidConfigurationRequest', 'A load balancer cannot be attached to multiple subnets in the same Availability Zone', op);
  if (scheme === 'internet-facing' && !c.aws.igws.some((g) => g.vpcId === vpcId)) throw new AwsError('InvalidSubnet', `VPC ${vpcId} has no internet gateway`, op);
  const sgIds = (o.sgIds?.length ? o.sgIds : [c.aws.securityGroups.find((g) => g.vpcId === vpcId && g.name === 'default')?.id ?? '']).map((id) => {
    const g = c.aws.securityGroups.find((x) => x.id === id && x.region === c.region);
    if (!g) throw new AwsError('InvalidSecurityGroup', `Security group '${id}' does not exist`, op);
    if (g.vpcId !== vpcId) throw new AwsError('InvalidConfigurationRequest', `Security group '${id}' does not belong to VPC '${vpcId}'`, op);
    return g.id;
  });
  const id = suffix(c.aws).slice(0, 16);
  const digits = String(1000000000 + (parseInt(id.slice(0, 8), 16) % 899999999));
  const dnsName = `${scheme === 'internal' ? 'internal-' : ''}${o.name}-${digits}.${c.region}.elb.amazonaws.com`;
  const lb: LoadBalancer = { arn: `arn:aws:elasticloadbalancing:${c.region}:${c.aws.account}:loadbalancer/app/${o.name}/${id}`, name: o.name, dnsName, scheme, subnets: subnets.map((s) => s.id), sgIds, vpcId, created: c.state.clock, tags: { ...(o.tags ?? {}) }, region: c.region };
  elb.lbs.push(lb);
  return lb;
}

export function lbOf(c: Caller, ref: string, op: string): LoadBalancer {
  const lb = elbOf(c.aws).lbs.find((l) => (l.arn === ref || l.name === ref) && l.region === c.region);
  if (!lb) throw notFound('LoadBalancerNotFound', ref.startsWith('arn:') ? `Load balancer '${ref}' not found` : `Load balancers '[${ref}]' not found`, op);
  return lb;
}

export function deleteLoadBalancer(c: Caller, arn: string): void {
  const op = 'DeleteLoadBalancer';
  authorize(c, 'elasticloadbalancing:DeleteLoadBalancer', op, arn);
  const elb = elbOf(c.aws);
  const lb = elb.lbs.find((l) => l.arn === arn);
  // Deleting a load balancer that doesn't exist succeeds (the API is idempotent).
  if (!lb) return;
  closeLoadBalancer(c.aws, lb, c.state.clock);
  elb.lbs = elb.lbs.filter((l) => l !== lb);
  elb.listeners = elb.listeners.filter((l) => l.lbArn !== arn);
}

export function setSecurityGroups(c: Caller, arn: string, sgIds: string[]): LoadBalancer {
  const op = 'SetSecurityGroups';
  authorize(c, 'elasticloadbalancing:SetSecurityGroups', op, arn);
  const lb = lbOf(c, arn, op);
  for (const id of sgIds) {
    const g = c.aws.securityGroups.find((x) => x.id === id);
    if (!g) throw new AwsError('InvalidSecurityGroup', `Security group '${id}' does not exist`, op);
    if (g.vpcId !== lb.vpcId) throw new AwsError('InvalidConfigurationRequest', `Security group '${id}' does not belong to VPC '${lb.vpcId}'`, op);
  }
  lb.sgIds = [...sgIds];
  return lb;
}

/** The private address of the load balancer's node in a subnet (where its health checks and requests come from). */
export function nodeIp(aws: AwsState, lb: LoadBalancer, subnetId: string): string {
  const s = aws.subnets.find((x) => x.id === subnetId);
  if (!s) return '0.0.0.0';
  return numToIp(ipToNum(s.cidr.split('/')[0]) + 240 + (lb.name.length % 10));
}

// ------------------------------------------------------------------ target groups

export interface TgOptions {
  name: string;
  protocol?: string;
  port?: number;
  vpcId?: string;
  targetType?: string;
  health?: Partial<HealthCheck>;
  deregDelay?: number;
  tags?: Tags;
}

/** API defaults (the console and Terraform use others: 3/3). */
export const DEFAULT_HEALTH: HealthCheck = { enabled: true, path: '/', port: 'traffic-port', protocol: 'HTTP', interval: 30, timeout: 5, healthy: 5, unhealthy: 2, matcher: '200' };

export function validateHealth(h: HealthCheck, op: string): void {
  if (h.interval < 5 || h.interval > 300) throw new AwsError('ValidationError', `Health check interval '${h.interval}' must be between 5 and 300`, op);
  if (h.timeout < 2 || h.timeout > 120) throw new AwsError('ValidationError', `Health check timeout '${h.timeout}' must be between 2 and 120`, op);
  if (h.timeout >= h.interval) throw new AwsError('ValidationError', 'Health check interval must be greater than the timeout.', op);
  for (const [k, v] of [['Healthy', h.healthy], ['Unhealthy', h.unhealthy]] as const) {
    if (v < 2 || v > 10) throw new AwsError('ValidationError', `${k} threshold count '${v}' must be between 2 and 10`, op);
  }
  if (!h.path.startsWith('/')) throw new AwsError('ValidationError', "Health check path must begin with a '/' character", op);
  if (!/^\d{3}(?:-\d{3}|(?:,\d{3})*)$/.test(h.matcher)) throw new AwsError('ValidationError', `Invalid matcher '${h.matcher}'`, op);
}

export function createTargetGroup(c: Caller, o: TgOptions): TargetGroup {
  const op = 'CreateTargetGroup';
  authorize(c, 'elasticloadbalancing:CreateTargetGroup', op);
  if ((o.targetType ?? 'instance') !== 'instance') throw new AwsError('ValidationError', `opsipelago: target type '${o.targetType}' is not simulated (instance only)`, op);
  if ((o.protocol ?? 'HTTP') !== 'HTTP') throw new AwsError('ValidationError', `opsipelago: protocol '${o.protocol}' is not simulated for target groups (HTTP only)`, op);
  if (!o.port) throw new AwsError('ValidationError', "A port must be specified", op);
  if (!o.vpcId) throw new AwsError('ValidationError', 'A VPC ID must be specified', op);
  vpcOf(c, o.vpcId, op);
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,30}[a-zA-Z0-9])?$/.test(o.name)) throw new AwsError('ValidationError', `Target group name '${o.name}' can only contain characters that are alphanumeric characters or hyphens(-)`, op);
  const health = { ...DEFAULT_HEALTH, ...o.health };
  validateHealth(health, op);
  const elb = elbOf(c.aws);
  const same = elb.tgs.find((t) => t.name === o.name && t.region === c.region);
  if (same) {
    if (same.port === o.port && same.vpcId === o.vpcId && JSON.stringify(same.health) === JSON.stringify(health)) return same;
    throw new AwsError('DuplicateTargetGroupName', `A target group with the same name '${o.name}' exists, but with different settings`, op);
  }
  const id = suffix(c.aws).slice(0, 16);
  const tg: TargetGroup = { arn: `arn:aws:elasticloadbalancing:${c.region}:${c.aws.account}:targetgroup/${o.name}/${id}`, name: o.name, protocol: 'HTTP', port: o.port, vpcId: o.vpcId, health, targets: [], deregDelay: o.deregDelay ?? 300, created: c.state.clock, tags: { ...(o.tags ?? {}) }, region: c.region };
  elb.tgs.push(tg);
  return tg;
}

export function tgOf(c: Caller, ref: string, op: string): TargetGroup {
  const tg = elbOf(c.aws).tgs.find((t) => (t.arn === ref || t.name === ref) && t.region === c.region);
  if (!tg) throw notFound('TargetGroupNotFound', ref.startsWith('arn:') ? `Target groups '[${ref}]' not found` : `One or more target groups not found`, op);
  return tg;
}

export function modifyTargetGroup(c: Caller, arn: string, h: Partial<HealthCheck>): TargetGroup {
  const op = 'ModifyTargetGroup';
  authorize(c, 'elasticloadbalancing:ModifyTargetGroup', op, arn);
  const tg = tgOf(c, arn, op);
  const next = { ...tg.health, ...h };
  validateHealth(next, op);
  tg.health = next;
  return tg;
}

/** Load balancers whose listeners send traffic to the target group. */
export function lbsOfTg(aws: AwsState, tgArn: string): LoadBalancer[] {
  const elb = elbOf(aws);
  const uses = (a: Action[]) => a.some((x) => x.type === 'forward' && x.targetGroupArn === tgArn);
  const arns = new Set(elb.listeners.filter((l) => uses(l.defaultActions) || l.rules.some((r) => uses(r.actions))).map((l) => l.lbArn));
  return elb.lbs.filter((l) => arns.has(l.arn));
}

export function deleteTargetGroup(c: Caller, arn: string): void {
  const op = 'DeleteTargetGroup';
  authorize(c, 'elasticloadbalancing:DeleteTargetGroup', op, arn);
  const elb = elbOf(c.aws);
  if (!elb.tgs.some((t) => t.arn === arn)) return;
  if (lbsOfTg(c.aws, arn).length) throw new AwsError('ResourceInUse', `Target group '${arn}' is currently in use by a listener or a rule`, op);
  if ((c.aws.asgs ?? []).some((g) => g.targetGroups.includes(arn))) throw new AwsError('ResourceInUse', `Target group '${arn}' is currently in use by an auto scaling group`, op);
  elb.tgs = elb.tgs.filter((t) => t.arn !== arn);
}

/** Forget targets that finished draining. */
function tidy(tg: TargetGroup, now: number): void {
  tg.targets = tg.targets.filter((t) => t.deregistered === undefined || now - t.deregistered < tg.deregDelay * 1000);
}

export function registerTargets(c: Caller, arn: string, targets: { id: string; port?: number }[], op = 'RegisterTargets'): void {
  authorize(c, 'elasticloadbalancing:RegisterTargets', op, arn);
  const tg = tgOf(c, arn, op);
  tidy(tg, c.state.clock);
  const bad = targets.filter((t) => {
    const i = c.aws.instances.find((x) => x.id === t.id);
    return !i || (i.state !== 'running' && i.state !== 'pending');
  });
  if (bad.length) {
    const missing = bad.find((t) => !c.aws.instances.some((x) => x.id === t.id));
    if (missing) throw new AwsError('InvalidTarget', `The following targets are not valid instances: '${missing.id}'`, op);
    throw new AwsError('InvalidTarget', `The following targets are not in a running state and cannot be registered: ${bad.map((t) => `'${t.id}'`).join(', ')}`, op);
  }
  const other = targets.filter((t) => c.aws.instances.find((x) => x.id === t.id)!.vpcId !== tg.vpcId);
  if (other.length) throw new AwsError('InvalidTarget', `The following targets are not in the target group VPC '${tg.vpcId}': ${other.map((t) => `'${t.id}'`).join(', ')}`, op);
  for (const t of targets) {
    const port = t.port ?? tg.port;
    const existing = tg.targets.find((x) => x.id === t.id && x.port === port);
    if (existing && existing.deregistered === undefined) continue;
    tg.targets = tg.targets.filter((x) => x !== existing);
    tg.targets.push({ id: t.id, port, registered: c.state.clock });
  }
}

export function deregisterTargets(c: Caller, arn: string, targets: { id: string; port?: number }[], op = 'DeregisterTargets'): void {
  authorize(c, 'elasticloadbalancing:DeregisterTargets', op, arn);
  const tg = tgOf(c, arn, op);
  for (const t of targets) {
    const hit = tg.targets.find((x) => x.id === t.id && (t.port === undefined || x.port === t.port) && x.deregistered === undefined);
    if (!hit) throw new AwsError('InvalidTarget', `The following targets are not registered in target group '${tg.arn}': '${t.id}'`, op);
    hit.deregistered = c.state.clock;
  }
}

// ------------------------------------------------------------------ listeners and rules

function checkActions(c: Caller, lb: LoadBalancer, actions: Action[], op: string): void {
  if (!actions.length) throw new AwsError('ValidationError', 'At least one action must be specified', op);
  for (const a of actions) {
    if (a.type === 'forward') {
      const tg = tgOf(c, a.targetGroupArn ?? '', op);
      if (tg.vpcId !== lb.vpcId) throw new AwsError('ValidationError', `The VPC ID '${tg.vpcId}' of target group '${tg.arn}' does not match the VPC ID '${lb.vpcId}' of load balancer '${lb.arn}'`, op);
      const others = lbsOfTg(c.aws, tg.arn).filter((x) => x.arn !== lb.arn);
      if (others.length) throw new AwsError('TargetGroupAssociationLimit', `The following target groups cannot be associated with more than one load balancer: ${tg.arn}`, op);
    } else if (a.type === 'fixed-response') {
      if (!/^[2-5]\d\d$/.test(a.fixed?.statusCode ?? '')) throw new AwsError('ValidationError', '1 validation error detected: Value null at \'defaultActions.1.member.fixedResponseConfig.statusCode\' failed to satisfy constraint: Member must not be null', op);
    } else if (a.type === 'redirect') {
      const r = a.redirect;
      if (!/^HTTP_30[12]$/.test(r?.statusCode ?? '')) throw new AwsError('ValidationError', `1 validation error detected: Value '${r?.statusCode ?? ''}' at 'defaultActions.1.member.redirectConfig.statusCode' failed to satisfy constraint: Member must satisfy enum value set: [HTTP_301, HTTP_302]`, op);
      if (r!.protocol && !/^(HTTPS?|#\{protocol\})$/.test(r!.protocol)) throw new AwsError('ValidationError', `1 validation error detected: Value '${r!.protocol}' at 'defaultActions.1.member.redirectConfig.protocol' failed to satisfy constraint: Member must satisfy regular expression pattern: ^(HTTPS?|#\\{protocol\\})$`, op);
      const own = (v: string | undefined, k: string) => !v || v === `#{${k}}`;
      if (own(r!.protocol, 'protocol') && own(r!.port, 'port') && own(r!.host, 'host') && (own(r!.path, 'path') || r!.path === '/#{path}')) throw new AwsError('InvalidLoadBalancerAction', 'The redirect action is not valid. At least one of the following must be modified to avoid a redirect loop: protocol, host, port or path', op);
    } else {
      throw new AwsError('ValidationError', `opsipelago: action type '${(a as Action).type}' is not simulated (forward, redirect, fixed-response)`, op);
    }
  }
}

export const SSL_POLICIES = ['ELBSecurityPolicy-2016-08', 'ELBSecurityPolicy-TLS13-1-2-2021-06', 'ELBSecurityPolicy-TLS13-1-2-Res-2021-06', 'ELBSecurityPolicy-TLS13-1-3-2021-06', 'ELBSecurityPolicy-FS-1-2-Res-2020-10', 'ELBSecurityPolicy-TLS-1-2-2017-01'];

export interface TlsOptions {
  certificates?: string[];
  sslPolicy?: string;
}

/** A certificate a listener may use: in this Region, and issued. */
function usableCert(c: Caller, arn: string, op: string): void {
  settleAcm(c.state, c.aws);
  const cert = c.aws.acm?.certs.find((x) => x.arn === arn);
  if (!cert || cert.region !== c.region) throw new AwsError('CertificateNotFound', `Certificate '${arn}' not found`, op);
  if (certStatus(cert, c.state.clock) !== 'ISSUED') throw new AwsError('UnsupportedCertificate', `The certificate '${arn}' must have a fully-qualified domain name, a supported signature, and a supported key size.`, op);
}

function checkPolicyName(name: string | undefined, op: string): void {
  if (name !== undefined && !SSL_POLICIES.includes(name)) throw new AwsError('SSLPolicyNotFound', `SSL policy '${name}' not found`, op);
}

export function createListener(c: Caller, lbArn: string, protocol: string, port: number, actions: Action[], tls: TlsOptions = {}): Listener {
  const op = 'CreateListener';
  authorize(c, 'elasticloadbalancing:CreateListener', op, lbArn);
  const lb = lbOf(c, lbArn, op);
  if (protocol !== 'HTTP' && protocol !== 'HTTPS') throw new AwsError('ValidationError', `Listener protocol '${protocol}' must be one of 'HTTPS, HTTP'`, op);
  if (!(port >= 1 && port <= 65535)) throw new AwsError('ValidationError', `Listener port '${port}' must be between 1 and 65535`, op);
  const elb = elbOf(c.aws);
  if (elb.listeners.some((l) => l.lbArn === lb.arn && l.port === port)) throw new AwsError('DuplicateListener', 'A listener already exists on this port for this load balancer', op);
  if (protocol === 'HTTPS') {
    if (!tls.certificates?.length) throw new AwsError('ValidationError', 'A certificate must be specified for HTTPS listeners', op);
    if (tls.certificates.length > 1) throw new AwsError('ValidationError', 'Only one certificate can be specified as the default certificate (add others with add-listener-certificates)', op);
    checkPolicyName(tls.sslPolicy, op);
    usableCert(c, tls.certificates[0], op);
  } else if (tls.certificates?.length || tls.sslPolicy) throw new AwsError('ValidationError', `A ${tls.certificates?.length ? 'certificate' : 'security policy'} cannot be specified for HTTP listeners`, op);
  checkActions(c, lb, actions, op);
  const l: Listener = { arn: `${lb.arn.replace(':loadbalancer/', ':listener/')}/${suffix(c.aws).slice(0, 16)}`, lbArn: lb.arn, port, protocol, ...(protocol === 'HTTPS' ? { certificates: [...tls.certificates!], sslPolicy: tls.sslPolicy ?? SSL_POLICIES[0] } : {}), defaultActions: actions, rules: [] };
  elb.listeners.push(l);
  return l;
}

export function listenerOf(c: Caller, arn: string, op: string): Listener {
  const l = elbOf(c.aws).listeners.find((x) => x.arn === arn);
  if (!l) throw notFound('ListenerNotFound', 'One or more listeners not found', op);
  return l;
}

export function modifyListener(c: Caller, arn: string, actions: Action[] | undefined, port?: number, o: TlsOptions & { protocol?: string } = {}): Listener {
  const op = 'ModifyListener';
  authorize(c, 'elasticloadbalancing:ModifyListener', op, arn);
  const l = listenerOf(c, arn, op);
  const lb = lbOf(c, l.lbArn, op);
  const protocol = o.protocol ?? l.protocol;
  if (protocol !== 'HTTP' && protocol !== 'HTTPS') throw new AwsError('ValidationError', `Listener protocol '${protocol}' must be one of 'HTTPS, HTTP'`, op);
  if (protocol === 'HTTP' && (o.certificates?.length || o.sslPolicy)) throw new AwsError('ValidationError', `A ${o.certificates?.length ? 'certificate' : 'security policy'} cannot be specified for HTTP listeners`, op);
  if (protocol === 'HTTPS' && !o.certificates?.length && !l.certificates?.length) throw new AwsError('ValidationError', 'A certificate must be specified for HTTPS listeners', op);
  checkPolicyName(o.sslPolicy, op);
  if (o.certificates?.length) usableCert(c, o.certificates[0], op);
  if (actions) {
    checkActions(c, lb, actions, op);
    l.defaultActions = actions;
  }
  if (port !== undefined) {
    if (elbOf(c.aws).listeners.some((x) => x !== l && x.lbArn === l.lbArn && x.port === port)) throw new AwsError('DuplicateListener', 'A listener already exists on this port for this load balancer', op);
    l.port = port;
  }
  l.protocol = protocol;
  if (protocol === 'HTTP') {
    delete l.certificates;
    delete l.sslPolicy;
  } else {
    // A new default certificate replaces the old default; the certificates added for SNI stay.
    if (o.certificates?.length) l.certificates = [o.certificates[0], ...(l.certificates ?? []).slice(1).filter((a) => a !== o.certificates![0])];
    l.sslPolicy = o.sslPolicy ?? l.sslPolicy ?? SSL_POLICIES[0];
  }
  return l;
}

/** More certificates on an HTTPS listener: the client's server name (SNI) picks one. */
export function addListenerCertificates(c: Caller, arn: string, certs: string[]): string[] {
  const op = 'AddListenerCertificates';
  authorize(c, 'elasticloadbalancing:AddListenerCertificates', op, arn);
  const l = listenerOf(c, arn, op);
  if (l.protocol !== 'HTTPS') throw new AwsError('ValidationError', 'Certificates can only be added to HTTPS listeners', op);
  for (const a of certs) usableCert(c, a, op);
  l.certificates = [...new Set([...(l.certificates ?? []), ...certs])];
  return certs;
}

export function removeListenerCertificates(c: Caller, arn: string, certs: string[]): void {
  const op = 'RemoveListenerCertificates';
  authorize(c, 'elasticloadbalancing:RemoveListenerCertificates', op, arn);
  const l = listenerOf(c, arn, op);
  if (certs.includes(l.certificates?.[0] ?? '')) throw new AwsError('OperationNotPermitted', 'Default certificate cannot be removed', op);
  l.certificates = l.certificates?.filter((a) => !certs.includes(a));
}

export function deleteListener(c: Caller, arn: string): void {
  const op = 'DeleteListener';
  authorize(c, 'elasticloadbalancing:DeleteListener', op, arn);
  listenerOf(c, arn, op);
  const elb = elbOf(c.aws);
  elb.listeners = elb.listeners.filter((l) => l.arn !== arn);
}

export function createRule(c: Caller, listenerArn: string, priority: number, conditions: Condition[], actions: Action[]): Rule {
  const op = 'CreateRule';
  authorize(c, 'elasticloadbalancing:CreateRule', op, listenerArn);
  const l = listenerOf(c, listenerArn, op);
  if (!(priority >= 1 && priority <= 50000)) throw new AwsError('ValidationError', `Priority '${priority}' must be between 1 and 50000`, op);
  if (l.rules.some((r) => r.priority === priority)) throw new AwsError('PriorityInUse', `Priority '${priority}' is currently in use`, op);
  if (!conditions.length) throw new AwsError('ValidationError', 'A rule must have at least one condition', op);
  for (const cond of conditions) {
    if (cond.field !== 'path-pattern' && cond.field !== 'host-header') throw new AwsError('ValidationError', `opsipelago: condition field '${cond.field}' is not simulated (path-pattern, host-header)`, op);
    if (!cond.values.length) throw new AwsError('ValidationError', `A condition value must be specified for field '${cond.field}'`, op);
  }
  checkActions(c, lbOf(c, l.lbArn, op), actions, op);
  const r: Rule = { arn: `${l.arn.replace(':listener/', ':listener-rule/')}/${suffix(c.aws).slice(0, 16)}`, priority, conditions, actions };
  l.rules.push(r);
  l.rules.sort((a, b) => a.priority - b.priority);
  return r;
}

export function deleteRule(c: Caller, arn: string): void {
  const op = 'DeleteRule';
  authorize(c, 'elasticloadbalancing:DeleteRule', op, arn);
  const l = elbOf(c.aws).listeners.find((x) => x.rules.some((r) => r.arn === arn));
  if (!l) throw notFound('RuleNotFound', 'One or more rules not found', op);
  l.rules = l.rules.filter((r) => r.arn !== arn);
}

// ------------------------------------------------------------------ health

export interface Health {
  state: 'initial' | 'healthy' | 'unhealthy' | 'unused' | 'draining' | 'unavailable';
  reason?: string;
  description?: string;
}

const allowsFrom = (aws: AwsState, sgIds: string[], port: number, ips: string[], fromSgs: string[]) =>
  sgIds.some((id) => aws.securityGroups.find((g) => g.id === id)?.ingress.some((r) => tcpRule(r, port) && (r.cidrs.some((cidr) => ips.some((ip) => inCidr(ip, cidr))) || r.groups.some((g) => fromSgs.includes(g)))));

const allowsTo = (g: SecurityGroup | undefined, port: number, ip: string, sgIds: string[]) =>
  !!g?.egress.some((r) => tcpRule(r, port) && (r.cidrs.some((cidr) => inCidr(ip, cidr)) || r.groups.some((x) => sgIds.includes(x))));

type Hop = { kind: 'ok'; res: HttpResult } | { kind: 'timeout' } | { kind: 'refused' };

/** The load balancer opens tcp/`port` to the instance and sends the request. */
function hop(world: SimState, lb: LoadBalancer, inst: Instance, port: number, req: Request): Hop {
  const aws = world.aws!;
  const ips = lb.subnets.map((s) => nodeIp(aws, lb, s));
  if (!lb.sgIds.some((id) => allowsTo(aws.securityGroups.find((g) => g.id === id), port, inst.privateIp, inst.sgIds))) return { kind: 'timeout' };
  if (!allowsFrom(aws, inst.sgIds, port, ips, lb.sgIds)) return { kind: 'timeout' };
  const m = world.machines?.[inst.machine];
  if (!m?.machine?.up) return { kind: 'timeout' };
  if (!m.processes.some((p) => p.ports?.includes(port))) return { kind: 'refused' };
  const res = answerOnMachine(m, port, req.path, req);
  return res ? { kind: 'ok', res } : { kind: 'refused' };
}

function codeMatches(matcher: string, status: number): boolean {
  return matcher.split(',').some((part) => {
    const [a, b] = part.split('-').map(Number);
    return b === undefined ? status === a : status >= a && status <= b;
  });
}

/** The health of one registered target, as `describe-target-health` reports it now. */
export function targetHealth(world: SimState, tg: TargetGroup, t: Target): Health {
  const aws = world.aws!;
  const now = world.clock;
  if (t.deregistered !== undefined) return { state: 'draining', reason: 'Target.DeregistrationInProgress', description: 'Target deregistration is in progress' };
  const inst = aws.instances.find((i) => i.id === t.id);
  const live = inst && (inst.state === 'running' || (inst.state === 'pending' && now > inst.launched));
  if (!inst || !live) {
    const st = !inst ? 'terminated' : inst.state === 'shutting-down' ? 'terminated' : inst.state === 'stopping' ? 'stopped' : inst.state;
    return { state: 'unused', reason: 'Target.InvalidState', description: `Target is in the ${st} state` };
  }
  const lbs = lbsOfTg(aws, tg.arn);
  if (!lbs.length) return { state: 'unused', reason: 'Target.NotInUse', description: 'Target group is not configured to receive traffic from the load balancer' };
  const lb = lbs[0];
  if (lbState(lb, now) !== 'active') return { state: 'initial', reason: 'Elb.RegistrationInProgress', description: 'Target registration is in progress' };
  if (!tg.health.enabled) return { state: 'unavailable', reason: 'Target.HealthCheckDisabled', description: 'Health checks are disabled' };
  const start = Math.max(t.registered, lb.created + LB_PROVISION_MS, inst.since);
  const elapsed = (now - start) / 1000;
  const port = tg.health.port === 'traffic-port' ? t.port : Number(tg.health.port);
  const probe = hop(world, lb, inst, port, { key: `http://${inst.privateIp}:${port}${tg.health.path}`, host: inst.privateIp, port, path: tg.health.path, method: 'GET', headers: { 'user-agent': 'ELB-HealthChecker/2.0' } });
  let fail: Health | null = null;
  if (probe.kind === 'timeout') fail = { state: 'unhealthy', reason: 'Target.Timeout', description: 'Request timed out' };
  else if (probe.kind === 'refused' || probe.res.kind === 'error') fail = { state: 'unhealthy', reason: 'Target.FailedHealthChecks', description: 'Health checks failed' };
  else if (!codeMatches(tg.health.matcher, probe.res.res.status)) fail = { state: 'unhealthy', reason: 'Target.ResponseCodeMismatch', description: `Health checks failed with these codes: [${probe.res.res.status}]` };
  const initial: Health = { state: 'initial', reason: 'Elb.InitialHealthChecking', description: 'Initial health checks in progress' };
  if (fail) return elapsed >= tg.health.unhealthy * tg.health.interval ? fail : initial;
  return elapsed >= tg.health.healthy * tg.health.interval ? { state: 'healthy' } : initial;
}

export function describeHealth(world: SimState, tg: TargetGroup): { t: Target; h: Health }[] {
  tidy(tg, world.clock);
  return tg.targets.map((t) => ({ t, h: targetHealth(world, tg, t) }));
}

// ------------------------------------------------------------------ addresses and TLS

/**
 * The addresses the load balancer's DNS name answers with, one per subnet: public ones (from inside the VPC
 * too), or its nodes' private addresses when it is internal.
 */
export function lbIps(aws: AwsState, lb: LoadBalancer): string[] {
  if (lb.scheme === 'internal') return lb.subnets.map((s) => nodeIp(aws, lb, s));
  return lb.subnets.map((s) => {
    const h = hash32(`${lb.arn}/${s}`);
    return `18.${204 + (h % 28)}.${(h >>> 8) % 256}.${1 + ((h >>> 16) % 254)}`;
  });
}

/** The load balancer behind an address. */
export const lbByIp = (aws: AwsState, ip: string, now: number): LoadBalancer | undefined => aws.elb?.lbs.find((l) => lbState(l, now) === 'active' && lbIps(aws, l).includes(ip));

/** The certificate a listener presents to a client that asks for `serverName` (SNI); the default one when none fits. */
export function listenerCert(aws: AwsState, l: Listener, serverName: string | undefined): Certificate | undefined {
  const certs = (l.certificates ?? []).map((a) => aws.acm?.certs.find((x) => x.arn === a)).filter((x): x is Certificate => !!x?.pem);
  const name = serverName?.toLowerCase();
  if (!name) return certs[0];
  return certs.find((x) => x.names.includes(name)) ?? certs.find((x) => x.names.some((n) => hostMatches(n, name))) ?? certs[0];
}

/** What a TLS client gets from the load balancer at `ip`:`port` (`openssl s_client`): undefined when there is none there. */
export function lbTls(world: SimState, ip: string, port: number, serverName: string | undefined, from?: Instance): { result: 'timeout' | 'plain' } | { result: 'cert'; cert: Cert; pem: string } | undefined {
  const aws = world.aws;
  const lb = aws && lbByIp(aws, ip, world.clock);
  if (!aws || !lb) return undefined;
  const l = aws.elb!.listeners.find((x) => x.lbArn === lb.arn && x.port === port);
  if (!l || !lbReachable(aws, lb, port, from, world.clock)) return { result: 'timeout' };
  const pem = l.protocol === 'HTTPS' ? listenerCert(aws, l, serverName)?.pem : undefined;
  return pem ? { result: 'cert', pem, cert: unpem<Cert>('cert', pem)[0] } : { result: 'plain' };
}

/** The redirect's Location: `#{…}` stand for the request's own parts (the port is always written out, as AWS does). */
function redirectResponse(a: NonNullable<Action['redirect']>, l: Listener, req: Request): HttpResult {
  // The parsed path has no query string; it is kept in the request's key.
  const path = req.path.split('?')[0];
  const query = req.key.includes('?') ? req.key.slice(req.key.indexOf('?') + 1) : '';
  const own: Record<string, string> = { protocol: l.protocol, port: String(l.port), host: (req.headers?.host ?? req.host).split(':')[0], path: path.replace(/^\//, ''), query };
  const fill = (v: string) => v.replace(/#\{(protocol|port|host|path|query)\}/g, (_m, k: string) => own[k]);
  const q = fill(a.query ?? '#{query}');
  const location = `${fill(a.protocol ?? '#{protocol}').toLowerCase()}://${fill(a.host ?? '#{host}')}:${fill(a.port ?? '#{port}')}${fill(a.path ?? '/#{path}')}${q ? `?${q}` : ''}`;
  const status = Number(a.statusCode.slice(5));
  const res = elbResponse(status, status === 301 ? 'Moved Permanently' : 'Found') as Extract<HttpResult, { kind: 'response' }>;
  res.res.headers = { ...res.res.headers, Location: location };
  return res;
}

// ------------------------------------------------------------------ requests through the load balancer

const page = (code: string) => `<html>\r\n<head><title>${code}</title></head>\r\n<body>\r\n<center><h1>${code}</h1></center>\r\n</body>\r\n</html>\r\n`;
const elbResponse = (status: number, text: string): HttpResult => ({ kind: 'response', res: { status, body: page(`${status} ${text}`), headers: { Server: 'awselb/2.0', 'Content-Type': 'text/html' } } });

const glob = (pattern: string, s: string, ci = false) => {
  const re = new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', ci ? 'i' : '');
  return re.test(s);
};

function matches(cond: Condition, req: Request): boolean {
  if (cond.field === 'path-pattern') return cond.values.some((v) => glob(v, req.path.split('?')[0]));
  const host = (req.headers?.host ?? req.host).split(':')[0];
  return cond.values.some((v) => glob(v, host, true));
}

/** Can the client (the workstation, or an instance) open tcp/`port` to the load balancer? */
function lbReachable(aws: AwsState, lb: LoadBalancer, port: number, from: Instance | undefined, now: number): boolean {
  if (from && from.vpcId === lb.vpcId) return allowsFrom(aws, lb.sgIds, port, [from.privateIp], from.sgIds);
  if (lb.scheme === 'internal') return false;
  if (!lb.subnets.some((s) => 'via' in defaultRoute(aws, s, lb.vpcId, now))) return false;
  const ip = from ? from.publicIp ?? '' : WORKSTATION_PUBLIC_IP;
  return !!ip && allowsFrom(aws, lb.sgIds, port, [ip], []);
}

/**
 * A request to a load balancer: its own DNS name, or any name (or address) that leads to `ip`, one of its
 * addresses. Undefined when the host is not a load balancer.
 */
export function albRequest(world: SimState, req: Request, silent: boolean, from?: Instance, ip?: string, client?: SimState): HttpResult | undefined {
  const aws = world.aws;
  const host = req.host.toLowerCase();
  if (!aws) return undefined;
  const byIp = ip ? lbByIp(aws, ip, world.clock) : undefined;
  if (!byIp && !host.endsWith('.elb.amazonaws.com')) return undefined;
  const lb = byIp ?? elbOf(aws).lbs.find((l) => l.dnsName.toLowerCase() === host);
  if (!lb || lbState(lb, world.clock) !== 'active') return { kind: 'error', code: 6, message: `Could not resolve host: ${req.host}` };
  const timeout: HttpResult = { kind: 'error', code: 28, message: `Failed to connect to ${req.host} port ${req.port} after 130000 ms: Couldn't connect to server` };
  if (!lbReachable(aws, lb, req.port, from, world.clock)) return timeout;
  const listener = elbOf(aws).listeners.find((l) => l.lbArn === lb.arn && l.port === req.port);
  if (!listener) return timeout;
  const secure = req.key.startsWith('https:');
  if (secure && listener.protocol === 'HTTP') return { kind: 'error', code: 35, message: 'OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number' };
  if (!secure && listener.protocol === 'HTTPS') return elbResponse(400, 'The plain HTTP request was sent to HTTPS port');
  if (secure && !req.insecure) {
    const bad = verifyCert(client ?? world, listenerCert(aws, listener, host)?.pem ?? '', req.host, amazonRootPem(world.clock) + (req.cacert ?? ''));
    if (bad) return { kind: 'error', code: bad.code, message: curlTlsMessage(bad, req.host) };
  }
  const rule = listener.rules.find((r) => r.conditions.every((c) => matches(c, req)));
  const action = (rule?.actions ?? listener.defaultActions)[0];
  if (action.type === 'fixed-response') {
    const f = action.fixed!;
    return { kind: 'response', res: { status: Number(f.statusCode), body: f.body ?? '', headers: { Server: 'awselb/2.0', 'Content-Type': f.contentType ?? 'text/plain; charset=utf-8' } } };
  }
  if (action.type === 'redirect') return redirectResponse(action.redirect!, listener, req);
  const tg = elbOf(aws).tgs.find((t) => t.arn === action.targetGroupArn);
  if (!tg) return elbResponse(503, 'Service Temporarily Unavailable');
  const all = describeHealth(world, tg).filter((x) => x.h.state !== 'draining');
  let pool = all.filter((x) => x.h.state === 'healthy' || x.h.state === 'unavailable');
  // Fail open: when every target is unhealthy, the load balancer sends requests to all of them.
  if (!pool.length) pool = all.filter((x) => x.h.state === 'unhealthy');
  if (!pool.length) return elbResponse(503, 'Service Temporarily Unavailable');
  const pick = pool[(tg.rr ?? 0) % pool.length];
  if (!silent) tg.rr = ((tg.rr ?? 0) + 1) % 1_000_000;
  const inst = aws.instances.find((i) => i.id === pick.t.id)!;
  const r = hop(world, lb, inst, pick.t.port, { ...req, key: `http://${inst.privateIp}:${pick.t.port}${req.path}`, port: pick.t.port, headers: { ...(req.headers ?? {}), host: req.headers?.host ?? req.host, 'x-forwarded-proto': secure ? 'https' : 'http' } });
  if (r.kind === 'timeout') return elbResponse(504, 'Gateway Time-out');
  if (r.kind === 'refused' || r.res.kind === 'error') return elbResponse(502, 'Bad Gateway');
  return r.res;
}

// ------------------------------------------------------------------ API shapes

/** The hosted zone id of Application Load Balancers in each Region (alias records in Route 53 need it). */
export const ALB_ZONES: Record<string, string> = { 'us-east-1': 'Z35SXDOTRQ7X7K', 'us-east-2': 'Z3AADJGX6KTTL2', 'us-west-2': 'Z1H1FL5HABSF5', 'eu-west-1': 'Z32O12XQLNTSW2', 'eu-central-1': 'Z215JYRZR1TBD5', 'ap-southeast-1': 'Z1LMS91P8CMLE5' };

export function lbShape(aws: AwsState, lb: LoadBalancer, now: number) {
  return {
    LoadBalancerArn: lb.arn,
    DNSName: lb.dnsName,
    CanonicalHostedZoneId: ALB_ZONES[lb.region],
    CreatedTime: iso(lb.created).replace('+00:00', '.000Z'),
    LoadBalancerName: lb.name,
    Scheme: lb.scheme,
    VpcId: lb.vpcId,
    State: { Code: lbState(lb, now) },
    Type: 'application',
    AvailabilityZones: lb.subnets.map((s) => ({ ZoneName: aws.subnets.find((x) => x.id === s)?.az ?? '', SubnetId: s, LoadBalancerAddresses: [] as unknown[] })),
    SecurityGroups: [...lb.sgIds],
    IpAddressType: 'ipv4',
  };
}

export function tgShape(aws: AwsState, tg: TargetGroup) {
  return {
    TargetGroupArn: tg.arn,
    TargetGroupName: tg.name,
    Protocol: tg.protocol,
    Port: tg.port,
    VpcId: tg.vpcId,
    HealthCheckProtocol: tg.health.protocol,
    HealthCheckPort: tg.health.port,
    HealthCheckEnabled: tg.health.enabled,
    HealthCheckIntervalSeconds: tg.health.interval,
    HealthCheckTimeoutSeconds: tg.health.timeout,
    HealthyThresholdCount: tg.health.healthy,
    UnhealthyThresholdCount: tg.health.unhealthy,
    HealthCheckPath: tg.health.path,
    Matcher: { HttpCode: tg.health.matcher },
    LoadBalancerArns: lbsOfTg(aws, tg.arn).map((l) => l.arn),
    TargetType: 'instance',
    ProtocolVersion: 'HTTP1',
    IpAddressType: 'ipv4',
  };
}

export function actionShape(a: Action, i: number) {
  if (a.type === 'redirect') {
    const r = a.redirect!;
    return { Type: 'redirect', Order: i + 1, RedirectConfig: { Protocol: r.protocol ?? '#{protocol}', Port: r.port ?? '#{port}', Host: r.host ?? '#{host}', Path: r.path ?? '/#{path}', Query: r.query ?? '#{query}', StatusCode: r.statusCode } };
  }
  if (a.type === 'fixed-response') return { Type: 'fixed-response', Order: i + 1, FixedResponseConfig: { MessageBody: a.fixed?.body, StatusCode: a.fixed?.statusCode, ContentType: a.fixed?.contentType ?? 'text/plain' } };
  return { Type: 'forward', TargetGroupArn: a.targetGroupArn, Order: i + 1, ForwardConfig: { TargetGroups: [{ TargetGroupArn: a.targetGroupArn, Weight: 1 }], TargetGroupStickinessConfig: { Enabled: false } } };
}

export function listenerShape(l: Listener) {
  return { ListenerArn: l.arn, LoadBalancerArn: l.lbArn, Port: l.port, Protocol: l.protocol, ...(l.protocol === 'HTTPS' ? { Certificates: [{ CertificateArn: l.certificates![0] }], SslPolicy: l.sslPolicy } : {}), DefaultActions: l.defaultActions.map(actionShape) };
}

export function ruleShapes(l: Listener) {
  const cond = (c: Condition) => (c.field === 'path-pattern' ? { Field: c.field, Values: [...c.values], PathPatternConfig: { Values: [...c.values] } } : { Field: c.field, Values: [...c.values], HostHeaderConfig: { Values: [...c.values] } });
  return [
    ...l.rules.map((r) => ({ RuleArn: r.arn, Priority: String(r.priority), Conditions: r.conditions.map(cond), Actions: r.actions.map(actionShape), IsDefault: false })),
    { RuleArn: `${l.arn.replace(':listener/', ':listener-rule/')}/default`, Priority: 'default', Conditions: [], Actions: l.defaultActions.map(actionShape), IsDefault: true },
  ];
}

export function healthShape(tg: TargetGroup, t: Target, h: Health) {
  const port = tg.health.port === 'traffic-port' ? String(t.port) : tg.health.port;
  return { Target: { Id: t.id, Port: t.port }, HealthCheckPort: port, TargetHealth: { State: h.state, ...(h.reason ? { Reason: h.reason, Description: h.description } : {}) } };
}

export function tagShape(arn: string, tags: Tags) {
  return { ResourceArn: arn, Tags: tagList(tags) ?? [] };
}
