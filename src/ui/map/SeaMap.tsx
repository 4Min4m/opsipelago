import { CSSProperties, useEffect, useRef, useState } from 'react';
import type { Archipelago, IslandModel } from '../../game/archipelago';
import { Island } from '../components';
import { routePath } from '../router';
import { centre, ISLAND_PLACES, isLow, SEA, SeaIslandId } from './layout';
import { Trail } from './parts';

/** Trails fill outward from Base Camp (500 ms) when an island's fog lifts. */
export const TRAIL_FILL_MS = 500;

function TrailLine({ isle }: { isle: IslandModel }) {
  const prev = useRef(isle.state);
  const [filling, setFilling] = useState(false);
  useEffect(() => {
    if (prev.current === 'fog' && isle.state !== 'fog') {
      setFilling(true);
      const t = setTimeout(() => setFilling(false), TRAIL_FILL_MS);
      prev.current = isle.state;
      return () => clearTimeout(t);
    }
    prev.current = isle.state;
  }, [isle.state]);
  const from = centre(ISLAND_PLACES.basecamp);
  const to = centre(ISLAND_PLACES[isle.id as SeaIslandId]);
  const open = isle.state !== 'fog';
  return (
    <line
      x1={from.x}
      y1={from.y}
      x2={to.x}
      y2={to.y}
      pathLength={1}
      className={`dq-sea__trail dq-tone--${isle.tone}${open ? ' is-open' : ''}${filling ? ' is-filling' : ''}`}
      data-island={isle.id}
    />
  );
}

function PlacedIsland({ isle, size }: { isle: IslandModel; size: number }) {
  const place = ISLAND_PLACES[isle.id as SeaIslandId];
  const style: CSSProperties = { left: `${place.left}%`, top: `${place.top}%`, width: `${place.width}%`, height: `${place.height}%` };
  return (
    <Island name={isle.name} tone={isle.tone} state={isle.state} shape={place.shape} style={style} className={`dq-sea__isle${isLow(place) ? ' is-low' : ''}${isle.id === 'basecamp' ? ' is-camp' : ''}`}>
      {isle.state === 'fog' ? (
        <p className="dq-sea__caption">In the fog{isle.clearsAfter ? ` · clears after ${isle.clearsAfter.title}` : ''}</p>
      ) : (
        <>
          <Trail isle={isle} size={size} className="dq-sea__trail-nodes" />
          <p className="dq-sea__caption">
            {isle.id === 'basecamp' ? 'shared lessons · ' : ''}
            {isle.done} / {isle.total}
          </p>
        </>
      )}
      {isle.roadmap && (
        <a className="dq-sea__open" href={routePath({ view: 'tree', roadmap: isle.roadmap })}>
          Open the full trail
        </a>
      )}
    </Island>
  );
}

/** The archipelago from 768 px (design 02): the sea at 880:720, trails from Base Camp, islands placed in %. */
export function SeaMap({ map }: { map: Archipelago }) {
  return (
    <div className="dq-sea" role="region" aria-label="Archipelago map. Tab moves between islands, arrow keys between waypoints, Enter opens, Escape closes.">
      <svg className="dq-sea__trails" viewBox={`0 0 ${SEA.width} ${SEA.height}`} preserveAspectRatio="none" aria-hidden="true" focusable="false">
        {map.islands.map((i) => (
          <TrailLine key={i.id} isle={i} />
        ))}
      </svg>
      {map.islands.map((i) => (
        <PlacedIsland key={i.id} isle={i} size={5} />
      ))}
      <PlacedIsland isle={map.baseCamp} size={6} />
    </div>
  );
}
