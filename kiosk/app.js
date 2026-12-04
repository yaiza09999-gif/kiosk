/* ===== ตั้งค่า ===== */
const DEFAULT = { province: 'ชัยภูมิ', amphoe: 'จัตุรัส' };
const GRACE_MINUTES = 60;   // ต้องมายืนยันตัวตนภายในกี่นาทีหลังจองคิว

// ตั้งค่าแนวจอในหน้าเว็บได้ และจำค่าไว้ในเครื่องนี้โดยไม่ต้องมี backend
const LAYOUT_STORAGE_KEY = 'hospitalRegistration.layout';
const validLayouts = new Set(['auto', 'portrait', 'landscape']);
function applyLayout(layout) {
  if (layout === 'auto') delete document.documentElement.dataset.layout;
  else document.documentElement.dataset.layout = layout;
}
function readSavedLayout() {
  try {
    const saved = localStorage.getItem(LAYOUT_STORAGE_KEY);
    return validLayouts.has(saved) ? saved : 'auto';
  } catch {
    return 'auto';
  }
}
const layoutParam = new URLSearchParams(location.search).get('layout');
let currentLayout = validLayouts.has(layoutParam) ? layoutParam : readSavedLayout();
applyLayout(currentLayout);

// แหล่งข้อมูลที่อยู่ทั้งประเทศ (ลองตามลำดับ)
// แนะนำ: ดาวน์โหลด raw_database.json มาไว้ที่ data/thai-address.json เพื่อใช้งานแบบออฟไลน์ในโรงพยาบาล
const SOURCES = [
  'data/thai-address.json'
];

// ข้อมูลสำรอง (ใช้เมื่อโหลดทั้งประเทศไม่ได้): 9 ตำบลของ อ.จัตุรัส — ควรตรวจรหัสไปรษณีย์ซ้ำอีกครั้ง
let DB = [
  ['บ้านกอก',36130],['หนองบัวบาน',36130],['บ้านขาม',36130],['กุดน้ำใส',36130],['หนองโดน',36130],
  ['ละหาน',36130],['หนองบัวใหญ่',36130],['หนองบัวโคก',36220],['ส้มป่อย',36130]
].map(([d, z]) => ({ d, a: 'จัตุรัส', p: 'ชัยภูมิ', z: String(z) }));

/* ===== เรียกผ่าน API adapter; demo data เปิดได้เฉพาะ ?backend=mock ===== */
async function submitNewPatient(data) {
  return HospitalApi.registerPatient(data);
}
async function lookupPatient(key) {   // key = เบอร์โทร หรือเลขบัตรประชาชน 13 หลัก
  return HospitalApi.lookupPatient(key);
}

/* ===== เครื่องอ่านบัตรประชาชนผ่านตัวกลางบนเครื่องเดียวกัน ===== */
const CARD_READER_MODE = 'local'; // local = ตัวกลางจริง, mock = ข้อมูลทดลอง, off = ซ่อนส่วนอ่านบัตร
const CARD_BASE = 'http://127.0.0.1:8787';
const cardMode = new URLSearchParams(location.search).get('card') ?? CARD_READER_MODE;
const cardFeature = cardMode === 'local' || cardMode === 'mock';

async function readIdCard() {
  if (cardMode === 'mock') {
    return { citizenId: '0000000000001', first: 'สมชาย', last: 'ใจดี', house: '99', village: 'หมู่ที่ 1',
      tambon: 'ละหาน', amphoe: 'จัตุรัส', province: 'ชัยภูมิ' };
  }
  const res = await fetch(`${CARD_BASE}/read`, { signal: AbortSignal.timeout(15000), cache: 'no-store' });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'read_failed');
  return body;
}

// ตัวอย่างการจองอยู่ใน api-client.js และทำงานเฉพาะเมื่อระบุ ?backend=mock

/* ===== ตรวจเวลานัด: มาเกิน 1 ชั่วโมงจากเวลาที่จองคิว → ขึ้นหน้าต่างแจ้งเตือน ===== */
async function isExpired(phone) {
  if (HospitalApi.mode !== 'mock') return false;
  const b = await getBooking(phone);
  if (!b) return false;                                   // ไม่พบการจอง: ปล่อยผ่าน (ปรับตามนโยบายได้)
  const mins = (Date.now() - new Date(b.bookedAt)) / 60000;
  if (Number.isNaN(mins)) throw new Error('bookedAt ไม่ใช่เวลาที่ถูกต้อง');
  if (mins <= GRACE_MINUTES) { showRemaining(b.bookedAt); return false; }
  const t = new Date(b.bookedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
  $('#latemsg').textContent = `คิว ${b.queueNo} ที่ท่านจองไว้เมื่อเวลา ${t} น. เลยกำหนดยืนยันตัวตน ${GRACE_MINUTES} นาทีแล้ว`;
  $('#late').hidden = false;
  return true;
}

/* mock duplicate-check implementation moved to api-client.js */
async function getBooking(key) {
  return HospitalApi.getBooking(key);
}
async function findExisting(d) {
  return HospitalApi.findExisting(d);
}

const $ = s => document.querySelector(s);

/* ===== คัดกรองจากอาการทั่วไปทีละข้อ (ต้นแบบ ไม่ใช่การวินิจฉัยโรค) ===== */
const triageTree = {
  start: {
    title: 'ขณะนี้มีอาการต่อไปนี้หรือไม่?', progress: 'คำถาม 1: ความเร่งด่วน',
    choices: [
      ['หมดสติ หายใจลำบากมาก เจ็บหน้าอกรุนแรง ชัก หรือแขนขาอ่อนแรง/พูดไม่ชัดฉับพลัน', 'emergency'],
      ['ไม่มีอาการข้างต้น', 'symptom'],
      ['ไม่แน่ใจ ต้องการให้เจ้าหน้าที่ช่วยประเมิน', 'staffUrgent']
    ]
  },
  symptom: {
    title: 'อาการหลักที่กังวลในวันนี้คืออะไร?', progress: 'คำถาม 2: อาการหลัก',
    choices: [
      ['มีไข้ หรือรู้สึกไม่สบายทั่วไป', 'generalSymptoms'],
      ['ไอ เจ็บคอ น้ำมูก หรืออาการเกี่ยวกับการหายใจที่ไม่รุนแรง', 'breathingSymptoms'],
      ['ปวดหรือเจ็บบริเวณใดบริเวณหนึ่ง', 'painLocation'],
      ['บาดเจ็บหรือมีแผล', 'injury'],
      ['ปวดกล้ามเนื้อ/ข้อ หรือเคลื่อนไหวลำบาก', 'movement'],
      ['ไม่มีอาการใหม่ มาตามนัดหรือรับยา', 'existingCare'],
      ['อาการอื่น หรือไม่แน่ใจ', 'staff']
    ]
  },
  generalSymptoms: {
    title: 'อาการนี้มีใบนัดหรือได้รับแจ้งให้ไปจุดบริการเฉพาะแล้วหรือไม่?', progress: 'คำถาม 3: อาการทั่วไป',
    choices: [
      ['มี โปรดดูชื่อจุดบริการในใบนัด', 'appointment'],
      ['ไม่มี', 'outpatient'],
      ['ไม่แน่ใจ', 'staff']
    ]
  },
  breathingSymptoms: {
    title: 'ขณะนี้หอบเหนื่อยมากหรือหายใจลำบากขึ้นอย่างรวดเร็วหรือไม่?', progress: 'คำถาม 3: อาการทางเดินหายใจ',
    choices: [
      ['ใช่', 'emergency'],
      ['ไม่ใช่', 'outpatient']
    ]
  },
  painLocation: {
    title: 'อาการปวดรุนแรงมาก หรือเกิดขึ้นฉับพลันจนทำกิจวัตรไม่ได้หรือไม่?', progress: 'คำถาม 3: ลักษณะอาการปวด',
    choices: [
      ['ใช่ หรือไม่แน่ใจ', 'staffUrgent'],
      ['ไม่ใช่', 'outpatient']
    ]
  },
  injury: {
    title: 'มีเลือดออกมาก แผลลึก หรือบาดเจ็บรุนแรงหรือไม่?', progress: 'คำถาม 3: การบาดเจ็บ',
    choices: [
      ['ใช่ หรือไม่แน่ใจ', 'emergency'],
      ['ไม่ใช่ เป็นแผล/บาดเจ็บเล็กน้อย', 'outpatient']
    ]
  },
  movement: {
    title: 'อาการกล้ามเนื้อหรือข้อได้รับการประเมิน และมีใบนัด/ใบส่งตัวแล้วหรือไม่?', progress: 'คำถาม 3: อาการกล้ามเนื้อและข้อ',
    choices: [
      ['มีใบนัดหรือใบส่งตัวกายภาพบำบัด', 'physioReady'],
      ['มีใบนัดหรือคำแนะนำแพทย์แผนไทย', 'traditionalReady'],
      ['ยังไม่มี หรือไม่แน่ใจ', 'outpatient']
    ]
  },
  existingCare: {
    title: 'ท่านมีเอกสารนัดหรือใบสั่งยาจากโรงพยาบาลหรือไม่?', progress: 'คำถาม 3: เอกสารนัดหมาย',
    choices: [
      ['มีใบนัดระบุจุดบริการ', 'appointment'],
      ['มีใบสั่งยาหรือใบนัดรับยา', 'pharmacyReady'],
      ['ไม่มี หรือไม่แน่ใจ', 'staff']
    ]
  }
};
const triageRoutes = {
  emergency: { department: 'อุบัติเหตุ-ฉุกเฉิน', code: 'ER', bookable: false, note: 'ขอความช่วยเหลือจากเจ้าหน้าที่ทันที ไม่ต้องทำแบบคัดกรองต่อ' },
  outpatient: { department: 'ผู้ป่วยนอก (OPD) / เวชปฏิบัติทั่วไป', code: 'OPD', bookable: true, note: 'เจ้าหน้าที่จะช่วยประเมินอาการและแนะนำขั้นตอนต่อไป' },
  appointment: { department: 'จุดบริการตามใบนัด', code: '', bookable: false, note: 'โปรดไปยังจุดบริการที่ระบุในใบนัด หากไม่แน่ใจให้เจ้าหน้าที่ช่วยตรวจสอบ' },
  pharmacyReady: { department: 'ห้องยา', code: 'RX', bookable: true, note: 'รับบริการเฉพาะผู้มีใบสั่งยาหรือใบนัด ไม่มีบริการซื้อยาสำหรับผู้ป่วย' },
  physioReady: { department: 'กายภาพบำบัด', code: 'PT', bookable: true, note: 'ใช้เมื่อมีใบนัดหรือใบส่งตัวตามเงื่อนไขของโรงพยาบาล' },
  traditionalReady: { department: 'แพทย์แผนไทยและแพทย์ทางเลือก', code: 'TH', bookable: true, note: 'ใช้เมื่อมีใบนัดหรือได้รับคำแนะนำจากบุคลากรแล้ว' },
  staff: { department: 'เจ้าหน้าที่คัดกรอง', code: '', bookable: false, note: 'คำตอบยังไม่เพียงพอให้ระบบแนะนำจุดบริการได้อย่างเหมาะสม' },
  staffUrgent: { department: 'เจ้าหน้าที่คัดกรอง', code: '', bookable: false, note: 'หากอาการรุนแรงขึ้น ให้ขอความช่วยเหลือทันที' }
};
let triageReturnScreen = 'home';
let triageCurrent = 'start';
let triageHistory = [];
let triageRoute = null;
let triageSelected = '';
let activePatientId = null;
let bookingSchedule = null;
let slotRequest = 0;
let appointmentConfirmAction = null;

async function proceedPatient(returnScreen, alive = () => true, newlyRegistered = false) {
  if (HospitalApi.mode === 'mock') { beginTriage(returnScreen); return; }
  const rows = await HospitalApi.getAppointments(activePatientId);
  if (!alive()) return;
  if (rows.length) {
    const readOnly = row => row.alreadyCheckedIn || ['in_exam', 'completed'].includes(row.status);
    const list = $('#appointmentList'); list.replaceChildren();
    for (const row of rows) {
      const card = document.createElement('article');
      card.className = 'appointment-card';
      card.dataset.state = ['in_exam', 'completed'].includes(row.status) ? row.status : row.alreadyCheckedIn ? 'checked_in' : row.canCheckIn ? 'ready' : 'waiting';
      const info = document.createElement('div'); info.className = 'appointment-info';
      const title = document.createElement('h3'); title.className = 'appointment-department'; title.textContent = row.department;
      const details = document.createElement('dl'); details.className = 'appointment-meta';
      for (const [label, value] of [['เวลานัด', row.time + ' น.'], ['หมายเลขคิว', row.queueNumber]]) {
        const group = document.createElement('div'), term = document.createElement('dt'), description = document.createElement('dd');
        term.textContent = label; description.textContent = value; group.append(term, description); details.append(group);
      }
      const status = document.createElement('span'); status.className = 'appointment-status';
      status.textContent = row.status === 'in_exam' ? 'เรียกคิวแล้ว / กำลังตรวจ' : row.status === 'completed' ? 'รับบริการเสร็จแล้ว' : row.alreadyCheckedIn ? 'แจ้งมาถึงแล้ว' : row.canCheckIn ? 'พร้อมแจ้งมาถึง' : 'ยังไม่ถึงเวลาเช็กอิน';
      info.append(title, details, status); card.append(info);
      if (readOnly(row)) {
        const note = document.createElement('p'); note.className = 'appointment-note';
        note.textContent = row.status === 'in_exam' ? `กรุณาติดต่อเจ้าหน้าที่แผนก${row.department}ตามคิวที่เรียก ไม่ต้องแจ้งมาถึงซ้ำ` : row.status === 'completed' ? 'รายการนี้รับบริการเสร็จแล้ว หากต้องการรับบริการเพิ่มเติม กรุณาติดต่อเจ้าหน้าที่จุดคัดกรอง' : 'กรุณารอเจ้าหน้าที่เรียกคิว ไม่ต้องแจ้งมาถึงซ้ำ';
        card.append(note); list.append(card); continue;
      }
      const button = document.createElement('button');
      button.className = 'btn'; button.type = 'button';
      button.textContent = row.canCheckIn ? 'ยืนยันแจ้งมาถึง' : 'ยังไม่ถึงเวลาเช็กอิน';
      button.setAttribute('aria-label', `${button.textContent} ${row.department} เวลา ${row.time} คิว ${row.queueNumber}`);
      button.disabled = !row.canCheckIn;
      button.addEventListener('click', async () => {
        const current = session, patientId = activePatientId; button.disabled = true;
        button.textContent = 'กำลังยืนยัน…';
        try {
          const result = await HospitalApi.checkIn(patientId, row.appointmentId);
          if (current !== session) return;
          $('#dtitle').textContent = result.alreadyCheckedIn ? 'แจ้งมาถึงไว้แล้ว' : 'แจ้งมาถึงเรียบร้อยแล้ว';
          $('#dbody').textContent = `${row.department} · คิว ${result.queueNumber} · กรุณารอเจ้าหน้าที่เรียก`;
          show('done');
        } catch (error) { if (current === session) { button.disabled = false; button.textContent = 'ยืนยันแจ้งมาถึง'; showMsg('เช็กอินไม่สำเร็จ', error.message || 'กรุณาติดต่อเจ้าหน้าที่'); } }
      });
      card.append(button); list.append(card);
    }
    const displayedSession = session;
    const confirm = $('#confirmAppointments');
    confirm.disabled = !rows.some(row => row.canCheckIn || readOnly(row));
    confirm.textContent = rows.every(readOnly) ? 'รับทราบ' : 'ยืนยัน';
    appointmentConfirmAction = () => {
      if (displayedSession !== session) return;
      if (rows.every(readOnly)) { resetAll(); return; }
      if (rows.length === 1) { list.querySelector('button:not(:disabled)')?.click(); return; }
      showMsg('กรุณาเลือกนัดหมาย', 'มีหลายนัดหมาย กรุณากดยืนยันแจ้งมาถึงในรายการที่ต้องการ');
    };
    show('appointments'); return;
  }
  $('#visitReasonForm').reset();
  $('#visitReasonNotice').textContent = newlyRegistered ? 'บันทึกประวัติลงทะเบียนเรียบร้อยแล้ว' : 'ตรวจสอบประวัติเรียบร้อยแล้ว';
  show('visitReason');
}
$('#visitSymptomChoices').addEventListener('click', event => {
  const button = event.target.closest('[data-visit-symptom]');
  if (!button) return;
  button.setAttribute('aria-pressed', String(button.getAttribute('aria-pressed') !== 'true'));
  $('#visitReasonText').setCustomValidity('');
});
$('#visitReasonForm').addEventListener('reset', () => {
  document.querySelectorAll('[data-visit-symptom]').forEach(button => button.setAttribute('aria-pressed', 'false'));
  $('#visitReasonText').setCustomValidity('');
});
$('#visitReasonForm').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('#visitReasonText'), details = input.value.trim();
  const selections = [...document.querySelectorAll('[data-visit-symptom][aria-pressed="true"]')].map(button => button.dataset.visitSymptom);
  const symptoms = selections.filter(value => value !== 'other');
  const reason = [symptoms.join(', '), details ? (symptoms.length ? 'รายละเอียด: ' : '') + details : ''].filter(Boolean).join(' · ');
  input.setCustomValidity(selections.includes('other') && !details ? 'กรุณาระบุรายละเอียดสำหรับ “อื่น ๆ”' : !reason ? 'กรุณาเลือกอาการหรือระบุเหตุผลที่มารับบริการ' : reason.length > 500 ? 'อาการและรายละเอียดรวมกันต้องไม่เกิน 500 ตัวอักษร กรุณาย่อรายละเอียด' : '');
  if (!event.target.reportValidity()) return;
  guarded(event.target, async alive => {
    try {
      await HospitalApi.saveVisitReason(activePatientId, reason);
      if (!alive()) return;
      $('#dtitle').textContent = 'กรุณาไปจุดคัดกรองผู้ป่วยนอก';
      $('#dbody').textContent = 'บันทึกข้อมูลและอาการเรียบร้อยแล้ว ให้เจ้าหน้าที่ที่จุดคัดกรองประเมินและจัดแผนกรับบริการต่อ หากไม่ทราบทาง กรุณาสอบถามประชาสัมพันธ์ ขณะนี้ยังไม่ออกเลขคิว ข้อมูลนี้เป็นทะเบียน MediQueue ไม่ใช่ HN โรงพยาบาล';
      show('done');
    } catch (error) { if (alive()) showMsg('ยังไม่สามารถส่งข้อมูลได้', error.message || 'กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่'); }
  });
});
$('#visitReasonText').addEventListener('input', event => event.target.setCustomValidity(''));
$('#confirmAppointments').addEventListener('click', () => appointmentConfirmAction?.());

async function loadBookingSlots(route) {
  const requestId = ++slotRequest, current = session;
  bookingSchedule = null; $('#slotPanel').hidden = true;
  if (HospitalApi.mode === 'mock' || !route.bookable) return;
  $('#triageContinue').disabled = true;
  try {
    const availability = await HospitalApi.getAvailability(activePatientId, route.code);
    if (requestId !== slotRequest || current !== session || triageRoute !== route) return;
    bookingSchedule = availability;
    const select = $('#bookingSlot');
    select.replaceChildren(new Option('— กรุณาเลือกเวลา —', ''), ...availability.slots.filter(slot => slot.available > 0).map(slot => new Option(`${slot.label} (ว่าง ${slot.available})`, slot.value)));
    $('#slotPanel').hidden = false;
    if (!availability.slots.some(slot => slot.available > 0)) showMsg('ไม่มีช่วงเวลาว่างวันนี้', 'กรุณาติดต่อเจ้าหน้าที่');
  } catch (error) { if (requestId === slotRequest && current === session) showMsg('จองบริการนี้ไม่ได้', error.message); }
}
$('#bookingSlot').addEventListener('change', () => { $('#triageContinue').disabled = !$('#bookingSlot').value; });

async function createDepartmentBooking(route) {
  if (!route?.bookable || !route.code) throw new Error('booking_not_allowed');
  const symptoms = triageHistory.map(step => triageTree[step.key]?.choices.find(([, next]) => next === step.selected)?.[0]).filter(Boolean).join(' / ').slice(0, 500);
  return HospitalApi.createDepartmentBooking({ patientId: activePatientId, departmentCode: route.code, date: bookingSchedule?.date, time: $('#bookingSlot').value, symptoms: symptoms || 'ขอรับบริการผ่านตู้ — กรุณาให้เจ้าหน้าที่ประเมิน' });
}

function beginTriage(returnScreen) {
  triageReturnScreen = returnScreen;
  triageCurrent = 'start';
  triageHistory = [];
  triageRoute = null;
  triageSelected = '';
  $('#triageResult').hidden = true;
  $('#triageContinue').hidden = true;
  $('#triageBack').hidden = true;
  $('#triageSafety').hidden = true;
  renderTriageStep();
  show('triage');
}
function renderTriageStep() {
  slotRequest++; bookingSchedule = null; $('#slotPanel').hidden = true;
  const step = triageTree[triageCurrent];
  if (!step) return renderTriageRoute(triageCurrent);
  triageRoute = null;
  $('#triageProgress').textContent = step.progress;
  $('#triageQuestion').textContent = step.title;
  $('#triageResult').hidden = true;
  $('#triageContinue').textContent = 'ถัดไป';
  $('#triageContinue').hidden = false;
  $('#triageContinue').disabled = !triageSelected;
  $('#triageBack').hidden = false;
  $('#triageSafety').hidden = true;
  const select = $('#triageSelect');
  select.replaceChildren(new Option('— กรุณาเลือก —', ''), ...step.choices.map(([label, next]) => new Option(label, next)));
  select.value = triageSelected;
  select.hidden = false;
  $('.triage-select-label').hidden = false;
}
function renderTriageRoute(routeKey) {
  triageRoute = triageRoutes[routeKey] ?? triageRoutes.staff;
  $('#triageProgress').textContent = 'สรุปผลการคัดกรอง';
  $('#triageQuestion').textContent = 'จุดบริการที่แนะนำ';
  $('#triageSelect').hidden = true;
  $('.triage-select-label').hidden = true;
  $('#triageResult').textContent = `${triageRoute.department} — ${triageRoute.note}`;
  $('#triageResult').hidden = false;
  const safety = $('#triageSafety');
  safety.textContent = 'อาการฉุกเฉิน: หยุดตอบคำถามและขอความช่วยเหลือจากเจ้าหน้าที่ทันที';
  safety.hidden = routeKey !== 'emergency';
  $('#triageBack').hidden = false;
  $('#triageContinue').textContent = triageRoute.bookable ? 'จองคิวแผนกนี้' : 'รับทราบ';
  $('#triageContinue').disabled = false;
  $('#triageContinue').hidden = false;
  void loadBookingSlots(triageRoute);
}
$('#triageSelect').addEventListener('change', event => {
  triageSelected = event.target.value;
  $('#triageContinue').disabled = !triageSelected;
});
$('#triageContinue').addEventListener('click', async () => {
  if (triageRoute) {
    if (triageRoute.bookable) {
      const button = $('#triageContinue');
      button.disabled = true;
      button.textContent = 'กำลังจองคิว...';
      const current = session;
      try {
        const booking = await createDepartmentBooking(triageRoute);
        if (current !== session) return;
        const demo = HospitalApi.mode === 'mock';
        $('#dtitle').textContent = demo ? 'จองคิวเรียบร้อยแล้ว (ข้อมูลทดลอง)' : 'จองคิวเรียบร้อยแล้ว';
        $('#dbody').textContent = `แผนก: ${booking.ticket?.department.name || triageRoute.department} · คิว: ${booking.queueNo}${booking.ticket ? ` · นัด ${booking.ticket.appointmentDate} เวลา ${booking.ticket.appointmentTime} น. (ยังไม่ได้แจ้งมาถึง กรุณาใช้เมนูผู้ป่วยเก่าเพื่อเช็กอิน)` : ''}${demo ? ' (ข้อมูลทดลอง ไม่ได้ส่งเข้าระบบโรงพยาบาล)' : ''}`;
        show('done');
      } catch (error) {
        if (current !== session) return;
        button.disabled = false;
        button.textContent = 'จองคิวแผนกนี้';
        showMsg('จองคิวไม่สำเร็จ', error.message || 'กรุณาติดต่อเจ้าหน้าที่เพื่อรับคิว');
      }
    } else {
      $('#dtitle').textContent = 'คำแนะนำ';
      $('#dbody').textContent = `${triageRoute.department}: ${triageRoute.note}`;
      show('done');
    }
    return;
  }
  if (!triageSelected) return;
  triageHistory.push({ key: triageCurrent, selected: triageSelected });
  triageCurrent = triageSelected;
  triageSelected = '';
  renderTriageStep();
});
$('#triageBack').addEventListener('click', () => {
  if (triageHistory.length) {
    const previous = triageHistory.pop();
    triageCurrent = previous.key;
    triageSelected = previous.selected;
    renderTriageStep();
  } else show(triageReturnScreen);
});
function resetTriageResult() {
  triageCurrent = 'start';
  triageHistory = [];
  triageRoute = null;
  triageSelected = '';
  $('#triageSelect').value = '';
  $('#triageSelect').hidden = false;
  $('.triage-select-label').hidden = false;
  $('#triageResult').hidden = true;
  $('#triageSafety').hidden = true;
  $('#triageContinue').hidden = true;
  $('#triageContinue').disabled = false;
  $('#triageBack').hidden = true;
  activePatientId = null;
}

let dupResolve = null;
function askDuplicate(d) {      // คืน true = เป็นคนเดิม, false = เป็นผู้ป่วยใหม่จริง, null = ถูกรีเซ็ตกลางคัน
  $('#dupmsg').textContent = `คุณ ${d.first} ${d.last} เลขบัตรลงท้าย ${d.citizenId.slice(-4)}`;
  $('#dup').hidden = false;
  return new Promise(res => {
    const done = v => { $('#dup').hidden = true; dupResolve = null; res(v); };
    dupResolve = done;
    $('#dupyes').onclick = () => done(true);
    $('#dupno').onclick  = () => done(false);
  });
}

/* ===== ตัวช่วย ===== */
const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, ch => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));
const maskCitizenId = value => {
  const id = String(value ?? '');
  return id.length === 13 ? `${'*'.repeat(9)}${id.slice(-4)}` : id;
};

const h = escapeHtml;
function showMsg(title, text) {
  $('#msgtitle').textContent = title; $('#msgtext').textContent = text; $('#msg').hidden = false;
}
$('#msgok').onclick = () => { $('#msg').hidden = true; };

function hasNationalIdFormat(value) { return /^\d{13}$/.test(value); }

/* ===== จัดรูปแบบเบอร์/เลขบัตรตอนพิมพ์ (ข้อมูลที่ส่งออกยังเป็นตัวเลขล้วน) ===== */
const digitsOf = value => String(value ?? '').replace(/\D/g, '');
const fmtPhone = digits => (digits.startsWith('02')
  ? [digits.slice(0, 2), digits.slice(2, 5), digits.slice(5, 9)]
  : [digits.slice(0, 3), digits.slice(3, 6), digits.slice(6, 10)]
).filter(Boolean).join('-');
const fmtCid = digits => [
  digits.slice(0, 1), digits.slice(1, 5), digits.slice(5, 10),
  digits.slice(10, 12), digits.slice(12, 13)
].filter(Boolean).join('-');

function maskInput(element, max, formatter, validator) {
  if (!element) return;
  element.removeAttribute('pattern');
  element.removeAttribute('maxlength');
  element.addEventListener('input', () => {
    const cursorDigits = digitsOf(element.value.slice(0, element.selectionStart ?? element.value.length)).length;
    const digits = digitsOf(element.value).slice(0, max);
    element.value = formatter(digits);
    let cursor = 0;
    let seen = 0;
    while (cursor < element.value.length && seen < cursorDigits) {
      if (/\d/.test(element.value[cursor])) seen++;
      cursor++;
    }
    element.setSelectionRange(cursor, cursor);
    element.setCustomValidity(digits ? validator(digits) : '');
  });
  element.form?.addEventListener('reset', () => element.setCustomValidity(''));
}

const phoneError = digits => /^0\d{8,9}$/.test(digits) ? ''
  : 'กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก โดยขึ้นต้นด้วย 0 ตัวอย่าง: 081-234-5678';
const checkPhone = phoneError;
const checkCid = digits => hasNationalIdFormat(digits) ? '' : 'กรุณากรอกเลขบัตรประชาชนให้ครบ 13 หลัก';
const citizenId = document.querySelector('[name="citizenId"]');
maskInput(document.querySelector('[name="phone"]'), 10, fmtPhone, checkPhone);
maskInput($('#ph'), HospitalApi.mode === 'mock' ? 10 : 13, HospitalApi.mode === 'mock' ? fmtPhone : fmtCid, HospitalApi.mode === 'mock' ? checkPhone : () => '');
maskInput(citizenId, 13, fmtCid, checkCid);
document.querySelectorAll('[name="phone"]').forEach(element => {
  element.placeholder = '081-234-5678';
});
if (citizenId) citizenId.placeholder = '1-2345-67890-12-3';
$('#ph').placeholder = HospitalApi.mode === 'mock' ? '081-234-5678' : 'อ่านจากบัตรอัตโนมัติ หรือกรอกเลขบัตร 13 หลัก';
$('#f').addEventListener('reset', () => citizenId?.setCustomValidity(''));
const show = id => {
  document.querySelectorAll('.screen').forEach(e => e.classList.toggle('active', e.id === id));
  clearCardPhoto();
  scrollTo(0, 0);
  armIdle();
  syncCardWatch(id);
};
document.addEventListener('click', e => {
  const b = e.target.closest('[data-go]');
  if (b) { if (b.dataset.go === 'home') resetAll(); else show(b.dataset.go); }
});
const th = (a, b) => a.localeCompare(b, 'th');
const uniq = (rows, k) => [...new Set(rows.map(r => r[k]))].sort(th);
const firstOf = (list, x) => list.includes(x) ? [x, ...list.filter(v => v !== x)] : list;
const fill = (el, items, ph) =>
  el.innerHTML = `<option value="">${escapeHtml(ph)}</option>` + items.map(v => `<option>${escapeHtml(v)}</option>`).join('');

/* ===== ที่อยู่แบบเลือก: จังหวัด → อำเภอ → ตำบล → รหัสไปรษณีย์ ===== */
const P = $('#p'), A = $('#a'), T = $('#t'), Z = $('#z');
let pendingCardAddress = null;

function onProvince() {
  const rows = DB.filter(r => r.p === P.value);
  let list = uniq(rows, 'a');
  if (P.value === DEFAULT.province) list = firstOf(list, DEFAULT.amphoe);   // จัตุรัสขึ้นก่อน
  fill(A, list, '— เลือกอำเภอ —');
  A.value = P.value === DEFAULT.province ? DEFAULT.amphoe : '';
  onAmphoe();
}
function onAmphoe() {
  const rows = DB.filter(r => r.p === P.value && r.a === A.value);
  fill(T, uniq(rows, 'd'), '— เลือกตำบล —');
  onTambon();
}
function onTambon() {
  const rows = DB.filter(r => r.p === P.value && r.a === A.value && r.d === T.value);
  const zips = uniq(rows, 'z');
  fill(Z, zips, '— รหัสไปรษณีย์ —');
  if (zips.length === 1) Z.value = zips[0];                                 // มีรหัสเดียว เลือกให้อัตโนมัติ
}
function initAddress(preserve = false) {
  const saved = preserve ? (pendingCardAddress || { province: P.value, amphoe: A.value, tambon: T.value, zip: Z.value }) : null;
  if (!preserve) pendingCardAddress = null;
  const provinces = firstOf(uniq(DB, 'p'), DEFAULT.province);                // ชัยภูมิขึ้นก่อน จังหวัดอื่นตามหลัง
  fill(P, provinces, '— เลือกจังหวัด —');
  P.value = provinces.includes(DEFAULT.province) ? DEFAULT.province : '';
  onProvince();
  if (saved) {
    if (selectMatch(P, saved.province)) {
      onProvince();
      if (selectMatch(A, saved.amphoe)) {
        onAmphoe();
        if (selectMatch(T, saved.tambon)) { onTambon(); if (saved.zip) selectMatch(Z, saved.zip); }
      } else { A.value = ''; onAmphoe(); }
    } else { P.value = ''; onProvince(); }
    for (const field of [P, A, T, Z]) inlineValidation.get($('#f'))?.update(field);
  }
  inlineValidation.get($('#f'))?.updateProgress();
}
P.onchange = () => { pendingCardAddress = null; onProvince(); };
A.onchange = () => { pendingCardAddress = null; onAmphoe(); };
T.onchange = () => { pendingCardAddress = null; onTambon(); };
Z.addEventListener('change', () => { pendingCardAddress = null; });

const inlineValidation = new WeakMap();
function fieldTitle(field) {
  return field.closest('label')?.childNodes[0]?.textContent?.trim() || 'ช่องนี้';
}
function fieldError(field) {
  const value = field.tagName === 'SELECT' ? field.value.trim() : String(field.value ?? '').trim();
  if (!value) return field.required ? `กรุณา${field.tagName === 'SELECT' ? 'เลือก' : 'กรอก'}${fieldTitle(field)}` : '';
  if (field.name === 'phone' || (field.id === 'ph' && HospitalApi.mode === 'mock')) {
    const digits = digitsOf(value);
    return phoneError(digits);
  }
  if (field.name === 'citizenId' || field.id === 'ph') {
    const digits = digitsOf(value);
    if (digits.length !== 13) return 'เลขบัตรประชาชนต้องมี 13 หลัก';
    return '';
  }
  return '';
}
function setupInlineValidation(form, progress) {
  if (!form) return;
  const fields = [...form.querySelectorAll('[data-validate]')];
  const updateProgress = () => {
    if (!progress) return;
    const requiredFields = fields.filter(field => field.required);
    const done = requiredFields.filter(field => !fieldError(field)).length;
    progress.textContent = `กรอกแล้ว ${done} จาก ${requiredFields.length} ช่อง`;
  };
  const update = (field, force = false) => {
    if (force) field.dataset.touched = 'true';
    if (field.dataset.touched !== 'true') return;
    const error = fieldError(field);
    const label = field.closest('label');
    const message = label?.querySelector('.field-message');
    field.setCustomValidity(error);
    label?.classList.toggle('field-invalid', Boolean(error));
    label?.classList.toggle('field-valid', !error && Boolean(field.value));
    if (message) {
      message.textContent = error || '✓ ถูกต้อง';
      message.classList.toggle('ok', !error);
    }
    updateProgress();
  };
  fields.forEach(field => {
    const label = field.closest('label');
    const message = document.createElement('small');
    message.className = 'field-message';
    message.setAttribute('aria-live', 'polite');
    label?.append(message);
    field.addEventListener('input', () => { field.dataset.touched = 'true'; update(field); });
    field.addEventListener('change', () => { field.dataset.touched = 'true'; update(field); });
    field.addEventListener('blur', () => update(field, true));
  });
  form.addEventListener('input', updateProgress);
  form.addEventListener('change', updateProgress);
  inlineValidation.set(form, { fields, update, updateProgress });
  form.addEventListener('reset', () => {
    fields.forEach(field => {
      delete field.dataset.touched;
      field.setCustomValidity('');
      field.closest('label')?.classList.remove('field-invalid', 'field-valid');
      const message = field.closest('label')?.querySelector('.field-message');
      if (message) { message.textContent = ''; message.classList.remove('ok'); }
    });
    setTimeout(updateProgress, 0);
  });
}
function validateInlineForm(form, fieldsToValidate = null) {
  const state = inlineValidation.get(form);
  if (!state) return true;
  const fields = (fieldsToValidate || state.fields).filter(field => field.required);
  let firstInvalid = null;
  fields.forEach(field => {
    state.update(field, true);
    if (!firstInvalid && fieldError(field)) firstInvalid = field;
  });
  if (firstInvalid) { firstInvalid.focus(); return false; }
  return true;
}
setupInlineValidation($('#f'), $('#formProgress'));
setupInlineValidation($('#g'));

const newPatientForm = $('#f');
let manualEntryMode = false;
let cardDataLoaded = false;
function setEntryMode(manual) {
  manualEntryMode = manual;
  newPatientForm.querySelectorAll('[data-manual-required]').forEach(field => {
    // The real registration API requires these fields for both card and manual
    // entry. Switching entry mode must not bypass the same validation.
    field.required = true;
    field.setCustomValidity('');
    delete field.dataset.touched;
    field.closest('label')?.classList.remove('field-invalid', 'field-valid');
    const message = field.closest('label')?.querySelector('.field-message');
    if (message) { message.textContent = ''; message.classList.remove('ok'); }
  });
  const toggle = $('#manualEntryToggle');
  toggle?.setAttribute('aria-pressed', String(manual));
  if (toggle) toggle.textContent = manual ? 'ใช้ข้อมูลจากบัตรประชาชน' : 'กรอกข้อมูลด้วยตนเอง';
  inlineValidation.get(newPatientForm)?.updateProgress();
}
$('#manualEntryToggle')?.addEventListener('click', () => setEntryMode(!manualEntryMode));
setEntryMode(!cardFeature);
newPatientForm.addEventListener('reset', () => setTimeout(() => {
  cardDataLoaded = false;
  setEntryMode(!cardFeature);
}, 0));

const addressDetailField = newPatientForm.elements.addressDetail;
addressDetailField.addEventListener('input', () => {
  const [house = '', ...rest] = addressDetailField.value.trim().split(/\s+/);
  newPatientForm.elements.house.value = house;
  newPatientForm.elements.village.value = rest.join(' ');
});


/* ===== แปลงข้อมูลจากตัวอ่านบัตรรูปแบบ th/address ให้ตรงกับฟอร์มเว็บ ===== */
function cardToWebData(card) {
  const th = card?.th || {};
  const address = card?.address || {};
  const data = {
    citizenId: digitsOf(card?.citizenId),
    first: card?.first ?? th.first ?? '',
    last: card?.last ?? th.last ?? '',
    house: card?.house ?? address.house ?? '',
    village: card?.village ?? [address.moo, address.village, address.other].filter(Boolean).join(' '),
    tambon: card?.tambon ?? address.tambon ?? '',
    amphoe: card?.amphoe ?? address.amphoe ?? '',
    province: card?.province ?? address.province ?? ''
  };
  const clean = value => String(value ?? '').replace(/#/g, ' ').replace(/\s+/g, ' ').trim();
  const place = (value, prefixes, prefix) => value ? prefixes.test(value) ? value : prefix + value : '';
  // Preserve every part from the chip, including roads/lanes or unfamiliar
  // address tokens. Structured fields remain available for the address selects.
  data.addressDetail = clean(address.raw) || clean([
    data.house, data.village,
    place(data.tambon, /^(ตำบล|ต\.|แขวง)/, 'ตำบล'),
    place(data.amphoe, /^(อำเภอ|อ\.|เขต)/, 'อำเภอ'),
    place(data.province, /^(จังหวัด|จ\.|กรุงเทพ)/, 'จังหวัด')
  ].filter(Boolean).join(' '));
  return data;
}

// เทียบชื่อสถานที่แบบไม่สนคำนำหน้า (ตำบล/อำเภอ/เขต/แขวง/จังหวัด) ช่องว่าง และ "ฯ"
const normPlace = value => {
  const t = String(value ?? '').replace(/\s+/g, '').replace(/^(จังหวัด|จ\.|อำเภอ|อ\.|เขต|ตำบล|ต\.|แขวง)/, '').replace(/ฯ/g, '');
  return t.startsWith('กรุงเทพ') ? 'กรุงเทพมหานคร' : t;
};
function selectMatch(select, value) {
  const want = normPlace(value);
  const option = want && [...select.options].find(o => o.value && normPlace(o.value) === want);
  if (!option) return false;
  select.value = option.value;
  return true;
}

// เติมฟอร์มจากบัตร คืนรายการส่วนของที่อยู่ที่จับคู่กับรายการเลือกไม่ได้ (เช่น ['จังหวัด'])
function fillFromCard(card) {
  const c = cardToWebData(card);
  pendingCardAddress = c;
  const f = $('#f').elements;
  ['first', 'last', 'house', 'village', 'citizenId'].forEach(k => { f[k].value = c[k]; });
  f.addressDetail.value = c.addressDetail;
  f.citizenId.dispatchEvent(new Event('input', { bubbles: true }));
  f.addressDetail.dispatchEvent(new Event('input', { bubbles: true }));

  const missing = [];
  if (selectMatch(P, c.province)) {
    onProvince();
    if (selectMatch(A, c.amphoe)) {
      onAmphoe();
      if (selectMatch(T, c.tambon)) onTambon(); else missing.push('ตำบล');
    } else { A.value = ''; onAmphoe(); missing.push('อำเภอ'); }
  } else { P.value = ''; onProvince(); missing.push('จังหวัด'); }   // ห้ามคงค่าเริ่มต้น (ชัยภูมิ/จัตุรัส) ที่อาจไม่ใช่ที่อยู่ของผู้ป่วย

  const state = inlineValidation.get($('#f'));
  ['first', 'last', 'addressDetail', 'citizenId', 'province', 'amphoe', 'tambon']
    .map(name => f[name]).filter(Boolean).forEach(field => state?.update(field, true));
  if (f.zip.value) state?.update(f.zip, true);
  state?.updateProgress();
  return missing;
}

const CARD_TEXT = {
  waiting: 'เสียบบัตรประชาชนที่เครื่องอ่านบัตร ข้อมูลจะขึ้นให้เอง',
  mock: 'โหมดทดลอง: ใช้การกรอกเลขบัตรแทน',
  stale: 'กรุณาดึงบัตรออกแล้วเสียบใหม่ ระบบจะอ่านข้อมูลให้อัตโนมัติ',
  reading: 'กำลังอ่านบัตร... อย่าเพิ่งดึงบัตรออก',
  done: 'อ่านบัตรแล้ว กรุณาตรวจข้อมูล แล้วเอาบัตรออกได้',
  noPhoto: 'อ่านข้อมูลบัตรแล้ว แต่ไม่พบรูปถ่ายจากชิป',
  mute: 'เครื่องเห็นบัตรแต่อ่านชิปไม่ได้ กรุณาเสียบใหม่ให้สุด',
  exclusive: 'มีโปรแกรมอื่นกำลังใช้เครื่องอ่านบัตรอยู่'
};
const CARD_ERRORS = {
  no_card: 'ไม่พบบัตร กรุณาเสียบบัตรให้แน่น แล้วลองใหม่',
  card_unresponsive: 'เครื่องเห็นบัตรแต่อ่านชิปไม่ได้ กรุณาเสียบใหม่และเช็ดชิปให้สะอาด',
  no_reader: 'ไม่พบเครื่องอ่านบัตร กรุณาตรวจสาย USB หรือติดต่อเจ้าหน้าที่',
  not_thai_id: 'บัตรนี้ไม่ใช่บัตรประชาชนไทย หรืออ่านบัตรรุ่นนี้ไม่ได้',
  read_failed: 'เครื่องอ่านบัตรทำงาน แต่ดึงข้อมูลไม่สำเร็จ กรุณาลองใหม่',
  default: 'เชื่อมต่อโปรแกรมอ่านบัตรไม่ได้ กรุณากรอกข้อมูลเองหรือติดต่อเจ้าหน้าที่'
};
let cardTimer = null, cardArmed = false, cardBusy = false, cardState = 'off';
let firstCardWatch = true;
function clearCardPhoto() {
  document.querySelectorAll('[data-card-photo]').forEach(figure => {
    figure.hidden = true;
    figure.querySelector('[data-card-photo-img]')?.removeAttribute('src');
  });
}
function showCardPhoto(photo, screen) {
  clearCardPhoto();
  if (!['new', 'old'].includes(screen) || photo?.mimeType !== 'image/jpeg' || typeof photo.base64 !== 'string' ||
      photo.base64.length < 16 || photo.base64.length > 12000 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(photo.base64)) return false;
  const figure = document.querySelector(`#${screen} [data-card-photo]`);
  const image = figure?.querySelector('[data-card-photo-img]');
  if (!figure || !image) return false;
  image.src = `data:image/jpeg;base64,${photo.base64}`;
  figure.hidden = false;
  return true;
}
function setCardState(state, text) {
  cardState = state;
  const activeScreen = document.querySelector('.screen.active')?.id;
  const showReader = cardFeature && ['home', 'new', 'old'].includes(activeScreen);
  document.querySelectorAll('[data-card]').forEach(box => {
    // คงคำแนะนำไว้เมื่อ bridge หรือเครื่องอ่านยังไม่พร้อม
    box.hidden = !showReader;
    box.dataset.state = state;
  });
  if (text) document.querySelectorAll('[data-card-status]').forEach(el => { el.textContent = text; });
}
async function doCardRead(manual) {
  if (cardBusy) return;
  cardBusy = true;
  const s = session;
  clearCardPhoto();
  setCardState('reading', CARD_TEXT.reading);
  try {
    const card = await readIdCard();
    if (s !== session) return;
    const active = document.querySelector('.screen.active')?.id;
    let missing = [];
    if (active === 'new') {
      missing = fillFromCard(card);
      cardDataLoaded = true;
      $('#f').elements.addressDetail.focus();
    } else if (active === 'home' || active === 'old') {
      // Display exactly the ID used for lookup, without firing the manual-input
      // handler (which would invalidate the active lookup request).
      $('#ph').value = fmtCid(digitsOf(card.citizenId));
      $('#ph').setCustomValidity('');
      await guarded($('#g'), alive => findAndShow(card.citizenId, alive, card));
    }
    if (s !== session) return;
    const hasPhoto = showCardPhoto(card.photo, document.querySelector('.screen.active')?.id);
    armIdle();
    setCardState('done', hasPhoto ? CARD_TEXT.done : CARD_TEXT.noPhoto);
    if (missing.length) {
      showMsg('ตรวจที่อยู่อีกครั้ง',
        `ที่อยู่บนบัตรไม่ตรงกับรายการเลือกในส่วน${missing.join(' ')} กรุณาเลือกที่อยู่ให้ครบก่อนกดยืนยัน`);
    }
  } catch (err) {
    if (s !== session) return;
    const msg = CARD_ERRORS[err.message] ?? CARD_ERRORS.default;
    setCardState('error', msg);
    if (manual) showMsg('อ่านบัตรไม่ได้', msg);
  } finally { cardBusy = false; }
}
async function pollCard() {
  if (cardBusy) return;
  const current = session, screen = document.querySelector('.screen.active')?.id;
  try {
    const res = await fetch(`${CARD_BASE}/status`, { cache: 'no-store', signal: AbortSignal.timeout(3000) });
    const body = await res.json();
    if (current !== session || screen !== document.querySelector('.screen.active')?.id) return;
    const reader = body.ok && body.readers?.[0];
    if (!reader) return setCardState('error', body.ok ? CARD_ERRORS.no_reader : CARD_ERRORS.default);
    const flags = reader.flags || [];
    if (!flags.includes('present')) {
      clearCardPhoto();
      cardArmed = true;
      return setCardState('waiting', CARD_TEXT.waiting);
    }
    if (flags.includes('mute')) return setCardState('error', CARD_TEXT.mute);
    if (flags.includes('exclusive')) return setCardState('error', CARD_TEXT.exclusive);
    if (cardState === 'done') return; // คงผลอ่าน/รูปไว้จนกว่าจะดึงบัตรออก
    if (!cardArmed) return setCardState('stale', CARD_TEXT.stale);
    cardArmed = false;
    doCardRead(false);
  } catch { if (current === session && screen === document.querySelector('.screen.active')?.id) setCardState('error', CARD_ERRORS.default); }
}
function syncCardWatch(id) {
  clearInterval(cardTimer); cardTimer = null;
  // Read a card already present when opening the kiosk, but not the previous
  // patient's card again after returning home or an idle-session reset.
  cardArmed = firstCardWatch && id === 'home';
  firstCardWatch = false;
  if (!cardFeature || !['home', 'new', 'old'].includes(id)) return setCardState('off');
  if (cardMode === 'mock') return setCardState('waiting', CARD_TEXT.mock);
  setCardState('waiting', CARD_TEXT.waiting);
  cardTimer = setInterval(pollCard, 1500);
  pollCard();
}
async function loadAddressData() {
  for (const url of SOURCES) {
    try {
      const res = await fetch(url);
      if (!res.ok) continue;
      const j = await res.json();
      if (Array.isArray(j) && j.length > 1000 && (j[0].district || j[0].d)) {
        DB = j.map(r => ({ d: r.district || r.d, a: r.amphoe || r.a, p: r.province || r.p, z: String(r.zipcode || r.z) }));
        initAddress(true);
        return;
      }
    } catch (e) { /* ลองแหล่งถัดไป */ }
  }
  $('#dbmsg').textContent = '⚠ โหลดข้อมูลทั้งประเทศไม่ได้ กำลังใช้เฉพาะ อ.จัตุรัส (ดูวิธีแก้ใน README)';
}

/* ===== ตัวป้องกัน: กดซ้ำ / ระบบขัดข้อง / รีเซ็ตกลางคัน ===== */
let session = 0;   // เพิ่มทุกครั้งที่รีเซ็ต เพื่อยกเลิกงานที่ค้างอยู่
async function guarded(form, fn) {
  const btn = form.querySelector('[type=submit]');
  if (btn.disabled) return;                              // กันกดซ้ำ
  const s = session, label = btn.textContent;
  btn.disabled = true; btn.textContent = 'กำลังตรวจสอบ...';
  try { await fn(() => s === session); }
  catch (err) {
    console.error('Kiosk request failed:', err.code || 'API_UNAVAILABLE');
    if (s === session) {
      const titles = { 400: 'กรุณาตรวจข้อมูลที่กรอก', 401: 'กรุณายืนยันข้อมูลใหม่', 403: 'ยังไม่สามารถทำรายการนี้ได้', 409: 'พบข้อมูลซ้ำหรือรายการเปลี่ยนแปลง', 429: 'ทำรายการถี่เกินไป กรุณารอสักครู่', 502: 'เชื่อมต่อระบบไม่สำเร็จ', 503: 'ระบบยังไม่พร้อมให้บริการ' };
      const serverMessage = titles[err.status] && typeof err.message === 'string' ? err.message : 'ไม่สามารถดำเนินการได้ กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่';
      const code = /^[A-Z][A-Z0-9_]{1,60}$/.test(err.code || '') ? err.code : err.status ? `HTTP_${err.status}` : 'CLIENT_ERROR';
      showMsg(titles[err.status] || 'ระบบขัดข้อง', `${serverMessage}\nรหัสข้อผิดพลาด: ${code}`);
    }
  }
  finally { btn.disabled = false; btn.textContent = label; }
}

/* ===== ผู้ป่วยใหม่ ===== */
$('#f').addEventListener('submit', e => {
  e.preventDefault();
  const form = e.target;
  if (!manualEntryMode && !cardDataLoaded) {
    setCardState('error', 'กรุณาเสียบบัตรประชาชน หรือเลือกกรอกข้อมูลด้วยตนเอง');
    $('#manualEntryToggle').focus();
    return;
  }
  if (!validateInlineForm(form)) return;
  guarded(form, async alive => {
    const d = Object.fromEntries(new FormData(form));
    d.citizenId = digitsOf(d.citizenId);
    d.addressDetail = String(d.addressDetail || '').replace(/\s+/g, ' ').trim();
    if (await isExpired(d.citizenId) || !alive()) return;          // เลยเวลานัด
    const dups = await findExisting(d);
    if (!alive()) return;
    if (dups.length) {
      const same = await askDuplicate(d);                       // true = คนเดิม, false = ผู้ป่วยใหม่จริง, null = ถูกรีเซ็ต
      if (same === null || !alive()) return;
      if (same) {                                               // เป็นคนเดิม ไม่สร้างประวัติใหม่
        activePatientId = dups[0]?.patientId ?? null;
        if (!activePatientId) throw new Error('api_invalid_duplicate');
        form.reset(); initAddress(); await proceedPatient('new', alive);
        return;
      }
      showMsg('ไม่สร้างประวัติซ้ำ', 'เลขบัตรนี้มีประวัติแล้ว หากข้อมูลไม่ใช่ของท่าน กรุณาติดต่อเจ้าหน้าที่');
      return;
    }
    const registration = await submitNewPatient(d);
    if (!alive()) return;
    activePatientId = registration.patientId;
    form.reset(); initAddress();
    await proceedPatient('new', alive, true);
    if (!alive()) return;
    $('#triageTitle').textContent = `ลงทะเบียนเรียบร้อยแล้ว · เลขอ้างอิง ${registration.reference}`;
  });
});

/* ===== ผู้ป่วยเก่า ===== */
let found = null;
let lookupRequest = 0;
function clearFoundPatient() {
  found = null; $('#found').hidden = true; $('#fname').textContent = '';
  $('#yes').disabled = true; $('#yes').textContent = 'ยืนยันข้อมูลและเลือกนัด';
  $('#foundBookings').replaceChildren(); $('#foundBookingNotice').textContent = '';
}
function renderFoundBookings(rows) {
  const list = $('#foundBookings'); list.replaceChildren();
  $('#foundBookingNotice').textContent = rows.length ? `พบ ${rows.length} นัดหมายตั้งแต่วันนี้` : 'ไม่พบนัดหมายที่ยังรอรับบริการตั้งแต่วันนี้ หากมีใบนัดกรุณาติดต่อเจ้าหน้าที่';
  const statuses = { confirmed: 'จองแล้ว · ยังไม่ได้แจ้งมาถึง', checked_in: 'แจ้งมาถึงแล้ว', in_exam: 'เรียกคิวแล้ว / กำลังตรวจ', completed: 'รับบริการเสร็จแล้ว' };
  for (const row of rows) {
    const card = document.createElement('article'); card.className = 'booking-summary-card'; card.setAttribute('role', 'listitem');
    const details = document.createElement('dl');
    const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' }).format(new Date(row.date + 'T00:00:00+07:00'));
    for (const [label, value] of [['แผนก', row.department], ['เลขคิว', row.queueNumber], ['วันนัด', date], ['เวลานัด', row.time + ' น.'], ['สถานะ', statuses[row.status] || row.status], ['การเช็กอิน', ['in_exam', 'completed'].includes(row.status) ? 'ไม่ต้องแจ้งมาถึงซ้ำ หากต้องการความช่วยเหลือกรุณาติดต่อเจ้าหน้าที่' : row.alreadyCheckedIn ? 'แจ้งมาถึงไว้แล้ว' : !row.isToday ? 'ยังไม่ถึงวันนัด' : row.canCheckIn ? 'เช็กอินได้หลังยืนยันและเลือกนัด' : 'ยังไม่เปิดให้เช็กอิน กรุณาตรวจเวลานัดหรือติดต่อเจ้าหน้าที่']]) {
      const group = document.createElement('div'), term = document.createElement('dt'), description = document.createElement('dd');
      term.textContent = label; description.textContent = value; group.append(term, description); details.append(group);
    }
    card.append(details); list.append(card);
  }
}
async function openNewRegistration(key, card, current) {
  $('#f').reset();
  // Let the existing reset handler finish before prefilling the next patient.
  await new Promise(resolve => setTimeout(resolve, 0));
  if (!current()) return;
  initAddress(); setEntryMode(true);
  let missing = [];
  if (card) { missing = fillFromCard(card); cardDataLoaded = true; }
  else { $('#f').elements.citizenId.value = key; $('#f').elements.citizenId.dispatchEvent(new Event('input', { bubbles: true })); }
  $('#g').reset();
  $('#triageTitle').textContent = 'คัดกรองอาการเบื้องต้น';
  show('new');
  $('#f').elements[card ? 'addressDetail' : 'first'].focus();
  if (missing.length) showMsg('กรุณาตรวจที่อยู่', 'ที่อยู่จากบัตรไม่ตรงรายการ กรุณาเลือกจังหวัด อำเภอ และตำบลให้ครบ');
}
async function findAndShow(key, alive, card = null) {
  const request = ++lookupRequest;
  clearFoundPatient();
  const current = () => alive() && request === lookupRequest;
  if (HospitalApi.mode !== 'mock' && !hasNationalIdFormat(key)) {
    await openNewRegistration(key, null, current);
    if (current()) { $('#f').elements.citizenId.focus(); validateInlineForm($('#f')); }
    return;
  }
  let p;
  try { p = await lookupPatient(key); }
  catch (error) {
    // A rejected lookup ID belongs on the editable form, not a dead-end modal.
    // Authentication/network/server errors must still stop the lookup.
    if (error.status !== 400) throw error;
    if (!current()) return;
    await openNewRegistration(key, null, current);
    if (current()) $('#f').elements.citizenId.focus();
    return;
  }
  if (!current()) return;
  if (!p) { await openNewRegistration(key, card, current); return; }
  if (await isExpired(key) || !current()) return;       // เลยเวลานัด
  const bookings = await HospitalApi.getAppointments(p.patientId, 'upcoming');
  if (!current()) return;
  found = p;
  if (document.querySelector('.screen.active')?.id === 'home') show('old');
  $('#fname').textContent = found.name;
  renderFoundBookings(bookings);
  $('#yes').disabled = false;
  $('#yes').textContent = bookings.some(row => row.isToday) ? 'ยืนยันข้อมูลและเลือกนัด' : 'ยืนยันข้อมูลและแจ้งเหตุผลที่มา';
  $('#found').hidden = false;
}
$('#g').addEventListener('submit', e => {
  e.preventDefault();
  if (!validateInlineForm(e.target)) return;
  guarded(e.target, alive => findAndShow(digitsOf($('#ph').value), alive));
});
$('#ph').addEventListener('input', () => { lookupRequest++; clearFoundPatient(); });

$('#no')?.addEventListener('click', () => { lookupRequest++; clearFoundPatient(); $('#ph').value = ''; $('#ph').focus(); });
$('#yes')?.addEventListener('click', async () => {
  if (!found) return;
  activePatientId = found.patientId ?? null;
  clearFoundPatient(); $('#g').reset();
  const current = session;
  try { await proceedPatient('old', () => current === session); }
  catch (error) { if (current === session) showMsg('ระบบขัดข้อง', error.message); }
});

/* ===== รีเซ็ตอัตโนมัติเมื่อไม่มีใครแตะจอ ===== */
const IDLE_MS = 60000;       // ไม่แตะจอนานเท่านี้ → รีเซ็ต
const DONE_IDLE_MS = 20000;  // หน้า "เสร็จสิ้น" มีข้อมูลส่วนตัว จึงรีเซ็ตเร็วกว่า
const WARN_SEC = 10;         // นับถอยหลังก่อนรีเซ็ตกี่วินาที

function resetAll() {
  session++;                                              // ยกเลิกงานที่ค้างอยู่
  appointmentConfirmAction = null;
  $('#visitReasonForm').reset(); $('#visitReasonText').setCustomValidity(''); $('#visitReasonNotice').textContent = '';
  lookupRequest++; clearFoundPatient();
  slotRequest++; bookingSchedule = null; $('#slotPanel').hidden = true;
  $('#appointmentList').replaceChildren();
  $('#fname').textContent = ''; $('#dtitle').textContent = ''; $('#dbody').textContent = '';
  dupResolve?.(null);
  ['#late', '#idle', '#dup', '#msg'].forEach(s => $(s).hidden = true);
  $('#f').reset(); initAddress(); $('#g').reset(); $('#found').hidden = true; found = null;
  clearRemaining();
  $('#triageTitle').textContent = 'คัดกรองอาการเบื้องต้น';
  resetTriageResult();
  show('home');
}
$('#lateok')?.addEventListener('click', resetAll);

let idleTimer, countTimer;
function armIdle() {
  clearTimeout(idleTimer); clearInterval(countTimer);
  $('#idle').hidden = true;
  const cur = document.querySelector('.screen.active').id;
  if (cur === 'home') return;                       // หน้าแรกไม่มีข้อมูลให้ล้าง
  const ms = cur === 'done' ? DONE_IDLE_MS : IDLE_MS;
  idleTimer = setTimeout(startCountdown, ms - WARN_SEC * 1000);
}
function startCountdown() {
  let n = WARN_SEC;
  $('#count').textContent = n; $('#idle').hidden = false;
  countTimer = setInterval(() => {
    $('#count').textContent = --n;
    if (n <= 0) { clearInterval(countTimer); resetAll(); }
  }, 1000);
}
['pointerdown', 'keydown', 'input'].forEach(ev => document.addEventListener(ev, armIdle, true));

/* ===== แสดงเวลาที่เหลือสำหรับยืนยันตัวตน ===== */
const NOTICE_DEFAULT = HospitalApi.mode === 'mock' ? `กรุณายืนยันตัวตนภายใน ${GRACE_MINUTES} นาทีหลังจองคิว (จำลอง)` : 'แจ้งมาถึงตามวันและเวลานัด · เหตุฉุกเฉินให้ขอความช่วยเหลือเจ้าหน้าที่ทันที';
let deadlineTimer;
const NOTICE_CIRCUMFERENCE = 2 * Math.PI * 28;
const notice = $('.notice');
const noticeProgress = $('#noticeProgress');
const noticeMinutes = $('#noticeMinutes');
const noticeState = $('#noticeState');
function updateNotice(remainMs, end) {
  const totalMs = GRACE_MINUTES * 60000;
  const ratio = Math.max(0, Math.min(1, remainMs / totalMs));
  const left = Math.max(0, Math.ceil(remainMs / 60000));
  const urgent = remainMs <= 10 * 60000;
  const warning = remainMs <= 20 * 60000;
  noticeProgress.style.strokeDashoffset = String(NOTICE_CIRCUMFERENCE * (1 - ratio));
  noticeMinutes.textContent = left;
  notice.classList.toggle('warning', warning && !urgent);
  notice.classList.toggle('danger', urgent);
  noticeState.textContent = left <= 0 ? 'หมดเวลา' : urgent ? 'ใกล้หมดเวลา' : warning ? 'เหลือเวลาไม่มาก' : 'เวลายืนยันตัวตน';
  if (left <= 0) {
    $('#noticetxt').textContent = 'กรุณาติดต่อเจ้าหน้าที่เพื่อดำเนินการต่อ';
  } else {
    const deadline = new Date(end).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    $('#noticetxt').textContent = `ยืนยันก่อน ${deadline} น.`;
  }
}
function showRemaining(bookedAt) {
  clearInterval(deadlineTimer);
  const end = new Date(bookedAt).getTime() + GRACE_MINUTES * 60000;
  const tick = () => {
    const remainMs = end - Date.now();
    updateNotice(remainMs, end);
    if (remainMs <= 0) clearInterval(deadlineTimer);
  };
  tick();
  deadlineTimer = setInterval(tick, 1000);
}
function clearRemaining() {
  clearInterval(deadlineTimer);
  noticeProgress.style.strokeDashoffset = '0';
  noticeMinutes.textContent = HospitalApi.mode === 'mock' ? GRACE_MINUTES : '—';
  noticeState.textContent = HospitalApi.mode === 'mock' ? 'เวลายืนยันตัวตน' : 'ตามเวลานัด';
  $('#noticetxt').textContent = NOTICE_DEFAULT;
  notice.classList.remove('warning', 'danger');
}

clearRemaining();
initAddress();        // แสดงข้อมูลสำรองทันที
loadAddressData();    // แล้วโหลดข้อมูลทั้งประเทศมาแทน

/* ===== ตั้งค่าหน้าจอสำหรับเจ้าหน้าที่ (จำค่าไว้ใน browser ของเครื่องนี้) ===== */
const settingsModal = $('#settingsModal');
function closeSettings() {
  settingsModal.hidden = true;
  $('#settingsOpen').focus();
}
$('#settingsOpen').addEventListener('click', () => {
  document.querySelector(`input[name="layoutChoice"][value="${currentLayout}"]`).checked = true;
  settingsModal.hidden = false;
  $('#settingsCancel').focus();
});
$('#settingsCancel').addEventListener('click', closeSettings);
settingsModal.addEventListener('click', event => {
  if (event.target === settingsModal) closeSettings();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !settingsModal.hidden) closeSettings();
});
$('#settingsSave').addEventListener('click', () => {
  const selected = document.querySelector('input[name="layoutChoice"]:checked')?.value;
  if (!validLayouts.has(selected)) return;
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, selected);
  } catch {
    showMsg('บันทึกการตั้งค่าไม่ได้', 'กรุณาเปิดเว็บผ่านเครื่องเซิร์ฟเวอร์ภายในเครื่อง แล้วลองอีกครั้ง');
    return;
  }
  currentLayout = selected;
  applyLayout(selected);
  const url = new URL(location.href);
  if (url.searchParams.has('layout')) {
    url.searchParams.delete('layout');
    history.replaceState(null, '', url);
  }
  closeSettings();
});

// Start listening on the insert-card welcome screen only after UI state exists.
syncCardWatch('home');
