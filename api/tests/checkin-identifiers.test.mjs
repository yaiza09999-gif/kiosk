import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { createTestServer } from './helpers/test-server.mjs';

// Synthetic test identifiers are generated only for disposable databases.
const citizenId = first12 => first12 + ((11 - [...first12].reduce((sum, digit, index) => sum + Number(digit) * (13 - index), 0) % 11) % 10);

test('national ID check-in matches stored identifiers and preserves phone/geofence behavior', async t => {
  const key = crypto.randomBytes(32);
  const fixture = await createTestServer({ identifierKey: key.toString('base64') });
  const { db, origin, clock, hospitalLocation } = fixture;
  let sequence = 0;
  const request = async (route, body, expected) => {
    const response = await fetch(origin + route, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(route === '/api/check-in' ? fixture.kioskHeaders : {}) }, body: JSON.stringify(body) });
    const data = await response.json();
    assert.equal(response.status, expected, route + ': ' + JSON.stringify(data));
    return { data, response };
  };
  const checkin = (body, status = 200) => request('/api/check-in', { ...hospitalLocation, accuracy: 5, ...body }, status);
  const book = async (nationalId, overrides = {}) => {
    const body = { department: 'อายุรกรรม', date: clock.today, time: '09:00', patientName: 'Check-in test ' + (++sequence),
      phone: '091' + String(sequence).padStart(7, '0'), symptoms: 'Synthetic test',
      ...(nationalId ? { patientIdentifierType: 'national_id', patientIdentifier: nationalId } : {}), ...overrides };
    await request('/api/appointments', body, 201);
    const [row] = await db.query('SELECT * FROM appointments WHERE phone=? AND patient_name=? ORDER BY id DESC LIMIT 1', [body.phone, body.patientName]);
    await db.query('UPDATE appointments SET appointment_time=CURTIME() WHERE id=?', [row.id]);
    return row;
  };
  try {
    await t.test('rejects incomplete, invalid and ambiguous credentials before checking in', async () => {
      const good = citizenId('012345678901');
      for (const value of ['', '123', 1234567890123, ['123']]) {
        const {data} = await checkin({ nationalId: value }, 400); assert.equal(data.field, 'nationalId');
      }
      for (const value of [good.slice(0,12) + ((Number(good[12])+1)%10), '0000000000000']) await checkin({ nationalId: value }, 404);
      await checkin({ nationalId: good, phone: '0911111111' }, 400);
      await checkin({ phone: 'abc' }, 400);
      await checkin({}, 400);
      await checkin({ nationalId: good, appointmentId: -1 }, 400);
    });
    await t.test('rejects malformed appointment selections and coordinates without changing the booking', async () => {
      const id = citizenId('012345678908'), row = await book(id);
      for (const appointmentId of [true, false, [row.id], {}, null, '', -1, 1.5]) {
        await checkin({ nationalId: id, appointmentId }, 400);
      }
      for (const location of [
        { latitude: null }, { latitude: '' }, { latitude: [hospitalLocation.latitude] },
        { latitude: 91 }, { longitude: -181 }, { longitude: null },
        { accuracy: -1 }, { accuracy: null }, { accuracy: '' }, { accuracy: false }
      ]) await checkin({ nationalId: id, ...location }, 400);
      const [unchanged] = await db.query('SELECT status FROM appointments WHERE id=?', [row.id]);
      assert.equal(unchanged.status, 'confirmed');
    });
    await t.test('uses the existing keyed hash format; Thai digits and separators match the right patient sharing a phone', async () => {
      const idA = citizenId('012345678901'), idB = citizenId('012345678902'), sharedPhone = '0891111111';
      const patientA = await book(idA, {phone:sharedPhone});
      const patientB = await book(idB, {phone:sharedPhone});
      const previousLookupKey = crypto.createHmac('sha256', key).update('patient-identifier-lookup-v1').digest();
      const previousHash = crypto.createHmac('sha256', previousLookupKey).update('national_id:' + idA).digest('hex');
      assert.equal(patientA.patient_identifier_hash, previousHash);
      const thaiDigits = idA.replace(/\d/g, digit => String.fromCharCode(0x0e50 + Number(digit)));
      const {data, response} = await checkin({nationalId:thaiDigits.slice(0,1)+'-'+thaiDigits.slice(1)});
      assert.equal(data.appointmentId, patientA.id); assert.equal(data.patientName, undefined); assert.equal(response.headers.get('cache-control'), 'no-store');
      for(const value of [idA, previousHash, patientA.patient_identifier_encrypted]) assert.ok(!JSON.stringify(data).includes(value));
      const [untouched] = await db.query('SELECT status FROM appointments WHERE id=?',[patientB.id]); assert.equal(untouched.status,'confirmed');
    });
    await t.test('cannot choose another patient appointment and never falls back to other credentials', async () => {
      const idA = citizenId('012345678903'), idB = citizenId('012345678904');
      const patientA = await book(idA), patientB = await book(idB);
      await checkin({ nationalId: idA, appointmentId: patientB.id }, 404);
      await checkin({ nationalId: citizenId('012345678999') }, 404);
      const rows = await db.query('SELECT status FROM appointments WHERE id IN (?,?)',[patientA.id,patientB.id]);
      assert.ok(rows.every(row=>row.status==='confirmed'));
      await checkin({ nationalId: idA, phone: patientB.phone }, 400);
    });
    await t.test('multiple departments require an explicit choice within the same national ID', async () => {
      const id = citizenId('012345678905');
      const first = await book(id), second = await book(id,{department:'กุมารเวชกรรม'});
      const {data} = await checkin({nationalId:id},409);
      assert.equal(data.code,'MULTIPLE_APPOINTMENTS');
      assert.deepEqual(data.appointments.map(row=>row.id).sort((a,b)=>a-b),[first.id,second.id].sort((a,b)=>a-b));
      assert.ok(!JSON.stringify(data).includes(id));
      const result = await checkin({nationalId:id,appointmentId:second.id});
      assert.equal(result.data.ticket.department.name,'กุมารเวชกรรม');
      const [unselected] = await db.query('SELECT status FROM appointments WHERE id=?',[first.id]); assert.equal(unselected.status,'confirmed');
    });
    await t.test('national ID still requires hospital location and an active appointment today', async () => {
      const id = citizenId('012345678906'), row = await book(id);
      await checkin({nationalId:id,latitude:hospitalLocation.latitude+1},403);
      await checkin({nationalId:id,accuracy:100000},422);
      const [unchanged] = await db.query('SELECT status FROM appointments WHERE id=?',[row.id]); assert.equal(unchanged.status,'confirmed');
      await db.query('UPDATE appointments SET appointment_date=? WHERE id=?',[clock.tomorrow,row.id]);
      await checkin({nationalId:id},404);
      await db.query("UPDATE appointments SET appointment_date=?,status='cancelled' WHERE id=?",[clock.today,row.id]);
      await checkin({nationalId:id},404);
    });
    await t.test('phone-only legacy appointments still check in', async () => {
      const row = await book(null);
      const {data} = await checkin({phone:row.phone});
      assert.equal(data.appointmentId,row.id); assert.equal(data.patientName,undefined); assert.equal(data.status,'checked_in');
    });
    await t.test('concurrent repeated national ID requests change status and audit only once', async () => {
      const id = citizenId('012345678907'), row = await book(id);
      const statuses = await Promise.all([1,2].map(async()=> {
        const response = await fetch(origin+'/api/check-in',{method:'POST',headers:{'Content-Type':'application/json',...fixture.kioskHeaders},body:JSON.stringify({nationalId:id,...hospitalLocation,accuracy:5})});
        return response.status;
      }));
      assert.deepEqual(statuses.sort(),[200,200]);
      const [audit] = await db.query("SELECT COUNT(*) total FROM appointment_audit_logs WHERE appointment_id=? AND action='kiosk_check_in'",[row.id]); assert.equal(audit.total,1);
    });
    await t.test('lookup index migration is repeatable and does not change appointments', async () => {
      const [before] = await db.query('SELECT COUNT(*) total FROM appointments');
      const migration = fs.readFileSync(new URL('../../database/migrations/013_identifier_checkin_index.sql',import.meta.url),'utf8');
      await db.query(migration); await db.query(migration);
      const index = await db.query("SHOW INDEX FROM appointments WHERE Key_name='idx_identifier_checkin'");
      assert.deepEqual(index.map(row=>row.Column_name),['patient_identifier_hash','appointment_date','status']);
      const [after] = await db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(after.total,before.total);
    });
  } finally { await fixture.close(); }
});

test('missing key refuses national ID lookup but keeps phone check-in available', async () => {
  const fixture = await createTestServer({identifierKey:''});
  try {
    const response = await fetch(fixture.origin+'/api/check-in',{method:'POST',headers:{'Content-Type':'application/json',...fixture.kioskHeaders},body:JSON.stringify({nationalId:citizenId('012345678901'),...fixture.hospitalLocation,accuracy:5})});
    assert.equal(response.status,503);
    const body = {department:'อายุรกรรม',date:fixture.clock.today,time:'09:00',patientName:'No key legacy',phone:'0919999999',symptoms:'Synthetic'};
    const booking = await fetch(fixture.origin+'/api/appointments',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}); assert.equal(booking.status,201);
    await fixture.db.query('UPDATE appointments SET appointment_time=CURTIME()');
    const legacy = await fetch(fixture.origin+'/api/check-in',{method:'POST',headers:{'Content-Type':'application/json',...fixture.kioskHeaders},body:JSON.stringify({phone:body.phone,...fixture.hospitalLocation,accuracy:5})});
    assert.equal(legacy.status,200);
  } finally { await fixture.close(); }
});
