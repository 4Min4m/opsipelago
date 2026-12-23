/**
 * The core's `lsblk`, `mount` and `free` know nothing about partitions or LVM; when the storage pack is
 * loaded and the machine has a storage model, they hand over to it.
 */
import type { CommandContext } from './shell/types';
import type { SimState } from './state';
import type { MountPolicy } from './vfs/vfs';

export interface StorageHooks {
  lsblk(ctx: CommandContext): number;
  /** -1: nothing to mount, list the mounts (the core does that). */
  mount(ctx: CommandContext): number;
  swapKb(state: SimState): number;
  /** Read-only and NFS mounts (undefined when there are none). */
  mountPolicy(state: SimState): MountPolicy | undefined;
}

let hooks: StorageHooks | undefined;

export function setStorageHooks(h: StorageHooks): void {
  hooks = h;
}

export function storageHooks(state: SimState): StorageHooks | undefined {
  return state.storage && hooks ? hooks : undefined;
}
