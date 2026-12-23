import { describe, expect, it } from 'vitest';
import { detectLanguage, missingPackage, nodeApp, pythonApp } from './source';

const pkg = (o: object = {}) => JSON.stringify({ name: 'shop', version: '1.2.0', scripts: { start: 'node server.js' }, dependencies: { express: '^4.21.0' }, ...o });

describe('Node.js sources', () => {
  const files = {
    'package.json': pkg(),
    'public/index.html': '<b>${x}</b>',
    'server.js': `const express = require('express');
const os = require('os');
const pkg = require('./package.json');
const app = express();
const port = process.env.PORT || 8080;
const GREETING = process.env.GREETING || 'Hello';
if (!process.env.DB_HOST) {
  console.error('DB_HOST is not set');
  process.exit(1);
}
app.use('/static', express.static('public'));
app.get('/', (req, res) => {
  res.send(\`\${GREETING} from \${os.hostname()} v\${pkg.version}\\n\`);
});
app.get('/healthz', (req, res) => res.send('ok\\n'));
app.get('/api/items', (req, res) => {
  const items = [{ id: 1, name: 'mug' }];
  res.json({ items, total: 1 });
});
app.get('/down', (req, res) => { res.status(503).send('down\\n'); });
app.get('/broken', (req, res) => { throw new Error('boom'); });
app.get('/strange', (req, res) => { res.send(compute(req.query.n)); });
app.listen(port, () => {
  console.log(\`shop \${pkg.version} listening on \${port}\`);
});
`,
  };
  it('reads routes, constants, environment defaults and the port', () => {
    const a = nodeApp(files);
    expect(a.http!['/'].body).toBe('${GREETING} from {pod} v1.2.0\n');
    expect(a.defaults).toEqual({ PORT: '8080', GREETING: 'Hello' });
    expect(a.http!['/api/items'].body).toBe('{"items":[{"id":1,"name":"mug"}],"total":1}');
    expect(a.http!['/down']).toEqual({ status: 503, body: 'down\n' });
    expect(a.http!['/broken'].status).toBe(500);
    expect(a.http!['/broken'].body).toContain('Error: boom');
    expect(a.http!['/strange'].body).toContain('not simulated');
    expect(a.listen).toEqual([8080]);
    expect(a.portEnv).toBe('PORT');
    expect(a.requireEnv).toEqual(['DB_HOST']);
    expect(a.requireEnvMessage).toContain('DB_HOST is not set');
    expect(a.logs).toEqual(['', '> shop@1.2.0 start', '> node server.js', '', 'shop 1.2.0 listening on ${PORT}']);
  });

  it('reads a bare http server', () => {
    const a = nodeApp({
      'package.json': pkg(),
      'server.js': "const http = require('http');\nconst server = http.createServer((req, res) => {\n  if (req.url === '/healthz') { res.end('ok'); return; }\n  res.writeHead(200, { 'Content-Type': 'text/plain' });\n  res.end('Hi ' + (process.env.NAME || 'you') + '\\n');\n});\nserver.listen(8080, () => console.log('up'));\n",
    });
    expect(a.http).toEqual({ '/healthz': { body: 'ok' }, '/': { status: 200, body: 'Hi ${NAME}\n' } });
    expect(a.logs![4]).toBe('up');
  });

  it('crashes as Node.js does', () => {
    expect(nodeApp({ 'package.json': pkg({ scripts: {} }) }).logs![0]).toBe('npm error Missing script: "start"');
    expect(nodeApp({ 'package.json': pkg() }).logs!.join('\n')).toContain("Error: Cannot find module '/opt/app-root/src/server.js'");
    expect(nodeApp({ 'package.json': pkg({ dependencies: {} }), 'server.js': "const e = require('express');\n" }).logs!.join('\n')).toContain("Cannot find module 'express'");
    expect(nodeApp({ 'package.json': pkg(), 'server.js': "app.listen(8080, () => {\n  console.log('x');\n" }).logs!.join('\n')).toContain('SyntaxError');
    expect(nodeApp({ 'package.json': pkg(), 'server.js': "const http = require('http');\nhttp.createServer((req, res) => res.end('x')).listen(80);\n" }).needsRoot!.join('\n')).toContain('EACCES');
  });
});

describe('Python sources', () => {
  const app = "import os\nfrom flask import Flask, jsonify\napp = Flask(__name__)\nVERSION = '2'\n\n@app.route('/')\ndef index():\n    name = os.environ.get('NAME', 'world')\n    return f\"Hello {name} v{VERSION}\\n\"\n\n@app.route('/j')\ndef j():\n    return jsonify(status='ok', v=VERSION)\n\nif __name__ == '__main__':\n    app.run(host='0.0.0.0', port=8080)\n";
  it('reads Flask routes', () => {
    const a = pythonApp({ 'requirements.txt': 'flask==3.0.3\n', 'app.py': app });
    expect(a.http).toEqual({ '/': { body: 'Hello ${NAME} v2\n' }, '/j': { body: '{"status":"ok","v":"2"}\n' } });
    expect(a.defaults).toEqual({ NAME: 'world' });
    expect(a.listen).toEqual([8080]);
  });
  it('misses a module that requirements.txt does not name', () => {
    expect(pythonApp({ 'requirements.txt': '', 'app.py': app }).logs!.pop()).toBe("ModuleNotFoundError: No module named 'flask'");
  });
});

it('detects languages and misspelled packages', () => {
  expect(detectLanguage({ 'package.json': '' })).toBe('nodejs');
  expect(detectLanguage({ 'requirements.txt': '' })).toBe('python');
  expect(detectLanguage({ 'index.html': '' })).toBeUndefined();
  expect(missingPackage(['express', 'expres'], 'npm')).toBe('expres');
  expect(missingPackage(['flask-cors', 'my-own-lib'], 'pypi')).toBeUndefined();
});
