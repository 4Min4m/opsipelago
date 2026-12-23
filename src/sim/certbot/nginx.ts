/**
 * Certbot's nginx plugin: finds the server block for a name in the files nginx loads, turns it into an HTTPS
 * block (`# managed by Certbot` lines), adds the HTTP → HTTPS redirect block, checks the result with
 * `nginx -t` and reloads nginx. While a challenge runs, nginx answers the token (`nginxChallenges`).
 */
import type { SimState } from '../state';
import { nginxChallenges, testConfig } from '../web/nginx';
import { LE, linkOf, rootVfs } from './lineage';
import { OPTIONS_SSL_NGINX, SSL_DHPARAMS } from './package';

declare module '../state' {
  interface SimState {
    /** Tokens certbot's nginx authenticator has put in place for the current run. */
    certbotNginxTokens?: Record<string, string>;
  }
}

nginxChallenges.push((state, _host, path) => {
  const m = /^\/\.well-known\/acme-challenge\/([\w-]+)$/.exec(path);
  return m ? state.certbotNginxTokens?.[m[1]] : undefined;
});

interface Block {
  file: string;
  /** Offsets of `server` and of the closing brace. */
  start: number;
  end: number;
  text: string;
  names: string[];
  ssl: boolean;
}

/** The files nginx loads, in order (sites-enabled entries resolved to the files they link to). */
function configFiles(state: SimState): { shown: string; real: string }[] {
  const v = rootVfs(state);
  const out: { shown: string; real: string }[] = [];
  const add = (p: string) => {
    if (!v.exists(p) || v.isDir(p)) return;
    let real = p;
    for (let i = 0; i < 8; i++) {
      const l = linkOf(v, real);
      if (!l) break;
      real = l.startsWith('/') ? l : real.replace(/[^/]+$/, '') + l;
    }
    out.push({ shown: p, real });
  };
  add('/etc/nginx/nginx.conf');
  for (const dir of ['/etc/nginx/conf.d', '/etc/nginx/sites-enabled']) {
    if (!v.exists(dir)) continue;
    for (const f of v.readdir(dir).sort()) if (dir.endsWith('sites-enabled') || f.endsWith('.conf')) add(`${dir}/${f}`);
  }
  return out;
}

/** The `server { ... }` blocks of a file, with their names. */
function blocksOf(file: string, text: string): Block[] {
  const out: Block[] = [];
  const clean = text.replace(/#[^\n]*/g, (m) => ' '.repeat(m.length));
  const re = /(^|[\s;{}])server\s*\{/g;
  for (let m = re.exec(clean); m; m = re.exec(clean)) {
    const start = m.index + m[1].length;
    let depth = 0;
    let end = -1;
    for (let i = clean.indexOf('{', start); i < clean.length; i++) {
      if (clean[i] === '{') depth++;
      else if (clean[i] === '}' && --depth === 0) {
        end = i;
        break;
      }
    }
    if (end < 0) break;
    const body = clean.slice(start, end);
    const names = [...body.matchAll(/(?:^|[\s;{}])server_name\s+([^;]+);/g)].flatMap((x) => x[1].trim().split(/\s+/));
    out.push({ file, start, end, text: text.slice(start, end + 1), names, ssl: /(?:^|[\s;{}])listen\s+[^;]*\bssl\b/.test(body) });
    re.lastIndex = end;
  }
  return out;
}

/** The server block certbot would install into for `name` (an HTTPS block first). */
function findBlock(state: SimState, name: string): (Block & { shown: string }) | undefined {
  const v = rootVfs(state);
  const all = configFiles(state).flatMap((f) => blocksOf(f.real, v.readFile(f.real)).map((b) => ({ ...b, shown: f.shown })));
  const named = all.filter((b) => b.names.includes(name));
  return named.find((b) => b.ssl) ?? named[0];
}

export const NO_BLOCK = (name: string) => `Could not automatically find a matching server block for ${name}. Set the \`server_name\` directive to use the Nginx installer.`;

/** Make sure nginx can run the authenticator: a valid configuration and a running server. */
export function nginxProblem(state: SimState): string | null {
  const t = testConfig(state);
  if ('error' in t) return `Error while running nginx -c /etc/nginx/nginx.conf -t.\n\nnginx: ${t.error}\nnginx: configuration file /etc/nginx/nginx.conf test failed\n\nThe nginx plugin is not working; there may be problems with your existing configuration.\nThe error was: MisconfigurationError('Error while running nginx -c /etc/nginx/nginx.conf -t.\\n\\nnginx: ${t.error.replace(/'/g, "\\'")}\\nnginx: configuration file /etc/nginx/nginx.conf test failed\\n')`;
  if (state.systemd?.units['nginx.service']?.active !== 'active') return 'nginx restart failed:\nb\'\'\nb\'nginx: [error] invalid PID number "" in "/run/nginx.pid"\\n\'';
  return null;
}

const MANAGED = '# managed by Certbot';

/**
 * Install the lineage's certificate for `names` into nginx. Returns the files changed (as certbot names them),
 * or an error message. `reload` reloads nginx (systemctl reload nginx).
 */
export function deployNginx(state: SimState, certName: string, names: string[], redirect: boolean, reload: () => string | null): { files: string[] } | { error: string } {
  const v = rootVfs(state);
  const live = `${LE}/live/${certName}`;
  const before = new Map<string, string>();
  const files: string[] = [];
  if (!v.exists(`${LE}/options-ssl-nginx.conf`)) v.writeFile(`${LE}/options-ssl-nginx.conf`, OPTIONS_SSL_NGINX);
  if (!v.exists(`${LE}/ssl-dhparams.pem`)) v.writeFile(`${LE}/ssl-dhparams.pem`, SSL_DHPARAMS);
  const done = new Set<string>();
  for (const name of names) {
    if (done.has(name)) continue;
    const b = findBlock(state, name);
    if (!b) {
      restore(state, before);
      return { error: NO_BLOCK(name) };
    }
    b.names.forEach((n) => done.add(n));
    const text = v.readFile(b.file);
    if (!before.has(b.file)) before.set(b.file, text);
    let body = b.text.slice(0, -1);
    const certLines = `    ssl_certificate ${live}/fullchain.pem; ${MANAGED}\n    ssl_certificate_key ${live}/privkey.pem; ${MANAGED}\n`;
    let after = '';
    if (b.ssl) {
      // An HTTPS block already: point its certificate lines at the lineage.
      const had = /(^|\n)[ \t]*ssl_certificate\s/.test(body);
      body = body.replace(/(^|\n)[ \t]*ssl_certificate(_key)?\s+[^;]*;[^\n]*/g, '');
      body = body.replace(/\s*$/, '\n') + (had ? '' : '\n') + certLines;
    } else {
      const listens = [...body.matchAll(/(^|\n)([ \t]*listen\s+(?:\[::\]:)?80\b[^;]*;[^\n]*)/g)].map((m) => m[2].trim());
      const v6 = listens.some((l) => l.includes('[::]'));
      if (redirect) body = body.replace(/(^|\n)[ \t]*listen\s+(?:\[::\]:)?80\b[^;]*;[^\n]*/g, '');
      body =
        body.replace(/\s*$/, '\n') +
        '\n' +
        (v6 ? `    listen [::]:443 ssl ipv6only=on; ${MANAGED}\n` : '') +
        `    listen 443 ssl; ${MANAGED}\n` +
        certLines +
        `    include ${LE}/options-ssl-nginx.conf; ${MANAGED}\n` +
        `    ssl_dhparam ${LE}/ssl-dhparams.pem; ${MANAGED}\n\n`;
      if (redirect) {
        const own = b.names.filter((n) => n !== '_');
        after =
          '\nserver {\n' +
          own.map((n) => `    if ($host = ${n}) {\n        return 301 https://$host$request_uri;\n    } ${MANAGED}\n\n`).join('') +
          '\n' +
          (listens.length ? listens : ['listen 80;']).map((l) => `    ${l}\n`).join('') +
          `    server_name ${b.names.join(' ')};\n    return 404; ${MANAGED}\n\n\n}`;
      }
    }
    v.writeFile(b.file, text.slice(0, b.start) + body + '}' + after + text.slice(b.end + 1));
    if (!files.includes(b.shown)) files.push(b.shown);
  }
  const t = testConfig(state);
  if ('error' in t) {
    restore(state, before);
    return { error: `nginx restart failed:\nnginx: ${t.error}` };
  }
  const err = reload();
  if (err) return { error: err };
  return { files };
}

function restore(state: SimState, before: Map<string, string>): void {
  const v = rootVfs(state);
  for (const [f, text] of before) v.writeFile(f, text);
}
