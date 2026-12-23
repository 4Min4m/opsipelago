import { describe, expect, it } from 'vitest';
import { buildInitialState } from '../../game/initialState';
import '../index';
import { makeShell } from '../testing';

const DOMAIN = 'shop.kettlewood.dev';
const SITE = `server {
    listen 80;
    listen [::]:80;
    server_name ${DOMAIN};
    root /var/www/shop;
}
`;

/** A workstation with nginx serving the shop over HTTP, reachable from the internet at 203.0.113.20. */
function shop(extra: string[] = []) {
  const state = buildInitialState({
    publicIp: '203.0.113.20',
    dns: [{ name: DOMAIN, type: 'A', value: '203.0.113.20', ttl: 300 }],
    files: { '/var/www/shop/index.html': 'Kettlewood shop\n' },
    setup: [
      'sudo apt-get update -qq',
      'sudo apt-get install -y -qq nginx certbot python3-certbot-nginx > /dev/null',
      `echo '127.0.0.1 ${DOMAIN}' | sudo tee -a /etc/hosts > /dev/null`,
      `sudo tee /etc/nginx/sites-available/shop > /dev/null <<'EOF'\n${SITE}EOF`,
      'sudo ln -s /etc/nginx/sites-available/shop /etc/nginx/sites-enabled/shop',
      'sudo systemctl reload nginx',
      ...extra,
    ],
  });
  return makeShell(state);
}

describe('certbot', () => {
  it('certonly --webroot: account, lineage files, renewal conf, timer', () => {
    const t = shop();
    let r = t.run(`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN}`);
    expect(r.code).toBe(1);
    expect(r.err).toContain('You should register before running non-interactively');
    r = t.run(`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN} --email ops@kettlewood.dev --agree-tos -n`);
    expect(r.err).toBe('Saving debug log to /var/log/letsencrypt/letsencrypt.log\nRequesting a certificate for shop.kettlewood.dev\n');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Account registered.');
    expect(r.out).toContain(`Certificate is saved at: /etc/letsencrypt/live/${DOMAIN}/fullchain.pem`);
    expect(r.out).toContain('Certbot has set up a scheduled task');
    expect(t.run(`sudo readlink /etc/letsencrypt/live/${DOMAIN}/fullchain.pem`).out).toBe(`../../archive/${DOMAIN}/fullchain1.pem\n`);
    expect(t.run(`sudo cat /etc/letsencrypt/renewal/${DOMAIN}.conf`).out).toContain(`[[webroot_map]]\n${DOMAIN} = /var/www/shop\n`);
    expect(t.run(`sudo openssl x509 -in /etc/letsencrypt/live/${DOMAIN}/cert.pem -noout -issuer`).out).toContain("Let's Encrypt");
    expect(t.run('ls /var/www/shop/.well-known 2>&1').code).not.toBe(0);
    r = t.run('sudo certbot certificates');
    expect(r.out).toContain(`Certificate Name: ${DOMAIN}`);
    expect(r.out).toContain('(VALID: 89 days)');
    expect(t.run('systemctl is-active certbot.timer').out).toBe('active\n');
  });

  it('webroot problems the CA reports: wrong root, no DNS record, firewall', () => {
    const t = shop();
    let r = t.run(`sudo certbot certonly --webroot -w /var/www/html -d ${DOMAIN} -m a@b.dev --agree-tos`);
    expect(r.code).toBe(1);
    expect(r.err).toContain('Type:   unauthorized');
    expect(r.err).toMatch(/203\.0\.113\.20: Invalid response from http:\/\/shop\.kettlewood\.dev\/\.well-known\/acme-challenge\/\S+: 404/);
    expect(r.err).toContain('Hint: The Certificate Authority failed to download the temporary challenge files');
    r = t.run(`sudo certbot certonly --webroot -w /var/www/shop -d www.${DOMAIN} -m a@b.dev --agree-tos`);
    expect(r.err).toContain(`DNS problem: NXDOMAIN looking up A for www.${DOMAIN}`);
    t.run('sudo ufw allow 22/tcp >/dev/null; sudo ufw --force enable >/dev/null');
    r = t.run(`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN}`);
    expect(r.err).toContain('Timeout during connect (likely firewall problem)');
    t.run('sudo ufw allow 80/tcp >/dev/null');
    expect(t.run(`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN}`).code).toBe(0);
    r = t.run('sudo certbot certonly --webroot -w /var/www/shop -d shop.local');
    expect(r.err).toContain('Domain name does not end with a valid public suffix');
  });

  it('--nginx: installs HTTPS and the redirect; curl trusts it', () => {
    const t = shop();
    const r = t.run(`sudo certbot --nginx -d ${DOMAIN} -m a@b.dev --agree-tos`);
    expect(r.err).toBe('Saving debug log to /var/log/letsencrypt/letsencrypt.log\nRequesting a certificate for shop.kettlewood.dev\n');
    expect(r.out).toContain(`Successfully deployed certificate for ${DOMAIN} to /etc/nginx/sites-enabled/shop`);
    expect(r.out).toContain(`Congratulations! You have successfully enabled HTTPS on https://${DOMAIN}`);
    const conf = t.run('cat /etc/nginx/sites-available/shop').out;
    expect(conf).toContain('listen 443 ssl; # managed by Certbot');
    expect(conf).toContain('return 301 https://$host$request_uri;');
    expect(t.run(`curl -s https://${DOMAIN}`).out).toBe('Kettlewood shop\n');
    expect(t.run(`curl -sI http://${DOMAIN}`).out).toContain(`Location: https://${DOMAIN}/`);
    expect(t.run('sudo nginx -t').code).toBe(0);
    // A second run: not due, deployed again.
    expect(t.run(`sudo certbot --nginx -d ${DOMAIN}`).out).toContain('Certificate not yet due for renewal');
  });

  it('--nginx without a matching server block saves the certificate but cannot install it', () => {
    const t = shop([`sudo sed -i 's/server_name .*/server_name kettlewood.dev;/' /etc/nginx/sites-available/shop`, 'sudo systemctl reload nginx']);
    const r = t.run(`sudo certbot --nginx -d ${DOMAIN} -m a@b.dev --agree-tos`);
    expect(r.code).toBe(1);
    expect(r.err).toContain(`Could not automatically find a matching server block for ${DOMAIN}.`);
    expect(r.err).toContain(`certbot install --cert-name ${DOMAIN}`);
  });

  it('renew: not due, dry run, the 30-day window, and nginx keeps the old certificate without a deploy hook', () => {
    const t = shop([`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN} -m a@b.dev --agree-tos -q`]);
    t.run(`sudo sed -i 's|root /var/www/shop;|root /var/www/shop;\\n    listen 443 ssl;\\n    ssl_certificate /etc/letsencrypt/live/${DOMAIN}/fullchain.pem;\\n    ssl_certificate_key /etc/letsencrypt/live/${DOMAIN}/privkey.pem;|' /etc/nginx/sites-available/shop`);
    expect(t.run('sudo systemctl reload nginx').code).toBe(0);
    let r = t.run('sudo certbot renew');
    expect(r.out).toContain('The following certificates are not due for renewal yet:');
    expect(r.out).toContain('No renewals were attempted.');
    r = t.run('sudo certbot renew --dry-run');
    expect(r.out).toContain('Account registered.');
    expect(r.out).toContain('Congratulations, all simulated renewals succeeded: ');
    expect(t.run('sudo ls /etc/letsencrypt/archive/' + DOMAIN).out).not.toContain('cert2.pem');
    const served1 = t.run(`echo | openssl s_client -connect ${DOMAIN}:443 -servername ${DOMAIN} 2>/dev/null | openssl x509 -noout -enddate`).out;
    t.run('sleep 70d');
    expect(t.run('sudo ls /etc/letsencrypt/archive/' + DOMAIN).out).toContain('cert2.pem');
    // The timer renewed the files, but nobody reloaded nginx: it still serves the first certificate.
    const served2 = t.run(`echo | openssl s_client -connect ${DOMAIN}:443 -servername ${DOMAIN} 2>/dev/null | openssl x509 -noout -enddate`).out;
    expect(served2).toBe(served1);
    t.run('sleep 25d');
    expect(t.run(`curl -sS https://${DOMAIN}`).err).toContain('certificate has expired');
  });

  it('deploy hooks reload nginx after a renewal; rate limits; standalone needs port 80', () => {
    const t = shop([`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN} -m a@b.dev --agree-tos -q`]);
    t.run(`printf '#!/bin/sh\\nsystemctl reload nginx\\n' | sudo tee /etc/letsencrypt/renewal-hooks/deploy/reload-nginx > /dev/null`);
    t.run('sudo chmod +x /etc/letsencrypt/renewal-hooks/deploy/reload-nginx');
    let r = t.run(`sudo certbot certonly --standalone -d ${DOMAIN} --cert-name other`);
    expect(r.err).toContain('Could not bind TCP port 80');
    r = t.run('sudo certbot renew --force-renewal');
    expect(r.err).toContain('Running deploy-hook command: /etc/letsencrypt/renewal-hooks/deploy/reload-nginx');
    for (let i = 0; i < 3; i++) t.run('sudo certbot renew --force-renewal -q');
    r = t.run('sudo certbot renew --force-renewal');
    expect(r.err).toContain('too many certificates (5) already issued for this exact set of identifiers in the last 168h0m0s');
    expect(r.code).toBe(1);
  });

  it('timer runs renewal in the background; failures land in the journal', () => {
    const t = shop([`sudo certbot certonly --webroot -w /var/www/shop -d ${DOMAIN} -m a@b.dev --agree-tos -q`, 'sudo mv /var/www/shop /var/www/kettlewood']);
    t.run('sleep 62d');
    const j = t.run('journalctl -u certbot --no-pager').out;
    expect(j).toContain('Failed to renew certificate');
  });
});
