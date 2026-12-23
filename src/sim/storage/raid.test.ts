import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { bootReport } from './mount';
import { seedStorage } from './seed';

const box = (disks: Record<string, string> = { sdb: '2G', sdc: '2G', sdd: '2G', sde: '2G' }) => {
  const t = makeShell();
  seedStorage(t.state, disks);
  return t;
};
const mirror = 'sudo mdadm --create /dev/md0 --run --level=1 --raid-devices=2 /dev/sdb /dev/sdc';
const boot = (t: ReturnType<typeof box>, target: string) => bootReport(t.state).find((r) => r.entry.target === target)!;

describe('mdadm', () => {
  it('creates a mirror that resyncs as time passes; /proc/mdstat, --detail and lsblk show it', () => {
    const t = box();
    expect(t.run('mdadm --create /dev/md0 --level=1 --raid-devices=2 /dev/sdb /dev/sdc').code).not.toBe(0);
    expect(t.run('sudo mdadm --create /dev/md0 --level=1 --raid-devices=2 /dev/sdb /dev/sdc').err).toContain('Continue creating array?');
    t.setup('echo y | sudo mdadm --create /dev/md0 --level=1 --raid-devices=2 /dev/sdb /dev/sdc');
    expect(t.run('cat /proc/mdstat').out).toMatch(/md0 : active raid1 sdc\[1\] sdb\[0\]\n\s+\d+ blocks super 1\.2 \[2\/2\] \[UU\]\n\s+\[=*>\.+\]\s+resync =/);
    expect(t.run('sudo mdadm --detail /dev/md0').out).toContain('State : clean, resyncing');
    t.setup('sudo mdadm --wait /dev/md0');
    expect(t.run('cat /proc/mdstat').out).not.toContain('resync');
    expect(t.run('lsblk').out).toMatch(/└─md0\s+9:0\s+0\s+2G\s+0 raid1/);
    expect(t.run('sudo mount /dev/sdb /mnt').err).toBe("mount: /mnt: unknown filesystem type 'linux_raid_member'.\n");
    expect(t.run('sudo mkfs.ext4 /dev/sdb').err).toContain('is apparently in use by the system');
  });

  it('a RAID 5 has the capacity of n-1 disks, survives one failure and rebuilds on the spare with its files', () => {
    const t = box();
    t.setup('sudo mdadm --create /dev/md0 --level=5 --raid-devices=3 --spare-devices=1 /dev/sdb /dev/sdc /dev/sdd /dev/sde', 'sudo mdadm --wait /dev/md0', 'sudo mkfs.ext4 /dev/md0', 'sudo mount /dev/md0 /mnt', 'echo keep | sudo tee /mnt/f');
    expect(t.run('lsblk -o NAME,SIZE /dev/md0').out).toContain('4G');
    t.setup('sudo mdadm /dev/md0 --fail /dev/sdc');
    expect(t.run('cat /proc/mdstat').out).toMatch(/sdc\[1\]\(F\)[\s\S]*\[3\/2\] \[U_U\][\s\S]*recovery =/);
    expect(t.run('sudo mdadm /dev/md0 --remove /dev/sdb').err).toContain('Device or resource busy');
    t.setup('sudo mdadm --wait /dev/md0', 'sudo mdadm /dev/md0 --remove /dev/sdc');
    expect(t.run('cat /proc/mdstat').out).toContain('[3/3] [UUU]');
    expect(t.run('cat /mnt/f').out).toBe('keep\n');
  });

  it('is md127 after a reboot unless mdadm.conf is in the initramfs; a UUID works either way', () => {
    const t = box();
    t.setup(mirror, 'sudo mkfs.ext4 -L data /dev/md0', 'sudo mkdir /srv/data /srv/byuuid', 'echo "/dev/md0 /srv/data ext4 defaults 0 2" | sudo tee -a /etc/fstab', 'echo "UUID=$(sudo blkid -s UUID -o value /dev/md0) /srv/byuuid ext4 defaults 0 2" | sudo tee -a /etc/fstab');
    expect(boot(t, '/srv/data').ok).toBe(false);
    expect(boot(t, '/srv/byuuid')).toMatchObject({ ok: true, name: '/dev/md127' });
    t.setup('sudo mdadm --detail --scan | sudo tee -a /etc/mdadm/mdadm.conf');
    expect(boot(t, '/srv/data').ok).toBe(false);
    t.setup('sudo update-initramfs -u');
    expect(boot(t, '/srv/data')).toMatchObject({ ok: true, dev: '/dev/md0' });
  });

  it('a disk that fails during the first sync ends the sync', () => {
    const t = box();
    t.setup(mirror, 'sudo mdadm /dev/md0 --fail /dev/sdc --remove /dev/sdc');
    expect(t.run('cat /proc/mdstat').out).toMatch(/\[2\/1\] \[U_\]\n\s+\n/);
  });

  it('stop and assemble keep the content; a mounted array cannot be stopped', () => {
    const t = box();
    t.setup(mirror, 'sudo mkfs.ext4 /dev/md0', 'sudo mount /dev/md0 /mnt', 'echo keep | sudo tee /mnt/f');
    expect(t.run('sudo mdadm --stop /dev/md0').err).toContain('Cannot get exclusive access to /dev/md0');
    t.setup('sudo umount /mnt', 'sudo mdadm --stop /dev/md0');
    expect(t.run('ls /dev/md0').code).not.toBe(0);
    t.setup('sudo mdadm --assemble /dev/md0 /dev/sdb /dev/sdc', 'sudo mount /dev/md0 /mnt');
    expect(t.run('cat /mnt/f').out).toBe('keep\n');
  });
});

describe('LUKS', () => {
  const vault = ["printf 'pass one' | sudo cryptsetup luksFormat /dev/sdb", "printf 'pass one' | sudo cryptsetup open /dev/sdb vault", 'sudo mkfs.ext4 /dev/mapper/vault', 'sudo mkdir /srv/vault', 'sudo mount /dev/mapper/vault /srv/vault', 'echo secret | sudo tee /srv/vault/f'];

  it('formats, opens with the right passphrase only, and hides the content when closed', () => {
    const t = box();
    t.setup(vault[0]);
    expect(t.run("printf 'nope' | sudo cryptsetup open /dev/sdb vault")).toMatchObject({ code: 2, err: 'No key available with this passphrase.\n' });
    t.setup(...vault.slice(1));
    expect(t.run('lsblk').out).toMatch(/└─vault\s+252:\d+\s+0\s+2G\s+0 crypt \/srv\/vault/);
    expect(t.run('sudo cryptsetup close vault')).toMatchObject({ code: 5, err: 'Device vault is still in use.\n' });
    t.setup('sudo umount /srv/vault', 'sudo cryptsetup close vault');
    expect(t.run('sudo mount /dev/sdb /srv/vault').err).toBe("mount: /srv/vault: unknown filesystem type 'crypto_LUKS'.\n");
    expect(t.run('ls /dev/mapper/vault').code).not.toBe(0);
    t.setup(vault[1], 'sudo mount /dev/mapper/vault /srv/vault');
    expect(t.run('cat /srv/vault/f').out).toBe('secret\n');
  });

  it('has key slots: add, remove, and a refusal to drop the last one', () => {
    const t = box();
    t.setup(vault[0], "printf 'pass one\\npass two\\n' | sudo cryptsetup luksAddKey /dev/sdb");
    expect(t.run('sudo cryptsetup luksDump /dev/sdb').out).toMatch(/Keyslots:\n {2}0: luks2[\s\S]*\n {2}1: luks2/);
    t.setup("printf 'pass one' | sudo cryptsetup luksRemoveKey /dev/sdb");
    expect(t.run("printf 'pass one' | sudo cryptsetup open --test-passphrase /dev/sdb x").code).toBe(2);
    expect(t.run("printf 'pass two' | sudo cryptsetup luksRemoveKey /dev/sdb").err).toContain('This is the last keyslot');
  });

  it('opens at boot from crypttab with a key file; without one the boot waits', () => {
    const t = box();
    t.setup(...vault, 'echo "/dev/mapper/vault /srv/vault ext4 defaults 0 2" | sudo tee -a /etc/fstab');
    expect(boot(t, '/srv/vault').ok).toBe(false);
    t.setup('echo "vault UUID=$(sudo cryptsetup luksUUID /dev/sdb) none luks" | sudo tee -a /etc/crypttab');
    expect(boot(t, '/srv/vault').reason).toContain('waits for a passphrase');
    t.setup('sudo dd if=/dev/urandom of=/root/vault.key bs=512 count=4', 'sudo sed -i "s#none#/root/vault.key#" /etc/crypttab');
    expect(boot(t, '/srv/vault').reason).toContain('opens no key slot');
    t.setup("printf 'pass one' | sudo cryptsetup luksAddKey /dev/sdb /root/vault.key");
    expect(boot(t, '/srv/vault').ok).toBe(true);
    t.setup('sudo umount /srv/vault', 'sudo cryptdisks_stop vault');
    expect(boot(t, '/srv/vault').ok).toBe(true);
    t.setup('sudo cryptdisks_start vault', 'sudo mount -a');
    expect(t.run('cat /srv/vault/f').out).toBe('secret\n');
  });

  it('stacks: LVM on LUKS on RAID, up at the next boot', () => {
    const t = box();
    t.setup(mirror, "printf 'k' | sudo cryptsetup luksFormat /dev/md0", 'printf k | sudo tee /root/k > /dev/null', 'sudo cryptsetup open --key-file /root/k /dev/md0 safe', 'sudo pvcreate /dev/mapper/safe', 'sudo vgcreate vg /dev/mapper/safe', 'sudo lvcreate -n data -L 1G vg', 'sudo mkfs.ext4 /dev/vg/data', 'sudo mkdir /srv/d', 'echo "/dev/vg/data /srv/d ext4 defaults 0 2" | sudo tee -a /etc/fstab');
    expect(boot(t, '/srv/d').ok).toBe(false);
    t.setup('echo "safe UUID=$(sudo cryptsetup luksUUID /dev/md0) /root/k luks" | sudo tee -a /etc/crypttab');
    expect(boot(t, '/srv/d').ok).toBe(true);
    expect(t.run('sudo cryptsetup close safe').err).toContain('still in use');
  });
});
