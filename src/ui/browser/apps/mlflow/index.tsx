import { useState } from 'react';
import type { AppPageProps } from '../../Browser';
import './mlflow.css';
import { Link, type Ctx, type MPage } from './common';
import { Compare, Experiment } from './Experiments';
import { Model, Models, Version } from './Models';
import { Run } from './Run';

/**
 * The Experiment Tracking console (simulated MLflow), drawn from the tracking server's page models. Routes live in the
 * fragment (`#/experiments/1`), as in the real single-page app; buttons call `/ajax-api/2.0/mlflow/...`.
 */
export default function Mlflow({ page: raw, url, navigate, api }: AppPageProps) {
  const p = raw as unknown as MPage;
  const [toasts, setToasts] = useState<{ id: number; text: string; kind: 'error' | 'success' }[]>([]);
  const [menu, setMenu] = useState(false);
  const notify: Ctx['notify'] = (text, kind = 'error') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, kind }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 6000);
  };
  const hash = decodeURIComponent(new URL(url).hash.replace(/^#/, '')) || '/';
  const [routePath, routeQuery = ''] = hash.split('?');
  const go = (to: string) => {
    setMenu(false);
    navigate(`#${to}`);
  };
  const ctx: Ctx = {
    p,
    go,
    route: hash,
    query: new URLSearchParams(routeQuery),
    call: (method, path, body) => api(method, `/ajax-api/2.0/mlflow/${path}`, body),
    notify,
  };
  const experiments = (p.experiments ?? []) as { id: string; name: string }[];
  const currentExp = /^\/experiments\/([^/]+)/.exec(routePath)?.[1];

  const body = (() => {
    switch (p.page) {
      case 'experiment':
        return <Experiment key={hash} ctx={ctx} />;
      case 'run':
        return <Run key={hash} ctx={ctx} />;
      case 'compare':
        return <Compare ctx={ctx} />;
      case 'models':
        return <Models key={hash} ctx={ctx} />;
      case 'model':
        return <Model key={hash} ctx={ctx} />;
      case 'version':
        return <Version key={hash} ctx={ctx} />;
      default:
        return (
          <div className="mf-empty" role="alert">
            <h1>Page not found</h1>
            <p>{p.what}</p>
            <Link onClick={() => go('/')}>Go to the home page</Link>
          </div>
        );
    }
  })();

  const showSide = p.page === 'experiment';
  return (
    <div className="mf">
      <header className="mf-top">
        {showSide && (
          <button type="button" className="mf-menu-btn" aria-label="Experiments list" aria-expanded={menu} onClick={() => setMenu(!menu)}>
            ☰
          </button>
        )}
        <button type="button" className="mf-brand" onClick={() => go('/')}>
          Experiment Tracking <span className="mf-version">{p.mlflowVersion}</span>
        </button>
        <nav className="mf-nav" aria-label="Sections">
          <button type="button" aria-current={p.nav === 'experiments' ? 'page' : undefined} onClick={() => go('/')}>
            Experiments
          </button>
          <button type="button" aria-current={p.nav === 'models' ? 'page' : undefined} onClick={() => go('/models')}>
            Models
          </button>
        </nav>
      </header>
      <div className="mf-shell">
        {showSide && (
          <nav className={`mf-side${menu ? ' open' : ''}`} aria-label="Experiments list">
            <h2>Experiments</h2>
            <ul>
              {experiments.map((e) => (
                <li key={e.id}>
                  <button type="button" aria-current={e.id === currentExp ? 'page' : undefined} onClick={() => go(`/experiments/${e.id}`)}>
                    {e.name}
                  </button>
                </li>
              ))}
            </ul>
          </nav>
        )}
        <div className="mf-main">{body}</div>
      </div>
      <div className="mf-toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`mf-toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
            {t.text}
          </div>
        ))}
      </div>
    </div>
  );
}
