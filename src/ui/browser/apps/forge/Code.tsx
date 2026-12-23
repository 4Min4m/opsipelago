import { useState } from 'react';
import { act, ago, Avatar, checksLabel, code, CommitRow, DiffView, enc, Link, StatusIcon, UserText, type Ctx, type J } from './common';

export function Dashboard({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const list = (rows: J[], empty: string) =>
    rows.length ? (
      <ul className="fg-list">
        {rows.map((r) => (
          <li key={`${r.slug}#${r.number}`} className="fg-row">
            <span className="fg-pr-icon open" aria-hidden>⇄</span>
            <div className="fg-grow">
              <Link ctx={ctx} to={`/${r.slug}/pull/${r.number}`} className="fg-strong">
                {r.title}
              </Link>
              <div className="fg-muted small">
                {r.slug} #{r.number} by {r.author} · {ago(r.createdAt, p.now)}
              </div>
            </div>
            {r.status && <StatusIcon state={r.status.state} />}
          </li>
        ))}
      </ul>
    ) : (
      <p className="fg-muted fg-pad">{empty}</p>
    );
  return (
    <div className="fg-dash">
      <aside className="fg-box">
        <h2 className="fg-h3 fg-pad">Repositories</h2>
        <ul className="fg-list">
          {(p.repos as J[]).map((r) => (
            <li key={r.slug} className="fg-row">
              <Avatar user={r.slug} />
              <Link ctx={ctx} to={`/${r.slug}`} className="fg-strong">
                {r.slug}
              </Link>
              {r.openPulls > 0 && <span className="fg-counter" aria-label={`${r.openPulls} open pull requests`}>{r.openPulls}</span>}
            </li>
          ))}
        </ul>
      </aside>
      <div className="fg-grow fg-stack">
        <h1 className="fg-h2">Home</h1>
        <section className="fg-box" aria-label="Review requests">
          <h2 className="fg-h3 fg-pad">Review requested</h2>
          {list(p.reviewRequests, 'No pull requests are waiting for your review.')}
        </section>
        <section className="fg-box" aria-label="Your pull requests">
          <h2 className="fg-h3 fg-pad">Your pull requests</h2>
          {list(p.yourPulls, 'You have no open pull requests.')}
        </section>
      </div>
    </div>
  );
}

/** Branch picker: switching keeps the kind of page (tree, blob, commits) and the path when it exists. */
function BranchPicker({ ctx, kind }: { ctx: Ctx; kind: 'tree' | 'blob' | 'commits' }) {
  const { p } = ctx;
  return (
    <label className="fg-select">
      <span className="fg-sr">Branch</span>
      <span aria-hidden>⑂</span>
      <select aria-label="Branch" value={p.ref} onChange={(e) => ctx.navigate(code(ctx, `${kind === 'blob' ? 'tree' : kind}/${enc(e.target.value)}${p.path ? '/' + enc(p.path) : ''}`))}>
        {(p.branches as string[]).includes(p.ref) ? null : <option value={p.ref}>{p.ref}</option>}
        {(p.branches as string[]).map((b) => (
          <option key={b} value={b}>
            {b}
          </option>
        ))}
      </select>
    </label>
  );
}

function PathCrumbs({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const parts = (p.path as string).split('/').filter(Boolean);
  return (
    <nav className="fg-crumbs" aria-label="Path">
      <Link ctx={ctx} to={code(ctx, `tree/${enc(p.ref)}`)} className="fg-strong">
        {p.repo!.name}
      </Link>
      {parts.map((x, i) => (
        <span key={i}>
          {' / '}
          {i === parts.length - 1 ? <strong>{x}</strong> : <Link ctx={ctx} to={code(ctx, `tree/${enc(p.ref)}/${enc(parts.slice(0, i + 1).join('/'))}`)}>{x}</Link>}
        </span>
      ))}
    </nav>
  );
}

function LatestCommit({ ctx, c }: { ctx: Ctx; c: J }) {
  return (
    <div className="fg-latest">
      <Avatar user={c.author} />
      <strong>{c.author}</strong>
      <Link ctx={ctx} to={code(ctx, `commit/${c.sha}`)} className="fg-grow fg-ellipsis">
        {c.headline}
      </Link>
      {c.status && <StatusIcon state={c.status.state} label={checksLabel(c.status)} />}
      <Link ctx={ctx} to={code(ctx, `commit/${c.sha}`)} className="fg-sha">
        {c.short}
      </Link>
      <span className="fg-muted small">{ago(c.at, ctx.p.now)}</span>
    </div>
  );
}

export function Tree({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const slug = p.repo!.slug;
  const [clone, setClone] = useState(false);
  return (
    <div className="fg-stack">
      {(p.recentPushes as J[]).map((r) => (
        <div key={r.branch} className="fg-banner warn">
          <span>
            <strong>{r.branch}</strong> had recent pushes {ago(r.at, p.now)}
          </span>
          <button type="button" className="fg-btn primary" onClick={() => ctx.navigate(ctx.site.newRequestUrl(slug, p.repo!.defaultBranch!, r.branch))}>
            {ctx.site.compare}
          </button>
        </div>
      ))}
      <div className="fg-toolbar">
        <BranchPicker ctx={ctx} kind="tree" />
        <Link ctx={ctx} to={code(ctx, `branches`)} className="fg-muted">
          ⑂ {(p.branches as string[]).length} branch{(p.branches as string[]).length === 1 ? '' : 'es'}
        </Link>
        <span className="fg-muted">🏷 {(p.tags as string[]).length} tags</span>
        <span className="fg-grow" />
        {p.path ? <PathCrumbs ctx={ctx} /> : null}
        <div className="fg-rel">
          <button type="button" className="fg-btn primary" aria-expanded={clone} onClick={() => setClone(!clone)}>
            Code ▾
          </button>
          {clone && (
            <div className="fg-dropdown" role="dialog" aria-label="Clone">
              <strong>Clone with HTTPS</strong>
              <input readOnly aria-label="Clone URL" value={`https://${ctx.site.host}/${slug}.git`} onFocus={(e) => e.target.select()} />
              <span className="fg-muted small">Paste it into the terminal: git clone https://{ctx.site.host}/{slug}.git</span>
            </div>
          )}
        </div>
      </div>
      <div className="fg-box">
        <div className="fg-box-head">
          <LatestCommit ctx={ctx} c={p.latest} />
          <Link ctx={ctx} to={code(ctx, `commits/${enc(p.ref)}${p.path ? '/' + enc(p.path) : ''}`)} className="fg-muted small fg-nowrap">
            🕘 {p.commits} commit{p.commits === 1 ? '' : 's'}
          </Link>
        </div>
        <table className="fg-files">
          <tbody>
            {p.path && (
              <tr>
                <td colSpan={3}>
                  <Link ctx={ctx} to={code(ctx, `tree/${enc(p.ref)}${(p.path as string).includes('/') ? '/' + enc((p.path as string).replace(/\/[^/]+$/, '')) : ''}`)}>
                    ..
                  </Link>
                </td>
              </tr>
            )}
            {(p.entries as J[]).map((e) => (
              <tr key={e.path}>
                <td className="fg-file-name">
                  <span aria-hidden className={e.type === 'dir' ? 'fg-dir' : 'fg-muted'}>
                    {e.type === 'dir' ? '📁' : '📄'}
                  </span>{' '}
                  <Link ctx={ctx} to={code(ctx, `${e.type === 'dir' ? 'tree' : 'blob'}/${enc(p.ref)}/${enc(e.path)}`)}>
                    {e.name}
                  </Link>
                </td>
                <td className="fg-muted fg-ellipsis fg-hide-narrow">
                  <Link ctx={ctx} to={code(ctx, `commit/${e.commit.sha}`)} className="fg-muted">
                    {e.commit.headline}
                  </Link>
                </td>
                <td className="fg-muted small fg-right fg-nowrap">{ago(e.commit.at, p.now)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {p.readme && (
        <section className="fg-box" aria-label={p.readme.name}>
          <h2 className="fg-h3 fg-pad fg-border-b">📖 {p.readme.name}</h2>
          <div className="fg-pad">
            <UserText text={p.readme.text} empty="" />
          </div>
        </section>
      )}
    </div>
  );
}

export function Blob({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const lines = (p.text as string).replace(/\n$/, '').split('\n');
  return (
    <div className="fg-stack">
      <div className="fg-toolbar">
        <BranchPicker ctx={ctx} kind="blob" />
        <PathCrumbs ctx={ctx} />
      </div>
      <div className="fg-box">
        <div className="fg-box-head">
          <LatestCommit ctx={ctx} c={p.latest} />
        </div>
        <div className="fg-box-head fg-muted small">
          {p.lines} lines · {p.size} Bytes{p.executable ? ' · executable' : ''}
          <span className="fg-grow" />
          <Link ctx={ctx} to={code(ctx, `commits/${enc(p.ref)}/${enc(p.path)}`)} className="fg-muted">
            History
          </Link>
        </div>
        <div className="fg-code" role="table" aria-label={p.path}>
          {p.text ? (
            lines.map((l, i) => (
              <div key={i} className="fg-line" role="row">
                <span className="num" role="cell">{i + 1}</span>
                <span className="code" role="cell">{l}</span>
              </div>
            ))
          ) : (
            <p className="fg-muted fg-pad">This file is empty.</p>
          )}
        </div>
      </div>
    </div>
  );
}

export function Commits({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  return (
    <div className="fg-stack">
      <div className="fg-toolbar">
        <BranchPicker ctx={ctx} kind="commits" />
        <h1 className="fg-h3">Commits{p.path ? ` on ${p.path}` : ''}</h1>
      </div>
      <ul className="fg-box fg-list">
        {(p.commits as J[]).map((c) => (
          <CommitRow key={c.sha} ctx={ctx} c={c} now={p.now} />
        ))}
      </ul>
      {p.more > 0 && <p className="fg-muted">and {p.more} older commits</p>}
    </div>
  );
}

export function CommitPage({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const c = p.commit as J;
  const slug = p.repo!.slug;
  return (
    <div className="fg-stack">
      <div className="fg-box">
        <div className="fg-pad">
          <h1 className="fg-h2">
            {c.headline} {c.status && <StatusIcon state={c.status.state} label={checksLabel(c.status)} />}
          </h1>
          {c.body && <UserText text={c.body} empty="" />}
          <p className="fg-muted small">
            {(p.branches as string[]).map((b) => (
              <Link key={b} ctx={ctx} to={code(ctx, `tree/${enc(b)}`)} className="fg-branch">
                {b}
              </Link>
            ))}
          </p>
        </div>
        <div className="fg-box-head small">
          <Avatar user={c.author} /> <strong>{c.author}</strong>
          {p.committer !== c.author && <span className="fg-muted"> authored and {p.committer} committed</span>}
          <span className="fg-muted">&nbsp;{ago(c.at, p.now)}</span>
          <span className="fg-grow" />
          <span className="fg-muted">
            {(p.parents as string[]).length} parent{(p.parents as string[]).length === 1 ? '' : 's'}{' '}
            {(p.parents as string[]).map((s) => (
              <Link key={s} ctx={ctx} to={code(ctx, `commit/${s}`)} className="fg-sha">
                {s.slice(0, 7)}
              </Link>
            ))}
          </span>
          <span className="fg-muted">
            commit <code>{c.sha}</code>
          </span>
        </div>
      </div>
      {(p.checks as J[]).length > 0 && (
        <section className="fg-box" aria-label="Checks">
          <h2 className="fg-h3 fg-pad fg-border-b">Checks</h2>
          <ul className="fg-list">
            {(p.checks as J[]).map((ch) => (
              <li key={`${ch.runId}-${ch.jobId}`} className="fg-row">
                <StatusIcon state={ch.bucket} />
                <Link ctx={ctx} to={`/${slug}/actions/runs/${ch.runId}${ch.jobId ? `/job/${ch.jobId}` : ''}`}>
                  {ch.workflow} / {ch.name} ({ch.event})
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="fg-muted small">
        Showing {(p.files as J[]).length} changed file{(p.files as J[]).length === 1 ? '' : 's'} with {(p.files as J[]).reduce((n, f) => n + f.additions, 0)} additions and {(p.files as J[]).reduce((n, f) => n + f.deletions, 0)} deletions.
      </p>
      <DiffView files={p.files} />
    </div>
  );
}

export function Branches({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  const slug = p.repo!.slug;
  const remove = (name: string) => act(ctx, 'DELETE', ctx.site.branchApi(slug, name), undefined, `Branch ${name} deleted.`);
  return (
    <div className="fg-stack">
      <h1 className="fg-h2">Branches</h1>
      <ul className="fg-box fg-list">
        {(p.branches as J[]).map((b) => (
          <li key={b.name} className="fg-row fg-wrap">
            <div className="fg-grow">
              <Link ctx={ctx} to={code(ctx, `tree/${enc(b.name)}`)} className="fg-branch">
                {b.name}
              </Link>
              {b.default && <span className="fg-label">default</span>}
              {b.protected && <span className="fg-label" title="Protected by a branch rule">🛡 protected</span>}
              <div className="fg-muted small">
                Updated {ago(b.commit.at, p.now)} by {b.commit.author} {b.commit.status && <StatusIcon state={b.commit.status.state} label={b.commit.status.label} />}
              </div>
            </div>
            {!b.default && (
              <span className="fg-muted small fg-nowrap" title="Commits behind | ahead of the default branch">
                {b.behind} | {b.ahead}
              </span>
            )}
            {b.pull ? (
              <Link ctx={ctx} to={ctx.site.requestUrl(slug, b.pull.number)} className="fg-muted small">
                {ctx.site.requestMark}
                {b.pull.number} {b.pull.state === 'open' && b.pull.draft ? 'draft' : b.pull.state}
              </Link>
            ) : (
              !b.default && (
                <button type="button" className="fg-btn small" onClick={() => ctx.navigate(ctx.site.newRequestUrl(slug, null, b.name))}>
                  {ctx.site.newRequest}
                </button>
              )
            )}
            {!b.default && !b.protected && (
              <button type="button" className="fg-icon danger" aria-label={`Delete branch ${b.name}`} onClick={() => remove(b.name)}>
                🗑
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function Empty({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  return (
    <div className="fg-box fg-pad fg-stack">
      <h1 className="fg-h2">Quick setup</h1>
      <p>This repository is empty. Push an existing repository from the terminal:</p>
      <pre className="fg-pre">{`git remote add origin ${p.cloneUrl}\ngit branch -M main\ngit push -u origin main`}</pre>
    </div>
  );
}
