(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const token = sessionStorage.getItem('mq_admin_session');
  const apiBase = location.origin;
  let departments = [], bookingRows = [], videos = [], currentUser = null, pendingBooking = null, savingBooking = false;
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
    $('#slotMinutes').value = settings.slotMinutes; $('#slotCapacity').value = settings.slotCapacity; $('#daysAhead').value = settings.daysAhead;
    document.querySelectorAll('#weekdays input').forEach(input => { input.checked = settings.weekdays.includes(Number(input.value)); });
    $('#bookingSummary').textContent = `${settings.startTime}–${settings.endTime} · ${settings.slotCapacity} คน`;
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
      $('#bookingComparisonRows').innerHTML = bookingRows.map(row => `<tr><td>${esc(row.department.name)}</td><td>${row.bookingEnabled ? 'เปิด' : 'ปิด'} · ${row.startTime}–${row.endTime} · ${row.slotCapacity} คน</td></tr>`).join('');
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
    for (const key of ['bookingEnabled', 'startTime', 'endTime', 'slotMinutes', 'slotCapacity', 'daysAhead']) {
      if (!rows.every(row => row[key] === rows[0][key])) {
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
  function bookingPayload() { return { bookingEnabled: $('#bookingEnabled').value === 'true', startTime: $('#startTime').value, endTime: $('#endTime').value, slotMinutes: Number($('#slotMinutes').value), slotCapacity: Number($('#slotCapacity').value), daysAhead: Number($('#daysAhead').value), weekdays: [...document.querySelectorAll('#weekdays input:checked')].map(input => Number(input.value)) }; }

  async function loadSystem() {
    const data = await api('/api/admin/system-settings');
    for (const key of ['hospitalName','hospitalPhone','bookingClosedMessage','maxPatientBookings','checkinEarlyMinutes','checkinRadiusMeters']) $('#' + key).value = data[key];
    $('#checkinEnabled').value = String(data.checkinEnabled); $('#announcementRepeats').value = data.announcementRepeats; $('#announcementRepeats').disabled = false; $('#soundSettingsForm button').disabled = false;
  }
  async function loadDepartments() {
    const data = await api('/api/admin/departments'); departments = data.rows.sort((a, b) => Number(b.is_active) - Number(a.is_active) || a.name.localeCompare(b.name, 'th'));
    const active = departments.filter(row => row.is_active).length;
    $('#departmentSummary').textContent = `${active} เปิด · ${departments.length - active} ปิด`;
    $('#departmentSummary').className = `status-pill ${active ? '' : 'off'}`;
    $('#departmentRows').innerHTML = departments.map(row => `<tr class="department-row ${row.is_active ? 'is-active' : 'is-inactive'}"><td><strong>${esc(row.name)}</strong></td><td><code>${esc(row.code)}</code></td><td><span class="department-status ${row.is_active ? 'on' : 'off'}"><i></i>${row.is_active ? 'เปิดรับจองใหม่' : 'ปิดรับจองใหม่'}</span></td><td><div class="video-row-actions"><button class="table-action department-toggle ${row.is_active ? 'turn-off' : 'turn-on'}" data-department-toggle="${row.id}">${row.is_active ? 'ปิดรับจองใหม่' : 'เปิดรับจองใหม่'}</button>${currentUser?.role === 'admin' ? `<button type="button" class="table-action danger" data-department-delete="${row.id}">ลบแผนก</button>` : ''}</div></td></tr>`).join('');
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
    $('#bookingReviewValues').textContent = `${payload.bookingEnabled ? 'เปิด' : 'ปิด'}รับจอง · ${payload.startTime}–${payload.endTime} · ช่วงละ ${payload.slotMinutes} นาที · ${payload.slotCapacity} คน · ภายใน ${payload.daysAhead} วัน · ${payload.weekdays.map(day => dayNames[day]).join(', ')}`;
    $('#bookingReviewRows').innerHTML = targets.map(row => `<tr><td>${esc(row.department.name)}</td><td>${row.bookingEnabled ? 'เปิด' : 'ปิด'} · ${esc(row.startTime)}–${esc(row.endTime)} · ${row.slotCapacity} คน · ${row.slotMinutes} นาที · ${row.daysAhead} วัน · ${esc(row.weekdays.map(day => dayNames[day]).join(', '))}</td></tr>`).join('');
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
  $('#systemSettingsForm').addEventListener('submit', async event => { event.preventDefault(); const payload = { hospitalName: $('#hospitalName').value.trim(), hospitalPhone: $('#hospitalPhone').value.trim(), bookingClosedMessage: $('#bookingClosedMessage').value.trim(), maxPatientBookings: Number($('#maxPatientBookings').value), checkinEnabled: $('#checkinEnabled').value === 'true', checkinEarlyMinutes: Number($('#checkinEarlyMinutes').value), checkinRadiusMeters: Number($('#checkinRadiusMeters').value) }; try { await api('/api/admin/system-settings', { method: 'PATCH', body: JSON.stringify(payload) }); toast('บันทึกการตั้งค่าทั่วไปแล้ว'); } catch (error) { toast(error.message); } });
  $('#soundSettingsForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/announcement-settings', { method: 'PATCH', body: JSON.stringify({ announcementRepeats: Number($('#announcementRepeats').value) }) }); toast('บันทึกเสียงเรียกคิวแล้ว'); } catch (error) { toast(error.message); } });
  $('#departmentForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/departments', { method: 'POST', body: JSON.stringify({ name: $('#departmentName').value.trim(), code: $('#departmentCode').value.trim().toUpperCase() }) }); event.target.reset(); toast('เพิ่มแผนกแล้ว'); await Promise.all([loadDepartments(), loadBooking()]); } catch (error) { toast(error.message); } });
  $('#departmentRows').addEventListener('click', async event => {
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
  $('#videoSettingsForm').addEventListener('submit', async event => { event.preventDefault(); try { await api('/api/admin/display-videos', { method: 'POST', body: JSON.stringify({ title: $('#videoTitle').value.trim(), youtubeUrl: $('#youtubeUrl').value.trim(), departmentIds: [], startsAt: '', endsAt: '' }) }); event.target.reset(); toast('เพิ่มวิดีโอแล้ว'); await loadVideos(); } catch (error) { toast(error.message); } });
  $('#videoRows').addEventListener('click', async event => { const edit = event.target.closest('[data-video-edit]'), toggle = event.target.closest('[data-video-toggle]'), remove = event.target.closest('[data-video-delete]'), id = Number(edit?.dataset.videoEdit || toggle?.dataset.videoToggle || remove?.dataset.videoDelete), row = videos.find(item => Number(item.id) === id); if (!row) return; if (edit) return openVideoEdit(row); try { if (toggle) await api('/api/admin/display-videos/' + id, { method: 'PATCH', body: JSON.stringify({ isActive: !row.is_active }) }); else if (confirm(`ลบวิดีโอ “${row.title}”?`)) await api('/api/admin/display-videos/' + id, { method: 'DELETE' }); else return; await loadVideos(); } catch (error) { toast(error.message); } });
  $('#videoEditForm').addEventListener('submit', async event => { event.preventDefault(); const id = Number($('#videoEditId').value), payload = { title: $('#videoEditName').value.trim(), departmentIds: [...$('#videoEditDepartments').selectedOptions].map(option => Number(option.value)), startsAt: $('#videoEditStartsAt').value, endsAt: $('#videoEditEndsAt').value, sortOrder: Math.max(1, Number($('#videoEditOrder').value)) }; try { await api('/api/admin/display-videos/' + id, { method: 'PATCH', body: JSON.stringify(payload) }); $('#videoEditDialog').close(); toast('บันทึกรายละเอียดวิดีโอแล้ว'); await loadVideos(); } catch (error) { toast(error.message); } });
  $('#closeVideoEdit').addEventListener('click', () => $('#videoEditDialog').close()); $('#cancelVideoEdit').addEventListener('click', () => $('#videoEditDialog').close());
  $('#reloadBooking').addEventListener('click', loadBooking); $('#reloadVideos').addEventListener('click', loadVideos); $('#closeVideoPreview').addEventListener('click', () => { $('#videoPreviewWrap').hidden = true; $('#videoPreview').src = ''; });
  $('#logout').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }); } catch {} sessionStorage.removeItem('mq_admin_session'); location.href = './'; });

  (async () => {
    try {
      setBusy(true); const me = await api('/api/admin/me'); currentUser = me.user;
      if (!['admin', 'clinic'].includes(currentUser.role) || (currentUser.role === 'clinic' && !currentUser.departmentId)) { location.href = 'staff.html'; return; }
      $('#currentUser').textContent = `${currentUser.displayName} · ${currentUser.role === 'admin' ? 'ผู้ดูแลระบบ' : 'ห้องตรวจ ' + (currentUser.departmentName || '')}`;
      if (currentUser.role === 'clinic') {
        $('#operations').hidden = true; $('#displaySettings').hidden = true; $('#departmentForm').hidden = true; $('.settings-links').hidden = true;
        document.querySelectorAll('.settings-shortcuts a[href="staff.html"], .settings-shortcuts a[href="#displaySettings"]').forEach(link => { link.hidden = true; });
        await Promise.all([loadDepartments(), loadBooking()]);
      } else { $('#displaySettings').hidden = false; await Promise.all([loadDepartments(), loadSystem(), loadBooking(), loadVideos()]); }
      setBusy(false);
    } catch (error) { setBusy(false); toast(error.message); $('#currentUser').textContent = error.message; }
  })();
})();
