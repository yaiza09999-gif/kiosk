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
    await t.test('dashboard uses server calendar date by default and rejects malformed dates', async () => {
      const todayDashboard = await request('/api/admin/dashboard');
      assert.equal(todayDashboard.date, clock.today);
      await request('/api/admin/dashboard?date=not-a-date', { expected: 400 });
      await request('/api/admin/dashboard?date=2026-02-31', { expected: 400 });
    });
    await t.test('holidays, lunch break, department rename, display announcement, kiosk devices and system status work end-to-end', async () => {
      await reset(10);
      await request('/api/admin/departments/1', { method: 'PATCH', body: { isActive: true } });
      // 1) Lunch break excludes 12:00-13:00 slots while allowing morning and afternoon.
      await request('/api/admin/booking-settings', { method: 'PATCH', body: { departmentId: 1, bookingEnabled: true, slotCapacity: 5, startTime: '08:00', endTime: '15:00', breakStart: '12:00', breakEnd: '13:00', slotMinutes: 60, daysAhead: 10, weekdays: [0,1,2,3,4,5,6] } });
      await request('/api/admin/booking-settings', { method: 'PATCH', body: { departmentId: 1, bookingEnabled: true, slotCapacity: 5, startTime: '08:00', endTime: '15:00', breakStart: '13:00', breakEnd: '12:00', slotMinutes: 60, daysAhead: 10, weekdays: [0,1,2,3,4,5,6] }, expected: 400 });
      const avail = await request(`/api/availability?department=${encodeURIComponent('อายุรกรรม')}&date=${clock.tomorrow}`);
      assert.deepEqual(avail.slots.map(s => s.value), ['08:00','09:00','10:00','11:00','13:00','14:00']);
      await request('/api/appointments', { method: 'POST', body: payload({ date: clock.tomorrow, time: '12:00' }), expected: 400 });
      // 2) Hospital holidays block availability and booking, then deleting restores booking.
      const addedHoliday = await request('/api/admin/holidays', { method: 'POST', body: { date: clock.tomorrow, name: 'วันหยุดทดสอบ' }, expected: 201 });
      assert.equal(addedHoliday.rows.length, 1);
      assert.equal((await request(`/api/availability?department=${encodeURIComponent('อายุรกรรม')}&date=${clock.tomorrow}`)).closed, true);
      await request('/api/appointments', { method: 'POST', body: payload({ date: clock.tomorrow, time: '09:00' }), expected: 400 });
      await request('/api/admin/holidays/' + clock.tomorrow, { method: 'DELETE' });
      assert.equal((await request(`/api/availability?department=${encodeURIComponent('อายุรกรรม')}&date=${clock.tomorrow}`)).closed, undefined);
      // 3) Rename department works for admin and rejects duplicate names.
      const renamed = await request('/api/admin/departments/1', { method: 'PATCH', body: { name: 'อายุรกรรมทั่วไป' } });
      assert.equal(renamed.name, 'อายุรกรรมทั่วไป');
      await request('/api/admin/departments/1', { method: 'PATCH', body: { name: 'กุมารเวชกรรม' }, expected: 409 });
      await request('/api/admin/departments/1', { method: 'PATCH', body: { name: 'อายุรกรรม' } });
      // 4) Display announcement and video delay persist in public settings.
      await request('/api/admin/announcement-settings', { method: 'PATCH', body: { announcementRepeats: 2, displayVideoDelaySeconds: 20, displayAnnouncement: 'ประกาศทดสอบระบบ' } });
      const pub = await request('/api/public-settings');
      assert.equal(pub.announcementRepeats, 2);
      assert.equal(pub.displayVideoDelaySeconds, 20);
      assert.equal(pub.displayAnnouncement, 'ประกาศทดสอบระบบ');
      // 5) Kiosk devices list hides tokenHash and toggles enabled/trustedCheckin.
      const devices = await request('/api/admin/kiosk-devices');
      assert.equal(devices.devices.length, 1);
      assert.equal(Object.hasOwn(devices.devices[0], 'tokenHash'), false);
      const toggled = await request('/api/admin/kiosk-devices/test-kiosk', { method: 'PATCH', body: { trustedCheckin: true } });
      assert.equal(toggled.device.trustedCheckin, true);
      // 6) System status returns live health summary, and voice cache clearing works cleanly.
      const health = await request('/api/admin/system-status');
      assert.equal(health.ok, true); assert.equal(health.database, 'connected'); assert.equal(health.kiosks.total, 1);
      const receptionLogin = await request('/api/admin/login', { method: 'POST', body: { username: 'test_reception', password } });
      const receptionResp = await fetch(origin + '/api/admin/voice-cache/clear', { method: 'POST', headers: { Authorization: `Bearer ${receptionLogin.token}` } });
      assert.equal(receptionResp.status, 403);
      const cleared = await request('/api/admin/voice-cache/clear', { method: 'POST' });
      assert.equal(cleared.ok, true);
      assert.equal(typeof cleared.clearedFiles, 'number');
    });
    await t.test('recall current queue and skip queue work atomically', async () => {
      await reset(10);
      await request('/api/admin/departments/1', { method: 'PATCH', body: { isActive: true } });
      await request('/api/admin/queue/current/recall', { method: 'POST', body: { departmentId: 1 }, expected: 404 });
      const created = await book(payload({ department: 'อายุรกรรม', date: clock.today, time: '09:00', patientIdentifierType: 'national_id', patientIdentifier: '1234567890123' }));
      const [firstAppt] = await db.query('SELECT id FROM appointments ORDER BY id DESC LIMIT 1');
      const apptId = firstAppt.id;
      await changeStatus(apptId, 'checked_in');
      await request('/api/admin/queue/next/call', { method: 'POST', body: { departmentId: 1 } });
      const recalled = await request('/api/admin/queue/current/recall', { method: 'POST', body: { departmentId: 1 } });
      assert.equal(recalled.queueNumber, created.queueNumber);
      assert.equal(recalled.callCount, 2);
      const skipped = await request(`/api/admin/appointments/${apptId}/skip`, { method: 'POST', body: { departmentId: 1 } });
      assert.equal(skipped.ok, true);
      await request(`/api/admin/appointments/${apptId}/skip`, { method: 'POST', body: { departmentId: 1 }, expected: 409 });
    });
    await t.test('kiosk screening quiz can be customized, validated and reset', async () => {
      const initial = await request('/api/admin/kiosk-quiz');
      assert.equal(initial.isCustom, false);
      assert.ok(initial.quiz?.symptoms?.choices?.length > 0);
      await request('/api/admin/kiosk-quiz', { method: 'PUT', body: { quiz: { symptoms: { question: 'คำถาม?', choices: [{ label: 'ผิดปลายทาง', next: 'UNKNOWN_NODE' }] } } }, expected: 400 });
      const customQuiz = {
        symptoms: {
          question: 'วันนี้มาตรวจอะไรครับ?',
          choices: [
            { label: 'ตรวจโรคทั่วไป', short: 'โรคทั่วไป', next: 'MED' },
            { label: 'ฉุกเฉินเร่งด่วน', short: 'ฉุกเฉิน', next: 'ER', urgent: true }
          ]
        }
      };
      const saved = await request('/api/admin/kiosk-quiz', { method: 'PUT', body: { quiz: customQuiz } });
      assert.equal(saved.ok, true);
      assert.equal(saved.isCustom, true);
      assert.equal(saved.quiz.symptoms.question, 'วันนี้มาตรวจอะไรครับ?');
      const loaded = await request('/api/admin/kiosk-quiz');
      assert.equal(loaded.isCustom, true);
      assert.equal(loaded.quiz.symptoms.choices.length, 2);
      const resetRes = await request('/api/admin/kiosk-quiz', { method: 'DELETE' });
      assert.equal(resetRes.ok, true);
      assert.equal(resetRes.isCustom, false);
      assert.ok(resetRes.quiz.symptoms.choices.length >= 5);
    });
  } finally { await fixture.close(); }
});
