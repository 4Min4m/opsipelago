/**
 * `java -jar jenkins-cli.jar -s URL -auth user:token COMMAND …` and `java -version`. The CLI talks to the
 * controller over HTTP, so the URL must name it; `JENKINS_URL`, `JENKINS_USER_ID` and `JENKINS_API_TOKEN`
 * work as in the real client. Exit codes follow Jenkins (3 = bad argument, 4 = illegal state, 6 = denied, 7 = bad credentials).
 */
import type { CommandContext, CommandDef } from '../../shell/types';
import { authenticate, createJob, credential, deleteCredential, deleteJob, getJobXml, JenkinsError, lint, node, putCredential, requireAdmin, requireRead, setDisabled, setOnline, startBuild, target, updateJob, updateNode, Who } from './api';
import { isBuilding, settleJenkins } from './jobs';
import { addressOf, CLI_JAR, consoleAt } from './http';
import { credentialXml, nodeXml } from './xml';
import type { JenkinsState } from './types';

const COMMANDS: [string, string][] = [
  ['build', 'Builds a job, and optionally waits until its completion.'],
  ['console', 'Retrieves console output of a build.'],
  ['connect-node', 'Reconnect to a node(s)'],
  ['create-credentials-by-xml', 'Create Credential by XML'],
  ['create-job', 'Creates a new job by reading stdin as a configuration XML file.'],
  ['declarative-linter', 'Validate a Jenkinsfile containing a Declarative Pipeline'],
  ['delete-credentials', 'Delete a Credential'],
  ['delete-job', 'Deletes job(s).'],
  ['disable-job', 'Disables a job.'],
  ['disconnect-node', 'Disconnects from a node.'],
  ['enable-job', 'Enables a job.'],
  ['get-credentials-as-xml', 'Get a Credential as XML (secrets redacted)'],
  ['get-job', 'Dumps the job definition XML to stdout.'],
  ['get-node', 'Dumps the node definition XML to stdout.'],
  ['help', 'Lists all the available commands or a detailed description of single command.'],
  ['list-credentials', 'Lists the Credentials in a specific Store'],
  ['list-jobs', 'Lists all jobs in a specific view or item group.'],
  ['offline-node', 'Stop using a node for performing builds temporarily, until the next "online-node" command.'],
  ['online-node', 'Resume using a node for performing builds, to cancel out the earlier "offline-node" command.'],
  ['update-credentials-by-xml', 'Update Credentials by XML'],
  ['update-job', 'Updates the job definition XML from stdin. The opposite of the get-job command.'],
  ['update-node', 'Updates the node definition XML from stdin. The opposite of the get-node command.'],
  ['version', 'Outputs the current version.'],
  ['who-am-i', 'Reports your credential and permissions.'],
];

const STORE = 'system::system::jenkins';

export const java: CommandDef = {
  name: 'java',
  summary: 'Java runtime (runs the Jenkins CLI jar)',
  run(ctx) {
    const a = ctx.args;
    if (a[0] === '-version' || a[0] === '--version') {
      ctx.err('openjdk version "17.0.13" 2024-10-15\nOpenJDK Runtime Environment (build 17.0.13+11-Ubuntu-2ubuntu124.04)\nOpenJDK 64-Bit Server VM (build 17.0.13+11-Ubuntu-2ubuntu124.04, mixed mode, sharing)\n');
      return 0;
    }
    if (a[0] !== '-jar' || !a[1]) {
      ctx.err(a.length ? `Error: Could not find or load main class ${a[0]}\nCaused by: java.lang.ClassNotFoundException: ${a[0]}\n` : 'Usage: java [options] <mainclass> [args...]\n           (to execute a class)\n   or  java [options] -jar <jarfile> [args...]\n           (to execute a jar file)\n');
      return 1;
    }
    let jar = '';
    try {
      jar = ctx.vfs.readFile(ctx.resolve(a[1]));
    } catch {
      ctx.err(`Error: Unable to access jarfile ${a[1]}\n`);
      return 1;
    }
    if (!jar.startsWith('PK')) {
      ctx.err(`Error: Invalid or corrupt jarfile ${a[1]}\n`);
      return 1;
    }
    if (jar !== CLI_JAR) {
      ctx.err(`opsipelago: ${a[1]} is not simulated (only the Jenkins CLI jar runs here)\n`);
      return 1;
    }
    return cli(ctx, a.slice(2));
  },
};

function usage(ctx: CommandContext): number {
  ctx.err('Neither -s nor the JENKINS_URL env var is specified.\nJenkins CLI\nUsage: java -jar jenkins-cli.jar [-s URL] command [opts...] args...\nOptions:\n -s URL              : the server URL (defaults to the JENKINS_URL env var)\n -http               : use a plain CLI protocol over HTTP(S) (the default; mutually exclusive with -ssh)\n -webSocket          : like -http but using WebSocket (works better with most reverse proxies)\n -auth [ USER:SECRET | @FILE ] : specify username and either password or API token (or load from them both from a file);\n                       for use with -http.\n                       Passing credentials by file is recommended.\n                       See https://www.jenkins.io/redirect/cli-http-connection-mode for more info and options.\n\nThe available commands depend on the server. Run the \'help\' command to see the list.\n');
  return 2;
}

function cli(ctx: CommandContext, argv: string[]): number {
  let url = ctx.env.JENKINS_URL;
  let auth: string | undefined;
  let i = 0;
  for (; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-s') url = argv[++i];
    else if (x === '-auth') auth = argv[++i];
    else if (x === '-http' || x === '-webSocket' || x === '-noCertificateCheck' || x === '-noKeyAuth') continue;
    else if (x === '-ssh' || x === '-i' || x === '-user' || x === '-remoting') {
      ctx.err(`opsipelago: ${x} is not simulated (use -http with -auth)\n`);
      return 2;
    } else break;
  }
  if (!url) return usage(ctx);
  const cmd = argv[i];
  const args = argv.slice(i + 1);
  const st = ctx.state;
  const j = st.jenkins;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    ctx.err(`java.net.MalformedURLException: no protocol: ${url}\n`);
    return 1;
  }
  const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
  if (!j || u.hostname !== addressOf(j).host) {
    ctx.err(`java.net.UnknownHostException: ${u.hostname}\n\tat java.base/sun.nio.ch.NioSocketImpl.connect(NioSocketImpl.java:567)\n\tat hudson.cli.FullDuplexHttpStream.<init>(FullDuplexHttpStream.java:77)\n\tat hudson.cli.CLI.plainHttpConnection(CLI.java:376)\n\tat hudson.cli.CLI._main(CLI.java:313)\n\tat hudson.cli.CLI.main(CLI.java:96)\n`);
    return 1;
  }
  if (port !== addressOf(j).port) {
    ctx.err(`java.net.ConnectException: Connection refused\n\tat java.base/sun.nio.ch.Net.pollConnect(Native Method)\n\tat hudson.cli.CLI._main(CLI.java:313)\n`);
    return 1;
  }
  if (!cmd) return usage(ctx);
  // Credentials: -auth user:secret, -auth @file, or JENKINS_USER_ID + JENKINS_API_TOKEN.
  let user: string | undefined;
  let secret: string | undefined;
  if (auth?.startsWith('@')) {
    try {
      auth = ctx.vfs.readFile(ctx.resolve(auth.slice(1))).trim();
    } catch {
      ctx.err(`java.nio.file.NoSuchFileException: ${auth.slice(1)}\n`);
      return 1;
    }
  }
  if (auth !== undefined) {
    const k = auth.indexOf(':');
    user = k < 0 ? auth : auth.slice(0, k);
    secret = k < 0 ? '' : auth.slice(k + 1);
  } else if (ctx.env.JENKINS_USER_ID && ctx.env.JENKINS_API_TOKEN) {
    user = ctx.env.JENKINS_USER_ID;
    secret = ctx.env.JENKINS_API_TOKEN;
  }
  let who: Who;
  try {
    who = authenticate(j, user, secret);
  } catch {
    ctx.err(`java.io.IOException: Server returned HTTP response code: 401 for URL: ${j.url}cli?remoting=false\n\tat java.base/sun.net.www.protocol.http.HttpURLConnection.getInputStream0(HttpURLConnection.java:2000)\n\tat hudson.cli.FullDuplexHttpStream.<init>(FullDuplexHttpStream.java:73)\n\tat hudson.cli.CLI.plainHttpConnection(CLI.java:376)\n\tat hudson.cli.CLI._main(CLI.java:313)\n\tat hudson.cli.CLI.main(CLI.java:96)\n`);
    return 1;
  }
  settleJenkins(st);
  try {
    return command(ctx, j, who, cmd, args);
  } catch (e) {
    if (e instanceof JenkinsError) {
      ctx.err(`\nERROR: ${e.message}\n`);
      return e.status === 403 ? 6 : e.status === 404 ? 3 : e.status === 409 ? 4 : 1;
    }
    throw e;
  }
}

function need(args: string[], n: number, name: string): string {
  const v = args[n];
  if (v === undefined) throw new JenkinsError(`Argument "${name}" is required`);
  return v;
}

function command(ctx: CommandContext, j: JenkinsState, who: Who, cmd: string, args: string[]): number {
  const st = ctx.state;
  if (cmd !== 'help' && cmd !== 'who-am-i' && cmd !== 'version') requireRead(j, who);
  switch (cmd) {
    case 'help':
      if (args[0]) {
        const c = COMMANDS.find((x) => x[0] === args[0]);
        if (!c) throw new JenkinsError(`No such command ${args[0]}`);
        ctx.err(`java -jar jenkins-cli.jar ${c[0]}\n${c[1]}\n`);
        return 0;
      }
      requireRead(j, who);
      ctx.err(COMMANDS.map(([n, d]) => `  ${n}\n    ${d}\n`).join(''));
      return 0;
    case 'version':
      ctx.out(`${j.version}\n`);
      return 0;
    case 'who-am-i':
      ctx.out(`Authenticated as: ${who.user}\nAuthorities:\n  ${who.user === 'anonymous' ? 'anonymous' : 'authenticated'}\n`);
      return 0;
    case 'list-jobs': {
      if (args[0]) {
        const t = target(j, args[0]);
        if (t.job.type !== 'multibranch') throw new JenkinsError(`No view or item group with the given name '${args[0]}' found.`);
        ctx.out(Object.keys(t.job.branches ?? {}).sort().map((n) => `${n}\n`).join(''));
        return 0;
      }
      ctx.out(Object.keys(j.jobs).sort().map((n) => `${n}\n`).join(''));
      return 0;
    }
    case 'build':
      return build(ctx, who, args);
    case 'console': {
      const name = need(args, 0, 'JOB');
      const t = target(j, name);
      const num = args[1] && !args[1].startsWith('-') ? args[1] : undefined;
      const follow = args.includes('-f');
      const nIdx = args.indexOf('-n');
      const b = num ? t.job.builds.find((x) => x.number === Number(num)) : t.job.builds[t.job.builds.length - 1];
      if (!b) throw new JenkinsError(num ? `No such build #${num}` : `${t.fullName} has no builds`, 404);
      if (follow && isBuilding(b, st.clock) && !b.waiting) st.clock = Math.max(st.clock, b.startedAt + b.durationMs);
      let lines = consoleAt(b, st.clock);
      if (nIdx >= 0) lines = lines.slice(-Number(args[nIdx + 1] ?? 0));
      ctx.out(lines.join('\n') + '\n');
      if (follow && b.waiting) {
        ctx.note(`opsipelago: the build is still waiting (${b.waiting}); -f would keep waiting\n`);
        return 130;
      }
      return 0;
    }
    case 'get-job':
      ctx.out(getJobXml(j, who, need(args, 0, 'JOB')));
      return 0;
    case 'create-job':
      if (!ctx.stdin.trim()) throw new JenkinsError('Failed to read the job configuration from stdin (redirect a config.xml: create-job NAME < config.xml)');
      createJob(st, who, need(args, 0, 'NAME'), ctx.stdin);
      return 0;
    case 'update-job':
      if (!ctx.stdin.trim()) throw new JenkinsError('Failed to read the job configuration from stdin (redirect a config.xml: update-job JOB < config.xml)');
      updateJob(st, who, need(args, 0, 'JOB'), ctx.stdin);
      return 0;
    case 'delete-job':
      need(args, 0, 'JOB');
      for (const n of args) deleteJob(j, who, n);
      return 0;
    case 'enable-job':
    case 'disable-job':
      setDisabled(j, who, need(args, 0, 'JOB'), cmd === 'disable-job');
      return 0;
    case 'declarative-linter': {
      const r = lint(j, ctx.stdin);
      ctx.out(r.text);
      return r.ok ? 0 : 1;
    }
    case 'get-node':
      requireAdmin(j, who, 'Agent/ExtendedRead');
      ctx.out(nodeXml(node(j, need(args, 0, 'NODE'))));
      return 0;
    case 'update-node':
      updateNode(j, who, need(args, 0, 'NODE'), ctx.stdin);
      return 0;
    case 'offline-node': {
      const m = args.indexOf('-m');
      setOnline(j, who, need(args, 0, 'NODE'), false, m >= 0 ? `Disconnected by ${who.user} : ${args[m + 1] ?? ''}` : undefined);
      return 0;
    }
    case 'disconnect-node':
      setOnline(j, who, need(args, 0, 'NODE'), false);
      return 0;
    case 'online-node':
    case 'connect-node':
      setOnline(j, who, need(args, 0, 'NODE'), true);
      return 0;
    case 'list-credentials': {
      if (need(args, 0, 'STORE') !== STORE) throw new JenkinsError(`No such store ${args[0]} (the system store is ${STORE})`);
      requireAdmin(j, who, 'Credentials/View');
      const list = Object.values(j.credentials).sort((x, y) => x.id.localeCompare(y.id));
      const name = (c: (typeof list)[number]) => (c.kind === 'usernamePassword' ? `${c.username}/****** (${c.description ?? ''})` : c.kind === 'sshKey' ? `${c.username} (${c.description ?? ''})` : c.kind === 'file' ? `${c.fileName} (${c.description ?? ''})` : `${c.description || c.id}`);
      const w = Math.max(16, ...list.map((c) => c.id.length));
      const bar = '='.repeat(w) + ' ' + '='.repeat(30);
      ctx.out(`=============================\nDomain           (global)\nDescription\n# of Credentials ${list.length}\n${bar}\n${'Id'.padEnd(w)} Name\n${'='.repeat(w)} ${'='.repeat(30)}\n${list.map((c) => `${c.id.padEnd(w)} ${name(c)}\n`).join('')}${bar}\n`);
      return 0;
    }
    case 'get-credentials-as-xml':
      requireAdmin(j, who, 'Credentials/View');
      ctx.out(credentialXml(credential(j, need(args, 2, 'ID'))));
      return 0;
    case 'create-credentials-by-xml':
      need(args, 1, 'DOMAIN');
      putCredential(j, who, ctx.stdin);
      return 0;
    case 'update-credentials-by-xml':
      putCredential(j, who, ctx.stdin, need(args, 2, 'ID'));
      return 0;
    case 'delete-credentials':
      deleteCredential(j, who, need(args, 2, 'ID'));
      return 0;
    case 'groovy':
    case 'groovysh':
    case 'safe-restart':
    case 'restart':
    case 'install-plugin':
    case 'quiet-down':
      ctx.err(`opsipelago: the ${cmd} command is not simulated\n`);
      return 1;
  }
  throw new JenkinsError(`No such command ${cmd}`);
}

function build(ctx: CommandContext, who: Who, args: string[]): number {
  const st = ctx.state;
  const params: Record<string, string> = {};
  let wait = false;
  let verbose = false;
  let follow = false;
  let name: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (x === '-p') {
      const kv = args[++i] ?? '';
      const k = kv.indexOf('=');
      if (k < 0) throw new JenkinsError(`Expected KEY=VALUE after -p, got "${kv}"`);
      params[kv.slice(0, k)] = kv.slice(k + 1);
    } else if (x === '-s') wait = true;
    else if (x === '-v') verbose = true;
    else if (x === '-f') follow = true;
    else if (x === '-w' || x === '-c' || x === '-r') {
      if (x === '-r') i++;
    } else if (!name) name = x;
  }
  if (!name) throw new JenkinsError('Argument "JOB" is required');
  const r = startBuild(st, who, name, params, `Started from command line by ${who.user}`, 0);
  if (r.scanned) {
    if (wait || follow) ctx.out(`Started ${r.t.fullName}\nCompleted ${r.t.fullName} : SUCCESS\n`);
    return 0;
  }
  const b = r.build;
  if (!wait && !follow) return 0;
  ctx.out(`Started ${r.t.fullName.replace(/\//g, ' » ')} #${b.number}\n`);
  if (b.waiting) {
    if (verbose) ctx.out(b.log.join('\n') + '\n');
    ctx.note(`opsipelago: ${r.t.fullName} #${b.number} is waiting for an executor (${b.waiting}); the CLI would wait here until one is free\n`);
    return 130;
  }
  st.clock = Math.max(st.clock, b.startedAt + b.durationMs);
  if (verbose) ctx.out(b.log.join('\n') + '\n');
  ctx.out(`Completed ${r.t.fullName.replace(/\//g, ' » ')} #${b.number} : ${b.result}\n`);
  return b.result === 'SUCCESS' ? 0 : b.result === 'UNSTABLE' ? 1 : b.result === 'ABORTED' ? 3 : 1;
}

