const http = require('node:http');
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = __dirname;
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.ico': 'image/x-icon' };
const hopHeaders = new Set(['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

function createHandler({ root = path.join(projectRoot, 'dist'), apiPort = 3000, allowedHosts = ['localhost', '127.0.0.1'] } = {}) {
  root = path.resolve(root);
  const hostSet = new Set(allowedHosts.map(host => host.toLowerCase()));
  return (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(self)');
    const fail = (status, message) => { if (!res.headersSent) res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end(message); };
    let requested;
    try {
      if (!req.headers.host || !hostSet.has(new URL('http://' + req.headers.host).hostname.toLowerCase())) return fail(403, 'Unknown host');
      if (!req.url.startsWith('/') || req.url.startsWith('//')) return fail(400, 'Invalid request');
      requested = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      if (requested.includes('\0') || requested.includes('\\')) return fail(400, 'Invalid path');
    } catch { return fail(400, 'Invalid request'); }
    if (requested.startsWith('/api/')) {
      const headers = Object.fromEntries(Object.entries(req.headers).filter(([name]) => !hopHeaders.has(name) && !name.startsWith('x-forwarded-')));
      headers.host = `127.0.0.1:${apiPort}`;
      headers['x-forwarded-for'] = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      const upstream = http.request({ hostname: '127.0.0.1', port: apiPort, method: req.method, path: req.url, headers, timeout: 25000 }, response => {
        for (const [name, value] of Object.entries(response.headers)) if (!hopHeaders.has(name) && value !== undefined) res.setHeader(name, value);
        if (!response.headers['cache-control']) res.setHeader('Cache-Control', 'no-store');
        res.writeHead(response.statusCode); response.pipe(res);
        response.on('error', () => res.destroy());
      });
      upstream.on('timeout', () => upstream.destroy());
      upstream.on('error', () => {
        if (res.headersSent) return res.destroy();
        res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
        res.end(JSON.stringify({ error: 'ระบบยังไม่พร้อม กรุณาลองอีกครั้งหรือติดต่อเจ้าหน้าที่' }));
      });
      req.on('aborted', () => upstream.destroy());
      res.on('close', () => { if (!res.writableFinished) upstream.destroy(); });
      req.pipe(upstream); return;
    }
    if (!['GET', 'HEAD'].includes(req.method)) { res.setHeader('Allow', 'GET, HEAD'); return fail(405, 'Method not allowed'); }
    const relative = requested === '/' ? 'index.html' : requested.endsWith('/') ? requested.replace(/^\/+/, '') + 'index.html' : requested.replace(/^\/+/, '');
    const file = path.resolve(root, relative);
    if (!file.startsWith(root + path.sep)) return fail(403, 'Forbidden');
    fs.readFile(file, (error, data) => {
      if (error) return fail(404, 'Not found');
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache', 'Content-Length': data.length });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  };
}

function start() {
  const port = Number(process.argv[2] || 8081);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid web port');
  const configPath = path.join(projectRoot, '.local', 'network.json');
  const config = fs.existsSync(configPath) ? JSON.parse(fs.readFileSync(configPath, 'utf8').replace(/^\uFEFF/, '')) : {};
  const allowedHosts = ['localhost', '127.0.0.1'];
  const servers = [];
  if (config.enabled) {
    if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(config.address) || !Number.isInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('Invalid LAN HTTPS configuration');
    allowedHosts.push(config.address);
    const tlsRoot = path.join(projectRoot, '.local', 'tls');
    const server = https.createServer({ pfx: fs.readFileSync(path.join(tlsRoot, 'server.pfx')),
      passphrase: fs.readFileSync(path.join(tlsRoot, 'server-passphrase.txt'), 'utf8').trim(), minVersion: 'TLSv1.2' }, createHandler({ allowedHosts }));
    servers.push(server);
    server.listen(config.port, config.address, () => console.log(`MediQueue LAN: https://${config.address}:${config.port}`));
  }
  const localServer = http.createServer(createHandler({ allowedHosts: ['localhost', '127.0.0.1'] }));
  servers.push(localServer);
  localServer.listen(port, '127.0.0.1', () => console.log(`MediQueue web: http://localhost:${port}`));
  for (const server of servers) server.on('error', error => {
    console.error('Web listener failed:', error.code || error.name);
    for (const running of servers) running.close();
    process.exitCode = 1;
  });
}

module.exports = { createHandler };
if (require.main === module) start();
