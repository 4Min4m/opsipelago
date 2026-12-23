import { useState } from 'react';
import type { GroupRow } from '../../../../sim/kafka/ui/pages';
import { Button, Confirm, enc, Lag, Link, Metrics, num, Search, State, Table, type Ctx, type Of } from './common';

export function GroupTable({ groups, ctx }: { groups: GroupRow[]; ctx: Ctx }) {
  return (
    <Table label="Consumer groups" head={['Group ID', 'Num Of Members', 'Num Of Topics', 'Consumer Lag', 'Coordinator', 'State']} empty={groups.length ? undefined : 'No active consumer groups found'}>
      {groups.map((g) => (
        <tr key={g.groupId}>
          <td>
            <Link go={ctx.go} to={`${ctx.root}/consumer-groups/${enc(g.groupId)}`}>
              {g.groupId}
            </Link>
          </td>
          <td>{g.members}</td>
          <td>{g.topics}</td>
          <td>
            <Lag n={g.consumerLag} />
          </td>
          <td>{g.coordinator ?? '-'}</td>
          <td>
            <State state={g.state} />
          </td>
        </tr>
      ))}
    </Table>
  );
}

export function Groups({ p, ctx }: { p: Of<'groups'>; ctx: Ctx }) {
  return (
    <>
      <h1>Consumers</h1>
      <Search value={p.q} label="Search by Consumer Group ID" onSearch={(q) => ctx.go(`${ctx.root}/consumer-groups${q ? `?q=${enc(q)}` : ''}`)} />
      <GroupTable groups={p.groups} ctx={ctx} />
    </>
  );
}

export function Group({ p, ctx }: { p: Of<'group'>; ctx: Ctx }) {
  const g = p.group;
  const [asking, setAsking] = useState(false);
  const here = `${ctx.root}/consumer-groups/${enc(g.groupId)}`;
  const topics = [...new Set(g.partitions.map((x) => x.topic))];
  return (
    <>
      <div className="ku-head">
        <h1>{g.groupId}</h1>
        {!p.readOnly && (
          <div className="ku-row">
            <Button onClick={() => ctx.go(`${here}/reset-offsets`)}>Reset offset</Button>
            <Button kind="danger" onClick={() => setAsking(true)}>
              Delete consumer group
            </Button>
          </div>
        )}
      </div>
      {asking && (
        <Confirm
          title="Delete consumer group"
          onNo={() => setAsking(false)}
          onYes={() => {
            setAsking(false);
            ctx.save('DELETE', `/consumer-groups/${enc(g.groupId)}`, undefined, `Consumer ${g.groupId} group deleted`, `${ctx.root}/consumer-groups`);
          }}
        >
          Are you sure you want to delete the consumer group {g.groupId}? Its committed offsets are lost.
        </Confirm>
      )}
      <Metrics
        label="Consumer group"
        items={[
          ['State', g.state, g.state === 'STABLE' ? 'good' : undefined],
          ['Members', g.members],
          ['Assigned Topics', g.topics],
          ['Assigned Partitions', g.partitions.filter((x) => x.consumerId).length],
          ['Coordinator ID', g.coordinator ?? '-'],
          ['Total lag', g.consumerLag === null ? 'N/A' : num(g.consumerLag), (g.consumerLag ?? 0) > 100 ? 'bad' : undefined],
        ]}
      />
      {topics.map((t) => (
        <section key={t} aria-label={`Topic ${t}`}>
          <h2>
            <Link go={ctx.go} to={`${ctx.root}/all-topics/${enc(t)}`}>
              {t}
            </Link>
          </h2>
          <Table label={`Partitions of ${t}`} head={['Partition', 'Consumer ID', 'Host', 'Consumer Lag', 'Current Offset', 'End offset']}>
            {g.partitions
              .filter((x) => x.topic === t)
              .map((x) => (
                <tr key={x.partition}>
                  <td>{x.partition}</td>
                  <td className="ku-mono">{x.consumerId ?? '-'}</td>
                  <td className="ku-mono">{x.host ?? '-'}</td>
                  <td>
                    <Lag n={x.consumerLag} />
                  </td>
                  <td>{x.currentOffset ?? '-'}</td>
                  <td>{x.endOffset}</td>
                </tr>
              ))}
          </Table>
        </section>
      ))}
      {g.idle.length > 0 && (
        <p className="ku-note" role="note">
          {g.idle.length} of {g.members} members have no partition assigned: <span className="ku-mono">{g.idle.map((m) => `${m.consumerId.replace(/-[0-9a-f]{8}-.*$/, '')} (${m.host})`).join(', ')}</span>
        </p>
      )}
    </>
  );
}

const TYPES = ['EARLIEST', 'LATEST', 'TIMESTAMP', 'OFFSET'] as const;

export function ResetOffsets({ p, ctx }: { p: Of<'group-reset'>; ctx: Ctx }) {
  const g = p.group;
  const topics = [...new Set(g.partitions.map((x) => x.topic))];
  const [topic, setTopic] = useState(topics[0] ?? '');
  const [type, setType] = useState<(typeof TYPES)[number]>('EARLIEST');
  const [picked, setPicked] = useState<number[]>([]);
  const [offsets, setOffsets] = useState<Record<number, string>>({});
  const [time, setTime] = useState(new Date(p.now).toISOString().slice(0, 16));
  const rows = g.partitions.filter((x) => x.topic === topic);
  const here = `${ctx.root}/consumer-groups/${enc(g.groupId)}`;
  const incomplete = !picked.length || (type === 'OFFSET' && picked.some((i) => !/^\d+$/.test(offsets[i] ?? ''))) || (type === 'TIMESTAMP' && !time);
  return (
    <form
      className="ku-card ku-form"
      onSubmit={(e) => {
        e.preventDefault();
        ctx.save(
          'POST',
          `/consumer-groups/${enc(g.groupId)}/offsets`,
          {
            topic,
            resetType: type,
            partitions: picked,
            ...(type === 'OFFSET' ? { partitionsOffsets: picked.map((partition) => ({ partition, offset: Number(offsets[partition]) })) } : {}),
            ...(type === 'TIMESTAMP' ? { resetToTimestamp: Date.parse(`${time}:00Z`) } : {}),
          },
          'Consumer group offsets have been reset',
          here,
        );
      }}
    >
      <h1>Reset offsets of {g.groupId}</h1>
      <p>
        State <State state={g.state} /> {g.state !== 'EMPTY' && 'Offsets can be reset only while the group has no active members: stop its consumers first.'}
      </p>
      <label>
        Topic
        <select
          value={topic}
          onChange={(e) => {
            setTopic(e.target.value);
            setPicked([]);
          }}
        >
          {topics.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <label>
        Reset Type
        <select value={type} onChange={(e) => setType(e.target.value as typeof type)}>
          {TYPES.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      {type === 'TIMESTAMP' && (
        <label>
          Timestamp (UTC)
          <input type="datetime-local" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      )}
      <fieldset>
        <legend>Partitions</legend>
        <label className="ku-check">
          <input type="checkbox" checked={picked.length === rows.length && rows.length > 0} onChange={(e) => setPicked(e.target.checked ? rows.map((r) => r.partition) : [])} /> All partitions
        </label>
        {rows.map((r) => (
          <div key={r.partition} className="ku-row">
            <label className="ku-check">
              <input
                type="checkbox"
                checked={picked.includes(r.partition)}
                onChange={(e) => setPicked(e.target.checked ? [...picked, r.partition].sort((a, b) => a - b) : picked.filter((x) => x !== r.partition))}
              />{' '}
              Partition #{r.partition}
            </label>
            <span className="ku-muted">
              committed {r.currentOffset ?? '-'}, end {r.endOffset}
            </span>
            {type === 'OFFSET' && picked.includes(r.partition) && (
              <input aria-label={`Offset for partition ${r.partition}`} inputMode="numeric" placeholder="Offset" value={offsets[r.partition] ?? ''} onChange={(e) => setOffsets({ ...offsets, [r.partition]: e.target.value })} />
            )}
          </div>
        ))}
      </fieldset>
      <div className="ku-row">
        <Button type="submit" kind="primary" disabled={incomplete}>
          Submit
        </Button>
        <Button onClick={() => ctx.go(here)}>Cancel</Button>
      </div>
    </form>
  );
}
