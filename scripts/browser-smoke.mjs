import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local', 'browser-tests', 'package.json'));
const { chromium } = require('playwright');
const candidates = [
  'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
  'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe'
];
const executablePath = candidates.find(candidate => fs.existsSync(candidate));
if (!executablePath) throw new Error('ไม่พบ Microsoft Edge หรือ Google Chrome ในเครื่อง');

const base = process.env.MQ_SMOKE_URL || 'http://localhost:8081';
const browser = await chromium.launch({ executablePath, headless: true });
const failures = [];

async function checkPage(name, url, selector) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(`JavaScript: ${error.message}`));
  page.on('response', response => {
    const target = new URL(response.url());
    if (target.origin === new URL(base).origin && response.status() >= 400 && !target.pathname.startsWith('/api/')) errors.push(`${response.status()} ${target.pathname}`);
  });
  try { await page.goto(base + url, { waitUntil: 'domcontentloaded' }); await page.locator(selector).waitFor({ state: 'attached', timeout: 8000 }); }
  catch (error) { errors.push(error.message); }
  if (errors.length) failures.push({ name, errors });
  await page.close();
}

await checkPage('จองคิว', '/', '#bookingForm');
await checkPage('คำแนะนำเช็กอินที่ตู้', '/checkin.html', '#kioskCheckinNotice');
await checkPage('เข้าสู่ระบบเจ้าหน้าที่', '/admin/', '#loginForm');
await checkPage('หน้าจอคิว', '/display.html?department=MED', '#currentQueue');

// Exercise the protected settings UI with deterministic API fixtures. This catches
// missing assets, selector drift, uncaught errors and pages stuck at "กำลังโหลด".
{
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(`JavaScript: ${error.message}`));
  await page.addInitScript(() => sessionStorage.setItem('mq_admin_session', 'smoke-session'));
  await page.route('**/api/admin/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    const fixtures = {
      '/api/admin/me': { user: { id: 1, username: 'smoke', displayName: 'Smoke Test', role: 'admin' } },
      '/api/admin/departments': { rows: [{ id: 1, name: 'อายุรกรรม', code: 'MED', is_active: 1 }] },
      '/api/admin/system-settings': { hospitalName: 'โรงพยาบาลทดสอบ', hospitalPhone: '044-851-200', bookingClosedMessage: 'ปิดรับคิว', maxPatientBookings: 3, checkinEnabled: true, checkinEarlyMinutes: 60, checkinRadiusMeters: 250, announcementRepeats: 1 },
      '/api/admin/booking-settings': { rows: [{ department: { id: 1, name: 'อายุรกรรม', code: 'MED' }, bookingEnabled: true, startTime: '08:00', endTime: '12:00', slotMinutes: 20, slotCapacity: 6, daysAhead: 5, weekdays: [1,2,3,4,5] }] },
      '/api/admin/display-videos': { rows: [{ id: 1, title: 'วิดีโอทดสอบ', source_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=abcdefghijk', media_filename: null, starts_at: null, ends_at: null, department_ids: [1], is_active: 1 }] }
    };
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fixtures[pathname] || { ok: true }) });
  });
  try {
    await page.goto(base + '/admin/settings.html', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#currentUser')?.textContent.includes('Smoke Test'), null, { timeout: 8000 });
    await page.waitForFunction(() => !document.querySelector('#bookingFields')?.disabled && document.querySelectorAll('#departmentRows tr').length === 1, null, { timeout: 8000 });
    if (await page.locator('#bookingFields').isDisabled()) errors.push('ฟอร์มตั้งค่าคิวยังคงถูกปิดใช้งาน');
    if (await page.locator('#departmentRows tr').count() !== 1) errors.push('รายการแผนกไม่แสดงผล');
    if ((await page.locator('#bookingNotice').textContent()).includes('กำลังโหลด')) errors.push('หน้าตั้งค่าค้างที่กำลังโหลด');
    await page.locator('[data-video-edit="1"]').click();
    if (!(await page.locator('#videoEditDialog').isVisible())) errors.push('หน้าต่างแก้ไขวิดีโอไม่เปิด');
  } catch (error) { errors.push(error.message); }
  if (errors.length) failures.push({ name: 'ตั้งค่าระบบ', errors });
  await page.close();
}

await browser.close();
if (failures.length) {
  console.error(JSON.stringify({ ok: false, failures }, null, 2));
  process.exitCode = 1;
} else {
  console.log(JSON.stringify({ ok: true, checked: ['จองคิว','คำแนะนำเช็กอินที่ตู้','เข้าสู่ระบบเจ้าหน้าที่','หน้าจอคิว','ตั้งค่าระบบ'], browser: path.basename(executablePath) }, null, 2));
}
