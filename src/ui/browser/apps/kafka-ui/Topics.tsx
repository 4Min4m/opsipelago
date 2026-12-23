import { Fragment, useState } from 'react';
import type { ConfigRow, MessageRow, TopicInfo } from '../../../../sim/kafka/ui/pages';
import { Button, Confirm, enc, Link, Metrics, num, Search, size, Table, when, type Ctx, type Of } from './common';
import { GroupTable } from './Groups';

export function Topics({ p, ctx }: { p: Of<'topics'>; ctx: Ctx }) {
  return (
    <>
      <div className="ku-head">
        <h1>Topics</h1>
        {!p.readOnly && (
          <Button kind="primary" onClick={() => ctx.go(`${ctx.root}/all-topics/create-new-topic`)}>
            Add a Topic
          </Button>
        )}
      </div>
      <Search value={p.q} label="Search by Topic Name" onSearch={(q) => ctx.go(`${ctx.root}/all-topics${q ? `?q=${enc(q)}` : ''}`)} />
      <Table label="Topics" head={['Topic Name', 'Partitions', 'Out of sync replicas', 'Replication Factor', 'Number of messages', 'Size']} empty={p.topics.length ? undefined : 'No topics found'}>
        {p.topics.map((t) => (
          <tr key={t.name}>
            <td>
              <Link go={ctx.go} to={`${ctx.root}/all-topics/${enc(t.name)}`}>
                {t.name}
              </Link>
            </td>
            <td>{t.partitionCount}</td>
            <td className={t.replicas > t.inSyncReplicas ? 'ku-bad' : ''}>{t.replicas - t.inSyncReplicas}</td>
            <td>{t.replicationFactor}</td>
            <td>{num(t.messages)}</td>
            <td>{size(t.sizeBytes)}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

const HOUR = 3_600_000;
const RETENTION: [string, number][] = [
  ['12 hours', 12 * HOUR],
  ['1 day', 24 * HOUR],
  ['2 days', 48 * HOUR],
  ['7 days', 168 * HOUR],
  ['4 weeks', 672 * HOUR],
];

function Retention({ value, set }: { value: string; set: (v: string) => void }) {
  return (
    <div>
      <label>
        Time to retain data (in ms)
        <input inputMode="numeric" value={value} placeholder="604800000 (default)" onChange={(e) => set(e.target.value)} />
      </label>
      <div className="ku-row ku-chips">
        {RETENTION.map(([label, ms]) => (
          <Button key={label} kind="small" aria-pressed={value === String(ms)} onClick={() => set(String(ms))}>
            {label}
          </Button>
        ))}
      </div>
    </div>
  );
}

function Cleanup({ value, set }: { value: string; set: (v: string) => void }) {
  return (
    <label>
      Cleanup policy
      <select value={value} onChange={(e) => set(e.target.value)}>
        <option value="delete">Delete</option>
        <option value="compact">Compact</option>
        <option value="compact,delete">Compact,Delete</option>
      </select>
    </label>
  );
}

export function NewTopic({ p, ctx }: { p: Of<'topic-new'>; ctx: Ctx }) {
  const [name, setName] = useState('');
  const [partitions, setPartitions] = useState('');
  const [rf, setRf] = useState('');
  const [isr, setIsr] = useState('');
  const [policy, setPolicy] = useState('delete');
  const [retention, setRetention] = useState('');
  return (
    <form
      className="ku-card ku-form"
      onSubmit={(e) => {
        e.preventDefault();
        ctx.save(
          'POST',
          '/topics',
          {
            name: name.trim(),
            partitions: Number(partitions),
            replicationFactor: Number(rf || 1),
            configs: { ...(policy === 'delete' ? {} : { 'cleanup.policy': policy }), 'min.insync.replicas': isr, 'retention.ms': retention },
          },
          `Topic ${name.trim()} successfully created`,
          `${ctx.root}/all-topics/${enc(name.trim())}`,
        );
      }}
    >
      <h1>Create topic</h1>
      <label>
        Topic Name
        <input value={name} required spellCheck={false} autoCapitalize="off" onChange={(e) => setName(e.target.value)} />
      </label>
      <label>
        Number of Partitions
        <input type="number" min={1} max={100} required value={partitions} onChange={(e) => setPartitions(e.target.value)} />
      </label>
      <Cleanup value={policy} set={setPolicy} />
      <label>
        Min In Sync Replicas
        <input type="number" min={1} value={isr} placeholder="1 (default)" onChange={(e) => setIsr(e.target.value)} />
      </label>
      <label>
        Replication Factor
        <input type="number" min={1} value={rf} placeholder={`up to ${p.brokerCount} brokers`} onChange={(e) => setRf(e.target.value)} />
      </label>
      <Retention value={retention} set={setRetention} />
      <div className="ku-row">
        <Button type="submit" kind="primary">
          Create topic
        </Button>
        <Button onClick={() => ctx.go(`${ctx.root}/all-topics`)}>Cancel</Button>
      </div>
    </form>
  );
}

const TABS: [tab: string, label: string][] = [
  ['', 'Overview'],
  ['messages', 'Messages'],
  ['consumer-groups', 'Consumers'],
  ['settings', 'Settings'],
];

export function Topic({ p, ctx, url }: { p: Of<'topic'>; ctx: Ctx; url: string }) {
  const t = p.topic;
  const here = `${ctx.root}/all-topics/${enc(t.name)}`;
  const [producing, setProducing] = useState(false);
  const [asking, setAsking] = useState<'clear' | 'remove' | null>(null);
  const current = p.tab === 'overview' ? '' : p.tab;
  return (
    <>
      <div className="ku-head">
        <h1>{t.name}</h1>
        {!p.readOnly && (
          <div className="ku-row">
            <Button kind="primary" aria-expanded={producing} onClick={() => setProducing(!producing)}>
              Produce Message
            </Button>
            <Button onClick={() => ctx.go(`${here}/edit`)}>Edit settings</Button>
            <Button kind="danger" onClick={() => setAsking('clear')}>
              Clear messages
            </Button>
            <Button kind="danger" onClick={() => setAsking('remove')}>
              Remove Topic
            </Button>
          </div>
        )}
      </div>
      {asking && (
        <Confirm
          title={asking === 'clear' ? 'Clear messages' : 'Remove Topic'}
          onNo={() => setAsking(null)}
          onYes={() => {
            setAsking(null);
            if (asking === 'clear') ctx.save('DELETE', `/topics/${enc(t.name)}/messages`, undefined, `${t.name} messages have been successfully cleared!`);
            else ctx.save('DELETE', `/topics/${enc(t.name)}`, undefined, `Topic ${t.name} successfully deleted!`, `${ctx.root}/all-topics`);
          }}
        >
          {asking === 'clear' ? `Are you sure you want to clear all messages of ${t.name}? Consumers that have not read them yet never will.` : `Are you sure you want to remove ${t.name} with its ${num(t.messages)} messages?`}
        </Confirm>
      )}
      {producing && <Produce t={t} ctx={ctx} close={() => setProducing(false)} />}
      {p.tab === 'edit' ? (
        <Edit t={t} configs={p.configs} ctx={ctx} here={here} />
      ) : (
        <>
          <nav className="ku-tabs" aria-label="Topic">
            {TABS.map(([tab, label]) => (
              <button key={label} type="button" className={tab === current ? 'active' : ''} aria-current={tab === current ? 'page' : undefined} onClick={() => ctx.go(`${here}${tab ? `/${tab}` : ''}`)}>
                {label}
              </button>
            ))}
          </nav>
          {p.tab === 'overview' && <Overview t={t} />}
          {p.tab === 'messages' && <Messages key={url} p={p} ctx={ctx} here={here} />}
          {p.tab === 'consumer-groups' && <GroupTable groups={p.groups} ctx={ctx} />}
          {p.tab === 'settings' && (
            <Table label="Settings" head={['Key', 'Value', 'Default Value']}>
              {p.configs.map((c) => (
                <tr key={c.name} className={c.value !== c.defaultValue ? 'ku-strong' : ''}>
                  <td>{c.name}</td>
                  <td>{c.value}</td>
                  <td>{c.defaultValue}</td>
                </tr>
              ))}
            </Table>
          )}
        </>
      )}
    </>
  );
}

function Overview({ t }: { t: TopicInfo }) {
  return (
    <>
      <Metrics
        label="Topic"
        items={[
          ['Partitions', t.partitionCount],
          ['Replication Factor', t.replicationFactor],
          ['URP', t.underReplicatedPartitions, t.underReplicatedPartitions ? 'bad' : 'good'],
          ['In Sync Replicas', `${t.inSyncReplicas} of ${t.replicas}`, t.inSyncReplicas < t.replicas ? 'bad' : undefined],
          ['Clean Up Policy', t.cleanUpPolicy],
          ['Message Count', num(t.messages)],
        ]}
      />
      <Table label="Partitions" head={['Partition ID', 'Replicas', 'First Offset', 'Next Offset', 'Message Count']}>
        {t.partitions.map((x) => (
          <tr key={x.partition}>
            <td>{x.partition}</td>
            <td>
              {x.replicas.map((r) => {
                const what = r.leader ? 'leader' : r.inSync ? 'in sync' : 'out of sync';
                return (
                  <span key={r.broker} className={`ku-replica ${r.leader ? 'leader' : r.inSync ? '' : 'out'}`} title={`Broker ${r.broker}: ${what}`}>
                    {r.broker}
                    {r.leader ? ' leader' : r.inSync ? '' : ' out of sync'}
                  </span>
                );
              })}
              {x.leader === null && <span className="ku-bad"> no leader</span>}
            </td>
            <td>{x.offsetMin}</td>
            <td>{x.offsetMax}</td>
            <td>{num(x.offsetMax - x.offsetMin)}</td>
          </tr>
        ))}
      </Table>
      <p className="ku-muted ku-legend">Replicas are broker ids.</p>
    </>
  );
}

function Produce({ t, ctx, close }: { t: TopicInfo; ctx: Ctx; close: () => void }) {
  const [partition, setPartition] = useState('');
  const [key, setKey] = useState('');
  const [value, setValue] = useState('');
  return (
    <form
      className="ku-card ku-form"
      aria-label="Produce Message"
      onSubmit={(e) => {
        e.preventDefault();
        if (!ctx.save('POST', `/topics/${enc(t.name)}/messages`, { partition: partition === '' ? null : Number(partition), key: key || null, content: value }, 'Message successfully sent')) close();
      }}
    >
      <h2>Produce Message</h2>
      <label>
        Partition
        <select value={partition} onChange={(e) => setPartition(e.target.value)}>
          <option value="">Chosen from the key</option>
          {t.partitions.map((x) => (
            <option key={x.partition} value={x.partition}>
              Partition #{x.partition}
            </option>
          ))}
        </select>
      </label>
      <label>
        Key
        <input value={key} spellCheck={false} autoCapitalize="off" onChange={(e) => setKey(e.target.value)} />
      </label>
      <label>
        Value
        <textarea rows={3} value={value} required spellCheck={false} autoCapitalize="off" onChange={(e) => setValue(e.target.value)} />
      </label>
      <div className="ku-row">
        <Button type="submit" kind="primary">
          Produce
        </Button>
        <Button onClick={close}>Close</Button>
      </div>
    </form>
  );
}

function Messages({ p, ctx, here }: { p: Extract<Of<'topic'>, { tab: 'messages' }>; ctx: Ctx; here: string }) {
  const [q, setQ] = useState(p.query);
  const [open, setOpen] = useState('');
  const show = (next: typeof q) => {
    const u = new URLSearchParams({ mode: next.mode });
    if (next.partitions.length) u.set('partitions', next.partitions.join(','));
    if (next.mode === 'FROM_OFFSET') u.set('offset', String(next.offset));
    if (next.q.trim()) u.set('stringFilter', next.q.trim());
    if (next.limit !== 50) u.set('limit', String(next.limit));
    ctx.go(`${here}/messages?${u.toString()}`);
  };
  const id = (m: MessageRow) => `${m.partition}/${m.offset}`;
  return (
    <>
      <form
        className="ku-filters"
        role="search"
        aria-label="Messages"
        onSubmit={(e) => {
          e.preventDefault();
          show({ ...q, limit: 50 });
        }}
      >
        <label>
          Seek
          <select value={q.mode} onChange={(e) => setQ({ ...q, mode: e.target.value as typeof q.mode })}>
            <option value="LATEST">Newest first</option>
            <option value="EARLIEST">Oldest first</option>
            <option value="FROM_OFFSET">From offset</option>
          </select>
        </label>
        {q.mode === 'FROM_OFFSET' && (
          <label>
            Offset
            <input type="number" min={0} value={q.offset} onChange={(e) => setQ({ ...q, offset: Number(e.target.value) })} />
          </label>
        )}
        <label>
          Partitions
          <select value={q.partitions[0] ?? ''} onChange={(e) => setQ({ ...q, partitions: e.target.value === '' ? [] : [Number(e.target.value)] })}>
            <option value="">All partitions</option>
            {p.topic.partitions.map((x) => (
              <option key={x.partition} value={x.partition}>
                Partition #{x.partition}
              </option>
            ))}
          </select>
        </label>
        <label>
          Search
          <input value={q.q} placeholder="Text in key or value" spellCheck={false} autoCapitalize="off" onChange={(e) => setQ({ ...q, q: e.target.value })} />
        </label>
        <Button type="submit" kind="primary">
          Submit
        </Button>
      </form>
      <Table label="Messages" head={['Offset', 'Partition', 'Timestamp', 'Key', 'Value']} empty={p.messages.length ? undefined : 'No messages found'}>
        {p.messages.map((m) => (
          <Fragment key={id(m)}>
            <tr>
              <td>
                <button type="button" className="ku-link" aria-expanded={open === id(m)} aria-label={`Message ${m.offset} of partition ${m.partition}`} onClick={() => setOpen(open === id(m) ? '' : id(m))}>
                  {open === id(m) ? '−' : '+'} {m.offset}
                </button>
              </td>
              <td>{m.partition}</td>
              <td className="ku-nowrap">{when(m.timestamp)}</td>
              <td className="ku-mono">{m.key ?? <span className="ku-muted">null</span>}</td>
              <td className="ku-mono ku-value">{m.content}</td>
            </tr>
            {open === id(m) && (
              <tr>
                <td colSpan={5}>
                  <pre className="ku-content">{m.content}</pre>
                  <p className="ku-muted">
                    Value: {isJson(m.content) ? 'JSON' : 'String (not valid JSON)'}, {m.content.length} Bytes. Key: {m.key === null ? 'none' : `${m.key.length} Bytes`}.
                  </p>
                </td>
              </tr>
            )}
          </Fragment>
        ))}
      </Table>
      {p.more && <Button onClick={() => show({ ...p.query, limit: p.query.limit + 100 })}>Load more</Button>}
    </>
  );
}

function isJson(text: string): boolean {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

function Edit({ t, configs, ctx, here }: { t: TopicInfo; configs: ConfigRow[]; ctx: Ctx; here: string }) {
  const at = (k: string) => configs.find((c) => c.name === k)!.value;
  const [policy, setPolicy] = useState(at('cleanup.policy'));
  const [isr, setIsr] = useState(at('min.insync.replicas'));
  const [retention, setRetention] = useState(at('retention.ms'));
  const [partitions, setPartitions] = useState(String(t.partitionCount));
  const [asking, setAsking] = useState(false);
  return (
    <>
      <form
        className="ku-card ku-form"
        aria-label="Edit settings"
        onSubmit={(e) => {
          e.preventDefault();
          const all = { 'cleanup.policy': policy, 'min.insync.replicas': isr, 'retention.ms': retention };
          ctx.save('PATCH', `/topics/${enc(t.name)}`, { configs: Object.fromEntries(Object.entries(all).filter(([k, v]) => v !== at(k))) }, 'Topic successfully updated', here);
        }}
      >
        <h2>Edit settings</h2>
        <Cleanup value={policy} set={setPolicy} />
        <label>
          Min In Sync Replicas
          <input type="number" min={1} value={isr} onChange={(e) => setIsr(e.target.value)} />
        </label>
        <Retention value={retention} set={setRetention} />
        <div className="ku-row">
          <Button type="submit" kind="primary">
            Update topic
          </Button>
          <Button onClick={() => ctx.go(here)}>Cancel</Button>
        </div>
      </form>
      <form
        className="ku-card ku-form ku-danger-zone"
        aria-label="Danger Zone"
        onSubmit={(e) => {
          e.preventDefault();
          setAsking(true);
        }}
      >
        <h2>Danger Zone</h2>
        <p>Partitions can be added, never removed. Records with the same key may go to another partition afterwards.</p>
        <label>
          Number of partitions
          <input type="number" min={1} max={100} required value={partitions} onChange={(e) => setPartitions(e.target.value)} />
        </label>
        <div className="ku-row">
          <Button type="submit" kind="danger" disabled={partitions === String(t.partitionCount)}>
            Submit
          </Button>
        </div>
        {asking && (
          <Confirm
            title="Change the number of partitions"
            onNo={() => setAsking(false)}
            onYes={() => {
              setAsking(false);
              ctx.save('PATCH', `/topics/${enc(t.name)}/partitions`, { totalPartitionsCount: Number(partitions) }, 'Number of partitions successfully increased', here);
            }}
          >
            Are you sure you want to change the number of partitions of {t.name} from {t.partitionCount} to {partitions}? This can’t be undone.
          </Confirm>
        )}
      </form>
    </>
  );
}
