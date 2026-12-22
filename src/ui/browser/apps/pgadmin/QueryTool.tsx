import { useState } from 'react';
import { BASE, Dialog, errorOf, Grid, type Ctx, type Outcome, type PlanNode } from './common';

type OutTab = 'data' | 'messages' | 'explain' | 'history';

/** EXPLAIN as a tree of plan nodes ("Explain" tab, Graphical). */
function Plan({ node, top }: { node: PlanNode; top?: boolean }) {
  return (
    <li className={top ? 'pga-plan-root' : undefined}>
      <div className="pga-plan-node">
        <strong>{node.label}</strong>
        {node.detail.map((d) => (
          <span key={d} className="pga-plan-detail">
            {d}
          </span>
        ))}
      </div>
      {node.children.length > 0 && (
        <ul>
          {node.children.map((c, i) => (
            <Plan key={i} node={c} />
          ))}
        </ul>
      )}
    </li>
  );
}

const STATUS: Record<string, string> = { idle: 'Idle', 'in transaction': 'Transaction in progress', 'in error': 'Transaction aborted (in error)', lost: 'Connection lost' };

export function QueryTool({ ctx }: { ctx: Ctx }) {
  const conn = ctx.p.conn as { id: number; title: string; db: string; user: string; pid: number; autoCommit: boolean; autoRollback: boolean; status: string };
  const last = ctx.p.last as Outcome | undefined;
  const history = (ctx.p.history ?? []) as { sql: string; at: number; ok: boolean; ms: number }[];
  const [sql, setSql] = useState<string>(ctx.p.editor ?? '');
  const [tab, setTab] = useState<OutTab>(last?.plan ? 'explain' : last?.columns ? 'data' : 'messages');
  const [options, setOptions] = useState(false);
  const [closing, setClosing] = useState(false);
  const base = `${BASE}/sqleditor`;
  const run = (explain?: 'explain' | 'analyze') => {
    const r = ctx.call('POST', `${base}/query_tool_start/${conn.id}`, { sql, explain });
    if (!r.ok) return ctx.notify(errorOf(r));
    const o = (r.data as { data: Outcome }).data;
    setTab(o.plan ? 'explain' : o.ok && o.columns ? 'data' : 'messages');
  };
  const end = (commit: boolean) => {
    const r = ctx.call('POST', `${base}/${commit ? 'commit' : 'rollback'}/${conn.id}`);
    if (!r.ok) ctx.notify(errorOf(r));
    setTab('messages');
  };
  const close = (commit?: boolean) => {
    ctx.call('POST', `${base}/close/${conn.id}`, { commit: commit === true });
    ctx.go(`${BASE}/browser/`);
  };
  const busy = conn.status === 'in transaction' || conn.status === 'in error';
  const toggle = (what: 'auto_commit' | 'auto_rollback', on: boolean) => {
    const r = ctx.call('POST', `${base}/${what}/${conn.id}`, { on });
    if (!r.ok) ctx.notify(errorOf(r));
  };
  return (
    <div className="pga-qt">
      <div className="pga-qt-head">
        <h1 className="pga-qt-title">{conn.title}</h1>
        <span className={`pga-txn ${conn.status.replace(/ /g, '-')}`} role="status">
          {STATUS[conn.status] ?? conn.status}
        </span>
        <span className="pga-spacer" />
        <button type="button" className="pga-btn small" onClick={() => (busy ? setClosing(true) : close())}>
          Close Query Tool
        </button>
      </div>
      <div className="pga-toolbar" role="toolbar" aria-label="Query Tool">
        <button type="button" className="pga-btn primary" onClick={() => run()} title="Execute script (F5)">
          ▶ Execute script
        </button>
        <button type="button" className="pga-btn" onClick={() => run('explain')} title="Explain (F7)">
          Explain
        </button>
        <button type="button" className="pga-btn" onClick={() => run('analyze')} title="Explain Analyze (Shift+F7)">
          Explain Analyze
        </button>
        <span className="pga-sep" aria-hidden="true" />
        <button type="button" className="pga-btn" disabled={!busy} onClick={() => end(true)}>
          Commit
        </button>
        <button type="button" className="pga-btn" disabled={!busy} onClick={() => end(false)}>
          Rollback
        </button>
        <span className="pga-menu-wrap">
          <button type="button" className="pga-btn" aria-expanded={options} onClick={() => setOptions(!options)}>
            Execute options ▾
          </button>
          {options && (
            <div className="pga-menu" role="group" aria-label="Execute options">
              <label className="pga-check">
                <input type="checkbox" checked={conn.autoCommit} onChange={(e) => toggle('auto_commit', e.target.checked)} />
                Auto commit?
              </label>
              <label className="pga-check">
                <input type="checkbox" checked={conn.autoRollback} onChange={(e) => toggle('auto_rollback', e.target.checked)} />
                Auto rollback on error?
              </label>
            </div>
          )}
        </span>
      </div>
      <label className="pga-sr" htmlFor="pga-editor">
        Query
      </label>
      <textarea
        id="pga-editor"
        className="pga-editor"
        value={sql}
        spellCheck={false}
        autoCapitalize="off"
        rows={4}
        onChange={(e) => setSql(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'F5') {
            e.preventDefault();
            run();
          } else if (e.key === 'F7') {
            e.preventDefault();
            run(e.shiftKey ? 'analyze' : 'explain');
          }
        }}
      />
      <div className="pga-tabs" role="tablist" aria-label="Output">
        {(['data', 'messages', 'explain', 'history'] as OutTab[]).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t === 'data' ? 'Data Output' : t === 'messages' ? 'Messages' : t === 'explain' ? 'Explain' : 'Query History'}
          </button>
        ))}
      </div>
      <div className="pga-output" role="tabpanel" aria-label={tab === 'data' ? 'Data Output' : tab === 'messages' ? 'Messages' : tab === 'explain' ? 'Explain' : 'Query History'}>
        {tab === 'data' && (last?.ok && last.columns ? <Grid label="Data Output" columns={last.columns} rows={last.rows ?? []} /> : <p className="pga-muted">No data output. Execute a query to get output.</p>)}
        {tab === 'messages' && <pre className={`pga-messages${last && !last.ok ? ' error' : ''}`}>{last?.messages ?? ''}</pre>}
        {tab === 'explain' &&
          (last?.plan ? (
            <ul className="pga-plan" aria-label="Query plan">
              <Plan node={last.plan} top />
            </ul>
          ) : (
            <p className="pga-muted">Use Explain or Explain Analyze to see the plan.</p>
          ))}
        {tab === 'history' && (
          <ol className="pga-history">
            {history.map((h, i) => (
              <li key={i} className={h.ok ? '' : 'error'}>
                <button type="button" className="pga-link" onClick={() => setSql(h.sql)}>
                  <code>{h.sql}</code>
                </button>
                <span className="pga-muted small">
                  {new Date(h.at).toISOString().slice(11, 19)} · {h.ms} msec{h.ok ? '' : ' · error'}
                </span>
              </li>
            ))}
            {!history.length && <li className="pga-muted">No queries yet.</li>}
          </ol>
        )}
      </div>
      <footer className="pga-status">
        <span>
          {conn.db} as {conn.user} · PID {conn.pid}
        </span>
        <span>{last ? `${last.ok ? (last.rows ? `Total rows: ${last.rows.length} · ` : '') + 'Query complete' : 'Query failed'} ${last.ms} msec` : 'Ready'}</span>
      </footer>
      {closing && (
        <Dialog title="Commit transaction?" ok="Commit" onClose={() => setClosing(false)} onOk={() => close(true)}>
          <p>The current transaction is not committed to the database. Do you want to commit or rollback the transaction?</p>
          <button type="button" className="pga-btn danger" onClick={() => close(false)}>
            Rollback
          </button>
        </Dialog>
      )}
    </div>
  );
}
