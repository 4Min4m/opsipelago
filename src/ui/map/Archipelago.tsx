import { useMemo } from 'react';
import { catalog, catalogOf } from '../../content/catalog';
import { archipelago, clearsFogOf, currentWaypoint, ISLAND_TONES, IslandModel, summitsInSight, Waypoint } from '../../game/archipelago';
import { bossName } from '../../game/boss';
import { missionTitle } from '../../content/titles';
import { ROADMAPS } from '../../game/roadmaps';
import { Button, Island } from '../components';
import { routePath } from '../router';
import { useProgress, useRoadmap } from '../state';
import { TodayPanel } from '../tree/TodayPanel';
import './map.css';
import { lessonHref, plural, shortName, Trail } from './parts';
import { SeaMap } from './SeaMap';
import { useWide } from './useWide';
import { pickRoadmap } from '../choices';

function IslandEntry({ isle, expanded, here }: { isle: IslandModel; expanded: boolean; here?: Waypoint }) {
  return (
    <li className="dq-isle">
      <Island name={isle.name} tone={isle.tone} state={isle.state} shape="card">
        {isle.state === 'fog' ? (
          <p className="dq-isle__fog">In the fog{isle.clearsAfter ? ` · clears after ${isle.clearsAfter.title}` : ''}</p>
        ) : (
          <>
            <p className="dq-isle__count">
              <span>
                {isle.done} / {isle.total} lessons
              </span>
              <span>{isle.percent}%</span>
            </p>
            <div className="dq-isle__bar" role="progressbar" aria-label={`${isle.name} progress`} aria-valuenow={isle.percent} aria-valuemin={0} aria-valuemax={100}>
              <span style={{ width: `${isle.percent}%` }} />
            </div>
            {expanded && <Trail isle={isle} />}
            {expanded && here && (
              <div className="dq-isle__here">
                <span className="dq-isle__here-label">You are here</span>
                <span className="dq-isle__here-title">{here.title}</span>
                <span className="dq-isle__here-step">
                  Mission {here.next + 1} of {here.missions}
                </span>
                <Button size="sm" href={lessonHref(here)}>
                  Go<span className="dq-visually-hidden"> to {here.title}</span>
                </Button>
              </div>
            )}
          </>
        )}
        {isle.roadmap && (
          <a className="dq-isle__open" href={routePath({ view: 'tree', roadmap: isle.roadmap })}>
            Open the full trail
          </a>
        )}
      </Island>
    </li>
  );
}

/** The quest map (step 124, D2): Base Camp and one island per career path; the side panel says what to do next. */
export function Archipelago() {
  const progress = useProgress();
  const { roadmap } = useRoadmap();
  const wide = useWide();
  const map = useMemo(() => {
    const m = archipelago(progress, catalog, catalogOf);
    // A path without an island (Junior, step 187): Base Camp is its island, so its "full trail" is that path's tree.
    return roadmap.island === false ? { ...m, baseCamp: { ...m.baseCamp, roadmap: roadmap.id } } : m;
  }, [progress, roadmap]);
  const here = currentWaypoint(map, roadmap.id);
  const opens = here ? clearsFogOf(map, here.lessonId) : [];
  const summits = summitsInSight(map, catalog, progress, roadmap.id);
  const explored = [map.baseCamp, ...map.islands].filter((i) => i.state === 'exploring' || i.state === 'summit').length;
  const hereIsland = here && (here.island === 'basecamp' ? map.baseCamp : map.islands.find((i) => i.id === here.island));
  const active = map.islands.find((i) => i.id === roadmap.id);
  const others = map.islands.filter((i) => i.id !== roadmap.id);

  return (
    <div className="dq-archipelago">
      <header className="dq-archipelago__head">
        <h1>The Archipelago</h1>
        <p className="dq-archipelago__sub">
          Base Camp holds the lessons every path shares; each career path is an island. {plural(explored, 'island')} explored.
        </p>
      </header>
      <div className="dq-archipelago__body">
        <div className="dq-archipelago__map">
          {/* The islands' names are h3: this keeps the outline h1 → h2 → h3 (step 137). */}
          <h2 className="dq-visually-hidden">Islands</h2>
          {wide ? (
            <SeaMap map={map} />
          ) : (
            <ol className="dq-isles" aria-label="Islands">
              <IslandEntry isle={map.baseCamp} expanded here={hereIsland === map.baseCamp ? here : undefined} />
              {active && <IslandEntry isle={active} expanded here={hereIsland === active ? here : undefined} />}
              {others.map((i) => (
                <IslandEntry key={i.id} isle={i} expanded={false} />
              ))}
            </ol>
          )}
          <ul className="dq-map-legend" aria-label="Legend">
            <li className="is-done">Done</li>
            <li className="is-in-progress">In progress</li>
            <li className="is-available">Available</li>
            <li className="is-locked">Locked</li>
          </ul>
        </div>
        <aside className="dq-archipelago__side" aria-label="Your expedition">
          <section className="dq-side-card" aria-labelledby="dq-log-h">
            <h2 id="dq-log-h">Expedition log</h2>
            {here ? (
              <>
                <p className="dq-side-card__title">{here.title}</p>
                {opens.length > 0 && <p>Finishing it clears the fog over {opens.map((i) => i.name).join(' and ')}.</p>}
                <p className="dq-side-card__meta">
                  Mission {here.next + 1} of {here.missions}
                </p>
                <div className="dq-isle__bar" role="progressbar" aria-label={`${here.title} progress`} aria-valuenow={here.missionsDone} aria-valuemin={0} aria-valuemax={here.missions}>
                  <span style={{ width: `${Math.round((here.missionsDone / Math.max(1, here.missions)) * 100)}%` }} />
                </div>
                <Button href={lessonHref(here)}>{here.state === 'in-progress' ? 'Continue mission' : 'Start mission'}</Button>
              </>
            ) : (
              <p>Every open waypoint on your path is done. Pick another path below, or try a practice exam.</p>
            )}
          </section>
          <section className="dq-side-card" aria-labelledby="dq-path-h">
            <h2 id="dq-path-h">My path</h2>
            <div className="dq-path-chips" role="group" aria-label="Career path">
              {ROADMAPS.map((r) => (
                <button key={r.id} type="button" className={`dq-path-chip dq-tone--${ISLAND_TONES[r.id]}`} aria-pressed={r.id === roadmap.id} onClick={() => pickRoadmap(r.id)}>
                  {shortName(r.id)}
                </button>
              ))}
            </div>
            <p className="dq-side-card__meta">Switching path keeps all your progress: lessons are shared between paths.</p>
          </section>
          {summits.length > 0 && (
            <section className="dq-side-card" aria-labelledby="dq-summits-h">
              <h2 id="dq-summits-h">Summits in sight</h2>
              <ul className="dq-summits">
                {summits.map((s) => (
                  <li key={s.missionId}>
                    <a href={routePath({ view: 'boss', missionId: s.missionId })}>{bossName(missionTitle(s.missionId))}</a>
                    <span>{s.island}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <TodayPanel />
        </aside>
      </div>
    </div>
  );
}
