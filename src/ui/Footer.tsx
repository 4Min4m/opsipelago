import { APP_NAME, AUTHOR, REPO_PUBLIC, REPO_URL } from '../config/site';
import { PAGE_TITLES } from './pages/titles';
import { PAGE_IDS, routePath, Route } from './router';
import { CommunityLink, ReportLink, SuggestLessonLink } from './ReportLink';

/** The site's own links: every lesson, the content pages, the author's links, Report a mistake, Suggest a lesson. */
export function FooterLinks({ route, onNavigate }: { route: Route; onNavigate?: () => void }) {
  const external = [
    REPO_PUBLIC && { label: 'GitHub', href: REPO_URL },
    AUTHOR.linkedin && { label: 'LinkedIn', href: AUTHOR.linkedin },
    AUTHOR.website && { label: "Author's website", href: AUTHOR.website },
  ].filter((l): l is { label: string; href: string } => !!l);
  return (
    <nav
      className="footer-links"
      aria-label="About this site"
      onClick={(e) => {
        // A link to a page of this site closes the menu it sits in; Report a mistake opens its dialog over it.
        if (onNavigate && (e.target as Element).closest('a[href^="/"]')) onNavigate();
      }}
    >
      <a href={routePath({ view: 'lessons' })} aria-current={route.view === 'lessons' ? 'page' : undefined}>
        Every lesson
      </a>
      {PAGE_IDS.map((p) => (
        <a key={p} href={routePath({ view: 'page', page: p })} aria-current={route.view === 'page' && route.page === p ? 'page' : undefined}>
          {PAGE_TITLES[p]}
        </a>
      ))}
      {external.map((l) => (
        <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer">
          {l.label} ↗
        </a>
      ))}
      <ReportLink context={() => ({ where: route.view === 'page' ? `the ${PAGE_TITLES[route.page]} page` : `the page ${window.location.pathname}` })} />
      <CommunityLink />
      <SuggestLessonLink />
    </nav>
  );
}

/** Pages a phone shows the footer on: reading pages. Elsewhere its links are in the Menu (design-qa.md). */
const PHONE_FOOTER: ReadonlySet<Route['view']> = new Set(['page', 'lessons']);

/**
 * The footer on the overview pages. Below 768 px it would stay on screen under every page, so there it is shown on
 * the reading pages only; the Menu holds the same links.
 */
export function Footer({ route }: { route: Route }) {
  return (
    <footer className={PHONE_FOOTER.has(route.view) ? 'app-footer' : 'app-footer app-footer--wide-only'}>
      <span className="muted">{APP_NAME} · free · source-available · runs in your browser · all tools are simulated</span>
      <FooterLinks route={route} />
    </footer>
  );
}
