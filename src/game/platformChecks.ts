/** Validator checks for platform tools (HashiCorp Vault). */
import { capabilitiesOf, allowed } from '../sim/vault/policy';
import { attachWorld, findMachine } from '../sim/machines';
import { connect } from '../sim/pg/server';
import { superSql } from '../sim/pg/seed';
import { alive } from '../sim/pgadmin/conn';
import { DEFAULT_PREFS } from '../sim/pgadmin/types';
import { describeRedis, evaluateRedis, RedisCheck } from './redisChecks';
import { applyRetention, brokerUp, endOffset, isr, leader } from '../sim/kafka/cluster';
import { advance, membersOf, skippedCount } from '../sim/kafka/traffic';
import type { SimState } from '../sim/state';
import { Vfs } from '../sim/vfs/vfs';
import type { Check } from './types';
import { PLATFORM_CHECK_TYPES } from './checkTypes';

export { PLATFORM_CHECK_TYPES };
export type PlatformCheck = Extract<Check, { type: (typeof PLATFORM_CHECK_TYPES)[number] }>;

function read(state: SimState, path: string): string | null {
  try {
    return new Vfs(state.fs, { name: 'root', groups: ['root'] }).readFile(path);
  } catch {
    return null;
  }
}

/** An EC2 instance's machine by its Name tag (pgConnect `from: app-1`). */
function instanceNamed(state: SimState, name: string): SimState | undefined {
  const i = state.aws?.instances.find((x) => x.tags.Name === name && x.state !== 'terminated');
  const m = i ? state.machines?.[i.machine] : undefined;
  if (m) attachWorld(state);
  return m;
}

export function evaluatePlatform(check: PlatformCheck, state: SimState): boolean {
  if (check.type === 'pgQuery') {
    const m = findMachine(state, check.host);
    if (!m?.pg) return false;
    const r = superSql(m, check.db, check.sql);
    return r !== null && r.trim() === check.expect.trim();
  }
  if (check.type === 'pgConnect') {
    const client = check.from ? findMachine(state, check.from) ?? instanceNamed(state, check.from) : state;
    if (!client) return false;
    const r = connect(client, { host: check.host, user: check.user, db: check.db, password: check.password, osUser: client.user });
    return r.ok === (check.allowed ?? true);
  }
  if (check.type === 'pgadminServer') {
    const pa = state.pgadmin;
    const s = pa?.servers.find((x) => x.name === check.name);
    if (!pa || !s) return false;
    if ((check.host !== undefined && s.host !== check.host) || (check.db !== undefined && s.db !== check.db) || (check.username !== undefined && s.username !== check.username)) return false;
    if (check.connected === undefined) return true;
    const c = pa.conns.find((x) => x.kind === 'browser' && x.serverId === s.id);
    return (!!c && alive(state, c)) === check.connected;
  }
  if (check.type === 'pgadminPref') {
    const pa = state.pgadmin;
    if (!pa) return false;
    const p = pa.prefs[check.user ?? pa.users[0]?.email] ?? DEFAULT_PREFS;
    return (check.autoCommit === undefined || p.autoCommit === check.autoCommit) && (check.autoRollback === undefined || p.autoRollback === check.autoRollback);
  }
  if (check.type.startsWith('redis')) return evaluateRedis(check as RedisCheck, state);
  if (check.type.startsWith('kafka')) return evaluateKafka(check as KafkaCheck, state);
  const s = state.vault?.servers[(check as { server: string }).server];
  if (!s) return false;
  switch (check.type) {
    case 'vaultStatus':
      return (check.sealed === undefined || s.sealed === check.sealed) && (check.initialized === undefined || s.initialized === check.initialized) && (check.shares === undefined || (s.initialized && s.shares === check.shares)) && (check.threshold === undefined || (s.initialized && s.threshold === check.threshold));
    case 'vaultSecret': {
      const mount = Object.keys(s.mounts).filter((m) => check.path.startsWith(m)).sort((a, b) => b.length - a.length)[0];
      if (!mount) return false;
      const e = s.kv[mount]?.[check.path.slice(mount.length)];
      if (!e || e.versions.length < (check.minVersions ?? 1)) return false;
      const v = e.versions[(check.version ?? e.versions.length) - 1];
      if (!v) return false;
      if (check.version !== undefined && (check.deleted !== undefined || check.destroyed !== undefined))
        return check.destroyed ? !!v.destroyed : !v.destroyed && !!v.deleted === !!check.deleted && (check.key === undefined || check.key in v.data);
      if (v.deleted || v.destroyed) return false;
      if (check.key !== undefined && !(check.key in v.data)) return false;
      return check.value === undefined || (check.key !== undefined && v.data[check.key] === check.value);
    }
    case 'vaultCan': {
      let policies = check.policies;
      if (!policies) {
        const id = check.token ?? (check.tokenFile ? read(state, check.tokenFile)?.trim() : undefined);
        const t = id ? s.tokens[id] : undefined;
        if (!t || t.revoked || (t.ttl && state.clock > t.created + t.ttl * 1000)) return check.allowed === false;
        policies = t.policies;
      }
      const ok = !s.sealed && allowed(capabilitiesOf(s.policies, policies, check.path), check.capability);
      return ok === (check.allowed ?? true);
    }
    case 'vaultAppRole': {
      const r = s.approles[check.role];
      return !!r && (check.policies ?? []).every((p) => r.policies.includes(p));
    }
    case 'vaultUser': {
      const u = s.users[check.user];
      const ok = !!u && Object.values(s.auth).some((a) => a.type === 'userpass') && (check.policies ?? []).every((p) => u.policies.includes(p)) && (check.password === undefined || u.password === check.password);
      return check.exists === false ? !u : ok;
    }
  }
  return false;
}

type KafkaCheck = Extract<PlatformCheck, { type: 'kafkaTopic' | 'kafkaGroup' | 'kafkaHealthy' | 'kafkaMessages' }>;

function evaluateKafka(check: KafkaCheck, state: SimState): boolean {
  const c = state.kafka?.clusters[0];
  if (!c) return false;
  advance(state);
  switch (check.type) {
    case 'kafkaHealthy':
      return c.brokers.every((b) => brokerUp(state, b)) && Object.values(c.topics).every((t) => t.partitions.every((p) => leader(state, c, p) !== null && isr(state, c, p).length === p.replicas.length));
    case 'kafkaTopic': {
      const t = c.topics[check.topic];
      if (!t) return false;
      if (check.partitions !== undefined && t.partitions.length !== check.partitions) return false;
      if (check.minPartitions !== undefined && t.partitions.length < check.minPartitions) return false;
      if (check.replication !== undefined && t.partitions.some((p) => p.replicas.length !== check.replication)) return false;
      return Object.entries(check.config ?? {}).every(([k, v]) => t.config[k] === v);
    }
    case 'kafkaMessages': {
      const t = c.topics[check.topic];
      if (!t) return false;
      applyRetention(t, state.clock);
      const all = t.partitions.flatMap((p) => p.log);
      return all.length >= (check.min ?? 1) && (!check.contains || all.some((r) => r.value.includes(check.contains!)));
    }
    case 'kafkaGroup': {
      const t = c.topics[check.topic];
      const offsets = c.groups[check.group]?.[check.topic];
      if (!t || !offsets) return false;
      const lag = t.partitions.reduce((sum, p, i) => sum + endOffset(p) - (offsets[i] ?? 0), 0);
      if (check.members !== undefined && membersOf(state, c, check.group).filter((m) => m.topic === check.topic && m.partitions.length).length < check.members) return false;
      if (check.maxSkipped !== undefined && skippedCount(c, check.group, check.topic) > check.maxSkipped) return false;
      if (check.lag !== undefined && lag !== check.lag) return false;
      if (check.minLag !== undefined && lag < check.minLag) return false;
      return check.maxLag === undefined || lag <= check.maxLag;
    }
  }
}

export function describePlatform(check: PlatformCheck): string {
  switch (check.type) {
    case 'redisKey':
    case 'redisKeys':
    case 'redisConfig':
      return describeRedis(check);
    case 'kafkaHealthy':
      return 'every Kafka broker should be up with all partitions fully replicated';
    case 'kafkaTopic':
      return `topic \`${check.topic}\` should exist${check.partitions ? ` with ${check.partitions} partitions` : check.minPartitions ? ` with at least ${check.minPartitions} partitions` : ''}${check.replication ? `, replication factor ${check.replication}` : ''}`;
    case 'kafkaMessages':
      return `topic \`${check.topic}\` should hold ${check.min ?? 1}+ records${check.contains ? ` (one containing "${check.contains}")` : ''}`;
    case 'kafkaGroup': {
      const want = [
        check.members !== undefined ? `at least ${check.members} working consumer${check.members === 1 ? '' : 's'}` : '',
        check.lag !== undefined || check.minLag !== undefined || check.maxLag !== undefined ? `lag ${check.lag ?? `${check.minLag ?? 0}..${check.maxLag ?? '∞'}`}` : '',
        check.maxSkipped !== undefined ? `no more than ${check.maxSkipped} record${check.maxSkipped === 1 ? '' : 's'} skipped` : '',
      ].filter(Boolean);
      return `consumer group \`${check.group}\` on \`${check.topic}\` should have ${want.join(', ') || 'committed offsets'}`;
    }
    case 'vaultStatus':
      return `Vault at ${check.server} should be ${check.sealed === false ? 'unsealed' : check.sealed ? 'sealed' : check.initialized ? (check.shares ? `initialized with ${check.threshold ?? '?'} of ${check.shares} key shares` : 'initialized') : 'in the right state'}`;
    case 'vaultSecret':
      if (check.version !== undefined && (check.deleted !== undefined || check.destroyed !== undefined))
        return `version ${check.version} of \`${check.path}\` should be ${check.destroyed ? 'destroyed' : check.deleted ? 'deleted' : 'readable'}`;
      return `the secret \`${check.path}\` should have \`${check.key ?? 'data'}\`${check.value !== undefined ? ` = ${check.value}` : ''}`;
    case 'vaultCan':
      return `${check.tokenFile ? `the token in ${check.tokenFile}` : check.policies ? `policies ${check.policies.join(', ')}` : 'the token'} should ${check.allowed === false ? 'not ' : ''}be allowed to ${check.capability} \`${check.path}\``;
    case 'pgQuery':
      return `\`${check.sql}\` in database ${check.db} on ${check.host} should return ${check.expect}`;
    case 'pgadminServer':
      return `pgAdmin should have the server \`${check.name}\` registered${check.host ? ` (host ${check.host}${check.db ? `, database ${check.db}` : ''}${check.username ? `, user ${check.username}` : ''})` : ''}${check.connected === true ? ' and connected' : check.connected === false ? ', not connected' : ''}`;
    case 'pgadminPref':
      return `pgAdmin's Query Tool preferences should have ${[check.autoCommit !== undefined ? `Auto commit ${check.autoCommit ? 'on' : 'off'}` : '', check.autoRollback !== undefined ? `Auto rollback on error ${check.autoRollback ? 'on' : 'off'}` : ''].filter(Boolean).join(' and ')}`;
    case 'pgConnect':
      return `${check.user} should ${check.allowed === false ? 'not ' : ''}be able to connect to database ${check.db} on ${check.host}${check.from ? ` from ${check.from}` : ''}`;
    case 'vaultUser':
      return check.exists === false ? `the Vault login \`${check.user}\` should be gone` : `the Vault login \`${check.user}\` (userpass) should exist${check.policies ? ` with policies ${check.policies.join(', ')}` : ''}`;
    case 'vaultAppRole':
      return `the AppRole \`${check.role}\` should exist${check.policies ? ` with policies ${check.policies.join(', ')}` : ''}`;
  }
}
