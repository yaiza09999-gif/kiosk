import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('staff assign on-site patients by department only using server arrival time, preserving advance appointments', async () => {
  const fixture = await createTestServer();
  const { db, origin, password, clock } = fixture;
  const post = (route, body, headers = {}) => fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const login = async username => (await (await post('/api/admin/login', { username, password })).json()).token;
  const register = async citizenId => {
    const response = await post('/api/kiosk/v1/registration/patients', { citizenId, first: 'Synthetic', last: 'Walk-in', addressDetail: 'Synthetic address', province: 'ชัยภูมิ', amphoe: 'จัตุรัส', tambon: 'บ้านกอก', zip: '36130' }, fixture.kioskHeaders);
    assert.equal(response.status, 201); const data = await response.json(); return { ...data, id: data.reference.slice(3) };
  };
  try {
    const admin = await login('test_admin'), reception = await login('test_reception'), clinic = await login('test_med');
    const first = await register('0123456789010'), second = await register('0123456789024');
    const reason = await post('/api/kiosk/v1/registration/visit-requests', { patientId: first.patientId, reason: 'Synthetic walk-in symptom' }, fixture.kioskHeaders); assert.equal(reason.status, 201);
    const visitRequestId = (await reason.json()).visitRequestId;
    const future = await post('/api/appointments', { department: 'อายุรกรรม', date: clock.tomorrow, time: '09:00', patientName: 'Synthetic Walk-in', patientIdentifierType: 'national_id', patientIdentifier: '0123456789024', symptoms: 'Synthetic future booking' }); assert.equal(future.status, 201);
    const [futureRow] = await db.query('SELECT id FROM appointments WHERE appointment_date=?', [clock.tomorrow]);
    await db.query("UPDATE system_settings SET setting_value='0' WHERE setting_key='booking_enabled'");
    const path = '/api/admin/new-registrations/' + first.id + '/assign', body = { departmentId: 1, visitRequestId };
    assert.equal((await post(path, body)).status, 401);
    assert.equal((await post(path, body, { Authorization: `Bearer ${clinic}` })).status, 403);
    assert.equal((await post(path, { ...body, date: clock.today }, { Authorization: `Bearer ${admin}` })).status, 400);
    assert.equal((await post(path, { ...body, departmentId: 99999 }, { Authorization: `Bearer ${admin}` })).status, 404);
    const responses = await Promise.all([post(path, body, { Authorization: `Bearer ${admin}` }), post(path, { ...body, departmentId: 2 }, { Authorization: `Bearer ${reception}` })]);
    assert.deepEqual(responses.map(response => response.status).sort(), [201,409]);
    const assigned = await responses.find(response => response.status === 201).json(); assert.equal(assigned.status, 'checked_in'); assert.equal(assigned.date, clock.today);
    const [saved] = await db.query("SELECT status,symptoms,checked_in_at,check_in_latitude,ABS(TIMESTAMPDIFF(SECOND,TIMESTAMP(appointment_date,appointment_time),NOW())) seconds_ago FROM appointments WHERE id=?", [assigned.appointmentId]);
    assert.equal(saved.symptoms, 'Synthetic walk-in symptom'); assert.ok(saved.checked_in_at); assert.equal(saved.check_in_latitude, null); assert.ok(saved.seconds_ago < 60);
    assert.equal((await post(path, body, { Authorization: `Bearer ${admin}` })).status, 409);
    const secondAssigned = await post('/api/admin/new-registrations/' + second.id + '/assign', { departmentId: 1 }, { Authorization: `Bearer ${reception}` }); assert.equal(secondAssigned.status, 201, 'A future appointment must not be overwritten or mistaken for today arrival');
    const [futureUnchanged] = await db.query("SELECT status,DATE_FORMAT(appointment_date,'%Y-%m-%d') date,checked_in_at FROM appointments WHERE id=?", [futureRow.id]);
    assert.deepEqual({ ...futureUnchanged }, { status: 'confirmed', date: clock.tomorrow, checked_in_at: null });
    const stale = await register('0123456789038'); await db.query('UPDATE kiosk_patients SET created_at=DATE_SUB(CURRENT_DATE,INTERVAL 1 DAY) WHERE id=?', [stale.id]);
    assert.equal((await post('/api/admin/new-registrations/' + stale.id + '/assign', { departmentId: 1 }, { Authorization: `Bearer ${admin}` })).status, 409, 'Old registration alone does not prove arrival today');
    const [audit] = await db.query("SELECT COUNT(*) total FROM system_audit_logs WHERE action='new_patient_assigned'"); assert.equal(audit.total, 2);
  } finally { await fixture.close(); }
});
