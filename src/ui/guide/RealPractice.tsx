import { PRACTICE_NOTE, practiceForRoadmap, practiceForTrack, type PracticeResource } from '../../config/practice';
import type { Roadmap } from '../../game/roadmaps';
import './practice.css';

function Place({ r, tracks }: { r: PracticeResource; tracks?: string[] }) {
  return (
    <li>
      <a href={r.url} target="_blank" rel="noopener noreferrer">
        {r.name} ↗
      </a>
      {tracks && <span className="rp-tracks">{tracks.join(' · ')}</span>}
      <span>{r.what}</span>
      <span className="rp-needs">{r.needs}</span>
    </li>
  );
}

/** The path page's section: every place this path can use, with the tracks it suits. */
export function PathPractice({ roadmap }: { roadmap: Roadmap }) {
  return (
    <section className="sh-section" aria-labelledby="sh-real">
      <h2 id="sh-real" className="sh-section__title">
        Try it on a real system
      </h2>
      <p className="sh-section__lead">Finished a track here? Do it once more on real machines. Links open in a new tab.</p>
      <ul className="rp-list is-cards">
        {practiceForRoadmap(roadmap).map(({ resource, tracks }) => (
          <Place key={resource.id} r={resource} tracks={tracks} />
        ))}
      </ul>
      <p className="rp-note">{PRACTICE_NOTE}</p>
    </section>
  );
}

/** The box shown when a mission completes a stage (track) of the path. */
export function StagePractice({ tracks }: { tracks: string[] }) {
  const places = [...new Set(tracks.flatMap(practiceForTrack))];
  if (!places.length) return null;
  return (
    <section className="rp-box" aria-label="Try it on a real system">
      <h3>Try it on a real system</h3>
      <ul className="rp-list">
        {places.map((r) => (
          <Place key={r.id} r={r} />
        ))}
      </ul>
      <p className="rp-note">{PRACTICE_NOTE}</p>
    </section>
  );
}
