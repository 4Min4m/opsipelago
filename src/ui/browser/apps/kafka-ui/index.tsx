import { useEffect, useRef, useState } from 'react';
import type { KafkaUiPage } from '../../../../sim/kafka/ui/pages';
import type { AppPageProps } from '../../Browser';
import { Brokers, Dashboard } from './Cluster';
import { Button, enc, type Ctx } from './common';
import { Group, Groups, ResetOffsets } from './Groups';
import { NewTopic, Topic, Topics } from './Topics';
import './kafka-ui.css';

const NAV: [path: string, label: string][] = [
  ['brokers', 'Brokers'],
  ['all-topics', 'Topics'],
  ['consumer-groups', 'Consumers'],
];
/** After this many automatic refreshes the page pauses on its own, so a forgotten tab doesn't run the clock for ever. */
const LIVE_LIMIT = 80;

/** The Event Streaming console (simulated Kafka UI), drawn from the page models of `sim/kafka/ui/pages.ts`. */
export default function KafkaUi({ page: raw, url, navigate, api }: AppPageProps) {
  const p = raw as unknown as KafkaUiPage;
  const [toast, setToast] = useState<{ text: string; bad: boolean } | null>(null);
  const [rate, setRate] = useState(0);
  const polls = useRef(0);
  const root = `/ui/clusters/${enc(p.cluster ?? '')}`;
  const path = new URL(url).pathname;
  const section = path.split('/')[4] ?? '';

  // The Refresh rate: each refresh lets that many seconds of simulated time pass (shown sped up).
  const live = p.page === 'brokers' || p.page === 'topics' || p.page === 'groups' || p.page === 'group' || (p.page === 'topic' && p.tab === 'overview');
  useEffect(() => {
    if (!rate || !live) return;
    const t = setTimeout(() => {
      polls.current += 1;
      if (polls.current >= LIVE_LIMIT) setRate(0);
      api('GET', '/actuator/health', undefined, { wait: rate });
      navigate(url);
    }, 1200);
    return () => clearTimeout(t);
  });
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 8000);
    return () => clearTimeout(t);
  }, [toast]);

  const go = (to: string) => {
    if (new URL(to, url).pathname !== path) setToast(null);
    navigate(to);
  };
  const ctx: Ctx = {
    p,
    root,
    go,
    save: (method, to, body, done, then) => {
      const r = api(method, `/api/clusters/${enc(p.cluster ?? '')}${to}`, body);
      const error = r.ok ? undefined : r.error;
      setToast({ text: error ?? done, bad: !!error });
      if (!error) navigate(then ?? url);
      return error;
    },
  };

  return (
    <div className="ku">
      <header className="ku-top">
        <button type="button" className="ku-brand" onClick={() => go('/')}>
          Event Streaming
        </button>
        <nav aria-label="Clusters">
          {p.clusters.map((c) => (
            <button key={c.name} type="button" aria-current={c.name === p.cluster ? 'true' : undefined} onClick={() => go(`/ui/clusters/${enc(c.name)}/brokers`)}>
              <span className={`ku-dot ${c.status}`} aria-hidden /> {c.name}
              <span className="ku-sr"> ({c.status})</span>
            </button>
          ))}
        </nav>
        <span className="ku-muted ku-version">v{p.version}</span>
      </header>
      {p.cluster && p.page !== 'offline' && (
        <div className="ku-bar">
          <nav aria-label="Kafka UI">
            {NAV.map(([to, label]) => (
              <button key={to} type="button" className={section === to ? 'active' : ''} aria-current={section === to ? 'page' : undefined} onClick={() => go(`${root}/${to}`)}>
                {label}
              </button>
            ))}
          </nav>
          {live && (
            <label className="ku-rate">
              Refresh rate{' '}
              <select
                value={rate}
                onChange={(e) => {
                  polls.current = 0;
                  setRate(Number(e.target.value));
                }}
              >
                <option value={0}>Off</option>
                <option value={5}>5 sec</option>
                <option value={10}>10 sec</option>
                <option value={30}>30 sec</option>
                <option value={60}>1 min</option>
              </select>
            </label>
          )}
        </div>
      )}
      <div className="ku-toasts" aria-live="polite">
        {toast && (
          <p className={`ku-toast ${toast.bad ? 'bad' : 'good'}`} role={toast.bad ? 'alert' : 'status'}>
            {toast.text}{' '}
            <button type="button" aria-label="Dismiss" onClick={() => setToast(null)}>
              ×
            </button>
          </p>
        )}
      </div>
      <div className="ku-main">
        {p.readOnly && <p className="ku-note">This cluster is read-only in Kafka UI.</p>}
        {p.page === 'dashboard' && <Dashboard p={p} go={go} />}
        {p.page === 'offline' && (
          <div className="ku-card" role="alert">
            <h1>{p.cluster} is offline</h1>
            <p>No broker of this cluster answered.</p>
            <p className="ku-mono ku-bad">{p.error}</p>
            <Button onClick={() => navigate(url)}>Try again</Button>
          </div>
        )}
        {p.page === 'brokers' && <Brokers p={p} />}
        {p.page === 'topics' && <Topics key={p.q} p={p} ctx={ctx} />}
        {p.page === 'topic-new' && <NewTopic p={p} ctx={ctx} />}
        {p.page === 'topic' && <Topic key={`${p.topic.name}/${p.tab}`} p={p} ctx={ctx} url={url} />}
        {p.page === 'groups' && <Groups key={p.q} p={p} ctx={ctx} />}
        {p.page === 'group' && <Group key={p.group.groupId} p={p} ctx={ctx} />}
        {p.page === 'group-reset' && <ResetOffsets key={p.group.groupId} p={p} ctx={ctx} />}
        {p.page === 'not-found' && (
          <div className="ku-card" role="alert">
            <h1>Not found</h1>
            <p>{p.what} does not exist.</p>
          </div>
        )}
      </div>
    </div>
  );
}
