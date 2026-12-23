import { describe, expect, it } from 'vitest';
import '../../../game/packs/platform';
import { buildInitialState } from '../../../game/initialState';
import { evaluatePlatform } from '../../../game/platformChecks';
import { findPreset } from '../../../game/sandboxPresets';
import { apiCall, bookmarks, browse, type WebPage } from '../../browser';
import { makeShell } from '../../testing';

const UI = 'http://localhost:8080/';
const BS = '--bootstrap-server kafka1:9092';

function world(kafka: Record<string, unknown> = {}) {
  const preset = findPreset('kafka')!.spec;
  const t = makeShell(buildInitialState({ ...preset, kafka: { ...preset.kafka, ...kafka } } as never));
  const open = (path: string) => {
    const r = browse(t.state, new URL(path, UI).toString());
    if (r.kind !== 'page') throw new Error(`${path}: ${JSON.stringify(r).slice(0, 300)}`);
    return r.page as WebPage & Record<string, any>;
  };
  const call = (method: string, path: string, body?: unknown) => apiCall(t.state, UI, method, `/api/clusters/shop${path}`, body);
  const group = (id = 'shipping') => open(`/ui/clusters/shop/consumer-groups/${id}`).group;
  return { t, open, call, group };
}

describe('kafka applications', () => {
  it('share the partitions of a topic, keep up, and rebalance when one stops', () => {
    const { t, group } = world();
    expect(group()).toMatchObject({ state: 'STABLE', members: 2, topics: 1, assignor: 'range' });
    expect(group().consumerLag).toBeLessThan(5);
    expect(new Set(group().partitions.map((p: { host: string }) => p.host))).toEqual(new Set(['/10.0.4.21', '/10.0.4.22']));
    t.setup('ssh ubuntu@worker2 sudo systemctl stop shipping', 'sleep 1200');
    // One consumer: 50 a minute against 60 arriving.
    expect(group().members).toBe(1);
    expect(group().consumerLag).toBeGreaterThan(150);
    expect(group().consumerLag).toBeLessThan(250);
    t.setup('ssh ubuntu@worker2 sudo systemctl start shipping', 'sleep 900');
    expect(group().consumerLag).toBeLessThan(5);
    expect(evaluatePlatform({ type: 'kafkaGroup', group: 'shipping', topic: 'orders', members: 2, maxSkipped: 0 }, t.state)).toBe(true);
  });

  it('describe members and state on the command line, and refuse a reset or delete while active', () => {
    const { t } = world();
    expect(t.run(`kafka-consumer-groups.sh ${BS} --describe --group shipping`).out).toMatch(/^\nGROUP +TOPIC .*\nshipping +orders +0 +\d+ +\d+ +\d+ +worker1-[0-9a-f-]{36} +\/10\.0\.4\.21 +worker1\n/);
    expect(t.run(`kafka-consumer-groups.sh ${BS} --describe --group shipping --members`).out).toMatch(/#PARTITIONS\nshipping +worker1-\S+ +\/10\.0\.4\.21 +worker1 +3\n/);
    expect(t.run(`kafka-consumer-groups.sh ${BS} --describe --group shipping --state`).out).toMatch(/kafka\d:9092 \(\d\) +range +Stable +2\n/);
    const r = t.run(`kafka-consumer-groups.sh ${BS} --group shipping --topic orders --reset-offsets --to-latest --execute`);
    expect(r.err).toContain("Error: Assignments can only be reset if the group 'shipping' is inactive, but the current state is Stable.");
    expect(r.code).toBe(1);
    expect(t.run(`kafka-consumer-groups.sh ${BS} --delete --group shipping`).err).toContain('GroupNotEmptyException: The group is not empty.');
  });

  it('read their configuration when they start', () => {
    const { t, group } = world();
    const conf = '/etc/shipping/consumer.properties';
    t.setup(`ssh ubuntu@worker2 "sudo sed -i s/^group.id=.*/group.id=other/ ${conf}"`);
    expect(group().members).toBe(2);
    t.setup('ssh ubuntu@worker2 sudo systemctl restart shipping');
    expect(group().members).toBe(1);
    expect(group('other').members).toBe(1);
    t.run(`ssh ubuntu@worker2 "sudo sed -i /^group.id/d ${conf}; sudo systemctl restart shipping"`);
    expect(t.run('ssh ubuntu@worker2 sudo journalctl -u shipping --no-pager').out).toContain('InvalidGroupIdException');
  });

  it('stop at a record they cannot read until its offset is skipped; skipped records are counted', () => {
    const { t, call, group } = world({ inserted: [{ topic: 'orders', minutesAgo: 20, key: 'c7', value: 'not;json' }] });
    const stuck = group().partitions.filter((p: { consumerLag: number }) => p.consumerLag > 20);
    expect(stuck.length).toBeGreaterThan(0);
    const host = stuck[0].host === '/10.0.4.21' ? 'worker1' : 'worker2';
    const log = t.run(`ssh ubuntu@${host} sudo journalctl -u shipping --no-pager -n 1`).out;
    const [, partition, offset] = /partition orders-(\d+) at offset (\d+)/.exec(log)!.map(Number);
    expect(group().partitions[partition].currentOffset).toBe(offset);
    const skipped = (maxSkipped: number) => evaluatePlatform({ type: 'kafkaGroup', group: 'shipping', topic: 'orders', maxSkipped }, t.state);
    t.setup('ssh ubuntu@worker1 sudo systemctl stop shipping', 'ssh ubuntu@worker2 sudo systemctl stop shipping');
    expect(call('POST', '/consumer-groups/shipping/offsets', { topic: 'orders', resetType: 'LATEST', partitions: [partition] }).ok).toBe(true);
    expect(skipped(1)).toBe(false);
    // Moving back to just after the record repairs it.
    expect(call('POST', '/consumer-groups/shipping/offsets', { topic: 'orders', resetType: 'OFFSET', partitions: [partition], partitionsOffsets: [{ partition, offset: offset + 1 }] }).ok).toBe(true);
    t.setup('ssh ubuntu@worker1 sudo systemctl start shipping', 'ssh ubuntu@worker2 sudo systemctl start shipping', 'sleep 7200');
    expect(group().consumerLag).toBeLessThan(5);
    expect(skipped(1)).toBe(true);
    expect(skipped(0)).toBe(false);
  });

  it('replaying skipped records takes them off the count', () => {
    const { t, call } = world();
    const both = (verb: string) => t.setup(`ssh ubuntu@worker1 sudo systemctl ${verb} shipping`, `ssh ubuntu@worker2 sudo systemctl ${verb} shipping`);
    const ok = () => evaluatePlatform({ type: 'kafkaGroup', group: 'shipping', topic: 'orders', maxSkipped: 0 }, t.state);
    both('stop');
    t.setup('sleep 600');
    call('POST', '/consumer-groups/shipping/offsets', { topic: 'orders', resetType: 'LATEST' });
    both('start');
    t.setup('sleep 300');
    expect(ok()).toBe(false);
    both('stop');
    call('POST', '/consumer-groups/shipping/offsets', { topic: 'orders', resetType: 'TIMESTAMP', resetToTimestamp: t.state.clock - 3_600_000 });
    both('start');
    t.setup('sleep 7200');
    expect(ok()).toBe(true);
  });
});

describe('Kafka UI', () => {
  it('shows brokers, topics and what a stopped broker does', () => {
    const { t, open } = world();
    expect(bookmarks(t.state).map((b) => b.app)).toContain('kafka-ui');
    expect(open('/').clusters[0]).toMatchObject({ name: 'shop', status: 'online', brokerCount: 3, topicCount: 2 });
    expect(open('/ui/clusters/shop')).toMatchObject({ page: 'brokers', info: { underReplicatedPartitionCount: 0, partitionCount: 9 } });
    t.setup('ssh ubuntu@kafka1 sudo systemctl stop kafka');
    // The first bootstrap server is gone: the client uses the next one.
    const { info } = open('/ui/clusters/shop/brokers');
    expect(info).toMatchObject({ underReplicatedPartitionCount: 9, onlinePartitionCount: 9, outOfSyncReplicasCount: 9 });
    expect(info.brokers.map((b: { id: number }) => b.id)).toEqual([2, 3]);
    const { topic } = open('/ui/clusters/shop/all-topics/orders');
    expect(topic.partitions[0].replicas.find((r: { broker: number }) => r.broker === 1)).toMatchObject({ inSync: false, leader: false });
    t.setup('ssh ubuntu@kafka2 sudo systemctl stop kafka', 'ssh ubuntu@kafka3 sudo systemctl stop kafka');
    expect(open('/ui/clusters/shop/brokers')).toMatchObject({ page: 'offline' });
    expect(open('/').clusters[0].status).toBe('offline');
  });

  it('creates and edits topics, adds partitions, produces and reads messages', () => {
    const { t, open, call } = world();
    expect(call('POST', '/topics', { name: 'mail', partitions: 2, replicationFactor: 3, configs: { 'min.insync.replicas': '2', 'retention.ms': '' } }).ok).toBe(true);
    expect(call('POST', '/topics', { name: 'mail', partitions: 2, replicationFactor: 3 })).toMatchObject({ ok: false, status: 400, error: "Topic 'mail' already exists." });
    expect(call('POST', '/topics', { name: 'big', partitions: 1, replicationFactor: 4 }).ok).toBe(false);
    expect(call('PATCH', '/topics/mail', { configs: { 'retention.ms': 'soon' } }).ok).toBe(false);
    expect(call('PATCH', '/topics/mail/partitions', { totalPartitionsCount: 1 })).toMatchObject({ error: 'Topic currently has 2 partitions, which is higher than the requested 1.' });
    expect(call('PATCH', '/topics/mail/partitions', { totalPartitionsCount: 4 }).ok).toBe(true);
    expect(evaluatePlatform({ type: 'kafkaTopic', topic: 'mail', minPartitions: 4, config: { 'min.insync.replicas': '2' } }, t.state)).toBe(true);
    expect(call('POST', '/topics/mail/messages', { partition: 3, key: 'k', content: 'hello there' }).ok).toBe(true);
    expect(open('/ui/clusters/shop/all-topics/mail/messages?mode=EARLIEST&partitions=3').messages).toMatchObject([{ partition: 3, offset: 0, key: 'k', content: 'hello there' }]);
    const from = open('/ui/clusters/shop/all-topics/orders/messages?mode=FROM_OFFSET&partitions=0&offset=10&limit=2').messages;
    expect(from.map((m: { offset: number }) => m.offset)).toEqual([10, 11]);
    expect(open('/ui/clusters/shop/all-topics/orders/messages?stringFilter=%22order%22%3A7003').messages).toHaveLength(1);
    t.setup('ssh ubuntu@kafka2 sudo systemctl stop kafka', 'ssh ubuntu@kafka3 sudo systemctl stop kafka');
    expect(call('POST', '/topics/mail/messages', { content: 'x' })).toMatchObject({ ok: false, error: expect.stringContaining('NotEnoughReplicasException') });
    expect(call('DELETE', '/topics/mail').ok).toBe(true);
    expect(browse(t.state, `${UI}ui/clusters/shop/all-topics/mail`)).toMatchObject({ status: 404 });
  });

  it('refuses to reset or delete an active group', () => {
    const { t, call } = world();
    expect(call('POST', '/consumer-groups/shipping/offsets', { topic: 'orders', resetType: 'EARLIEST' })).toMatchObject({ status: 400, error: "Group's offsets can be reset only if the group is inactive, but group is in STABLE state" });
    expect(call('DELETE', '/consumer-groups/shipping').ok).toBe(false);
    t.setup('ssh ubuntu@worker1 sudo systemctl stop shipping', 'ssh ubuntu@worker2 sudo systemctl stop shipping');
    expect(call('POST', '/consumer-groups/shipping/offsets', { topic: 'orders', resetType: 'OFFSET', partitions: [0] }).ok).toBe(false);
    expect(call('DELETE', '/consumer-groups/shipping').ok).toBe(true);
    expect(call('GET', '/consumer-groups/shipping').status).toBe(404);
  });

  it('reads /etc/kafka-ui/config.yml at start: another port, read-only, or a file that fails the start', () => {
    const { t, call } = world({ ui: { name: 'shop', readOnly: true } });
    expect(call('DELETE', '/topics/orders')).toMatchObject({ status: 405, error: 'This cluster is in read-only mode.' });
    t.setup("sudo sed -i 's/port: 8080/port: 9000/' /etc/kafka-ui/config.yml", 'sudo systemctl restart kafka-ui');
    expect(t.run('curl -s localhost:9000/actuator/health').out).toContain('"UP"');
    expect(bookmarks(t.state).find((b) => b.app === 'kafka-ui')!.url).toBe('http://localhost:9000/');
    t.setup("sudo sed -i '/bootstrapServers/d' /etc/kafka-ui/config.yml");
    t.run('sudo systemctl restart kafka-ui');
    expect(t.run('sudo journalctl -u kafka-ui --no-pager').out).toContain('bootstrapServers is not set for cluster shop');
    expect(bookmarks(t.state).some((b) => b.app === 'kafka-ui')).toBe(false);
  });
});
