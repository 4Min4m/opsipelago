/** What Kafbat UI shows, computed from the cluster: plain data for its REST API and its page models. */
import type { SimState } from '../../state';
import { bootstrap, brokerUp, endOffset, isr, KAFKA_VERSION, leader, liveBrokers, TOPIC_DEFAULTS, type Connection, type KRecord, type Topic } from '../cluster';
import { advance, coordinator, groupState, membersOf } from '../traffic';
import { KAFKA_UI_VERSION, type UiCluster } from './service';

export interface ClusterRow {
  name: string;
  status: 'online' | 'offline';
  readOnly: boolean;
  version?: string;
  brokerCount?: number;
  topicCount?: number;
  onlinePartitionCount?: number;
  underReplicatedPartitionCount?: number;
  lastError?: string;
}
export interface BrokerRow {
  id: number;
  host: string;
  port: number;
  leaders: number;
  replicas: number;
  inSyncReplicas: number;
  sizeBytes: number;
}
export interface BrokersInfo {
  version: string;
  activeController: number | null;
  onlinePartitionCount: number;
  partitionCount: number;
  underReplicatedPartitionCount: number;
  inSyncReplicasCount: number;
  outOfSyncReplicasCount: number;
  brokers: BrokerRow[];
}
export interface PartitionRow {
  partition: number;
  leader: number | null;
  replicas: { broker: number; leader: boolean; inSync: boolean }[];
  offsetMin: number;
  offsetMax: number;
}
export interface TopicInfo {
  name: string;
  partitionCount: number;
  replicationFactor: number;
  replicas: number;
  inSyncReplicas: number;
  underReplicatedPartitions: number;
  messages: number;
  sizeBytes: number;
  cleanUpPolicy: string;
  partitions: PartitionRow[];
}
export interface ConfigRow {
  name: string;
  value: string;
  defaultValue: string;
}
export interface MessageRow {
  partition: number;
  offset: number;
  timestamp: number;
  key: string | null;
  content: string;
}
export interface MessageQuery {
  mode: 'LATEST' | 'EARLIEST' | 'FROM_OFFSET';
  partitions: number[];
  offset: number;
  q: string;
  limit: number;
}
export interface GroupRow {
  groupId: string;
  members: number;
  topics: number;
  consumerLag: number | null;
  coordinator: number | null;
  state: 'STABLE' | 'EMPTY';
}
export interface GroupPartition {
  topic: string;
  partition: number;
  currentOffset: number | null;
  endOffset: number;
  consumerLag: number | null;
  consumerId?: string;
  host?: string;
}
export interface GroupDetails extends GroupRow {
  assignor: string;
  partitions: GroupPartition[];
  /** Active members without a partition. */
  idle: { consumerId: string; host: string }[];
}

type Common = { app: 'kafka-ui'; title: string; now: number; version: string; clusters: ClusterRow[]; cluster?: string; readOnly?: boolean };
export type KafkaUiPage = Common &
  (
    | { page: 'dashboard' }
    | { page: 'offline'; error: string }
    | { page: 'brokers'; info: BrokersInfo }
    | { page: 'topics'; topics: TopicInfo[]; q: string }
    | { page: 'topic-new'; brokerCount: number }
    | { page: 'topic'; tab: 'overview'; topic: TopicInfo }
    | { page: 'topic'; tab: 'messages'; topic: TopicInfo; query: MessageQuery; messages: MessageRow[]; more: boolean }
    | { page: 'topic'; tab: 'consumer-groups'; topic: TopicInfo; groups: GroupRow[] }
    | { page: 'topic'; tab: 'settings'; topic: TopicInfo; configs: ConfigRow[] }
    | { page: 'topic'; tab: 'edit'; topic: TopicInfo; configs: ConfigRow[] }
    | { page: 'groups'; groups: GroupRow[]; q: string }
    | { page: 'group'; group: GroupDetails }
    | { page: 'group-reset'; group: GroupDetails }
    | { page: 'not-found'; what: string }
  );

/** Connect as the UI's admin client does; the applications catch up first. */
export function connectUi(state: SimState, c: UiCluster): Connection | { error: string } {
  const r = bootstrap(state, c.servers);
  if ('cluster' in r) {
    advance(r.world);
    return r;
  }
  return { error: 'org.apache.kafka.common.errors.TimeoutException: Timed out waiting for a node assignment. Call: describeCluster' };
}

const recordBytes = (r: KRecord) => 70 + (r.key?.length ?? 0) + r.value.length;
const bytes = (t: Topic) => t.partitions.reduce((n, p) => n + p.log.reduce((m, r) => m + recordBytes(r), 0) * p.replicas.length, 0);

export function topicInfo(x: Connection, name: string): TopicInfo {
  const t = x.cluster.topics[name];
  const partitions = t.partitions.map((p, partition): PartitionRow => {
    const inSync = isr(x.world, x.cluster, p);
    const l = leader(x.world, x.cluster, p);
    return { partition, leader: l, replicas: p.replicas.map((broker) => ({ broker, leader: broker === l, inSync: inSync.includes(broker) })), offsetMin: p.start, offsetMax: endOffset(p) };
  });
  const replicas = partitions.flatMap((p) => p.replicas);
  return {
    name,
    partitionCount: partitions.length,
    replicationFactor: t.partitions[0].replicas.length,
    replicas: replicas.length,
    inSyncReplicas: replicas.filter((r) => r.inSync).length,
    underReplicatedPartitions: partitions.filter((p) => p.replicas.some((r) => !r.inSync)).length,
    messages: partitions.reduce((n, p) => n + p.offsetMax - p.offsetMin, 0),
    sizeBytes: bytes(t),
    cleanUpPolicy: (t.config['cleanup.policy'] ?? TOPIC_DEFAULTS['cleanup.policy']).toUpperCase(),
    partitions,
  };
}

export const topicList = (x: Connection): TopicInfo[] => Object.keys(x.cluster.topics).sort().map((n) => topicInfo(x, n));

export function topicConfigs(x: Connection, name: string): ConfigRow[] {
  const set = x.cluster.topics[name].config;
  return Object.entries(TOPIC_DEFAULTS).map(([k, d]) => ({ name: k, value: set[k] ?? d, defaultValue: d }));
}

export function brokersInfo(x: Connection): BrokersInfo {
  const live = liveBrokers(x.world, x.cluster);
  const topics = Object.values(x.cluster.topics);
  const parts = topics.flatMap((t) => t.partitions);
  const replicas = parts.reduce((n, p) => n + p.replicas.length, 0);
  const inSync = parts.reduce((n, p) => n + isr(x.world, x.cluster, p).length, 0);
  return {
    version: KAFKA_VERSION.replace(/\.\d+$/, '-IV2'),
    activeController: live[0] ?? null,
    onlinePartitionCount: parts.filter((p) => leader(x.world, x.cluster, p) !== null).length,
    partitionCount: parts.length,
    underReplicatedPartitionCount: parts.filter((p) => isr(x.world, x.cluster, p).length < p.replicas.length).length,
    inSyncReplicasCount: inSync,
    outOfSyncReplicasCount: replicas - inSync,
    brokers: x.cluster.brokers
      .filter((b) => brokerUp(x.world, b))
      .map((b) => {
        const mine = parts.filter((p) => p.replicas.includes(b.id));
        return {
          id: b.id,
          host: b.host,
          port: b.port,
          leaders: parts.filter((p) => leader(x.world, x.cluster, p) === b.id).length,
          replicas: mine.length,
          inSyncReplicas: mine.length,
          sizeBytes: mine.reduce((n, p) => n + p.log.reduce((m, r) => m + recordBytes(r), 0), 0),
        };
      }),
  };
}

export function clusterRow(state: SimState, c: UiCluster): ClusterRow {
  const x = connectUi(state, c);
  if ('error' in x) return { name: c.name, status: 'offline', readOnly: c.readOnly, lastError: x.error };
  const b = brokersInfo(x);
  return {
    name: c.name,
    status: 'online',
    readOnly: c.readOnly,
    version: b.version,
    brokerCount: b.brokers.length,
    topicCount: Object.keys(x.cluster.topics).length,
    onlinePartitionCount: b.onlinePartitionCount,
    underReplicatedPartitionCount: b.underReplicatedPartitionCount,
  };
}

export function messages(x: Connection, name: string, q: MessageQuery): { messages: MessageRow[]; more: boolean } {
  const t = x.cluster.topics[name];
  const all: MessageRow[] = [];
  t.partitions.forEach((p, partition) => {
    if (q.partitions.length && !q.partitions.includes(partition)) return;
    p.log.forEach((r, i) => {
      const offset = p.start + i;
      if (q.mode === 'FROM_OFFSET' && offset < q.offset) return;
      if (q.q && !`${r.key ?? ''} ${r.value}`.toLowerCase().includes(q.q.toLowerCase())) return;
      all.push({ partition, offset, timestamp: r.ts, key: r.key, content: r.value });
    });
  });
  const dir = q.mode === 'LATEST' ? -1 : 1;
  all.sort((a, b) => dir * (a.timestamp - b.timestamp || a.partition - b.partition || a.offset - b.offset));
  return { messages: all.slice(0, q.limit), more: all.length > q.limit };
}

export function groupDetails(x: Connection, id: string): GroupDetails | null {
  const members = membersOf(x.world, x.cluster, id);
  const committed = x.cluster.groups[id];
  if (!committed && !members.length) return null;
  const partitions: GroupPartition[] = [];
  const topics = [...new Set([...Object.keys(committed ?? {}), ...members.map((m) => m.topic)])].sort();
  for (const topic of topics) {
    x.cluster.topics[topic]?.partitions.forEach((p, partition) => {
      const m = members.find((y) => y.topic === topic && y.partitions.includes(partition));
      const offset = committed?.[topic]?.[partition];
      if (offset === undefined && !m) return;
      const end = endOffset(p);
      partitions.push({ topic, partition, currentOffset: offset ?? null, endOffset: end, consumerLag: offset === undefined ? null : end - offset, ...(m ? { consumerId: m.id, host: m.host } : {}) });
    });
  }
  const lags = partitions.flatMap((p) => (p.consumerLag === null ? [] : [p.consumerLag]));
  return {
    groupId: id,
    members: members.length,
    topics: new Set(partitions.map((p) => p.topic)).size,
    consumerLag: lags.length ? lags.reduce((a, b) => a + b, 0) : null,
    coordinator: coordinator(x.world, x.cluster, id),
    state: groupState(x.world, x.cluster, id) === 'Stable' ? 'STABLE' : 'EMPTY',
    assignor: members.length ? 'range' : '',
    partitions,
    idle: members.filter((m) => !m.partitions.length).map((m) => ({ consumerId: m.id, host: m.host })),
  };
}

export function groupRow({ groupId, members, topics, consumerLag, coordinator: c, state }: GroupDetails): GroupRow {
  return { groupId, members, topics, consumerLag, coordinator: c, state };
}

export function groupList(x: Connection, topic?: string): GroupRow[] {
  return Object.keys(x.cluster.groups)
    .sort()
    .map((g) => groupDetails(x, g)!)
    .filter((g) => !topic || g.partitions.some((p) => p.topic === topic))
    .map(groupRow);
}

export const uiVersion = KAFKA_UI_VERSION;
