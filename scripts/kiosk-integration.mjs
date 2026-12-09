import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import { createTestServer } from '../api/tests/helpers/test-server.mjs';
import { kioskTokenHash } from '../api/kiosk-auth.js';
import { createGateway } from '../kiosk/gateway.mjs';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const parent = path.join(root, '.local/kiosk-tests'); await fs.mkdir(parent, { recursive: true });
const directory = await fs.mkdtemp(path.join(parent, 'browser-'));
const key = 'mqk_' + crypto.randomBytes(32).toString('base64url'), credentialsFile = path.join(directory, 'key.json'), registry = path.join(directory, 'devices.json');
await fs.writeFile(credentialsFile, JSON.stringify({ kioskId: 'browser-kiosk', apiKey: key }));
await fs.writeFile(registry, JSON.stringify({ version: 1, devices: [{ id: 'browser-kiosk', name: 'Synthetic browser kiosk', enabled: true, trustedCheckin: true, permissions: ['read','book','checkin'], tokenHash: kioskTokenHash(key) }] }));
const fixture = await createTestServer({ kioskDevicesFile: registry, kioskDepartmentMap: { OPD: 'MED' }, kioskTriageApproved: true });
const gateway = await createGateway({ baseUrl: fixture.origin + '/api/kiosk/v1', credentialsFile }, { allowInsecureLoopback: true });
let browser;
try {
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const executablePath = (await Promise.all(['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Microsoft/Edge/Application/msedge.exe','C:/Program Files/Google/Chrome/Application/chrome.exe'].map(async file => await fs.access(file).then(() => file).catch(() => null)))).find(Boolean);
  browser = await chromium.launch({ executablePath, headless: true });
  const page = await browser.newPage(); page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    window.locationRequestCount = 0;
    Object.defineProperty(navigator, 'geolocation', { value: { getCurrentPosition() { window.locationRequestCount++; throw new Error('GPS must not be requested by trusted kiosk'); } } });
  });
  const errors = [], leakedKeys = [], external = [];
  page.on('pageerror', error => errors.push(error.message));
  page.on('request', request => { if (JSON.stringify(request.headers()).includes(key) || (request.postData() || '').includes(key)) leakedKeys.push(request.url()); if (new URL(request.url()).origin !== base) external.push(request.url()); });
  for (const [name,value] of [['booking_start_time','00:00'],['booking_end_time','23:59'],['booking_slot_minutes','10']]) await fixture.db.query('UPDATE system_settings SET setting_value=? WHERE setting_key=?', [value,name]);
  await page.goto(base + '/?card=off', { waitUntil: 'domcontentloaded' });
  await page.locator('#homeManualLookup').click();
  await page.locator('#ph').fill('0123456789016'); await page.locator('#g button[type="submit"]').click();
  await page.locator('#new.active').waitFor();
  await page.locator('[name="first"]').fill('ทดสอบ'); await page.locator('[name="last"]').fill('ตู้คีออสก์');
  await page.locator('[name="citizenId"]').fill('0123456789016');
  assert.equal(await page.locator('[name="phone"], [name="maritalStatus"], [name="occupation"]').count(), 0);
  await page.locator('[name="addressDetail"]').fill('99 หมู่ที่ 1');
  assert.equal(await page.locator('[name="fatherName"], [name="motherName"]').count(), 0);
  assert.deepEqual(errors, []);
  assert.equal(await page.locator('#nextAddress, #addressStep').count(), 0);
  await page.locator('#p').selectOption('ชัยภูมิ'); await page.locator('#a').selectOption('จัตุรัส'); await page.locator('#t').selectOption('บ้านกอก');
  await page.route('**/api/v1/patients', route => route.fulfill({ status: 400, json: { code: 'INVALID_PROFILE', error: 'Synthetic validation rejected' } }));
  await page.locator('#f button[type="submit"]').click();
  await page.locator('#msg').waitFor({ state: 'visible' });
  assert.match(await page.locator('#msgtext').textContent(), /Synthetic validation rejected/);
  assert.match(await page.locator('#msgtext').textContent(), /INVALID_PROFILE/);
  const [notSaved] = await fixture.db.query('SELECT COUNT(*) total FROM kiosk_patients'); assert.equal(notSaved.total, 0);
  await page.locator('#msg button').click(); await page.unroute('**/api/v1/patients');
  await page.locator('#f button[type="submit"]').click();
  await page.locator('#visitReason.active').waitFor();
  await page.locator('[data-quiz-next="generalCheck"]').click();
  await page.locator('[data-quiz-next="medSeverity"]').click();
  await page.locator('[data-quiz-next="MED"]').click();
  await page.locator('#visitReasonForm').waitFor({ state: 'visible' });
  await page.locator('#visitReasonText').fill('Synthetic patient-reported reason');
  await page.locator('#visitReasonForm button[type="submit"]').click();
  await page.locator('#done.active').waitFor();
  assert.equal(await page.locator('#dtitle').textContent(), 'ออกหมายเลขคิวเรียบร้อยแล้ว');
  assert.equal(await page.locator('.done-ticket-number').textContent(), '001');
  const [autoAppt] = await fixture.db.query('SELECT id,status,patient_name,queue_number FROM appointments');
  assert.equal(autoAppt.status, 'checked_in'); assert.equal(autoAppt.queue_number, '001'); assert.equal(autoAppt.patient_name, 'ทดสอบ ตู้คีออสก์');
  console.log('PASS supplied kiosk form -> symptom quiz immediately issues a checked-in queue number');

  // Verify a separate web booking checks in via card-number lookup without GPS.
  const booked = await fetch(fixture.origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ department: 'อายุรกรรม', date: fixture.clock.today, time: '09:00', patientName: 'นัดตรวจ ทดสอบ', patientIdentifierType: 'national_id', patientIdentifier: '0123456789038', symptoms: 'Synthetic booked reason' }) });
  assert.equal(booked.status, 201);
  const [appointment] = await fixture.db.query("SELECT id,status,patient_name FROM appointments WHERE patient_name='นัดตรวจ ทดสอบ'");
  assert.equal(appointment.status, 'confirmed');
  // Make the synthetic slot eligible; no production record or setting is used.
  await fixture.db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [appointment.id]);
  await page.locator('#done [data-go="home"]').click();
  assert.equal(await page.locator('#fname').textContent(), '');
  await page.locator('[data-go="old"]').first().click();
  await page.locator('#ph').fill('0123456789038'); await page.locator('#g button[type="submit"]').click();
  await page.locator('#found').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#foundBookings .booking-summary-card').count(), 1);
  assert.match(await page.locator('#foundBookings').textContent(), /อายุรกรรม/);
  assert.match(await page.locator('#foundBookings').textContent(), /002/);
  assert.match(await page.locator('#foundBookings').textContent(), /ยังไม่ได้แจ้งมาถึง/);
  const [beforeConfirm] = await fixture.db.query('SELECT status FROM appointments WHERE id=?', [appointment.id]); assert.equal(beforeConfirm.status, 'confirmed');
  await page.locator('#yes').click();
  await page.locator('#appointments.active').waitFor(); await page.locator('#confirmAppointments').click();
  await page.locator('#done.active').waitFor(); assert.match(await page.locator('#dtitle').textContent(), /แจ้งมาถึงเรียบร้อย/);
  const [arrived] = await fixture.db.query('SELECT status FROM appointments WHERE id=?', [appointment.id]); assert.equal(arrived.status, 'checked_in');
  assert.equal(await page.evaluate(() => window.locationRequestCount), 0);
  console.log('PASS card-number lookup -> explicit appointment -> trusted-device arrival without requesting GPS');

  await page.locator('#done [data-go="home"]').click();
  const state = await page.evaluate(() => ({ name: document.querySelector('#fname').textContent, summary: document.querySelector('#foundBookings').textContent, done: document.querySelector('#dbody').textContent, list: document.querySelector('#appointmentList').textContent, form: document.querySelector('[name="citizenId"]').value, storage: Object.keys(localStorage) }));
  assert.equal(state.summary, '');
  assert.equal(state.name, ''); assert.equal(state.done, ''); assert.equal(state.list, ''); assert.equal(state.form, ''); assert.ok(!state.storage.some(value => /patient|citizen/i.test(value)));
  assert.deepEqual(errors, []); assert.deepEqual(leakedKeys, []); assert.deepEqual(external, []);
  assert.ok(!(await page.content()).includes(key));
  console.log('PASS reset removes patient data; no API key in browser or external requests');

  // A web booking must reach the kiosk without registering the patient twice.
  const webFirst12 = '012345678902';
  const webNationalId = webFirst12 + ((11 - [...webFirst12].reduce((sum, digit, index) => sum + Number(digit) * (13 - index), 0) % 11) % 10);
  const webBooking = await fetch(fixture.origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ department: 'อายุรกรรม', date: fixture.clock.today, time: '09:00', patientName: 'นัดจากเว็บ ทดสอบ', patientIdentifierType: 'national_id', patientIdentifier: webNationalId, symptoms: 'Synthetic web-to-kiosk test' }) });
  assert.equal(webBooking.status, 201);
  const [webAppointment] = await fixture.db.query('SELECT id FROM appointments WHERE patient_name=?', ['นัดจากเว็บ ทดสอบ']);
  const futureBooking = await fetch(fixture.origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ department: 'อายุรกรรม', date: fixture.clock.tomorrow, time: '09:00', patientName: 'นัดจากเว็บ ทดสอบ', patientIdentifierType: 'national_id', patientIdentifier: webNationalId, symptoms: 'Synthetic future summary test' }) });
  assert.equal(futureBooking.status, 201);
  await fixture.db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [webAppointment.id]);
  await page.locator('[data-go="old"]').first().click();
  await page.locator('#ph').fill(webNationalId); await page.locator('#g button[type="submit"]').click();
  await page.locator('#found').waitFor({ state: 'visible' });
  assert.equal(await page.locator('#foundBookings .booking-summary-card').count(), 2);
  assert.match(await page.locator('#foundBookings').textContent(), /ยังไม่ถึงวันนัด/);
  assert.match(await page.locator('#foundBookings').textContent(), /09:00/);
  await page.locator('#yes').click();
  await page.locator('#appointments.active').waitFor(); await page.locator('#appointmentList button').first().click();
  await page.locator('#done.active').waitFor();
  const [webArrival] = await fixture.db.query('SELECT status FROM appointments WHERE id=?', [webAppointment.id]); assert.equal(webArrival.status, 'checked_in');
  await page.locator('#done [data-go="home"]').click();
  console.log('PASS today/future booking details before confirmation; only today can check in');

  await page.locator('#homeManualLookup').click();
  await page.locator('#ph').fill(webNationalId); await page.locator('#g button[type="submit"]').click();
  await page.locator('#found').waitFor({ state: 'visible' }); await page.locator('#yes').click();
  await page.locator('#appointments.active').waitFor();
  assert.equal(await page.locator('.appointment-card[data-state="checked_in"]').count(), 1);
  assert.equal(await page.locator('#appointmentList button').count(), 0);
  assert.match(await page.locator('.appointment-status').textContent(), /แจ้งมาถึงแล้ว/);
  for (const viewport of [{ width: 1600, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    assert.ok(await page.locator('.appointment-card').evaluate(element => element.scrollWidth <= element.clientWidth + 1));
  }
  await page.setViewportSize({ width: 1600, height: 900 });
  await page.screenshot({ path: path.join(root, '.local/previews/kiosk-appointment-card.png'), fullPage: true });
  let duplicateArrivals = 0;
  const countArrival = request => { if (new URL(request.url()).pathname === '/api/v1/check-ins') duplicateArrivals++; };
  page.on('request', countArrival);
  await page.locator('#confirmAppointments').click();
  await page.locator('#home.active').waitFor();
  assert.equal(duplicateArrivals, 0); page.off('request', countArrival);
  console.log('PASS checked-in appointment confirmation returns home without duplicate arrival');

  // A late response from the previous user must not redraw the screen.
  await page.locator('[data-go="old"]').first().click();
  let release; const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v1/patients/lookup', async route => { await gate; await route.continue(); });
  await page.locator('#ph').fill('0123456789016'); await page.locator('#g button[type="submit"]').click();
  await page.locator('#old [data-go="home"]').click(); release();
  await page.waitForLoadState('networkidle');
  assert.equal(await page.locator('#found').isVisible(), false); assert.equal(await page.locator('#home').isVisible(), true);
  console.log('PASS late lookup cannot restore the previous patient after reset');
} finally {
  await browser?.close(); gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); await fixture.close();
  if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true });
}
