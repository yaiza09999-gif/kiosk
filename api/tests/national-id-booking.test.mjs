import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

// Synthetic identifiers, used only in disposable test databases.
const nationalId = sequence => {
  const first12 = '0123456789' + String(sequence).padStart(2, '0');
  const sum = [...first12].reduce((total, digit, index) => total + Number(digit) * (13 - index), 0);
  return first12 + ((11 - sum % 11) % 10);
};

test('national ID bookings work without a phone, preserve privacy and enforce patient limits', async t => {
  const fixture = await createTestServer({ slotCapacity: 4 });
  const { db, origin, clock } = fixture;
  let sequence = 0, citizen;
  const booking = (identifier, overrides = {}) => ({
    department: 'อายุรกรรม', date: clock.today, time: '09:00', patientName: `ID-only patient ${++sequence}`,
    symptoms: 'Synthetic test', patientIdentifierType: 'national_id', patientIdentifier: identifier, ...overrides
  });
  const request = async (route, body, expected = 201, token) => {
    const response = await fetch(origin + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(route === '/api/check-in' ? fixture.kioskHeaders : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body), signal: AbortSignal.timeout(15000)
    });
    const data = await response.json();
    assert.equal(response.status, expected, `${route}: ${JSON.stringify(data)}`);
    return data;
  };
  const book = async body => {
    const result = await request('/api/appointments', body);
    const [row] = await db.query('SELECT * FROM appointments WHERE patient_name=? ORDER BY id DESC LIMIT 1', [body.patientName]);
    return { ...row, result };
  };
  try {
    await t.test('requires a numeric 13-digit national ID when there is no phone', async () => {
      const [before] = await db.query('SELECT COUNT(*) total FROM appointments');
      for (const value of [undefined, '', '123', '12345678901234', '123456789012A', 123, {}]) {
        const failure = await request('/api/appointments', booking(value), 400);
        assert.equal(failure.field, 'patientIdentifier');
      }
      await request('/api/appointments', booking(undefined, { patientIdentifierType: undefined }), 400);
      await request('/api/appointments', booking('HN-TEST', { patientIdentifierType: 'hn' }), 400);
      const [after] = await db.query('SELECT COUNT(*) total FROM appointments');
      assert.equal(after.total, before.total);
    });
    await t.test('accepts Thai digits and separators, encrypts the ID and leaves phone empty', async () => {
      const id = nationalId(1);
      const thai = id.replace(/\d/g, digit => String.fromCharCode(0x0e50 + Number(digit)));
      citizen = await book(booking(thai.slice(0, 1) + '-' + thai.slice(1, 5) + ' ' + thai.slice(5)));
      assert.equal(citizen.phone, '');
      assert.equal(citizen.patient_identifier_type, 'national_id');
      assert.equal(citizen.patient_identifier_last4, id.slice(-4));
      assert.match(citizen.patient_identifier_encrypted, /^v1:/);
      assert.match(citizen.patient_identifier_hash, /^[a-f0-9]{64}$/);
      assert.ok(!JSON.stringify(citizen).includes(id));
      assert.match(citizen.result.queueNumber, /^\d{3,}$/);
    });
    await t.test('duplicate detection uses the ID and separate patients do not share an empty-phone limit', async () => {
      await request('/api/appointments', booking(nationalId(1), { patientName: 'Changed spelling' }), 409);
      const times = ['09:00', '09:20', '09:40', '10:00'];
      for (let index = 2; index <= 5; index++) await book(booking(nationalId(index), { patientName: citizen.patient_name, time: times[index - 2] }));
      const [count] = await db.query("SELECT COUNT(*) total FROM appointments WHERE phone=''");
      assert.equal(count.total, 5);
    });
    await t.test('daily ID limit spans departments and phone changes; cancellation and another date allow booking', async () => {
      const id = nationalId(6);
      const first = await book(booking(id, { time: '10:20' }));
      await book(booking(id, { department: 'กุมารเวชกรรม', phone: '0910000006' }));
      await book(booking(id, { department: 'ศัลยกรรมกระดูก' }));
      const rejected = await request('/api/appointments', booking(id, { time: '10:40', phone: '0910000007' }), 409);
      assert.match(rejected.error, /เลขบัตรประชาชน.*3/);
      await book(booking(id, { date: clock.tomorrow }));
      await db.query("UPDATE appointments SET status='cancelled' WHERE id=?", [first.id]);
      await book(booking(id, { time: '10:40' }));
    });
    await t.test('simultaneous duplicate submissions create a single appointment', async () => {
      const body = booking(nationalId(7), { time: '11:00' });
      const responses = await Promise.all([1, 2].map(() => fetch(origin + '/api/appointments', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
      })));
      assert.deepEqual(responses.map(response => response.status).sort(), [201, 409]);
      const [count] = await db.query('SELECT COUNT(*) total FROM appointments WHERE patient_name=?', [body.patientName]);
      assert.equal(count.total, 1);
    });
    await t.test('ID-only bookings check in using the same ID and return no full identifier', async () => {
      await db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [citizen.id]);
      const result = await request('/api/check-in', { nationalId: nationalId(1), ...fixture.hospitalLocation, accuracy: 5 }, 200);
      assert.equal(result.status, 'checked_in');
      assert.equal(result.queueNumber, citizen.queue_number);
      assert.ok(!JSON.stringify(result).includes(nationalId(1)));
    });
    await t.test('staff lists mask the ID and authorized reveal still decrypts it', async () => {
      const { token } = await request('/api/admin/login', { username: 'test_admin', password: fixture.password }, 200);
      const response = await fetch(origin + '/api/admin/appointments', { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(response.status, 200);
      const list = await response.json();
      const row = list.rows.find(item => item.id === citizen.id);
      assert.equal(row.phone, '');
      assert.equal(row.patientIdentifier.masked, '••••' + nationalId(1).slice(-4));
      assert.ok(!JSON.stringify(list).includes(nationalId(1)));
      const revealed = await request(`/api/admin/appointments/${citizen.id}/identifier`, {}, 200, token);
      assert.equal(revealed.value, nationalId(1));
    });
    await t.test('accepts format-only IDs without checksum while keeping encryption and kiosk lookup intact', async () => {
      for (const id of ['1333333333333', '0123456789010', '0000000000000']) {
        const saved = await book(booking(id, { time: '11:20' }));
        assert.match(saved.patient_identifier_encrypted, /^v1:/);
        assert.equal(saved.patient_identifier_last4, id.slice(-4));
        const headers = { 'Content-Type': 'application/json', ...fixture.kioskHeaders };
        const lookup = await fetch(origin + '/api/kiosk/v1/registration/patients/lookup', { method: 'POST', headers, body: JSON.stringify({ key: id }) });
        assert.equal(lookup.status, 200);
        const { patient } = await lookup.json(); assert.ok(patient.patientId);
        const appointments = await fetch(origin + '/api/kiosk/v1/registration/appointments/lookup', { method: 'POST', headers, body: JSON.stringify({ patientId: patient.patientId }) });
        assert.equal(appointments.status, 200);
        assert.equal((await appointments.json()).rows[0].appointmentId, saved.id);
        await request('/api/appointments', booking(id, { time: '11:20' }), 409);
      }
    });
  } finally { await fixture.close(); }
});

test('ID-only booking fails without an encryption key and writes no appointment', async () => {
  const fixture = await createTestServer({ identifierKey: '' });
  try {
    const response = await fetch(fixture.origin + '/api/appointments', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
        department: 'อายุรกรรม', date: fixture.clock.today, time: '09:00', patientName: 'Missing key',
        symptoms: 'Synthetic test', patientIdentifierType: 'national_id', patientIdentifier: nationalId(8)
      })
    });
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes(nationalId(8)));
    const [count] = await fixture.db.query('SELECT COUNT(*) total FROM appointments');
    assert.equal(count.total, 0);
  } finally { await fixture.close(); }
});
