/**
 * Applications on a Kafka cluster (step 193): producers that keep writing to a topic, and consumer applications that
 * run as systemd services on machines, read `/etc/<service>/consumer.properties` when they start, join their group and
 * commit as they go. Everything is computed when time passes (`advance`, on every tick and before each look at the
 * cluster), so lag grows and drains during `sleep`, and a stopped service or a wrong group shows in the numbers.
 */
import { attachWorld, findMachine } from '../machines';
import { md5 } from '../ml/md5';
import { registerTick } from '../registry';
import type { SimState } from '../state';
import { appStart } from '../systemd/hooks';
import { Systemd } from '../systemd/manager';
import { addUser } from '../users/db';
import { Vfs } from '../vfs/vfs';
import { applyRetention, endOffset, isr, leader, liveBrokers, partitionFor, worldFrom, type KafkaCluster, type KRecord } from './cluster';

export interface Producer {
  topic: string;
  perMinute: number;
  /** Record keys, taken in a fixed pseudo-random order. */
  keys: string[];
  /** Record value; `{n}` = a running number, `{key}` = the record's key. */
  value: string;
  /** Records sent so far (also the next `{n}`). */
  n: number;
  /** Fraction of a record left over from the last step. */
  carry: number;
}

export interface ConsumerApp {
  service: string;
  host: string;
  /** Records one consumer (thread) can process per minute. */
  perMinute: number;
  /** Its consumer.properties as read at the last start. */
  config: { group: string; topic: string; client: string; threads: number; json: boolean };
  startedAt: number;
  /** Unused processing time per thread, in records. */
  carry: number[];
  /** When it last logged the record it is stuck on. */
  loggedAt?: number;
}

export interface Progress {
  /** Per partition, the next offset after the last record processed. */
  pos: number[];
  /** Per partition, offsets that were jumped over and never processed. */
  skipped: number[][];
}

export interface Traffic {
  /** The cluster is simulated up to this time. */
  at: number;
  producers: Producer[];
  apps: ConsumerApp[];
  /** group → topic → what its applications really processed. */
  progress: Record<string, Record<string, Progress>>;
}

export interface Member {
  id: string;
  clientId: string;
  /** "/10.0.4.21", as the broker reports it. */
  host: string;
  app: ConsumerApp;
  thread: number;
  topic: string;
  partitions: number[];
}

export const configPath = (service: string) => `/etc/${service}/consumer.properties`;
const exePath = (service: string) => `/opt/${service}/bin/${service}`;
const rootVfs = (s: SimState) => new Vfs(s.fs, { name: 'root', groups: ['root'] }, () => s.clock);

export function trafficOf(c: KafkaCluster, now: number): Traffic {
  return (c.traffic ??= { at: now, producers: [], apps: [], progress: {} });
}

const machineOf = (world: SimState, app: ConsumerApp) => world.machines?.[app.host] ?? findMachine(world, app.host);

export function appRunning(world: SimState, app: ConsumerApp): boolean {
  const m = machineOf(world, app);
  return !!m?.machine?.up && m.processes.some((p) => p.unit === `${app.service}.service`);
}

function uuid(seed: string): string {
  const h = md5(seed);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Active members of a group with their partitions (the range assignor: contiguous ranges per topic, members by id). */
export function membersOf(world: SimState, c: KafkaCluster, group: string): Member[] {
  const members: Member[] = [];
  for (const app of c.traffic?.apps ?? []) {
    if (app.config.group !== group || !appRunning(world, app)) continue;
    for (let i = 0; i < app.config.threads; i++) {
      const clientId = app.config.threads > 1 ? `${app.config.client}-${i + 1}` : app.config.client;
      members.push({ id: `${clientId}-${uuid(`${app.host}/${clientId}/${app.startedAt}`)}`, clientId, host: `/${machineOf(world, app)?.machine?.ip ?? app.host}`, app, thread: i, topic: app.config.topic, partitions: [] });
    }
  }
  members.sort((a, b) => (a.id < b.id ? -1 : 1));
  for (const topic of new Set(members.map((m) => m.topic))) {
    const n = c.topics[topic]?.partitions.length ?? 0;
    const mine = members.filter((m) => m.topic === topic);
    const each = Math.floor(n / mine.length);
    const extra = n % mine.length;
    let next = 0;
    mine.forEach((m, i) => {
      const count = each + (i < extra ? 1 : 0);
      m.partitions = Array.from({ length: count }, (_, k) => next + k);
      next += count;
    });
  }
  return members;
}

export type GroupState = 'Stable' | 'Empty';
export const groupState = (world: SimState, c: KafkaCluster, group: string): GroupState => (membersOf(world, c, group).length ? 'Stable' : 'Empty');

/** The broker coordinating a group: the leader of its __consumer_offsets partition, one of the live brokers. */
export function coordinator(world: SimState, c: KafkaCluster, group: string): number | null {
  const live = liveBrokers(world, c);
  return live.length ? live[parseInt(md5(group).slice(0, 6), 16) % live.length] : null;
}

/** Records of `topic` the group's applications jumped over (or will, from the offsets committed now). */
export function skippedCount(c: KafkaCluster, group: string, topic: string): number {
  const p = c.traffic?.progress[group]?.[topic];
  if (!p) return 0;
  const committed = c.groups[group]?.[topic] ?? [];
  return p.pos.reduce((sum, pos, i) => sum + p.skipped[i].length + Math.max(0, (committed[i] ?? pos) - pos), 0);
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

const STEP = 60_000;
const MAX_STEPS = 240;
/** A very long sleep doesn't fill the browser's memory: at most this many records per producer and catch-up. */
const MAX_RECORDS = 6000;

function produce(world: SimState, c: KafkaCluster, p: Producer, from: number, ms: number, budget: { left: number }): void {
  const topic = c.topics[p.topic];
  if (!topic) return;
  const due = (p.perMinute * ms) / 60_000 + p.carry;
  const count = Math.min(Math.floor(due), budget.left);
  p.carry = due - Math.floor(due);
  budget.left -= count;
  const need = Number(topic.config['min.insync.replicas'] ?? 1);
  for (let i = 0; i < count; i++) {
    const n = p.n++;
    const key = p.keys.length ? p.keys[parseInt(md5(`${p.topic}${n}`).slice(0, 6), 16) % p.keys.length] : null;
    const part = topic.partitions[partitionFor(topic, key)];
    // acks=all: the application gives up on a record the cluster doesn't take.
    if (leader(world, c, part) === null || isr(world, c, part).length < need) continue;
    part.log.push({ key, value: p.value.replace(/\{n\}/g, String(n)).replace(/\{key\}/g, key ?? ''), ts: Math.round(from + ((i + 1) * ms) / (count + 1)) });
  }
}

function consume(world: SimState, c: KafkaCluster, m: Member, until: number, ms: number): void {
  const topic = c.topics[m.topic];
  if (!topic || !m.partitions.length) return;
  const { app } = m;
  const group = app.config.group;
  const offsets = ((c.groups[group] ??= {})[m.topic] ??= []);
  const done = ((trafficOf(c, until).progress[group] ??= {})[m.topic] ??= { pos: [], skipped: [] });
  for (const i of m.partitions) {
    const part = topic.partitions[i];
    // auto.offset.reset=earliest: a new partition, or an offset retention already deleted, starts at the oldest record.
    done.pos[i] ??= offsets[i] ?? part.start;
    done.skipped[i] ??= [];
    offsets[i] = Math.min(Math.max(offsets[i] ?? part.start, part.start), endOffset(part));
  }
  let left = (app.perMinute * ms) / 60_000 + (app.carry[m.thread] ?? 0);
  while (left >= 1) {
    let next: { i: number; r: KRecord } | undefined;
    for (const i of m.partitions) {
      const part = topic.partitions[i];
      const r = part.log[offsets[i] - part.start];
      if (r && r.ts <= until && leader(world, c, part) !== null && (!next || r.ts < next.r.ts)) next = { i, r };
    }
    if (!next) {
      left = 0;
      break;
    }
    const { i, r } = next;
    const at = offsets[i];
    if (app.config.json && !isJson(r.value)) {
      // The fetcher keeps throwing for this record until somebody seeks past it: the whole consumer stands still.
      left = 0;
      if (until - (app.loggedAt ?? 0) >= 30_000) {
        app.loggedAt = until;
        logStuck(world, app, m, i, at, until);
      }
      break;
    }
    if (at > done.pos[i]) for (let o = done.pos[i]; o < at; o++) done.skipped[i].push(o);
    else if (at < done.pos[i]) done.skipped[i] = done.skipped[i].filter((o) => o !== at);
    done.pos[i] = Math.max(done.pos[i], at + 1);
    offsets[i] = at + 1;
    left -= 1;
  }
  app.carry[m.thread] = left;
}

function logStuck(world: SimState, app: ConsumerApp, m: Member, partition: number, offset: number, at: number): void {
  const machine = machineOf(world, app);
  const unit = `${app.service}.service`;
  const pid = machine?.processes.find((p) => p.unit === unit)?.pid ?? 0;
  const log = (message: string) => machine?.systemd?.journal.push({ time: at, ident: app.service, pid, unit, message, priority: 3 });
  log(`ERROR [Consumer clientId=${m.clientId}, groupId=${app.config.group}] poll failed, retrying`);
  log(`org.apache.kafka.common.errors.RecordDeserializationException: Error deserializing key/value for partition ${m.topic}-${partition} at offset ${offset}. If needed, please seek past the record to continue consumption.`);
}

/** Let the applications work up to the current time. */
export function advance(state: SimState): void {
  const world = worldFrom(state);
  const now = Math.max(world.clock, state.clock);
  for (const c of world.kafka?.clusters ?? []) {
    const t = c.traffic;
    if (!t || now <= t.at) continue;
    const step = Math.max(STEP, Math.ceil((now - t.at) / MAX_STEPS));
    const groups = [...new Set(t.apps.map((a) => a.config.group))].flatMap((g) => membersOf(world, c, g));
    const budgets = t.producers.map(() => ({ left: MAX_RECORDS }));
    while (t.at < now) {
      const ms = Math.min(step, now - t.at);
      t.producers.forEach((p, i) => produce(world, c, p, t.at, ms, budgets[i]));
      t.at += ms;
      for (const m of groups) consume(world, c, m, t.at, ms);
    }
    for (const topic of Object.values(c.topics)) applyRetention(topic, now);
  }
}

registerTick((state) => {
  if (worldFrom(state).kafka) advance(state);
});

function property(text: string, key: string): string | undefined {
  const line = text.split('\n').find((l) => !/^\s*[#!]/.test(l) && l.slice(0, l.indexOf('=')).trim() === key);
  return line === undefined ? undefined : line.slice(line.indexOf('=') + 1).trim();
}

export function consumerProperties(o: { servers: string; group: string; topic: string; client: string; threads: number }): string {
  return `# The Kafka consumer of this service. Read when the service starts.
bootstrap.servers=${o.servers}
group.id=${o.group}
client.id=${o.client}
auto.offset.reset=earliest
value.deserializer=org.springframework.kafka.support.serializer.JsonDeserializer

# Application settings
app.topic=${o.topic}
app.concurrency=${o.threads}
`;
}

appStart['kafka-consumer'] = (m) => {
  const world = worldFrom(m);
  const app = world.kafka?.clusters.flatMap((c) => c.traffic?.apps ?? []).find((a) => a.host === m.hostname);
  if (!app) return { ports: [] };
  const path = configPath(app.service);
  let text: string;
  try {
    text = rootVfs(m).readFile(path);
  } catch {
    return { error: [`java.io.FileNotFoundException: ${path} (No such file or directory)`] };
  }
  const group = property(text, 'group.id');
  const topic = property(text, 'app.topic');
  if (!group) return { error: ['org.apache.kafka.common.errors.InvalidGroupIdException: To use the group management or offset commit APIs, you must provide a valid group.id in the consumer configuration.'] };
  if (!topic) return { error: ['java.lang.IllegalStateException: app.topic is not set'] };
  if (!property(text, 'bootstrap.servers')) return { error: ['org.apache.kafka.common.config.ConfigException: No resolvable bootstrap urls given in bootstrap.servers'] };
  const threads = Number(property(text, 'app.concurrency') ?? 1);
  if (!Number.isInteger(threads) || threads < 1) return { error: [`java.lang.IllegalArgumentException: app.concurrency must be a positive number, got '${property(text, 'app.concurrency')}'`] };
  advance(world);
  app.config = { group, topic, client: property(text, 'client.id') || `consumer-${group}-1`, threads, json: /json/i.test(property(text, 'value.deserializer') ?? '') };
  app.startedAt = world.clock;
  app.carry = [];
  delete app.loggedAt;
  return { ports: [], log: [`INFO [Consumer clientId=${app.config.client}, groupId=${group}] Subscribed to topic(s): ${topic}`, `INFO started ${threads} consumer${threads > 1 ? 's' : ''}`] };
};

export interface AppSeed {
  service: string;
  host: string;
  group: string;
  topic: string;
  /** Consumers in this process (default 1). */
  threads?: number;
  perMinute: number;
}

/** Install a consumer application on a machine and start it. One per machine. */
export function installApp(world: SimState, c: KafkaCluster, seed: AppSeed): void {
  const m = world.machines?.[seed.host];
  if (!m?.systemd) throw new Error(`kafka seed: no machine "${seed.host}"`);
  attachWorld(world);
  const t = trafficOf(c, world.clock);
  if (t.apps.some((a) => a.host === seed.host)) throw new Error(`kafka seed: ${seed.host} already runs a consumer application`);
  const { service, host, group, topic, perMinute, threads = 1 } = seed;
  t.apps.push({ service, host, perMinute, config: { group, topic, client: host, threads, json: true }, startedAt: world.clock, carry: [] });
  if (!m.users.some((u) => u.name === service)) addUser(m, { name: service, system: true, home: `/opt/${service}`, shell: '/usr/sbin/nologin' });
  const v = rootVfs(m);
  const put = (p: string, text: string, mode = 0o644) => {
    v.mkdir(p.replace(/\/[^/]+$/, ''), { parents: true });
    v.writeFile(p, text);
    v.chmod(p, mode);
  };
  put(exePath(service), `#!/bin/sh\nexec java -jar /opt/${service}/${service}.jar\n`, 0o755);
  put(configPath(service), consumerProperties({ servers: c.brokers.map((b) => `${b.host}:${b.port}`).join(','), group, topic, client: host, threads }));
  put(`/etc/systemd/system/${service}.service`, `[Unit]\nDescription=${service} (Kafka consumer)\nAfter=network-online.target\n\n[Service]\nUser=${service}\nExecStart=${exePath(service)}\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n`);
  m.systemd.binaries[exePath(service)] = { name: service, app: 'kafka-consumer' };
  const sd = new Systemd(m);
  sd.daemonReload();
  const u = sd.load(`${service}.service`);
  if (u) u.runtime.enabled = true;
  sd.start(`${service}.service`);
}
