/** Pre-existing AWS resources for a mission, backdated so the account has a cost history. */
import { addDefaultVpc, allocateAddress, associateAddress, createVolume, INSTANCE_TYPES, runInstances, type Caller } from '../../sim/aws/api';
import { createAlias, createKey } from '../../sim/aws/kms';
import { changeRecords, createHostedZone, r53Of } from '../../sim/aws/route53';
import type { RecordType } from '../../sim/netsim/types';
import type { SimState } from '../../sim/state';
import type { InitialStateSpec } from '../types';

const DAY = 86400_000;

export function seedAwsResources(state: SimState, spec: NonNullable<InitialStateSpec['aws']>): void {
  if (!state.aws) return;
  // Seeded resources were made before the mission, by someone with rights: IAM is not checked for them
  // (the learner may well be read-only). The account root is not an IAM user, so `authorize` lets it pass.
  const c: Caller = { aws: state.aws, user: '__account_root__', region: spec.region ?? 'us-east-1', state };
  const byName: Record<string, string> = {};
  for (const s of spec.instances ?? []) {
    if (s.region) addDefaultVpc(state.aws, s.region);
    const [i] = runInstances(s.region ? { ...c, region: s.region } : c, { ami: 'ami-04b70fa74e45c3917', type: s.type, tags: { Name: s.name, ...(s.tags ?? {}) }, publicIp: s.publicIp ?? false, volumeSize: s.disk });
    const at = state.clock - s.daysAgo * DAY;
    i.launched = at;
    i.since = at;
    i.state = 'running';
    const root = state.aws.volumes.find((v) => v.id === i.rootVolume);
    if (root) root.created = at;
    byName[s.name] = i.id;
    if (s.state === 'stopped') {
      // It ran for a while, then was stopped: the ledger keeps what it cost.
      const stoppedAt = state.clock - (s.stoppedDaysAgo ?? 0) * DAY;
      (state.aws.ledger ??= []).push({ service: 'Amazon Elastic Compute Cloud - Compute', usageType: `BoxUsage:${i.type}`, resource: i.id, tags: { ...i.tags }, rate: INSTANCE_TYPES[i.type].hourly, from: at, to: stoppedAt });
      i.state = 'stopped';
      i.since = stoppedAt;
      const m = state.machines?.[i.machine];
      if (m?.machine) m.machine.up = false;
    }
  }
  for (const s of spec.volumes ?? []) {
    const v = createVolume(c, s.size, `${c.region}a`, s.type ?? 'gp3', { ...(s.tags ?? {}) });
    v.created = state.clock - s.daysAgo * DAY;
  }
  for (const s of spec.addresses ?? []) {
    const a = allocateAddress(c, { ...(s.tags ?? {}) });
    a.allocated = state.clock - s.daysAgo * DAY;
    if (s.attachTo) associateAddress(c, a.allocationId, byName[s.attachTo]);
  }
  for (const s of spec.kmsKeys ?? []) {
    const k = createKey(c, { description: s.description, policy: s.policy ? JSON.stringify(s.policy) : undefined });
    k.created = k.billedFrom = state.clock - (s.daysAgo ?? 30) * DAY;
    k.rotation = !!s.rotation;
    createAlias(c, `alias/${s.alias}`, k.id);
  }
  for (const s of spec.domains ?? []) {
    r53Of(state.aws).domains.push({ name: s.name, nameservers: s.nameservers ?? ['ns1.parked-dns.example', 'ns2.parked-dns.example'], created: state.clock - 400 * DAY, expires: state.clock + 330 * DAY });
  }
  for (const [i, s] of (spec.zones ?? []).entries()) {
    const { zone } = createHostedZone(c, s.name, `seed-${i}`);
    zone.created = state.clock - (s.daysAgo ?? 30) * DAY;
    if (s.records?.length) changeRecords(c, zone.id, s.records.map((r) => ({ action: 'CREATE', set: { name: r.name, type: r.type as RecordType, ttl: r.ttl ?? 300, values: r.values } })));
    const domain = r53Of(state.aws).domains.find((d) => d.name === s.name);
    if (s.delegated && domain) domain.nameservers = [...zone.ns];
  }
  if (state.aws.route53) state.aws.route53.changes = [];
  for (const s of spec.buckets ?? []) {
    const created = state.clock - (s.daysAgo ?? 30) * DAY;
    const objects = Object.fromEntries(Object.entries(s.objects ?? {}).map(([key, body]) => [key, { body, modified: created, etag: '"' + key.length.toString(16).padStart(32, '0') + '"' }]));
    const policy = s.public ? JSON.stringify({ Version: '2012-10-17', Statement: [{ Sid: 'PublicRead', Effect: 'Allow', Principal: '*', Action: 's3:GetObject', Resource: `arn:aws:s3:::${s.name}/*` }] }) : undefined;
    state.aws.buckets[s.name] = { name: s.name, region: s.region ?? c.region, created, blockPublic: !s.public, ...(policy ? { policy } : {}), ...(s.encryption ? { encryption: s.encryption === 'aws:kms' ? {} : { key: s.encryption } } : {}), objects };
  }
  state.aws.calls = [];
}
