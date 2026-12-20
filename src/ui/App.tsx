import { Suspense, useEffect, useLayoutEffect } from 'react';
import { findLessonMeta, lessonOfMission } from '../content/catalog';
import { BackupBanner } from './BackupBanner';
import { Footer } from './Footer';
import { Header } from './Header';
import { UpdatePrompt } from './UpdatePrompt';
import { FirstVisitGate } from './backup/notice';
import { navigate, Route, routePath, useRoute } from './router';
import { STALE_CLASS } from './staleClass';
import { BADGES } from '../game/badges';
import { actions, progressStore, useRoadmap } from './state';
import { lazyPage } from './lazyPage';
import { landingLoaded, loadLanding } from './landing/load';
import { ErrorBoundary } from './states/ErrorBoundary';
import { PageLoading, TerminalLoading } from './states/Loading';
import { OfflineBanner } from './states/OfflineBanner';
import './states/states.css';
import { lazyChunk } from './chunk';

// Everything that needs the terminal and the simulators loads when it is first opened,
// so the skill tree appears quickly.
const LessonView = lazyChunk(() => import('./lesson/LessonView').then((m) => ({ default: m.LessonView })));
const ReviewView = lazyChunk(() => import('./lesson/LessonView').then((m) => ({ default: m.ReviewView })));
// The Sandbox is for everything, so it waits for every simulator pack.
// The pack loader stays out of the shell: it comes with the sandbox.
const Sandbox = lazyChunk(() => Promise.all([import('./sandbox/Sandbox'), import('../game/packs').then((p) => p.loadAllPacks())]).then(([m]) => ({ default: m.Sandbox })));
const CapstoneView = lazyChunk(() => import('./capstone/CapstoneView').then((m) => ({ default: m.CapstoneView })));
const ExamView = lazyChunk(() => import('./exam/ExamView').then((m) => ({ default: m.ExamView })));
const ExamSimView = lazyChunk(() => import('./exam/ExamSimView').then((m) => ({ default: m.ExamSimView })));
// Pages that are prerendered (step 133b): `preloadRoute` fetches them before the first render.
const StartHere = lazyPage(() => import('./guide/StartHere').then((m) => m.StartHere));
const ContentPage = lazyPage(() => import('./pages/ContentPage').then((m) => m.ContentPage));
// The component gallery exists on the dev server only: in a production build `import.meta.env.DEV` is false and
// the import is dropped, so `/dev/components` answers 404 there.
const ComponentsGallery = import.meta.env.DEV ? lazyChunk(() => import('./dev/ComponentsGallery').then((m) => ({ default: m.ComponentsGallery }))) : undefined;
// Lists and the profile are a click away from the map or the landing page: they load when opened.
const Archipelago = lazyChunk(() => import('./map/Archipelago').then((m) => ({ default: m.Archipelago })));
const SkillTree = lazyChunk(() => import('./tree/SkillTree').then((m) => ({ default: m.SkillTree })));
// Only a `#move=` link loads the move receiver (the import preview and the unpacker).
const MoveReceiver = lazyChunk(() => import('./backup/MoveReceiver').then((m) => ({ default: m.MoveReceiver })));
// Toasts and the share sheet: a lazy chunk; offline before it was ever loaded, the app simply goes without them.
const Nothing = (): JSX.Element | null => null;
const Celebrations = lazyChunk(() =>
  import('./share/Celebrations').then(
    (m) => ({ default: m.Celebrations as typeof Nothing }),
    () => ({ default: Nothing }),
  ),
);
const LazyLanding = lazyChunk(() => loadLanding().then((Landing) => ({ default: Landing })));
function LandingPage() {
  const Ready = landingLoaded();
  return Ready ? (
    <Ready />
  ) : (
    <Suspense fallback={<PageLoading />}>
      <LazyLanding />
    </Suspense>
  );
}
const hasMoveLink = () => /^#move=/.test(window.location.hash);
function Safety() {
  return (
    <>
      <FirstVisitGate />
      {hasMoveLink() && (
        <Suspense fallback={null}>
          <MoveReceiver />
        </Suspense>
      )}
    </>
  );
}
const Profile = lazyChunk(() => import('./profile/Profile').then((m) => ({ default: m.Profile })));
const CapstoneList = lazyChunk(() => import('./capstone/CapstoneList').then((m) => ({ default: m.CapstoneList })));
const ExamList = lazyChunk(() => import('./exam/ExamList').then((m) => ({ default: m.ExamList })));
const AchievementView = lazyPage(() => import('./achievement/AchievementView').then((m) => m.AchievementView));
const LessonIndex = lazyPage(() => import('./lessons/LessonIndex').then((m) => m.LessonIndex));

/**
 * What a route needs before its first render, so a prerendered page is replaced by the same page at once: its chunk
 * (and a guide's text). Never fails: a page that could not be fetched ahead loads as usual.
 */
export function preloadRoute(route: Route): Promise<unknown> {
  const roadmap = route.view === 'start' ? (route.roadmap ?? progressStore.getState().active) : undefined;
  const loads: Promise<unknown>[] =
    route.view === 'home'
      ? [loadLanding()]
      : route.view === 'page'
        ? [ContentPage.preload()]
        : route.view === 'achievement'
          ? [AchievementView.preload()]
          : route.view === 'lessons'
            ? [LessonIndex.preload()]
            : roadmap
              ? [StartHere.preload(), import('../content/load').then((m) => m.loadGuide(roadmap))]
              : [];
  return Promise.all(loads).catch(() => undefined);
}
// The 404 page: its own small chunk (step 143 kept the first load within its budget); drawn inside the page's Suspense.
const NotFound = lazyChunk(() => import('./NotFound').then((m) => ({ default: m.NotFound })));
const InterviewView = lazyChunk(() => import('./interview/InterviewView').then((m) => ({ default: m.InterviewView })));

/** Views that use the whole window (terminal layouts): no footer. */
const FULL_SCREEN = new Set<Route['view']>(['lesson', 'review', 'sandbox', 'exam-sim', 'interview']);

export function App() {
  const route = useRoute();
  // A link to a lesson the current role doesn't show switches to the lesson's home roadmap.
  const linked = route.view === 'lesson' ? findLessonMeta(route.lessonId) : route.view === 'review' ? lessonOfMission(route.missionId) : undefined;
  const { lessons: roleLessons } = useRoadmap();
  useEffect(() => {
    if (linked?.roadmap && !roleLessons.some((l) => l.id === linked.id)) actions().setRoadmap(linked.roadmap);
  }, [linked, roleLessons]);
  // `/paths/<roadmap>` shows that roadmap's guide: it becomes the active role.
  const pathRoadmap = route.view === 'start' ? route.roadmap : undefined;
  useEffect(() => {
    if (pathRoadmap) actions().setRoadmap(pathRoadmap);
  }, [pathRoadmap]);
  // `/map/<roadmap>` shows that path's full trail: it becomes the active role.
  const mapRoadmap = route.view === 'tree' ? route.roadmap : undefined;
  useEffect(() => {
    if (mapRoadmap) actions().setRoadmap(mapRoadmap);
  }, [mapRoadmap]);
  // A boss link (`/bosses/<missionId>`) opens its lesson at that mission.
  const boss = route.view === 'boss' ? lessonOfMission(route.missionId) : undefined;
  const bossIndex = route.view === 'boss' && boss ? boss.missions.findIndex((m) => m.id === route.missionId && m.type === 'boss') : -1;
  useEffect(() => {
    if (boss && bossIndex >= 0) navigate({ view: 'lesson', lessonId: boss.id, mission: bossIndex }, { replace: true });
  }, [boss, bossIndex]);
  // A prerendered copy of another page (the host's fallback for a path it has no file for) is hidden by the head script
  // of index.html until the app has drawn the real one (scripts/lib/prerender.ts).
  useLayoutEffect(() => document.documentElement.classList.remove(STALE_CLASS), []);
  let body;
  const missing =
    route.view === 'notfound' ||
    (route.view === 'lesson' && !linked) ||
    (route.view === 'boss' && bossIndex < 0) ||
    (route.view === 'dev' && !ComponentsGallery) ||
    (route.view === 'profile' && route.badge !== undefined && !BADGES.some((b) => b.id === route.badge));
  const path = routePath(route);
  // The head (title, description, canonical, social tags) follows the page. Its texts are a small chunk of their own:
  // a prerendered page arrives with its head already right.
  useEffect(() => {
    const target: Route = missing ? { view: 'notfound', path } : route;
    import('./meta').then((m) => m.applyMeta(target), () => undefined);
  }, [path, missing]); // eslint-disable-line react-hooks/exhaustive-deps
  if (missing) {
    body = <NotFound path={window.location.pathname} />;
  } else if (route.view === 'boss') {
    body = null;
  } else if (route.view === 'lesson') {
    body = <LessonView lessonId={route.lessonId} missionIndex={route.mission} />;
  } else if (route.view === 'start') {
    body = <StartHere roadmapId={route.roadmap} />;
  } else if (route.view === 'page') {
    body = <ContentPage key={route.page} page={route.page} />;
  } else if (route.view === 'achievement') {
    body = <AchievementView key={route.id} id={route.id} />;
  } else if (route.view === 'lessons') {
    body = <LessonIndex />;
  } else if (route.view === 'profile') {
    body = <Profile badge={route.badge} />;
  } else if (route.view === 'sandbox') {
    body = <Sandbox preset={route.preset} />;
  } else if (route.view === 'projects') {
    body = route.projectId ? <CapstoneView key={route.projectId} projectId={route.projectId} /> : <CapstoneList />;
  } else if (route.view === 'exams') {
    body = route.examId ? <ExamView key={route.examId} examId={route.examId} /> : <ExamList />;
  } else if (route.view === 'exam-sim') {
    body = <ExamSimView key={route.id} examId={route.id} />;
  } else if (route.view === 'interview') {
    body = <InterviewView />;
  } else if (route.view === 'dev' && ComponentsGallery) {
    body = <ComponentsGallery />;
  } else if (route.view === 'review') {
    body = <ReviewView missionId={route.missionId} />;
  } else if (route.view === 'tree' && route.roadmap) {
    body = <SkillTree />;
  } else {
    body = <Archipelago />;
  }
  // The landing page has its own header and footer, and scrolls as a document.
  if (route.view === 'home' && !missing)
    return (
      <>
        <OfflineBanner />
        <BackupBanner alertsOnly />
        <ErrorBoundary where="the landing page" resetKey="/">
          <LandingPage />
        </ErrorBoundary>
        <UpdatePrompt />
        <Safety />
      </>
    );
  return (
    <div className="app">
      <Header route={route} />
      <OfflineBanner />
      {route.view !== 'lesson' && route.view !== 'review' && <BackupBanner />}
      {/* The page's one main landmark (step 137): inner panes are plain containers. */}
      <main className="app-main">
        <ErrorBoundary where={`the page ${window.location.pathname}`} resetKey={window.location.pathname}>
          <Suspense fallback={route.view === 'start' ? <PageLoading>Loading the guide…</PageLoading> : FULL_SCREEN.has(route.view) || (route.view === 'projects' && route.projectId) || (route.view === 'exams' && route.examId) ? <TerminalLoading now="loading the terminal" /> : <PageLoading />}>
            {body}
          </Suspense>
        </ErrorBoundary>
      </main>
      {!FULL_SCREEN.has(route.view) && <Footer route={route} />}
      <UpdatePrompt />
      <Safety />
      <Suspense fallback={null}>
        <Celebrations />
      </Suspense>
    </div>
  );
}
