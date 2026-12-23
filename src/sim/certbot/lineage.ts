/**
 * Certbot's files under /etc/letsencrypt: accounts, lineages (archive/<name>/certN.pem..., live/<name>/*.pem
 * as symlinks to the newest version) and renewal/<name>.conf, which `certbot renew` reads back (so editing it
 * changes how the next renewal runs).
 */
import { acmeCa, hexId, intermediatePem, LE_PROD, LE_STAGING, signAcme } from '../security/acmeca';
import { keyPem, unpem, type Cert } from '../security/tls';
import type { SimState } from '../state';
import { Vfs } from '../vfs/vfs';
import { CERTBOT_VERSION, LIVE_README } from './package';

export const LE = '/etc/letsencrypt';
export const DAY = 86_400_000;

/** Where a symlink points (null when `path` is not one). */
export function linkOf(v: Vfs, path: string): string | null {
  try {
    return v.readlink(path);
  } catch {
    return null;
  }
}

export const rootVfs = (state: SimState) => new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);

/** The account directory of a server: accounts/acme-v02.api.letsencrypt.org/directory. */
export const accountDir = (server: string) => `${LE}/accounts/${server.replace(/^https:\/\//, '')}`;

export interface Account {
  id: string;
  email?: string;
}

export function findAccount(state: SimState, server: string): Account | undefined {
  const v = rootVfs(state);
  const dir = accountDir(server);
  if (!v.exists(dir)) return undefined;
  const id = v.readdir(dir).find((d) => v.exists(`${dir}/${d}/regr.json`));
  if (!id) return undefined;
  try {
    const regr = JSON.parse(v.readFile(`${dir}/${id}/regr.json`));
    const email = (regr.body?.contact?.[0] as string | undefined)?.replace(/^mailto:/, '');
    return { id, email };
  } catch {
    return { id };
  }
}

export function registerAccount(state: SimState, server: string, email: string | undefined): Account {
  const v = rootVfs(state);
  const id = hexId(`acct/${server}/${email ?? ''}/${state.clock}`, 32);
  const dir = `${accountDir(server)}/${id}`;
  v.mkdir(dir, { parents: true });
  v.chmod(`${LE}/accounts`, 0o700);
  const uri = acmeCa(server)!.acct + String(100000000 + (Number.parseInt(id.slice(0, 7), 16) % 900000000));
  v.writeFile(`${dir}/meta.json`, JSON.stringify({ creation_dt: new Date(state.clock).toISOString().replace(/\.\d{3}Z$/, 'Z'), creation_host: state.hostname, register_to_eff: null }) + '\n');
  v.writeFile(`${dir}/regr.json`, JSON.stringify({ body: email ? { contact: [`mailto:${email}`] } : {}, uri }) + '\n');
  v.writeFile(`${dir}/private_key.json`, JSON.stringify({ n: hexId(`n/${id}`, 64), e: 'AQAB', kty: 'RSA' }) + '\n');
  v.chmod(`${dir}/private_key.json`, 0o400);
  return { id, email };
}

/** renewal/<name>.conf: top-level keys, [renewalparams] and [[webroot_map]]. */
export interface RenewalConf {
  name: string;
  path: string;
  top: Record<string, string>;
  params: Record<string, string>;
  webrootMap: Record<string, string>;
}

export function parseRenewal(text: string, name: string, path: string): RenewalConf {
  const conf: RenewalConf = { name, path, top: {}, params: {}, webrootMap: {} };
  let section: 'top' | 'params' | 'map' = 'top';
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line === '[renewalparams]') section = 'params';
    else if (line === '[[webroot_map]]') section = 'map';
    else if (line.startsWith('[')) section = 'params';
    else {
      const eq = line.indexOf('=');
      if (eq < 0) throw new Error(`Invalid line: ${line}`);
      const k = line.slice(0, eq).trim();
      const val = line.slice(eq + 1).trim();
      if (section === 'top') conf.top[k] = val;
      else if (section === 'params') conf.params[k] = val;
      else conf.webrootMap[k] = val;
    }
  }
  return conf;
}

export function renewalText(c: Omit<RenewalConf, 'path'>): string {
  const n = c.name;
  const top = { version: CERTBOT_VERSION, archive_dir: `${LE}/archive/${n}`, cert: `${LE}/live/${n}/cert.pem`, privkey: `${LE}/live/${n}/privkey.pem`, chain: `${LE}/live/${n}/chain.pem`, fullchain: `${LE}/live/${n}/fullchain.pem`, ...c.top };
  let out = '# renew_before_expiry = 30 days\n';
  for (const [k, v] of Object.entries(top)) out += `${k} = ${v}\n`;
  out += '\n# Options used in the renewal process\n[renewalparams]\n';
  for (const [k, v] of Object.entries(c.params)) out += `${k} = ${v}\n`;
  if (Object.keys(c.webrootMap).length) {
    out += '[[webroot_map]]\n';
    for (const [k, v] of Object.entries(c.webrootMap)) out += `${k} = ${v}\n`;
  }
  return out;
}

export function listRenewals(state: SimState): RenewalConf[] {
  const v = rootVfs(state);
  const dir = `${LE}/renewal`;
  if (!v.exists(dir)) return [];
  return v
    .readdir(dir)
    .filter((f) => f.endsWith('.conf'))
    .sort()
    .map((f) => parseRenewal(v.readFile(`${dir}/${f}`), f.replace(/\.conf$/, ''), `${dir}/${f}`));
}

export interface Lineage {
  name: string;
  conf: RenewalConf;
  cert: Cert;
  staging: boolean;
  version: number;
}

/** A lineage's current certificate (through live/<name>/cert.pem): null when it can't be read. */
export function readLineage(state: SimState, conf: RenewalConf): Lineage | { error: string } {
  const v = rootVfs(state);
  const certPath = conf.top.cert ?? `${LE}/live/${conf.name}/cert.pem`;
  let text: string;
  try {
    text = v.readFile(certPath);
  } catch {
    return { error: `[Errno 2] No such file or directory: '${certPath}'` };
  }
  const [cert] = unpem<Cert>('cert', text);
  if (!cert) return { error: `Could not load certificate ${certPath}` };
  const target = linkOf(v, certPath) ?? '';
  const version = Number(/cert(\d+)\.pem$/.exec(target)?.[1] ?? '1');
  return { name: conf.name, conf, cert, staging: cert.issuer.CN?.startsWith('(STAGING)') ?? false, version };
}

/** Write a new version of a lineage (archive + live symlinks + renewal conf). */
export function saveLineage(state: SimState, name: string, server: string, domains: string[], params: Record<string, string>, webrootMap: Record<string, string>): Cert {
  const v = rootVfs(state);
  const archive = `${LE}/archive/${name}`;
  const live = `${LE}/live/${name}`;
  for (const d of [`${LE}/archive`, `${LE}/live`, `${LE}/renewal`]) {
    if (!v.exists(d)) {
      v.mkdir(d, { parents: true });
      v.chmod(d, d.endsWith('renewal') ? 0o755 : 0o700);
    }
  }
  if (!v.exists(archive)) v.mkdir(archive, { parents: true });
  if (!v.exists(live)) {
    v.mkdir(live, { parents: true });
    v.writeFile(`${live}/README`, LIVE_README);
  }
  let n = 1;
  while (v.exists(`${archive}/cert${n}.pem`)) n++;
  const keyId = hexId(`le-key/${name}/${n}/${state.clock}`);
  const certPem = signAcme(server, { dnsNames: domains, keyId }, state.clock);
  const chain = intermediatePem(server, state.clock);
  v.writeFile(`${archive}/cert${n}.pem`, certPem);
  v.writeFile(`${archive}/chain${n}.pem`, chain);
  v.writeFile(`${archive}/fullchain${n}.pem`, certPem + chain);
  v.writeFile(`${archive}/privkey${n}.pem`, keyPem(keyId, 256));
  v.chmod(`${archive}/privkey${n}.pem`, 0o600);
  for (const f of ['cert', 'chain', 'fullchain', 'privkey']) {
    const link = `${live}/${f}.pem`;
    if (v.exists(link) || linkOf(v, link)) v.remove(link);
    v.symlink(`../../archive/${name}/${f}${n}.pem`, link);
  }
  v.writeFile(`${LE}/renewal/${name}.conf`, renewalText({ name, top: {}, params, webrootMap }));
  return unpem<Cert>('cert', certPem)[0];
}

export function deleteLineage(state: SimState, name: string): void {
  const v = rootVfs(state);
  for (const p of [`${LE}/live/${name}`, `${LE}/archive/${name}`, `${LE}/renewal/${name}.conf`]) if (v.exists(p) || linkOf(v, p)) v.remove(p, { recursive: true });
}

export const isStagingServer = (server: string) => server === LE_STAGING;
export { LE_PROD, LE_STAGING };

/** 2027-03-22 */
export const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
/** 2027-03-22 09:00:00+00:00 */
export const pyStamp = (ms: number) => new Date(ms).toISOString().replace('T', ' ').replace(/\.\d{3}Z$/, '+00:00');
