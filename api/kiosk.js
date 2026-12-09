import express from 'express';
import { requireKiosk, requireKioskPermission } from './kiosk-auth.js';
import { createRateLimiter } from './rate-limit.js';
import { parsePatientIdentifier, identifierHash } from './patient-identifiers.js';
import { createRegistrationRouter } from './kiosk-registration.js';

export const kioskTicket = ({ queueNumber, department, departmentCode, date, time, status }) => ({
  queueNumber, department: { code: departmentCode, name: department }, appointmentDate: date,
  appointmentTime: String(time).slice(0, 5), status, issuedAt: new Date().toISOString(), timezone: 'Asia/Bangkok'
});

export function createKioskRouter({ pool, getBookingSettings, getHospitalHolidays, getSystemSettings, slotsFromSettings, bookingDateAllowed, bookAppointment, checkIn, queueDisplay, publishQueueEvent }) {
  const router = express.Router();
  router.use(requireKiosk());
  router.use(createRateLimiter({ name: 'kiosk-device', limit: process.env.KIOSK_RATE_LIMIT || 120, windowMs: 60000, key: req => req.kiosk.id }));
  let departmentMap = {};
  try {
    const configured = JSON.parse(process.env.KIOSK_DEPARTMENT_MAP || '{}');
    if (!configured || Array.isArray(configured) || typeof configured !== 'object' || Object.entries(configured).some(([key, value]) => !['OPD','RX','PT','TH'].includes(key) || typeof value !== 'string' || !/^[A-Z0-9_-]{2,10}$/.test(value))) throw new Error('Invalid map');
    departmentMap = configured;
  } catch { console.error('Invalid KIOSK_DEPARTMENT_MAP: registration booking disabled'); }
  router.use('/registration', createRegistrationRouter({ pool, getBookingSettings, getHospitalHolidays, getSystemSettings, slotsFromSettings, bookingDateAllowed, bookAppointment, checkIn, publishQueueEvent, departmentMap, triageApproved: process.env.KIOSK_TRIAGE_APPROVED === '1' }));
  const read = requireKioskPermission('read');
  // Express 4 does not forward rejected promises from async handlers automatically.
  const safe = handler => (req, res, next) => Promise.resolve(handler(req, res, next)).catch(error => {
    console.error('Kiosk API failed:', error.code || error.name);
    if (!res.headersSent) res.status(500).json({ code: 'KIOSK_INTERNAL_ERROR', error: 'ทำรายการไม่สำเร็จ กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่' });
  });
  const withConnection = handler => safe(async (req, res) => {
    const connection = await pool.getConnection();
    try { await handler(req, res, connection); } finally { connection.release(); }
  });
  router.get('/status', read, withConnection(async (req, res, connection) => {
    await connection.query('SELECT 1');
    res.json({ ok: true, apiVersion: '1', device: req.kiosk, serverTime: new Date().toISOString(), timezone: 'Asia/Bangkok' });
  }));
  router.get('/departments', read, withConnection(async (_req, res, connection) => {
    const rows = await connection.query('SELECT id,name,code FROM departments WHERE is_active=1 ORDER BY name');
    res.json({ rows });
  }));
  router.get('/queue', read, safe(async (req, res) => {
    const code = req.query.departmentCode;
    if (typeof code !== 'string' || !/^[A-Z0-9_-]{2,10}$/.test(code)) return res.status(400).json({ code: 'INVALID_DEPARTMENT', error: 'กรุณาระบุรหัสแผนก' });
    req.query.department = code;
    return queueDisplay(req, res);
  }));
  router.get('/availability', read, withConnection(async (req, res, connection) => {
    const code = req.query.departmentCode, date = req.query.date;
    if (typeof code !== 'string' || !/^[A-Z0-9_-]{2,10}$/.test(code) || typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ code: 'INVALID_SCHEDULE', error: 'กรุณาระบุรหัสแผนกและวันที่ให้ถูกต้อง' });
    const [department] = await connection.query('SELECT id,name,code FROM departments WHERE code=? AND is_active=1', [code]);
    if (!department) return res.status(404).json({ code: 'DEPARTMENT_UNAVAILABLE', error: 'ไม่พบแผนกที่เปิดรับจอง' });
    const settings = await getBookingSettings(connection, department.id);
    const holidays = getHospitalHolidays ? await getHospitalHolidays(connection) : [];
    const [clock] = await connection.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today");
    const system = await getSystemSettings(connection);
    if (!settings.bookingEnabled || !bookingDateAllowed(settings, date, clock.today, holidays)) return res.json({ department, date, closed: true, capacity: settings.slotCapacity, slots: [], settings });
    const rows = await connection.query("SELECT TIME_FORMAT(appointment_time,'%H:%i') time,COUNT(*) booked FROM appointments WHERE department_id=? AND appointment_date=? AND status<>'cancelled' GROUP BY appointment_time", [department.id, date]);
    const counts = new Map(rows.map(row => [row.time, Number(row.booked)]));
    res.json({ department, date, closed: false, capacity: settings.slotCapacity, slots: slotsFromSettings(settings).map(slot => ({ ...slot, available: Math.max(0, settings.slotCapacity - (counts.get(slot.value) || 0)) })), settings, hospitalName: system.hospitalName });
  }));
  router.post('/appointments', requireKioskPermission('book'), safe(async (req, res) => {
    const body = req.body || {}, code = body.departmentCode;
    if (typeof code !== 'string' || !/^[A-Z0-9_-]{2,10}$/.test(code) || typeof body.nationalId !== 'string' || typeof body.patientName !== 'string' || typeof body.symptoms !== 'string') return res.status(400).json({ code: 'INVALID_BOOKING', error: 'กรุณาระบุรหัสแผนก ชื่อผู้ป่วย เลขบัตร และอาการให้ครบ' });
    const connection = await pool.getConnection();
    let department;
    try { [department] = await connection.query('SELECT name FROM departments WHERE code=? AND is_active=1', [code]); }
    finally { connection.release(); }
    if (!department) return res.status(404).json({ code: 'DEPARTMENT_UNAVAILABLE', error: 'ไม่พบแผนกที่เปิดรับจอง' });
    req.body = { department: department.name, date: body.date, time: body.time, patientName: body.patientName, symptoms: body.symptoms, phone: body.phone, patientIdentifierType: 'national_id', patientIdentifier: body.nationalId };
    return bookAppointment(req, res);
  }));
  router.post('/appointments/lookup', requireKioskPermission('checkin'), withConnection(async (req, res, connection) => {
    let hash;
    try {
      const identifier = parsePatientIdentifier('national_id', req.body?.nationalId, { checkDigit: false });
      hash = identifierHash(identifier);
    } catch (error) { return res.status(error.status || 400).json({ code: 'INVALID_IDENTIFIER', error: error.message }); }
    const system = await getSystemSettings(connection);
    const rows = await connection.query(`SELECT a.id,a.queue_number,a.status,DATE_FORMAT(a.appointment_date,'%Y-%m-%d') date,TIME_FORMAT(a.appointment_time,'%H:%i') time,d.code department_code,d.name department,
      TIMESTAMPDIFF(MINUTE,NOW(),TIMESTAMP(a.appointment_date,a.appointment_time)) minutes_until
      FROM appointments a JOIN departments d ON d.id=a.department_id
      WHERE a.patient_identifier_type='national_id' AND a.patient_identifier_hash=? AND a.appointment_date=CURRENT_DATE AND a.status IN ('confirmed','checked_in') ORDER BY a.appointment_time,a.id`, [hash]);
    res.json({ rows: rows.map(row => ({ appointmentId: row.id, queueNumber: row.queue_number, department: { code: row.department_code, name: row.department }, date: row.date, time: row.time, status: row.status, canCheckIn: system.checkinEnabled && (row.status === 'checked_in' || Number(row.minutes_until) <= system.checkinEarlyMinutes), alreadyCheckedIn: row.status === 'checked_in' })) });
  }));
  router.post('/check-ins', requireKioskPermission('checkin'), safe(async (req, res) => {
    // Time checks always apply. Location exemption requires explicit server-side
    // device policy; caller-supplied flags and an ordinary device key cannot bypass it.
    if (typeof req.body?.nationalId !== 'string' || !Number.isSafeInteger(req.body?.appointmentId) || req.body.appointmentId < 1) return res.status(400).json({ code: 'INVALID_CHECK_IN', error: 'กรุณาระบุเลขบัตรและ appointmentId จากการค้นหา' });
    return checkIn(req, res);
  }));
  router.use((_req, res) => res.status(404).json({ code: 'KIOSK_ROUTE_NOT_FOUND', error: 'ไม่พบ API ที่ระบุ' }));
  return router;
}
