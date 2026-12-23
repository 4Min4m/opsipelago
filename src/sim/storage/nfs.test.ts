import { describe, expect, it } from 'vitest';
import { createMachine } from '../machines';
import { makeShell } from '../testing';
import { bootReport } from './mount';
import { seedStorage } from './seed';

const EXPORT = '/srv/share 10.0.1.0/24(rw,sync,no_subtree_check)';

/** The workstation (10.0.1.15) and nfs1, an NFS server; `exports` is its /etc/exports. */
function lab(exports = EXPORT, client = true) {
  const t = makeShell();
  seedStorage(t.state, {});
  t.state.machines = { nfs1: createMachine({ hostname: 'nfs1', ip: '10.0.2.30', user: 'student', packages: ['nfs-kernel-server'], files: { '/srv/share/a': 'hello\n', '/etc/exports': exports + '\n' } }, t.state.clock) };
  t.setup('echo "10.0.2.30 nfs1" | sudo tee -a /etc/hosts', 'sudo mkdir -p /mnt/share', "ssh nfs1 'sudo exportfs -ra' || true");
  if (client) t.setup('sudo apt-get update', 'sudo apt-get install -y nfs-common');
  return t;
}
const mount = 'sudo mount -t nfs nfs1:/srv/share /mnt/share';

describe('NFS client', () => {
  it('needs nfs-common, then mounts the server directory (df, mount, findmnt)', () => {
    const t = lab(EXPORT, false);
    expect(t.run(mount).err).toContain('you might need a /sbin/mount.<type> helper program.');
    expect(t.run('showmount -e nfs1').code).toBe(127);
    t.setup('sudo apt-get update', 'sudo apt-get install -y nfs-common', mount);
    expect(t.run('showmount -e nfs1').out).toBe('Export list for nfs1:\n/srv/share 10.0.1.0/24\n');
    expect(t.run('cat /mnt/share/a').out).toBe('hello\n');
    expect(t.run('df -h /mnt/share').out).toMatch(/nfs1:\/srv\/share .* \/mnt\/share/);
    expect(t.run('mount').out).toMatch(/nfs1:\/srv\/share on \/mnt\/share type nfs4 \(rw,relatime,vers=4\.2,.*addr=10\.0\.2\.30\)/);
    t.setup('sudo umount nfs1:/srv/share');
    expect(t.run('ls /mnt/share').out).toBe('');
  });

  it('root is squashed to nobody; other users keep their id; both ends see one directory', () => {
    const t = lab();
    t.setup(mount);
    expect(t.run('sudo touch /mnt/share/b').err).toBe("touch: cannot touch '/mnt/share/b': Permission denied\n");
    t.setup("ssh nfs1 'sudo chown student /srv/share'", 'touch /mnt/share/mine');
    expect(t.run("ssh nfs1 'ls -l /srv/share/mine'").out).toContain('student student');
    t.setup("ssh nfs1 'sudo chown nobody:nogroup /srv/share'", 'sudo touch /mnt/share/b');
    expect(t.run('ls -l /mnt/share/b').out).toContain('nobody nogroup');
  });

  it('no_root_squash lets root be root', () => {
    const t = lab('/srv/share 10.0.1.15(rw,no_root_squash,no_subtree_check)');
    t.setup(mount, 'sudo touch /mnt/share/b');
    expect(t.run('ls -l /mnt/share/b').out).toContain('root root');
  });

  it('a read-only export and a read-only mount refuse writes', () => {
    const t = lab('/srv/share 10.0.1.0/24(ro,no_subtree_check)');
    t.setup(mount);
    expect(t.run('sudo touch /mnt/share/b').err).toBe("touch: cannot touch '/mnt/share/b': Read-only file system\n");
    const u = lab('/srv/share *(rw,no_root_squash,no_subtree_check)');
    u.setup('sudo mount -t nfs -o ro nfs1:/srv/share /mnt/share');
    expect(u.run('sudo rm /mnt/share/a').err).toContain('Read-only file system');
    u.setup('sudo mount -o remount,rw /mnt/share', 'sudo rm /mnt/share/a');
  });

  it('the errors of mount.nfs', () => {
    const t = lab('/srv/share 10.0.9.0/24(rw,no_subtree_check)');
    expect(t.run(mount)).toMatchObject({ code: 32, err: 'mount.nfs: access denied by server while mounting nfs1:/srv/share\n' });
    expect(t.run('sudo mount -t nfs nfs1:/srv/nope /mnt/share').err).toBe('mount.nfs: mounting nfs1:/srv/nope failed, reason given by server: No such file or directory\n');
    expect(t.run('sudo mount -t nfs nfs9:/srv /mnt/share').err).toBe('mount.nfs: Failed to resolve server nfs9: Name or service not known\n');
    t.setup("ssh nfs1 'sudo systemctl stop nfs-kernel-server'");
    expect(t.run(mount).err).toBe('mount.nfs: Connection refused\n');
  });
});

describe('NFS server', () => {
  it('a space before the options exports to the world', () => {
    const t = lab('/srv/share 10.0.1.15 (rw,no_subtree_check)');
    const r = t.run("ssh nfs1 'sudo exportfs -ra'");
    expect(r.err).toContain('No options for /srv/share 10.0.1.15: suggest 10.0.1.15(sync) to avoid warning');
    expect(r.err).toContain('No host name given with /srv/share (rw,no_subtree_check)');
    const v = t.run("ssh nfs1 'sudo exportfs -v'").out;
    expect(v).toMatch(/10\.0\.1\.15\(.*,ro,/);
    expect(v).toMatch(/<world>\(.*,rw,/);
    // The most specific client wins: this one gets the default, read-only.
    t.setup(mount);
    expect(t.run('sudo touch /mnt/share/x').err).toContain('Read-only file system');
  });

  it('serves what exportfs loaded, not what the file says; bad lines are named', () => {
    const t = lab();
    t.setup("ssh nfs1 'echo \"/srv/share 10.0.1.0/24(ro,no_subtree_check)\" | sudo tee /etc/exports'");
    expect(t.run("ssh nfs1 'sudo exportfs -v'").out).toContain(',rw,');
    t.setup("ssh nfs1 'sudo systemctl reload nfs-kernel-server'");
    expect(t.run("ssh nfs1 'sudo exportfs -v'").out).toContain(',ro,');
    t.setup("ssh nfs1 'echo \"/srv/share *(rx)\" | sudo tee /etc/exports'");
    expect(t.run("ssh nfs1 'sudo exportfs -ra'")).toMatchObject({ code: 1, err: 'exportfs: /etc/exports:1: unknown keyword "rx"\n' });
    t.setup("ssh nfs1 'echo \"/srv/gone *(ro,no_subtree_check)\" | sudo tee /etc/exports'");
    expect(t.run("ssh nfs1 'sudo exportfs -ra'").err).toContain('exportfs: Failed to stat /srv/gone: No such file or directory');
  });

  it('exportfs -o exports until the next restart, -u withdraws; a client then has a stale handle', () => {
    const t = lab();
    t.setup("ssh nfs1 'sudo exportfs -u 10.0.1.0/24:/srv/share'");
    expect(t.run('showmount -e nfs1').out).toBe('Export list for nfs1:\n');
    t.setup("ssh nfs1 'sudo exportfs -o rw,no_subtree_check 10.0.1.15:/srv/share'", mount, "ssh nfs1 'sudo exportfs -u 10.0.1.15:/srv/share'");
    expect(t.run('ls /mnt/share').err).toContain('Stale file handle');
  });
});

it('the next boot mounts an NFS line only when the server would answer', () => {
  const t = lab();
  t.setup('echo "nfs1:/srv/share /mnt/share nfs defaults,_netdev 0 0" | sudo tee -a /etc/fstab');
  const line = () => bootReport(t.state).find((r) => r.entry.target === '/mnt/share')!;
  expect(line().ok).toBe(true);
  t.setup('sudo mount -a');
  expect(t.run('cat /mnt/share/a').out).toBe('hello\n');
  t.setup("ssh nfs1 'sudo exportfs -ua'");
  expect(line()).toMatchObject({ ok: false, reason: 'mount.nfs: mounting nfs1:/srv/share failed, reason given by server: No such file or directory' });
});
