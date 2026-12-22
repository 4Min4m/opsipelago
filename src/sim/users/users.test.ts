import { describe, expect, it } from 'vitest';
import { runCheck } from '../../game/validators';
import { makeShell } from '../testing';
import { checkSudoersText, sudoDecision } from './sudoers';

describe('accounts', () => {
  it('creates users with their own group, home and shell, and keeps /etc files in sync', () => {
    const t = makeShell();
    expect(t.run('useradd -m -s /bin/bash -c "Deploy bot" deploy')).toMatchObject({ err: 'useradd: Permission denied.\nuseradd: cannot lock /etc/passwd; try again later.\n', code: 1 });
    expect(t.run('sudo useradd -m -s /bin/bash -c "Deploy bot" deploy')).toEqual({ out: '', err: '', code: 0 });
    expect(t.run('getent passwd deploy').out).toBe('deploy:x:1001:1001:Deploy bot:/home/deploy:/bin/bash\n');
    expect(t.run('grep deploy /etc/passwd /etc/group').out).toBe('/etc/passwd:deploy:x:1001:1001:Deploy bot:/home/deploy:/bin/bash\n/etc/group:deploy:x:1001:\n');
    expect(t.run('id deploy').out).toBe('uid=1001(deploy) gid=1001(deploy) groups=1001(deploy)\n');
    expect(t.run('sudo ls -ld /home/deploy').out).toMatch(/^drwxr-x--- \d+ deploy deploy /);
    // The files that were there before are unchanged for the accounts that already existed.
    expect(t.run('head -1 /etc/passwd').out).toBe('root:x:0:0:root:/root:/bin/bash\n');
  });

  it('reports the errors useradd, usermod, userdel and groupadd report', () => {
    const t = makeShell();
    expect(t.run('sudo useradd student')).toMatchObject({ err: "useradd: user 'student' already exists\n", code: 9 });
    expect(t.run('sudo useradd -G nope bob')).toMatchObject({ err: "useradd: group 'nope' does not exist\n", code: 6 });
    expect(t.run('sudo useradd -u 1000 bob')).toMatchObject({ err: 'useradd: UID 1000 is not unique\n', code: 4 });
    expect(t.run('sudo useradd Bad.Name')).toMatchObject({ code: 3 });
    expect(t.run('sudo usermod -aG docker ghost')).toMatchObject({ err: "usermod: user 'ghost' does not exist\n", code: 6 });
    expect(t.run('sudo usermod -a student')).toMatchObject({ err: 'usermod: -a flag is ONLY allowed with the -G flag\n', code: 2 });
    expect(t.run('sudo userdel ghost')).toMatchObject({ err: "userdel: user 'ghost' does not exist\n", code: 6 });
    expect(t.run('sudo groupadd docker')).toMatchObject({ err: "groupadd: group 'docker' already exists\n", code: 9 });
    expect(t.run('sudo groupdel student')).toMatchObject({ err: "groupdel: cannot remove the primary group of user 'student'\n", code: 8 });
    expect(t.run('useradd').code).toBe(2);
  });

  it('manages group membership', () => {
    const t = makeShell();
    t.setup('sudo groupadd ops', 'sudo useradd -m alice', 'sudo usermod -aG ops,docker alice');
    // Supplementary groups come in /etc/group order.
    expect(t.run('groups alice').out).toBe('alice : alice docker ops\n');
    expect(t.run('getent group ops').out).toBe('ops:x:1001:alice\n');
    // -G without -a replaces the supplementary groups.
    t.setup('sudo usermod -G ops alice');
    expect(t.run('id -nG alice').out).toBe('alice ops\n');
    expect(t.run('sudo gpasswd -a alice docker').out).toBe('Adding user alice to group docker\n');
    expect(t.run('sudo gpasswd -d alice ops').out).toBe('Removing user alice from group ops\n');
    expect(t.run('groups alice').out).toBe('alice : alice docker\n');
    expect(t.run('sudo gpasswd -d alice ops').err).toBe("gpasswd: user 'alice' is not a member of 'ops'\n");
    expect(t.run('getent group nope').code).toBe(2);
  });

  it('group membership decides what a user can read', () => {
    const t = makeShell();
    t.setup('sudo groupadd ops', 'sudo useradd -m alice', 'sudo mkdir -p /srv/ops', 'sudo chown root:ops /srv/ops', 'sudo chmod 770 /srv/ops', 'sudo touch /srv/ops/runbook.md');
    expect(t.run('sudo -u alice ls /srv/ops').err).toBe("ls: cannot open directory '/srv/ops': Permission denied\n");
    t.setup('sudo usermod -aG ops alice');
    expect(t.run('sudo -u alice ls /srv/ops').out).toBe('runbook.md\n');
  });

  it('deletes users, with or without their home', () => {
    const t = makeShell();
    t.setup('sudo useradd -m temp', 'sudo usermod -aG docker temp');
    expect(t.run('sudo userdel -r temp')).toEqual({ out: '', err: '', code: 0 });
    expect(t.run('id temp').err).toBe("id: 'temp': no such user\n");
    expect(t.run('getent group docker').out).toBe('docker:x:999:student\n');
    expect(t.run('getent group temp').code).toBe(2);
    expect(t.vfs().exists('/home/temp')).toBe(false);
  });

  it('locks accounts and explains that passwords are not simulated', () => {
    const t = makeShell();
    t.setup('sudo useradd -m -s /bin/bash carol');
    expect(t.run('sudo passwd -l carol').out).toBe('passwd: password changed.\n');
    expect(t.run('sudo su - carol').out).toBe('This account is currently not available.\n');
    t.setup('sudo usermod -U carol');
    expect(t.run('sudo su - carol -c whoami').out).toBe('carol\n');
    expect(t.run('sudo passwd -S carol').out).toBe('carol P 11/03/2026 0 99999 7 -1\n');
    t.setup('sudo usermod -L carol');
    expect(t.run('sudo passwd -S carol').out).toBe('carol L 11/03/2026 0 99999 7 -1\n');
    expect(t.run('passwd -S').out).toBe('student P 11/03/2026 0 99999 7 -1\n');
    expect(t.run('passwd -S carol')).toMatchObject({ code: 1, err: 'passwd: You may not view or modify password information for carol.\n' });
    expect(t.run('passwd').err).toContain('passwords are not simulated');
    expect(t.run('su - carol').err).toContain('su: Authentication failure');
  });
});

describe('sudoers', () => {
  const policy = (t: ReturnType<typeof makeShell>, name: string, text: string) => {
    t.vfs().writeFile(`/tmp/${name}`, text);
    t.setup(`sudo cp /tmp/${name} /etc/sudoers.d/${name}`, `sudo chmod 440 /etc/sudoers.d/${name}`);
  };

  it('ships a policy that lets root and the sudo group do everything', () => {
    const t = makeShell();
    expect(t.run('sudo cat /etc/sudoers').out).toContain('%sudo\tALL=(ALL:ALL) ALL');
    expect(t.run('cat /etc/sudoers').err).toBe('cat: /etc/sudoers: Permission denied\n');
    expect(t.run('sudo -l').out).toBe(
      'Matching Defaults entries for student on opsipelago:\n    env_reset, mail_badpass, secure_path=/usr/local/sbin\\:/usr/local/bin\\:/usr/sbin\\:/usr/bin\\:/sbin\\:/bin\n\n' +
        'User student may run the following commands on opsipelago:\n    (ALL : ALL) ALL\n',
    );
    expect(t.run('sudo whoami').out).toBe('root\n');
  });

  it('refuses users without a rule and commands outside their rule', () => {
    const t = makeShell();
    t.setup('sudo useradd -m deploy');
    expect(t.run('sudo -u deploy sudo whoami')).toMatchObject({ err: 'deploy is not in the sudoers file.\n', code: 1 });
    policy(t, 'deploy', 'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart nginx, /usr/bin/systemctl status nginx\n');
    expect(sudoDecision(t.state, 'deploy', 'root', ['systemctl', 'restart', 'nginx'])).toEqual({ allowed: true });
    expect(t.run('sudo -u deploy sudo systemctl stop nginx')).toMatchObject({ err: "Sorry, user deploy is not allowed to execute '/usr/bin/systemctl stop nginx' as root on opsipelago.\n", code: 1 });
    expect(t.run('sudo -u deploy sudo -u student whoami').err).toContain("is not allowed to execute '/usr/bin/whoami' as student");
    expect(t.run('sudo -l -U deploy').out).toContain('    (root) NOPASSWD: /usr/bin/systemctl restart nginx, /usr/bin/systemctl status nginx\n');
    expect(t.run('sudo -u deploy sudo -l -U student').err).toBe("Sorry, user deploy is not allowed to execute 'list' as student on opsipelago.\n");
  });

  it('understands groups, run-as lists, wildcards, negation and aliases', () => {
    const t = makeShell();
    t.setup('sudo groupadd ops', 'sudo useradd -m -G ops alice', 'sudo useradd -m bob');
    policy(t, 'ops', ['Cmnd_Alias LOGS = /usr/bin/journalctl, /usr/bin/tail /var/log/*', '%ops ALL=(ALL) LOGS, /usr/bin/systemctl * nginx, !/usr/bin/systemctl stop nginx', 'bob ALL=(www-data) /usr/bin/id ""', ''].join('\n'));
    const can = (user: string, cmd: string, as = 'root') => sudoDecision(t.state, user, as, cmd.split(' ')).allowed;
    expect(can('alice', 'journalctl -u nginx')).toBe(true);
    expect(can('alice', 'tail /var/log/syslog')).toBe(true);
    expect(can('alice', 'tail /etc/shadow')).toBe(false);
    expect(can('alice', 'systemctl restart nginx')).toBe(true);
    expect(can('alice', 'systemctl stop nginx')).toBe(false);
    expect(can('alice', 'systemctl restart ssh')).toBe(false);
    expect(can('alice', 'journalctl', 'www-data')).toBe(true);
    expect(can('bob', 'id', 'www-data')).toBe(true);
    expect(can('bob', 'id -u', 'www-data')).toBe(false);
    expect(can('bob', 'id')).toBe(false);
    expect(can('root', 'anything')).toBe(true);
  });

  it('checks syntax with visudo -c and breaks sudo when a file is broken, like the real thing', () => {
    const t = makeShell();
    expect(t.run('sudo visudo -c').out).toBe('/etc/sudoers: parsed OK\n/etc/sudoers.d/README: parsed OK\n');
    t.vfs().writeFile('/tmp/bad', 'deploy ALL=(root NOPASSWD: ALL\n');
    expect(t.run('sudo visudo -cf /tmp/bad')).toMatchObject({ err: '/tmp/bad:1:12: syntax error\n', code: 1 });
    expect(checkSudoersText('deploy ALL = systemctl restart nginx\n', 'x')).toEqual([{ file: 'x', line: 1, column: 14 }]);
    expect(checkSudoersText('# comment\nDefaults env_reset\n%ops ALL=(ALL:ALL) NOPASSWD: ALL\n', 'x')).toEqual([]);
    expect(t.run('visudo -c').err).toBe('visudo: /etc/sudoers: Permission denied\n');
    // A file with a dot in its name is ignored by sudo.
    t.setup('sudo cp /tmp/bad /etc/sudoers.d/bad.disabled');
    expect(t.run('sudo whoami').out).toBe('root\n');
    t.setup('sudo cp /tmp/bad /etc/sudoers.d/bad');
    const r = t.run('sudo whoami');
    expect(r.err).toBe('/etc/sudoers.d/bad:1:12: syntax error\nsudo: no valid sudoers sources found, quitting\nsudo: error initializing audit plugin sudoers_audit\n');
    expect(r.code).toBe(1);
  });

  it('visudo refuses to save a broken file', () => {
    const t = makeShell();
    const r = t.shell.run('sudo visudo -f /etc/sudoers.d/deploy');
    expect(r.edit?.editor).toBe('visudo');
    expect(r.edit?.save('deploy ALL=(root) NOPASSWD ALL\n')).toMatch(/syntax error — not saved/);
    expect(r.edit?.save('deploy ALL=(root) NOPASSWD: ALL\n')).toBeNull();
    expect(t.run('sudo ls -l /etc/sudoers.d/deploy').out).toMatch(/^-r--r----- /);
  });

  it('has a validator check for what a user may run', () => {
    const t = makeShell();
    t.setup('sudo useradd -m deploy');
    const ctx = { state: t.state, outputs: [] };
    const check = (command: string, allowed?: boolean) => runCheck({ type: 'sudoCan', user: 'deploy', command, ...(allowed === undefined ? {} : { allowed }) }, ctx);
    expect(check('systemctl restart nginx').passed).toBe(false);
    policy(t, 'deploy', 'deploy ALL=(root) NOPASSWD: /usr/bin/systemctl restart nginx\n');
    expect(check('systemctl restart nginx').passed).toBe(true);
    expect(check('systemctl stop nginx', false).passed).toBe(true);
    expect(check('systemctl stop nginx', false).message).toBe('`deploy` should not be allowed to run `sudo systemctl stop nginx`');
    expect(runCheck({ type: 'sudoCan', user: 'ghost', command: 'ls', allowed: false }, ctx).passed).toBe(false);
  });
});
