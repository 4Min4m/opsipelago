/** A machine's storage at the start: the system disk (sda1 on /) and extra empty disks. */
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { newUuid, parseSize, storageOf, syncDev } from './model';
import { dirname } from '../vfs/path';
import { CRYPTTAB, DEFAULT_CRYPTTAB } from './luks';
import { DEFAULT_MDADM_CONF, MDADM_CONF, refreshMdstat } from './raid';
import type { BlockDisk } from './types';

export function seedStorage(state: SimState, disks: Record<string, string>): void {
  const st = storageOf(state);
  if (!st.disks.length) {
    const rootKb = state.disks.find((d) => d.mount === '/')?.size ?? 20511312;
    const rootMiB = Math.max(1, Math.round(rootKb / 1048576)) * 1024;
    const sda: BlockDisk = { name: 'sda', sizeMiB: rootMiB + 2, model: 'QEMU HARDDISK', table: 'gpt', tableId: newUuid(st, 'table:sda').toUpperCase(), parts: [{ num: 1, startMiB: 1, sizeMiB: rootMiB, type: 'linux', uuid: newUuid(st, 'part:sda1') }], system: true };
    st.disks.push(sda);
    st.fs['/dev/sda1'] = { type: 'ext4', uuid: newUuid(st, 'fs:/dev/sda1'), label: 'cloudimg-rootfs', sizeMiB: rootMiB };
  }
  for (const [name, size] of Object.entries(disks)) {
    const mib = parseSize(size);
    if (!mib || !/^(sd[b-z]|vd[a-z]|nvme\dn\d)$/.test(name)) throw new Error(`storage seed: bad disk ${name}: ${size}`);
    st.disks.push({ name, sizeMiB: Math.round(mib), model: 'QEMU HARDDISK', parts: [] });
  }
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] });
  for (const dir of ['/mnt', '/srv']) if (!vfs.exists(dir)) vfs.mkdir(dir);
  if (!vfs.exists('/etc/fstab')) {
    vfs.writeFile('/etc/fstab', `# /etc/fstab: static file system information.\n#\n# Use 'blkid' to print the universally unique identifier for a\n# device; this may be used with UUID= as a more robust way to name devices\n# that works even if disks are added and removed. See fstab(5).\n#\n# <file system>                           <mount point>  <type>  <options>          <dump>  <pass>\nLABEL=cloudimg-rootfs                     /              ext4    discard,errors=remount-ro  0  1\n`);
  }
  const put = (path: string, text: string) => {
    vfs.mkdir(dirname(path), { parents: true });
    if (!vfs.exists(path)) vfs.writeFile(path, text);
  };
  put(MDADM_CONF, DEFAULT_MDADM_CONF);
  put(CRYPTTAB, DEFAULT_CRYPTTAB);
  syncDev(state);
  refreshMdstat(state);
}
