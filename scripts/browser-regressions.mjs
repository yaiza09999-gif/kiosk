import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '..');
const require = createRequire(path.join(root, '.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const executablePath = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find(file => fs.existsSync(file));
const base = process.env.MQ_SMOKE_URL || 'http://localhost:8081';
const browser = await chromium.launch({ executablePath, headless: true });
let passed = 0;
const settings = { bookingEnabled: true, startTime: '08:00', endTime: '12:00', slotMinutes: 20, slotCapacity: 5, daysAhead: 10, weekdays: [1,2,3,4,5] };
const departments = [{ id: 1, name: 'One', code: 'MED', is_active: 1 }, { id: 2, name: 'Two', code: 'PED', is_active: 1 }];

async function check(name, run) {
  const page = await browser.newPage(); page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try { await run(page); assert.deepEqual(errors, []); console.log('PASS ' + name); passed++; }
  finally { await page.close(); }
}

async function settingsPage(page, role = 'admin') {
  const writes = [];
  await page.addInitScript(() => sessionStorage.setItem('mq_admin_session', 'regression-fixture'));
  await page.route('**/api/admin/**', async route => {
    const url = new URL(route.request().url());
    if (route.request().method() === 'PATCH') {
      writes.push({ path: url.pathname, body: route.request().postDataJSON() });
      return route.fulfill({ json: { ok: true } });
    }
    const own = { department: departments[0], ...settings };
    const fixtures = {
      '/api/admin/me': { user: { id: 1, displayName: 'Review', role, departmentId: role === 'clinic' ? 1 : null, departmentName: 'One' } },
      '/api/admin/departments': { rows: role === 'clinic' ? departments.slice(0, 1) : departments },
      '/api/admin/booking-settings': role === 'clinic' ? own : { rows: [own, { department: departments[1], ...settings, slotCapacity: 20, weekdays: [2,4] }] },
      '/api/admin/system-settings': { hospitalName: 'Test', hospitalPhone: '0123456789', bookingClosedMessage: 'Closed', maxPatientBookings: 3, checkinEnabled: true, checkinEarlyMinutes: 0, checkinRadiusMeters: 250, announcementRepeats: 1 },
      '/api/admin/display-videos': { rows: [] }
    };
    await route.fulfill({ json: fixtures[url.pathname] || {} });
  });
  await page.goto(base + '/admin/settings.html', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => !document.querySelector('#bookingFields')?.disabled);
  return writes;
}

try {
  await check('expired staff session clears patient data and ignores late responses', async page => {
    await page.addInitScript(() => sessionStorage.setItem('mq_admin_session', 'expired-session-fixture'));
    let expired = false, release;
    const gate = new Promise(resolve => { release = resolve; });
    const appointment = { id: 1, queue_number: '001', patient_name: 'Synthetic private name', phone: '0910000077', department: 'One', appointment_date: '2026-11-30', appointment_time: '09:00', status: 'checked_in', symptoms: 'Synthetic private symptoms' };
    await page.route('**/api/**', async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === '/api/queue-events') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
      if (expired && pathname === '/api/admin/dashboard') return route.fulfill({ status: 401, json: { error: 'Session expired' } });
      if (expired && pathname === '/api/admin/appointments') await gate;
      const fixtures = {
        '/api/admin/me': { user: { id: 1, role: 'admin', displayName: 'Synthetic admin' } },
        '/api/admin/departments': { rows: departments },
        '/api/admin/dashboard': { summary: {}, departments: [] },
        '/api/admin/appointments': { rows: [appointment], page: 1, limit: 20, total: 1 }
      };
      return route.fulfill({ json: fixtures[pathname] || {} });
    });
    await page.goto(base + '/admin/', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#appointmentRows').textContent.includes('Synthetic private name'));
    expired = true;
    await page.locator('#refresh').click();
    await page.locator('#loginView').waitFor({ state: 'visible' });
    assert.equal(await page.locator('#adminShell').isVisible(), false);
    assert.equal(await page.locator('#appointmentRows').textContent(), '');
    assert.equal(await page.evaluate(() => sessionStorage.getItem('mq_admin_session')), null);
    release(); await page.waitForLoadState('networkidle');
    assert.equal(await page.locator('#appointmentRows').textContent(), '');
    assert.equal(await page.locator('#adminShell').isVisible(), false);
  });
  await check('closed department to open department restores booking and uses the web proxy', async page => {
    const origins = new Set();
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url()); origins.add(url.origin);
      const fixtures = {
        '/api/departments': { rows: [{ name: 'Closed', code: 'CL' }, { name: 'Open', code: 'OP' }] },
        '/api/booking-settings': { ...settings, weekdays: [0,1,2,3,4,5,6], bookingEnabled: url.searchParams.get('department') !== 'Closed' },
        '/api/public-settings': { hospitalName: 'Test', hospitalPhone: '0123456789' },
        '/api/availability': { capacity: 10, slots: [{ value: '09:00', label: '09:00', available: 10 }] }
      };
      await route.fulfill({ json: fixtures[url.pathname] || {} });
    });
    await page.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await page.locator('input[value="Closed"]').check();
    await page.waitForFunction(() => document.querySelector('#nextStep').disabled);
    await page.locator('input[value="Open"]').check();
    await page.waitForFunction(() => !document.querySelector('#nextStep').disabled && document.querySelectorAll('#timeOptions input').length > 0);
    assert.deepEqual([...origins], [new URL(base).origin]);
  });

  await check('mixed department values require explicit choices and confirmation before any write', async page => {
    const writes = await settingsPage(page);
    assert.equal(await page.locator('#bookingDepartment').inputValue(), '1');
    await page.locator('#bookingDepartment').selectOption('all');
    assert.equal(await page.locator('#slotCapacity').inputValue(), '');
    assert.equal(await page.locator('#weekdays input:checked').count(), 0);
    await page.locator('#slotCapacity').fill('8'); await page.locator('#weekdays input[value="1"]').check();
    await page.locator('#bookingSettingsForm button[type="submit"]').click();
    assert.equal(writes.length, 0); assert.equal(await page.locator('#bookingReview').isVisible(), true);
    assert.equal(await page.locator('#bookingReviewRows tr').count(), 2);
    await page.locator('#cancelBookingReview').click(); assert.equal(writes.length, 0);
    await page.locator('#bookingSettingsForm button[type="submit"]').click();
    await page.locator('#confirmBookingSettings').click();
    await page.waitForFunction(() => !document.querySelector('#bookingReview').open);
    assert.equal(writes.length, 1); assert.deepEqual(writes[0].body.departmentIds, [1,2]); assert.equal(writes[0].body.slotCapacity, 8);
  });

  await check('department deletion requires explicit confirmation and reports linked-data failures', async page => {
    await settingsPage(page);
    let deletes = 0;
    await page.route('**/api/admin/departments/1', async route => {
      assert.equal(route.request().method(), 'DELETE'); deletes++;
      await route.fulfill({ status: 409, json: { error: 'ลบไม่ได้: มีประวัติคิว กรุณาปิดรับจองใหม่' } });
    });
    const cancel = dialog => dialog.dismiss(); page.on('dialog', cancel);
    await page.locator('[data-department-delete="1"]').click(); assert.equal(deletes, 0);
    page.off('dialog', cancel); page.on('dialog', dialog => dialog.accept());
    await page.locator('[data-department-delete="1"]').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('มีประวัติคิว'));
    assert.equal(deletes, 1); assert.equal(await page.locator('[data-department-delete="1"]').count(), 1);
    assert.equal(await page.locator('[data-department-delete="1"]').isEnabled(), true);
  });
  await check('clinic can edit only its department and confirm changes without admin-only calls', async page => {
    const requests = []; page.on('request', request => requests.push(new URL(request.url()).pathname));
    const writes = await settingsPage(page, 'clinic');
    assert.equal(new URL(page.url()).pathname, '/admin/settings.html');
    assert.equal(await page.locator('#operations').isVisible(), false);
    assert.equal(await page.locator('#displaySettings').isVisible(), false);
    assert.equal(await page.locator('#departmentForm').isVisible(), false);
    assert.equal(await page.locator('[data-department-delete]').count(), 0);
    assert.equal(await page.locator('#bookingDepartment option').count(), 1);
    await page.locator('#slotCapacity').fill('7');
    await page.locator('#bookingSettingsForm button[type="submit"]').click(); assert.equal(writes.length, 0);
    await page.locator('#confirmBookingSettings').click();
    await page.waitForFunction(() => !document.querySelector('#bookingReview').open);
    assert.equal(writes[0].body.departmentId, 1); assert.equal(writes[0].body.departmentIds, undefined);
    assert.ok(!requests.includes('/api/admin/system-settings')); assert.ok(!requests.includes('/api/admin/display-videos'));
  });

  await check('mixed media plays MP4 then YouTube then MP4 in saved order', async page => {
    await page.clock.install();
    await page.addInitScript(() => {
      window.__played = [];
      HTMLMediaElement.prototype.play = function () { window.__played.push(new URL(this.src).pathname); return Promise.resolve(); };
      HTMLMediaElement.prototype.pause = function () {};
      window.YT = { Player: class {
        constructor(element, { events }) { this.events = events; this.id = ''; this.state = -1; window.__youtube = this; queueMicrotask(() => events.onReady({ target: this })); }
        mute() {} pauseVideo() { this.state = 2; } playVideo() { this.state = 1; }
        getVideoData() { return { video_id: this.id }; } getPlayerState() { return this.state; }
        loadVideoById(id) { this.id = id; this.state = 1; window.__played.push('youtube:' + id); }
        finish() { this.state = 0; this.events.onStateChange({ data: 0, target: this }); }
      } };
    });
    await page.route('https://www.youtube.com/**', route => route.fulfill({ contentType: 'text/html', body: '<html></html>' }));
    await page.route('**/api/**', async route => {
      const url = new URL(route.request().url());
      if (url.pathname.startsWith('/api/display-media/')) return route.fulfill({ contentType: 'video/mp4', body: Buffer.alloc(0) });
      const fixtures = {
        '/api/departments': { rows: [departments[0]] },
        '/api/queue-display': { department: departments[0], current: { queue_number: '001', department: 'One', call_key: 'initial' }, upcoming: [], recent: [], waiting: 1, estimatedWaitMinutes: 0, averageServiceMinutes: 10 },
        '/api/public-settings': { announcementRepeats: 1 },
        '/api/display-videos': { rows: [
          { source_type: 'local', media_filename: '00000000-0000-0000-0000-000000000001.mp4' },
          { source_type: 'youtube', youtube_url: 'https://www.youtube.com/watch?v=abcdefghijk' },
          { source_type: 'local', media_filename: '00000000-0000-0000-0000-000000000002.mp4' }
        ] }
      };
      if (url.pathname === '/api/queue-events') return route.fulfill({ contentType: 'text/event-stream', body: ': fixture\n\n' });
      await route.fulfill({ json: fixtures[url.pathname] || {} });
    });
    await page.goto(base + '/display.html?department=MED', { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => document.querySelector('#displayConnection').dataset.state === 'online');
    await page.clock.fastForward(13000);
    await page.waitForFunction(() => window.__played.length > 0);
    assert.ok((await page.locator('#localEducationVideo').getAttribute('src')).endsWith('000000000001.mp4'));
    assert.equal(new URL(await page.locator('#localEducationVideo').evaluate(element => element.src)).origin, new URL(base).origin);
    await page.evaluate(() => document.querySelector('#localEducationVideo').dispatchEvent(new Event('ended')));
    await page.clock.fastForward(200); await page.waitForFunction(() => window.__played.includes('youtube:abcdefghijk'));
    assert.equal(await page.locator('#educationVideo').isVisible(), true);
    assert.equal(await page.locator('.current .status, #waitingCount, #estimatedWait').count(), 0);
    for (const viewport of [{ width: 1920, height: 1080 }, { width: 1600, height: 900 }, { width: 1024, height: 768 }, { width: 390, height: 844 }]) {
      await page.setViewportSize(viewport);
      const media = await page.locator('#educationVideo').boundingBox();
      const banner = await page.locator('#videoQueueBanner').boundingBox();
      const panel = await page.locator('.current').boundingBox();
      assert.ok(media.height > 80, 'Media remains visible: ' + JSON.stringify(viewport));
      assert.equal(await page.locator('#videoView').evaluate(element => getComputedStyle(element).position), 'absolute');
      assert.ok(banner.y >= media.y, 'Original queue overlay stays inside video');
      assert.ok(banner.height <= 70, 'Compact queue banner height: ' + JSON.stringify(viewport));
      assert.ok(banner.width <= 361, 'Queue banner stays compact');
      assert.ok(Math.abs(banner.x - panel.x - 16) <= 2, 'Queue banner aligns to the left corner');
      assert.ok(Math.abs(panel.y + panel.height - banner.y - banner.height - 16) <= 2, 'Queue banner aligns to the bottom corner');
      assert.ok(banner.y + banner.height <= panel.y + panel.height + 1, 'Queue banner must fit panel: ' + JSON.stringify(viewport));
    }
    await page.setViewportSize({ width: 1600, height: 900 });
    await page.screenshot({ path: path.join(root, '.local/previews/display-layout.png'), fullPage: true });
    await page.evaluate(() => window.__youtube.finish()); await page.clock.fastForward(200);
    await page.waitForFunction(() => document.querySelector('#localEducationVideo').src.endsWith('000000000002.mp4'));
    assert.equal(await page.locator('#localEducationVideo').isVisible(), true);
  });
  console.log(JSON.stringify({ ok: true, passed }));
} finally { await browser.close(); }
