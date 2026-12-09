import crypto from 'node:crypto';
import express from 'express';
import { requireKioskPermission } from './kiosk-auth.js';
import { parsePatientIdentifier, identifierHash, encryptIdentifier, decryptIdentifier } from './patient-identifiers.js';
import { loadKioskQuizFromDb } from './kiosk-quiz-defaults.js';

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });
const seal = (type, value) => encryptIdentifier({ type, value: JSON.stringify(value) }).encrypted;
const open = (type, value) => JSON.parse(decryptIdentifier(type, value));
const required = (body, field, max = 120) => {
  if (typeof body[field] !== 'string' || !body[field].trim() || body[field].trim().length > max || /[\x00-\x1f]/.test(body[field])) throw fail(400, 'INVALID_PROFILE', 'กรุณาตรวจข้อมูลลงทะเบียน');
  return body[field].trim();
};

export function registrationProfile(body) {
  const profile = {};
  for (const [field, max] of Object.entries({ first: 80, last: 80, addressDetail: 300, province: 80, amphoe: 80, tambon: 80, zip: 5 })) profile[field] = required(body, field, max);
  profile.phone = body.phone == null || body.phone === '' ? '' : required(body, 'phone', 10);
  profile.citizenId = parsePatientIdentifier('national_id', required(body, 'citizenId', 30), { checkDigit: false }).value;
  if ((profile.phone && !/^0\d{8,9}$/.test(profile.phone)) || !/^\d{5}$/.test(profile.zip)) throw fail(400, 'INVALID_PROFILE', 'เบอร์โทรหรือรหัสไปรษณีย์ไม่ถูกต้อง');
  // Family/occupation fields and card photos are deliberately not persisted.
  // Store only the identity/contact/address needed for this queue workflow.
  return profile;
}

export function createRegistrationRouter({ pool, getBookingSettings, getHospitalHolidays, getSystemSettings, slotsFromSettings, bookingDateAllowed, bookAppointment, checkIn, publishQueueEvent, departmentMap = {}, triageApproved = false }) {
  const router = express.Router();
  const safe = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(error => {
    console.error('Kiosk registration:', error.code || error.name);
    if (!res.headersSent) res.status(error.status || (error.code === 'ER_NO_SUCH_TABLE' ? 503 : 500)).json({ code: error.status ? error.code : 'REGISTRATION_UNAVAILABLE', error: error.status ? error.message : 'ระบบลงทะเบียนยังไม่พร้อม กรุณาติดต่อเจ้าหน้าที่' });
  });
  const connected = fn => safe(async (req, res) => {
    const db = await pool.getConnection();
    let released = false;
    const release = () => { if (!released) { released = true; db.release(); } };
    try { return await fn(req, res, db, release); } finally { release(); }
  });
  const session = (req, id, hash) => seal('kiosk_session', { id, hash, device: req.kiosk.id, expires: Date.now() + 10 * 60000 });
  const patient = (req, row, fallbackPhone = '') => {
    const profile = open('kiosk_profile:' + row.id, row.profile_encrypted);
    return { patientId: session(req, row.id, row.identifier_hash), name: `${profile.first} ${profile.last}`.trim(), phone: profile.phone || fallbackPhone || '', hn: null };
  };
  const resolve = async (req, db) => {
    let claims;
    try { claims = open('kiosk_session', req.body?.patientId); } catch { throw fail(401, 'PATIENT_SESSION_INVALID', 'กรุณายืนยันตัวตนใหม่'); }
    if (claims.device !== req.kiosk.id || !Number.isFinite(claims.expires) || claims.expires <= Date.now()) throw fail(401, 'PATIENT_SESSION_EXPIRED', 'กรุณายืนยันตัวตนใหม่');
    const [row] = await db.query('SELECT * FROM kiosk_patients WHERE id=? AND identifier_hash=?', [claims.id, claims.hash]);
    if (!row) throw fail(401, 'PATIENT_SESSION_INVALID', 'กรุณายืนยันตัวตนใหม่');
    return { row, profile: open('kiosk_profile:' + row.id, row.profile_encrypted) };
  };
  const hashOf = value => {
    if (typeof value !== 'string' || !/^\d{13}$/.test(value)) throw fail(400, 'NATIONAL_ID_REQUIRED', 'กรุณาเสียบบัตรหรือกรอกเลขบัตรประชาชน 13 หลัก เบอร์โทรอย่างเดียวไม่เพียงพอ');
    return identifierHash(parsePatientIdentifier('national_id', value, { checkDigit: false }));
  };
  router.get('/config', requireKioskPermission('read'), connected(async (req, res, db) => {
    const rows = await db.query('SELECT code,name,is_active FROM departments ORDER BY is_active DESC,name');
    const activeRows = rows.filter(row => row.is_active);
    const quizData = await loadKioskQuizFromDb(db);
    res.json({
      requiresBrowserLocation: !req.kiosk.trustedCheckin,
      triageApproved,
      departments: Object.entries(departmentMap).flatMap(([kioskCode, code]) => {
        const department = activeRows.find(row => row.code === code);
        return department ? [{ kioskCode, code: department.code, name: department.name }] : [];
      }),
      allDepartments: rows.map(row => ({ code: row.code, name: row.name, isActive: Boolean(row.is_active) })),
      visitQuiz: quizData.isCustom ? quizData.quiz : null,
      identity: 'national_id',
      registrationSystem: 'MediQueue',
      issuesHospitalHn: false
    });
  }));
  router.post('/patients', requireKioskPermission('book'), connected(async (req, res, db) => {
    const profile = registrationProfile(req.body || {}), hash = hashOf(profile.citizenId), id = crypto.randomUUID();
    try {
      await db.beginTransaction();
      await db.query('INSERT INTO kiosk_patients (id,identifier_hash,profile_encrypted) VALUES (?,?,?)', [id, hash, seal('kiosk_profile:' + id, profile)]);
      await db.query('INSERT INTO system_audit_logs (actor,action,target_type,target_id,details) VALUES (?,?,?,?,?)', [`kiosk:${req.kiosk.id}`, 'kiosk_registered', 'kiosk_patient', id, 'Local queue registration; not hospital HN']);
      await db.commit();
    } catch (error) {
      await db.rollback();
      if (error.code === 'ER_DUP_ENTRY') throw fail(409, 'PATIENT_EXISTS', 'เลขบัตรนี้มีประวัติแล้ว กรุณาใช้เมนูผู้ป่วยเก่า');
      throw error;
    }
    res.status(201).json({ patientId: session(req, id, hash), reference: 'MQ-' + id, hn: null, registrationSystem: 'MediQueue' });
  }));
  router.post('/patients/duplicate-check', requireKioskPermission('book'), connected(async (req, res, db) => {
    const [row] = await db.query('SELECT * FROM kiosk_patients WHERE identifier_hash=?', [hashOf(req.body?.citizenId)]);
    res.json({ matches: row ? [{ patientId: session(req, row.id, row.identifier_hash), hn: null }] : [] });
  }));
  router.post('/patients/lookup', requireKioskPermission('checkin'), connected(async (req, res, db) => {
    const rawKey = typeof req.body?.key === 'string' ? req.body.key.trim() : '';
    const isPhone = /^0\d{8,9}$/.test(rawKey);
    const hash = isPhone ? identifierHash({ type: 'phone', value: rawKey }) : hashOf(rawKey);
    let [row] = await db.query('SELECT * FROM kiosk_patients WHERE identifier_hash=?', [hash]);
    if (!row && isPhone) {
      const [appointment] = await db.query("SELECT patient_name,patient_identifier_type,patient_identifier_encrypted,patient_identifier_hash,phone FROM appointments WHERE phone=? ORDER BY appointment_date DESC,id DESC LIMIT 1", [rawKey]);
      if (appointment) {
        const useIdHash = appointment.patient_identifier_type === 'national_id' && appointment.patient_identifier_hash ? appointment.patient_identifier_hash : hash;
        [row] = await db.query('SELECT * FROM kiosk_patients WHERE identifier_hash=?', [useIdHash]);
        if (!row) {
          const id = crypto.randomUUID();
          const citizenId = appointment.patient_identifier_type === 'national_id' && appointment.patient_identifier_encrypted
            ? decryptIdentifier('national_id', appointment.patient_identifier_encrypted) : '';
          const profile = { first: appointment.patient_name, last: '', phone: appointment.phone || rawKey, citizenId };
          await db.query('INSERT INTO kiosk_patients (id,identifier_hash,profile_encrypted) VALUES (?,?,?) ON DUPLICATE KEY UPDATE identifier_hash=VALUES(identifier_hash)', [id, useIdHash, seal('kiosk_profile:' + id, profile)]);
          [row] = await db.query('SELECT * FROM kiosk_patients WHERE identifier_hash=?', [useIdHash]);
        }
      }
    }
    if (!row && !isPhone) {
      const [appointment] = await db.query("SELECT patient_name,patient_identifier_encrypted,phone FROM appointments WHERE patient_identifier_type='national_id' AND patient_identifier_hash=? ORDER BY id DESC LIMIT 1", [hash]);
      if (appointment) {
        const id = crypto.randomUUID(), profile = { first: appointment.patient_name, last: '', phone: appointment.phone, citizenId: decryptIdentifier('national_id', appointment.patient_identifier_encrypted) };
        await db.query('INSERT INTO kiosk_patients (id,identifier_hash,profile_encrypted) VALUES (?,?,?) ON DUPLICATE KEY UPDATE identifier_hash=VALUES(identifier_hash)', [id, hash, seal('kiosk_profile:' + id, profile)]);
        [row] = await db.query('SELECT * FROM kiosk_patients WHERE identifier_hash=?', [hash]);
      }
    }
    let fallbackPhone = '';
    if (row) {
      const cardFirst = typeof req.body?.cardName?.first === 'string' ? req.body.cardName.first.trim() : '';
      const cardLast = typeof req.body?.cardName?.last === 'string' ? req.body.cardName.last.trim() : '';
      if (cardFirst && cardFirst.length <= 80 && cardLast.length <= 80 && !/[\x00-\x1f]/.test(cardFirst + cardLast)) {
        const currentProfile = open('kiosk_profile:' + row.id, row.profile_encrypted);
        if (currentProfile.first !== cardFirst || currentProfile.last !== cardLast) {
          currentProfile.first = cardFirst;
          currentProfile.last = cardLast;
          const sealed = seal('kiosk_profile:' + row.id, currentProfile);
          await db.query('UPDATE kiosk_patients SET profile_encrypted=? WHERE id=?', [sealed, row.id]);
          row.profile_encrypted = sealed;
        }
      }
      const [latestAppt] = await db.query("SELECT phone FROM appointments WHERE patient_identifier_type='national_id' AND patient_identifier_hash=? AND phone<>'' ORDER BY id DESC LIMIT 1", [row.identifier_hash]);
      fallbackPhone = latestAppt?.phone || '';
    }
    res.json({ patient: row ? patient(req, row, fallbackPhone) : null });
  }));
  router.post('/patients/phone', requireKioskPermission('checkin'), connected(async (req, res, db) => {
    const rawPhone = typeof req.body?.phone === 'string' ? req.body.phone.trim() : '';
    if (rawPhone && !/^0\d{8,9}$/.test(rawPhone)) throw fail(400, 'INVALID_PHONE', 'กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก (ขึ้นต้นด้วย 0)');
    const { row, profile } = await resolve(req, db);
    profile.phone = rawPhone;
    const sealed = seal('kiosk_profile:' + row.id, profile);
    await db.beginTransaction();
    try {
      await db.query('UPDATE kiosk_patients SET profile_encrypted=? WHERE id=?', [sealed, row.id]);
      if (profile.citizenId && rawPhone) {
        await db.query("UPDATE appointments SET phone=? WHERE patient_identifier_type='national_id' AND patient_identifier_hash=? AND appointment_date>=CURRENT_DATE", [rawPhone, row.identifier_hash]);
      }
      await db.query('INSERT INTO system_audit_logs (actor,action,target_type,target_id,details) VALUES (?,?,?,?,?)', [`kiosk:${req.kiosk.id}`, 'kiosk_phone_updated', 'kiosk_patient', row.id, rawPhone ? 'Updated patient contact phone' : 'Cleared patient contact phone']);
      await db.commit();
    } catch (error) { await db.rollback(); throw error; }
    res.json({ ok: true, phone: rawPhone });
  }));
  router.post('/appointments/lookup', requireKioskPermission('checkin'), connected(async (req, res, db) => {
    const scope = req.body?.scope ?? 'today';
    if (!['today', 'upcoming'].includes(scope)) throw fail(400, 'INVALID_SCOPE', 'ช่วงเวลาค้นหานัดไม่ถูกต้อง');
    const { row, profile } = await resolve(req, db), settings = await getSystemSettings(db);
    const byNationalId = Boolean(profile.citizenId);
    const whereClause = byNationalId ? "a.patient_identifier_type='national_id' AND a.patient_identifier_hash=?" : 'a.phone=?';
    const whereParam = byNationalId ? row.identifier_hash : profile.phone;
    const rows = await db.query(`SELECT a.id appointmentId,a.queue_number queueNumber,a.status,d.name department,d.code departmentCode,
      DATE_FORMAT(a.appointment_date,'%Y-%m-%d') date,TIME_FORMAT(a.appointment_time,'%H:%i') time,
      (a.appointment_date=CURRENT_DATE) isToday,
      TIMESTAMPDIFF(MINUTE,NOW(),TIMESTAMP(a.appointment_date,a.appointment_time)) minutesUntil
      FROM appointments a JOIN departments d ON d.id=a.department_id WHERE ${whereClause} AND a.appointment_date${scope === 'upcoming' ? '>=' : '='}CURRENT_DATE
      AND (a.status IN ('confirmed','checked_in') OR (a.appointment_date=CURRENT_DATE AND a.status IN ('in_exam','completed')))
      ORDER BY a.appointment_date,a.appointment_time,a.id LIMIT 50`, [whereParam]);
    res.json({ rows: rows.map(row => ({ ...row, isToday: Boolean(row.isToday), canCheckIn: Boolean(row.isToday) && settings.checkinEnabled && (row.status === 'checked_in' || (row.status === 'confirmed' && Number(row.minutesUntil) <= settings.checkinEarlyMinutes)), alreadyCheckedIn: row.status === 'checked_in' })) });
  }));
  router.post('/visit-requests', requireKioskPermission('book'), connected(async (req, res, db) => {
    const input = req.body?.reason;
    if (typeof input !== 'string' || !input.trim() || input.trim().length > 500 || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(input)) throw fail(400, 'INVALID_VISIT_REASON', 'กรุณาระบุเหตุผลที่มาโรงพยาบาลหรืออาการ ไม่เกิน 500 ตัวอักษร');
    const rawCode = req.body?.departmentCode;
    const requestedCode = rawCode == null || rawCode === '' ? null : (typeof rawCode === 'string' && /^[A-Z0-9_-]{2,10}$/.test(rawCode.trim().toUpperCase()) ? rawCode.trim().toUpperCase() : undefined);
    if (requestedCode === undefined) throw fail(400, 'INVALID_DEPARTMENT', 'รหัสแผนกไม่ถูกต้อง');
    const reason = input.trim().replace(/\s+/g, ' '), { row, profile } = await resolve(req, db);
    try {
      await db.beginTransaction();
      let department = null;
      const systemSettings = await getSystemSettings(db);
      if (requestedCode && requestedCode !== 'ER' && systemSettings.kioskAutoQueue) {
        // Lock the department first to match public booking and staff assignment lock order.
        [department] = await db.query('SELECT id,name,code FROM departments WHERE code=? LIMIT 1 FOR UPDATE', [requestedCode]);
      }
      await db.query('SELECT id FROM kiosk_patients WHERE id=? FOR UPDATE', [row.id]);
      const [clock] = await db.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today,TIME_FORMAT(CURTIME(),'%H:%i:%s') time");
      const existing = await db.query("SELECT id FROM appointments WHERE patient_identifier_type='national_id' AND patient_identifier_hash=? AND appointment_date=? AND status<>'cancelled' FOR UPDATE", [row.identifier_hash, clock.today]);
      if (existing.length) throw fail(409, 'APPOINTMENT_EXISTS', 'พบนัดหมายหรือคิวของวันนี้แล้ว กรุณากลับไปตรวจนัดหมาย หรือติดต่อเจ้าหน้าที่');
      const [previous] = await db.query('SELECT id,appointment_id FROM kiosk_visit_requests WHERE patient_id=? AND visit_date=? FOR UPDATE', [row.id, clock.today]);
      if (previous?.appointment_id) throw fail(409, 'VISIT_ALREADY_ASSIGNED', 'เจ้าหน้าที่จัดคิวรายการนี้แล้ว กรุณาติดต่อเจ้าหน้าที่');
      const id = previous?.id || crypto.randomUUID();
      const encrypted = seal('kiosk_visit:' + id, { reason });
      if (department) {
        const identifier = encryptIdentifier(parsePatientIdentifier('national_id', profile.citizenId, { checkDigit: false }));
        const queues = await db.query('SELECT queue_number FROM appointments WHERE department_id=? AND appointment_date=? FOR UPDATE', [department.id, clock.today]);
        const queueNumber = String(queues.reduce((max, item) => /^\d+$/.test(item.queue_number) ? Math.max(max, Number(item.queue_number)) : max, 0) + 1).padStart(3, '0');
        const inserted = await db.query(`INSERT INTO appointments (queue_number,department_id,patient_name,patient_identifier_type,patient_identifier_encrypted,patient_identifier_hash,patient_identifier_last4,symptoms,phone,appointment_date,appointment_time,status,checked_in_at)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,'checked_in',NOW())`, [queueNumber, department.id, `${profile.first} ${profile.last}`.trim(), identifier.type, identifier.encrypted, identifier.hash, identifier.last4, reason, profile.phone || '', clock.today, clock.time]);
        if (previous) await db.query('UPDATE kiosk_visit_requests SET reason_encrypted=?,appointment_id=? WHERE id=?', [encrypted, inserted.insertId, id]);
        else await db.query('INSERT INTO kiosk_visit_requests (id,patient_id,visit_date,reason_encrypted,appointment_id) VALUES (?,?,?,?,?)', [id, row.id, clock.today, encrypted, inserted.insertId]);
        await db.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [inserted.insertId, 'kiosk_walkin_assigned', null, 'checked_in', `kiosk:${req.kiosk.id}`]);
        await db.query('INSERT INTO system_audit_logs (actor,action,target_type,target_id,details) VALUES (?,?,?,?,?)', [`kiosk:${req.kiosk.id}`, 'kiosk_walkin_assigned', 'appointment', String(inserted.insertId), `department=${department.code}; queue=${queueNumber}`]);
        await db.commit();
        publishQueueEvent?.('appointment_created');
        return res.set('Cache-Control', 'no-store').status(201).json({
          visitRequestId: id, status: 'checked_in', date: clock.today, time: clock.time.slice(0, 5),
          appointmentId: inserted.insertId, queueNumber, department: { id: department.id, code: department.code, name: department.name }
        });
      }
      if (previous) await db.query('UPDATE kiosk_visit_requests SET reason_encrypted=? WHERE id=?', [encrypted, id]);
      else await db.query('INSERT INTO kiosk_visit_requests (id,patient_id,visit_date,reason_encrypted) VALUES (?,?,?,?)', [id, row.id, clock.today, encrypted]);
      await db.query('INSERT INTO system_audit_logs (actor,action,target_type,target_id,details) VALUES (?,?,?,?,?)', [`kiosk:${req.kiosk.id}`, previous ? 'kiosk_visit_updated' : 'kiosk_visit_requested', 'kiosk_visit', id, 'Patient-reported reason; pending staff assignment']);
      await db.commit(); res.set('Cache-Control','no-store').status(previous ? 200 : 201).json({ visitRequestId: id, status: 'waiting_for_staff', date: clock.today });
    } catch (error) { await db.rollback(); throw error; }
  }));
  router.post('/availability', requireKioskPermission('book'), connected(async (req, res, db) => {
    await resolve(req, db);
    const code = departmentMap[req.body?.departmentCode];
    if (!triageApproved || !code) throw fail(403, 'SERVICE_NOT_CONFIGURED', 'จุดบริการนี้ยังไม่เปิดรับจองผ่านตู้ กรุณาติดต่อเจ้าหน้าที่');
    const [department] = await db.query('SELECT id,name,code FROM departments WHERE code=? AND is_active=1', [code]);
    if (!department) throw fail(404, 'DEPARTMENT_UNAVAILABLE', 'แผนกยังไม่เปิดรับจอง');
    const [clock] = await db.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today,TIME_FORMAT(CURTIME(),'%H:%i') time");
    const settings = await getBookingSettings(db, department.id);
    const holidays = getHospitalHolidays ? await getHospitalHolidays(db) : [];
    const rows = await db.query("SELECT TIME_FORMAT(appointment_time,'%H:%i') time,COUNT(*) booked FROM appointments WHERE department_id=? AND appointment_date=? AND status<>'cancelled' GROUP BY appointment_time", [department.id, clock.today]);
    const counts = new Map(rows.map(row => [row.time, Number(row.booked)]));
    const slots = settings.bookingEnabled && bookingDateAllowed(settings, clock.today, clock.today, holidays) ? slotsFromSettings(settings).filter(slot => slot.value >= clock.time).map(slot => ({ ...slot, available: Math.max(0, settings.slotCapacity - (counts.get(slot.value) || 0)) })) : [];
    res.json({ department, date: clock.today, slots });
  }));
  router.post('/appointments', requireKioskPermission('book'), connected(async (req, res, db, release) => {
    const { profile } = await resolve(req, db), body = req.body, code = departmentMap[body.departmentCode];
    if (!triageApproved || !code) throw fail(403, 'SERVICE_NOT_CONFIGURED', 'จุดบริการนี้ยังไม่เปิดรับจองผ่านตู้');
    const [department] = await db.query('SELECT name FROM departments WHERE code=? AND is_active=1', [code]);
    if (!department) throw fail(404, 'DEPARTMENT_UNAVAILABLE', 'ไม่พบแผนกที่เปิดรับจอง');
    const [clock] = await db.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today,TIME_FORMAT(CURTIME(),'%H:%i') time");
    if (body.date !== clock.today || typeof body.time !== 'string' || body.time < clock.time) throw fail(400, 'INVALID_SCHEDULE', 'กรุณาเลือกเวลาว่างของวันนี้');
    req.body = { department: department.name, date: body.date, time: body.time, patientName: `${profile.first} ${profile.last}`.trim(), phone: profile.phone, patientIdentifierType: 'national_id', patientIdentifier: profile.citizenId, symptoms: body.symptoms };
    // Release before shared handlers acquire another connection (pool size is 5).
    release();
    return bookAppointment(req, res);
  }));
  router.post('/check-ins', requireKioskPermission('checkin'), connected(async (req, res, db, release) => {
    const { profile } = await resolve(req, db), body = req.body;
    if (!Number.isSafeInteger(body.appointmentId) || body.appointmentId < 1) throw fail(400, 'INVALID_CHECK_IN', 'กรุณาเลือกนัดหมาย');
    req.body = { ...(profile.citizenId ? { nationalId: profile.citizenId } : { phone: profile.phone }), appointmentId: body.appointmentId, latitude: body.latitude, longitude: body.longitude, accuracy: body.accuracy };
    release();
    return checkIn(req, res);
  }));
  return router;
}
