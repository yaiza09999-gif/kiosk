// Visual checks use synthetic API fixtures only; no patient records are read/written.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const previews = path.join(root, '.local/previews/formal-theme');
await fs.mkdir(previews, { recursive: true });
const executablePath = (await Promise.all(['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe'].map(file => fs.access(file).then(() => file).catch(() => null)))).find(Boolean);
const browser = await chromium.launch({ executablePath, headless: true });
const department = { id: 1, name: 'อายุรกรรม', code: 'MED', is_active: 1 };
const bookingSettings = { bookingEnabled: true, startTime: '08:00', endTime: '12:00', slotMinutes: 20, slotCapacity: 6, daysAhead: 5, weekdays: [0,1,2,3,4,5,6] };
const settings = { hospitalName: 'โรงพยาบาลจัตุรัส', hospitalPhone: '044-851-200', bookingClosedMessage: 'ปิดรับคิว', maxPatientBookings: 3, checkinEnabled: true, checkinEarlyMinutes: 60, checkinRadiusMeters: 250, announcementRepeats: 1 };
const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Bangkok' }).format(new Date());
const user = { id: 1, username: 'preview', displayName: 'เจ้าหน้าที่ทดสอบ', role: 'admin', departmentId: null };
const fixtures = {
  '/api/departments': { rows: [department] },
  '/api/booking-settings': bookingSettings,
  '/api/public-settings': settings,
  '/api/availability': { slots: [{ value: '09:00', label: '09:00', available: 6 }], capacity: 6 },
  '/api/admin/me': { user },
  '/api/admin/departments': { rows: [department] },
  '/api/admin/system-settings': settings,
  '/api/admin/booking-settings': { ...bookingSettings, rows: [{ department, ...bookingSettings }] },
  '/api/admin/dashboard': { summary: { total: 12, confirmed: 5, checked_in: 4, in_exam: 1, completed: 2 }, departments: [{ ...department, total: 12 }] },
  '/api/admin/appointments': { rows: [{ id: 1, queue_number: '001', patient_name: 'ผู้ป่วยตัวอย่าง', phone: '', symptoms: 'มาตามนัด', department: department.name, appointment_date: today, appointment_time: '09:00:00', status: 'checked_in' }], total: 1, page: 1, limit: 20 },
  '/api/admin/new-registrations': { rows: [], total: 0, page: 1, pages: 1, limit: 100 },
  '/api/admin/staff': { rows: [{ id: 1, username: 'preview', display_name: 'เจ้าหน้าที่ทดสอบ', role: 'admin', is_active: 1 }] },
  '/api/admin/audit-logs': { rows: [] },
  '/api/admin/display-videos': { rows: [] },
  '/api/display-videos': { rows: [] },
  '/api/display-settings': { youtubeUrl: '' },
  '/api/queue-display': { department, current: { queue_number: '001', department: department.name, call_key: 'preview', call_count: 1 }, recent: [], upcoming: [{ queue_number: '002', department: department.name, appointment_time: '09:20', estimated_wait_minutes: 10 }], waiting: 4, notArrived: 5, averageServiceMinutes: 10, estimatedWaitMinutes: 40 },
  '/api/v1/config': { requiresBrowserLocation: false, hasFixedLocation: false, triageApproved: false, environment: 'live', registrationSystem: 'MediQueue', departments: [] },
  '/api/v1/patients/lookup': { patient: null },
  '/api/v1/patients/duplicate-check': { matches: [] },
  '/api/v1/patients': { patientId: 'synthetic-preview', reference: 'MQ-PREVIEW', hn: null },
  '/api/v1/appointments/lookup': { rows: [] }
};
const errors = [];
try {
  for (const width of [1440, 390]) {
    for (const item of [
      ['booking', '/', '#bookingForm', false],
      ['checkin', '/checkin.html', '#kioskCheckinNotice', false],
      ['login', '/admin/', '#loginForm', false],
      ['dashboard', '/admin/', '#adminShell', true],
      ['staff', '/admin/staff.html', '#staffRows', true],
      ['settings', '/admin/settings.html', '#bookingFields', true],
      ['display', '/display.html?department=MED', '#currentQueue', false],
      ['kiosk', '/', '#home.active', false]
    ]) {
      const [name, pathname, selector, authenticated] = item;
      const page = await browser.newPage({ viewport: { width, height: 1000 } });
      page.on('pageerror', error => errors.push(`${name}/${width}: ${error.message}`));
      if (authenticated) await page.addInitScript(() => sessionStorage.setItem('mq_admin_session', 'synthetic-preview'));
      await page.route('http://127.0.0.1:8787/**', route => route.fulfill({ headers: { 'Access-Control-Allow-Origin': 'http://127.0.0.1:5500' }, json: { ok: true, readers: [{ reader: 'Synthetic preview', flags: [] }] } }));
      await page.route('**/api/**', route => {
        const pathname = new URL(route.request().url()).pathname;
        if (pathname === '/api/queue-events') return route.fulfill({ contentType: 'text/event-stream', body: 'event: connected\ndata: {}\n\n' });
        return route.fulfill({ json: fixtures[pathname] || { ok: true } });
      });
      const base = name === 'kiosk' ? 'http://127.0.0.1:5500' : 'http://localhost:8081';
      await page.goto(base + pathname, { waitUntil: 'load' });
      await page.locator(selector).waitFor({ state: 'visible' });
      if (name === 'settings') await page.waitForFunction(() => !document.querySelector('#bookingFields').disabled);
      if (name === 'dashboard') await page.waitForFunction(() => document.querySelector('#statTotal').textContent === '12');
      if (name === 'staff') await page.waitForFunction(() => document.querySelector('#staffRows').textContent.includes('preview'));
      if (name === 'display') await page.waitForFunction(() => document.querySelector('#currentQueue').textContent.trim() === '001');
      await page.screenshot({ path: path.join(previews, `${name}-${width}.png`), fullPage: false, animations: 'disabled' });
      const dimensions = await page.evaluate(() => ({ viewport: innerWidth, document: document.documentElement.scrollWidth }));
      assert.ok(dimensions.document <= dimensions.viewport + 1, `${name}/${width} overflow: ${JSON.stringify(dimensions)}`);
      if (name === 'kiosk') {
        await page.locator('#homeManualLookup').click();
        await page.locator('#ph').fill('0123456789010');
        await page.locator('#g button[type="submit"]').click();
        await page.locator('#new.active').waitFor();
        await page.screenshot({ path: path.join(previews, `kiosk-register-${width}.png`), animations: 'disabled' });
        await page.locator('[name="first"]').fill('ตัวอย่าง'); await page.locator('[name="last"]').fill('ทดสอบ');
        await page.locator('[name="addressDetail"]').fill('ที่อยู่ตัวอย่าง');
        await page.locator('#p').selectOption('ชัยภูมิ'); await page.locator('#a').selectOption('จัตุรัส'); await page.locator('#t').selectOption('บ้านกอก');
        await page.locator('#f button[type="submit"]').click();
        await page.locator('#visitReason.active').waitFor();
        await page.screenshot({ path: path.join(previews, `kiosk-symptoms-${width}.png`), animations: 'disabled' });
      }
      console.log(`PASS ${name} ${width}px: no page overflow`);
      await page.close();
    }
  }
  assert.deepEqual(errors, []);
  console.log('PASS all formal-theme pages; previews: .local/previews/formal-theme');
} finally { await browser.close(); }
