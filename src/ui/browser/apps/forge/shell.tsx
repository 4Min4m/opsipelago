/** What the forge sites share around their pages: API calls with the page's token, notices, and live updates while CI runs. */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { AppPageProps } from '../../Browser';
import type { Ctx, FPage, Site } from './common';

const LIVE_LIMIT = 45; // polls (2 s of simulated time each) before live updates pause

interface Options {
  site: Site;
  headers: Record<string, string>;
  /** Something on the page still moves with the clock. */
  watching: boolean;
  /** A cheap read the poll makes while time passes. */
  ping: string;
  /** "Checks are running", said in the live bar. */
  running: string;
}

export function useSite({ page, url, navigate, api }: AppPageProps, { site, headers, watching, ping, running }: Options): { ctx: Ctx; liveBar: ReactNode; toasts: ReactNode } {
  const p = page as unknown as FPage;
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'error' | 'success' }[]>([]);
  const [live, setLive] = useState(true);
  const polls = useRef(0);
  const notify: Ctx['notify'] = (text, kind = 'error') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  };
  const call: Ctx['call'] = (method, path, body) => api(method, p.api + path, body, { headers });
  const ctx: Ctx = { p, site, url, navigate, call, notify, reload: () => navigate(url) };
  const path = new URL(url).pathname;

  useEffect(() => {
    polls.current = 0;
  }, [path]);
  useEffect(() => {
    if (!watching || !live || polls.current >= LIVE_LIMIT) return;
    const t = setTimeout(() => {
      polls.current += 1;
      api('GET', p.api + ping, undefined, { wait: 2, headers });
      navigate(url);
    }, 1200);
    return () => clearTimeout(t);
  });

  const paused = watching && (!live || polls.current >= LIVE_LIMIT);
  const liveBar = watching && (
    <div className="fg-live" role="status">
      {paused ? (
        <>
          Live updates paused.{' '}
          <button
            type="button"
            className="fg-btn small"
            onClick={() => {
              polls.current = 0;
              setLive(true);
              navigate(url);
            }}
          >
            Resume
          </button>
        </>
      ) : (
        <>
          <span className="fg-status warn spin" aria-hidden>
            ●
          </span>{' '}
          {running}: this page updates as they progress.{' '}
          <button type="button" className="fg-btn small" onClick={() => setLive(false)}>
            Pause
          </button>
        </>
      )}
    </div>
  );
  return {
    ctx,
    liveBar,
    toasts: (
      <div className="fg-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`fg-toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            {t.text}
          </div>
        ))}
      </div>
    ),
  };
}
