/**
 * The aws CLI for the application tier: `aws elbv2` (Application Load Balancers), `aws autoscaling`
 * and the EC2 launch-template operations. Plugged into `cli.ts` like `finops.ts`.
 */
import { authorize, AwsError, type Caller } from './api';
import * as asg from './asg';
import * as elb from './elb';
import type { Tags } from './types';

export interface AppCtx {
  c: Caller;
  op: string;
  one(k: string): string | undefined;
  many(k: string): string[];
  need(k: string): string;
  flag(k: string): boolean;
  /** A usage error from the CLI itself (exit 252). */
  usage(msg: string): Error;
}

export const LT_OPS = new Set(['create-launch-template', 'create-launch-template-version', 'describe-launch-templates', 'describe-launch-template-versions', 'modify-launch-template', 'delete-launch-template']);

// ------------------------------------------------------------------ parameters

/** AWS CLI shorthand with nesting: `Type=forward,TargetGroupArn=arn...`, `Config={A=1,B=[x,y]}`, or JSON. */
export function parseShorthand(text: string): unknown {
  const s = text.trim();
  if (s.startsWith('{') || s.startsWith('[')) {
    try {
      return JSON.parse(s);
    } catch {
      /* shorthand that starts with a brace */
    }
  }
  let i = 0;
  const scalar = (stops: string) => {
    let out = '';
    while (i < s.length && !stops.includes(s[i])) out += s[i++];
    return out.trim();
  };
  const value = (stops: string): unknown => {
    if (s[i] === '{') {
      i++;
      const o = obj('}');
      i++;
      return o;
    }
    if (s[i] === '[') {
      i++;
      const list: unknown[] = [];
      while (i < s.length && s[i] !== ']') {
        list.push(value(',]'));
        if (s[i] === ',') i++;
      }
      i++;
      return list;
    }
    return scalar(stops);
  };
  const obj = (end: string): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    while (i < s.length && s[i] !== end) {
      const key = scalar('=,' + end);
      if (s[i] !== '=') throw new SyntaxError(`Expected: '=', received: '${s[i] ?? 'EOF'}' for input:\n${s}`);
      i++;
      let v = value(',' + end);
      // `Values=/a,/b`: a bare item after a comma continues the list.
      while (s[i] === ',' && !/^[^,=}\]]*=/.test(s.slice(i + 1)) && s[i + 1] !== '{') {
        i++;
        v = ([] as unknown[]).concat(v, scalar(',' + end));
      }
      out[key] = v;
      if (s[i] === ',') i++;
    }
    return out;
  };
  return obj('\u0000');
}

/** An option's values as objects: shorthand, a JSON object, or the elements of a JSON list (already parsed by `many`). */
export const items = (x: AppCtx, k: string): Record<string, unknown>[] => (x.many(k) as unknown[]).flatMap((v) => {
  const p = typeof v === 'string' ? parseShorthand(v) : v;
  return (Array.isArray(p) ? p : [p]) as Record<string, unknown>[];
});

/** Describe calls need their own permission (`rds:DescribeDBInstances`), like every other action. */
export function authorizeRead(x: AppCtx, service: string): void {
  if (!x.op.startsWith('describe-')) return;
  const title = x.op.split('-').map((w) => (w === 'db' ? 'DB' : w[0].toUpperCase() + w.slice(1))).join('');
  authorize(x.c, `${service}:${title}`, title);
}

const list = (v: unknown): string[] => (v === undefined ? [] : ([] as unknown[]).concat(v).map(String));

export function int(x: AppCtx, k: string, label: string): number | undefined {
  const v = x.one(k);
  if (v === undefined) return undefined;
  if (!/^-?\d+$/.test(v.trim())) throw x.usage(`\nParameter validation failed:\nInvalid type for parameter ${label}, value: ${v}, type: <class 'str'>, valid types: <class 'int'>\n`);
  return Number(v);
}

function needInt(x: AppCtx, k: string, label: string): number {
  const n = int(x, k, label);
  if (n === undefined) throw x.usage(`\naws: error: the following arguments are required: --${k}\n`);
  return n;
}

function tagsFrom(x: AppCtx): Tags {
  const out: Tags = {};
  for (const t of items(x, 'tags')) out[String(t.Key)] = String(t.Value ?? '');
  return out;
}

function action(a: Record<string, unknown>): elb.Action {
  const type = String(a.Type ?? '').toLowerCase();
  if (type === 'fixed-response') {
    const f = (a.FixedResponseConfig ?? {}) as Record<string, unknown>;
    return { type: 'fixed-response', fixed: { statusCode: String(f.StatusCode ?? ''), contentType: f.ContentType === undefined ? undefined : String(f.ContentType), body: f.MessageBody === undefined ? undefined : String(f.MessageBody) } };
  }
  if (type === 'redirect') {
    const r = (a.RedirectConfig ?? {}) as Record<string, unknown>;
    const v = (k: string) => (r[k] === undefined ? undefined : String(r[k]));
    return { type: 'redirect', redirect: { protocol: v('Protocol'), port: v('Port'), host: v('Host'), path: v('Path'), query: v('Query'), statusCode: v('StatusCode') ?? '' } };
  }
  const fc = a.ForwardConfig as { TargetGroups?: { TargetGroupArn?: string }[] } | undefined;
  return { type: type as 'forward', targetGroupArn: String(a.TargetGroupArn ?? fc?.TargetGroups?.[0]?.TargetGroupArn ?? '') };
}

function condition(c: Record<string, unknown>): elb.Condition {
  const field = String(c.Field ?? '') as elb.Condition['field'];
  const cfg = (c.PathPatternConfig ?? c.HostHeaderConfig) as { Values?: unknown } | undefined;
  return { field, values: list(c.Values ?? cfg?.Values) };
}

function healthFrom(x: AppCtx): Partial<elb.HealthCheck> {
  const h: Partial<elb.HealthCheck> = {};
  const path = x.one('health-check-path');
  if (path !== undefined) h.path = path;
  const port = x.one('health-check-port');
  if (port !== undefined) h.port = port;
  const proto = x.one('health-check-protocol');
  if (proto !== undefined && proto !== 'HTTP') throw new AwsError('ValidationError', `opsipelago: health check protocol '${proto}' is not simulated (HTTP)`, x.op);
  const nums: [string, keyof elb.HealthCheck, string][] = [
    ['health-check-interval-seconds', 'interval', 'HealthCheckIntervalSeconds'],
    ['health-check-timeout-seconds', 'timeout', 'HealthCheckTimeoutSeconds'],
    ['healthy-threshold-count', 'healthy', 'HealthyThresholdCount'],
    ['unhealthy-threshold-count', 'unhealthy', 'UnhealthyThresholdCount'],
  ];
  for (const [k, key, label] of nums) {
    const n = int(x, k, label);
    if (n !== undefined) (h as Record<string, unknown>)[key] = n;
  }
  const m = x.one('matcher');
  if (m !== undefined) h.matcher = String((parseShorthand(m) as Record<string, unknown>).HttpCode ?? m);
  if (x.flag('health-check-enabled')) h.enabled = true;
  if (x.flag('no-health-check-enabled')) h.enabled = false;
  return h;
}

// ------------------------------------------------------------------ elbv2

/** `--certificates CertificateArn=arn:...` */
const certs = (x: AppCtx) => items(x, 'certificates').map((v) => String(v.CertificateArn ?? ''));

export function elbv2(x: AppCtx): unknown {
  authorizeRead(x, 'elasticloadbalancing');
  const { c } = x;
  const now = c.state.clock;
  const inRegion = <T extends { region: string }>(l: T[]) => l.filter((v) => v.region === c.region);
  const e = elb.elbOf(c.aws);
  switch (x.op) {
    case 'create-load-balancer': {
      const lb = elb.createLoadBalancer(c, { name: x.need('name'), subnets: x.many('subnets'), sgIds: x.many('security-groups'), scheme: x.one('scheme'), type: x.one('type'), tags: tagsFrom(x) });
      return { LoadBalancers: [elb.lbShape(c.aws, lb, now)] };
    }
    case 'describe-load-balancers': {
      const names = x.many('names');
      const arns = x.many('load-balancer-arns');
      const refs = [...names, ...arns];
      const lbs = refs.length ? refs.map((r) => elb.lbOf(c, r, 'DescribeLoadBalancers')) : inRegion(e.lbs);
      return { LoadBalancers: lbs.map((lb) => elb.lbShape(c.aws, lb, now)) };
    }
    case 'delete-load-balancer':
      elb.deleteLoadBalancer(c, x.need('load-balancer-arn'));
      return undefined;
    case 'set-security-groups': {
      const lb = elb.setSecurityGroups(c, x.need('load-balancer-arn'), x.many('security-groups'));
      return { SecurityGroupIds: [...lb.sgIds] };
    }
    case 'create-target-group': {
      const tg = elb.createTargetGroup(c, { name: x.need('name'), protocol: x.one('protocol'), port: int(x, 'port', 'Port'), vpcId: x.one('vpc-id'), targetType: x.one('target-type'), health: healthFrom(x), tags: tagsFrom(x) });
      return { TargetGroups: [elb.tgShape(c.aws, tg)] };
    }
    case 'modify-target-group': {
      const tg = elb.modifyTargetGroup(c, x.need('target-group-arn'), healthFrom(x));
      return { TargetGroups: [elb.tgShape(c.aws, tg)] };
    }
    case 'describe-target-groups': {
      const refs = [...x.many('names'), ...x.many('target-group-arns')];
      const lbArn = x.one('load-balancer-arn');
      let tgs = refs.length ? refs.map((r) => elb.tgOf(c, r, 'DescribeTargetGroups')) : inRegion(e.tgs);
      if (lbArn) {
        elb.lbOf(c, lbArn, 'DescribeTargetGroups');
        tgs = tgs.filter((t) => elb.lbsOfTg(c.aws, t.arn).some((l) => l.arn === lbArn));
      }
      return { TargetGroups: tgs.map((t) => elb.tgShape(c.aws, t)) };
    }
    case 'delete-target-group':
      elb.deleteTargetGroup(c, x.need('target-group-arn'));
      return undefined;
    case 'register-targets':
    case 'deregister-targets': {
      const arn = x.need('target-group-arn');
      const targets = items(x, 'targets').map((t) => ({ id: String(t.Id), port: t.Port === undefined ? undefined : Number(t.Port) }));
      if (!targets.length) throw x.usage('\naws: error: the following arguments are required: --targets\n');
      if (x.op === 'register-targets') elb.registerTargets(c, arn, targets);
      else elb.deregisterTargets(c, arn, targets);
      return undefined;
    }
    case 'describe-target-health': {
      const tg = elb.tgOf(c, x.need('target-group-arn'), 'DescribeTargetHealth');
      const only = items(x, 'targets').map((t) => String(t.Id));
      const rows = elb.describeHealth(c.state, tg).filter((r) => !only.length || only.includes(r.t.id));
      return { TargetHealthDescriptions: rows.map((r) => elb.healthShape(tg, r.t, r.h)) };
    }
    case 'create-listener': {
      const l = elb.createListener(c, x.need('load-balancer-arn'), x.one('protocol') ?? 'HTTP', needInt(x, 'port', 'Port'), items(x, 'default-actions').map(action), { certificates: certs(x), sslPolicy: x.one('ssl-policy') });
      return { Listeners: [elb.listenerShape(l)] };
    }
    case 'describe-listeners': {
      const lbArn = x.one('load-balancer-arn');
      const arns = x.many('listener-arns');
      if (!lbArn && !arns.length) throw new AwsError('ValidationError', 'You must specify either listener ARNs or a load balancer ARN', 'DescribeListeners');
      if (lbArn) elb.lbOf(c, lbArn, 'DescribeListeners');
      const ls = arns.length ? arns.map((a) => elb.listenerOf(c, a, 'DescribeListeners')) : e.listeners.filter((l) => l.lbArn === lbArn);
      return { Listeners: ls.map(elb.listenerShape) };
    }
    case 'modify-listener': {
      const acts = x.many('default-actions').length ? items(x, 'default-actions').map(action) : undefined;
      const l = elb.modifyListener(c, x.need('listener-arn'), acts, int(x, 'port', 'Port'), { protocol: x.one('protocol'), certificates: certs(x), sslPolicy: x.one('ssl-policy') });
      return { Listeners: [elb.listenerShape(l)] };
    }
    case 'add-listener-certificates':
      return { Certificates: elb.addListenerCertificates(c, x.need('listener-arn'), certs(x)).map((CertificateArn) => ({ CertificateArn, IsDefault: false })) };
    case 'remove-listener-certificates':
      elb.removeListenerCertificates(c, x.need('listener-arn'), certs(x));
      return undefined;
    case 'describe-listener-certificates':
      return { Certificates: (elb.listenerOf(c, x.need('listener-arn'), 'DescribeListenerCertificates').certificates ?? []).map((CertificateArn, i) => ({ CertificateArn, IsDefault: i === 0 })) };
    case 'delete-listener':
      elb.deleteListener(c, x.need('listener-arn'));
      return undefined;
    case 'create-rule': {
      const lArn = x.need('listener-arn');
      const r = elb.createRule(c, lArn, needInt(x, 'priority', 'Priority'), items(x, 'conditions').map(condition), items(x, 'actions').map(action));
      const l = elb.listenerOf(c, lArn, 'CreateRule');
      return { Rules: elb.ruleShapes(l).filter((s) => s.RuleArn === r.arn) };
    }
    case 'describe-rules': {
      const l = elb.listenerOf(c, x.need('listener-arn'), 'DescribeRules');
      return { Rules: elb.ruleShapes(l) };
    }
    case 'delete-rule':
      elb.deleteRule(c, x.need('rule-arn'));
      return undefined;
    case 'add-tags':
    case 'describe-tags': {
      const arns = x.many('resource-arns');
      const find = (arn: string) => e.lbs.find((l) => l.arn === arn) ?? e.tgs.find((t) => t.arn === arn);
      const missing = arns.find((a) => !find(a));
      if (missing) throw new AwsError(missing.includes(':targetgroup/') ? 'TargetGroupNotFound' : 'LoadBalancerNotFound', missing.includes(':targetgroup/') ? `Target groups '[${missing}]' not found` : `Load balancer '${missing}' not found`, x.op === 'add-tags' ? 'AddTags' : 'DescribeTags');
      if (x.op === 'add-tags') {
        for (const a of arns) Object.assign(find(a)!.tags, tagsFrom(x));
        return undefined;
      }
      return { TagDescriptions: arns.map((a) => elb.tagShape(a, find(a)!.tags)) };
    }
  }
  return null;
}

/** `aws elbv2 wait load-balancer-available | load-balancers-deleted | target-in-service`: the clock jumps 15 s per poll. */
export function elbv2Wait(x: AppCtx, waiter: string, reconcile: () => void): string | null {
  const { c } = x;
  const e = elb.elbOf(c.aws);
  const POLL = 15_000;
  if (waiter === 'load-balancer-available' || waiter === 'load-balancers-deleted') {
    const refs = [...x.many('names'), ...x.many('load-balancer-arns')];
    const lbs = (refs.length ? refs.map((r) => e.lbs.find((l) => l.arn === r || l.name === r)) : e.lbs.filter((l) => l.region === c.region));
    if (waiter === 'load-balancers-deleted') return lbs.some(Boolean) ? 'Waiter LoadBalancersDeleted failed: Max attempts exceeded' : null;
    if (lbs.some((l) => !l)) return 'Waiter LoadBalancerAvailable failed: Waiter encountered a terminal failure state: Matched expected service error code: LoadBalancerNotFound';
    const ready = Math.max(...lbs.map((l) => l!.created + elb.LB_PROVISION_MS));
    while (c.state.clock < ready) c.state.clock += POLL;
    return null;
  }
  if (waiter === 'target-in-service') {
    const tg = elb.tgOf(c, x.need('target-group-arn'), 'DescribeTargetHealth');
    const only = items(x, 'targets').map((t) => String(t.Id));
    for (let n = 0; n < 40; n++) {
      reconcile();
      const rows = elb.describeHealth(c.state, tg).filter((r) => !only.length || only.includes(r.t.id));
      if (rows.length && rows.every((r) => r.h.state === 'healthy')) return null;
      c.state.clock += POLL;
    }
    return 'Waiter TargetInService failed: Max attempts exceeded. Previously accepted state: For expression "TargetHealthDescriptions[].TargetHealth.State" all members did not match expected path: "healthy"';
  }
  throw x.usage(`\naws: [ERROR]: argument wait: Found invalid choice '${waiter}'\n\nopsipelago: elbv2 waiters: load-balancer-available, load-balancers-deleted, target-in-service\n`);
}

// ------------------------------------------------------------------ autoscaling

function ltRef(spec: string): { id?: string; name?: string; version?: string } {
  const p = parseShorthand(spec) as Record<string, unknown>;
  return { id: p.LaunchTemplateId === undefined ? undefined : String(p.LaunchTemplateId), name: p.LaunchTemplateName === undefined ? undefined : String(p.LaunchTemplateName), version: p.Version === undefined ? undefined : String(p.Version) };
}

function asgTags(x: AppCtx): asg.AsgTag[] {
  return items(x, 'tags').map((t) => ({ key: String(t.Key), value: String(t.Value ?? ''), propagate: String(t.PropagateAtLaunch ?? 'false').toLowerCase() === 'true' }));
}

export function autoscaling(x: AppCtx): unknown {
  authorizeRead(x, 'autoscaling');
  const { c } = x;
  const groups = () => asg.asgsOf(c.aws).filter((g) => g.region === c.region);
  const name = () => x.need('auto-scaling-group-name');
  switch (x.op) {
    case 'create-auto-scaling-group': {
      const spec = x.one('launch-template');
      if (!spec) {
        if (x.one('launch-configuration-name')) throw new AwsError('ValidationError', 'opsipelago: launch configurations are not simulated (AWS retired them); use --launch-template', 'CreateAutoScalingGroup');
        throw new AwsError('ValidationError', 'Valid requests must contain either LaunchTemplate, LaunchConfigurationName, InstanceId or MixedInstancesPolicy parameter.', 'CreateAutoScalingGroup');
      }
      asg.createAsg(c, {
        name: name(),
        lt: ltRef(spec),
        min: needInt(x, 'min-size', 'MinSize'),
        max: needInt(x, 'max-size', 'MaxSize'),
        desired: int(x, 'desired-capacity', 'DesiredCapacity'),
        subnets: (x.one('vpc-zone-identifier') ?? '').split(',').map((s) => s.trim()).filter(Boolean),
        targetGroups: x.many('target-group-arns'),
        healthCheckType: x.one('health-check-type'),
        grace: int(x, 'health-check-grace-period', 'HealthCheckGracePeriod'),
        tags: asgTags(x),
      });
      return undefined;
    }
    case 'update-auto-scaling-group': {
      const spec = x.one('launch-template');
      const zones = x.one('vpc-zone-identifier');
      asg.updateAsg(c, name(), {
        min: int(x, 'min-size', 'MinSize'),
        max: int(x, 'max-size', 'MaxSize'),
        desired: int(x, 'desired-capacity', 'DesiredCapacity'),
        lt: spec ? ltRef(spec) : undefined,
        healthCheckType: x.one('health-check-type'),
        grace: int(x, 'health-check-grace-period', 'HealthCheckGracePeriod'),
        subnets: zones ? zones.split(',').map((s) => s.trim()).filter(Boolean) : undefined,
      });
      return undefined;
    }
    case 'describe-auto-scaling-groups': {
      const names = x.many('auto-scaling-group-names');
      const gs = groups().filter((g) => !names.length || names.includes(g.name));
      return { AutoScalingGroups: gs.map((g) => asg.asgShape(c.aws, g)) };
    }
    case 'describe-auto-scaling-instances': {
      const ids = x.many('instance-ids');
      const rows = groups().flatMap((g) => g.instances.filter((m) => !ids.length || ids.includes(m.id)).map((m) => {
        const s = asg.instanceShape(c.aws, g, m);
        return { InstanceId: s.InstanceId, InstanceType: s.InstanceType, AutoScalingGroupName: g.name, AvailabilityZone: s.AvailabilityZone, LifecycleState: s.LifecycleState, HealthStatus: 'HEALTHY', LaunchTemplate: s.LaunchTemplate, ProtectedFromScaleIn: false };
      }));
      return { AutoScalingInstances: rows };
    }
    case 'set-desired-capacity':
      asg.setDesiredCapacity(c, name(), needInt(x, 'desired-capacity', 'DesiredCapacity'));
      return undefined;
    case 'delete-auto-scaling-group':
      asg.deleteAsg(c, name(), x.flag('force-delete'));
      return undefined;
    case 'describe-scaling-activities': {
      const n = x.one('auto-scaling-group-name');
      const max = int(x, 'max-items', 'MaxItems');
      const gs = n ? [asg.asgOf(c, n, 'DescribeScalingActivities')] : groups();
      const acts = gs.flatMap((g) => g.activities.map((a) => ({ g, a }))).sort((p, q) => q.a.start - p.a.start);
      return { Activities: acts.slice(0, max ?? 100).map(({ g, a }) => asg.activityShape(g, a)) };
    }
    case 'terminate-instance-in-auto-scaling-group': {
      const yes = x.flag('should-decrement-desired-capacity');
      const no = x.flag('no-should-decrement-desired-capacity');
      if (!yes && !no) throw x.usage('\naws: error: the following arguments are required: --should-decrement-desired-capacity | --no-should-decrement-desired-capacity\n');
      const id = x.need('instance-id');
      const act = asg.terminateInAsg(c, id, yes);
      const g = asg.asgsOf(c.aws).find((v) => v.activities.includes(act))!;
      return { Activity: asg.activityShape(g, act) };
    }
    case 'attach-load-balancer-target-groups':
    case 'detach-load-balancer-target-groups':
      asg.setTargetGroups(c, name(), x.many('target-group-arns'), x.op.startsWith('attach'));
      return undefined;
    case 'put-scaling-policy': {
      const type = x.one('policy-type') ?? 'SimpleScaling';
      const cfgText = x.one('target-tracking-configuration');
      if (type === 'TargetTrackingScaling' && !cfgText) throw new AwsError('ValidationError', 'TargetTrackingConfiguration is required for a policy of type TargetTrackingScaling', 'PutScalingPolicy');
      const cfg = (cfgText ? parseShorthand(cfgText) : {}) as { PredefinedMetricSpecification?: { PredefinedMetricType?: string }; TargetValue?: unknown; DisableScaleIn?: unknown };
      const g = asg.asgOf(c, name(), 'PutScalingPolicy');
      const p = asg.putScalingPolicy(c, g.name, x.need('policy-name'), { metric: cfg.PredefinedMetricSpecification?.PredefinedMetricType, target: Number(cfg.TargetValue), disableScaleIn: String(cfg.DisableScaleIn) === 'true' }, type);
      return { PolicyARN: p.arn, Alarms: asg.alarmNames(g, p).map((n) => ({ AlarmName: n, AlarmARN: `arn:aws:cloudwatch:${c.region}:${c.aws.account}:alarm:${n}` })) };
    }
    case 'describe-policies': {
      const n = x.one('auto-scaling-group-name');
      const names = x.many('policy-names');
      const gs = n ? [asg.asgOf(c, n, 'DescribePolicies')] : groups();
      return { ScalingPolicies: gs.flatMap((g) => g.policies.filter((p) => !names.length || names.includes(p.name)).map((p) => asg.policyShape(g, p, c.region, c.aws.account))) };
    }
    case 'delete-policy':
      asg.deletePolicy(c, name(), x.need('policy-name'));
      return undefined;
    case 'start-instance-refresh': {
      const prefs = x.one('preferences');
      const p = (prefs ? parseShorthand(prefs) : {}) as { MinHealthyPercentage?: unknown; InstanceWarmup?: unknown };
      const r = asg.startInstanceRefresh(c, name(), p.MinHealthyPercentage === undefined ? 90 : Number(p.MinHealthyPercentage), p.InstanceWarmup === undefined ? undefined : Number(p.InstanceWarmup));
      return { InstanceRefreshId: r.id };
    }
    case 'describe-instance-refreshes': {
      const g = asg.asgOf(c, name(), 'DescribeInstanceRefreshes');
      return { InstanceRefreshes: g.refreshes.map((r) => asg.refreshShape(g, r)) };
    }
    case 'cancel-instance-refresh':
      return { InstanceRefreshId: asg.cancelInstanceRefresh(c, name()).id };
  }
  return null;
}

// ------------------------------------------------------------------ EC2 launch templates

function ltData(x: AppCtx): asg.LtData {
  const raw = x.need('launch-template-data');
  const d = parseShorthand(raw);
  if (!d || typeof d !== 'object' || Array.isArray(d)) throw x.usage(`\nError parsing parameter '--launch-template-data': Invalid JSON:\n${raw}\n`);
  return d as asg.LtData;
}

function ltRefOf(x: AppCtx): { id?: string; name?: string } {
  const id = x.one('launch-template-id');
  const name = x.one('launch-template-name');
  if (!id && !name) throw new AwsError('MissingParameter', 'The request must contain the parameter LaunchTemplateName or LaunchTemplateId', x.op.split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(''));
  return { id, name };
}

export function launchTemplates(x: AppCtx, tagSpecs: (type: string) => Tags): unknown {
  authorizeRead(x, 'ec2');
  const { c } = x;
  switch (x.op) {
    case 'create-launch-template': {
      const lt = asg.createLaunchTemplate(c, x.need('launch-template-name'), ltData(x), x.one('version-description'), tagSpecs('launch-template'));
      return { LaunchTemplate: asg.ltShape(lt) };
    }
    case 'create-launch-template-version': {
      const { lt, v } = asg.createLaunchTemplateVersion(c, ltRefOf(x), ltData(x), x.one('source-version'), x.one('version-description'));
      return { LaunchTemplateVersion: asg.ltVersionShape(lt, v) };
    }
    case 'describe-launch-templates': {
      const names = x.many('launch-template-names');
      const ids = x.many('launch-template-ids');
      const all = asg.templatesOf(c.aws).filter((t) => t.region === c.region);
      for (const n of names) if (!all.some((t) => t.name === n)) throw new AwsError('InvalidLaunchTemplateName.NotFoundException', 'At least one of the launch templates specified in the request does not exist.', 'DescribeLaunchTemplates');
      for (const id of ids) if (!all.some((t) => t.id === id)) throw new AwsError('InvalidLaunchTemplateId.NotFound', `The specified launch template, with template ID ${id}, does not exist.`, 'DescribeLaunchTemplates');
      const sel = all.filter((t) => (!names.length && !ids.length) || names.includes(t.name) || ids.includes(t.id));
      return { LaunchTemplates: sel.map(asg.ltShape) };
    }
    case 'describe-launch-template-versions': {
      const lt = asg.ltOf(c, ltRefOf(x), 'DescribeLaunchTemplateVersions');
      const wanted = x.many('versions');
      const vs = wanted.length ? wanted.map((w) => asg.versionOf(lt, w, 'DescribeLaunchTemplateVersions')) : [...lt.versions].sort((a, b) => b.number - a.number);
      return { LaunchTemplateVersions: vs.map((v) => asg.ltVersionShape(lt, v)) };
    }
    case 'modify-launch-template': {
      const lt = asg.modifyLaunchTemplate(c, ltRefOf(x), x.need('default-version'));
      return { LaunchTemplate: asg.ltShape(lt) };
    }
    case 'delete-launch-template':
      return { LaunchTemplate: asg.ltShape(asg.deleteLaunchTemplate(c, ltRefOf(x))) };
  }
  return null;
}
