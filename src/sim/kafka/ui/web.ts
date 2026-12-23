/**
 * Kafbat UI's web server: page models for the browser (`/ui/clusters/<name>/...`) and the REST API under
 * `/api/clusters/...` that its buttons call, with the checks the real one makes before it touches Kafka.
 */
import { PAGE_TYPE, registerWebApp, wantsPage } from '../../browser';
import type { HttpResult, Request } from '../../net';
import type { SimState } from '../../state';
import { appHandlers } from '../../systemd/hooks';
import { addPartitions, checkTopicConfig, dropTopic, endOffset, isr, KafkaError, leader, newTopic, partitionFor, type Connection } from '../cluster';
import { groupState } from '../traffic';
import { brokersInfo, clusterRow, connectUi, groupDetails, groupList, messages, topicConfigs, topicInfo, topicList, uiVersion, type MessageQuery } from './pages';
import { uiProcess, type UiCluster } from './service';

const json = (status: number, body: unknown): HttpResult => ({ kind: 'response', res: { status, body: body === undefined ? '' : JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } });

class ApiError extends Error {
  constructor(
    public status: number,
    public code: number,
    message: string,
  ) {
    super(message);
  }
}
const validation = (m: string) => new ApiError(400, 4002, m);

function configured(state: SimState, name: string): UiCluster {
  const c = state.kafkaUi?.clusters.find((x) => x.name === name);
  if (!c) throw new ApiError(404, 4007, `Cluster with name '${name}' not found`);
  return c;
}

function connected(state: SimState, c: UiCluster): Connection {
  const x = connectUi(state, c);
  if ('error' in x) throw new ApiError(500, 5000, x.error);
  return x;
}

function topicOf(x: Connection, name: string) {
  const t = x.cluster.topics[name];
  if (!t) throw new ApiError(404, 4008, 'Topic not found');
  return t;
}

function messageQuery(p: URLSearchParams): MessageQuery {
  const mode = p.get('mode');
  return {
    mode: mode === 'EARLIEST' || mode === 'FROM_OFFSET' ? mode : 'LATEST',
    partitions: (p.get('partitions') ?? '').split(',').filter((v) => /^\d+$/.test(v)).map(Number),
    offset: Math.max(0, Number(p.get('offset')) || 0),
    q: p.get('stringFilter') ?? '',
    limit: Math.min(1000, Math.max(1, Number(p.get('limit')) || 50)),
  };
}

type Body = Record<string, unknown>;

function createTopic(x: Connection, b: Body): unknown {
  const name = String(b.name ?? '');
  if (!name) throw validation('Topic name is required');
  const configs = Object.fromEntries(Object.entries((b.configs ?? {}) as Record<string, unknown>).filter(([, v]) => v !== null && v !== '').map(([k, v]) => [k, String(v)]));
  checkTopicConfig(configs);
  newTopic(x.cluster, x.world, name, Number(b.partitions), Number(b.replicationFactor ?? 1), configs);
  return topicInfo(x, name);
}

function produce(x: Connection, name: string, b: Body, now: number): void {
  const t = topicOf(x, name);
  const key = b.key === null || b.key === undefined || b.key === '' ? null : String(b.key);
  const chosen = b.partition === null || b.partition === undefined ? partitionFor(t, key) : Number(b.partition);
  const part = t.partitions[chosen];
  if (!part) throw validation('Invalid partition');
  if (leader(x.world, x.cluster, part) === null) throw new ApiError(500, 5000, `org.apache.kafka.common.errors.TimeoutException: Topic ${name} not present in metadata after 60000 ms.`);
  if (isr(x.world, x.cluster, part).length < Number(t.config['min.insync.replicas'] ?? 1)) throw new ApiError(500, 5000, 'org.apache.kafka.common.errors.NotEnoughReplicasException: Messages are rejected since there are fewer in-sync replicas than required.');
  part.log.push({ key, value: String(b.content ?? ''), ts: now });
}

function resetOffsets(x: Connection, id: string, b: Body): void {
  if (!groupDetails(x, id)) throw new ApiError(404, 4011, `Consumer group with id '${id}' not found`);
  if (groupState(x.world, x.cluster, id) !== 'Empty') throw validation(`Group's offsets can be reset only if the group is inactive, but group is in STABLE state`);
  const topic = String(b.topic ?? '');
  const t = topicOf(x, topic);
  const partitions = Array.isArray(b.partitions) && b.partitions.length ? b.partitions.map(Number) : t.partitions.map((_, i) => i);
  if (partitions.some((i) => !t.partitions[i])) throw validation(`Topic ${topic} has no such partition`);
  const type = String(b.resetType);
  const own = (Array.isArray(b.partitionsOffsets) ? b.partitionsOffsets : []) as { partition: number; offset: number }[];
  const committed = ((x.cluster.groups[id] ??= {})[topic] ??= t.partitions.map(endOffset));
  if (type === 'OFFSET' && partitions.some((i) => !own.some((o) => Number(o.partition) === i))) throw validation('partitionsOffsets should not be empty');
  if (type === 'TIMESTAMP' && !Number.isFinite(Number(b.resetToTimestamp ?? NaN))) throw validation('resetToTimestamp is required when TIMESTAMP reset type used');
  if (!['EARLIEST', 'LATEST', 'OFFSET', 'TIMESTAMP'].includes(type)) throw validation(`Unknown resetType ${type}`);
  for (const i of partitions) {
    const p = t.partitions[i];
    const end = endOffset(p);
    let to = end;
    if (type === 'EARLIEST') to = p.start;
    else if (type === 'OFFSET') to = Number(own.find((o) => Number(o.partition) === i)!.offset);
    else if (type === 'TIMESTAMP') {
      const k = p.log.findIndex((r) => r.ts >= Number(b.resetToTimestamp));
      to = k < 0 ? end : p.start + k;
    }
    committed[i] = Math.min(end, Math.max(p.start, Math.trunc(to) || 0));
  }
}

function api(state: SimState, req: Request & { body?: string }, url: URL): HttpResult {
  const parts = url.pathname.split('/').filter(Boolean).slice(1).map(decodeURIComponent);
  const { method } = req;
  let body: Body = {};
  try {
    body = req.body ? (JSON.parse(req.body) as Body) : {};
  } catch {
    throw new ApiError(400, 4000, 'Failed to read HTTP message');
  }
  if (parts[0] !== 'clusters') throw new ApiError(404, 4040, 'Not Found');
  if (!parts[1]) return json(200, (state.kafkaUi?.clusters ?? []).map((c) => clusterRow(state, c)));
  const cfg = configured(state, parts[1]);
  if (method !== 'GET' && cfg.readOnly) throw new ApiError(405, 4003, 'This cluster is in read-only mode.');
  const x = connected(state, cfg);
  const [, , kind, name, sub] = parts;
  if (kind === 'brokers' && !name) return json(200, brokersInfo(x).brokers);
  if (kind === 'stats' || kind === 'metrics') return json(200, brokersInfo(x));
  if (kind === 'topics') {
    if (!name) {
      if (method === 'GET') return json(200, { pageCount: 1, topics: topicList(x) });
      if (method === 'POST') return json(201, createTopic(x, body));
    } else {
      const t = topicOf(x, name);
      if (!sub) {
        if (method === 'GET') return json(200, topicInfo(x, name));
        if (method === 'PATCH') {
          const configs = Object.fromEntries(Object.entries((body.configs ?? {}) as Record<string, unknown>).map(([k, v]) => [k, String(v)]));
          checkTopicConfig(configs);
          Object.assign(t.config, configs);
          return json(200, topicInfo(x, name));
        }
        if (method === 'DELETE') {
          dropTopic(x.cluster, name);
          return json(200, undefined);
        }
      }
      if (sub === 'partitions' && method === 'PATCH') {
        const n = Number(body.totalPartitionsCount);
        const now = t.partitions.length;
        if (!Number.isInteger(n) || n < 1) throw validation('totalPartitionsCount must be a positive number');
        if (n < now) throw validation(`Topic currently has ${now} partitions, which is higher than the requested ${n}.`);
        if (n === now) throw validation(`Topic already has ${n} partitions.`);
        addPartitions(x.cluster, x.world, t, n);
        return json(200, { totalPartitionsCount: n, topicName: name });
      }
      if (sub === 'config' && method === 'GET') return json(200, topicConfigs(x, name));
      if (sub === 'consumer-groups' && method === 'GET') return json(200, groupList(x, name));
      if (sub === 'messages') {
        if (method === 'GET') return json(200, messages(x, name, messageQuery(url.searchParams)).messages);
        if (method === 'POST') {
          produce(x, name, body, state.clock);
          return json(200, undefined);
        }
        if (method === 'DELETE') {
          for (const p of t.partitions) {
            p.start = endOffset(p);
            p.log = [];
          }
          return json(200, undefined);
        }
      }
    }
  }
  if (kind === 'consumer-groups') {
    if ((!name || name === 'paged') && method === 'GET') return json(200, { pageCount: 1, consumerGroups: groupList(x) });
    const g = name ? groupDetails(x, name) : null;
    if (name && !g) throw new ApiError(404, 4011, `Consumer group with id '${name}' not found`);
    if (name && !sub && method === 'GET') return json(200, g);
    if (name && !sub && method === 'DELETE') {
      if (g!.state !== 'EMPTY') throw validation('The group is not empty.');
      delete x.cluster.groups[name];
      delete x.cluster.traffic?.progress[name];
      return json(200, undefined);
    }
    if (name && sub === 'offsets' && method === 'POST') {
      resetOffsets(x, name, body);
      return json(200, undefined);
    }
  }
  throw new ApiError(404, 4040, 'Not Found');
}

function pageModel(state: SimState, url: URL): HttpResult {
  const clusters = (state.kafkaUi?.clusters ?? []).map((c) => clusterRow(state, c));
  const send = (data: Record<string, unknown>, status = 200): HttpResult => ({
    kind: 'response',
    res: { status, body: JSON.stringify({ app: 'kafka-ui', title: 'Kafka UI', now: state.clock, version: uiVersion, clusters, ...data }), headers: { 'Content-Type': PAGE_TYPE } },
  });
  const go = (to: string): HttpResult => ({ kind: 'response', res: { status: 302, body: '', headers: { Location: to } } });
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!parts.length || (parts[0] === 'ui' && (parts.length === 1 || (parts[1] === 'clusters' && !parts[2])))) return send({ page: 'dashboard' });
  const missing = (what: string) => send({ page: 'not-found', what }, 404);
  if (parts[0] !== 'ui' || parts[1] !== 'clusters') return missing(url.pathname);
  const cfg = state.kafkaUi?.clusters.find((c) => c.name === parts[2]);
  if (!cfg) return missing(`Cluster '${parts[2]}'`);
  const base = { cluster: cfg.name, readOnly: cfg.readOnly };
  const root = `/ui/clusters/${encodeURIComponent(cfg.name)}`;
  const [, , , kind, name, tab] = parts;
  if (!kind) return go(`${root}/brokers`);
  const x = connectUi(state, cfg);
  if ('error' in x) return send({ ...base, page: 'offline', error: x.error });
  const q = url.searchParams.get('q') ?? '';
  const match = (s: string) => s.toLowerCase().includes(q.toLowerCase());
  if (kind === 'brokers' && !name) return send({ ...base, page: 'brokers', info: brokersInfo(x) });
  if (kind === 'all-topics') {
    if (!name) return send({ ...base, page: 'topics', q, topics: topicList(x).filter((t) => match(t.name)) });
    if (name === 'create-new-topic') return send({ ...base, page: 'topic-new', brokerCount: brokersInfo(x).brokers.length });
    if (!x.cluster.topics[name]) return send({ ...base, page: 'not-found', what: `Topic '${name}'` }, 404);
    const topic = topicInfo(x, name);
    if (!tab) return send({ ...base, page: 'topic', tab: 'overview', topic });
    if (tab === 'messages') {
      const query = messageQuery(url.searchParams);
      return send({ ...base, page: 'topic', tab, topic, query, ...messages(x, name, query) });
    }
    if (tab === 'consumer-groups') return send({ ...base, page: 'topic', tab, topic, groups: groupList(x, name) });
    if (tab === 'settings' || tab === 'edit') return send({ ...base, page: 'topic', tab, topic, configs: topicConfigs(x, name) });
  }
  if (kind === 'consumer-groups') {
    if (!name) return send({ ...base, page: 'groups', q, groups: groupList(x).filter((g) => match(g.groupId)) });
    const group = groupDetails(x, name);
    if (!group) return send({ ...base, page: 'not-found', what: `Consumer group '${name}'` }, 404);
    if (!tab) return send({ ...base, page: 'group', group });
    if (tab === 'reset-offsets') return send({ ...base, page: 'group-reset', group });
  }
  return missing(url.pathname);
}

const SHELL = '<!DOCTYPE html>\n<html lang="en"><head><meta charset="utf-8"><title>Kafka UI</title></head><body><div id="root"></div></body></html>\n';

export function wireKafkaUi(): void {
  appHandlers['kafka-ui'] = (state, req) => {
    const url = new URL(req.key.replace(/^https?:\/\/[^/]+/, 'http://x'));
    if (url.pathname === '/actuator/health') return json(200, { status: 'UP' });
    if (url.pathname === '/actuator/info') return json(200, { build: { version: uiVersion } });
    if (url.pathname.startsWith('/api/')) {
      try {
        return api(state, req, url);
      } catch (e) {
        if (e instanceof KafkaError) e = validation(e.message);
        if (!(e instanceof ApiError)) throw e;
        return json(e.status, { code: e.code, message: e.message, timestamp: state.clock });
      }
    }
    if (wantsPage(req.headers)) return pageModel(state, url);
    return { kind: 'response', res: { status: 200, body: SHELL, headers: { 'Content-Type': 'text/html' } } };
  };
  registerWebApp({ id: 'kafka-ui', title: 'Kafka UI', icon: '📨', homes: (state) => (uiProcess(state) ? [`http://localhost:${state.kafkaUi?.port ?? 8080}/`] : []) });
}
