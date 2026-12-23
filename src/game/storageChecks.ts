/** Validator checks for disks, filesystems, LVM, swap, RAID, LUKS and NFS (the storage pack). */
import { diskUsage } from '../sim/disk';
import type { SimState } from '../sim/state';
import { canonical, EXTENT_MiB, hasOption, storageOf, vgExtents } from '../sim/storage/model';
import { crypttab, keyFileContent, slotFor, unlockProblem } from '../sim/storage/luks';
import { bootReport } from '../sim/storage/mount';
import { currentExports, EXPORTS, exportFor, NFS_UNIT, parseExports, squashes, type NfsExport } from '../sim/storage/nfs';
import { bootMdNames, degraded, rootRead, settleRaid } from '../sim/storage/raid';
import { worldOf } from '../sim/machines';
import { STORAGE_CHECK_TYPES } from './checkTypes';
import type { Check } from './types';

export { STORAGE_CHECK_TYPES };
export type StorageCheck = Extract<Check, { type: (typeof STORAGE_CHECK_TYPES)[number] }>;

const dev = (state: SimState, spec: string) => canonical(storageOf(state), spec) ?? spec;

export function evaluateStorage(check: StorageCheck, state: SimState): boolean {
  if (check.type === 'nfsExport') return nfsAccess(check, state);
  if (!state.storage) return false;
  const st = state.storage;
  settleRaid(state);
  switch (check.type) {
    case 'mountedFs': {
      const m = st.mounts.find((x) => x.target === check.target);
      if (!m) return false;
      if (check.source && dev(state, check.source) !== m.source) return false;
      if (check.fstype && m.fstype !== check.fstype) return false;
      if (check.option && !m.options.split(',').includes(check.option)) return false;
      if (check.minSizeMiB !== undefined) {
        const d = state.disks.find((x) => x.mount === check.target);
        if (!d || diskUsage(state, d).sizeKb / 1024 < check.minSizeMiB * 0.94) return false;
      }
      return true;
    }
    case 'bootMount': {
      const r = bootReport(state).find((x) => x.entry.target === check.target);
      if (!r?.ok || hasOption(r.entry.options, 'noauto')) return false;
      if (check.source && dev(state, check.source) !== r.dev && check.source !== r.name) return false;
      if (check.fstype && r.fs?.type !== check.fstype && !(check.fstype.startsWith('nfs') && r.entry.fstype.startsWith('nfs'))) return false;
      return true;
    }
    case 'bootClean':
      return bootReport(state).every((r) => r.ok || hasOption(r.entry.options, 'nofail') || hasOption(r.entry.options, 'noauto'));
    case 'lvmVolume': {
      const g = st.vgs[check.vg];
      if (!g) return false;
      if (check.pvs && !check.pvs.every((p) => g.pvs.includes(dev(state, p)))) return false;
      if (check.minPvs !== undefined && g.pvs.length < check.minPvs) return false;
      if (check.lv) {
        const lv = g.lvs[check.lv];
        if (!lv) return false;
        if (check.minSizeMiB !== undefined && lv.extents * EXTENT_MiB < check.minSizeMiB) return false;
      } else if (check.minSizeMiB !== undefined && vgExtents(st, check.vg).total * EXTENT_MiB < check.minSizeMiB) return false;
      return true;
    }
    case 'swapActive': {
      if (check.device) {
        const d = check.device.startsWith('/dev/') || /^(UUID|LABEL)=/.test(check.device) ? dev(state, check.device) : check.device;
        if (!st.swaps.includes(d)) return false;
      } else if (!st.swaps.length) return false;
      const total = st.swaps.reduce((s, k) => s + (st.fs[k]?.sizeMiB ?? 0), 0);
      return check.minSizeMiB === undefined || total >= check.minSizeMiB;
    }
    case 'raidArray': {
      const name = check.device.replace(/^\/dev\//, '');
      const a = st.md?.[name];
      if (!a?.running) return false;
      if (check.level !== undefined && a.level !== check.level) return false;
      if (check.members && !check.members.every((d) => a.members.some((m) => m.dev === dev(state, d) && m.role !== 'faulty'))) return false;
      if (check.minSpares !== undefined && a.members.filter((m) => m.role === 'spare').length < check.minSpares) return false;
      if (check.healthy && (degraded(a) || a.sync || a.members.some((m) => m.role === 'faulty'))) return false;
      return !check.persistent || bootMdNames(st)[name] === name;
    }
    case 'luksDevice': {
      const d = dev(state, check.device);
      const h = st.luks?.[d];
      if (!h) return false;
      if (check.open && st.crypt?.[check.open] !== d) return false;
      if (check.passphrase !== undefined && slotFor(h, check.passphrase) === undefined) return false;
      if (check.lostPassphrase !== undefined && slotFor(h, check.lostPassphrase) !== undefined) return false;
      if (check.keyFile && slotFor(h, keyFileContent(state, check.keyFile)) === undefined) return false;
      if (!check.bootUnlock) return true;
      const e = crypttab(state).find((x) => x.name === check.bootUnlock);
      return !!e && !e.options.includes('noauto') && canonical(st, e.source) === d && unlockProblem(state, e, h) === undefined;
    }
    case 'fsInfo': {
      const f = st.fs[dev(state, check.device)];
      return !!f && (!check.fstype || f.type === check.fstype) && (check.label === undefined || f.label === check.label);
    }
  }
}

/** What the running server and the one after a restart both grant. */
function nfsAccess(check: Extract<StorageCheck, { type: 'nfsExport' }>, state: SimState): boolean {
  const world = state.machines ? state : (worldOf(state) ?? state);
  const enabled = !!state.systemd?.units[NFS_UNIT]?.enabled;
  const granted = (list: NfsExport[]) => {
    const e = exportFor(world, list, check.path, check.client);
    if (!e || e === 'denied') return check.access === 'none';
    return check.access === (e.options.includes('rw') ? 'rw' : 'ro') && (!check.squash || squashes(e) === check.squash);
  };
  return enabled && granted(currentExports(state)) && granted(parseExports(state, rootRead(state, EXPORTS) ?? '').exports);
}

export function describeStorage(check: StorageCheck): string {
  switch (check.type) {
    case 'mountedFs':
      return `a${check.fstype ? 'n ' + check.fstype : ''} filesystem${check.source ? ` from \`${check.source}\`` : ''} should be mounted on \`${check.target}\`${check.minSizeMiB ? ` with at least ${Math.round(check.minSizeMiB / 102.4) / 10} GiB` : ''}${check.option ? ` with option \`${check.option}\`` : ''}`;
    case 'bootMount':
      return `\`/etc/fstab\` should mount ${check.source ? `\`${check.source}\`` : 'a filesystem'} on \`${check.target}\` at boot`;
    case 'bootClean':
      return 'every line of `/etc/fstab` should mount at boot (check with `findmnt --verify` and `mount -a`)';
    case 'lvmVolume':
      return check.lv ? `logical volume \`${check.vg}/${check.lv}\` should exist${check.minSizeMiB ? ` with at least ${Math.round(check.minSizeMiB / 102.4) / 10} GiB` : ''}` : `volume group \`${check.vg}\` should exist${check.pvs ? ` on ${check.pvs.map((p) => `\`${p}\``).join(', ')}` : ''}${check.minPvs ? ` with ${check.minPvs} physical volumes` : ''}`;
    case 'swapActive':
      return `swap should be active${check.device ? ` on \`${check.device}\`` : ''}${check.minSizeMiB ? ` (at least ${check.minSizeMiB} MiB)` : ''}`;
    case 'raidArray':
      return `\`${check.device}\` should be a ${check.level !== undefined ? `RAID ${check.level}` : 'RAID'} array${check.members ? ` on ${check.members.map((m) => `\`${m}\``).join(', ')}` : ''}${check.minSpares ? ` with ${check.minSpares} spare` : ''}${check.healthy ? ', fully synced and without failed disks (see `cat /proc/mdstat`)' : ''}${check.persistent ? ', and keep its name at the next boot (`mdadm.conf` and the initramfs)' : ''}`;
    case 'luksDevice':
      return `\`${check.device}\` should be encrypted with LUKS${check.open ? `, open as \`/dev/mapper/${check.open}\`` : ''}${check.passphrase !== undefined ? ', and open with the given passphrase' : ''}${check.lostPassphrase !== undefined ? ', and no longer open with the old passphrase' : ''}${check.keyFile ? `, and open with the key file \`${check.keyFile}\`` : ''}${check.bootUnlock ? `, and be unlocked as \`${check.bootUnlock}\` at boot by \`/etc/crypttab\`` : ''}`;
    case 'nfsExport':
      return `NFS should give \`${check.client}\` ${check.access === 'none' ? 'no access' : check.access === 'rw' ? 'read-write access' : 'read-only access'} to \`${check.path}\`${check.squash === 'root' ? ' with root squashed' : ''}, now and after a restart`;
    case 'fsInfo':
      return `\`${check.device}\` should hold a${check.fstype ? 'n ' + check.fstype : ''} filesystem${check.label ? ` labelled \`${check.label}\`` : ''}`;
  }
}

