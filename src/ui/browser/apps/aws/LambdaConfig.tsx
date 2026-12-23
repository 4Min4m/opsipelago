import { useState } from 'react';
import { A, Alert, CallError, Container, errOf, Field, KV, Modal, pretty, res, Status, Table, type Ctx, type Page } from './common';
import { Radios } from './forms';
import { allowInvoke, nameOf, runtimeName, sourceOf, statementsOf, topicPath, topicsOf, type Fn, type Rule, type Statement, type Target } from './mon';

/** A function's Configuration tab: general settings, triggers, permissions and environment variables. */

export interface Trigger {
  sid: string;
  kind: string;
  name: string;
  path?: string;
  /** The rule, when it exists and points at this function. */
  rule?: Rule;
  /** Why the trigger can't call the function although it may. */
  problem?: string;
}

const policyOf = (p: Page) => statementsOf(res<{ Policy: string }>(p, 'policy')?.Policy);

/** What may call the function: the rules and topics its resource policy names, as the real page lists them. */
export function triggersOf(p: Page, f: Fn): Trigger[] {
  const subs = res<{ Subscriptions: { TopicArn: string; Endpoint: string }[] }>(p, 'subscriptions')?.Subscriptions ?? [];
  return policyOf(p).flatMap((s): Trigger[] => {
    const arn = sourceOf(s);
    if (!arn) return [];
    const name = nameOf(arn);
    if (arn.startsWith('arn:aws:events:')) {
      const rule = res<Rule>(p, `rule:${name}`);
      const denied = errOf(p, `rule:${name}`);
      const targets = res<{ Targets: Target[] }>(p, `targets:${name}`)?.Targets ?? [];
      const problem = !rule ? (denied && denied.code !== 'ResourceNotFoundException' ? denied.message : 'This rule does not exist.') : !targets.some((t) => t.Arn === f.FunctionArn) ? 'This rule does not have the function as a target.' : undefined;
      return [{ sid: s.Sid, kind: 'EventBridge (CloudWatch Events)', name, path: rule && `/events/rules/${name}`, rule, problem }];
    }
    if (arn.startsWith('arn:aws:sns:')) return [{ sid: s.Sid, kind: 'SNS', name, path: topicPath(arn), problem: subs.some((x) => x.TopicArn === arn && x.Endpoint === f.FunctionArn) ? undefined : 'The function is not subscribed to this topic.' }];
    return [];
  });
}

export function Configuration({ p, ctx, f }: { p: Page; ctx: Ctx; f: Fn }) {
  const [dialog, setDialog] = useState<'general' | 'env' | 'trigger' | 'permission' | null>(null);
  const name = f.FunctionName;
  const close = () => setDialog(null);
  /** Change settings, and wait for the update as the real console does. */
  const update = (params: Record<string, unknown>) => {
    if (!ctx.call('lambda', 'update-function-configuration', { 'function-name': name, ...params })) return;
    ctx.call('lambda', 'get-function-configuration', { 'function-name': name }, { wait: 3, quiet: true });
    close();
    ctx.flash({ kind: 'success', text: `Successfully updated the function ${name}.` });
  };
  const env = Object.entries(f.Environment?.Variables ?? {});
  const role = nameOf(f.Role);
  const attached = res<{ AttachedPolicies: { PolicyName: string }[] }>(p, 'attached')?.AttachedPolicies ?? [];
  const inline = res<{ PolicyNames: string[] }>(p, 'inline')?.PolicyNames ?? [];
  const triggers = triggersOf(p, f);
  const edit = (what: typeof dialog, label: string, text = 'Edit') => (
    <button type="button" aria-label={label} onClick={() => setDialog(what)}>
      {text}
    </button>
  );
  return (
    <>
      <Container title="General configuration" actions={edit('general', 'Edit general configuration')}>
        <KV items={[['Description', f.Description], ['Memory', `${f.MemorySize} MB`], ['Timeout', `${Math.floor(f.Timeout / 60)} min ${f.Timeout % 60} sec`], ['Ephemeral storage', '512 MB']]} />
      </Container>
      <Container title="Triggers" count={triggers.length} actions={edit('trigger', 'Add trigger', 'Add trigger')}>
        {triggers.map((t) => (
          <div key={t.sid} className="aws-keyrow">
            <div>
              <strong>{t.kind}: </strong>
              {t.path ? (
                <A to={t.path} ctx={ctx}>
                  {t.name}
                </A>
              ) : (
                t.name
              )}
              {t.rule && (
                <div className="muted">
                  {t.rule.ScheduleExpression} · <Status value={t.rule.State} label={t.rule.State === 'ENABLED' ? 'Enabled' : 'Disabled'} />
                </div>
              )}
              {t.problem && <div className="aws-warn">{t.problem}</div>}
            </div>
          </div>
        ))}
        {!triggers.length && <p className="muted">There are no triggers: no rule or topic is allowed to invoke this function.</p>}
      </Container>
      <Container title="Execution role">
        <KV items={[['Role name', <A key="r" to={`/iam/roles/${role}`} ctx={ctx}>{role}</A>], ['Policies', [...attached.map((a) => a.PolicyName), ...inline.map((i) => `${i} (inline)`)].join(', ') || 'None']]} />
        <CallError p={p} k="attached" what="the role's policies" />
      </Container>
      <Container title="Resource-based policy statements" count={policyOf(p).length} actions={edit('permission', 'Add permissions', 'Add permissions')}>
        <p className="muted">Resource-based policies grant other services and accounts permission to invoke this function.</p>
        {errOf(p, 'policy')?.code !== 'ResourceNotFoundException' && <CallError p={p} k="policy" what="the policy" />}
        <Statements ctx={ctx} fn={name} list={policyOf(p)} />
      </Container>
      <Container title="Environment variables" count={env.length} actions={edit('env', 'Edit environment variables')}>
        <Table label="environment variables" filter={false} items={env} rowKey={(e) => e[0]} columns={[{ header: 'Key', cell: (e) => <code>{e[0]}</code> }, { header: 'Value', cell: (e) => <code>{e[1]}</code> }]} />
      </Container>
      {dialog === 'general' && <General p={p} f={f} onCancel={close} onSave={update} />}
      {dialog === 'env' && <Env env={env} onCancel={close} onSave={(v) => update({ environment: JSON.stringify({ Variables: v }) })} />}
      {dialog === 'trigger' && <AddTrigger p={p} ctx={ctx} f={f} onClose={close} />}
      {dialog === 'permission' && <AddPermission ctx={ctx} fn={name} onClose={close} />}
    </>
  );
}

function General({ p, f, onCancel, onSave }: { p: Page; f: Fn; onCancel: () => void; onSave: (params: Record<string, unknown>) => void }) {
  const runtimes = p.runtimes as string[];
  const [v, setV] = useState({ description: f.Description, memory: String(f.MemorySize), min: String(Math.floor(f.Timeout / 60)), sec: String(f.Timeout % 60), role: f.Role, handler: f.Handler, runtime: f.Runtime });
  const set = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const roles = res<{ Roles: { RoleName: string; Arn: string }[] }>(p, 'roles')?.Roles ?? [];
  return (
    <Modal title="Edit basic settings" confirm="Save" onCancel={onCancel} onConfirm={() => onSave({ description: v.description, 'memory-size': v.memory, timeout: String(Number(v.min) * 60 + Number(v.sec)), handler: v.handler, runtime: v.runtime, ...(v.role !== f.Role ? { role: v.role } : {}) })}>
      <Field label="Description - optional">
        <input value={v.description} onChange={set('description')} />
      </Field>
      <Field label="Memory (MB)" description="128 MB to 10240 MB. CPU grows with the memory, and so does the price per second.">
        <input inputMode="numeric" value={v.memory} onChange={set('memory')} />
      </Field>
      <div className="aws-row">
        <Field label="Timeout (min)">
          <input inputMode="numeric" value={v.min} onChange={set('min')} />
        </Field>
        <Field label="Timeout (sec)">
          <input inputMode="numeric" value={v.sec} onChange={set('sec')} />
        </Field>
      </div>
      <Field label="Runtime">
        <select value={v.runtime} onChange={set('runtime')}>
          {runtimes.map((r) => (
            <option key={r} value={r}>
              {runtimeName(r)}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Handler">
        <input value={v.handler} spellCheck={false} onChange={set('handler')} />
      </Field>
      <Field label="Existing role">
        <select value={v.role} onChange={set('role')}>
          {!roles.some((r) => r.Arn === f.Role) && <option value={f.Role}>{nameOf(f.Role)}</option>}
          {roles.map((r) => (
            <option key={r.Arn} value={r.Arn}>
              {r.RoleName}
            </option>
          ))}
        </select>
      </Field>
    </Modal>
  );
}

function Env({ env, onCancel, onSave }: { env: [string, string][]; onCancel: () => void; onSave: (v: Record<string, string>) => void }) {
  const [rows, setRows] = useState<[string, string][]>(env.length ? env : [['', '']]);
  const set = (i: number, r: [string, string]) => setRows(rows.map((x, n) => (n === i ? r : x)));
  return (
    <Modal title="Edit environment variables" confirm="Save" onCancel={onCancel} onConfirm={() => onSave(Object.fromEntries(rows.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v])))}>
      <p className="muted">Key-value pairs your code reads from its environment. Don't store secrets here: anyone who may view the function can read them.</p>
      {rows.map(([k, v], i) => (
        <div key={i} className="aws-tag-row">
          <input aria-label={`Key ${i + 1}`} placeholder="Key" spellCheck={false} value={k} onChange={(e) => set(i, [e.target.value, v])} />
          <input aria-label={`Value ${i + 1}`} placeholder="Value" spellCheck={false} value={v} onChange={(e) => set(i, [k, e.target.value])} />
          <button type="button" onClick={() => setRows(rows.filter((_, n) => n !== i))}>
            Remove
          </button>
        </div>
      ))}
      <div>
        <button type="button" onClick={() => setRows([...rows, ['', '']])}>
          Add environment variable
        </button>
      </div>
    </Modal>
  );
}

function AddTrigger({ p, ctx, f, onClose }: { p: Page; ctx: Ctx; f: Fn; onClose: () => void }) {
  const rules = res<{ Rules: Rule[] }>(p, 'rules')?.Rules ?? [];
  const topics = topicsOf(p);
  const [source, setSource] = useState<'events' | 'sns'>('events');
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const [rule, setRule] = useState(rules[0]?.Name ?? '');
  const [fresh, setFresh] = useState({ name: '', schedule: 'rate(1 day)' });
  const [topic, setTopic] = useState(topics[0] ?? '');
  const ready = source === 'sns' ? !!topic : mode === 'new' ? !!fresh.name.trim() && !!fresh.schedule.trim() : !!rule;
  const add = () => {
    let done: string | undefined;
    if (source === 'sns') {
      if (allowInvoke(ctx, f.FunctionArn, 'sns', topic) && ctx.call('sns', 'subscribe', { 'topic-arn': topic, protocol: 'lambda', 'notification-endpoint': f.FunctionArn })) done = nameOf(topic);
    } else {
      const name = mode === 'new' ? fresh.name.trim() : rule;
      const arn = mode === 'new' ? ctx.call<{ RuleArn: string }>('events', 'put-rule', { name, 'schedule-expression': fresh.schedule.trim() })?.RuleArn : rules.find((r) => r.Name === rule)?.Arn;
      if (arn && ctx.call('events', 'put-targets', { rule: name, targets: [JSON.stringify({ Id: f.FunctionName, Arn: f.FunctionArn })] }) && allowInvoke(ctx, f.FunctionArn, 'events', arn)) done = name;
    }
    onClose();
    if (done) ctx.flash({ kind: 'success', text: `The trigger ${done} was successfully added to function ${f.FunctionName}. The function is now receiving events from the trigger.` });
  };
  return (
    <Modal title="Add trigger" confirm="Add" busy={!ready} onCancel={onClose} onConfirm={add}>
      <Field label="Trigger configuration">
        <select value={source} onChange={(e) => setSource(e.target.value as 'events' | 'sns')}>
          <option value="events">EventBridge (CloudWatch Events)</option>
          <option value="sns">SNS</option>
        </select>
      </Field>
      {source === 'events' ? (
        <>
          <Radios legend="Rule" name="trigger-rule" value={mode} onChange={setMode} options={[['new', 'Create a new rule'], ['existing', 'Existing rules', undefined, !rules.length]]} />
          {mode === 'new' ? (
            <>
              <Field label="Rule name">
                <input value={fresh.name} spellCheck={false} onChange={(e) => setFresh({ ...fresh, name: e.target.value })} />
              </Field>
              <Field label="Schedule expression" description="Cron or rate expressions, in UTC. E.g. rate(1 day), cron(0 17 ? * MON-FRI *)">
                <input value={fresh.schedule} spellCheck={false} onChange={(e) => setFresh({ ...fresh, schedule: e.target.value })} />
              </Field>
            </>
          ) : (
            <Field label="Existing rule">
              <select value={rule} onChange={(e) => setRule(e.target.value)}>
                {rules.map((r) => (
                  <option key={r.Name} value={r.Name}>
                    {r.Name} · {r.ScheduleExpression}
                  </option>
                ))}
              </select>
            </Field>
          )}
        </>
      ) : (
        <Field label="SNS topic">
          <select value={topic} onChange={(e) => setTopic(e.target.value)}>
            {topics.map((t) => (
              <option key={t} value={t}>
                {nameOf(t)}
              </option>
            ))}
          </select>
        </Field>
      )}
      <Alert kind="info">Lambda will add the necessary permissions for {source === 'sns' ? 'Amazon SNS' : 'Amazon EventBridge'} to invoke your Lambda function from this trigger.</Alert>
    </Modal>
  );
}

function Statements({ ctx, fn, list }: { ctx: Ctx; fn: string; list: Statement[] }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [view, setView] = useState(false);
  const s = list.find((x) => x.Sid === selected[0]);
  return (
    <>
      <Table
        label="policy statements"
        filter={false}
        items={list}
        rowKey={(x) => x.Sid}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Statement ID', cell: (x) => x.Sid },
          { header: 'Principal', cell: (x) => x.Principal.Service ?? x.Principal.AWS ?? '–' },
          { header: 'Source ARN', cell: (x) => (sourceOf(x) ? <code>{sourceOf(x)}</code> : 'Any') },
          { header: 'Action', cell: (x) => x.Action },
        ]}
      />
      <div className="aws-actions">
        <button type="button" disabled={!s} onClick={() => setView(true)}>
          View policy statement
        </button>
        <button
          type="button"
          disabled={!s}
          onClick={() => {
            if (ctx.call('lambda', 'remove-permission', { 'function-name': fn, 'statement-id': s!.Sid })) ctx.flash({ kind: 'success', text: `Statement ${s!.Sid} was deleted.` });
            setSelected([]);
          }}
        >
          Delete statement
        </button>
      </div>
      {view && s && (
        <Modal title={s.Sid} confirm="Close" onCancel={() => setView(false)} onConfirm={() => setView(false)}>
          <pre className="aws-code">{pretty(s)}</pre>
        </Modal>
      )}
    </>
  );
}

const SERVICES: [string, string][] = [['events.amazonaws.com', 'EventBridge (CloudWatch Events)'], ['sns.amazonaws.com', 'SNS'], ['lambda.alarms.cloudwatch.amazonaws.com', 'CloudWatch Alarms'], ['s3.amazonaws.com', 'S3']];

function AddPermission({ ctx, fn, onClose }: { ctx: Ctx; fn: string; onClose: () => void }) {
  const [v, setV] = useState({ principal: SERVICES[0][0], sid: '', arn: '' });
  const save = () => {
    const r = ctx.call('lambda', 'add-permission', { 'function-name': fn, 'statement-id': v.sid.trim(), action: 'lambda:InvokeFunction', principal: v.principal, ...(v.arn.trim() ? { 'source-arn': v.arn.trim() } : {}) });
    onClose();
    if (r) ctx.flash({ kind: 'success', text: `Statement ${v.sid.trim()} was added to the resource-based policy.` });
  };
  return (
    <Modal title="Add permissions" confirm="Save" busy={!v.sid.trim()} onCancel={onClose} onConfirm={save}>
      <Field label="AWS service">
        <select value={v.principal} onChange={(e) => setV({ ...v, principal: e.target.value })}>
          {SERVICES.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Statement ID" description="Enter a unique statement ID to differentiate this statement within the policy.">
        <input value={v.sid} spellCheck={false} onChange={(e) => setV({ ...v, sid: e.target.value })} />
      </Field>
      <Field label="Source ARN" description="The rule, topic, alarm or bucket that may invoke the function. Empty lets every one of them in.">
        <input value={v.arn} spellCheck={false} placeholder="arn:aws:events:us-east-1:123456789012:rule/my-rule" onChange={(e) => setV({ ...v, arn: e.target.value })} />
      </Field>
      <p className="muted">Action: lambda:InvokeFunction</p>
    </Modal>
  );
}
