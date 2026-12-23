import { ISLAND_NAMES, IslandModel, trailWindow, Waypoint } from '../../game/archipelago';
import { Button, WaypointItem, WaypointTrail } from '../components';
import { routePath } from '../router';

export const lessonHref = (w: Waypoint) => routePath({ view: 'lesson', lessonId: w.lessonId, mission: w.next });
/** A path's or island's short name; the Junior path (step 187) is named, though Base Camp is its island. */
export const shortName = (id: keyof typeof ISLAND_NAMES) => (id === 'junior' ? 'Junior' : ISLAND_NAMES[id].replace(/ Isle$/, ''));
export const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const toItem = (w: Waypoint): WaypointItem => ({ id: w.lessonId, title: w.title, state: w.state, opensAfter: w.opensAfter?.title });

/** What a waypoint's popover says: its missions and bosses, and the way in. */
function WaypointDetails({ w }: { w: Waypoint }) {
  const what = `${plural(w.missions, 'mission')}${w.bosses ? `, ${plural(w.bosses, 'boss')}` : ''}.`;
  if (w.state === 'locked') return <p className="dq-map-popover__body">{what}</p>;
  const label = w.state === 'done' ? 'Replay' : w.state === 'in-progress' ? `Continue mission ${w.next + 1}` : 'Start';
  return (
    <>
      <p className="dq-map-popover__body">
        {what}
        {w.state === 'in-progress' && ` ${w.missionsDone} done.`}
      </p>
      <Button size="sm" href={lessonHref(w)}>
        {label}
      </Button>
    </>
  );
}

/** An island's waypoints: a window of `size` around the first one not done, one tab stop, arrow keys, a popover. */
export function Trail({ isle, size = 5, className }: { isle: IslandModel; size?: number; className?: string }) {
  const byId = new Map(isle.trail.map((w) => [w.lessonId, w]));
  const shown = trailWindow(isle.trail, size);
  if (!shown.length) return null;
  return <WaypointTrail items={shown.map(toItem)} label={`${isle.name} waypoints`} popover={(item) => <WaypointDetails w={byId.get(item.id)!} />} className={className} />;
}

