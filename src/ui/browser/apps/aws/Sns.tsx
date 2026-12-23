import { useState } from 'react';
import { A, CallError, Container, Field, Header, KV, Menu, Modal, pretty, res, Status, Table, Tabs, type Ctx, type Page } from './common';
import { Crumbs, FormActions, Refresh } from './forms';
import { allowInvoke, functionsOf, nameOf, topicPath, topicsOf } from './mon';

/** Simple Notification Service: topics, their subscriptions (email ones wait for a confirmation), publishing a message. */

interface Sub {
  SubscriptionArn: string;
  Protocol: string;
  Endpoint: string;
  TopicArn: string;
}
interface Attributes {
  TopicArn: string;
  DisplayName: string;
  Owner: string;
  Policy: string;
  SubscriptionsConfirmed: string;
  SubscriptionsPending: string;
}

const PROTOCOLS: Record<string, string> = { email: 'Email', 'email-json': 'Email-JSON', lambda: 'AWS Lambda' };
const pending = (s: Sub) => s.SubscriptionArn === 'PendingConfirmation';
const subsOf = (p: Page) => res<{ Subscriptions: Sub[] }>(p, 'subscriptions')?.Subscriptions ?? [];

export function Sns({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.view === 'create-topic') return <CreateTopic ctx={ctx} />;
  if (p.view === 'create-subscription') return <CreateSubscription p={p} ctx={ctx} />;
  if (p.view === 'subscriptions') {
    return (
      <div className="aws-page">
        <Header title="Subscriptions" count={subsOf(p).length} actions={<Refresh ctx={ctx} />} />
        <Subscriptions p={p} ctx={ctx} />
      </div>
    );
  }
  if (!p.id) return <Topics p={p} ctx={ctx} />;
  const t = res<{ Attributes: Attributes }>(p, 'topic')?.Attributes;
  if (!t) {
    return (
      <div className="aws-page">
        <Crumbs ctx={ctx} trail={[['/sns/topics', 'Topics']]} here={p.id} />
        <CallError p={p} k="topic" what="the topic" />
      </div>
    );
  }
  return p.view === 'publish' ? <Publish ctx={ctx} t={t} /> : <Topic p={p} ctx={ctx} t={t} />;
}

function Topics({ p, ctx }: { p: Page; ctx: Ctx }) {
  const topics = topicsOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const arn = selected[0];
  return (
    <div className="aws-page">
      <Header
        title="Topics"
        count={topics.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <button type="button" disabled={!arn} onClick={() => setDeleting(true)}>
              Delete
            </button>
            <button type="button" disabled={!arn} onClick={() => ctx.navigate(`/sns/publish/${nameOf(arn)}`)}>
              Publish message
            </button>
            <button type="button" className="primary" onClick={() => ctx.navigate('/sns/create-topic')}>
              Create topic
            </button>
          </>
        }
      />
      <CallError p={p} k="topics" what="topics" />
      <Table
        label="topics"
        items={topics}
        rowKey={(t) => t}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (t) => <A to={topicPath(t)} ctx={ctx}>{nameOf(t)}</A>, text: nameOf },
          { header: 'Type', cell: () => 'Standard' },
          { header: 'ARN', cell: (t) => <code>{t}</code> },
        ]}
      />
      {deleting && <DeleteTopic ctx={ctx} arn={arn} onClose={() => { setDeleting(false); setSelected([]); }} />}
    </div>
  );
}

function DeleteTopic({ ctx, arn, onClose }: { ctx: Ctx; arn: string; onClose: () => void }) {
  return (
    <Modal
      title="Delete topic"
      danger
      confirm="Delete"
      confirmText="delete me"
      onCancel={onClose}
      onConfirm={() => {
        onClose();
        if (!ctx.call('sns', 'delete-topic', { 'topic-arn': arn })) return;
        ctx.navigate('/sns/topics');
        ctx.flash({ kind: 'success', text: `Topic ${nameOf(arn)} deleted successfully.` });
      }}
    >
      <p>
        <strong>{nameOf(arn)}</strong> and its subscriptions are removed. Alarms, rules and functions that publish to it are not told: they fail from now on.
      </p>
    </Modal>
  );
}

function CreateTopic({ ctx }: { ctx: Ctx }) {
  const [name, setName] = useState('');
  const [display, setDisplay] = useState('');
  const create = () => {
    const n = name.trim();
    if (!ctx.call('sns', 'create-topic', { name: n, ...(display.trim() ? { attributes: JSON.stringify({ DisplayName: display.trim() }) } : {}) })) return;
    ctx.navigate(`/sns/topics/${n}`);
    ctx.flash({ kind: 'success', text: `Topic ${n} created successfully. You can create subscriptions and send messages to them from this topic.` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/sns/topics', 'Topics']]} here="Create topic" />
      <Header title="Create topic" />
      <Container title="Details">
        <p className="muted">Type: Standard. opsipelago: FIFO topics are not simulated.</p>
        <Field label="Name" description="Maximum 256 characters. Can include alphanumeric characters, hyphens (-) and underscores (_).">
          <input value={name} spellCheck={false} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Display name - optional" description="Shown as the sender's name in emails.">
          <input value={display} onChange={(e) => setDisplay(e.target.value)} />
        </Field>
      </Container>
      <FormActions ctx={ctx} back="/sns/topics" label="Create topic" disabled={!name.trim()} onSubmit={create} />
    </div>
  );
}

function Topic({ p, ctx, t }: { p: Page; ctx: Ctx; t: Attributes }) {
  const [tab, setTab] = useState('subscriptions');
  const [deleting, setDeleting] = useState(false);
  const [display, setDisplay] = useState<string | null>(null);
  const name = nameOf(t.TopicArn);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/sns/topics', 'Topics']]} here={name} />
      <Header
        title={name}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" items={[['Edit display name', () => setDisplay(t.DisplayName)], ['Delete', () => setDeleting(true)]]} />
            <button type="button" className="primary" onClick={() => ctx.navigate(`/sns/publish/${name}`)}>
              Publish message
            </button>
          </>
        }
      />
      <Container title="Details">
        <KV items={[['Name', name], ['Display name', t.DisplayName], ['ARN', <code key="a">{t.TopicArn}</code>], ['Topic owner', t.Owner], ['Type', 'Standard'], ['Subscriptions', `${t.SubscriptionsConfirmed} confirmed, ${t.SubscriptionsPending} pending`]]} />
      </Container>
      <Tabs tabs={[['subscriptions', 'Subscriptions'], ['policy', 'Access policy']]} active={tab} onChange={setTab} />
      {tab === 'subscriptions' && <Subscriptions p={p} ctx={ctx} topic={t.TopicArn} />}
      {tab === 'policy' && (
        <Container title="Access policy">
          <p className="muted">Who may publish to this topic or subscribe to it. The default: the account that owns it.</p>
          <pre className="aws-code" tabIndex={0}>{pretty(t.Policy)}</pre>
        </Container>
      )}
      {deleting && <DeleteTopic ctx={ctx} arn={t.TopicArn} onClose={() => setDeleting(false)} />}
      {display !== null && (
        <Modal
          title="Edit display name"
          confirm="Save changes"
          onCancel={() => setDisplay(null)}
          onConfirm={() => {
            if (ctx.call('sns', 'set-topic-attributes', { 'topic-arn': t.TopicArn, 'attribute-name': 'DisplayName', 'attribute-value': display.trim() })) ctx.flash({ kind: 'success', text: `Topic ${name} saved successfully.` });
            setDisplay(null);
          }}
        >
          <Field label="Display name">
            <input value={display} onChange={(e) => setDisplay(e.target.value)} />
          </Field>
        </Modal>
      )}
    </div>
  );
}

/** The subscriptions table: all of them, or one topic's. */
function Subscriptions({ p, ctx, topic }: { p: Page; ctx: Ctx; topic?: string }) {
  const list = subsOf(p);
  const key = (s: Sub) => `${s.TopicArn} ${s.Protocol} ${s.Endpoint}`;
  const [selected, setSelected] = useState<string[]>([]);
  const [link, setLink] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const s = list.find((x) => key(x) === selected[0]);
  const subscribe = (x: Sub) => ctx.call('sns', 'subscribe', { 'topic-arn': x.TopicArn, protocol: x.Protocol, 'notification-endpoint': x.Endpoint });
  const confirm = () => {
    let u: URL | undefined;
    try {
      u = new URL(link!.trim());
    } catch {
      /* not a URL */
    }
    setLink(null);
    const topicArn = u?.searchParams.get('TopicArn');
    const token = u?.searchParams.get('Token');
    if (!topicArn || !token) return ctx.flash({ kind: 'error', text: 'Enter the whole subscription confirmation URL from the email: it holds the topic and a token.' });
    const r = ctx.call<{ SubscriptionArn: string }>('sns', 'confirm-subscription', { 'topic-arn': topicArn, token });
    if (r) ctx.flash({ kind: 'success', text: `Subscription ${r.SubscriptionArn} confirmed successfully.` });
  };
  return (
    <Container
      title={topic ? 'Subscriptions' : 'All subscriptions'}
      count={list.length}
      actions={
        <>
          <button type="button" disabled={!s || pending(s)} onClick={() => setDeleting(true)}>
            Delete
          </button>
          <button
            type="button"
            disabled={!s || !pending(s)}
            onClick={() => {
              if (subscribe(s!)) ctx.flash({ kind: 'success', text: `Confirmation request sent to ${s!.Endpoint}.` });
            }}
          >
            Request confirmation
          </button>
          <button type="button" onClick={() => setLink('')}>
            Confirm subscription
          </button>
          <button type="button" className="primary" onClick={() => ctx.navigate(`/sns/create-subscription${topic ? `?topic=${nameOf(topic)}` : ''}`)}>
            Create subscription
          </button>
        </>
      }
    >
      <CallError p={p} k="subscriptions" what="subscriptions" />
      <Table
        label="subscriptions"
        items={list}
        rowKey={key}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'ID', cell: (x) => (pending(x) ? 'Pending confirmation' : nameOf(x.SubscriptionArn)) },
          { header: 'Endpoint', cell: (x) => x.Endpoint, text: (x) => x.Endpoint },
          { header: 'Status', cell: (x) => <Status value={pending(x) ? 'Pending confirmation' : 'Confirmed'} /> },
          { header: 'Protocol', cell: (x) => PROTOCOLS[x.Protocol] ?? x.Protocol },
          ...(topic ? [] : [{ header: 'Topic', cell: (x: Sub) => <A to={topicPath(x.TopicArn)} ctx={ctx}>{nameOf(x.TopicArn)}</A>, text: (x: Sub) => nameOf(x.TopicArn) }]),
        ]}
      />
      {link !== null && (
        <Modal title="Confirm subscription" confirm="Confirm subscription" busy={!link.trim()} onCancel={() => setLink(null)} onConfirm={confirm}>
          <p className="muted">Paste the link from the confirmation email. Opening the link in a browser does the same.</p>
          <Field label="Enter the subscription confirmation url">
            <input value={link} spellCheck={false} onChange={(e) => setLink(e.target.value)} />
          </Field>
        </Modal>
      )}
      {deleting && s && (
        <Modal
          title="Delete subscription"
          danger
          confirm="Delete"
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            if (ctx.call('sns', 'unsubscribe', { 'subscription-arn': s.SubscriptionArn })) ctx.flash({ kind: 'success', text: 'Subscription deleted successfully.' });
            setSelected([]);
          }}
        >
          <p>
            <strong>{s.Endpoint}</strong> no longer gets messages from {nameOf(s.TopicArn)}.
          </p>
        </Modal>
      )}
    </Container>
  );
}

function CreateSubscription({ p, ctx }: { p: Page; ctx: Ctx }) {
  const topics = topicsOf(p);
  const fns = functionsOf(p);
  const [topic, setTopic] = useState(topics.find((t) => nameOf(t) === p.query.topic) ?? topics[0] ?? '');
  const [protocol, setProtocol] = useState('email');
  const [endpoint, setEndpoint] = useState('');
  const create = () => {
    if (!ctx.call('sns', 'subscribe', { 'topic-arn': topic, protocol, 'notification-endpoint': endpoint.trim() })) return;
    if (protocol === 'lambda' && !allowInvoke(ctx, endpoint, 'sns', topic)) return;
    ctx.navigate(topicPath(topic));
    ctx.flash({ kind: 'success', text: protocol === 'lambda' ? `Subscription to ${nameOf(topic)} created successfully.` : `Subscription to ${nameOf(topic)} created successfully. ${endpoint.trim()} must confirm it before it gets messages.` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/sns/subscriptions', 'Subscriptions']]} here="Create subscription" />
      <Header title="Create subscription" />
      <Container title="Details">
        <Field label="Topic">
          <select value={topic} onChange={(e) => setTopic(e.target.value)}>
            {topics.map((t) => (
              <option key={t} value={t}>
                {nameOf(t)}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Protocol" description="opsipelago: HTTPS, SMS and SQS subscriptions are not simulated.">
          <select
            value={protocol}
            onChange={(e) => {
              setProtocol(e.target.value);
              setEndpoint(e.target.value === 'lambda' ? (fns[0]?.FunctionArn ?? '') : '');
            }}
          >
            {Object.entries(PROTOCOLS).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        {protocol === 'lambda' ? (
          <Field label="Endpoint" description="The function that gets the messages.">
            <select value={endpoint} onChange={(e) => setEndpoint(e.target.value)}>
              {fns.map((f) => (
                <option key={f.FunctionArn} value={f.FunctionArn}>
                  {f.FunctionName}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <Field label="Endpoint" description="An email address that can receive notifications from Amazon SNS.">
            <input type="email" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
          </Field>
        )}
      </Container>
      <FormActions ctx={ctx} back="/sns/subscriptions" label="Create subscription" disabled={!topic || !endpoint.trim()} onSubmit={create} />
    </div>
  );
}

function Publish({ ctx, t }: { ctx: Ctx; t: Attributes }) {
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const name = nameOf(t.TopicArn);
  const publish = () => {
    const r = ctx.call<{ MessageId: string }>('sns', 'publish', { 'topic-arn': t.TopicArn, message, ...(subject.trim() ? { subject: subject.trim() } : {}) });
    if (!r) return;
    ctx.navigate(`/sns/topics/${name}`);
    ctx.flash({ kind: 'success', text: `Message published to topic ${name} successfully. Message ID: ${r.MessageId}` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/sns/topics', 'Topics'], [`/sns/topics/${name}`, name]]} here="Publish message" />
      <Header title="Publish message to topic" />
      <Container title="Message details">
        <KV items={[['Topic ARN', <code key="a">{t.TopicArn}</code>], ['Will reach', `${t.SubscriptionsConfirmed} confirmed subscription${t.SubscriptionsConfirmed === '1' ? '' : 's'}`]]} />
        <Field label="Subject - optional" description="Maximum 100 printable ASCII characters">
          <input value={subject} onChange={(e) => setSubject(e.target.value)} />
        </Field>
        <Field label="Message body to send to the endpoint">
          <textarea rows={6} value={message} onChange={(e) => setMessage(e.target.value)} />
        </Field>
      </Container>
      <FormActions ctx={ctx} back={`/sns/topics/${name}`} label="Publish message" disabled={!message} onSubmit={publish} />
    </div>
  );
}
