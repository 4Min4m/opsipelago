/** The packages `apt install` knows (Ubuntu 24.04 names and versions) and what installing them does. */
import type { BinarySpec } from '../systemd/types';
import { GRAFANA_FILES, GRAFANA_POSTINST, GRAFANA_UNIT } from '../grafana/package';
import { PGADMIN_FILES, SETUP_WEB } from '../pgadmin/package';
import { CERTBOT_CRON, CERTBOT_SERVICE, CERTBOT_TIMER } from '../certbot/package';
import { REDIS_CONF, REDIS_UNIT } from '../redis/package';
import { FALCO_LOCAL, FALCO_RULES, FALCO_VERSION, FALCO_YAML } from '../falco/defaults';

export interface PackageSpec {
  version: string;
  size: number;
  /** Packages pulled in with it. */
  deps?: string[];
  files?: Record<string, string>;
  binaries?: Record<string, BinarySpec>;
  /** systemd units: name → unit file (installed to /lib/systemd/system). */
  units?: Record<string, string>;
  /** Started and enabled on install, like Debian's postinst does. */
  start?: string[];
  /** System accounts the package creates (adduser --system in postinst). */
  users?: import('../users/db').NewUser[];
  /** Lines the package's postinst prints after "Setting up". */
  postinst?: string[];
  summary: string;
}

const NFS_EXPORTS = `# /etc/exports: the directories this server shares over NFS, and with whom (see exports(5)).
# Example:
# /srv/homes  hostname1(rw,sync,no_subtree_check)  10.0.0.0/24(ro,sync,no_subtree_check)
#
`;

const NGINX_DEFAULT = `<!DOCTYPE html>
<html>
<head>
<title>Welcome to nginx!</title>
</head>
<body>
<h1>Welcome to nginx!</h1>
<p>If you see this page, the nginx web server is successfully installed and
working. Further configuration is required.</p>
</body>
</html>
`;

const unit = (desc: string, exec: string, extra = '') => `[Unit]
Description=${desc}
After=network.target

[Service]
${extra}ExecStart=${exec}
Restart=on-failure

[Install]
WantedBy=multi-user.target
`;

export const PACKAGES: Record<string, PackageSpec> = {
  certbot: {
    version: '2.9.0-1',
    size: 62,
    deps: ['python3-certbot'],
    summary: "automatically configure HTTPS using Let's Encrypt",
    files: { '/etc/cron.d/certbot': CERTBOT_CRON, '/etc/letsencrypt/.keep': '' },
    units: { 'certbot.service': CERTBOT_SERVICE, 'certbot.timer': CERTBOT_TIMER },
    start: ['certbot.timer'],
  },
  'python3-certbot': { version: '2.9.0-1', size: 1_484, summary: "main library for certbot" },
  'python3-certbot-nginx': { version: '2.9.0-1', size: 262, deps: ['certbot'], summary: 'Nginx plugin for Certbot' },
  nginx: {
    version: '1.24.0-2ubuntu7.1',
    size: 552,
    deps: ['nginx-common'],
    summary: 'small, powerful, scalable web/proxy server',
    files: {
      '/etc/nginx/nginx.conf': 'user www-data;\nworker_processes auto;\npid /run/nginx.pid;\n\nevents {\n\tworker_connections 768;\n}\n\nhttp {\n\tsendfile on;\n\tinclude /etc/nginx/mime.types;\n\taccess_log /var/log/nginx/access.log;\n\terror_log /var/log/nginx/error.log;\n\tinclude /etc/nginx/conf.d/*.conf;\n\tinclude /etc/nginx/sites-enabled/*;\n}\n',
      '/etc/nginx/conf.d/': '',
      '/etc/nginx/sites-available/default': 'server {\n\tlisten 80 default_server;\n\tlisten [::]:80 default_server;\n\troot /var/www/html;\n\tindex index.html index.htm index.nginx-debian.html;\n\tserver_name _;\n\tlocation / {\n\t\ttry_files $uri $uri/ =404;\n\t}\n}\n',
      '/etc/nginx/sites-enabled/default': '@link:/etc/nginx/sites-available/default',
      '/var/www/html/index.nginx-debian.html': NGINX_DEFAULT,
      '/var/log/nginx/access.log': '',
    },
    binaries: { '/usr/sbin/nginx': { name: 'nginx', listen: 80, app: 'nginx', staticRoot: '/var/www/html', server: 'nginx/1.24.0 (Ubuntu)', startLog: [] } },
    units: { 'nginx.service': unit('A high performance web server and a reverse proxy server', "/usr/sbin/nginx -g 'daemon on; master_process on;'", "Type=forking\nPIDFile=/run/nginx.pid\nExecStartPre=/usr/sbin/nginx -t -q -g 'daemon on; master_process on;'\nExecReload=/usr/sbin/nginx -g 'daemon on; master_process on;' -s reload\n") },
    start: ['nginx.service'],
  },
  bind9: {
    version: '1:9.18.28-0ubuntu0.24.04.1',
    size: 1240,
    summary: 'Internet Domain Name Server',
    deps: ['bind9-utils'],
    files: {
      '/etc/bind/named.conf': '// This is the primary configuration file for the BIND DNS server named.\ninclude "/etc/bind/named.conf.options";\ninclude "/etc/bind/named.conf.local";\n',
      '/etc/bind/named.conf.options': 'options {\n\tdirectory "/var/cache/bind";\n\trecursion no;\n\tallow-query { any; };\n\tlisten-on { any; };\n};\n',
      '/etc/bind/named.conf.local': '//\n// Do any local configuration here\n//\n\n// Consider adding the 1918 zones here, if they are not used in your\n// organization\n',
    },
    binaries: { '/usr/sbin/named': { name: 'named', listen: 53, app: 'named', startLog: ['starting BIND 9.18.28-0ubuntu0.24.04.1-Ubuntu (Extended Support Version)', 'running'] } },
    units: { 'named.service': unit('BIND Domain Name Server', '/usr/sbin/named -f -u bind', 'Type=simple\nExecReload=/usr/sbin/rndc reload\n') },
    start: ['named.service'],
  },
  'bind9-utils': { version: '1:9.18.28-0ubuntu0.24.04.1', size: 610, summary: 'Utilities for BIND 9', files: {} },
  'nginx-common': { version: '1.24.0-2ubuntu7.1', size: 31, summary: 'small, powerful, scalable web/proxy server - common files', files: { '/etc/nginx/mime.types': 'types {\n    text/html html htm;\n    text/css css;\n}\n' } },
  apache2: {
    version: '2.4.58-1ubuntu8.5',
    size: 90,
    summary: 'Apache HTTP Server',
    files: { '/var/www/html/index.html': '<!DOCTYPE html>\n<html><head><title>Apache2 Ubuntu Default Page: It works</title></head><body><h1>It works!</h1></body></html>\n', '/etc/apache2/apache2.conf': 'ServerRoot "/etc/apache2"\nListen 80\n' },
    binaries: { '/usr/sbin/apache2': { name: 'apache2', listen: 80, app: 'apache2', staticRoot: '/var/www/html', server: 'Apache/2.4.58 (Ubuntu)' } },
    units: { 'apache2.service': unit('The Apache HTTP Server', '/usr/sbin/apache2 -DFOREGROUND') },
    start: ['apache2.service'],
  },
  'redis-server': {
    version: '5:7.0.15-1ubuntu0.24.04.6',
    size: 1170,
    deps: ['redis-tools'],
    summary: 'Persistent key-value database with network interface',
    files: { '/etc/redis/redis.conf': REDIS_CONF },
    // `listen` is the port without the platform pack; with it, redis.conf decides (sim/redis/lifecycle.ts).
    binaries: { '/usr/bin/redis-server': { name: 'redis-server', app: 'redis', listen: 6379, startLog: [] } },
    units: { 'redis-server.service': REDIS_UNIT },
    start: ['redis-server.service'],
    users: [{ name: 'redis', system: true, home: '/var/lib/redis', shell: '/usr/sbin/nologin' }],
  },
  'redis-tools': { version: '5:7.0.15-1ubuntu0.24.04.6', size: 3_200, summary: 'Persistent key-value database with network interface (client)' },
  postgresql: {
    version: '16+257build1.1',
    size: 4,
    summary: 'object-relational SQL database (supported version)',
    binaries: { '/usr/lib/postgresql/16/bin/postgres': { name: 'postgres', app: 'postgres', listen: 5432, startLog: ['database system is ready to accept connections'] }, '/usr/lib/postgresql/16/bin/pg_ctl': { name: 'pg_ctl' } },
    units: { 'postgresql.service': unit('PostgreSQL RDBMS', '/usr/lib/postgresql/16/bin/postgres -D /var/lib/postgresql/16/main -c config_file=/etc/postgresql/16/main/postgresql.conf', 'User=postgres\nExecReload=/bin/kill -HUP $MAINPID\n') },
    start: ['postgresql.service'],
    users: [{ name: 'postgres', system: true, home: '/var/lib/postgresql', shell: '/bin/bash', comment: 'PostgreSQL administrator,,,', createHome: true }],
  },
  'prometheus-node-exporter': {
    version: '1.7.0-1ubuntu0.2',
    size: 9853,
    summary: 'Prometheus exporter for machine metrics',
    binaries: { '/usr/bin/prometheus-node-exporter': { name: 'prometheus-node', listen: 9100, http: { '/metrics': { body: '# HELP node_load1 1m load average.\nnode_load1 0.21\n' } } } },
    units: { 'prometheus-node-exporter.service': unit('Prometheus exporter for machine metrics', '/usr/bin/prometheus-node-exporter') },
    start: ['prometheus-node-exporter.service'],
  },
  falco: {
    version: FALCO_VERSION,
    size: 41820,
    summary: 'Falco - Cloud Native Runtime Security',
    files: { '/etc/falco/falco.yaml': FALCO_YAML, '/etc/falco/falco_rules.yaml': FALCO_RULES, '/etc/falco/falco_rules.local.yaml': FALCO_LOCAL, '/etc/falco/rules.d/.keep': '' },
    binaries: { '/usr/bin/falco': { name: 'falco', app: 'falco', startLog: [] } },
    units: { 'falco.service': unit('Falco: Container Native Runtime Security with modern ebpf', '/usr/bin/falco -o engine.kind=modern_ebpf', 'Type=simple\nUser=root\n') },
    start: ['falco.service'],
  },
  grafana: {
    version: '11.3.0',
    size: 412300,
    summary: 'Grafana (from the Grafana APT repository): dashboards and Explore for Prometheus, Loki and more',
    files: GRAFANA_FILES,
    binaries: {
      '/usr/sbin/grafana-server': { name: 'grafana', listen: 3000, app: 'grafana', memKb: 180_000, startLog: [] },
      '/usr/sbin/grafana': { name: 'grafana' },
      '/usr/sbin/grafana-cli': { name: 'grafana-cli' },
    },
    units: { 'grafana-server.service': GRAFANA_UNIT },
    users: [{ name: 'grafana', system: true, home: '/usr/share/grafana', shell: '/bin/false', comment: '' }],
    postinst: GRAFANA_POSTINST,
  },
  'pgadmin4-web': {
    version: '8.14',
    size: 182_400,
    deps: ['apache2'],
    summary: 'pgAdmin 4 in web (server) mode, from the pgAdmin APT repository: a web UI for PostgreSQL',
    files: PGADMIN_FILES,
    binaries: { [SETUP_WEB]: { name: 'setup-web.sh' } },
    postinst: ['You can now configure pgAdmin 4 in web mode by running /usr/pgadmin4/bin/setup-web.sh'],
  },
  'postgresql-16-pgvector': {
    version: '0.6.0-1',
    size: 423,
    deps: ['postgresql'],
    summary: 'Open-source vector similarity search for Postgres',
    files: { '/usr/share/postgresql/16/extension/vector.control': "comment = 'vector data type and ivfflat and hnsw access methods'\ndefault_version = '0.6.0'\nmodule_pathname = '$libdir/vector'\nrelocatable = true\n" },
  },
  'postgresql-client': { version: '16+257build1.1', size: 70, summary: 'front-end programs for PostgreSQL (supported version)' },
  htop: { version: '3.3.0-4build1', size: 171, summary: 'interactive processes viewer' },
  tree: { version: '2.1.1-2ubuntu3', size: 47, summary: 'displays an indented directory tree, in color' },
  git: { version: '1:2.43.0-1ubuntu7.1', size: 3680, summary: 'fast, scalable, distributed revision control system' },
  curl: { version: '8.5.0-2ubuntu10.4', size: 227, summary: 'command line tool for transferring data with URL syntax' },
  unzip: { version: '6.0-28ubuntu4', size: 174, summary: 'De-archiver for .zip files' },
  jq: { version: '1.7.1-3build1', size: 65, summary: 'lightweight and flexible command-line JSON processor' },
  ufw: { version: '0.36.2-6', size: 169, summary: 'program for managing a Netfilter firewall' },
  'python3-pip': { version: '24.0+dfsg-1ubuntu1', size: 1324, summary: 'Python package installer' },
  mdadm: { version: '4.3-1ubuntu2.1', size: 465, summary: 'tool for managing Linux MD devices (software RAID)' },
  cryptsetup: { version: '2:2.7.0-1ubuntu4.1', size: 213, summary: 'disk encryption support - startup scripts' },
  rpcbind: {
    version: '1.2.6-7ubuntu2',
    size: 46,
    summary: 'converts RPC program numbers into universal addresses',
    binaries: { '/usr/sbin/rpcbind': { name: 'rpcbind', listen: 111 } },
    units: { 'rpcbind.service': unit('RPC bind portmap service', '/usr/sbin/rpcbind -f -w') },
    start: ['rpcbind.service'],
  },
  'nfs-common': {
    version: '1:2.6.4-3ubuntu5.1',
    size: 248,
    deps: ['rpcbind'],
    summary: 'NFS support files common to client and server',
    users: [{ name: 'nobody', uid: 65534, group: 'nogroup', system: true, home: '/nonexistent', shell: '/usr/sbin/nologin', comment: 'nobody' }],
  },
  'nfs-kernel-server': {
    version: '1:2.6.4-3ubuntu5.1',
    size: 169,
    deps: ['rpcbind', 'nfs-common'],
    summary: 'support for NFS kernel server',
    files: { '/etc/exports': NFS_EXPORTS },
    binaries: { '/usr/sbin/rpc.nfsd': { name: 'rpc.nfsd', listen: 2049 } },
    units: { 'nfs-server.service': unit('NFS server and services', '/usr/sbin/rpc.nfsd', 'ExecStartPre=-/usr/sbin/exportfs -r\nExecReload=-/usr/sbin/exportfs -r\n') },
    start: ['nfs-server.service'],
    postinst: ['', 'Creating config file /etc/exports with new version', '', 'Creating config file /etc/default/nfs-kernel-server with new version'],
  },
  fail2ban: {
    version: '1.0.2-3ubuntu0.1',
    size: 409,
    summary: 'ban hosts that cause multiple authentication errors',
    files: { '/etc/fail2ban/jail.conf': '[sshd]\nenabled = true\n' },
    binaries: { '/usr/bin/fail2ban-server': { name: 'fail2ban-server' } },
    units: { 'fail2ban.service': unit('Fail2Ban Service', '/usr/bin/fail2ban-server -xf start') },
    start: ['fail2ban.service'],
  },
};

/** Installed on a fresh Ubuntu server image. */
export const BASE_PACKAGES: Record<string, string> = {
  bash: '5.2.21-2ubuntu4',
  coreutils: '9.4-3ubuntu6',
  curl: '8.5.0-2ubuntu10.4',
  'openssh-server': '1:9.6p1-3ubuntu13.5',
  openssl: '3.0.13-0ubuntu3.4',
  ufw: '0.36.2-6',
  python3: '3.12.3-0ubuntu2',
  sudo: '1.9.15p5-3ubuntu5',
  systemd: '255.4-1ubuntu8.4',
};
