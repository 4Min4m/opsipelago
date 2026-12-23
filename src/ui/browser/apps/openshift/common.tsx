import { useState, type ReactNode } from 'react';
import type { ApiResult } from '../../../../sim/browser';
import type { ApiOpts } from '../../Browser';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page models of the console and the OAuth server (see `sim/openshift/console/`). */
export type OcpPage = Record<string, any> & { page: string; title: string };
/* eslint-enable @typescript-eslint/no-explicit-any */

export type Tone = 'ok' | 'warn' | 'error' | 'info';
export type Cell = string | { text: string; link?: string; href?: string; tone?: Tone };
export interface Row {
  name: string;
  namespace?: string;
  link?: string;
  cells: Cell[];
}

export interface Ctx {
  p: OcpPage;
  url: string;
  navigate: (to: string) => void;
  api: (method: string, path: string, body?: unknown, opts?: ApiOpts) => ApiResult;
  notify: (text: string, kind?: 'error' | 'success') => void;
}

/** One write to the Kubernetes API: a toast with the server's own message when it is refused. */
export function send(ctx: Ctx, method: string, path: string, body?: unknown): boolean {
  const r = ctx.api(method, path, body);
  if (!r.ok) ctx.notify(r.error);
  return r.ok;
}

export const patchJson = (path: string) => `${path}?patchType=json`;
export const MARK: Record<Tone, string> = { ok: '✔', warn: '◌', error: '✖', info: 'ℹ' };

export function Status({ tone, children }: { tone?: Tone; children: ReactNode }) {
  return (
    <span className={`ocp-status ${tone ?? ''}`}>
      {tone && <i aria-hidden>{MARK[tone]}</i>} {children}
    </span>
  );
}

export function Link({ ctx, to, children }: { ctx: Ctx; to?: string; children: ReactNode }) {
  if (!to) return <>{children}</>;
  return (
    <button type="button" className="ocp-link" onClick={() => ctx.navigate(to)}>
      {children}
    </button>
  );
}

function CellView({ ctx, c }: { ctx: Ctx; c: Cell }) {
  if (typeof c === 'string') return <>{c}</>;
  const inner = <Link ctx={ctx} to={c.href ?? c.link}>{c.text}{c.href ? ' ↗' : ''}</Link>;
  return c.tone ? <Status tone={c.tone}>{inner}</Status> : inner;
}

const BADGE: Record<string, string> = { Project: 'PR', Pod: 'P', Deployment: 'D', StatefulSet: 'SS', DaemonSet: 'DS', ReplicaSet: 'RS', Service: 'S', Route: 'RT', Secret: 'S', ConfigMap: 'CM', Node: 'N', User: 'U', Group: 'G', RoleBinding: 'RB', ClusterRoleBinding: 'CRB', Role: 'R', ClusterRole: 'CR', ServiceAccount: 'SA', Namespace: 'NS', Job: 'J', CronJob: 'CJ', ImageStream: 'IS', ClusterOperator: 'CO', PersistentVolumeClaim: 'PVC', PersistentVolume: 'PV', StorageClass: 'SC', Ingress: 'I', NetworkPolicy: 'NP', BuildConfig: 'BC', Build: 'B', Pipeline: 'PL', PipelineRun: 'PLR', Task: 'T', TaskRun: 'TR', MachineConfig: 'MC', MachineConfigPool: 'MCP', FileIntegrity: 'FI', FileIntegrityNodeStatus: 'FNS' };

/** The short round label in front of a resource's name. */
export function Kind({ kind }: { kind: string }) {
  return (
    <abbr className="ocp-kind" title={kind} aria-hidden>
      {BADGE[kind] ?? kind.replace(/[a-z]/g, '')}
    </abbr>
  );
}

export function Table({ ctx, head, rows, kind, empty }: { ctx: Ctx; head: string[]; rows: Row[]; kind?: string; empty: string }) {
  if (!rows.length) return <p className="ocp-empty">{empty}</p>;
  const ns = head[1] === 'Namespace';
  return (
    <div className="ocp-table-wrap">
      <table className="ocp-table">
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={`${r.namespace ?? ''}/${r.name}`}>
              <td>
                {kind && <Kind kind={kind} />} <Link ctx={ctx} to={r.link}>{r.name}</Link>
              </td>
              {ns && <td>{r.namespace ? <Link ctx={ctx} to={`/k8s/cluster/projects/${r.namespace}`}>{r.namespace}</Link> : 'All namespaces'}</td>}
              {r.cells.map((c, i) => (
                <td key={i}>
                  <CellView ctx={ctx} c={c} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Card({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="ocp-card">
      <h2>{title}</h2>
      {children}
    </section>
  );
}

export function Alert({ tone, title, children }: { tone: Tone; title: string; children?: ReactNode }) {
  return (
    <div className={`ocp-alert ${tone}`} role={tone === 'error' ? 'alert' : 'status'}>
      <strong>
        <i aria-hidden>{MARK[tone]}</i> {title}
      </strong>
      {children && <div>{children}</div>}
    </div>
  );
}

export function Field({ label, help, children }: { label: string; help?: string; children: ReactNode }) {
  return (
    <label className="ocp-field">
      <span>{label}</span>
      {children}
      {help && <small>{help}</small>}
    </label>
  );
}

export function Text({ label, value, set, help, placeholder, type = 'text' }: { label: string; value: string; set: (v: string) => void; help?: string; placeholder?: string; type?: string }) {
  return (
    <Field label={label} help={help}>
      <input aria-label={label} type={type} value={value} placeholder={placeholder} onChange={(e) => set(e.target.value)} spellCheck={false} autoCapitalize="off" autoComplete="off" />
    </Field>
  );
}

export function Pick({ label, value, set, options, help }: { label: string; value: string; set: (v: string) => void; options: (string | [string, string])[]; help?: string }) {
  return (
    <Field label={label} help={help}>
      <select aria-label={label} value={value} onChange={(e) => set(e.target.value)}>
        {options.map((o) => {
          const [v, t] = Array.isArray(o) ? o : [o, o];
          return (
            <option key={v} value={v}>
              {t}
            </option>
          );
        })}
      </select>
    </Field>
  );
}

export function Check({ label, value, set, help }: { label: string; value: boolean; set: (v: boolean) => void; help?: string }) {
  return (
    <div className="ocp-field">
      <label className="ocp-check">
        <input type="checkbox" checked={value} onChange={(e) => set(e.target.checked)} /> {label}
      </label>
      {help && <small>{help}</small>}
    </div>
  );
}

export function Dialog({ title, onClose, children, submit, danger, onSubmit, disabled }: { title: string; onClose: () => void; children: ReactNode; submit: string; danger?: boolean; onSubmit: () => void; disabled?: boolean }) {
  return (
    <div className="ocp-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()} onKeyDown={(e) => e.key === 'Escape' && onClose()}>
      <form
        className="ocp-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled) onSubmit();
        }}
      >
        <h2>{title}</h2>
        {children}
        <div className="ocp-actions">
          <button type="submit" className={`ocp-btn ${danger ? 'danger' : 'primary'}`} disabled={disabled}>
            {submit}
          </button>
          <button type="button" className="ocp-btn plain" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
}

/** A button that opens a list of actions. */
export function Menu({ label, name, items, className = 'ocp-btn' }: { label: ReactNode; name: string; items: { text: string; run: () => void; danger?: boolean }[]; className?: string }) {
  const [open, setOpen] = useState(false);
  if (!items.length) return null;
  return (
    <div className="ocp-menu" onKeyDown={(e) => e.key === 'Escape' && setOpen(false)} onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setOpen(false)}>
      <button type="button" className={className} aria-haspopup="menu" aria-expanded={open} aria-label={name} onClick={() => setOpen(!open)}>
        {label}
      </button>
      {open && (
        <div role="menu" className="ocp-menu-list">
          {items.map((i) => (
            <button
              key={i.text}
              type="button"
              role="menuitem"
              className={i.danger ? 'danger' : ''}
              // Safari doesn't focus a clicked button: keep the menu open until the click arrives.
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                setOpen(false);
                i.run();
              }}
            >
              {i.text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function PairList({ pairs, children }: { pairs: [string, string][]; children?: ReactNode }) {
  return (
    <dl className="ocp-meta">
      {pairs.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v || '-'}</dd>
        </div>
      ))}
      {children}
    </dl>
  );
}

export interface EventRow {
  type: string;
  reason: string;
  message: string;
  count: number;
  age: string;
  source: string;
  kind: string;
  name: string;
  namespace?: string;
  link?: string;
}

export function Events({ ctx, events }: { ctx: Ctx; events: EventRow[] }) {
  if (!events.length) return <p className="ocp-empty">No events</p>;
  return (
    <ul className="ocp-events">
      {events.map((e, i) => (
        <li key={i} className={e.type === 'Warning' ? 'warn' : ''}>
          <div>
            <Kind kind={e.kind} /> <Link ctx={ctx} to={e.link}>{e.name}</Link>
            <span className="ocp-muted">
              {e.age} ago{e.count > 1 ? ` · ${e.count} times` : ''}
            </span>
          </div>
          <small className="ocp-muted">Generated from {e.source}</small>
          <p>
            {e.type === 'Warning' && <strong>{e.reason}: </strong>}
            {e.message}
          </p>
        </li>
      ))}
    </ul>
  );
}
