import { useState } from 'react';
import { A, CallError, Container, date, Field, Header, KV, Menu, Modal, res, Table, type Ctx, type Page } from './common';
import { Crumbs, Refresh } from './forms';

/** CloudWatch Logs: log groups, their streams and events, a filter over them, and the retention setting. */

interface Group {
  logGroupName: string;
  creationTime: number;
  retentionInDays?: number;
  storedBytes: number;
  logGroupArn: string;
}
interface Stream {
  logStreamName: string;
  lastEventTimestamp?: number;
}
interface LogEvent {
  eventId: string;
  logStreamName: string;
  timestamp: number;
  message: string;
}

const DAYS = [1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288, 3653];
const ROOT = '/cloudwatch/log-groups';
const path = (g: string) => `${ROOT}/${encodeURIComponent(g)}`;
const keeps = (g: Group) => (g.retentionInDays ? `${g.retentionInDays} day${g.retentionInDays === 1 ? '' : 's'}` : 'Never expire');
const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 ** 2).toFixed(1)} MB`);

export function Logs({ p, ctx }: { p: Page; ctx: Ctx }) {
  const groups = res<{ logGroups: Group[] }>(p, 'groups')?.logGroups ?? [];
  if (!p.id) return <Groups p={p} ctx={ctx} groups={groups} />;
  const g = groups.find((x) => x.logGroupName === p.id);
  if (!g) {
    return (
      <div className="aws-page">
        <Crumbs ctx={ctx} trail={[[ROOT, 'Log groups']]} here={p.id} />
        <Header title={p.id} />
        <CallError p={p} k="groups" what="log groups" />
        {res(p, 'groups') && <p>Log group does not exist. A Lambda function creates its group the first time it runs, if its role may write logs.</p>}
      </div>
    );
  }
  return p.query.stream ? <Events key={p.query.stream} p={p} ctx={ctx} g={g} /> : <Detail p={p} ctx={ctx} g={g} />;
}

/** Edit retention and delete, for the group chosen in the list or open on its page. */
function GroupActions({ ctx, g }: { ctx: Ctx; g?: Group }) {
  const [dialog, setDialog] = useState<'retention' | 'delete' | null>(null);
  const [days, setDays] = useState('');
  const name = g?.logGroupName ?? '';
  const save = () => {
    setDialog(null);
    if (ctx.call('logs', days ? 'put-retention-policy' : 'delete-retention-policy', { 'log-group-name': name, ...(days ? { 'retention-in-days': days } : {}) })) ctx.flash({ kind: 'success', text: `The retention setting of ${name} was updated.` });
  };
  return (
    <>
      <Menu
        label="Actions"
        disabled={!g}
        items={[
          ['Edit retention setting', () => { setDays(String(g!.retentionInDays ?? '')); setDialog('retention'); }],
          ['Delete log group', () => setDialog('delete')],
        ]}
      />
      {dialog === 'retention' && (
        <Modal title="Edit retention setting" confirm="Save" onCancel={() => setDialog(null)} onConfirm={save}>
          <Field label="Expire events after" description="Older log events are deleted automatically. You pay for the logs you keep.">
            <select value={days} onChange={(e) => setDays(e.target.value)}>
              <option value="">Never expire</option>
              {DAYS.map((d) => (
                <option key={d} value={d}>
                  {d} day{d === 1 ? '' : 's'}
                </option>
              ))}
            </select>
          </Field>
        </Modal>
      )}
      {dialog === 'delete' && (
        <Modal
          title="Delete log group"
          danger
          confirm="Delete"
          onCancel={() => setDialog(null)}
          onConfirm={() => {
            setDialog(null);
            if (!ctx.call('logs', 'delete-log-group', { 'log-group-name': name })) return;
            ctx.navigate(ROOT);
            ctx.flash({ kind: 'success', text: `Log group ${name} was deleted.` });
          }}
        >
          <p>
            Every log event in <strong>{name}</strong> is deleted for good.
          </p>
        </Modal>
      )}
    </>
  );
}

function Groups({ p, ctx, groups }: { p: Page; ctx: Ctx; groups: Group[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState<string | null>(null);
  return (
    <div className="aws-page">
      <Header
        title="Log groups"
        count={groups.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <GroupActions ctx={ctx} g={groups.find((g) => g.logGroupName === selected[0])} />
            <button type="button" className="primary" onClick={() => setName('')}>
              Create log group
            </button>
          </>
        }
      />
      <CallError p={p} k="groups" what="log groups" />
      <Table
        label="log groups"
        items={groups}
        rowKey={(g) => g.logGroupName}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        filter="Filter log groups"
        columns={[
          { header: 'Log group', cell: (g) => <A to={path(g.logGroupName)} ctx={ctx}>{g.logGroupName}</A>, text: (g) => g.logGroupName },
          { header: 'Log class', cell: () => 'Standard' },
          { header: 'Retention', cell: keeps },
          { header: 'Stored bytes', cell: (g) => size(g.storedBytes) },
        ]}
      />
      {name !== null && (
        <Modal
          title="Create log group"
          confirm="Create"
          busy={!name.trim()}
          onCancel={() => setName(null)}
          onConfirm={() => {
            if (ctx.call('logs', 'create-log-group', { 'log-group-name': name.trim() })) ctx.flash({ kind: 'success', text: `Log group ${name.trim()} was created.` });
            setName(null);
          }}
        >
          <Field label="Log group name">
            <input value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </Field>
        </Modal>
      )}
    </div>
  );
}

function Detail({ p, ctx, g }: { p: Page; ctx: Ctx; g: Group }) {
  const streams = res<{ logStreams: Stream[] }>(p, 'streams')?.logStreams ?? [];
  const to = (s: string) => `${path(g.logGroupName)}?stream=${encodeURIComponent(s)}`;
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[ROOT, 'Log groups']]} here={g.logGroupName} />
      <Header
        title={g.logGroupName}
        actions={
          <>
            <Refresh ctx={ctx} />
            <GroupActions ctx={ctx} g={g} />
          </>
        }
      />
      <Container title="Log group details">
        <KV items={[['Log class', 'Standard'], ['Retention', keeps(g)], ['Creation time', date(g.creationTime)], ['Stored bytes', size(g.storedBytes)], ['ARN', <code key="a">{g.logGroupArn}</code>]]} />
      </Container>
      <Container
        title="Log streams"
        count={streams.length}
        actions={
          <button type="button" className="primary" onClick={() => ctx.navigate(to('*'))}>
            Search all log streams
          </button>
        }
      >
        <CallError p={p} k="streams" what="log streams" />
        <Table
          label="log streams"
          items={streams}
          rowKey={(s) => s.logStreamName}
          columns={[
            { header: 'Log stream', cell: (s) => <A to={to(s.logStreamName)} ctx={ctx}>{s.logStreamName}</A>, text: (s) => s.logStreamName },
            { header: 'Last event time', cell: (s) => date(s.lastEventTimestamp) },
          ]}
        />
      </Container>
    </div>
  );
}

const RANGES: [string, string][] = [['', 'All time'], ['30', 'Last 30 minutes'], ['60', 'Last hour'], ['720', 'Last 12 hours'], ['1440', 'Last day'], ['10080', 'Last week']];

function Events({ p, ctx, g }: { p: Page; ctx: Ctx; g: Group }) {
  const all = p.query.stream === '*';
  const [filter, setFilter] = useState(p.query.filter ?? '');
  const events = res<{ events: LogEvent[] }>(p, 'events')?.events ?? [];
  const search = (text: string, range: string) => ctx.navigate(`${path(g.logGroupName)}?stream=${encodeURIComponent(p.query.stream)}${text.trim() ? `&filter=${encodeURIComponent(text.trim())}` : ''}${range ? `&range=${range}` : ''}`);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[ROOT, 'Log groups'], [path(g.logGroupName), g.logGroupName]]} here={all ? 'All log streams' : p.query.stream} />
      <Header title="Log events" count={events.length} description={all ? 'Every stream of the group, oldest first.' : undefined} actions={<Refresh ctx={ctx} />} />
      <form
        className="aws-row"
        onSubmit={(e) => {
          e.preventDefault();
          search(filter, p.query.range ?? '');
        }}
      >
        <Field label="Filter events" description={'Words that must all appear, "a quoted phrase", ?any ?of, -without. Case matters.'}>
          <input type="search" value={filter} spellCheck={false} placeholder="ERROR" onChange={(e) => setFilter(e.target.value)} />
        </Field>
        <Field label="Time range">
          <select value={p.query.range ?? ''} onChange={(e) => search(filter, e.target.value)}>
            {RANGES.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <button type="submit">Search</button>
      </form>
      <CallError p={p} k="events" what="log events" />
      <Table
        label="log events"
        filter={false}
        items={events}
        rowKey={(e) => e.logStreamName + e.eventId}
        empty="No events found"
        columns={[
          { header: 'Timestamp (UTC)', cell: (e) => <code className="aws-nowrap">{new Date(e.timestamp).toISOString()}</code> },
          { header: 'Message', cell: (e) => <span className="aws-log">{e.message}</span> },
        ]}
      />
    </div>
  );
}
