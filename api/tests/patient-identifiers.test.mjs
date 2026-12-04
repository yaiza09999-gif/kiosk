import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createTestServer } from './helpers/test-server.mjs';

// Synthetic number used only in an isolated test database; this is not identity verification.
const first12 = '012345678901';
const sum = [...first12].reduce((total, digit, index) => total + Number(digit) * (13 - index), 0);
const nationalId = first12 + ((11 - sum % 11) % 10);

test('optional patient identifiers, privacy and shared contact numbers', async t => {
  const fixture = await createTestServer();
  const { db, origin, password, clock } = fixture;
  const tokens = {};
  let sequence = 0, citizen, hn, passport, noIdentifier;
  const request = async (route, { method = 'GET', body, user = 'test_admin', status = 200 } = {}) => {
    const response = await fetch(origin + route, { method, headers: { 'Content-Type': 'application/json', ...(tokens[user] ? { Authorization: `Bearer ${tokens[user]}` } : {}), ...(route === '/api/check-in' ? fixture.kioskHeaders : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15000) });
    const data = await response.json();
    assert.equal(response.status, status, `${route}: ${JSON.stringify(data)}`);
    return { data, response };
  };
  const booking = overrides => ({ department: 'อายุรกรรม', date: clock.today, time: '09:00', patientName: `Identifier test ${++sequence}`,
    phone: '091' + String(sequence).padStart(7, '0'), symptoms: 'Synthetic verification', ...overrides });
  const book = async body => {
    const { data } = await request('/api/appointments', { method: 'POST', body, status: 201 });
    const [row] = await db.query('SELECT * FROM appointments WHERE phone=? AND patient_name=? ORDER BY id DESC LIMIT 1', [body.phone, body.patientName]);
    return { ...row, result: data };
  };
  try {
    for (const username of ['test_admin','test_med','test_reception']) tokens[username] = (await request('/api/admin/login', { method: 'POST', body: { username, password } })).data.token;
    await t.test('old clients and explicit decline still book without an identifier', async () => {
      noIdentifier = await book(booking());
      assert.equal(noIdentifier.patient_identifier_type, null);
      assert.equal(noIdentifier.patient_identifier_encrypted, null);
      await book(booking({ patientIdentifierType: '' }));
    });
    await t.test('rejects malformed types, incomplete and non-numeric values before saving', async () => {
      const [before] = await db.query('SELECT COUNT(*) total FROM appointments');
      for (const [type, value] of [['national_id','123'],['national_id','12345678901234'],
        ['national_id','123456789012A'],['hn',''],['hn','<script>'],['passport','AB 1234'],['passport','A'.repeat(21)],['unknown','ABC123'],['', 'ABC123'],['hn',42]]) {
        const { data } = await request('/api/appointments', { method: 'POST', body: booking({ patientIdentifierType: type, patientIdentifier: value }), status: 400 });
        assert.equal(data.field, 'patientIdentifier');
      }
      const [after] = await db.query('SELECT COUNT(*) total FROM appointments');
      assert.equal(after.total, before.total);
    });
    await t.test('normalizes HN, Thai digits and passport; stores encrypted values without plaintext', async () => {
      hn = await book(booking({ patientIdentifierType: 'hn', patientIdentifier: '  hn-000123/69  ' }));
      const thaiDigits = nationalId.replace(/\d/g, digit => String.fromCharCode(0x0e50 + Number(digit)));
      citizen = await book(booking({ patientIdentifierType: 'national_id', patientIdentifier: thaiDigits.slice(0,1)+'-'+thaiDigits.slice(1) }));
      passport = await book(booking({ patientIdentifierType: 'passport', patientIdentifier: ' ab1234567 ' }));
      for (const [row, expected] of [[hn,'HN-000123/69'],[citizen,nationalId],[passport,'AB1234567']]) {
        assert.match(row.patient_identifier_encrypted, /^v1:/);
        assert.ok(!row.patient_identifier_encrypted.includes(expected));
        assert.match(row.patient_identifier_hash, /^[a-f0-9]{64}$/);
        assert.equal(row.patient_identifier_last4, expected.slice(-4));
        assert.ok(!JSON.stringify(row.result).includes(expected));
      }
    });
    await t.test('authenticated lists contain only masked identifiers; clinic cannot reveal full values', async () => {
      for (const user of ['test_admin','test_med','test_reception']) {
        const { data, response } = await request('/api/admin/appointments', { user });
        assert.equal(response.headers.get('cache-control'), 'no-store');
        for (const value of [nationalId,'HN-000123/69','AB1234567',citizen.patient_identifier_encrypted,citizen.patient_identifier_hash]) assert.ok(!JSON.stringify(data).includes(value));
        const listed = data.rows.find(row => row.id === citizen.id);
        assert.deepEqual(listed.patientIdentifier, { type: 'national_id', label: 'เลขบัตรประชาชน', masked: '••••'+nationalId.slice(-4) });
      }
      await request(`/api/admin/appointments/${citizen.id}/identifier`, { method: 'POST', user: 'test_med', status: 403 });
      await request(`/api/admin/appointments/${citizen.id}/identifier`, { method: 'POST', user: 'anonymous', status: 401 });
      await request(`/api/admin/appointments/${citizen.id}/identifier`, { method: 'POST', body: { departmentId: 2 }, status: 403 });
    });
    await t.test('admin and reception reveal explicitly, with audit records that contain no identifier', async () => {
      for (const user of ['test_admin','test_reception']) {
        for (const [row, value] of [[hn,'HN-000123/69'],[citizen,nationalId],[passport,'AB1234567']]) {
          const revealed = await request(`/api/admin/appointments/${row.id}/identifier`, { method: 'POST', user });
          assert.equal(revealed.data.value, value); assert.equal(revealed.response.headers.get('cache-control'), 'no-store');
        }
      }
      const audit = await db.query("SELECT action,actor,details FROM system_audit_logs WHERE action='patient_identifier_viewed'");
      assert.equal(audit.length, 6);
      for (const value of [nationalId,'HN-000123/69','AB1234567']) assert.ok(!JSON.stringify(audit).includes(value));
      await request(`/api/admin/appointments/${noIdentifier.id}/identifier`, { method: 'POST', status: 404 });
    });
    await t.test('same patient cannot duplicate a slot by changing phone; separate patients can share a contact', async () => {
      await request('/api/appointments', { method: 'POST', status: 409, body: booking({ patientIdentifierType: 'national_id', patientIdentifier: nationalId }) });
      const shared = '0890000000';
      await book(booking({ phone: shared, patientName: 'Child A', patientIdentifierType: 'hn', patientIdentifier: 'CHILD-A' }));
      await book(booking({ phone: shared, patientName: 'Child B', patientIdentifierType: 'hn', patientIdentifier: 'CHILD-B' }));
      const [count] = await db.query('SELECT COUNT(*) total FROM appointments WHERE phone=?', [shared]);
      assert.equal(count.total, 2);
      await request('/api/appointments', { method: 'POST', status: 409, body: booking({ phone: shared, patientName: 'Child A', patientIdentifierType: 'hn', patientIdentifier: 'CHILD-A' }) });
      const anotherContact = '0880000000';
      await book(booking({ phone: anotherContact, patientName: 'Sibling A', time: '10:20' }));
      await book(booking({ phone: anotherContact, patientName: 'Sibling B', time: '10:20' }));
      await request('/api/appointments', { method: 'POST', status: 409, body: booking({ phone: anotherContact, patientName: 'Sibling A', time: '10:20' }) });
    });
    await t.test('public queue display and check-in never return identification numbers', async () => {
      await db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [citizen.id]);
      const checkin = await request('/api/check-in', { method: 'POST', body: { phone: citizen.phone, ...fixture.hospitalLocation, accuracy: 5 } });
      assert.equal(checkin.data.status, 'checked_in');
      await request(`/api/admin/appointments/${citizen.id}/call`, { method: 'POST' });
      const display = await request('/api/queue-display?department=MED', { user: 'anonymous' });
      for (const result of [checkin.data, display.data]) {
        assert.ok(!JSON.stringify(result).includes(nationalId));
        assert.ok(!JSON.stringify(result).includes('patientIdentifier'));
      }
    });
    await t.test('tampered ciphertext is rejected without disclosing the stored identifier', async () => {
      const parts = citizen.patient_identifier_encrypted.split(':');
      const tag = Buffer.from(parts[2], 'base64'); tag[0] ^= 1; parts[2] = tag.toString('base64');
      try {
        await db.query('UPDATE appointments SET patient_identifier_encrypted=? WHERE id=?', [parts.join(':'), citizen.id]);
        const failure = await request(`/api/admin/appointments/${citizen.id}/identifier`, { method: 'POST', status: 500 });
        assert.ok(!JSON.stringify(failure.data).includes(nationalId));
      } finally { await db.query('UPDATE appointments SET patient_identifier_encrypted=? WHERE id=?', [citizen.patient_identifier_encrypted, citizen.id]); }
    });
    await t.test('reapplying the migration preserves existing appointments and encrypted values', async () => {
      const [before] = await db.query('SELECT COUNT(*) total FROM appointments');
      const migration = fs.readFileSync(new URL('../../database/migrations/012_patient_identifiers.sql', import.meta.url), 'utf8');
      await db.query(migration); await db.query(migration);
      const [after] = await db.query('SELECT COUNT(*) total FROM appointments');
      assert.equal(after.total, before.total);
      const revealed = await request(`/api/admin/appointments/${citizen.id}/identifier`, { method: 'POST' });
      assert.equal(revealed.data.value, nationalId);
    });
  } finally { await fixture.close(); }
});

test('missing encryption key refuses identifier storage while ordinary booking still works', async () => {
  const fixture = await createTestServer({ identifierKey: '' });
  try {
    const body = { department: 'อายุรกรรม', date: fixture.clock.today, time: '09:00', patientName: 'No key test', phone: '0891234567', symptoms: 'Synthetic' };
    const withIdentifier = await fetch(fixture.origin+'/api/appointments', { method: 'POST', headers: { 'Content-Type':'application/json' }, body: JSON.stringify({ ...body, patientIdentifierType:'hn', patientIdentifier:'HN000123' }) });
    assert.equal(withIdentifier.status,503);
    const [before] = await fixture.db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(before.total,0);
    const ordinary = await fetch(fixture.origin+'/api/appointments', { method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body) });
    assert.equal(ordinary.status,201);
  } finally { await fixture.close(); }
});
