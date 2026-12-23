/**
 * Block storage on a machine: disks with partition tables, filesystems (each with its own files),
 * LVM (physical volumes, volume groups, logical volumes), mounts and swap. Plain data, like the rest
 * of SimState. Sizes are in MiB; LVM extents are 4 MiB.
 */
import type { DirNode, FsNode } from '../vfs/types';

export interface Partition {
  num: number;
  startMiB: number;
  sizeMiB: number;
  /** GPT/MBR type: what fdisk and parted show. */
  type: 'linux' | 'lvm' | 'swap';
  /** PARTUUID. */
  uuid: string;
  /** GPT partition name (parted mkpart NAME). */
  name?: string;
}

export interface BlockDisk {
  /** sdb, vdb, nvme1n1 */
  name: string;
  sizeMiB: number;
  model: string;
  table?: 'gpt' | 'dos';
  /** Disk identifier of the partition table. */
  tableId?: string;
  parts: Partition[];
  /** The system disk (holds /): cannot be repartitioned here. */
  system?: boolean;
}

export type FsType = 'ext4' | 'xfs' | 'swap';

export interface Filesystem {
  type: FsType;
  uuid: string;
  label?: string;
  /** The size the filesystem itself knows (grows with resize2fs / xfs_growfs, not with the device). */
  sizeMiB: number;
  /** Its files while it is not mounted (while mounted they live in the machine's tree). */
  root?: DirNode;
}

export interface LogicalVolume {
  uuid: string;
  extents: number;
  /** Creation order, for the greedy allocation over the PVs. */
  seq: number;
}

export interface VolumeGroup {
  uuid: string;
  /** PV devices, in the order they joined. */
  pvs: string[];
  lvs: Record<string, LogicalVolume>;
}

export interface MountEntry {
  /** Canonical device (or the swap file / directory). */
  source: string;
  target: string;
  fstype: string;
  options: string;
}

/** What a device held (a filesystem, an LVM label, a LUKS header), kept while the device itself is away. */
export interface Held {
  fs?: Filesystem;
  pv?: { uuid: string; vg?: string };
  luks?: LuksHeader;
}

export type RaidLevel = 0 | 1 | 5 | 6 | 10;

export interface MdMember {
  dev: string;
  /** The number mdadm shows for it ("sdb[0]"), given when it joined. */
  num: number;
  /** Its RaidDevice slot; spares and faulty disks have none. */
  slot?: number;
  role: 'active' | 'rebuilding' | 'spare' | 'faulty';
}

/** A Linux software RAID array (mdadm). */
export interface MdArray {
  level: RaidLevel;
  raidDevices: number;
  /** Array UUID as mdadm prints it: four groups of eight hex digits. */
  uuid: string;
  /** The superblock's name: host:number. */
  name: string;
  members: MdMember[];
  /** Usable size of the array and of one member. */
  sizeMiB: number;
  usedMiB: number;
  created: number;
  updated: number;
  events: number;
  /** False after `mdadm --stop`. */
  running: boolean;
  /** A resync or recovery going on: it ends at start + ms. */
  sync?: { kind: 'resync' | 'recovery'; start: number; ms: number };
  /** What the array held, while it is stopped. */
  held?: Held;
}

export interface LuksHeader {
  uuid: string;
  label?: string;
  /** Key slot → key material (a passphrase, or a key file's content). */
  slots: Record<string, string>;
  /** What is inside, while the device is closed. */
  held?: Held;
}

export interface StorageState {
  disks: BlockDisk[];
  /** Filesystem signatures by canonical device path (/dev/sdb1, /dev/mapper/data-app, or a swap file). */
  fs: Record<string, Filesystem>;
  /** LVM physical volumes by device. */
  pvs: Record<string, { uuid: string; vg?: string }>;
  vgs: Record<string, VolumeGroup>;
  /** Mounts this simulator made (the root filesystem is not listed). */
  mounts: MountEntry[];
  /** Active swap areas (devices or files). */
  swaps: string[];
  /** What a mount covers: mount point → the node that was there before. */
  hidden: Record<string, FsNode>;
  /** RAID arrays by device name (md0). */
  md?: Record<string, MdArray>;
  /** RAID superblocks left on disks that are in no array any more: device → array UUID. */
  mdStale?: Record<string, string>;
  /** LUKS headers by device. */
  luks?: Record<string, LuksHeader>;
  /** Open LUKS devices: mapping name (/dev/mapper/NAME) → the encrypted device. */
  crypt?: Record<string, string>;
  /** The copy of /etc/mdadm/mdadm.conf in the initramfs (`update-initramfs -u`): what the boot assembles by. */
  initramfs?: string;
  /** Counter for generated ids (deterministic). */
  serial: number;
}
