import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('booking and operations review regressions', async t => {
  const fixture = await createTestServer();
  const { db, origin, clock, password } = fixture;
  let token, sequence = 0;
  const request = async (route, { method = 'GET', body, expected = 200 } = {}) => {
    const response = await fetch(origin + route, {
      method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(10000)
    });
    const data = await response.json();
    assert.equal(response.status, expected, `${route}: ${JSON.stringify(data)}`);
    return data;
  };
  const payload = (extra = {}) => ({ department: 'อายุรกรรม', date: clock.today, time: '09:00',
    patientName: `Synthetic review ${++sequence}`, phone: '090' + String(sequence).padStart(7, '0'), symptoms: 'Synthetic review', ...extra });
  const book = body => request('/api/appointments', { method: 'POST', body, expected: 201 });
  const changeStatus = (id, status, expected = 200) => request(`/api/admin/appointments/${id}/status`, { method: 'PATCH', body: { status }, expected });
  const reset = async capacity => {
    await db.query('DELETE FROM appointment_audit_logs'); await db.query('DELETE FROM appointments');
    await db.query("DELETE FROM system_settings WHERE setting_key LIKE 'department_booking_%'");
    await db.query("UPDATE system_settings SET setting_value=? WHERE setting_key='slot_capacity'", [String(capacity)]);
    await db.query("UPDATE system_settings SET setting_value='3' WHERE setting_key='max_patient_bookings'");
  };
  try {
    token = (await request('/api/admin/login', { method: 'POST', body: { username: 'test_admin', password } })).token;
    await t.test('malformed booking fields return 400 without stopping the API or saving records', async () => {
      const [before] = await db.query('SELECT COUNT(*) total FROM appointments');
      for (const field of ['patientName', 'symptoms']) {
        for (const value of [null, 123, true, [], {}, { toString: null }, { toString: 'not callable', valueOf: null }]) {
          await request('/api/appointments', { method: 'POST', body: payload({ [field]: value }), expected: 400 });
          assert.equal((await request('/api/health')).ok, true);
        }
      }
      for (const body of [[], null]) {
        const response = await fetch(origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
        assert.equal(response.status, 400);
        assert.equal((await request('/api/health')).ok, true);
      }
      const [after] = await db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(after.total, before.total);
    });
    await t.test('malformed search and pagination return 400 without stopping the API', async () => {
      for (const query of ['search[x]=1', 'search[]=one&search[]=two', 'date[x]=1', 'department[]=MED', 'status[x]=confirmed', 'page[x]=1', 'page=0', 'page=-1', 'page=1.5', 'page=Infinity', 'page=9007199254740992']) {
        await request('/api/admin/appointments?' + query, { expected: 400 });
        assert.equal((await request('/api/health')).ok, true);
      }
      assert.equal((await request('/api/admin/appointments?page=1&search=Synthetic')).page, 1);
    });
    await t.test('rejects past, invalid, distant dates and times outside the slot grid', async () => {
      for (const extra of [{ date: '2001-01-01' }, { date: '2099-01-01' }, { date: '2026-02-30' }, { date: ['2026-01-01'] }, { time: '23:17' }, { time: '09:10' }, { time: '12:00' }]) {
        await request('/api/appointments', { method: 'POST', body: payload(extra), expected: 400 });
      }
      const [count] = await db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(count.total, 0);
      const availability = await request('/api/availability?' + new URLSearchParams({ department: 'อายุรกรรม', date: '2001-01-01' }));
      assert.equal(availability.closed, true); assert.deepEqual(availability.slots, []);
    });
    await t.test('enforces department-specific weekdays, horizon and time grid', async () => {
      const todayDay = new Date(clock.today + 'T00:00:00Z').getUTCDay();
      const settings = { bookingEnabled: true, slotCapacity: 10, startTime: '10:00', endTime: '11:00', slotMinutes: 30, daysAhead: 1, weekdays: [todayDay] };
      await db.query('INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?)', ['department_booking_1', JSON.stringify(settings)]);
      for (const extra of [{ date: clock.tomorrow, time: '10:00' }, { time: '09:00' }, { time: '10:20' }]) await request('/api/appointments', { method: 'POST', body: payload(extra), expected: 400 });
      await book(payload({ time: '10:30' }));
      await db.query('UPDATE system_settings SET setting_value=? WHERE setting_key=?', [JSON.stringify({ ...settings, weekdays: [(todayDay + 1) % 7] }), 'department_booking_1']);
      await request('/api/appointments', { method: 'POST', body: payload({ time: '10:00' }), expected: 400 });
      await reset(10);
    });
    await t.test('preserves a zero-minute early check-in setting', async () => {
      await db.query("UPDATE system_settings SET setting_value='0' WHERE setting_key='checkin_early_minutes'");
      assert.equal((await request('/api/public-settings')).checkinEarlyMinutes, 0);
    });
    await t.test('cannot reopen into a full slot and leaves the cancelled record unchanged', async () => {
      await reset(1); await book(payload());
      const [first] = await db.query('SELECT id FROM appointments');
      await changeStatus(first.id, 'cancelled'); await book(payload());
      await changeStatus(first.id, 'confirmed', 409);
      const [row] = await db.query('SELECT status FROM appointments WHERE id=?', [first.id]); assert.equal(row.status, 'cancelled');
    });
    await t.test('reopening cannot bypass same-patient duplicate or daily limits', async () => {
      await reset(10);
      const base = payload({ patientIdentifierType: 'national_id', patientIdentifier: '0123456789016' });
      // Generate the checksum explicitly so this fixture is independent of a real ID.
      const first12 = '012345678901';
      base.patientIdentifier = first12 + ((11 - [...first12].reduce((sum, digit, index) => sum + Number(digit) * (13 - index), 0) % 11) % 10);
      await book(base); const [first] = await db.query('SELECT id FROM appointments'); await changeStatus(first.id, 'cancelled');
      await book(payload({ patientIdentifierType: 'national_id', patientIdentifier: base.patientIdentifier }));
      await changeStatus(first.id, 'confirmed', 409);
      await db.query("UPDATE appointments SET status='cancelled' WHERE id<>?", [first.id]);
      await db.query("UPDATE system_settings SET setting_value='1' WHERE setting_key='max_patient_bookings'");
      await book(payload({ department: 'กุมารเวชกรรม', patientIdentifierType: 'national_id', patientIdentifier: base.patientIdentifier }));
      await changeStatus(first.id, 'checked_in', 409);
    });
    await t.test('reopening and booking concurrently never exceed slot capacity', async () => {
      await reset(1); await book(payload()); const [first] = await db.query('SELECT id FROM appointments'); await changeStatus(first.id, 'cancelled');
      const options = body => ({ headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
      const responses = await Promise.all([
        fetch(origin + `/api/admin/appointments/${first.id}/status`, { ...options({ status: 'confirmed' }), method: 'PATCH' }),
        fetch(origin + '/api/appointments', { ...options(payload()), method: 'POST' })
      ]);
      assert.equal(responses.filter(response => response.ok).length, 1);
      assert.ok(responses.some(response => response.status === 409));
      const [count] = await db.query("SELECT COUNT(*) total FROM appointments WHERE status<>'cancelled'"); assert.equal(count.total, 1);
    });
    await t.test('closing new bookings preserves staff access, queue display and calling', async () => {
      await reset(10); await book(payload()); await db.query("UPDATE appointments SET status='checked_in'");
      await request('/api/admin/departments/1', { method: 'PATCH', body: { isActive: false } });
      await request('/api/appointments', { method: 'POST', body: payload(), expected: 404 });
      assert.ok(!(await request('/api/departments')).rows.some(row => row.code === 'MED'));
      assert.ok((await request('/api/departments?scope=display')).rows.some(row => row.code === 'MED'));
      assert.ok((await request('/api/admin/departments')).rows.some(row => row.code === 'MED'));
      const called = await request('/api/admin/queue/next/call', { method: 'POST', body: { departmentId: 1 } });
      assert.equal((await request('/api/queue-display?department=MED')).current.queue_number, called.queueNumber);
    });
  } finally { await fixture.close(); }
});
