import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import '../../src/sim/index';
import { lessons } from '../../src/content/index';
import { cheatsheetEntries, cheatsheetShell } from './cheatsheet';

const allow = JSON.parse(readFileSync(join(__dirname, '..', 'cheatsheet-allow.json'), 'utf8')) as { notes: string[]; unknown: string[] };

describe('cheatsheetEntries', () => {
  it('splits alternatives and tells commands from snippets', () => {
    expect(cheatsheetEntries('docker ps · docker ps -a').map((e) => e.kind)).toEqual(['shell', 'shell']);
    expect(cheatsheetEntries('man ls / ls --help')).toHaveLength(2);
    expect(cheatsheetEntries('systemctl is-active / is-enabled NAME')).toHaveLength(1);
    expect(cheatsheetEntries('kind: PodChaos')[0].kind).toBe('snippet');
    expect(cheatsheetEntries('rate(http_requests_total[5m])')[0].kind).toBe('snippet');
    expect(cheatsheetEntries('module "x" { source = "./m" }')[0].kind).toBe('snippet');
    expect(cheatsheetEntries('AWS_PROFILE=prod aws s3 ls')[0]).toMatchObject({ kind: 'shell', command: 'aws' });
    expect(cheatsheetEntries('frobnicate --now')[0]).toMatchObject({ kind: 'unknown', command: 'frobnicate' });
  });
});

describe('Learn cheatsheets', () => {
  const seen = { notes: [] as string[], unknown: [] as string[] };
  for (const l of lessons) {
    for (const c of l.learn?.cheatsheet ?? []) {
      for (const e of cheatsheetEntries(c.cmd)) {
        const key = `${l.id}: ${e.text}`;
        if (e.kind === 'unknown') seen.unknown.push(key);
        if (e.kind !== 'shell') continue;
        it(`${key} is accepted by the simulator`, () => {
          const out = cheatsheetShell(e.runnable).run(e.runnable).output.map((o) => o.text).join('');
          const note = /^opsipelago: .*$/m.exec(out)?.[0];
          if (note && !allow.notes.includes(key)) throw new Error(`${key}\n  ${note}\n  (simulate it, change the entry, or add it to scripts/cheatsheet-allow.json after review)`);
          // Node tools (kubeadm, etcdctl) are only installed on cluster nodes, so "command not found" on the
          // workstation is fine; a line the shell cannot parse is not.
          expect(out).not.toMatch(/syntax error/);
        });
      }
    }
  }

  it('every entry that is neither a command nor a snippet has been reviewed', () => {
    expect(seen.unknown.filter((k) => !allow.unknown.includes(k))).toEqual([]);
  });

  it('the allow list holds no stale entries', () => {
    expect(allow.unknown.filter((k) => !seen.unknown.includes(k))).toEqual([]);
  });
});
