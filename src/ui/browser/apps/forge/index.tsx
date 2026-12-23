import type { AppPageProps } from '../../Browser';
import './forge.css';
import { ActionsList, Job, Run } from './Actions';
import { Blob, Branches, CommitPage, Commits, Dashboard, Empty, Tree } from './Code';
import { GITHUB, Link, type FPage, type J } from './common';
import { Compare, Pull, PullsList } from './Pulls';
import { Settings } from './Settings';
import { useSite } from './shell';

/** The pages need the clock to move while a run is going: checks still running on a run, job or pull request. */
function isLive(p: FPage): boolean {
  if (p.live) return true;
  return p.page === 'pull' && !!p.merge && (p.merge.checks as J[]).some((c) => c.bucket === 'pending');
}

/**
 * The simulated github.com, drawn in a neutral style ("Forge"): page models from the server, buttons call
 * api.github.com with the session's token (the same REST API curl and the gh CLI use).
 */
export default function Forge(props: AppPageProps) {
  const p = props.page as unknown as FPage;
  const { ctx, liveBar, toasts } = useSite(props, { site: GITHUB, headers: { Authorization: `token ${p.token}` }, watching: isLive(p), ping: '/', running: 'Checks are running' });
  const { url } = props;
  const path = new URL(url).pathname;

  const repo = p.repo;
  const tabs: [string, string, string, number | null][] = repo
    ? [
        ['code', 'Code', `/${repo.slug}`, null],
        ['pulls', 'Pull requests', `/${repo.slug}/pulls`, repo.openPulls ?? null],
        ['actions', 'Actions', `/${repo.slug}/actions`, null],
        ['settings', 'Settings', `/${repo.slug}/settings`, null],
      ]
    : [];
  return (
    <div className="fg">
      <header className="fg-top">
        <Link ctx={ctx} to="/" className="fg-brand">
          <span aria-hidden>◆</span> Forge
        </Link>
        {repo && (
          <span className="fg-top-repo">
            <Link ctx={ctx} to="/">
              {repo.owner}
            </Link>{' '}
            /{' '}
            <Link ctx={ctx} to={`/${repo.slug}`} className="fg-strong">
              {repo.name}
            </Link>
          </span>
        )}
        <span className="fg-grow" />
        <span className="fg-top-user" title={`Signed in as ${p.user}`}>
          <span className="fg-avatar small" aria-hidden>
            {p.user.slice(0, 1).toUpperCase()}
          </span>
          <span className="fg-hide-narrow">{p.user}</span>
        </span>
      </header>
      {repo && (
        <div className="fg-repo-head">
          <div className="fg-row fg-wrap">
            <h1 className="fg-repo-title">
              <Link ctx={ctx} to="/">
                {repo.owner}
              </Link>{' '}
              /{' '}
              <Link ctx={ctx} to={`/${repo.slug}`} className="fg-strong">
                {repo.name}
              </Link>
            </h1>
            {repo.private !== false && <span className="fg-label">Private</span>}
          </div>
          <nav className="fg-repo-tabs" aria-label="Repository">
            {tabs.map(([id, label, to, n]) => (
              <Link key={id} ctx={ctx} to={to} className={repo.tab === id ? 'active' : ''}>
                {label}
                {n ? <span className="fg-counter">{n}</span> : null}
              </Link>
            ))}
          </nav>
        </div>
      )}
      {liveBar}
      <div className="fg-main">
        {p.page === 'dashboard' && <Dashboard ctx={ctx} />}
        {p.page === 'empty' && <Empty ctx={ctx} />}
        {p.page === 'tree' && <Tree ctx={ctx} />}
        {p.page === 'blob' && <Blob ctx={ctx} />}
        {p.page === 'commits' && <Commits ctx={ctx} />}
        {p.page === 'commit' && <CommitPage ctx={ctx} />}
        {p.page === 'branches' && <Branches ctx={ctx} />}
        {p.page === 'pulls' && <PullsList ctx={ctx} />}
        {p.page === 'compare' && <Compare key={url} ctx={ctx} />}
        {p.page === 'pull' && <Pull key={`${path}`} ctx={ctx} />}
        {p.page === 'actions' && <ActionsList ctx={ctx} />}
        {p.page === 'run' && <Run ctx={ctx} />}
        {p.page === 'job' && <Job key={path} ctx={ctx} />}
        {p.page === 'settings' && <Settings key={path} ctx={ctx} />}
        {p.page === 'not-found' && (
          <div className="fg-notfound">
            <h1>404</h1>
            <p>This is not the web page you are looking for.</p>
            {p.what && <p className="fg-muted small">Nothing at {String(p.what)} on this simulated site: only the starting state’s repositories exist.</p>}
            <Link ctx={ctx} to="/">
              Go to your dashboard
            </Link>
          </div>
        )}
      </div>
      {toasts}
    </div>
  );
}
