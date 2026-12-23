/**
 * AWS provider resources for the application tier: Application Load Balancers (load balancer, target
 * group, listener, listener rule, target attachment), launch templates and Auto Scaling groups with
 * target-tracking policies — on the same mock account the `aws` CLI uses.
 */
import { AwsError, type Caller } from '../aws/api';
import * as asg from '../aws/asg';
import * as elb from '../aws/elb';
import { UNKNOWN } from './eval';
import { awsCall, b, diffTags, ProviderError, TAGS, tagsOf } from './kit';
import type { Attrs, AttrSchema, ProviderCtx, ResourceType } from './kit';

/**
 * A nested block as the configuration wrote it: only the keys the prior value set (with the real
 * values, keeping the prior's type when equal). Without this, a partly written block
 * (`health_check { path = "/health" }`) would always differ from the full block AWS returns.
 */
function echoBlock(prior: Attrs | undefined, real: Attrs): Attrs {
  if (!prior) return real;
  const out: Attrs = {};
  for (const [k, v] of Object.entries(real)) {
    if (prior[k] !== null && prior[k] !== undefined) out[k] = String(prior[k]) === String(v) ? prior[k] : v;
  }
  return out;
}

const first = (v: unknown): Attrs | undefined => (v as Attrs[] | undefined)?.[0];
const strs = (v: unknown): string[] => ((v as unknown[] | undefined) ?? []).map(String);

// ------------------------------------------------------------------ load balancer

const lb: ResourceType = {
  label: 'ELBv2 Load Balancer',
  schema: {
    name: { type: 'string', required: true, forceNew: true },
    internal: { type: 'bool', optional: true, default: false, forceNew: true },
    load_balancer_type: { type: 'string', optional: true, default: 'application', forceNew: true },
    security_groups: { type: 'set', optional: true, computed: true },
    subnets: { type: 'set', required: true },
    arn: { type: 'string', computed: true },
    arn_suffix: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    dns_name: { type: 'string', computed: true },
    zone_id: { type: 'string', computed: true },
    vpc_id: { type: 'string', computed: true },
    ...TAGS,
  },
  createSeconds: 185,
  create(p, cfg) {
    const c = p.aws();
    const name = String(cfg.name);
    const l = awsCall(`creating ELBv2 application Load Balancer (${name})`, 'Elastic Load Balancing v2', 'CreateLoadBalancer', () =>
      elb.createLoadBalancer(c, { name, subnets: strs(cfg.subnets), sgIds: strs(cfg.security_groups), scheme: b(cfg.internal) ? 'internal' : 'internet-facing', type: String(cfg.load_balancer_type ?? 'application'), tags: tagsOf(p, cfg) }),
    );
    // The provider waits until the load balancer is active.
    c.state.clock = Math.max(c.state.clock, l.created + elb.LB_PROVISION_MS);
    return { ...this.read(p, { arn: l.arn })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const c = p.aws();
    const l = elb.elbOf(c.aws).lbs.find((x) => x.arn === prior.arn || x.arn === prior.id);
    if (!l) return null;
    return { name: l.name, internal: l.scheme === 'internal', load_balancer_type: 'application', security_groups: [...l.sgIds].sort(), subnets: [...l.subnets].sort(), arn: l.arn, arn_suffix: l.arn.split(':loadbalancer/')[1], id: l.arn, dns_name: l.dnsName, zone_id: elb.ALB_ZONES[l.region], vpc_id: l.vpcId, tags: diffTags(null, l.tags, p), tags_all: l.tags };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const l = elb.elbOf(c.aws).lbs.find((x) => x.arn === prior.arn)!;
    if (cfg.security_groups) awsCall(`setting ELBv2 Load Balancer (${l.arn}) security groups`, 'Elastic Load Balancing v2', 'SetSecurityGroups', () => elb.setSecurityGroups(c, l.arn, strs(cfg.security_groups)));
    const subnets = strs(cfg.subnets).map((id) => c.aws.subnets.find((s) => s.id === id));
    if (subnets.some((s) => !s) || new Set(subnets.map((s) => s!.az)).size < 2) {
      awsCall(`setting ELBv2 Load Balancer (${l.arn}) subnets`, 'Elastic Load Balancing v2', 'SetSubnets', () => {
        throw new AwsError('ValidationError', 'At least two subnets in two different Availability Zones must be specified', 'SetSubnets');
      });
    }
    l.subnets = strs(cfg.subnets);
    l.tags = tagsOf(p, cfg);
    return { ...this.read(p, prior)!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    awsCall(`deleting ELBv2 Load Balancer (${prior.arn})`, 'Elastic Load Balancing v2', 'DeleteLoadBalancer', () => elb.deleteLoadBalancer(p.aws(), String(prior.arn)));
  },
};

// ------------------------------------------------------------------ target group

/** The provider's defaults (different from the API's 5/2). */
const TF_HEALTH: Attrs = { enabled: true, healthy_threshold: 3, unhealthy_threshold: 3, interval: 30, timeout: 5, path: '/', port: 'traffic-port', protocol: 'HTTP', matcher: '200' };

const HEALTH_BLOCK: Record<string, AttrSchema> = {
  enabled: { type: 'bool', optional: true },
  healthy_threshold: { type: 'number', optional: true },
  unhealthy_threshold: { type: 'number', optional: true },
  interval: { type: 'number', optional: true },
  timeout: { type: 'number', optional: true },
  path: { type: 'string', optional: true },
  port: { type: 'string', optional: true },
  protocol: { type: 'string', optional: true },
  matcher: { type: 'string', optional: true },
};

function healthOf(cfg: Attrs): elb.HealthCheck {
  const h = { ...TF_HEALTH, ...Object.fromEntries(Object.entries(first(cfg.health_check) ?? {}).filter(([, v]) => v !== null && v !== undefined)) };
  return { enabled: b(h.enabled, true), healthy: Number(h.healthy_threshold), unhealthy: Number(h.unhealthy_threshold), interval: Number(h.interval), timeout: Number(h.timeout), path: String(h.path), port: String(h.port), protocol: 'HTTP', matcher: String(h.matcher) };
}

const targetGroup: ResourceType = {
  label: 'ELBv2 Target Group',
  schema: {
    name: { type: 'string', required: true, forceNew: true },
    port: { type: 'number', required: true, forceNew: true },
    protocol: { type: 'string', required: true, forceNew: true },
    vpc_id: { type: 'string', required: true, forceNew: true },
    target_type: { type: 'string', optional: true, default: 'instance', forceNew: true },
    deregistration_delay: { type: 'number', optional: true, default: 300 },
    health_check: { type: 'list', optional: true, computed: true, maxItems: 1, block: HEALTH_BLOCK },
    arn: { type: 'string', computed: true },
    arn_suffix: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    ...TAGS,
  },
  create(p, cfg) {
    const c = p.aws();
    const name = String(cfg.name);
    const tg = awsCall(`creating ELBv2 Target Group (${name})`, 'Elastic Load Balancing v2', 'CreateTargetGroup', () => {
      if (elb.elbOf(c.aws).tgs.some((t) => t.name === name && t.region === c.region)) throw new AwsError('DuplicateTargetGroupName', `A target group with the same name '${name}' exists, but with different settings`, 'CreateTargetGroup');
      return elb.createTargetGroup(c, { name, port: Number(cfg.port), protocol: String(cfg.protocol), vpcId: String(cfg.vpc_id), targetType: String(cfg.target_type ?? 'instance'), health: healthOf(cfg), deregDelay: Number(cfg.deregistration_delay ?? 300), tags: tagsOf(p, cfg) });
    });
    return { ...this.read(p, { arn: tg.arn, health_check: cfg.health_check })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const tg = elb.elbOf(p.aws().aws).tgs.find((t) => t.arn === prior.arn || t.arn === prior.id);
    if (!tg) return null;
    const h = tg.health;
    const real: Attrs = { enabled: h.enabled, healthy_threshold: h.healthy, unhealthy_threshold: h.unhealthy, interval: h.interval, timeout: h.timeout, path: h.path, port: h.port, protocol: h.protocol, matcher: h.matcher };
    return { name: tg.name, port: tg.port, protocol: tg.protocol, vpc_id: tg.vpcId, target_type: 'instance', deregistration_delay: tg.deregDelay, health_check: [echoBlock(first(prior.health_check), real)], arn: tg.arn, arn_suffix: tg.arn.split(':')[5], id: tg.arn, tags: diffTags(null, tg.tags, p), tags_all: tg.tags };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const tg = elb.elbOf(c.aws).tgs.find((t) => t.arn === prior.arn)!;
    if (cfg.health_check) awsCall(`modifying ELBv2 Target Group (${tg.arn})`, 'Elastic Load Balancing v2', 'ModifyTargetGroup', () => elb.modifyTargetGroup(c, tg.arn, healthOf(cfg)));
    tg.deregDelay = Number(cfg.deregistration_delay ?? 300);
    tg.tags = tagsOf(p, cfg);
    return { ...this.read(p, { arn: tg.arn, health_check: cfg.health_check ?? prior.health_check })!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    awsCall(`deleting ELBv2 Target Group (${prior.arn})`, 'Elastic Load Balancing v2', 'DeleteTargetGroup', () => elb.deleteTargetGroup(p.aws(), String(prior.arn)));
  },
};

// ------------------------------------------------------------------ listener and rules

const FIXED: Record<string, AttrSchema> = { content_type: { type: 'string', required: true }, message_body: { type: 'string', optional: true }, status_code: { type: 'string', optional: true } };
const REDIRECT: Record<string, AttrSchema> = { protocol: { type: 'string', optional: true }, port: { type: 'string', optional: true }, host: { type: 'string', optional: true }, path: { type: 'string', optional: true }, query: { type: 'string', optional: true }, status_code: { type: 'string', required: true } };
const ACTION: Record<string, AttrSchema> = { type: { type: 'string', required: true }, target_group_arn: { type: 'string', optional: true }, fixed_response: { type: 'list', optional: true, maxItems: 1, block: FIXED }, redirect: { type: 'list', optional: true, maxItems: 1, block: REDIRECT } };

function actionsOf(cfg: Attrs, key: string): elb.Action[] {
  return ((cfg[key] as Attrs[] | undefined) ?? []).map((a) => {
    const f = first(a.fixed_response);
    if (a.type === 'fixed-response') return { type: 'fixed-response', fixed: { statusCode: String(f?.status_code ?? '200'), contentType: f?.content_type as string | undefined, body: f?.message_body as string | undefined } };
    if (a.type === 'redirect') {
      const r = first(a.redirect) ?? {};
      const v = (k: string) => (r[k] === undefined || r[k] === null ? undefined : String(r[k]));
      return { type: 'redirect', redirect: { protocol: v('protocol'), port: v('port'), host: v('host'), path: v('path'), query: v('query'), statusCode: v('status_code') ?? '' } };
    }
    return { type: String(a.type) as 'forward', targetGroupArn: (a.target_group_arn as string) ?? undefined };
  });
}

const actionAttrs = (acts: elb.Action[]) => acts.map((a) => (a.type === 'redirect' ? { type: a.type, target_group_arn: null, redirect: [Object.fromEntries(Object.entries({ protocol: a.redirect!.protocol, port: a.redirect!.port, host: a.redirect!.host, path: a.redirect!.path, query: a.redirect!.query, status_code: a.redirect!.statusCode }).filter(([, v]) => v !== undefined))] } : a.type === 'fixed-response' ? { type: a.type, target_group_arn: null, fixed_response: [{ content_type: a.fixed?.contentType ?? 'text/plain', message_body: a.fixed?.body ?? null, status_code: a.fixed?.statusCode ?? null }] } : { type: a.type, target_group_arn: a.targetGroupArn ?? null, fixed_response: [] }));

const tlsOf = (cfg: Attrs) => ({ certificates: cfg.certificate_arn ? [String(cfg.certificate_arn)] : undefined, sslPolicy: cfg.protocol === 'HTTPS' && cfg.ssl_policy ? String(cfg.ssl_policy) : undefined });

const listener: ResourceType = {
  label: 'ELBv2 Listener',
  schema: {
    load_balancer_arn: { type: 'string', required: true, forceNew: true },
    port: { type: 'number', required: true },
    protocol: { type: 'string', optional: true, default: 'HTTP' },
    certificate_arn: { type: 'string', optional: true },
    ssl_policy: { type: 'string', optional: true, computed: true },
    default_action: { type: 'list', required: true, block: ACTION },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    ...TAGS,
  },
  create(p, cfg) {
    const c = p.aws();
    const l = awsCall('creating ELBv2 Listener', 'Elastic Load Balancing v2', 'CreateListener', () => elb.createListener(c, String(cfg.load_balancer_arn), String(cfg.protocol ?? 'HTTP'), Number(cfg.port), actionsOf(cfg, 'default_action'), tlsOf(cfg)));
    return { ...this.read(p, { arn: l.arn, tags: cfg.tags })!, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const l = elb.elbOf(p.aws().aws).listeners.find((x) => x.arn === prior.arn || x.arn === prior.id);
    if (!l) return null;
    // Listener tags aren't kept by the ELB model: tags_all is the provider's default tags plus its own.
    const defaults = ((p.config.default_tags as Attrs[] | undefined)?.[0]?.tags as Record<string, string>) ?? {};
    const own = (prior.tags as Record<string, string> | null | undefined) ?? {};
    return { load_balancer_arn: l.lbArn, port: l.port, protocol: l.protocol, certificate_arn: l.certificates?.[0] ?? null, ssl_policy: l.sslPolicy ?? '', default_action: actionAttrs(l.defaultActions), arn: l.arn, id: l.arn, tags: prior.tags ?? null, tags_all: { ...defaults, ...own } };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    awsCall(`modifying ELBv2 Listener (${prior.arn})`, 'Elastic Load Balancing v2', 'ModifyListener', () => elb.modifyListener(c, String(prior.arn), actionsOf(cfg, 'default_action'), Number(cfg.port), { protocol: String(cfg.protocol ?? 'HTTP'), ...tlsOf(cfg) }));
    return { ...this.read(p, { ...prior, tags: cfg.tags })!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    try {
      elb.deleteListener(p.aws(), String(prior.arn));
    } catch {
      /* gone with its load balancer */
    }
  },
};

const VALUES: Record<string, AttrSchema> = { values: { type: 'set', required: true } };

const listenerRule: ResourceType = {
  label: 'ELBv2 Listener Rule',
  schema: {
    listener_arn: { type: 'string', required: true, forceNew: true },
    priority: { type: 'number', required: true, forceNew: true },
    action: { type: 'list', required: true, block: ACTION, forceNew: true },
    condition: { type: 'set', required: true, forceNew: true, block: { path_pattern: { type: 'list', optional: true, maxItems: 1, block: VALUES }, host_header: { type: 'list', optional: true, maxItems: 1, block: VALUES } } },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
  },
  create(p, cfg) {
    const c = p.aws();
    const conditions: elb.Condition[] = ((cfg.condition as Attrs[] | undefined) ?? []).flatMap((x) => [
      ...(first(x.path_pattern) ? [{ field: 'path-pattern' as const, values: strs(first(x.path_pattern)!.values) }] : []),
      ...(first(x.host_header) ? [{ field: 'host-header' as const, values: strs(first(x.host_header)!.values) }] : []),
    ]);
    const r = awsCall('creating ELBv2 Listener Rule', 'Elastic Load Balancing v2', 'CreateRule', () => elb.createRule(c, String(cfg.listener_arn), Number(cfg.priority), conditions, actionsOf(cfg, 'action')));
    return { ...cfg, arn: r.arn, id: r.arn };
  },
  read(p, prior) {
    const l = elb.elbOf(p.aws().aws).listeners.find((x) => x.rules.some((r) => r.arn === prior.arn));
    return l ? { ...prior } : null;
  },
  delete(p, prior) {
    try {
      elb.deleteRule(p.aws(), String(prior.arn));
    } catch {
      /* gone with its listener */
    }
  },
};

const tgAttachment: ResourceType = {
  label: 'ELBv2 Target Group Attachment',
  schema: { target_group_arn: { type: 'string', required: true, forceNew: true }, target_id: { type: 'string', required: true, forceNew: true }, port: { type: 'number', optional: true, forceNew: true }, id: { type: 'string', computed: true } },
  create(p, cfg) {
    const c = p.aws();
    const arn = String(cfg.target_group_arn);
    const port = cfg.port === undefined || cfg.port === null ? undefined : Number(cfg.port);
    awsCall(`registering ELBv2 Target Group (${arn}) target`, 'Elastic Load Balancing v2', 'RegisterTargets', () => elb.registerTargets(c, arn, [{ id: String(cfg.target_id), port }]));
    return { target_group_arn: arn, target_id: cfg.target_id, port: port ?? null, id: `${arn}-${String(p.seed >>> 0).padStart(10, '0').slice(0, 10)}${String(c.state.clock).slice(-8)}` };
  },
  read(p, prior) {
    const tg = elb.elbOf(p.aws().aws).tgs.find((t) => t.arn === prior.target_group_arn);
    return tg?.targets.some((t) => t.id === prior.target_id && t.deregistered === undefined) ? { ...prior } : null;
  },
  delete(p, prior) {
    try {
      elb.deregisterTargets(p.aws(), String(prior.target_group_arn), [{ id: String(prior.target_id) }]);
    } catch {
      /* already gone */
    }
  },
};

// ------------------------------------------------------------------ launch template

function ltDataOf(cfg: Attrs): asg.LtData {
  const d: asg.LtData = {};
  if (cfg.image_id) d.ImageId = String(cfg.image_id);
  if (cfg.instance_type) d.InstanceType = String(cfg.instance_type);
  if (cfg.key_name) d.KeyName = String(cfg.key_name);
  if (strs(cfg.vpc_security_group_ids).length) d.SecurityGroupIds = strs(cfg.vpc_security_group_ids);
  if (cfg.user_data) d.UserData = String(cfg.user_data);
  const specs = (cfg.tag_specifications as Attrs[] | undefined) ?? [];
  if (specs.length) d.TagSpecifications = specs.map((s) => ({ ResourceType: String(s.resource_type), Tags: Object.entries((s.tags as Record<string, string>) ?? {}).map(([Key, Value]) => ({ Key, Value })) }));
  return d;
}

const launchTemplate: ResourceType = {
  label: 'EC2 Launch Template',
  schema: {
    name: { type: 'string', required: true, forceNew: true },
    image_id: { type: 'string', optional: true },
    instance_type: { type: 'string', optional: true },
    key_name: { type: 'string', optional: true },
    vpc_security_group_ids: { type: 'set', optional: true },
    user_data: { type: 'string', optional: true },
    update_default_version: { type: 'bool', optional: true, default: false },
    tag_specifications: { type: 'list', optional: true, block: { resource_type: { type: 'string', required: true }, tags: { type: 'map', optional: true } } },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    latest_version: { type: 'number', computed: true },
    default_version: { type: 'number', computed: true },
    ...TAGS,
  },
  create(p, cfg) {
    const c = p.aws();
    const lt = awsCall('creating EC2 Launch Template', 'EC2', 'CreateLaunchTemplate', () => asg.createLaunchTemplate(c, String(cfg.name), ltDataOf(cfg), undefined, tagsOf(p, cfg)));
    return { ...this.read(p, { id: lt.id })!, update_default_version: cfg.update_default_version ?? false, tags: cfg.tags ?? null };
  },
  read(p, prior) {
    const c = p.aws();
    const lt = asg.templatesOf(c.aws).find((t) => t.id === prior.id);
    if (!lt) return null;
    const v = asg.versionOf(lt, '$Latest', 'DescribeLaunchTemplateVersions');
    const d = v.data;
    return {
      name: lt.name,
      image_id: d.ImageId ?? null,
      instance_type: d.InstanceType ?? null,
      key_name: d.KeyName ?? null,
      vpc_security_group_ids: [...(d.SecurityGroupIds ?? [])].sort(),
      user_data: d.UserData ?? null,
      update_default_version: prior.update_default_version ?? false,
      tag_specifications: (d.TagSpecifications ?? []).map((s) => ({ resource_type: s.ResourceType, tags: Object.fromEntries((s.Tags ?? []).map((t) => [t.Key, t.Value])) })),
      arn: `arn:aws:ec2:${lt.region}:${c.aws.account}:launch-template/${lt.id}`,
      id: lt.id,
      latest_version: v.number,
      default_version: lt.defaultVersion,
      tags: diffTags(null, lt.tags, p),
      tags_all: lt.tags,
    };
  },
  plan(p, cfg) {
    // A change to the template data makes a new version: its number is known only after apply.
    const c = p.aws();
    const lt = asg.templatesOf(c.aws).find((t) => t.name === cfg.name && t.region === c.region);
    if (!lt) return {};
    const data = asg.versionOf(lt, '$Latest', '').data;
    return JSON.stringify(data) === JSON.stringify(ltDataOf(cfg)) ? {} : { latest_version: UNKNOWN };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const ref = { id: String(prior.id) };
    const lt = asg.ltOf(c, ref, 'CreateLaunchTemplateVersion');
    const before = asg.versionOf(lt, '$Latest', '').data;
    const data = ltDataOf(cfg);
    if (JSON.stringify(before) !== JSON.stringify(data)) {
      const { v } = awsCall(`updating EC2 Launch Template (${lt.id})`, 'EC2', 'CreateLaunchTemplateVersion', () => asg.createLaunchTemplateVersion(c, ref, data));
      if (b(cfg.update_default_version)) lt.defaultVersion = v.number;
    }
    lt.tags = tagsOf(p, cfg);
    return { ...this.read(p, { id: lt.id, update_default_version: cfg.update_default_version })!, tags: cfg.tags ?? null };
  },
  delete(p, prior) {
    try {
      asg.deleteLaunchTemplate(p.aws(), { id: String(prior.id) });
    } catch {
      /* already gone */
    }
  },
};

// ------------------------------------------------------------------ Auto Scaling group

const WAIT_POLL_MS = 15_000;

/** Wait until the group has its desired capacity InService, like `wait_for_capacity_timeout`. */
function waitForCapacity(c: Caller, name: string, timeout: string): void {
  const m = /^(\d+)(s|m|h)$/.exec(timeout);
  const limit = m ? Number(m[1]) * { s: 1000, m: 60_000, h: 3600_000 }[m[2] as 's' | 'm' | 'h'] : 600_000;
  if (limit === 0) return;
  const start = c.state.clock;
  for (;;) {
    asg.reconcileAsgs(c.state, true);
    const g = asg.asgsOf(c.aws).find((x) => x.name === name);
    if (!g) return;
    const inService = g.instances.filter((i) => asg.lifecycle(c.aws, i) === 'InService').length;
    if (inService >= g.desired && g.instances.length === g.desired) return;
    if (c.state.clock - start >= limit) throw new ProviderError(`waiting for Auto Scaling Group (${name}) capacity satisfied: timeout while waiting for state to become 'ok' (last state: 'want exactly ${g.desired} healthy instance(s) in Auto Scaling Group, have ${inService}', timeout: ${timeout})`);
    c.state.clock += WAIT_POLL_MS;
  }
}

const autoscalingGroup: ResourceType = {
  label: 'Auto Scaling Group',
  schema: {
    name: { type: 'string', required: true, forceNew: true },
    min_size: { type: 'number', required: true },
    max_size: { type: 'number', required: true },
    desired_capacity: { type: 'number', optional: true, computed: true },
    vpc_zone_identifier: { type: 'set', required: true },
    target_group_arns: { type: 'set', optional: true, computed: true },
    health_check_type: { type: 'string', optional: true, computed: true },
    health_check_grace_period: { type: 'number', optional: true, default: 300 },
    wait_for_capacity_timeout: { type: 'string', optional: true, default: '10m' },
    launch_template: { type: 'list', required: true, maxItems: 1, block: { id: { type: 'string', optional: true }, name: { type: 'string', optional: true }, version: { type: 'string', optional: true } } },
    tag: { type: 'set', optional: true, block: { key: { type: 'string', required: true }, value: { type: 'string', required: true }, propagate_at_launch: { type: 'bool', required: true } } },
    instance_refresh: { type: 'list', optional: true, maxItems: 1, block: { strategy: { type: 'string', required: true }, preferences: { type: 'list', optional: true, maxItems: 1, block: { min_healthy_percentage: { type: 'number', optional: true } } } } },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
    availability_zones: { type: 'set', computed: true },
  },
  createSeconds: 40,
  create(p, cfg) {
    const c = p.aws();
    const name = String(cfg.name);
    const ltb = first(cfg.launch_template) ?? {};
    asg.deferUserData(() =>
      awsCall(`creating Auto Scaling Group (${name})`, 'Auto Scaling', 'CreateAutoScalingGroup', () =>
        asg.createAsg(c, {
          name,
          lt: { id: (ltb.id as string) ?? undefined, name: (ltb.name as string) ?? undefined, version: ltb.version === undefined || ltb.version === null ? undefined : String(ltb.version) },
          min: Number(cfg.min_size),
          max: Number(cfg.max_size),
          desired: cfg.desired_capacity === undefined || cfg.desired_capacity === null ? undefined : Number(cfg.desired_capacity),
          subnets: strs(cfg.vpc_zone_identifier),
          targetGroups: strs(cfg.target_group_arns),
          healthCheckType: (cfg.health_check_type as string) ?? undefined,
          grace: Number(cfg.health_check_grace_period ?? 300),
          tags: ((cfg.tag as Attrs[] | undefined) ?? []).map((t) => ({ key: String(t.key), value: String(t.value), propagate: b(t.propagate_at_launch) })),
        }),
      ),
    );
    waitForCapacity(c, name, String(cfg.wait_for_capacity_timeout ?? '10m'));
    return { ...this.read(p, { name, launch_template: cfg.launch_template, instance_refresh: cfg.instance_refresh, wait_for_capacity_timeout: cfg.wait_for_capacity_timeout ?? '10m' })! };
  },
  read(p, prior) {
    const c = p.aws();
    const g = asg.asgsOf(c.aws).find((x) => x.name === (prior.name ?? prior.id));
    if (!g) return null;
    const shape = asg.asgShape(c.aws, g);
    return {
      name: g.name,
      min_size: g.min,
      max_size: g.max,
      desired_capacity: g.desired,
      vpc_zone_identifier: [...g.subnets].sort(),
      target_group_arns: [...g.targetGroups].sort(),
      health_check_type: g.healthCheckType,
      health_check_grace_period: g.grace,
      wait_for_capacity_timeout: prior.wait_for_capacity_timeout ?? '10m',
      launch_template: [echoBlock(first(prior.launch_template), { id: g.lt.id, name: g.lt.name, version: g.lt.version })],
      tag: g.tags.map((t) => ({ key: t.key, value: t.value, propagate_at_launch: t.propagate })),
      instance_refresh: prior.instance_refresh ?? [],
      arn: g.arn,
      id: g.name,
      availability_zones: shape.AvailabilityZones,
    };
  },
  update(p, prior, cfg) {
    const c = p.aws();
    const name = String(prior.name);
    const ltb = first(cfg.launch_template) ?? {};
    const beforeLt = JSON.stringify(first(prior.launch_template));
    asg.deferUserData(() => {
      awsCall(`updating Auto Scaling Group (${name})`, 'Auto Scaling', 'UpdateAutoScalingGroup', () =>
        asg.updateAsg(c, name, {
          min: Number(cfg.min_size),
          max: Number(cfg.max_size),
          desired: cfg.desired_capacity === undefined || cfg.desired_capacity === null ? undefined : Number(cfg.desired_capacity),
          lt: { id: (ltb.id as string) ?? undefined, name: (ltb.name as string) ?? undefined, version: ltb.version === undefined || ltb.version === null ? undefined : String(ltb.version) },
          healthCheckType: (cfg.health_check_type as string) ?? undefined,
          grace: Number(cfg.health_check_grace_period ?? 300),
          subnets: strs(cfg.vpc_zone_identifier),
        }),
      );
      const g = asg.asgsOf(c.aws).find((x) => x.name === name)!;
      g.tags = ((cfg.tag as Attrs[] | undefined) ?? []).map((t) => ({ key: String(t.key), value: String(t.value), propagate: b(t.propagate_at_launch) }));
      if (cfg.target_group_arns) {
        const want = strs(cfg.target_group_arns);
        const add = want.filter((a) => !g.targetGroups.includes(a));
        const drop = g.targetGroups.filter((a) => !want.includes(a));
        if (add.length) awsCall(`attaching Auto Scaling Group (${name}) target groups`, 'Auto Scaling', 'AttachLoadBalancerTargetGroups', () => asg.setTargetGroups(c, name, add, true));
        if (drop.length) asg.setTargetGroups(c, name, drop, false);
      }
      // A launch template change starts an instance refresh when the group has an instance_refresh block.
      const ir = first(cfg.instance_refresh);
      if (ir && beforeLt !== JSON.stringify(ltb)) {
        const min = first(ir.preferences)?.min_healthy_percentage;
        awsCall(`starting Auto Scaling Group (${name}) instance refresh`, 'Auto Scaling', 'StartInstanceRefresh', () => asg.startInstanceRefresh(c, name, min === undefined || min === null ? 90 : Number(min)));
      }
    });
    return this.read(p, { name, launch_template: cfg.launch_template, instance_refresh: cfg.instance_refresh, wait_for_capacity_timeout: cfg.wait_for_capacity_timeout ?? '10m' })!;
  },
  delete(p, prior) {
    const c = p.aws();
    if (!asg.asgsOf(c.aws).some((g) => g.name === prior.name)) return;
    awsCall(`deleting Auto Scaling Group (${prior.name})`, 'Auto Scaling', 'DeleteAutoScalingGroup', () => asg.deleteAsg(c, String(prior.name), true));
    // The provider waits for the instances to terminate.
    asg.reconcileAsgs(c.state);
  },
};

const scalingPolicy: ResourceType = {
  label: 'Auto Scaling Policy',
  schema: {
    name: { type: 'string', required: true, forceNew: true },
    autoscaling_group_name: { type: 'string', required: true, forceNew: true },
    policy_type: { type: 'string', optional: true, default: 'SimpleScaling' },
    target_tracking_configuration: {
      type: 'list',
      optional: true,
      maxItems: 1,
      block: {
        predefined_metric_specification: { type: 'list', optional: true, maxItems: 1, block: { predefined_metric_type: { type: 'string', required: true } } },
        target_value: { type: 'number', required: true },
        disable_scale_in: { type: 'bool', optional: true },
      },
    },
    arn: { type: 'string', computed: true },
    id: { type: 'string', computed: true },
  },
  create(p, cfg) {
    const c = p.aws();
    const tt = first(cfg.target_tracking_configuration);
    const pol = awsCall(`creating Auto Scaling Policy (${cfg.name})`, 'Auto Scaling', 'PutScalingPolicy', () => {
      if (!tt && cfg.policy_type === 'TargetTrackingScaling') throw new AwsError('ValidationError', 'TargetTrackingConfiguration is required for a policy of type TargetTrackingScaling', 'PutScalingPolicy');
      return asg.putScalingPolicy(c, String(cfg.autoscaling_group_name), String(cfg.name), { metric: first(tt?.predefined_metric_specification)?.predefined_metric_type as string | undefined, target: Number(tt?.target_value), disableScaleIn: b(tt?.disable_scale_in) }, String(cfg.policy_type ?? 'SimpleScaling'));
    });
    return { ...cfg, policy_type: cfg.policy_type ?? 'SimpleScaling', arn: pol.arn, id: pol.name };
  },
  read(p, prior) {
    const g = asg.asgsOf(p.aws().aws).find((x) => x.name === prior.autoscaling_group_name);
    return g?.policies.some((x) => x.name === prior.name) ? { ...prior } : null;
  },
  update(p, prior, cfg) {
    const created = this.create(p, { ...cfg });
    return { ...created, arn: created.arn ?? prior.arn };
  },
  delete(p, prior) {
    try {
      asg.deletePolicy(p.aws(), String(prior.autoscaling_group_name), String(prior.name));
    } catch {
      /* gone with its group */
    }
  },
};

const asgAttachment: ResourceType = {
  label: 'Auto Scaling Group Attachment',
  schema: { autoscaling_group_name: { type: 'string', required: true, forceNew: true }, lb_target_group_arn: { type: 'string', required: true, forceNew: true }, id: { type: 'string', computed: true } },
  create(p, cfg) {
    const c = p.aws();
    awsCall(`attaching Auto Scaling Group (${cfg.autoscaling_group_name}) target group`, 'Auto Scaling', 'AttachLoadBalancerTargetGroups', () => asg.setTargetGroups(c, String(cfg.autoscaling_group_name), [String(cfg.lb_target_group_arn)], true));
    return { ...cfg, id: `${cfg.autoscaling_group_name}-${String(p.seed >>> 0).slice(0, 10)}` };
  },
  read(p, prior) {
    const g = asg.asgsOf(p.aws().aws).find((x) => x.name === prior.autoscaling_group_name);
    return g?.targetGroups.includes(String(prior.lb_target_group_arn)) ? { ...prior } : null;
  },
  delete(p, prior) {
    try {
      asg.setTargetGroups(p.aws(), String(prior.autoscaling_group_name), [String(prior.lb_target_group_arn)], false);
    } catch {
      /* gone with its group */
    }
  },
};

export const AWS_APP: Record<string, ResourceType> = {
  aws_lb: lb,
  aws_alb: lb,
  aws_lb_target_group: targetGroup,
  aws_alb_target_group: targetGroup,
  aws_lb_listener: listener,
  aws_alb_listener: listener,
  aws_lb_listener_rule: listenerRule,
  aws_lb_target_group_attachment: tgAttachment,
  aws_launch_template: launchTemplate,
  aws_autoscaling_group: autoscalingGroup,
  aws_autoscaling_policy: scalingPolicy,
  aws_autoscaling_attachment: asgAttachment,
};

export type { ProviderCtx };
