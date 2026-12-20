import { useEffect } from 'react';
import { ago, duration, Link, Notice, Status, Title, type Ctx } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const RESULT_TEXT: Record<string, string> = { SUCCESS: 'Success', FAILURE: 'Failed', UNSTABLE: 'Unstable', ABORTED: 'Aborted', NOT_BUILT: 'Not built' };
const STAGE_TEXT: Record<string, string> = { SUCCESS: 'Success', FAILED: 'Failed', UNSTABLE: 'Unstable', ABORTED: 'Aborted', SKIPPED: 'Skipped', NOT_EXECUTED: 'Not executed', IN_PROGRESS: 'In progress' };

/** A build: result, cause, revision, parameters, stages and artifacts. */
export function Build({ ctx }: { ctx: Ctx }) {
  const b = ctx.p.build as Any;
  return (
    <>
      <Title status={b.result} building={b.building}>
        #{b.number}
      </Title>
      <p className="jk-muted">
        {b.waiting ? (
          <>Waiting in the queue: {b.waiting}</>
        ) : b.building ? (
          <>Started {ago(ctx.p, b.startedAt)} ago · running for {duration(b.durationMs)}</>
        ) : (
          <>
            {RESULT_TEXT[b.result] ?? b.result} · started {ago(ctx.p, b.startedAt)} ago · took {duration(b.durationMs)}
            {b.node && <> on {b.node === 'built-in' ? 'the built-in node' : b.node}</>}
          </>
        )}
      </p>
      <ul className="jk-facts">
        <li>{b.cause}</li>
        {b.sha && (
          <li>
            Revision: <code>{b.sha}</code>
            {b.branch && (
              <>
                {' '}
                (<code>{b.branch}</code>)
              </>
            )}
          </li>
        )}
      </ul>
      {Object.keys(b.params).length > 0 && (
        <>
          <h2 className="jk-h2">Parameters</h2>
          <dl className="jk-dl">
            {Object.entries(b.params as Record<string, string>).map(([k, v]) => (
              <div key={k}>
                <dt>{k}</dt>
                <dd>
                  <code>{(b.paramDefs as Any[]).find((d) => d.name === k)?.type === 'password' ? '••••••' : v}</code>
                </dd>
              </div>
            ))}
          </dl>
        </>
      )}
      <h2 className="jk-h2">Stages</h2>
      {b.stages.length ? (
        <ul className="jk-stage-list">
          {(b.stages as Any[]).map((s, i) => (
            <li key={i} className={s.parent ? 'nested' : ''}>
              <Status of={s.status === 'FAILED' ? 'FAILURE' : s.status === 'SKIPPED' || s.status === 'NOT_EXECUTED' ? 'notbuilt' : s.status} building={s.status === 'IN_PROGRESS'} size="s" />
              <span className="strong">{s.name}</span>
              <span className="jk-muted small">
                {STAGE_TEXT[s.status] ?? s.status}
                {s.status !== 'SKIPPED' && s.status !== 'NOT_EXECUTED' && <> · {duration(s.durationMs)}</>}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="jk-muted">No stages ran. The console output says why.</p>
      )}
      {b.artifacts.length > 0 && (
        <>
          <h2 className="jk-h2">Build Artifacts</h2>
          <ul className="jk-facts">
            {(b.artifacts as string[]).map((a) => (
              <li key={a}>
                <Link ctx={ctx} to={`${b.href}artifact/${a}`}>
                  {a}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        <Link ctx={ctx} to={`${b.href}console`} className="strong">
          Console Output
        </Link>
      </p>
    </>
  );
}

/** Console Output: the build's log as Jenkins prints it (the `[Pipeline]` lines dimmed). */
export function Console({ ctx }: { ctx: Ctx }) {
  const b = ctx.p.build as Any;
  const lines = ctx.p.lines as string[];
  const hash = decodeURIComponent(new URL(ctx.url).hash.replace(/^#stage-/, ''));
  const start = (ctx.p.stageLines as { name: string; line: number }[]).find((s) => s.name === hash)?.line;
  useEffect(() => {
    // Scroll the log box only: scrollIntoView would also move the page and the browser's address bar out of sight.
    const line = start === undefined ? null : document.getElementById(`jk-line-${start}`);
    const box = line?.parentElement;
    if (line && box) box.scrollTop = line.offsetTop - box.offsetTop - 8;
  }, [start]);
  return (
    <>
      <Title status={b.result} building={b.building}>
        Console Output
      </Title>
      {b.waiting && <Notice kind="warning">Still waiting to schedule task: {b.waiting}</Notice>}
      <p className="jk-row">
        <Link ctx={ctx} to={ctx.p.rawHref}>
          View as plain text
        </Link>
      </p>
      <pre className="jk-console" aria-label="Console output">
        {lines.map((l, i) => (
          <span key={i} id={`jk-line-${i}`} className={`${l.startsWith('[Pipeline]') ? 'pipe' : ''}${start === i ? ' target' : ''}${/^(ERROR|Finished: (FAILURE|ABORTED))/.test(l) ? ' err' : /^Finished: SUCCESS/.test(l) ? ' ok' : /^Finished: UNSTABLE|^Warning:/.test(l) ? ' warn' : ''}`}>
            {l + '\n'}
          </span>
        ))}
        {b.building && !b.waiting && <span className="jk-muted">◔ the build is still running…</span>}
      </pre>
    </>
  );
}
