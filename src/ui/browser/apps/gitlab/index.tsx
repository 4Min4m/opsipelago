import { useEffect, useRef } from 'react';
import type { AppPageProps } from '../../Browser';
import '../forge/forge.css';
import './gitlab.css';
import { Blob, Branches, CommitPage, Commits, Empty, Tree } from '../forge/Code';
import { Avatar, Link, StatusIcon, type Ctx, type FPage, type J } from '../forge/common';
import { useSite } from '../forge/shell';
import { at, GITLAB } from './common';
import { Environment, Environments } from './Environments';
import { MergeRequest, MrList, MrRows, NewMr } from './MergeRequests';
import { Job, Jobs, NewPipeline, Pipeline, Pipelines } from './Pipelines';
import { Settings } from './Settings';

function Projects({ ctx }: { ctx: Ctx }) {
  const { p } = ctx;
  return (
    <div className="fg-dash">
      <aside className="fg-box">
        <h1 className="fg-h3 fg-pad">Projects</h1>
        <ul className="fg-list">
          {(p.projects as J[]).map((r) => (
            <li key={r.slug} className="fg-row">
              <Avatar user={r.slug} />
              <Link ctx={ctx} to={`/${r.slug}`} className="fg-strong fg-grow">
                {r.slug}
              </Link>
              {r.status && <StatusIcon state={r.status.state} label={r.status.label} />}
            </li>
          ))}
        </ul>
      </aside>
      <section className="fg-box fg-grow" aria-label="Open merge requests">
        <h2 className="fg-h3 fg-pad fg-border-b">Open merge requests</h2>
        <MrRows ctx={ctx} rows={p.mrs} empty="No open merge requests in your projects." />
      </section>
    </div>
  );
}

/**
 * The simulated gitlab.com ("Pipelines"), in the same neutral style as the Code Hosting console, whose code pages it
 * shares: page models from `sim/ci/gitlab-web/`; buttons call the REST API that curl and `glab api` use.
 */
export default function GitLab(props: AppPageProps) {
  const p = props.page as unknown as FPage;
  const { ctx, liveBar, toasts } = useSite(props, { site: GITLAB, headers: { 'PRIVATE-TOKEN': p.token }, watching: !!p.live, ping: '/version', running: 'Jobs are running' });
  const path = new URL(props.url).pathname;
  const repo = p.repo;
  const tabs: [string, string, string][] = repo
    ? [
        ['code', 'Repository', `/${repo.slug}`],
        ['mrs', 'Merge requests', at(ctx, 'merge_requests')],
        ['pipelines', 'Pipelines', at(ctx, 'pipelines')],
        ['jobs', 'Jobs', at(ctx, 'jobs')],
        ['environments', 'Environments', at(ctx, 'environments')],
        ['settings', 'Settings', at(ctx, 'settings/ci_cd')],
      ]
    : [];
  // On a phone the tabs scroll sideways: keep the open one in view.
  const nav = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = nav.current?.querySelector<HTMLElement>('.active');
    if (el && nav.current) nav.current.scrollLeft = el.offsetLeft - nav.current.offsetLeft - 24;
  }, [repo?.tab]);
  return (
    <div className="fg gl">
      <header className="fg-top">
        <Link ctx={ctx} to="/" className="fg-brand">
          <span aria-hidden>⛓</span> Pipelines
        </Link>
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
          <div className="fg-repo-title">
            <Link ctx={ctx} to="/">
              {repo.owner}
            </Link>{' '}
            /{' '}
            <Link ctx={ctx} to={`/${repo.slug}`} className="fg-strong">
              {repo.name}
            </Link>
          </div>
          <nav ref={nav} className="fg-repo-tabs" aria-label="Project">
            {tabs.map(([id, label, to]) => (
              <Link key={id} ctx={ctx} to={to} className={repo.tab === id ? 'active' : ''}>
                {label}
                {id === 'mrs' && repo.openPulls ? <span className="fg-counter">{repo.openPulls}</span> : null}
              </Link>
            ))}
          </nav>
        </div>
      )}
      {liveBar}
      <div className="fg-main">
        {p.page === 'dashboard' && <Projects ctx={ctx} />}
        {p.page === 'empty' && <Empty ctx={ctx} />}
        {p.page === 'tree' && <Tree ctx={ctx} />}
        {p.page === 'blob' && <Blob ctx={ctx} />}
        {p.page === 'commits' && <Commits ctx={ctx} />}
        {p.page === 'commit' && <CommitPage ctx={ctx} />}
        {p.page === 'branches' && <Branches ctx={ctx} />}
        {p.page === 'mrs' && <MrList ctx={ctx} />}
        {p.page === 'mr-new' && <NewMr key={props.url} ctx={ctx} />}
        {p.page === 'mr' && <MergeRequest key={p.mr.iid} ctx={ctx} />}
        {p.page === 'pipelines' && <Pipelines ctx={ctx} />}
        {p.page === 'pipeline-new' && <NewPipeline key={path} ctx={ctx} />}
        {p.page === 'pipeline' && <Pipeline ctx={ctx} />}
        {p.page === 'jobs' && <Jobs ctx={ctx} />}
        {p.page === 'job' && <Job key={path} ctx={ctx} />}
        {p.page === 'environments' && <Environments ctx={ctx} />}
        {p.page === 'environment' && <Environment key={path} ctx={ctx} />}
        {p.page === 'settings' && <Settings key={path} ctx={ctx} />}
        {p.page === 'not-found' && (
          <div className="fg-notfound">
            <h1>404</h1>
            <p>Page not found. Make sure the address is correct and the page hasn’t moved.</p>
            {p.what && <p className="fg-muted small">Nothing at {String(p.what)} on this simulated site: only the starting state’s projects exist.</p>}
            <Link ctx={ctx} to="/">
              Go to your projects
            </Link>
          </div>
        )}
      </div>
      {toasts}
    </div>
  );
}
