import type { ReactNode } from 'react';
import type { ApiResult } from '../../../../sim/browser';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page models pgAdmin sends (see `sim/pgadmin/pages.ts`). */
export interface PPage {
  app: 'pgadmin';
  title: string;
  page: string;
  version: string;
  user?: string;
  [key: string]: any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface TreeServer {
  id: number;
  name: string;
  group: string;
  connected: boolean;
  databases?: { name: string; tables: string[] }[];
  roles?: { name: string; login: boolean }[];
}

export interface PlanNode {
  label: string;
  detail: string[];
  children: PlanNode[];
}

export interface Outcome {
  sql: string;
  ms: number;
  ok: boolean;
  columns?: string[];
  rows?: (string | null)[][];
  messages: string;
  plan?: PlanNode;
  lost?: boolean;
}

export interface Ctx {
  p: PPage;
  /** Open a pgAdmin address (`/pgadmin4/browser/?node=server/1`). */
  go: (to: string) => void;
  /** A call to pgAdmin's JSON endpoints under /pgadmin4; the page reloads after it. */
  call: (method: string, path: string, body?: unknown) => ApiResult;
  /** A call that only reads (the SQL a dialog will run): no simulated time passes, nothing reloads. */
  peek: (path: string, body?: unknown) => ApiResult;
  notify: (text: string, kind?: 'error' | 'success') => void;
  /** Open a dialog from the menus. */
  open: (d: DialogName) => void;
}

export type DialogName = 'register' | 'role' | 'grant' | null;

export const BASE = '/pgadmin4';

/** pgAdmin's answers carry `errormsg` on failure and `info`/`data` on success. */
export function errorOf(r: ApiResult): string {
  const d = r.data as { errormsg?: string } | null;
  return d?.errormsg || ('error' in r ? r.error : '') || 'Request failed';
}

export function dataOf<T>(r: ApiResult): T {
  return (r.data as { data: T }).data;
}

export const nodeUrl = (node: string, tab?: string) => `${BASE}/browser/?node=${node}${tab ? `&tab=${tab}` : ''}`;

/** A modal dialog with a primary action, as pgAdmin's object dialogs are (Close / Save). */
export function Dialog({ title, children, ok, onOk, onClose, disabled, wide }: { title: string; children: ReactNode; ok: string; onOk: () => void; onClose: () => void; disabled?: boolean; wide?: boolean }) {
  return (
    <div className="pga-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className={`pga-modal${wide ? ' wide' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled) onOk();
        }}
      >
        <h2>{title}</h2>
        <div className="pga-modal-body">{children}</div>
        <footer className="pga-row pga-end">
          <button type="button" className="pga-btn" onClick={onClose}>
            Close
          </button>
          <button type="submit" className="pga-btn primary" disabled={disabled}>
            {ok}
          </button>
        </footer>
      </form>
    </div>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="pga-field">
      <span>{label}</span>
      {children}
    </label>
  );
}

/** A yes/no switch, as pgAdmin's dialogs draw booleans. */
export function Switch({ label, on, onChange }: { label: string; on: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="pga-switch">
      <input type="checkbox" role="switch" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

/** Rows of [label, value] as a properties grid. */
export function Properties({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="pga-props">
      {rows.map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

/** A results grid (Data Output, the Dashboard's tables). */
export function Grid({ columns, rows, label, actions }: { columns: string[]; rows: (string | null)[][]; label: string; actions?: (row: (string | null)[], i: number) => ReactNode }) {
  return (
    <div className="pga-grid-wrap">
      <table className="pga-grid" aria-label={label}>
        <thead>
          <tr>
            {actions && <th scope="col" className="pga-sr-col">Actions</th>}
            <th scope="col" className="pga-rownum" aria-label="Row" />
            {columns.map((c, i) => (
              <th key={`${c}-${i}`} scope="col">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {actions && <td className="pga-actions">{actions(r, i)}</td>}
              <th scope="row" className="pga-rownum">
                {i + 1}
              </th>
              {r.map((v, j) => (
                <td key={j} className={v === null ? 'pga-null' : undefined}>
                  {v === null ? '[null]' : v}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
