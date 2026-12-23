import { useState, type FormEvent, type ReactNode } from 'react';
import type { KafkaUiPage } from '../../../../sim/kafka/ui/pages';
import type { AppPageProps } from '../../Browser';

export type Of<P extends KafkaUiPage['page']> = Extract<KafkaUiPage, { page: P }>;

export interface Ctx {
  p: KafkaUiPage;
  /** `/ui/clusters/<name>`: the pages of the open cluster. */
  root: string;
  go: (to: string) => void;
  /** Call `/api/clusters/<name><path>`; an error becomes a toast. Reloads the page unless `then` leads elsewhere. */
  save: (method: string, path: string, body: unknown, done: string, then?: string) => string | undefined;
}

export const num = (n: number) => n.toLocaleString('en-US');
export function size(b: number): string {
  return b < 1024 ? `${b} Bytes` : b < 1024 * 1024 ? `${(b / 1024).toFixed(1)} KB` : `${(b / 1024 / 1024).toFixed(1)} MB`;
}
export const when = (ms: number) => new Date(ms).toISOString().replace('T', ' ').slice(0, 19);
export const enc = encodeURIComponent;

export function Button({ children, kind = '', ...rest }: { children: ReactNode; kind?: string } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`ku-btn ${kind}`} {...rest}>
      {children}
    </button>
  );
}

export function Link({ to, go, children }: { to: string; go: (t: string) => void; children: ReactNode }) {
  return (
    <button type="button" className="ku-link" onClick={() => go(to)}>
      {children}
    </button>
  );
}

/** A row of figures over a page, like "Broker Count 3 · URP 0". `tone` colours a figure that needs attention. */
export function Metrics({ items, label }: { label: string; items: [name: string, value: ReactNode, tone?: 'bad' | 'warn' | 'good'][] }) {
  return (
    <dl className="ku-metrics" aria-label={label}>
      {items.map(([name, value, tone]) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd className={tone}>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Table({ label, head, children, empty }: { label: string; head: string[]; children: ReactNode; empty?: string }) {
  return (
    <div className="ku-table" tabIndex={0} role="region" aria-label={`${label}, scrollable`}>
      <table aria-label={label}>
        <thead>
          <tr>
            {head.map((h) => (
              <th key={h} scope="col">
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {children}
          {empty && (
            <tr>
              <td colSpan={head.length} className="ku-muted">
                {empty}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

export function State({ state }: { state: string }) {
  return <span className={`ku-badge ${state === 'STABLE' || state === 'online' ? 'good' : state === 'offline' ? 'bad' : ''}`}>{state}</span>;
}

export function Lag({ n }: { n: number | null }) {
  return n === null ? <span className="ku-muted">N/A</span> : <span className={n > 100 ? 'ku-bad' : ''}>{num(n)}</span>;
}

/** Search box of the lists; the filter is part of the address (`?q=`). */
export function Search({ value, label, onSearch }: { value: string; label: string; onSearch: (q: string) => void }) {
  const [q, setQ] = useState(value);
  return (
    <form
      role="search"
      className="ku-search"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSearch(q.trim());
      }}
    >
      <input aria-label={label} placeholder={label} value={q} spellCheck={false} autoCapitalize="off" onChange={(e) => setQ(e.target.value)} />
      <Button type="submit">Search</Button>
    </form>
  );
}

/** Asks before something that can't be undone. */
export function Confirm({ title, children, onYes, onNo, yes = 'Confirm' }: { title: string; children: ReactNode; yes?: string; onYes: () => void; onNo: () => void }) {
  return (
    <div className="ku-confirm" role="alertdialog" aria-label={title}>
      <strong>{title}</strong>
      <p>{children}</p>
      <div className="ku-row">
        <Button kind="danger" autoFocus onClick={onYes}>
          {yes}
        </Button>
        <Button onClick={onNo}>Cancel</Button>
      </div>
    </div>
  );
}

export type Api = AppPageProps['api'];
