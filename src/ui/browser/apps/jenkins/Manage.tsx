import { useState } from 'react';
import { ago, Link, Notice, Status, submit, Title, type Ctx } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const CRED_BASE = '/manage/credentials/store/system/domain/_/';

/** Sign in to Jenkins (a browser session; the CLI and curl use API tokens instead). */
export function Login({ ctx }: { ctx: Ctx }) {
  const [user, setUser] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState(!!ctx.p.error);
  return (
    <div className="jk-login">
      <form
        className="jk-card"
        onSubmit={(e) => {
          e.preventDefault();
          const r = ctx.call('POST', '/j_spring_security_check', { j_username: user, j_password: password, from: ctx.p.from });
          if (!r.ok) return setError(true);
          ctx.navigate((r.data as { redirect?: string }).redirect ?? '/');
        }}
      >
        <h1>Sign in to Jenkins</h1>
        {error && <Notice kind="error">Invalid username or password</Notice>}
        {ctx.p.labLogin && (
          <Notice>
            Lab login (shown until the password is changed): <code>{ctx.p.labLogin.user}</code> / <code>{ctx.p.labLogin.password}</code>
          </Notice>
        )}
        <label className="jk-field">
          <span>Username</span>
          <input value={user} onChange={(e) => setUser(e.target.value)} autoComplete="username" autoCapitalize="off" spellCheck={false} />
        </label>
        <label className="jk-field">
          <span>Password</span>
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
        </label>
        <button type="submit" className="jk-btn primary wide">
          Sign in
        </button>
      </form>
    </div>
  );
}

export function Manage({ ctx }: { ctx: Ctx }) {
  const items: [string, string, string][] = [
    ['/computer/', 'Nodes', 'Add, remove, control and monitor the various nodes that Jenkins runs jobs on.'],
    [CRED_BASE, 'Credentials', 'Configure credentials'],
  ];
  return (
    <>
      <Title>Manage Jenkins</Title>
      <h2 className="jk-h2">System Configuration</h2>
      <div className="jk-tiles">
        {items.map(([to, label, text]) => (
          <button key={to} type="button" className="jk-tile" onClick={() => ctx.navigate(to)}>
            <strong>{label}</strong>
            <small>{text}</small>
          </button>
        ))}
      </div>
      <h2 className="jk-h2">Tools</h2>
      <p className="jk-muted small">
        Node.js installations a Jenkinsfile can name in <code>tools {'{ nodejs \'…\' }'}</code>:
      </p>
      <ul className="jk-facts">
        {(ctx.p.tools as Any[]).map((t) => (
          <li key={t.name}>
            <code>{t.name}</code> — NodeJS {t.version}
          </li>
        ))}
      </ul>
      <h2 className="jk-h2">Security</h2>
      <ul className="jk-facts">
        {(ctx.p.users as Any[]).map((u) => (
          <li key={u.name}>
            <code>{u.name}</code> {u.admin ? '— administrator' : '— can read and build'}
          </li>
        ))}
        <li>{ctx.p.anonymousRead ? 'Anonymous users can read jobs and builds.' : 'Anonymous users can do nothing until they sign in.'}</li>
      </ul>
      <p className="jk-muted small">Jenkins {ctx.p.version}. Plugins, system settings and the script console are not simulated.</p>
    </>
  );
}

export function Nodes({ ctx }: { ctx: Ctx }) {
  return (
    <>
      <Title>Nodes</Title>
      <div className="jk-scroll">
        <table className="jk-table">
          <thead>
            <tr>
              <th scope="col">S</th>
              <th scope="col">Name</th>
              <th scope="col">Labels</th>
              <th scope="col">Executors</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {(ctx.p.nodes as Any[]).map((n) => (
              <tr key={n.id}>
                <td>
                  <Status of={n.online ? 'SUCCESS' : 'disabled'} />
                </td>
                <td>
                  <Link ctx={ctx} to={n.href} className="strong">
                    {n.name}
                  </Link>
                </td>
                <td>{n.labels.length ? n.labels.map((l: string) => <code key={l} className="jk-label">{l}</code>) : <span className="jk-muted">none</span>}</td>
                <td>
                  {n.running.length}/{n.executors} busy
                </td>
                <td>{n.online ? 'Online' : <span className="jk-bad">Offline{n.offlineReason ? `: ${n.offlineReason}` : ''}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="jk-muted small">New agents are not simulated: a lab gives you the agents it needs.</p>
    </>
  );
}

/** One node: mark it offline or bring it back, change its labels and executors, see what ran on it. */
export function Node({ ctx }: { ctx: Ctx }) {
  const n = ctx.p.node as Any;
  const [labels, setLabels] = useState<string>(n.labels.join(' '));
  const [executors, setExecutors] = useState<string>(String(n.executors));
  const [message, setMessage] = useState('');
  const admin = ctx.p.user?.admin;
  return (
    <>
      <Title status={n.online ? 'SUCCESS' : 'disabled'}>
        {n.builtIn ? 'Built-In Node' : `Agent ${n.name}`}
      </Title>
      {!n.online && <Notice kind="warning">This node is offline{n.offlineReason ? `: ${n.offlineReason}` : ''}. Builds that need it wait in the queue.</Notice>}
      <dl className="jk-dl">
        <div>
          <dt>Labels</dt>
          <dd>{n.allLabels.map((l: string) => <code key={l} className="jk-label">{l}</code>)}</dd>
        </div>
        <div>
          <dt>Remote root directory</dt>
          <dd>
            <code>{n.remoteFS}</code>
          </dd>
        </div>
        <div>
          <dt>Installed</dt>
          <dd>{n.tools.length ? n.tools.join(', ') : 'Git'}</dd>
        </div>
      </dl>
      {admin && (
        <div className="jk-row">
          {n.online && <input className="jk-input" aria-label="Reason for taking it offline" placeholder="Reason (optional)" value={message} onChange={(e) => setMessage(e.target.value)} />}
          <button type="button" className="jk-btn" onClick={() => submit(ctx, 'POST', `${n.href}toggleOffline`, { offlineMessage: message })}>
            {n.online ? 'Mark this node temporarily offline' : 'Bring this node back online'}
          </button>
        </div>
      )}
      {admin && (
        <form
          className="jk-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (submit(ctx, 'POST', `${n.href}configSubmit`, { labels, executors })) ctx.notify('Saved', 'success');
          }}
        >
          <h2 className="jk-h2">Configure</h2>
          <label className="jk-field">
            <span>Number of executors</span>
            <input type="number" min={0} value={executors} onChange={(e) => setExecutors(e.target.value)} />
          </label>
          <label className="jk-field">
            <span>Labels</span>
            <input value={labels} onChange={(e) => setLabels(e.target.value)} spellCheck={false} />
            <small>Separated by spaces. A Jenkinsfile picks a node with <code>agent {'{ label \'…\' }'}</code>.</small>
          </label>
          <div>
            <button type="submit" className="jk-btn primary">
              Save
            </button>
          </div>
        </form>
      )}
      <h2 className="jk-h2">Build History</h2>
      {ctx.p.builds.length ? (
        <ul className="jk-history">
          {(ctx.p.builds as Any[]).map((b) => (
            <li key={`${b.job}#${b.number}`}>
              <Status of={b.result} building={b.result === null} size="s" />
              <Link ctx={ctx} to={b.href}>
                {b.job} #{b.number}
              </Link>
              <span className="jk-muted small">{ago(ctx.p, b.at)} ago</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="jk-muted">No builds ran on this node yet.</p>
      )}
    </>
  );
}

export function Credentials({ ctx }: { ctx: Ctx }) {
  const admin = ctx.p.user?.admin;
  const [confirm, setConfirm] = useState<string | null>(null);
  return (
    <>
      <Title>Global credentials (unrestricted)</Title>
      <p className="jk-muted">Credentials that should be available irrespective of domain specification to requirements matching. Pipelines bind them by ID; their values never show here again.</p>
      {admin && (
        <p>
          <button type="button" className="jk-btn primary" onClick={() => ctx.navigate(`${CRED_BASE}newCredentials`)}>
            + Add Credentials
          </button>
        </p>
      )}
      {!ctx.p.credentials.length ? (
        <p className="jk-muted">This credential domain is empty.</p>
      ) : (
        <div className="jk-scroll">
          <table className="jk-table">
            <thead>
              <tr>
                <th scope="col">ID</th>
                <th scope="col">Name</th>
                <th scope="col">Kind</th>
                <th scope="col">Description</th>
                {admin && <th scope="col">Actions</th>}
              </tr>
            </thead>
            <tbody>
              {(ctx.p.credentials as Any[]).map((c) => (
                <tr key={c.id}>
                  <td>
                    <code>{c.id}</code>
                  </td>
                  <td>{c.name}</td>
                  <td>{c.kindName}</td>
                  <td>{c.description}</td>
                  {admin && (
                    <td className="jk-row">
                      <button type="button" className="jk-btn small" onClick={() => ctx.navigate(`${CRED_BASE}credential/${encodeURIComponent(c.id)}/`)}>
                        Update
                      </button>
                      {confirm === c.id ? (
                        <>
                          <button type="button" className="jk-btn small danger" onClick={() => submit(ctx, 'POST', `${CRED_BASE}credential/${encodeURIComponent(c.id)}/doDelete`)}>
                            Yes, delete {c.id}
                          </button>
                          <button type="button" className="jk-btn small" onClick={() => setConfirm(null)}>
                            Cancel
                          </button>
                        </>
                      ) : (
                        <button type="button" className="jk-btn small" onClick={() => setConfirm(c.id)}>
                          Delete
                        </button>
                      )}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}

const KINDS: [string, string][] = [
  ['usernamePassword', 'Username with password'],
  ['secretText', 'Secret text'],
  ['sshKey', 'SSH Username with private key'],
  ['file', 'Secret file'],
];

/** New credentials, or Update: the secret fields stay empty ("Concealed") and an empty one keeps the stored value. */
export function CredentialForm({ ctx }: { ctx: Ctx }) {
  const old = ctx.p.credential as Any;
  const [f, setF] = useState<Record<string, string>>({ kind: old?.kind ?? 'usernamePassword', id: old?.id ?? '', description: old?.description ?? '', username: old?.username ?? '', fileName: old?.fileName ?? '', secret: '', password: '', privateKey: '', content: '' });
  const set = (k: string) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const concealed = old ? 'Concealed: leave empty to keep the stored value' : undefined;
  return (
    <form
      className="jk-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit(ctx, 'POST', old ? `${CRED_BASE}credential/${encodeURIComponent(old.id)}/updateSubmit` : `${CRED_BASE}createCredentials`, f);
      }}
    >
      <Title>{old ? `Update ${old.id}` : 'New credentials'}</Title>
      <label className="jk-field">
        <span>Kind</span>
        <select value={f.kind} onChange={set('kind')} disabled={!!old}>
          {KINDS.map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="jk-field">
        <span>Scope</span>
        <select disabled value="GLOBAL">
          <option value="GLOBAL">Global (Jenkins, nodes, items, all child items, etc)</option>
        </select>
      </label>
      {(f.kind === 'usernamePassword' || f.kind === 'sshKey') && (
        <label className="jk-field">
          <span>Username</span>
          <input value={f.username} onChange={set('username')} autoCapitalize="off" spellCheck={false} />
        </label>
      )}
      {f.kind === 'usernamePassword' && (
        <label className="jk-field">
          <span>Password</span>
          <input type="password" value={f.password} onChange={set('password')} placeholder={concealed} autoComplete="new-password" />
        </label>
      )}
      {f.kind === 'secretText' && (
        <label className="jk-field">
          <span>Secret</span>
          <input type="password" value={f.secret} onChange={set('secret')} placeholder={concealed} autoComplete="new-password" />
        </label>
      )}
      {f.kind === 'sshKey' && (
        <label className="jk-field">
          <span>Private Key (Enter directly)</span>
          <textarea className="jk-code" rows={5} value={f.privateKey} onChange={set('privateKey')} placeholder={concealed} spellCheck={false} />
        </label>
      )}
      {f.kind === 'file' && (
        <>
          <label className="jk-field">
            <span>File name</span>
            <input value={f.fileName} onChange={set('fileName')} spellCheck={false} />
          </label>
          <label className="jk-field">
            <span>File content</span>
            <textarea className="jk-code" rows={5} value={f.content} onChange={set('content')} placeholder={concealed} spellCheck={false} />
            <small>The real form uploads a file; paste its content here.</small>
          </label>
        </>
      )}
      <label className="jk-field">
        <span>ID</span>
        <input value={f.id} onChange={set('id')} disabled={!!old} spellCheck={false} />
        <small>An internal unique ID by which these credentials are identified from jobs and other configuration. Normally left blank, in which case an ID will be generated.</small>
      </label>
      <label className="jk-field">
        <span>Description</span>
        <input value={f.description} onChange={set('description')} />
      </label>
      <div className="jk-row">
        <button type="submit" className="jk-btn primary">
          {old ? 'Save' : 'Create'}
        </button>
        <button type="button" className="jk-btn" onClick={() => ctx.navigate(CRED_BASE)}>
          Cancel
        </button>
      </div>
    </form>
  );
}
