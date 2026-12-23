import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { nextElapse, normalizeCalendar, parseCalendar, parseTimespan } from './calendar';
import { parseUnit } from './unitfile';

const SCRIPT = "printf '#!/bin/bash\\necho \"report for $(date +%%F)\" >> /var/log/report.log\\n' | sudo tee /usr/local/bin/report.sh > /dev/null";
const SERVICE = "printf '[Unit]\\nDescription=Daily report\\n\\n[Service]\\nType=oneshot\\nExecStart=/usr/local/bin/report.sh\\n' | sudo tee /etc/systemd/system/report.service > /dev/null";
const timer = (body: string) => `printf '[Unit]\\nDescription=Report timer\\n\\n[Timer]\\n${body}\\n\\n[Install]\\nWantedBy=timers.target\\n' | sudo tee /etc/systemd/system/report.timer > /dev/null`;

function lab(timerBody = 'OnCalendar=*-*-* 06:00:00') {
  const t = makeShell();
  t.setup(SCRIPT, 'sudo chmod +x /usr/local/bin/report.sh', SERVICE, timer(timerBody), 'sudo systemctl daemon-reload');
  return t;
}

describe('calendar events', () => {
  const at = Date.UTC(2026, 10, 3, 9, 0, 0); // Tue 2026-11-03 09:00 UTC
  const next = (e: string, from = at) => new Date(nextElapse(parseCalendar(e), from)!).toISOString();

  it('normalizes like systemd-analyze', () => {
    expect(normalizeCalendar(parseCalendar('daily'))).toBe('*-*-* 00:00:00');
    expect(normalizeCalendar(parseCalendar('weekly'))).toBe('Mon *-*-* 00:00:00');
    expect(normalizeCalendar(parseCalendar('Mon..Fri 9:30'))).toBe('Mon..Fri *-*-* 09:30:00');
    expect(normalizeCalendar(parseCalendar('Sat,Sun *-*-1/2 4:0'))).toBe('Sat,Sun *-*-01/2 04:00:00');
    expect(normalizeCalendar(parseCalendar('*:0/15'))).toBe('*-*-* *:00/15:00');
    expect(normalizeCalendar(parseCalendar('11-03'))).toBe('*-11-03 00:00:00');
    expect(normalizeCalendar(parseCalendar('2026-12-24 18:00 UTC'))).toBe('2026-12-24 18:00:00');
  });

  it('finds the next elapse', () => {
    expect(next('daily')).toBe('2026-11-04T00:00:00.000Z');
    expect(next('*-*-* 02:30')).toBe('2026-11-04T02:30:00.000Z');
    expect(next('*:0/15')).toBe('2026-11-03T09:15:00.000Z');
    expect(next('Mon..Fri 09:00')).toBe('2026-11-04T09:00:00.000Z');
    expect(next('Sat,Sun 10:00')).toBe('2026-11-07T10:00:00.000Z');
    expect(next('monthly')).toBe('2026-12-01T00:00:00.000Z');
    expect(nextElapse(parseCalendar('2025-01-01'), at)).toBeNull();
  });

  it('refuses what systemd refuses', () => {
    for (const bad of ['Mon-Fry 9:00', '25:00', '*-13-01', 'every day', '', '9']) expect(() => parseCalendar(bad), bad).toThrow();
  });

  it('reads time spans', () => {
    expect(parseTimespan('5min')).toBe(300_000);
    expect(parseTimespan('1h 30min')).toBe(5_400_000);
    expect(parseTimespan('90')).toBe(90_000);
    expect(parseTimespan('2 days')).toBe(172_800_000);
    expect(parseTimespan('soon')).toBeNull();
  });

  it('parses a timer unit, with warnings for what it ignores', () => {
    const cfg = parseUnit('x.timer', '[Timer]\nOnCalendar=tomorrow-ish\nOnBootSec=10min\nPersistent=true\n');
    expect(cfg.timer).toMatchObject({ onCalendar: [], onBootSec: 600_000, persistent: true, unit: 'x.service' });
    expect(cfg.warnings[0]).toBe('/etc/systemd/system/x.timer:2: Failed to parse calendar specification, ignoring: tomorrow-ish');
    expect(parseUnit('y.timer', '[Timer]\nPersistent=true\n').badSetting).toBe('y.timer: Timer unit lacks value setting. Refusing.');
  });
});

describe('timer units', () => {
  it('a calendar timer starts its oneshot service when due, and catches up after a long sleep', () => {
    const t = lab();
    expect(t.run('sudo systemctl enable --now report.timer').out).toBe('Created symlink /etc/systemd/system/timers.target.wants/report.timer → /etc/systemd/system/report.timer.\n');
    expect(t.run('systemctl is-active report.timer').out).toBe('active\n');
    expect(t.run('systemctl status report.timer').out).toMatch(/Active: active \(waiting\)[\s\S]*Trigger: Wed 2026-11-04 06:00:00 UTC; 20h 59min left\n {3}Triggers: ○ report.service/);
    t.setup('sleep 3d');
    expect(t.run('cat /var/log/report.log').out).toBe('report for 2026-11-04\nreport for 2026-11-05\nreport for 2026-11-06\n');
    const status = t.run('systemctl status report.service').out;
    expect(status).toContain('Active: inactive (dead) since Fri 2026-11-06 06:00:01 UTC');
    expect(status).toContain('TriggeredBy: ● report.timer');
    expect(status).toContain('(code=exited, status=0/SUCCESS)');
    const timers = t.run('systemctl list-timers').out;
    expect(timers).toMatch(/^NEXT +LEFT +LAST +PASSED +UNIT +ACTIVATES\n/);
    expect(timers).toContain('Sat 2026-11-07 06:00:00 UTC');
    expect(timers).toContain('Fri 2026-11-06 06:00:00 UTC');
    expect(timers).toContain('report.timer report.service');
    expect(t.run('systemctl list-units --type=timer').out).toContain('report.timer loaded active   waiting Report timer');
  });

  it('a stopped timer does not fire; Persistent= runs a missed elapse when it starts again', () => {
    const t = lab('OnCalendar=*-*-* 06:00:00\nPersistent=true');
    t.setup('sudo systemctl start report.timer', 'sleep 1d', 'sudo systemctl stop report.timer', 'sleep 2d');
    expect(t.run('cat /var/log/report.log').out).toBe('report for 2026-11-04\n');
    t.setup('sudo systemctl start report.timer');
    expect(t.run('cat /var/log/report.log').out).toBe('report for 2026-11-04\nreport for 2026-11-06\n');
    expect(t.run('systemctl list-timers').out).toContain('Sat 2026-11-07 06:00:00 UTC');
  });

  it('monotonic timers: OnBootSec elapses at once (booted long ago), then OnUnitActiveSec repeats', () => {
    const t = lab('OnBootSec=5min\nOnUnitActiveSec=1h');
    t.setup('sudo systemctl start report.timer');
    expect(t.run('wc -l < /var/log/report.log').out).toBe('1\n');
    t.setup('sleep 3h');
    expect(t.run('wc -l < /var/log/report.log').out).toBe('4\n');
  });

  it('errors: a missing unit, a script that fails, no root', () => {
    const t = lab();
    expect(t.run('systemctl start report.timer')).toMatchObject({ code: 1, err: expect.stringContaining('Failed to start report.timer: Interactive authentication required.') });
    t.setup('sudo rm /etc/systemd/system/report.service');
    expect(t.run('sudo systemctl start report.timer')).toMatchObject({ code: 5, err: 'Failed to start report.timer: Unit report.service not found.\n' });
    const u = makeShell();
    u.setup("printf '#!/bin/bash\\necho cannot reach the database >&2\\nexit 3\\n' | sudo tee /usr/local/bin/fail.sh > /dev/null", 'sudo chmod +x /usr/local/bin/fail.sh', "printf '[Service]\\nType=oneshot\\nExecStart=/usr/local/bin/fail.sh\\n' | sudo tee /etc/systemd/system/fail.service > /dev/null");
    expect(u.run('sudo systemctl start fail')).toMatchObject({ code: 1, err: expect.stringContaining('Job for fail.service failed because the control process exited with error code.') });
    const j = u.run('journalctl -u fail').out;
    expect(j).toContain('fail.sh[');
    expect(j).toContain(']: cannot reach the database');
    expect(j).toContain("fail.service: Main process exited, code=exited, status=3/FAILURE");
    expect(u.run('systemctl is-failed fail').out).toBe('failed\n');
  });

  it('RemainAfterExit= keeps a oneshot active (exited)', () => {
    const t = makeShell();
    t.setup("printf '[Service]\\nType=oneshot\\nRemainAfterExit=yes\\nExecStart=/usr/bin/true\\n' | sudo tee /etc/systemd/system/setup.service > /dev/null", 'sudo systemctl start setup');
    expect(t.run('systemctl status setup').out).toContain('Active: active (exited) since');
    expect(t.run('systemctl is-active setup').out).toBe('active\n');
  });

  it('systemd-analyze calendar', () => {
    const t = makeShell();
    expect(t.run("systemd-analyze calendar 'Mon..Fri 9:00' --iterations=2").out).toBe(
      '  Original form: Mon..Fri 9:00\nNormalized form: Mon..Fri *-*-* 09:00:00\n    Next elapse: Wed 2026-11-04 09:00:00 UTC\n       From now: 23h 59min left\n       Iter. #2: Thu 2026-11-05 09:00:00 UTC\n',
    );
    expect(t.run("systemd-analyze calendar 'Mon-Fry'")).toMatchObject({ code: 1, err: "Failed to parse calendar specification 'Mon-Fry': Invalid argument\n" });
    expect(t.run('systemd-analyze blame')).toMatchObject({ code: 1, err: expect.stringContaining('not simulated') });
  });
});
