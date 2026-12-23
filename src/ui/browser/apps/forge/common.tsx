import { useState, type ReactNode } from 'react';
import type { ApiResult } from '../../../../sim/browser';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page models github.com sends (see `sim/ci/web/`). */
export interface FPage {
  app: string;
  page: string;
  title: string;
  user: string;
  api: string;
  token: string;
  /** The simulated clock when the page was built. */
  now: number;
  repo?: { owner: string; name: string; slug: string; tab: string; defaultBranch?: string; openPulls?: number; private?: boolean };
  [key: string]: any;
}
export type J = Record<string, any>;
/* eslint-enable @typescript-eslint/no-explicit-any */

/** What differs between the sites that share the code pages (files, commits, branches): GitHub's here, GitLab's in `apps/gitlab/`. */
export interface Site {
  host: string;
  /** Where code pages live under a repository: `/acme/shop/tree/…` on GitHub, `/acme/web/-/tree/…` on GitLab. */
  root: string;
  /** "New pull request" / "New merge request" and the banner's button. */
  newRequest: string;
  compare: string;
  requestMark: string;
  newRequestUrl: (slug: string, base: string | null, branch: string) => string;
  requestUrl: (slug: string, n: number) => string;
  /** The API call that deletes a branch. */
  branchApi: (slug: string, branch: string) => string;
}

export const GITHUB: Site = {
  host: 'github.com',
  root: '',
  newRequest: 'New pull request',
  compare: 'Compare & pull request',
  requestMark: '#',
  newRequestUrl: (slug, base, branch) => `/${slug}/compare/${base === null ? '' : `${enc(base)}...`}${enc(branch)}?expand=1`,
  requestUrl: (slug, n) => `/${slug}/pull/${n}`,
  branchApi: (slug, branch) => `/repos/${slug}/git/refs/heads/${enc(branch)}`,
};

/** The address of a code page of this repository: `code(ctx, 'tree/main')`. */
export const code = (ctx: Ctx, path: string): string => `/${ctx.p.repo!.slug}${ctx.site.root}/${path}`;

export interface Ctx {
  p: FPage;
  site: Site;
  url: string;
  navigate: (to: string) => void;
  /** A call to api.github.com with the page's token, as the site's script sends it. */
  call: (method: string, path: string, body?: unknown) => ApiResult;
  notify: (text: string, kind?: 'error' | 'success') => void;
  /** Reload the current page (after an API call changed something). */
  reload: () => void;
}

/** GitLab's messages may be lists or objects: `{"value":["is invalid"]}` reads "value is invalid". */
function flat(m: unknown): string {
  if (Array.isArray(m)) return m.map(flat).join(', ');
  if (m && typeof m === 'object') return Object.entries(m).map(([k, v]) => (k === 'base' ? flat(v) : `${k} ${flat(v)}`)).join('; ');
  return String(m);
}

/** GitHub's error bodies: { message, errors: [{ message } | string] }; GitLab's: { message } or { error }. */
export function errorText(r: ApiResult): string {
  if (r.ok) return '';
  const d = r.data as J | null;
  const e = d && Array.isArray(d.errors) ? d.errors[0] : null;
  const detail = e ? (typeof e === 'string' ? e : e.message) : null;
  return flat(detail ?? d?.message ?? d?.error ?? r.error);
}

/** Run an API call; on failure show its error and return false. */
export function act(ctx: Ctx, method: string, path: string, body?: unknown, ok?: string): boolean {
  const r = ctx.call(method, path, body);
  if (!r.ok) {
    ctx.notify(errorText(r));
    return false;
  }
  if (ok) ctx.notify(ok, 'success');
  ctx.reload();
  return true;
}

export const enc = (s: string) => s.split('/').map(encodeURIComponent).join('/');

/** "3 minutes ago", against the simulated clock the page was built at. */
export function ago(at: number | null | undefined, now: number): string {
  if (!at) return '';
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return 'now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} minute${m === 1 ? '' : 's'} ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} hour${h === 1 ? '' : 's'} ago`;
  const d = Math.round(h / 24);
  return d === 1 ? 'yesterday' : `${d} days ago`;
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '';
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m}m ${s % 60}s` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

/** A check or run's state as a coloured symbol with a text alternative. */
export function StatusIcon({ state, label }: { state: string | null | undefined; label?: string }) {
  const s = state ?? 'pending';
  const [sym, cls, text] =
    s === 'success' || s === 'pass'
      ? ['✓', 'ok', 'Successful']
      : s === 'failure' || s === 'fail' || s === 'timed_out'
        ? ['✕', 'bad', 'Failing']
        : s === 'cancelled' || s === 'cancel'
          ? ['⊘', 'muted', 'Cancelled']
          : s === 'skipped' || s === 'skipping'
            ? ['⊝', 'muted', 'Skipped']
            : s === 'expected'
              ? ['●', 'warn', 'Expected']
              : s === 'queued' || s === 'waiting'
                ? ['○', 'warn', 'Queued']
                : ['●', 'warn', 'In progress'];
  return (
    <span className={`fg-status ${cls}${cls === 'warn' && s !== 'expected' && s !== 'queued' ? ' spin' : ''}`} role="img" aria-label={label ?? text} title={label ?? text}>
      {sym}
    </span>
  );
}

/** A run or check's state from its status and conclusion. */
export const runState = (r: J): string => (r.status === 'completed' ? r.conclusion ?? 'success' : r.status);

export function Avatar({ user }: { user: string }) {
  const hue = [...user].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) % 360, 7);
  return (
    <span className="fg-avatar" style={{ background: `hsl(${hue} 45% 55%)` }} aria-hidden>
      {user.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Link({ ctx, to, children, className }: { ctx: Ctx; to: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={to}
      className={`fg-link${className ? ' ' + className : ''}`}
      onClick={(e) => {
        e.preventDefault();
        ctx.navigate(to);
      }}
    >
      {children}
    </a>
  );
}

export function Label({ name }: { name: string }) {
  return <span className="fg-label">{name}</span>;
}

/** Open / Draft / Merged / Closed pill. */
export function StatePill({ state, draft }: { state: string; draft?: boolean }) {
  const s = state === 'open' && draft ? 'draft' : state;
  const text = { open: 'Open', draft: 'Draft', merged: 'Merged', closed: 'Closed' }[s] ?? s;
  return <span className={`fg-pill ${s}`}>{text}</span>;
}

/** User text (READMEs, pull request bodies, comments): shown as written, never as HTML. */
export function UserText({ text, empty = 'No description provided.' }: { text: string; empty?: string }) {
  return text.trim() ? <div className="fg-usertext">{text}</div> : <p className="fg-muted fg-italic">{empty}</p>;
}

/** A file's diff, GitHub-style: two line-number columns and +/- rows. */
export function DiffView({ files }: { files: J[] }) {
  const [hidden, setHidden] = useState<Record<string, boolean>>({});
  if (!files.length) return <p className="fg-muted">No changes.</p>;
  return (
    <div className="fg-diffs">
      {files.map((f) => (
        <section key={f.path} className="fg-box fg-diff" aria-label={`Diff of ${f.path}`}>
          <header className="fg-diff-head">
            <button type="button" className="fg-icon" aria-label={hidden[f.path] ? `Show ${f.path}` : `Hide ${f.path}`} aria-expanded={!hidden[f.path]} onClick={() => setHidden({ ...hidden, [f.path]: !hidden[f.path] })}>
              {hidden[f.path] ? '▸' : '▾'}
            </button>
            <span className="fg-diffstat">
              <span className="add">+{f.additions}</span> <span className="del">−{f.deletions}</span>
            </span>
            <code className="fg-path">{f.path}</code>
            {f.status !== 'modified' && <span className="fg-muted small">{f.status === 'added' ? 'new file' : 'deleted'}</span>}
          </header>
          {!hidden[f.path] &&
            (f.large ? (
              <p className="fg-muted fg-pad">Large diffs are not rendered by default.</p>
            ) : (
              <div className="fg-diff-body" role="table" aria-label={f.path}>
                {(f.hunks as J[]).map((h, i) => (
                  <div key={i} role="rowgroup">
                    <div className="fg-hunk" role="row">
                      <span role="cell">{h.header}</span>
                    </div>
                    {(h.lines as J[]).map((l, j) => (
                      <div key={j} role="row" className={`fg-line ${l.kind === '+' ? 'add' : l.kind === '-' ? 'del' : ''}`}>
                        <span className="num" role="cell">{l.old ?? ''}</span>
                        <span className="num" role="cell">{l.new ?? ''}</span>
                        <span className="code" role="cell">
                          <span aria-hidden>{l.kind === '\\' ? '' : l.kind}</span>
                          {l.kind === '\\' ? `\\ ${l.text}` : l.text}
                        </span>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            ))}
        </section>
      ))}
    </div>
  );
}

/** The tick of a commit in words: "2 / 3 checks OK", or GitLab's "Pipeline: passed". */
export const checksLabel = (s: J): string => s.label ?? `${s.passing} / ${s.total} checks OK`;

/** A commit row (lists of commits on a branch, in a pull request, on compare). */
export function CommitRow({ ctx, c, now }: { ctx: Ctx; c: J; now: number }) {
  return (
    <li className="fg-commit">
      <div className="fg-commit-main">
        <Link ctx={ctx} to={code(ctx, `commit/${c.sha}`)} className="fg-strong">
          {c.headline}
        </Link>
        <div className="fg-muted small">
          <Avatar user={c.author} /> <strong>{c.author}</strong> committed {ago(c.at, now)}
        </div>
      </div>
      {c.status && <StatusIcon state={c.status.state} label={checksLabel(c.status)} />}
      <Link ctx={ctx} to={code(ctx, `commit/${c.sha}`)} className="fg-sha">
        {c.short}
      </Link>
    </li>
  );
}
