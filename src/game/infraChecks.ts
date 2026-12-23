import { monthlyRunRate } from '../sim/aws/costs';
/** Validator checks for servers, Ansible, AWS and Terraform missions. */
import { createShell } from '../sim/core';
import { publicRead, WORKSTATION_PUBLIC_IP } from '../sim/aws/api';
import { internetPath } from '../sim/aws/shapes';
import { decide, iamOf } from '../sim/aws/iam';
import { egressPath, natsOf, natState, privatePath } from '../sim/aws/vpc';
import { albRequest, describeHealth, elbOf, lbsOfTg, lbState } from '../sim/aws/elb';
import { certStatus, settleAcm, usersOf } from '../sim/aws/acm';
import { endpointsOf, tablesOf } from '../sim/aws/endpoints';
import { findKey, keyState, kmsOf } from '../sim/aws/kms';
import { publicZone, r53Of } from '../sim/aws/route53';
import { asgsOf, lifecycle, templatesOf } from '../sim/aws/asg';
import { dbStatus, endpointOf, rdsOf, snapshotStatus, tidyRds } from '../sim/aws/rds';
import { fnState, lambdaOf, roleOfFn } from '../sim/aws/lambda';
import { snsOf } from '../sim/aws/sns';
import { isInstalled } from '../sim/machines/apt';
import { reach } from '../sim/machines';
import type { SimState } from '../sim/state';
import { answerOnMachine } from '../sim/systemd';
import { Vfs } from '../sim/vfs/vfs';
import type { Check } from './types';
import { INFRA_CHECK_TYPES } from './checkTypes';

export { INFRA_CHECK_TYPES };

export type InfraCheck = Extract<Check, { type: 'packageInstalled' | 'ansibleRun' | 'awsResource' | 'awsHttp' | 'tfState' | 'tfNoChanges' | 'awsRunRate' | 'awsBudget' | 'awsTagged' | 'awsImage' | 'awsCan' | 'awsReach' | 'awsLbHttp' }>;


function get(o: unknown, path: string): unknown {
  if (path.startsWith('tags.')) return (o as { tags?: Record<string, string> }).tags?.[path.slice(5)];
  return path.split('.').reduce<unknown>((x, k) => (x && typeof x === 'object' ? (x as Record<string, unknown>)[k] : undefined), o);
}

/** The alias of a KMS key given by id, ARN or alias (without `alias/`), or null. */
function kmsAlias(state: SimState, ref: string | undefined, region: string): string | null {
  const key = ref ? findKey(state.aws!, ref, region, state.clock) : undefined;
  return key ? (kmsOf(state.aws!).aliases.find((a) => a.keyId === key.id)?.name.slice('alias/'.length) ?? null) : null;
}

function awsObjects(state: SimState, kind: string): Record<string, unknown>[] {
  const aws = state.aws;
  if (!aws) return [];
  switch (kind) {
    case 'bucket':
      return Object.values(aws.buckets).map((b) => ({ ...b, objectCount: Object.keys(b.objects).length, public: publicRead(b), website: !!b.website, sse: b.encryption ? 'aws:kms' : 'AES256', kmsAlias: b.encryption ? (b.encryption.key ? kmsAlias(state, b.encryption.key, b.region) : 'aws/s3') : null }));
    case 'user':
      // A console password is never compared: `passwordReset` turns false once the user changed it.
      return Object.values(aws.users).map((u) => ({ name: u.name, arn: u.arn, console: !!u.login, passwordReset: u.login?.reset ?? false, accessKeys: Object.values(aws.keys).filter((k) => k.user === u.name).length }));
    case 'object':
      return Object.values(aws.buckets).flatMap((b) => Object.entries(b.objects).map(([key, o]) => ({ bucket: b.name, key, ...o, sse: o.kmsKey ? 'aws:kms' : 'AES256', kmsAlias: kmsAlias(state, o.kmsKey, b.region) })));
    case 'instance':
      // What the next API call would report (pending → running, stopping → stopped...).
      return aws.instances.map((i) => ({ ...i, state: i.state === 'pending' && state.clock > i.launched ? 'running' : i.state === 'stopping' ? 'stopped' : i.state === 'shutting-down' ? 'terminated' : i.state, publicIp: i.publicIp ?? null }));
    case 'volume':
      return aws.volumes as unknown as Record<string, unknown>[];
    case 'address':
      return aws.addresses.map((a) => ({ ...a, associated: !!a.instanceId }));
    case 'securityGroup':
      return aws.securityGroups.map((g) => ({ ...g, openPorts: g.ingress.filter((r) => r.cidrs.includes('0.0.0.0/0')).map((r) => r.from) }));
    case 'vpc':
      return aws.vpcs as unknown as Record<string, unknown>[];
    case 'subnet':
      return aws.subnets as unknown as Record<string, unknown>[];
    case 'keyPair':
      return aws.keyPairs as unknown as Record<string, unknown>[];
    case 'igw':
      return aws.igws as unknown as Record<string, unknown>[];
    case 'routeTable':
      return aws.routeTables.map((r) => ({ ...r, internet: r.routes.some((x) => x.dest === '0.0.0.0/0' && x.target.startsWith('igw-')) }));
    case 'natGateway':
      return natsOf(aws).map((n) => ({ ...n, state: natState(n, state.clock) }));
    case 'loadBalancer': {
      const e = elbOf(aws);
      return e.lbs.map((l) => ({ ...l, state: lbState(l, state.clock), listenerPorts: e.listeners.filter((x) => x.lbArn === l.arn).map((x) => x.port) }));
    }
    case 'listener': {
      const e = elbOf(aws);
      return e.listeners.map((l) => ({ ...l, loadBalancer: e.lbs.find((x) => x.arn === l.lbArn)?.name, rules: l.rules.length, certificateDomains: (l.certificates ?? []).map((a) => aws.acm?.certs.find((x) => x.arn === a)?.domain), redirectsTo: l.defaultActions[0]?.redirect?.protocol ?? null, forwardsTo: [...l.defaultActions, ...l.rules.flatMap((r) => r.actions)].map((a) => e.tgs.find((t) => t.arn === a.targetGroupArn)?.name).filter(Boolean) }));
    }
    case 'targetGroup':
      return elbOf(aws).tgs.map((t) => {
        const h = describeHealth(state, t);
        return { ...t, healthPath: t.health.path, matcher: t.health.matcher, targets: h.length, healthy: h.filter((x) => x.h.state === 'healthy').length, unhealthy: h.filter((x) => x.h.state === 'unhealthy').length, loadBalancers: lbsOfTg(aws, t.arn).map((l) => l.name) };
      });
    case 'target':
      return elbOf(aws).tgs.flatMap((t) => describeHealth(state, t).map(({ t: x, h }) => ({ targetGroup: t.name, id: x.id, port: x.port, state: h.state, reason: h.reason ?? null, name: aws.instances.find((i) => i.id === x.id)?.tags.Name ?? null })));
    case 'launchTemplate':
      return templatesOf(aws).map((t) => ({ ...t, latestVersion: Math.max(...t.versions.map((v) => v.number)) }));
    case 'autoScalingGroup':
      return asgsOf(aws).map((g) => ({ ...g, instances: g.instances.length, inService: g.instances.filter((m) => lifecycle(aws, m) === 'InService').length, launchTemplate: g.lt.name, version: g.lt.version, targetGroupCount: g.targetGroups.length, policies: g.policies.map((p) => p.name), refresh: g.refreshes[0]?.status ?? null }));
    case 'dbInstance':
      tidyRds(state, aws);
      return rdsOf(aws).instances.map((d) => ({ ...d, status: dbStatus(d, state.clock), endpoint: endpointOf(d), kmsAlias: d.encrypted ? (d.kmsKey ? kmsAlias(state, d.kmsKey, d.region) : 'aws/rds') : null, az: d.primary.az, standbyAz: d.standby?.az ?? null, pendingClass: d.pending.cls ?? null }));
    case 'dbSubnetGroup':
      return rdsOf(aws).subnetGroups.map((g) => ({ ...g, azs: [...new Set(g.subnetIds.map((id) => aws.subnets.find((s) => s.id === id)?.az))] }));
    case 'dbSnapshot':
      tidyRds(state, aws);
      return rdsOf(aws).snapshots.map((s) => ({ ...s, data: undefined, kmsAlias: s.encrypted ? (s.kmsKey ? kmsAlias(state, s.kmsKey, s.region) : 'aws/rds') : null, status: snapshotStatus(s, state.clock) }));
    case 'alarm':
      return (aws.cw?.alarms ?? []).map((a) => ({ ...a, alarmActions: a.alarmActions, okActions: a.okActions, actionCount: a.alarmActions.length }));
    case 'snsTopic':
      return snsOf(aws).topics.map((t) => ({ ...t, subscriptions: t.subs.length, confirmed: t.subs.filter((x) => x.confirmed).length, protocols: t.subs.map((x) => x.protocol) }));
    case 'snsSubscription':
      return snsOf(aws).topics.flatMap((t) => t.subs.map((x) => ({ topic: t.name, topicArn: t.arn, protocol: x.protocol, endpoint: x.endpoint, confirmed: x.confirmed })));
    case 'lambdaFunction':
      return lambdaOf(aws).functions.map((f) => {
        const last = f.invocations[f.invocations.length - 1];
        return { ...f, files: Object.keys(f.files), state: fnState(f, state.clock), roleName: f.role.split('/').pop(), roleUsable: !!roleOfFn(aws, f), invocations: f.invocations.length, successes: f.invocations.filter((i) => i.status === 'Success').length, lastStatus: last?.status ?? null, lastError: last?.errorType ?? null, lastSource: last?.source ?? null, lastResult: last?.result ?? null, principals: f.policy.map((p) => p.principal) };
      });
    case 'logGroup':
      return (aws.logs?.groups ?? []).map((g) => ({ ...g, retentionDays: g.retentionDays ?? 0, streams: g.streams.length, events: g.streams.reduce((n, x) => n + x.events.length, 0) }));
    case 'hostedZone':
      return r53Of(aws).zones.map((z) => ({ ...z, delegated: publicZone(aws, z.name) === z, recordCount: z.records.length }));
    case 'dnsRecord':
      return r53Of(aws).zones.flatMap((z) => z.records.map((r) => ({ zone: z.name, zoneId: z.id, name: r.name, type: r.type, ttl: r.ttl ?? null, values: r.values ?? [], alias: r.alias?.dnsName ?? null, delegated: publicZone(aws, r.name) === z })));
    case 'certificate':
      settleAcm(state, aws);
      return (aws.acm?.certs ?? []).map((x) => ({ ...x, pem: undefined, status: certStatus(x, state.clock), inUse: usersOf(aws, x.arn).length > 0 }));
    case 'kmsKey':
      return kmsOf(aws).keys.map((k) => ({ ...k, state: keyState(k), alias: kmsAlias(state, k.id, k.region) }));
    case 'vpcEndpoint':
      return endpointsOf(aws).map((e) => ({ ...e, routeTableIds: tablesOf(aws, e) }));
    case 'eventRule':
      return (aws.events?.rules ?? []).map((r) => ({ ...r, targetArns: r.targets.map((t) => t.arn), targetCount: r.targets.length }));
  }
  return [];
}

function readState(state: SimState, dir: string, ws = 'default'): { resources: { module?: string; mode: string; type: string; name: string; instances: { index_key?: unknown; attributes: Record<string, unknown> }[] }[]; outputs: Record<string, { value: unknown }>; serial: number } | null {
  const v = new Vfs(state.fs, { name: 'root', groups: ['root'] });
  let backendType = 'local';
  try {
    backendType = JSON.parse(v.readFile(`${dir}/.terraform/terraform.tfstate`)).backend?.type ?? 'local';
  } catch {
    /* local */
  }
  try {
    if (backendType === 's3') {
      for (const f of v.readdir(dir).filter((x) => x.endsWith('.tf'))) {
        const t = v.readFile(`${dir}/${f}`);
        const bucket = /bucket\s*=\s*"([^"]+)"/.exec(t)?.[1];
        const key = /key\s*=\s*"([^"]+)"/.exec(t)?.[1];
        if (bucket && key && /backend\s+"s3"/.test(t)) {
          const prefix = /workspace_key_prefix\s*=\s*"([^"]+)"/.exec(t)?.[1] ?? 'env:';
          const o = state.aws?.buckets[bucket]?.objects[ws === 'default' ? key : `${prefix}/${ws}/${key}`];
          return o ? JSON.parse(o.body) : null;
        }
      }
      return null;
    }
    return JSON.parse(v.readFile(ws === 'default' ? `${dir}/terraform.tfstate` : `${dir}/terraform.tfstate.d/${ws}/terraform.tfstate`));
  } catch {
    return null;
  }
}

export function evaluateInfra(check: InfraCheck, state: SimState): boolean {
  switch (check.type) {
    case 'packageInstalled':
      return isInstalled(state, check.package) === (check.installed ?? true);
    case 'ansibleRun': {
      let runs = state.ansible?.runs ?? [];
      if (check.playbook) runs = runs.filter((r) => r.playbook.split('/').pop() === check.playbook || r.playbook.endsWith('/' + check.playbook));
      runs = runs.filter((r) => r.check === (check.check ?? false));
      if (check.minRuns !== undefined && runs.length < check.minRuns) return false;
      const last = runs[runs.length - 1];
      if (!last) return false;
      const hosts = Object.entries(last.recap).filter(([h]) => !check.hosts || check.hosts.includes(h));
      if (check.hosts && hosts.length < check.hosts.length) return false;
      return hosts.every(([, c]) => c.failed === 0 && c.unreachable === 0 && (check.changed === undefined || c.changed === check.changed) && (check.minChanged === undefined || c.changed >= check.minChanged));
    }
    case 'awsRunRate': {
      if (!state.aws) return false;
      const usd = monthlyRunRate(state.aws, state.clock);
      return usd <= check.max && usd >= (check.min ?? 0);
    }
    case 'awsBudget': {
      const b = state.aws?.budgets?.find((x) => x.name === check.name);
      return !!b && (check.limit === undefined || b.limit === check.limit) && (check.maxLimit === undefined || b.limit <= check.maxLimit);
    }
    case 'awsImage': {
      const images = (state.aws?.images ?? []).filter((img) => {
        if (check.namePrefix && !img.name.startsWith(check.namePrefix)) return false;
        if (!Object.entries(check.tags ?? {}).every(([k, v]) => img.tags[k] === v)) return false;
        if (check.packages && !check.packages.every((p) => img.snapshot.packages && p in img.snapshot.packages)) return false;
        if (check.file) {
          let text: string | null = null;
          try {
            text = new Vfs(img.snapshot.fs, { name: 'root', groups: ['root'] }).readFile(check.file.path);
          } catch {
            text = null;
          }
          if (text === null || (check.file.contains !== undefined && !text.includes(check.file.contains))) return false;
        }
        if (check.runningAs) {
          const inst = state.aws?.instances.find((i) => i.tags.Name === check.runningAs && i.state !== 'terminated' && i.state !== 'shutting-down');
          if (!inst || inst.ami !== img.id) return false;
        }
        return true;
      });
      return check.count !== undefined ? images.length === check.count : images.length > 0;
    }
    case 'awsTagged': {
      const live = (state.aws?.instances ?? []).filter((i) => i.state !== 'terminated' && i.state !== 'shutting-down');
      return live.length > 0 && live.every((i) => check.key in i.tags && (!check.values || check.values.includes(i.tags[check.key])));
    }
    case 'awsResource': {
      const list = awsObjects(state, check.kind).filter((o) => Object.entries(check.where ?? {}).every(([k, want]) => {
        const v = get(o, k);
        return Array.isArray(v) ? v.map(String).includes(String(want)) : String(v) === String(want);
      }));
      if (check.count !== undefined) return list.length === check.count;
      if (check.min !== undefined) return list.length >= check.min;
      return check.exists === false ? list.length === 0 : list.length > 0;
    }
    case 'awsCan': {
      if (!state.aws) return false;
      const [kind, name] = check.principal.split('/');
      if ((kind !== 'user' && kind !== 'role') || !name) return false;
      // A principal that doesn't exist (yet) can do nothing.
      if (kind === 'user' ? !state.aws.users[name] : !iamOf(state.aws).roles[name]) return !check.allowed;
      return (decide(state.aws, { kind, name }, check.action, check.resource ?? '*') === 'allowed') === check.allowed;
    }
    case 'awsReach': {
      const aws = state.aws;
      if (!aws) return false;
      const byName = (n: string) => aws.instances.find((i) => i.tags.Name === n && i.state !== 'terminated');
      const from = check.from === 'internet' ? 'internet' : byName(check.from);
      const to = check.to === 'internet' ? 'internet' : byName(check.to);
      if (!from || !to || (from === 'internet' && to === 'internet')) return false;
      let reason: string | null;
      if (to === 'internet') reason = egressPath(aws, from as Exclude<typeof from, 'internet'>, state.clock, check.port ?? 443);
      else if (from === 'internet') reason = internetPath(aws, to, check.port ?? 22, WORKSTATION_PUBLIC_IP);
      else reason = privatePath(aws, from, to, check.port ?? 22);
      return (reason === null) === check.allowed;
    }
    case 'awsHttp': {
      const inst = state.aws?.instances.find((i) => i.tags.Name === check.name && i.state !== 'terminated');
      if (!inst?.publicIp || !state.aws) return false;
      if (internetPath(state.aws, inst, check.port ?? 80, WORKSTATION_PUBLIC_IP)) return false;
      const m = state.machines?.[inst.machine];
      if (!m || reach(state, m, inst.publicIp, check.port ?? 80) !== 'ok') return false;
      const r = answerOnMachine(m, check.port ?? 80, check.path ?? '/');
      return !!r && r.kind === 'response' && r.res.status < 400 && (!check.contains || r.res.body.includes(check.contains));
    }
    case 'awsLbHttp': {
      const lb = state.aws ? elbOf(state.aws).lbs.find((l) => l.name === check.name) : undefined;
      if (!lb) return false;
      const port = check.port ?? 80;
      const path = check.path ?? '/';
      const r = albRequest(state, { key: `http://${lb.dnsName}${port === 80 ? '' : ':' + port}${path}`, host: lb.dnsName, port, path, method: 'GET' }, true);
      if (r?.kind !== 'response') return false;
      const okStatus = check.status !== undefined ? r.res.status === check.status : r.res.status < 400;
      return okStatus && (!check.contains || r.res.body.includes(check.contains));
    }
    case 'tfState': {
      const st = readState(state, check.dir, check.workspace);
      if (!st) return check.exists === false && !check.address && !check.output;
      if (check.output) {
        const o = st.outputs[check.output];
        if (!o) return check.exists === false;
        return check.equals === undefined || JSON.stringify(o.value) === JSON.stringify(check.equals) || String(o.value) === String(check.equals);
      }
      const addrs = st.resources.flatMap((r) =>
        r.instances.map((i) => ({ addr: `${r.module ? r.module + '.' : ''}${r.mode === 'data' ? 'data.' : ''}${r.type}.${r.name}${i.index_key === undefined ? '' : typeof i.index_key === 'number' ? `[${i.index_key}]` : `["${i.index_key}"]`}`, attrs: i.attributes, base: `${r.module ? r.module + '.' : ''}${r.type}.${r.name}` })),
      );
      if (check.count !== undefined) return addrs.filter((a) => a.addr.startsWith('data.') === false).length === check.count;
      if (!check.address) return true;
      const hit = addrs.filter((a) => a.addr === check.address || a.base === check.address);
      if (check.exists === false) return hit.length === 0;
      if (!hit.length) return false;
      if (check.attr) return hit.some((h) => String(get(h.attrs, check.attr!)) === String(check.equals));
      return true;
    }
    case 'tfNoChanges': {
      // Plan on a copy of the world: nothing the learner sees changes.
      const copy = structuredClone(state);
      copy.cwd = check.dir;
      const r = createShell(copy).run(`${check.workspace ? `TF_WORKSPACE=${check.workspace} ` : ''}terraform plan -detailed-exitcode -lock=false -input=false`);
      return r.exitCode === 0;
    }
  }
}

export function describeInfra(check: InfraCheck): string {
  switch (check.type) {
    case 'packageInstalled':
      return `package \`${check.package}\` should ${check.installed === false ? 'not ' : ''}be installed`;
    case 'ansibleRun':
      return `\`ansible-playbook ${check.playbook ?? ''}\` should ${check.check ? 'dry-run (--check) ' : ''}complete with no failed or unreachable hosts${check.changed === 0 ? ' and nothing changed (idempotent)' : ''}`;
    case 'awsRunRate':
      return 'the AWS account should cost ' + (check.min !== undefined ? 'between USD ' + check.min + ' and ' : 'at most ') + 'USD ' + check.max + ' per month at its current run rate';
    case 'awsBudget':
      return 'an AWS budget `' + check.name + '` should exist' + (check.limit !== undefined ? ' with a limit of USD ' + check.limit : '');
    case 'awsImage':
      return 'a custom AMI' + (check.namePrefix ? ' named ' + check.namePrefix + '...' : '') + (check.packages ? ' with ' + check.packages.join(', ') + ' installed' : '') + (check.runningAs ? ', running as ' + check.runningAs : '') + ' should exist';
    case 'awsTagged':
      return 'every EC2 instance should have the tag `' + check.key + '`' + (check.values ? ' (' + check.values.join(' or ') + ')' : '');
    case 'awsResource': {
      const w = Object.entries(check.where ?? {}).map(([k, v]) => `${k} = ${v}`).join(', ');
      const n = check.count !== undefined ? `exactly ${check.count}` : check.exists === false ? 'no' : 'a';
      return `there should be ${n} ${check.kind}${check.count !== undefined && check.count !== 1 ? 's' : ''}${w ? ` with ${w}` : ''}`;
    }
    case 'awsCan':
      return `\`${check.principal}\` should ${check.allowed ? '' : 'NOT '}be allowed to \`${check.action}\`${check.resource && check.resource !== '*' ? ` on \`${check.resource}\`` : ''}`;
    case 'awsReach':
      return `\`${check.from}\` should ${check.allowed ? '' : 'NOT '}reach \`${check.to}\`${check.port ? ` on tcp/${check.port}` : ''}`;
    case 'awsHttp':
      return `the instance \`${check.name}\` should answer on port ${check.port ?? 80} from the internet${check.contains ? ` with \`${check.contains}\`` : ''}`;
    case 'awsLbHttp':
      return `the load balancer \`${check.name}\` should answer${check.path && check.path !== '/' ? ` on ${check.path}` : ''} from the internet${check.status !== undefined ? ` with HTTP ${check.status}` : ''}${check.contains ? ` with \`${check.contains}\`` : ''}`;
    case 'tfState':
      if (check.output) return `Terraform output \`${check.output}\`${check.equals !== undefined ? ` should be \`${check.equals}\`` : ' should exist'}`;
      if (check.count !== undefined) return `Terraform state in \`${check.dir}\` should hold ${check.count} resources`;
      return `\`${check.address}\` should ${check.exists === false ? 'not ' : ''}be in the Terraform state${check.workspace ? ` of workspace \`${check.workspace}\`` : ''}${check.attr ? ` with ${check.attr} = ${check.equals}` : ''}`;
    case 'tfNoChanges':
      return `\`terraform plan\` in \`${check.dir}\`${check.workspace ? ` (workspace \`${check.workspace}\`)` : ''} should report no changes`;
  }
}
