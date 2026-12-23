import type { CommandContext, CommandDef } from '../../shell/types';
import { notSimulated } from '../../shell/similar';
import { dockerLogin, dockerLogout, dockerPush, dockerTag } from './registry';
import { dockerExec, dockerKill, dockerLogs, dockerPort, dockerPs, dockerRestart, dockerRm, dockerStart, dockerStop } from './containers';
import { dockerBuild } from './build';
import { dockerCompose } from './compose';
import { dockerImages, dockerLoad, dockerPull, dockerRmi, dockerSave } from './images';
import { dockerInspect, dockerNetwork, dockerVolume } from './objects';
import { dockerCreate, dockerRun } from './run';

type Handler = (ctx: CommandContext, cmd?: string) => number;

const TOP: Record<string, Handler> = {
  run: dockerRun,
  create: dockerCreate,
  ps: dockerPs,
  start: dockerStart,
  stop: dockerStop,
  restart: dockerRestart,
  kill: dockerKill,
  rm: dockerRm,
  logs: dockerLogs,
  exec: dockerExec,
  port: dockerPort,
  inspect: dockerInspect,
  images: dockerImages,
  pull: dockerPull,
  rmi: dockerRmi,
  save: dockerSave,
  load: dockerLoad,
  volume: dockerVolume,
  network: dockerNetwork,
  build: dockerBuild,
  compose: dockerCompose,
  tag: dockerTag,
  push: dockerPush,
  login: dockerLogin,
  logout: dockerLogout,
};

/** `docker container ...` / `docker image ...` management commands map onto the classic ones. */
const CONTAINER: Record<string, Handler> = {
  ls: dockerPs,
  list: dockerPs,
  ps: dockerPs,
  run: dockerRun,
  create: dockerCreate,
  start: dockerStart,
  stop: dockerStop,
  restart: dockerRestart,
  kill: dockerKill,
  rm: dockerRm,
  remove: dockerRm,
  logs: dockerLogs,
  exec: dockerExec,
  port: dockerPort,
  inspect: (ctx, cmd) => dockerInspect(ctx, cmd, 'container'),
};

const IMAGE: Record<string, Handler> = {
  ls: dockerImages,
  list: dockerImages,
  pull: dockerPull,
  rm: dockerRmi,
  remove: dockerRmi,
  save: dockerSave,
  load: dockerLoad,
  build: dockerBuild,
  tag: dockerTag,
  push: dockerPush,
  inspect: (ctx, cmd) => dockerInspect(ctx, cmd, 'image'),
};

/** Real docker commands that are not simulated, with the nearest thing that is. */
const REAL: Record<string, string> = {
  history: 'docker inspect IMAGE (the per-layer build records are not kept)',
  stats: 'docker ps', top: 'docker exec NAME ps', attach: 'docker logs -f NAME', commit: 'docker build', buildx: 'docker build', builder: 'docker build',
  search: 'docker pull NAME', rename: 'docker run --name NAME', update: 'docker run --memory SIZE', wait: 'docker ps -a', scout: 'trivy image IMAGE', sbom: 'syft IMAGE', debug: 'docker exec -it NAME sh',
  swarm: 'docker compose', stack: 'docker compose', service: 'docker compose', node: '', secret: '', config: 'docker compose config',
  cp: '', diff: '', export: '', import: '', pause: '', unpause: '', events: '', manifest: '', context: '', plugin: '', trust: 'cosign', init: '',
};

const USAGE = `
Usage:  docker [OPTIONS] COMMAND

A self-sufficient runtime for containers (simulated by Opsipelago)

Common Commands:
  run         Create and run a new container from an image
  build       Build an image from a Dockerfile
  exec        Execute a command in a running container
  ps          List containers
  images      List images
  pull        Download an image from a registry

Management Commands:
  compose     Docker Compose
  container   Manage containers
  image       Manage images
  network     Manage networks
  volume      Manage volumes

Commands:
  create      Create a new container
  inspect     Return low-level information on Docker objects
  kill        Kill one or more running containers
  logs        Fetch the logs of a container
  port        List port mappings or a specific mapping for the container
  restart     Restart one or more containers
  rm          Remove one or more containers
  rmi         Remove one or more images
  start       Start one or more stopped containers
  stop        Stop one or more running containers

Run 'docker COMMAND --help' for more information on a command.
`;

function dispatch(ctx: CommandContext, table: Record<string, Handler>, prefix: string): number {
  const [sub, ...rest] = ctx.args;
  if (!sub || sub === '--help') {
    ctx.out(prefix ? `\nUsage:  docker ${prefix} COMMAND\n\nCommands: ${Object.keys(table).join(', ')}\n` : USAGE);
    return 0;
  }
  if (rest.includes('--help') && (table[sub] || (!prefix && ['container', 'image'].includes(sub)))) {
    ctx.out(`Usage:  docker ${prefix ? prefix + ' ' : ''}${sub} [OPTIONS]\n\n(opsipelago supports the most common options of this command)\n`);
    return 0;
  }
  if (!prefix && (sub === 'container' || sub === 'image')) {
    return dispatch({ ...ctx, args: rest }, sub === 'container' ? CONTAINER : IMAGE, sub);
  }
  if (!prefix && (sub === '--version' || sub === '-v' || sub === 'version')) {
    ctx.out(sub === 'version' ? 'Client:\n Version:           27.3.1\n\nServer: Docker Engine - Community (simulated)\n Version:          27.3.1\n' : 'Docker version 27.3.1, build ce12230\n');
    return 0;
  }
  const h = table[sub];
  if (h) return h({ ...ctx, args: rest }, prefix ? `${prefix} ${sub}` : sub);
  if ((!prefix || prefix === 'container' || prefix === 'image') && Object.hasOwn(REAL, sub)) {
    ctx.err(notSimulated(`docker ${prefix ? `${prefix} ` : ''}${sub}`, REAL[sub]));
    return 1;
  }
  ctx.err(`docker: '${prefix ? prefix + ' ' : ''}${sub}' is not a docker command.\nSee 'docker --help'\n`);
  return 1;
}

export const docker: CommandDef = {
  name: 'docker',
  summary: 'manage containers, images, volumes and networks (simulated engine)',
  run: (ctx) => dispatch(ctx, TOP, ''),
};
