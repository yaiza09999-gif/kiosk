import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('department queue isolation', async t => {
  const fixture = await createTestServer({ slotCapacity: 10 });
  const { db, origin, password, clock } = fixture;
  const tokens = {};
  let phoneSequence = 0;
  const request = async (route, { method = 'GET', body, user = 'test_admin', status = 200 } = {}) => {
    const response = await fetch(origin + route, { method, headers: { 'Content-Type': 'application/json', ...(tokens[user] ? { Authorization: `Bearer ${tokens[user]}` } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    const data = await response.json();
    assert.equal(response.status, status, route + ': ' + JSON.stringify(data));
    return data;
  };
  const book = (department, date = clock.today, time = '09:00') => request('/api/appointments', { method: 'POST', status: 201,
    body: { department, date, time, patientName: 'Synthetic queue test', phone: '090' + String(++phoneSequence).padStart(7, '0'), symptoms: 'Automated verification' } });
  const next = (departmentId, options = {}) => request('/api/admin/queue/next/call', { method: 'POST', body: departmentId === undefined ? {} : { departmentId }, ...options });
  try {
    for (const username of ['test_admin','test_med','test_reception','test_unassigned']) {
      tokens[username] = (await request('/api/admin/login', { method: 'POST', body: { username, password } })).token;
    }
    await t.test('each department and date starts at 001 independently', async () => {
      assert.equal((await book('อายุรกรรม')).queueNumber, '001');
      assert.equal((await book('กุมารเวชกรรม', clock.today, '08:00')).queueNumber, '001');
      assert.equal((await book('อายุรกรรม')).queueNumber, '002');
      assert.equal((await book('อายุรกรรม', clock.tomorrow)).queueNumber, '001');
    });
    await t.test('public availability reports 20-minute morning slots and excludes cancelled bookings', async () => {
      const route = `/api/availability?department=${encodeURIComponent('อายุรกรรม')}&date=${clock.today}`;
      const availability = await request(route);
      assert.equal(availability.capacity, 10);
      assert.equal(availability.slots.length, 12);
      assert.deepEqual(availability.slots.slice(0, 3).map(slot => [slot.value, slot.label]), [
        ['08:00', '08:00 – 08:20'], ['08:20', '08:20 – 08:40'], ['08:40', '08:40 – 09:00']
      ]);
      assert.deepEqual(availability.slots.at(-1), { value: '11:40', label: '11:40 – 12:00', available: 10 });
      assert.equal(availability.slots.find(slot => slot.value === '09:00').available, 8);
      await db.query("UPDATE appointments SET status='cancelled' WHERE department_id=1 AND appointment_date=? LIMIT 1", [clock.today]);
      assert.equal((await request(route)).slots.find(slot => slot.value === '09:00').available, 9);
      await request('/api/availability?department=missing&date=' + clock.today, { status: 404 });
      await request('/api/availability?department=x&date=invalid', { status: 400 });
    });
    await t.test('admin can change slot capacity and other roles cannot', async () => {
      assert.equal((await request('/api/admin/booking-settings')).slotCapacity, 10);
      await request('/api/admin/booking-settings', { user: 'test_reception', status: 403 });
      await request('/api/admin/booking-settings', { method: 'PATCH', user: 'test_reception', body: { slotCapacity: 6 }, status: 403 });
      for (const slotCapacity of [0, 101, 1.5, 'invalid']) {
        await request('/api/admin/booking-settings', { method: 'PATCH', body: { slotCapacity }, status: 400 });
      }
      assert.equal((await request('/api/admin/booking-settings', { method: 'PATCH', body: { slotCapacity: 6 } })).slotCapacity, 6);
      const route = `/api/availability?department=${encodeURIComponent('อายุรกรรม')}&date=${clock.today}`;
      assert.equal((await request(route)).capacity, 6);
      const [audit] = await db.query("SELECT action,details FROM system_audit_logs WHERE action='booking_settings_updated' ORDER BY id DESC LIMIT 1");
      assert.equal(audit.action, 'booking_settings_updated');
      assert.match(audit.details, /6 คน$/);
      const custom = { bookingEnabled: true, slotCapacity: 4, startTime: '09:00', endTime: '11:00', slotMinutes: 30, daysAhead: 14, weekdays: [0, 1, 2, 3, 4, 5, 6] };
      assert.deepEqual(await request('/api/admin/booking-settings', { method: 'PATCH', body: custom }), { ok: true, ...custom });
      assert.deepEqual(await request('/api/booking-settings'), custom);
      const customAvailability = await request(route);
      assert.equal(customAvailability.capacity, 4);
      assert.deepEqual(customAvailability.slots.map(slot => slot.value), ['09:00', '09:30', '10:00', '10:30']);
      await request('/api/admin/booking-settings', { method: 'PATCH', body: { bookingEnabled: false, slotCapacity: 10, startTime: '08:00', endTime: '12:00', slotMinutes: 20, daysAhead: 10, weekdays: [1, 2, 3, 4, 5] } });
      assert.equal((await request(route)).closed, true);
      await request('/api/admin/booking-settings', { method: 'PATCH', body: { bookingEnabled: true, slotCapacity: 10, startTime: '08:00', endTime: '12:00', slotMinutes: 20, daysAhead: 10, weekdays: [0, 1, 2, 3, 4, 5, 6] } });
    });
    await t.test('concurrent bookings get distinct numbers within their department', async () => {
      const queues = await Promise.all(Array.from({ length: 4 }, () => book('ทันตกรรม')));
      assert.deepEqual(queues.map(row => row.queueNumber).sort(), ['001','002','003','004']);
    });
    await t.test('dashboard and appointment list use the same department', async () => {
      for (const [departmentId, total] of [[1,2],[2,1],[6,4]]) {
        const query = `?date=${clock.today}&departmentId=${departmentId}`;
        const dashboard = await request('/api/admin/dashboard' + query);
        const appointments = await request('/api/admin/appointments' + query);
        assert.equal(Number(dashboard.summary.total), total);
        assert.equal(appointments.total, total);
        assert.equal(dashboard.departments.length, 1);
        assert.equal(dashboard.departments[0].id, departmentId);
        assert.ok(appointments.rows.every(row => row.department === dashboard.departments[0].name));
      }
      assert.equal(Number((await request('/api/admin/dashboard?date=' + clock.today)).summary.total), 7);
    });
    await db.query("UPDATE appointments SET status='checked_in' WHERE appointment_date=?", [clock.today]);
    const [pediatric] = await db.query('SELECT id FROM appointments WHERE department_id=2');
    await t.test('next call requires a valid active department and never falls back to another', async () => {
      await next(undefined, { status: 400 });
      for (const invalid of [0, -1, 'abc', true, [], 1.5]) await next(invalid, { status: 400 });
      await next(999999, { status: 404 });
      await next(3, { status: 404 });
      const [uncalled] = await db.query('SELECT COUNT(*) total FROM appointments WHERE called_at IS NOT NULL');
      assert.equal(Number(uncalled.total), 0);
    });
    await t.test('admin calls only selected department even if another has an earlier appointment', async () => {
      const called = await next(1);
      assert.equal(called.department, 'อายุรกรรม'); assert.equal(called.queueNumber, '001');
      const [other] = await db.query('SELECT status FROM appointments WHERE id=?', [pediatric.id]);
      assert.equal(other.status, 'checked_in');
      const medicalDisplay = await request('/api/queue-display?department=MED');
      const pediatricDisplay = await request('/api/queue-display?department=PED');
      assert.equal(medicalDisplay.current.queue_number, '001'); assert.equal(medicalDisplay.waiting, 1);
      assert.equal(pediatricDisplay.current, null); assert.equal(pediatricDisplay.waiting, 1);
    });
    await t.test('clinic account cannot view, call or change another department', async () => {
      const user = 'test_med';
      const ownSettings = await request('/api/admin/booking-settings?departmentId=1', { user });
      assert.equal(ownSettings.department.id, 1);
      await request('/api/admin/booking-settings?departmentId=2', { user, status: 403 });
      await request('/api/admin/booking-settings', { method: 'PATCH', user, body: { departmentId: 2, bookingEnabled: true, slotCapacity: 8, startTime: '08:00', endTime: '12:00', slotMinutes: 20, daysAhead: 5, weekdays: [1,2,3,4,5] }, status: 403 });
      const savedSettings = await request('/api/admin/booking-settings', { method: 'PATCH', user, body: { departmentId: 1, bookingEnabled: true, slotCapacity: 8, startTime: '08:00', endTime: '12:00', slotMinutes: 20, daysAhead: 5, weekdays: [1,2,3,4,5] } });
      assert.equal(savedSettings.departmentId, 1); assert.equal(savedSettings.daysAhead, 5);
      await request('/api/admin/departments/2', { method: 'PATCH', user, body: { isActive: false }, status: 403 });
      await request('/api/admin/departments/1', { method: 'PATCH', user, body: { isActive: false } });
      assert.equal(Number((await db.query('SELECT is_active FROM departments WHERE id=1'))[0].is_active), 0);
      await request('/api/admin/departments/1', { method: 'PATCH', user, body: { isActive: true } });
      assert.equal(Number((await db.query('SELECT is_active FROM departments WHERE id=1'))[0].is_active), 1);
      assert.equal((await request('/api/admin/appointments?date=' + clock.today, { user })).total, 2);
      await request('/api/admin/appointments?departmentId=2', { user, status: 403 });
      await request('/api/admin/dashboard?departmentId=2', { user, status: 403 });
      await next(2, { user, status: 403 });
      await request(`/api/admin/appointments/${pediatric.id}/call`, { method: 'POST', user, status: 403 });
      await request(`/api/admin/appointments/${pediatric.id}/status`, { method: 'PATCH', body: { status: 'completed' }, user, status: 403 });
      await request(`/api/admin/appointments/${pediatric.id}/call`, { method: 'POST', body: { departmentId: 1 }, status: 403 });
      await request(`/api/admin/appointments/${pediatric.id}/status`, { method: 'PATCH', body: { status: 'completed', departmentId: 1 }, status: 403 });
      const own = await next(undefined, { user });
      assert.equal(own.queueNumber, '002'); assert.equal(own.department, 'อายุรกรรม');
      await next(1, { status: 404 });
      await next(undefined, { user, status: 404 });
      await next(1, { user: 'test_reception', status: 403 });
      await next(undefined, { user: 'test_unassigned', status: 403 });
    });
    await t.test('concurrent calls select distinct patients and preserve other departments', async () => {
      const calls = await Promise.all([next(6), next(6)]);
      assert.equal(new Set(calls.map(row => row.id)).size, 2);
      assert.deepEqual(calls.map(row => row.queueNumber).sort(), ['001','002']);
      assert.ok(calls.every(row => row.department === 'ทันตกรรม'));
      const [other] = await db.query('SELECT status,call_count FROM appointments WHERE id=?', [pediatric.id]);
      assert.equal(other.status, 'checked_in'); assert.equal(other.call_count, 0);

      const transition = await request('/api/admin/queue/complete-and-next', { method: 'POST', body: { appointmentId: calls[0].id, departmentId: 6 } });
      assert.equal(transition.completed.id, calls[0].id);
      assert.equal(transition.next.queueNumber, '003');
      const states = await db.query('SELECT queue_number,status,call_count FROM appointments WHERE department_id=6 ORDER BY queue_number');
      assert.deepEqual(states.map(row => [row.queue_number, row.status, Number(row.call_count)]), [
        ['001', calls[0].queueNumber === '001' ? 'completed' : 'in_exam', calls[0].queueNumber === '001' ? 1 : 1],
        ['002', calls[0].queueNumber === '002' ? 'completed' : 'in_exam', calls[0].queueNumber === '002' ? 1 : 1],
        ['003', 'in_exam', 1], ['004', 'checked_in', 0]
      ]);
      const display = await request('/api/queue-display?department=DEN');
      assert.equal(display.current.queue_number, '003');
      assert.equal(display.waiting, 1);
      assert.ok(display.averageServiceMinutes >= 3);
      assert.equal(display.upcoming[0].queue_number, '004');
      assert.ok(Number.isInteger(display.upcoming[0].estimated_wait_minutes));
    });
  } finally { await fixture.close(); }
});
