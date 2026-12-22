/**
 * /usr/pgadmin4/bin/setup-web.sh: creates pgAdmin's configuration database with the first (Administrator)
 * account, then mounts the application at /pgadmin4 in Apache and restarts it. Unattended, the account comes
 * from PGADMIN_SETUP_EMAIL / PGADMIN_SETUP_PASSWORD and `--yes` answers the Apache questions, as pgAdmin's
 * documentation describes; otherwise the answers are read from stdin.
 */
import type { CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { Systemd } from '../systemd/manager';
import { Vfs } from '../vfs/vfs';
import { APACHE_CONF, APACHE_CONF_TEXT, APACHE_ENABLED, PGADMIN_DB, PGADMIN_LOG, SETUP_WEB } from './package';
import { PGADMIN_VERSION, type PgAdminState } from './types';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/** pgAdmin's configuration database with its first user (what `setup.py setup-db` does). */
export function createConfigDb(state: SimState, email: string, password: string): PgAdminState {
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  for (const d of ['/var/lib/pgadmin/sessions', '/var/lib/pgadmin/storage', '/var/log/pgadmin']) vfs.mkdir(d, { parents: true });
  vfs.writeFile(PGADMIN_DB, 'SQLite format 3\0');
  if (!vfs.exists(PGADMIN_LOG)) vfs.writeFile(PGADMIN_LOG, '');
  state.pgadmin = { version: PGADMIN_VERSION, users: [{ email, password, role: 'Administrator' }], servers: [], conns: [], sessions: {}, prefs: {}, nextId: 1 };
  return state.pgadmin;
}

/** Mount /pgadmin4 in Apache (a2enconf pgadmin4) and restart it. */
export function configureApache(state: SimState): boolean {
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  for (const d of ['/etc/apache2/conf-available', '/etc/apache2/conf-enabled']) vfs.mkdir(d, { parents: true });
  vfs.writeFile(APACHE_CONF, APACHE_CONF_TEXT);
  if (!vfs.exists(APACHE_ENABLED)) vfs.symlink('../conf-available/pgadmin4.conf', APACHE_ENABLED);
  if (!state.systemd) return false;
  const sd = new Systemd(state);
  return !!sd.restart('apache2.service');
}

/** Apache serves pgAdmin when the configuration is enabled and the database exists. */
export function pgadminMounted(state: SimState): boolean {
  if (!state.pgadmin) return false;
  const vfs = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  return vfs.exists(APACHE_ENABLED);
}

export const setupWeb: CommandDef = {
  name: 'setup-web.sh',
  summary: 'configure pgAdmin 4 in web mode under Apache',
  path: SETUP_WEB,
  run(ctx) {
    if (ctx.state.user !== 'root') {
      ctx.out('This script must be run as root\n');
      return 1;
    }
    const yes = ctx.args.includes('--yes');
    const unknown = ctx.args.find((a) => a !== '--yes' && a !== '--help');
    if (ctx.args.includes('--help') || unknown) {
      ctx.out(`Usage: ${SETUP_WEB} [--yes]\n`);
      return unknown ? 1 : 0;
    }
    const answers = ctx.stdin.split('\n');
    const ask = () => answers.shift()?.trim();
    ctx.out('Setting up pgAdmin 4 in web mode on a Debian based platform...\n');
    if (!ctx.state.pgadmin) {
      ctx.out('Creating configuration database...\nNOTE: Configuring authentication for SERVER mode.\n\n');
      let email: string | undefined = ctx.env.PGADMIN_SETUP_EMAIL;
      let password: string | undefined = ctx.env.PGADMIN_SETUP_PASSWORD;
      if (email === undefined || password === undefined) {
        ctx.out('Enter the email address and password to use for the initial pgAdmin user account:\n\nEmail address: ');
        email = ask();
        if (email === undefined || email === '') {
          ctx.out('\n');
          ctx.note('opsipelago: setup-web.sh cannot prompt in this terminal. Give the account as pgAdmin documents for unattended setups: sudo PGADMIN_SETUP_EMAIL=you@example.com PGADMIN_SETUP_PASSWORD=... /usr/pgadmin4/bin/setup-web.sh --yes\n');
          return 1;
        }
        ctx.out(`${email}\nPassword: \n`);
        password = ask() ?? '';
        ctx.out('Retype password:\n');
        const again = ask() ?? '';
        if (password !== again) {
          ctx.out('Passwords do not match. Please try again.\n');
          return 1;
        }
      }
      if (!EMAIL.test(email)) {
        ctx.out('Invalid email address. Please try again.\n');
        return 1;
      }
      if (password.length < 6) {
        ctx.out('Password must be at least 6 characters. Please try again.\n');
        return 1;
      }
      createConfigDb(ctx.state, email, password);
      ctx.out('pgAdmin 4 - Application Initialisation\n======================================\n\n');
    }
    ctx.out('Creating storage and log directories...\n');
    if (!ctx.state.systemd?.binaries['/usr/sbin/apache2']) {
      ctx.out('Apache is not installed. Please install the apache2 package and run this script again.\n');
      return 1;
    }
    if (!yes) {
      ctx.out('We can now configure the Apache Web server for you. This involves enabling the wsgi module and configuring the pgAdmin 4 application to mount at /pgadmin4. Do you wish to continue (y/n)? ');
      const a = ask();
      ctx.out(`${a ?? ''}\n`);
      if (!/^y/i.test(a ?? '')) return 0;
    } else ctx.out('Configuring Apache...\n');
    if (!yes) {
      ctx.out('The Apache web server is running and must be restarted for the pgAdmin 4 installation to complete. Continue (y/n)? ');
      const a = ask();
      ctx.out(`${a ?? ''}\n`);
      if (!/^y/i.test(a ?? '')) return 0;
    }
    if (!configureApache(ctx.state)) {
      ctx.out('Error restarting apache2. Please check the systemd logs\n');
      return 1;
    }
    ctx.out('Apache successfully restarted. You can now start using pgAdmin 4 in web mode at http://127.0.0.1/pgadmin4\n');
    return 0;
  },
};
