// Local-only same-origin proxy. No key or private configuration is served to JS.
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = import.meta.dirname;
const assets = new Map([['/', 'index.html'], ...['index.html','style.css','app.js','api-config.js','api-client.js','data/thai-address.json','assets/ctr-moph.png'].map(name => ['/' + name, name])]);
const types = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.png': 'image/png' };
const routes = new Set(['/patients','/patients/lookup','/patients/duplicate-check','/patients/phone','/appointments/lookup','/appointments','/availability','/check-ins','/visit-requests']);

export async function createGateway(config, { allowInsecureLoopback = false } = {}) {
  const upstream = new URL(config.baseUrl);
  const loopback = ['localhost','127.0.0.1'].includes(upstream.hostname);
  if (upstream.username || upstream.password || upstream.search || upstream.hash || (upstream.protocol !== 'https:' && !(allowInsecureLoopback && loopback && upstream.protocol === 'http:'))) throw new Error('API requires HTTPS (or explicit loopback development mode)');
  if (!/^\/api\/kiosk\/v1\/?$/.test(upstream.pathname)) throw new Error('Expected /api/kiosk/v1 base URL');
  const credentials = JSON.parse(await fs.readFile(config.credentialsFile, 'utf8'));
  if (!/^[a-z0-9][a-z0-9_-]{0,39}$/.test(credentials.kioskId || '') || !/^mqk_[A-Za-z0-9_-]{43}$/.test(credentials.apiKey || '')) throw new Error('Invalid device credentials');
  const ca = config.caFile ? await fs.readFile(config.caFile) : undefined;
  if (config.location && (!Number.isFinite(config.location.latitude) || Math.abs(config.location.latitude) > 90 || !Number.isFinite(config.location.longitude) || Math.abs(config.location.longitude) > 180 || !Number.isFinite(config.location.accuracy) || config.location.accuracy < 0)) throw new Error('Invalid installed kiosk location');
  const kioskMode = config.kioskMode === 'department' ? 'department' : 'registration';
  const departmentCode = typeof config.departmentCode === 'string' && /^[A-Z0-9_-]{2,10}$/i.test(config.departmentCode.trim()) ? config.departmentCode.trim().toUpperCase() : '';
  if (config.kioskMode !== undefined && !['registration', 'department'].includes(config.kioskMode)) throw new Error('Invalid kioskMode');
  if (kioskMode === 'department' && !departmentCode) throw new Error('Department kiosk requires departmentCode');
  const transport = upstream.protocol === 'https:' ? https : http;
  const send = (res, status, data) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(data)); };
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store'); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' http://127.0.0.1:8787; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    const port = server.address()?.port;
    const hosts = new Set([`127.0.0.1:${port}`, `localhost:${port}`]);
    if (!hosts.has(req.headers.host)) return send(res, 403, { error: 'Invalid host' });
    let url;
    try { url = new URL(req.url, `http://${req.headers.host}`); } catch { return send(res, 400, { error: 'Invalid request' }); }
    if (url.pathname.startsWith('/api/v1/')) {
      const route = url.pathname.slice('/api/v1'.length);
      const expectedMethod = route === '/config' ? 'GET' : 'POST';
      if ((route !== '/config' && !routes.has(route)) || req.method !== expectedMethod || url.search) return send(res, 404, { error: 'API route unavailable' });
      const origin = req.headers.origin;
      if ((req.method === 'POST' && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(origin)) || (req.headers['sec-fetch-site'] && !['same-origin','none'].includes(req.headers['sec-fetch-site']))) return send(res, 403, { error: 'Same-origin requests only' });
      if (req.method === 'POST' && !/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return send(res, 415, { error: 'JSON required' });
      let body = '', bytes = 0;
      try {
        const chunks = [];
        for await (const chunk of req) { bytes += chunk.length; if (bytes > 20000) { send(res, 413, { error: 'Request too large' }); return; } chunks.push(chunk); }
        body = Buffer.concat(chunks).toString('utf8');
        if (req.method === 'POST') {
          const parsed = JSON.parse(body);
          if (!parsed || Array.isArray(parsed) || typeof parsed !== 'object') throw new Error();
          if (route === '/check-ins' && config.location) { parsed.latitude = config.location.latitude; parsed.longitude = config.location.longitude; parsed.accuracy = config.location.accuracy; }
          body = JSON.stringify(parsed);
        }
      } catch { return send(res, 400, { error: 'Invalid JSON' }); }
      const target = new URL(upstream.origin + upstream.pathname.replace(/\/$/, '') + '/registration' + route);
      const outbound = transport.request(target, { method: req.method, ca, rejectUnauthorized: true, headers: {
        Accept: 'application/json', 'Content-Type': 'application/json', 'X-Kiosk-Id': credentials.kioskId,
        Authorization: `Bearer ${credentials.apiKey}`, ...(body ? { 'Content-Length': Buffer.byteLength(body) } : {})
      } }, incoming => {
        const chunks = []; let size = 0;
        incoming.on('data', chunk => { size += chunk.length; if (size > 256000) { incoming.destroy(); return; } chunks.push(chunk); });
        incoming.on('end', () => {
          if (res.writableEnded) return;
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            // Never forward headers/cookies or non-JSON errors from upstream.
            if (route === '/config' && incoming.statusCode === 200) data.hasFixedLocation = Boolean(config.location);
            if (route === '/config' && incoming.statusCode === 200) data.environment = config.demoMode === true ? 'demo' : 'live';
            if (route === '/config' && incoming.statusCode === 200) { data.kioskMode = kioskMode; data.departmentCode = departmentCode; }
            send(res, incoming.statusCode || 502, data);
          } catch { send(res, 502, { error: 'API response unavailable' }); }
        });
        incoming.on('error', () => { if (!res.writableEnded) send(res, 502, { error: 'API response unavailable' }); });
      });
      outbound.setTimeout(10000, () => outbound.destroy());
      outbound.on('error', () => { if (!res.writableEnded) send(res, 502, { error: 'เชื่อมต่อ MediQueue ไม่สำเร็จ กรุณาติดต่อเจ้าหน้าที่' }); });
      res.on('close', () => { if (!res.writableEnded) outbound.destroy(); });
      outbound.end(body || undefined);
      return;
    }
    if (!['GET','HEAD'].includes(req.method) || !assets.has(url.pathname)) return send(res, 404, { error: 'Not found' });
    try {
      const name = assets.get(url.pathname);
      let data = await fs.readFile(path.join(root, name));
      if (name === 'api-config.js') {
        data = Buffer.from('window.HOSPITAL_API_CONFIG = Object.freeze(' + JSON.stringify({ baseUrl: '/api/v1', timeoutMs: 10000, allowMock: config.demoMode === true, kioskMode, departmentCode }) + ');');
      }
      if (name === 'index.html' && config.demoMode === true) {
        data = Buffer.from(data.toString('utf8').replace('<body>', '<body><aside id="demoEnvironmentBanner" role="status" style="background:#fff1b8;color:#6b3700;padding:12px 20px;text-align:center;font:700 18px Tahoma,sans-serif;border-bottom:3px solid #d48806">ระบบทดสอบเท่านั้น — ข้อมูลผู้ป่วยและพิกัดเป็นข้อมูลสมมติ ไม่ใช่ระบบให้บริการจริง</aside>'));
      }
      res.writeHead(200, { 'Content-Type': types[path.extname(name)], 'Content-Length': data.length });
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch { send(res, 404, { error: 'Not found' }); }
  });
  server.requestTimeout = 15000; server.headersTimeout = 10000;
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const filename = process.env.KIOSK_CONFIG_FILE || path.resolve(root, '../.local/kiosk-gateway.json');
    const config = JSON.parse(await fs.readFile(filename, 'utf8'));
    const server = await createGateway(config, { allowInsecureLoopback: process.env.KIOSK_ALLOW_LOOPBACK_HTTP === '1' });
    server.on('error', error => { console.error('Kiosk gateway failed:', error.code || error.name); process.exitCode = 1; });
    server.listen(config.port || 5500, '127.0.0.1', () => console.log(`Kiosk ready: http://127.0.0.1:${server.address().port}`));
  } catch (error) { console.error('Kiosk setup unavailable:', error.code || error.name); process.exitCode = 1; }
}
