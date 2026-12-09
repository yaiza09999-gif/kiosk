/* MediQueue: shared JavaScript entry point */

/* admin page */
(() => {
  'use strict';
  if (!document.documentElement.classList.contains('admin-page')) return;
  const $ = s => document.querySelector(s); const defaultApiUrl = location.protocol === 'file:' ? 'http://localhost:3000' : location.origin; let state = { url: window.MEDIQUEUE_API_URL || defaultApiUrl, key: sessionStorage.getItem('mq_admin_session') || '', page: 1, total: 0, role: '', departmentId: null, departmentName: '', departmentCode: '' }; $('#adminShell').hidden = true; $('#loginView').hidden = false; const now = new Date(); now.setMinutes(now.getMinutes() - now.getTimezoneOffset()); $('#dashboardDate').value = now.toISOString().slice(0, 10);
  function lockExpiredSession() {
    state.key = ''; state.role = ''; dashboardRequest++; appointmentsRequest++; newRegistrationsRequest++;
    newRegistrationsPage = 1;
    sessionStorage.removeItem('mq_admin_session');
    $('#adminShell').hidden = true; $('#loginView').hidden = false;
    for (const selector of ['#appointmentRows', '#newRegistrationRows', '#departmentBars', '#identifierPatientName', '#identifierDetailLabel', '#identifierDetailValue']) {
      const element = $(selector); if (element) element.textContent = '';
    }
    $('#patientIdentifierDialog')?.close();
    $('#assignQueueDialog')?.close();
    $('#newRegistrationsSection').hidden = true;
    $('#password').value = '';
    $('#loginError').textContent = 'เซสชันหมดอายุ กรุณาเข้าสู่ระบบใหม่';
  }
  const api = async (path, options = {}) => {
    const requestKey = state.key;
    const response = await fetch(state.url + path, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${requestKey}`, ...options.headers } });
    const data = await response.json().catch(() => ({}));
    // Ignore responses from requests made before logout/expiration/relogin.
    if (requestKey !== state.key) throw new Error('เซสชันเปลี่ยนแปลง กรุณาลองใหม่');
    if (response.status === 401) { lockExpiredSession(); throw new Error('กรุณาเข้าสู่ระบบใหม่'); }
    if (!response.ok) throw new Error(data.error || 'เกิดข้อผิดพลาด');
    return data;
  };
  const toast = message => { const el = $('#toast'); el.textContent = message; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 2200) };
  const labels = { confirmed: 'รอมาโรงพยาบาล', checked_in: 'กำลังรอตรวจ', in_exam: 'กำลังตรวจ', completed: 'เสร็จสิ้น', cancelled: 'ยกเลิก' };
  const esc = value => String(value ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));
  let departments = [], dashboardRequest = 0, appointmentsRequest = 0, newRegistrationsRequest = 0, newRegistrationsPage = 1, callingNext = false, recallingCurrent = false, examiningCountValue = 0;
  const selectedDepartment = () => departments.find(item => String(item.id) === $('#departmentFilter').value);
  const departmentId = () => selectedDepartment()?.id || null;
  function updateDepartmentUi() {
    const selected = selectedDepartment();
    const today = new Date(); today.setMinutes(today.getMinutes() - today.getTimezoneOffset());
    const isToday = $('#dashboardDate').value === today.toISOString().slice(0, 10);
    $('#dashboardHeading').textContent = selected ? `คิวแผนก${selected.name}` : 'ภาพรวมทุกแผนก';
    $('#queueHeading').textContent = selected ? `คิวแผนก${selected.name}` : 'คิวผู้ป่วยทุกแผนก';
    $('#queueScopeHint').textContent = selected ? 'เลขคิวและการเรียกคิวแยกเฉพาะแผนกนี้' : 'เลือกแผนกเพื่อดูและเรียกคิวของแผนกนั้น';
    $('#queueDisplayLink').href = selected ? `../display.html?department=${encodeURIComponent(selected.code)}` : '../display.html';
    $('#callNextQueue').disabled = callingNext || !selected || !isToday;
    $('#callNextQueue').textContent = callingNext ? 'กำลังเรียกคิว…' : '🔊 เรียกคิวถัดไป';
    $('#callNextQueue').title = !selected ? 'กรุณาเลือกแผนกก่อนเรียกคิว' : !isToday ? 'เรียกคิวได้เฉพาะวันนี้' : `เรียกคิวแผนก${selected.name}`;
    const recallBtn = $('#recallCurrentQueue');
    if (recallBtn) {
      recallBtn.disabled = recallingCurrent || !selected || !isToday || examiningCountValue < 1;
      recallBtn.textContent = recallingCurrent ? 'กำลังเรียกซ้ำ…' : '🔁 เรียกคิวซ้ำ';
      recallBtn.title = !selected ? 'กรุณาเลือกแผนกก่อน' : !isToday ? 'เรียกซ้ำได้เฉพาะวันนี้' : examiningCountValue < 1 ? 'ยังไม่มีคิวที่กำลังตรวจในแผนกนี้' : `เรียกซ้ำคิวปัจจุบันของแผนก${selected.name}`;
    }
  }
  async function login(event) { event?.preventDefault(); $('#loginError').textContent = ''; $('#adminShell').hidden = true; try { if (event) { const response = await fetch(state.url + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: $('#username').value, password: $('#password').value }) }); const result = await response.json(); if (!response.ok) throw new Error(result.error || 'เข้าสู่ระบบไม่สำเร็จ'); state.key = result.token; sessionStorage.setItem('mq_admin_session', state.key) } const me = await api('/api/admin/me'); state.role = me.user.role; state.departmentId = me.user.departmentId; state.departmentName = me.user.departmentName || ''; state.departmentCode = me.user.departmentCode || ''; applyRoleUi(); await loadDepartments(); $('#loginView').hidden = true; $('#adminShell').hidden = false; await Promise.all([loadDashboard(), loadAppointments()]) } catch (error) { sessionStorage.removeItem('mq_admin_session'); state.key = ''; state.role = ''; $('#adminShell').hidden = true; $('#loginView').hidden = false; if (event) $('#loginError').textContent = error.message } }
  function applyRoleUi() { const roles = { admin: ['AD', 'ผู้ดูแลระบบ'], clinic: ['CL', `เจ้าหน้าที่ห้องตรวจ${state.departmentName ? ' · ' + state.departmentName : ''}`], reception: ['PR', 'ประชาสัมพันธ์'] }; const role = roles[state.role] || ['ST', 'เจ้าหน้าที่']; $('#staffRoleBadge').textContent = role[0]; $('#staffRoleLabel').textContent = role[1]; $('#staffManagementLink').hidden = state.role !== 'admin'; $('#systemSettingsLink').hidden = !['admin', 'clinic'].includes(state.role); if (state.departmentCode) $('#queueDisplayLink').href = `../display.html?department=${encodeURIComponent(state.departmentCode)}`; const canCall = ['admin', 'clinic'].includes(state.role); $('#callNextQueue').hidden = !canCall; if ($('#recallCurrentQueue')) $('#recallCurrentQueue').hidden = !canCall; $('#testVoice').hidden = !canCall }
  async function loadDashboard() {
    const requestId = ++dashboardRequest;
    loadNewRegistrations();
    const params = new URLSearchParams({ date: $('#dashboardDate').value, departmentId: departmentId() || '' });
    try {
      const data = await api('/api/admin/dashboard?' + params);
      if (requestId !== dashboardRequest) return;
      const s = data.summary || {};
      examiningCountValue = Number(s.in_exam || 0);
      $('#statTotal').textContent = Number(s.total || 0); $('#statConfirmed').textContent = Number(s.confirmed || 0); $('#statCheckedIn').textContent = Number(s.checked_in || 0); $('#examiningCount').textContent = `กำลังตรวจ ${examiningCountValue} ราย`; $('#statCompleted').textContent = Number(s.completed || 0);
      updateDepartmentUi();
      const max = Math.max(...data.departments.map(x => Number(x.total)), 1);
      $('#departmentBars').innerHTML = data.departments.map(x => `<button class="department-bar" type="button" data-department-id="${Number(x.id)}"><span class="bar-head"><span>${esc(x.name)}</span><strong>${Number(x.total)} คิว</strong></span><span class="bar-track"><span class="bar-fill" style="width:${Number(x.total) / max * 100}%"></span></span></button>`).join('');
    } catch (error) { if (requestId === dashboardRequest) toast(error.message) }
  }
  async function loadNewRegistrations() {
    const requestId = ++newRegistrationsRequest, section = $('#newRegistrationsSection');
    if (!['admin', 'reception'].includes(state.role)) { section.hidden = true; $('#newRegistrationRows').replaceChildren(); return; }
    $('#newRegistrationPrev').disabled = true; $('#newRegistrationNext').disabled = true;
    try {
      const data = await api('/api/admin/new-registrations?' + new URLSearchParams({ date: $('#dashboardDate').value, page: newRegistrationsPage }));
      if (requestId !== newRegistrationsRequest || !state.key) return;
      const rows = Array.isArray(data.rows) ? data.rows : [], total = Number(data.total || 0);
      newRegistrationsPage = Number(data.page || 1);
      const pages = Number(data.pages || 1);
      if (total === 0) {
        section.hidden = true;
        $('#newRegistrationCount').textContent = '0 รายการ';
        $('#newRegistrationPageInfo').textContent = 'หน้า 1 / 1';
        $('#newRegistrationRows').replaceChildren();
        return;
      }
      section.hidden = false;
      $('#newRegistrationPageInfo').textContent = `หน้า ${newRegistrationsPage} / ${pages}`;
      $('#newRegistrationPrev').disabled = newRegistrationsPage <= 1;
      $('#newRegistrationNext').disabled = newRegistrationsPage >= pages;
      $('#newRegistrationCount').textContent = total > rows.length ? `แสดง ${rows.length} จาก ${total} รายการ` : `${total} รายการ`;
      const parseRecommendation = text => {
        const match = /^\[แผนกแนะนำ:\s*(.+?)\s*\(([A-Z0-9_-]{2,10})\)\]/.exec(String(text || ''));
        return match ? { name: match[1], code: match[2] } : null;
      };
      $('#newRegistrationRows').innerHTML = rows.map(row => {
        const rec = parseRecommendation(row.symptoms);
        const recBadge = rec ? `<small class="recommended-dept"><span class="badge ${rec.code === 'ER' ? 'cancelled' : 'checked_in'}">แนะนำ: ${esc(rec.name)}</span></small>` : '';
        return `<tr><td><div class="patient"><strong>${esc(row.name)}</strong><small>${esc(row.patientIdentifier?.label || 'เลขบัตรประชาชน')}: ${esc(row.patientIdentifier?.masked || '')}</small>${recBadge}<small class="patient-symptoms"><b>เหตุผล / อาการที่แจ้ง:</b> ${esc(row.symptoms || 'ยังไม่ได้ระบุ')}</small></div></td><td>${esc(row.registeredAt)}</td><td><span class="badge confirmed">${row.status === 'returning_patient' ? 'ผู้มีประวัติ · ไม่มีนัด' : 'ผู้ป่วยใหม่'}</span></td><td><p>ยังไม่ออกเลขคิว · รอเจ้าหน้าที่เลือกแผนก</p><div class="registration-actions"><button type="button" class="assign-queue" data-id="${esc(row.id)}" data-name="${esc(row.name)}" data-visit-id="${esc(row.visitRequestId || '')}" data-reason="${esc(row.symptoms || '')}" data-rec-code="${esc(rec?.code || '')}" data-rec-name="${esc(rec?.name || '')}">จัดคิว</button><button type="button" class="dismiss-registration" data-id="${esc(row.id)}" data-name="${esc(row.name)}" data-visit-id="${esc(row.visitRequestId || '')}">ยกเลิกรายการ</button></div></td></tr>`;
      }).join('');
    } catch (error) {
      if (requestId !== newRegistrationsRequest) return;
      if (!section.hidden) {
        $('#newRegistrationCount').textContent = '—';
        $('#newRegistrationPageInfo').textContent = 'โหลดรายการไม่สำเร็จ';
        $('#newRegistrationRows').innerHTML = `<tr><td colspan="4" class="empty">${esc(error.message)}</td></tr>`;
      }
    }
  }
  function changeNewRegistrationPage(delta) {
    newRegistrationsPage = Math.max(1, newRegistrationsPage + delta);
    $('#newRegistrationRows').textContent = '';
    loadNewRegistrations();
  }
  $('#newRegistrationPrev').addEventListener('click', () => changeNewRegistrationPage(-1));
  $('#newRegistrationNext').addEventListener('click', () => changeNewRegistrationPage(1));
  const assignDialog = $('#assignQueueDialog');
  let assigningPatient = '', assigningVisit = '', assignmentBusy = false;
  function clearAssignment() {
    assigningPatient = ''; assigningVisit = '';
    $('#assignQueueForm').reset(); $('#assignQueuePatient').textContent = ''; $('#assignQueueError').textContent = '';
    $('#assignQueueReason').textContent = '';
  }
  assignDialog.addEventListener('close', clearAssignment);
  assignDialog.addEventListener('cancel', event => { if (assignmentBusy) event.preventDefault(); });
  $('#assignQueueCancel').addEventListener('click', () => { if (!assignmentBusy) assignDialog.close(); });
  $('#newRegistrationRows').addEventListener('click', async event => {
    const dismiss = event.target.closest('.dismiss-registration');
    if (dismiss && ['admin','reception'].includes(state.role)) {
      if (dismiss.disabled) return;
      const name = dismiss.dataset.name || 'ผู้ป่วยรายนี้';
      if (!confirm(`ยืนยันยกเลิกรายการรอจัดคิวของ “${name}” หรือไม่?\nรายการนี้จะถูกนำออกจากหน้าจอ (ข้อมูลประวัติผู้ป่วยยังคงเก็บไว้ในระบบ)`)) return;
      dismiss.disabled = true;
      try {
        await api(`/api/admin/new-registrations/${encodeURIComponent(dismiss.dataset.id)}/dismiss`, {
          method: 'POST',
          body: JSON.stringify({ date: $('#dashboardDate').value, visitRequestId: dismiss.dataset.visitId || null })
        });
        toast('ยกเลิกรายการรอจัดคิวแล้ว');
        await loadNewRegistrations();
      } catch (error) {
        toast(error.message);
        dismiss.disabled = false;
      }
      return;
    }
    const button = event.target.closest('.assign-queue');
    if (!button || assignmentBusy || !['admin','reception'].includes(state.role)) return;
    clearAssignment(); assigningPatient = button.dataset.id;
    assigningVisit = button.dataset.visitId || '';
    $('#assignQueuePatient').textContent = button.dataset.name;
    $('#assignQueueReason').textContent = button.dataset.reason || 'ผู้ป่วยยังไม่ได้ระบุอาการ กรุณาสอบถามเพิ่มเติม';
    const activeDepartments = departments.filter(item => item.is_active);
    $('#assignQueueDepartment').innerHTML = '<option value="">เลือกแผนก</option>' + activeDepartments.map(item => `<option value="${Number(item.id)}">${esc(item.name)}</option>`).join('');
    const recommended = activeDepartments.find(item => (button.dataset.recCode && item.code === button.dataset.recCode) || (button.dataset.recName && item.name === button.dataset.recName));
    $('#assignQueueDepartment').value = String(recommended?.id || departmentId() || '');
    $('#assignQueueSubmit').disabled = false;
    assignDialog.showModal();
  });
  $('#assignQueueForm').addEventListener('submit', async event => {
    event.preventDefault(); if (assignmentBusy || !assigningPatient) return;
    const patientId = assigningPatient, requestKey = state.key;
    if (!event.target.reportValidity()) return;
    const body = { departmentId: Number($('#assignQueueDepartment').value), visitRequestId: assigningVisit || null };
    assignmentBusy = true; $('#assignQueueSubmit').disabled = true; $('#assignQueueCancel').disabled = true;
    $('#assignQueueError').textContent = '';
    try {
      const result = await api(`/api/admin/new-registrations/${encodeURIComponent(patientId)}/assign`, { method: 'POST', body: JSON.stringify(body) });
      if (requestKey !== state.key || patientId !== assigningPatient) return;
      const position = { left: window.scrollX, top: window.scrollY, behavior: 'instant' };
      assignDialog.close();
      // Refresh in place without changing the staff member's current view.
      window.scrollTo(position);
      await Promise.all([loadDashboard(), loadAppointments()]);
      toast(`จัดคิว ${result.queueNumber} · ${result.department} เรียบร้อย`);
    } catch (error) {
      if (requestKey === state.key && assignDialog.open) $('#assignQueueError').textContent = error.message;
    } finally {
      assignmentBusy = false; $('#assignQueueCancel').disabled = false;
      $('#assignQueueSubmit').disabled = false;
    }
  });
  async function loadDepartments() {
    const data = await api('/api/admin/departments');
    departments = data.rows;
    $('#departmentFilter').innerHTML = (state.role === 'clinic' ? '' : '<option value="">ทุกแผนก (ภาพรวม)</option>') + departments.map(item => `<option value="${Number(item.id)}">${esc(item.name)}${item.is_active ? '' : ' (ปิดรับจองใหม่)'}</option>`).join('');
    const preferred = state.role === 'clinic' ? String(state.departmentId) : sessionStorage.getItem('mq_queue_department');
    if (departments.some(item => String(item.id) === preferred)) $('#departmentFilter').value = preferred;
    $('#departmentFilter').disabled = state.role === 'clinic';
    updateDepartmentUi();
  }
  function renderPatientIdentifier(row) {
    const identifier = row.patientIdentifier;
    if (!identifier) return '';
    const canView = ['admin', 'reception'].includes(state.role);
    return `<small class="patient-identifier"><span>${esc(identifier.label)}: ${esc(identifier.masked)}</span>${canView ? `<button type="button" class="view-identifier" data-id="${row.id}">ดูเลขเต็ม</button>` : ''}</small>`;
  }
  async function loadAppointments() {
    const requestId = ++appointmentsRequest;
    const params = new URLSearchParams({ page: state.page, date: $('#dashboardDate').value, status: $('#statusFilter').value, departmentId: departmentId() || '', search: $('#search').value });
    try {
      const data = await api('/api/admin/appointments?' + params);
      if (requestId !== appointmentsRequest) return;
      state.total = data.total; $('#resultCount').textContent = `${data.total} รายการ`;
      const pages = Math.max(1, Math.ceil(data.total / data.limit)); $('#pageInfo').textContent = `หน้า ${data.page} / ${pages}`; $('#prevPage').disabled = data.page <= 1; $('#nextPage').disabled = data.page >= pages;
      const canExamine = ['admin', 'clinic'].includes(state.role);
      $('#appointmentRows').innerHTML = data.rows.length ? data.rows.map(row => `<tr><td><strong>${esc(row.queue_number)}</strong></td><td><div class="patient"><strong>${esc(row.patient_name)}</strong><small>${esc(row.phone)}</small>${renderPatientIdentifier(row)}<small class="patient-symptoms"><b>อาการ:</b> ${esc(row.symptoms || 'ไม่ระบุ')}</small></div></td><td>${esc(row.department)}</td><td>${formatDate(row.appointment_date)} · ${String(row.appointment_time).slice(0, 5)}</td><td><span class="badge ${row.status}">${labels[row.status]}</span></td><td><div class="queue-actions"><select class="status-select" data-id="${row.id}">${Object.entries(labels).map(([value, label]) => `<option value="${value}" ${row.status === value ? 'selected' : ''}>${label}</option>`).join('')}</select>${canExamine && row.status === 'checked_in' ? `<button class="call-queue" type="button" data-id="${row.id}">🔊 เรียกคิว</button>` : ''}${canExamine && row.status === 'in_exam' ? `<button class="call-queue repeat-call" type="button" data-id="${row.id}">🔊 เรียกซ้ำ</button><button class="complete-visit" type="button" data-id="${row.id}">✓ เสร็จและเรียกคิวถัดไป</button><button class="skip-queue" type="button" data-id="${row.id}" data-queue="${esc(row.queue_number)}">↩ ข้ามคิว</button>` : ''}</div></td></tr>`).join('') : '<tr><td colspan="6" class="empty">ไม่พบรายการนัดหมายในแผนกและวันที่เลือก</td></tr>';
    } catch (error) { if (requestId === appointmentsRequest) toast(error.message) }
  }
  function changeQueueView() {
    state.page = 1;
    newRegistrationsPage = 1;
    sessionStorage.setItem('mq_queue_department', $('#departmentFilter').value);
    updateDepartmentUi();
    for (const selector of ['#statTotal', '#statConfirmed', '#statCheckedIn', '#statCompleted', '#resultCount']) $(selector).textContent = '—';
    $('#departmentBars').textContent = ''; $('#examiningCount').textContent = 'กำลังโหลด';
    $('#newRegistrationRows').textContent = ''; $('#newRegistrationCount').textContent = 'กำลังโหลด…';
    $('#appointmentRows').innerHTML = '<tr><td colspan="6" class="empty">กำลังโหลดคิว…</td></tr>';
    loadDashboard(); loadAppointments();
  }
  const identifierDialog = $('#patientIdentifierDialog');
  if (identifierDialog) {
    const clearIdentifierDetails = () => {
      for (const selector of ['#identifierPatientName', '#identifierDetailLabel', '#identifierDetailValue']) $(selector).textContent = '';
    };
    const closeIdentifier = () => { clearIdentifierDetails(); identifierDialog.close() };
    identifierDialog.querySelector('.close-identifier').addEventListener('click', closeIdentifier);
    identifierDialog.addEventListener('click', event => { if (event.target === identifierDialog) closeIdentifier() });
    identifierDialog.addEventListener('cancel', clearIdentifierDetails);
    identifierDialog.addEventListener('close', clearIdentifierDetails);
    $('#appointmentRows').addEventListener('click', async event => {
      const button = event.target.closest('.view-identifier');
      if (!button) return;
      button.disabled = true;
      try {
        const data = await api(`/api/admin/appointments/${button.dataset.id}/identifier`, { method: 'POST', body: JSON.stringify({ departmentId: departmentId() }) });
        $('#identifierPatientName').textContent = data.patientName;
        $('#identifierDetailLabel').textContent = data.label;
        $('#identifierDetailValue').textContent = data.value;
        identifierDialog.showModal();
      } catch (error) { toast(error.message) }
      finally { button.disabled = false }
    });
  }
  const formatDate = value => new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }).format(new Date(String(value).slice(0, 10) + 'T00:00:00'));
  async function updateStatus(select) { select.disabled = true; try { await api(`/api/admin/appointments/${select.dataset.id}/status`, { method: 'PATCH', body: JSON.stringify({ status: select.value, departmentId: departmentId() }) }); toast('อัปเดตสถานะเรียบร้อย'); await Promise.all([loadDashboard(), loadAppointments()]) } catch (error) { toast(error.message); await loadAppointments() } finally { select.disabled = false } }
  function playAdminChime() { try { const context = new (window.AudioContext || window.webkitAudioContext)(); const start = context.currentTime; [[659, 0], [784, .18], [988, .36]].forEach(([frequency, delay]) => { const oscillator = context.createOscillator(), gain = context.createGain(); oscillator.frequency.value = frequency; oscillator.type = 'sine'; gain.gain.setValueAtTime(.0001, start + delay); gain.gain.exponentialRampToValueAtTime(.22, start + delay + .02); gain.gain.exponentialRampToValueAtTime(.0001, start + delay + .17); oscillator.connect(gain).connect(context.destination); oscillator.start(start + delay); oscillator.stop(start + delay + .2) }); setTimeout(() => context.close(), 1000) } catch {} }
  function speakQueue(queueNumber, department) {
    playAdminChime();
    if (!('speechSynthesis' in window)) return;
    speechSynthesis.cancel();
    const letterNames = { A: 'เอ', B: 'บี', C: 'ซี', D: 'ดี', E: 'อี', F: 'เอฟ', G: 'จี', H: 'เอช', I: 'ไอ', J: 'เจ', K: 'เค', L: 'แอล', M: 'เอ็ม', N: 'เอ็น', O: 'โอ', P: 'พี', Q: 'คิว', R: 'อาร์', S: 'เอส', T: 'ที', U: 'ยู', V: 'วี', W: 'ดับเบิลยู', X: 'เอ็กซ์', Y: 'วาย', Z: 'แซด' };
    const digitNames = { 0: 'ศูนย์', 1: 'หนึ่ง', 2: 'สอง', 3: 'สาม', 4: 'สี่', 5: 'ห้า', 6: 'หก', 7: 'เจ็ด', 8: 'แปด', 9: 'เก้า' };
    const readable = String(queueNumber).toUpperCase().split('').map(character => letterNames[character] || digitNames[character] || character).join(' ');
    const message = new SpeechSynthesisUtterance(`ขอเชิญหมายเลขคิว ${readable} ที่แผนก ${department} ค่ะ`);
    message.lang = 'th-TH'; message.rate = .72; message.volume = 1; speechSynthesis.speak(message);
  }
  async function callQueue(button) { const originalText = button.textContent; button.disabled = true; button.textContent = 'กำลังเรียก…'; try { const result = await api(`/api/admin/appointments/${button.dataset.id}/call`, { method: 'POST', body: JSON.stringify({ departmentId: departmentId() }) }); speakQueue(result.queueNumber, result.department); toast(`${originalText.includes('ซ้ำ') ? 'เรียกซ้ำ' : 'เรียกคิว'} ${result.queueNumber} · ${result.department}`); await Promise.all([loadDashboard(), loadAppointments()]) } catch (error) { toast(error.message); button.disabled = false; button.textContent = originalText } }
  $('#appointmentRows').addEventListener('click', async event => {
    const callButton = event.target.closest('.call-queue'), completeButton = event.target.closest('.complete-visit');
    const skipButton = event.target.closest('.skip-queue');
    if (callButton) return callQueue(callButton);
    if (skipButton) {
      if (skipButton.disabled || !confirm(`ข้ามคิว ${skipButton.dataset.queue} กลับไปสถานะกำลังรอตรวจหรือไม่?\n(ผู้ป่วยยังเก็บเลขคิวเดิมไว้และสามารถเรียกใหม่ได้)`)) return;
      skipButton.disabled = true; skipButton.textContent = 'กำลังข้าม…';
      try {
        const result = await api(`/api/admin/appointments/${skipButton.dataset.id}/skip`, { method: 'POST', body: JSON.stringify({ departmentId: departmentId() }) });
        toast(`ข้ามคิว ${result.queueNumber} กลับไปรอเรียกแล้ว`);
        await Promise.all([loadDashboard(), loadAppointments()]);
      } catch (error) { toast(error.message); skipButton.disabled = false; skipButton.textContent = '↩ ข้ามคิว'; }
      return;
    }
    if (!completeButton || !confirm('ยืนยันว่าตรวจเสร็จแล้ว และเรียกผู้ป่วยคิวถัดไปทันที?')) return;
    const selected = selectedDepartment();
    if (!selected) return toast('กรุณาเลือกแผนกก่อน');
    completeButton.disabled = true; completeButton.textContent = 'กำลังเปลี่ยนคิว…';
    try {
      const result = await api('/api/admin/queue/complete-and-next', { method: 'POST', body: JSON.stringify({ appointmentId: Number(completeButton.dataset.id), departmentId: selected.id }) });
      if (result.next) { speakQueue(result.next.queueNumber, result.next.department); toast(`ตรวจเสร็จแล้ว · กำลังเรียกคิว ${result.next.queueNumber}`); }
      else toast('ยืนยันการตรวจแล้ว · ไม่มีคิวรอตรวจถัดไป');
      await Promise.all([loadDashboard(), loadAppointments()]);
    } catch (error) { toast(error.message); completeButton.disabled = false; completeButton.textContent = '✓ เสร็จและเรียกคิวถัดไป'; }
  });
  $('#testVoice').addEventListener('click', () => { speakQueue('TEST-001', 'จุดบริการผู้ป่วย'); toast('กำลังทดสอบเสียงเรียกคิว') });
  $('#recallCurrentQueue')?.addEventListener('click', async () => {
    const selected = selectedDepartment();
    if (!selected || $('#recallCurrentQueue').disabled) return;
    recallingCurrent = true; updateDepartmentUi();
    try {
      const result = await api('/api/admin/queue/current/recall', { method: 'POST', body: JSON.stringify({ departmentId: selected.id }) });
      speakQueue(result.queueNumber, result.department);
      toast(`เรียกซ้ำคิว ${result.queueNumber} · ${result.department} (ครั้งที่ ${result.callCount})`);
      await Promise.all([loadDashboard(), loadAppointments()]);
    } catch (error) { toast(error.message); }
    finally { recallingCurrent = false; updateDepartmentUi(); }
  });
  $('#callNextQueue').addEventListener('click', async () => {
    const selected = selectedDepartment();
    if (!selected || $('#callNextQueue').disabled) return;
    callingNext = true; updateDepartmentUi();
    try {
      const result = await api('/api/admin/queue/next/call', { method: 'POST', body: JSON.stringify({ departmentId: selected.id }) });
      speakQueue(result.queueNumber, result.department); toast(`กำลังเรียกคิว ${result.queueNumber} · ${result.department}`);
      await Promise.all([loadDashboard(), loadAppointments()]);
    } catch (error) { toast(error.message) }
    finally { callingNext = false; updateDepartmentUi() }
  });
  $('#departmentFilter').addEventListener('change', changeQueueView);
  $('#departmentBars').addEventListener('click', event => {
    const button = event.target.closest('[data-department-id]');
    if (button) { $('#departmentFilter').value = button.dataset.departmentId; changeQueueView() }
  });
  let queueEventRefresh = 0;
  const queueEvents = new EventSource(state.url + '/api/queue-events');
  queueEvents.addEventListener('queue-update', () => {
    clearTimeout(queueEventRefresh);
    queueEventRefresh = setTimeout(() => { if (!$('#adminShell').hidden) Promise.all([loadDashboard(), loadAppointments()]); }, 150);
  });
  setInterval(() => { if (!$('#adminShell').hidden) { loadDashboard(); loadAppointments() } }, 10000);
  $('#loginForm').addEventListener('submit', login); $('#filters').addEventListener('submit', e => { e.preventDefault(); state.page = 1; loadAppointments() }); $('#appointmentRows').addEventListener('change', e => { if (e.target.matches('.status-select')) updateStatus(e.target) }); $('#dashboardDate').addEventListener('change', changeQueueView); $('#refresh').addEventListener('click', () => { updateDepartmentUi(); loadDashboard(); loadAppointments() }); $('#prevPage').addEventListener('click', () => { state.page--; loadAppointments() }); $('#nextPage').addEventListener('click', () => { state.page++; loadAppointments() }); $('#focusAppointments').addEventListener('click', () => $('#appointmentsSection').scrollIntoView({ behavior: 'smooth' })); document.querySelectorAll('[data-quick-status]').forEach(button => button.addEventListener('click', () => { $('#statusFilter').value = button.dataset.quickStatus; state.page = 1; loadAppointments(); $('#appointmentsSection').scrollIntoView({ behavior: 'smooth' }) })); $('#logout').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }) } catch { } sessionStorage.removeItem('mq_admin_session'); sessionStorage.removeItem('mq_queue_department'); location.reload() }); if (state.key) login();
})();

/* display page */
(() => {
  'use strict';
  if (!document.documentElement.classList.contains('display-page')) return;
  const apiUrl = location.origin;
  const $ = s => document.querySelector(s);
  const queueView = $('#queueView'), videoView = $('#videoView'), video = $('#educationVideo'), localVideo = $('#localEducationVideo'), fallback = $('#videoFallback');
  let lastCallKey = '', queueTimer = 0, mediaPlaylist = [], mediaIndex = 0, educationVisible = false, departmentCode = '', soundEnabled = false, soundContext = null, announcementRepeats = 1, videoDelayMs = 12000;
  let youtubePlayer = null, youtubeReady = null, mediaGeneration = 0, mediaTimer = 0;
  const failedMedia = new Set();
  let queueRequest = null, initializing = false, queueOnline = false, lastUpdated = null;
  let announcementId = 0, voiceController = null, voiceTimer = 0, activeVoice = null;
  const chimeSources = new Set();
  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
  const queueLabel = value => { const digits = String(value || '').replace(/^\D+/, ''); return /^\d+$/.test(digits) ? digits.padStart(3, '0') : '---'; };
  const escapeHtml = value => String(value).replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c]));

  async function fetchJson(path, controller = new AbortController()) {
    const timeout = setTimeout(() => controller.abort(), 10000);
    try {
      const response = await fetch(apiUrl + path, { cache: 'no-store', signal: controller.signal });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'โหลดข้อมูลไม่สำเร็จ');
      return data;
    } finally { clearTimeout(timeout); }
  }

  function setConnection(status, message) {
    $('#displayConnection').dataset.state = status;
    if ($('#displayConnectionText').textContent !== message) $('#displayConnectionText').textContent = message;
    $('#displayLastUpdated').textContent = lastUpdated ? `ข้อมูลล่าสุด ${lastUpdated.toLocaleTimeString('th-TH', { timeZone: 'Asia/Bangkok' })} น.` : '';
    $('#retryDisplay').hidden = status !== 'offline';
  }

  function cancelAnnouncement() {
    announcementId++;
    voiceController?.abort(); voiceController = null;
    clearTimeout(voiceTimer); voiceTimer = 0;
    if (activeVoice) { activeVoice.onended = null; activeVoice.stop(); activeVoice.disconnect(); activeVoice = null; }
    for (const source of chimeSources) { try { source.stop(); } catch {} }
    chimeSources.clear();
  }

  function playDisplayChime() {
    if (!soundEnabled || !soundContext) return;
    const start = soundContext.currentTime;
    [[659, 0], [784, .2], [988, .4]].forEach(([frequency, delay]) => {
      const oscillator = soundContext.createOscillator(), gain = soundContext.createGain();
      oscillator.type = 'sine'; oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(.0001, start + delay);
      gain.gain.exponentialRampToValueAtTime(.3, start + delay + .025);
      gain.gain.exponentialRampToValueAtTime(.0001, start + delay + .19);
      oscillator.connect(gain).connect(soundContext.destination);
      chimeSources.add(oscillator);
      oscillator.onended = () => { chimeSources.delete(oscillator); oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(start + delay); oscillator.stop(start + delay + .22);
    });
  }

  async function loadAnnouncementRepeats() {
    try {
      const settings = await fetchJson('/api/public-settings');
      announcementRepeats = Math.min(Math.max(Math.round(Number(settings.announcementRepeats)) || 1, 1), 3);
      videoDelayMs = Math.min(Math.max(Math.round(Number(settings.displayVideoDelaySeconds)) || 12, 5), 120) * 1000;
      const banner = $('#displayAnnouncementBanner'), text = $('#displayAnnouncementText');
      if (banner && text) {
        const message = String(settings.displayAnnouncement || '').trim();
        text.textContent = message;
        banner.hidden = !message;
      }
    } catch (error) { console.error(error); }
  }

  async function speakDisplayQueue(queueNumber) {
    if (!soundEnabled || !soundContext || !departmentCode) return;
    cancelAnnouncement();
    const id = announcementId, code = departmentCode, repeats = announcementRepeats;
    const controller = new AbortController(); voiceController = controller;
    const timeout = setTimeout(() => controller.abort(), 15000);
    const isCurrent = () => id === announcementId && soundEnabled && departmentCode === code && queueOnline;
    try {
      const response = await fetch(`${apiUrl}/api/queue-voice?queueNumber=${encodeURIComponent(queueNumber)}&department=${encodeURIComponent(code)}`, { cache: 'force-cache', signal: controller.signal });
      if (!response.ok) throw new Error('โหลดเสียงภาษาไทยไม่สำเร็จ');
      const audioBuffer = await soundContext.decodeAudioData(await response.arrayBuffer());
      if (!isCurrent()) return;
      await soundContext.resume();
      if (!isCurrent()) return;
      if (soundContext.state !== 'running') throw new Error('เบราว์เซอร์ยังไม่อนุญาตเสียง');
      let played = 0;
      const play = () => {
        if (!isCurrent()) return;
        const source = soundContext.createBufferSource(); activeVoice = source;
        source.buffer = audioBuffer; source.connect(soundContext.destination);
        source.onended = () => {
          source.disconnect();
          if (activeVoice === source) activeVoice = null;
          if (isCurrent() && ++played < repeats) voiceTimer = setTimeout(play, 350);
        };
        source.start();
      };
      playDisplayChime(); voiceTimer = setTimeout(play, 700);
    } catch (error) {
      if (isCurrent()) { console.error(error); soundEnabled = false; cancelAnnouncement(); updateSoundButton(true); }
    } finally {
      clearTimeout(timeout);
      if (voiceController === controller) voiceController = null;
    }
  }

  function updateSoundButton(failed = false) {
    const button = $('#enableQueueSound');
    button.disabled = !AudioContextClass;
    button.textContent = !AudioContextClass ? 'เบราว์เซอร์นี้ไม่รองรับเสียง' : failed ? '⚠ เสียงไม่พร้อม · กดเพื่อลองใหม่' : soundEnabled ? '🔊 เสียงเปิดอยู่ · กดปิด' : '🔇 เปิดเสียงเรียกคิว';
    button.classList.toggle('sound-on', soundEnabled);
    button.setAttribute('aria-pressed', String(soundEnabled));
  }

  function youtubeId(url) {
    try {
      const parsed = new URL(url), host = parsed.hostname.replace(/^www\./, '');
      const id = host === 'youtu.be' ? parsed.pathname.split('/')[1] : (host === 'youtube.com' || host.endsWith('.youtube.com') || host === 'youtube-nocookie.com') ? parsed.searchParams.get('v') || parsed.pathname.match(/^\/(?:shorts|embed)\/([^/?]+)/)?.[1] : '';
      return /^[\w-]{11}$/.test(id || '') ? id : '';
    } catch { return ''; }
  }

  function ensureYouTubePlayer(selected) {
    if (youtubeReady) return youtubeReady;
    youtubeReady = new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('โหลด YouTube ไม่สำเร็จ')), 10000);
      const create = () => {
        const params = new URLSearchParams({ enablejsapi: '1', origin: location.origin, playsinline: '1', mute: '1', rel: '0' });
        video.src = `https://www.youtube.com/embed/${selected.id}?${params}`;
        youtubePlayer = new window.YT.Player(video, { events: {
          onReady: event => { clearTimeout(timeout); event.target.mute(); resolve(event.target); },
          onStateChange: event => {
            const current = mediaPlaylist[mediaIndex];
            if (event.data === 0 && current?.type === 'youtube' && event.target.getVideoData().video_id === current.id) advanceMedia();
          },
          onError: event => {
            const current = mediaPlaylist[mediaIndex];
            if (current?.type === 'youtube' && event.target.getVideoData().video_id === current.id) advanceMedia(true);
          }
        } });
      };
      if (window.YT?.Player) create();
      else {
        window.onYouTubeIframeAPIReady = create;
        const script = document.createElement('script'); script.src = 'https://www.youtube.com/iframe_api';
        script.onerror = () => { clearTimeout(timeout); reject(new Error('โหลด YouTube ไม่สำเร็จ')); };
        document.head.append(script);
      }
    });
    youtubeReady.catch(() => { youtubeReady = null; });
    return youtubeReady;
  }

  async function loadVideoSetting() {
    const code = departmentCode;
    if (!code) return;
    try {
      const data = await fetchJson('/api/display-videos?department=' + encodeURIComponent(code));
      if (code !== departmentCode) return;
      const next = (data.rows || []).flatMap(row => {
        if (row.source_type === 'local' && row.media_filename) return [{ type: 'local', key: row.media_filename, url: `${apiUrl}/api/display-media/${encodeURIComponent(row.media_filename)}` }];
        const id = youtubeId(row.youtube_url); return id ? [{ type: 'youtube', key: `youtube:${id}`, id }] : [];
      });
      const currentKey = mediaPlaylist[mediaIndex]?.key;
      const changed = next.map(item => item.key).join(',') !== mediaPlaylist.map(item => item.key).join(',');
      mediaPlaylist = next; fallback.hidden = next.length > 0;
      if (changed) { mediaIndex = Math.max(0, next.findIndex(item => item.key === currentKey)); failedMedia.clear(); }
      if (changed && !next.length) showQueue(false);
      else if (changed && educationVisible) showEducation();
      else if (changed && queueOnline && !queueTimer) queueTimer = setTimeout(showEducation, videoDelayMs);
    } catch (error) { console.error(error) }
  }

  async function showEducation() {
    clearTimeout(queueTimer); queueTimer = 0; clearTimeout(mediaTimer);
    if (!mediaPlaylist.length || !queueOnline) { showQueue(false); return; }
    const generation = ++mediaGeneration, selected = mediaPlaylist[mediaIndex];
    educationVisible = true;
    queueView.hidden = true;
    videoView.hidden = false;
    if (selected.type === 'local') {
      youtubePlayer?.pauseVideo?.(); video.hidden = true; localVideo.hidden = false;
      if (localVideo.src !== selected.url) localVideo.src = selected.url;
      if (localVideo.ended) localVideo.currentTime = 0;
      localVideo.play().catch(error => { if (generation === mediaGeneration && error.name !== 'AbortError') advanceMedia(true); });
      return;
    }
    localVideo.pause(); localVideo.hidden = true; video.hidden = false;
    try {
      const player = await ensureYouTubePlayer(selected);
      if (generation !== mediaGeneration || !educationVisible || !queueOnline) return;
      player.mute();
      if (player.getVideoData().video_id === selected.id && player.getPlayerState() !== 0) player.playVideo();
      else player.loadVideoById(selected.id);
    } catch { if (generation === mediaGeneration) advanceMedia(true); }
  }

  function showQueue(scheduleVideo = true) {
    clearTimeout(queueTimer); queueTimer = 0;
    clearTimeout(mediaTimer); mediaGeneration++;
    educationVisible = false;
    localVideo.pause();
    youtubePlayer?.pauseVideo?.();
    videoView.hidden = true;
    queueView.hidden = false;
    if (scheduleVideo && queueOnline && mediaPlaylist.length) queueTimer = setTimeout(showEducation, videoDelayMs);
  }

  function advanceMedia(failed = false) {
    if (!educationVisible || !queueOnline || !mediaPlaylist.length) return;
    const selected = mediaPlaylist[mediaIndex];
    if (failed) failedMedia.add(selected.key);
    if (mediaPlaylist.every(item => failedMedia.has(item.key))) {
      showQueue(false);
      mediaTimer = setTimeout(() => { failedMedia.clear(); showEducation(); }, 60000);
      return;
    }
    do { mediaIndex = (mediaIndex + 1) % mediaPlaylist.length; } while (failedMedia.has(mediaPlaylist[mediaIndex].key));
    clearTimeout(mediaTimer); mediaTimer = setTimeout(showEducation, 100);
  }
  localVideo.addEventListener('ended', () => { if (mediaPlaylist[mediaIndex]?.type === 'local') advanceMedia(); });
  localVideo.addEventListener('error', () => { if (mediaPlaylist[mediaIndex]?.type === 'local') advanceMedia(true); });

  async function refresh() {
    if (!departmentCode || queueRequest) return;
    const code = departmentCode, controller = new AbortController(); queueRequest = controller;
    try {
      const data = await fetchJson('/api/queue-display?department=' + encodeURIComponent(code), controller);
      if (queueRequest !== controller || departmentCode !== code) return;
      const wasOffline = !queueOnline;
      queueOnline = true; lastUpdated = new Date();
      setConnection('online', 'เชื่อมต่อแล้ว · อัปเดตคิวอัตโนมัติ');
      $('#displayDepartmentName').textContent = `หน้าจอคิวแผนก${data.department.name}`;
      if (data.current) {
        $('#currentQueue').textContent = queueLabel(data.current.queue_number);
        $('#currentDepartment').textContent = data.current.department;
        $('#videoQueue').textContent = queueLabel(data.current.queue_number);
        $('#videoDepartment').textContent = data.current.department;
        const callKey = data.current.call_key || `${data.current.queue_number}-${data.current.called_time}-${data.current.call_count}`;
        if (callKey !== lastCallKey) { lastCallKey = callKey; showQueue(); speakDisplayQueue(data.current.queue_number); }
        else if (wasOffline) showQueue();
      } else {
        if (lastCallKey) cancelAnnouncement();
        lastCallKey = '';
        $('#currentQueue').textContent = '---';
        $('#currentDepartment').textContent = `แผนก${data.department.name} · กรุณารอเรียกคิว`;
        $('#videoQueue').textContent = '---';
        $('#videoDepartment').textContent = `แผนก${data.department.name} · กรุณารอเรียกคิว`;
        showEducation();
      }
      $('#upcomingQueues').innerHTML = data.upcoming?.length ? data.upcoming.map((item, index) => `<article><i>${index + 1}</i><strong>${queueLabel(item.queue_number)}</strong><span>${escapeHtml(item.department)}</span><small>${item.appointment_time ? `${escapeHtml(item.appointment_time)} น. · ` : ''}รอประมาณ ${Number(item.estimated_wait_minutes) || 0} นาที</small></article>`).join('') : '<p class="empty">ยังไม่มีคิวรอตรวจ</p>';
      $('#recentQueues').innerHTML = data.recent?.length ? data.recent.map(item => `<article><strong>${queueLabel(item.queue_number)}</strong><span>${escapeHtml(item.department)}</span><small>${escapeHtml(item.called_time)} น.</small></article>`).join('') : '<p class="empty">ยังไม่มีการเรียกคิว</p>';
    } catch (error) {
      if (queueRequest !== controller || departmentCode !== code) return;
      console.error(error); queueOnline = false; cancelAnnouncement(); showQueue(false);
      setConnection('offline', lastUpdated ? 'ขาดการเชื่อมต่อ · ข้อมูลคิวอาจยังไม่เป็นปัจจุบัน' : 'ยังโหลดข้อมูลคิวไม่ได้ · กำลังลองเชื่อมต่อใหม่');
    } finally { if (queueRequest === controller) queueRequest = null; }
  }

  function updateClock() { const now = new Date(); $('#clock').textContent = now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Bangkok' }); $('#date').textContent = now.toLocaleDateString('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' }); }
  function updateDepartmentUrl() {
    const url = new URL(location.href); url.searchParams.set('department', departmentCode);
    history.replaceState(null, '', url);
  }
  async function initializeDisplay() {
    if (initializing) return;
    initializing = true;
    try {
      const data = await fetchJson('/api/departments?scope=display');
      if (!data.rows?.length) {
        $('#displayDepartment').innerHTML = '<option value="">ยังไม่มีแผนกเปิดให้บริการ</option>';
        setConnection('offline', 'ยังไม่มีแผนกเปิดให้บริการ · กรุณาติดต่อเจ้าหน้าที่');
        return;
      }
      const requested = new URLSearchParams(location.search).get('department')?.toUpperCase();
      departmentCode = data.rows.some(row => row.code === requested) ? requested : data.rows[0].code;
      $('#displayDepartment').innerHTML = data.rows.map(row => `<option value="${escapeHtml(row.code)}">${escapeHtml(row.name)}</option>`).join('');
      $('#displayDepartment').value = departmentCode; $('#displayDepartment').disabled = false;
      updateDepartmentUrl(); await refresh(); await loadVideoSetting();
    } catch (error) { console.error(error); setConnection('offline', 'ยังเชื่อมต่อหน้าจอคิวไม่ได้ · กำลังลองเชื่อมต่อใหม่'); }
    finally { initializing = false; }
  }
  $('#displayDepartment').addEventListener('change', event => {
    queueRequest?.abort(); queueRequest = null; cancelAnnouncement();
    departmentCode = event.target.value;
    mediaPlaylist = []; mediaIndex = 0; failedMedia.clear();
    lastCallKey = ''; queueOnline = false; lastUpdated = null; showQueue(false);
    setConnection('loading', 'กำลังโหลดข้อมูลแผนก…');
    $('#currentQueue').textContent = '---';
    $('#currentDepartment').textContent = 'กำลังโหลดข้อมูลแผนก…';
    $('#videoQueue').textContent = '---'; $('#videoDepartment').textContent = 'กำลังโหลดข้อมูลแผนก…';
    $('#displayDepartmentName').textContent = `หน้าจอคิวแผนก${event.target.selectedOptions[0].textContent}`;
    $('#upcomingQueues').innerHTML = '<p class="empty">กำลังโหลด…</p>';
    $('#recentQueues').innerHTML = '<p class="empty">กำลังโหลด…</p>';
    updateDepartmentUrl();
    refresh(); loadVideoSetting();
  });
  $('#enableQueueSound').addEventListener('click', async () => {
    cancelAnnouncement(); soundEnabled = !soundEnabled; updateSoundButton();
    if (!soundEnabled) return;
    const id = announcementId;
    try {
      soundContext ||= new AudioContextClass();
      await soundContext.resume();
      if (!soundEnabled || id !== announcementId) return;
      if (soundContext.state !== 'running') throw new Error('เบราว์เซอร์ยังไม่อนุญาตเสียง');
      playDisplayChime();
    } catch (error) {
      if (id === announcementId) { console.error(error); soundEnabled = false; cancelAnnouncement(); updateSoundButton(true); }
    }
  });
  const poll = () => departmentCode ? refresh() : initializeDisplay();
  $('#retryDisplay').addEventListener('click', poll);
  window.addEventListener('online', poll);
  window.addEventListener('offline', () => {
    queueRequest?.abort(); queueRequest = null; queueOnline = false;
    cancelAnnouncement(); showQueue(false);
    setConnection('offline', 'ขาดการเชื่อมต่อ · กำลังรอเครือข่ายกลับมา');
  });
  updateSoundButton();
  updateClock(); poll(); loadAnnouncementRepeats(); loadVideoSetting();
  const queueEvents = new EventSource(apiUrl + '/api/queue-events');
  queueEvents.addEventListener('queue-update', refresh);
  setInterval(updateClock, 1000); setInterval(poll, 3000);
  setInterval(() => { loadAnnouncementRepeats(); loadVideoSetting(); }, 60000);
})();

/* staff page */
(() => {
  'use strict';
  if (!document.documentElement.classList.contains('staff-page')) return;
  const $ = s => document.querySelector(s); const token = sessionStorage.getItem('mq_admin_session'); const apiUrl = location.origin; let currentUser = null, staff = [], departments = [];
  if (!token) location.href = './';
  const api = async (path, options = {}) => { const response = await fetch(apiUrl + path, { ...options, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...options.headers } }); const data = await response.json().catch(() => ({})); if (response.status === 401) { sessionStorage.removeItem('mq_admin_session'); document.body.hidden = true; location.replace('./'); throw new Error('กรุณาเข้าสู่ระบบใหม่') } if (sessionStorage.getItem('mq_admin_session') !== token) throw new Error('เซสชันเปลี่ยนแปลง กรุณาเข้าสู่ระบบใหม่'); if (!response.ok) throw new Error(data.error || 'เกิดข้อผิดพลาด'); return data };
  const toast = message => { const el = $('#toast'); el.textContent = message; el.classList.add('show'); setTimeout(() => el.classList.remove('show'), 2400) }; const esc = v => String(v ?? '').replace(/[&<>'"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[c])); const roleLabel = { admin: 'Admin', clinic: 'ห้องตรวจ', reception: 'ประชาสัมพันธ์' };
  async function init() { try { const me = await api('/api/admin/me'); currentUser = me.user; $('#currentUser').textContent = `${currentUser.displayName} · ${roleLabel[currentUser.role]}${currentUser.departmentName ? ' · ' + currentUser.departmentName : ''}`; if (currentUser.role === 'admin') { const departmentData = await api('/api/admin/departments'); departments = departmentData.rows.filter(row => row.is_active); $('#staffDepartment').insertAdjacentHTML('beforeend', departments.map(row => `<option value="${row.id}">${esc(row.name)}</option>`).join('')); await loadStaff() } else { $('#adminPanel').innerHTML = '<div class="restricted"><strong>ไม่มีสิทธิ์จัดการบัญชีเจ้าหน้าที่</strong><p>บัญชีของท่านสามารถเปลี่ยนรหัสผ่านของตนเองได้เท่านั้น</p></div>' } } catch (error) { toast(error.message) } }
  async function loadStaff() { const data = await api('/api/admin/staff'); staff = data.rows; $('#staffRows').innerHTML = staff.map(row => `<tr><td><strong>${esc(row.username)}</strong></td><td>${esc(row.display_name)}</td><td>${roleLabel[row.role]}</td><td>${esc(row.department_name || '-')}</td><td><span class="badge ${row.is_active ? 'active' : 'inactive'}">${row.is_active ? 'เปิดใช้งาน' : 'ปิดใช้งาน'}</span></td><td><div class="actions"><button data-edit="${row.id}">แก้ไข</button><button data-reset="${row.id}">ตั้งรหัสผ่าน</button><button class="delete" data-delete="${row.id}">ลบ</button></div></td></tr>`).join('') }
  function updateDepartmentField() { const clinic = $('#staffRole').value === 'clinic'; $('#staffDepartmentLabel').hidden = !clinic; $('#staffDepartment').required = clinic; if (!clinic) $('#staffDepartment').value = '' }
  function openCreate() { staffForm.reset(); $('#staffId').value = ''; $('#dialogTitle').textContent = 'เพิ่มเจ้าหน้าที่'; $('#staffUsername').disabled = false; $('#passwordLabel').hidden = false; $('#staffPassword').required = true; $('#staffActive').checked = true; updateDepartmentField(); staffDialog.showModal() }
  function openEdit(id) { const row = staff.find(item => Number(item.id) === Number(id)); if (!row) return; $('#staffId').value = row.id; $('#staffUsername').value = row.username; $('#staffUsername').disabled = true; $('#staffDisplayName').value = row.display_name; $('#staffRole').value = row.role; updateDepartmentField(); $('#staffDepartment').value = row.department_id || ''; $('#staffActive').checked = Boolean(row.is_active); $('#passwordLabel').hidden = true; $('#staffPassword').required = false; $('#dialogTitle').textContent = 'แก้ไขเจ้าหน้าที่'; staffDialog.showModal() }
  const staffDialog = $('#staffDialog'), staffForm = $('#staffForm'); $('#openCreate').addEventListener('click', openCreate); $('#staffRole').addEventListener('change', updateDepartmentField); staffDialog.querySelector('.close').addEventListener('click', () => staffDialog.close()); staffForm.addEventListener('submit', async event => { event.preventDefault(); const id = $('#staffId').value, departmentId = Number($('#staffDepartment').value) || null; try { if (id) await api('/api/admin/staff/' + id, { method: 'PATCH', body: JSON.stringify({ displayName: $('#staffDisplayName').value, role: $('#staffRole').value, departmentId, isActive: $('#staffActive').checked }) }); else await api('/api/admin/staff', { method: 'POST', body: JSON.stringify({ username: $('#staffUsername').value, displayName: $('#staffDisplayName').value, password: $('#staffPassword').value, role: $('#staffRole').value, departmentId }) }); staffDialog.close(); toast('บันทึกบัญชีเรียบร้อย'); await loadStaff() } catch (error) { toast(error.message) } });
  $('#staffRows').addEventListener('click', async event => { const edit = event.target.closest('[data-edit]'), reset = event.target.closest('[data-reset]'), del = event.target.closest('[data-delete]'); if (edit) return openEdit(edit.dataset.edit); if (reset) { const password = prompt('กำหนดรหัสผ่านใหม่อย่างน้อย 8 ตัวอักษร'); if (!password) return; if (password.length < 8) return toast('รหัสผ่านต้องมีอย่างน้อย 8 ตัวอักษร'); try { await api('/api/admin/staff/' + reset.dataset.reset + '/reset-password', { method: 'POST', body: JSON.stringify({ newPassword: password }) }); toast('ตั้งรหัสผ่านใหม่เรียบร้อย') } catch (error) { toast(error.message) } return } if (del && confirm('ยืนยันการลบบัญชีเจ้าหน้าที่นี้?')) try { await api('/api/admin/staff/' + del.dataset.delete, { method: 'DELETE' }); toast('ลบบัญชีเรียบร้อย'); await loadStaff() } catch (error) { toast(error.message) } });
  $('#passwordForm').addEventListener('submit', async event => { event.preventDefault(); if ($('#newPassword').value !== $('#confirmPassword').value) return toast('รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน'); try { await api('/api/admin/me/password', { method: 'PATCH', body: JSON.stringify({ currentPassword: $('#currentPassword').value, newPassword: $('#newPassword').value }) }); event.target.reset(); toast('เปลี่ยนรหัสผ่านเรียบร้อย') } catch (error) { toast(error.message) } });
  $('#logout').addEventListener('click', async () => { try { await api('/api/admin/logout', { method: 'POST' }) } catch { } sessionStorage.removeItem('mq_admin_session'); location.href = './' }); init();
})();
