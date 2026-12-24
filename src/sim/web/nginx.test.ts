import { describe, expect, it } from 'vitest';
import { buildInitialState } from '../../game/initialState';
import { makeShell } from '../testing';
import { Vfs } from '../vfs/vfs';

const site = (name: string) => ({ '/var/www/html/index.html': `hello from ${name}\n` });

/** A workstation with a load balancer (lb1) and two web servers that already run nginx. */
function world() {
  const state = buildInitialState({
    machines: [
      { hostname: 'lb1', ip: '10.0.2.10', packages: ['nginx'] },
      { hostname: 'web1', ip: '10.0.2.11', packages: ['nginx'], files: site('web1') },
      { hostname: 'web2', ip: '10.0.2.12', packages: ['nginx'], files: site('web2') },
    ],
  });
  const t = makeShell(state);
  // Accept the host keys once, so later commands print only their own output.
  t.setup('ssh -o StrictHostKeyChecking=accept-new ubuntu@lb1 true 2>/dev/null; ssh ubuntu@web1 true 2>/dev/null; ssh ubuntu@web2 true 2>/dev/null; true');
  return t;
}

const LB = `upstream web {
    server web1:80;
    server web2:80;
}

server {
    listen 80 default_server;
    server_name shop.internal;

    location / {
        proxy_pass http://web;
    }

    location = /health {
        return 200 "ok\\n";
    }
}
`;

/** Install a site on lb1 (replacing the default site). */
function deploy(t: ReturnType<typeof makeShell>, conf: string) {
  const m = t.state.machines!.lb1;
  const vfs = new Vfs(m.fs, { name: 'root', groups: ['root'] }, () => m.clock);
  vfs.writeFile('/etc/nginx/sites-enabled/lb', conf);
  if (vfs.exists('/etc/nginx/sites-enabled/default')) vfs.remove('/etc/nginx/sites-enabled/default');
}

describe('nginx', () => {
  it('serves its default page and tests its configuration', () => {
    const t = world();
    expect(t.run('curl -s web1').out).toBe('hello from web1\n');
    expect(t.run('ssh ubuntu@web1 sudo nginx -t')).toMatchObject({ code: 0, err: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n' });
    expect(t.run('ssh ubuntu@web1 nginx -t').err).toContain('test failed');
    expect(t.run('nginx -t')).toMatchObject({ code: 127 });
  });

  it('balances round-robin across an upstream and answers fixed locations itself', () => {
    const t = world();
    deploy(t, LB);
    expect(t.run('ssh ubuntu@lb1 sudo nginx -t').code).toBe(0);
    t.setup('ssh ubuntu@lb1 sudo systemctl reload nginx');
    const bodies = [1, 2, 3, 4].map(() => t.run('curl -s lb1').out);
    expect(bodies).toEqual(['hello from web1\n', 'hello from web2\n', 'hello from web1\n', 'hello from web2\n']);
    expect(t.run('curl -s lb1/health').out).toBe('ok\n');
    expect(t.run('curl -sI lb1').out).toContain('Server: nginx/1.24.0 (Ubuntu)');
  });

  it('fails over when a backend is down and answers 502 when all are', () => {
    const t = world();
    deploy(t, LB);
    t.setup('ssh ubuntu@lb1 sudo systemctl reload nginx', 'ssh ubuntu@web2 sudo systemctl stop nginx');
    expect([1, 2, 3].map(() => t.run('curl -s lb1').out)).toEqual(['hello from web1\n', 'hello from web1\n', 'hello from web1\n']);
    t.setup('ssh ubuntu@web1 sudo systemctl stop nginx');
    const r = t.run('curl -s -o /dev/null -w "%{http_code}" lb1');
    expect(r.out).toBe('502');
    expect(t.run('curl -s lb1').out).toContain('<title>502 Bad Gateway</title>');
  });

  it('honours weights and backup servers', () => {
    const t = world();
    deploy(t, LB.replace('server web1:80;', 'server web1:80 weight=3;').replace('server web2:80;', 'server web2:80 backup;'));
    t.setup('ssh ubuntu@lb1 sudo systemctl reload nginx');
    expect([1, 2, 3].map(() => t.run('curl -s lb1').out).every((b) => b === 'hello from web1\n')).toBe(true);
    t.setup('ssh ubuntu@web1 sudo systemctl stop nginx');
    expect(t.run('curl -s lb1').out).toBe('hello from web2\n');
  });

  it('refuses a broken file on reload (the old one keeps serving) and on start', () => {
    const t = world();
    deploy(t, LB);
    t.setup('ssh ubuntu@lb1 sudo systemctl reload nginx');
    deploy(t, LB.replace('proxy_pass http://web;', 'proxy_pas http://web;'));
    expect(t.run('ssh ubuntu@lb1 sudo nginx -t')).toMatchObject({ code: 1, err: 'nginx: [emerg] unknown directive "proxy_pas" in /etc/nginx/sites-enabled/lb:11\nnginx: configuration file /etc/nginx/nginx.conf test failed\n' });
    t.run('ssh ubuntu@lb1 sudo systemctl reload nginx');
    expect(t.run('curl -s lb1').out).toMatch(/^hello from web\d\n$/);
    expect(t.run('ssh ubuntu@lb1 sudo journalctl -u nginx --no-pager | grep emerg').out).toContain('unknown directive "proxy_pas"');
    t.run('ssh ubuntu@lb1 sudo systemctl restart nginx');
    expect(t.run('ssh ubuntu@lb1 systemctl is-active nginx').out).toBe('failed\n');
    expect(t.run('curl -s lb1').code).toBe(7);
  });

  it('reports the errors nginx reports', () => {
    const t = world();
    const err = (conf: string) => {
      deploy(t, conf);
      return t.run('ssh ubuntu@lb1 sudo nginx -t').err.split('\n')[0];
    };
    expect(err('server {\n  listen 80\n}\n')).toBe('nginx: [emerg] directive "listen" is not terminated by ";" in /etc/nginx/sites-enabled/lb:2');
    expect(err('server {\n  listen 80;\n')).toBe('nginx: [emerg] unexpected end of file, expecting "}" in /etc/nginx/sites-enabled/lb:3');
    expect(err('upstream web {\n  server web9:80;\n}\nserver { location / { proxy_pass http://web; } }\n')).toBe('nginx: [emerg] host not found in upstream "web9:80" in /etc/nginx/sites-enabled/lb:2');
    expect(err('location / { }\n')).toBe('nginx: [emerg] "location" directive is not allowed here in /etc/nginx/sites-enabled/lb:1');
    expect(err('server { listen 99999; }\n')).toBe('nginx: [emerg] invalid port in "99999" of the "listen" directive in /etc/nginx/sites-enabled/lb:1');
  });

  it('routes by Host header and redirects', () => {
    const t = world();
    deploy(t, `server {\n  listen 80;\n  server_name old.internal;\n  return 301 http://shop.internal$request_uri;\n}\nserver {\n  listen 80 default_server;\n  server_name shop.internal;\n  location / { proxy_pass http://web1:80; }\n}\n`);
    t.setup('ssh ubuntu@lb1 sudo systemctl reload nginx');
    expect(t.run('curl -s lb1/x').out).toBe(t.run('curl -s web1/x').out);
    expect(t.run('curl -s -H "Host: shop.internal" lb1').out).toBe('hello from web1\n');
    const r = t.run('curl -sI -H "Host: old.internal" lb1/cart');
    expect(r.out).toContain('HTTP/1.1 301');
    expect(r.out).toContain('Location: http://shop.internal/cart');
  });
});

describe('nginx TLS (listen ... ssl)', () => {
  function tlsBox() {
    const state = buildInitialState({
      pki: {
        caCert: '/etc/ssl/acme-ca/ca.pem',
        caKey: '/etc/ssl/acme-ca/ca.key',
        certs: {
          '/etc/ssl/shop/shop.crt': { cn: 'shop.local', sans: ['shop.local'], daysLeft: 80, key: '/etc/ssl/shop/shop.key' },
          '/etc/ssl/shop/api.crt': { cn: 'api.shop.local', sans: ['api.shop.local'], daysLeft: 80, key: '/etc/ssl/shop/api.key' },
        },
      },
      files: { '/var/www/shop/index.html': 'Acme shop\n', '/var/www/api/index.html': 'Acme API\n' },
      setup: ['sudo apt-get update -qq', 'sudo apt-get install -y -qq nginx > /dev/null', "echo '127.0.0.1 shop.local api.shop.local' | sudo tee -a /etc/hosts > /dev/null"],
    });
    const t = makeShell(state);
    const conf = (text: string) => new Vfs(t.state.fs, { name: 'root', groups: ['root'] }).writeFile('/etc/nginx/sites-enabled/shop', text);
    return { t, conf };
  }
  const server = (name: string, root: string, cert: string, key = cert) => `server {\n    listen 443 ssl;\n    server_name ${name};\n    ssl_certificate /etc/ssl/shop/${cert}.crt;\n    ssl_certificate_key /etc/ssl/shop/${key}.key;\n    root /var/www/${root};\n}\n`;

  it('serves HTTPS with the configured certificate, chosen by SNI', () => {
    const { t, conf } = tlsBox();
    conf(server('shop.local', 'shop', 'shop') + server('api.shop.local', 'api', 'api'));
    t.setup('sudo nginx -t', 'sudo systemctl reload nginx');
    expect(t.run('curl -s https://shop.local').out).toBe('Acme shop\n');
    expect(t.run('curl -s https://api.shop.local').out).toBe('Acme API\n');
    expect(t.run('curl -s http://shop.local:443').out).toContain('<center>The plain HTTP request was sent to HTTPS port</center>');
    expect(t.run('curl -sS https://localhost').err).toMatch(/no alternative certificate subject name matches target host name 'localhost'/);
    expect(t.run('curl -sk https://localhost').out).toBe('Acme shop\n');
  });

  it('nginx -t reports missing certificates, keys and mismatches; reload keeps the old config', () => {
    const { t, conf } = tlsBox();
    conf('server {\n    listen 443 ssl;\n    server_name shop.local;\n    root /var/www/shop;\n}\n');
    expect(t.run('sudo nginx -t').err).toBe('nginx: [emerg] no "ssl_certificate" is defined for the "listen ... ssl" directive in /etc/nginx/sites-enabled/shop:2\nnginx: configuration file /etc/nginx/nginx.conf test failed\n');
    conf(server('shop.local', 'shop', 'nope', 'shop'));
    expect(t.run('sudo nginx -t').err).toMatch(/^nginx: \[emerg\] cannot load certificate "\/etc\/ssl\/shop\/nope\.crt": BIO_new_file\(\) failed/);
    conf(server('shop.local', 'shop', 'shop', 'api'));
    expect(t.run('sudo nginx -t').err).toMatch(/^nginx: \[emerg\] SSL_CTX_use_PrivateKey\("\/etc\/ssl\/shop\/api\.key"\) failed \(SSL: error:05800074:x509 certificate routines::key values mismatch\)/);
    expect(t.run('curl -s https://shop.local').code).not.toBe(0);
    // nginx is Type=forking: systemctl waits for the start job and reports the failure.
    const r = t.run('sudo systemctl restart nginx');
    expect(r.code).toBe(1);
    expect(r.err).toBe('Job for nginx.service failed because the control process exited with error code.\nSee "systemctl status nginx.service" and "journalctl -xeu nginx.service" for details.\n');
    expect(t.run('systemctl is-active nginx').out).toBe('failed\n');
    const status = t.run('systemctl status nginx').out;
    expect(status).toMatch(/Active: failed \(Result: exit-code\)/);
    expect(status).toMatch(/Process: \d+ ExecStartPre=\/usr\/sbin\/nginx -t -q -g daemon on; master_process on; \(code=exited, status=1\/FAILURE\)/);
    expect(status).not.toMatch(/Main PID/);
    const journal = t.run('journalctl -u nginx --no-pager').out;
    expect(journal).toMatch(/Starting nginx\.service - A high performance web server/);
    expect(journal).toMatch(/nginx\.service: Control process exited, code=exited, status=1\/FAILURE/);
    expect(journal).toMatch(/Failed to start nginx\.service/);
  });

  it('redirects to HTTPS and sends HSTS', () => {
    const { t, conf } = tlsBox();
    conf("server {\n    listen 80;\n    server_name shop.local;\n    return 301 https://$host$request_uri;\n}\n" + server('shop.local', 'shop', 'shop').replace('    root', '    add_header Strict-Transport-Security "max-age=31536000" always;\n    root'));
    t.setup('sudo systemctl reload nginx');
    const head = t.run('curl -sI http://shop.local/cart').out;
    expect(head).toMatch(/^HTTP\/1\.1 301 Moved Permanently/);
    expect(head).toMatch(/Location: https:\/\/shop\.local\/cart/);
    expect(t.run('curl -sL http://shop.local').out).toBe('Acme shop\n');
    expect(t.run('curl -sI https://shop.local').out).toMatch(/Strict-Transport-Security: max-age=31536000/);
  });
});

describe('nginx in front of containers on the same machine', () => {
  const conf = (servers: string) => `upstream app {\n${servers}}\nserver {\n  listen 8080;\n  location / {\n    proxy_pass http://app;\n  }\n}\n`;
  const start = (servers: string) => {
    const t = makeShell(buildInitialState({ files: { '/etc/nginx/sites-enabled/app': { content: conf(servers), owner: 'root' } }, setup: ['docker run -d --name one -p 5001:80 nginx > /dev/null', 'sudo apt-get install -y -qq nginx > /dev/null 2>&1', 'sudo systemctl restart nginx'] }));
    return t;
  };
  const code = "curl -s -o /dev/null -w '%{http_code}' localhost:8080";

  it('proxies to a published port, and answers 502 when nothing listens there', () => {
    const t = start('  server 127.0.0.1:5001;\n');
    expect(t.run(code).out).toBe('200');
    t.setup('docker stop one > /dev/null');
    expect(t.run(code).out).toBe('502');
  });

  it('skips a dead container and keeps the weights of the live ones', () => {
    const t = start('  server 127.0.0.1:5001 weight=9;\n  server 127.0.0.1:5002 weight=1;\n');
    expect(t.run(code).out).toBe('200');
    t.setup('docker run -d --name two -p 5002:80 nginx > /dev/null; sudo systemctl reload nginx');
    t.setup(`for i in $(seq 20); do ${code}; done > /dev/null`);
    expect(t.run('docker logs two 2>/dev/null | grep -c "GET / "').out).toBe('2\n');
  });
});
