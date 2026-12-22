/** The always-loaded part of the simulator: the shell, the Linux commands, systemd, networking and servers. */
import { linuxCommands } from './commands/linux';
import { perfCommands } from './commands/linux/perf';
import { asUser, sudo } from './commands/linux/sudo';
import { crontab, date } from './cron/commands';
import { nginxCommand, setNginxAnswerer } from './web/nginx';
import { iptablesCommands } from './fw/iptables';
import { bindCommands } from './dns/bind';
import { answerOnMachine } from './systemd';
import { cronTick } from './cron/engine';
import { logrotate } from './cron/logrotate';
import { apt, aptCache, aptGet, aptMark, setMachineShellFactory } from './machines';
import { ssh } from './machines/ssh';
import { scp, sshKeygen } from './machines/scp';
import { netCommands } from './netsim/commands';
import { nc } from './netsim/nc';
import './netsim/resolve';
import './netsim/routinggate';
import { allCommands, registerCore, registerTick } from './registry';
import { Shell } from './shell/shell';
import { createInitialState, SimState } from './state';
import { systemdCommands } from './systemd';
import { scriptRunner } from './systemd/hooks';
import { systemdAnalyze, timerTick } from './systemd/timers';
import { userCommands } from './users/commands';
import { visudo } from './users/visudo';

export { Shell } from './shell/shell';
export * from './state';
export type { RunResult, OutputChunk } from './shell/types';

registerCore([...linuxCommands, sudo, ...userCommands, visudo, crontab, date, logrotate, nginxCommand, ...iptablesCommands, ...bindCommands, ...systemdCommands, systemdAnalyze, ...netCommands, nc, ...perfCommands, apt, aptGet, aptMark, aptCache, ssh, scp, sshKeygen]);

/** A shell with every command that is loaded right now (the Linux core plus the loaded packs). */
export function createShell(state: SimState = createInitialState()): Shell {
  return new Shell(state, allCommands());
}

// nginx proxies to neighbour machines through the same HTTP answering code curl uses.
setNginxAnswerer((m, port, path, req) => answerOnMachine(m, port, path, req));

// The cron daemon and systemd's timers catch up after every command.
registerTick(cronTick);
registerTick(timerTick);

// A oneshot service's script runs as its User= in a shell of that machine; it is not the learner's command.
scriptRunner.run = (state, user, line, env, cwd) => {
  const saved = { lastExit: state.lastExit, history: state.history.length, log: state.commandLog.length };
  const as = asUser(state, user);
  const home = state.users.find((u) => u.name === user)?.home ?? '/';
  as.cwd = cwd ?? (user === 'root' ? '/' : home);
  Object.assign(as.vars, { PATH: '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', ...env });
  try {
    const r = createShell(state).spawn(as).run(line);
    const text = r.output.map((c) => c.text).join('');
    return { code: r.exitCode, lines: text.split('\n').filter((l) => l.trim()) };
  } finally {
    state.lastExit = saved.lastExit;
    state.history.length = saved.history;
    state.commandLog.length = saved.log;
  }
};

// Managed servers (ssh, Ansible, EC2) run through the same shell.
setMachineShellFactory((state) => createShell(state).spawn(state));
