import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
const { createHandler } = createRequire(import.meta.url)('../../serve-web.js');
const root = path.resolve(import.meta.dirname, '../..');
const listen = async server => { server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port; };
const close = server => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); });
const request = (port, url, options = {}) => new Promise((resolve, reject) => {
  const client = options.tls ? https : http;
  const req = client.request({ hostname: '127.0.0.1', port, path: url, method: options.method || 'GET', headers: options.headers,
    ...(options.tls ? { ca: options.ca } : {}) }, res => {
    let body = ''; res.on('data', chunk => { body += chunk; });
    res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
  });
  req.on('error', reject); req.end(options.body);
});

test('LAN handler forwards API requests to loopback and restricts static files', async t => {
  const api = http.createServer((req, res) => {
    let body = ''; req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      const headers = { 'Content-Type': 'application/json' };
      if (req.url === '/api/cached-media') headers['Cache-Control'] = 'public, max-age=3600';
      res.writeHead(201, headers);
      res.end(JSON.stringify({ path: req.url, method: req.method, auth: req.headers.authorization, forwarded: req.headers['x-forwarded-for'], body }));
    });
  });
  const apiPort = await listen(api), web = http.createServer(createHandler({ apiPort })), port = await listen(web);
  try {
    await t.test('proxy preserves method, query, body and staff authorization', async () => {
      const response = await request(port, '/api/check-in?test=1', { method: 'POST', headers: { Authorization: 'Bearer synthetic-session', 'Content-Type': 'application/json', 'X-Forwarded-For': 'spoofed' }, body: '{"test":true}' });
      assert.equal(response.status, 201); assert.equal(response.headers['cache-control'], 'no-store');
      assert.deepEqual(JSON.parse(response.body), { path: '/api/check-in?test=1', method: 'POST', auth: 'Bearer synthetic-session', forwarded: '127.0.0.1', body: '{"test":true}' });
      const cached = await request(port, '/api/cached-media');
      assert.equal(cached.status, 201); assert.equal(cached.headers['cache-control'], 'public, max-age=3600');
    });
    await t.test('pages work; malformed paths and unknown hosts cannot expose local secrets', async () => {
      assert.equal((await request(port, '/checkin.html')).status, 200);
      assert.equal((await request(port, '/admin/')).status, 200);
      assert.equal((await request(port, '/index.html', { method: 'HEAD' })).body, '');
      assert.equal((await request(port, '/%', {})).status, 400);
      for (const url of ['/..%2fapi/.env', '/..%5capi/.env', '/.local/tls/server.pfx']) assert.ok([400, 403, 404].includes((await request(port, url)).status));
      assert.equal((await request(port, '/api/health', { headers: { Host: 'untrusted.example' } })).status, 403);
      assert.equal((await request(port, '/', { method: 'POST' })).status, 405);
    });
    await close(api);
    await t.test('offline API produces a clear 503 without leaking connection details', async () => {
      const response = await request(port, '/api/health');
      assert.equal(response.status, 503); assert.ok(JSON.parse(response.body).error); assert.ok(!response.body.includes('ECONNREFUSED'));
    });
  } finally { if (api.listening) await close(api); await close(web); }
});

const tlsRoot = path.join(root, '.local', 'tls');
test('HTTPS verifies the prepared certificate with its CA and rejects an untrusted chain', { skip: !fs.existsSync(path.join(tlsRoot, 'server.pfx')) }, async () => {
  const web = https.createServer({ pfx: fs.readFileSync(path.join(tlsRoot, 'server.pfx')), passphrase: fs.readFileSync(path.join(tlsRoot, 'server-passphrase.txt'), 'utf8').trim(), minVersion: 'TLSv1.2' }, createHandler());
  const port = await listen(web);
  try {
    const response = await request(port, '/checkin.html', { tls: true, ca: fs.readFileSync(path.join(tlsRoot, 'mediqueue-root.pem')) });
    assert.equal(response.status, 200); assert.equal(response.headers['permissions-policy'], 'geolocation=(self)');
    await assert.rejects(request(port, '/', { tls: true }));
  } finally { await close(web); }
});
