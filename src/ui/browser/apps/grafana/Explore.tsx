import { useEffect, useMemo, useState } from 'react';
import { selectorOf } from '../../../../sim/grafana/logrows';
import { QUICK_RANGES } from '../../../../sim/grafana/units';
import { LinePlot } from '../../../views/LinePlot';
import { dsLabel, Notice, type Ctx, type Of } from './common';
import { LogsView, VolumeChart } from './ExploreLogs';
import { TraceSearch, TraceTable, TraceWaterfall } from './ExploreTraces';
import { PanelView } from './PanelView';

/**
 * Explore: one query against a data source; for Loki a label browser, the logs volume and the lines; for Tempo a
 * search builder, the traces a TraceQL query matches, and the trace view of one trace (its id as the query).
 */
export function Explore({ p, ctx }: { p: Of<'explore'>; ctx: Ctx }) {
  const [expr, setExpr] = useState(p.expr);
  const [browser, setBrowser] = useState(false);
  useEffect(() => setExpr(p.expr), [p.expr]);
  const ds = p.datasources.find((d) => d.uid === p.ds);
  const go = (patch: { ds?: string; expr?: string; from?: string }) => {
    const q = new URLSearchParams({ ds: patch.ds ?? p.ds ?? '', expr: patch.expr ?? expr, from: patch.from ?? p.time.from, to: 'now' });
    ctx.navigate(`/explore?${q}`);
  };
  return (
    <div className="graf-page">
      <div className="graf-toolbar">
        <h2>Explore</h2>
        <select aria-label="Data source" value={p.ds ?? ''} onChange={(e) => go({ ds: e.target.value, expr: '' })}>
          {!ds && <option value="">No data source</option>}
          {p.datasources.map((d) => (
            <option key={d.uid} value={d.uid}>
              {dsLabel(d)}
            </option>
          ))}
        </select>
        <span className="graf-spacer" />
        <select aria-label="Time range" value={QUICK_RANGES.some(([f]) => f === p.time.from) ? p.time.from : ''} onChange={(e) => go({ from: e.target.value })}>
          {!QUICK_RANGES.some(([f]) => f === p.time.from) && <option value="">{p.time.label}</option>}
          {QUICK_RANGES.map(([f, l]) => (
            <option key={f} value={f}>
              {l}
            </option>
          ))}
        </select>
      </div>
      {!ds ? (
        <Notice kind="info">Add a Prometheus, Loki or Tempo data source in Connections → Data sources first.</Notice>
      ) : (
        <>
          {(ds.type === 'loki' || ds.type === 'tempo') && (
            <div className="graf-explore-tools">
              <button type="button" aria-expanded={browser} onClick={() => setBrowser(!browser)}>
                {ds.type === 'tempo' ? 'Search builder' : 'Label browser'} {browser ? '▴' : '▾'}
              </button>
            </div>
          )}
          {ds.type === 'tempo' && browser && p.tempo && (
            <TraceSearch
              names={p.tempo}
              onUse={(q) => {
                setBrowser(false);
                go({ expr: q });
              }}
            />
          )}
          {ds.type === 'loki' && browser && (
            <LabelBrowser
              ctx={ctx}
              uid={ds.uid}
              time={p.time}
              onUse={(sel, run) => {
                setBrowser(false);
                if (run) go({ expr: sel });
                else setExpr(sel);
              }}
            />
          )}
          <form
            className="graf-explore-q"
            onSubmit={(e) => {
              e.preventDefault();
              go({});
            }}
          >
            <textarea
              aria-label="Query"
              className="mono"
              rows={2}
              spellCheck={false}
              value={expr}
              placeholder={ds.type === 'loki' ? '{app="checkout"} |= "error"' : ds.type === 'tempo' ? 'Enter a TraceQL query or trace ID: { resource.service.name = "checkout" && status = error }' : 'rate(http_requests_total[5m])'}
              onChange={(e) => setExpr(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && e.shiftKey) {
                  e.preventDefault();
                  go({});
                }
              }}
            />
            <button type="submit" className="primary">
              Run query
            </button>
          </form>
        </>
      )}
      {p.traceError && <Notice kind="error">{p.traceError}</Notice>}
      {p.trace && <TraceWaterfall key={p.trace.traceID} trace={p.trace} />}
      {p.traces && (p.traces.error ? <Notice kind="error">{p.traces.error}</Notice> : <TraceTable key={p.expr} rows={p.traces.rows} open={(id) => go({ expr: id })} />)}
      {p.data &&
        (p.data.error ? (
          <Notice kind="error">{p.data.error}</Notice>
        ) : p.data.logs ? (
          <>
            {p.volume && (
              <section className="graf-panel">
                <header className="graf-panel-head">
                  <h4>Logs volume</h4>
                </header>
                <div className="graf-panel-body">
                  <VolumeChart v={p.volume} from={p.time.fromMs} to={p.time.toMs} />
                </div>
              </section>
            )}
            <LogsView key={p.expr} logs={p.data.logs} lineLimit={p.lineLimit} expr={p.expr} run={(e) => go({ expr: e })} />
          </>
        ) : (
          <>
            <section className="graf-panel">
              <header className="graf-panel-head">
                <h4>Graph</h4>
              </header>
              <div className="graf-panel-body">
                {p.data.series.length ? <LinePlot data={{ series: p.data.series.slice(0, 8).map((s) => ({ label: s.name, points: s.points })), hidden: Math.max(0, p.data.series.length - 8) }} end={p.time.toMs / 1000} range={(p.time.toMs - p.time.fromMs) / 1000} label={`Graph of ${p.expr}`} /> : <p className="graf-nodata">No data</p>}
              </div>
            </section>
            <PanelView panel={{ id: 2, type: 'table', title: 'Table', gridPos: { x: 0, y: 0, w: 24, h: 6 } }} data={p.data} time={p.time} />
          </>
        ))}
    </div>
  );
}

/**
 * The Loki label browser: label names seen in the time range, then the values of the chosen labels (each
 * list narrowed by what is chosen in the others, through the resource API), building a stream selector.
 */
function LabelBrowser({ ctx, uid, time, onUse }: { ctx: Ctx; uid: string; time: { fromMs: number; toMs: number }; onUse: (selector: string, run: boolean) => void }) {
  const [names, setNames] = useState<string[]>([]);
  const [chosen, setChosen] = useState<Record<string, string[]>>({});
  const [search, setSearch] = useState('');
  const range = `start=${time.fromMs}000000&end=${time.toMs}000000`;
  const res = (path: string) => ctx.api('GET', `/api/datasources/uid/${uid}/resources/${path}${path.includes('?') ? '&' : '?'}${range}`, undefined, { read: true });
  const all = useMemo(() => {
    const r = res('labels');
    return r.ok ? { list: ((r.data as string[]) ?? []).filter((n) => !n.startsWith('__')).sort() } : { list: [] as string[], error: r.error };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uid, range]);
  const values = useMemo(
    () =>
      Object.fromEntries(
        names.map((n) => {
          const others = Object.fromEntries(Object.entries(chosen).filter(([k]) => k !== n));
          const scope = Object.values(others).some((v) => v.length) ? `?query=${encodeURIComponent(selectorOf(others))}` : '';
          const r = res(`label/${encodeURIComponent(n)}/values${scope}`);
          return [n, r.ok ? ((r.data as string[]) ?? []) : []];
        }),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [names.join(','), JSON.stringify(chosen), uid, range],
  );
  const selector = selectorOf(chosen);
  const empty = selector === '{}';
  return (
    <section className="graf-labelbrowser" aria-label="Label browser">
      <h4>1. Select labels to search in</h4>
      {all.error && <p className="graf-error">{all.error}</p>}
      {!all.error && !all.list.length && <p className="muted">No labels found in the selected time range.</p>}
      <div className="graf-chips">
        {all.list.map((n) => (
          <button
            key={n}
            type="button"
            aria-pressed={names.includes(n)}
            className={names.includes(n) ? 'on' : ''}
            onClick={() => {
              if (names.includes(n)) {
                setNames(names.filter((x) => x !== n));
                const rest = { ...chosen };
                delete rest[n];
                setChosen(rest);
              } else setNames([...names, n]);
            }}
          >
            {n}
          </button>
        ))}
      </div>
      {names.length > 0 && (
        <>
          <h4>2. Find values for the selected labels</h4>
          <input aria-label="Search label values" placeholder="Search label values" value={search} onChange={(e) => setSearch(e.target.value)} />
          <div className="graf-labelcols">
            {names.map((n) => (
              <div key={n} className="graf-labelcol">
                <strong className="mono">{n}</strong> <span className="muted">({values[n]?.length ?? 0})</span>
                <ul>
                  {(values[n] ?? [])
                    .filter((v) => v.toLowerCase().includes(search.toLowerCase()))
                    .map((v) => {
                      const on = chosen[n]?.includes(v) ?? false;
                      return (
                        <li key={v}>
                          <button type="button" aria-pressed={on} className={on ? 'on' : ''} onClick={() => setChosen({ ...chosen, [n]: on ? chosen[n].filter((x) => x !== v) : [...(chosen[n] ?? []), v] })}>
                            {v}
                          </button>
                        </li>
                      );
                    })}
                </ul>
              </div>
            ))}
          </div>
        </>
      )}
      <h4>3. Resulting selector</h4>
      <p className="mono graf-selector" aria-label="Resulting selector">
        {selector}
      </p>
      <div className="graf-row">
        <button type="button" className="primary" disabled={empty} onClick={() => onUse(selector, true)}>
          Show logs
        </button>
        <button type="button" disabled={empty} onClick={() => onUse(selector, false)}>
          Use query
        </button>
        <button
          type="button"
          onClick={() => {
            setNames([]);
            setChosen({});
            setSearch('');
          }}
        >
          Clear
        </button>
      </div>
    </section>
  );
}
