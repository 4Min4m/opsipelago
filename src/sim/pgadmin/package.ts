/** The pgadmin4-web .deb: its files and Apache configuration. Strings only (the core's package catalog imports it). */

export const SETUP_WEB = '/usr/pgadmin4/bin/setup-web.sh';
export const APACHE_CONF = '/etc/apache2/conf-available/pgadmin4.conf';
export const APACHE_ENABLED = '/etc/apache2/conf-enabled/pgadmin4.conf';
export const PGADMIN_DB = '/var/lib/pgadmin/pgadmin4.db';
export const PGADMIN_LOG = '/var/log/pgadmin/pgadmin4.log';

export const PGADMIN_FILES: Record<string, string> = {
  '/usr/pgadmin4/web/config.py': "# pgAdmin 4 - core application configuration\nAPP_NAME = 'pgAdmin 4'\nAPP_VERSION = '8.14'\nSERVER_MODE = True\nMAX_LOGIN_ATTEMPTS = 3\n",
};

export const APACHE_CONF_TEXT = `WSGIDaemonProcess pgadmin processes=1 threads=25 python-home=/usr/pgadmin4/venv
WSGIScriptAlias /pgadmin4 /usr/pgadmin4/web/pgAdmin4.wsgi

<Directory /usr/pgadmin4/web/>
    WSGIProcessGroup pgadmin
    WSGIApplicationGroup %{GLOBAL}
    Require all granted
</Directory>
`;
