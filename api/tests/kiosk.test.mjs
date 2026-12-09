import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { kioskTokenHash } from '../kiosk-auth.js';
import { createTestServer } from './helpers/test-server.mjs';

const run = promisify(execFile);
const projectRoot = path.resolve(import.meta.dirname, '../..');
const parent = path.join(projectRoot, '.local/kiosk-tests');
const citizenId = sequence => {
  const first12 = '0123456789' + String(sequence).padStart(2, '0');
  return first12 + ((11 - [...first12].reduce((sum, digit, index) => sum + Number(digit) * (13 - index), 0) % 11) % 10);
};
const token = () => 'mqk_' + crypto.randomBytes(32).toString('base64url');

test('kiosk API authenticates each device, shares booking rules and checks in idempotently', async t => {
  await fs.mkdir(parent, { recursive: true }); const directory = await fs.mkdtemp(path.join(parent, 'api-'));
  const file = path.join(directory, 'devices.json'), key = token(), readonlyKey = token(), disabledKey = token();
  const devices = [
    { id: 'front-desk', name: 'Synthetic kiosk', enabled: true, permissions: ['read','book','checkin'], tokenHash: kioskTokenHash(key) },
    { id: 'display-only', name: 'Display only', enabled: true, permissions: ['read'], tokenHash: kioskTokenHash(readonlyKey) },
    { id: 'disabled', name: 'Disabled', enabled: false, permissions: ['read'], tokenHash: kioskTokenHash(disabledKey) }
  ];
  const save = () => fs.writeFile(file, JSON.stringify({ version: 1, devices })); await save();
  const fixture = await createTestServer({ kioskDevicesFile: file });
  const { db, origin, clock, hospitalLocation } = fixture;
  let appointmentId;
  const request = async (route, { method = 'GET', body, expected = 200, kioskId = 'front-desk', apiKey = key, headers = {} } = {}) => {
    const response = await fetch(origin + '/api/kiosk/v1' + route, { method,
      headers: { 'Content-Type': 'application/json', 'X-Kiosk-Id': kioskId, Authorization: `Bearer ${apiKey}`, ...headers },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000) });
    const data = await response.json();
    assert.equal(response.status, expected, route + ': ' + JSON.stringify(data));
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return data;
  };
  const booking = extra => ({ departmentCode: 'MED', date: clock.today, time: '09:00', patientName: 'Synthetic kiosk patient', nationalId: citizenId(1), symptoms: 'Synthetic test', ...extra });
  try {
    await t.test('missing, wrong, disabled or mismatched credentials are rejected', async () => {
      for (const options of [{ kioskId: '' }, { apiKey: '' }, { apiKey: token() }, { kioskId: 'unknown' }, { kioskId: 'disabled', apiKey: token() }, { kioskId: 'display-only', apiKey: key }]) {
        const body = await request('/status', { ...options, expected: 401 });
        assert.equal(body.code, 'KIOSK_UNAUTHORIZED');
      }
      const disabledBody = await request('/status', { kioskId: 'disabled', apiKey: disabledKey, expected: 401 });
      assert.equal(disabledBody.code, 'KIOSK_DISABLED');
      assert.match(disabledBody.error, /ปิดให้บริการชั่วคราว/);
      const status = await request('/status'); assert.equal(status.device.id, 'front-desk'); assert.equal(status.apiVersion, '1');
      assert.ok(!JSON.stringify(status).includes(key)); assert.ok(!JSON.stringify(status).includes('tokenHash'));
    });
    await t.test('read-only devices cannot book, look up patients or check in', async () => {
      const options = { kioskId: 'display-only', apiKey: readonlyKey };
      await request('/departments', options);
      for (const route of ['/appointments', '/appointments/lookup', '/check-ins']) await request(route, { ...options, method: 'POST', body: {}, expected: 403 });
      const response = await fetch(origin + '/api/admin/me', { headers: { Authorization: `Bearer ${key}` } }); assert.equal(response.status, 401);
    });
    await t.test('catalog and availability expose department codes and configured slots', async () => {
      assert.ok((await request('/departments')).rows.some(row => row.code === 'MED'));
      const availability = await request('/availability?departmentCode=MED&date=' + clock.today);
      assert.equal(availability.slots.length, 12); assert.equal(availability.closed, false);
      const queue = await request('/queue?departmentCode=MED'); assert.equal(queue.department.code, 'MED'); assert.equal(queue.current, null);
      await request('/queue', { expected: 400 });
      assert.equal((await request('/availability?departmentCode=MED&date=2001-01-01')).closed, true);
      await request('/availability?departmentCode=MED&date=bad', { expected: 400 });
    });
    await t.test('kiosk booking rejects invalid dates and slots, encrypts identifiers and returns printable JSON', async () => {
      await request('/appointments', { method: 'POST', body: booking({ date: '2001-01-01' }), expected: 400 });
      await request('/appointments', { method: 'POST', body: booking({ time: '23:17' }), expected: 400 });
      const result = await request('/appointments', { method: 'POST', body: booking(), expected: 201 });
      appointmentId = result.appointmentId;
      assert.equal(result.ticket.queueNumber, '001'); assert.equal(result.ticket.department.code, 'MED'); assert.equal(result.ticket.timezone, 'Asia/Bangkok');
      assert.ok(!JSON.stringify(result).includes(citizenId(1))); assert.ok(!JSON.stringify(result).includes('Synthetic kiosk patient'));
      const [row] = await db.query('SELECT patient_identifier_encrypted FROM appointments WHERE id=?', [appointmentId]); assert.match(row.patient_identifier_encrypted, /^v1:/);
      await request('/appointments', { method: 'POST', body: booking(), expected: 409 });
      const [audit] = await db.query("SELECT actor FROM appointment_audit_logs WHERE appointment_id=? AND action='kiosk_booked'", [appointmentId]); assert.equal(audit.actor, 'kiosk:front-desk');
    });
    await t.test('lookup requires a valid ID and returns only matching appointment metadata', async () => {
      await request('/appointments/lookup', { method: 'POST', body: { nationalId: '123' }, expected: 400 });
      assert.deepEqual((await request('/appointments/lookup', { method: 'POST', body: { nationalId: citizenId(2) } })).rows, []);
      const result = await request('/appointments/lookup', { method: 'POST', body: { nationalId: citizenId(1) } });
      assert.equal(result.rows.length, 1); assert.equal(result.rows[0].appointmentId, appointmentId);
      for (const value of [citizenId(1), 'patient_name', 'patient_identifier_hash']) assert.ok(!JSON.stringify(result).includes(value));
    });
    await t.test('a device key cannot bypass identity, appointment selection or hospital location', async () => {
      await db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [appointmentId]);
      const body = { nationalId: citizenId(1), appointmentId, ...hospitalLocation, accuracy: 5 };
      await request('/check-ins', { method: 'POST', body: { nationalId: citizenId(1), appointmentId }, expected: 400 });
      await request('/check-ins', { method: 'POST', body: { ...body, latitude: hospitalLocation.latitude + 1, skipGeofence: true }, expected: 403 });
      await request('/check-ins', { method: 'POST', body: { ...body, nationalId: citizenId(2) }, expected: 404 });
      await request('/check-ins', { method: 'POST', body: { ...body, appointmentId: appointmentId + 999 }, expected: 404 });
      const [unchanged] = await db.query('SELECT status FROM appointments WHERE id=?', [appointmentId]); assert.equal(unchanged.status, 'confirmed');
    });
    await t.test('concurrent retries return the same queue and record arrival once', async () => {
      const body = { nationalId: citizenId(1), appointmentId, ...hospitalLocation, accuracy: 5 };
      const results = await Promise.all([request('/check-ins', { method: 'POST', body }), request('/check-ins', { method: 'POST', body })]);
      assert.deepEqual(results.map(result => result.alreadyCheckedIn).sort(), [false, true]);
      assert.ok(results.every(result => result.queueNumber === '001' && result.ticket.status === 'checked_in'));
      const [audit] = await db.query("SELECT COUNT(*) total FROM appointment_audit_logs WHERE appointment_id=? AND action='kiosk_check_in'", [appointmentId]); assert.equal(audit.total, 1);
    });
    await t.test('trusted check-in is server registered, skips GPS without fabricated coordinates and can be revoked', async () => {
      const result = await request('/appointments', { method: 'POST', body: booking({ nationalId: citizenId(3) }), expected: 201 });
      const body = { nationalId: citizenId(3), appointmentId: result.appointmentId, trustedCheckin: true };
      await request('/check-ins', { method: 'POST', body, expected: 400 });
      devices[0].trustedCheckin = true; await save();
      assert.equal((await request('/registration/config')).requiresBrowserLocation, false);
      await db.query('UPDATE appointments SET appointment_date=DATE_ADD(CURRENT_DATE, INTERVAL 1 DAY) WHERE id=?', [result.appointmentId]);
      await request('/check-ins', { method: 'POST', body, expected: 404 });
      await db.query('UPDATE appointments SET appointment_date=CURRENT_DATE,appointment_time=CURTIME() WHERE id=?', [result.appointmentId]);
      await request('/check-ins', { method: 'POST', body });
      const [row] = await db.query('SELECT check_in_latitude,check_in_longitude,check_in_accuracy_m,check_in_distance_m FROM appointments WHERE id=?', [result.appointmentId]);
      assert.ok(Object.values(row).every(value => value === null));
      const [audit] = await db.query("SELECT COUNT(*) total FROM appointment_audit_logs WHERE appointment_id=? AND action='kiosk_device_check_in'", [result.appointmentId]);assert.equal(audit.total,1);
      devices[0].trustedCheckin = false; await save();
      assert.equal((await request('/registration/config')).requiresBrowserLocation, true);
      await request('/check-ins', { method: 'POST', body, expected: 400 });
    });
    await t.test('server check-in shutdown and device revocation take effect immediately', async () => {
      await db.query("UPDATE system_settings SET setting_value='0' WHERE setting_key='checkin_enabled'");
      await request('/check-ins', { method: 'POST', body: { nationalId: citizenId(1), appointmentId, ...hospitalLocation, accuracy: 5 }, expected: 403 });
      devices[0].enabled = false; await save(); await request('/status', { expected: 401 });
    });
  } finally { await fixture.close(); if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true }); }
});

test('kiosk provisioning saves only token hashes in registry and rotates/revokes keys', async () => {
  await fs.mkdir(parent, { recursive: true }); const directory = await fs.mkdtemp(path.join(parent, 'cli-'));
  const file = path.join(directory, 'devices.json');
  const execute = args => run(process.execPath, [path.join(projectRoot, 'api/kiosk-device.mjs'), ...args], { env: { ...process.env, KIOSK_DEVICES_FILE: file }, windowsHide: true });
  try {
    const created = JSON.parse((await execute(['create', 'kiosk-01', 'Synthetic kiosk', 'read,checkin'])).stdout);
    const credentials = JSON.parse(await fs.readFile(created.credentialsFile));
    assert.ok(!JSON.stringify(created).includes(credentials.apiKey));
    const saved = await fs.readFile(file, 'utf8'); assert.ok(!saved.includes(credentials.apiKey)); assert.ok(saved.includes(kioskTokenHash(credentials.apiKey)));
    await assert.rejects(execute(['create', 'kiosk-01', 'Duplicate', 'read']));
    await execute(['rotate', 'kiosk-01']); assert.notEqual(JSON.parse(await fs.readFile(file)).devices[0].tokenHash, kioskTokenHash(credentials.apiKey));
    await execute(['disable', 'kiosk-01']); assert.equal(JSON.parse(await fs.readFile(file)).devices[0].enabled, false);
    await execute(['permissions', 'kiosk-01', 'read,book,checkin']); assert.deepEqual(JSON.parse(await fs.readFile(file)).devices[0].permissions, ['read','book','checkin']);
    assert.ok(!(await execute(['list'])).stdout.includes('tokenHash'));
    await execute(['enable', 'kiosk-01']); assert.equal(JSON.parse(await fs.readFile(file)).devices[0].enabled, true);
  } finally { if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true }); }
});

test('kiosk rate limit is per device and malformed registries fail closed', async () => {
  await fs.mkdir(parent, { recursive: true }); const directory = await fs.mkdtemp(path.join(parent, 'limits-'));
  const file = path.join(directory, 'devices.json'), key = token();
  await fs.writeFile(file, JSON.stringify({ version: 1, devices: ['first', 'second'].map(id => ({ id, name: id, enabled: true, permissions: ['read'], tokenHash: kioskTokenHash(key) })) }));
  const fixture = await createTestServer({ kioskDevicesFile: file, kioskRateLimit: 2 });
  const status = id => fetch(fixture.origin + '/api/kiosk/v1/status', { headers: { 'X-Kiosk-Id': id, Authorization: `Bearer ${key}` } });
  try {
    assert.equal((await status('first')).status, 200); assert.equal((await status('first')).status, 200);
    const blocked = await status('first'); assert.equal(blocked.status, 429); assert.ok(Number(blocked.headers.get('retry-after')) > 0);
    assert.equal((await status('second')).status, 200);
    await fs.writeFile(file, '{invalid registry'); assert.equal((await status('second')).status, 503);
  } finally { await fixture.close(); if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true }); }
});
