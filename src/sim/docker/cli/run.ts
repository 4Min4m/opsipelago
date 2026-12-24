import type { CommandContext } from '../../shell/types';
import { parseRef } from '../catalog';
import { DockerEngine, DockerError } from '../engine';
import type { Container, Image, RestartPolicy } from '../types';
import { connect, FlagSpec, parseFlags, UsageError, usage } from './common';

export const RUN_FLAGS: FlagSpec = {
  stopAtPositional: true,
  flags: {
    '-d': { key: 'detach' },
    '--detach': { key: 'detach' },
    '-i': { key: 'interactive' },
    '--interactive': { key: 'interactive' },
    '-t': { key: 'tty' },
    '--tty': { key: 'tty' },
    '--rm': { key: 'rm' },
    '--name': { value: true, key: 'name' },
    '-p': { value: true, multi: true, key: 'publish' },
    '--publish': { value: true, multi: true, key: 'publish' },
    '-P': { key: 'publishAll' },
    '--publish-all': { key: 'publishAll' },
    '-e': { value: true, multi: true, key: 'env' },
    '--env': { value: true, multi: true, key: 'env' },
    '-v': { value: true, multi: true, key: 'volume' },
    '--volume': { value: true, multi: true, key: 'volume' },
    '--restart': { value: true, key: 'restart' },
    '--network': { value: true, key: 'network' },
    '--net': { value: true, key: 'network' },
    '-w': { value: true, key: 'workdir' },
    '--workdir': { value: true, key: 'workdir' },
    '--entrypoint': { value: true, key: 'entrypoint' },
    '--env-file': { value: true, multi: true, key: 'envFile' },
    '--mount': { value: true, key: 'mount' },
    '--gpus': { value: true, key: 'gpus' },
    // Accepted and without effect here: the simulator has no shared memory or system-call limits.
    '--ipc': { value: true, key: 'ipc' },
    '--shm-size': { value: true, key: 'shmSize' },
    '--cap-add': { value: true, multi: true, key: 'capAdd' },
    '--security-opt': { value: true, multi: true, key: 'securityOpt' },
  },
};

const SHELLS = new Set(['sh', 'bash', 'ash', 'dash']);

/** Get an image locally or pull it, printing what `docker run` prints. */
export function ensureImage(ctx: CommandContext, engine: DockerEngine, ref: string): Image {
  const local = engine.findImage(ref);
  if (local) return local;
  const { repository, tag } = parseRef(ref);
  ctx.note(`Unable to find image '${repository}:${tag}' locally\n`);
  const { image, lines } = engine.pull(ref);
  ctx.note(lines.join('\n') + '\n');
  return image;
}

function restartPolicy(v: string | undefined): RestartPolicy {
  if (v === undefined) return 'no';
  const name = v.split(':')[0];
  if (name === 'no' || name === 'always' || name === 'unless-stopped' || name === 'on-failure') return name;
  throw new DockerError(`invalid restart policy: ${v}`, 125);
}

/** The lines of an --env-file (values are taken literally, quotes included), or what is wrong with it. */
function readEnvFile(ctx: CommandContext, file: string): string[] | string {
  let text: string;
  try {
    text = ctx.vfs.readFile(ctx.resolve(file));
  } catch (e) {
    return `open ${file}: ${/ermission/.test((e as Error).message) ? 'permission denied' : 'no such file or directory'}`;
  }
  const lines = text.split('\n').map((l) => l.trimStart()).filter((l) => l && !l.startsWith('#'));
  const bad = lines.map((l) => l.split('=')[0]).find((k) => !k || /\s/.test(k));
  if (bad !== undefined) return bad ? `invalid env file (${file}): variable '${bad}' contains whitespaces` : `invalid env file (${file}): no variable name on line '${lines.find((l) => l.startsWith('='))}'`;
  return lines;
}

/** Shared by `docker run` and `docker create`. */
function createFromArgs(ctx: CommandContext, engine: DockerEngine, cmd: 'run' | 'create'): { container: Container; tty: boolean; detach: boolean } | number {
  let p;
  try {
    p = parseFlags(ctx.args, RUN_FLAGS);
    if (!p.args.length) {
      throw new UsageError(`"docker ${cmd}" requires at least 1 argument.`, `${cmd} [OPTIONS] IMAGE [COMMAND] [ARG...]`, 1);
    }
  } catch (e) {
    return usage(ctx, cmd, e);
  }
  const o = p.opts;
  if (o.mount !== undefined) {
    ctx.err('opsipelago: --mount is not supported yet — use -v source:/target\n');
    return 125;
  }
  if (o.rm && o.restart !== undefined && o.restart !== 'no') {
    ctx.err('docker: Conflicting options: --restart and --rm.\nSee \'docker run --help\'.\n');
    return 125;
  }
  const [imageRef, ...command] = p.args;
  // `-e KEY` copies the value from the client's environment (if set).
  const withValue = (e: string) => (e.includes('=') ? [e] : ctx.env[e] !== undefined ? [`${e}=${ctx.env[e]}`] : []);
  const fromFiles: string[] = [];
  for (const file of p.multi.envFile ?? []) {
    const lines = readEnvFile(ctx, file);
    if (typeof lines === 'string') {
      ctx.err(`docker: ${lines}\n\nRun 'docker run --help' for more information\n`);
      return 125;
    }
    fromFiles.push(...lines.flatMap(withValue));
  }
  // -e wins over the files, wherever it stands.
  const env = [...fromFiles, ...(p.multi.env ?? []).flatMap(withValue)];
  if (o.network === 'host' && p.multi.publish?.length) ctx.note('WARNING: Published ports are discarded when using host network mode\n');
  const image = ensureImage(ctx, engine, imageRef);
  const container = engine.create(image, {
    imageRef,
    name: o.name as string | undefined,
    cmd: command,
    entrypoint: o.entrypoint as string | undefined,
    env,
    publish: p.multi.publish ?? [],
    publishAll: !!o.publishAll,
    volumes: p.multi.volume ?? [],
    restart: restartPolicy(o.restart as string | undefined),
    network: o.network as string | undefined,
    workdir: o.workdir as string | undefined,
    autoRemove: !!o.rm,
  });
  if (o.gpus !== undefined && o.gpus !== '0') {
    // No machine of the lab has a GPU: Docker creates the container and then finds no driver for it.
    if (cmd === 'run') throw new DockerError('could not select driver "" with capabilities: [[gpu]]', 125);
  }
  return { container, tty: !!o.tty && !!o.interactive, detach: !!o.detach };
}

function runError(ctx: CommandContext, e: unknown): number {
  if (e instanceof DockerError) {
    const msg = /[.!]$/.test(e.message) ? e.message : e.message + '.';
    ctx.err(`docker: Error response from daemon: ${msg}\n`);
    if (e.exitCode === 125) ctx.err("\nRun 'docker run --help' for more information\n");
    return e.exitCode === 1 ? 125 : e.exitCode;
  }
  throw e;
}

export function dockerCreate(ctx: CommandContext): number {
  const engine = connect(ctx);
  if (typeof engine === 'number') return engine;
  try {
    const r = createFromArgs(ctx, engine, 'create');
    if (typeof r === 'number') return r;
    ctx.out(r.container.id + '\n');
    return 0;
  } catch (e) {
    return runError(ctx, e);
  }
}

export function dockerRun(ctx: CommandContext): number {
  const engine = connect(ctx);
  if (typeof engine === 'number') return engine;
  let created;
  try {
    created = createFromArgs(ctx, engine, 'run');
  } catch (e) {
    return runError(ctx, e);
  }
  if (typeof created === 'number') return created;
  const { container: c, tty, detach } = created;
  const exe = (c.argv[0] ?? '').split('/').pop() ?? '';

  // Interactive shell: hand the terminal to a shell inside the container.
  if (tty && !detach && SHELLS.has(exe) && !c.argv.includes('-c')) {
    const shells = engine.findImage(c.imageId)?.shells ?? [];
    if (!shells.includes(exe)) {
      ctx.err(
        `docker: Error response from daemon: failed to create task for container: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: exec: "${c.argv[0]}": executable file not found in $PATH: unknown.\n`,
      );
      c.exitCode = 127;
      return 127;
    }
    c.status = 'running';
    c.startedAt = engine.now;
    ctx.shell.attach(engine.containerState(c, exe), (code) => {
      c.status = 'exited';
      c.exitCode = code;
      c.finishedAt = ctx.state.clock;
      if (c.autoRemove) engine.remove(c, { force: true, volumes: true });
    });
    return 0;
  }

  const before = c.logs.length;
  try {
    engine.start(c);
  } catch (e) {
    return runError(ctx, e);
  }
  if (detach) {
    ctx.out(c.id + '\n');
    return 0;
  }
  for (const line of c.logs.slice(before)) (line.stream === 'stdout' ? ctx.out : ctx.err)(line.text);
  if (c.status === 'running') {
    ctx.note(
      `opsipelago: '${c.name}' keeps running in the foreground on a real system (your terminal would stay attached until Ctrl+C).\n` +
        "opsipelago: here it continues in the background — next time use -d to run it detached.\n",
    );
    return 0;
  }
  return c.exitCode;
}
