import { describe, expect, it } from 'vitest';
import './index';
import { createShell } from './core';

const run = (line: string) => {
  const r = createShell().run(line);
  return { out: r.output.filter((c) => c.stream === 'stdout').map((c) => c.text).join(''), code: r.exitCode };
};

describe('--version of the pack tools', () => {
  it.each([
    ['aws --version', /^aws-cli\/2\.\d+\.\d+ Python\/3\.\d+\.\d+ Linux\/6\.8\.0-1015-aws exe\/x86_64\.ubuntu\.24\n$/],
    ['helm version --short', /^v3\.16\.2\+g13654a5\n$/],
    ['psql --version', /^psql \(PostgreSQL\) 16\.4 \(Ubuntu 16\.4-0ubuntu0\.24\.04\.1\)\n$/],
    ['psql -V', /^psql \(PostgreSQL\) 16\.4/],
    ['promtool --version', /^promtool, version 3\.0\.1 \(branch: HEAD, revision: \w+\)\n  build user: .*\n  build date: .*\n  go version: .*\n  platform: +linux\/amd64\n  tags: .*\n$/],
    ['amtool --version', /^amtool, version 0\.27\.0 \(branch: HEAD/],
    ['logcli --version', /^logcli, version 3\.3\.0 \(branch: HEAD/],
    ['kafka-topics.sh --version', /^3\.6\.2 \(Commit:[0-9a-f]{16}\)\n$/],
    ['redis-cli --version', /^redis-cli 7\.0\.15\n$/],
  ])('%s', (line, expected) => {
    const r = run(line);
    expect(r.code).toBe(0);
    expect(r.out).toMatch(expected);
  });

  it('aws --version is only the bare flag; elsewhere it stays an argument error', () => {
    expect(run('aws s3 ls --version').code).not.toBe(0);
  });
});
