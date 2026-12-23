import { useEffect, useState, type ReactNode } from 'react';
import type { AmAlertRow, AmPage, AmSilenceRow } from '../../../../sim/obs/alertmanager/web';
import type { AppPageProps } from '../../Browser';
import './alertmanager.css';

/**
 * The Alert Routing console (simulated Alertmanager), drawn from the page models of `sim/obs/alertmanager/web.ts`.
 * Routes live in the fragment (`#/alerts`, `#/silences/new`), as in the real single-page app; buttons call
 * `/api/v2/...` the way its front end does.
 */
type Api = AppPageProps['api'];
type Of<P extends AmPage['page']> = Extract<AmPage, { page: P }>;

const NAV: [route: string, label: string][] = [
  ['/alerts', 'Alerts'],
  ['/silences', 'Silences'],
  ['/status', 'Status'],
];

const when = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC');
function ago(now: number, ms: number): string {
  const s = Math.round(Math.abs(now - ms) / 1000);
  const t = s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m` : s < 86400 ? `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m` : `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
  return ms <= now ? `${t} ago` : `in ${t}`;
}
const matcherText = (labels: Record<string, string>) => `{${Object.entries(labels).map(([k, v]) => `${k}="${v}"`).join(', ')}}`;
const errorOf = (r: { ok: boolean; data: unknown; error?: string }) => (typeof r.data === 'string' && r.data ? r.data.replace(/^"|"\s*$/g, '').replace(/\\"/g, '"') : (r.error ?? 'Request failed'));

export default function Alertmanager({ page: raw, url, navigate, api }: AppPageProps) {
  const p = raw as unknown as AmPage;
  const hash = decodeURIComponent(new URL(url).hash.replace(/^#/, '')) || '/alerts';
  const go = (route: string) => navigate(`#${route}`);
  const section = '/' + (hash.split(/[/?]/)[1] ?? 'alerts');
  return (
    <div className="am">
      <header className="am-top">
        <button type="button" className="am-brand" onClick={() => go('/alerts')}>
          Alert Routing
        </button>
        <nav aria-label="Alertmanager">
          {NAV.map(([route, label]) => (
            <button key={route} type="button" className={section === route ? 'active' : ''} aria-current={section === route ? 'page' : undefined} onClick={() => go(route)}>
              {label}
            </button>
          ))}
        </nav>
        <span className="am-spacer" />
        <button type="button" className="am-btn primary" onClick={() => go('/silences/new')}>
          New Silence
        </button>
      </header>
      <main className="am-main">
        {p.page === 'alerts' && <Alerts key={hash} p={p} go={go} />}
        {p.page === 'silences' && <Silences p={p} go={go} api={api} reload={() => navigate(url)} />}
        {p.page === 'silence-new' && <NewSilence key={hash} p={p} go={go} api={api} />}
        {p.page === 'silence' && <Silence p={p} go={go} api={api} reload={() => navigate(url)} />}
        {p.page === 'status' && <Status p={p} />}
        {p.page === 'not-found' && (
          <div className="am-card" role="alert">
            <h1>Not found</h1>
            <p>{p.what}</p>
          </div>
        )}
      </main>
    </div>
  );
}

function Chip({ children, onClick, title }: { children: ReactNode; onClick?: () => void; title?: string }) {
  return onClick ? (
    <button type="button" className="am-chip" title={title} onClick={onClick}>
      {children}
    </button>
  ) : (
    <span className="am-chip">{children}</span>
  );
}

// ---------------------------------------------------------------- alerts

function alertsRoute(o: { filter: string; receiver: string; silenced: boolean; inhibited: boolean }): string {
  const q = new URLSearchParams();
  q.set('silenced', String(o.silenced));
  q.set('inhibited', String(o.inhibited));
  q.set('active', 'true');
  if (o.filter.trim()) q.set('filter', o.filter.trim());
  if (o.receiver) q.set('receiver', o.receiver);
  return `/alerts?${q.toString()}`;
}

function Alerts({ p, go }: { p: Of<'alerts'>; go: (r: string) => void }) {
  const [filter, setFilter] = useState(p.filter);
  const opts = { filter: p.filter, receiver: p.receiver, silenced: p.silenced, inhibited: p.inhibited };
  const addLabel = (k: string, v: string) => {
    const inner = p.filter.trim().replace(/^\{|\}$/g, '').trim();
    go(alertsRoute({ ...opts, filter: `{${inner ? `${inner}, ` : ''}${k}="${v}"}` }));
  };
  const count = p.groups.reduce((n, g) => n + g.alerts.length, 0);
  return (
    <>
      <form
        className="am-filter"
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go(alertsRoute({ ...opts, filter }));
        }}
      >
        <label className="am-grow">
          <span className="am-sr">Filter</span>
          <input value={filter} placeholder='{alertname="NodeDown", severity=~"warn.*"}' spellCheck={false} autoCapitalize="off" onChange={(e) => setFilter(e.target.value)} />
        </label>
        <button type="submit" className="am-btn">
          Apply
        </button>
      </form>
      <div className="am-row am-options">
        <label>
          Receiver{' '}
          <select value={p.receiver} onChange={(e) => go(alertsRoute({ ...opts, receiver: e.target.value }))}>
            <option value="">All</option>
            {p.receivers.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label>
          <input type="checkbox" checked={p.silenced} onChange={(e) => go(alertsRoute({ ...opts, silenced: e.target.checked }))} /> Silenced
        </label>
        <label>
          <input type="checkbox" checked={p.inhibited} onChange={(e) => go(alertsRoute({ ...opts, inhibited: e.target.checked }))} /> Inhibited
        </label>
      </div>
      {p.error && (
        <p className="am-error" role="alert">
          {p.error}
        </p>
      )}
      {!p.error && !count && <p className="am-muted">No alerts found</p>}
      {p.groups.map((g) => (
        <section key={`${g.receiver}|${JSON.stringify(g.labels)}`} className="am-group" aria-label={`Group ${matcherText(g.labels)} for ${g.receiver}`}>
          <header className="am-row">
            {Object.entries(g.labels).map(([k, v]) => (
              <Chip key={k} onClick={() => addLabel(k, v)} title="Add to the filter">
                {k}="{v}"
              </Chip>
            ))}
            {!Object.keys(g.labels).length && <span className="am-muted">Not grouped</span>}
            <span className="am-receiver">receiver: {g.receiver}</span>
            <span className="am-muted">
              {g.alerts.length} alert{g.alerts.length === 1 ? '' : 's'}
            </span>
          </header>
          <ul className="am-alerts">
            {g.alerts.map((a) => (
              <AlertItem key={a.fp} a={a} now={p.now} addLabel={addLabel} go={go} />
            ))}
          </ul>
        </section>
      ))}
    </>
  );
}

function AlertItem({ a, now, addLabel, go }: { a: AmAlertRow; now: number; addLabel: (k: string, v: string) => void; go: (r: string) => void }) {
  const [info, setInfo] = useState(false);
  return (
    <li className="am-alert">
      <div className="am-row">
        <span className="am-time" title={when(a.startsAt)}>
          {when(a.startsAt).slice(11, 16)} · {ago(now, a.startsAt)}
        </span>
        <button type="button" className="am-btn small" aria-expanded={info} onClick={() => setInfo(!info)}>
          {info ? 'Hide info' : 'Info'}
        </button>
        <button type="button" className="am-btn small" onClick={() => go(`/silences/new?filter=${encodeURIComponent(matcherText(a.labels))}`)}>
          Silence
        </button>
        {a.silencedBy.map((id) => (
          <button key={id} type="button" className="am-badge muted" onClick={() => go(`/silences/${id}`)}>
            silenced
          </button>
        ))}
        {a.inhibitedBy.length > 0 && <span className="am-badge muted">inhibited</span>}
      </div>
      <div className="am-row am-labels">
        {Object.entries(a.labels).map(([k, v]) => (
          <Chip key={k} onClick={() => addLabel(k, v)} title="Add to the filter">
            {k}="{v}"
          </Chip>
        ))}
      </div>
      {info && (
        <dl className="am-annotations">
          {Object.entries(a.annotations).map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
          {a.generatorURL && (
            <div>
              <dt>Source</dt>
              <dd className="am-mono">{a.generatorURL}</dd>
            </div>
          )}
        </dl>
      )}
    </li>
  );
}

// ---------------------------------------------------------------- silences

function SilenceCard({ s, now, go, expire }: { s: AmSilenceRow; now: number; go: (r: string) => void; expire: (id: string) => void }) {
  return (
    <li className="am-silence">
      <div className="am-row">
        <span className="am-time">{s.state === 'expired' ? `Expired ${ago(now, s.endsAt)}` : s.state === 'pending' ? `Starts ${ago(now, s.startsAt)}` : `Ends ${ago(now, s.endsAt)}`}</span>
        <span className="am-spacer" />
        <button type="button" className="am-btn small" onClick={() => go(`/silences/${s.id}`)}>
          View
        </button>
        <button type="button" className="am-btn small" onClick={() => go(`/silences/new?from=${s.id}`)}>
          {s.state === 'expired' ? 'Recreate' : 'Edit'}
        </button>
        {s.state !== 'expired' && (
          <button type="button" className="am-btn small danger" onClick={() => expire(s.id)}>
            Expire
          </button>
        )}
      </div>
      <div className="am-row am-labels">
        {s.matchers.map((m) => (
          <Chip key={m}>{m}</Chip>
        ))}
      </div>
      <p className="am-muted small">
        {s.createdBy}: {s.comment} {s.state === 'active' && <>· {s.affected} affected alert{s.affected === 1 ? '' : 's'}</>}
      </p>
    </li>
  );
}

function useExpire(api: Api, reload: () => void) {
  const [error, setError] = useState('');
  const expire = (id: string) => {
    const r = api('DELETE', `/api/v2/silence/${id}`);
    if (!r.ok) setError(errorOf(r));
    else {
      setError('');
      reload();
    }
  };
  return { error, expire };
}

function Silences({ p, go, api, reload }: { p: Of<'silences'>; go: (r: string) => void; api: Api; reload: () => void }) {
  const [tab, setTab] = useState<AmSilenceRow['state']>('active');
  const { error, expire } = useExpire(api, reload);
  const list = p.silences.filter((s) => s.state === tab);
  const n = (st: AmSilenceRow['state']) => p.silences.filter((s) => s.state === st).length;
  return (
    <>
      <div className="am-tabs" role="tablist" aria-label="Silences">
        {(['active', 'pending', 'expired'] as const).map((st) => (
          <button key={st} type="button" role="tab" aria-selected={tab === st} className={tab === st ? 'active' : ''} onClick={() => setTab(st)}>
            {st[0].toUpperCase() + st.slice(1)} <span className="am-count">{n(st)}</span>
          </button>
        ))}
      </div>
      {error && (
        <p className="am-error" role="alert">
          {error}
        </p>
      )}
      {!list.length && <p className="am-muted">No {tab} silences</p>}
      <ul className="am-list">
        {list.map((s) => (
          <SilenceCard key={s.id} s={s} now={p.now} go={go} expire={expire} />
        ))}
      </ul>
    </>
  );
}

function Silence({ p, go, api, reload }: { p: Of<'silence'>; go: (r: string) => void; api: Api; reload: () => void }) {
  const s = p.silence;
  const { error, expire } = useExpire(api, reload);
  return (
    <div className="am-card">
      <div className="am-row">
        <h1>Silence</h1>
        <span className={`am-badge ${s.state}`}>{s.state}</span>
        <span className="am-spacer" />
        <button type="button" className="am-btn" onClick={() => go(`/silences/new?from=${s.id}`)}>
          {s.state === 'expired' ? 'Recreate' : 'Edit'}
        </button>
        {s.state !== 'expired' && (
          <button type="button" className="am-btn danger" onClick={() => expire(s.id)}>
            Expire
          </button>
        )}
      </div>
      {error && (
        <p className="am-error" role="alert">
          {error}
        </p>
      )}
      <dl className="am-facts">
        <dt>ID</dt>
        <dd className="am-mono">{s.id}</dd>
        <dt>Starts at</dt>
        <dd>{when(s.startsAt)}</dd>
        <dt>Ends at</dt>
        <dd>{when(s.endsAt)}</dd>
        <dt>Updated at</dt>
        <dd>{when(s.updatedAt)}</dd>
        <dt>Created by</dt>
        <dd>{s.createdBy}</dd>
        <dt>Comment</dt>
        <dd>{s.comment}</dd>
        <dt>Matchers</dt>
        <dd className="am-row">
          {s.matchers.map((m) => (
            <Chip key={m}>{m}</Chip>
          ))}
        </dd>
      </dl>
      <h2>Affected alerts</h2>
      {!p.alerts.length && <p className="am-muted">No affected alerts</p>}
      <ul className="am-alerts">
        {p.alerts.map((a) => (
          <li key={a.fp} className="am-alert am-row am-labels">
            {Object.entries(a.labels).map(([k, v]) => (
              <Chip key={k}>
                {k}="{v}"
              </Chip>
            ))}
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------- new silence

type Row = { name: string; op: string; value: string };
const OPS = ['=', '!=', '=~', '!~'];
function toRow(m: string): Row {
  const r = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*(=~|!~|!=|=)\s*"?(.*?)"?$/.exec(m.trim());
  return r ? { name: r[1], op: r[2], value: r[3].replace(/\\"/g, '"') } : { name: '', op: '=', value: '' };
}
function durationSeconds(d: string): number | undefined {
  const m = /^(?:(\d+)w)?(?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/.exec(d.trim());
  if (!m || !d.trim()) return undefined;
  const [w, dd, h, mm, s] = m.slice(1).map((x) => Number(x ?? 0));
  const total = (((w * 7 + dd) * 24 + h) * 60 + mm) * 60 + s;
  return total > 0 ? total : undefined;
}
const bodyMatchers = (rows: Row[]) => rows.filter((r) => r.name.trim()).map((r) => ({ name: r.name.trim(), value: r.value, isRegex: r.op.includes('~'), isEqual: !r.op.startsWith('!') }));

function NewSilence({ p, go, api }: { p: Of<'silence-new'>; go: (r: string) => void; api: Api }) {
  const [rows, setRows] = useState<Row[]>(p.matchers.length ? p.matchers.map(toRow) : [{ name: '', op: '=', value: '' }]);
  const [duration, setDuration] = useState(p.duration);
  const [createdBy, setCreatedBy] = useState(p.createdBy || p.user);
  const [comment, setComment] = useState(p.comment);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<{ labels: Record<string, string> }[] | null>(null);
  useEffect(() => setPreview(null), [rows]);
  const secs = durationSeconds(duration);
  const set = (i: number, patch: Partial<Row>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const filterQuery = () =>
    rows
      .filter((r) => r.name.trim())
      .map((r) => `filter=${encodeURIComponent(`${r.name.trim()}${r.op}"${r.value.replace(/"/g, '\\"')}"`)}`)
      .join('&');
  const doPreview = () => {
    const r = api('GET', `/api/v2/alerts?silenced=true&inhibited=true&active=true&${filterQuery()}`);
    if (!r.ok) return setError(errorOf(r));
    setError('');
    setPreview(r.data as { labels: Record<string, string> }[]);
  };
  const submit = () => {
    if (!secs) return setError(`Invalid duration "${duration}"`);
    const body = { ...(p.from ? { id: p.from } : {}), matchers: bodyMatchers(rows), startsAt: new Date(p.now).toISOString(), endsAt: new Date(p.now + secs * 1000).toISOString(), createdBy: createdBy.trim(), comment: comment.trim() };
    let r = api('POST', '/api/v2/silences', body);
    // A silence that already expired cannot be updated: recreating it makes a new one.
    if (!r.ok && p.from && r.status === 404) r = api('POST', '/api/v2/silences', { ...body, id: undefined });
    if (!r.ok) return setError(errorOf(r));
    go(`/silences/${(r.data as { silenceID: string }).silenceID}`);
  };
  return (
    <form
      className="am-card am-form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <h1>{p.from ? 'Edit Silence' : 'New Silence'}</h1>
      <div className="am-row">
        <label>
          Start <input value={when(p.now)} readOnly aria-readonly="true" />
        </label>
        <label>
          Duration <input value={duration} spellCheck={false} onChange={(e) => setDuration(e.target.value)} />
        </label>
        <label>
          End <input value={secs ? when(p.now + secs * 1000) : ''} readOnly aria-readonly="true" />
        </label>
      </div>
      <fieldset>
        <legend>Matchers</legend>
        <p className="am-muted small">Alerts affected by this silence: every matcher must match.</p>
        {rows.map((r, i) => (
          <div key={i} className="am-row am-matcher">
            <input aria-label={`Matcher ${i + 1} label`} placeholder="label" value={r.name} spellCheck={false} autoCapitalize="off" onChange={(e) => set(i, { name: e.target.value })} />
            <select aria-label={`Matcher ${i + 1} operator`} value={r.op} onChange={(e) => set(i, { op: e.target.value })}>
              {OPS.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
            <input aria-label={`Matcher ${i + 1} value`} placeholder="value" value={r.value} spellCheck={false} autoCapitalize="off" onChange={(e) => set(i, { value: e.target.value })} />
            <button type="button" className="am-btn small" aria-label={`Remove matcher ${i + 1}`} onClick={() => setRows(rows.filter((_, j) => j !== i))} disabled={rows.length === 1}>
              ×
            </button>
          </div>
        ))}
        <button type="button" className="am-btn small" onClick={() => setRows([...rows, { name: '', op: '=', value: '' }])}>
          Add matcher
        </button>
      </fieldset>
      <label className="am-block">
        Creator <input value={createdBy} onChange={(e) => setCreatedBy(e.target.value)} />
      </label>
      <label className="am-block">
        Comment <textarea rows={3} value={comment} onChange={(e) => setComment(e.target.value)} />
      </label>
      {error && (
        <p className="am-error" role="alert">
          {error}
        </p>
      )}
      <div className="am-row">
        <button type="button" className="am-btn" onClick={doPreview}>
          Preview Alerts
        </button>
        <button type="submit" className="am-btn primary">
          {p.from ? 'Update' : 'Create'}
        </button>
        <button type="button" className="am-btn" onClick={() => go('/silences')}>
          Cancel
        </button>
      </div>
      {preview && (
        <section className="am-preview" aria-label="Affected alerts">
          <h2>
            {preview.length} affected alert{preview.length === 1 ? '' : 's'}
          </h2>
          <ul className="am-alerts">
            {preview.map((a, i) => (
              <li key={i} className="am-alert am-row am-labels">
                {Object.entries(a.labels).map(([k, v]) => (
                  <Chip key={k}>
                    {k}="{v}"
                  </Chip>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}
    </form>
  );
}

// ---------------------------------------------------------------- status

function Status({ p }: { p: Of<'status'> }) {
  return (
    <>
      <div className="am-card">
        <h2>Status</h2>
        <dl className="am-facts">
          <dt>Uptime</dt>
          <dd>{when(p.uptime)}</dd>
        </dl>
      </div>
      <div className="am-card">
        <h2>Cluster Status</h2>
        <dl className="am-facts">
          <dt>Name</dt>
          <dd className="am-mono">{p.cluster}</dd>
          <dt>Status</dt>
          <dd>ready</dd>
          <dt>Peers</dt>
          <dd className="am-mono">{p.peers.join(', ')}</dd>
        </dl>
      </div>
      <div className="am-card">
        <h2>Version Information</h2>
        <dl className="am-facts">
          {Object.entries(p.versionInfo).map(([k, v]) => (
            <div key={k} className="am-contents">
              <dt>{k}</dt>
              <dd className="am-mono">{v}</dd>
            </div>
          ))}
        </dl>
      </div>
      <div className="am-card">
        <h2>Config</h2>
        <pre className="am-config">{p.config}</pre>
      </div>
    </>
  );
}
