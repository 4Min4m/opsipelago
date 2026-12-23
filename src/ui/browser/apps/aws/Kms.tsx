import { useState } from 'react';
import { A, Alert, CallError, Container, date, errOf, Field, Header, KV, Menu, Modal, pretty, res, Status, Table, Tabs, type Ctx, type Page } from './common';
import { Checks, Crumbs, Refresh, tagList, TagsEditor, TagsTable } from './forms';

/** Key Management Service: customer managed keys (create, policy, aliases, rotation, deletion) and the AWS managed ones. */

interface Key {
  KeyId: string;
  Arn: string;
  Description: string;
  KeyState: string;
  KeyManager: 'AWS' | 'CUSTOMER';
  CreationDate: string;
  DeletionDate?: string;
}
interface Alias {
  AliasName: string;
  AliasArn: string;
  TargetKeyId: string;
}

const BASE = '/kms/keys';
const STATES: Record<string, string> = { Enabled: 'Enabled', Disabled: 'Disabled', PendingDeletion: 'Pending deletion' };
const KeyState = ({ value }: { value: string }) => <Status value={value} label={STATES[value]} />;
const short = (alias: string) => alias.replace(/^alias\//, '');
const aliasesOf = (p: Page, id: string) => (res<{ Aliases: Alias[] }>(p, 'aliases')?.Aliases ?? []).filter((a) => a.TargetKeyId === id);

export function Kms({ p, ctx }: { p: Page; ctx: Ctx }) {
  if (p.view === 'create') return <Create p={p} ctx={ctx} />;
  if (!p.id) return <Keys p={p} ctx={ctx} aws={p.view === 'aws-keys'} />;
  const key = res<{ KeyMetadata: Key }>(p, 'key')?.KeyMetadata;
  if (key) return <Detail p={p} ctx={ctx} k={key} />;
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Customer managed keys']]} here={p.id} />
      <CallError p={p} k="key" what="the key" />
    </div>
  );
}

/** Enable, disable, schedule or cancel deletion: the actions both the list and a key's page offer. */
function KeyActions({ ctx, k, name }: { ctx: Ctx; k?: Key; name: string }) {
  const [dialog, setDialog] = useState<'disable' | 'delete' | null>(null);
  const [days, setDays] = useState('30');
  const [sure, setSure] = useState(false);
  const run = (op: string, done: string, params: Record<string, unknown> = {}) => {
    setDialog(null);
    if (ctx.call('kms', op, { 'key-id': k!.KeyId, ...params })) ctx.flash({ kind: 'success', text: done });
  };
  const state = k?.KeyState;
  return (
    <>
      <Menu
        label="Key actions"
        disabled={!k}
        items={[
          ['Enable', () => run('enable-key', `The key ${name} is enabled.`), state !== 'Disabled'],
          ['Disable', () => setDialog('disable'), state !== 'Enabled'],
          ['Schedule key deletion', () => { setSure(false); setDialog('delete'); }, state === 'PendingDeletion'],
          ['Cancel key deletion', () => run('cancel-key-deletion', `The deletion of ${name} is cancelled. The key is disabled: enable it to use it again.`), state !== 'PendingDeletion'],
        ]}
      />
      {dialog === 'disable' && (
        <Modal title="Disable key" danger confirm="Disable key" onCancel={() => setDialog(null)} onConfirm={() => run('disable-key', `The key ${name} is disabled.`)}>
          <p>
            While <strong>{name}</strong> is disabled, nothing encrypted with it can be read, and nothing new can be encrypted with it.
          </p>
        </Modal>
      )}
      {dialog === 'delete' && (
        <Modal title="Schedule key deletion" danger confirm="Schedule deletion" busy={!sure} onCancel={() => setDialog(null)} onConfirm={() => run('schedule-key-deletion', `The key ${name} is scheduled for deletion.`, { 'pending-window-in-days': days })}>
          <Alert kind="warning">Deleting a KMS key makes all data encrypted under it unrecoverable. If you are not sure, disable the key instead.</Alert>
          <Field label="Waiting period (in days)" description="Enter a value between 7 and 30. Until it ends, you can cancel the deletion.">
            <input value={days} inputMode="numeric" onChange={(e) => setDays(e.target.value)} />
          </Field>
          <label>
            <input type="checkbox" checked={sure} onChange={(e) => setSure(e.target.checked)} /> Confirm that you want to schedule this key for deletion after a {days}-day waiting period.
          </label>
        </Modal>
      )}
    </>
  );
}

function Keys({ p, ctx, aws }: { p: Page; ctx: Ctx; aws: boolean }) {
  const [selected, setSelected] = useState<string[]>([]);
  // A key whose policy hides it from this user is still listed, without its details.
  const rows = (res<{ Keys: { KeyId: string }[] }>(p, 'keys')?.Keys ?? [])
    .map(({ KeyId }) => ({ id: KeyId, names: aliasesOf(p, KeyId).map((a) => short(a.AliasName)), key: res<{ KeyMetadata: Key }>(p, `key:${KeyId}`)?.KeyMetadata }))
    .filter((r) => (r.key ? r.key.KeyManager === 'AWS' : r.names.some((n) => n.startsWith('aws/'))) === aws);
  const picked = rows.find((r) => r.id === selected[0]);
  const title = aws ? 'AWS managed keys' : 'Customer managed keys';
  return (
    <div className="aws-page">
      <Header
        title={title}
        count={rows.length}
        description={aws ? 'AWS services create these keys in your account the first time they need them. You can see them, but not change them.' : undefined}
        actions={
          <>
            <Refresh ctx={ctx} />
            {!aws && (
              <>
                <KeyActions ctx={ctx} k={picked?.key} name={picked?.names[0] ?? picked?.id ?? ''} />
                <button type="button" className="primary" onClick={() => ctx.navigate('/kms/create')}>
                  Create key
                </button>
              </>
            )}
          </>
        }
      />
      <CallError p={p} k="keys" what="keys" />
      <CallError p={p} k="aliases" what="aliases" />
      <Table
        label={title}
        items={rows}
        rowKey={(r) => r.id}
        selection={aws ? undefined : 'single'}
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Aliases', cell: (r) => (r.names.length ? <A to={`${BASE}/${r.id}`} ctx={ctx}>{r.names.join(', ')}</A> : '–'), text: (r) => r.names.join(' ') },
          { header: 'Key ID', cell: (r) => <A to={`${BASE}/${r.id}`} ctx={ctx}>{r.id}</A>, text: (r) => r.id },
          { header: 'Status', cell: (r) => (r.key ? <KeyState value={r.key.KeyState} /> : <span title={errOf(p, `key:${r.id}`)?.message}>Access denied</span>) },
          { header: 'Key type', cell: () => 'Symmetric' },
          { header: 'Key spec', cell: () => 'SYMMETRIC_DEFAULT' },
          { header: 'Key usage', cell: () => 'Encrypt and decrypt' },
        ]}
      />
    </div>
  );
}

// ------------------------------------------------------------------ a key

function Detail({ p, ctx, k }: { p: Page; ctx: Ctx; k: Key }) {
  const aws = k.KeyManager === 'AWS';
  const [tab, setTab] = useState(p.query.tab ?? 'policy');
  const names = aliasesOf(p, k.KeyId);
  const title = names.length ? short(names[0].AliasName) : k.KeyId;
  const tags = (res<{ Tags: { TagKey: string; TagValue: string }[] }>(p, 'tags')?.Tags ?? []).map((t) => ({ Key: t.TagKey, Value: t.TagValue }));
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[aws ? ['/kms/aws-keys', 'AWS managed keys'] : [BASE, 'Customer managed keys']]} here={k.KeyId} />
      <Header
        title={title}
        actions={
          <>
            <Refresh ctx={ctx} />
            {!aws && <KeyActions ctx={ctx} k={k} name={title} />}
          </>
        }
      />
      {k.DeletionDate && (
        <Alert kind="warning" title="This key is pending deletion">
          It will be deleted on {date(k.DeletionDate)}, and everything encrypted with it becomes unreadable. Key actions › Cancel key deletion keeps it.
        </Alert>
      )}
      <Container title="General configuration">
        <KV
          items={[
            ['Alias', names.map((a) => short(a.AliasName)).join(', ')],
            ['Status', <KeyState key="s" value={k.KeyState} />],
            ['Creation date', date(k.CreationDate)],
            ['ARN', <code key="a">{k.Arn}</code>],
            ['Description', k.Description],
            ['Regionality', 'Single Region'],
          ]}
        />
      </Container>
      <Tabs tabs={[['policy', 'Key policy'], ['config', 'Cryptographic configuration'], ['tags', 'Tags'], ['rotation', 'Key rotation'], ['aliases', 'Aliases']]} active={tab} onChange={setTab} />
      {tab === 'policy' && <Policy p={p} ctx={ctx} k={k} fixed={aws} />}
      {tab === 'config' && (
        <Container title="Cryptographic configuration">
          <KV items={[['Key type', 'Symmetric'], ['Origin', 'AWS KMS'], ['Key spec', 'SYMMETRIC_DEFAULT'], ['Key usage', 'Encrypt and decrypt']]} />
        </Container>
      )}
      {tab === 'tags' && (
        <Container title="Tags" count={tags.length}>
          <CallError p={p} k="tags" what="tags" />
          <TagsTable tags={tags} />
        </Container>
      )}
      {tab === 'rotation' && <Rotation p={p} ctx={ctx} k={k} fixed={aws} />}
      {tab === 'aliases' && <Aliases p={p} ctx={ctx} k={k} names={names} fixed={aws} />}
    </div>
  );
}

function Policy({ p, ctx, k, fixed }: { p: Page; ctx: Ctx; k: Key; fixed: boolean }) {
  const text = res<{ Policy: string }>(p, 'policy')?.Policy ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Container
      title="Key policy"
      actions={
        !fixed && draft === null && text ? (
          <button type="button" onClick={() => setDraft(text)}>
            Edit
          </button>
        ) : undefined
      }
    >
      <CallError p={p} k="policy" what="the key policy" />
      {draft === null ? (
        text && <pre className="aws-code">{text}</pre>
      ) : (
        <>
          <textarea aria-label="Key policy" className="aws-code" rows={18} value={draft} spellCheck={false} onChange={(e) => setDraft(e.target.value)} />
          <div className="aws-actions end">
            <button type="button" className="link" onClick={() => setDraft(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="primary"
              onClick={() => {
                if (!ctx.call('kms', 'put-key-policy', { 'key-id': k.KeyId, 'policy-name': 'default', policy: draft })) return;
                setDraft(null);
                ctx.flash({ kind: 'success', text: 'Your key policy was updated.' });
              }}
            >
              Save changes
            </button>
          </div>
        </>
      )}
    </Container>
  );
}

function Rotation({ p, ctx, k, fixed }: { p: Page; ctx: Ctx; k: Key; fixed: boolean }) {
  const on = res<{ KeyRotationEnabled: boolean }>(p, 'rotation')?.KeyRotationEnabled;
  return (
    <Container
      title="Automatic key rotation"
      actions={
        !fixed && on !== undefined ? (
          <button
            type="button"
            disabled={k.KeyState === 'PendingDeletion'}
            onClick={() => {
              if (ctx.call('kms', on ? 'disable-key-rotation' : 'enable-key-rotation', { 'key-id': k.KeyId })) ctx.flash({ kind: 'success', text: `Automatic key rotation is ${on ? 'disabled' : 'enabled'}.` });
            }}
          >
            {on ? 'Disable' : 'Enable'}
          </button>
        ) : undefined
      }
    >
      <CallError p={p} k="rotation" what="the rotation status" />
      {on !== undefined && <KV items={[['Status', on ? 'Enabled' : 'Disabled'], ['Rotation period', on ? '365 days' : '–']]} />}
      <p className="muted">Rotation replaces the key material and keeps the old one for decrypting: the key's ID and aliases stay the same, and nothing has to be encrypted again.</p>
    </Container>
  );
}

function Aliases({ p, ctx, k, names, fixed }: { p: Page; ctx: Ctx; k: Key; names: Alias[]; fixed: boolean }) {
  const [selected, setSelected] = useState<string[]>([]);
  const [name, setName] = useState<string | null>(null);
  const [del, setDel] = useState(false);
  return (
    <Container
      title="Aliases"
      count={names.length}
      actions={
        fixed ? undefined : (
          <>
            <button type="button" disabled={!selected.length} onClick={() => setDel(true)}>
              Delete
            </button>
            <button type="button" onClick={() => setName('')}>
              Create alias
            </button>
          </>
        )
      }
    >
      <CallError p={p} k="aliases" what="aliases" />
      <Table
        label="aliases"
        filter={false}
        items={names}
        rowKey={(a) => short(a.AliasName)}
        selection={fixed ? undefined : 'single'}
        selected={selected}
        onSelect={setSelected}
        columns={[
          { header: 'Alias name', cell: (a) => short(a.AliasName) },
          { header: 'Alias ARN', cell: (a) => <code>{a.AliasArn}</code> },
        ]}
      />
      {name !== null && (
        <Modal
          title="Create alias"
          confirm="Create alias"
          busy={!name.trim()}
          onCancel={() => setName(null)}
          onConfirm={() => {
            setName(null);
            if (ctx.call('kms', 'create-alias', { 'alias-name': `alias/${name.trim()}`, 'target-key-id': k.KeyId })) ctx.flash({ kind: 'success', text: `The alias ${name.trim()} was created.` });
          }}
        >
          <Field label="Alias name">
            <input value={name} autoCapitalize="off" spellCheck={false} onChange={(e) => setName(e.target.value)} />
          </Field>
        </Modal>
      )}
      {del && selected[0] && (
        <Modal
          title="Delete alias?"
          danger
          confirm="Delete"
          onCancel={() => setDel(false)}
          onConfirm={() => {
            setDel(false);
            setSelected([]);
            if (ctx.call('kms', 'delete-alias', { 'alias-name': `alias/${selected[0]}` })) ctx.flash({ kind: 'success', text: `The alias ${selected[0]} was deleted.` });
          }}
        >
          <p>
            Delete the alias <strong>{selected[0]}</strong>? The key stays; whatever names it by this alias stops finding it.
          </p>
        </Modal>
      )}
    </Container>
  );
}

// ------------------------------------------------------------------ create a key

const ADMIN = ['Create*', 'Describe*', 'Enable*', 'List*', 'Put*', 'Update*', 'Revoke*', 'Disable*', 'Get*', 'Delete*', 'TagResource', 'UntagResource', 'ScheduleKeyDeletion', 'CancelKeyDeletion', 'RotateKeyOnDemand'].map((a) => `kms:${a}`);
const USE = ['Encrypt', 'Decrypt', 'ReEncrypt*', 'GenerateDataKey*', 'DescribeKey'].map((a) => `kms:${a}`);

/** The key policy the console writes from the administrators and users chosen in its steps. */
function policyFor(account: string, admins: string[], users: string[]): string {
  const who = (arns: string[]) => ({ AWS: arns.length === 1 ? arns[0] : arns });
  return pretty({
    Version: '2012-10-17',
    Id: 'key-consolepolicy-3',
    Statement: [
      { Sid: 'Enable IAM User Permissions', Effect: 'Allow', Principal: { AWS: `arn:aws:iam::${account}:root` }, Action: 'kms:*', Resource: '*' },
      ...(admins.length ? [{ Sid: 'Allow access for Key Administrators', Effect: 'Allow', Principal: who(admins), Action: ADMIN, Resource: '*' }] : []),
      ...(users.length
        ? [
            { Sid: 'Allow use of the key', Effect: 'Allow', Principal: who(users), Action: USE, Resource: '*' },
            { Sid: 'Allow attachment of persistent resources', Effect: 'Allow', Principal: who(users), Action: ['kms:CreateGrant', 'kms:ListGrants', 'kms:RevokeGrant'], Resource: '*', Condition: { Bool: { 'kms:GrantIsForAWSResource': 'true' } } },
          ]
        : []),
    ],
  });
}

const STEPS = ['Configure key', 'Add labels', 'Define key administrative permissions', 'Define key usage permissions', 'Review'];

function Create({ p, ctx }: { p: Page; ctx: Ctx }) {
  const [step, setStep] = useState(0);
  const [alias, setAlias] = useState('');
  const [description, setDescription] = useState('');
  const [tags, setTags] = useState<{ Key: string; Value: string }[]>([]);
  const [admins, setAdmins] = useState<string[]>([]);
  const [users, setUsers] = useState<string[]>([]);
  const [edited, setEdited] = useState<string | null>(null);
  const principals: [string, string][] = [
    ...(res<{ Users: { UserName: string; Arn: string }[] }>(p, 'users')?.Users ?? []).map((u): [string, string] => [u.Arn, `${u.UserName} (User)`]),
    ...(res<{ Roles: { RoleName: string; Arn: string }[] }>(p, 'roles')?.Roles ?? []).map((r): [string, string] => [r.Arn, `${r.RoleName} (Role)`]),
  ];
  const policy = edited ?? policyFor(p.account, admins, users);
  const create = () => {
    const t = tagList(tags).map((x) => ({ TagKey: x.Key, TagValue: x.Value }));
    const r = ctx.call<{ KeyMetadata: Key }>('kms', 'create-key', { policy, ...(description ? { description } : {}), ...(t.length ? { tags: [JSON.stringify(t)] } : {}) });
    if (!r) return;
    // The key exists from here on, even when its alias is refused.
    const named = ctx.call('kms', 'create-alias', { 'alias-name': `alias/${alias.trim()}`, 'target-key-id': r.KeyMetadata.KeyId });
    if (named) ctx.flash({ kind: 'success', text: `Your AWS KMS key was created with alias ${alias.trim()} and key ID ${r.KeyMetadata.KeyId}.` });
    ctx.navigate(`${BASE}/${r.KeyMetadata.KeyId}`);
  };
  const choose = (set: (v: string[]) => void) => (v: string[]) => {
    setEdited(null);
    set(v);
  };
  return (
    <div className="aws-page">
      <Crumbs ctx={ctx} trail={[[BASE, 'Customer managed keys']]} here="Create key" />
      <Header title={STEPS[step]} description={`Step ${step + 1} of ${STEPS.length} · Create key`} />
      {step === 0 && (
        <Container title="Key type and usage">
          <fieldset className="aws-radios">
            <legend>Key type</legend>
            <label>
              <input type="radio" checked readOnly />
              <span>
                Symmetric <small className="muted">A single key used for encrypting and decrypting data.</small>
              </span>
            </label>
            <label>
              <input type="radio" disabled />
              <span>
                Asymmetric <small className="muted">(opsipelago: not simulated)</small>
              </span>
            </label>
          </fieldset>
          <KV items={[['Key usage', 'Encrypt and decrypt'], ['Key material origin', 'KMS'], ['Regionality', 'Single-Region key']]} />
          <p className="muted">A customer managed key costs $1 a month until it is scheduled for deletion.</p>
        </Container>
      )}
      {step === 1 && (
        <Container title="Alias, description and tags">
          <Field label="Alias" description="You can change the alias at any time.">
            <input value={alias} autoCapitalize="off" spellCheck={false} onChange={(e) => setAlias(e.target.value)} />
          </Field>
          <Field label="Description - optional">
            <input value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <h3>Tags - optional</h3>
          <TagsEditor tags={tags} onChange={setTags} />
        </Container>
      )}
      {step === 2 && (
        <Container title="Key administrators">
          <p className="muted">Choose the IAM users and roles who can administer this key through the KMS API.</p>
          <CallError p={p} k="users" what="users" />
          <Checks legend="Key administrators" options={principals} value={admins} onChange={choose(setAdmins)} />
        </Container>
      )}
      {step === 3 && (
        <Container title="Key users">
          <p className="muted">Select the IAM users and roles that can use the KMS key in cryptographic operations.</p>
          <CallError p={p} k="users" what="users" />
          <Checks legend="Key users" options={principals} value={users} onChange={choose(setUsers)} />
        </Container>
      )}
      {step === 4 && (
        <>
          <Container title="Key configuration">
            <KV items={[['Alias', alias], ['Description', description], ['Key type', 'Symmetric'], ['Key spec', 'SYMMETRIC_DEFAULT'], ['Key usage', 'Encrypt and decrypt'], ['Regionality', 'Single-Region key']]} />
          </Container>
          <Container title="Key policy">
            <textarea aria-label="Key policy" className="aws-code" rows={18} value={policy} spellCheck={false} onChange={(e) => setEdited(e.target.value)} />
          </Container>
        </>
      )}
      <div className="aws-actions end">
        <button type="button" className="link" onClick={() => ctx.navigate(BASE)}>
          Cancel
        </button>
        {step > 0 && (
          <button type="button" onClick={() => setStep(step - 1)}>
            Previous
          </button>
        )}
        <button type="button" className="primary" disabled={step === 1 && !alias.trim()} onClick={() => (step === STEPS.length - 1 ? create() : setStep(step + 1))}>
          {step === STEPS.length - 1 ? 'Finish' : 'Next'}
        </button>
      </div>
    </div>
  );
}
