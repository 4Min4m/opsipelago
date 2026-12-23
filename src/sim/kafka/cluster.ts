/**
 * An Apache Kafka cluster (KRaft) whose brokers are services on managed machines. Plain JSON on the
 * workstation's state: topics, partitions with replicas, logs of records, consumer group offsets.
 * Leaders and ISRs follow which brokers are actually running.
 */
import { findMachine, reach, worldOf } from '../machines';
import { md5 } from '../ml/md5';
import { resolveHost } from '../netsim/resolve';
import type { SimState } from '../state';

export const KAFKA_VERSION = '3.6.2';

export interface KRecord {
  key: string | null;
  value: string;
  ts: number;
}

export interface Partition {
  replicas: number[];
  log: KRecord[];
  /** Offset of log[0] (records before it were deleted by retention). */
  start: number;
}

export interface Topic {
  id: string;
  partitions: Partition[];
  config: Record<string, string>;
  /** Round-robin position for records without a key. */
  next: number;
}

export interface Broker {
  id: number;
  host: string;
  port: number;
}

export interface KafkaCluster {
  id: string;
  brokers: Broker[];
  topics: Record<string, Topic>;
  /** group → topic → committed offset per partition. */
  groups: Record<string, Record<string, number[]>>;
  /** Applications that produce and consume while time passes (`traffic.ts`). */
  traffic?: import('./traffic').Traffic;
}

export interface KafkaState {
  clusters: KafkaCluster[];
}

export class KafkaError extends Error {}

export function worldFrom(state: SimState): SimState {
  return state.machines ? state : (worldOf(state) ?? state);
}

/** The machine a broker runs on. */
export function brokerMachine(world: SimState, b: Broker): SimState | undefined {
  return world.machines?.[b.host] ?? findMachine(world, b.host);
}

export function brokerUp(world: SimState, b: Broker): boolean {
  const m = brokerMachine(world, b);
  return !!m?.machine?.up && m.processes.some((p) => p.ports?.includes(b.port) && /kafka/.test(p.command));
}

export function liveBrokers(world: SimState, c: KafkaCluster): number[] {
  return c.brokers.filter((b) => brokerUp(world, b)).map((b) => b.id);
}

/** In-sync replicas: the replicas whose broker is up. */
export function isr(world: SimState, c: KafkaCluster, p: Partition): number[] {
  const live = liveBrokers(world, c);
  return p.replicas.filter((r) => live.includes(r));
}

/** The preferred leader if it is alive, else the next live replica (clean election). */
export function leader(world: SimState, c: KafkaCluster, p: Partition): number | null {
  return isr(world, c, p)[0] ?? null;
}

export function endOffset(p: Partition): number {
  return p.start + p.log.length;
}

/** Drop records older than retention.ms (evaluated lazily, as the log cleaner would have). */
export function applyRetention(t: Topic, now: number): void {
  const ms = Number(t.config['retention.ms'] ?? 7 * 86400000);
  if (ms < 0) return;
  for (const p of t.partitions) {
    while (p.log.length && p.log[0].ts < now - ms) {
      p.log.shift();
      p.start++;
    }
  }
}

/** Kafka's murmur2, used by the default partitioner for keyed records. */
export function murmur2(text: string): number {
  const data = new TextEncoder().encode(text);
  const m = 0x5bd1e995;
  let h = (0x9747b28c ^ data.length) | 0;
  let i = 0;
  for (; i + 4 <= data.length; i += 4) {
    let k = data[i] | (data[i + 1] << 8) | (data[i + 2] << 16) | (data[i + 3] << 24);
    k = Math.imul(k, m);
    k ^= k >>> 24;
    k = Math.imul(k, m);
    h = Math.imul(h, m) ^ k;
  }
  const rest = data.length - i;
  if (rest >= 3) h ^= data[i + 2] << 16;
  if (rest >= 2) h ^= data[i + 1] << 8;
  if (rest >= 1) {
    h ^= data[i];
    h = Math.imul(h, m);
  }
  h ^= h >>> 13;
  h = Math.imul(h, m);
  h ^= h >>> 15;
  return h;
}

export function partitionFor(t: Topic, key: string | null): number {
  if (key === null) return t.next++ % t.partitions.length;
  return (murmur2(key) & 0x7fffffff) % t.partitions.length;
}

export function topicId(name: string, n: number): string {
  const h = md5(`${name}-${n}`);
  const b = Array.from({ length: 16 }, (_, i) => parseInt(h.slice(i * 2, i * 2 + 2), 16));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** Spread replicas over brokers the way Kafka's assignment does (round-robin, shifted per partition). */
export function assign(brokers: number[], partitions: number, rf: number, from = 0): number[][] {
  const sorted = [...brokers].sort((a, b) => a - b);
  return Array.from({ length: partitions }, (_, p) => Array.from({ length: rf }, (_, r) => sorted[(p + from + r) % sorted.length]));
}

export function newTopic(c: KafkaCluster, world: SimState, name: string, partitions: number, rf: number, config: Record<string, string> = {}): Topic {
  if (c.topics[name]) throw new KafkaError(`Topic '${name}' already exists.`);
  if (!/^[a-zA-Z0-9._-]+$/.test(name)) throw new KafkaError(`Topic name "${name}" is illegal, it contains a character other than ASCII alphanumerics, '.', '_' and '-'`);
  if (partitions < 1) throw new KafkaError('Number of partitions must be larger than 0.');
  const live = liveBrokers(world, c);
  if (rf > live.length) throw new KafkaError(`Replication factor: ${rf} larger than available brokers: ${live.length}.`);
  const t: Topic = { id: topicId(name, Object.keys(c.topics).length), partitions: assign(live, partitions, rf, Object.keys(c.topics).length).map((replicas) => ({ replicas, log: [], start: 0 })), config: { ...config }, next: 0 };
  c.topics[name] = t;
  return t;
}

export interface Connection {
  world: SimState;
  cluster: KafkaCluster;
}

/** Topic settings the simulator knows, with the broker's defaults (the first ones have an effect here). */
export const TOPIC_DEFAULTS: Record<string, string> = {
  'retention.ms': '604800000',
  'min.insync.replicas': '1',
  'cleanup.policy': 'delete',
  'retention.bytes': '-1',
  'segment.ms': '604800000',
  'max.message.bytes': '1048588',
  'compression.type': 'producer',
};

export function checkTopicConfig(config: Record<string, string>): void {
  for (const [k, v] of Object.entries(config)) {
    if (!(k in TOPIC_DEFAULTS)) throw new KafkaError(`Unknown topic config name: ${k}`);
    if (/^-?\d+$/.test(TOPIC_DEFAULTS[k]) && !/^-?\d+$/.test(v)) throw new KafkaError(`Invalid value ${v} for configuration ${k}: Not a number of type ${k === 'min.insync.replicas' || k === 'max.message.bytes' ? 'INT' : 'LONG'}`);
    if (k === 'min.insync.replicas' && Number(v) < 1) throw new KafkaError(`Invalid value ${v} for configuration ${k}: Value must be at least 1`);
  }
}

/** Add partitions up to `n`. Existing records stay where they are; keys may map to other partitions from now on. */
export function addPartitions(c: KafkaCluster, world: SimState, t: Topic, n: number): void {
  if (n <= t.partitions.length) throw new KafkaError(`Topic currently has ${t.partitions.length} partitions, which is higher than the requested ${n}.`);
  const rf = t.partitions[0].replicas.length;
  const live = liveBrokers(world, c);
  if (rf > live.length) throw new KafkaError(`Replication factor: ${rf} larger than available brokers: ${live.length}.`);
  for (let i = t.partitions.length; i < n; i++) t.partitions.push({ replicas: Array.from({ length: rf }, (_, r) => live[(i + r) % live.length]), log: [], start: 0 });
}

/** Delete a topic with the offsets committed on it. */
export function dropTopic(c: KafkaCluster, name: string): void {
  delete c.topics[name];
  for (const g of Object.values(c.groups)) delete g[name];
  for (const g of Object.values(c.traffic?.progress ?? {})) delete g[name];
}

export interface Connection {
  world: SimState;
  cluster: KafkaCluster;
}

type NoConnection = { warn: string } | { usage: string };

/**
 * Reach a cluster through --bootstrap-server host:port[,host:port...] from `client`: the first server that
 * answers. Otherwise the WARN line the Java client prints for the first one.
 */
export function bootstrap(client: SimState, servers: string | undefined): Connection | NoConnection {
  if (!servers) return { usage: 'Missing required argument "[bootstrap-server]"' };
  let first: NoConnection | undefined;
  for (const server of servers.split(',').map((x) => x.trim()).filter(Boolean)) {
    const r = bootstrapOne(client, server);
    if ('cluster' in r) return r;
    first ??= r;
  }
  return first ?? { usage: 'Missing required argument "[bootstrap-server]"' };
}

function bootstrapOne(client: SimState, first: string): Connection | NoConnection {
  const world = worldFrom(client);
  const [hostRaw, portRaw] = first.split(':');
  const port = Number(portRaw ?? 9092);
  const local = hostRaw === 'localhost' || hostRaw === '127.0.0.1';
  const host = local ? (client.machine ? client.hostname : hostRaw) : hostRaw;
  const ip = local ? '127.0.0.1' : /^\d+\.\d+\.\d+\.\d+$/.test(host) ? host : resolveHost(world, host);
  const warn = (addr: string) => ({ warn: `WARN [AdminClient clientId=adminclient-1] Connection to node -1 (${addr}:${port}) could not be established. Node may not be available. (org.apache.kafka.clients.NetworkClient)` });
  if (!ip) return { warn: `WARN Couldn't resolve server ${first} from bootstrap.servers as DNS resolution failed for ${host} (org.apache.kafka.clients.ClientUtils)` };
  const clusters = world.kafka?.clusters ?? [];
  for (const c of clusters) {
    const b = c.brokers.find((x) => (local ? x.host === client.hostname : x.host === host || brokerMachine(world, x)?.machine?.ip === ip) && x.port === port);
    if (!b) continue;
    const m = brokerMachine(world, b);
    if (!m || !brokerUp(world, b)) return warn(`${local ? 'localhost/127.0.0.1' : `${host}/${ip}`}`);
    if (!local && reach(world, m, ip, port, client.machine ? client.hostname : undefined) !== 'ok') return warn(`${host}/${ip}`);
    return { world, cluster: c };
  }
  return warn(local ? 'localhost/127.0.0.1' : `${host}/${ip}`);
}
