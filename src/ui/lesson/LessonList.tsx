import { useEffect, useMemo, useRef } from 'react';
import { isMissionDone, isMissionUnlocked, lessonsInTreeOrder } from '../../game/progress';
import type { LessonMeta } from '../../game/types';
import { missionTitle } from '../../content/titles';
import { useProgress, useRoadmap } from '../state';

interface Props {
  lessons: LessonMeta[];
  current: { lessonId: string; mission: number };
  onSelect: (lessonId: string, mission: number) => void;
}

const TYPE_ICON = { guided: '◆', free: '◇', boss: '☠', quiz: '?' } as const;

/** Sidebar listing every lesson and its missions, with completion and locks. */
export function LessonList({ lessons, current, onSelect }: Props) {
  const progress = useProgress();
  const { roadmap } = useRoadmap();
  const ordered = useMemo(() => lessonsInTreeOrder(lessons, roadmap), [lessons, roadmap]);
  // Keep the current mission in view: the list starts with the theory track, so a learner in a later
  // lesson would otherwise not see where they are. Scrolls the list only, never the page.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const list = nav.current;
    const active = list?.querySelector<HTMLElement>('.mission-link.active');
    if (!list || !active) return;
    const a = active.getBoundingClientRect();
    const l = list.getBoundingClientRect();
    if (a.top < l.top || a.bottom > l.bottom) list.scrollTop += a.top - l.top - l.height / 3;
  }, [current.lessonId, current.mission]);
  return (
    <nav className="lesson-list" aria-label="Lessons" ref={nav}>
      {ordered.map((lesson) => (
        <section key={lesson.id}>
          <h3>{lesson.title}</h3>
          <ol>
            {lesson.missions.map((m, mi) => {
              const active = lesson.id === current.lessonId && mi === current.mission;
              const done = isMissionDone(progress, m.id);
              const unlocked = isMissionUnlocked(progress, lesson, mi, lessons);
              return (
                <li key={m.id}>
                  <button
                    className={`mission-link${active ? ' active' : ''}${done ? ' done' : ''}`}
                    aria-current={active ? 'step' : undefined}
                    disabled={!unlocked}
                    title={unlocked ? undefined : 'Finish the previous missions to unlock'}
                    onClick={() => onSelect(lesson.id, mi)}
                  >
                    <span className="mission-icon" aria-hidden>
                      {done ? '✓' : unlocked ? TYPE_ICON[m.type] : '🔒'}
                    </span>
                    {missionTitle(m.id)}
                  </button>
                </li>
              );
            })}
          </ol>
        </section>
      ))}
    </nav>
  );
}
