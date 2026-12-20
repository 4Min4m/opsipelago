import { Suspense, useEffect, useState } from 'react';
import { bookmarks } from '../../sim/browser';
import type { SimState } from '../../sim/state';
import { viewsFor } from '../../sim/views';
import { CONSOLES } from '../../config/consoles';
import { Tabs } from '../components/Tabs';
import { SimulatedConsole } from '../SimulatedLabel';
import './console.css';
import { Chart } from './Chart';
import { Topology } from './Topology';
import { lazyChunk } from '../chunk';

const Browser = lazyChunk(() => import('../browser/Browser'));

interface Props {
  state: SimState;
  /** Changes after every command: the views are recomputed from the state. */
  tick: number;
  /** A web page changed the machine (the browser saved something). */
  onChange?: () => void;
  /**
   * In the mission screen's Console pane (step 125): a view is always open (the first one until another is picked),
   * and there is no close button.
   */
  docked?: boolean;
  /** Told whether the 🌐 Browser is the open view (the Console pane widens for it). */
  onBrowsing?: (browsing: boolean) => void;
}

/** Has this machine anything for the views (a topology, a chart) or the browser (a running web UI)? */
export function hasViews(state: SimState): boolean {
  return viewsFor(state).length > 0 || bookmarks(state).length > 0;
}

/** Buttons for the views this machine has something to show for, and the open view above the terminal. */
export function ViewsPanel({ state, tick, onChange, docked, onBrowsing }: Props) {
  const [picked, setOpen] = useState<string | null>(null);
  const views = viewsFor(state);
  // The browser is offered once something on this machine serves a web UI (Prometheus, ...), and stays
  // open when that service stops (it then shows the connection error, as a real browser would).
  const web = picked === 'browser' || bookmarks(state).length > 0;
  const open = picked ?? (docked ? (views[0]?.id ?? (web ? 'browser' : null)) : null);
  const isBrowsing = web && open === 'browser';
  useEffect(() => onBrowsing?.(isBrowsing), [isBrowsing, onBrowsing]);
  if (!views.length && !web) return null;
  const view = views.find((v) => v.id === open);
  const browsing = web && open === 'browser';
  return (
    <div className={`views${view || browsing ? ' open' : ''}${browsing ? ' browsing' : ''}${docked ? ' docked' : ''}`}>
      <div className="views-bar">
        <Tabs
          label="Views"
          tone="console"
          size="sm"
          idPrefix="views"
          className="views-tabs"
          items={[...views.map((v) => ({ id: v.id, label: CONSOLES[v.id]?.name ?? v.title })), ...(web ? [{ id: 'browser', label: 'Browser' }] : [])]}
          value={open ?? ''}
          onChange={(id) => setOpen(open === id && !docked ? null : id)}
        />
        {(view || browsing) && !docked && (
          <button type="button" className="views-close" onClick={() => setOpen(null)} aria-label="Close the view">
            ✕
          </button>
        )}
      </div>
      {browsing && (
        <div className="views-body views-body--browser" role="tabpanel" id="views-panel-browser" aria-labelledby="views-tab-browser">
          <Suspense fallback={<p className="muted">Loading the browser…</p>}>
            <Browser state={state} tick={tick} onChange={onChange} />
          </Suspense>
        </div>
      )}
      {view && (
        <div className="views-body" role="tabpanel" id={`views-panel-${view.id}`} aria-labelledby={`views-tab-${view.id}`}>
          <SimulatedConsole id={view.id}>
            {view.kind === 'chart' ? <Chart view={view} state={state} tick={tick} /> : <Topology key={tick} sections={view.build(state)} />}
          </SimulatedConsole>
        </div>
      )}
    </div>
  );
}
