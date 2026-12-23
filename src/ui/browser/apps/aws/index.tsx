import { useState } from 'react';
import type { AppPageProps } from '../../Browser';
import { Acm } from './Acm';
import { Billing } from './Billing';
import { CloudWatch } from './CloudWatch';
import { A, Alert, type Ctx, type Flash, type Page } from './common';
import { Ec2 } from './Ec2';
import { ConsoleHome, SwitchRole, Unsupported } from './Home';
import { EventBridge } from './EventBridge';
import { Iam } from './Iam';
import { Kms } from './Kms';
import { Lambda } from './Lambda';
import { Logs } from './Logs';
import { Rds } from './Rds';
import { Route53 } from './Route53';
import { S3 } from './S3';
import { ChangePassword, SignIn } from './Signin';
import { Sns } from './Sns';
import { Vpc } from './Vpc';
import './aws.css';

/** Each service's side navigation: [path, label] (a heading when the path is empty). */
const NAV: Record<string, [string, string][]> = {
  ec2: [['/ec2/home', 'Dashboard'], ['', 'Instances'], ['/ec2/instances', 'Instances'], ['/ec2/launch', 'Launch instance'], ['/ec2/launch-templates', 'Launch Templates'], ['', 'Network & Security'], ['/ec2/security-groups', 'Security Groups'], ['/ec2/elastic-ips', 'Elastic IPs'], ['/ec2/key-pairs', 'Key Pairs'], ['', 'Elastic Block Store'], ['/ec2/volumes', 'Volumes'], ['', 'Load Balancing'], ['/ec2/load-balancers', 'Load Balancers'], ['/ec2/target-groups', 'Target Groups'], ['', 'Auto Scaling'], ['/ec2/auto-scaling-groups', 'Auto Scaling Groups']],
  s3: [['/s3/buckets', 'General purpose buckets']],
  iam: [['/iam/home', 'Dashboard'], ['', 'Access management'], ['/iam/users', 'Users'], ['/iam/roles', 'Roles'], ['/iam/policies', 'Policies']],
  vpc: [['/vpc/home', 'VPC dashboard'], ['', 'Virtual private cloud'], ['/vpc/vpcs', 'Your VPCs'], ['/vpc/subnets', 'Subnets'], ['/vpc/route-tables', 'Route tables'], ['/vpc/internet-gateways', 'Internet gateways'], ['/vpc/nat-gateways', 'NAT gateways'], ['', 'Security'], ['/ec2/security-groups', 'Security groups']],
  rds: [['/rds/home', 'Dashboard'], ['/rds/databases', 'Databases'], ['/rds/snapshots', 'Snapshots'], ['/rds/subnet-groups', 'Subnet groups']],
  route53: [['/route53/home', 'Dashboard'], ['/route53/hosted-zones', 'Hosted zones'], ['', 'Domains'], ['/route53/domains', 'Registered domains']],
  acm: [['/acm/certificates', 'List certificates'], ['/acm/request', 'Request certificate']],
  kms: [['/kms/aws-keys', 'AWS managed keys'], ['/kms/keys', 'Customer managed keys']],
  lambda: [['/lambda/functions', 'Functions'], ['/lambda/create', 'Create function']],
  events: [['', 'Buses'], ['/events/rules', 'Rules'], ['/events/create', 'Create rule']],
  sns: [['/sns/topics', 'Topics'], ['/sns/subscriptions', 'Subscriptions']],
  cloudwatch: [['', 'Alarms'], ['/cloudwatch/alarms', 'All alarms'], ['', 'Logs'], ['/cloudwatch/log-groups', 'Log groups']],
  billing: [['/billing/home', 'Home']],
};

/** Services that open on a list instead of a dashboard. */
const FIRST: Record<string, string> = { s3: '/s3/buckets', cloudwatch: '/cloudwatch/alarms', acm: '/acm/certificates', kms: '/kms/keys', lambda: '/lambda/functions', events: '/events/rules', sns: '/sns/topics' };

const fmtAccount = (a: string) => a.replace(/(\d{4})(\d{4})(\d{4})/, '$1-$2-$3');

/** The AWS Management Console, drawn from the page models the console server sends; actions call the AWS API. */
export default function AwsConsole({ page: raw, url, navigate, api }: AppPageProps) {
  const p = raw as Page;
  const [flashed, setFlashed] = useState<{ f: Flash; at: number } | null>(null);
  const setFlash = (f: Flash | null) => setFlashed(f ? { f, at: Date.now() } : null);
  // A message set by an action survives the navigation the action makes, not the learner's next one.
  const pathname = new URL(url).pathname;
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    if (flashed && Date.now() - flashed.at > 1500) setFlashed(null);
  }
  const flash = flashed?.f ?? null;
  const [menu, setMenu] = useState<'services' | 'account' | 'nav' | null>(null);
  const call: Ctx['call'] = (service, op, params = {}, opts = {}) => {
    const r = api('POST', '/api/call', { service, op, params, ...(opts.region ? { region: opts.region } : {}), ...(opts.files ? { files: opts.files } : {}) }, { wait: opts.wait });
    if (r.ok) return r.data as never;
    if (!opts.quiet) setFlash({ kind: 'error', text: <>{r.error}</> });
    return undefined;
  };
  const ctx: Ctx = { p, url, navigate, api, flash: setFlash, call };
  if (p.page === 'signin') return <div className="aws"><SignIn p={p} ctx={ctx} /></div>;
  if (p.page === 'change-password') return <div className="aws"><ChangePassword p={p} ctx={ctx} /></div>;

  const go = (to: string) => {
    setMenu(null);
    setFlash(null);
    navigate(to);
  };
  const nav = NAV[p.service];
  const path = new URL(url).pathname;
  const post = (to: string, body: unknown = {}) => {
    const r = api('POST', to, body, { read: true });
    if (r.ok && (r.data as { redirect?: string }).redirect) go((r.data as { redirect: string }).redirect);
  };
  const who = p.role ? p.role.display : `${p.user} @ ${fmtAccount(p.account)}`;
  return (
    <div className="aws">
      <header className="aws-top">
        <button type="button" className="aws-brand" onClick={() => go('/console/home')} aria-label="Console Home">
          Console
        </button>
        <button type="button" className="aws-top-btn" aria-expanded={menu === 'services'} onClick={() => setMenu(menu === 'services' ? null : 'services')}>
          Services
        </button>
        <span className="aws-spacer" />
        <label className="aws-region">
          <span className="sr-only">Region</span>
          {p.global ? (
            <span className="aws-top-btn" title="This service is global">
              Global
            </span>
          ) : (
            <select
              aria-label="Region"
              value={p.region}
              onChange={(e) => {
                api('POST', '/api/region', { region: e.target.value }, { read: true });
                go(path);
              }}
            >
              {p.regions.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name} {r.id}
                </option>
              ))}
            </select>
          )}
        </label>
        <button type="button" className="aws-top-btn aws-who" aria-expanded={menu === 'account'} style={p.role?.color ? { borderBottom: `3px solid ${p.role.color}` } : undefined} onClick={() => setMenu(menu === 'account' ? null : 'account')}>
          {who} ▾
        </button>
      </header>
      {menu === 'services' && (
        <div className="aws-dropdown aws-services" role="menu" aria-label="Services">
          {p.recent.length > 0 && (
            <>
              <h3>Recently visited</h3>
              <div className="aws-recent">
                {p.recent.map((id) => {
                  const s = p.services.find((x) => x.id === id);
                  return s ? (
                    <button key={id} type="button" role="menuitem" onClick={() => go(FIRST[id] ?? `/${id}/home`)}>
                      <span aria-hidden>{s.icon}</span> {s.name}
                    </button>
                  ) : null;
                })}
              </div>
            </>
          )}
          <h3>All services</h3>
          <div className="aws-service-grid">
            {p.services.map((s) => (
              <button key={s.id} type="button" role="menuitem" onClick={() => go(FIRST[s.id] ?? `/${s.id}/home`)}>
                <span aria-hidden>{s.icon}</span>
                <span>
                  <strong>{s.name}</strong>
                  <small className="muted">{s.summary}</small>
                </span>
              </button>
            ))}
          </div>
        </div>
      )}
      {menu === 'account' && (
        <div className="aws-dropdown aws-account" role="menu" aria-label="Account">
          <dl className="aws-kv">
            <div>
              <dt>Account ID</dt>
              <dd>{fmtAccount(p.account)}</dd>
            </div>
            <div>
              <dt>{p.role ? 'Currently active as' : 'IAM user'}</dt>
              <dd>{p.role ? `${p.role.name} (from ${p.user})` : p.user}</dd>
            </div>
          </dl>
          {!p.role && (
            <button type="button" role="menuitem" onClick={() => go(`/iam/users/${p.user}?tab=security`)}>
              Security credentials
            </button>
          )}
          {!p.role &&
            p.roleHistory.map((h) => (
              <button key={h.role} type="button" role="menuitem" onClick={() => post('/api/switchrole', { account: h.account, role: h.role, display: h.display, color: h.color })}>
                Switch to {h.display}
              </button>
            ))}
          {p.role ? (
            <button type="button" role="menuitem" onClick={() => post('/api/switchback')}>
              Switch back
            </button>
          ) : (
            <button type="button" role="menuitem" onClick={() => go('/switchrole/home')}>
              Switch role
            </button>
          )}
          <button type="button" role="menuitem" className="primary" onClick={() => post('/api/signout')}>
            Sign out
          </button>
        </div>
      )}
      <div className={`aws-body${nav ? ' with-nav' : ''}`}>
        {nav && (
          <nav className={`aws-side${menu === 'nav' ? ' open' : ''}`} aria-label={`${p.service} navigation`}>
            <button type="button" className="aws-side-toggle" aria-expanded={menu === 'nav'} onClick={() => setMenu(menu === 'nav' ? null : 'nav')}>
              ☰ {p.services.find((s) => s.id === p.service)?.name ?? 'Menu'}
            </button>
            <ul>
              {nav.map(([to, label], i) =>
                to ? (
                  <li key={to + label}>
                    <A to={to} ctx={{ ...ctx, navigate: go }}>
                      <span className={path === to || (!to.endsWith('/home') && path.startsWith(to + '/')) ? 'active' : ''}>{label}</span>
                    </A>
                  </li>
                ) : (
                  <li key={`h${i}`} className="aws-side-head">
                    {label}
                  </li>
                ),
              )}
            </ul>
          </nav>
        )}
        <div className="aws-main">
          {flash && (
            <Alert kind={flash.kind} onDismiss={() => setFlash(null)}>
              {flash.text}
            </Alert>
          )}
          <Route p={p} ctx={ctx} />
        </div>
      </div>
    </div>
  );
}

function Route({ p, ctx }: { p: Page; ctx: Ctx }) {
  switch (p.service) {
    case 'console':
      return <ConsoleHome p={p} ctx={ctx} />;
    case 'switchrole':
      return <SwitchRole p={p} ctx={ctx} />;
    case 'ec2':
      return <Ec2 key={p.view + p.id} p={p} ctx={ctx} />;
    case 's3':
      return <S3 key={p.view + p.id} p={p} ctx={ctx} />;
    case 'iam':
      return <Iam key={p.view + p.id} p={p} ctx={ctx} />;
    case 'vpc':
      return <Vpc key={p.view + p.id} p={p} ctx={ctx} />;
    case 'rds':
      return <Rds key={p.view + p.id} p={p} ctx={ctx} />;
    case 'route53':
      return <Route53 key={p.view + p.id} p={p} ctx={ctx} />;
    case 'acm':
      return <Acm key={p.view + p.id} p={p} ctx={ctx} />;
    case 'kms':
      return <Kms key={p.view + p.id} p={p} ctx={ctx} />;
    case 'lambda':
      return <Lambda key={p.view + p.id} p={p} ctx={ctx} />;
    case 'events':
      return <EventBridge key={p.view + p.id} p={p} ctx={ctx} />;
    case 'sns':
      return <Sns key={p.view + p.id} p={p} ctx={ctx} />;
    case 'cloudwatch':
      if (p.view === 'log-groups') return <Logs key={p.id} p={p} ctx={ctx} />;
      return <CloudWatch key={p.view + p.id} p={p} ctx={ctx} />;
    case 'billing':
      return <Billing p={p} ctx={ctx} />;
    default:
      return <Unsupported p={p} ctx={ctx} />;
  }
}
