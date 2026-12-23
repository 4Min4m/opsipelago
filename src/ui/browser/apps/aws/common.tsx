import { useState, type ReactNode } from 'react';
import type { ConsolePage } from '../../../../sim/aws/console/pages';
import type { ApiResult } from '../../../../sim/browser';

/** What the console's API calls return in a page: a result, or the error shown in its place. */
export type Call<T = Record<string, unknown>> = { result: T } | { error: { code: string; message: string } };

export type Page = ConsolePage & {
  service: string;
  view: string;
  id: string;
  query: Record<string, string>;
  user: string;
  role: { name: string; display: string; color?: string } | null;
  roleHistory: { account: string; role: string; display: string; color?: string }[];
  region: string;
  global: boolean;
  regions: { id: string; name: string }[];
  services: { id: string; name: string; icon: string; summary: string; global?: boolean }[];
  recent: string[];
  now: number;
  data: Record<string, Call>;
};

export interface Flash {
  kind: 'success' | 'error' | 'info';
  text: ReactNode;
}

export interface CallOpts {
  /** Don't show the error. */
  quiet?: boolean;
  region?: string;
  /** Seconds that pass first, for an answer the real console waits for. */
  wait?: number;
  /** Source files, packed into the call's deployment package (Lambda's code editor). */
  files?: Record<string, string>;
}

export interface Ctx {
  p: Page;
  url: string;
  navigate: (to: string) => void;
  api: (method: string, path: string, body?: unknown, opts?: { read?: boolean; wait?: number }) => ApiResult;
  flash: (f: Flash | null) => void;
  /** One AWS API call as the signed-in identity; shows the error and returns undefined when it fails. */
  call: <T = Record<string, unknown>>(service: string, op: string, params?: Record<string, unknown>, opts?: CallOpts) => T | undefined;
}

/** The result of a page's call (undefined while denied or failed). */
export const res = <T = Record<string, unknown>,>(p: Page, key: string): T | undefined => {
  const c = p.data[key];
  return c && 'result' in c ? (c.result as T) : undefined;
};
export const errOf = (p: Page, key: string) => {
  const c = p.data[key];
  return c && 'error' in c ? c.error : undefined;
};

export const tag = (tags: { Key: string; Value: string }[] | undefined, key = 'Name') => tags?.find((t) => t.Key === key)?.Value ?? '';
export const date = (iso: string | number | undefined) => (iso === undefined || iso === '' ? '–' : new Date(iso).toUTCString().replace(' GMT', ' UTC').replace(/^\w+, /, ''));
export const money = (v: number | string) => `$${Number(v).toFixed(2)}`;

export function Alert({ kind = 'error', title, children, onDismiss }: { kind?: 'error' | 'success' | 'info' | 'warning'; title?: ReactNode; children?: ReactNode; onDismiss?: () => void }) {
  return (
    <div className={`aws-alert ${kind}`} role={kind === 'error' ? 'alert' : 'status'}>
      <div>
        {title && <strong>{title}</strong>}
        {children && <div>{children}</div>}
      </div>
      {onDismiss && (
        <button type="button" className="aws-icon" aria-label="Dismiss" onClick={onDismiss}>
          ✕
        </button>
      )}
    </div>
  );
}

/** A call's error, the way the console shows a failed request. */
export function CallError({ p, k, what }: { p: Page; k: string; what?: string }) {
  const e = errOf(p, k);
  if (!e) return null;
  return (
    <Alert title={what ? `Failed to load ${what}` : e.code}>
      {e.message}
      {what && (
        <div className="muted">
          <code>{e.code}</code>
        </div>
      )}
    </Alert>
  );
}

export function Header({ title, count, description, actions, level = 1 }: { title: ReactNode; count?: number; description?: ReactNode; actions?: ReactNode; level?: 1 | 2 }) {
  const H = level === 1 ? 'h1' : 'h2';
  return (
    <div className="aws-header">
      <div>
        <H>
          {title} {count !== undefined && <span className="muted">({count})</span>}
        </H>
        {description && <p className="muted">{description}</p>}
      </div>
      {actions && <div className="aws-actions">{actions}</div>}
    </div>
  );
}

export function Container({ title, actions, children, count }: { title?: ReactNode; actions?: ReactNode; children: ReactNode; count?: number }) {
  return (
    <section className="aws-container">
      {title && <Header level={2} title={title} actions={actions} count={count} />}
      <div className="aws-container-body">{children}</div>
    </section>
  );
}

export function KV({ items }: { items: [label: string, value: ReactNode][] }) {
  return (
    <dl className="aws-kv">
      {items.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v === '' || v === undefined || v === null ? '–' : v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Tabs({ tabs, active, onChange }: { tabs: [id: string, label: string][]; active: string; onChange: (id: string) => void }) {
  return (
    <div className="aws-tabs" role="tablist">
      {tabs.map(([id, label]) => (
        <button key={id} type="button" role="tab" aria-selected={active === id} className={active === id ? 'active' : ''} onClick={() => onChange(id)}>
          {label}
        </button>
      ))}
    </div>
  );
}

const STATUS: Record<string, string> = {
  running: 'ok', available: 'ok', active: 'ok', 'in-use': 'ok', healthy: 'ok', OK: 'ok', Active: 'ok', enabled: 'ok', associated: 'ok', attached: 'ok', InService: 'ok', Healthy: 'ok', Successful: 'ok', Complete: 'ok', Enabled: 'ok', ISSUED: 'ok', SUCCESS: 'ok', ENABLED: 'ok', Confirmed: 'ok', Succeeded: 'ok',
  pending: 'pending', stopping: 'pending', 'shutting-down': 'pending', provisioning: 'pending', initial: 'pending', draining: 'pending', creating: 'pending', modifying: 'pending', rebooting: 'pending', starting: 'pending', deleting: 'pending', 'backing-up': 'pending', 'storage-optimization': 'pending', Pending: 'pending', 'Pending confirmation': 'pending', InProgress: 'pending', PENDING_VALIDATION: 'pending', PendingDeletion: 'pending', INSUFFICIENT_DATA: 'pending',
  stopped: 'stopped', terminated: 'stopped', Inactive: 'stopped', unused: 'stopped', deleted: 'stopped', Cancelled: 'stopped', Disabled: 'stopped', DISABLED: 'stopped',
  unhealthy: 'bad', failed: 'bad', Failed: 'bad', Unhealthy: 'bad', ALARM: 'bad', blackhole: 'bad', EXPIRED: 'bad', FAILED: 'bad', VALIDATION_TIMED_OUT: 'bad',
};
export function Status({ value, label }: { value: string; label?: string }) {
  return (
    <span className={`aws-status ${STATUS[value] ?? 'info'}`}>
      {label ?? (value === 'INSUFFICIENT_DATA' ? 'Insufficient data' : value)}
    </span>
  );
}

export interface Column<T> {
  header: string;
  cell: (t: T) => ReactNode;
  /** Text the filter box searches (defaults to nothing). */
  text?: (t: T) => string;
}

/** A Cloudscape-style table: a filter box, optional single or multi selection, an empty state. */
export function Table<T>({ items, columns, rowKey, selection, selected = [], onSelect, filter = true, empty, label }: { items: T[]; columns: Column<T>[]; rowKey: (t: T) => string; selection?: 'single' | 'multi'; selected?: string[]; onSelect?: (keys: string[]) => void; filter?: boolean | string; empty?: ReactNode; label: string }) {
  const [q, setQ] = useState('');
  const shown = q.trim() ? items.filter((t) => columns.some((c) => (c.text?.(t) ?? '').toLowerCase().includes(q.trim().toLowerCase()))) : items;
  const toggle = (k: string) => {
    if (!onSelect) return;
    if (selection === 'single') onSelect(selected[0] === k ? [] : [k]);
    else onSelect(selected.includes(k) ? selected.filter((x) => x !== k) : [...selected, k]);
  };
  return (
    <div className="aws-table-wrap">
      {filter && items.length > 0 && <input className="aws-filter" type="search" aria-label={`Filter ${label}`} placeholder={typeof filter === 'string' ? filter : `Find ${label}`} value={q} onChange={(e) => setQ(e.target.value)} />}
      <div className="aws-table-scroll">
        <table className="aws-table" aria-label={label}>
          <thead>
            <tr>
              {selection && <th className="sel" aria-label="Select" />}
              {columns.map((c) => (
                <th key={c.header}>{c.header}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => {
              const k = rowKey(t);
              const on = selected.includes(k);
              return (
                <tr key={k} className={on ? 'selected' : ''} onClick={selection ? () => toggle(k) : undefined}>
                  {selection && (
                    <td className="sel" onClick={(e) => e.stopPropagation()}>
                      <input type={selection === 'single' ? 'radio' : 'checkbox'} aria-label={`Select ${k}`} checked={on} onChange={() => toggle(k)} />
                    </td>
                  )}
                  {columns.map((c) => (
                    <td key={c.header}>{c.cell(t)}</td>
                  ))}
                </tr>
              );
            })}
            {!shown.length && (
              <tr>
                <td colSpan={columns.length + (selection ? 1 : 0)} className="aws-empty">
                  {items.length ? 'No matches' : empty ?? `No ${label}`}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

/** A link inside the console (same tab). */
export function A({ to, ctx, children }: { to: string; ctx: Ctx; children: ReactNode }) {
  return (
    <a
      href={to}
      onClick={(e) => {
        e.preventDefault();
        ctx.navigate(to);
      }}
    >
      {children}
    </a>
  );
}

/** A dropdown of actions (Instance state ▾, Actions ▾). */
export function Menu({ label, items, disabled }: { label: string; items: [label: string, run: () => void, disabled?: boolean][]; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="aws-menu">
      <button type="button" aria-haspopup="menu" aria-expanded={open} disabled={disabled} onClick={() => setOpen(!open)}>
        {label} ▾
      </button>
      {open && (
        <div role="menu" className="aws-menu-list">
          {items.map(([l, run, off]) => (
            <button
              key={l}
              type="button"
              role="menuitem"
              disabled={off}
              onClick={() => {
                setOpen(false);
                run();
              }}
            >
              {l}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** A confirmation dialog; `confirmText` must be typed when set (delete bucket, terminate). */
export function Modal({ title, children, onCancel, onConfirm, confirm = 'Confirm', danger, confirmText, busy }: { title: string; children: ReactNode; onCancel: () => void; onConfirm: () => void; confirm?: string; danger?: boolean; confirmText?: string; busy?: boolean }) {
  const [typed, setTyped] = useState('');
  return (
    <div className="aws-modal-back" role="presentation">
      <div className="aws-modal" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        <div className="aws-modal-body">{children}</div>
        {confirmText && (
          <label className="aws-field">
            <span>
              To confirm, type <strong>{confirmText}</strong> in the field.
            </span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={confirmText} />
          </label>
        )}
        <div className="aws-modal-foot">
          <button type="button" className="link" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={danger ? 'danger' : 'primary'} disabled={busy || (!!confirmText && typed !== confirmText)} onClick={onConfirm}>
            {confirm}
          </button>
        </div>
      </div>
    </div>
  );
}

export function Field({ label, description, children, error }: { label: string; description?: ReactNode; children: ReactNode; error?: string }) {
  return (
    <label className="aws-field">
      <span>{label}</span>
      {description && <small className="muted">{description}</small>}
      {children}
      {error && <small className="aws-field-error">{error}</small>}
    </label>
  );
}

/** A policy or other JSON shown pretty. */
export const pretty = (v: unknown) => {
  try {
    return JSON.stringify(typeof v === 'string' ? JSON.parse(decodeURIComponent(v)) : v, null, 2);
  } catch {
    return String(v);
  }
};
