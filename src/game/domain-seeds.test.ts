import { describe, expect, it } from 'vitest';
import '../sim';
import './packs/cloud';
import { createShell } from '../sim/core';
import { evaluateInfra } from './infraChecks';
import { buildInitialState } from './initialState';
import { validate } from './validators';

const spec = {
  aws: {
    domains: [{ name: 'opsi-shop.com' }, { name: 'opsi-blog.com' }],
    zones: [
      { name: 'opsi-shop.com', records: [{ name: 'www.opsi-shop.com', type: 'A', values: ['192.0.2.1'] }] },
      { name: 'opsi-blog.com', delegated: true, records: [{ name: 'opsi-blog.com', type: 'TXT', values: ['"hi"'] }] },
    ],
    kmsKeys: [{ alias: 'reports', rotation: true }],
    buckets: [{ name: 'opsi-reports', objects: { 'old.csv': 'a,b\n' }, encryption: 'alias/reports' }, { name: 'opsi-aws-key', encryption: 'aws:kms' }],
  },
};

describe('names and keys in a starting state', () => {
  it('seeds domains, zones, keys and bucket encryption', () => {
    const state = buildInitialState(spec);
    const has = (kind: string, where: Record<string, string | number | boolean>) => evaluateInfra({ type: 'awsResource', kind, where } as Parameters<typeof evaluateInfra>[0], state);
    expect(has('hostedZone', { name: 'opsi-shop.com', delegated: false })).toBe(true);
    expect(has('hostedZone', { name: 'opsi-blog.com', delegated: true })).toBe(true);
    expect(has('kmsKey', { alias: 'reports', state: 'Enabled', rotation: true })).toBe(true);
    expect(has('bucket', { name: 'opsi-reports', sse: 'aws:kms', kmsAlias: 'reports' })).toBe(true);
    expect(has('bucket', { name: 'opsi-aws-key', kmsAlias: 'aws/s3' })).toBe(true);
    expect(has('object', { key: 'old.csv', sse: 'AES256' })).toBe(true);
    const run = (c: string) => createShell(state).run(c).output.map((o) => o.text).join('');
    expect(run('dig +short TXT opsi-blog.com')).toBe('"hi"\n');
    expect(run('dig +short SOA opsi-blog.com')).toContain('awsdns-hostmaster.amazon.com.');
    expect(run('dig +short www.opsi-shop.com')).toBe('');
    expect(run('echo x > n.csv && aws s3 cp n.csv s3://opsi-reports/new.csv > /dev/null && aws s3api head-object --bucket opsi-reports --key new.csv')).toContain('"aws:kms"');
  });

  it('a check can ask the public DNS on a copy of the machine', () => {
    const state = buildInitialState(spec);
    const r = (name: string, stdout: string) => validate({ checks: [{ type: 'commandResult', command: `dig +short TXT ${name}`, stdout }] }, { state, history: [] } as never);
    expect(JSON.stringify(r('opsi-blog.com', '^"hi"'))).toContain('"passed":true');
    expect(JSON.stringify(r('opsi-shop.com', 'hi'))).toContain('"passed":false');
  });
});
