import { registerPack, registerTick } from '../registry';
import { setStorageHooks } from '../storagehook';
import { blkid, dd, e2fsck, e2label, fallocate, mke2fs, mkfsCmd, mkfsExt4, mkfsOther, mkfsXfs, mkswap, resize2fs, swapKb, swapoff, swapon, xfsGrowfs } from '../storage/fs';
import { lsblkCommand } from '../storage/lsblk';
import { cryptdisks, cryptsetup } from '../storage/luks';
import { mdadm, updateInitramfs } from '../storage/mdadm';
import { exportfs, mountPolicy, showmount } from '../storage/nfs';
import { refreshMdstat } from '../storage/raid';
import { lvcreate, lvdisplay, lvextend, lvmNotSimulated, lvreduce, lvremove, lvresize, lvs, pvcreate, pvdisplay, pvremove, pvs, vgcreate, vgdisplay, vgextend, vgremove, vgs } from '../storage/lvm';
import { findmnt, mountCommand, umount } from '../storage/mount';
import { fdisk, parted, partprobe, wipefs } from '../storage/partition';

registerPack('storage', [
  parted, fdisk, partprobe, wipefs,
  mkfsCmd, mkfsExt4, mkfsXfs, mke2fs, ...mkfsOther, mkswap, swapon, swapoff, blkid, resize2fs, e2fsck, xfsGrowfs, e2label, fallocate, dd,
  umount, findmnt,
  mdadm, updateInitramfs, cryptsetup, ...cryptdisks, exportfs, showmount,
  pvcreate, pvs, pvdisplay, pvremove, vgcreate, vgextend, vgs, vgdisplay, vgremove, lvcreate, lvextend, lvresize, lvreduce, lvs, lvdisplay, lvremove, ...lvmNotSimulated,
]);

setStorageHooks({ lsblk: lsblkCommand, mount: mountCommand, swapKb, mountPolicy });

// Rebuilds go on as time passes: /proc/mdstat follows.
registerTick((state) => {
  for (const m of [state, ...Object.values(state.machines ?? {})]) if (m.storage?.md) refreshMdstat(m);
});
