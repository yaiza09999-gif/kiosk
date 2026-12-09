import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import http from 'node:http';
import { once } from 'node:events';
import { createTestServer } from './helpers/test-server.mjs';
import { registrationProfile } from '../kiosk-registration.js';
import { kioskTokenHash } from '../kiosk-auth.js';
import { createGateway } from '../../kiosk/gateway.mjs';

const profile = { first: 'Synthetic', last: 'Kiosk', citizenId: '0123456789016', phone: '0910000077', addressDetail: '99 test', province: 'ชัยภูมิ', amphoe: 'จัตุรัส', tambon: 'บ้านกอก', zip: '36130', fatherName: 'Do not persist', photo: 'Do not persist' };

test('registration accepts ID-only contact and still validates optional legacy phones', () => {
  const { phone, ...withoutPhone } = profile;
  assert.equal(registrationProfile(withoutPhone).phone, '');
  assert.equal(registrationProfile({ ...withoutPhone, phone: '' }).phone, '');
  assert.equal(registrationProfile(profile).phone, phone);
  for (const invalid of ['bad', '123', {}, 910000077]) assert.throws(() => registrationProfile({ ...withoutPhone, phone: invalid }), { status: 400 });
  for (const field of ['first', 'last', 'citizenId', 'addressDetail', 'province', 'amphoe', 'tambon', 'zip']) {
    const incomplete = { ...withoutPhone }; delete incomplete[field];
    assert.throws(() => registrationProfile(incomplete), { status: 400 });
  }
});
test('registration connects the supplied kiosk via a secret-free local gateway', async t => {
  const parent = path.resolve(import.meta.dirname, '../../.local/kiosk-tests'); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'registration-'));
  const key = 'mqk_' + crypto.randomBytes(32).toString('base64url'), credentialsFile = path.join(directory, 'key.json'), registry = path.join(directory, 'devices.json');
  await fs.writeFile(credentialsFile, JSON.stringify({ kioskId: 'test-kiosk', apiKey: key }));
  await fs.writeFile(registry, JSON.stringify({ version: 1, devices: ['test-kiosk','other-kiosk','read-only'].map(id => ({ id, name: id, enabled: true, permissions: id === 'read-only' ? ['read'] : ['read','book','checkin'], tokenHash: kioskTokenHash(key) })) }));
  const encryptionKey = crypto.randomBytes(32);
  const fixture = await createTestServer({ kioskDevicesFile: registry, kioskDepartmentMap: { OPD: 'MED' }, kioskTriageApproved: true, identifierKey: encryptionKey.toString('base64') });
  const { db, origin, hospitalLocation } = fixture;
  const gateway = await createGateway({ baseUrl: origin + '/api/kiosk/v1', credentialsFile, location: { ...hospitalLocation, accuracy: 5 } }, { allowInsecureLoopback: true });
  gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
  const base = `http://127.0.0.1:${gateway.address().port}`;
  let patientId, appointmentId;
  const request = async (route, body, expected = 200, { device, headers = {} } = {}) => {
    const response = await fetch(device ? origin + '/api/kiosk/v1/registration' + route : base + '/api/v1' + route, {
      method: body ? 'POST' : 'GET', headers: { Origin: base, 'Content-Type': 'application/json', ...(device ? { 'X-Kiosk-Id': device, Authorization: `Bearer ${key}` } : {}), ...headers },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
    const data = await response.json(); assert.equal(response.status, expected, `${route}: ${data.code || data.error || response.status}`); return data;
  };
  try {
    await t.test('only allowlisted static files and same-origin JSON routes are served', async () => {
      for (const route of ['/gateway.mjs','/gateway-config.example.json','/README.md','/.git/config','/../api/.env','/api/v1/../admin/me']) assert.equal((await fetch(base + route)).status, 404);
      const html = await (await fetch(base + '/')).text(); assert.ok(!html.includes(key));
      assert.ok(html.includes('src="assets/ctr-moph.png"'));
      const logo = await fetch(base + '/assets/ctr-moph.png');
      assert.equal(logo.status, 200); assert.equal(logo.headers.get('content-type'), 'image/png');
      assert.ok((await logo.arrayBuffer()).byteLength > 0);
      await request('/patients', profile, 403, { headers: { Origin: 'http://evil.example' } });
      await request('/patients', profile, 415, { headers: { 'Content-Type': 'text/plain' } });
      assert.equal((await fetch(base + '/api/v1/patients', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403);
      await request('/patients', profile, 403, { device: 'read-only' });
      await assert.rejects(createGateway({ baseUrl: 'http://192.0.2.1/api/kiosk/v1', credentialsFile }), /HTTPS/);
      const status = await new Promise((resolve, reject) => {
        const req = http.get(base + '/', { headers: { Host: 'evil.example' } }, res => { res.resume(); resolve(res.statusCode); }); req.on('error', reject);
      }); assert.equal(status, 403);
      const config = await request('/config'); assert.equal(config.hasFixedLocation, true); assert.equal(config.issuesHospitalHn, false); assert.equal(config.departments[0].code, 'MED');
    });
    await t.test('profiles are validated, encrypted, minimized and unique under concurrent registration', async () => {
      await request('/patients', { ...profile, citizenId: '123' }, 400);
      await request('/patients', { ...profile, phone: 'bad' }, 400);
      await request('/patients', { ...profile, first: {} }, 400);
      const results = await Promise.all([201,409].map(() => fetch(base + '/api/v1/patients', { method: 'POST', headers: { Origin: base, 'Content-Type': 'application/json' }, body: JSON.stringify(profile) })));
      assert.deepEqual(results.map(res => res.status).sort(), [201,409]);
      const success = await results.find(res => res.status === 201).json(); patientId = success.patientId; assert.equal(success.hn, null); assert.match(success.reference, /^MQ-/);
      const [row] = await db.query('SELECT * FROM kiosk_patients'); assert.match(row.profile_encrypted, /^v1:/);
      assert.ok(!JSON.stringify(row).includes(profile.citizenId)); assert.ok(!JSON.stringify(row).includes(profile.first));
      assert.equal((await request('/patients/duplicate-check', { citizenId: profile.citizenId })).matches.length, 1);
      await request('/patients', profile, 409);
      const found = await request('/patients/lookup', { key: profile.citizenId }); assert.equal(found.patient.name, 'Synthetic Kiosk');
      patientId = found.patient.patientId;
      assert.equal((await request('/patients/lookup', { key: profile.phone })).patient, null);
      await request('/patients/lookup', { key: '12345' }, 400);
    });
    await t.test('patient handles cannot be forged or reused by another device; unconfigured services fail closed', async () => {
      await request('/appointments/lookup', { patientId: 'forged' }, 401);
      const iv = crypto.randomBytes(12), cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey, iv);
      cipher.setAAD(Buffer.from('patient-identifier:kiosk_session'));
      const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ device: 'test-kiosk', expires: 0 })), cipher.final()]);
      const expired = ['v1',iv.toString('base64'),cipher.getAuthTag().toString('base64'),ciphertext.toString('base64')].join(':');
      await request('/appointments/lookup', { patientId: expired }, 401);
      await request('/appointments/lookup', { patientId }, 401, { device: 'other-kiosk' });
      await request('/availability', { patientId, departmentCode: 'ER' }, 403);
      await request('/availability', { patientId, departmentCode: 'RX' }, 403);
      assert.deepEqual((await request('/appointments/lookup', { patientId })).rows, []);
    });
    await t.test('selected slots create the same real queue with no implicit check-in or duplicate on retry', async () => {
      // All-day synthetic timetable; no production settings are touched.
      for (const [name, value] of [['booking_start_time','00:00'],['booking_end_time','23:59'],['booking_slot_minutes','10']]) await db.query('UPDATE system_settings SET setting_value=? WHERE setting_key=?', [value,name]);
      const availability = await request('/availability', { patientId, departmentCode: 'OPD' });
      const time = availability.slots.find(slot => slot.available > 0)?.value;
      if (!time) { t.diagnostic('No remaining same-day slot; booking exercised through existing API tests'); return; }
      const body = { patientId, departmentCode: 'OPD', date: availability.date, time, symptoms: 'Synthetic kiosk test' };
      await request('/appointments', { ...body, time: 'bad' }, 400);
      const result = await request('/appointments', body, 201); appointmentId = result.appointmentId;
      assert.equal(result.ticket.department.code, 'MED'); assert.equal(result.status, 'confirmed');
      assert.ok(!JSON.stringify(result).includes(profile.citizenId));
      await request('/appointments', body, 409);
      const appointments = (await request('/appointments/lookup', { patientId })).rows; assert.equal(appointments.length, 1); assert.equal(appointments[0].appointmentId, appointmentId);
      const [row] = await db.query('SELECT patient_name,status FROM appointments WHERE id=?', [appointmentId]); assert.equal(row.patient_name, 'Synthetic Kiosk'); assert.equal(row.status, 'confirmed');
    });
    await t.test('arrival keeps geofence/time checks, explicit ownership and idempotent audit', async () => {
      if (!appointmentId) return;
      await db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [appointmentId]);
      const body = { patientId, appointmentId };
      await request('/check-ins', { ...body, ...hospitalLocation, accuracy: 5, latitude: hospitalLocation.latitude + 1 }, 403, { device: 'test-kiosk' });
      await request('/check-ins', { ...body, appointmentId: appointmentId + 999 }, 404);
      const first = await request('/check-ins', body), second = await request('/check-ins', body); assert.equal(first.alreadyCheckedIn, false); assert.equal(second.alreadyCheckedIn, true);
      const [row] = await db.query("SELECT COUNT(*) total FROM appointment_audit_logs WHERE appointment_id=? AND action='kiosk_check_in'", [appointmentId]); assert.equal(row.total, 1);
    });
    await t.test('booking summary includes future appointments without allowing future check-in', async () => {
      const response = await fetch(origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ department: 'อายุรกรรม', date: fixture.clock.tomorrow, time: '09:00', patientName: 'Synthetic Kiosk', patientIdentifierType: 'national_id', patientIdentifier: profile.citizenId, symptoms: 'Future summary test' }) });
      assert.equal(response.status, 201);
      const [future] = await db.query('SELECT id FROM appointments WHERE appointment_date=?', [fixture.clock.tomorrow]);
      const summary = await request('/appointments/lookup', { patientId, scope: 'upcoming' });
      assert.equal(summary.rows.length, appointmentId ? 2 : 1);
      const later = summary.rows.find(row => row.appointmentId === future.id);
      assert.equal(later.date, fixture.clock.tomorrow); assert.equal(later.time, '09:00'); assert.equal(later.department, 'อายุรกรรม');
      assert.equal(later.status, 'confirmed'); assert.equal(later.isToday, false); assert.equal(later.canCheckIn, false);
      assert.ok(!JSON.stringify(summary).includes(profile.citizenId)); assert.ok(!JSON.stringify(summary).includes(profile.phone));
      assert.ok((await request('/appointments/lookup', { patientId })).rows.every(row => row.isToday));
      await request('/appointments/lookup', { patientId, scope: 'all-history' }, 400);
      await request('/check-ins', { patientId, appointmentId: future.id }, 404);
      const [unchanged] = await db.query('SELECT status FROM appointments WHERE id=?', [future.id]); assert.equal(unchanged.status, 'confirmed');
    });
    await t.test('kiosk and public bookings share format-only ID policy and still reject incomplete IDs', async () => {
      const nationalId = '0123456789010';
      const registered = await request('/patients', { ...profile, citizenId: nationalId, phone: '' }, 201);
      assert.ok((await request('/patients/lookup', { key: nationalId })).patient);
      const body = { departmentCode: 'MED', date: fixture.clock.today, time: '09:00', nationalId, patientName: 'Synthetic format only', symptoms: 'Synthetic format-only test' };
      const response = await fetch(origin + '/api/kiosk/v1/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Kiosk-Id': 'test-kiosk', Authorization: `Bearer ${key}` }, body: JSON.stringify(body) });
      assert.equal(response.status, 201); const appointment = await response.json();
      await db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [appointment.appointmentId]);
      const rows = (await request('/appointments/lookup', { patientId: registered.patientId })).rows;
      assert.equal(rows.length, 1); assert.equal(rows[0].appointmentId, appointment.appointmentId);
      const arrival = await request('/check-ins', { patientId: registered.patientId, appointmentId: appointment.appointmentId, ...hospitalLocation, accuracy: 5 });
      assert.equal(arrival.status, 'checked_in');
      const publicResponse = await fetch(origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ department: 'อายุรกรรม', date: fixture.clock.tomorrow, time: '09:00', patientName: 'Public format test', patientIdentifierType: 'national_id', patientIdentifier: nationalId, symptoms: 'Synthetic public test' }) });
      assert.equal(publicResponse.status, 201);
      await request('/patients', { ...profile, citizenId: '123' }, 400);
    });
    await t.test('revoked device credentials fail immediately through the gateway', async () => {
      const saved = JSON.parse(await fs.readFile(registry)); saved.devices[0].enabled = false; await fs.writeFile(registry, JSON.stringify(saved));
      await request('/config', null, 401);
    });
  } finally {
    gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve)); await fixture.close();
    if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true });
  }
});

test('staff see new registrations without creating appointments or exposing full profiles', async () => {
  const fixture = await createTestServer();
  const { db, origin, clock, password } = fixture;
  const post = (route, body, headers = {}) => fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const login = async username => (await (await post('/api/admin/login', { username, password })).json()).token;
  try {
    const admin = await login('test_admin'), reception = await login('test_reception'), clinic = await login('test_med');
    const list = (token, date = clock.today) => fetch(origin + '/api/admin/new-registrations?' + new URLSearchParams({ date }), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    assert.equal((await list()).status, 401); assert.equal((await list(clinic)).status, 403);
    const registered = await post('/api/kiosk/v1/registration/patients', { ...profile, phone: '' }, fixture.kioskHeaders);
    assert.equal(registered.status, 201);
    const [count] = await db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(count.total, 0);
    for (const token of [admin, reception]) {
      const response = await list(token); assert.equal(response.headers.get('cache-control'), 'no-store');
      const data = await response.json(); assert.equal(data.total, 1); assert.equal(data.rows[0].name, 'Synthetic Kiosk'); assert.equal(data.rows[0].status, 'new_patient');
      assert.ok(!JSON.stringify(data).includes(profile.citizenId)); assert.ok(!JSON.stringify(data).includes(profile.addressDetail)); assert.ok(!JSON.stringify(data).includes('profile_encrypted'));
    }
    assert.equal((await (await list(admin, clock.tomorrow)).json()).total, 0);
    for (const query of ['date[x]=1', 'date=2026-02-30']) assert.equal((await fetch(origin + '/api/admin/new-registrations?' + query, { headers: { Authorization: `Bearer ${admin}` } })).status, 400);
    const existingId = '0123456789024';
    const booking = id => ({ department: 'อายุรกรรม', date: clock.today, time: '09:00', patientName: 'Synthetic handoff', patientIdentifierType: 'national_id', patientIdentifier: id, symptoms: 'Synthetic handoff test' });
    assert.equal((await post('/api/appointments', booking(existingId))).status, 201);
    assert.equal((await post('/api/kiosk/v1/registration/patients/lookup', { key: existingId }, fixture.kioskHeaders)).status, 200);
    assert.equal((await (await list(admin)).json()).total, 1, 'Lookup-seeded profiles are not new registrations');
    assert.equal((await post('/api/appointments', booking(profile.citizenId))).status, 201);
    assert.equal((await (await list(admin)).json()).total, 0, 'Assigned appointments leave the unassigned list');
  } finally { await fixture.close(); }
});

test('staff assignment is authorized, capacity checked, atomic and audited', async () => {
  const fixture = await createTestServer();
  const { db, origin, clock, password } = fixture;
  const post = (route, body, token) => fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
  const login = async username => (await (await post('/api/admin/login', { username, password })).json()).token;
  const register = async citizenId => {
    const response = await fetch(origin + '/api/kiosk/v1/registration/patients', { method: 'POST', headers: { 'Content-Type': 'application/json', ...fixture.kioskHeaders }, body: JSON.stringify({ ...profile, citizenId, phone: '' }) });
    assert.equal(response.status, 201);
    // Obtain the exact profile via the authorized pending list (UUID sort order is not creation order).
    const list = await (await fetch(origin + '/api/admin/new-registrations?date=' + clock.today, { headers: { Authorization: `Bearer ${admin}` } })).json();
    return list.rows.find(item => item.patientIdentifier.masked.endsWith(citizenId.slice(-4))).id;
  };
  let admin;
  try {
    admin = await login('test_admin'); const reception = await login('test_reception'), clinic = await login('test_med');
    const id = await register('0123456789010'), route = '/api/admin/new-registrations/' + id + '/assign';
    const body = { departmentId: 1, date: clock.today, time: '09:00' };
    assert.equal((await post(route, body)).status, 401);
    assert.equal((await post(route, body, clinic)).status, 403);
    for (const invalid of [{ ...body, departmentId: '1' }, { ...body, date: '2026-02-30' }, { ...body, time: 'bad' }, { ...body, time: '23:59' }]) assert.equal((await post(route, invalid, admin)).status, 400);
    assert.equal((await post(route, { ...body, departmentId: 99999 }, admin)).status, 404);
    assert.equal((await post('/api/admin/new-registrations/missing/assign', body, admin)).status, 404);
    const results = await Promise.all([post(route, body, admin), post(route, { ...body, departmentId: 2 }, reception)]);
    assert.deepEqual(results.map(result => result.status).sort(), [201,409]);
    const result = await results.find(response => response.status === 201).json();
    assert.equal(result.status, 'checked_in'); assert.equal(result.queueNumber, '001');
    const [saved] = await db.query('SELECT * FROM appointments WHERE id=?', [result.appointmentId]);
    assert.ok(saved.checked_in_at); assert.equal(saved.check_in_latitude, null); assert.equal(saved.patient_identifier_last4, '9010');
    assert.notEqual(saved.patient_identifier_encrypted, '0123456789010');
    assert.equal((await post(route, body, reception)).status, 409);
    const [audit] = await db.query("SELECT COUNT(*) total FROM system_audit_logs WHERE action='new_patient_assigned'"); assert.equal(audit.total, 1);
    const nextId = await register('0123456789024'), nextRoute = '/api/admin/new-registrations/' + nextId + '/assign';
    // Fill a slot to its effective capacity without changing live settings.
    await db.query("UPDATE system_settings SET setting_value='1' WHERE setting_key='slot_capacity'");
    assert.equal((await post(nextRoute, { ...body, departmentId: Number(saved.department_id) }, reception)).status, 409);
    const future = await post(nextRoute, { ...body, date: clock.tomorrow }, reception); assert.equal(future.status, 201);
    const futureBody = await future.json(); assert.equal(futureBody.status, 'confirmed');
    const [futureRow] = await db.query('SELECT checked_in_at FROM appointments WHERE id=?', [futureBody.appointmentId]); assert.equal(futureRow.checked_in_at, null);
    const list = await (await fetch(origin + '/api/admin/new-registrations?date=' + clock.today, { headers: { Authorization: `Bearer ${admin}` } })).json(); assert.equal(list.total, 0);
    // Dismissing an abandoned kiosk registration clears it from pending list while keeping profile and audit trail.
    const abandonedId = await register('0123456789038');
    const beforeDismiss = await (await fetch(origin + '/api/admin/new-registrations?date=' + clock.today, { headers: { Authorization: `Bearer ${admin}` } })).json();
    assert.equal(beforeDismiss.total, 1);
    assert.equal((await post('/api/admin/new-registrations/' + abandonedId + '/dismiss', { date: clock.today }, clinic)).status, 403);
    assert.equal((await post('/api/admin/new-registrations/' + abandonedId + '/dismiss', { date: 'invalid' }, reception)).status, 400);
    assert.equal((await post('/api/admin/new-registrations/' + abandonedId + '/dismiss', { date: clock.today }, reception)).status, 200);
    const afterDismiss = await (await fetch(origin + '/api/admin/new-registrations?date=' + clock.today, { headers: { Authorization: `Bearer ${admin}` } })).json();
    assert.equal(afterDismiss.total, 0);
    const [dismissAudit] = await db.query("SELECT COUNT(*) total FROM system_audit_logs WHERE action='new_patient_dismissed' AND target_id=?", [abandonedId]);
    assert.equal(dismissAudit.total, 1);
  } finally { await fixture.close(); }
});

test('registration triage is disabled until explicitly approved', async () => {
  const parent = path.resolve(import.meta.dirname, '../../.local/kiosk-tests'); await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'unapproved-')), registry = path.join(directory, 'devices.json');
  const key = 'mqk_' + crypto.randomBytes(32).toString('base64url');
  await fs.writeFile(registry, JSON.stringify({ version: 1, devices: [{ id: 'test', name: 'test', enabled: true, permissions: ['read','book','checkin'], tokenHash: kioskTokenHash(key) }] }));
  const fixture = await createTestServer({ kioskDevicesFile: registry, kioskDepartmentMap: { OPD: 'MED' } });
  const request = (route, body) => fetch(fixture.origin + '/api/kiosk/v1/registration' + route, { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', 'X-Kiosk-Id': 'test', Authorization: `Bearer ${key}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
  try {
    assert.equal((await (await request('/config')).json()).triageApproved, false);
    const registered = await request('/patients', profile); assert.equal(registered.status, 201);
    const { patientId } = await registered.json();
    assert.equal((await request('/availability', { patientId, departmentCode: 'OPD' })).status, 403);
    assert.equal((await request('/appointments', { patientId, departmentCode: 'OPD' })).status, 403);
    await fixture.db.query(await fs.readFile(path.resolve(import.meta.dirname, '../../database/migrations/020_kiosk_patients.sql'), 'utf8'));
    const [row] = await fixture.db.query('SELECT COUNT(*) total FROM kiosk_patients'); assert.equal(row.total, 1);
  } finally { await fixture.close(); if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true }); }
});
