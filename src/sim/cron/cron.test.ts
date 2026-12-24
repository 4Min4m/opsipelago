import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { strftime } from './commands';
import { parseCrontab } from './engine';
import { fires, parseSchedule } from './expr';
import { parseConfig } from './logrotate';

const at = (iso: string) => new Date(iso + 'Z');
const schedule = (line: string) => {
  const p = parseSchedule(line + ' cmd');
  if ('error' in p) throw new Error(p.error);
  return p.schedule;
};

describe('cron schedules', () => {
  it('date -Is prints the time in ISO 8601', () => {
    expect(makeShell().run('date -Is').out).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\+00:00\n$/);
  });

  it('matches lists, ranges, steps, names and nicknames', () => {
    expect(fires(schedule('*/15 * * * *'), at('2026-11-17T10:30:00'))).toBe(true);
    expect(fires(schedule('*/15 * * * *'), at('2026-11-17T10:31:00'))).toBe(false);
    expect(fires(schedule('0 2 * * *'), at('2026-11-17T02:00:00'))).toBe(true);
    expect(fires(schedule('0 9-17 * * mon-fri'), at('2026-11-17T12:00:00'))).toBe(true); // a Tuesday
    expect(fires(schedule('0 9-17 * * mon-fri'), at('2026-11-21T12:00:00'))).toBe(false); // a Saturday
    expect(fires(schedule('5,35 0 1 jan *'), at('2027-01-01T00:35:00'))).toBe(true);
    expect(fires(schedule('0 0 * * 7'), at('2026-11-22T00:00:00'))).toBe(true); // 7 is Sunday
    expect(fires(schedule('10-50/20 * * * *'), at('2026-11-17T10:30:00'))).toBe(true);
    const daily = parseSchedule('@daily /usr/local/bin/backup');
    expect('schedule' in daily && fires(daily.schedule, at('2026-11-17T00:00:00'))).toBe(true);
    expect('schedule' in daily && daily.rest).toBe('/usr/local/bin/backup');
  });

  it('matches either day field when both are restricted', () => {
    const s = schedule('0 0 13 * fri');
    expect(fires(s, at('2026-11-13T00:00:00'))).toBe(true); // the 13th, a Friday
    expect(fires(s, at('2026-11-20T00:00:00'))).toBe(true); // a Friday
    expect(fires(s, at('2026-12-13T00:00:00'))).toBe(true); // the 13th, a Sunday
    expect(fires(s, at('2026-11-17T00:00:00'))).toBe(false);
  });

  it('names the field that is wrong, like crontab', () => {
    const err = (line: string) => {
      const p = parseSchedule(line);
      return 'error' in p ? p.error : 'ok';
    };
    expect(err('60 * * * * cmd')).toBe('bad minute');
    expect(err('0 24 * * * cmd')).toBe('bad hour');
    expect(err('0 0 0 * * cmd')).toBe('bad day-of-month');
    expect(err('0 0 * 13 * cmd')).toBe('bad month');
    expect(err('0 0 * * funday cmd')).toBe('bad day-of-week');
    expect(err('*/0 * * * * cmd')).toBe('bad minute');
    expect(err('0 0 * * *')).toBe('bad command');
    expect(err('@fortnightly cmd')).toBe('bad time specifier');
    expect(err('*/5 * * * * cmd')).toBe('ok');
  });

  it('parses crontabs with variables, comments and (for system tabs) a user field', () => {
    const user = parseCrontab('# backups\nMAILTO=""\nPATH=/usr/local/bin:/usr/bin\n\n0 2 * * * backup.sh >> /var/log/backup.log 2>&1\n', 'student');
    expect(user.errors).toEqual([]);
    expect(user.jobs).toMatchObject([{ user: 'student', command: 'backup.sh >> /var/log/backup.log 2>&1', env: { MAILTO: '', PATH: '/usr/local/bin:/usr/bin' } }]);
    const system = parseCrontab('17 * * * * root run-parts /etc/cron.hourly\n*/5 * * * *\n', null);
    expect(system.jobs).toMatchObject([{ user: 'root', command: 'run-parts /etc/cron.hourly' }]);
    expect(system.errors).toEqual([{ line: 2, message: 'bad command' }]);
  });
});

describe('crontab and the cron daemon', () => {
  it('installs, lists and removes a crontab', () => {
    const t = makeShell();
    expect(t.run('crontab -l')).toMatchObject({ err: 'no crontab for student\n', code: 1 });
    expect(t.run('echo "*/5 * * * * date >> /home/student/beat.log" | crontab -')).toEqual({ out: '', err: '', code: 0 });
    expect(t.run('crontab -l').out).toBe('*/5 * * * * date >> /home/student/beat.log\n');
    expect(t.run('sudo ls -l /var/spool/cron/crontabs').out).toMatch(/-rw------- 1 student crontab .* student\n$/);
    t.run('echo "61 * * * * true" > bad.cron');
    expect(t.run('crontab bad.cron')).toMatchObject({ err: '"bad.cron":1: bad minute\nerrors in crontab file, can\'t install.\n', code: 1 });
    // A rejected file leaves the installed table alone.
    expect(t.run('crontab -l').out).toBe('*/5 * * * * date >> /home/student/beat.log\n');
    expect(t.run('crontab -u root -l').err).toBe('must be privileged to use -u\n');
    expect(t.run('sudo crontab -u student -l').out).toContain('beat.log');
    expect(t.run('crontab -r')).toMatchObject({ code: 0 });
    expect(t.run('crontab -r').err).toBe('no crontab for student\n');
    expect(t.run('crontab').err).toContain('file name must be specified for replace');
  });

  it('runs jobs as simulated time passes, as the right user, and logs them', () => {
    const t = makeShell();
    t.run('echo "*/10 * * * * whoami >> /tmp/who.log; pwd >> /tmp/who.log" | crontab -');
    t.run('sleep 60');
    const before = t.run('cat /tmp/who.log 2>/dev/null | wc -l').out;
    t.run('sleep 1800');
    const lines = t.read('/tmp/who.log').split('\n').filter(Boolean);
    expect(lines.length - Number(before)).toBe(6);
    expect(lines.slice(0, 2)).toEqual(['student', '/home/student']);
    expect(t.run('sudo grep -c "(student) CMD (whoami" /var/log/syslog').out).toBe(`${lines.length / 2}\n`);
    // The learner's own history and exit status are untouched by what cron ran.
    expect(t.state.commandLog.some((c) => c.argv[0] === 'whoami')).toBe(false);
    expect(t.run('journalctl -u cron --no-pager | tail -1').out).toContain('CRON');
  });

  it('runs system crontabs and stops when the service is stopped', () => {
    const t = makeShell();
    t.vfs().writeFile('/tmp/beat', '* * * * * root touch /var/tmp-beat\n');
    t.setup('sudo mkdir -p /etc/cron.d', 'sudo cp /tmp/beat /etc/cron.d/beat');
    t.run('sleep 120');
    expect(t.run('ls -l /var/tmp-beat').out).toMatch(/ root root /);
    t.setup('sudo rm /var/tmp-beat', 'sudo systemctl stop cron');
    t.run('sleep 300');
    expect(t.vfs().exists('/var/tmp-beat')).toBe(false);
    t.setup('sudo systemctl start cron');
    t.run('sleep 120');
    expect(t.vfs().exists('/var/tmp-beat')).toBe(true);
  });

  it('gives jobs a minimal environment: a relative command is not found', () => {
    const t = makeShell();
    t.setup('mkdir bin', 'printf "#!/bin/bash\\necho ran >> /home/student/out.log\\n" > bin/job.sh', 'chmod +x bin/job.sh');
    t.run('echo "* * * * * job.sh" | crontab -');
    t.run('sleep 120');
    expect(t.vfs().exists('/home/student/out.log')).toBe(false);
    expect(t.run('sudo grep -c "discarding output" /var/log/syslog').out).not.toBe('0\n');
    t.run('echo "* * * * * /home/student/bin/job.sh" | crontab -');
    t.run('sleep 120');
    expect(t.read('/home/student/out.log')).toContain('ran\n');
  });

  it('opens the editor for crontab -e and rejects a bad table on save', () => {
    const t = makeShell();
    const r = t.shell.run('crontab -e');
    expect(r.edit?.content).toContain('# m h  dom mon dow   command');
    expect(r.edit?.save('* * * * banana true\n')).toMatch(/bad day-of-week — not installed/);
    expect(r.edit?.save('0 3 * * * true\n')).toBeNull();
    expect(t.run('crontab -l').out).toBe('0 3 * * * true\n');
  });
});

describe('date', () => {
  it('prints and formats the simulated clock', () => {
    const t = makeShell();
    const now = new Date(t.state.clock + 1000);
    expect(t.run('date').out).toBe(strftime('%a %b %e %T %Z %Y', now) + '\n');
    expect(t.run('date +%F').out).toMatch(/^\d{4}-\d{2}-\d{2}\n$/);
    expect(t.run('date -u "+%Y%m%d-%H%M"').out).toMatch(/^\d{8}-\d{4}\n$/);
    expect(t.run('date -d @0 +%F_%T').out).toBe('1970-01-01_00:00:00\n');
    expect(t.run('date -d 2026-03-01 "+%A %j %s"').out).toBe('Sunday 060 1772323200\n');
    expect(t.run('echo "backup-$(date +%F).tar"').out).toMatch(/^backup-\d{4}-\d{2}-\d{2}\.tar\n$/);
    expect(t.run('date -d nonsense').err).toBe('date: invalid date ‘nonsense’\n');
    expect(t.run('date -q').code).toBe(1);
  });

  it('understands relative times (GNU date)', () => {
    const t = makeShell();
    const at = (ms: number) => new Date(ms).toISOString().slice(0, 19) + 'Z\n';
    const date = (expr: string, delta: number) => {
      const before = t.state.clock;
      expect(t.run(`date -u -d "${expr}" +%Y-%m-%dT%H:%M:%SZ`).out).toBe(at(before + 1000 + delta));
    };
    date('-1 hour', -3_600_000);
    date('10 minutes ago', -600_000);
    date('+2 days', 172_800_000);
  });
});

describe('logrotate', () => {
  const conf = '/var/log/app/*.log {\n    daily\n    rotate 3\n    compress\n    delaycompress\n    missingok\n    notifempty\n    create 0640 www-data www-data\n    postrotate\n        touch /tmp/reloaded\n    endscript\n}\n';
  const setup = () => {
    const t = makeShell();
    t.vfs().writeFile('/tmp/app.conf', conf);
    t.setup('sudo mkdir -p /var/log/app', 'sudo cp /tmp/app.conf /etc/logrotate-app.conf', 'echo line1 | sudo tee /var/log/app/access.log > /dev/null', 'sudo touch /var/log/app/empty.log');
    return t;
  };

  it('parses a configuration and reports mistakes with their line', () => {
    expect(parseConfig(conf, 'app.conf')).toMatchObject({ errors: [], blocks: [{ patterns: ['/var/log/app/*.log'], rules: { period: 'daily', rotate: 3, compress: true, delaycompress: true, notifempty: true, postrotate: ['touch /tmp/reloaded'] } }] });
    expect(parseConfig('/var/log/x.log {\n  rotate many\n  compres\n', 'x').errors).toEqual(["error: x:2 bad rotation count 'many'", "error: x:3 unknown option 'compres' -- ignoring line", "error: x: missing closing brace '}'"]);
  });

  it('rotates when forced: shifts old logs, compresses, recreates and runs postrotate', () => {
    const t = setup();
    expect(t.run('sudo logrotate -f /etc/logrotate-app.conf')).toEqual({ out: '', err: '', code: 0 });
    expect(t.run('ls /var/log/app').out).toBe('access.log  access.log.1  empty.log\n');
    expect(t.run('sudo cat /var/log/app/access.log.1').out).toBe('line1\n');
    expect(t.run('ls -l /var/log/app/access.log').out).toMatch(/^-rw-r----- 1 www-data www-data 0 /);
    expect(t.vfs().exists('/tmp/reloaded')).toBe(true);
    for (const n of [2, 3, 4]) {
      t.setup(`echo line${n} | sudo tee /var/log/app/access.log > /dev/null`, 'sudo logrotate -f /etc/logrotate-app.conf');
    }
    // rotate 3 keeps three old logs; all but the newest are compressed (delaycompress).
    expect(t.run('ls /var/log/app').out).toBe('access.log  access.log.1  access.log.2.gz  access.log.3.gz  empty.log\n');
    expect(t.run('sudo cat /var/log/app/access.log.3.gz').out).toBe('line2\n');
  });

  it('rotates by age without -f, and only then', () => {
    const t = setup();
    t.setup('sudo logrotate /etc/logrotate-app.conf');
    expect(t.run('ls /var/log/app').out).toBe('access.log  empty.log\n');
    t.setup('sleep 3600', 'sudo logrotate /etc/logrotate-app.conf');
    expect(t.run('ls /var/log/app').out).toBe('access.log  empty.log\n');
    t.setup('sleep 86400', 'sudo logrotate /etc/logrotate-app.conf');
    expect(t.run('ls /var/log/app').out).toBe('access.log  access.log.1  empty.log\n');
    expect(t.run('sudo cat /var/lib/logrotate/status').out).toContain('"/var/log/app/access.log" ');
  });

  it('explains what it would do in debug mode and reports missing logs', () => {
    const t = setup();
    const r = t.run('sudo logrotate -d -f /etc/logrotate-app.conf');
    expect(r.err).toContain('log needs rotating');
    expect(t.run('ls /var/log/app').out).toBe('access.log  empty.log\n');
    t.vfs().writeFile('/tmp/missing.conf', '/var/log/nope.log {\n  weekly\n}\n');
    expect(t.run('sudo logrotate /tmp/missing.conf')).toMatchObject({ err: 'error: stat of /var/log/nope.log failed: No such file or directory\n', code: 1 });
    expect(t.run('logrotate').code).toBe(1);
    expect(t.run('sudo logrotate /nope.conf').err).toBe('error: cannot stat /nope.conf: No such file or directory\n');
  });
});
