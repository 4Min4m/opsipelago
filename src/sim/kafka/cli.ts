/** kafka-topics.sh, kafka-console-producer.sh, kafka-console-consumer.sh, kafka-consumer-groups.sh, kafka-configs.sh. */
import type { CommandContext, CommandDef } from '../shell/types';
import { KAFKA_VERSION } from './cluster';
import { addPartitions, applyRetention, bootstrap, checkTopicConfig, Connection, dropTopic, endOffset, isr, KafkaError, leader, liveBrokers, newTopic, partitionFor, Topic } from './cluster';
import { advance, coordinator, membersOf } from './traffic';

type Args = { opts: Record<string, string[]>; flags: Set<string> };

const VALUED = new Set(['bootstrap-server', 'topic', 'partitions', 'replication-factor', 'config', 'property', 'group', 'max-messages', 'timeout-ms', 'partition', 'offset', 'to-offset', 'shift-by', 'entity-type', 'entity-name', 'add-config', 'delete-config', 'producer-property', 'consumer-property', 'command-config', 'from-file']);

function parse(argv: string[]): Args | string {
  const opts: Record<string, string[]> = {};
  const flags = new Set<string>();
  for (let i = 0; i < argv.length; i++) {
    const m = /^--([\w-]+)(?:=(.*))?$/.exec(argv[i]);
    if (!m) return `Found non-option argument: ${argv[i]}`;
    if (VALUED.has(m[1])) {
      const v = m[2] ?? argv[++i];
      if (v === undefined) return `Option ${m[1]} requires an argument`;
      (opts[m[1]] ??= []).push(v);
    } else flags.add(m[1]);
  }
  return { opts, flags };
}

const one = (a: Args, k: string) => a.opts[k]?.[a.opts[k].length - 1];

function stamp(ctx: CommandContext): string {
  const d = new Date(ctx.state.clock);
  return `[${d.toISOString().replace('T', ' ').replace('Z', '').replace('.', ',')}]`;
}

function connect(ctx: CommandContext, a: Args, prog: string): Connection | number {
  const r = bootstrap(ctx.state, one(a, 'bootstrap-server'));
  if ('usage' in r) {
    ctx.err(`${r.usage}\nOption                                   Description\n------                                   -----------\n--bootstrap-server <String: server to    REQUIRED: The Kafka server to connect\n  connect to>                              to.\n`);
    return 1;
  }
  if ('warn' in r) {
    ctx.err(`${stamp(ctx)} ${r.warn}\n`);
    ctx.err(prog === 'topics' ? 'Error while executing topic command : Timed out waiting for a node assignment. Call: listTopics\n' : `${stamp(ctx)} ERROR org.apache.kafka.common.errors.TimeoutException: Timed out waiting for a node assignment.\n`);
    return 1;
  }
  advance(r.world);
  return r;
}

function topicOf(ctx: CommandContext, c: Connection, name: string | undefined, prog = 'topic'): Topic | null {
  if (!name) {
    ctx.err('Missing required argument "[topic]"\n');
    return null;
  }
  const t = c.cluster.topics[name];
  if (!t) {
    ctx.err(prog === 'topic' ? `Error while executing topic command : Topic '${name}' does not exist as expected\n` : `${stamp(ctx)} WARN [Consumer clientId=console-consumer] Error while fetching metadata with correlation id 2 : {${name}=UNKNOWN_TOPIC_OR_PARTITION} (org.apache.kafka.clients.NetworkClient)\n`);
    return null;
  }
  applyRetention(t, ctx.state.clock);
  return t;
}

function configs(list: string[] | undefined): Record<string, string> {
  return Object.fromEntries((list ?? []).flatMap((c) => c.split(',')).map((kv) => [kv.slice(0, kv.indexOf('=')), kv.slice(kv.indexOf('=') + 1)]));
}

function describeTopic(c: Connection, name: string, t: Topic, filter?: 'under' | 'unavailable'): string {
  const lines: string[] = [];
  t.partitions.forEach((p, i) => {
    const l = leader(c.world, c.cluster, p);
    const inSync = isr(c.world, c.cluster, p);
    if (filter === 'under' && inSync.length >= p.replicas.length) return;
    if (filter === 'unavailable' && l !== null) return;
    lines.push(`\tTopic: ${name}\tPartition: ${i}\tLeader: ${l ?? 'none'}\tReplicas: ${p.replicas.join(',')}\tIsr: ${inSync.join(',')}`);
  });
  if (filter) return lines.map((l) => l + '\n').join('');
  const cfg = Object.entries(t.config).map(([k, v]) => `${k}=${v}`).join(',');
  return `Topic: ${name}\tTopicId: ${t.id}\tPartitionCount: ${t.partitions.length}\tReplicationFactor: ${t.partitions[0].replicas.length}\tConfigs: ${cfg}\n${lines.map((l) => l + '\n').join('')}`;
}

export const kafkaTopics: CommandDef = {
  name: 'kafka-topics.sh',
  summary: 'create, list, describe, alter and delete Kafka topics',
  run(ctx) {
    if (ctx.args[0] === '--version') {
      ctx.out(`${KAFKA_VERSION} (Commit:a7f8f8b6b3e8ad4b)\n`);
      return 0;
    }
    const a = parse(ctx.args);
    if (typeof a === 'string') {
      ctx.err(`${a}\n`);
      return 1;
    }
    const actions = ['create', 'list', 'describe', 'alter', 'delete'].filter((x) => a.flags.has(x));
    if (actions.length !== 1) {
      ctx.err('Command must include exactly one action: --list, --describe, --create, --alter or --delete\n');
      return 1;
    }
    const c = connect(ctx, a, 'topics');
    if (typeof c === 'number') return c;
    const name = one(a, 'topic');
    try {
      switch (actions[0]) {
        case 'list':
          ctx.out(Object.keys(c.cluster.topics).sort().map((t) => t + '\n').join(''));
          return 0;
        case 'create': {
          if (!name) {
            ctx.err('Missing required argument "[topic]"\n');
            return 1;
          }
          const cfg = configs(a.opts.config);
          checkTopicConfig(cfg);
          if (c.cluster.topics[name] && a.flags.has('if-not-exists')) return 0;
          newTopic(c.cluster, c.world, name, Number(one(a, 'partitions') ?? 1), Number(one(a, 'replication-factor') ?? Math.min(1, liveBrokers(c.world, c.cluster).length)), cfg);
          ctx.out(`Created topic ${name}.\n`);
          return 0;
        }
        case 'describe': {
          const filter = a.flags.has('under-replicated-partitions') ? 'under' : a.flags.has('unavailable-partitions') ? 'unavailable' : undefined;
          const names = name ? [name] : Object.keys(c.cluster.topics).sort();
          let out = '';
          for (const n of names) {
            const t = topicOf(ctx, c, n);
            if (!t) return 1;
            out += describeTopic(c, n, t, filter);
          }
          ctx.out(out);
          return 0;
        }
        case 'alter': {
          const t = topicOf(ctx, c, name);
          if (!t) return 1;
          const n = Number(one(a, 'partitions'));
          if (!n) throw new KafkaError('--partitions is required to alter a topic (use kafka-configs.sh for configs)');
          addPartitions(c.cluster, c.world, t, n);
          return 0;
        }
        case 'delete': {
          if (!topicOf(ctx, c, name)) return 1;
          dropTopic(c.cluster, name!);
          return 0;
        }
      }
    } catch (e) {
      if (!(e instanceof KafkaError)) throw e;
      ctx.err(`Error while executing topic command : ${e.message}\n${stamp(ctx)} ERROR org.apache.kafka.common.errors.InvalidReplicationFactorException: ${e.message}\n (org.apache.kafka.tools.TopicCommand)\n`.replace(/InvalidReplicationFactorException/, /already exists/.test(e.message) ? 'TopicExistsException' : /partitions/.test(e.message) ? 'InvalidPartitionsException' : /config/.test(e.message) ? 'InvalidConfigurationException' : 'InvalidReplicationFactorException'));
      return 1;
    }
    return 0;
  },
};

function props(a: Args): Record<string, string> {
  return configs(a.opts.property);
}

export const kafkaProducer: CommandDef = {
  name: 'kafka-console-producer.sh',
  summary: 'write records from stdin to a Kafka topic',
  run(ctx) {
    const a = parse(ctx.args);
    if (typeof a === 'string') {
      ctx.err(`${a}\n`);
      return 1;
    }
    const c = connect(ctx, a, 'producer');
    if (typeof c === 'number') return c;
    const name = one(a, 'topic');
    const t = name ? c.cluster.topics[name] : undefined;
    if (!name) {
      ctx.err('Missing required argument "[topic]"\n');
      return 1;
    }
    if (!t) {
      ctx.err(`${stamp(ctx)} WARN [Producer clientId=console-producer] Error while fetching metadata with correlation id 4 : {${name}=UNKNOWN_TOPIC_OR_PARTITION} (org.apache.kafka.clients.NetworkClient)\n${stamp(ctx)} ERROR Error when sending message to topic ${name} with key: null, value: ... bytes with error: (org.apache.kafka.clients.producer.internals.ErrorLoggingCallback)\norg.apache.kafka.common.errors.TimeoutException: Topic ${name} not present in metadata after 60000 ms.\n`);
      return 1;
    }
    const p = props(a);
    const parseKey = p['parse.key'] === 'true';
    const sep = p['key.separator'] ?? '\t';
    const acks = configs(a.opts['producer-property']).acks ?? '-1';
    const minIsr = Number(t.config['min.insync.replicas'] ?? 1);
    const lines = ctx.stdin.split('\n').filter((l, i, all) => l !== '' || i < all.length - 1);
    if (!ctx.stdin) {
      ctx.err('opsipelago: the producer reads records from stdin here: pipe them in (echo "msg" | kafka-console-producer.sh ...) or use a here-document\n');
      return 1;
    }
    let code = 0;
    for (const line of lines) {
      let key: string | null = null;
      let value = line;
      if (parseKey) {
        const i = line.indexOf(sep);
        if (i < 0) {
          ctx.err(`org.apache.kafka.common.KafkaException: No key separator found on line number 1: '${line}'\n`);
          return 1;
        }
        key = line.slice(0, i);
        value = line.slice(i + sep.length);
      }
      const pi = partitionFor(t, key);
      const part = t.partitions[pi];
      const l = leader(c.world, c.cluster, part);
      if (l === null) {
        ctx.err(`${stamp(ctx)} ERROR Error when sending message to topic ${name} with key: ${key === null ? 'null' : `${key.length} bytes`}, value: ${value.length} bytes with error: (org.apache.kafka.clients.producer.internals.ErrorLoggingCallback)\norg.apache.kafka.common.errors.TimeoutException: Expiring 1 record(s) for ${name}-${pi}:120000 ms has passed since batch creation\n`);
        code = 1;
        continue;
      }
      if ((acks === '-1' || acks === 'all') && isr(c.world, c.cluster, part).length < minIsr) {
        ctx.err(`${stamp(ctx)} ERROR Error when sending message to topic ${name} with key: ${key === null ? 'null' : `${key.length} bytes`}, value: ${value.length} bytes with error: (org.apache.kafka.clients.producer.internals.ErrorLoggingCallback)\norg.apache.kafka.common.errors.NotEnoughReplicasException: Messages are rejected since there are fewer in-sync replicas than required.\n`);
        code = 1;
        continue;
      }
      part.log.push({ key, value, ts: ctx.state.clock });
    }
    if (ctx.stdoutIsTTY && !ctx.stdin) ctx.out('>');
    return code;
  },
};

export const kafkaConsumer: CommandDef = {
  name: 'kafka-console-consumer.sh',
  summary: 'read records from a Kafka topic',
  run(ctx) {
    const a = parse(ctx.args);
    if (typeof a === 'string') {
      ctx.err(`${a}\n`);
      return 1;
    }
    const c = connect(ctx, a, 'consumer');
    if (typeof c === 'number') return c;
    const t = topicOf(ctx, c, one(a, 'topic'), 'consumer');
    if (!t) return 1;
    const name = one(a, 'topic')!;
    const group = one(a, 'group');
    const p = props(a);
    const max = one(a, 'max-messages') ? Number(one(a, 'max-messages')) : Infinity;
    const onlyPartition = one(a, 'partition') !== undefined ? Number(one(a, 'partition')) : undefined;
    const committed = group ? c.cluster.groups[group]?.[name] : undefined;
    let out = '';
    let n = 0;
    const positions = t.partitions.map((part, i) => {
      if (onlyPartition !== undefined) {
        if (i !== onlyPartition) return null;
        const off = one(a, 'offset');
        if (off === 'earliest' || a.flags.has('from-beginning')) return part.start;
        if (off === undefined || off === 'latest') return endOffset(part);
        return Math.max(part.start, Number(off));
      }
      if (committed?.[i] !== undefined) return Math.max(committed[i], part.start);
      return a.flags.has('from-beginning') ? part.start : endOffset(part);
    });
    // Records come partition by partition, ordered by time across partitions.
    const queue: { pi: number; offset: number; ts: number }[] = [];
    t.partitions.forEach((part, pi) => {
      const from = positions[pi];
      if (from === null || leader(c.world, c.cluster, part) === null) return;
      for (let o = from; o < endOffset(part); o++) queue.push({ pi, offset: o, ts: part.log[o - part.start].ts });
    });
    queue.sort((x, y) => x.ts - y.ts || x.pi - y.pi || x.offset - y.offset);
    const consumed = positions.map((x) => x);
    for (const q of queue) {
      if (n >= max) break;
      const r = t.partitions[q.pi].log[q.offset - t.partitions[q.pi].start];
      const parts: string[] = [];
      if (p['print.timestamp'] === 'true') parts.push(`CreateTime:${r.ts}`);
      if (p['print.partition'] === 'true') parts.push(`Partition:${q.pi}`);
      if (p['print.offset'] === 'true') parts.push(`Offset:${q.offset}`);
      if (p['print.key'] === 'true') parts.push(r.key ?? 'null');
      parts.push(r.value);
      out += parts.join(p['key.separator'] ?? '\t') + '\n';
      consumed[q.pi] = q.offset + 1;
      n++;
    }
    if (group) {
      const g = (c.cluster.groups[group] ??= {});
      g[name] = t.partitions.map((_, i) => consumed[i] ?? g[name]?.[i] ?? endOffset(t.partitions[i]));
    }
    ctx.out(out);
    ctx.note(`Processed a total of ${n} messages\n`);
    return 0;
  },
};

const OFFSETS = ['GROUP', 'TOPIC', 'PARTITION', 'CURRENT-OFFSET', 'LOG-END-OFFSET', 'LAG', 'CONSUMER-ID', 'HOST', 'CLIENT-ID'];

function groupTable(cols: string[], rows: string[][]): string {
  const all = [cols, ...rows];
  const w = cols.map((_, i) => Math.max(...all.map((r) => r[i].length)) + 1);
  return all.map((r) => r.map((x, i) => (i === r.length - 1 ? x : x.padEnd(w[i]))).join(' ').trimEnd() + '\n').join('');
}

export const kafkaGroups: CommandDef = {
  name: 'kafka-consumer-groups.sh',
  summary: 'list, describe and reset Kafka consumer groups',
  run(ctx) {
    const a = parse(ctx.args);
    if (typeof a === 'string') {
      ctx.err(`${a}\n`);
      return 1;
    }
    const c = connect(ctx, a, 'groups');
    if (typeof c === 'number') return c;
    const groups = c.cluster.groups;
    if (a.flags.has('list')) {
      ctx.out(Object.keys(groups).sort().map((g) => g + '\n').join(''));
      return 0;
    }
    const group = one(a, 'group');
    if (!group) {
      ctx.err('Option [describe] takes one of these options: [all-groups], [group]\n');
      return 1;
    }
    if (a.flags.has('delete')) {
      if (!groups[group]) {
        ctx.err(`Error: Deletion of some consumer groups failed:\n* Group '${group}' could not be deleted due to: org.apache.kafka.common.errors.GroupIdNotFoundException: The group id does not exist.\n`);
        return 1;
      }
      if (membersOf(c.world, c.cluster, group).length) {
        ctx.err(`Error: Deletion of some consumer groups failed:\n* Group '${group}' could not be deleted due to: org.apache.kafka.common.errors.GroupNotEmptyException: The group is not empty.\n`);
        return 1;
      }
      delete groups[group];
      delete c.cluster.traffic?.progress[group];
      ctx.out(`Deletion of requested consumer groups ('${group}') was successful.\n`);
      return 0;
    }
    if (a.flags.has('describe')) {
      const g = groups[group];
      if (!g) {
        ctx.err(`\nConsumer group '${group}' does not exist.\n`);
        return 0;
      }
      const members = membersOf(c.world, c.cluster, group);
      if (a.flags.has('state')) {
        const id = coordinator(c.world, c.cluster, group)!;
        const b = c.cluster.brokers.find((x) => x.id === id)!;
        ctx.out(`\n${members.length ? '' : `Consumer group '${group}' has no active members.\n\n`}${groupTable(['GROUP', 'COORDINATOR (ID)', 'ASSIGNMENT-STRATEGY', 'STATE', '#MEMBERS'], [[group, `${b.host}:${b.port} (${id})`, members.length ? 'range' : '', members.length ? 'Stable' : 'Empty', String(members.length)]])}`);
        return 0;
      }
      if (a.flags.has('members')) {
        ctx.out(members.length ? `\n${groupTable(['GROUP', 'CONSUMER-ID', 'HOST', 'CLIENT-ID', '#PARTITIONS'], members.map((m) => [group, m.id, m.host, m.clientId, String(m.partitions.length)]))}` : `\nConsumer group '${group}' has no active members.\n`);
        return 0;
      }
      const rows: string[][] = [];
      for (const [topic, offsets] of Object.entries(g).sort(([x], [y]) => (x < y ? -1 : 1))) {
        const t = c.cluster.topics[topic];
        if (!t) continue;
        applyRetention(t, ctx.state.clock);
        t.partitions.forEach((p, i) => {
          const m = members.find((x) => x.topic === topic && x.partitions.includes(i));
          const o = offsets[i];
          if (o === undefined && !m) return;
          const end = endOffset(p);
          rows.push([group, topic, String(i), o === undefined ? '-' : String(o), String(end), o === undefined ? '-' : String(end - o), m?.id ?? '-', m?.host ?? '-', m?.clientId ?? '-']);
        });
      }
      ctx.out(`\n${members.length ? '' : `Consumer group '${group}' has no active members.\n\n`}${rows.length ? groupTable(OFFSETS, rows) : ''}`);
      return 0;
    }
    if (a.flags.has('reset-offsets')) {
      const topic = one(a, 'topic');
      if (!topic && !a.flags.has('all-topics')) {
        ctx.err('Option [reset-offsets] takes one of these options: [all-topics], [topic]\n');
        return 1;
      }
      if (membersOf(c.world, c.cluster, group).length) {
        ctx.err(`\nError: Assignments can only be reset if the group '${group}' is inactive, but the current state is Stable.\n`);
        ctx.out(`\n${groupTable(['GROUP', 'TOPIC', 'PARTITION', 'NEW-OFFSET'], [])}`);
        return 1;
      }
      const g = (groups[group] ??= {});
      const names = topic ? [topic.split(':')[0]] : Object.keys(g);
      const rows: string[][] = [];
      const updates: [string, number[]][] = [];
      for (const n of names) {
        const t = c.cluster.topics[n];
        if (!t) {
          ctx.err(`Error: Executing consumer group command failed due to org.apache.kafka.common.errors.UnknownTopicOrPartitionException: This server does not host this topic-partition.\n`);
          return 1;
        }
        applyRetention(t, ctx.state.clock);
        // --topic orders:1,2 resets only those partitions.
        const only = topic?.includes(':') ? topic.split(':')[1].split(',').map(Number) : undefined;
        const bad = only?.find((i) => !t.partitions[i]);
        if (bad !== undefined) {
          ctx.err(`Error: Executing consumer group command failed due to org.apache.kafka.common.errors.UnknownTopicOrPartitionException: This server does not host this topic-partition.\n`);
          return 1;
        }
        const cur = t.partitions.map((p, i) => g[n]?.[i] ?? endOffset(p));
        const next = t.partitions.map((p, i) => {
          if (only && !only.includes(i)) return cur[i];
          const lo = p.start;
          const hi = endOffset(p);
          let v: number;
          if (a.flags.has('to-earliest')) v = lo;
          else if (a.flags.has('to-latest')) v = hi;
          else if (one(a, 'to-offset') !== undefined) v = Number(one(a, 'to-offset'));
          else if (one(a, 'shift-by') !== undefined) v = cur[i] + Number(one(a, 'shift-by'));
          else v = cur[i];
          return Math.min(hi, Math.max(lo, v));
        });
        next.forEach((v, i) => {
          if (!only || only.includes(i)) rows.push([group, n, String(i), String(v)]);
        });
        updates.push([n, next]);
      }
      if (a.flags.has('execute')) for (const [n, next] of updates) g[n] = next;
      else if (!a.flags.has('dry-run')) ctx.err(`WARN: No action will be performed as the --execute option is missing.In a future major release, the default behavior of this command will be to prompt the user before executing the reset rather than doing a dry run. You should add the --dry-run option explicitly if you are scripting this command and want to keep the current default behavior without prompting.\n`);
      ctx.out(`\n${groupTable(['GROUP', 'TOPIC', 'PARTITION', 'NEW-OFFSET'], rows)}`);
      return 0;
    }
    ctx.err('Command must include exactly one action: --list, --describe, --delete, --reset-offsets, --delete-offsets\n');
    return 1;
  },
};

export const kafkaConfigs: CommandDef = {
  name: 'kafka-configs.sh',
  summary: 'describe and alter Kafka topic configs',
  run(ctx) {
    const a = parse(ctx.args);
    if (typeof a === 'string') {
      ctx.err(`${a}\n`);
      return 1;
    }
    const c = connect(ctx, a, 'configs');
    if (typeof c === 'number') return c;
    if (one(a, 'entity-type') !== 'topics') {
      ctx.err(`opsipelago: kafka-configs.sh --entity-type ${one(a, 'entity-type') ?? '(missing)'} is not simulated (topics)\n`);
      return 1;
    }
    const name = one(a, 'entity-name');
    const t = name ? c.cluster.topics[name] : undefined;
    if (!t) {
      ctx.err(`Error while executing config command with args '${ctx.args.join(' ')}'\njava.util.concurrent.ExecutionException: org.apache.kafka.common.errors.UnknownTopicOrPartitionException: The topic '${name}' does not exist.\n`);
      return 1;
    }
    if (a.flags.has('describe')) {
      ctx.out(`Dynamic configs for topic ${name} are:\n${Object.entries(t.config).map(([k, v]) => `  ${k}=${v} sensitive=false synonyms={DYNAMIC_TOPIC_CONFIG:${k}=${v}}\n`).join('')}`);
      return 0;
    }
    if (a.flags.has('alter')) {
      const add = configs(a.opts['add-config']);
      try {
        checkTopicConfig(add);
      } catch (e) {
        if (!(e instanceof KafkaError)) throw e;
        ctx.err(`Error while executing config command with args '${ctx.args.join(' ')}'\njava.util.concurrent.ExecutionException: org.apache.kafka.common.errors.InvalidConfigurationException: ${e.message}\n`);
        return 1;
      }
      Object.assign(t.config, add);
      for (const k of (a.opts['delete-config'] ?? []).flatMap((x) => x.split(','))) delete t.config[k];
      ctx.out(`Completed updating config for topic ${name}.\n`);
      return 0;
    }
    ctx.err('Command must include exactly one action: --describe, --alter\n');
    return 1;
  },
};

export const kafkaCommands = [kafkaTopics, kafkaProducer, kafkaConsumer, kafkaGroups, kafkaConfigs];
