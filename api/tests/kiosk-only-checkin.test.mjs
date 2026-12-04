import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('only registered kiosks can check in; old web clients and staff tokens cannot', async () => {
  const fixture = await createTestServer();
  const { origin, db, clock, hospitalLocation, kioskHeaders } = fixture;
  const nationalId = '0123456789016';
  const post = (route, body, headers = {}) => fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const booking = await post('/api/appointments', { department: 'อายุรกรรม', date: clock.today, time: '09:00', patientName: 'Synthetic kiosk-only', symptoms: 'Test', patientIdentifierType: 'national_id', patientIdentifier: nationalId });
    assert.equal(booking.status, 201);
    await db.query('UPDATE appointments SET appointment_time=CURTIME()');
    const [row] = await db.query('SELECT id FROM appointments');
    const body = { nationalId, appointmentId: row.id, ...hospitalLocation, accuracy: 5 };
    const publicResponse = await post('/api/check-in', body);
    assert.equal(publicResponse.status, 403); assert.equal((await publicResponse.json()).code, 'KIOSK_CHECKIN_REQUIRED');
    assert.equal((await post('/api/check-in', { ...body, kiosk: true, skipGeofence: true }, { Origin: 'http://127.0.0.1:5500' })).status, 403);
    assert.equal((await post('/api/kiosk/v1/check-ins', body)).status, 401);
    const login = await post('/api/admin/login', { username: 'test_admin', password: fixture.password });
    const { token } = await login.json();
    assert.equal((await post('/api/check-in', body, { 'X-Kiosk-Id': 'test-kiosk', Authorization: `Bearer ${token}` })).status, 401);
    const [pending] = await db.query('SELECT status FROM appointments WHERE id=?', [row.id]); assert.equal(pending.status, 'confirmed');
    const response = await post('/api/kiosk/v1/check-ins', body, kioskHeaders);
    assert.equal(response.status, 200); assert.equal((await response.json()).status, 'checked_in');
    const [audit] = await db.query("SELECT actor FROM appointment_audit_logs WHERE appointment_id=? AND action='kiosk_check_in'", [row.id]); assert.equal(audit.actor, 'kiosk:test-kiosk');
  } finally { await fixture.close(); }
});
