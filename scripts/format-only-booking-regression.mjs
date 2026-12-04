// Real browser and API, isolated database; no real patient data or card reader.
import assert from 'node:assert/strict';
import path from 'node:path';
import http from 'node:http';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createTestServer } from '../api/tests/helpers/test-server.mjs';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const { createHandler } = require(path.join(root, 'serve-web.js'));
let fixture, web, browser;
try {
  fixture = await createTestServer();
  web = http.createServer(createHandler({ apiPort: Number(new URL(fixture.origin).port) }));
  web.listen(0, '127.0.0.1'); await once(web, 'listening');
  browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
  const page = await browser.newPage();
  const errors = []; page.on('pageerror', error => errors.push(error.message));
  await page.goto(`http://127.0.0.1:${web.address().port}/`, { waitUntil: 'networkidle' });
  await page.locator('[name="department"]').evaluateAll(inputs => inputs.find(input => input.value === 'อายุรกรรม').click());
  await page.locator('#timeOptions label').filter({ has: page.locator('input[value="09:00"]') }).click();
  await page.locator('#nextStep').click();
  await page.locator('#patientName').fill('Synthetic format-only booking');
  await page.locator('#symptoms').fill('Synthetic regression, not a real patient');
  for (const value of ['123', '123456789012A', '12345678901234']) {
    await page.locator('#patientIdentifier').fill(value);
    await page.locator('#nextStep').click();
    assert.match(await page.locator('#identifierError').textContent(), /13 หลัก/);
    assert.equal(await page.locator('[data-step="2"]').isVisible(), false);
  }
  await page.locator('#patientIdentifier').fill('1333333333333');
  await page.locator('#nextStep').click();
  await page.locator('[data-step="2"]').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#identifierError').textContent(), '');
  await page.locator('#confirmBooking').click();
  await page.locator('#confirmation').waitFor({ state: 'visible' });
  const [saved] = await fixture.db.query('SELECT COUNT(*) total,MAX(patient_identifier_last4) last4 FROM appointments');
  assert.equal(saved.total, 1); assert.equal(saved.last4, '3333');
  assert.equal(await page.locator('#queueNumber').textContent(), '001');
  assert.deepEqual(errors, []);
  console.log('PASS browser rejects malformed IDs; a format-only 13-digit ID books exactly once through the real API');
} finally {
  await browser?.close();
  if (web?.listening) { web.closeAllConnections(); await new Promise(resolve => web.close(resolve)); }
  await fixture?.close();
}
