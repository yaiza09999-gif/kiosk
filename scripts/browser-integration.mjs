import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createTestServer } from '../api/tests/helpers/test-server.mjs';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const { createHandler } = require(path.join(root, 'serve-web.js'));
const executablePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
const fixture = await createTestServer();
const web = http.createServer(createHandler({ apiPort: Number(new URL(fixture.origin).port) }));
let browser, uploadedId, filename;
try {
  web.listen(0, '127.0.0.1'); await once(web, 'listening');
  const base = `http://127.0.0.1:${web.address().port}`;
  browser = await chromium.launch({ executablePath, headless: true });
  const context = await browser.newContext({ geolocation: fixture.hospitalLocation, permissions: ['geolocation'] });
  const page = await context.newPage(); const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => { if (window.speechSynthesis) window.speechSynthesis.speak = () => {}; });
  const [{ name: department }] = await fixture.db.query('SELECT name FROM departments WHERE id=1');
  const first12 = '012345678901';
  const nationalId = first12 + ((11 - [...first12].reduce((sum, digit, index) => sum + Number(digit) * (13 - index), 0) % 11) % 10);
  await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
  await page.locator('input[name="department"]').filter({ hasNot: page.locator('[disabled]') }).first().waitFor();
  await page.locator('input[name="department"]').evaluateAll((inputs, name) => { inputs.find(input => input.value === name).click(); }, department);
  await page.locator('#timeOptions label').filter({ has: page.locator('input[value="09:00"]') }).click();
  await page.locator('#nextStep').click();
  await page.locator('#patientName').fill('Synthetic browser patient');
  await page.locator('#patientIdentifier').fill(nationalId); await page.locator('#symptoms').fill('Synthetic integration test');
  await page.locator('#nextStep').click(); await page.locator('#confirmBooking').click();
  await page.locator('#confirmation').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#queueNumber').textContent(), '001');
  // Make the synthetic appointment eligible regardless of the test run's hour.
  await fixture.db.query('UPDATE appointments SET appointment_time=CURTIME()');
  await page.goto(base + '/checkin.html', { waitUntil: 'domcontentloaded' });
  await page.locator('#kioskCheckinNotice').waitFor({ state: 'visible' });
  assert.equal(await page.locator('form,input').count(), 0);
  const publicCheckin = await context.request.post(base + '/api/check-in', { data: { nationalId, ...fixture.hospitalLocation, accuracy: 5 } });
  assert.equal(publicCheckin.status(), 403);
  const kioskCheckin = await fetch(fixture.origin + '/api/check-in', { method: 'POST', headers: { 'Content-Type': 'application/json', ...fixture.kioskHeaders }, body: JSON.stringify({ nationalId, ...fixture.hospitalLocation, accuracy: 5 }) });
  assert.equal(kioskCheckin.status, 200);
  await page.goto(base + '/admin/', { waitUntil: 'domcontentloaded' });
  await page.locator('#username').fill('test_admin'); await page.locator('#password').fill(fixture.password);
  await page.locator('#loginForm button').click(); await page.locator('#adminShell').waitFor({ state: 'visible' });
  await page.locator('#departmentFilter').selectOption('1');
  await page.locator('.call-queue').click(); await page.locator('.complete-visit').waitFor({ state: 'visible' });
  page.on('dialog', dialog => dialog.accept()); await page.locator('.complete-visit').click();
  await page.waitForFunction(() => document.querySelector('#appointmentRows .badge.completed'));
  const [{ status }] = await fixture.db.query('SELECT status FROM appointments'); assert.equal(status, 'completed');

  const login = await context.request.post(base + '/api/admin/login', { data: { username: 'test_admin', password: fixture.password } });
  const { token } = await login.json();
  const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'video/mp4' };
  const sample = Buffer.concat([Buffer.from([0,0,0,24]), Buffer.from('ftypisom'), Buffer.alloc(128, 7)]);
  const upload = await context.request.post(base + '/api/admin/display-videos/upload?title=Synthetic-media-test', { headers, data: sample });
  assert.equal(upload.status(), 201); uploadedId = (await upload.json()).id;
  [{ media_filename: filename }] = await fixture.db.query('SELECT media_filename FROM display_videos WHERE id=?', [uploadedId]);
  const mediaPath = '/api/display-media/' + filename;
  const mediaResponse = await context.request.get(base + mediaPath, { headers: { Range: 'bytes=4-11' } });
  assert.equal(mediaResponse.status(), 206); assert.equal((await mediaResponse.body()).toString(), 'ftypisom');
  const blocked = []; page.on('requestfailed', request => { if (request.url().includes(mediaPath)) blocked.push(request.failure().errorText); });
  // Check browser delivery through the real proxy. The synthetic bytes are not
  // a decodable movie; codec/playback state is covered separately with fixtures.
  const delivered = page.waitForResponse(response => response.url().includes(mediaPath) && response.status() < 400);
  await page.evaluate(src => { const element = document.createElement('video'); element.preload = 'auto'; element.src = src; document.body.append(element); }, base + mediaPath);
  await delivered;
  assert.ok(!blocked.some(error => error.includes('NotSameOrigin')));
  assert.deepEqual(errors, []);
  console.log(JSON.stringify({ ok: true, checked: ['web booking', 'public web check-in blocked', 'authenticated kiosk arrival', 'staff call', 'complete visit', 'same-origin MP4 streaming'] }));
} finally {
  await browser?.close();
  if (uploadedId) await fetch(fixture.origin + `/api/admin/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test_admin', password: fixture.password }) }).then(async response => {
    const { token } = await response.json(); await fetch(fixture.origin + `/api/admin/display-videos/${uploadedId}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
  }).catch(() => {});
  if (filename && /^[a-f0-9-]{36}\.mp4$/.test(filename)) await fs.promises.unlink(path.join(root, '.local/media', filename)).catch(error => { if (error.code !== 'ENOENT') throw error; });
  web.closeAllConnections(); await new Promise(resolve => web.close(resolve)); await fixture.close();
}
