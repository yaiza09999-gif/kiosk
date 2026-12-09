import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('patient-reported visit reasons are encrypted, authorized, idempotent and handed to staff queues', async () => {
  const fixture = await createTestServer();
  const { db, origin, clock, password } = fixture;
  const post = (path, body, headers = fixture.kioskHeaders) => fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const registration = '/api/kiosk/v1/registration';
  const register = async (citizenId, first = 'Synthetic') => {
    const response = await post(registration + '/patients', { citizenId, first, last: 'Visit', addressDetail: 'Synthetic address', province: 'ชัยภูมิ', amphoe: 'จัตุรัส', tambon: 'บ้านกอก', zip: '36130' });
    assert.equal(response.status, 201); return response.json();
  };
  try {
    const adminLogin = await post('/api/admin/login', { username: 'test_admin', password }, {}), admin = (await adminLogin.json()).token;
    const receptionLogin = await post('/api/admin/login', { username: 'test_reception', password }, {}), reception = (await receptionLogin.json()).token;
    const clinicLogin = await post('/api/admin/login', { username: 'test_med', password }, {}), clinic = (await clinicLogin.json()).token;
    const list = token => fetch(origin + '/api/admin/new-registrations?date=' + clock.today, { headers: { Authorization: `Bearer ${token}` } });
    const patient = await register('0123456789010');
    const request = { patientId: patient.patientId, reason: 'Synthetic symptom for staff' };
    assert.equal((await post(registration + '/visit-requests', request, {})).status, 401);
    assert.equal((await post(registration + '/visit-requests', { ...request, patientId: 'forged' })).status, 401);
    for (const reason of ['', '   ', {}, 'a'.repeat(501), 'bad\u0000text']) assert.equal((await post(registration + '/visit-requests', { ...request, reason })).status, 400);
    const results = await Promise.all([post(registration + '/visit-requests', request), post(registration + '/visit-requests', request)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200,201]);
    const [record] = await db.query('SELECT * FROM kiosk_visit_requests');
    assert.ok(!record.reason_encrypted.includes(request.reason)); assert.equal(record.appointment_id, null);
    const [count] = await db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(count.total, 0);
    assert.equal((await list(clinic)).status, 403);
    for (const token of [admin, reception]) {
      const response = await list(token); assert.equal(response.headers.get('cache-control'), 'no-store');
      const result = await response.json(); assert.equal(result.rows[0].symptoms, request.reason); assert.equal(result.rows[0].visitRequestId, record.id);
      assert.ok(!JSON.stringify(result).includes('0123456789010')); assert.ok(!JSON.stringify(result).includes('reason_encrypted'));
    }
    const changed = await post(registration + '/visit-requests', { ...request, reason: 'Updated\npatient report' }); assert.equal(changed.status, 200);
    const [row] = (await (await list(admin)).json()).rows;
    assert.equal(row.symptoms, 'Updated patient report');
    const assignment = { departmentId: 1, date: clock.today, time: '09:00', visitRequestId: row.visitRequestId };
    const assigned = await post('/api/admin/new-registrations/' + row.id + '/assign', assignment, { Authorization: `Bearer ${reception}` }); assert.equal(assigned.status, 201);
    const data = await assigned.json(), [appointment] = await db.query('SELECT symptoms FROM appointments WHERE id=?', [data.appointmentId]); assert.equal(appointment.symptoms, 'Updated patient report');
    assert.equal((await post(registration + '/visit-requests', request)).status, 409);
    assert.equal((await post('/api/admin/new-registrations/' + row.id + '/assign', assignment, { Authorization: `Bearer ${admin}` })).status, 409);
    assert.equal((await (await list(admin)).json()).total, 0);
    const returning = await register('0123456789024', 'Returning');
    await db.query("UPDATE kiosk_patients SET created_at=DATE_SUB(CURRENT_DATE,INTERVAL 2 DAY) WHERE id=?", [returning.reference.slice(3)]);
    assert.equal((await post(registration + '/visit-requests', { patientId: returning.patientId, reason: 'Returning without appointment' })).status, 201);
    const pending = (await (await list(admin)).json()).rows.find(item => item.name.startsWith('Returning'));
    assert.equal(pending.status, 'returning_patient');
    // A future appointment does not prevent a separate reason for today's visit.
    const future = await post('/api/appointments', { department: 'อายุรกรรม', date: clock.tomorrow, time: '09:00', patientName: 'Returning Visit', patientIdentifierType: 'national_id', patientIdentifier: '0123456789024', symptoms: 'Future test' }, {}); assert.equal(future.status, 201);
    const response = await post('/api/admin/new-registrations/' + pending.id + '/assign', { ...assignment, visitRequestId: pending.visitRequestId }, { Authorization: `Bearer ${admin}` }); assert.equal(response.status, 201);
    assert.equal((await (await list(admin)).json()).total, 0);
    const [history] = await db.query('SELECT COUNT(*) total FROM kiosk_visit_requests WHERE appointment_id IS NOT NULL'); assert.equal(history.total, 2);
    // When departmentCode is provided by the kiosk screening quiz, issue a walk-in queue immediately.
    const autoPatient = await register('0123456789038', 'AutoQueue');
    assert.equal((await post(registration + '/visit-requests', { patientId: autoPatient.patientId, reason: 'Bad dept', departmentCode: 'bad code!' })).status, 400);
    const autoQueued = await post(registration + '/visit-requests', { patientId: autoPatient.patientId, reason: '[แผนกแนะนำ: ทันตกรรม (DEN)] ปวดฟัน', departmentCode: 'DEN' });
    assert.equal(autoQueued.status, 201);
    const autoBody = await autoQueued.json();
    assert.equal(autoBody.status, 'checked_in'); assert.equal(autoBody.queueNumber, '001'); assert.equal(autoBody.department.code, 'DEN');
    const [autoAppt] = await db.query('SELECT status,queue_number,symptoms,checked_in_at FROM appointments WHERE id=?', [autoBody.appointmentId]);
    assert.equal(autoAppt.status, 'checked_in'); assert.equal(autoAppt.queue_number, '001'); assert.ok(autoAppt.checked_in_at);
    assert.equal((await post(registration + '/visit-requests', { patientId: autoPatient.patientId, reason: 'Duplicate', departmentCode: 'DEN' })).status, 409);
  } finally { await fixture.close(); }
});
