import { useState } from 'react';
import { ago, BarChart, duration, Link, num, type Ctx, type RunRow } from './common';

const metricKey = (k: string) => `metrics.\`${k}\``;
const paramKey = (k: string) => `params.\`${k}\``;

/** An experiment: its runs as a table (params and metrics as columns) or as charts, with search, sort and selection. */
export function Experiment({ ctx }: { ctx: Ctx }) {
  const { p, go, query } = ctx;
  const e = p.experiment;
  const runs = p.runs as RunRow[];
  const [filter, setFilter] = useState<string>(p.filter);
  const [selected, setSelected] = useState<string[]>([]);
  const deleted = p.lifecycleFilter === 'Deleted';
  const route = (changes: Record<string, string | null>) => {
    const q = new URLSearchParams(query);
    for (const [k, v] of Object.entries(changes)) if (v === null || v === '') q.delete(k);
    else q.set(k, v);
    const s = q.toString();
    setSelected([]);
    go(`/experiments/${e.id}${s ? `?${s}` : ''}`);
  };
  const sortOptions: [string, string][] = [
    ['attributes.start_time', 'Created'],
    ['attributes.run_name', 'Run Name'],
    ...(p.metricKeys as string[]).map((k): [string, string] => [metricKey(k), `Metrics: ${k}`]),
    ...(p.paramKeys as string[]).map((k): [string, string] => [paramKey(k), `Params: ${k}`]),
  ];
  const toggle = (id: string) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const sortBy = (key: string) => route({ orderByKey: key, orderByAsc: p.orderByKey === key ? String(!p.orderByAsc) : 'false' });
  const arrow = (key: string) => (p.orderByKey === key ? (p.orderByAsc ? ' ↑' : ' ↓') : '');
  const ariaSort = (key: string) => (p.orderByKey === key ? (p.orderByAsc ? 'ascending' : 'descending') : undefined);
  const action = (path: 'runs/delete' | 'runs/restore') => {
    for (const id of selected) {
      const r = ctx.call('POST', path, { run_id: id });
      if (!r.ok) return ctx.notify(r.error ?? 'Request failed');
    }
    ctx.notify(`${selected.length} run${selected.length === 1 ? '' : 's'} ${path === 'runs/delete' ? 'deleted' : 'restored'}.`, 'success');
    setSelected([]);
    go(ctx.route);
  };

  return (
    <>
      <div className="mf-head">
        <h1>{e.name}</h1>
        <p className="mf-muted small">
          Experiment ID: <code>{e.id}</code> · Artifact Location: <code>{e.artifactLocation}</code>
        </p>
      </div>
      <form
        className="mf-toolbar"
        role="search"
        onSubmit={(ev) => {
          ev.preventDefault();
          route({ searchFilter: filter.trim() });
        }}
      >
        <input className="mf-search" aria-label="Search runs" placeholder='metrics.rmse < 1 and params.model = "tree"' value={filter} spellCheck={false} autoCapitalize="off" onChange={(ev) => setFilter(ev.target.value)} />
        <button type="submit" className="mf-btn">
          Search
        </button>
        <label className="mf-select">
          Sort
          <select value={p.orderByKey} onChange={(ev) => route({ orderByKey: ev.target.value, orderByAsc: 'false' })}>
            {sortOptions.map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="mf-select">
          State
          <select value={p.lifecycleFilter} onChange={(ev) => route({ lifecycleFilter: ev.target.value === 'Deleted' ? 'Deleted' : null })}>
            <option value="Active">Active</option>
            <option value="Deleted">Deleted</option>
          </select>
        </label>
        <div className="mf-seg" role="group" aria-label="View">
          <button type="button" aria-pressed={p.view === 'table'} onClick={() => route({ compareRunsMode: null })}>
            Table
          </button>
          <button type="button" aria-pressed={p.view === 'chart'} onClick={() => route({ compareRunsMode: 'CHART' })}>
            Chart
          </button>
        </div>
      </form>
      {p.error && (
        <p className="mf-alert" role="alert">
          {p.error}
        </p>
      )}
      <div className="mf-row mf-actions" aria-live="polite">
        <span className="mf-muted small">
          {selected.length ? `${selected.length} selected` : `${runs.length} matching run${runs.length === 1 ? '' : 's'}`}
        </span>
        {selected.length >= 2 && (
          <button type="button" className="mf-btn primary" onClick={() => go(`/compare-runs?runs=${encodeURIComponent(JSON.stringify(selected))}&experiments=${encodeURIComponent(JSON.stringify([e.id]))}`)}>
            Compare
          </button>
        )}
        {selected.length > 0 &&
          (deleted ? (
            <button type="button" className="mf-btn" onClick={() => action('runs/restore')}>
              Restore
            </button>
          ) : (
            <button type="button" className="mf-btn danger" onClick={() => action('runs/delete')}>
              Delete
            </button>
          ))}
      </div>
      {!runs.length && !p.error ? (
        <div className="mf-empty">
          {p.total ? 'No runs match the search filter.' : deleted ? 'No deleted runs.' : (
            <>
              No runs logged yet. Log one with <code>mlflow.start_run()</code> and a tracking URI pointing here.
            </>
          )}
        </div>
      ) : p.view === 'chart' ? (
        <div className="mf-charts">
          {(p.metricKeys as string[]).map((k) => (
            <BarChart key={k} title={k} bars={runs.filter((r) => r.metrics[k] !== undefined).map((r) => ({ label: r.name, value: r.metrics[k] }))} />
          ))}
        </div>
      ) : (
        runs.length > 0 && (
          <div className="mf-table-wrap">
            <table className="mf-table">
              <caption className="mf-sr">Runs of {e.name}</caption>
              <thead>
                <tr>
                  <th scope="col">
                    <input type="checkbox" aria-label="Select all runs" checked={selected.length === runs.length} onChange={() => setSelected(selected.length === runs.length ? [] : runs.map((r) => r.id))} />
                  </th>
                  <th scope="col" aria-sort={ariaSort('attributes.run_name')}>
                    <button type="button" className="mf-th" onClick={() => sortBy('attributes.run_name')}>
                      Run Name{arrow('attributes.run_name')}
                    </button>
                  </th>
                  <th scope="col" aria-sort={ariaSort('attributes.start_time')}>
                    <button type="button" className="mf-th" onClick={() => sortBy('attributes.start_time')}>
                      Created{arrow('attributes.start_time')}
                    </button>
                  </th>
                  <th scope="col">Duration</th>
                  <th scope="col">Source</th>
                  <th scope="col">Models</th>
                  {(p.metricKeys as string[]).map((k) => (
                    <th scope="col" key={`m-${k}`} className="mf-num" aria-sort={ariaSort(metricKey(k))}>
                      <button type="button" className="mf-th" onClick={() => sortBy(metricKey(k))}>
                        <span className="mf-col-kind">Metric</span> {k}
                        {arrow(metricKey(k))}
                      </button>
                    </th>
                  ))}
                  {(p.paramKeys as string[]).map((k) => (
                    <th scope="col" key={`p-${k}`} aria-sort={ariaSort(paramKey(k))}>
                      <button type="button" className="mf-th" onClick={() => sortBy(paramKey(k))}>
                        <span className="mf-col-kind">Param</span> {k}
                        {arrow(paramKey(k))}
                      </button>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id} className={selected.includes(r.id) ? 'selected' : undefined}>
                    <td>
                      <input type="checkbox" aria-label={`Select ${r.name}`} checked={selected.includes(r.id)} onChange={() => toggle(r.id)} />
                    </td>
                    <th scope="row">
                      <span className={`mf-dot ${r.status.toLowerCase()}`} role="img" aria-label={r.status} title={r.status} />
                      <Link onClick={() => go(`/experiments/${e.id}/runs/${r.id}`)}>{r.name}</Link>
                    </th>
                    <td title={new Date(r.created).toISOString()}>{ago(p.now, r.created)}</td>
                    <td>{duration(r.duration)}</td>
                    <td>
                      <code>{r.source}</code>
                    </td>
                    <td>
                      {r.models.length
                        ? r.models.map((m) => (
                            <Link key={`${m.name}${m.version}`} onClick={() => go(`/models/${encodeURIComponent(m.name)}/versions/${m.version}`)}>
                              {m.name} v{m.version}
                            </Link>
                          ))
                        : r.loggedModels.length
                          ? <span className="mf-muted">{r.loggedModels.join(', ')}</span>
                          : '-'}
                    </td>
                    {(p.metricKeys as string[]).map((k) => (
                      <td key={`m-${k}`} className="mf-num">
                        {num(r.metrics[k])}
                      </td>
                    ))}
                    {(p.paramKeys as string[]).map((k) => (
                      <td key={`p-${k}`}>{r.params[k] ?? '-'}</td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </>
  );
}

/** Compare runs: params, metrics and tags side by side (differences marked), and a chart per metric. */
export function Compare({ ctx }: { ctx: Ctx }) {
  const { p, go } = ctx;
  const runs = p.runs as RunRow[];
  const [onlyDiff, setOnlyDiff] = useState(false);
  const exp = p.experiments[0];
  const differs = (vals: (string | number | undefined)[]) => new Set(vals.map(String)).size > 1;
  const section = (title: string, keys: string[], pick: (r: RunRow, k: string) => string | number | undefined, fmt = (v: string | number | undefined) => (v === undefined ? '-' : String(v))) => {
    const shown = keys.filter((k) => !onlyDiff || differs(runs.map((r) => pick(r, k))));
    return (
      <section className="mf-section" aria-label={title}>
        <h2>{title}</h2>
        {!shown.length ? (
          <p className="mf-muted">{keys.length ? 'No differences.' : `No ${title.toLowerCase()}.`}</p>
        ) : (
          <div className="mf-table-wrap">
            <table className="mf-table mf-compare">
              <thead>
                <tr>
                  <th scope="col">{title.replace(/s$/, '')}</th>
                  {runs.map((r) => (
                    <th scope="col" key={r.id}>
                      {r.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((k) => {
                  const vals = runs.map((r) => pick(r, k));
                  const diff = differs(vals);
                  return (
                    <tr key={k} className={diff ? 'diff' : undefined}>
                      <th scope="row">
                        {k}
                        {diff && <span className="mf-sr"> (differs)</span>}
                      </th>
                      {vals.map((v, i) => (
                        <td key={runs[i].id} className={typeof v === 'number' ? 'mf-num' : undefined}>
                          {fmt(v)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    );
  };
  if (runs.length < 2)
    return (
      <div className="mf-empty">
        Select at least two runs to compare.{' '}
        {exp && <Link onClick={() => go(`/experiments/${exp.id}`)}>Back to {exp.name}</Link>}
      </div>
    );
  return (
    <>
      <div className="mf-head">
        <h1>Comparing {runs.length} Runs</h1>
        {exp && (
          <p className="mf-muted small">
            Experiment: <Link onClick={() => go(`/experiments/${exp.id}`)}>{exp.name}</Link>
          </p>
        )}
      </div>
      <section className="mf-section" aria-label="Run details">
        <div className="mf-table-wrap">
          <table className="mf-table mf-compare">
            <thead>
              <tr>
                <th scope="col">Run</th>
                {runs.map((r) => (
                  <th scope="col" key={r.id}>
                    <Link onClick={() => go(`/experiments/${exp?.id}/runs/${r.id}`)}>{r.name}</Link>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              <tr>
                <th scope="row">Run ID</th>
                {runs.map((r) => (
                  <td key={r.id}>
                    <code>{r.id.slice(0, 8)}</code>
                  </td>
                ))}
              </tr>
              <tr>
                <th scope="row">Start Time</th>
                {runs.map((r) => (
                  <td key={r.id}>{ago(p.now, r.created)}</td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </section>
      <label className="mf-check">
        <input type="checkbox" checked={onlyDiff} onChange={() => setOnlyDiff(!onlyDiff)} /> Show diff only
      </label>
      {section('Parameters', p.paramKeys, (r, k) => r.params[k])}
      {section('Metrics', p.metricKeys, (r, k) => r.metrics[k], (v) => (typeof v === 'number' ? num(v) : '-'))}
      {section('Tags', p.tagKeys, (r, k) => r.tags[k])}
      <section className="mf-section" aria-label="Metric charts">
        <h2>Charts</h2>
        <p className="mf-muted small">One bar per run for each metric's last value. (Parallel coordinates and scatter plots are not simulated.)</p>
        <div className="mf-charts">
          {(p.metricKeys as string[]).map((k) => (
            <BarChart key={k} title={k} bars={runs.filter((r) => r.metrics[k] !== undefined).map((r) => ({ label: r.name, value: r.metrics[k] }))} />
          ))}
        </div>
      </section>
    </>
  );
}
