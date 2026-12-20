import { LogoMark } from './LogoMark';
import { ReactNode, Suspense, useEffect, useState } from 'react';
import { useStore } from 'zustand';
import { APP_NAME } from '../config/site';
import { activeStreak, levelInfo } from '../game/progress';
import { isRoadmapId, RoadmapId, ROADMAPS } from '../game/roadmaps';
import { navigate, Route, routePath } from './router';
import { progressStore, useProgress, useRoadmap } from './state';
import { nextTheme, THEME_LABEL } from './theme';
import { pickRoadmap, pickTheme } from './choices';
import { lazyChunk } from './chunk';

/** The accessible name of every link to the landing page from the app's header and menu. */
export const HOME_LABEL = `${APP_NAME} home`;

export type Item = {
  label: string;
  go: () => void;
  active: (r: Route) => boolean;
};

const loadMenu = () => import('./HeaderMenu');
/** The phone menu is its own chunk (the shell is near its budget); fetched once the page is idle so it works offline. */
const HeaderMenu = lazyChunk(() =>
  loadMenu().catch(() => ({
    // Never fetched and now offline: the places as a plain list under the header, so the app can still be left.
    default: ({ open, route, places }: { open: boolean; route: Route; places: Item[]; onClose: () => void; roadmapSelect: ReactNode }) =>
      open && (
        <nav className="main-nav dq-menu-fallback" aria-label="Main">
          {places.map((p) => (
            <button key={p.label} className={p.active(route) ? 'active' : ''} onClick={p.go}>
              {p.label}
            </button>
          ))}
        </nav>
      ),
  })),
);

/** The header's places, in order: one list for the desktop row and the phone menu. */
function items(roadmap: RoadmapId): Item[] {
  const to = (view: 'tree' | 'interview' | 'projects' | 'exams' | 'sandbox' | 'profile') => () => navigate({ view });
  return [
    {
      label: 'Start here',
      go: () => navigate({ view: 'start', roadmap }),
      active: (r) => r.view === 'start',
    },
    { label: 'Map', go: to('tree'), active: (r) => r.view === 'tree' },
    {
      label: 'Interview',
      go: to('interview'),
      active: (r) => r.view === 'interview',
    },
    {
      label: 'Projects',
      go: to('projects'),
      active: (r) => r.view === 'projects',
    },
    {
      label: 'Exams',
      go: to('exams'),
      active: (r) => r.view === 'exams' || r.view === 'exam-sim',
    },
    {
      label: 'Sandbox',
      go: to('sandbox'),
      active: (r) => r.view === 'sandbox',
    },
    {
      label: 'Profile',
      go: to('profile'),
      active: (r) => r.view === 'profile',
    },
  ];
}

/**
 * The app header. From 768 px: logo, roadmap, the places, theme, stats in one row. Below: logo, the stats and a
 * Menu button; the menu (a bottom sheet) holds the places, the roadmap and the theme (design gap: no design).
 */
export function Header({ route }: { route: Route }) {
  const xp = useProgress((p) => p.xp);
  const streak = useProgress((p) => activeStreak(p.streak, new Date()));
  const { roadmap } = useRoadmap();
  const [menu, setMenu] = useState(false);
  // Mounted from the first open on, so closing returns focus to the Menu button (the dialog's own close does that).
  const [menuUsed, setMenuUsed] = useState(false);
  const lvl = levelInfo(xp);
  const pct = Math.round((lvl.intoLevel / lvl.levelSize) * 100);
  const places = items(roadmap.id);
  useEffect(() => {
    const idle = window.requestIdleCallback ?? ((f: () => void) => window.setTimeout(f, 2000));
    idle(() => void loadMenu().catch(() => undefined));
  }, []);
  return (
    <header className="app-header">
      {/* The brand goes to the landing page (`/`), which never redirects: the Map has its own place in the row. */}
      <a className="logo" href={routePath({ view: 'home' })} aria-label={HOME_LABEL}>
        <LogoMark size={26} />
        <span>{APP_NAME}</span>
      </a>
      <RoadmapSelect className="roadmap-select app-header__wide" />
      <nav className="main-nav app-header__wide" aria-label="Main">
        {places.map((p) => (
          <button key={p.label} className={p.active(route) ? 'active' : ''} aria-current={p.active(route) ? 'page' : undefined} onClick={p.go}>
            {p.label}
          </button>
        ))}
      </nav>
      <ThemeToggle />
      <div className="player-stats">
        <span className="streak" title={streak ? `${streak}-day streak` : 'Complete a mission today to start a streak'}>
          🔥 {streak}
        </span>
        <span className="level" title={`${xp} XP total · ${lvl.toNext} XP to level ${lvl.level + 1}`}>
          <span className="level-num">Lv {lvl.level}</span>
          <span className="xp-bar" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progress to next level">
            <span style={{ width: `${pct}%` }} />
          </span>
          <span className="xp-num">{xp} XP</span>
        </span>
      </div>
      <button
        className="app-header__menu"
        aria-haspopup="dialog"
        aria-expanded={menu}
        onClick={() => {
          setMenuUsed(true);
          setMenu(true);
        }}
      >
        <span aria-hidden="true">☰</span> Menu
      </button>
      {menuUsed && (
        <Suspense fallback={null}>
          <HeaderMenu
            open={menu}
            route={route}
            places={places}
            onClose={() => setMenu(false)}
            roadmapSelect={<RoadmapSelect className="roadmap-select" onPick={() => setMenu(false)} />}
          />
        </Suspense>
      )}
    </header>
  );
}

function RoadmapSelect({ className, onPick }: { className: string; onPick?: () => void }) {
  const { roadmap } = useRoadmap();
  return (
    <select
      className={className}
      aria-label="Roadmap"
      value={roadmap.id}
      onChange={(e) => {
        if (!isRoadmapId(e.target.value)) return;
        pickRoadmap(e.target.value);
        onPick?.();
        navigate({ view: 'tree' });
      }}
    >
      {ROADMAPS.map((r) => (
        <option key={r.id} value={r.id}>
          {r.icon} {r.title}
        </option>
      ))}
    </select>
  );
}

/** System → Dark → Light; the choice is stored and beats the device setting. */
function ThemeToggle() {
  const theme = useStore(progressStore, (s) => s.settings.theme);
  const icon = theme === 'dark' ? '☾' : theme === 'light' ? '☀' : '◐';
  return (
    <button
      className="theme-toggle app-header__wide"
      aria-label={`Theme: ${THEME_LABEL[theme]}. Switch to ${THEME_LABEL[nextTheme(theme)]}`}
      title={`Theme: ${THEME_LABEL[theme]}`}
      onClick={() => pickTheme(nextTheme(theme))}
    >
      <span aria-hidden="true">{icon}</span> {THEME_LABEL[theme]}
    </button>
  );
}
