/* Patient booking and arrival journeys. Personal data stays in this page only. */
(() => {
  'use strict';
  const $ = selector => document.querySelector(selector);
  const $$ = selector => [...document.querySelectorAll(selector)];
  const apiBase = location.origin;
  const asciiDigits = value => value.replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50));
  const phoneNumber = value => asciiDigits(value).replace(/[\s-]/g, '');
  const nationalIdError = value => {
    return /^\d{13}$/.test(value) ? '' : 'กรุณากรอกเลขบัตรประชาชนเป็นตัวเลขให้ครบ 13 หลัก';
  };
  const isoDate = date => [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
  const thaiDate = value => new Intl.DateTimeFormat('th-TH', { dateStyle: 'full' }).format(new Date(value + 'T00:00:00'));
  const focusOn = element => { element.focus({ preventScroll: true }); element.scrollIntoView({ block: 'center', behavior: 'instant' }); };
  const fetchJson = async (path, body) => {
    const response = await fetch(apiBase + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) });
    const data = await response.json();
    return { response, data };
  };
  const connectionError = error => ['TypeError', 'TimeoutError', 'AbortError', 'SyntaxError'].includes(error.name)
    ? 'ยังไม่ได้รับผลจากระบบ กรุณาลองอีกครั้ง หากยังไม่สำเร็จ โทร 044-851-200 ให้เจ้าหน้าที่ช่วยตรวจสอบ'
    : error.message;

  if (document.documentElement.classList.contains('booking-page')) initBooking();

  function initBooking() {
    const form = $('#bookingForm'), steps = $$('.booking-step');
    let step = 0, submitting = false, datesRequest = 0, availabilityRequest = 0, acceptingBookings = true, systemBookingEnabled = true, closedBookingMessage = 'ขณะนี้ปิดรับคิว';
    const fields = {
      department: ['#departmentGroup', '#departmentError', '[name="department"]'],
      date: ['#date', '#dateError', '#date'],
      time: ['#timeGroup', '#timeError', '#timeGroup'],
      patientName: ['#patientName', '#nameError', '#patientName'],
      patientIdentifier: ['#patientIdentifier', '#identifierError', '#patientIdentifier'],
      symptoms: ['#symptoms', '#symptomsError', '#symptoms']
    };
    const bookingData = () => {
      const data = Object.fromEntries(new FormData(form));
      data.patientName = String(data.patientName || '').trim().replace(/\s+/g, ' ');
      data.symptoms = String(data.symptoms || '').trim();
      data.patientIdentifierType = 'national_id';
      data.patientIdentifier = asciiDigits(data.patientIdentifier || '').replace(/[\s-]/g, '');
      return data;
    };
    function setFieldError(name, message) {
      const [control, error] = fields[name];
      $(error).textContent = message;
      if (message) $(control).setAttribute('aria-invalid', 'true');
      else $(control).removeAttribute('aria-invalid');
    }
    function clearBanner() { $('#bookingError').hidden = true; $('#bookingError').textContent = ''; }
    async function loadDepartments() {
      const descriptions = { 'อายุรกรรม': 'โรคทั่วไปในผู้ใหญ่', 'กุมารเวชกรรม': 'ตรวจรักษาเด็ก', 'ศัลยกรรมกระดูก': 'กระดูกและข้อ', 'สูติ-นรีเวช': 'สุขภาพสตรีและครรภ์', 'หู คอ จมูก': 'ตรวจหู คอ และจมูก', 'ทันตกรรม': 'ฟันและช่องปาก' };
      try {
        const response = await fetch(apiBase + '/api/departments', { signal: AbortSignal.timeout(10000) }), data = await response.json();
        if (!response.ok) throw new Error(data.error || 'โหลดข้อมูลแผนกไม่สำเร็จ');
        const selected = $('[name="department"]:checked')?.value || '';
        const grid = $('#departmentGroup .departments'); grid.replaceChildren(); acceptingBookings = systemBookingEnabled && data.rows.length > 0;
        for (const row of data.rows) { const label = document.createElement('label'), input = document.createElement('input'), span = document.createElement('span'), strong = document.createElement('strong'), small = document.createElement('small'); label.className = 'choice'; input.type = 'radio'; input.name = 'department'; input.value = row.name; input.required = true; input.checked = row.name === selected; strong.textContent = row.name; small.textContent = descriptions[row.name] || 'บริการตรวจรักษา'; span.append(strong, small); label.append(input, span); grid.append(label); }
        if (selected && !$('[name="department"]:checked')) {
          availabilityRequest++; datesRequest++;
          $('#date').value = ''; $('#dateOptions').replaceChildren(); $('#timeOptions').replaceChildren();
          $('#availabilityStatus').hidden = false; $('#availabilityStatus').textContent = 'แผนกที่เลือกไม่เปิดรับจองแล้ว กรุณาเลือกแผนกใหม่';
        }
        $('#nextStep').disabled = !acceptingBookings;
        if (!acceptingBookings) { $('#availabilityStatus').hidden = false; $('#availabilityStatus').textContent = 'ปิดรับคิว'; $('#nextStep').disabled = true; }
      } catch { acceptingBookings = false; $('#departmentGroup .departments').replaceChildren(); $('#availabilityStatus').hidden = false; $('#availabilityStatus').textContent = 'ปิดรับคิว'; $('#nextStep').disabled = true; }
    }
    async function renderDates() {
      const request = ++datesRequest;
      const container = $('#dateOptions'), dates = [];
      let settings = { daysAhead: 10, weekdays: [1, 2, 3, 4, 5] };
      const selectedDepartment = $('[name="department"]:checked')?.value || '';
      try { const response = await fetch(apiBase + '/api/booking-settings' + (selectedDepartment ? `?department=${encodeURIComponent(selectedDepartment)}` : ''), { signal: AbortSignal.timeout(10000) }); if (response.ok) settings = await response.json(); } catch { }
      try { const response = await fetch(apiBase + '/api/public-settings', { signal: AbortSignal.timeout(10000) }); if (response.ok) { const publicSettings = await response.json(); closedBookingMessage = publicSettings.bookingClosedMessage || closedBookingMessage; document.querySelectorAll('.brand strong,.site-footer>strong').forEach(element => { element.textContent = publicSettings.hospitalName; }); document.querySelectorAll('.help-link,.support-note a').forEach(link => { link.href = 'tel:' + publicSettings.hospitalPhone.replace(/[^+\d]/g, ''); }); } } catch { }
      if (request !== datesRequest) return;
      systemBookingEnabled = settings.bookingEnabled !== false; acceptingBookings = systemBookingEnabled && $$('[name="department"]').length > 0;
      $('#nextStep').disabled = !acceptingBookings;
      if (!systemBookingEnabled) { container.replaceChildren(); $('#availabilityStatus').hidden = false; $('#availabilityStatus').textContent = closedBookingMessage; $('#nextStep').disabled = true; return; }
      const cursor = new Date();
      let checked = 0;
      while (checked < settings.daysAhead) {
        if (settings.weekdays.includes(cursor.getDay())) dates.push(new Date(cursor));
        cursor.setDate(cursor.getDate() + 1);
        checked++;
      }
      container.replaceChildren(...dates.map((date, index) => {
        const button = document.createElement('button');
        const weekday = document.createElement('small'), day = document.createElement('strong');
        button.type = 'button'; button.className = 'date-option'; button.dataset.date = isoDate(date);
        button.setAttribute('role', 'radio'); button.setAttribute('aria-checked', String(index === 0));
        weekday.textContent = new Intl.DateTimeFormat('th-TH', { weekday: 'short' }).format(date);
        day.textContent = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short' }).format(date);
        button.append(weekday, day); return button;
      }));
      selectDate(dates[0] ? isoDate(dates[0]) : '');
    }
    function selectDate(value) {
      $('#date').value = value;
      $$('.date-option').forEach(button => button.setAttribute('aria-checked', String(button.dataset.date === value)));
      $('#selectedDateText').textContent = value ? thaiDate(value) : '';
      const checked = $('[name="time"]:checked'); if (checked) checked.checked = false;
      setFieldError('date', ''); setFieldError('time', '');
      loadAvailability();
    }
    async function loadAvailability() {
      const department = $('[name="department"]:checked')?.value, date = $('#date').value;
      const request = ++availabilityRequest, status = $('#availabilityStatus'), container = $('#timeOptions');
      container.replaceChildren();
      if (!acceptingBookings) { status.hidden = false; status.textContent = 'ปิดรับคิว'; return; }
      if (!department || !date) { status.hidden = false; status.textContent = 'กรุณาเลือกแผนกเพื่อดูช่วงเวลาว่าง'; return; }
      status.hidden = false; status.textContent = 'กำลังตรวจสอบช่วงเวลาว่าง…';
      try {
        const response = await fetch(`${apiBase}/api/availability?department=${encodeURIComponent(department)}&date=${encodeURIComponent(date)}`, { signal: AbortSignal.timeout(10000) });
        const data = await response.json();
        if (request !== availabilityRequest) return;
        if (!response.ok) { const error = new Error(response.status === 404 ? 'ปิดรับคิว' : (data.error || 'ตรวจสอบช่วงเวลาว่างไม่สำเร็จ')); error.closed = response.status === 404; throw error; }
        for (const slot of data.slots) {
          const label = document.createElement('label'), input = document.createElement('input');
          const text = document.createElement('strong'), remaining = document.createElement('small');
          label.className = 'time-slot'; input.type = 'radio'; input.name = 'time'; input.value = slot.value;
          input.required = true; input.disabled = slot.available < 1;
          text.textContent = slot.label; remaining.textContent = slot.available > 0 ? `ว่าง ${slot.available}/${data.capacity}` : 'เต็มแล้ว';
          label.append(input, text, remaining); container.append(label);
        }
        status.hidden = data.slots.length > 0;
        status.textContent = data.slots.length ? '' : 'ไม่พบช่วงเวลาสำหรับวันที่เลือก';
      } catch (error) {
        if (request !== availabilityRequest) return;
        status.hidden = false; status.textContent = error.closed ? 'ปิดรับคิว' : connectionError(error);
      }
    }
    function validate(index) {
      const data = bookingData(), errors = {};
      if (index === 0) {
        if (!data.department) errors.department = acceptingBookings ? 'กรุณาเลือกแผนกที่ต้องการพบแพทย์' : 'ขณะนี้ปิดรับคิว';
        if (!data.date) errors.date = 'กรุณาเลือกวันนัด เช่น วันนี้ หรือพรุ่งนี้';
        else if (data.date < isoDate(new Date())) errors.date = 'วันที่นี้ผ่านไปแล้ว กรุณาเลือกวันนี้หรือวันถัดไป';
        if (!data.time) errors.time = 'กรุณาเลือกเวลาที่สะดวก';
      } else {
        if (!data.patientName) errors.patientName = 'กรุณากรอกชื่อและนามสกุลของผู้ป่วย';
        const problem = nationalIdError(data.patientIdentifier);
        if (problem) errors.patientIdentifier = problem;
        if (!data.symptoms) errors.symptoms = 'กรุณาบอกเรื่องที่มาพบแพทย์ เช่น ปวดเข่า หรือมาตามนัด';
      }
      const relevant = index === 0 ? ['department', 'date', 'time'] : ['patientName', 'patientIdentifier', 'symptoms'];
      relevant.forEach(name => setFieldError(name, errors[name] || ''));
      const first = Object.keys(errors)[0];
      if (first) {
        if (step !== index) showStep(index, false);
        $('#bookingError').textContent = 'ยังมีข้อมูลที่ต้องตรวจสอบ กรุณาดูข้อความใต้ช่องที่ทำเครื่องหมายไว้';
        $('#bookingError').hidden = false;
        focusOn($(fields[first][2]));
        return false;
      }
      return true;
    }
    function renderReview() {
      const data = bookingData();
      const values = { reviewDepartment: data.department, reviewDate: thaiDate(data.date), reviewTime: data.time + ' น.', reviewName: data.patientName, reviewIdentifier: '••••' + data.patientIdentifier.slice(-4), reviewSymptoms: data.symptoms };
      for (const [id, value] of Object.entries(values)) $('#' + id).textContent = value;
    }
    function showStep(index, moveFocus = true) {
      step = index; clearBanner();
      steps.forEach((panel, position) => { panel.hidden = position !== index; });
      $$('.step-progress li').forEach((item, position) => {
        if (position === index) item.setAttribute('aria-current', 'step'); else item.removeAttribute('aria-current');
        item.classList.toggle('complete', position < index);
      });
      $('#previousStep').hidden = index === 0;
      $('#nextStep').hidden = index === 2;
      $('#confirmBooking').hidden = index !== 2;
      $('#nextStep').textContent = index === 0 ? 'ถัดไป: ข้อมูลผู้ป่วย →' : 'ถัดไป: ตรวจสอบข้อมูล →';
      if (index === 1) {
        const data = bookingData();
        $('#selectedAppointment').textContent = data.department + ' · ' + thaiDate(data.date) + ' · ' + data.time + ' น.';
      }
      if (index === 2) renderReview();
      if (moveFocus) focusOn(steps[index].querySelector('h2'));
    }
    function advance() { if (!submitting && validate(step)) showStep(Math.min(step + 1, 2)); }
    $('#nextStep').addEventListener('click', advance);
    $('#previousStep').addEventListener('click', () => { if (!submitting) showStep(step - 1); });
    $$('[data-edit-step]').forEach(button => button.addEventListener('click', () => { if (!submitting) showStep(Number(button.dataset.editStep)); }));
    $('#dateOptions').addEventListener('click', event => { const button = event.target.closest('[data-date]'); if (button) selectDate(button.dataset.date); });
    $('#departmentGroup').addEventListener('change', async () => { setFieldError('department', ''); setFieldError('date', ''); setFieldError('time', ''); $('#date').value = ''; $('#timeOptions').replaceChildren(); await renderDates(); });
    form.addEventListener('input', event => { if (fields[event.target.name]) setFieldError(event.target.name, ''); clearBanner(); });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      if (submitting) return;
      if (step < 2) { advance(); return; }
      if (!validate(0) || !validate(1)) return;
      const data = bookingData();
      submitting = true; form.setAttribute('aria-busy', 'true'); clearBanner();
      form.querySelectorAll('button').forEach(button => { button.disabled = true; });
      $('#confirmBooking').textContent = 'กำลังจองคิว กรุณารอสักครู่…';
      try {
        const { response, data: result } = await fetchJson('/api/appointments', data);
        if (!response.ok) {
          if (result.field && fields[result.field]) {
            showStep(['date', 'time', 'department'].includes(result.field) ? 0 : 1, false);
            setFieldError(result.field, result.error);
            focusOn(result.field === 'date' ? $('#dateOptions') : $(fields[result.field][2]));
            return;
          }
          throw new Error(result.error || 'จองคิวไม่สำเร็จ กรุณาลองอีกครั้ง');
        }
        $('#queueNumber').textContent = result.queueNumber;
        $('#confirmDept').textContent = data.department;
        $('#confirmDate').textContent = thaiDate(data.date);
        $('#confirmTime').textContent = 'เวลา ' + data.time + ' น.';
        $('#bookingFlow').hidden = true; $('#confirmation').hidden = false;
        // Clear the full identifier as soon as the booking is accepted.
        $('#patientIdentifier').value = '';
        focusOn($('#confirmationHeading'));
        startAutoReset();
      } catch (error) {
        $('#bookingError').textContent = connectionError(error); $('#bookingError').hidden = false; focusOn($('#bookingError'));
      } finally {
        submitting = false; form.removeAttribute('aria-busy');
        form.querySelectorAll('button').forEach(button => { button.disabled = false; });
        $('#confirmBooking').textContent = 'ยืนยันการจองคิว';
      }
    });
    const countdown = $('#nextPatientCountdown');
    let autoResetTimer = null, countdownInterval = null, countdownSeconds = 0;
    function stopAutoReset() {
      if (countdownInterval) { clearInterval(countdownInterval); countdownInterval = null; }
      if (autoResetTimer) { clearTimeout(autoResetTimer); autoResetTimer = null; }
      countdown.hidden = true; countdown.textContent = '';
    }
    function resetBookingForm() {
      stopAutoReset();
      form.reset(); renderDates();
      Object.keys(fields).forEach(name => setFieldError(name, ''));
      $$('.review-list dd').forEach(value => { value.textContent = ''; });
      $('#confirmation').hidden = true; $('#bookingFlow').hidden = false;
      showStep(0);
    }
    function startAutoReset(seconds = 60) {
      stopAutoReset();
      countdownSeconds = seconds;
      const render = () => {
        countdown.hidden = false;
        countdown.textContent = 'หน้าจองจะกลับไปเริ่มใหม่สำหรับผู้ป่วยคนถัดไปในอีก ' + countdownSeconds + ' วินาที';
      };
      render();
      countdownInterval = setInterval(() => {
        countdownSeconds -= 1;
        if (countdownSeconds <= 0) { resetBookingForm(); return; }
        render();
      }, 1000);
      autoResetTimer = setTimeout(resetBookingForm, seconds * 1000);
    }
    $('#printTicket').addEventListener('click', () => { window.print(); startAutoReset(60); });
    $('.done-button').addEventListener('click', resetBookingForm);
    loadDepartments(); renderDates(); showStep(0, false);
  }

})();
