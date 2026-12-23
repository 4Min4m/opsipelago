import { useState } from 'react';
import { A, CallError, Container, date, Field, Header, Menu, Modal, res, Table, type Ctx, type Page } from './common';
import { Crumbs, FormActions, Radios, Refresh } from './forms';
import { FunctionPage } from './LambdaFunction';
import { functionsOf, runtimeName, type Fn } from './mon';

/** Lambda: the functions list and "Create function"; one function's page is LambdaFunction.tsx. */

const HELLO = `import json

def lambda_handler(event, context):
    # TODO implement
    return {
        'statusCode': 200,
        'body': json.dumps('Hello from Lambda!')
    }
`;
const TRUST = { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }] };
const BASIC = 'arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole';

export function Lambda({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.view === 'create') return <Create p={p} ctx={ctx} />;
  if (!p.id) return <Functions p={p} ctx={ctx} />;
  const f = res<{ Configuration: Fn }>(p, 'function')?.Configuration;
  if (f) return <FunctionPage p={p} ctx={ctx} f={f} />;
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/lambda/functions', 'Functions']]} here={p.id} />
      <CallError p={p} k="function" what="the function" />
    </div>
  );
}

function Functions({ p, ctx }: { p: Page; ctx: Ctx }) {
  const list = functionsOf(p);
  const [selected, setSelected] = useState<string[]>([]);
  const [deleting, setDeleting] = useState(false);
  const name = selected[0];
  return (
    <div className="aws-page">
      <Header
        title="Functions"
        count={list.length}
        actions={
          <>
            <Refresh ctx={ctx} />
            <Menu label="Actions" disabled={!name} items={[['View details', () => ctx.navigate(`/lambda/functions/${name}`)], ['Delete', () => setDeleting(true)]]} />
            <button type="button" className="primary" onClick={() => ctx.navigate('/lambda/create')}>
              Create function
            </button>
          </>
        }
      />
      <CallError p={p} k="functions" what="functions" />
      <Table
        label="functions"
        items={list}
        rowKey={(f) => f.FunctionName}
        selection="single"
        selected={selected}
        onSelect={setSelected}
        filter="Search by function name"
        columns={[
          { header: 'Function name', cell: (f) => <A to={`/lambda/functions/${f.FunctionName}`} ctx={ctx}>{f.FunctionName}</A>, text: (f) => f.FunctionName },
          { header: 'Description', cell: (f) => f.Description || '–' },
          { header: 'Package type', cell: () => 'Zip' },
          { header: 'Runtime', cell: (f) => runtimeName(f.Runtime) },
          { header: 'Last modified', cell: (f) => date(f.LastModified) },
        ]}
      />
      {deleting && (
        <Modal
          title={`Delete ${name}`}
          danger
          confirm="Delete"
          confirmText="confirm"
          onCancel={() => setDeleting(false)}
          onConfirm={() => {
            setDeleting(false);
            if (ctx.call('lambda', 'delete-function', { 'function-name': name })) ctx.flash({ kind: 'success', text: `Successfully deleted the function ${name}.` });
            setSelected([]);
          }}
        >
          <p>
            Deleting <strong>{name}</strong> removes its code and its permissions. Its log group and its execution role stay in the account.
          </p>
        </Modal>
      )}
    </div>
  );
}

function Create({ p, ctx }: { p: Page; ctx: Ctx }) {
  const runtimes = p.runtimes as string[];
  const [name, setName] = useState('');
  const [runtime, setRuntime] = useState(runtimes.includes('python3.12') ? 'python3.12' : runtimes[0]);
  const [mode, setMode] = useState<'new' | 'existing'>('new');
  const roles = (res<{ Roles: { RoleName: string; Arn: string; AssumeRolePolicyDocument: unknown }[] }>(p, 'roles')?.Roles ?? []).filter((r) => JSON.stringify(r.AssumeRolePolicyDocument).includes('lambda.amazonaws.com'));
  const [role, setRole] = useState(roles[0]?.Arn ?? '');
  // A new role's name ends in eight characters nobody else uses.
  const newRole = `${name.trim() || 'myFunction'}-role-${p.now.toString(36).slice(-8)}`;
  const submit = () => {
    const fn = name.trim();
    let arn = role;
    if (mode === 'new') {
      const made = ctx.call<{ Role: { Arn: string } }>('iam', 'create-role', { 'role-name': newRole, 'assume-role-policy-document': JSON.stringify(TRUST) });
      if (!made || !ctx.call('iam', 'attach-role-policy', { 'role-name': newRole, 'policy-arn': BASIC })) return;
      arn = made.Role.Arn;
    }
    if (!ctx.call('lambda', 'create-function', { 'function-name': fn, runtime, role: arn, handler: 'lambda_function.lambda_handler' }, { files: { 'lambda_function.py': HELLO } })) return;
    ctx.call('lambda', 'get-function-configuration', { 'function-name': fn }, { wait: 5, quiet: true });
    ctx.navigate(`/lambda/functions/${fn}`);
    ctx.flash({ kind: 'success', text: `Successfully created the function ${fn}. You can now change its code and configuration. To invoke your function with a test event, choose "Test".` });
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[['/lambda/functions', 'Functions']]} here="Create function" />
      <Header title="Create function" description="Author from scratch: start with a simple Hello World example." />
      <Container title="Basic information">
        <Field label="Function name" description="Use only letters, numbers, hyphens, or underscores with no spaces.">
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="myFunctionName" spellCheck={false} />
        </Field>
        <Field label="Runtime" description="opsipelago: only the Python runtimes are simulated.">
          <select value={runtime} onChange={(e) => setRuntime(e.target.value)}>
            {runtimes.map((r) => (
              <option key={r} value={r}>
                {runtimeName(r)}
              </option>
            ))}
          </select>
        </Field>
      </Container>
      <Container title="Permissions">
        <p className="muted">By default, Lambda creates an execution role with permission to upload logs to Amazon CloudWatch Logs. You can add more permissions later.</p>
        <Radios
          legend="Execution role"
          name="role"
          value={mode}
          onChange={setMode}
          options={[
            ['new', 'Create a new role with basic Lambda permissions', `Lambda will create a role named ${newRole}.`],
            ['existing', 'Use an existing role', roles.length ? undefined : 'No role in this account trusts lambda.amazonaws.com.', !roles.length],
          ]}
        />
        {mode === 'existing' && (
          <Field label="Existing role">
            <select value={role} onChange={(e) => setRole(e.target.value)}>
              {roles.map((r) => (
                <option key={r.Arn} value={r.Arn}>
                  {r.RoleName}
                </option>
              ))}
            </select>
          </Field>
        )}
        <CallError p={p} k="roles" what="roles" />
      </Container>
      <FormActions ctx={ctx} back="/lambda/functions" label="Create function" disabled={!name.trim()} onSubmit={submit} />
    </div>
  );
}
