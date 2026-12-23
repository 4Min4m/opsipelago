import { describe, expect, it } from 'vitest';
import { apiCall, bookmarks, browse, type BrowseResult } from '../../browser';
import '../../packs/cloud';
import { cloud, q } from '../testkit';
import type { ConsolePage } from './pages';
import { LAB_PASSWORD } from './session';

const HOME = 'https://console.aws.amazon.com/console/home';
const page = (r: BrowseResult) => {
  if (r.kind !== 'page') throw new Error(`not a page: ${JSON.stringify(r)}`);
  return r.page as ConsolePage & { data: Record<string, { result: unknown } | { error: { code: string; message: string } }> };
};
const signin = (t: ReturnType<typeof cloud>, username = 'student', password = LAB_PASSWORD) => apiCall(t.state, 'https://console.aws.amazon.com/signin', 'POST', '/api/signin', { account: '1234-5678-9012', username, password });
const call = (t: ReturnType<typeof cloud>, service: string, op: string, params: Record<string, unknown> = {}) => apiCall(t.state, HOME, 'POST', '/api/call', { service, op, params });

describe('AWS Management Console', () => {
  it('sends a visitor without a session to the sign-in page, which shows the lab user', () => {
    const t = cloud();
    expect(bookmarks(t.state).map((b) => b.url)).toContain(HOME);
    const r = browse(t.state, HOME);
    expect(r.url).toBe('https://console.aws.amazon.com/signin?redirect_uri=%2Fconsole%2Fhome');
    const p = page(r);
    expect(p.page).toBe('signin');
    expect(p.lab).toEqual({ user: 'student', password: LAB_PASSWORD });
    // curl gets the redirect too
    expect(t.run('curl -sI https://console.aws.amazon.com/ec2/instances').out).toContain('Location: /signin?redirect_uri=%2Fec2%2Finstances');
    // the account sign-in URL lands on the same page with the account filled in
    expect(page(browse(t.state, 'https://123456789012.signin.aws.amazon.com/console')).prefill).toBe('123456789012');
  });

  it('signs in with the login profile and rejects anything else with the real message', () => {
    const t = cloud();
    const bad = signin(t, 'student', 'nope');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toBe('Your authentication information is incorrect. Please try again.');
    expect(signin(t, 'ghost', LAB_PASSWORD).ok).toBe(false);
    const good = signin(t);
    expect(good.ok && good.data).toEqual({ redirect: '/console/home' });
    const p = page(browse(t.state, HOME));
    expect(p.page).toBe('console/home');
    expect(p.user).toBe('student');
    expect((p.data.identity as { result: { Arn: string } }).result.Arn).toBe('arn:aws:iam::123456789012:user/student');
  });

  it('every console action is an API call as the signed-in user, so IAM decides', () => {
    const t = cloud();
    q(t, 'aws iam create-user --user-name viewer');
    q(t, 'aws iam attach-user-policy --user-name viewer --policy-arn arn:aws:iam::aws:policy/AmazonEC2ReadOnlyAccess');
    q(t, 'aws iam create-login-profile --user-name viewer --password Viewer-pass-1');
    expect(JSON.parse(q(t, 'aws iam get-login-profile --user-name viewer')).LoginProfile.PasswordResetRequired).toBe(false);
    expect(signin(t, 'viewer', 'Viewer-pass-1').ok).toBe(true);
    const p = page(browse(t.state, 'https://console.aws.amazon.com/ec2/instances'));
    expect(p.data.instances).toEqual({ result: { Reservations: [] } });
    const s3 = page(browse(t.state, 'https://console.aws.amazon.com/s3/buckets'));
    expect((s3.data.buckets as { error: { code: string } }).error.code).toBe('AccessDenied');
    const r = call(t, 'ec2', 'run-instances', { 'image-id': 'ami-04b70fa74e45c3917', 'instance-type': 't3.micro' });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('is not authorized to perform: ec2:RunInstances');
    expect(t.state.aws!.instances).toHaveLength(0);
  });

  it('launches, stops and terminates an instance; the CLI sees the same account', () => {
    const t = cloud();
    signin(t);
    const r = call(t, 'ec2', 'run-instances', { 'image-id': 'ami-04b70fa74e45c3917', 'instance-type': 't3.micro', 'tag-specifications': ['ResourceType=instance,Tags=[{Key=Name,Value=web-1}]'] });
    expect(r.ok).toBe(true);
    const id = (r.data as { Instances: { InstanceId: string }[] }).Instances[0].InstanceId;
    expect(q(t, `aws ec2 describe-instances --query 'Reservations[].Instances[].Tags[?Key==\`Name\`].Value[]' --output text`)).toBe('web-1');
    expect(call(t, 'ec2', 'stop-instances', { 'instance-ids': [id] }).ok).toBe(true);
    t.run('sleep 120');
    const detail = page(browse(t.state, `https://console.aws.amazon.com/ec2/instances/${id}`));
    expect(JSON.stringify(detail.data.instances)).toContain('"Name":"stopped"');
    expect(call(t, 'ec2', 'terminate-instances', { 'instance-ids': [id] }).ok).toBe(true);
  });

  it('downloads a new key pair to ~/Downloads with the mode a browser gives it', () => {
    const t = cloud();
    signin(t);
    const r = call(t, 'ec2', 'create-key-pair', { 'key-name': 'lab' });
    const pem = (r.data as { KeyMaterial: string }).KeyMaterial;
    expect(apiCall(t.state, HOME, 'POST', '/api/download', { name: 'lab.pem', content: pem }).ok).toBe(true);
    expect(t.run('ls -l ~/Downloads/lab.pem').out).toMatch(/^-rw-r--r-- 1 student student/);
  });

  it('uploads a file from the workstation to S3 and lists folders', () => {
    const t = cloud();
    signin(t);
    expect(call(t, 's3api', 'create-bucket', { bucket: 'opsipelago-site-7' }).ok).toBe(true);
    t.setup('mkdir -p ~/site/css', 'echo "<h1>hi</h1>" > ~/site/index.html');
    const home = apiCall(t.state, HOME, 'GET', '/api/files?dir=~');
    expect(home.ok && (home.data as { dir: string; entries: { name: string }[] }).dir).toBe('/home/student');
    expect(home.ok && (home.data as { entries: { name: string }[] }).entries.map((e) => e.name)).toContain('site');
    const files = apiCall(t.state, HOME, 'GET', '/api/files?dir=~/site');
    expect(files.ok && (files.data as { entries: { name: string; dir: boolean }[] }).entries.map((e) => e.name)).toEqual(['css', 'index.html']);
    expect(call(t, 's3api', 'put-object', { bucket: 'opsipelago-site-7', key: 'index.html', body: '/home/student/site/index.html', 'content-type': 'text/html' }).ok).toBe(true);
    expect(call(t, 's3api', 'put-object', { bucket: 'opsipelago-site-7', key: 'css/' }).ok).toBe(true);
    const p = page(browse(t.state, 'https://console.aws.amazon.com/s3/buckets/opsipelago-site-7'));
    const objs = (p.data.objects as { result: { Contents: { Key: string }[]; CommonPrefixes: { Prefix: string }[] } }).result;
    expect(objs.Contents.map((o) => o.Key)).toEqual(['index.html']);
    expect(objs.CommonPrefixes).toEqual([{ Prefix: 'css/' }]);
    expect(q(t, 'aws s3 cp s3://opsipelago-site-7/index.html -')).toBe('<h1>hi</h1>');
    // static website hosting from the console's Properties tab
    expect(call(t, 's3api', 'put-bucket-website', { bucket: 'opsipelago-site-7', 'website-configuration': '{"IndexDocument":{"Suffix":"index.html"}}' }).ok).toBe(true);
    expect(JSON.parse(q(t, 'aws s3api get-bucket-website --bucket opsipelago-site-7')).IndexDocument.Suffix).toBe('index.html');
  });

  it('makes a user with a reset-required password change it at first sign-in', () => {
    const t = cloud();
    q(t, 'aws iam create-user --user-name ana');
    q(t, 'aws iam create-login-profile --user-name ana --password First-pass-1 --password-reset-required');
    const r = signin(t, 'ana', 'First-pass-1');
    expect(r.ok && (r.data as { redirect: string }).redirect).toBe('/signin/change-password?redirect_uri=%2Fconsole%2Fhome');
    expect(page(browse(t.state, HOME)).page).toBe('change-password');
    const bad = apiCall(t.state, HOME, 'POST', '/api/change-password', { oldPassword: 'First-pass-1', newPassword: 'short', confirmPassword: 'short' });
    expect(!bad.ok && bad.error).toBe('Password does not conform to the account password policy.');
    expect(apiCall(t.state, HOME, 'POST', '/api/change-password', { oldPassword: 'First-pass-1', newPassword: 'Second-pass-2', confirmPassword: 'Second-pass-2' }).ok).toBe(true);
    expect(t.state.aws!.users.ana.login).toMatchObject({ password: 'Second-pass-2', reset: false });
    expect(page(browse(t.state, HOME)).page).toBe('console/home');
    expect(t.run('aws iam delete-user --user-name ana').err).toContain('must delete login profile first');
  });

  it('switches to a role the user may assume, and back', () => {
    const t = cloud();
    t.setup(`aws iam create-role --role-name auditor --assume-role-policy-document '{"Version":"2012-10-17","Statement":[{"Effect":"Allow","Principal":{"AWS":"arn:aws:iam::123456789012:root"},"Action":"sts:AssumeRole"}]}'`, 'aws iam attach-role-policy --role-name auditor --policy-arn arn:aws:iam::aws:policy/ReadOnlyAccess');
    signin(t);
    const bad = apiCall(t.state, HOME, 'POST', '/api/switchrole', { account: '123456789012', role: 'nope' });
    expect(!bad.ok && bad.error).toContain('Invalid information in one or more fields');
    expect(apiCall(t.state, HOME, 'POST', '/api/switchrole', { account: '123456789012', role: 'auditor', display: 'Audit' }).ok).toBe(true);
    const p = page(browse(t.state, HOME));
    expect(p.role).toMatchObject({ name: 'auditor', display: 'Audit' });
    expect((p.data.identity as { result: { Arn: string } }).result.Arn).toBe('arn:aws:sts::123456789012:assumed-role/auditor/student');
    const r = call(t, 's3api', 'create-bucket', { bucket: 'opsipelago-audit-1' });
    expect(!r.ok && r.error).toContain('assumed-role/auditor/student is not authorized to perform: s3:CreateBucket');
    expect(apiCall(t.state, HOME, 'POST', '/api/switchback', {}).ok).toBe(true);
    expect(page(browse(t.state, HOME)).role).toBeNull();
  });

  it('sessions end after 12 hours, on sign-out, and services it does not simulate say so', () => {
    const t = cloud();
    signin(t);
    expect(page(browse(t.state, 'https://console.aws.amazon.com/dynamodb/home')).page).toBe('unsupported');
    expect(page(browse(t.state, 'https://us-east-2.console.aws.amazon.com/ec2/instances')).region).toBe('us-east-2');
    apiCall(t.state, HOME, 'POST', '/api/signout', {});
    expect(page(browse(t.state, HOME)).page).toBe('signin');
    signin(t);
    t.run('sleep 43201');
    expect(page(browse(t.state, HOME)).page).toBe('signin');
  });

  it('builds every page without errors for an administrator', () => {
    const t = cloud();
    signin(t);
    t.setup('aws s3 mb s3://opsipelago-pages-1', `aws cloudwatch put-metric-alarm --alarm-name cpu --namespace AWS/EC2 --metric-name CPUUtilization --statistic Average --period 300 --evaluation-periods 1 --threshold 80 --comparison-operator GreaterThanThreshold`);
    const paths = ['/console/home', '/ec2/home', '/ec2/instances', '/ec2/launch', '/ec2/security-groups', '/ec2/key-pairs', '/ec2/volumes', '/ec2/elastic-ips', '/ec2/load-balancers', '/ec2/target-groups', '/s3/buckets', '/s3/buckets/opsipelago-pages-1', '/iam/home', '/iam/users', '/iam/users/student', '/iam/users/create', '/iam/roles', '/iam/policies', '/iam/policies/AdministratorAccess?arn=arn:aws:iam::aws:policy/AdministratorAccess', '/vpc/home', '/vpc/route-tables', '/cloudwatch/alarms', '/cloudwatch/alarms/cpu', '/billing/home'];
    const expected = new Set(['NoSuchWebsiteConfiguration', 'NoSuchBucketPolicy', 'NoSuchTagSet']);
    for (const p of paths) {
      const pg = page(browse(t.state, `https://console.aws.amazon.com${p}`));
      for (const [k, v] of Object.entries(pg.data)) if ('error' in v && !expected.has(v.error.code)) throw new Error(`${p} ${k}: ${v.error.code} ${v.error.message}`);
    }
  });
});
