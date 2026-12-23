/** Platform pack: HashiCorp Vault (and later other platform tools); checks and starting state. */
import '../../sim/packs/platform';
import { newServer, rootToken, vaultState } from '../../sim/vault/api';
import { findMachine } from '../../sim/machines';
import { seedSessions, seedSql } from '../../sim/pg/seed';
import { endOffset, newTopic, partitionFor, type KafkaCluster } from '../../sim/kafka/cluster';
import { installBroker } from '../../sim/kafka/install';
import { advance, installApp, trafficOf } from '../../sim/kafka/traffic';
import { installKafkaUi } from '../../sim/kafka/ui/service';
import { md5 } from '../../sim/ml/md5';
import { dirname } from '../../sim/vfs/path';
import { Vfs } from '../../sim/vfs/vfs';
import { registerSeeder } from '../initialState';
import { SEED_KEYS } from '../packTable';
import { describePlatform, evaluatePlatform, PlatformCheck } from '../platformChecks';
import { registerChecks } from '../validators';
import { seedRedis } from '../../sim/redis/seed';
import { seedPgadmin } from '../../sim/pgadmin/seed';

registerChecks('platform', { describe: (c) => describePlatform(c as PlatformCheck), evaluate: (c, state) => evaluatePlatform(c as PlatformCheck, state) });

registerSeeder('platform', {
  keys: SEED_KEYS.platform,
  // Open client sessions are seeded last, after setup, so their ages and commit times start from the mission's start.
  after(state, spec) {
    if (spec.pgadmin) seedPgadmin(state, spec.pgadmin);
    for (const p of spec.postgres ?? []) {
      if (p.sessions) seedSessions(findMachine(state, p.host)!, p.db ?? 'postgres', p.sessions, state.clock);
    }
  },
  before(state, spec) {
    const root = new Vfs(state.fs, { name: 'root', groups: ['root'] });
    const owner = new Vfs(state.fs, { name: state.user, groups: [state.user] });
    (spec.vault?.servers ?? []).forEach((v, i) => {
      const [host, port = '8200'] = v.addr.split(':');
      const s = newServer({ dev: v.dev, sealed: v.sealed, initialized: v.initialized, shares: v.shares, threshold: v.threshold });
      s.tls = v.tls;
      vaultState(state).servers[`${host}:${port}`] = s;
      if (host !== '127.0.0.1' && !/^\d+\.\d+\.\d+\.\d+$/.test(host)) root.writeFile('/etc/hosts', root.readFile('/etc/hosts') + `${v.ip ?? `10.0.3.${60 + i}`}\t${host}\n`);
      const addr = `${v.tls ? 'https' : 'http'}://${host}:${port}`;
      const exp = (k: string, val: string) => {
        state.vars[k] = val;
        if (!state.exported.includes(k)) state.exported.push(k);
      };
      if (v.env) exp('VAULT_ADDR', addr);
      if (v.env === 'token' && rootToken(s)) exp('VAULT_TOKEN', rootToken(s)!);
      if (v.keysFile && s.initialized) {
        owner.mkdir(dirname(v.keysFile), { parents: true });
        owner.writeFile(v.keysFile, `${s.unsealKeys.map((k, n) => `Unseal Key ${n + 1}: ${k}`).join('\n')}\n\nInitial Root Token: ${rootToken(s)}\n`);
        owner.chmod(v.keysFile, 0o600);
      }
    });
    for (const p of spec.postgres ?? []) {
      const m = findMachine(state, p.host);
      if (!m) throw new Error(`postgres seed: no machine "${p.host}"`);
      seedSql(m, p.db ?? 'postgres', p.sql);
    }
    for (const r of spec.redis ?? []) seedRedis(state, r);
    if (spec.kafka) {
      const k = spec.kafka;
      const id = btoa(md5('kafka-' + k.brokers.join()).slice(0, 16)).replace(/=+$/, '').slice(0, 22);
      const voters = k.brokers.map((h, i) => `${i + 1}@${h}:9093`).join(',');
      const cluster: KafkaCluster = { id, brokers: k.brokers.map((host, i) => ({ id: i + 1, host, port: 9092 })), topics: {}, groups: {} };
      (state.kafka ??= { clusters: [] }).clusters.push(cluster);
      k.brokers.forEach((h, i) => {
        const m = state.machines?.[h];
        if (!m) throw new Error(`kafka seed: no machine "${h}"`);
        installBroker(m, i + 1, voters, id);
      });
      for (const t of k.topics ?? []) {
        const topic = newTopic(cluster, state, t.name, t.partitions, t.replication, t.config);
        (t.messages ?? []).forEach((msg, n) => {
          const i = msg.indexOf(':');
          const key = t.keyed && i > 0 ? msg.slice(0, i) : null;
          const value = key === null ? msg : msg.slice(i + 1);
          topic.partitions[partitionFor(topic, key)].log.push({ key, value, ts: state.clock - (t.messages!.length - n) * 60000 });
        });
      }
      for (const g of k.groups ?? []) {
        const topic = cluster.topics[g.topic];
        cluster.groups[g.name] = { [g.topic]: g.at === 'start' ? topic.partitions.map((p) => p.start) : g.at === 'end' ? topic.partitions.map(endOffset) : g.at };
      }
      if (k.producers || k.apps) {
        // The applications have been running for `history` minutes: play that time now.
        const now = state.clock;
        const t = trafficOf(cluster, now);
        t.at = now - (k.history ?? 0) * 60000;
        for (const p of k.producers ?? []) {
          const keys = typeof p.keys === 'number' ? Array.from({ length: p.keys }, (_, i) => `c${i + 1}`) : (p.keys ?? []);
          t.producers.push({ topic: p.topic, perMinute: p.perMinute, keys, value: p.value, n: p.first ?? 1, carry: 0 });
        }
        const at = t.at;
        t.at = now; // starting the services must not play anything yet
        for (const a of k.apps ?? []) installApp(state, cluster, a);
        t.at = at;
        for (const r of [...(k.inserted ?? [])].sort((a, b) => b.minutesAgo - a.minutesAgo)) {
          state.clock = now - r.minutesAgo * 60000;
          advance(state);
          const topic = cluster.topics[r.topic];
          topic.partitions[partitionFor(topic, r.key ?? null)].log.push({ key: r.key ?? null, value: r.value, ts: state.clock });
        }
        state.clock = now;
        advance(state);
      }
      if (k.ui) installKafkaUi(state, { name: k.ui.name, servers: k.brokers.map((h) => `${h}:9092`).join(','), readOnly: k.ui.readOnly });
    }
  },
});
