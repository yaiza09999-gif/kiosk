import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import dotenv from 'dotenv';
import mariadb from 'mariadb';

export async function createTestServer({ identifierKey = crypto.randomBytes(32).toString('base64'), slotCapacity = 50, kioskDevicesFile = '', kioskRateLimit = 120, kioskDepartmentMap = {}, kioskTriageApproved = false } = {}) {
  const root = path.resolve(import.meta.dirname, '../../..');
  const env = { ...dotenv.parse(fs.readFileSync(path.join(root, 'api/.env'))), ...process.env };
  const database = 'mq_dept_test_' + crypto.randomBytes(8).toString('hex');
  const password = crypto.randomBytes(18).toString('base64url');
  const db = await mariadb.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306),
    user: env.DB_USER, password: env.DB_PASSWORD, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true, dateStrings: true });
  let server, logs = '', kioskDirectory;
  let kioskHeaders = {};
  const close = async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const exited = once(server, 'exit'); server.kill(); await exited;
    }
    try {
      if (!/^mq_dept_test_[a-f0-9]{16}$/.test(database)) throw new Error('Unexpected test database name');
      await db.query(`DROP DATABASE IF EXISTS \`${database}\``);
    } finally {
      await db.end();
      const kioskParent = path.join(root, '.local/kiosk-tests');
      if (kioskDirectory && kioskDirectory.startsWith(kioskParent + path.sep)) fs.rmSync(kioskDirectory, { recursive: true, force: true });
    }
  };
  try {
    const schema = fs.readFileSync(path.join(root, 'database/schema.sql'), 'utf8').replaceAll('hospital_queue', database);
    await db.query(schema);
    if (!kioskDevicesFile) {
      const parent = path.join(root, '.local/kiosk-tests'); fs.mkdirSync(parent, { recursive: true });
      kioskDirectory = fs.mkdtempSync(path.join(parent, 'fixture-'));
      kioskDevicesFile = path.join(kioskDirectory, 'devices.json');
      const key = 'mqk_' + crypto.randomBytes(32).toString('base64url');
      fs.writeFileSync(kioskDevicesFile, JSON.stringify({ version: 1, devices: [{ id: 'test-kiosk', name: 'Synthetic kiosk', enabled: true, permissions: ['read','book','checkin'], tokenHash: crypto.createHash('sha256').update(key).digest('hex') }] }));
      kioskHeaders = { 'X-Kiosk-Id': 'test-kiosk', Authorization: `Bearer ${key}` };
    }
    // Tests exercise booking rules independently of the calendar day they run.
    await db.query("UPDATE system_settings SET setting_value='[0,1,2,3,4,5,6]' WHERE setting_key='booking_weekdays'");
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = `scrypt:${salt}:${crypto.scryptSync(password, salt, 64).toString('hex')}`;
    for (const [username, role, department] of [['test_admin', 'admin', null], ['test_med', 'clinic', 1], ['test_reception', 'reception', null], ['test_unassigned', 'clinic', null]]) {
      await db.query('INSERT INTO admin_users (username,display_name,password_hash,role,department_id) VALUES (?,?,?,?,?)', [username, username, hash, role, department]);
    }
    const reservation = net.createServer();
    reservation.listen(0, '127.0.0.1'); await once(reservation, 'listening');
    const port = reservation.address().port;
    await new Promise(resolve => reservation.close(resolve));
    env.KIOSK_DEPARTMENT_MAP = JSON.stringify(kioskDepartmentMap);
    env.KIOSK_TRIAGE_APPROVED = kioskTriageApproved ? '1' : '0';
    server = spawn(process.execPath, ['server.js'], { cwd: path.join(root, 'api'),
      env: { ...env, DB_NAME: database, PORT: String(port), WEB_ORIGIN: 'http://localhost:8080', PATIENT_ID_ENCRYPTION_KEY: identifierKey, SLOT_CAPACITY: String(slotCapacity), BOOKING_RATE_LIMIT: '10000', CHECKIN_RATE_LIMIT: '10000', LOGIN_RATE_LIMIT: '10000', LOGIN_IP_RATE_LIMIT: '10000', KIOSK_DEVICES_FILE: kioskDevicesFile || path.join(root, '.local', 'nonexistent-test-kiosk-registry.json'), KIOSK_RATE_LIMIT: String(kioskRateLimit) }, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    server.stdout.on('data', chunk => { logs += chunk });
    server.stderr.on('data', chunk => { logs += chunk });
    const origin = `http://127.0.0.1:${port}`;
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      if (server.exitCode !== null) throw new Error('Test API stopped: ' + logs);
      try { const response = await fetch(origin + '/api/health', { signal: AbortSignal.timeout(1000) }); if (response.ok) { ready = true; break; } } catch {}
      await delay(100);
    }
    if (!ready) throw new Error('Test API not ready: ' + logs);
    const [clock] = await db.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today,DATE_FORMAT(CURRENT_DATE+INTERVAL 1 DAY,'%Y-%m-%d') tomorrow");
    return { db, origin, password, clock, close, kioskHeaders, hospitalLocation: { latitude: Number(env.HOSPITAL_LATITUDE), longitude: Number(env.HOSPITAL_LONGITUDE) } };
  } catch (error) { await close(); throw error; }
}
