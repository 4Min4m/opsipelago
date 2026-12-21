import { useState } from 'react';
import type { TraceRow, TraceView as TraceModel } from '../../../../sim/grafana/tempo';

/** Service colours: the design's island tokens, in a fixed order. */
const SERVICE_COLORS = ['var(--dq-island-cloud)', 'var(--dq-island-devops)', 'var(--dq-island-ml)', 'var(--dq-island-sre)', 'var(--dq-island-platform)', 'var(--dq-island-linux)', 'var(--dq-island-devsecops)'];
const colorOf = (services: string[], s: string) => SERVICE_COLORS[Math.max(0, services.indexOf(s)) % SERVICE_COLORS.length];

/** Grafana's duration text: µs, ms, s. */
export function fmtMs(ms: number): string {
  if (ms < 1) return `${Math.round(ms * 1000)}μs`;
  if (ms < 1000) return `${Number(ms.toFixed(ms < 10 ? 2 : 1))}ms`;
  return `${Number((ms / 1000).toFixed(2))}s`;
}
const fmtTime = (t: number) => new Date(t).toISOString().replace('T', ' ').slice(0, 19);

/** The Search builder: a service, a span name, a minimum duration and a status become a TraceQL query. */
export function TraceSearch({ names, onUse }: { names: { services: string[]; names: string[] }; onUse: (q: string) => void }) {
  const [service, setService] = useState('');
  const [name, setName] = useState('');
  const [min, setMin] = useState('');
  const [status, setStatus] = useState('');
  const parts = [service && `resource.service.name="${service}"`, name && `name="${name}"`, min.trim() && `duration>${min.trim()}`, status && `status=${status}`].filter(Boolean);
  const q = `{${parts.join(' && ')}}`;
  return (
    <section className="graf-labelbrowser graf-tracesearch" aria-label="Search builder">
      <div className="graf-tracesearch-row">
        <label>
          Service name
          <select value={service} onChange={(e) => setService(e.target.value)}>
            <option value="">any</option>
            {names.services.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Span name
          <select value={name} onChange={(e) => setName(e.target.value)}>
            <option value="">any</option>
            {names.names.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <label>
          Duration more than
          <input value={min} placeholder="e.g. 500ms" size={8} onChange={(e) => setMin(e.target.value)} />
        </label>
        <label>
          Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">any</option>
            <option>error</option>
            <option>ok</option>
            <option>unset</option>
          </select>
        </label>
      </div>
      <p className="mono graf-selector" aria-label="TraceQL query">
        {q}
      </p>
      <button type="button" className="primary" onClick={() => onUse(q)}>
        Run query
      </button>
    </section>
  );
}

/** Search results: one row per trace (newest first) with the spans that matched. */
export function TraceTable({ rows, open }: { rows: TraceRow[]; open: (id: string) => void }) {
  const [shown, setShown] = useState<Record<string, boolean>>({});
  if (!rows.length) return <p className="graf-nodata">No data</p>;
  return (
    <section className="graf-panel">
      <header className="graf-panel-head">
        <h4>Table - Traces</h4>
      </header>
      <div className="graf-panel-body graf-scroll">
        <table className="graf-table graf-tracetable">
          <thead>
            <tr>
              <th aria-label="Show spans" />
              <th>Trace ID</th>
              <th>Start time</th>
              <th>Service</th>
              <th>Name</th>
              <th>Duration</th>
            </tr>
          </thead>
          <tbody>
            {rows.flatMap((r) => [
              <tr key={r.traceID}>
                <td>
                  <button type="button" className="link" aria-expanded={!!shown[r.traceID]} aria-label={`Matched spans of ${r.traceID}`} onClick={() => setShown({ ...shown, [r.traceID]: !shown[r.traceID] })}>
                    {shown[r.traceID] ? '▾' : '▸'}
                  </button>
                </td>
                <td>
                  <button type="button" className="link mono" onClick={() => open(r.traceID)}>
                    {r.traceID}
                  </button>
                </td>
                <td className="mono">{fmtTime(r.start)}</td>
                <td>{r.rootService}</td>
                <td>{r.rootName}</td>
                <td className="mono">{fmtMs(r.durationMs)}</td>
              </tr>,
              shown[r.traceID] ? (
                <tr key={`${r.traceID}-spans`} className="graf-tracetable-spans">
                  <td />
                  <td colSpan={5}>
                    <p className="muted">
                      {r.matched} matched span{r.matched === 1 ? '' : 's'}
                      {r.matched > r.spans.length ? ` (showing ${r.spans.length})` : ''}
                    </p>
                    <ul>
                      {r.spans.map((s) => (
                        <li key={s.spanID}>
                          <strong>{s.service}</strong> {s.name} <span className="mono">{fmtMs(s.durationMs)}</span>
                          {s.attrs.map(([k, v]) => (
                            <span key={k} className="graf-tag mono">
                              {k}={v}
                            </span>
                          ))}
                        </li>
                      ))}
                    </ul>
                  </td>
                </tr>
              ) : null,
            ])}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** The trace view: a header, then every span as a row of the waterfall; a row opens its details. */
export function TraceWaterfall({ trace }: { trace: TraceModel }) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const total = Math.max(trace.durationMs, 0.001);
  const ticks = [0, 0.5, 1];
  return (
    <section className="graf-panel graf-trace" aria-label="Trace view">
      <header className="graf-trace-head">
        <h4>
          <strong>{trace.rootService}:</strong> {trace.rootName} <span className="mono muted">{trace.traceID.slice(0, 7)}</span>
        </h4>
        <dl>
          <dt>Start time</dt>
          <dd className="mono">{fmtTime(trace.start)}</dd>
          <dt>Duration</dt>
          <dd className="mono">{fmtMs(trace.durationMs)}</dd>
          <dt>Services</dt>
          <dd>{trace.services.length}</dd>
          <dt>Depth</dt>
          <dd>{trace.depth}</dd>
          <dt>Total spans</dt>
          <dd>{trace.spans.length}</dd>
        </dl>
      </header>
      <div className="graf-wf" role="table" aria-label="Spans">
        <div className="graf-wf-row graf-wf-ticks" role="row">
          <div className="graf-wf-name" role="columnheader">
            Service &amp; Operation
          </div>
          <div className="graf-wf-track" role="columnheader">
            {ticks.map((f) => (
              <span key={f} style={{ left: `${f * 100}%`, transform: f === 0 ? 'none' : f === 1 ? 'translateX(-100%)' : undefined }}>
                {fmtMs(total * f)}
              </span>
            ))}
          </div>
          <div className="graf-wf-dur" role="columnheader">
            Duration
          </div>
        </div>
        {trace.spans.map((s) => {
          const c = colorOf(trace.services, s.service);
          const isOpen = !!open[s.spanID];
          return (
            <div key={s.spanID} role="rowgroup">
              <div className={`graf-wf-row${s.status === 'error' ? ' error' : ''}`} role="row">
                <div className="graf-wf-name" role="cell" style={{ paddingLeft: `${4 + s.depth * 12}px`, borderLeftColor: c }}>
                  <button type="button" className="link" aria-expanded={isOpen} onClick={() => setOpen({ ...open, [s.spanID]: !isOpen })}>
                    {s.status === 'error' && <span className="graf-wf-err" aria-label="error">!</span>}
                    <strong>{s.service}</strong> <span className="muted">{s.name}</span>
                  </button>
                </div>
                <div className="graf-wf-track" role="cell">
                  <span className="graf-wf-bar" style={{ left: `${(s.offset / total) * 100}%`, width: `${Math.max(0.4, (s.durationMs / total) * 100)}%`, background: c }} />
                </div>
                <div className="graf-wf-dur mono" role="cell">
                  {fmtMs(s.durationMs)}
                </div>
              </div>
              {isOpen && (
                <div className="graf-wf-detail" role="row">
                  <div role="cell">
                    <p>
                      <strong>{s.name}</strong> <span className="muted">Service: {s.service} · Duration: {fmtMs(s.durationMs)} · Start Time: {fmtMs(s.offset)} · Kind: {s.kind} · Status: {s.status}</span>
                    </p>
                    {s.error && <p className="graf-error">Status message: {s.error}</p>}
                    <AttrTable title="Span attributes" rows={s.attrs} />
                    <AttrTable title="Resource attributes" rows={s.resource} />
                    <p className="muted mono">SpanID: {s.spanID}</p>
                  </div>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </section>
  );
}

function AttrTable({ title, rows }: { title: string; rows: [string, string][] }) {
  if (!rows.length) return null;
  return (
    <>
      <h5>{title}</h5>
      <table className="graf-table graf-attrs">
        <tbody>
          {rows.map(([k, v]) => (
            <tr key={k}>
              <th className="mono">{k}</th>
              <td className="mono">{v}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
