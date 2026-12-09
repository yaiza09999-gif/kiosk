(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const token = sessionStorage.getItem('mq_admin_session');
  const apiBase = location.origin;
  let departments = [], bookingRows = [], videos = [], holidays = [], kioskDevices = [], currentUser = null, pendingBooking = null, savingBooking = false;
  if (!token) { location.href = './'; return; }

  const esc = value => String(value ?? '').replace(/[&<>'"]/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[character]));
  const toast = message => { $('#toast').textContent = message; $('#toast').classList.add('show'); setTimeout(() => $('#toast').classList.remove('show'), 2600); };
  const api = async (path, options = {}) => {
    const response = await fetch(apiBase + path, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers } });
    const data = await response.json().catch(() => ({}));
    if (response.status === 401) { sessionStorage.removeItem('mq_admin_session'); document.body.hidden = true; location.replace('./'); throw new Error('กรุณาเข้าสู่ระบบใหม่'); }
    if (sessionStorage.getItem('mq_admin_session') !== token) throw new Error('เซสชันเปลี่ยนแปลง กรุณาเข้าสู่ระบบใหม่');
    if (!response.ok) throw new Error(data.error || 'ไม่สามารถโหลดข้อมูลได้');
    return data;
  };
  const setBusy = busy => { $('#saveState').textContent = busy ? 'กำลังโหลดข้อมูล…' : 'ข้อมูลเป็นปัจจุบัน'; };

  function fillBooking(settings) {
    $('#bookingEnabled').value = String(settings.bookingEnabled);
    $('#startTime').value = settings.startTime; $('#endTime').value = settings.endTime;
    $('#breakStart').value = settings.breakStart || ''; $('#breakEnd').value = settings.breakEnd || '';
    $('#slotMinutes').value = settings.slotMinutes; $('#slotCapacity').value = settings.slotCapacity; $('#daysAhead').value = settings.daysAhead;
    document.querySelectorAll('#weekdays input').forEach(input => { input.checked = settings.weekdays.includes(Number(input.value)); });
    const breakText = settings.breakStart && settings.breakEnd ? ` (พัก ${settings.breakStart}–${settings.breakEnd})` : '';
    $('#bookingSummary').textContent = `${settings.startTime}–${settings.endTime}${breakText} · ${settings.slotCapacity} คน`;
    $('#bookingNotice').textContent = settings.bookingEnabled ? 'เปิดรับจองคิว' : 'ปิดรับจองคิว';
    $('#bookingFields').disabled = false;
  }
  async function loadBooking() {
    try {
      const previous = $('#bookingDepartment').value;
      const data = await api('/api/admin/booking-settings?' + (currentUser.role === 'clinic' ? `departmentId=${currentUser.departmentId}` : 'scope=all'));
      bookingRows = currentUser.role === 'clinic' ? [data] : data.rows;
      $('#bookingDepartment').innerHTML = (currentUser.role === 'admin' && bookingRows.length ? '<option value="all">ทุกแผนกที่เปิดใช้งาน</option>' : '') + bookingRows.map(row => `<option value="${row.department.id}">${esc(row.department.name)}</option>`).join('');
      const preferred = previous && [...$('#bookingDepartment').options].some(option => option.value === previous) ? previous : String(bookingRows[0]?.department.id || '');
      $('#bookingDepartment').value = preferred;
      $('#bookingDepartment').disabled = false; $('#bookingComparison').hidden = false;
      $('#bookingComparisonRows').innerHTML = bookingRows.map(row => `<tr><td>${esc(row.department.name)}</td><td>${row.bookingEnabled ? 'เปิด' : 'ปิด'} · ${row.startTime}–${row.endTime}${row.breakStart && row.breakEnd ? ` (พัก ${row.breakStart}–${row.breakEnd})` : ''} · ${row.slotCapacity} คน</td></tr>`).join('');
      showBookingSelection();
      $('#reloadBooking').hidden = true;
    } catch (error) { $('#bookingNotice').textContent = error.message; $('#reloadBooking').hidden = false; }
  }
  function showBookingSelection() {
    const selected = $('#bookingDepartment').value;
    const rows = selected === 'all' ? bookingRows : bookingRows.filter(row => String(row.department.id) === selected);
    if (!rows.length) { $('#bookingFields').disabled = true; $('#bookingNotice').textContent = 'ไม่มีแผนกให้ตั้งค่า'; return; }
    fillBooking(rows[0]);
    let mixed = false;
    for (const key of ['bookingEnabled', 'startTime', 'endTime', 'breakStart', 'breakEnd', 'slotMinutes', 'slotCapacity', 'daysAhead']) {
      const firstValue = rows[0][key] ?? '';
      if (!rows.every(row => (row[key] ?? '') === firstValue)) {
        const field = $('#' + key);
        if (field.tagName === 'SELECT' && !field.querySelector('option[value=""]')) {
          const option = new Option('ค่าต่างกัน — เลือกค่าใหม่', ''); option.disabled = true; field.prepend(option);
        }
        field.value = ''; mixed = true;
      }
    }
    const mixedWeekdays = !rows.every(row => JSON.stringify([...row.weekdays].sort()) === JSON.stringify([...rows[0].weekdays].sort()));
    if (mixedWeekdays) document.querySelectorAll('#weekdays input').forEach(input => { input.checked = false; });
    $('#weekdayHint').hidden = !mixedWeekdays;
    if (mixed || mixedWeekdays) {
      $('#bookingSummary').textContent = 'ค่าของแต่ละแผนกต่างกัน';
      $('#bookingNotice').textContent = 'กรุณาระบุค่าใหม่ในช่องที่ต่างกัน และตรวจสอบแผนกที่ได้รับผลก่อนยืนยัน';
    }
  }
  function bookingPayload() {
    const payload = {
      bookingEnabled: $('#bookingEnabled').value === 'true',
      startTime: $('#startTime').value,
      endTime: $('#endTime').value,
      slotMinutes: Number($('#slotMinutes').value),
      slotCapacity: Number($('#slotCapacity').value),
      daysAhead: Number($('#daysAhead').value),
      weekdays: [...document.querySelectorAll('#weekdays input:checked')].map(input => Number(input.value))
    };
    const breakStart = $('#breakStart').value, breakEnd = $('#breakEnd').value;
    if (breakStart || breakEnd) { payload.breakStart = breakStart; payload.breakEnd = breakEnd; }
    return payload;
  }

  async function loadSystem() {
    const data = await api('/api/admin/system-settings');
    for (const key of ['hospitalName','hospitalPhone','bookingClosedMessage','maxPatientBookings','checkinEarlyMinutes','checkinRadiusMeters']) $('#' + key).value = data[key];
    $('#checkinEnabled').value = String(data.checkinEnabled);
    $('#kioskAutoQueue').value = String(data.kioskAutoQueue !== false);
    $('#announcementRepeats').value = data.announcementRepeats || 1; $('#announcementRepeats').disabled = false;
    $('#displayVideoDelaySeconds').value = data.displayVideoDelaySeconds || 12; $('#displayVideoDelaySeconds').disabled = false;
    $('#displayAnnouncement').value = data.displayAnnouncement || ''; $('#displayAnnouncement').disabled = false;
    $('#soundSettingsForm button').disabled = false;
  }
  const formatThaiDate = value => {
    try { return new Intl.DateTimeFormat('th-TH', { dateStyle: 'long' }).format(new Date(value + 'T00:00:00')); }
    catch { return value; }
  };
  async function loadHolidays() {
    try {
      const data = await api('/api/admin/holidays');
      holidays = Array.isArray(data.rows) ? data.rows : [];
      $('#holidayCount').textContent = `${holidays.length} วัน`;
      $('#holidayRows').innerHTML = holidays.length
        ? holidays.map(row => `<tr><td><strong>${esc(formatThaiDate(row.date))}</strong><small class="video-source">${esc(row.date)}</small></td><td>${esc(row.name)}</td><td><button type="button" class="table-action danger" data-holiday-delete="${esc(row.date)}">ลบวันหยุด</button></td></tr>`).join('')
        : '<tr><td colspan="3"><div class="video-empty"><strong>ยังไม่มีวันหยุดพิเศษ</strong><span>เพิ่มวันหยุดนักขัตฤกษ์ด้านบนเพื่อปิดรับจองอัตโนมัติในวันนั้น</span></div></td></tr>';
    } catch { $('#holidayRows').innerHTML = '<tr><td colspan="3">ไม่สามารถโหลดรายการวันหยุดได้</td></tr>'; }
  }
  async function loadKioskDevices() {
    try {
      const data = await api('/api/admin/kiosk-devices');
      kioskDevices = Array.isArray(data.devices) ? data.devices : [];
      const active = kioskDevices.filter(item => item.enabled).length;
      $('#kioskDeviceSummary').textContent = `${active} เปิด · ${kioskDevices.length} ตู้`;
      $('#kioskDeviceRows').innerHTML = kioskDevices.length
        ? kioskDevices.map(item => `<tr><td><strong>${esc(item.name)}</strong><small class="video-source"><code>${esc(item.id)}</code></small></td><td>${esc((item.permissions || []).join(', '))}</td><td><div class="video-row-actions"><span class="department-status ${item.enabled ? 'on' : 'off'}"><i></i>${item.enabled ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}</span><button type="button" class="table-action ${item.enabled ? 'turn-off' : 'turn-on'}" data-kiosk-enabled="${esc(item.id)}">${item.enabled ? 'ปิดตู้' : 'เปิดตู้'}</button></div></td><td><div class="video-row-actions"><span class="department-status ${item.trustedCheckin ? 'on' : 'off'}"><i></i>${item.trustedCheckin ? 'ไม่ต้องใช้ GPS' : 'ตรวจ GPS'}</span><button type="button" class="table-action" data-kiosk-trusted="${esc(item.id)}">${item.trustedCheckin ? 'เปลี่ยนเป็นตรวจ GPS' : 'อนุญาตไม่ต้องใช้ GPS'}</button></div></td></tr>`).join('')
        : '<tr><td colspan="4"><div class="video-empty"><strong>ยังไม่มีตู้ Kiosk ลงทะเบียน</strong><span>ลงทะเบียนตู้ด้วยคำสั่ง <code>node api/kiosk-device.mjs</code></span></div></td></tr>';
    } catch { $('#kioskDeviceSummary').textContent = '—'; $('#kioskDeviceRows').innerHTML = '<tr><td colspan="4">ไม่สามารถโหลดรายชื่อตู้ Kiosk ได้</td></tr>'; }
  }
  const formatBytes = bytes => {
    const num = Number(bytes || 0);
    if (num >= 1048576) return `${(num / 1048576).toFixed(1)} MB`;
    if (num >= 1024) return `${Math.round(num / 1024)} KB`;
    return `${num} B`;
  };
  const formatDateTime = iso => {
    if (!iso) return 'ยังไม่มีประวัติ';
    try { return new Intl.DateTimeFormat('th-TH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Bangkok' }).format(new Date(iso)); }
    catch { return iso; }
  };
  async function loadSystemStatus() {
    try {
      const data = await api('/api/admin/system-status');
      if (!data || !data.database) return;
      const mins = Math.floor(Number(data.uptimeSeconds || 0) / 60);
      const hrs = Math.floor(mins / 60);
      $('#healthDatabase').textContent = data.database === 'connected' ? 'เชื่อมต่อปกติ' : 'ไม่พร้อมใช้งาน';
      $('#healthUptime').textContent = `เปิดทำงานมาแล้ว ${hrs > 0 ? `${hrs} ชม. ${mins % 60} นาที` : `${mins} นาที`} · คิววันนี้ ${Number(data.todayAppointments || 0)} ราย · ตู้ Kiosk เปิด ${Number(data.kiosks?.enabled || 0)}/${Number(data.kiosks?.total || 0)}`;
      $('#healthMediaUsage').textContent = `${Number(data.media?.count || 0)} ไฟล์ MP4 (${formatBytes(data.media?.totalBytes)})`;
      $('#healthVoiceUsage').textContent = `แคชเสียงเรียกคิว ${Number(data.voiceCache?.count || 0)} ไฟล์ (${formatBytes(data.voiceCache?.totalBytes)})`;
    } catch {
      $('#healthDatabase').textContent = 'ตรวจสอบไม่ได้';
    }
  }
  async function loadDepartments() {
    const data = await api('/api/admin/departments'); departments = data.rows.sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name, 'th'));
    const active = departments.filter(row => row.is_active).length;
    $('#departmentSummary').textContent = `${active} เปิด · ${departments.length - active} ปิด`;
    $('#departmentSummary').className = `status-pill ${active ? '' : 'off'}`;
    $('#departmentRows').innerHTML = departments.map(row => `<tr class="department-row ${row.is_active ? 'is-active' : 'is-inactive'}"><td><strong>${esc(row.name)}</strong></td><td><code>${esc(row.code)}</code></td><td><span class="department-status ${row.is_active ? 'on' : 'off'}"><i></i>${row.is_active ? 'เปิดรับจองใหม่' : 'ปิดรับจองใหม่'}</span></td><td><div class="video-row-actions">${currentUser?.role === 'admin' ? `<button type="button" class="table-action" data-department-rename="${row.id}">แก้ไขชื่อ</button>` : ''}<button class="table-action department-toggle ${row.is_active ? 'turn-off' : 'turn-on'}" data-department-toggle="${row.id}">${row.is_active ? 'ปิดรับจองใหม่' : 'เปิดรับจองใหม่'}</button>${currentUser?.role === 'admin' ? `<button type="button" class="table-action danger" data-department-delete="${row.id}">ลบแผนก</button>` : ''}</div></td></tr>`).join('');
  }
  async function loadVideos() {
    try { const data = await api('/api/admin/display-videos'); videos = data.rows; const active = videos.filter(row => row.is_active).length; $('#videoStatus').textContent = `${active} เปิด · ${videos.length - active} ปิด`; $('#videoRows').innerHTML = videos.length ? videos.map((row, index) => `<tr><td><strong>${esc(row.title)}</strong><small class="video-source">${row.source_type === 'local' ? 'MP4 ในเครื่อง' : esc(row.youtube_url)}</small><small>ลำดับที่ ${index + 1}</small></td><td><span class="department-status ${row.is_active ? 'on' : 'off'}"><i></i>${row.is_active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}</span></td><td><div class="video-row-actions"><button class="table-action" data-video-edit="${row.id}">แก้ไข</button><button class="table-action ${row.is_active ? 'turn-off' : 'turn-on'}" data-video-toggle="${row.id}">${row.is_active ? 'ปิด' : 'เปิด'}</button><button class="table-action danger" data-video-delete="${row.id}">ลบ</button></div></td></tr>`).join('') : '<tr><td colspan="3"><div class="video-empty"><strong>ยังไม่มีวิดีโอ</strong><span>เพิ่มลิงก์ YouTube ด้านบน หรืออัปโหลดไฟล์ MP4</span></div></td></tr>'; $('#videoError').hidden = true; $('#reloadVideos').hidden = true; }
    catch (error) { $('#videoError').textContent = error.message; $('#videoError').hidden = false; $('#reloadVideos').hidden = false; }
  }

  const toLocalDateTime = value => value ? String(value).replace(' ', 'T').slice(0, 16) : '';
  function openVideoEdit(row) {
    $('#videoEditId').value = row.id; $('#videoEditName').value = row.title;
    $('#videoEditStartsAt').value = toLocalDateTime(row.starts_at); $('#videoEditEndsAt').value = toLocalDateTime(row.ends_at);
    const order = Math.max(1, videos.findIndex(item => Number(item.id) === Number(row.id)) + 1);
    const orderField = $('#videoEditOrder'); orderField.value = order; orderField.max = Math.max(1, videos.length);
    $('#videoEditDepartments').innerHTML = departments.map(department => `<option value="${department.id}" ${row.department_ids?.includes(Number(department.id)) ? 'selected' : ''}>${esc(department.name)}${department.is_active ? '' : ' (ปิดใช้งาน)'}</option>`).join('');
    $('#videoEditDialog').showModal();
  }

  $('#bookingDepartment').addEventListener('change', showBookingSelection);
  $('#bookingSettingsForm').addEventListener('submit', event => {
    event.preventDefault();
    if (savingBooking || !event.target.reportValidity()) return;
    const payload = bookingPayload(), selected = $('#bookingDepartment').value;
    if (!payload.weekdays.length) return toast('กรุณาเลือกวันให้บริการ');
    const targets = selected === 'all' ? bookingRows : bookingRows.filter(row => String(row.department.id) === selected);
    if (!targets.length) return toast('กรุณาเลือกแผนก');
    if (selected === 'all') payload.departmentIds = targets.map(row => Number(row.department.id)); else payload.departmentId = Number(selected);
    pendingBooking = payload;
    $('#bookingReviewScope').textContent = `การเปลี่ยนแปลงนี้มีผลกับ ${targets.length} แผนก`;
    const dayNames = ['อาทิตย์','จันทร์','อังคาร','พุธ','พฤหัสบดี','ศุกร์','เสาร์'];
    const breakText = payload.breakStart && payload.breakEnd ? ` (พัก ${payload.breakStart}–${payload.breakEnd})` : '';
    $('#bookingReviewValues').textContent = `${payload.bookingEnabled ? 'เปิด' : 'ปิด'}รับจอง · ${payload.startTime}–${payload.endTime}${breakText} · ช่วงละ ${payload.slotMinutes} นาที · ${payload.slotCapacity} คน · ภายใน ${payload.daysAhead} วัน · ${payload.weekdays.map(day => dayNames[day]).join(', ')}`;
    $('#bookingReviewRows').innerHTML = targets.map(row => `<tr><td>${esc(row.department.name)}</td><td>${row.bookingEnabled ? 'เปิด' : 'ปิด'} · ${esc(row.startTime)}–${esc(row.endTime)}${row.breakStart && row.breakEnd ? ` (พัก ${esc(row.breakStart)}–${esc(row.breakEnd)})` : ''} · ${row.slotCapacity} คน · ${row.slotMinutes} นาที · ${row.daysAhead} วัน · ${esc(row.weekdays.map(day => dayNames[day]).join(', '))}</td></tr>`).join('');
    $('#bookingReviewError').hidden = true; $('#bookingReview').showModal();
  });
  $('#cancelBookingReview').addEventListener('click', () => { pendingBooking = null; $('#bookingReview').close(); });
  $('#bookingReview').addEventListener('cancel', event => { if (savingBooking) event.preventDefault(); else pendingBooking = null; });
  $('#confirmBookingSettings').addEventListener('click', async () => {
    if (!pendingBooking || savingBooking) return;
    savingBooking = true; $('#confirmBookingSettings').disabled = true; $('#cancelBookingReview').disabled = true;
    try { await api('/api/admin/booking-settings', { method: 'PATCH', body: JSON.stringify(pendingBooking) }); pendingBooking = null; $('#bookingReview').close(); toast('บันทึกการตั้งค่าคิวแล้ว'); await loadBooking(); }
    catch (error) { $('#bookingReviewError').textContent = error.message; $('#bookingReviewError').hidden = false; }
    finally { savingBooking = false; $('#confirmBookingSettings').disabled = false; $('#cancelBookingReview').disabled = false; }
  });
  $('#systemSettingsForm').addEventListener('submit', async event => { event.preventDefault(); const payload = { hospitalName: $('#hospitalName').value.trim(), hospitalPhone: $('#hospitalPhone').value.trim(), bookingClosedMessage: $('#bookingClosedMessage').value.trim(), maxPatientBookings: Number($('#maxPatientBookings').value), checkinEnabled: $('#checkinEnabled').value === 'true', checkinEarlyMinutes: Number($('#checkinEarlyMinutes').value), checkinRadiusMeters: Number($('#checkinRadiusMeters').value), kioskAutoQueue: $('#kioskAutoQueue').value === 'true' }; try { await api('/api/admin/system-settings', { method: 'PATCH', body: JSON.stringify(payload) }); toast('บันทึกการตั้งค่าทั่วไปแล้ว'); } catch (error) { toast(error.message); } });
  $('#soundSettingsForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/announcement-settings', { method: 'PATCH', body: JSON.stringify({ announcementRepeats: Number($('#announcementRepeats').value), displayVideoDelaySeconds: Number($('#displayVideoDelaySeconds').value), displayAnnouncement: $('#displayAnnouncement').value.trim() }) }); toast('บันทึกการตั้งค่าหน้าจอและเสียงแล้ว'); } catch (error) { toast(error.message); } });
  $('#holidayForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/holidays', { method: 'POST', body: JSON.stringify({ date: $('#holidayDate').value, name: $('#holidayName').value.trim() }) }); event.target.reset(); toast('เพิ่มวันหยุดเรียบร้อย'); await loadHolidays(); } catch (error) { toast(error.message); } });
  $('#holidayRows').addEventListener('click', async event => {
    const button = event.target.closest('[data-holiday-delete]');
    if (!button || button.disabled) return;
    const date = button.dataset.holidayDelete;
    if (!confirm(`ลบวันหยุดวันที่ ${formatThaiDate(date)} หรือไม่?`)) return;
    button.disabled = true;
    try { await api('/api/admin/holidays/' + encodeURIComponent(date), { method: 'DELETE' }); toast('ลบวันหยุดแล้ว'); await loadHolidays(); }
    catch (error) { toast(error.message); button.disabled = false; }
  });
  $('#kioskDeviceRows').addEventListener('click', async event => {
    const toggleEnabled = event.target.closest('[data-kiosk-enabled]');
    const toggleTrusted = event.target.closest('[data-kiosk-trusted]');
    const button = toggleEnabled || toggleTrusted;
    if (!button || button.disabled) return;
    const id = button.dataset.kioskEnabled || button.dataset.kioskTrusted;
    const device = kioskDevices.find(item => item.id === id);
    if (!device) return;
    const body = toggleEnabled ? { enabled: !device.enabled } : { trustedCheckin: !device.trustedCheckin };
    button.disabled = true;
    try {
      await api('/api/admin/kiosk-devices/' + encodeURIComponent(id), { method: 'PATCH', body: JSON.stringify(body) });
      toast('อัปเดตสถานะตู้ Kiosk แล้ว');
      await Promise.all([loadKioskDevices(), loadSystemStatus()]);
    } catch (error) { toast(error.message); button.disabled = false; }
  });
  $('#refreshSystemStatus').addEventListener('click', () => { loadSystemStatus(); toast('อัปเดตสถานะระบบแล้ว'); });
  $('#clearVoiceCache')?.addEventListener('click', async () => {
    const button = $('#clearVoiceCache');
    if (!button || button.disabled) return;
    if (!confirm('ยืนยันล้างแคชเสียงเรียกคิวทั้งหมดหรือไม่?\nระบบจะสร้างเสียงภาษาไทยใหม่ให้อัตโนมัติเมื่อมีการเรียกคิวครั้งถัดไป')) return;
    button.disabled = true;
    try {
      const result = await api('/api/admin/voice-cache/clear', { method: 'POST' });
      toast(`ล้างแคชเสียงเรียกคิวแล้ว (${Number(result.clearedFiles || 0)} ไฟล์)`);
      await loadSystemStatus();
    } catch (error) {
      toast(error.message);
    } finally {
      button.disabled = false;
    }
  });
  $('#departmentForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/departments', { method: 'POST', body: JSON.stringify({ name: $('#departmentName').value.trim(), code: $('#departmentCode').value.trim().toUpperCase() }) }); event.target.reset(); toast('เพิ่มแผนกแล้ว'); await Promise.all([loadDepartments(), loadBooking()]); } catch (error) { toast(error.message); } });
  $('#departmentRows').addEventListener('click', async event => {
    const rename = event.target.closest('[data-department-rename]');
    if (rename && currentUser?.role === 'admin') {
      const row = departments.find(item => Number(item.id) === Number(rename.dataset.departmentRename));
      if (!row) return;
      $('#departmentRenameId').value = row.id;
      $('#departmentRenameName').value = row.name;
      $('#departmentRenameDialog').showModal();
      return;
    }
    const button = event.target.closest('[data-department-toggle], [data-department-delete]');
    if (!button || button.disabled) return;
    const deleting = button.hasAttribute('data-department-delete');
    const row = departments.find(item => Number(item.id) === Number(button.dataset.departmentDelete || button.dataset.departmentToggle));
    if (!row || (deleting && currentUser?.role !== 'admin')) return;
    if (deleting && !confirm(`ลบแผนก “${row.name}” (${row.code}) ถาวรหรือไม่?\nลบได้เฉพาะแผนกที่ไม่มีประวัติคิวหรือข้อมูลผูกอยู่ และไม่สามารถย้อนคืนได้ หากต้องการหยุดรับคิวให้ใช้ปุ่มปิดรับจองใหม่`)) return;
    const buttons = [...button.closest('tr').querySelectorAll('button')]; buttons.forEach(item => { item.disabled = true; });
    try {
      await api('/api/admin/departments/' + row.id, deleting ? { method: 'DELETE' } : { method: 'PATCH', body: JSON.stringify({ isActive: !row.is_active }) });
      if (deleting) toast('ลบแผนกแล้ว ไม่สามารถย้อนคืนได้');
      await Promise.all([loadDepartments(), loadBooking()]);
    } catch (error) { toast(error.message); }
    finally { buttons.forEach(item => { item.disabled = false; }); }
  });
  $('#departmentRenameForm').addEventListener('submit', async event => {
    event.preventDefault();
    const id = Number($('#departmentRenameId').value), name = $('#departmentRenameName').value.trim();
    if (!name) return;
    try {
      await api('/api/admin/departments/' + id, { method: 'PATCH', body: JSON.stringify({ name }) });
      $('#departmentRenameDialog').close();
      toast('แก้ไขชื่อแผนกแล้ว');
      await Promise.all([loadDepartments(), loadBooking()]);
    } catch (error) { toast(error.message); }
  });
  $('#closeDepartmentRename').addEventListener('click', () => $('#departmentRenameDialog').close());
  $('#cancelDepartmentRename').addEventListener('click', () => $('#departmentRenameDialog').close());
  $('#videoSettingsForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/display-videos', { method: 'POST', body: JSON.stringify({ title: $('#videoTitle').value.trim(), youtubeUrl: $('#youtubeUrl').value.trim(), departmentIds: [], startsAt: '', endsAt: '' }) }); event.target.reset(); toast('เพิ่มวิดีโอแล้ว'); await loadVideos(); } catch (error) { toast(error.message); } });
  $('#localVideoForm')?.addEventListener('submit', async event => {
    event.preventDefault();
    const file = $('#localVideoFile').files[0], title = $('#localVideoTitle').value.trim(), progress = $('#localVideoProgress');
    if (!file || file.size > 200 * 1024 * 1024) return toast('กรุณาเลือกไฟล์ MP4 ขนาดไม่เกิน 200 MB');
    const button = event.submitter, query = new URLSearchParams({ title, departmentIds: '', startsAt: '', endsAt: '' });
    if (button) button.disabled = true;
    progress.textContent = 'กำลังอัปโหลด กรุณาอย่าปิดหน้านี้…';
    try {
      await api('/api/admin/display-videos/upload?' + query, { method: 'POST', headers: { 'Content-Type': 'video/mp4' }, body: file });
      event.target.reset(); progress.textContent = 'อัปโหลดเรียบร้อย'; toast('อัปโหลดวิดีโอ MP4 แล้ว');
      await Promise.all([loadVideos(), loadSystemStatus()]);
    } catch (error) { progress.textContent = error.message; toast(error.message); }
    finally { if (button) button.disabled = false; }
  });
  $('#videoRows').addEventListener('click', async event => { const edit = event.target.closest('[data-video-edit]'), toggle = event.target.closest('[data-video-toggle]'), remove = event.target.closest('[data-video-delete]'), id = Number(edit?.dataset.videoEdit || toggle?.dataset.videoToggle || remove?.dataset.videoDelete), row = videos.find(item => Number(item.id) === id); if (!row) return; if (edit) return openVideoEdit(row); try { if (toggle) await api('/api/admin/display-videos/' + id, { method: 'PATCH', body: JSON.stringify({ isActive: !row.is_active }) }); else if (confirm(`ลบวิดีโอ “${row.title}”?`)) await api('/api/admin/display-videos/' + id, { method: 'DELETE' }); else return; await loadVideos(); } catch (error) { toast(error.message); } });
  $('#videoEditForm').addEventListener('submit', async event => { event.preventDefault(); const id = Number($('#videoEditId').value), payload = { title: $('#videoEditName').value.trim(), departmentIds: [...$('#videoEditDepartments').selectedOptions].map(option => Number(option.value)), startsAt: $('#videoEditStartsAt').value, endsAt: $('#videoEditEndsAt').value, sortOrder: Math.max(1, Number($('#videoEditOrder').value)) }; try { await api('/api/admin/display-videos/' + id, { method: 'PATCH', body: JSON.stringify(payload) }); $('#videoEditDialog').close(); toast('บันทึกรายละเอียดวิดีโอแล้ว'); await loadVideos(); } catch (error) { toast(error.message); } });
  $('#closeVideoEdit').addEventListener('click', () => $('#videoEditDialog').close()); $('#cancelVideoEdit').addEventListener('click', () => $('#videoEditDialog').close());
  $('#reloadBooking').addEventListener('click', loadBooking); $('#reloadVideos').addEventListener('click', loadVideos);

  // ===== Kiosk Symptom Screening Quiz Editor (Compact Accordion + 2-Button Target + Live Simulator) =====
  let kioskQuiz = null;
  let currentQuizKey = 'symptoms';
  let quizTab = 'main';
  let quizTrail = [];
  let quizDirty = false;
  let expandedChoiceIdx = -1;
  const setQuizDirty = dirty => {
    quizDirty = dirty;
    const hint = $('#quizDirtyHint');
    if (hint) hint.hidden = !dirty;
    const bar = $('#quizSaveBar');
    if (bar) bar.classList.toggle('is-sticky', dirty);
  };
  const deptNameForQuiz = code => {
    if (code === 'ER') return 'อุบัติเหตุ-ฉุกเฉิน';
    return departments.find(d => d.code === code)?.name || code;
  };
  const quizTitleOf = key => {
    if (key === 'symptoms') return 'คำถามหลักหน้าตู้ห้องบัตร';
    const q = (kioskQuiz?.[key]?.question || '').trim();
    return q ? (q.length > 42 ? q.slice(0, 42) + '…' : q) : 'คำถามย่อยใหม่';
  };
  const nextAutoQuizKey = () => {
    let n = 1;
    while (kioskQuiz && kioskQuiz[`q_${n}`]) n += 1;
    return `q_${n}`;
  };
  const deptOptionsList = () => {
    const list = departments.length ? [...departments] : [{ code: 'MED', name: 'อายุรกรรม' }];
    if (!list.some(d => d.code === 'ER')) list.push({ code: 'ER', name: 'อุบัติเหตุ-ฉุกเฉิน' });
    return list;
  };
  const subQuestionKeys = () => Object.keys(kioskQuiz || {}).filter(k => k !== 'symptoms' && !k.startsWith('dept_') && k !== currentQuizKey);
  const renderQuizPickers = () => {
    document.querySelectorAll('#quizTabs [data-quiz-tab]').forEach(btn => {
      btn.setAttribute('aria-selected', String(btn.dataset.quizTab === quizTab));
    });
    const subPicker = $('#quizSubPicker');
    if (subPicker) {
      subPicker.hidden = quizTab !== 'sub';
      if (quizTab === 'sub') {
        const subKeys = Object.keys(kioskQuiz || {}).filter(k => k !== 'symptoms' && !k.startsWith('dept_'));
        const addBtn = document.createElement('button');
        addBtn.type = 'button';
        addBtn.className = 'quiz-chip quiz-chip-add';
        addBtn.textContent = '+ สร้างคำถามย่อยใหม่';
        addBtn.addEventListener('click', () => {
          const key = nextAutoQuizKey();
          kioskQuiz[key] = { question: '', choices: [{ label: '', short: '', next: deptOptionsList()[0].code }] };
          quizTrail = [];
          currentQuizKey = key;
          expandedChoiceIdx = 0;
          setQuizDirty(true);
          renderQuizEditor();
          $('#quizQuestionText')?.focus();
        });
        const chips = subKeys.map(k => {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'quiz-chip' + (currentQuizKey === k ? ' is-active' : '');
          btn.textContent = `${quizTitleOf(k)} (${(kioskQuiz[k]?.choices || []).length} ข้อ)`;
          btn.addEventListener('click', () => { quizTrail = []; currentQuizKey = k; expandedChoiceIdx = -1; renderQuizEditor(); });
          return btn;
        });
        subPicker.replaceChildren(addBtn, ...chips);
      }
    }
    const crumb = $('#quizBreadcrumb');
    if (crumb) {
      crumb.hidden = quizTrail.length === 0;
      if (quizTrail.length) {
        $('#quizBreadcrumbLabel').textContent = `กำลังแก้ไขคำถามต่อเนื่อง: ${quizTitleOf(currentQuizKey)}`;
      }
    }
  };
  const renderQuizEditor = () => {
    if (!kioskQuiz || !kioskQuiz[currentQuizKey]) return;
    renderQuizPickers();
    const node = kioskQuiz[currentQuizKey];
    $('#quizQuestionText').value = node.question || '';
    const delBtn = $('#deleteQuizNodeBtn');
    if (delBtn) delBtn.hidden = currentQuizKey === 'symptoms' || currentQuizKey.startsWith('dept_');
    const list = $('#quizChoicesList');
    const choices = Array.isArray(node.choices) ? node.choices : [];
    $('#quizChoiceCount').textContent = String(choices.length);
    const depts = deptOptionsList();
    const subKeys = subQuestionKeys();

    list.replaceChildren(...choices.map((ch, idx) => {
      const isExpanded = expandedChoiceIdx === idx;
      const isFollowup = Boolean(ch.next && kioskQuiz[ch.next]);
      const card = document.createElement('div');
      card.className = 'quiz-choice-card' + (ch.urgent ? ' is-urgent' : '') + (isExpanded ? ' is-open' : '');

      // Compact summary header (always visible, click anywhere to expand/collapse)
      const head = document.createElement('div');
      head.className = 'quiz-choice-summary';
      const num = document.createElement('span');
      num.className = 'quiz-choice-num';
      num.textContent = String(idx + 1);
      const titleBox = document.createElement('div');
      titleBox.className = 'quiz-choice-titlebox';
      const titleText = document.createElement('strong');
      titleText.textContent = ch.label?.trim() || '(ยังไม่ได้พิมพ์ข้อความตัวเลือก)';
      const badge = document.createElement('span');
      badge.className = 'quiz-dest-badge' + (ch.urgent ? ' is-urgent' : isFollowup ? ' is-sub' : ' is-dept');
      badge.textContent = isFollowup
        ? `💬 ถามต่อ: ${quizTitleOf(ch.next)}`
        : `${ch.urgent ? '🚨 ฉุกเฉิน · ' : '🏥 '}ส่งไปแผนก ${deptNameForQuiz(ch.next)}`;
      titleBox.append(titleText, badge);

      const quickActions = document.createElement('div');
      quickActions.className = 'quiz-choice-actions';
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.className = 'table-action';
      editBtn.textContent = isExpanded ? 'ย่อเก็บ' : 'แก้ไข';
      editBtn.addEventListener('click', e => {
        e.stopPropagation();
        expandedChoiceIdx = isExpanded ? -1 : idx;
        renderQuizEditor();
      });
      if (isFollowup && !isExpanded) {
        const jumpQuick = document.createElement('button');
        jumpQuick.type = 'button';
        jumpQuick.className = 'table-action quiz-jump-btn';
        jumpQuick.textContent = 'คำถามถัดไป →';
        jumpQuick.addEventListener('click', e => {
          e.stopPropagation();
          quizTrail.push(currentQuizKey);
          currentQuizKey = ch.next;
          expandedChoiceIdx = -1;
          renderQuizEditor();
        });
        quickActions.append(jumpQuick);
      }
      const upBtn = document.createElement('button');
      upBtn.type = 'button'; upBtn.className = 'table-action'; upBtn.textContent = '↑'; upBtn.title = 'เลื่อนขึ้น'; upBtn.disabled = idx === 0;
      upBtn.addEventListener('click', e => {
        e.stopPropagation();
        [choices[idx - 1], choices[idx]] = [choices[idx], choices[idx - 1]];
        if (expandedChoiceIdx === idx) expandedChoiceIdx = idx - 1;
        setQuizDirty(true);
        renderQuizEditor();
      });
      const downBtn = document.createElement('button');
      downBtn.type = 'button'; downBtn.className = 'table-action'; downBtn.textContent = '↓'; downBtn.title = 'เลื่อนลง'; downBtn.disabled = idx === choices.length - 1;
      downBtn.addEventListener('click', e => {
        e.stopPropagation();
        [choices[idx + 1], choices[idx]] = [choices[idx], choices[idx + 1]];
        if (expandedChoiceIdx === idx) expandedChoiceIdx = idx + 1;
        setQuizDirty(true);
        renderQuizEditor();
      });
      quickActions.append(editBtn, upBtn, downBtn);
      head.append(num, titleBox, quickActions);
      head.addEventListener('click', () => {
        expandedChoiceIdx = isExpanded ? -1 : idx;
        renderQuizEditor();
      });
      card.append(head);

      // Expanded clean edit form (only for the 1 currently selected choice)
      if (isExpanded) {
        const body = document.createElement('div');
        body.className = 'quiz-choice-detail';

        const labelWrap = document.createElement('label');
        labelWrap.className = 'quiz-detail-field';
        labelWrap.textContent = 'ข้อความตัวเลือกที่ผู้ป่วยเห็น';
        const labelInput = document.createElement('input');
        labelInput.type = 'text';
        labelInput.className = 'quiz-choice-label';
        labelInput.maxLength = 240;
        labelInput.placeholder = 'เช่น มีไข้ ไอ น้ำมูก เจ็บคอ…';
        labelInput.value = ch.label || '';
        labelInput.addEventListener('input', () => {
          ch.label = labelInput.value;
          ch.short = labelInput.value.trim().slice(0, 60);
          titleText.textContent = ch.label.trim() || '(ยังไม่ได้พิมพ์ข้อความตัวเลือก)';
          setQuizDirty(true);
        });
        labelWrap.append(labelInput);

        // Simple 2-button target mode switcher
        const modeWrap = document.createElement('div');
        modeWrap.className = 'quiz-dest-mode';
        const modeDeptBtn = document.createElement('button');
        modeDeptBtn.type = 'button';
        modeDeptBtn.className = 'quiz-mode-pill' + (!isFollowup ? ' is-active' : '');
        modeDeptBtn.textContent = '🏥 ส่งไปแผนกเลย';
        const modeSubBtn = document.createElement('button');
        modeSubBtn.type = 'button';
        modeSubBtn.className = 'quiz-mode-pill' + (isFollowup ? ' is-active' : '');
        modeSubBtn.textContent = '💬 ถามคำถามต่อ';

        modeDeptBtn.addEventListener('click', () => {
          if (!isFollowup) return;
          ch.next = depts[0].code;
          setQuizDirty(true);
          renderQuizEditor();
        });
        modeSubBtn.addEventListener('click', () => {
          if (isFollowup) return;
          if (subKeys.length) {
            ch.next = subKeys[0];
          } else {
            const nk = nextAutoQuizKey();
            kioskQuiz[nk] = { question: 'กรุณาเลือกรายละเอียดเพิ่มเติม', choices: [{ label: '', short: '', next: depts[0].code }] };
            ch.next = nk;
          }
          setQuizDirty(true);
          renderQuizEditor();
        });
        modeWrap.append(modeDeptBtn, modeSubBtn);

        const targetRow = document.createElement('div');
        targetRow.className = 'quiz-target-row';
        if (!isFollowup) {
          const deptSel = document.createElement('select');
          deptSel.className = 'quiz-choice-next';
          for (const d of depts) deptSel.append(new Option(`แผนก${d.name}`, d.code, false, ch.next === d.code));
          deptSel.addEventListener('change', () => {
            ch.next = deptSel.value;
            setQuizDirty(true);
            renderQuizEditor();
          });
          targetRow.append(deptSel);
        } else {
          const subSel = document.createElement('select');
          subSel.className = 'quiz-choice-next';
          for (const k of subKeys) subSel.append(new Option(quizTitleOf(k), k, false, ch.next === k));
          subSel.addEventListener('change', () => {
            ch.next = subSel.value;
            setQuizDirty(true);
            renderQuizEditor();
          });
          const openSubBtn = document.createElement('button');
          openSubBtn.type = 'button';
          openSubBtn.className = 'table-action quiz-jump-btn';
          openSubBtn.textContent = 'แก้ไขคำถามข้อนี้ →';
          openSubBtn.addEventListener('click', () => {
            quizTrail.push(currentQuizKey);
            currentQuizKey = ch.next;
            expandedChoiceIdx = -1;
            renderQuizEditor();
          });
          const newSubBtn = document.createElement('button');
          newSubBtn.type = 'button';
          newSubBtn.className = 'table-action';
          newSubBtn.textContent = '+ สร้างคำถามใหม่';
          newSubBtn.addEventListener('click', () => {
            const nk = nextAutoQuizKey();
            const topic = ch.label.trim();
            kioskQuiz[nk] = {
              question: topic ? `สอบถามเพิ่มเติม: ${topic.slice(0, 45)}` : 'กรุณาเลือกรายละเอียดเพิ่มเติม',
              choices: [{ label: '', short: '', next: depts[0].code }]
            };
            ch.next = nk;
            quizTrail.push(currentQuizKey);
            currentQuizKey = nk;
            expandedChoiceIdx = 0;
            setQuizDirty(true);
            renderQuizEditor();
            $('#quizQuestionText')?.focus();
          });
          targetRow.append(subSel, openSubBtn, newSubBtn);
        }

        const bottomRow = document.createElement('div');
        bottomRow.className = 'quiz-detail-bottom';
        const urgentLabel = document.createElement('label');
        urgentLabel.className = 'quiz-urgent-toggle';
        const urgentInput = document.createElement('input');
        urgentInput.type = 'checkbox';
        urgentInput.checked = Boolean(ch.urgent);
        urgentInput.addEventListener('change', () => {
          if (urgentInput.checked) ch.urgent = true;
          else delete ch.urgent;
          setQuizDirty(true);
          renderQuizEditor();
        });
        urgentLabel.append(urgentInput, ' 🚨 เน้นสีแดง (อาการฉุกเฉิน/เร่งด่วน)');
        const rmBtn = document.createElement('button');
        rmBtn.type = 'button';
        rmBtn.className = 'table-action danger';
        rmBtn.textContent = 'ลบตัวเลือกนี้';
        rmBtn.disabled = choices.length <= 1;
        rmBtn.addEventListener('click', () => {
          choices.splice(idx, 1);
          expandedChoiceIdx = -1;
          setQuizDirty(true);
          renderQuizEditor();
        });
        bottomRow.append(urgentLabel, rmBtn);

        body.append(labelWrap, modeWrap, targetRow, bottomRow);
        card.append(body);
      }
      return card;
    }));
  };
  const loadKioskQuiz = async () => {
    if (!$('#kioskQuiz')) return;
    try {
      const data = await api('/api/admin/kiosk-quiz');
      kioskQuiz = JSON.parse(JSON.stringify(data.quiz || {}));
      const status = $('#kioskQuizStatus');
      status.textContent = data.isCustom ? 'กำลังใช้คำถามที่กำหนดเอง' : 'ใช้คำถามเริ่มต้นของระบบ';
      status.classList.toggle('on', Boolean(data.isCustom));
      expandedChoiceIdx = -1;
      setQuizDirty(false);
      renderQuizEditor();
    } catch (error) {
      $('#kioskQuizStatus').textContent = 'โหลดไม่สำเร็จ';
      toast(error.message);
    }
  };
  $('#quizQuestionText')?.addEventListener('input', event => {
    if (kioskQuiz?.[currentQuizKey]) kioskQuiz[currentQuizKey].question = event.target.value;
    setQuizDirty(true);
  });
  $('#quizTabs')?.addEventListener('click', event => {
    const btn = event.target.closest('[data-quiz-tab]');
    if (!btn || !kioskQuiz) return;
    quizTab = btn.dataset.quizTab;
    quizTrail = [];
    expandedChoiceIdx = -1;
    if (quizTab === 'main') {
      currentQuizKey = 'symptoms';
    } else {
      const subKey = Object.keys(kioskQuiz).find(k => k !== 'symptoms' && !k.startsWith('dept_'));
      if (subKey) currentQuizKey = subKey;
    }
    renderQuizEditor();
  });
  $('#quizBackBtn')?.addEventListener('click', () => {
    if (!quizTrail.length) return;
    currentQuizKey = quizTrail.pop();
    expandedChoiceIdx = -1;
    renderQuizEditor();
  });
  $('#deleteQuizNodeBtn')?.addEventListener('click', () => {
    if (!kioskQuiz || currentQuizKey === 'symptoms' || currentQuizKey.startsWith('dept_')) return;
    if (!confirm(`ลบคำถามย่อย “${quizTitleOf(currentQuizKey)}”? (ตัวเลือกที่เชื่อมมาข้อนี้จะเปลี่ยนเป็นส่งไปแผนกแรก)`)) return;
    const removed = currentQuizKey;
    delete kioskQuiz[removed];
    const fallback = deptOptionsList()[0].code;
    for (const node of Object.values(kioskQuiz)) {
      for (const ch of node.choices || []) if (ch.next === removed) ch.next = fallback;
    }
    currentQuizKey = quizTrail.pop() || 'symptoms';
    if (currentQuizKey === 'symptoms') quizTab = 'main';
    expandedChoiceIdx = -1;
    setQuizDirty(true);
    renderQuizEditor();
    toast('ลบคำถามย่อยแล้ว (อย่าลืมกดบันทึกคำถามทั้งหมด)');
  });
  $('#addQuizChoiceBtn')?.addEventListener('click', () => {
    if (!kioskQuiz || !kioskQuiz[currentQuizKey]) return;
    if (kioskQuiz[currentQuizKey].choices.length >= 16) return toast('เพิ่มตัวเลือกได้สูงสุด 16 ข้อต่อคำถาม');
    kioskQuiz[currentQuizKey].choices.push({ label: '', short: '', next: deptOptionsList()[0].code });
    expandedChoiceIdx = kioskQuiz[currentQuizKey].choices.length - 1;
    setQuizDirty(true);
    renderQuizEditor();
    document.querySelector('#quizChoicesList .quiz-choice-card.is-open .quiz-choice-label')?.focus();
  });
  $('#saveKioskQuizBtn')?.addEventListener('click', async () => {
    if (!kioskQuiz) return;
    const btn = $('#saveKioskQuizBtn');
    btn.disabled = true;
    try {
      const res = await api('/api/admin/kiosk-quiz', { method: 'PUT', body: JSON.stringify({ quiz: kioskQuiz }) });
      kioskQuiz = JSON.parse(JSON.stringify(res.quiz));
      $('#kioskQuizStatus').textContent = 'กำลังใช้คำถามที่กำหนดเอง';
      $('#kioskQuizStatus').classList.add('on');
      expandedChoiceIdx = -1;
      setQuizDirty(false);
      renderQuizEditor();
      toast('บันทึกคำถามคัดกรอง Kiosk เรียบร้อยแล้ว');
    } catch (error) { toast(error.message); }
    finally { btn.disabled = false; }
  });
  $('#resetKioskQuizBtn')?.addEventListener('click', async () => {
    if (!confirm('ยืนยันคืนค่าคำถามคัดกรอง Kiosk ทั้งหมดกลับเป็นค่าเริ่มต้น?')) return;
    const btn = $('#resetKioskQuizBtn');
    btn.disabled = true;
    try {
      const res = await api('/api/admin/kiosk-quiz', { method: 'DELETE' });
      kioskQuiz = JSON.parse(JSON.stringify(res.quiz));
      quizTab = 'main';
      quizTrail = [];
      currentQuizKey = 'symptoms';
      expandedChoiceIdx = -1;
      $('#kioskQuizStatus').textContent = 'ใช้คำถามเริ่มต้นของระบบ';
      $('#kioskQuizStatus').classList.remove('on');
      setQuizDirty(false);
      renderQuizEditor();
      toast('คืนค่าคำถามเริ่มต้นแล้ว');
    } catch (error) { toast(error.message); }
    finally { btn.disabled = false; }
  });

  // Live Interactive Kiosk Simulator Modal
  const openQuizPreview = () => {
    if (!kioskQuiz || !$('#quizPreviewDialog')) return;
    const stage = $('#quizPreviewContent');
    let simNode = 'symptoms';
    let simHistory = [];
    let simResult = null;
    const drawSim = () => {
      stage.replaceChildren();
      if (simResult) {
        const box = document.createElement('div');
        box.className = 'quiz-sim-result' + (simResult.urgent ? ' is-urgent' : '');
        const tag = document.createElement('span');
        tag.className = 'status-pill' + (simResult.urgent ? '' : ' on');
        tag.textContent = simResult.urgent ? '⚠ แจ้งเตือนอาการฉุกเฉิน' : 'แผนกที่ระบบจะส่งผู้ป่วยไป';
        const title = document.createElement('h3');
        title.textContent = deptNameForQuiz(simResult.code);
        const trail = document.createElement('p');
        trail.textContent = 'เส้นทางที่กด: ' + simHistory.map(h => h.label).join(' → ');
        const backBtn = document.createElement('button');
        backBtn.type = 'button';
        backBtn.className = 'table-action';
        backBtn.textContent = '← ย้อนกลับไปข้อก่อนหน้า';
        backBtn.addEventListener('click', () => { const prev = simHistory.pop(); simNode = prev?.node || 'symptoms'; simResult = null; drawSim(); });
        box.append(tag, title, trail, backBtn);
        stage.append(box);
        return;
      }
      const node = kioskQuiz[simNode];
      if (!node) return;
      const step = document.createElement('span');
      step.className = 'status-pill';
      step.textContent = `คำถามที่ ${simHistory.length + 1}`;
      const q = document.createElement('h3');
      q.textContent = node.question || '(ยังไม่ได้พิมพ์คำถาม)';
      const btns = document.createElement('div');
      btns.className = 'quiz-sim-choices';
      for (const ch of node.choices || []) {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'quiz-sim-choice' + (ch.urgent ? ' is-urgent' : '');
        b.textContent = ch.label || '(ตัวเลือกว่าง)';
        b.addEventListener('click', () => {
          simHistory.push({ node: simNode, label: ch.label || '…' });
          if (kioskQuiz[ch.next]) { simNode = ch.next; simResult = null; }
          else { simResult = { code: ch.next, urgent: Boolean(ch.urgent) }; }
          drawSim();
        });
        btns.append(b);
      }
      stage.append(step, q, btns);
      if (simHistory.length) {
        const back = document.createElement('button');
        back.type = 'button';
        back.className = 'table-action';
        back.textContent = '← ย้อนกลับไปข้อก่อนหน้า';
        back.addEventListener('click', () => { const prev = simHistory.pop(); simNode = prev.node; drawSim(); });
        stage.append(back);
      }
    };
    drawSim();
    $('#quizPreviewDialog').showModal();
  };
  $('#previewKioskQuizBtn')?.addEventListener('click', openQuizPreview);
  $('#closeQuizPreview')?.addEventListener('click', () => $('#quizPreviewDialog').close());

  $('#logout').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch {} sessionStorage.removeItem('mq_admin_session'); location.href = './'; });

  (async () => {
    try {
      setBusy(true); const me = await api('/api/admin/me'); currentUser = me.user;
      if (!['admin', 'clinic'].includes(currentUser.role) || (currentUser.role === 'clinic' && !currentUser.departmentId)) { location.href = 'staff.html'; return; }
      $('#currentUser').textContent = `${currentUser.displayName} · ${currentUser.role === 'admin' ? 'ผู้ดูแลระบบ' : 'ห้องตรวจ ' + (currentUser.departmentName || '')}`;
      if (currentUser.role === 'clinic') {
        $('#operations').hidden = true; $('#holidays').hidden = true; $('#kioskDevices').hidden = true; $('#kioskQuiz').hidden = true; $('#systemHealth').hidden = true;
        $('#displaySettings').hidden = true; $('#departmentForm').hidden = true; $('.settings-links').hidden = true;
        document.querySelectorAll('.settings-shortcuts a[href="staff.html"], .settings-shortcuts a[href="#displaySettings"], .settings-shortcuts a[href="#kioskQuiz"]').forEach(link => { link.hidden = true; });
        await Promise.all([loadDepartments(), loadBooking()]);
      } else {
        $('#displaySettings').hidden = false;
        await Promise.all([loadDepartments(), loadSystem(), loadBooking(), loadHolidays(), loadKioskDevices(), loadVideos(), loadSystemStatus()]);
        await loadKioskQuiz();
      }
      setBusy(false);
    } catch (error) { setBusy(false); toast(error.message); $('#currentUser').textContent = error.message; }
  })();
})();
