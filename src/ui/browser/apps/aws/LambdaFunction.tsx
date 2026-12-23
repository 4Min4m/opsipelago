import { useState } from 'react';
import { A, Alert, Container, date, Field, Header, KV, Menu, Modal, pretty, Tabs, type Ctx, type Page } from './common';
import { Crumbs, Refresh } from './forms';
import { Configuration, triggersOf } from './LambdaConfig';
import { MetricChart, nameOf, RangePicker, runtimeName, type Fn } from './mon';

/** One Lambda function: its triggers, the code editor (Deploy), test events with the log output, metrics and settings. */

interface Run {
  ok: boolean;
  payload: string;
  log: string;
}

const EVENTS: Record<string, [string, unknown]> = {
  hello: ['Hello World', { key1: 'value1', key2: 'value2', key3: 'value3' }],
  scheduled: ['EventBridge - Scheduled Event', { version: '0', id: '53dc4d37-cffa-4f76-80c9-8b7d4a4d2eaa', 'detail-type': 'Scheduled Event', source: 'aws.events', account: '123456789012', time: '2026-10-08T16:53:06Z', region: 'us-east-1', resources: ['arn:aws:events:us-east-1:123456789012:rule/my-scheduled-rule'], detail: {} }],
  sns: ['SNS', { Records: [{ EventSource: 'aws:sns', EventVersion: '1.0', Sns: { Type: 'Notification', Subject: 'example subject', Message: 'example message', Timestamp: '2026-01-01T00:00:00.000Z' } }] }],
};

const decode = (b64: string) => new TextDecoder().decode(Uint8Array.from(atob(b64), (ch) => ch.charCodeAt(0)));

export function FunctionPage({ p, ctx, f }: { p: Page; ctx: Ctx; f: Fn }) {
  const name = f.FunctionName;
  const base = `/lambda/functions/${name}`;
  const [tab, setTab] = useState(p.query.tab ?? 'code');
  const [event, setEvent] = useState(JSON.stringify(EVENTS.hello[1], null, 2));
  const [run, setRun] = useState<Run | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [draft, setDraft] = useState<Record<string, string> | null>(null);
  const files = p.files as Record<string, string>;
  const changed = !!draft && Object.keys(files).some((k) => draft[k] !== undefined && draft[k] !== files[k]);

  const test = () => {
    const r = ctx.call<{ Payload: string; LogResult?: string; FunctionError?: string }>('lambda', 'invoke', { 'function-name': name, 'log-type': 'Tail', payload: event });
    setRun(r ? { ok: !r.FunctionError, payload: r.Payload, log: decode(r.LogResult ?? '') } : null);
    // The result opens on the Test tab, in sight, also when the editor's Test button started it.
    if (r) {
      setTab('test');
      ctx.flash(null);
    }
  };
  const deploy = () => {
    if (!ctx.call('lambda', 'update-function-code', { 'function-name': name }, { files: { ...files, ...draft } })) return;
    ctx.call('lambda', 'get-function-configuration', { 'function-name': name }, { wait: 3, quiet: true });
    setDraft(null);
    ctx.flash({ kind: 'success', text: `Successfully updated the function ${name}.` });
  };
  const triggers = triggersOf(p, f);
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/lambda/functions', 'Functions']]} here={name} />
      <Header
        title={name}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" items={[['Delete function', () => setDeleting(true)]]} />
          </>
        }
      />
      <Container title="Function overview">
        <KV
          items={[
            ['Description', f.Description],
            ['Last modified', date(f.LastModified)],
            ['Function ARN', <code key="a">{f.FunctionArn}</code>],
            [
              'Triggers',
              triggers.length ? (
                <ul key="t" className="aws-lines" aria-label="Triggers">
                  {triggers.map((t) => (
                    <li key={t.sid}>{t.path ? <A to={t.path} ctx={ctx}>{t.kind}: {t.name}</A> : `${t.kind}: ${t.name}`}</li>
                  ))}
                </ul>
              ) : (
                'None'
              ),
            ],
          ]}
        />
      </Container>
      <Tabs tabs={[['code', 'Code'], ['test', 'Test'], ['monitor', 'Monitor'], ['configuration', 'Configuration']]} active={tab} onChange={setTab} />
      {tab === 'code' && (
        <>
          <Editor files={files} draft={draft} changed={changed} onDraft={setDraft} onDeploy={deploy} onTest={test} />
          <Container title="Runtime settings">
            <KV items={[['Runtime', runtimeName(f.Runtime)], ['Handler', <code key="h">{f.Handler}</code>], ['Architecture', 'x86_64']]} />
          </Container>
        </>
      )}
      {tab === 'test' && (
        <>
          {run && <Result run={run} name={name} ctx={ctx} />}
          <Container
            title="Test event"
            actions={
              <button type="button" className="primary" onClick={test}>
                Test
              </button>
            }
          >
            {changed && <Alert kind="warning">You have undeployed changes. The test runs the code that is deployed.</Alert>}
            <Field label="Template - optional">
              <select defaultValue="hello" onChange={(e) => setEvent(JSON.stringify(EVENTS[e.target.value][1], null, 2))}>
                {Object.entries(EVENTS).map(([id, [label]]) => (
                  <option key={id} value={id}>
                    {label}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Event JSON">
              <textarea className="aws-code" value={event} spellCheck={false} onChange={(e) => setEvent(e.target.value)} />
            </Field>
          </Container>
        </>
      )}
      {tab === 'monitor' && (
        <Container
          title="CloudWatch metrics"
          actions={
            <>
              <RangePicker hours={Number(p.hours)} options={[1, 3, 12, 24, 168]} onChange={(h) => ctx.navigate(`${base}?tab=monitor&hours=${h}`)} />
              <button type="button" onClick={() => ctx.navigate(logsPath(name))}>
                View CloudWatch logs
              </button>
            </>
          }
        >
          <div className="aws-grid">
            <MetricChart p={p} name="Invocations" title="Invocations (sum)" />
            <MetricChart p={p} name="Errors" title="Error count (sum)" />
            <MetricChart p={p} name="Duration" title="Duration (average, ms)" statistic="Average" />
          </div>
        </Container>
      )}
      {tab === 'configuration' && <Configuration p={p} ctx={ctx} f={f} />}
      {deleting && (
        <Modal
          title={`Delete ${name}`}
          danger
          confirm="Delete"
          confirmText="confirm"
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            if (!ctx.call('lambda', 'delete-function', { 'function-name': name })) return;
            ctx.navigate('/lambda/functions');
            ctx.flash({ kind: 'success', text: `Successfully deleted the function ${name}.` });
          }}
        >
          <p>Its code and permissions are removed. Its log group and the role {nameOf(f.Role)} stay in the account.</p>
        </Modal>
      )}
    </div>
  );
}

export const logsPath = (fn: string) => `/cloudwatch/log-groups/${encodeURIComponent(`/aws/lambda/${fn}`)}`;

function Editor({ files, draft, changed, onDraft, onDeploy, onTest }: { files: Record<string, string>; draft: Record<string, string> | null; changed: boolean; onDraft: (d: Record<string, string>) => void; onDeploy: () => void; onTest: () => void }) {
  const names = Object.keys(files).sort();
  const [file, setFile] = useState(names[0] ?? '');
  const open = files[file] === undefined ? names[0] ?? '' : file;
  return (
    <Container
      title="Code source"
      actions={
        <>
          <button type="button" onClick={onTest}>
            Test
          </button>
          <button type="button" className="primary" disabled={!changed} onClick={onDeploy}>
            Deploy
          </button>
        </>
      }
    >
      {names.length > 1 && <Tabs tabs={names.map((n) => [n, n])} active={open} onChange={setFile} />}
      <Field label={open || 'No files'}>
        <textarea className="aws-code" rows={18} value={draft?.[open] ?? files[open] ?? ''} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(e) => onDraft({ ...draft, [open]: e.target.value })} />
      </Field>
      <p className="muted" role="status">
        {changed ? 'Undeployed changes. Deploy them before you test.' : 'This is the deployed code.'}
      </p>
    </Container>
  );
}

function Result({ run, name, ctx }: { run: Run; name: string; ctx: Ctx }) {
  const report = run.log.split('\n').find((l) => l.startsWith('REPORT')) ?? '';
  const part = (k: string) => new RegExp(`(?:^|\\t)${k}: ([^\\t]+)`).exec(report)?.[1] ?? '–';
  return (
    <section aria-label="Execution result">
      <Alert kind={run.ok ? 'success' : 'error'} title={`Executing function: ${run.ok ? 'succeeded' : 'failed'}`}>
        <A to={logsPath(name)} ctx={ctx}>
          logs
        </A>
      </Alert>
      <Container title="Details">
        <h3>Response</h3>
        <pre className="aws-code" tabIndex={0} aria-label="Response">{pretty(run.payload)}</pre>
        <KV items={[['Duration', part('Duration')], ['Billed duration', part('Billed Duration')], ['Resources configured', part('Memory Size')], ['Max memory used', part('Max Memory Used')], ['Init duration', part('Init Duration')]]} />
        <h3>Log output</h3>
        <pre className="aws-code" tabIndex={0} aria-label="Log output">{run.log}</pre>
      </Container>
    </section>
  );
}
