/**
 * LUKS disk encryption: cryptsetup (luksFormat, open/close, key slots, dump), /etc/crypttab and
 * cryptdisks_start/stop. Key material is kept as text: a passphrase, or a key file's content.
 */
import type { CommandContext, CommandDef } from '../shell/types';
import type { SimState } from '../state';
import type { FsNode } from '../vfs/types';
import { nodeSize, Vfs } from '../vfs/vfs';
import { canonical, device, forgetDevice, inUse, LUKS_HEADER_MiB, newUuid, partDev, putHeld, signature, storageOf, syncDev, takeHeld } from './model';
import { rootRead } from './raid';
import type { LuksHeader, StorageState } from './types';

export const CRYPTTAB = '/etc/crypttab';
export const DEFAULT_CRYPTTAB = '# <target name>\t<source device>\t\t<key file>\t<options>\n';

export interface CrypttabEntry {
  name: string;
  source: string;
  /** Path of the key file; undefined for `none` or `-` (ask for the passphrase). */
  key?: string;
  options: string[];
}

export function parseCrypttab(text: string): CrypttabEntry[] {
  return text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && !l.startsWith('#'))
    .map((l) => l.split(/\s+/))
    .filter((f) => f.length >= 2)
    .map(([name, source, key, options]) => ({ name, source, ...(key && key !== 'none' && key !== '-' ? { key } : {}), options: (options ?? 'luks').split(',') }));
}

export const crypttab = (state: SimState): CrypttabEntry[] => parseCrypttab(rootRead(state, CRYPTTAB) ?? '');

export function slotFor(h: LuksHeader, key: string | undefined): string | undefined {
  return key === undefined ? undefined : Object.keys(h.slots).find((s) => h.slots[s] === key);
}

class CryptError extends Error {
  constructor(message: string, public code = 1) {
    super(message);
  }
}

const NO_KEY = () => new CryptError('No key available with this passphrase.', 2);

/** Map an open LUKS device: what is inside appears at /dev/mapper/NAME. */
export function openLuks(st: StorageState, dev: string, name: string): void {
  (st.crypt ??= {})[name] = dev;
  putHeld(st, `/dev/mapper/${name}`, st.luks![dev].held);
  delete st.luks![dev].held;
}

export function closeLuks(st: StorageState, name: string): void {
  const dev = st.crypt![name];
  st.luks![dev].held = takeHeld(st, `/dev/mapper/${name}`);
  delete st.crypt![name];
}

/** A key file as key material (a file of zeros has a size but no text). */
const keyText = (n: FsNode): string => (n.type !== 'file' ? '' : n.content || (nodeSize(n) ? `zeros:${nodeSize(n)}` : ''));

/** The keys on standard input: cryptsetup reads one line per passphrase from a pipe. */
class Keys {
  private lines: string[];
  constructor(private ctx: CommandContext) {
    this.lines = ctx.stdin === '' ? [] : ctx.stdin.replace(/\n$/, '').split('\n');
  }
  /** The next passphrase; `what` names the prompt a terminal would show. */
  next(what: string): string {
    const k = this.lines.shift();
    if (k === undefined) throw new CryptError(`${what}: \nNothing to read on input.\nopsipelago: cryptsetup cannot ask here: pipe the passphrase in (printf 'secret' | sudo cryptsetup ...) or use --key-file`);
    return k;
  }
  /** A key file; `-` is all of standard input, newline included. */
  file(path: string): string {
    if (path === '-') return this.ctx.stdin;
    const abs = this.ctx.resolve(path);
    try {
      this.ctx.vfs.readFile(abs);
      return keyText(this.ctx.vfs.lookup(abs));
    } catch {
      throw new CryptError(`Failed to open key file.`);
    }
  }
}

/** A key file's content as the boot reads it (undefined when it is not there). */
export function keyFileContent(state: SimState, path: string): string | undefined {
  try {
    return keyText(new Vfs(state.fs, { name: 'root', groups: ['root'] }).lookup(path));
  } catch {
    return undefined;
  }
}

function luksAt(st: StorageState, spec: string): { dev: string; h: LuksHeader } {
  const dev = canonical(st, spec);
  if (!dev) throw new CryptError(`Device ${spec} does not exist or access denied.`, 4);
  const h = st.luks?.[dev];
  if (!h) throw new CryptError(`Device ${spec} is not a valid LUKS device.`);
  return { dev, h };
}

function dump(h: LuksHeader, sizeMiB: number): string {
  let out = `LUKS header information\nVersion:       \t2\nEpoch:         \t${Object.keys(h.slots).length + 2}\nMetadata area: \t16384 [bytes]\nKeyslots area: \t16744448 [bytes]\nUUID:          \t${h.uuid}\nLabel:         \t${h.label ?? '(no label)'}\nSubsystem:     \t(no subsystem)\nFlags:       \t(no flags)\n\n`;
  out += `Data segments:\n  0: crypt\n\toffset: 16777216 [bytes]\n\tlength: (whole device)\n\tcipher: aes-xts-plain64\n\tsector: ${sizeMiB >= 1 ? 512 : 4096} [bytes]\n\nKeyslots:\n`;
  for (const s of Object.keys(h.slots)) out += `  ${s}: luks2\n\tKey:        512 bits\n\tPriority:   normal\n\tCipher:     aes-xts-plain64\n\tCipher key: 512 bits\n\tPBKDF:      argon2id\n`;
  return out + `Tokens:\nDigests:\n  0: pbkdf2\n\tHash:       sha256\n`;
}

const VALUE = new Set(['--type', '--key-file', '-d', '--key-slot', '-S', '--cipher', '-c', '--key-size', '-s', '--hash', '-h', '--label', '--header-backup-file', '--pbkdf', '--iter-time', '-i', '--sector-size', '--new-keyfile']);

function run(ctx: CommandContext): number {
  const opts: Record<string, string> = {};
  const flags = new Set<string>();
  const ops: string[] = [];
  for (let i = 0; i < ctx.args.length; i++) {
    const a = ctx.args[i];
    const eq = a.indexOf('=');
    if (a.startsWith('--') && eq > 0) opts[a.slice(0, eq)] = a.slice(eq + 1);
    else if (VALUE.has(a)) opts[a] = ctx.args[++i] ?? '';
    else if (/^-[dSchis]./.test(a)) opts[a.slice(0, 2)] = a.slice(2);
    else if (a.startsWith('-') && a !== '-') flags.add(a);
    else ops.push(a);
  }
  if (flags.has('--version') || flags.has('-V')) {
    ctx.out('cryptsetup 2.7.0 flags: UDEV BLKID KEYRING FIPS KERNEL_CAPI HW_OPAL \n');
    return 0;
  }
  let action = ops.shift();
  if (!action) throw new CryptError('Usage: cryptsetup [-?Vvyq] [OPTION...] <action> <action-specific>\ncryptsetup: Argument <action> missing.');
  if (action === 'luksOpen') action = 'open';
  if (action === 'luksClose' || action === 'remove') action = 'close';
  const st = storageOf(ctx.state);
  const keyFile = opts['--key-file'] ?? opts['-d'];
  const keys = new Keys(ctx);
  const need = (n: number, usage: string) => {
    if (ops.length < n) throw new CryptError(`Usage: cryptsetup [-?Vvyq] [OPTION...] <action> <action-specific>\ncryptsetup: ${action}: requires ${usage} as arguments`);
  };
  if (ctx.state.user !== 'root') {
    const spec = action === 'close' || action === 'status' ? undefined : ops[0];
    throw spec ? new CryptError(`Device ${spec} does not exist or access denied.`, 4) : new CryptError('Cannot initialize device-mapper, running as non-root user.');
  }
  const type = opts['--type'];
  if (type && !['luks', 'luks2'].includes(type)) throw new CryptError(`opsipelago: only LUKS2 is simulated (--type ${type})`);

  switch (action) {
    case 'luksFormat': {
      need(1, '<device> [<new key file>]');
      const [spec, newKey] = ops;
      const dev = canonical(st, spec);
      if (!dev) throw new CryptError(`Device ${spec} does not exist or access denied.`, 4);
      const d = device(st, dev)!;
      if (inUse(ctx.state, dev) || d.disk?.system) throw new CryptError(`Device ${spec} is in use. Cannot proceed with format operation.`, 5);
      if (d.sizeMiB <= LUKS_HEADER_MiB) throw new CryptError(`Device ${spec} is too small.`);
      const file = newKey ?? keyFile;
      const key = file !== undefined ? keys.file(file) : keys.next(`Enter passphrase for ${spec}`);
      if (!key) throw new CryptError('Nothing to read on input.');
      const sig = signature(st, dev) ?? (d.kind === 'disk' ? d.disk!.table : undefined);
      if (sig && !flags.has('-q') && !flags.has('--batch-mode')) ctx.note(`WARNING: Device ${spec} already contains a '${sig}' ${sig === 'gpt' || sig === 'dos' ? 'partition' : 'superblock'} signature.\n`);
      if (d.kind === 'disk') {
        for (const p of d.disk!.parts) forgetDevice(st, partDev(d.disk!.name, p.num));
        d.disk!.parts = [];
        delete d.disk!.table;
      }
      forgetDevice(st, dev);
      const label = opts['--label'];
      (st.luks ??= {})[dev] = { uuid: newUuid(st, `luks:${dev}`), ...(label ? { label } : {}), slots: { '0': key } };
      return 0;
    }
    case 'open': {
      need(2, '<device> <name>');
      const [spec, name] = ops;
      const { dev, h } = luksAt(st, spec);
      if (st.crypt?.[name] || device(st, `/dev/mapper/${name}`)) throw new CryptError(`Device ${name} already exists.`, 5);
      const testing = flags.has('--test-passphrase');
      if (!testing && inUse(ctx.state, dev)) throw new CryptError(`Cannot use device ${spec} which is in use (already mapped or mounted).`, 5);
      if (slotFor(h, keyFile !== undefined ? keys.file(keyFile) : keys.next(`Enter passphrase for ${spec}`)) === undefined) throw NO_KEY();
      if (!testing) openLuks(st, dev, name);
      return 0;
    }
    case 'close': {
      need(1, '<name>');
      const name = ops[0].replace(/^\/dev\/mapper\//, '');
      if (!st.crypt?.[name]) throw new CryptError(`Device ${name} is not active.`, 4);
      if (inUse(ctx.state, `/dev/mapper/${name}`)) throw new CryptError(`Device ${name} is still in use.`, 5);
      closeLuks(st, name);
      return 0;
    }
    case 'status': {
      need(1, '<name>');
      const name = ops[0].replace(/^\/dev\/mapper\//, '');
      const dev = st.crypt?.[name];
      if (!dev) {
        ctx.out(`/dev/mapper/${name} is inactive.\n`);
        return 4;
      }
      const size = device(st, `/dev/mapper/${name}`)!.sizeMiB;
      ctx.out(`/dev/mapper/${name} is active${inUse(ctx.state, `/dev/mapper/${name}`) ? ' and is in use' : ''}.\n  type:    LUKS2\n  cipher:  aes-xts-plain64\n  keysize: 512 bits\n  key location: keyring\n  device:  ${dev}\n  sector size:  512\n  offset:  32768 sectors\n  size:    ${size * 2048} sectors\n  mode:    read/write\n`);
      return 0;
    }
    case 'luksDump': {
      need(1, '<device>');
      const { dev, h } = luksAt(st, ops[0]);
      ctx.out(dump(h, device(st, dev)!.sizeMiB));
      return 0;
    }
    case 'isLuks':
      need(1, '<device>');
      luksAtQuiet(st, ops[0]);
      return 0;
    case 'luksUUID':
      need(1, '<device>');
      ctx.out(luksAt(st, ops[0]).h.uuid + '\n');
      return 0;
    case 'luksAddKey': {
      need(1, '<device> [<new key file>]');
      const { h } = luksAt(st, ops[0]);
      const old = keyFile !== undefined ? keys.file(keyFile) : keys.next('Enter any existing passphrase');
      if (slotFor(h, old) === undefined) throw NO_KEY();
      const nf = ops[1] ?? opts['--new-keyfile'];
      const key = nf !== undefined ? keys.file(nf) : keys.next('Enter new passphrase for key slot');
      if (!key) throw new CryptError('Nothing to read on input.');
      const want = opts['--key-slot'] ?? opts['-S'];
      if (want !== undefined && h.slots[want] !== undefined) throw new CryptError(`Key slot ${want} is full, please select another one.`);
      const slot = want ?? String(Array.from({ length: 32 }, (_, i) => i).find((i) => h.slots[i] === undefined));
      h.slots[slot] = key;
      return 0;
    }
    case 'luksRemoveKey':
    case 'luksKillSlot': {
      need(action === 'luksKillSlot' ? 2 : 1, action === 'luksKillSlot' ? '<device> <key slot>' : '<device> [<key file>]');
      const { h } = luksAt(st, ops[0]);
      let slot: string | undefined;
      if (action === 'luksRemoveKey') {
        const f = ops[1] ?? keyFile;
        slot = slotFor(h, f !== undefined ? keys.file(f) : keys.next('Enter passphrase to be deleted'));
        if (slot === undefined) throw NO_KEY();
      } else {
        slot = ops[1];
        if (h.slots[slot] === undefined) throw new CryptError(`Keyslot ${slot} is not active.`);
        // Without -q cryptsetup wants a key from another slot, so nobody locks themselves out by accident.
        if (!flags.has('-q') && !flags.has('--batch-mode')) {
          const k = slotFor(h, keyFile !== undefined ? keys.file(keyFile) : keys.next('Enter any remaining passphrase'));
          if (k === undefined || k === slot) throw NO_KEY();
        }
      }
      if (Object.keys(h.slots).length === 1 && !flags.has('-q') && !flags.has('--batch-mode')) throw new CryptError(`WARNING!\n========\nThis is the last keyslot. Device will become unusable after purging this key.\nopsipelago: add another key first (or pass -q if you really mean it)`);
      delete h.slots[slot];
      return 0;
    }
    case 'luksHeaderBackup': {
      need(1, '<device>');
      luksAt(st, ops[0]);
      const file = opts['--header-backup-file'];
      if (!file) throw new CryptError('Option --header-backup-file is required.');
      const abs = ctx.resolve(file);
      if (ctx.vfs.exists(abs)) throw new CryptError(`Requested header backup file ${file} already exists.`);
      ctx.vfs.writeFile(abs, 'LUKS\u00ba\u00be header backup\n');
      ctx.vfs.chmod(abs, 0o400);
      const node = ctx.vfs.lookup(abs);
      if (node.type === 'file') node.size = 16777216;
      return 0;
    }
    default:
      throw new CryptError(/^(resize|reencrypt|luksHeaderRestore|luksChangeKey|luksSuspend|luksResume|erase|luksErase|config|token|convert|benchmark|repair|refresh)$/.test(action) ? `opsipelago: cryptsetup ${action} is not simulated` : `Usage: cryptsetup [-?Vvyq] [OPTION...] <action> <action-specific>\ncryptsetup: Unknown action.`);
  }
}

function luksAtQuiet(st: StorageState, spec: string): void {
  try {
    luksAt(st, spec);
  } catch (e) {
    // isLuks only sets the exit status.
    if (e instanceof CryptError && e.code === 1) throw new CryptError('', 1);
    throw e;
  }
}

export const cryptsetup: CommandDef = {
  name: 'cryptsetup',
  summary: 'encrypt disks with LUKS (luksFormat, open, close, status, luksDump, luksAddKey, luksRemoveKey)',
  run(ctx) {
    try {
      return run(ctx);
    } catch (e) {
      if (!(e instanceof CryptError)) throw e;
      if (e.message) ctx.err(e.message + '\n');
      return e.code;
    } finally {
      if (ctx.state.storage) syncDev(ctx.state);
    }
  },
};

/** Why a crypttab line cannot be unlocked now without anyone typing (undefined: it can). */
export function unlockProblem(state: SimState, e: CrypttabEntry, h: LuksHeader): string | undefined {
  if (!e.key) return `${e.name} waits for a passphrase on the console (no key file in ${CRYPTTAB})`;
  const node = keyFileContent(state, e.key);
  if (node === undefined) return `key file ${e.key} does not exist`;
  if (slotFor(h, node) === undefined) return `the key in ${e.key} opens no key slot of ${e.source}`;
  return undefined;
}

export const cryptdisks: CommandDef[] = (['start', 'stop'] as const).map((verb) => ({
  name: `cryptdisks_${verb}`,
  summary: verb === 'start' ? 'unlock a device as /etc/crypttab describes it (what the boot does)' : 'lock a device listed in /etc/crypttab',
  run(ctx: CommandContext) {
    if (!ctx.args.length) {
      ctx.err(`Usage: /usr/sbin/cryptdisks_${verb} [-r] <name>\n\nreads /etc/crypttab and ${verb}s the mapping corresponding to <name>\n`);
      return 1;
    }
    if (ctx.state.user !== 'root') {
      ctx.err(`/usr/sbin/cryptdisks_${verb} needs root privileges\n`);
      return 1;
    }
    const st = storageOf(ctx.state);
    let code = 0;
    ctx.out(` * ${verb === 'start' ? 'Starting' : 'Stopping'} crypto disk...\n`);
    for (const name of ctx.args) {
      const e = crypttab(ctx.state).find((x) => x.name === name);
      const problem = (msg: string) => {
        ctx.err(` * ${name}: ${msg}\n`);
        code = 1;
      };
      if (!e) {
        problem('not found in crypttab');
        continue;
      }
      if (verb === 'stop') {
        if (!st.crypt?.[name]) ctx.out(` * ${name} (stopped)...\n`);
        else if (inUse(ctx.state, `/dev/mapper/${name}`)) problem(`Device ${name} is still in use.`);
        else {
          closeLuks(st, name);
          ctx.out(` * ${name} (stopping)...\n`);
        }
        continue;
      }
      if (st.crypt?.[name]) {
        ctx.out(` * ${name} (running)...\n`);
        continue;
      }
      ctx.out(` * ${name} (starting)..\n`);
      const dev = canonical(st, e.source);
      const h = dev ? st.luks?.[dev] : undefined;
      if (!dev) problem(`the source device ${e.source} is missing`);
      else if (!h) problem(`the source device ${e.source} is not a LUKS device`);
      else if (inUse(ctx.state, dev)) problem(`Cannot use device ${e.source} which is in use (already mapped or mounted).`);
      else {
        const why = unlockProblem(ctx.state, e, h);
        if (why && !(e.key === undefined && slotFor(h, ctx.stdin.replace(/\n$/, '')))) problem(why);
        else {
          openLuks(st, dev, name);
          ctx.out(` * ${name} (started)...\n`);
        }
      }
    }
    syncDev(ctx.state);
    return code;
  },
}));
