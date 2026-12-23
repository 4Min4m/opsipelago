import { useState } from 'react';
import { nextRuns } from '../../../../sim/aws/schedule';
import { A, CallError, Container, Field, Header, KV, Menu, Modal, pretty, res, Status, Table, type Ctx, type Page } from './common';
import { Crumbs, FormActions, Radios, Refresh } from './forms';
import { allowInvoke, fnPath, functionsOf, isFn, MetricChart, nameOf, topicPath, topicsOf, type Rule, type Target } from './mon';

/** Amazon EventBridge: scheduled rules on the default event bus, their targets, next runs and invocation metrics. */

const RuleState = ({ value }: { value: string }) => <Status value={value} label={value === 'ENABLED' ? 'Enabled' : 'Disabled'} />;

export function EventBridge({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.view === 'create') return <RuleForm p={p} ctx={ctx} />;
  if (!p.id) return <Rules p={p} ctx={ctx} />;
  const rule = res<Rule>(p, 'rule');
  if (!rule) {
    return (
      <div className="aws-page">
        <Crumbs ctx={ctx} trail={[['/events/rules', 'Rules']]} here={p.id} />
        <CallError p={p} k="rule" what="the rule" />
      </div>
    );
  }
  const targets = res<{ Targets: Target[] }>(p, 'targets')?.Targets ?? [];
  return p.id.endsWith('/edit') ? <RuleForm p={p} ctx={ctx} rule={rule} target={targets[0]} /> : <Detail p={p} ctx={ctx} rule={rule} targets={targets} />;
}

/** Enable, disable, delete: offered in the list and on a rule's page. */
function RuleActions({ ctx, rule }: { ctx: Ctx; rule?: Rule }) {
  const [dialog, setDialog] = useState<'disable' | 'delete' | null>(null);
  const name = rule?.Name ?? '';
  const on = rule?.State === 'ENABLED';
  const toggle = () => {
    setDialog(null);
    if (ctx.call('events', on ? 'disable-rule' : 'enable-rule', { name })) ctx.flash({ kind: 'success', text: `Rule ${name} was ${on ? 'disabled' : 'enabled'} successfully` });
  };
  const remove = () => {
    setDialog(null);
    // The API refuses to delete a rule that still has targets; the console removes them first.
    const ids = (ctx.call<{ Targets: Target[] }>('events', 'list-targets-by-rule', { rule: name })?.Targets ?? []).map((t) => t.Id);
    if (ids.length && !ctx.call('events', 'remove-targets', { rule: name, ids })) return;
    if (!ctx.call('events', 'delete-rule', { name })) return;
    ctx.navigate('/events/rules');
    ctx.flash({ kind: 'success', text: `Rule ${name} was deleted successfully` });
  };
  return (
    <>
      <Menu
        label="Actions"
        disabled={!rule}
        items={[
          ['Edit', () => ctx.navigate(`/events/rules/${name}/edit`)],
          ['Enable', toggle, on],
          ['Disable', () => setDialog('disable'), !on],
          ['Delete', () => setDialog('delete')],
        ]}
      />
      {dialog === 'disable' && (
        <Modal title="Disable rule" confirm="Disable" onCancel={() => setDialog(null)} onConfirm={toggle}>
          <p>
            <strong>{name}</strong> won't run its targets until it is enabled again.
          </p>
        </Modal>
      )}
      {dialog === 'delete' && (
        <Modal title="Delete rule" danger confirm="Delete" confirmText={name} onCancel={() => setDialog(null)} onConfirm={remove}>
          <p>The rule and its targets are removed. The functions and topics it called stay.</p>
        </Modal>
      )}
    </>
  );
}

function Rules({ p, ctx }: { p: Page; ctx: Ctx }) {
  const rules = res<{ Rules: Rule[] }>(p, 'rules')?.Rules ?? [];
  const [selected, setSelected] = useState<string[]>([]);
  return (
    <div className="aws-page">
      <Header
        title="Rules"
        count={rules.length}
        description="Event bus: default. A scheduled rule runs its targets at the times it names."
        actions={
          <>
            <Refresh ctx={ctx} />
            <RuleActions ctx={ctx} rule={rules.find((r) => r.Name === selected[0])} />
            <button type="button" className="primary" onClick={() => ctx.navigate('/events/create')}>
              Create rule
            </button>
          </>
        }
      />
      <CallError p={p} k="rules" what="rules" />
      <Table
        label="rules"
        items={rules}
        rowKey={(r) => r.Name}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Name', cell: (r) => <A to={`/events/rules/${r.Name}`} ctx={ctx}>{r.Name}</A>, text: (r) => r.Name },
          { header: 'Status', cell: (r) => <RuleState value={r.State} />, text: (r) => r.State },
          { header: 'Type', cell: () => 'Scheduled Standard' },
          { header: 'Schedule', cell: (r) => <code>{r.ScheduleExpression}</code>, text: (r) => r.ScheduleExpression },
          { header: 'Description', cell: (r) => r.Description || '–' },
        ]}
      />
    </div>
  );
}

const Dates = ({ at, label }: { at: number[]; label: string }) => (
  <ol className="aws-lines" aria-label={label}>
    {at.map((t) => (
      <li key={t}>{new Date(t).toUTCString().replace('GMT', 'UTC')}</li>
    ))}
  </ol>
);

function Detail({ p, ctx, rule, targets }: { p: Page; ctx: Ctx; rule: Rule; targets: Target[] }) {
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/events/rules', 'Rules']]} here={rule.Name} />
      <Header
        title={rule.Name}
        actions={
          <>
            <Refresh ctx={ctx} />
            <RuleActions ctx={ctx} rule={rule} />
          </>
        }
      />
      <Container title="Rule details">
        <KV items={[['Rule name', rule.Name], ['Status', <RuleState key="s" value={rule.State} />], ['Description', rule.Description], ['Type', 'Scheduled Standard'], ['Event bus name', 'default'], ['Rule ARN', <code key="a">{rule.Arn}</code>]]} />
      </Container>
      <Container title="Event schedule">
        <KV items={[['Schedule', <code key="e">{rule.ScheduleExpression}</code>], ['Time zone', 'UTC']]} />
        <h3>Next 10 trigger dates</h3>
        {rule.State === 'ENABLED' ? <Dates at={p.next as number[]} label="Next trigger dates" /> : <p className="muted">None: the rule is disabled.</p>}
      </Container>
      <Container title="Targets" count={targets.length}>
        <CallError p={p} k="targets" what="targets" />
        <Table
          label="targets"
          filter={false}
          items={targets}
          rowKey={(t) => t.Id}
          columns={[
            { header: 'Name', cell: (t) => <A to={isFn(t.Arn) ? fnPath(t.Arn) : topicPath(t.Arn)} ctx={ctx}>{nameOf(t.Arn)}</A> },
            { header: 'Type', cell: (t) => (isFn(t.Arn) ? 'Lambda function' : 'SNS topic') },
            { header: 'ARN', cell: (t) => <code>{t.Arn}</code> },
            { header: 'Input', cell: (t) => (t.Input ? <pre className="mono">{pretty(t.Input)}</pre> : 'Matched event') },
          ]}
        />
      </Container>
      <Container title="Monitoring">
        <p className="muted">The last 24 hours. A run that the target refused is a failed invocation: it leaves no trace in the target's own logs.</p>
        <div className="aws-grid">
          <MetricChart p={p} name="TriggeredRules" title="TriggeredRules (sum)" />
          <MetricChart p={p} name="Invocations" title="Invocations (sum)" />
          <MetricChart p={p} name="FailedInvocations" title="FailedInvocations (sum)" />
        </div>
      </Container>
    </div>
  );
}

const CRON = ['Minutes', 'Hours', 'Day of month', 'Month', 'Day of the week', 'Year'];

/** Create a rule, or edit one: details, schedule, one target. */
function RuleForm({ p, ctx, rule, target }: { p: Page; ctx: Ctx; rule?: Rule; target?: Target }) {
  const old = rule?.ScheduleExpression ?? '';
  const oldRate = /^rate\((\d+) (\w+?)s?\)$/.exec(old);
  const [name, setName] = useState(rule?.Name ?? '');
  const [description, setDescription] = useState(rule?.Description ?? '');
  const [enabled, setEnabled] = useState(rule ? rule.State === 'ENABLED' : true);
  const [kind, setKind] = useState<'cron' | 'rate'>(oldRate ? 'rate' : 'cron');
  const [cron, setCron] = useState(() => {
    const f = /^cron\((.*)\)$/.exec(old)?.[1].trim().split(/\s+/) ?? [];
    return CRON.map((_, i) => f[i] ?? '');
  });
  const [rate, setRate] = useState({ n: oldRate?.[1] ?? '5', unit: oldRate?.[2] ?? 'minute' });
  const fns = functionsOf(p);
  const topics = topicsOf(p);
  const [type, setType] = useState<'lambda' | 'sns'>(target && !isFn(target.Arn) ? 'sns' : 'lambda');
  const [arn, setArn] = useState(target?.Arn ?? fns[0]?.FunctionArn ?? '');
  const [inputMode, setInputMode] = useState<'event' | 'json'>(target?.Input ? 'json' : 'event');
  const [input, setInput] = useState(target?.Input ?? '{}');
  const schedule = kind === 'cron' ? `cron(${cron.map((x) => x.trim()).join(' ')})` : `rate(${rate.n.trim()} ${rate.unit}${rate.n.trim() === '1' ? '' : 's'})`;
  const typed = kind === 'rate' || cron.every((x) => x.trim());
  const next = typed ? nextRuns(schedule, p.now) : [];
  const back = rule ? `/events/rules/${rule.Name}` : '/events/rules';
  const options = type === 'lambda' ? fns.map((f) => f.FunctionArn) : topics;

  const save = () => {
    const n = name.trim();
    const made = ctx.call<{ RuleArn: string }>('events', 'put-rule', { name: n, 'schedule-expression': schedule, state: enabled ? 'ENABLED' : 'DISABLED', description: description.trim() });
    if (!made) return;
    const r = ctx.call<{ FailedEntryCount: number }>('events', 'put-targets', { rule: n, targets: [JSON.stringify({ Id: target?.Id ?? `Id${p.now}`, Arn: arn, ...(inputMode === 'json' ? { Input: input } : {}) })] });
    if (!r || (type === 'lambda' && !allowInvoke(ctx, arn, 'events', made.RuleArn))) return;
    ctx.navigate(`/events/rules/${n}`);
    ctx.flash({ kind: 'success', text: `Rule ${n} was ${rule ? 'updated' : 'created'} successfully` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/events/rules', 'Rules'], ...(rule ? [[back, rule.Name] as [string, string]] : [])]} here={rule ? 'Edit' : 'Create rule'} />
      <Header title={rule ? `Edit ${rule.Name}` : 'Create rule'} />
      <Container title="Define rule detail">
        <Field label="Name" description="Maximum of 64 characters consisting of numbers, letters, and .,-,_.">
          <input value={name} disabled={!!rule} spellCheck={false} onChange={(e) => setName(e.target.value)} />
        </Field>
        <Field label="Description - optional">
          <input value={description} onChange={(e) => setDescription(e.target.value)} />
        </Field>
        <label className="aws-check">
          <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enable the rule on the selected event bus (default)
        </label>
        <p className="muted">Rule type: Schedule. opsipelago: rules with an event pattern, and EventBridge Scheduler, are not simulated.</p>
      </Container>
      <Container title="Schedule pattern">
        <Radios
          legend="Schedule pattern"
          name="pattern"
          value={kind}
          onChange={setKind}
          options={[
            ['cron', 'A fine-grained schedule that runs at a specific time', 'such as 8:00 a.m. on the first Monday of every month'],
            ['rate', 'A schedule that runs at a regular rate', 'such as every 10 minutes'],
          ]}
        />
        {kind === 'cron' ? (
          <>
            <div className="aws-row" role="group" aria-label="Cron expression">
              {CRON.map((label, i) => (
                <Field key={label} label={label}>
                  <input value={cron[i]} spellCheck={false} onChange={(e) => setCron(cron.map((x, n) => (n === i ? e.target.value : x)))} />
                </Field>
              ))}
            </div>
            <p className="muted">All times are UTC. One of "Day of month" and "Day of the week" must be a question mark.</p>
          </>
        ) : (
          <div className="aws-row">
            <Field label="Rate value">
              <input inputMode="numeric" value={rate.n} onChange={(e) => setRate({ ...rate, n: e.target.value })} />
            </Field>
            <Field label="Rate unit">
              <select value={rate.unit} onChange={(e) => setRate({ ...rate, unit: e.target.value })}>
                {['minute', 'hour', 'day'].map((u) => (
                  <option key={u} value={u}>
                    {u}s
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <p>
          <code>{schedule}</code>
        </p>
        {next.length > 0 && (
          <>
            <h3>Next 10 trigger dates</h3>
            <Dates at={next} label="Next trigger dates" />
          </>
        )}
        {typed && !next.length && <p className="aws-warn">This expression is not valid, or it doesn't run in the next 60 days.</p>}
      </Container>
      <Container title="Target 1">
        <Field label="Target type">
          <select
            value={type}
            onChange={(e) => {
              const t = e.target.value as 'lambda' | 'sns';
              setType(t);
              setArn((t === 'lambda' ? fns[0]?.FunctionArn : topics[0]) ?? '');
            }}
          >
            <option value="lambda">Lambda function</option>
            <option value="sns">SNS topic</option>
          </select>
        </Field>
        <CallError p={p} k={type === 'lambda' ? 'functions' : 'topics'} what={type === 'lambda' ? 'functions' : 'topics'} />
        <Field label={type === 'lambda' ? 'Function' : 'Topic'}>
          <select value={arn} onChange={(e) => setArn(e.target.value)}>
            {!options.includes(arn) && <option value={arn}>{arn ? `${nameOf(arn)} (not found)` : 'None in this Region'}</option>}
            {options.map((a) => (
              <option key={a} value={a}>
                {nameOf(a)}
              </option>
            ))}
          </select>
        </Field>
        <Radios legend="Configure target input" name="input" value={inputMode} onChange={setInputMode} options={[['event', 'Matched event'], ['json', 'Constant (JSON text)']]} />
        {inputMode === 'json' && (
          <Field label="Specify the constant in JSON">
            <textarea className="aws-code" rows={4} value={input} spellCheck={false} onChange={(e) => setInput(e.target.value)} />
          </Field>
        )}
        {type === 'lambda' && <p className="muted">EventBridge adds the permission to invoke the function to its resource-based policy.</p>}
      </Container>
      <FormActions ctx={ctx} back={back} label={rule ? 'Update rule' : 'Create rule'} disabled={!name.trim() || !typed || !arn} onSubmit={save} />
    </div>
  );
}
