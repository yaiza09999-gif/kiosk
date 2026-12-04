import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('kiosk shows today in-progress and completed visits without permitting another arrival or duplicate reason', async () => {
  const fixture = await createTestServer();
  const { origin, db, password, clock } = fixture;
  const registration = '/api/kiosk/v1/registration';
  const post = async (route, body, headers = fixture.kioskHeaders, method = 'POST') => {
    const response = await fetch(origin + route, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  try {
    const login = await post('/api/admin/login', { username: 'test_admin', password }, {});
    const admin = { Authorization: 'Bearer ' + login.data.token };
    const patient = await post(registration + '/patients', { citizenId: '0123456789010', first: 'Synthetic', last: 'Status', addressDetail: 'Synthetic address', province: 'ชัยภูมิ', amphoe: 'จัตุรัส', tambon: 'บ้านกอก', zip: '36130' });
    assert.equal(patient.status, 201);
    const assigned = await post('/api/admin/new-registrations/' + patient.data.reference.slice(3) + '/assign', { departmentId: 1 }, admin);
    assert.equal(assigned.status, 201);
    const appointmentId = assigned.data.appointmentId;
    for (const status of ['in_exam', 'completed']) {
      assert.equal((await post('/api/admin/appointments/' + appointmentId + '/status', { status }, admin, 'PATCH')).status, 200);
      for (const scope of ['today', 'upcoming']) {
        const lookup = await post(registration + '/appointments/lookup', { patientId: patient.data.patientId, scope });
        assert.equal(lookup.status, 200); assert.equal(lookup.data.rows.length, 1);
        assert.equal(lookup.data.rows[0].status, status);
        assert.equal(lookup.data.rows[0].canCheckIn, false);
        assert.equal(lookup.data.rows[0].alreadyCheckedIn, false);
      }
      assert.equal((await post(registration + '/check-ins', { patientId: patient.data.patientId, appointmentId, ...fixture.hospitalLocation, accuracy: 5 })).status, 404);
      assert.equal((await post(registration + '/visit-requests', { patientId: patient.data.patientId, reason: 'Synthetic duplicate' })).status, 409);
      const [saved] = await db.query('SELECT status FROM appointments WHERE id=?', [appointmentId]); assert.equal(saved.status, status);
    }
    // No old, cancelled, or future-completed visits masquerade as today's visit.
    await db.query('UPDATE appointments SET appointment_date=? WHERE id=?', [clock.tomorrow, appointmentId]);
    assert.deepEqual((await post(registration + '/appointments/lookup', { patientId: patient.data.patientId, scope: 'upcoming' })).data.rows, []);
    await db.query("UPDATE appointments SET appointment_date=CURRENT_DATE-INTERVAL 1 DAY WHERE id=?", [appointmentId]);
    assert.deepEqual((await post(registration + '/appointments/lookup', { patientId: patient.data.patientId })).data.rows, []);
    await db.query("UPDATE appointments SET appointment_date=CURRENT_DATE,status='cancelled' WHERE id=?", [appointmentId]);
    assert.deepEqual((await post(registration + '/appointments/lookup', { patientId: patient.data.patientId })).data.rows, []);
  } finally { await fixture.close(); }
});
