import { useState, type ReactNode } from 'react';
import type { ApiResult } from '../../../../sim/browser';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** The page models the tracking server sends (see `sim/ml/web.ts`). */
export interface MPage {
  app: 'mlflow';
  title: string;
  page: string;
  nav: 'experiments' | 'models';
  mlflowVersion: string;
  now: number;
  [key: string]: any;
}
/* eslint-enable @typescript-eslint/no-explicit-any */

export interface RunRow {
  id: string;
  name: string;
  created: number;
  duration: number;
  user: string;
  status: string;
  source: string;
  lifecycle: string;
  models: { name: string; version: number }[];
  loggedModels: string[];
  params: Record<string, string>;
  metrics: Record<string, number>;
  tags: Record<string, string>;
}

export interface Ctx {
  p: MPage;
  /** Open a route of the single-page app (`/models/churn`). */
  go: (route: string) => void;
  /** The current route and its query (from the fragment). */
  route: string;
  query: URLSearchParams;
  /** A call to `/ajax-api/2.0/mlflow/<path>`, as the real front end makes; reloads the page on success. */
  call: (method: string, path: string, body?: unknown) => ApiResult;
  notify: (text: string, kind?: 'error' | 'success') => void;
}

/** "2 minutes ago", as the runs table shows it. */
export function ago(now: number, at: number): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 60) return s <= 1 ? 'just now' : `${s} seconds ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return m === 1 ? '1 minute ago' : `${m} minutes ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return h === 1 ? '1 hour ago' : `${h} hours ago`;
  const d = Math.floor(h / 24);
  return d === 1 ? '1 day ago' : `${d} days ago`;
}

export const stamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);

/** "2.4s", "1.2min". */
export const duration = (ms: number) => (ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : `${(ms / 60_000).toFixed(1)}min`);

/** Metrics the way the UI prints them: up to 4 significant decimals. */
export const num = (v: number | undefined) => (v === undefined ? '-' : Number.isInteger(v) ? String(v) : String(Number(v.toPrecision(4))));

export function Link({ onClick, children, label }: { onClick: () => void; children: ReactNode; label?: string }) {
  return (
    <button type="button" className="mf-link" aria-label={label} onClick={onClick}>
      {children}
    </button>
  );
}

/** A modal dialog with a primary action, as the UI's forms are. */
export function Dialog({ title, children, ok, onOk, onClose, disabled, danger }: { title: string; children: ReactNode; ok: string; onOk: () => void; onClose: () => void; disabled?: boolean; danger?: boolean }) {
  return (
    <div className="mf-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <form
        className="mf-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (!disabled) onOk();
        }}
      >
        <h2>{title}</h2>
        <div className="mf-modal-body">{children}</div>
        <footer className="mf-row mf-end">
          <button type="button" className="mf-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={`mf-btn ${danger ? 'danger' : 'primary'}`} disabled={disabled}>
            {ok}
          </button>
        </footer>
      </form>
    </div>
  );
}

/** Tags as chips with a remove button, and an "Add" form (key, value). */
export function Tags({ tags, onAdd, onRemove, what }: { tags: Record<string, string>; onAdd: (k: string, v: string) => boolean; onRemove: (k: string) => void; what: string }) {
  const [adding, setAdding] = useState(false);
  const [k, setK] = useState('');
  const [v, setV] = useState('');
  return (
    <div className="mf-tags">
      {Object.entries(tags).map(([key, value]) => (
        <span className="mf-chip" key={key}>
          <code>
            {key}: {value}
          </code>
          <button type="button" aria-label={`Remove tag ${key}`} onClick={() => onRemove(key)}>
            ×
          </button>
        </span>
      ))}
      {!Object.keys(tags).length && <span className="mf-muted">No tags</span>}
      <button type="button" className="mf-btn small" onClick={() => setAdding(true)}>
        Add tag
      </button>
      {adding && (
        <Dialog
          title={`Add tag to ${what}`}
          ok="Save tags"
          disabled={!k.trim()}
          onClose={() => setAdding(false)}
          onOk={() => {
            if (onAdd(k.trim(), v)) {
              setAdding(false);
              setK('');
              setV('');
            }
          }}
        >
          <label className="mf-field">
            Key
            <input value={k} autoFocus spellCheck={false} autoCapitalize="off" onChange={(e) => setK(e.target.value)} />
          </label>
          <label className="mf-field">
            Value
            <input value={v} spellCheck={false} autoCapitalize="off" onChange={(e) => setV(e.target.value)} />
          </label>
        </Dialog>
      )}
    </div>
  );
}

/** A description with an Edit button that opens a text area. */
export function Description({ text, onSave, what }: { text: string; onSave: (t: string) => boolean; what: string }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  return (
    <section className="mf-section" aria-label="Description">
      <h3 className="mf-row">
        Description
        <button
          type="button"
          className="mf-btn small"
          onClick={() => {
            setDraft(text);
            setEditing(true);
          }}
        >
          Edit
        </button>
      </h3>
      {editing ? (
        <div className="mf-desc-edit">
          <textarea aria-label={`Description of ${what}`} value={draft} rows={3} onChange={(e) => setDraft(e.target.value)} />
          <div className="mf-row">
            <button type="button" className="mf-btn primary" onClick={() => onSave(draft) && setEditing(false)}>
              Save
            </button>
            <button type="button" className="mf-btn" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </div>
      ) : text ? (
        <p className="mf-desc">{text}</p>
      ) : (
        <p className="mf-muted">None</p>
      )}
    </section>
  );
}

/** A small SVG chart: bars per run (one metric) or points (x, y). Colours come from tokens. */
export function BarChart({ title, bars }: { title: string; bars: { label: string; value: number }[] }) {
  const max = Math.max(...bars.map((b) => b.value), 0) || 1;
  const h = 22 * bars.length + 8;
  return (
    <figure className="mf-chart" aria-label={`${title} by run`}>
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 320 ${h}`} role="img" aria-label={bars.map((b) => `${b.label}: ${num(b.value)}`).join(', ')}>
        {bars.map((b, i) => (
          <g key={b.label} transform={`translate(0 ${4 + i * 22})`}>
            <text x="0" y="13" className="mf-chart-label">
              {b.label.length > 16 ? b.label.slice(0, 15) + '…' : b.label}
            </text>
            <rect x="120" y="2" height="14" width={Math.max(1, (b.value / max) * 150)} className="mf-chart-bar" />
            <text x={124 + (b.value / max) * 150} y="13" className="mf-chart-value">
              {num(b.value)}
            </text>
          </g>
        ))}
      </svg>
    </figure>
  );
}
