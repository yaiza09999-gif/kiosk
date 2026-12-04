import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const browser = await chromium.launch({ executablePath: 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', headless: true });
const errors = [];
async function newPage() {
  const page = await browser.newPage();
  page.on('pageerror', error => errors.push(error.message));
  return page;
}
try {
  // Real kiosk UI, delayed local address file, synthetic bridge/lookup only.
  for (const scenario of ['card', 'manual', 'reset', 'outside-fallback']) {
    const page = await newPage(); page.setDefaultTimeout(10000);
    let release; const gate = new Promise(resolve => { release = resolve; });
    const addressRows = JSON.parse(fs.readFileSync(path.join(root, 'kiosk/data/thai-address.json'), 'utf8'));
    const outside = addressRows.find(row => (row.province || row.p) !== 'ชัยภูมิ');
    const address = scenario === 'outside-fallback'
      ? { tambon: outside.district || outside.d, amphoe: outside.amphoe || outside.a, province: outside.province || outside.p }
      : { tambon: 'บ้านกอก', amphoe: 'จัตุรัส', province: 'ชัยภูมิ' };
    await page.route('**/data/thai-address.json', async route => { await gate; await route.fulfill({ json: addressRows }); });
    await page.route('**/api/v1/**', route => route.fulfill({ json: new URL(route.request().url()).pathname.endsWith('/patients/lookup') ? { patient: null } : { triageApproved: false, requiresBrowserLocation: false } }));
    await page.route('http://127.0.0.1:8787/**', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1:5500' }, json: new URL(route.request().url()).pathname === '/read'
      ? { citizenId: '0123456789024', th: { first: 'Synthetic', last: 'Loading test' }, address: { house: '99', ...address } }
      : { ok: true, readers: [{ flags: ['present'] }] } }));
    await page.goto('http://127.0.0.1:5500/', { waitUntil: 'domcontentloaded' });
    await page.locator('#new.active').waitFor();
    const values = () => page.evaluate(() => ({ province: document.querySelector('#p').value, amphoe: document.querySelector('#a').value, tambon: document.querySelector('#t').value, zip: document.querySelector('#z').value }));
    if (scenario === 'manual') await page.locator('#t').selectOption('ละหาน');
    if (scenario === 'reset') await page.locator('#new [data-go="home"]').click();
    const before = await values(); release();
    await page.waitForLoadState('networkidle');
    const after = await values();
    if (scenario === 'outside-fallback') {
      assert.equal(after.province, address.province); assert.equal(after.amphoe, address.amphoe); assert.equal(after.tambon, address.tambon); assert.ok(after.zip);
    } else assert.deepEqual(after, before, scenario + ' selection must survive address load');
    if (scenario === 'reset') { assert.equal(after.tambon, ''); assert.equal(await page.locator('[name="citizenId"]').inputValue(), ''); }
    console.log('PASS delayed address load preserves ' + scenario + ' state without restoring previous patient');
    await page.close();
  }
  for (const removed of [false, true]) {
    const page = await newPage(); page.setDefaultTimeout(10000);
    let release; const gate = new Promise(resolve => { release = resolve; });
    await page.route('**/api/departments', async route => { await gate; await route.fulfill({ json: { rows: removed ? [{ name: 'กุมารเวชกรรม', code: 'PED' }] : [{ name: 'อายุรกรรม', code: 'MED' }] } }); });
    await page.route('**/api/booking-settings*', route => route.fulfill({ json: { bookingEnabled: true, daysAhead: 10, weekdays: [0,1,2,3,4,5,6] } }));
    await page.route('**/api/availability*', route => route.fulfill({ json: { capacity: 10, slots: [{ value: '09:00', label: '09:00 - 09:20', available: 10 }] } }));
    await page.goto('http://localhost:8081/', { waitUntil: 'domcontentloaded' });
    await page.locator('input[name="department"][value="อายุรกรรม"]').evaluate(element => element.click());
    await page.locator('#timeOptions input').waitFor();
    await page.locator('#timeOptions input').evaluate(element => element.click());
    release(); await page.waitForLoadState('networkidle');
    if (removed) { assert.equal(await page.locator('input[name="department"]:checked').count(), 0); assert.equal(await page.locator('#timeOptions input').count(), 0); assert.match(await page.locator('#availabilityStatus').textContent(), /เลือกแผนกใหม่/); }
    else { assert.equal(await page.locator('input[name="department"]:checked').inputValue(), 'อายุรกรรม'); assert.equal(await page.locator('input[name="time"]:checked').inputValue(), '09:00'); }
    console.log('PASS delayed department load ' + (removed ? 'rejects removed department and clears old slots' : 'preserves selected department and time'));
    await page.close();
  }
  {
    const page = await newPage(); page.setDefaultTimeout(10000);
    let total = 101;
    await page.addInitScript(() => sessionStorage.setItem('mq_admin_session', 'pagination-fixture'));
    await page.route('**/api/admin/**', route => {
      assert.equal(route.request().method(), 'GET', 'No patient writes in UI fixture');
      const url = new URL(route.request().url());
      if (url.pathname === '/api/admin/new-registrations') {
        const pages = Math.max(1, Math.ceil(total / 100)), current = Math.min(Number(url.searchParams.get('page') || 1), pages);
        return route.fulfill({ json: { total, pages, page: current, limit: 100, rows: [{ id: 'synthetic-' + current, name: 'Synthetic page ' + current, registeredAt: '2026-12-04 10:00', symptoms: 'Synthetic symptom', status: 'new_patient' }] } });
      }
      const fixtures = { '/api/admin/me': { user: { id: 1, role: 'admin', displayName: 'Synthetic' } }, '/api/admin/departments': { rows: [] }, '/api/admin/dashboard': { summary: {}, departments: [] }, '/api/admin/appointments': { rows: [], total: 0, page: 1, limit: 20 } };
      return route.fulfill({ json: fixtures[url.pathname] || {} });
    });
    await page.goto('http://localhost:8081/admin/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !document.querySelector('#newRegistrationNext').disabled);
    await page.locator('#newRegistrationNext').click();
    await page.waitForFunction(() => document.querySelector('#newRegistrationRows').textContent.includes('Synthetic page 2'));
    assert.equal(await page.locator('#newRegistrationPageInfo').textContent(), 'หน้า 2 / 2'); assert.equal(await page.locator('#newRegistrationNext').isDisabled(), true);
    await page.locator('#refresh').click();
    await page.waitForLoadState('networkidle'); assert.match(await page.locator('#newRegistrationRows').textContent(), /Synthetic page 2/);
    await page.locator('#newRegistrationPrev').click();
    await page.waitForFunction(() => document.querySelector('#newRegistrationPageInfo').textContent === 'หน้า 1 / 2');
    assert.match(await page.locator('#newRegistrationRows').textContent(), /Synthetic page 1/);
    await page.locator('#newRegistrationNext').click();
    await page.waitForFunction(() => document.querySelector('#newRegistrationPageInfo').textContent === 'หน้า 2 / 2');
    total = 100; await page.locator('#refresh').click();
    await page.waitForFunction(() => document.querySelector('#newRegistrationPageInfo').textContent === 'หน้า 1 / 1');
    assert.match(await page.locator('#newRegistrationRows').textContent(), /Synthetic page 1/);
    console.log('PASS pending list next page, refresh retention and last-page clamp');
    await page.close();
  }
  assert.deepEqual(errors, []);
} finally { await browser.close(); }
