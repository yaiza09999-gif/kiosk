import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import mariadb from 'mariadb';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { parsePatientIdentifier, encryptIdentifier, decryptIdentifier, maskedIdentifier, identifierLabels, identifierHash } from './patient-identifiers.js';
import { clientAddress, createRateLimiter } from './rate-limit.js';
import { createKioskRouter, kioskTicket } from './kiosk.js';
import { requireKiosk, requireKioskPermission, readKioskRegistry, kioskRegistryPath, validKioskId } from './kiosk-auth.js';
import { createBackupManager } from './backup.mjs';
import { KIOSK_QUIZ_SETTING_KEY, DEFAULT_KIOSK_QUIZ, validateKioskQuizTree, loadKioskQuizFromDb } from './kiosk-quiz-defaults.js';

const app = express();
const mediaDirectory = path.resolve(import.meta.dirname, '../.local/media');
const voiceCacheDirectory = path.resolve(import.meta.dirname, '../.local/voice-cache');
const pool = mariadb.createPool({ host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306), user: process.env.DB_USER, password: process.env.DB_PASSWORD, database: process.env.DB_NAME, connectionLimit: 5, dateStrings: true, bigIntAsNumber: true, insertIdAsNumber: true });
app.use(helmet());
app.use(cors({ origin: process.env.WEB_ORIGIN?.split(',') || false }));
const json20k = express.json({ limit: '20kb' });
const json80k = express.json({ limit: '80kb' });
app.use((req, res, next) => (req.path === '/api/admin/kiosk-quiz' ? json80k : json20k)(req, res, next));

const loginWindowMs = (Number(process.env.LOGIN_RATE_WINDOW_MINUTES) || 15) * 60_000;
const loginIpLimiter = createRateLimiter({ name: 'login-ip', limit: process.env.LOGIN_IP_RATE_LIMIT || 20, windowMs: loginWindowMs });
const loginAccountLimiter = createRateLimiter({
  name: 'login-account', limit: process.env.LOGIN_RATE_LIMIT || 5, windowMs: loginWindowMs,
  key: req => String(req.body?.username || '').trim().toLowerCase() || 'unknown'
});
const bookingLimiter = createRateLimiter({ name: 'booking', limit: process.env.BOOKING_RATE_LIMIT || 10, windowMs: 15 * 60_000 });
const checkinLimiter = createRateLimiter({ name: 'checkin', limit: process.env.CHECKIN_RATE_LIMIT || 20, windowMs: 5 * 60_000 });

// Queue events carry no patient data. They only tell open screens to fetch the
// latest authorized/public view, avoiding stale dashboards between poll cycles.
const queueEventClients = new Set();
const maxQueueEventClients = Math.max(10, Number(process.env.MAX_QUEUE_EVENT_CLIENTS) || 200);
let queueEventVersion = 0;
const publishQueueEvent = (reason = 'queue_updated') => {
  const payload = JSON.stringify({ version: ++queueEventVersion, reason, updatedAt: new Date().toISOString() });
  for (const client of [...queueEventClients]) {
    if (client.writableEnded || client.destroyed) { queueEventClients.delete(client); continue; }
    try { client.write(`event: queue-update\ndata: ${payload}\n\n`); }
    catch { queueEventClients.delete(client); client.destroy(); }
  }
};

app.get('/api/queue-events', (req, res) => {
  if (queueEventClients.size >= maxQueueEventClients) {
    return res.status(503).json({ error: 'มีการเชื่อมต่อหน้าจอคิวพร้อมกันมากเกินไป กรุณาลองใหม่ภายหลัง' });
  }
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  res.write(`event: connected\ndata: ${JSON.stringify({ version: queueEventVersion })}\n\n`);
  const cleanup = () => { clearInterval(heartbeat); queueEventClients.delete(res); };
  const heartbeat = setInterval(() => {
    if (res.writableEnded || res.destroyed) return cleanup();
    try { res.write(': keep-alive\n\n'); } catch { cleanup(); res.destroy(); }
  }, 20000);
  queueEventClients.add(res);
  req.on('close', cleanup);
});

const validStatuses = new Set(['confirmed', 'checked_in', 'in_exam', 'completed', 'cancelled']);
const scrypt = promisify(crypto.scrypt);
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const verifyPassword = async (password, stored) => {
  const [algorithm, salt, expected] = String(stored).split(':');
  if (algorithm !== 'scrypt' || !salt || !expected) return false;
  const actual = Buffer.from(await scrypt(password, salt, 64));
  const expectedBuffer = Buffer.from(expected, 'hex');
  return actual.length === expectedBuffer.length && crypto.timingSafeEqual(actual, expectedBuffer);
};
const hashPassword = async password => {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = Buffer.from(await scrypt(password, salt, 64)).toString('hex');
  return `scrypt:${salt}:${derived}`;
};
const toRadians = degrees => degrees * Math.PI / 180;
const distanceMeters = (lat1, lon1, lat2, lon2) => {
  const dLat = toRadians(lat2 - lat1), dLon = toRadians(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLon / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};
const requireAdmin = async (req, res, next) => {
  const token = req.get('authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return res.status(401).json({ error: 'กรุณาเข้าสู่ระบบ' });
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query(
      `SELECT u.id,u.username,u.display_name,u.role,u.department_id,d.name department_name,d.code department_code FROM admin_sessions s JOIN admin_users u ON u.id=s.admin_user_id LEFT JOIN departments d ON d.id=u.department_id
       WHERE s.token_hash=? AND s.expires_at>NOW() AND u.is_active=1 LIMIT 1`, [sha256(token)]
    );
    if (!rows.length) return res.status(401).json({ error: 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่' });
    req.admin = rows[0]; next();
  } catch (error) { console.error(error); res.status(500).json({ error: 'ตรวจสอบสิทธิ์ไม่สำเร็จ' }); }
  finally { connection?.release(); }
};
const requireRoles = (...roles) => (req, res, next) => roles.includes(req.admin.role) ? next() : res.status(403).json({ error: 'บัญชีนี้ไม่มีสิทธิ์ดำเนินการ' });
const scopeDepartment = (required = false) => (req, res, next) => {
  const requested = req.method === 'GET' ? req.query.departmentId : req.body?.departmentId;
  const hasSelection = requested !== undefined && requested !== null && requested !== '';
  if (hasSelection && (!['string', 'number'].includes(typeof requested) || !/^[1-9]\d*$/.test(String(requested)) || !Number.isSafeInteger(Number(requested)))) {
    return res.status(400).json({ error: 'แผนกที่เลือกไม่ถูกต้อง' });
  }
  const selectedId = hasSelection ? Number(requested) : null;
  if (req.admin.role === 'clinic') {
    const assignedId = Number(req.admin.department_id);
    if (!assignedId || (selectedId && selectedId !== assignedId)) return res.status(403).json({ error: 'ไม่สามารถจัดการคิวของแผนกอื่นได้' });
    req.queueDepartmentId = assignedId;
  } else {
    if (required && !selectedId) return res.status(400).json({ error: 'กรุณาเลือกแผนกก่อนเรียกคิวถัดไป' });
    req.queueDepartmentId = selectedId;
  }
  next();
};
const writeAudit = (connection, admin, action, targetType, targetId, details = '') => connection.query(
  'INSERT INTO system_audit_logs (admin_user_id,actor,action,target_type,target_id,details) VALUES (?,?,?,?,?,?)',
  [admin?.id || null, admin?.username || 'system', action, targetType, targetId == null ? null : String(targetId), String(details).slice(0, 500)]
);
const defaultSlotCapacity = () => Math.min(Math.max(Number(process.env.SLOT_CAPACITY) || 10, 1), 100);
const getSlotCapacity = async connection => {
  const rows = await connection.query("SELECT setting_value FROM system_settings WHERE setting_key='slot_capacity' LIMIT 1");
  const configured = Number(rows[0]?.setting_value);
  return Number.isInteger(configured) && configured >= 1 && configured <= 100 ? configured : defaultSlotCapacity();
};
const bookingDefaults = { bookingEnabled: true, slotCapacity: 10, startTime: '08:00', endTime: '12:00', breakStart: '', breakEnd: '', slotMinutes: 20, daysAhead: 10, weekdays: [1, 2, 3, 4, 5] };
const validTime = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const validCalendarDate = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value + 'T00:00:00Z')) && new Date(value + 'T00:00:00Z').toISOString().slice(0, 10) === value;
const getHospitalHolidays = async connection => {
  const rows = await connection.query("SELECT setting_value FROM system_settings WHERE setting_key='hospital_holidays' LIMIT 1");
  try {
    const parsed = JSON.parse(rows[0]?.setting_value || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(item => item && validCalendarDate(item.date) && typeof item.name === 'string' && item.name.trim())
      .map(item => ({ date: item.date, name: item.name.trim().slice(0, 120) }))
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch { return []; }
};
const getBookingSettings = async (connection, departmentId = null) => {
  const rows = await connection.query("SELECT setting_key,setting_value FROM system_settings WHERE setting_key IN ('booking_enabled','slot_capacity','booking_start_time','booking_end_time','booking_break_start','booking_break_end','booking_slot_minutes','booking_days_ahead','booking_weekdays')");
  const values = Object.fromEntries(rows.map(row => [row.setting_key, row.setting_value]));
  let weekdays; try { weekdays = JSON.parse(values.booking_weekdays || 'null'); } catch { weekdays = null; }
  const settings = {
    bookingEnabled: values.booking_enabled !== '0',
    slotCapacity: await getSlotCapacity(connection),
    startTime: validTime(values.booking_start_time) ? values.booking_start_time : bookingDefaults.startTime,
    endTime: validTime(values.booking_end_time) ? values.booking_end_time : bookingDefaults.endTime,
    breakStart: validTime(values.booking_break_start) && validTime(values.booking_break_end) ? values.booking_break_start : '',
    breakEnd: validTime(values.booking_break_start) && validTime(values.booking_break_end) ? values.booking_break_end : '',
    slotMinutes: [10, 15, 20, 30, 60].includes(Number(values.booking_slot_minutes)) ? Number(values.booking_slot_minutes) : bookingDefaults.slotMinutes,
    daysAhead: Number.isInteger(Number(values.booking_days_ahead)) && Number(values.booking_days_ahead) >= 1 && Number(values.booking_days_ahead) <= 60 ? Number(values.booking_days_ahead) : bookingDefaults.daysAhead,
    weekdays: Array.isArray(weekdays) && weekdays.length && weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) ? [...new Set(weekdays)] : bookingDefaults.weekdays
  };
  if (!departmentId) return settings;
  const departmentRows = await connection.query('SELECT setting_value FROM system_settings WHERE setting_key=? LIMIT 1', [`department_booking_${departmentId}`]);
  if (!departmentRows.length) return settings;
  try {
    const departmentSettings = JSON.parse(departmentRows[0].setting_value);
    const merged = { ...settings, ...departmentSettings };
    if (!validTime(merged.breakStart) || !validTime(merged.breakEnd)) { merged.breakStart = ''; merged.breakEnd = ''; }
    return merged;
  } catch { return settings; }
};
const minutesOf = value => Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
const slotsFromSettings = settings => {
  const slots = [], start = minutesOf(settings.startTime), end = minutesOf(settings.endTime);
  const hasBreak = validTime(settings.breakStart) && validTime(settings.breakEnd) && minutesOf(settings.breakStart) < minutesOf(settings.breakEnd);
  const breakStart = hasBreak ? minutesOf(settings.breakStart) : -1;
  const breakEnd = hasBreak ? minutesOf(settings.breakEnd) : -1;
  const format = minutes => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  for (let at = start; at + settings.slotMinutes <= end; at += settings.slotMinutes) {
    if (hasBreak && at < breakEnd && at + settings.slotMinutes > breakStart) continue;
    slots.push({ value: format(at), label: `${format(at)} – ${format(at + settings.slotMinutes)}` });
  }
  return slots;
};
const bookingDateAllowed = (settings, date, today, holidays = []) => {
  if (!validCalendarDate(date)) return false;
  if (Array.isArray(holidays) && holidays.some(item => (typeof item === 'string' ? item : item?.date) === date)) return false;
  const parsed = new Date(date + 'T00:00:00Z');
  const days = (parsed.getTime() - Date.parse(today + 'T00:00:00Z')) / 86400000;
  return days >= 0 && days < settings.daysAhead && settings.weekdays.includes(parsed.getUTCDay());
};
const getSystemSettings = async connection => {
  const rows = await connection.query("SELECT setting_key,setting_value FROM system_settings WHERE setting_key IN ('hospital_name','hospital_phone','booking_closed_message','max_patient_bookings','checkin_enabled','checkin_early_minutes','checkin_radius_meters','kiosk_auto_queue','display_announcement_repeats','display_announcement','display_video_delay_seconds')");
  const value = Object.fromEntries(rows.map(row => [row.setting_key, row.setting_value]));
  return {
    hospitalName: value.hospital_name || 'โรงพยาบาลจัตุรัส', hospitalPhone: value.hospital_phone || '044-851-200',
    bookingClosedMessage: value.booking_closed_message || 'ขณะนี้ปิดรับคิว',
    maxPatientBookings: Math.min(Math.max(Number(value.max_patient_bookings) || Number(process.env.MAX_BOOKINGS_PER_PATIENT_PER_DAY) || 3, 1), 20),
    checkinEnabled: value.checkin_enabled !== '0', checkinEarlyMinutes: Math.min(Math.max(Number(value.checkin_early_minutes ?? process.env.CHECKIN_EARLY_MINUTES ?? 60), 0), 720),
    checkinRadiusMeters: Math.min(Math.max(Number(value.checkin_radius_meters) || Number(process.env.CHECKIN_RADIUS_METERS) || 250, 25), 5000),
    kioskAutoQueue: value.kiosk_auto_queue !== '0',
    announcementRepeats: Math.min(Math.max(Number(value.display_announcement_repeats) || 1, 1), 3),
    displayAnnouncement: String(value.display_announcement || '').slice(0, 300),
    displayVideoDelaySeconds: Math.min(Math.max(Number(value.display_video_delay_seconds) || 12, 5), 120)
  };
};

app.get('/api/health', async (_req, res) => {
  let connection;
  try { connection = await pool.getConnection(); await connection.query('SELECT 1'); res.json({ ok: true, database: 'connected' }); }
  catch { res.status(503).json({ ok: false, error: 'database_unavailable' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/login', loginIpLimiter, loginAccountLimiter, async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const password = String(req.body.password || '');
  if (!username || !password) return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ใช้และรหัสผ่าน' });
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query('SELECT id,username,display_name,password_hash,role FROM admin_users WHERE username=? AND is_active=1 LIMIT 1', [username]);
    if (!rows.length || !(await verifyPassword(password, rows[0].password_hash))) return res.status(401).json({ error: 'ชื่อผู้ใช้หรือรหัสผ่านไม่ถูกต้อง' });
    const token = crypto.randomBytes(32).toString('base64url');
    const hours = Math.min(Math.max(Number(process.env.ADMIN_SESSION_HOURS) || 12, 1), 168);
    await connection.query('DELETE FROM admin_sessions WHERE expires_at<=NOW()');
    await connection.query('INSERT INTO admin_sessions (admin_user_id,token_hash,expires_at) VALUES (?,?,DATE_ADD(NOW(),INTERVAL ? HOUR))', [rows[0].id, sha256(token), hours]);
    await connection.query('UPDATE admin_users SET last_login_at=NOW() WHERE id=?', [rows[0].id]);
    loginIpLimiter.reset(req); loginAccountLimiter.reset(req);
    res.json({ token, user: { username: rows[0].username, displayName: rows[0].display_name, role: rows[0].role }, expiresInHours: hours });
  } catch (error) { console.error(error); res.status(500).json({ error: 'เข้าสู่ระบบไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/logout', requireAdmin, async (req, res) => {
  const token = req.get('authorization')?.replace(/^Bearer\s+/i, '');
  let connection;
  try { connection = await pool.getConnection(); await connection.query('DELETE FROM admin_sessions WHERE token_hash=?', [sha256(token)]); res.json({ ok: true }); }
  finally { connection?.release(); }
});

app.get('/api/availability', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const department = String(req.query.department || '').trim();
  const date = String(req.query.date || '');
  if (!department || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return res.status(400).json({ error: 'กรุณาเลือกแผนกและวันที่' });
  let connection;
  try {
    connection = await pool.getConnection();
    const departments = await connection.query('SELECT id FROM departments WHERE name=? AND is_active=1 LIMIT 1', [department]);
    if (!departments.length) return res.status(404).json({ error: 'ไม่พบแผนกที่เลือก' });
    const settings = await getBookingSettings(connection, departments[0].id);
    const holidays = await getHospitalHolidays(connection);
    const [clock] = await connection.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today");
    if (!settings.bookingEnabled || !bookingDateAllowed(settings, date, clock.today, holidays)) return res.json({ date, capacity: settings.slotCapacity, closed: true, slots: [] });
    const rows = await connection.query(`SELECT TIME_FORMAT(appointment_time,'%H:%i') time,COUNT(*) booked FROM appointments
      WHERE department_id=? AND appointment_date=? AND status<>'cancelled' GROUP BY appointment_time`, [departments[0].id, date]);
    const counts = new Map(rows.map(row => [row.time, Number(row.booked)]));
    const bookingSlots = slotsFromSettings(settings);
    res.json({ date, capacity: settings.slotCapacity, slots: bookingSlots.map(slot => ({ ...slot, available: Math.max(0, settings.slotCapacity - (counts.get(slot.value) || 0)) })) });
  } catch (error) { console.error(error); res.status(500).json({ error: 'ไม่สามารถตรวจสอบช่วงเวลาว่างได้' }); }
  finally { connection?.release(); }
});

const bookAppointment = async (req, res) => {
  if (!req.body || Array.isArray(req.body) || typeof req.body !== 'object') return res.status(400).json({ error: 'ข้อมูลการจองต้องเป็นข้อมูล JSON ที่ถูกต้อง' });
  const { department, date, time, patientName, phone } = req.body;
  if (typeof department !== 'string' || typeof date !== 'string' || typeof time !== 'string') return res.status(400).json({ error: 'กรุณาเลือกแผนก วันที่ และช่วงเวลาให้ถูกต้อง' });
  if (typeof patientName !== 'string') return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ป่วยเป็นข้อความ', field: 'patientName' });
  if (typeof req.body.symptoms !== 'string') return res.status(400).json({ error: 'กรุณากรอกอาการเบื้องต้นเป็นข้อความ', field: 'symptoms' });
  const symptoms = req.body.symptoms.trim();
  if (!department || !date || !time || !patientName || !symptoms) return res.status(400).json({ error: 'กรุณากรอกข้อมูลให้ครบ รวมถึงอาการเบื้องต้น' });
  if (symptoms.length > 500) return res.status(400).json({ error: 'อาการเบื้องต้นต้องไม่เกิน 500 ตัวอักษร' });
  const normalizedName = patientName.trim().replace(/\s+/g, ' ');
  if (!normalizedName || normalizedName.length > 180) return res.status(400).json({ error: 'กรุณากรอกชื่อผู้ป่วยไม่เกิน 180 ตัวอักษร' });
  let identifier;
  // Booking uses the same 13-digit format policy as kiosk registration.
  // This does not establish identity or change physical card-reader checks.
  try { identifier = encryptIdentifier(parsePatientIdentifier(req.body.patientIdentifierType, req.body.patientIdentifier, { checkDigit: false })); }
  catch (error) { return res.status(error.status || 500).json({ error: error.message, field: 'patientIdentifier' }); }
  // Current bookings use a national ID; retain phone support for older clients.
  if (phone != null && typeof phone !== 'string') return res.status(400).json({ error: 'กรุณากรอกหมายเลขโทรศัพท์ให้ถูกต้อง', field: 'phone' });
  const normalizedPhone = (phone || '').replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50)).replace(/[\s-]/g, '');
  if (normalizedPhone && !/^0\d{8,9}$/.test(normalizedPhone)) return res.status(400).json({ error: 'กรุณากรอกหมายเลขโทรศัพท์ให้ถูกต้อง', field: 'phone' });
  if (!normalizedPhone && identifier.type !== 'national_id') return res.status(400).json({ error: 'กรุณากรอกเลขบัตรประชาชนของผู้ป่วย 13 หลัก', field: 'patientIdentifier' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const systemSettings = await getSystemSettings(connection);
    const rows = await connection.query('SELECT id,code FROM departments WHERE name=? AND is_active=1 LIMIT 1 FOR UPDATE', [department]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนกที่เลือก' }); }
    if (identifier.type === 'national_id') {
      const maxPatientBookings = systemSettings.maxPatientBookings;
      const patientRows = await connection.query(`SELECT id FROM appointments WHERE patient_identifier_hash=? AND appointment_date=? AND status<>'cancelled' FOR UPDATE`, [identifier.hash, date]);
      if (patientRows.length >= maxPatientBookings) {
        await connection.rollback(); return res.status(409).json({ error: `หนึ่งเลขบัตรประชาชนจองได้ไม่เกิน ${maxPatientBookings} คิวต่อวัน` });
      }
    }
    if (normalizedPhone) {
      const maxDailyBookings = Math.max(1, Number(process.env.MAX_BOOKINGS_PER_PHONE_PER_DAY) || 3);
      const phoneRows = await connection.query(`SELECT id FROM appointments WHERE phone=? AND appointment_date=? AND status<>'cancelled' FOR UPDATE`, [normalizedPhone, date]);
      if (phoneRows.length >= maxDailyBookings) {
        await connection.rollback(); return res.status(409).json({ error: `หนึ่งเบอร์โทรจองได้ไม่เกิน ${maxDailyBookings} คิวต่อวัน` });
      }
    }
    const bookingSettings = await getBookingSettings(connection, rows[0].id), slotCapacity = bookingSettings.slotCapacity;
    if (!bookingSettings.bookingEnabled) { await connection.rollback(); return res.status(409).json({ error: systemSettings.bookingClosedMessage }); }
    const [clock] = await connection.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today");
    const holidays = await getHospitalHolidays(connection);
    if (!bookingDateAllowed(bookingSettings, date, clock.today, holidays)) {
      await connection.rollback(); return res.status(400).json({ error: 'วันที่เลือกเป็นวันหยุดหรืออยู่นอกวันให้บริการที่เปิดจอง', field: 'date' });
    }
    if (typeof time !== 'string' || !slotsFromSettings(bookingSettings).some(slot => slot.value === time)) {
      await connection.rollback(); return res.status(400).json({ error: 'กรุณาเลือกช่วงเวลาที่เปิดให้บริการ', field: 'time' });
    }
    const slotRows = await connection.query(
      `SELECT id,patient_name,phone,patient_identifier_hash FROM appointments WHERE department_id=? AND appointment_date=? AND appointment_time=? AND status<>'cancelled' FOR UPDATE`,
      [rows[0].id, date, time]
    );
    const duplicate = slotRows.some(row => identifier.hash && row.patient_identifier_hash
      ? identifier.hash === row.patient_identifier_hash
      : Boolean(normalizedPhone) && row.phone === normalizedPhone && String(row.patient_name).trim().replace(/\s+/g, ' ').toLowerCase() === normalizedName.toLowerCase());
    if (duplicate) { await connection.rollback(); return res.status(409).json({ error: 'ผู้ป่วยรายนี้จองแผนกและเวลาเดียวกันไว้แล้ว' }); }
    if (slotRows.length >= slotCapacity) {
      await connection.rollback();
      return res.status(409).json({ error: 'ช่วงเวลานี้คิวเต็มแล้ว กรุณาเลือกเวลาอื่น' });
    }
    const existingQueues = await connection.query('SELECT queue_number FROM appointments WHERE department_id=? AND appointment_date=? FOR UPDATE', [rows[0].id, date]);
    const nextNumber = existingQueues.reduce((highest, row) => {
      const queue = String(row.queue_number);
      return /^\d+$/.test(queue) ? Math.max(highest, Number(queue)) : highest;
    }, 0) + 1;
    const queueNumber = String(nextNumber).padStart(3, '0');
    const inserted = await connection.query('INSERT INTO appointments (queue_number,department_id,patient_name,patient_identifier_type,patient_identifier_encrypted,patient_identifier_hash,patient_identifier_last4,symptoms,phone,appointment_date,appointment_time) VALUES (?,?,?,?,?,?,?,?,?,?,?)', [queueNumber, rows[0].id, normalizedName, identifier.type, identifier.encrypted, identifier.hash, identifier.last4, symptoms, normalizedPhone, date, time]);
    if (req.kiosk) await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [inserted.insertId, 'kiosk_booked', null, 'confirmed', `kiosk:${req.kiosk.id}`]);
    await connection.commit(); publishQueueEvent('appointment_created');
    res.status(201).json({ queueNumber, status: 'confirmed', ...(req.kiosk ? { appointmentId: inserted.insertId, ticket: kioskTicket({ queueNumber, department, departmentCode: rows[0].code, date, time, status: 'confirmed' }) } : {}) });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'ไม่สามารถบันทึกคิวได้' }); }
  finally { connection?.release(); }
};
app.post('/api/appointments', bookingLimiter, bookAppointment);

const checkIn = async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const byNationalId = Object.hasOwn(req.body, 'nationalId');
  if (byNationalId && Object.hasOwn(req.body, 'phone')) return res.status(400).json({ error: 'กรุณาเลือกใช้เลขบัตรประชาชนหรือเบอร์โทรเพียงอย่างเดียว' });
  let lookupValue;
  if (byNationalId) {
    try { lookupValue = identifierHash(parsePatientIdentifier('national_id', req.body.nationalId, { checkDigit: !req.kiosk })); }
    catch (error) {
      return res.status(error.status || 500).json({
        error: error.status === 400 ? error.message : 'ระบบยังไม่พร้อมตรวจเลขบัตรประชาชน กรุณาติดต่อเจ้าหน้าที่',
        field: 'nationalId'
      });
    }
  } else {
    if (typeof req.body.phone !== 'string') return res.status(400).json({ error: 'กรุณากรอกเลขบัตรประชาชนหรือเบอร์โทรที่ใช้จองคิว', field: 'phone' });
    lookupValue = req.body.phone.replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50)).replace(/[\s-]/g, '');
    if (!/^0\d{8,9}$/.test(lookupValue)) return res.status(400).json({ error: 'กรุณากรอกเบอร์โทรให้ถูกต้อง', field: 'phone' });
  }
  const selection = req.body.appointmentId === undefined ? 0 : req.body.appointmentId;
  if (!['number', 'string'].includes(typeof selection) || !/^\d+$/.test(String(selection)) || !Number.isSafeInteger(Number(selection))) {
    return res.status(400).json({ error: 'รายการนัดหมายที่เลือกไม่ถูกต้อง' });
  }
  const appointmentId = Number(selection);
  const trustedDeviceCheckin = req.kiosk?.trustedCheckin === true && req.kiosk.permissions.includes('checkin');
  let { latitude, longitude, accuracy } = req.body;
  let settingsConnection, checkinSettings;
  try { settingsConnection = await pool.getConnection(); checkinSettings = await getSystemSettings(settingsConnection); }
  catch (error) { console.error(error); return res.status(500).json({ error: 'โหลดการตั้งค่าเช็กอินไม่สำเร็จ' }); }
  finally { settingsConnection?.release(); }
  if (!checkinSettings.checkinEnabled) return res.status(403).json({ error: 'ขณะนี้ปิดการเช็กอินที่ตู้ กรุณาติดต่อประชาสัมพันธ์' });
  const hospitalLat = Number(process.env.HOSPITAL_LATITUDE), hospitalLng = Number(process.env.HOSPITAL_LONGITUDE);
  const radius = checkinSettings.checkinRadiusMeters;
  const maxAccuracy = Math.max(25, Number(process.env.MAX_LOCATION_ACCURACY_METERS) || 150);
  const earlyMinutes = checkinSettings.checkinEarlyMinutes;
  let distance = null;
  if (trustedDeviceCheckin) {
    // Trust only server-registered device policy; never invent GPS measurements.
    latitude = longitude = accuracy = null;
  } else {
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude) || Math.abs(latitude) > 90 || Math.abs(longitude) > 180 || !Number.isFinite(accuracy) || accuracy < 0) {
    return res.status(400).json({ error: 'ข้อมูลตำแหน่งไม่ถูกต้อง กรุณาเปิด GPS และลองใหม่' });
  }
  if (!Number.isFinite(hospitalLat) || !Number.isFinite(hospitalLng)) return res.status(503).json({ error: 'ระบบยังไม่ได้ตั้งค่าพิกัดโรงพยาบาล' });
  if (accuracy > maxAccuracy) return res.status(422).json({ error: 'ตำแหน่งยังไม่แม่นยำ กรุณาเปิด GPS และลองใหม่ในพื้นที่โล่ง' });
  distance = distanceMeters(latitude, longitude, hospitalLat, hospitalLng);
  if (distance > radius) return res.status(403).json({ error: `ท่านอยู่นอกบริเวณโรงพยาบาล (ห่างประมาณ ${Math.round(distance)} เมตร)` });
  }
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const rows = await connection.query(`SELECT a.id,a.queue_number,a.patient_name,a.status,DATE_FORMAT(a.appointment_date,'%Y-%m-%d') appointment_date,TIME_FORMAT(a.appointment_time,'%H:%i') appointment_time,d.name department,d.code department_code,
      TIMESTAMPDIFF(MINUTE,NOW(),TIMESTAMP(a.appointment_date,a.appointment_time)) minutes_until
      FROM appointments a JOIN departments d ON d.id=a.department_id
      WHERE ${byNationalId ? "a.patient_identifier_type='national_id' AND a.patient_identifier_hash=?" : 'a.phone=?'} AND a.appointment_date=CURRENT_DATE AND ${req.kiosk ? "a.status IN ('confirmed','checked_in')" : "a.status='confirmed'"}
      ORDER BY a.appointment_time,a.id FOR UPDATE`, [lookupValue]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: byNationalId
        ? 'ไม่พบคิวรอแจ้งมาถึงของวันนี้จากเลขบัตรนี้ หากไม่ได้กรอกเลขบัตรตอนจอง ให้เลือกใช้เบอร์โทรที่จอง'
        : 'ไม่พบนัดหมายของวันนี้สำหรับเบอร์โทรศัพท์นี้' });
    }
    const eligibleRows = rows.filter(row => (req.kiosk && row.status === 'checked_in') || Number(row.minutes_until) <= earlyMinutes);
    if (!eligibleRows.length) {
      const nearest = rows.reduce((best, row) => Number(row.minutes_until) < Number(best.minutes_until) ? row : best);
      await connection.rollback();
      return res.status(409).json({ error: `ยังไม่ถึงเวลาเช็กอิน สามารถเช็กอินได้ก่อนเวลานัด ${earlyMinutes} นาที (นัดเวลา ${nearest.appointment_time} น.)` });
    }
    if (eligibleRows.length > 1 && !appointmentId) {
      await connection.rollback();
      return res.status(409).json({ code: 'MULTIPLE_APPOINTMENTS', appointments: eligibleRows.map(row => ({ id: row.id, queueNumber: row.queue_number, patientName: row.patient_name, department: row.department, time: row.appointment_time, status: row.status })) });
    }
    const selected = appointmentId ? eligibleRows.find(row => Number(row.id) === appointmentId) : eligibleRows[0];
    if (!selected) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบคิวที่เลือกสำหรับข้อมูลที่ระบุ' }); }
    const queueNumber = selected.queue_number;
    const ticket = req.kiosk ? kioskTicket({ queueNumber, department: selected.department, departmentCode: selected.department_code, date: selected.appointment_date, time: selected.appointment_time, status: 'checked_in' }) : null;
    if (req.kiosk && selected.status === 'checked_in') {
      await connection.commit(); return res.json({ appointmentId: selected.id, queueNumber, status: 'checked_in', alreadyCheckedIn: true, ticket });
    }
    await connection.query('UPDATE appointments SET status=?,checked_in_at=NOW(),check_in_latitude=?,check_in_longitude=?,check_in_accuracy_m=?,check_in_distance_m=? WHERE id=?', ['checked_in', latitude, longitude, accuracy, distance, selected.id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [selected.id, trustedDeviceCheckin ? 'kiosk_device_check_in' : req.kiosk ? 'kiosk_check_in' : 'geofence_check_in', selected.status, 'checked_in', req.kiosk ? `kiosk:${req.kiosk.id}` : 'patient_geofence']);
    await connection.commit(); publishQueueEvent('patient_checked_in');
    if (req.kiosk) return res.json({ appointmentId: selected.id, queueNumber, status: 'checked_in', alreadyCheckedIn: false, ticket });
    res.json({ queueNumber, status: 'checked_in', patientName: selected.patient_name, department: selected.department, appointmentTime: selected.appointment_time, distanceMeters: Math.round(distance), alreadyCheckedIn: false });
  } catch (error) {
    await connection?.rollback(); console.error('Check-in failed:', error.code || error.name); res.status(500).json({ error: 'ไม่สามารถเช็กอินได้ กรุณาติดต่อเจ้าหน้าที่' });
  } finally { connection?.release(); }
};
// Compatibility URL for installed kiosk software only; public clients cannot
// change arrival status even when they know an ID, appointment and GPS location.
app.post('/api/check-in', (req, res, next) => {
  res.set('Cache-Control', 'no-store');
  if (!req.get('X-Kiosk-Id') || !req.get('Authorization')) return res.status(403).json({ code: 'KIOSK_CHECKIN_REQUIRED', error: 'กรุณาแจ้งมาถึงที่ตู้ Kiosk ของโรงพยาบาล ไม่เปิดเช็กอินผ่านเว็บไซต์' });
  next();
}, requireKiosk(), requireKioskPermission('checkin'), checkinLimiter, checkIn);

app.get('/api/admin/dashboard', requireAdmin, scopeDepartment(), async (req, res) => {
  const rawDate = req.query.date;
  if (rawDate !== undefined && rawDate !== '') {
    if (typeof rawDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate) || !Number.isFinite(Date.parse(rawDate + 'T00:00:00Z')) || new Date(rawDate + 'T00:00:00Z').toISOString().slice(0, 10) !== rawDate) {
      return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง' });
    }
  }
  let connection;
  try {
    connection = await pool.getConnection();
    const date = rawDate || (await connection.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today"))[0].today;
    const scope = req.queueDepartmentId ? ' AND department_id=?' : '', scopeValues = req.queueDepartmentId ? [req.queueDepartmentId] : [];
    const [summary] = await connection.query(`SELECT COUNT(*) total, SUM(status='confirmed') confirmed, SUM(status='checked_in') checked_in, SUM(status='in_exam') in_exam, SUM(status='completed') completed, SUM(status='cancelled') cancelled FROM appointments WHERE appointment_date=?${scope}`, [date, ...scopeValues]);
    const departments = await connection.query(`SELECT d.id,d.name,d.code, COUNT(a.id) total FROM departments d LEFT JOIN appointments a ON a.department_id=d.id AND a.appointment_date=? AND a.status<>'cancelled' ${req.queueDepartmentId ? 'WHERE d.id=?' : ''} GROUP BY d.id,d.name,d.code ORDER BY total DESC,d.name`, [date, ...scopeValues]);
    res.json({ date, summary, departments });
  } catch (error) { console.error(error); res.status(500).json({ error: 'โหลดข้อมูลแดชบอร์ดไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/admin/new-registrations', requireAdmin, requireRoles('admin','reception'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const date = req.query.date;
  const rawPage = req.query.page ?? '1', limit = 100;
  if (typeof rawPage !== 'string' || !/^[1-9]\d*$/.test(rawPage) || !Number.isSafeInteger(Number(rawPage)) || Number(rawPage) > 1000000) return res.status(400).json({ error: 'หมายเลขหน้าไม่ถูกต้อง' });
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date) {
    return res.status(400).json({ error: 'กรุณาเลือกวันที่ลงทะเบียนให้ถูกต้อง' });
  }
  let connection;
  try {
    connection = await pool.getConnection();
    const dismissMarker = `date=${date}`;
    const source = `FROM kiosk_patients p LEFT JOIN kiosk_visit_requests v ON v.patient_id=p.id AND v.visit_date=? AND v.appointment_id IS NULL
      WHERE (v.id IS NOT NULL OR (p.created_at>=? AND p.created_at<DATE_ADD(?,INTERVAL 1 DAY)
        AND EXISTS (SELECT 1 FROM system_audit_logs l WHERE l.action='kiosk_registered' AND l.target_type='kiosk_patient' AND l.target_id=p.id)
        AND NOT EXISTS (SELECT 1 FROM system_audit_logs d WHERE d.action='new_patient_dismissed' AND d.target_type='kiosk_patient' AND d.target_id=p.id AND d.details=?)))
      AND NOT EXISTS (SELECT 1 FROM appointments a WHERE a.patient_identifier_type='national_id' AND a.patient_identifier_hash=p.identifier_hash
        AND ((v.id IS NOT NULL AND a.appointment_date=v.visit_date) OR (v.id IS NULL AND a.appointment_date>=DATE(p.created_at))) AND a.status<>'cancelled')`;
    const [count] = await connection.query(`SELECT COUNT(*) total ${source}`, [date, date, date, dismissMarker]);
    const total = Number(count.total), pages = Math.max(1, Math.ceil(total / limit)), page = Math.min(Number(rawPage), pages);
    const records = await connection.query(`SELECT p.id,p.profile_encrypted,v.id visit_id,v.reason_encrypted,
      (DATE(p.created_at)=? AND EXISTS (SELECT 1 FROM system_audit_logs l WHERE l.action='kiosk_registered' AND l.target_type='kiosk_patient' AND l.target_id=p.id)) is_new,
      DATE_FORMAT(COALESCE(v.created_at,p.created_at),'%Y-%m-%d %H:%i') registered_at ${source}
      ORDER BY COALESCE(v.created_at,p.created_at),p.id LIMIT ? OFFSET ?`, [date, date, date, date, dismissMarker, limit, (page - 1) * limit]);
    const rows = records.map(record => {
      const profile = JSON.parse(decryptIdentifier('kiosk_profile:' + record.id, record.profile_encrypted));
      const symptoms = record.visit_id ? JSON.parse(decryptIdentifier('kiosk_visit:' + record.visit_id, record.reason_encrypted)).reason : '';
      return { id: record.id, visitRequestId: record.visit_id || null, symptoms, name: `${profile.first} ${profile.last}`.trim(), registeredAt: record.registered_at, status: record.is_new ? 'new_patient' : 'returning_patient', patientIdentifier: maskedIdentifier('national_id', profile.citizenId.slice(-4)) };
    });
    res.json({ rows, total, page, limit, pages });
  } catch (error) {
    console.error('New registrations:', error.code || error.name);
    res.status(500).json({ error: 'โหลดรายชื่อผู้ป่วยใหม่ไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.post('/api/admin/new-registrations/:id/assign', requireAdmin, requireRoles('admin','reception'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { departmentId, visitRequestId } = req.body;
  let { date, time } = req.body;
  const walkIn = !Object.hasOwn(req.body, 'date') && !Object.hasOwn(req.body, 'time');
  if (!Number.isSafeInteger(departmentId) || departmentId < 1 || (!walkIn && (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(Date.parse(date + 'T00:00:00Z')) || new Date(date + 'T00:00:00Z').toISOString().slice(0, 10) !== date ||
      typeof time !== 'string' || !/^\d{2}:\d{2}$/.test(time))) ||
      (visitRequestId != null && (typeof visitRequestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(visitRequestId)))) return res.status(400).json({ error: walkIn ? 'กรุณาเลือกแผนกและรายการผู้ป่วยให้ถูกต้อง' : 'กรุณาเลือกแผนก วันที่ และช่วงเวลาให้ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    // Lock the department first, as in public booking, then serialize assignments
    // for this profile even when two staff choose different departments.
    const [department] = await connection.query('SELECT id,name FROM departments WHERE id=? AND is_active=1 FOR UPDATE', [departmentId]);
    if (!department) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนกที่เปิดให้บริการ' }); }
    const [patient] = await connection.query(`SELECT p.id,p.profile_encrypted,p.identifier_hash,DATE_FORMAT(p.created_at,'%Y-%m-%d') registered_date FROM kiosk_patients p
      WHERE p.id=? AND (EXISTS (SELECT 1 FROM system_audit_logs l WHERE l.action='kiosk_registered' AND l.target_type='kiosk_patient' AND l.target_id=p.id)
        OR EXISTS (SELECT 1 FROM kiosk_visit_requests v WHERE v.patient_id=p.id AND v.appointment_id IS NULL)) FOR UPDATE`, [req.params.id]);
    if (!patient) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบผู้ป่วยใหม่ที่ลงทะเบียนจากตู้' }); }
    const [visit] = await connection.query(`SELECT id,reason_encrypted,visit_date FROM kiosk_visit_requests WHERE patient_id=? AND appointment_id IS NULL ${visitRequestId ? 'AND id=?' : ''} ORDER BY visit_date DESC LIMIT 1 FOR UPDATE`, [patient.id, ...(visitRequestId ? [visitRequestId] : [])]);
    if (visitRequestId && !visit) { await connection.rollback(); return res.status(409).json({ error: 'รายการนี้ถูกจัดคิวแล้วหรือไม่ตรงกับผู้ป่วย กรุณารีเฟรช' }); }
    const [clock] = await connection.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today,TIME_FORMAT(CURTIME(),'%H:%i:%s') time");
    if (walkIn) {
      if ((visit ? visit.visit_date : patient.registered_date) !== clock.today) { await connection.rollback(); return res.status(409).json({ error: 'รายการนี้เป็นของวันอื่น กรุณาให้ผู้ป่วยแจ้งมารับบริการที่ตู้ใหม่' }); }
      date = clock.today; time = clock.time;
    }
    const sameDateOnly = Boolean(visit) || walkIn;
    const existing = await connection.query(`SELECT id FROM appointments WHERE patient_identifier_type='national_id' AND patient_identifier_hash=? AND appointment_date${sameDateOnly ? '=' : '>='}? AND status<>'cancelled' FOR UPDATE`, [patient.identifier_hash, sameDateOnly ? date : patient.registered_date]);
    if (existing.length) { await connection.rollback(); return res.status(409).json({ error: 'ผู้ป่วยรายนี้มีคิวแล้ว กรุณารีเฟรชรายการ' }); }
    // Walk-ins are already present and are assigned by authorized reception staff.
    // Public booking slots/capacity apply only to scheduled bookings, not arrival.
    if (!walkIn) {
      const settings = await getBookingSettings(connection, departmentId);
      const holidays = await getHospitalHolidays(connection);
      if (!settings.bookingEnabled || !bookingDateAllowed(settings, date, clock.today, holidays) || date < patient.registered_date || !slotsFromSettings(settings).some(slot => slot.value === time)) {
        await connection.rollback(); return res.status(400).json({ error: 'วันหรือเวลาอยู่นอกช่วงที่แผนกเปิดให้บริการ' });
      }
      const occupied = await connection.query("SELECT id FROM appointments WHERE department_id=? AND appointment_date=? AND appointment_time=? AND status<>'cancelled' FOR UPDATE", [departmentId, date, time]);
      if (occupied.length >= settings.slotCapacity) { await connection.rollback(); return res.status(409).json({ error: 'ช่วงเวลานี้คิวเต็มแล้ว กรุณาเลือกเวลาอื่น' }); }
    }
    const profile = JSON.parse(decryptIdentifier('kiosk_profile:' + patient.id, patient.profile_encrypted));
    const identifier = encryptIdentifier(parsePatientIdentifier('national_id', profile.citizenId, { checkDigit: false }));
    const queues = await connection.query('SELECT queue_number FROM appointments WHERE department_id=? AND appointment_date=? FOR UPDATE', [departmentId, date]);
    const queueNumber = String(queues.reduce((max, row) => /^\d+$/.test(row.queue_number) ? Math.max(max, Number(row.queue_number)) : max, 0) + 1).padStart(3, '0');
    // Staff are explicitly handing over an on-site registration. Future visits
    // remain confirmed and must still arrive through the kiosk on that day.
    const status = date === clock.today ? 'checked_in' : 'confirmed';
    const inserted = await connection.query(`INSERT INTO appointments (queue_number,department_id,patient_name,patient_identifier_type,patient_identifier_encrypted,patient_identifier_hash,patient_identifier_last4,symptoms,phone,appointment_date,appointment_time,status,checked_in_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,IF(?='checked_in',NOW(),NULL))`, [queueNumber, departmentId, `${profile.first} ${profile.last}`.trim(), identifier.type, identifier.encrypted, identifier.hash, identifier.last4, visit ? JSON.parse(decryptIdentifier('kiosk_visit:' + visit.id, visit.reason_encrypted)).reason : '', profile.phone || '', date, time, status, status]);
    if (visit) await connection.query('UPDATE kiosk_visit_requests SET appointment_id=? WHERE id=?', [inserted.insertId, visit.id]);
    await writeAudit(connection, req.admin, 'new_patient_assigned', 'appointment', inserted.insertId, `registration=${patient.id}; department=${departmentId}; status=${status}`);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [inserted.insertId, 'staff_assigned', null, status, `staff:${req.admin.id}`]);
    await connection.commit(); publishQueueEvent('appointment_created');
    res.status(201).json({ appointmentId: inserted.insertId, queueNumber, status, department: department.name, date, time });
  } catch (error) {
    await connection?.rollback(); console.error('New patient assignment:', error.code || error.name);
    res.status(error.code === 'ER_LOCK_DEADLOCK' ? 409 : 500).json({ error: error.code === 'ER_LOCK_DEADLOCK' ? 'รายการกำลังถูกจัดคิว กรุณารีเฟรชแล้วลองใหม่' : 'ไม่สามารถจัดคิวได้ กรุณาลองใหม่' });
  } finally { connection?.release(); }
});

app.post('/api/admin/new-registrations/:id/dismiss', requireAdmin, requireRoles('admin','reception'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const { date, visitRequestId } = req.body || {};
  if (!validCalendarDate(date) || (visitRequestId != null && (typeof visitRequestId !== 'string' || !/^[a-f0-9-]{36}$/i.test(visitRequestId)))) {
    return res.status(400).json({ error: 'กรุณาระบุวันที่หรือรหัสรายการให้ถูกต้อง' });
  }
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const [patient] = await connection.query('SELECT id FROM kiosk_patients WHERE id=? FOR UPDATE', [req.params.id]);
    if (!patient) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบผู้ป่วยที่ลงทะเบียนจากตู้' }); }
    if (visitRequestId) {
      await connection.query('DELETE FROM kiosk_visit_requests WHERE id=? AND patient_id=? AND appointment_id IS NULL', [visitRequestId, patient.id]);
    } else {
      await connection.query('DELETE FROM kiosk_visit_requests WHERE patient_id=? AND visit_date=? AND appointment_id IS NULL', [patient.id, date]);
    }
    await writeAudit(connection, req.admin, 'new_patient_dismissed', 'kiosk_patient', patient.id, `date=${date}`);
    await connection.commit();
    res.json({ ok: true });
  } catch (error) {
    await connection?.rollback(); console.error('New patient dismiss:', error.code || error.name);
    res.status(500).json({ error: 'ไม่สามารถยกเลิกรายการได้ กรุณาลองใหม่' });
  } finally { connection?.release(); }
});

app.get('/api/admin/appointments', requireAdmin, scopeDepartment(), async (req, res) => {
  const { date = '', status = '', department = '', search = '' } = req.query;
  const rawPage = req.query.page ?? '1';
  if ([date, status, department, search].some(value => typeof value !== 'string') ||
      typeof rawPage !== 'string' || !/^[1-9]\d*$/.test(rawPage) ||
      !Number.isSafeInteger(Number(rawPage)) || Number(rawPage) > 1000000) {
    return res.status(400).json({ error: 'รูปแบบตัวกรองหรือหมายเลขหน้าไม่ถูกต้อง' });
  }
  const page = Number(rawPage), limit = 20, where = ['1=1'], values = [];
  if (req.queueDepartmentId) { where.push('a.department_id=?'); values.push(req.queueDepartmentId); }
  if (date) { where.push('a.appointment_date=?'); values.push(date); }
  if (status && validStatuses.has(status)) { where.push('a.status=?'); values.push(status); }
  if (department) { where.push('d.name=?'); values.push(department); }
  if (search) { where.push('(a.queue_number LIKE ? OR a.patient_name LIKE ? OR a.phone LIKE ? OR a.symptoms LIKE ?)'); const term = `%${search.slice(0, 80)}%`; values.push(term, term, term, term); }
  let connection;
  try {
    connection = await pool.getConnection();
    const [count] = await connection.query(`SELECT COUNT(*) total FROM appointments a JOIN departments d ON d.id=a.department_id WHERE ${where.join(' AND ')}`, values);
    const rows = await connection.query(`SELECT a.id,a.department_id,a.queue_number,a.patient_name,a.patient_identifier_type,a.patient_identifier_last4,a.symptoms,a.phone,a.appointment_date,TIME_FORMAT(a.appointment_time,'%H:%i') appointment_time,a.status,d.name department FROM appointments a JOIN departments d ON d.id=a.department_id WHERE ${where.join(' AND ')} ORDER BY a.appointment_date DESC,a.appointment_time ASC LIMIT ? OFFSET ?`, [...values, limit, (page - 1) * limit]);
    res.set('Cache-Control', 'no-store').json({ rows: rows.map(({ patient_identifier_type, patient_identifier_last4, ...row }) => ({ ...row, patientIdentifier: maskedIdentifier(patient_identifier_type, patient_identifier_last4) })), page, limit, total: Number(count.total) });
  } catch (error) { console.error(error); res.status(500).json({ error: 'โหลดรายการนัดหมายไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/appointments/:id/identifier', requireAdmin, requireRoles('admin','reception'), scopeDepartment(), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'หมายเลขรายการไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query('SELECT department_id,patient_name,patient_identifier_type,patient_identifier_encrypted FROM appointments WHERE id=?', [id]);
    if (!rows.length) return res.status(404).json({ error: 'ไม่พบรายการนัดหมาย' });
    const row = rows[0];
    if (req.queueDepartmentId && Number(row.department_id) !== req.queueDepartmentId) return res.status(403).json({ error: 'ไม่สามารถดูข้อมูลของแผนกอื่นได้' });
    if (!row.patient_identifier_type) return res.status(404).json({ error: 'รายการนี้ไม่ได้ระบุหมายเลขผู้ป่วย' });
    const value = decryptIdentifier(row.patient_identifier_type, row.patient_identifier_encrypted);
    await writeAudit(connection, req.admin, 'patient_identifier_viewed', 'appointment', id, `type=${row.patient_identifier_type}`);
    res.json({ patientName: row.patient_name, type: row.patient_identifier_type, label: identifierLabels[row.patient_identifier_type], value });
  } catch (error) {
    console.error('Patient identifier access failed:', error.code || error.name);
    res.status(500).json({ error: 'ไม่สามารถอ่านข้อมูลระบุตัวผู้ป่วยได้ กรุณาติดต่อผู้ดูแลระบบ' });
  } finally { connection?.release(); }
});

app.patch('/api/admin/appointments/:id/status', requireAdmin, scopeDepartment(), async (req, res) => {
  const id = Number(req.params.id), { status } = req.body;
  if (!Number.isInteger(id) || !validStatuses.has(status)) return res.status(400).json({ error: 'ข้อมูลสถานะไม่ถูกต้อง' });
  const allowedByRole = { admin: validStatuses, clinic: new Set(['checked_in','in_exam','completed']), reception: new Set(['confirmed','checked_in','cancelled']) };
  if (!allowedByRole[req.admin.role]?.has(status)) return res.status(403).json({ error: 'ตำแหน่งของท่านไม่มีสิทธิ์เปลี่ยนเป็นสถานะนี้' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const initial = await connection.query('SELECT department_id FROM appointments WHERE id=?', [id]);
    if (!initial.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบรายการนัดหมาย' }); }
    // Match the department-first lock order used when creating bookings.
    await connection.query('SELECT id FROM departments WHERE id=? FOR UPDATE', [initial[0].department_id]);
    const rows = await connection.query('SELECT * FROM appointments WHERE id=? FOR UPDATE', [id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบรายการนัดหมาย' }); }
    if (req.queueDepartmentId && Number(rows[0].department_id) !== req.queueDepartmentId) { await connection.rollback(); return res.status(403).json({ error: 'ไม่สามารถจัดการคิวของแผนกอื่นได้' }); }
    const previous = rows[0];
    if (previous.status === 'cancelled' && status !== 'cancelled') {
      const settings = await getBookingSettings(connection, previous.department_id);
      const occupants = await connection.query("SELECT patient_name,phone,patient_identifier_hash FROM appointments WHERE department_id=? AND appointment_date=? AND appointment_time=? AND status<>'cancelled' FOR UPDATE", [previous.department_id, previous.appointment_date, previous.appointment_time]);
      const duplicate = occupants.some(row => previous.patient_identifier_hash && row.patient_identifier_hash
        ? previous.patient_identifier_hash === row.patient_identifier_hash
        : previous.phone && previous.phone === row.phone && String(previous.patient_name).trim().replace(/\s+/g, ' ').toLowerCase() === String(row.patient_name).trim().replace(/\s+/g, ' ').toLowerCase());
      if (duplicate || occupants.length >= settings.slotCapacity) {
        await connection.rollback(); return res.status(409).json({ error: duplicate ? 'ผู้ป่วยรายนี้มีคิวในช่วงเวลานี้แล้ว' : 'ช่วงเวลานี้คิวเต็มแล้ว' });
      }
      const system = await getSystemSettings(connection);
      if (previous.patient_identifier_type === 'national_id') {
        const patientRows = await connection.query("SELECT id FROM appointments WHERE patient_identifier_hash=? AND appointment_date=? AND status<>'cancelled' FOR UPDATE", [previous.patient_identifier_hash, previous.appointment_date]);
        if (patientRows.length >= system.maxPatientBookings) { await connection.rollback(); return res.status(409).json({ error: 'ผู้ป่วยมีคิวครบขีดจำกัดต่อวันแล้ว' }); }
      }
      if (previous.phone) {
        const phoneRows = await connection.query("SELECT id FROM appointments WHERE phone=? AND appointment_date=? AND status<>'cancelled' FOR UPDATE", [previous.phone, previous.appointment_date]);
        if (phoneRows.length >= Math.max(1, Number(process.env.MAX_BOOKINGS_PER_PHONE_PER_DAY) || 3)) { await connection.rollback(); return res.status(409).json({ error: 'เบอร์โทรนี้มีคิวครบขีดจำกัดต่อวันแล้ว' }); }
      }
    }
    await connection.query('UPDATE appointments SET status=? WHERE id=?', [status, id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [id, 'status_changed', rows[0].status, status, req.admin.username]);
    await writeAudit(connection, req.admin, 'appointment_status_changed', 'appointment', id, `${rows[0].status} -> ${status}`);
    await connection.commit(); publishQueueEvent('appointment_status_changed'); res.json({ id, status });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'เปลี่ยนสถานะไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/appointments/:id/call', requireAdmin, requireRoles('admin','clinic'), scopeDepartment(), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'หมายเลขรายการไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const rows = await connection.query(
      `SELECT a.id,a.queue_number,a.patient_name,a.status,a.department_id,d.name department
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.id=? AND a.appointment_date=CURRENT_DATE LIMIT 1 FOR UPDATE`, [id]
    );
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบคิวสำหรับวันนี้' }); }
    if (req.queueDepartmentId && Number(rows[0].department_id) !== req.queueDepartmentId) { await connection.rollback(); return res.status(403).json({ error: 'ไม่สามารถเรียกคิวของแผนกอื่นได้' }); }
    if (!['checked_in','in_exam'].includes(rows[0].status)) { await connection.rollback(); return res.status(409).json({ error: 'เรียกคิวได้เฉพาะผู้ป่วยที่เช็กอินและกำลังรอตรวจ' }); }
    await connection.query("UPDATE appointments SET status='in_exam',called_at=NOW(6),call_count=call_count+1 WHERE id=?", [id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [id, 'queue_called', rows[0].status, 'in_exam', req.admin.username]);
    await writeAudit(connection, req.admin, 'queue_called', 'appointment', id, rows[0].queue_number);
    await connection.commit(); publishQueueEvent('queue_called');
    res.json({ id, queueNumber: rows[0].queue_number, patientName: rows[0].patient_name, department: rows[0].department });
  } catch (error) {
    await connection?.rollback(); console.error(error); res.status(500).json({ error: 'เรียกคิวไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.post('/api/admin/queue/next/call', requireAdmin, requireRoles('admin','clinic'), scopeDepartment(true), async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const departments = await connection.query('SELECT id FROM departments WHERE id=? FOR UPDATE', [req.queueDepartmentId]);
    if (!departments.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนกที่เลือก' }); }
    const rows = await connection.query(
      `SELECT a.id,a.queue_number,a.patient_name,a.status,d.name department
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.appointment_date=CURRENT_DATE AND a.status='checked_in' AND a.department_id=?
       ORDER BY a.appointment_time,a.id
       LIMIT 1 FOR UPDATE`
      , [req.queueDepartmentId]
    );
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่มีคิวรอตรวจในแผนกที่เลือก' }); }
    const queue = rows[0];
    await connection.query("UPDATE appointments SET status='in_exam',called_at=NOW(6),call_count=call_count+1 WHERE id=?", [queue.id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [queue.id, 'queue_called', queue.status, 'in_exam', req.admin.username]);
    await writeAudit(connection, req.admin, 'queue_called', 'appointment', queue.id, queue.queue_number);
    await connection.commit(); publishQueueEvent('queue_called');
    res.json({ id: queue.id, queueNumber: queue.queue_number, patientName: queue.patient_name, department: queue.department });
  } catch (error) {
    await connection?.rollback(); console.error(error); res.status(500).json({ error: 'เรียกคิวถัดไปไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.post('/api/admin/queue/complete-and-next', requireAdmin, requireRoles('admin','clinic'), scopeDepartment(true), async (req, res) => {
  const appointmentId = Number(req.body.appointmentId);
  if (!Number.isSafeInteger(appointmentId) || appointmentId < 1) return res.status(400).json({ error: 'หมายเลขคิวปัจจุบันไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const currentRows = await connection.query(
      `SELECT a.id,a.queue_number,a.status,a.department_id,d.name department
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.id=? AND a.appointment_date=CURRENT_DATE LIMIT 1 FOR UPDATE`, [appointmentId]
    );
    if (!currentRows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบคิวปัจจุบันของวันนี้' }); }
    const current = currentRows[0];
    if (Number(current.department_id) !== req.queueDepartmentId) { await connection.rollback(); return res.status(403).json({ error: 'คิวปัจจุบันไม่ได้อยู่ในแผนกที่เลือก' }); }
    if (current.status !== 'in_exam') { await connection.rollback(); return res.status(409).json({ error: 'ยืนยันเสร็จสิ้นได้เฉพาะคิวที่กำลังตรวจ' }); }
    await connection.query("UPDATE appointments SET status='completed' WHERE id=?", [current.id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [current.id, 'visit_completed', 'in_exam', 'completed', req.admin.username]);
    await writeAudit(connection, req.admin, 'appointment_completed', 'appointment', current.id, current.queue_number);

    const nextRows = await connection.query(
      `SELECT a.id,a.queue_number,a.patient_name,a.status,d.name department
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.appointment_date=CURRENT_DATE AND a.status='checked_in' AND a.department_id=?
       ORDER BY a.appointment_time,a.id LIMIT 1 FOR UPDATE`, [req.queueDepartmentId]
    );
    const next = nextRows[0] || null;
    if (next) {
      await connection.query("UPDATE appointments SET status='in_exam',called_at=NOW(6),call_count=call_count+1 WHERE id=?", [next.id]);
      await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [next.id, 'queue_called', next.status, 'in_exam', req.admin.username]);
      await writeAudit(connection, req.admin, 'queue_called', 'appointment', next.id, next.queue_number);
    }
    await connection.commit(); publishQueueEvent(next ? 'visit_completed_and_next_called' : 'visit_completed');
    res.json({ completed: { id: current.id, queueNumber: current.queue_number }, next: next ? { id: next.id, queueNumber: next.queue_number, patientName: next.patient_name, department: next.department } : null });
  } catch (error) {
    await connection?.rollback(); console.error(error); res.status(500).json({ error: 'ยืนยันการตรวจและเรียกคิวถัดไปไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.post('/api/admin/queue/current/recall', requireAdmin, requireRoles('admin','clinic'), scopeDepartment(true), async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const departments = await connection.query('SELECT id FROM departments WHERE id=? FOR UPDATE', [req.queueDepartmentId]);
    if (!departments.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนกที่เลือก' }); }
    const rows = await connection.query(
      `SELECT a.id,a.queue_number,a.patient_name,a.status,a.call_count,d.name department
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.appointment_date=CURRENT_DATE AND a.status='in_exam' AND a.department_id=?
       ORDER BY a.called_at DESC,a.id DESC LIMIT 1 FOR UPDATE`, [req.queueDepartmentId]
    );
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ยังไม่มีคิวที่กำลังตรวจในแผนกนี้' }); }
    const queue = rows[0];
    await connection.query('UPDATE appointments SET called_at=NOW(6),call_count=call_count+1 WHERE id=?', [queue.id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [queue.id, 'queue_recalled', 'in_exam', 'in_exam', req.admin.username]);
    await writeAudit(connection, req.admin, 'queue_recalled', 'appointment', queue.id, queue.queue_number);
    await connection.commit(); publishQueueEvent('queue_called');
    res.json({ id: queue.id, queueNumber: queue.queue_number, patientName: queue.patient_name, department: queue.department, callCount: Number(queue.call_count || 0) + 1 });
  } catch (error) {
    await connection?.rollback(); console.error(error); res.status(500).json({ error: 'เรียกคิวซ้ำไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.post('/api/admin/appointments/:id/skip', requireAdmin, requireRoles('admin','clinic'), scopeDepartment(), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'หมายเลขรายการไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const rows = await connection.query(
      `SELECT a.id,a.queue_number,a.patient_name,a.status,a.department_id,d.name department
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.id=? AND a.appointment_date=CURRENT_DATE LIMIT 1 FOR UPDATE`, [id]
    );
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบคิวสำหรับวันนี้' }); }
    const current = rows[0];
    if (req.queueDepartmentId && Number(current.department_id) !== req.queueDepartmentId) { await connection.rollback(); return res.status(403).json({ error: 'ไม่สามารถข้ามคิวของแผนกอื่นได้' }); }
    if (current.status !== 'in_exam') { await connection.rollback(); return res.status(409).json({ error: 'ข้ามคิวได้เฉพาะคิวที่กำลังตรวจ' }); }
    await connection.query("UPDATE appointments SET status='checked_in' WHERE id=?", [id]);
    await connection.query('INSERT INTO appointment_audit_logs (appointment_id,action,old_status,new_status,actor) VALUES (?,?,?,?,?)', [id, 'queue_skipped', 'in_exam', 'checked_in', req.admin.username]);
    await writeAudit(connection, req.admin, 'queue_skipped', 'appointment', id, `${current.queue_number} -> checked_in`);
    await connection.commit(); publishQueueEvent('queue_skipped');
    res.json({ ok: true, id, queueNumber: current.queue_number, department: current.department });
  } catch (error) {
    await connection?.rollback(); console.error(error); res.status(500).json({ error: 'ข้ามคิวไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.get('/api/admin/departments', requireAdmin, async (req, res) => {
  let connection;
  try { connection = await pool.getConnection(); const rows = await connection.query(`SELECT id,name,code,is_active FROM departments${req.admin.role === 'clinic' ? ' WHERE id=?' : ''} ORDER BY name`, req.admin.role === 'clinic' ? [req.admin.department_id || 0] : []); res.json({ rows }); }
  catch { res.status(500).json({ error: 'โหลดข้อมูลแผนกไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/departments', requireAdmin, requireRoles('admin'), async (req, res) => {
  const name = String(req.body.name || '').trim(), code = String(req.body.code || '').trim().toUpperCase();
  if (!name || name.length > 120 || !/^[A-Z0-9_-]{2,10}$/.test(code)) return res.status(400).json({ error: 'กรุณาระบุชื่อแผนกและรหัสภาษาอังกฤษ 2–10 ตัว' });
  let connection;
  try { connection = await pool.getConnection(); await connection.beginTransaction(); const result = await connection.query('INSERT INTO departments (name,code) VALUES (?,?)', [name, code]); await writeAudit(connection, req.admin, 'department_created', 'department', result.insertId, `${name} (${code})`); await connection.commit(); res.status(201).json({ id: Number(result.insertId), name, code, is_active: 1 }); }
  catch (error) { await connection?.rollback(); if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'ชื่อหรือรหัสแผนกนี้มีอยู่แล้ว' }); console.error(error); res.status(500).json({ error: 'เพิ่มแผนกไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

const queueVoiceCache = new Map();
async function clearVoiceCache(departmentCode = null) {
  const prefix = departmentCode ? `${String(departmentCode).toUpperCase()}:` : null;
  let clearedMemory = 0, clearedFiles = 0;
  for (const key of [...queueVoiceCache.keys()]) {
    if (!prefix || key.startsWith(prefix)) { queueVoiceCache.delete(key); clearedMemory++; }
  }
  try {
    const entries = await fs.readdir(voiceCacheDirectory);
    const filePrefix = departmentCode ? `${String(departmentCode).toUpperCase()}_` : null;
    for (const entry of entries) {
      if (!entry.endsWith('.mp3')) continue;
      if (filePrefix && !entry.startsWith(filePrefix)) continue;
      try { await fs.unlink(path.join(voiceCacheDirectory, entry)); clearedFiles++; } catch { /* ignore */ }
    }
  } catch { /* directory may not exist yet */ }
  return { clearedFiles, clearedMemory };
}

app.patch('/api/admin/departments/:id', requireAdmin, requireRoles('admin','clinic'), async (req, res) => {
  const id = Number(req.params.id);
  const hasActive = Object.hasOwn(req.body, 'isActive');
  const hasName = Object.hasOwn(req.body, 'name');
  const isActive = req.body.isActive;
  const nextName = hasName ? String(req.body.name || '').trim() : '';
  if (!Number.isSafeInteger(id) || id < 1 || (!hasActive && !hasName) || (hasActive && typeof isActive !== 'boolean') || (hasName && (!nextName || nextName.length > 120))) {
    return res.status(400).json({ error: 'ข้อมูลแผนกไม่ถูกต้อง' });
  }
  if (hasName && req.admin.role !== 'admin') return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบที่แก้ไขชื่อแผนกได้' });
  if (req.admin.role === 'clinic' && id !== Number(req.admin.department_id)) return res.status(403).json({ error: 'เปิดหรือปิดรับคิวได้เฉพาะแผนกของบัญชีนี้' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const rows = await connection.query('SELECT name,code,is_active FROM departments WHERE id=? FOR UPDATE', [id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนก' }); }
    const updatedName = hasName ? nextName : rows[0].name;
    const updatedActive = hasActive ? isActive : Boolean(rows[0].is_active);
    await connection.query('UPDATE departments SET name=?,is_active=? WHERE id=?', [updatedName, updatedActive, id]);
    if (hasName && updatedName !== rows[0].name) await writeAudit(connection, req.admin, 'department_renamed', 'department', id, `${rows[0].name} -> ${updatedName}`);
    if (hasActive) await writeAudit(connection, req.admin, 'department_status_updated', 'department', id, `${updatedName}: ${updatedActive ? 'active' : 'inactive'}`);
    await connection.commit();
    if (hasName && updatedName !== rows[0].name) await clearVoiceCache(rows[0].code);
    publishQueueEvent('department_updated');
    res.json({ ok: true, id, name: updatedName, isActive: updatedActive });
  } catch (error) {
    await connection?.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'ชื่อแผนกนี้มีอยู่แล้ว' });
    console.error(error); res.status(500).json({ error: 'แก้ไขข้อมูลแผนกไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.delete('/api/admin/departments/:id', requireAdmin, requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: 'รหัสแผนกไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const [department] = await connection.query('SELECT name,code FROM departments WHERE id=? FOR UPDATE', [id]);
    if (!department) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนก' }); }
    const appointments = await connection.query('SELECT id FROM appointments WHERE department_id=? LIMIT 1 FOR UPDATE', [id]);
    const staff = await connection.query('SELECT id FROM admin_users WHERE department_id=? LIMIT 1 FOR UPDATE', [id]);
    const videos = await connection.query('SELECT display_video_id FROM display_video_departments WHERE department_id=? LIMIT 1 FOR UPDATE', [id]);
    let kioskMapped = false;
    try { kioskMapped = Object.values(JSON.parse(process.env.KIOSK_DEPARTMENT_MAP || '{}')).includes(department.code); } catch { /* Invalid mappings already disable kiosk booking. */ }
    if (appointments.length || staff.length || videos.length || kioskMapped) {
      await connection.rollback(); return res.status(409).json({ error: 'ลบไม่ได้: แผนกนี้มีประวัติคิว บัญชีเจ้าหน้าที่ วิดีโอ หรือการตั้งค่าตู้ผูกอยู่ กรุณาใช้ “ปิดรับจองใหม่” เพื่อเก็บข้อมูลเดิมไว้' });
    }
    await connection.query('DELETE FROM system_settings WHERE setting_key=?', [`department_booking_${id}`]);
    await connection.query('DELETE FROM departments WHERE id=?', [id]);
    await writeAudit(connection, req.admin, 'department_deleted', 'department', id, `${department.name} (${department.code})`);
    await connection.commit(); publishQueueEvent('department_deleted');
    res.json({ ok: true, id });
  } catch (error) {
    await connection?.rollback();
    if (['ER_ROW_IS_REFERENCED_2','ER_LOCK_DEADLOCK'].includes(error.code)) return res.status(409).json({ error: 'แผนกนี้มีข้อมูลผูกอยู่หรือกำลังถูกใช้งาน กรุณารีเฟรชแล้วลองใหม่' });
    console.error('Department deletion:', error.code || error.name); res.status(500).json({ error: 'ลบแผนกไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.get('/api/departments', async (_req, res) => {
  let connection;
  try { connection = await pool.getConnection(); const rows = await connection.query(`SELECT name,code,is_active FROM departments${_req.query.scope === 'display' ? '' : ' WHERE is_active=1'} ORDER BY name`); res.json({ rows }); }
  catch { res.status(500).json({ error: 'โหลดข้อมูลแผนกไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/voice-cache/clear', requireAdmin, requireRoles('admin'), async (req, res) => {
  let connection;
  try {
    const result = await clearVoiceCache();
    connection = await pool.getConnection();
    await writeAudit(connection, req.admin, 'voice_cache_cleared', 'system_setting', 'voice_cache', `files=${result.clearedFiles}; memory=${result.clearedMemory}`);
    res.json({ ok: true, ...result });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'ล้างแคชเสียงเรียกคิวไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.get('/api/queue-voice', async (req, res) => {
  const queueNumber = String(req.query.queueNumber || ''), departmentCode = String(req.query.department || '').trim().toUpperCase();
  if (!/^\d{1,4}$/.test(queueNumber) || !/^[A-Z0-9_-]{2,10}$/.test(departmentCode)) return res.status(400).json({ error: 'ข้อมูลเสียงเรียกคิวไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query('SELECT name FROM departments WHERE code=? LIMIT 1', [departmentCode]);
    if (!rows.length) return res.status(404).json({ error: 'ไม่พบแผนก' });
    const cacheKey = `${departmentCode}:${queueNumber}`;
    const cacheFile = path.join(voiceCacheDirectory, `${departmentCode}_${queueNumber}.mp3`);
    let audio = queueVoiceCache.get(cacheKey);
    if (!audio) {
      try { audio = await fs.readFile(cacheFile); } catch { /* cache miss */ }
    }
    if (!audio) {
      const digitNames = { 0: 'ศูนย์', 1: 'หนึ่ง', 2: 'สอง', 3: 'สาม', 4: 'สี่', 5: 'ห้า', 6: 'หก', 7: 'เจ็ด', 8: 'แปด', 9: 'เก้า' };
      const readable = queueNumber.split('').map(digit => digitNames[digit]).join(' ');
      const text = `ขอเชิญหมายเลขคิว ${readable} ที่แผนก ${rows[0].name} ค่ะ`;
      const controller = new AbortController(), timeout = setTimeout(() => controller.abort(), 12000);
      try {
        const voice = await fetch(`https://translate.google.com/translate_tts?ie=UTF-8&client=tw-ob&tl=th&q=${encodeURIComponent(text)}`, { headers: { 'User-Agent': 'Mozilla/5.0' }, signal: controller.signal });
        if (!voice.ok) throw new Error(`Thai voice service returned ${voice.status}`);
        audio = Buffer.from(await voice.arrayBuffer());
      } finally { clearTimeout(timeout); }
      try {
        await fs.mkdir(voiceCacheDirectory, { recursive: true });
        await fs.writeFile(cacheFile, audio, { mode: 0o600 });
      } catch { /* disk cache is best-effort */ }
    }
    if (!queueVoiceCache.has(cacheKey)) {
      if (queueVoiceCache.size >= 200) queueVoiceCache.delete(queueVoiceCache.keys().next().value);
      queueVoiceCache.set(cacheKey, audio);
    }
    res.set({ 'Content-Type': 'audio/mpeg', 'Cache-Control': 'public, max-age=86400', 'Content-Length': String(audio.length) }).send(audio);
  } catch (error) { console.error(error); res.status(503).json({ error: 'สร้างเสียงเรียกคิวภาษาไทยไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/booking-settings', async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    const department = String(req.query.department || '').trim();
    let departmentId = null;
    if (department) {
      const rows = await connection.query('SELECT id FROM departments WHERE name=? AND is_active=1 LIMIT 1', [department]);
      if (!rows.length) return res.status(404).json({ error: 'ไม่พบแผนกที่เลือก' });
      departmentId = rows[0].id;
    }
    const settings = await getBookingSettings(connection, departmentId);
    const holidays = await getHospitalHolidays(connection);
    const payload = {
      bookingEnabled: settings.bookingEnabled,
      slotCapacity: settings.slotCapacity,
      startTime: settings.startTime,
      endTime: settings.endTime,
      ...(settings.breakStart && settings.breakEnd ? { breakStart: settings.breakStart, breakEnd: settings.breakEnd } : {}),
      slotMinutes: settings.slotMinutes,
      daysAhead: settings.daysAhead,
      weekdays: settings.weekdays,
      ...(holidays.length ? { holidays: holidays.map(item => item.date) } : {})
    };
    res.json(payload);
  }
  catch (error) { console.error(error); res.status(500).json({ error: 'โหลดการตั้งค่าการจองไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

const queueDisplay = async (req, res) => {
  const departmentCode = String(req.query.department || '').trim().toUpperCase();
  let connection;
  try {
    connection = await pool.getConnection();
    const departmentRows = await connection.query('SELECT id,name,code FROM departments WHERE code=? LIMIT 1', [departmentCode]);
    if (!departmentRows.length) return res.status(404).json({ error: 'ไม่พบแผนกสำหรับหน้าจอคิว' });
    const department = departmentRows[0];
    const called = await connection.query(
      `SELECT a.queue_number,d.name department,TIME_FORMAT(a.called_at,'%H:%i') called_time,DATE_FORMAT(a.called_at,'%Y-%m-%dT%H:%i:%s.%f') call_key,a.call_count
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.appointment_date=CURRENT_DATE AND a.called_at IS NOT NULL AND a.department_id=?
       ORDER BY a.called_at DESC,a.id DESC LIMIT 6`, [department.id]
    );
    const upcoming = await connection.query(
      `SELECT a.queue_number,d.name department,TIME_FORMAT(a.appointment_time,'%H:%i') appointment_time
       FROM appointments a JOIN departments d ON d.id=a.department_id
       WHERE a.appointment_date=CURRENT_DATE AND a.status='checked_in' AND a.department_id=?
       ORDER BY a.appointment_time,a.id LIMIT 3`, [department.id]
    );
    const [summary] = await connection.query(
      `SELECT SUM(status='confirmed') confirmed,SUM(status='checked_in') checked_in,SUM(status='in_exam') in_exam
       FROM appointments WHERE appointment_date=CURRENT_DATE AND department_id=?`, [department.id]
    );
    const [serviceTime] = await connection.query(
      `SELECT AVG(TIMESTAMPDIFF(SECOND,called_at,updated_at)) average_seconds
       FROM (SELECT called_at,updated_at FROM appointments
             WHERE department_id=? AND status='completed' AND called_at IS NOT NULL AND updated_at>called_at
             ORDER BY updated_at DESC LIMIT 30) recent_completed`, [department.id]
    );
    const averageServiceMinutes = Math.min(Math.max(Math.round(Number(serviceTime.average_seconds || 0) / 60) || 10, 3), 60);
    const activeAhead = Number(summary.in_exam || 0) > 0 ? 1 : 0;
    const upcomingWithWait = upcoming.map((item, index) => ({ ...item, estimated_wait_minutes: (activeAhead + index) * averageServiceMinutes }));
    res.json({
      department: { name: department.name, code: department.code },
      current: called[0] || null,
      recent: called.slice(1),
      upcoming: upcomingWithWait,
      waiting: Number(summary.checked_in || 0),
      notArrived: Number(summary.confirmed || 0),
      estimatedWaitMinutes: Number(summary.checked_in || 0) ? (activeAhead + Number(summary.checked_in || 0) - 1) * averageServiceMinutes : 0,
      averageServiceMinutes,
      updatedAt: new Date().toISOString()
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'โหลดข้อมูลหน้าจอคิวไม่สำเร็จ' });
  } finally { connection?.release(); }
};
app.get('/api/queue-display', queueDisplay);

app.get('/api/display-videos', async (_req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    const department = String(_req.query.department || '').trim().toUpperCase();
    if (department && !/^[A-Z0-9_-]{2,10}$/.test(department)) return res.status(400).json({ error: 'รหัสแผนกไม่ถูกต้อง' });
    const rows = await connection.query(`SELECT v.id,v.title,v.source_type,v.youtube_url,v.media_filename FROM display_videos v
      WHERE v.is_active=1 AND (v.starts_at IS NULL OR v.starts_at<=NOW()) AND (v.ends_at IS NULL OR v.ends_at>=NOW())
      AND (NOT EXISTS (SELECT 1 FROM display_video_departments all_scope WHERE all_scope.display_video_id=v.id)
        OR EXISTS (SELECT 1 FROM display_video_departments scope JOIN departments d ON d.id=scope.department_id WHERE scope.display_video_id=v.id AND d.code=? AND d.is_active=1))
      ORDER BY v.sort_order,v.id`, [department]);
    res.json({ rows });
  } catch (error) { console.error(error); res.status(500).json({ error: 'โหลดรายการวิดีโอไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

const parseVideoMetadata = source => {
  const rawIds = source.departmentIds ?? '';
  const departmentIds = Array.isArray(rawIds) ? rawIds.map(Number) : String(rawIds).split(',').filter(Boolean).map(Number);
  const startsAt = String(source.startsAt || '').trim(), endsAt = String(source.endsAt || '').trim();
  const validDate = value => !value || /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value);
  if (departmentIds.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(departmentIds).size !== departmentIds.length || !validDate(startsAt) || !validDate(endsAt) || (startsAt && endsAt && startsAt >= endsAt)) throw new Error('VIDEO_METADATA');
  return { departmentIds, startsAt: startsAt ? startsAt.replace('T', ' ') + ':00' : null, endsAt: endsAt ? endsAt.replace('T', ' ') + ':00' : null };
};
const saveVideoDepartments = async (connection, videoId, departmentIds) => {
  if (!departmentIds.length) return;
  const rows = await connection.query(`SELECT id FROM departments WHERE id IN (${departmentIds.map(() => '?').join(',')}) AND is_active=1`, departmentIds);
  if (rows.length !== departmentIds.length) throw new Error('VIDEO_DEPARTMENT');
  for (const id of departmentIds) await connection.query('INSERT INTO display_video_departments (display_video_id,department_id) VALUES (?,?)', [videoId,id]);
};

app.get('/api/display-media/:filename', async (req, res) => {
  const filename = String(req.params.filename || '');
  if (!/^[a-f0-9-]{36}\.mp4$/.test(filename)) return res.status(404).end();
  const file = path.join(mediaDirectory, filename);
  try {
    const stat = await fs.stat(file), range = req.get('range');
    res.set({ 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
    if (!range) return res.sendFile(file);
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (!match) return res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
    const start = match[1] ? Number(match[1]) : 0, end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= stat.size) return res.status(416).set('Content-Range', `bytes */${stat.size}`).end();
    res.status(206).set({ 'Content-Range': `bytes ${start}-${end}/${stat.size}`, 'Content-Length': String(end - start + 1) });
    const handle = await fs.open(file, 'r');
    const stream = handle.createReadStream({ start, end });
    stream.on('close', () => { handle.close().catch(() => {}); });
    stream.on('error', () => { if (!res.writableEnded) res.destroy(); });
    res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
    stream.pipe(res);
  } catch (error) { if (error.code === 'ENOENT') return res.status(404).end(); console.error(error); res.status(500).end(); }
});

app.get('/api/public-settings', async (_req, res) => {
  let connection;
  try { connection = await pool.getConnection(); res.json(await getSystemSettings(connection)); }
  catch (error) { console.error(error); res.status(500).json({ error: 'โหลดข้อมูลระบบไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/admin/me', requireAdmin, (req, res) => {
  res.json({ user: { id: req.admin.id, username: req.admin.username, displayName: req.admin.display_name, role: req.admin.role, departmentId: req.admin.department_id, departmentName: req.admin.department_name, departmentCode: req.admin.department_code } });
});

app.get('/api/admin/system-settings', requireAdmin, requireRoles('admin'), async (_req, res) => {
  let connection; try { connection = await pool.getConnection(); res.json(await getSystemSettings(connection)); }
  catch (error) { console.error(error); res.status(500).json({ error: 'โหลดการตั้งค่าระบบไม่สำเร็จ' }); } finally { connection?.release(); }
});

app.get('/api/admin/kiosk-quiz', requireAdmin, requireRoles('admin'), async (_req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    const loaded = await loadKioskQuizFromDb(connection);
    res.json({ quiz: loaded.quiz, isCustom: loaded.isCustom });
  } catch (error) { console.error(error); res.status(500).json({ error: 'โหลดชุดคำถามคัดกรอง Kiosk ไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.put('/api/admin/kiosk-quiz', requireAdmin, requireRoles('admin'), async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    const deptRows = await connection.query('SELECT code FROM departments');
    const deptCodes = deptRows.map(r => r.code);
    const result = validateKioskQuizTree(req.body?.quiz, deptCodes);
    if (result.error) return res.status(400).json({ error: result.error });
    await connection.beginTransaction();
    await connection.query(
      'INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)',
      [KIOSK_QUIZ_SETTING_KEY, result.serialized]
    );
    await writeAudit(connection, req.admin, 'kiosk_quiz_updated', 'system_setting', KIOSK_QUIZ_SETTING_KEY, `${Object.keys(result.quiz).length} ชุดคำถาม`);
    await connection.commit();
    res.json({ ok: true, quiz: result.quiz, isCustom: true });
  } catch (error) {
    await connection?.rollback();
    console.error(error);
    res.status(500).json({ error: 'บันทึกชุดคำถามคัดกรอง Kiosk ไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.delete('/api/admin/kiosk-quiz', requireAdmin, requireRoles('admin'), async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    await connection.query('DELETE FROM system_settings WHERE setting_key=?', [KIOSK_QUIZ_SETTING_KEY]);
    await writeAudit(connection, req.admin, 'kiosk_quiz_reset', 'system_setting', KIOSK_QUIZ_SETTING_KEY, 'คืนค่าคำถามเริ่มต้น');
    await connection.commit();
    res.json({ ok: true, quiz: DEFAULT_KIOSK_QUIZ, isCustom: false });
  } catch (error) {
    await connection?.rollback();
    console.error(error);
    res.status(500).json({ error: 'คืนค่าคำถามเริ่มต้นไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.patch('/api/admin/system-settings', requireAdmin, requireRoles('admin'), async (req, res) => {
  const includesSound = Object.hasOwn(req.body, 'announcementRepeats');
  const includesAutoQueue = Object.hasOwn(req.body, 'kioskAutoQueue');
  const data = { hospitalName: String(req.body.hospitalName || '').trim(), hospitalPhone: String(req.body.hospitalPhone || '').trim(), bookingClosedMessage: String(req.body.bookingClosedMessage || '').trim(), maxPatientBookings: Number(req.body.maxPatientBookings), checkinEnabled: req.body.checkinEnabled, checkinEarlyMinutes: Number(req.body.checkinEarlyMinutes), checkinRadiusMeters: Number(req.body.checkinRadiusMeters), kioskAutoQueue: req.body.kioskAutoQueue, announcementRepeats: Number(req.body.announcementRepeats) };
  if (!data.hospitalName || data.hospitalName.length > 150 || !/^[0-9+() -]{7,25}$/.test(data.hospitalPhone) || !data.bookingClosedMessage || data.bookingClosedMessage.length > 200) return res.status(400).json({ error: 'ข้อมูลโรงพยาบาลหรือข้อความปิดรับคิวไม่ถูกต้อง' });
  if (!Number.isInteger(data.maxPatientBookings) || data.maxPatientBookings < 1 || data.maxPatientBookings > 20 || typeof data.checkinEnabled !== 'boolean' || !Number.isInteger(data.checkinEarlyMinutes) || data.checkinEarlyMinutes < 0 || data.checkinEarlyMinutes > 720 || !Number.isInteger(data.checkinRadiusMeters) || data.checkinRadiusMeters < 25 || data.checkinRadiusMeters > 5000 || (includesAutoQueue && typeof data.kioskAutoQueue !== 'boolean') || (includesSound && (!Number.isInteger(data.announcementRepeats) || data.announcementRepeats < 1 || data.announcementRepeats > 3))) return res.status(400).json({ error: 'ค่าขีดจำกัดระบบไม่ถูกต้อง' });
  const entries = { hospital_name: data.hospitalName, hospital_phone: data.hospitalPhone, booking_closed_message: data.bookingClosedMessage, max_patient_bookings: String(data.maxPatientBookings), checkin_enabled: data.checkinEnabled ? '1' : '0', checkin_early_minutes: String(data.checkinEarlyMinutes), checkin_radius_meters: String(data.checkinRadiusMeters), kiosk_auto_queue: data.kioskAutoQueue ? '1' : '0', display_announcement_repeats: String(data.announcementRepeats) };
  if (!includesAutoQueue) { delete entries.kiosk_auto_queue; delete data.kioskAutoQueue; }
  if (!includesSound) { delete entries.display_announcement_repeats; delete data.announcementRepeats; }
  let connection; try { connection = await pool.getConnection(); await connection.beginTransaction(); for (const [key,value] of Object.entries(entries)) await connection.query('INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)', [key,value]); await writeAudit(connection, req.admin, 'system_settings_updated', 'system_setting', 'operations', 'ข้อมูลโรงพยาบาล การจอง เช็กอิน ตู้ Kiosk และเสียงประกาศ'); await connection.commit(); res.json({ ok:true, ...data }); }
  catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'บันทึกการตั้งค่าระบบไม่สำเร็จ' }); } finally { connection?.release(); }
});

app.patch('/api/admin/announcement-settings', requireAdmin, requireRoles('admin'), async (req, res) => {
  const repeats = req.body.announcementRepeats;
  const hasAnnouncement = Object.hasOwn(req.body, 'displayAnnouncement');
  const hasDelay = Object.hasOwn(req.body, 'displayVideoDelaySeconds');
  const announcement = hasAnnouncement ? String(req.body.displayAnnouncement ?? '').trim() : undefined;
  const delaySeconds = hasDelay ? Number(req.body.displayVideoDelaySeconds) : undefined;
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > 3) return res.status(400).json({ error: 'จำนวนครั้งประกาศเสียงต้องเป็น 1–3 ครั้ง' });
  if (hasAnnouncement && announcement.length > 300) return res.status(400).json({ error: 'ข้อความประกาศต้องไม่เกิน 300 ตัวอักษร' });
  if (hasDelay && (!Number.isInteger(delaySeconds) || delaySeconds < 5 || delaySeconds > 120)) return res.status(400).json({ error: 'เวลาสลับเข้าวิดีโอต้องอยู่ระหว่าง 5–120 วินาที' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    await connection.query("INSERT INTO system_settings (setting_key,setting_value) VALUES ('display_announcement_repeats',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)", [String(repeats)]);
    if (hasAnnouncement) await connection.query("INSERT INTO system_settings (setting_key,setting_value) VALUES ('display_announcement',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)", [announcement]);
    if (hasDelay) await connection.query("INSERT INTO system_settings (setting_key,setting_value) VALUES ('display_video_delay_seconds',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)", [String(delaySeconds)]);
    await writeAudit(connection, req.admin, 'announcement_settings_updated', 'system_setting', 'display_settings', `${repeats} ครั้ง${hasDelay ? `, วิดีโอ ${delaySeconds} วินาที` : ''}${hasAnnouncement ? (announcement ? ', มีประกาศ' : ', ล้างประกาศ') : ''}`);
    await connection.commit();
    res.json({ ok: true, announcementRepeats: repeats, ...(hasAnnouncement ? { displayAnnouncement: announcement } : {}), ...(hasDelay ? { displayVideoDelaySeconds: delaySeconds } : {}) });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'บันทึกการตั้งค่าหน้าจอคิวและเสียงไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/admin/holidays', requireAdmin, requireRoles('admin'), async (_req, res) => {
  let connection;
  try { connection = await pool.getConnection(); res.json({ rows: await getHospitalHolidays(connection) }); }
  catch (error) { console.error(error); res.status(500).json({ error: 'โหลดรายการวันหยุดไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/holidays', requireAdmin, requireRoles('admin'), async (req, res) => {
  const date = String(req.body?.date || '').trim(), name = String(req.body?.name || '').trim();
  if (!validCalendarDate(date) || !name || name.length > 120) return res.status(400).json({ error: 'กรุณาระบุวันที่และชื่อวันหยุดให้ถูกต้อง (ไม่เกิน 120 ตัวอักษร)' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const existing = await getHospitalHolidays(connection);
    if (existing.some(item => item.date === date)) { await connection.rollback(); return res.status(409).json({ error: 'วันที่นี้ถูกเพิ่มเป็นวันหยุดไว้แล้ว' }); }
    if (existing.length >= 200) { await connection.rollback(); return res.status(409).json({ error: 'จำนวนวันหยุดครบขีดจำกัด 200 วันแล้ว กรุณาลบวันหยุดเก่าออกก่อน' }); }
    const next = [...existing, { date, name }].sort((a, b) => a.date.localeCompare(b.date));
    await connection.query("INSERT INTO system_settings (setting_key,setting_value) VALUES ('hospital_holidays',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)", [JSON.stringify(next)]);
    await writeAudit(connection, req.admin, 'holiday_added', 'system_setting', date, name);
    await connection.commit();
    res.status(201).json({ ok: true, row: { date, name }, rows: next });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'เพิ่มวันหยุดไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.delete('/api/admin/holidays/:date', requireAdmin, requireRoles('admin'), async (req, res) => {
  const date = String(req.params.date || '').trim();
  if (!validCalendarDate(date)) return res.status(400).json({ error: 'รูปแบบวันที่ไม่ถูกต้อง' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const existing = await getHospitalHolidays(connection);
    const target = existing.find(item => item.date === date);
    if (!target) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบวันหยุดที่เลือก' }); }
    const next = existing.filter(item => item.date !== date);
    await connection.query("INSERT INTO system_settings (setting_key,setting_value) VALUES ('hospital_holidays',?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)", [JSON.stringify(next)]);
    await writeAudit(connection, req.admin, 'holiday_removed', 'system_setting', date, target.name);
    await connection.commit();
    res.json({ ok: true, rows: next });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'ลบวันหยุดไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/admin/kiosk-devices', requireAdmin, requireRoles('admin'), async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const registry = await readKioskRegistry();
    res.json({ devices: registry.devices.map(({ tokenHash, ...device }) => ({ ...device, trustedCheckin: device.trustedCheckin === true })) });
  } catch (error) {
    console.error('Kiosk devices list:', error.code || error.name);
    res.status(503).json({ error: 'โหลดรายชื่อตู้ Kiosk ไม่สำเร็จ' });
  }
});

app.patch('/api/admin/kiosk-devices/:id', requireAdmin, requireRoles('admin'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  const id = String(req.params.id || '');
  const hasEnabled = Object.hasOwn(req.body, 'enabled');
  const hasTrusted = Object.hasOwn(req.body, 'trustedCheckin');
  if (!validKioskId(id) || (!hasEnabled && !hasTrusted) || (hasEnabled && typeof req.body.enabled !== 'boolean') || (hasTrusted && typeof req.body.trustedCheckin !== 'boolean')) {
    return res.status(400).json({ error: 'ข้อมูลการตั้งค่าตู้ไม่ถูกต้อง' });
  }
  let connection;
  try {
    const file = kioskRegistryPath();
    const registry = await readKioskRegistry(file);
    const device = registry.devices.find(item => item.id === id);
    if (!device) return res.status(404).json({ error: 'ไม่พบตู้ Kiosk ที่ระบุ' });
    if (hasEnabled) device.enabled = req.body.enabled;
    if (hasTrusted) device.trustedCheckin = req.body.trustedCheckin;
    device.updatedAt = new Date().toISOString();
    const temp = file + '.tmp';
    await fs.writeFile(temp, JSON.stringify(registry, null, 2), { mode: 0o600 });
    await fs.rename(temp, file);
    connection = await pool.getConnection();
    await writeAudit(connection, req.admin, 'kiosk_device_updated', 'kiosk_device', id, `enabled=${device.enabled}, trustedCheckin=${device.trustedCheckin === true}`);
    const { tokenHash, ...sanitized } = device;
    res.json({ ok: true, device: { ...sanitized, trustedCheckin: sanitized.trustedCheckin === true } });
  } catch (error) {
    console.error('Kiosk device update:', error.code || error.name);
    res.status(500).json({ error: 'อัปเดตสถานะตู้ Kiosk ไม่สำเร็จ' });
  } finally { connection?.release(); }
});

const dirStats = async dir => {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    let count = 0, totalBytes = 0;
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const stat = await fs.stat(path.join(dir, entry.name)).catch(() => null);
      if (stat) { count++; totalBytes += stat.size; }
    }
    return { count, totalBytes };
  } catch { return { count: 0, totalBytes: 0 }; }
};

app.get('/api/admin/system-status', requireAdmin, requireRoles('admin'), async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const rootDir = path.resolve(import.meta.dirname, '..');
  const localDir = path.join(rootDir, '.local');
  let connection;
  try {
    connection = await pool.getConnection();
    const [[counts], [deptCounts]] = await Promise.all([
      connection.query("SELECT COUNT(*) today_total FROM appointments WHERE appointment_date=CURRENT_DATE AND status<>'cancelled'"),
      connection.query('SELECT COUNT(*) total, SUM(is_active=1) active FROM departments')
    ]);
    let lastBackup = null, backupSchedule = null, snapshotCount = 0;
    try { lastBackup = JSON.parse((await fs.readFile(path.join(localDir, 'backup-last-run.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch {}
    try { backupSchedule = JSON.parse((await fs.readFile(path.join(localDir, 'backup-schedule.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch {}
    try {
      const snaps = await fs.readdir(path.join(localDir, 'backups', 'snapshots'), { withFileTypes: true });
      snapshotCount = snaps.filter(entry => entry.isDirectory()).length;
    } catch {}
    const [media, voiceCache, registry] = await Promise.all([
      dirStats(mediaDirectory),
      dirStats(voiceCacheDirectory),
      readKioskRegistry().catch(() => ({ devices: [] }))
    ]);
    res.json({
      ok: true,
      database: 'connected',
      uptimeSeconds: Math.round(process.uptime()),
      serverTime: new Date().toISOString(),
      departments: { total: Number(deptCounts.total || 0), active: Number(deptCounts.active || 0) },
      todayAppointments: Number(counts.today_total || 0),
      kiosks: { total: registry.devices.length, enabled: registry.devices.filter(d => d.enabled).length },
      media,
      voiceCache,
      backup: {
        snapshotCount,
        hasSecondaryDestination: Boolean(backupSchedule?.destination),
        scheduleTime: backupSchedule?.time || null,
        lastRun: lastBackup ? {
          startedAt: lastBackup.startedAt || null,
          finishedAt: lastBackup.finishedAt || null,
          status: lastBackup.status || 'unknown',
          hasSecondaryCopy: Boolean(lastBackup.secondaryFolder),
          error: lastBackup.error || null
        } : null
      }
    });
  } catch (error) {
    console.error('System status:', error.code || error.name);
    res.status(500).json({ error: 'โหลดสถานะระบบไม่สำเร็จ' });
  } finally { connection?.release(); }
});

let manualBackupInProgress = false;
app.post('/api/admin/backups/run', requireAdmin, requireRoles('admin'), async (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (manualBackupInProgress) return res.status(409).json({ error: 'กำลังสำรองข้อมูลอยู่ กรุณารอสักครู่' });
  manualBackupInProgress = true;
  const rootDir = path.resolve(import.meta.dirname, '..');
  const localDir = path.join(rootDir, '.local');
  const startedAt = new Date().toISOString();
  let connection;
  try {
    const manager = createBackupManager({ root: rootDir });
    const backup = await manager.backup();
    let secondaryFolder = null, status = 'local_only';
    try {
      const cfg = JSON.parse((await fs.readFile(path.join(localDir, 'backup-schedule.json'), 'utf8')).replace(/^\uFEFF/, ''));
      if (cfg?.destination) {
        const copied = await manager.mirror(backup.folder, cfg.destination);
        secondaryFolder = copied.folder;
        status = 'success';
      }
    } catch { /* secondary optional */ }
    const finishedAt = new Date().toISOString();
    const record = { startedAt, finishedAt, status, localFolder: backup.folder, secondaryFolder };
    const resultFile = path.join(localDir, 'backup-last-run.json');
    await fs.writeFile(resultFile + '.tmp', JSON.stringify(record, null, 2));
    await fs.rename(resultFile + '.tmp', resultFile);
    connection = await pool.getConnection();
    await writeAudit(connection, req.admin, 'manual_backup_created', 'backup', path.basename(backup.folder), status);
    res.status(201).json({ ok: true, status, finishedAt, hasSecondaryCopy: Boolean(secondaryFolder) });
  } catch (error) {
    console.error('Manual backup:', error.code || error.message);
    res.status(error.code === 'BACKUP_LOCKED' ? 409 : 500).json({ error: error.code === 'BACKUP_LOCKED' ? 'มีงานสำรองหรือกู้คืนกำลังทำงานอยู่ กรุณารอสักครู่' : 'สำรองข้อมูลไม่สำเร็จ กรุณาตรวจสอบระบบ' });
  } finally {
    manualBackupInProgress = false;
    connection?.release();
  }
});

app.get('/api/admin/booking-settings', requireAdmin, requireRoles('admin','clinic'), async (req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    if (req.query.scope === 'all') {
      if (req.admin.role !== 'admin') return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบที่ตั้งค่าทุกแผนกได้' });
      const departments = await connection.query('SELECT id,name,code FROM departments WHERE is_active=1 ORDER BY id');
      const rows = [];
      for (const department of departments) rows.push({ department, ...(await getBookingSettings(connection, department.id)) });
      return res.json({ rows });
    }
    const departmentId = req.query.departmentId == null || req.query.departmentId === '' ? null : Number(req.query.departmentId);
    if (req.admin.role === 'clinic' && departmentId !== Number(req.admin.department_id)) return res.status(403).json({ error: 'ตั้งค่าได้เฉพาะแผนกของบัญชีนี้' });
    if (departmentId == null) return res.json(await getBookingSettings(connection));
    if (!Number.isSafeInteger(departmentId) || departmentId < 1) return res.status(400).json({ error: 'กรุณาเลือกแผนก' });
    const rows = await connection.query('SELECT id,name,code FROM departments WHERE id=? LIMIT 1', [departmentId]);
    if (!rows.length) return res.status(404).json({ error: 'ไม่พบแผนก' });
    res.json({ ...(await getBookingSettings(connection, departmentId)), department: rows[0] });
  }
  catch (error) { console.error(error); res.status(500).json({ error: 'โหลดการตั้งค่าการรับคิวไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.patch('/api/admin/booking-settings', requireAdmin, requireRoles('admin','clinic'), async (req, res) => {
  const bulk = Object.hasOwn(req.body, 'departmentIds');
  const departmentIds = req.body.departmentIds;
  if (bulk && req.admin.role !== 'admin') return res.status(403).json({ error: 'เฉพาะผู้ดูแลระบบที่ตั้งค่าทุกแผนกได้' });
  if (bulk && (!Array.isArray(departmentIds) || !departmentIds.length || departmentIds.length > 200 || departmentIds.some(id => !Number.isSafeInteger(id) || id < 1) || new Set(departmentIds).size !== departmentIds.length || req.body.departmentId != null)) {
    return res.status(400).json({ error: 'รายการแผนกไม่ถูกต้อง กรุณาโหลดการตั้งค่าอีกครั้ง' });
  }
  const departmentId = req.body.departmentId == null || req.body.departmentId === '' ? null : Number(req.body.departmentId);
  if (req.admin.role === 'clinic' && departmentId !== Number(req.admin.department_id)) return res.status(403).json({ error: 'ตั้งค่าได้เฉพาะแผนกของบัญชีนี้' });
  const bookingEnabled = req.body.bookingEnabled ?? true;
  const slotCapacity = Number(req.body.slotCapacity), slotMinutes = Number(req.body.slotMinutes ?? 20), daysAhead = Number(req.body.daysAhead ?? 10);
  const startTime = String(req.body.startTime ?? '08:00'), endTime = String(req.body.endTime ?? '12:00'), weekdays = req.body.weekdays ?? [1, 2, 3, 4, 5];
  const breakStart = String(req.body.breakStart ?? '').trim(), breakEnd = String(req.body.breakEnd ?? '').trim();
  const hasBreak = Boolean(breakStart || breakEnd);
  if (departmentId != null && (!Number.isSafeInteger(departmentId) || departmentId < 1)) return res.status(400).json({ error: 'กรุณาเลือกแผนก' });
  if (typeof bookingEnabled !== 'boolean') return res.status(400).json({ error: 'สถานะการรับคิวไม่ถูกต้อง' });
  if (!Number.isInteger(slotCapacity) || slotCapacity < 1 || slotCapacity > 100) return res.status(400).json({ error: 'จำนวนผู้รับบริการต้องเป็นเลขจำนวนเต็ม 1–100 คน' });
  if (!validTime(startTime) || !validTime(endTime) || minutesOf(startTime) >= minutesOf(endTime)) return res.status(400).json({ error: 'เวลาเริ่มและเวลาสิ้นสุดไม่ถูกต้อง' });
  if (hasBreak && (!validTime(breakStart) || !validTime(breakEnd) || minutesOf(breakStart) <= minutesOf(startTime) || minutesOf(breakStart) >= minutesOf(breakEnd) || minutesOf(breakEnd) >= minutesOf(endTime))) {
    return res.status(400).json({ error: 'ช่วงเวลาพักต้องอยู่ระหว่างเวลาเริ่มและเวลาสิ้นสุด และต้องระบุครบทั้งเวลาเริ่มและสิ้นสุด' });
  }
  if (![10, 15, 20, 30, 60].includes(slotMinutes)) return res.status(400).json({ error: 'ระยะเวลาต่อช่วงไม่ถูกต้อง' });
  if (!Number.isInteger(daysAhead) || daysAhead < 1 || daysAhead > 60) return res.status(400).json({ error: 'จำนวนวันล่วงหน้าต้องอยู่ระหว่าง 1–60 วัน' });
  if (!Array.isArray(weekdays) || !weekdays.length || weekdays.some(day => !Number.isInteger(day) || day < 0 || day > 6)) return res.status(400).json({ error: 'กรุณาเลือกวันให้บริการอย่างน้อย 1 วัน' });
  if (!slotsFromSettings({ startTime, endTime, breakStart, breakEnd, slotMinutes }).length) return res.status(400).json({ error: 'ช่วงเวลาต้องยาวพอสำหรับอย่างน้อย 1 คิว' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const settings = { bookingEnabled, slotCapacity, startTime, endTime, breakStart: hasBreak ? breakStart : '', breakEnd: hasBreak ? breakEnd : '', slotMinutes, daysAhead, weekdays: [...new Set(weekdays)].sort() };
    const breakNote = hasBreak ? ` (พัก ${breakStart}-${breakEnd})` : '';
    if (bulk) {
      const departments = await connection.query(`SELECT id,name FROM departments WHERE id IN (${departmentIds.map(() => '?').join(',')}) AND is_active=1 ORDER BY id FOR UPDATE`, departmentIds);
      if (departments.length !== departmentIds.length) {
        await connection.rollback();
        return res.status(409).json({ error: 'มีแผนกถูกปิดหรือไม่พบแผนก ยังไม่ได้บันทึกทั้งชุด กรุณาโหลดการตั้งค่าอีกครั้ง' });
      }
      for (const department of departments) {
        await connection.query('INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)', [`department_booking_${department.id}`, JSON.stringify(settings)]);
        await writeAudit(connection, req.admin, 'booking_settings_updated', 'department', department.id, `${department.name}: ${startTime}-${endTime}${breakNote}, ${slotMinutes} นาที, ${slotCapacity} คน`);
      }
    } else if (departmentId == null) {
      const entries = { booking_enabled: bookingEnabled ? '1' : '0', slot_capacity: String(slotCapacity), booking_start_time: startTime, booking_end_time: endTime, booking_break_start: settings.breakStart, booking_break_end: settings.breakEnd, booking_slot_minutes: String(slotMinutes), booking_days_ahead: String(daysAhead), booking_weekdays: JSON.stringify(settings.weekdays) };
      for (const [key, value] of Object.entries(entries)) await connection.query('INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)', [key, value]);
      await writeAudit(connection, req.admin, 'booking_settings_updated', 'system_setting', 'booking', `${startTime}-${endTime}${breakNote}, ${slotMinutes} นาที, ${slotCapacity} คน`);
    } else {
      const departments = await connection.query('SELECT name FROM departments WHERE id=? LIMIT 1 FOR UPDATE', [departmentId]);
      if (!departments.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบแผนก' }); }
      await connection.query('INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?) ON DUPLICATE KEY UPDATE setting_value=VALUES(setting_value)', [`department_booking_${departmentId}`, JSON.stringify(settings)]);
      await writeAudit(connection, req.admin, 'booking_settings_updated', 'department', departmentId, `${departments[0].name}: ${startTime}-${endTime}${breakNote}, ${slotMinutes} นาที, ${slotCapacity} คน`);
    }
    const responseSettings = { bookingEnabled, slotCapacity, startTime, endTime, ...(hasBreak || Object.hasOwn(req.body, 'breakStart') || Object.hasOwn(req.body, 'breakEnd') ? { breakStart: settings.breakStart, breakEnd: settings.breakEnd } : {}), slotMinutes, daysAhead, weekdays: settings.weekdays };
    await connection.commit(); res.json({ ok: true, ...(bulk ? { departmentIds } : departmentId == null ? {} : { departmentId }), ...responseSettings });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'บันทึกจำนวนผู้รับบริการไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/admin/display-videos', requireAdmin, requireRoles('admin'), async (_req, res) => {
  let connection;
  try { connection = await pool.getConnection(); const rows = await connection.query("SELECT v.id,v.title,v.source_type,v.youtube_url,v.media_filename,v.starts_at,v.ends_at,v.is_active,v.sort_order,v.created_at,(SELECT GROUP_CONCAT(vd.department_id ORDER BY vd.department_id) FROM display_video_departments vd WHERE vd.display_video_id=v.id) department_ids FROM display_videos v ORDER BY v.sort_order,v.id"); res.json({ rows: rows.map(row => ({ ...row, department_ids: row.department_ids ? String(row.department_ids).split(',').map(Number) : [] })) }); }
  catch (error) { console.error(error); res.status(500).json({ error: 'โหลดรายการวิดีโอไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/display-videos/upload', requireAdmin, requireRoles('admin'), async (req, res) => {
  const title = String(req.query.title || '').trim().slice(0, 180);
  const contentType = String(req.get('content-type') || '').toLowerCase();
  if (!title || !contentType.startsWith('video/mp4')) return res.status(400).json({ error: 'กรุณาเลือกไฟล์ MP4 ที่ถูกต้องและระบุชื่อวิดีโอ' });
  let metadata; try { metadata = parseVideoMetadata(req.query); } catch { return res.status(400).json({ error: 'แผนกหรือช่วงเวลาเผยแพร่ไม่ถูกต้อง' }); }
  const maxBytes = 200 * 1024 * 1024;
  const filename = `${crypto.randomUUID()}.mp4`, file = path.join(mediaDirectory, filename);
  let connection, fileWritten = false, totalBytes = 0;
  try {
    await fs.mkdir(mediaDirectory, { recursive: true });
    await new Promise((resolve, reject) => {
      const output = createWriteStream(file, { flags: 'wx', mode: 0o600 });
      fileWritten = true;
      const headerChunks = [];
      let headerBytes = 0, settled = false;
      const fail = (status, message) => {
        if (settled) return;
        settled = true;
        const done = () => reject(Object.assign(new Error(message), { status }));
        if (output.closed) return done();
        output.once('close', done);
        output.destroy();
      };
      output.on('error', error => { if (!settled) { settled = true; reject(error); } });
      output.on('finish', () => {
        if (settled) return;
        const header = Buffer.concat(headerChunks);
        if (totalBytes < 12 || header.subarray(4, 8).toString('ascii') !== 'ftyp') {
          return fail(400, 'กรุณาเลือกไฟล์ MP4 ที่ถูกต้องและระบุชื่อวิดีโอ');
        }
        settled = true;
        resolve();
      });
      req.on('aborted', () => fail(499, 'ยกเลิกการอัปโหลด'));
      req.on('error', error => { if (!settled) { settled = true; output.destroy(); reject(error); } });
      req.on('data', chunk => {
        if (settled) return;
        totalBytes += chunk.length;
        if (totalBytes > maxBytes) { req.resume(); return fail(413, 'ไฟล์วิดีโอมีขนาดเกิน 200 MB'); }
        if (headerBytes < 12) {
          const take = chunk.subarray(0, 12 - headerBytes);
          headerChunks.push(take);
          headerBytes += take.length;
          if (headerBytes >= 12 && Buffer.concat(headerChunks).subarray(4, 8).toString('ascii') !== 'ftyp') {
            req.resume();
            return fail(400, 'กรุณาเลือกไฟล์ MP4 ที่ถูกต้องและระบุชื่อวิดีโอ');
          }
        }
        if (!output.write(chunk)) {
          req.pause();
          output.once('drain', () => { if (!settled) req.resume(); });
        }
      });
      req.on('end', () => { if (!settled) output.end(); });
    });
    connection = await pool.getConnection(); await connection.beginTransaction();
    const [orderRow] = await connection.query('SELECT COALESCE(MAX(sort_order),0)+1 next_order FROM display_videos');
    const result = await connection.query("INSERT INTO display_videos (title,source_type,media_filename,starts_at,ends_at,sort_order,created_by) VALUES (?,'local',?,?,?,?,?)", [title,filename,metadata.startsAt,metadata.endsAt,orderRow.next_order,req.admin.id]);
    await saveVideoDepartments(connection, result.insertId, metadata.departmentIds);
    await writeAudit(connection, req.admin, 'display_video_uploaded', 'display_video', result.insertId, `${title} (${Math.ceil(totalBytes / 1048576)} MB)`);
    await connection.commit(); res.status(201).json({ id: result.insertId });
  } catch (error) {
    await connection?.rollback();
    if (fileWritten) await fs.unlink(file).catch(() => {});
    if (error.status) { if (!res.headersSent && !res.destroyed) res.status(error.status).json({ error: error.message }); return; }
    console.error(error); if (!res.headersSent && !res.destroyed) res.status(500).json({ error: 'อัปโหลดวิดีโอไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.post('/api/admin/display-videos', requireAdmin, requireRoles('admin'), async (req, res) => {
  const title = String(req.body.title || 'วิดีโอความรู้').trim().slice(0, 180), youtubeUrl = String(req.body.youtubeUrl || '').trim();
  if (!title || !/^https?:\/\/(?:www\.)?(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)[A-Za-z0-9_-]{6,}/i.test(youtubeUrl)) return res.status(400).json({ error: 'กรุณากรอกชื่อและลิงก์ YouTube ให้ถูกต้อง' });
  let metadata; try { metadata = parseVideoMetadata(req.body); } catch { return res.status(400).json({ error: 'แผนกหรือช่วงเวลาเผยแพร่ไม่ถูกต้อง' }); }
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const [orderRow] = await connection.query('SELECT COALESCE(MAX(sort_order),0)+1 next_order FROM display_videos');
    const result = await connection.query("INSERT INTO display_videos (title,source_type,youtube_url,starts_at,ends_at,sort_order,created_by) VALUES (?,'youtube',?,?,?,?,?)", [title,youtubeUrl,metadata.startsAt,metadata.endsAt,orderRow.next_order,req.admin.id]);
    await saveVideoDepartments(connection, result.insertId, metadata.departmentIds);
    await writeAudit(connection, req.admin, 'display_video_added', 'display_video', result.insertId, title);
    await connection.commit(); res.status(201).json({ id: result.insertId });
  } catch (error) { await connection?.rollback(); if (error.code==='ER_DUP_ENTRY') return res.status(409).json({ error: 'ลิงก์วิดีโอนี้มีอยู่แล้ว' }); console.error(error); res.status(500).json({ error: 'เพิ่มวิดีโอไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.patch('/api/admin/display-videos/:id', requireAdmin, requireRoles('admin'), async (req, res) => {
  const id=Number(req.params.id),hasStatus=Object.hasOwn(req.body,'isActive'),isActive=req.body.isActive===true||req.body.isActive===1,hasMetadata=['title','departmentIds','startsAt','endsAt'].some(key=>Object.hasOwn(req.body,key)),hasOrder=Object.hasOwn(req.body,'sortOrder'),sortOrder=Number(req.body.sortOrder);
  if(!Number.isInteger(id))return res.status(400).json({error:'รหัสวิดีโอไม่ถูกต้อง'});
  if(hasStatus && typeof req.body.isActive!=='boolean')return res.status(400).json({error:'สถานะวิดีโอไม่ถูกต้อง'});
  if(hasOrder && (!Number.isSafeInteger(sortOrder)||sortOrder<1))return res.status(400).json({error:'ลำดับวิดีโอไม่ถูกต้อง'});
  let metadata,title;
  if(hasMetadata){title=String(req.body.title||'').trim().slice(0,180);try{metadata=parseVideoMetadata(req.body)}catch{return res.status(400).json({error:'แผนกหรือช่วงเวลาเผยแพร่ไม่ถูกต้อง'})}if(!title)return res.status(400).json({error:'กรุณาระบุชื่อวิดีโอ'})}
  let connection;
  try{connection=await pool.getConnection();await connection.beginTransaction();const rows=await connection.query('SELECT id FROM display_videos WHERE id=? FOR UPDATE',[id]);if(!rows.length){await connection.rollback();return res.status(404).json({error:'ไม่พบวิดีโอ'})}if(hasStatus){await connection.query('UPDATE display_videos SET is_active=? WHERE id=?',[isActive,id]);await writeAudit(connection,req.admin,'display_video_status_changed','display_video',id,isActive?'active':'inactive')}if(hasMetadata){await connection.query('UPDATE display_videos SET title=?,starts_at=?,ends_at=? WHERE id=?',[title,metadata.startsAt,metadata.endsAt,id]);await connection.query('DELETE FROM display_video_departments WHERE display_video_id=?',[id]);await saveVideoDepartments(connection,id,metadata.departmentIds);await writeAudit(connection,req.admin,'display_video_updated','display_video',id,`${title}: ${metadata.departmentIds.length?'selected departments':'all departments'}`)}if(hasOrder){const all=await connection.query('SELECT id FROM display_videos ORDER BY sort_order,id');const ids=all.map(row=>row.id).filter(item=>item!==id);const position=Math.min(sortOrder,ids.length+1)-1;ids.splice(position,0,id);for(let index=0;index<ids.length;index++)await connection.query('UPDATE display_videos SET sort_order=? WHERE id=?',[index+1,ids[index]]);await writeAudit(connection,req.admin,'display_video_reordered','display_video',id,`ลำดับที่ ${position+1}`)}await connection.commit();res.json({ok:true})}
  catch(error){await connection?.rollback();console.error(error);res.status(500).json({error:'แก้ไขวิดีโอไม่สำเร็จ'})}finally{connection?.release()}
});

app.delete('/api/admin/display-videos/:id', requireAdmin, requireRoles('admin'), async (req, res) => {
  const id=Number(req.params.id);if(!Number.isInteger(id))return res.status(400).json({error:'รหัสวิดีโอไม่ถูกต้อง'});
  let connection;
  try{connection=await pool.getConnection();const rows=await connection.query('SELECT title,media_filename FROM display_videos WHERE id=?',[id]);if(!rows.length)return res.status(404).json({error:'ไม่พบวิดีโอ'});await connection.query('DELETE FROM display_videos WHERE id=?',[id]);await writeAudit(connection,req.admin,'display_video_deleted','display_video',id,rows[0].title);if(rows[0].media_filename)await fs.unlink(path.join(mediaDirectory,rows[0].media_filename)).catch(error=>{if(error.code!=='ENOENT')console.error(error)});res.json({ok:true})}
  catch(error){console.error(error);res.status(500).json({error:'ลบวิดีโอไม่สำเร็จ'})}finally{connection?.release()}
});

app.patch('/api/admin/me/password', requireAdmin, async (req, res) => {
  const currentPassword = String(req.body.currentPassword || ''), newPassword = String(req.body.newPassword || '');
  if (newPassword.length < 8) return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัวอักษร' });
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query('SELECT password_hash FROM admin_users WHERE id=? LIMIT 1', [req.admin.id]);
    if (!rows.length || !(await verifyPassword(currentPassword, rows[0].password_hash))) return res.status(401).json({ error: 'รหัสผ่านปัจจุบันไม่ถูกต้อง' });
    await connection.beginTransaction();
    await connection.query('UPDATE admin_users SET password_hash=? WHERE id=?', [await hashPassword(newPassword), req.admin.id]);
    await connection.query('DELETE FROM admin_sessions WHERE admin_user_id=? AND token_hash<>?', [req.admin.id, sha256(req.get('authorization').replace(/^Bearer\s+/i, ''))]);
    await writeAudit(connection, req.admin, 'own_password_changed', 'admin_user', req.admin.id);
    await connection.commit();
    res.json({ ok: true });
  } catch (error) {
    await connection?.rollback(); console.error(error); res.status(500).json({ error: 'เปลี่ยนรหัสผ่านไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.get('/api/admin/staff', requireAdmin, requireRoles('admin'), async (_req, res) => {
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query('SELECT u.id,u.username,u.display_name,u.role,u.department_id,d.name department_name,u.is_active,u.last_login_at,u.created_at FROM admin_users u LEFT JOIN departments d ON d.id=u.department_id ORDER BY u.is_active DESC,u.display_name');
    res.json({ rows });
  } catch (error) { console.error(error); res.status(500).json({ error: 'โหลดบัญชีเจ้าหน้าที่ไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.get('/api/admin/audit-logs', requireAdmin, requireRoles('admin'), async (req, res) => {
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  let connection;
  try {
    connection = await pool.getConnection();
    const rows = await connection.query('SELECT id,actor,action,target_type,target_id,details,created_at FROM system_audit_logs ORDER BY id DESC LIMIT ?', [limit]);
    res.json({ rows });
  } catch (error) { console.error(error); res.status(500).json({ error: 'โหลดประวัติการทำงานไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/staff', requireAdmin, requireRoles('admin'), async (req, res) => {
  const username = String(req.body.username || '').trim().toLowerCase();
  const displayName = String(req.body.displayName || '').trim();
  const password = String(req.body.password || ''), role = String(req.body.role || ''), departmentId = role === 'clinic' ? Number(req.body.departmentId) : null;
  if (!/^[a-z0-9._-]{3,40}$/.test(username) || !displayName || password.length < 8 || !['admin','clinic','reception'].includes(role) || (role === 'clinic' && !Number.isInteger(departmentId))) return res.status(400).json({ error: 'ข้อมูลบัญชีไม่ถูกต้อง กรุณาเลือกแผนกสำหรับบัญชีห้องตรวจ' });
  let connection;
  try {
    connection = await pool.getConnection();
    await connection.beginTransaction();
    const result = await connection.query('INSERT INTO admin_users (username,display_name,password_hash,role,department_id) VALUES (?,?,?,?,?)', [username, displayName, await hashPassword(password), role, departmentId]);
    await writeAudit(connection, req.admin, 'staff_created', 'admin_user', result.insertId, `${username} (${role})`);
    await connection.commit();
    res.status(201).json({ id: result.insertId, username, displayName, role });
  } catch (error) {
    await connection?.rollback();
    if (error.code === 'ER_DUP_ENTRY') return res.status(409).json({ error: 'ชื่อผู้ใช้นี้มีอยู่แล้ว' });
    console.error(error); res.status(500).json({ error: 'เพิ่มบัญชีไม่สำเร็จ' });
  } finally { connection?.release(); }
});

app.patch('/api/admin/staff/:id', requireAdmin, requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id), displayName = String(req.body.displayName || '').trim(), role = String(req.body.role || ''), departmentId = role === 'clinic' ? Number(req.body.departmentId) : null;
  const isActive = req.body.isActive === true || req.body.isActive === 1;
  if (!Number.isInteger(id) || !displayName || !['admin','clinic','reception'].includes(role) || (role === 'clinic' && !Number.isInteger(departmentId))) return res.status(400).json({ error: 'ข้อมูลบัญชีไม่ถูกต้อง กรุณาเลือกแผนกสำหรับบัญชีห้องตรวจ' });
  if (id === Number(req.admin.id) && (!isActive || role !== 'admin')) return res.status(409).json({ error: 'ไม่สามารถลดสิทธิ์หรือปิดบัญชีของตนเองได้' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const result = await connection.query('UPDATE admin_users SET display_name=?,role=?,department_id=?,is_active=? WHERE id=?', [displayName, role, departmentId, isActive, id]);
    if (!result.affectedRows) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบบัญชีเจ้าหน้าที่' }); }
    if (!isActive) await connection.query('DELETE FROM admin_sessions WHERE admin_user_id=?', [id]);
    await writeAudit(connection, req.admin, 'staff_updated', 'admin_user', id, `role=${role}, active=${isActive}`);
    await connection.commit(); res.json({ ok: true });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'แก้ไขบัญชีไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.delete('/api/admin/staff/:id', requireAdmin, requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id)) return res.status(400).json({ error: 'หมายเลขบัญชีไม่ถูกต้อง' });
  if (id === Number(req.admin.id)) return res.status(409).json({ error: 'ไม่สามารถลบบัญชีของตนเองได้' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const rows = await connection.query('SELECT username FROM admin_users WHERE id=? FOR UPDATE', [id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบบัญชีเจ้าหน้าที่' }); }
    await writeAudit(connection, req.admin, 'staff_deleted', 'admin_user', id, rows[0].username);
    const result = await connection.query('DELETE FROM admin_users WHERE id=?', [id]);
    await connection.commit();
    res.json({ ok: true });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'ลบบัญชีไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.post('/api/admin/staff/:id/reset-password', requireAdmin, requireRoles('admin'), async (req, res) => {
  const id = Number(req.params.id), newPassword = String(req.body.newPassword || '');
  if (!Number.isInteger(id) || newPassword.length < 8) return res.status(400).json({ error: 'รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัวอักษร' });
  let connection;
  try {
    connection = await pool.getConnection(); await connection.beginTransaction();
    const rows = await connection.query('SELECT username FROM admin_users WHERE id=? FOR UPDATE', [id]);
    if (!rows.length) { await connection.rollback(); return res.status(404).json({ error: 'ไม่พบบัญชีเจ้าหน้าที่' }); }
    await connection.query('UPDATE admin_users SET password_hash=? WHERE id=?', [await hashPassword(newPassword), id]);
    await connection.query('DELETE FROM admin_sessions WHERE admin_user_id=?', [id]);
    await writeAudit(connection, req.admin, 'staff_password_reset', 'admin_user', id, rows[0].username);
    await connection.commit(); res.json({ ok: true });
  } catch (error) { await connection?.rollback(); console.error(error); res.status(500).json({ error: 'รีเซ็ตรหัสผ่านไม่สำเร็จ' }); }
  finally { connection?.release(); }
});

app.use('/api/kiosk/v1', createKioskRouter({ pool, getBookingSettings, getHospitalHolidays, getSystemSettings, slotsFromSettings, bookingDateAllowed, bookAppointment, checkIn, queueDisplay, publishQueueEvent }));

const port = Number(process.env.PORT || 3000);
app.listen(port, process.env.API_HOST || '127.0.0.1', () => console.log(`MediQueue API listening on ${port}`));
