import { Suspense, useEffect, useMemo, useState, type ComponentType } from 'react';
import { apiCall, bookmarks, browse, normaliseUrl, type ApiResult, type BrowseResult, type WebPage } from '../../sim/browser';
import type { SimState } from '../../sim/state';
import { ConsoleFooter, ConsoleTitle } from '../SimulatedLabel';
import '../views/console.css';
import './browser.css';
import { lazyChunk } from '../chunk';

/** What an app's page renderer receives. */
export interface AppPageProps {
  page: WebPage;
  url: string;
  /** Open another address; relative ones resolve against the current page. */
  navigate: (to: string) => void;
  /**
   * Call the app's HTTP API with the browser's cookies (JSON body). Anything but GET changes the machine, unless
   * `read`. `wait` lets that many seconds of simulated time pass first (a live UI watching a rollout).
   */
  api: (method: string, path: string, body?: unknown, opts?: ApiOpts) => ApiResult;
}

/** `headers`: what the page's script adds to the request itself (Vault's X-Vault-Token). */
export type ApiOpts = { read?: boolean; wait?: number; headers?: Record<string, string> };

/** Renderers by app id, loaded the first time one of their pages is shown. */
const RENDERERS: Record<string, ComponentType<AppPageProps>> = {
  prometheus: lazyChunk(() => import('./apps/Prometheus')),
  grafana: lazyChunk(() => import('./apps/grafana')),
  'aws-console': lazyChunk(() => import('./apps/aws')),
  argocd: lazyChunk(() => import('./apps/argocd')),
  headlamp: lazyChunk(() => import('./apps/headlamp')),
  'openshift-console': lazyChunk(() => import('./apps/openshift')),
  vault: lazyChunk(() => import('./apps/vault')),
  forge: lazyChunk(() => import('./apps/forge')),
  gitlab: lazyChunk(() => import('./apps/gitlab')),
  jenkins: lazyChunk(() => import('./apps/jenkins')),
  mlflow: lazyChunk(() => import('./apps/mlflow')),
  alertmanager: lazyChunk(() => import('./apps/alertmanager')),
  pgadmin: lazyChunk(() => import('./apps/pgadmin')),
  'kafka-ui': lazyChunk(() => import('./apps/kafka-ui')),
};

interface Props {
  state: SimState;
  /** Changes after every command: the page is fetched again, like a reload. */
  tick: number;
  /** Called after the page changed the machine (saved something): missions re-check. */
  onChange?: () => void;
}

/** A small web browser on the simulated network: address bar, history, bookmarks of running web apps. */
export default function Browser({ state, tick, onChange }: Props) {
  const marks = bookmarks(state);
  const [history, setHistory] = useState<string[]>(() => [marks[0]?.url ?? 'http://localhost/']);
  const [index, setIndex] = useState(0);
  const [reloads, setReloads] = useState(0);
  const url = history[index];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const result = useMemo(() => browse(state, url), [state, url, tick, reloads]);
  const [draft, setDraft] = useState(result.url);
  useEffect(() => setDraft(result.url), [result.url]);
  // Like a real browser, a page reached through redirects stays at its final URL: reloading it (or the re-fetch after
  // a command or a click) must not follow the old redirects again from the start.
  useEffect(() => {
    if (result.url !== url) setHistory((h) => h.map((u, i) => (i === index ? result.url : u)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result.url]);

  const navigate = (to: string) => {
    let next: string;
    try {
      next = /^[a-z][a-z0-9+.-]*:\/\//i.test(to) || !/^[/?#]/.test(to) ? normaliseUrl(to) : new URL(to, result.url).toString();
    } catch {
      next = normaliseUrl(to);
    }
    if (next === url) {
      setReloads((r) => r + 1);
      return;
    }
    setHistory([...history.slice(0, index + 1), next]);
    setIndex(index + 1);
  };

  const api = (method: string, path: string, body?: unknown, opts: ApiOpts = {}): ApiResult => {
    if (opts.wait) state.clock += opts.wait * 1000;
    const r = apiCall(state, result.url, method, path, body, opts.headers);
    if (method.toUpperCase() !== 'GET' && !opts.read) {
      state.clock += 1000; // like a command: the click takes a second of simulated time
      onChange?.();
    } else if (opts.wait) onChange?.();
    return r;
  };

  const app = result.kind === 'page' ? result.page.app : undefined;

  return (
    <div className="browser">
      <form
        className="browser-bar"
        onSubmit={(e) => {
          e.preventDefault();
          if (draft.trim()) navigate(draft.trim());
        }}
      >
        <button type="button" aria-label="Back" disabled={index === 0} onClick={() => setIndex(index - 1)}>
          ←
        </button>
        <button type="button" aria-label="Forward" disabled={index >= history.length - 1} onClick={() => setIndex(index + 1)}>
          →
        </button>
        <button type="button" aria-label="Reload" onClick={() => setReloads((r) => r + 1)}>
          ⟳
        </button>
        <input aria-label="Address" value={draft} onChange={(e) => setDraft(e.target.value)} spellCheck={false} autoCapitalize="off" />
        <button type="submit" className="primary">
          Go
        </button>
      </form>
      {marks.length > 0 && (
        <nav className="browser-marks" aria-label="Bookmarks">
          {marks.map((m) => (
            <button key={m.url} type="button" onClick={() => navigate(m.url)}>
              <span aria-hidden>{m.icon}</span> {m.title}
            </button>
          ))}
        </nav>
      )}
      {/* Every page says it is simulated: an app's page names the console and its owner, anything else is the browser's. */}
      <ConsoleTitle id={app} fallback="Browser (simulated)" />
      <div className="browser-page">
        <Content result={result} navigate={navigate} api={api} />
      </div>
      {app && <ConsoleFooter id={app} />}
    </div>
  );
}

function Content({ result, navigate, api }: { result: BrowseResult; navigate: (to: string) => void; api: AppPageProps['api'] }) {
  switch (result.kind) {
    case 'error':
      return (
        <div className="browser-error" role="alert">
          <div className="browser-error-icon" aria-hidden>
            ☹
          </div>
          <h3>{result.title}</h3>
          <p>{result.detail}</p>
          <p className="muted">
            <code>{result.code}</code>
          </p>
        </div>
      );
    case 'html':
      // Pages written in the simulator are shown as-is, without scripts or forms (sandbox="").
      return <iframe className="browser-html" title={result.url} sandbox="" srcDoc={result.html} />;
    case 'text':
      return <pre className="browser-text">{result.text}</pre>;
    case 'page': {
      const Renderer = RENDERERS[result.page.app];
      if (!Renderer) return <pre className="browser-text">{JSON.stringify(result.page, null, 2)}</pre>;
      return (
        <Suspense fallback={<p className="muted">Loading…</p>}>
          <Renderer page={result.page} url={result.url} navigate={navigate} api={api} />
        </Suspense>
      );
    }
  }
}
