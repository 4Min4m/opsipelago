/**
 * `certbot` 2.9 (Ubuntu's apt package): certonly with the webroot, nginx or standalone authenticator, the
 * nginx installer (`certbot --nginx`), renew (with --dry-run against staging, hooks, the 30-day window),
 * certificates, install and delete, against the simulated Let's Encrypt. The shell cannot answer prompts,
 * so certbot behaves as with `-n`: a missing answer is an error naming the flag that gives it.
 */
import { isInstalled } from '../machines';
import { hexId, isrgRootPem } from '../security/acmeca';
import { unpem, type Cert } from '../security/tls';
import type { CommandContext, CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { rateLimited, recordFailure, recordIssued, validate, type Problem } from './challenge';
import {
  DAY,
  deleteLineage,
  findAccount,
  isoDay,
  LE,
  LE_PROD,
  LE_STAGING,
  listRenewals,
  pyStamp,
  readLineage,
  registerAccount,
  rootVfs,
  saveLineage,
  type Account,
  type RenewalConf,
} from './lineage';
import { deployNginx, nginxProblem } from './nginx';
import { CERTBOT_VERSION } from './package';

type Plugin = 'webroot' | 'nginx' | 'standalone';

interface Opts {
  sub: string;
  domains: string[];
  webrootMap: Record<string, string>;
  webrootPaths: string[];
  authenticator?: Plugin;
  installer?: 'nginx';
  certName?: string;
  email?: string;
  agreeTos: boolean;
  unsafeNoEmail: boolean;
  quiet: boolean;
  dryRun: boolean;
  staging: boolean;
  server?: string;
  force: boolean;
  expand: boolean;
  redirect: boolean;
  deployHook?: string;
  preHook?: string;
  postHook?: string;
  breakMyCerts: boolean;
}

const DASHES = '- - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - - -';
const HELP_LINE = 'Ask for help or search for solutions at https://community.letsencrypt.org. See the logfile /var/log/letsencrypt/letsencrypt.log or re-run Certbot with -v for more details.';
// Real certbot ends a first issuance with a request for support; the simulator leaves it out (nothing here asks for money).
const USAGE = `usage: \n  certbot [SUBCOMMAND] [options] [-d DOMAIN] [-d DOMAIN] ...\n\nCertbot can obtain and install HTTPS/TLS/SSL certificates.  By default,\nit will attempt to use a webserver both for obtaining and installing the\ncertificate. \n`;
const HINTS: Record<Plugin, string> = {
  webroot: 'Hint: The Certificate Authority failed to download the temporary challenge files created by Certbot. Ensure that the listed domains serve their content from the provided --webroot-path/-w and that files created there can be downloaded from the internet.',
  nginx: 'Hint: The Certificate Authority failed to verify the temporary nginx configuration changes made by Certbot. Ensure the listed domains point to this nginx server and that it is accessible from the internet.',
  standalone: 'Hint: The Certificate Authority failed to download the challenge files from the temporary standalone webserver started by Certbot on port 80. Ensure that the listed domains point to this machine and that it can accept inbound connections from the internet.',
};
/** Names the CA refuses: not under a public suffix. */
const RESERVED_TLD = new Set(['local', 'internal', 'lan', 'test', 'example', 'localhost', 'invalid', 'home', 'corp', 'localdomain']);

class Usage extends Error {}

function parse(args: string[]): Opts {
  const o: Opts = { sub: 'run', domains: [], webrootMap: {}, webrootPaths: [], agreeTos: false, unsafeNoEmail: false, quiet: false, dryRun: false, staging: false, force: false, expand: false, redirect: true, breakMyCerts: false };
  const subs = ['run', 'certonly', 'renew', 'certificates', 'delete', 'install', 'revoke', 'register', 'unregister', 'update_account', 'show_account', 'plugins', 'enhance', 'reconfigure', 'rollback', 'config_changes', 'update_symlinks'];
  let current: string | undefined;
  const unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    let a = args[i];
    let inline: string | undefined;
    const eq = a.startsWith('--') ? a.indexOf('=') : -1;
    if (eq > 0) {
      inline = a.slice(eq + 1);
      a = a.slice(0, eq);
    }
    const val = () => {
      if (inline !== undefined) return inline;
      const v = args[++i];
      if (v === undefined) throw new Usage(`argument ${a}: expected one argument`);
      return v;
    };
    if (!a.startsWith('-')) {
      if (subs.includes(a) && o.sub === 'run' && !o.domains.length) o.sub = a;
      else unknown.push(a);
      continue;
    }
    switch (a) {
      case '-d':
      case '--domain':
      case '--domains':
        for (const d of val().split(/[,\s]+/).filter(Boolean)) {
          const name = d.toLowerCase();
          if (!o.domains.includes(name)) o.domains.push(name);
          if (current) o.webrootMap[name] ??= current;
        }
        break;
      case '-w':
      case '--webroot-path':
        current = val().replace(/\/+$/, '') || '/';
        o.webrootPaths.push(current);
        break;
      case '--webroot':
        o.authenticator = 'webroot';
        break;
      case '--nginx':
        o.authenticator = 'nginx';
        o.installer = 'nginx';
        break;
      case '--standalone':
        o.authenticator = 'standalone';
        break;
      case '-a':
      case '--authenticator': {
        const p = val();
        if (p !== 'webroot' && p !== 'nginx' && p !== 'standalone') throw new Usage(`opsipelago: the ${p} plugin is not simulated (webroot, nginx and standalone are)`);
        o.authenticator = p;
        break;
      }
      case '-i':
      case '--installer': {
        const p = val();
        if (p !== 'nginx') throw new Usage(`opsipelago: the ${p} installer is not simulated (nginx is)`);
        o.installer = 'nginx';
        break;
      }
      case '--cert-name':
        o.certName = val();
        break;
      case '-m':
      case '--email':
        o.email = val();
        break;
      case '--agree-tos':
        o.agreeTos = true;
        break;
      case '--register-unsafely-without-email':
        o.unsafeNoEmail = true;
        break;
      case '-q':
      case '--quiet':
        o.quiet = true;
        break;
      case '--dry-run':
        o.dryRun = true;
        break;
      case '--staging':
      case '--test-cert':
        o.staging = true;
        break;
      case '--server':
        o.server = val();
        break;
      case '--force-renewal':
      case '--renew-by-default':
        o.force = true;
        break;
      case '--expand':
        o.expand = true;
        break;
      case '--redirect':
        o.redirect = true;
        break;
      case '--no-redirect':
        o.redirect = false;
        break;
      case '--deploy-hook':
      case '--renew-hook':
        o.deployHook = val();
        break;
      case '--pre-hook':
        o.preHook = val();
        break;
      case '--post-hook':
        o.postHook = val();
        break;
      case '--break-my-certs':
        o.breakMyCerts = true;
        break;
      case '--key-type':
      case '--rsa-key-size':
      case '--elliptic-curve':
        val();
        break;
      case '-n':
      case '--non-interactive':
      case '--noninteractive':
      case '--no-eff-email':
      case '--eff-email':
      case '--keep-until-expiring':
      case '--keep':
      case '--reinstall':
      case '--no-random-sleep-on-renew':
      case '--no-self-upgrade':
      case '-v':
      case '--verbose':
        break;
      default:
        unknown.push(inline !== undefined ? `${a}=${inline}` : a);
    }
  }
  if (unknown.length) throw new Usage(`unrecognized arguments: ${unknown.join(' ')}`);
  return o;
}

/** "https://a and https://b", "a, b, and c" */
function andList(items: string[]): string {
  if (items.length <= 2) return items.join(' and ');
  return `${items.slice(0, -1).join(', ')}, and ${items[items.length - 1]}`;
}

class Run {
  constructor(
    readonly ctx: CommandContext,
    readonly o: Opts,
  ) {}
  get state(): SimState {
    return this.ctx.state;
  }
  private logLine(text: string, level = 'INFO'): void {
    const v = rootVfs(this.state);
    const stamp = new Date(this.state.clock).toISOString().replace('T', ' ').replace('Z', '').replace('.', ',');
    try {
      if (!v.exists('/var/log/letsencrypt')) v.mkdir('/var/log/letsencrypt', { parents: true });
      v.writeFile('/var/log/letsencrypt/letsencrypt.log', text.split('\n').filter((l) => l.trim()).map((l) => `${stamp}:${level}:certbot._internal.main:${l}\n`).join(''), { append: true });
    } catch {
      /* unwritable log */
    }
  }
  /** Display output (stdout). */
  say(text: string): void {
    this.logLine(text);
    if (!this.o.quiet) this.ctx.out(text + '\n');
  }
  /** Log messages certbot prints on stderr. */
  note(text: string): void {
    this.logLine(text);
    if (!this.o.quiet) this.ctx.note(text + '\n');
  }
  err(text: string): void {
    this.logLine(text, 'ERROR');
    this.ctx.err(text + '\n');
  }

  hasTimer(): boolean {
    const v = rootVfs(this.state);
    return v.exists('/lib/systemd/system/certbot.timer') || v.exists('/etc/systemd/system/certbot.timer');
  }

  /** Run a hook command; its output is shown as certbot shows it. */
  runHook(kind: 'pre-hook' | 'post-hook' | 'deploy-hook', cmd: string, env: Record<string, string> = {}): void {
    if (kind === 'deploy-hook') this.note(`Running deploy-hook command: ${cmd}`);
    else this.note(`Running ${kind} command: ${cmd}`);
    const sh = this.ctx.shell.spawn(this.state);
    const prefix = Object.entries(env).map(([k, v]) => `${k}='${v}' `).join('');
    const r = sh.run(Object.keys(env).length ? `export ${prefix}; ${cmd}` : cmd);
    const text = r.output.map((c) => c.text).join('');
    const errText = r.output.filter((c) => c.stream === 'stderr').map((c) => c.text).join('');
    if (text.trim()) this.note(`Hook '${kind}' ran with output:\n${text.replace(/\n$/, '').split('\n').map((l) => ` ${l}`).join('\n')}`);
    if (r.exitCode) this.err(`Hook '${kind}' ran with error output:\n${errText.replace(/\n$/, '').split('\n').map((l) => ` ${l}`).join('\n')}`);
  }

  /** Executable files in renewal-hooks/<kind>/ (run in name order). */
  dirHooks(kind: 'pre' | 'post' | 'deploy'): string[] {
    const v = rootVfs(this.state);
    const dir = `${LE}/renewal-hooks/${kind}`;
    if (!v.exists(dir)) return [];
    return v
      .readdir(dir)
      .sort()
      .map((f) => `${dir}/${f}`)
      .filter((p) => !v.isDir(p) && (v.lookup(p).mode & 0o111) !== 0);
  }

  ensureDirs(): void {
    const v = rootVfs(this.state);
    for (const d of ['pre', 'post', 'deploy']) if (!v.exists(`${LE}/renewal-hooks/${d}`)) v.mkdir(`${LE}/renewal-hooks/${d}`, { parents: true });
  }

  account(server: string, allowReuse: boolean): Account | { error: string } {
    const found = findAccount(this.state, server);
    if (found) return found;
    const reuse = allowReuse ? findAccount(this.state, LE_PROD) : undefined;
    if (!this.o.email && !this.o.unsafeNoEmail && !reuse) return { error: 'You should register before running non-interactively, or provide --agree-tos and --email <email_address> flags.' };
    if (!this.o.agreeTos && !reuse) return { error: 'Must agree to TOS' };
    const acct = registerAccount(this.state, server, this.o.email ?? reuse?.email);
    this.say('Account registered.');
    return acct;
  }

  /** Answer every name's challenge; the problems the CA reports. */
  challenges(plugin: Plugin, names: string[], acct: Account, webrootMap: Record<string, string>, staging: boolean): Problem[] | { error: string } {
    const v = rootVfs(this.state);
    const thumb = hexId(`thumb/${acct.id}`, 43);
    const tokens = names.map((d) => ({ d, token: hexId(`token/${acct.id}/${d}/${this.state.clock}`, 43), key: '' }));
    for (const t of tokens) t.key = `${t.token}.${thumb}`;
    const cleanup: (() => void)[] = [];
    try {
      if (plugin === 'webroot') {
        for (const t of tokens) {
          const root = webrootMap[t.d];
          if (!root) return { error: `Missing command line flag or config entry for this setting:\nInput the webroot for ${t.d}:` };
          if (!v.exists(root) || !v.isDir(root)) return { error: `${root} does not exist or is not a directory` };
          const dir = `${root}/.well-known/acme-challenge`;
          const made = !v.exists(dir);
          v.mkdir(dir, { parents: true });
          v.writeFile(`${dir}/${t.token}`, t.key);
          cleanup.push(() => {
            v.remove(`${dir}/${t.token}`);
            if (made && !v.readdir(dir).length) {
              v.remove(dir, { recursive: true });
              if (!v.readdir(`${root}/.well-known`).length) v.remove(`${root}/.well-known`, { recursive: true });
            }
          });
        }
      } else if (plugin === 'nginx') {
        const p = nginxProblem(this.state);
        if (p) return { error: p };
        this.state.certbotNginxTokens = Object.fromEntries(tokens.map((t) => [t.token, t.key]));
        cleanup.push(() => delete this.state.certbotNginxTokens);
      } else if (this.state.processes.some((p) => p.ports?.includes(80))) {
        return { error: 'Could not bind TCP port 80 because it is already in use by another process on this system (such as a web server). Please stop the program in question and then try again.' };
      }
      const problems: Problem[] = [];
      for (const t of tokens) {
        const p = validate(this.state, t.d, t.token, t.key, plugin === 'standalone' ? 'standalone' : 'server');
        if (p) {
          problems.push(p);
          recordFailure(this.state, t.d, staging);
        }
      }
      return problems;
    } finally {
      for (const c of cleanup.reverse()) c();
    }
  }

  failureBlock(plugin: Plugin, problems: Problem[]): string {
    return (
      `\nCertbot failed to authenticate some domains (authenticator: ${plugin}). The Certificate Authority reported these problems:\n` +
      problems.map((p) => `  Domain: ${p.domain}\n  Type:   ${p.type}\n  Detail: ${p.detail}\n`).join('\n') +
      `\n${HINTS[plugin]}\n`
    );
  }

  /** Install a lineage into nginx and say so. */
  install(certName: string, names: string[]): boolean {
    this.say('\nDeploying certificate');
    const r = deployNginx(this.state, certName, names, this.o.redirect, () => {
      const res = this.ctx.shell.spawn(this.state).run('systemctl reload nginx');
      return res.exitCode ? `nginx restart failed:\n${res.output.map((c) => c.text).join('')}` : null;
    });
    if ('error' in r) {
      this.err(`Could not install certificate\n\nNEXT STEPS:\n- The certificate was saved, but could not be installed (installer: nginx). After fixing the error shown below, try installing it again by running:\n  certbot install --cert-name ${certName}\n\n${r.error}\n${HELP_LINE}`);
      return false;
    }
    for (const d of names) this.say(`Successfully deployed certificate for ${d} to ${r.files[0]}`);
    this.say(`Congratulations! You have successfully enabled HTTPS on ${andList(names.map((d) => `https://${d}`))}`);
    return true;
  }

  deployHooks(conf: { params: Record<string, string> } | undefined, certName: string, names: string[]): void {
    const env = { RENEWED_LINEAGE: `${LE}/live/${certName}`, RENEWED_DOMAINS: names.join(' ') };
    const cmd = this.o.deployHook ?? conf?.params.renew_hook;
    if (cmd) this.runHook('deploy-hook', cmd, env);
    for (const h of this.dirHooks('deploy')) this.runHook('deploy-hook', h, env);
  }

  // ------------------------------------------------------------------ run / certonly

  obtain(): number {
    const o = this.o;
    if (o.sub === 'run' && !o.installer) {
      this.err(`Certbot doesn't know how to automatically configure the web server on this system. However, it can still get a certificate for you. Please run "certbot certonly" to do so. You'll need to manually configure your web server to use the resulting certificate.`);
      return 1;
    }
    if ((o.installer === 'nginx' || o.authenticator === 'nginx') && !isInstalled(this.state, 'python3-certbot-nginx')) {
      this.err(`The requested nginx plugin does not appear to be installed`);
      return 1;
    }
    const plugin: Plugin | undefined = o.authenticator ?? (o.sub === 'run' ? o.installer : undefined);
    if (!plugin) {
      this.err(`Missing command line flags. For non-interactive execution, you will need to specify a plugin on the command line.  Run with '--help plugins' to see a list of options, and see https://eff.org/letsencrypt-plugins for more detail on what the plugins do and how to use them.`);
      return 1;
    }
    if (!o.domains.length) {
      this.err(`Missing command line flag or config entry for this setting:\nPlease enter the domain name(s) you would like on your certificate (comma and/or space separated)\n\n(You can set this with the --domains flag)`);
      this.ctx.note('opsipelago: the shell cannot answer certbot\'s questions; give the names with -d.\n');
      return 1;
    }
    for (const d of o.domains) {
      if (/^\d+(\.\d+){3}$/.test(d)) {
        this.err(`Requested name ${d} is an IP address. The Let's Encrypt certificate authority  will not issue certificates for a bare IP address.`);
        return 1;
      }
      if (d.startsWith('*.') && plugin !== undefined) {
        this.err(`Client with the currently selected authenticator does not support any combination of challenges that will satisfy the CA. You may need to use an authenticator plugin that can do challenges over DNS.`);
        return 1;
      }
    }
    if (plugin === 'webroot') {
      // -w given after the names applies to the names without one, as certbot does.
      const last = o.webrootPaths[o.webrootPaths.length - 1];
      for (const d of o.domains) if (!o.webrootMap[d] && last) o.webrootMap[d] = last;
    }
    const staging = o.dryRun || o.staging;
    const server = o.server ?? (staging ? LE_STAGING : LE_PROD);
    if (server !== LE_PROD && server !== LE_STAGING) {
      this.err(`An unexpected error occurred:\nrequests.exceptions.ConnectionError: HTTPSConnectionPool: Max retries exceeded with url: ${server}`);
      this.ctx.note('opsipelago: only the Let\'s Encrypt production and staging servers are simulated.\n');
      return 1;
    }
    const isStaging = server === LE_STAGING;
    this.ensureDirs();
    const acct = this.account(server, o.dryRun);
    if ('error' in acct) {
      this.err(acct.error);
      return 1;
    }

    // The lineage: by --cert-name, by the same names, or one these names would expand.
    const set = (names: string[]) => [...names].sort().join(',');
    const lineages = listRenewals(this.state)
      .map((c) => readLineage(this.state, c))
      .filter((l): l is Exclude<ReturnType<typeof readLineage>, { error: string }> => !('error' in l));
    let lin = o.certName ? lineages.find((l) => l.name === o.certName) : lineages.find((l) => set(l.cert.sans) === set(o.domains));
    if (!lin && !o.certName) {
      const sub = lineages.find((l) => l.cert.sans.every((n) => o.domains.includes(n)));
      if (sub) {
        if (!o.expand) {
          this.err(`You have an existing certificate that contains a portion of the domains you requested (ref: ${sub.conf.path})\n\nIt contains these names: ${sub.cert.sans.join(', ')}\n\nYou requested these names for the new certificate: ${o.domains.join(', ')}.\n\nDo you want to expand and replace this existing certificate with the new certificate?\n\nMissing command line flag or config entry for this setting:\nYou have an existing certificate that contains a portion of the domains you requested. (You can set this with the --expand flag)`);
          return 1;
        }
        lin = sub;
      }
    }
    if (!lin && !o.certName) {
      const taken = lineages.find((l) => l.name === o.domains[0]);
      if (taken) lin = taken;
    }
    const certName = lin?.name ?? o.certName ?? o.domains[0];
    const sameNames = !!lin && set(lin.cert.sans) === set(o.domains);
    if (lin && !lin.staging && isStaging && !o.dryRun && !o.breakMyCerts) {
      this.err(`You've asked to renew/replace a seemingly valid certificate with a test certificate (domains: ${lin.cert.sans.join(', ')}). We will not do that unless you use the --break-my-certs flag!`);
      return 1;
    }
    const due = lin ? lin.cert.notAfter - this.state.clock <= 30 * DAY : true;
    if (lin && sameNames && !due && !o.force && !o.dryRun && lin.staging === isStaging) {
      this.say('Certificate not yet due for renewal');
      if (o.installer === 'nginx') {
        if (!this.install(certName, lin.cert.sans)) return 1;
        return 0;
      }
      this.say(`\n${DASHES}\nCertificate not yet due for renewal; no action taken.\n${DASHES}`);
      return 0;
    }
    const verb = lin ? (o.dryRun ? 'Simulating renewal of an existing certificate for' : 'Renewing an existing certificate for') : o.dryRun ? 'Simulating a certificate request for' : 'Requesting a certificate for';
    this.note(`${verb} ${andList(o.domains)}`);
    const limited = rateLimited(this.state, o.domains, isStaging);
    if (limited) {
      this.err(`An unexpected error occurred:\n${limited}\n${HELP_LINE}`);
      return 1;
    }
    const names = o.domains.filter((d) => !RESERVED_TLD.has(d.split('.').pop() ?? '') && d.includes('.'));
    if (names.length !== o.domains.length) {
      const bad = o.domains.filter((d) => !names.includes(d));
      this.err(`An unexpected error occurred:\nInvalid identifiers requested :: Cannot issue for ${bad.map((b) => `"${b}"`).join(', ')}: Domain name does not end with a valid public suffix (TLD)\n${HELP_LINE}`);
      return 1;
    }
    if (o.preHook) this.runHook('pre-hook', o.preHook);
    const problems = this.challenges(plugin, o.domains, acct, o.webrootMap, isStaging);
    const finish = (code: number) => {
      if (o.postHook) this.runHook('post-hook', o.postHook);
      return code;
    };
    if ('error' in problems) {
      this.err(`${problems.error}\n${HELP_LINE}`);
      return finish(1);
    }
    if (problems.length) {
      this.err(`${this.failureBlock(plugin, problems)}\nSome challenges have failed.\n${HELP_LINE}`);
      return finish(1);
    }
    if (o.dryRun) {
      this.say('The dry run was successful.');
      return finish(0);
    }
    const params: Record<string, string> = { account: acct.id, authenticator: plugin, ...(o.installer ? { installer: o.installer } : {}), server, key_type: 'ecdsa' };
    if (plugin === 'webroot') params.webroot_path = `${[...new Set(o.domains.map((d) => o.webrootMap[d]))].join(', ')},`;
    if (o.deployHook) params.renew_hook = o.deployHook;
    if (o.preHook) params.pre_hook = o.preHook;
    if (o.postHook) params.post_hook = o.postHook;
    const cert = saveLineage(this.state, certName, server, o.domains, params, plugin === 'webroot' ? Object.fromEntries(o.domains.map((d) => [d, o.webrootMap[d]])) : {});
    recordIssued(this.state, o.domains, isStaging);
    this.say(
      `\nSuccessfully received certificate.\nCertificate is saved at: ${LE}/live/${certName}/fullchain.pem\nKey is saved at:         ${LE}/live/${certName}/privkey.pem\nThis certificate expires on ${isoDay(cert.notAfter)}.\nThese files will be updated when the certificate renews.` +
        (this.hasTimer() ? '\nCertbot has set up a scheduled task to automatically renew this certificate in the background.' : ''),
    );
    if (o.deployHook || this.dirHooks('deploy').length) this.deployHooks(undefined, certName, o.domains);
    if (o.installer === 'nginx' && !this.install(certName, o.domains)) return finish(1);
    return finish(0);
  }

  // ------------------------------------------------------------------ renew

  renew(): number {
    const o = this.o;
    const confs = listRenewals(this.state).filter((c) => !o.certName || c.name === o.certName);
    const sim = o.dryRun ? 'simulated ' : '';
    const notDue: string[] = [];
    const ok: string[] = [];
    const failed: string[] = [];
    let parseFailures = 0;
    let preRan = false;
    const pre = (conf: RenewalConf) => {
      if (preRan) return;
      preRan = true;
      const cmd = o.preHook ?? conf.params.pre_hook;
      if (cmd) this.runHook('pre-hook', cmd);
      for (const h of this.dirHooks('pre')) this.runHook('pre-hook', h);
    };
    let postCmd: string | undefined;
    for (const conf of confs) {
      this.say(`\n${DASHES}\nProcessing ${conf.path}\n${DASHES}`);
      const lin = readLineage(this.state, conf);
      if ('error' in lin) {
        this.err(`Renewal configuration file ${conf.path} is broken.\nThe error was: ${lin.error}\nSkipping.`);
        parseFailures++;
        continue;
      }
      const fullchain = conf.top.fullchain ?? `${LE}/live/${conf.name}/fullchain.pem`;
      const due = lin.cert.notAfter - this.state.clock <= 30 * DAY;
      if (!due && !o.force && !o.dryRun) {
        this.say('Certificate not yet due for renewal');
        notDue.push(`  ${fullchain} expires on ${isoDay(lin.cert.notAfter)} (skipped)`);
        continue;
      }
      const server = o.dryRun ? LE_STAGING : (conf.params.server ?? LE_PROD);
      const isStaging = server === LE_STAGING;
      const acct = o.dryRun ? this.account(LE_STAGING, true) : (findAccount(this.state, server) ?? { error: `Account at ${server} does not exist` });
      if ('error' in acct) {
        this.err(`Failed to renew certificate ${conf.name} with error: ${acct.error}`);
        failed.push(`  ${fullchain} (failure)`);
        continue;
      }
      const names = lin.cert.sans;
      this.note(`${o.dryRun ? 'Simulating renewal of an existing certificate for' : 'Renewing an existing certificate for'} ${andList(names)}`);
      pre(conf);
      postCmd ??= o.postHook ?? conf.params.post_hook;
      const limited = rateLimited(this.state, names, isStaging);
      if (limited) {
        this.err(`Failed to renew certificate ${conf.name} with error: ${limited}`);
        failed.push(`  ${fullchain} (failure)`);
        continue;
      }
      const plugin = (conf.params.authenticator ?? 'webroot') as Plugin;
      const map: Record<string, string> = { ...conf.webrootMap };
      const paths = (conf.params.webroot_path ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      for (const d of names) if (!map[d] && paths.length) map[d] = paths[paths.length - 1];
      const problems = this.challenges(plugin, names, acct, map, isStaging);
      if ('error' in problems) {
        this.err(`Failed to renew certificate ${conf.name} with error: ${problems.error}`);
        failed.push(`  ${fullchain} (failure)`);
        continue;
      }
      if (problems.length) {
        this.err(`${this.failureBlock(plugin, problems)}\nFailed to renew certificate ${conf.name} with error: Some challenges have failed.`);
        failed.push(`  ${fullchain} (failure)`);
        continue;
      }
      if (!o.dryRun) {
        const params = { ...conf.params, ...(o.deployHook ? { renew_hook: o.deployHook } : {}) };
        saveLineage(this.state, conf.name, server, names, params, conf.webrootMap);
        recordIssued(this.state, names, isStaging);
        if (conf.params.installer === 'nginx') this.ctx.shell.spawn(this.state).run('systemctl reload nginx');
        this.deployHooks({ params }, conf.name, names);
      }
      ok.push(`  ${fullchain} (success)`);
    }
    if (postCmd) this.runHook('post-hook', postCmd);
    if (preRan) for (const h of this.dirHooks('post')) this.runHook('post-hook', h);
    let summary = `\n${DASHES}`;
    if (notDue.length) summary += `\nThe following certificates are not due for renewal yet:\n${notDue.join('\n')}`;
    if (ok.length && !failed.length) summary += `\nCongratulations, all ${sim}renewals succeeded: \n${ok.join('\n')}`;
    else if (failed.length && !ok.length) summary += `\nAll ${sim}renewals failed. The following certificates could not be renewed:\n${failed.join('\n')}`;
    else if (failed.length) summary += `\nThe following ${sim}renewals succeeded:\n${ok.join('\n')}\n\nThe following ${sim}renewals failed:\n${failed.join('\n')}`;
    else summary += `\nNo ${sim}renewals were attempted.`;
    summary += `\n${DASHES}`;
    if (failed.length || parseFailures) {
      this.say(summary);
      this.err(`\n${failed.length} renew failure(s), ${parseFailures} parse failure(s)\n${HELP_LINE}`);
      return 1;
    }
    this.say(summary);
    return 0;
  }

  // ------------------------------------------------------------------ certificates / delete / install

  certificates(): number {
    const confs = listRenewals(this.state).filter((c) => !this.o.certName || c.name === this.o.certName);
    if (!confs.length) {
      this.say(`\n${DASHES}\nNo certificates found.\n${DASHES}`);
      return 0;
    }
    let out = `\n${DASHES}\nFound the following certs:`;
    for (const conf of confs) {
      const lin = readLineage(this.state, conf);
      if ('error' in lin) continue;
      const c: Cert = lin.cert;
      const left = c.notAfter - this.state.clock;
      const validity = lin.staging ? 'INVALID: TEST_CERT' : left <= 0 ? 'INVALID: EXPIRED' : left < DAY ? `VALID: ${Math.floor(left / 3_600_000)} hour(s)` : `VALID: ${Math.floor(left / DAY)} days`;
      out +=
        `\n  Certificate Name: ${conf.name}\n    Serial Number: ${c.serial.replace(/^0+/, '').slice(0, 36)}\n    Key Type: ECDSA\n    Domains: ${c.sans.join(' ')}\n` +
        `    Expiry Date: ${pyStamp(c.notAfter)} (${validity})\n    Certificate Path: ${conf.top.fullchain ?? `${LE}/live/${conf.name}/fullchain.pem`}\n    Private Key Path: ${conf.top.privkey ?? `${LE}/live/${conf.name}/privkey.pem`}`;
    }
    this.say(`${out}\n${DASHES}`);
    return 0;
  }

  remove(): number {
    const name = this.o.certName;
    if (!name) {
      this.err('Missing command line flag or config entry for this setting:\nWhich certificate(s) would you like to delete?\n\n(You can set this with the --cert-name flag)');
      return 1;
    }
    if (!listRenewals(this.state).some((c) => c.name === name)) {
      this.err(`No certificate found with name ${name} (expected ${LE}/renewal/${name}.conf).\n${HELP_LINE}`);
      return 1;
    }
    this.say(
      `\n${DASHES}\nThe following certificate(s) are selected for deletion:\n\n  * ${name}\n\nWARNING: Before continuing, ensure that the listed certificates are not being\nused by any installed server software (e.g. Apache, nginx, mail servers).\nDeleting a certificate that is still being used will cause the server software\nto stop working. See https://certbot.org/deleting-certs for information on\ndeleting certificates safely.\n\nAre you sure you want to delete the above certificate(s)?\n${DASHES}`,
    );
    deleteLineage(this.state, name);
    this.say(`Deleted all files relating to certificate ${name}.`);
    return 0;
  }

  installCmd(): number {
    if (this.o.installer !== 'nginx') {
      this.err(`Missing command line flags. For non-interactive execution, you will need to specify a plugin on the command line.  Run with '--help plugins' to see a list of options, and see https://eff.org/letsencrypt-plugins for more detail on what the plugins do and how to use them.`);
      return 1;
    }
    const conf = listRenewals(this.state).find((c) => c.name === this.o.certName);
    if (!this.o.certName || !conf) {
      this.err(`Missing command line flag or config entry for this setting:\nWhich certificate would you like to install?\n\n(You can set this with the --cert-name flag)`);
      return 1;
    }
    const lin = readLineage(this.state, conf);
    if ('error' in lin) {
      this.err(lin.error);
      return 1;
    }
    return this.install(conf.name, this.o.domains.length ? this.o.domains : lin.cert.sans) ? 0 : 1;
  }
}

export const certbot: CommandDef = {
  name: 'certbot',
  summary: "certbot: get and renew Let's Encrypt certificates (certonly --webroot / --nginx / --standalone, renew, certificates, delete)",
  run(ctx) {
    const { state } = ctx;
    if (!isInstalled(state, 'certbot')) {
      ctx.err("Command 'certbot' not found, but can be installed with:\nsudo apt install certbot\n");
      return 127;
    }
    if (ctx.args[0] === '--version' || ctx.args[0] === '-V') {
      ctx.out(`certbot ${CERTBOT_VERSION}\n`);
      return 0;
    }
    if (ctx.args[0] === '-h' || ctx.args[0] === '--help' || ctx.args[0] === 'help') {
      ctx.out(
        `${DASHES}\n\n  certbot [SUBCOMMAND] [options] [-d DOMAIN] [-d DOMAIN] ...\n\nCertbot can obtain and install HTTPS/TLS/SSL certificates.  By default,\nit will attempt to use a webserver both for obtaining and installing the\ncertificate. The most common SUBCOMMANDS and flags are:\n\nobtain, install, and renew certificates:\n    (default) run   Obtain & install a certificate in your current webserver\n    certonly        Obtain or renew a certificate, but do not install it\n    renew           Renew all previously obtained certificates that are near expiry\n    enhance         Add security enhancements to your existing configuration\n   -d DOMAINS       Comma-separated list of domains to obtain a certificate for\n\n  --nginx           Use the Nginx plugin for authentication & installation\n  --standalone      Run a standalone webserver for authentication\n  --webroot         Place files in a server's webroot folder for authentication\n\n  -n                Run non-interactively\n  --test-cert       Obtain a test certificate from a staging server\n  --dry-run         Test "renew" or "certonly" without saving any certificates to disk\n\nmanage certificates:\n    certificates    Display information about certificates you have from Certbot\n    revoke          Revoke a certificate (supply --cert-name or --cert-path)\n    delete          Delete a certificate (supply --cert-name)\n\nmanage your account:\n    register        Create an ACME account\n    unregister      Deactivate an ACME account\n    update_account  Update an ACME account\n    show_account    Display account details\n  --agree-tos       Agree to the ACME server's Subscriber Agreement\n   -m EMAIL         Email address for important account notifications\n\nMore detailed help:\n\n  -h, --help [TOPIC]    print this message, or detailed help on a topic;\n                        the available TOPICS are:\n\n   all, automation, commands, paths, security, testing, or any of the\n   subcommands or plugins (certonly, renew, install, register, nginx,\n   apache, standalone, webroot, etc.)\n  -h all                print a detailed help page including all topics\n  --version             print the version number\n${DASHES}\n`,
      );
      return 0;
    }
    let o: Opts;
    try {
      o = parse(ctx.args);
    } catch (e) {
      if (!(e instanceof Usage)) throw e;
      if (e.message.startsWith('opsipelago:')) {
        ctx.err(e.message + '\n');
        return 1;
      }
      ctx.err(`${USAGE}certbot: error: ${e.message}\n`);
      return 2;
    }
    if (state.user !== 'root') {
      ctx.err(`The following error was encountered:\n[Errno 13] Permission denied: '/var/log/letsencrypt/.certbot.lock'\nEither run as root, or set --config-dir, --work-dir, and --logs-dir to writeable paths.\n`);
      return 1;
    }
    // The distribution's trust store carries ISRG Root X1 (ca-certificates, a dependency).
    const v = rootVfs(state);
    if (!v.exists('/etc/ssl/certs/ISRG_Root_X1.pem')) {
      v.mkdir('/etc/ssl/certs', { parents: true });
      v.writeFile('/etc/ssl/certs/ISRG_Root_X1.pem', isrgRootPem(state.clock));
    }
    const run = new Run(ctx, o);
    run.note('Saving debug log to /var/log/letsencrypt/letsencrypt.log');
    switch (o.sub) {
      case 'run':
      case 'certonly':
        return run.obtain();
      case 'renew':
        return run.renew();
      case 'certificates':
        return run.certificates();
      case 'delete':
        return run.remove();
      case 'install':
        return run.installCmd();
      default:
        ctx.err(`opsipelago: certbot ${o.sub} is not simulated (run, certonly, renew, certificates, install and delete are; renewal settings live in ${LE}/renewal/<name>.conf)\n`);
        return 1;
    }
  },
};

/** For checks: the lineages on a machine with their current certificates. */
export function lineages(state: SimState): { name: string; cert: Cert; conf: RenewalConf; staging: boolean }[] {
  return listRenewals(state)
    .map((c) => readLineage(state, c))
    .filter((l): l is Exclude<ReturnType<typeof readLineage>, { error: string }> => !('error' in l));
}

export { unpem };
