/* ===== ตั้งค่า ===== */
const DEFAULT = { province: 'ชัยภูมิ', amphoe: 'จัตุรัส' };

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

// โหมดหน้าจอ Kiosk: 'light' (โหมดสว่าง) หรือ 'dark' (โหมดมืด)
const THEME_STORAGE_KEY = 'mq_theme';
const validThemes = new Set(['light', 'dark']);
function applyTheme(theme) {
  if (theme === 'dark') document.documentElement.dataset.theme = 'dark';
  else delete document.documentElement.dataset.theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#090e17' : '#16408a');
}
function readSavedTheme() {
  try {
    const saved = localStorage.getItem(THEME_STORAGE_KEY);
    return validThemes.has(saved) ? saved : 'light';
  } catch {
    return 'light';
  }
}
const themeParam = new URLSearchParams(location.search).get('theme');
let currentTheme = validThemes.has(themeParam) ? themeParam : readSavedTheme();
applyTheme(currentTheme);
window.addEventListener('storage', event => {
  if (event.key === THEME_STORAGE_KEY && validThemes.has(event.newValue)) {
    currentTheme = event.newValue;
    applyTheme(currentTheme);
  }
});

// โหมดตู้ Kiosk: 'registration' (ตู้ตรงห้องบัตร คัดแยกทุกแผนก) หรือ 'department' (ตู้หน้าแผนก ถามเฉพาะอาการของแผนกนั้น)
const KIOSK_MODE_STORAGE_KEY = 'hospitalRegistration.kioskMode';
const KIOSK_DEPT_STORAGE_KEY = 'hospitalRegistration.departmentCode';
const validKioskModes = new Set(['registration', 'department']);
const validDeptCode = value => typeof value === 'string' && /^[A-Z0-9_-]{2,10}$/i.test(value.trim()) ? value.trim().toUpperCase() : '';
function readKioskSetting(key) {
  try { return localStorage.getItem(key) || ''; } catch { return ''; }
}
const pageParams = new URLSearchParams(location.search);
const serverKioskCfg = window.HOSPITAL_API_CONFIG || {};
const urlKioskMode = pageParams.get('kioskMode');
const urlKioskDept = validDeptCode(pageParams.get('department') || '');
const savedKioskMode = readKioskSetting(KIOSK_MODE_STORAGE_KEY);
const savedKioskDept = validDeptCode(readKioskSetting(KIOSK_DEPT_STORAGE_KEY));
let currentDepartmentCode = urlKioskDept || savedKioskDept || validDeptCode(serverKioskCfg.departmentCode || '');
let currentKioskMode = validKioskModes.has(urlKioskMode) ? urlKioskMode
  : validKioskModes.has(savedKioskMode) ? savedKioskMode
  : validKioskModes.has(serverKioskCfg.kioskMode) ? serverKioskCfg.kioskMode : 'registration';
if (currentKioskMode === 'department' && !currentDepartmentCode) currentKioskMode = 'registration';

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
    if (currentKioskMode === 'department' && currentDepartmentCode && !rows.some(row => row.departmentCode === currentDepartmentCode)) {
      const banner = document.createElement('p');
      banner.className = 'other-dept-banner';
      banner.textContent = `หมายเหตุ: นัดหมายของท่านอยู่ที่แผนกอื่น ไม่ใช่แผนก${departmentNameOf(currentDepartmentCode)} (สามารถยืนยันแจ้งมาถึงได้ที่นี่ หรือติดต่อแผนกตามนัด)`;
      list.append(banner);
    }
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
        } catch (error) { if (current === session) { button.disabled = false; button.textContent = 'ยืนยันแจ้งมาถึง'; showMsg(error.code === 'KIOSK_DISABLED' ? 'ตู้ปิดให้บริการชั่วคราว' : 'เช็กอินไม่สำเร็จ', error.message || 'กรุณาติดต่อเจ้าหน้าที่'); } }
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
  startVisitQuiz(newlyRegistered);
  show('visitReason');
}

/* ===== ถามคำถามทีละขั้นจนรู้ว่าต้องไปแผนกไหน ===== */
const visitQuizDestinations = {
  ER: { code: 'ER', name: 'อุบัติเหตุ-ฉุกเฉิน', urgent: true, note: 'พบอาการที่อาจเร่งด่วน กรุณาแจ้งเจ้าหน้าที่หรือไปยังห้องฉุกเฉินทันทีโดยไม่ต้องรอคิว' },
  DEN: { code: 'DEN', name: 'ทันตกรรม', urgent: false, note: 'สำหรับตรวจรักษาฟัน เหงือก ช่องปาก อุดฟัน ถอนฟัน และขูดหินปูน' },
  ANC: { code: 'ANC', name: 'ฝากครรภ์', urgent: false, note: 'สำหรับหญิงตั้งครรภ์ที่มาฝากครรภ์หรือตรวจติดตามครรภ์ตามปกติ' },
  OBG: { code: 'OBG', name: 'สูติ-นรีเวช', urgent: false, note: 'สำหรับปัญหาสุขภาพสตรี ประจำเดือน ตกขาว หรือตรวจภายใน' },
  PED: { code: 'PED', name: 'กุมารเวชกรรม', urgent: false, note: 'สำหรับตรวจรักษาโรคทั่วไปและดูแลสุขภาพเด็กอายุต่ำกว่า 15 ปี' },
  ENT: { code: 'ENT', name: 'หู คอ จมูก', urgent: false, note: 'สำหรับอาการเกี่ยวกับหู การได้ยิน ไซนัส จมูก ลำคอ หรือสิ่งแปลกปลอม' },
  ORT: { code: 'ORT', name: 'ศัลยกรรมกระดูก', urgent: false, note: 'สำหรับบาดเจ็บกระดูกและข้อ หกล้ม ข้อแพลง หรือปวดข้อบวมรุนแรง' },
  PHY: { code: 'PHY', name: 'กายภาพบำบัด', urgent: false, note: 'สำหรับฟื้นฟูการเคลื่อนไหว ปวดกล้ามเนื้อ/ข้อเรื้อรัง อัมพฤกษ์ หรือหลังผ่าตัด' },
  THAI: { code: 'THAI', name: 'แพทย์แผนไทย', urgent: false, note: 'สำหรับนวดเพื่อการรักษา ประคบสมุนไพร ยาสมุนไพร หรือดูแลหลังคลอดแผนไทย' },
  MED: { code: 'MED', name: 'อายุรกรรม', urgent: false, note: 'สำหรับตรวจรักษาโรคทั่วไปในผู้ใหญ่ อาการไข้ ไอ ปวดท้อง ผื่น หรือโรคประจำตัว' }
};

const defaultVisitQuizTree = {
  symptoms: {
    question: 'วันนี้ท่านมีอาการอะไรมา?',
    choices: [
      { label: 'มีไข้ ไอ น้ำมูก เจ็บคอ ปวดศีรษะ หรือเวียนศีรษะ', short: 'ไข้/ไอ/เจ็บคอ/ปวดศีรษะ', next: 'generalCheck' },
      { label: 'ปวดท้อง ท้องเสีย คลื่นไส้ อาเจียน หรือผื่นคัน', short: 'ปวดท้อง/ท้องเสีย/ผื่นคัน', next: 'abdominalCheck' },
      { label: 'ปวดฟัน เหงือกบวม ฟันผุ อุดฟัน ถอนฟัน หรือขูดหินปูน', short: 'ฟัน/เหงือก/ช่องปาก', next: 'dentalDetail' },
      { label: 'ปวดกล้ามเนื้อ ปวดหลัง ปวดข้อ ข้อติด หรือบาดเจ็บกระดูก', short: 'กล้ามเนื้อ/กระดูก/ข้อ', next: 'musculoBranch' },
      { label: 'ปวดหู หูอื้อ ไซนัส เสียงแหบ หรือสิ่งแปลกปลอมเข้าหู/จมูก/คอ', short: 'หู คอ จมูก', next: 'entDetail' },
      { label: 'ตั้งครรภ์ ฝากครรภ์ ดูแลหลังคลอด หรืออาการทางนรีเวช/ประจำเดือน', short: 'ตั้งครรภ์/สุขภาพสตรี', next: 'womenBranch' },
      { label: 'นวดไทย ประคบสมุนไพร ยาสมุนไพร หรือทำกายภาพบำบัดฟื้นฟูร่างกาย', short: 'กายภาพ/แพทย์แผนไทย', next: 'rehabTraditionalBranch' },
      { label: 'มาติดตามโรคประจำตัว รับยา ฉีดวัคซีน หรือตรวจสุขภาพ', short: 'ติดตามอาการ/รับยา/วัคซีน', next: 'medFollowup' },
      { label: 'มีอาการอื่น ๆ หรือยังไม่แน่ใจ', short: 'อาการอื่น/ยังไม่แน่ใจ', next: 'clarifyUnsure' },
      { label: 'อาการฉุกเฉิน: เจ็บหน้าอกรุนแรง หายใจลำบากมาก หมดสติ ชัก เลือดออกมาก หรืออ่อนแรงฉับพลัน', short: 'อาการฉุกเฉินวิกฤต', next: 'ER', urgent: true },
      { label: 'ประสบอุบัติเหตุ หกล้ม ถูกของมีคมบาด แผลถลอก ไฟไหม้/น้ำร้อนลวก หรือสัตว์กัด/ต่อย', short: 'อุบัติเหตุ/บาดแผล/สัตว์กัด', next: 'accidentDetail' }
    ]
  },
  generalCheck: {
    question: 'ผู้ที่มีอาการอยู่ในกลุ่มอายุใด และมีอาการเด่นเพิ่มเติมหรือไม่?',
    choices: [
      { label: 'เด็ก (อายุต่ำกว่า 15 ปี)', short: 'เด็ก (<15 ปี)', next: 'pedDetail' },
      { label: 'ผู้ใหญ่ — เด่นที่ปวดหู หูอื้อ ปวดไซนัส หรือเสียงแหบนาน', short: 'ผู้ใหญ่/เด่นทางหู คอ จมูก', next: 'entDetail' },
      { label: 'ผู้ใหญ่ — มีไข้ ไอ เจ็บคอ ปวดศีรษะ หรือเวียนศีรษะทั่วไป', short: 'ผู้ใหญ่/อาการทั่วไป', next: 'medSeverity' }
    ]
  },
  abdominalCheck: {
    question: 'ผู้ที่มีอาการอยู่ในกลุ่มใด?',
    choices: [
      { label: 'เด็ก (อายุต่ำกว่า 15 ปี)', short: 'เด็ก (<15 ปี)', next: 'pedDetail' },
      { label: 'ผู้หญิงที่กำลังตั้งครรภ์ หรือมีอาการปวดท้องน้อย/ประจำเดือนผิดปกติร่วมด้วย', short: 'เกี่ยวข้องกับครรภ์/นรีเวช', next: 'womenBranch' },
      { label: 'ผู้ใหญ่ทั่วไป (ปวดท้อง ท้องเสีย คลื่นไส้ หรือผื่นคัน)', short: 'ผู้ใหญ่ทั่วไป', next: 'medSeverity' }
    ]
  },
  pedDetail: {
    question: 'น้องมีอาการซึมมาก หอบเหนื่อยมาก หรือไข้สูงจนชักหรือไม่?',
    choices: [
      { label: 'ใช่ มีอาการซึมมาก หอบเหนื่อยมาก หรือชัก', short: 'เด็กอาการฉุกเฉิน', next: 'ER', urgent: true },
      { label: 'ไม่มีอาการข้างต้น ต้องการพบกุมารแพทย์', short: 'ไม่มีอาการฉุกเฉินในเด็ก', next: 'PED' }
    ]
  },
  medSeverity: {
    question: 'อาการขณะนี้รุนแรงมาก เช่น หอบเหนื่อยมาก ปวดท้องรุนแรง หรืออาเจียนไม่หยุดหรือไม่?',
    choices: [
      { label: 'ใช่ อาการรุนแรงมาก ทนไม่ไหว', short: 'อาการรุนแรงมาก', next: 'ER', urgent: true },
      { label: 'ไม่รุนแรง ต้องการพบแพทย์ตรวจรักษา', short: 'อาการทั่วไป', next: 'MED' }
    ]
  },
  medFollowup: {
    question: 'ท่านมาติดตามอาการหรือรับบริการต่อเนื่องด้านใด?',
    choices: [
      { label: 'เบาหวาน ความดัน ไขมัน หัวใจ หอบหืด หรือโรคอายุรกรรมทั่วไป', short: 'โรคประจำตัว/อายุรกรรม', next: 'MED' },
      { label: 'เด็กมาฉีดวัคซีน ตรวจพัฒนาการ หรือติดตามอาการเด็ก (<15 ปี)', short: 'ติดตามอาการเด็ก/วัคซีน', next: 'PED' },
      { label: 'ตรวจครรภ์ / ฝากครรภ์ต่อเนื่อง', short: 'ฝากครรภ์ต่อเนื่อง', next: 'ancCheck' },
      { label: 'ทำกายภาพบำบัดต่อเนื่อง / ฟื้นฟูร่างกาย', short: 'กายภาพบำบัดต่อเนื่อง', next: 'PHY' },
      { label: 'ติดตามการรักษาแพทย์แผนไทย / รับยาสมุนไพร', short: 'แพทย์แผนไทยต่อเนื่อง', next: 'THAI' },
      { label: 'ทำฟันต่อเนื่อง (อุด ถอน ขูดหินปูน ตรวจฟัน)', short: 'ทันตกรรมต่อเนื่อง', next: 'DEN' }
    ]
  },
  dentalDetail: {
    question: 'อาการทางฟันหรือช่องปากของท่านเป็นแบบใด?',
    choices: [
      { label: 'หน้าบวมมากจนกลืนลำบาก อ้าปากไม่ได้ หรือเลือดออกในช่องปากไม่หยุด', short: 'ช่องปากฉุกเฉิน', next: 'ER', urgent: true },
      { label: 'ปวดฟัน เสียวฟัน ฟันผุ หรือต้องการอุดฟัน', short: 'ปวดฟัน/ฟันผุ/อุดฟัน', next: 'DEN' },
      { label: 'เหงือกบวม ฟันโยก ต้องการถอนฟัน หรือผ่าฟันคุด', short: 'เหงือกบวม/ถอนฟัน', next: 'DEN' },
      { label: 'ขูดหินปูน ตรวจสุขภาพช่องปาก หรือทำฟันปลอม', short: 'ขูดหินปูน/ตรวจช่องปาก', next: 'DEN' }
    ]
  },
  womenBranch: {
    question: 'ท่านมารับบริการด้านใด?',
    choices: [
      { label: 'ตั้งครรภ์ — มาฝากครรภ์ครั้งแรก หรือตรวจครรภ์ตามปกติ', short: 'ฝากครรภ์/ตรวจครรภ์', next: 'ancCheck' },
      { label: 'ตั้งครรภ์ — มีเลือดออก ปวดท้องรุนแรง น้ำเดิน หรือลูกดิ้นน้อยลง', short: 'ตั้งครรภ์อาการฉุกเฉิน', next: 'ER', urgent: true },
      { label: 'ดูแลหลังคลอดด้วยแพทย์แผนไทย (ทับหม้อเกลือ / ประคบสมุนไพร)', short: 'ดูแลหลังคลอดแผนไทย', next: 'THAI' },
      { label: 'ไม่ได้ตั้งครรภ์ — ปวดท้องน้อย ประจำเดือนผิดปกติ ตกขาว หรือตรวจภายใน', short: 'อาการทางนรีเวช', next: 'OBG' }
    ]
  },
  ancCheck: {
    question: 'ขณะนี้มีอาการผิดปกติ เช่น เลือดออกช่องคลอด ปวดท้องเกร็งมาก หรือน้ำเดินหรือไม่?',
    choices: [
      { label: 'ใช่ มีเลือดออก ปวดท้องมาก หรือน้ำเดิน', short: 'ครรภ์มีอาการผิดปกติเร่งด่วน', next: 'ER', urgent: true },
      { label: 'ไม่มีอาการผิดปกติ มาฝากครรภ์ตามปกติ', short: 'ฝากครรภ์ปกติ', next: 'ANC' }
    ]
  },
  musculoBranch: {
    question: 'อาการปวดกล้ามเนื้อ กระดูก หรือข้อ เกิดจากสาเหตุใด?',
    choices: [
      { label: 'เพิ่งเกิดอุบัติเหตุ หกล้ม กระแทก ข้อพลิก หรือสงสัยกระดูกหัก/เคลื่อน', short: 'บาดเจ็บ/อุบัติเหตุ', next: 'injuryDetail' },
      { label: 'ปวดข้อบวมแดงมาก มีไข้ร่วมด้วย หรือเดินลงน้ำหนักไม่ได้เลย', short: 'ข้อบวมรุนแรง/ลงน้ำหนักไม่ได้', next: 'ORT' },
      { label: 'ปวดเมื่อยเรื้อรัง ข้อติด กล้ามเนื้อตึง อัมพฤกษ์ หรือต้องการฟื้นฟูร่างกาย', short: 'ปวดเรื้อรัง/ฟื้นฟู', next: 'rehabTraditionalBranch' }
    ]
  },
  injuryDetail: {
    question: 'ลักษณะการบาดเจ็บเป็นอย่างไร?',
    choices: [
      { label: 'เลือดออกมาก แผลลึก กระดูกผิดรูป หรือศีรษะกระแทกรุนแรง', short: 'บาดเจ็บรุนแรง', next: 'ER', urgent: true },
      { label: 'ปวดบวมบริเวณกระดูกหรือข้อ ข้อแพลง บาดเจ็บไม่รุนแรง', short: 'บาดเจ็บกระดูก/ข้อไม่รุนแรง', next: 'ORT' }
    ]
  },
  accidentDetail: {
    question: 'อุบัติเหตุที่เกิดขึ้นมีลักษณะหรือความรุนแรงแบบใด?',
    choices: [
      { label: 'เลือดออกมาก แผลลึก หมดสติ ศีรษะกระแทกรุนแรง กระดูกผิดรูป หรือหายใจลำบาก', short: 'อุบัติเหตุรุนแรง/ฉุกเฉิน', next: 'ER', urgent: true },
      { label: 'หกล้ม กระแทก ข้อพลิก ข้อแพลง หรือสงสัยกระดูกหัก/เคลื่อน (ไม่มีแผลเลือดออกมาก)', short: 'บาดเจ็บกระดูก/ข้อจากอุบัติเหตุ', next: 'ORT' },
      { label: 'แผลมีดบาด แผลถลอก แผลไฟไหม้/น้ำร้อนลวก หรือถูกสัตว์กัด/แมลงต่อย (ไม่รุนแรง)', short: 'ทำแผล/สัตว์กัด/ไฟไหม้ไม่รุนแรง', next: 'ER' },
      { label: 'มาล้างแผลต่อเนื่อง ตัดไหม หรือฉีดวัคซีนบาดทะยัก/พิษสุนัขบ้าตามนัด', short: 'ล้างแผลต่อเนื่อง/ฉีดวัคซีน', next: 'ER' }
    ]
  },
  rehabTraditionalBranch: {
    question: 'ท่านต้องการแนวทางการดูแลรักษาแบบใด?',
    choices: [
      { label: 'กายภาพบำบัด — ฟื้นฟูการเคลื่อนไหว อัมพฤกษ์/อัมพาต ปวดคอ บ่า หลัง เข่า หรือหลังผ่าตัด', short: 'กายภาพบำบัด', next: 'PHY' },
      { label: 'แพทย์แผนไทย — นวดเพื่อการรักษา ประคบสมุนไพร อบไอน้ำ ยาสมุนไพร หรือดูแลหลังคลอด', short: 'แพทย์แผนไทย', next: 'THAI' },
      { label: 'ต้องการให้แพทย์ตรวจวินิจฉัยกระดูกและข้อก่อน', short: 'ตรวจกระดูกและข้อ', next: 'ORT' }
    ]
  },
  entDetail: {
    question: 'อาการเกี่ยวกับ หู คอ จมูก ของท่านคือข้อใด?',
    choices: [
      { label: 'หายใจลำบากมาก หรือเลือดกำเดาไหลไม่หยุดปริมาณมาก', short: 'ทางเดินหายใจ/เลือดกำเดาฉุกเฉิน', next: 'ER', urgent: true },
      { label: 'ปวดหู หูอื้อ มีน้ำไหลจากหู หรือสิ่งแปลกปลอมเข้าหู', short: 'อาการทางหู', next: 'ENT' },
      { label: 'คัดจมูกเรื้อรัง ไซนัส เลือดกำเดา หรือสิ่งแปลกปลอมเข้าจมูก', short: 'อาการทางจมูก/ไซนัส', next: 'ENT' },
      { label: 'เสียงแหบนาน กลืนติด ก้างติดคอ หรือต่อมทอนซิลโต', short: 'อาการทางลำคอ', next: 'ENT' }
    ]
  },
  clarifyUnsure: {
    question: 'อาการที่รบกวนท่านมากที่สุดเกี่ยวข้องกับส่วนใดของร่างกาย?',
    choices: [
      { label: 'อาการในเด็กอายุต่ำกว่า 15 ปี', short: 'เด็ก (<15 ปี)', next: 'pedDetail' },
      { label: 'ไข้ อ่อนเพลีย ปวดหัว ปวดท้อง ผื่น หรืออาการภายในทั่วไป', short: 'อาการทั่วไป/อายุรกรรม', next: 'medSeverity' },
      { label: 'ฟัน เหงือก หรือช่องปาก', short: 'ช่องปาก/ฟัน', next: 'dentalDetail' },
      { label: 'หู จมูก ไซนัส หรือลำคอ', short: 'หู คอ จมูก', next: 'entDetail' },
      { label: 'กล้ามเนื้อ หลัง แขน ขา ข้อ หรือกระดูก', short: 'กล้ามเนื้อ/กระดูก/ข้อ', next: 'musculoBranch' },
      { label: 'การตั้งครรภ์ หรือสุขภาพสตรี', short: 'ครรภ์/สตรี', next: 'womenBranch' },
      { label: 'ต้องการนวดไทย สมุนไพร หรือทำกายภาพบำบัด', short: 'กายภาพ/แพทย์แผนไทย', next: 'rehabTraditionalBranch' }
    ]
  },
  // คำถามเริ่มต้นเฉพาะสำหรับ "ตู้หน้าแผนก" แต่ละแผนก
  dept_DEN: {
    question: 'วันนี้มารับบริการทันตกรรมเรื่องใด?',
    choices: [
      { label: 'ปวดฟัน เสียวฟัน ฟันผุ หรือต้องการอุดฟัน', short: 'ปวดฟัน/ฟันผุ/อุดฟัน', next: 'DEN' },
      { label: 'เหงือกบวม ฟันโยก ต้องการถอนฟัน หรือผ่าฟันคุด', short: 'เหงือกบวม/ถอนฟัน', next: 'DEN' },
      { label: 'ขูดหินปูน ตรวจสุขภาพช่องปาก หรือทำฟันปลอม', short: 'ขูดหินปูน/ตรวจช่องปาก', next: 'DEN' },
      { label: 'ติดตามการรักษาทันตกรรมต่อเนื่อง', short: 'ทันตกรรมต่อเนื่อง', next: 'DEN' },
      { label: 'หน้าบวมมากจนกลืนลำบาก อ้าปากไม่ได้ หรือเลือดออกในช่องปากไม่หยุด', short: 'ช่องปากฉุกเฉิน', next: 'ER', urgent: true }
    ]
  },
  dept_ANC: {
    question: 'วันนี้มาฝากครรภ์เรื่องใด?',
    choices: [
      { label: 'มาฝากครรภ์ครั้งแรก', short: 'ฝากครรภ์ครั้งแรก', next: 'ancCheck' },
      { label: 'มาตรวจครรภ์ต่อเนื่องตามปกติ', short: 'ตรวจครรภ์ต่อเนื่อง', next: 'ancCheck' },
      { label: 'ปรึกษาอาการระหว่างตั้งครรภ์ (อาการไม่รุนแรง)', short: 'ปรึกษาอาการตั้งครรภ์', next: 'ancCheck' },
      { label: 'มีเลือดออก ปวดท้องเกร็งรุนแรง น้ำเดิน หรือลูกดิ้นน้อยลง', short: 'ตั้งครรภ์อาการฉุกเฉิน', next: 'ER', urgent: true }
    ]
  },
  dept_PHY: {
    question: 'วันนี้มารับบริการกายภาพบำบัดด้านใด?',
    choices: [
      { label: 'ฟื้นฟูการเคลื่อนไหว อัมพฤกษ์/อัมพาต หรือหลังผ่าตัด', short: 'ฟื้นฟู/อัมพฤกษ์/หลังผ่าตัด', next: 'PHY' },
      { label: 'ปวดคอ บ่า ไหล่ หลัง เข่า หรือข้อติดเรื้อรัง', short: 'ปวดกล้ามเนื้อ/ข้อเรื้อรัง', next: 'PHY' },
      { label: 'ทำกายภาพบำบัดต่อเนื่องตามแผนการรักษา', short: 'กายภาพบำบัดต่อเนื่อง', next: 'PHY' },
      { label: 'บาดเจ็บกล้ามเนื้อหรือข้อจากการออกกำลังกาย/ทำงาน', short: 'บาดเจ็บกล้ามเนื้อ/ข้อ', next: 'PHY' }
    ]
  },
  dept_THAI: {
    question: 'วันนี้มารับบริการแพทย์แผนไทยด้านใด?',
    choices: [
      { label: 'นวดเพื่อการรักษาและฟื้นฟูสุขภาพ', short: 'นวดเพื่อการรักษา', next: 'THAI' },
      { label: 'ประคบสมุนไพร หรืออบไอน้ำสมุนไพร', short: 'ประคบ/อบสมุนไพร', next: 'THAI' },
      { label: 'ดูแลมารดาหลังคลอด (ทับหม้อเกลือ / ประคบสมุนไพร)', short: 'ดูแลหลังคลอดแผนไทย', next: 'THAI' },
      { label: 'รับยาสมุนไพร หรือปรึกษาแพทย์แผนไทย', short: 'ยาสมุนไพร/ปรึกษา', next: 'THAI' }
    ]
  },
  dept_MED: {
    question: 'วันนี้มาพบแพทย์อายุรกรรมด้วยอาการใด?',
    choices: [
      { label: 'มีไข้ ไอ น้ำมูก เจ็บคอ ปวดศีรษะ หรือเวียนศีรษะ', short: 'ไข้/ไอ/เจ็บคอ/ปวดศีรษะ', next: 'medSeverity' },
      { label: 'ปวดท้อง ท้องเสีย คลื่นไส้ อาเจียน หรือผื่นคัน', short: 'ปวดท้อง/ท้องเสีย/ผื่นคัน', next: 'medSeverity' },
      { label: 'ติดตามโรคประจำตัว (เบาหวาน ความดัน ไขมัน หัวใจ) หรือรับยา', short: 'โรคประจำตัว/รับยา', next: 'MED' },
      { label: 'ตรวจสุขภาพ หรือปรึกษาอาการทั่วไป', short: 'ตรวจสุขภาพ/ปรึกษาทั่วไป', next: 'MED' },
      { label: 'เจ็บหน้าอกรุนแรง หายใจลำบากมาก หมดสติ ชัก หรืออ่อนแรงฉับพลัน', short: 'อาการฉุกเฉินวิกฤต', next: 'ER', urgent: true }
    ]
  },
  dept_PED: {
    question: 'วันนี้น้องมาตรวจกุมารเวชกรรมเรื่องใด?',
    choices: [
      { label: 'มีไข้ ไอ น้ำมูก เจ็บคอ ปวดท้อง หรือผื่น', short: 'ไข้/ไอ/ปวดท้อง/ผื่นในเด็ก', next: 'pedDetail' },
      { label: 'ฉีดวัคซีน ตรวจพัฒนาการ หรือตรวจสุขภาพเด็ก', short: 'วัคซีน/ตรวจสุขภาพเด็ก', next: 'PED' },
      { label: 'ติดตามอาการเดิมในเด็ก', short: 'ติดตามอาการเด็ก', next: 'PED' },
      { label: 'น้องซึมมาก หอบเหนื่อยมาก หรือไข้สูงจนชัก', short: 'เด็กอาการฉุกเฉิน', next: 'ER', urgent: true }
    ]
  },
  dept_ORT: {
    question: 'วันนี้มาตรวจกระดูกและข้อด้วยเรื่องใด?',
    choices: [
      { label: 'หกล้ม กระแทก ข้อแพลง หรือปวดบวมกระดูก/ข้อ', short: 'หกล้ม/ข้อแพลง/ปวดบวม', next: 'injuryDetail' },
      { label: 'ปวดข้อ ปวดหลัง ปวดเข่า หรือกระดูกเรื้อรัง', short: 'ปวดกระดูก/ข้อเรื้อรัง', next: 'ORT' },
      { label: 'ติดตามผลการรักษากระดูกและข้อ / ถอดเฝือก / ทำแผลกระดูก', short: 'ติดตามการรักษากระดูก', next: 'ORT' },
      { label: 'เลือดออกมาก แผลลึก หรือกระดูกผิดรูปรุนแรง', short: 'บาดเจ็บรุนแรง', next: 'ER', urgent: true }
    ]
  },
  dept_OBG: {
    question: 'วันนี้มารับบริการสูติ-นรีเวชเรื่องใด?',
    choices: [
      { label: 'ปวดท้องน้อย ประจำเดือนผิดปกติ หรือตกขาว', short: 'ปวดท้องน้อย/ประจำเดือน/ตกขาว', next: 'OBG' },
      { label: 'ตรวจภายใน ตรวจคัดกรองมะเร็งปากมดลูก หรือวางแผนครอบครัว', short: 'ตรวจภายใน/วางแผนครอบครัว', next: 'OBG' },
      { label: 'ติดตามผลการรักษาทางนรีเวช', short: 'ติดตามอาการนรีเวช', next: 'OBG' },
      { label: 'เลือดออกทางช่องคลอดปริมาณมาก หรือปวดท้องน้อยรุนแรงมาก', short: 'อาการนรีเวชฉุกเฉิน', next: 'ER', urgent: true }
    ]
  },
  dept_ENT: {
    question: 'วันนี้มาตรวจ หู คอ จมูก ด้วยอาการใด?',
    choices: [
      { label: 'ปวดหู หูอื้อ มีน้ำไหลจากหู หรือสิ่งแปลกปลอมเข้าหู', short: 'อาการทางหู', next: 'ENT' },
      { label: 'คัดจมูกเรื้อรัง ไซนัส เลือดกำเดา หรือสิ่งแปลกปลอมเข้าจมูก', short: 'อาการทางจมูก/ไซนัส', next: 'ENT' },
      { label: 'เสียงแหบนาน กลืนติด ก้างติดคอ หรือต่อมทอนซิลโต', short: 'อาการทางลำคอ', next: 'ENT' },
      { label: 'หายใจลำบากมาก หรือเลือดกำเดาไหลไม่หยุดปริมาณมาก', short: 'ทางเดินหายใจ/เลือดกำเดาฉุกเฉิน', next: 'ER', urgent: true }
    ]
  }
};
let visitQuizTree = { ...defaultVisitQuizTree };

let kioskDepartments = Object.values(visitQuizDestinations)
  .filter(item => item.code !== 'ER')
  .map(({ code, name }) => ({ code, name }));

function departmentNameOf(code) {
  return kioskDepartments.find(item => item.code === code)?.name || visitQuizDestinations[code]?.name || code;
}

function destinationOf(code) {
  if (visitQuizDestinations[code]) return visitQuizDestinations[code];
  const name = departmentNameOf(code);
  return { code, name, urgent: false, note: `สำหรับเข้ารับบริการที่แผนก${name}` };
}

function initialQuizNode() {
  if (currentKioskMode === 'department' && currentDepartmentCode) {
    const key = `dept_${currentDepartmentCode}`;
    if (visitQuizTree[key]) return key;
    return 'dept_CUSTOM';
  }
  return 'symptoms';
}

function quizNodeFor(key) {
  if (key === 'dept_CUSTOM') {
    const name = departmentNameOf(currentDepartmentCode);
    return {
      question: `วันนี้มารับบริการแผนก${name}เรื่องใด?`,
      choices: [
        { label: `มาตรวจอาการใหม่ / อาการทั่วไปของแผนก${name}`, short: `ตรวจอาการใหม่ (${name})`, next: currentDepartmentCode },
        { label: `มาติดตามอาการเดิม / รับบริการต่อเนื่อง`, short: `ติดตามอาการ (${name})`, next: currentDepartmentCode },
        { label: 'อาการรุนแรงฉุกเฉิน (หายใจลำบากมาก หมดสติ เลือดออกมาก)', short: 'อาการฉุกเฉินวิกฤต', next: 'ER', urgent: true }
      ]
    };
  }
  return visitQuizTree[key];
}

function applyKioskModeUi() {
  const isDept = currentKioskMode === 'department' && Boolean(currentDepartmentCode);
  const deptName = isDept ? departmentNameOf(currentDepartmentCode) : '';
  const headerLoc = $('#kioskHeaderLocation');
  if (headerLoc) headerLoc.textContent = isDept ? `Chatturat Hospital · ตู้หน้าแผนก${deptName}` : 'Chatturat Hospital · ตู้บริการห้องบัตร';
  const badge = $('#kioskModeBadge');
  if (badge) badge.textContent = isDept ? `ตู้หน้าแผนก · ${deptName}` : 'ตู้บริการห้องบัตร · คัดแยกทุกแผนก';
  const heading = $('#visitReasonHeading');
  if (heading) heading.textContent = isDept ? `รับหมายเลขคิวแผนก${deptName}` : 'คัดแยกแผนกที่ต้องรับบริการ';
  const lead = $('.visit-quiz-lead');
  if (lead) lead.textContent = isDept
    ? `ไม่พบนัดหมายของวันนี้ กดยืนยันด้านล่างเพื่อรับหมายเลขคิวแผนก${deptName}ได้ทันที`
    : 'ไม่พบนัดหมายของวันนี้ กรุณาตอบคำถามทีละข้อเพื่อให้ระบบช่วยหาแผนกที่เหมาะสม';
}

let visitQuizNode = initialQuizNode();
let visitQuizHistory = [];
let visitQuizResult = null;

function renderVisitQuizHistory() {
  const container = $('#visitQuizHistory');
  if (!visitQuizHistory.length) {
    container.hidden = true;
    container.replaceChildren();
    return;
  }
  container.hidden = false;
  container.replaceChildren(...visitQuizHistory.map((item, index) => {
    const chip = document.createElement('span');
    chip.className = 'visit-quiz-chip';
    const num = document.createElement('b');
    num.textContent = `${index + 1}.`;
    chip.append(num, ' ' + item.short);
    return chip;
  }));
}

function renderVisitQuiz() {
  renderVisitQuizHistory();
  if (visitQuizResult) {
    $('#visitQuizStep').hidden = true;
    $('#visitReasonForm').hidden = false;
    const isDirectDept = currentKioskMode === 'department' && Boolean(currentDepartmentCode) && visitQuizHistory.length === 0;
    const card = $('#visitDepartmentCard');
    card.classList.toggle('is-urgent', visitQuizResult.urgent);
    $('#visitDeptLabel').textContent = visitQuizResult.urgent ? '⚠ แจ้งเตือนอาการเร่งด่วน' : (isDirectDept ? 'ตู้บริการหน้าแผนก' : 'แผนกที่แนะนำ');
    $('#visitDeptName').textContent = visitQuizResult.name;
    $('#visitDeptNote').textContent = visitQuizResult.note;
    const summaryEl = $('#visitDeptSummary');
    summaryEl.hidden = visitQuizHistory.length === 0;
    summaryEl.textContent = visitQuizHistory.length ? ('คำตอบของท่าน: ' + visitQuizHistory.map(item => item.short).join(' → ')) : '';
    const restartBtn = $('#visitQuizRestart');
    if (restartBtn) restartBtn.hidden = isDirectDept;
    const submitBtn = $('#visitReasonForm button[type="submit"]');
    if (submitBtn) submitBtn.textContent = visitQuizResult.urgent ? 'บันทึกและแจ้งเจ้าหน้าที่ทันที' : 'ยืนยันและรับหมายเลขคิว';
    $('#visitReasonText').setCustomValidity('');
    return;
  }
  const node = quizNodeFor(visitQuizNode);
  $('#visitQuizStep').hidden = false;
  $('#visitReasonForm').hidden = true;
  $('#visitQuizProgress').textContent = currentKioskMode === 'department' && currentDepartmentCode
    ? `แผนก${departmentNameOf(currentDepartmentCode)} · คำถามที่ ${visitQuizHistory.length + 1}`
    : `คำถามที่ ${visitQuizHistory.length + 1}`;
  $('#visitQuizQuestion').textContent = node.question;
  $('#visitQuizBack').hidden = visitQuizHistory.length === 0;
  $('#visitQuizBack').textContent = '← ย้อนกลับไปข้อก่อนหน้า';
  const choicesEl = $('#visitQuizChoices');
  choicesEl.replaceChildren(...node.choices.map((choice, index) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'visit-quiz-choice' + (choice.urgent ? ' is-urgent' : '');
    button.dataset.quizNext = choice.next;
    button.dataset.quizIndex = String(index);
    const text = document.createElement('span');
    text.textContent = choice.label;
    const arrow = document.createElement('span');
    arrow.className = 'choice-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = choice.urgent ? '!' : '→';
    button.append(text, arrow);
    button.addEventListener('click', () => {
      visitQuizHistory.push({ node: visitQuizNode, label: choice.label, short: choice.short, next: choice.next });
      if (visitQuizTree[choice.next]) {
        visitQuizNode = choice.next;
        visitQuizResult = null;
      } else {
        visitQuizResult = destinationOf(choice.next);
      }
      renderVisitQuiz();
    });
    return button;
  }));
}

function resetVisitQuiz() {
  const isDept = currentKioskMode === 'department' && Boolean(currentDepartmentCode);
  visitQuizNode = initialQuizNode();
  visitQuizHistory = [];
  visitQuizResult = isDept ? destinationOf(currentDepartmentCode) : null;
  $('#visitReasonForm').reset();
  $('#visitReasonText').setCustomValidity('');
  applyKioskModeUi();
  renderVisitQuiz();
}

function startVisitQuiz(newlyRegistered) {
  $('#visitReasonNotice').textContent = newlyRegistered ? 'บันทึกประวัติลงทะเบียนเรียบร้อยแล้ว' : 'ตรวจสอบประวัติเรียบร้อยแล้ว';
  resetVisitQuiz();
}

$('#visitQuizBack').addEventListener('click', () => {
  if (!visitQuizHistory.length) { resetAll(); return; }
  const previous = visitQuizHistory.pop();
  visitQuizNode = previous.node;
  visitQuizResult = null;
  renderVisitQuiz();
});

$('#visitQuizRestart').addEventListener('click', () => {
  if (!visitQuizHistory.length) { resetVisitQuiz(); return; }
  const previous = visitQuizHistory.pop();
  visitQuizNode = previous.node;
  visitQuizResult = null;
  renderVisitQuiz();
});

$('#visitReasonForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!visitQuizResult) return;
  const input = $('#visitReasonText'), details = input.value.trim();
  const pathSummary = visitQuizHistory.map(item => item.short).join(' → ');
  const prefix = pathSummary
    ? `[แผนกแนะนำ: ${visitQuizResult.name} (${visitQuizResult.code})] ${pathSummary}`
    : `[รับคิวหน้าแผนก: ${visitQuizResult.name} (${visitQuizResult.code})]`;
  const reason = [prefix, details ? `เพิ่มเติม: ${details}` : ''].filter(Boolean).join(' · ').slice(0, 500);
  if (details.length > 200) {
    input.setCustomValidity('รายละเอียดเพิ่มเติมต้องไม่เกิน 200 ตัวอักษร');
    event.target.reportValidity();
    return;
  }
  const destination = visitQuizResult;
  guarded(event.target, async alive => {
    try {
      const result = await HospitalApi.saveVisitReason(activePatientId, reason, destination.urgent ? null : destination.code);
      if (!alive()) return;
      const body = $('#dbody');
      body.replaceChildren();
      if (destination.urgent) {
        $('#dtitle').textContent = '⚠ กรุณาติดต่อห้องฉุกเฉินทันที';
        body.textContent = `บันทึกข้อมูลเรียบร้อยแล้ว (แผนกที่แนะนำ: ${destination.name}) กรุณาแจ้งเจ้าหน้าที่ใกล้ตัวหรือตรงไปยังจุดฉุกเฉินทันทีโดยไม่ต้องรอคิว`;
      } else if (result.queueNumber && result.department) {
        $('#dtitle').textContent = 'ออกหมายเลขคิวเรียบร้อยแล้ว';
        const ticket = document.createElement('div');
        ticket.className = 'done-ticket';
        const deptLabel = document.createElement('span');
        deptLabel.className = 'done-ticket-dept';
        deptLabel.textContent = `แผนก ${result.department.name}`;
        const number = document.createElement('strong');
        number.className = 'done-ticket-number';
        number.textContent = result.queueNumber;
        const meta = document.createElement('small');
        meta.className = 'done-ticket-meta';
        meta.textContent = `แจ้งมาถึงแล้ว${result.time ? ` · เวลา ${result.time} น.` : ''} · กรุณารอเรียกคิวที่หน้าแผนก${result.department.name}`;
        ticket.append(deptLabel, number, meta);
        body.append(ticket);
      } else {
        $('#dtitle').textContent = `แผนกที่แนะนำ: ${destination.name}`;
        body.textContent = `บันทึกข้อมูลและผลคัดแยกเรียบร้อยแล้ว กรุณารอเจ้าหน้าที่ตรวจสอบและออกเลขคิวเข้าแผนก${destination.name} หากไม่ทราบทาง กรุณาสอบถามประชาสัมพันธ์ (ขณะนี้ยังไม่ออกเลขคิว)`;
      }
      show('done');
    } catch (error) { if (alive()) showMsg(error.code === 'KIOSK_DISABLED' ? 'ตู้ปิดให้บริการชั่วคราว' : 'ยังไม่สามารถส่งข้อมูลได้', error.message || 'กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่'); }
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
  } catch (error) { if (requestId === slotRequest && current === session) showMsg(error.code === 'KIOSK_DISABLED' ? 'ตู้ปิดให้บริการชั่วคราว' : 'จองบริการนี้ไม่ได้', error.message); }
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
        showMsg(error.code === 'KIOSK_DISABLED' ? 'ตู้ปิดให้บริการชั่วคราว' : 'จองคิวไม่สำเร็จ', error.message || 'กรุณาติดต่อเจ้าหน้าที่เพื่อรับคิว');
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
const fmtPhoneOrCid = d => d.length > 10 ? fmtCid(d) : fmtPhone(d);
const checkPhoneOrCid = d => {
  if (!d) return 'กรุณากรอกเบอร์โทรศัพท์ผู้ป่วย';
  if (d.length === 13 || /^0\d{8,9}$/.test(d)) return '';
  return 'กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก (ขึ้นต้นด้วย 0)';
};
maskInput($('#ph'), 13, fmtPhoneOrCid, checkPhoneOrCid);
maskInput($('#foundPhone'), 10, fmtPhone, d => (!d || /^0\d{8,9}$/.test(d)) ? '' : 'กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก (ขึ้นต้นด้วย 0)');
maskInput(citizenId, 13, fmtCid, checkCid);
document.querySelectorAll('[name="phone"]').forEach(element => {
  element.placeholder = '081-234-5678';
});
if (citizenId) citizenId.placeholder = '1-2345-67890-12-3';
$('#ph').placeholder = 'เช่น 081-234-5678';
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
  waiting: 'เครื่องอ่านบัตรพร้อมแล้ว · เสียบบัตรได้เลย',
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
  document.querySelectorAll('[data-card-summary]').forEach(box => {
    box.hidden = true;
    const rowsEl = box.querySelector('[data-card-summary-rows]');
    if (rowsEl) rowsEl.replaceChildren();
    else box.replaceChildren();
  });
  const phoneBox = $('#cardPhoneBox');
  if (phoneBox) phoneBox.hidden = true;
}
function makeCardIcon(type) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('card-row-icon');
  const paths = type === 'cid'
    ? ['M3 6a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z', 'M7 10h4', 'M7 14h10']
    : ['M12 21s-6-5.3-6-10a6 6 0 1 1 12 0c0 4.7-6 10-6 10z', 'M12 11a2 2 0 1 0 0-4 2 2 0 0 0 0 4z'];
  paths.forEach(d => {
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d);
    svg.append(path);
  });
  return svg;
}
function showCardSummary(card, screen) {
  if (!['new', 'old'].includes(screen) || !card) return;
  const box = document.querySelector(`#${screen} [data-card-summary]`);
  if (!box) return;
  const target = box.querySelector('[data-card-summary-rows]') || box;
  const c = cardToWebData(card);
  const titlePrefix = String(card?.th?.title || '').trim();
  const fullName = [titlePrefix + c.first, c.last].filter(Boolean).join(' ').trim();
  const cidFormatted = c.citizenId ? fmtCid(digitsOf(c.citizenId)) : '';
  const rows = [];
  if (fullName) rows.push(['name', 'ชื่อ-นามสกุล', fullName, true]);
  if (cidFormatted) rows.push(['cid', 'เลขบัตรประชาชน', cidFormatted, false]);
  if (c.addressDetail) rows.push(['address', 'ที่อยู่ตามบัตร', c.addressDetail, false]);
  if (!rows.length) { box.hidden = true; target.replaceChildren(); return; }
  target.replaceChildren(...rows.map(([field, label, val, strong]) => {
    const p = document.createElement('div');
    p.className = 'card-summary-row';
    p.dataset.field = field;
    if (field === 'name') {
      const v = document.createElement('strong');
      v.className = 'card-summary-val';
      v.textContent = val;
      const tag = document.createElement('span');
      tag.className = 'card-verified-tag';
      tag.textContent = 'ยืนยันจากบัตรประชาชน';
      p.append(v, tag);
      return p;
    }
    const k = document.createElement('span');
    k.className = 'card-summary-key';
    k.append(makeCardIcon(field), document.createTextNode(label));
    const v = document.createElement(strong ? 'strong' : 'span');
    v.className = 'card-summary-val';
    v.textContent = val;
    p.append(k, v);
    return p;
  }));
  box.hidden = false;
  const phoneBox = $('#cardPhoneBox');
  if (phoneBox && screen === 'old') phoneBox.hidden = !(found && foundFromCard);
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
      $('#ph').value = '';
      $('#ph').setCustomValidity('');
      await guarded($('#g'), alive => findAndShow(card.citizenId, alive, card));
    }
    if (s !== session) return;
    const activeScreen = document.querySelector('.screen.active')?.id;
    const hasPhoto = showCardPhoto(card.photo, activeScreen);
    showCardSummary(card, activeScreen);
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
      if (err.code === 'KIOSK_DISABLED') {
        showMsg('ตู้ปิดให้บริการชั่วคราว', err.message || 'ตู้เครื่องนี้ปิดให้บริการชั่วคราว กรุณาติดต่อเจ้าหน้าที่');
      } else {
        const titles = { 400: 'กรุณาตรวจข้อมูลที่กรอก', 401: 'กรุณายืนยันข้อมูลใหม่', 403: 'ยังไม่สามารถทำรายการนี้ได้', 409: 'พบข้อมูลซ้ำหรือรายการเปลี่ยนแปลง', 429: 'ทำรายการถี่เกินไป กรุณารอสักครู่', 502: 'เชื่อมต่อระบบไม่สำเร็จ', 503: 'ระบบยังไม่พร้อมให้บริการ' };
        const serverMessage = titles[err.status] && typeof err.message === 'string' ? err.message : 'ไม่สามารถดำเนินการได้ กรุณาลองใหม่หรือติดต่อเจ้าหน้าที่';
        const code = /^[A-Z][A-Z0-9_]{1,60}$/.test(err.code || '') ? err.code : err.status ? `HTTP_${err.status}` : 'CLIENT_ERROR';
        showMsg(titles[err.status] || 'ระบบขัดข้อง', `${serverMessage}\nรหัสข้อผิดพลาด: ${code}`);
      }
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
    const dups = await HospitalApi.findExisting(d);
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
    const registration = await HospitalApi.registerPatient(d);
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
let foundFromCard = false;
function clearFoundPatient() {
  found = null; foundFromCard = false; $('#found').hidden = true; $('#fname').textContent = '';
  $('#g').hidden = false;
  $('#yes').disabled = true; $('#yes').textContent = 'ยืนยันข้อมูลและเลือกนัด';
  $('#foundBookings').replaceChildren(); $('#foundBookingNotice').textContent = '';
  const gBack = $('#g button.ghost');
  if (gBack) gBack.setAttribute('data-go', 'home');
  const noBtn = $('#no');
  if (noBtn) { noBtn.removeAttribute('data-go'); noBtn.textContent = 'ไม่ใช่ท่าน'; }
  const fp = $('#foundPhone'); if (fp) { fp.value = ''; fp.setCustomValidity(''); }
  const phoneBox = $('#cardPhoneBox'); if (phoneBox) phoneBox.hidden = true;
  const statusEl = $('#phoneSaveStatus'); if (statusEl) { statusEl.hidden = true; statusEl.textContent = ''; }
}
function renderFoundBookings(rows) {
  const list = $('#foundBookings'); list.replaceChildren();
  $('#foundBookingNotice').textContent = rows.length ? `พบ ${rows.length} นัดหมายตั้งแต่วันนี้` : 'ไม่พบนัดหมายที่ยังรอรับบริการตั้งแต่วันนี้ หากมีใบนัดกรุณาติดต่อเจ้าหน้าที่';
  const statuses = { confirmed: 'จองแล้ว · ยังไม่ได้แจ้งมาถึง', checked_in: 'แจ้งมาถึงแล้ว', in_exam: 'เรียกคิวแล้ว / กำลังตรวจ', completed: 'รับบริการเสร็จแล้ว' };
  for (const row of rows) {
    const card = document.createElement('article'); card.className = 'booking-summary-card'; card.setAttribute('role', 'listitem');
    card.dataset.status = row.status || 'confirmed';
    const details = document.createElement('dl');
    const date = new Intl.DateTimeFormat('th-TH', { dateStyle: 'long', timeZone: 'Asia/Bangkok' }).format(new Date(row.date + 'T00:00:00+07:00'));
    const fields = [
      ['dept', 'แผนก', row.department],
      ['queue', 'เลขคิว', row.queueNumber],
      ['date', 'วันนัด', date],
      ['time', 'เวลานัด', row.time + ' น.'],
      ['status', 'สถานะ', statuses[row.status] || row.status],
      ['checkin', 'การเช็กอิน', ['in_exam', 'completed'].includes(row.status) ? 'ไม่ต้องแจ้งมาถึงซ้ำ หากต้องการความช่วยเหลือกรุณาติดต่อเจ้าหน้าที่' : row.alreadyCheckedIn ? 'แจ้งมาถึงไว้แล้ว' : !row.isToday ? 'ยังไม่ถึงวันนัด' : row.canCheckIn ? 'เช็กอินได้หลังยืนยันและเลือกนัด' : 'ยังไม่เปิดให้เช็กอิน กรุณาตรวจเวลานัดหรือติดต่อเจ้าหน้าที่']
    ];
    for (const [key, label, value] of fields) {
      const group = document.createElement('div'), term = document.createElement('dt'), description = document.createElement('dd');
      group.dataset.field = key;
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
  else if (hasNationalIdFormat(key)) { $('#f').elements.citizenId.value = key; $('#f').elements.citizenId.dispatchEvent(new Event('input', { bubbles: true })); }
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
  if (HospitalApi.mode !== 'mock' && !hasNationalIdFormat(key) && !/^0\d{8,9}$/.test(key)) {
    await openNewRegistration(key, null, current);
    if (current()) { $('#f').elements.citizenId.focus(); validateInlineForm($('#f')); }
    return;
  }
  let p;
  const cardData = card ? cardToWebData(card) : null;
  try { p = await HospitalApi.lookupPatient(key, cardData?.first ? { first: cardData.first, last: cardData.last } : null); }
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
  const bookings = await HospitalApi.getAppointments(p.patientId, 'upcoming');
  if (!current()) return;
  found = p;
  foundFromCard = Boolean(card);
  if (document.querySelector('.screen.active')?.id === 'home') show('old');
  const formattedPhone = found.phone ? fmtPhone(digitsOf(found.phone)) : '';
  $('#ph').value = formattedPhone;
  $('#ph').setCustomValidity('');
  const fp = $('#foundPhone');
  if (fp) { fp.value = formattedPhone; fp.setCustomValidity(''); }
  const phoneBox = $('#cardPhoneBox');
  if (phoneBox) phoneBox.hidden = !foundFromCard;
  $('#g').hidden = foundFromCard;
  const gBack = $('#g button.ghost'), noBtn = $('#no');
  if (foundFromCard) {
    if (gBack) gBack.removeAttribute('data-go');
    if (noBtn) { noBtn.setAttribute('data-go', 'home'); noBtn.textContent = '← ย้อนกลับ'; }
  } else {
    if (gBack) gBack.setAttribute('data-go', 'home');
    if (noBtn) { noBtn.removeAttribute('data-go'); noBtn.textContent = 'ไม่ใช่ท่าน'; }
  }
  $('#fname').textContent = found.name;
  renderFoundBookings(bookings);
  $('#yes').disabled = false;
  $('#yes').textContent = bookings.some(row => row.isToday) ? 'เช็กอินตามนัด' : 'รับคิววันนี้';
  $('#found').hidden = false;
}
async function savePatientPhoneIfChanged() {
  if (!found?.patientId) return true;
  const fp = $('#foundPhone');
  const raw = digitsOf(fp ? fp.value : $('#ph').value);
  if (raw === digitsOf(found.phone || '')) return true;
  if (raw && !/^0\d{8,9}$/.test(raw)) {
    if (fp) { fp.setCustomValidity('กรุณากรอกเบอร์โทรศัพท์ 9–10 หลัก (ขึ้นต้นด้วย 0)'); fp.reportValidity(); }
    return false;
  }
  const res = await HospitalApi.updatePatientPhone(found.patientId, raw);
  found.phone = res.phone || '';
  const formatted = found.phone ? fmtPhone(digitsOf(found.phone)) : '';
  $('#ph').value = formatted;
  if (fp) { fp.value = formatted; fp.setCustomValidity(''); }
  const statusEl = $('#phoneSaveStatus');
  if (statusEl) { statusEl.hidden = false; statusEl.textContent = found.phone ? 'บันทึกเบอร์โทรศัพท์เรียบร้อยแล้ว' : 'ล้างเบอร์โทรศัพท์เรียบร้อยแล้ว'; }
  return true;
}
$('#foundPhone')?.addEventListener('input', () => {
  $('#ph').value = $('#foundPhone').value;
  const statusEl = $('#phoneSaveStatus');
  if (statusEl) { statusEl.hidden = true; statusEl.textContent = ''; }
});
$('#savePhoneBtn')?.addEventListener('click', () => {
  if (!found?.patientId) return;
  guarded($('#found'), async alive => {
    try {
      const ok = await savePatientPhoneIfChanged();
      if (alive() && ok) {
        const statusEl = $('#phoneSaveStatus');
        if (statusEl && statusEl.hidden) { statusEl.hidden = false; statusEl.textContent = 'เบอร์โทรศัพท์เป็นปัจจุบันแล้ว'; }
      }
    } catch (error) {
      if (alive()) showMsg('บันทึกเบอร์โทรไม่สำเร็จ', error.message || 'กรุณาลองใหม่อีกครั้ง');
    }
  });
});
$('#g').addEventListener('submit', e => {
  e.preventDefault();
  if (!validateInlineForm(e.target)) return;
  guarded(e.target, alive => findAndShow(digitsOf($('#ph').value), alive));
});
$('#ph').addEventListener('input', () => {
  lookupRequest++;
  clearFoundPatient();
});

$('#no')?.addEventListener('click', () => {
  if (foundFromCard) { resetAll(); return; }
  lookupRequest++; clearFoundPatient(); $('#ph').value = ''; $('#ph').focus();
});
$('#yes')?.addEventListener('click', async () => {
  if (!found) return;
  try {
    if (!(await savePatientPhoneIfChanged())) return;
  } catch (error) {
    showMsg('บันทึกเบอร์โทรไม่สำเร็จ', error.message || 'กรุณาลองใหม่อีกครั้ง');
    return;
  }
  activePatientId = found.patientId ?? null;
  clearFoundPatient(); $('#g').reset();
  const current = session;
  try { await proceedPatient('old', () => current === session); }
  catch (error) { if (current === session) showMsg(error.code === 'KIOSK_DISABLED' ? 'ตู้ปิดให้บริการชั่วคราว' : 'ระบบขัดข้อง', error.message); }
});

/* ===== รีเซ็ตอัตโนมัติเมื่อไม่มีใครแตะจอ ===== */
const IDLE_MS = 60000;       // ไม่แตะจอนานเท่านี้ → รีเซ็ต
const DONE_IDLE_MS = 20000;  // หน้า "เสร็จสิ้น" มีข้อมูลส่วนตัว จึงรีเซ็ตเร็วกว่า
const WARN_SEC = 10;         // นับถอยหลังก่อนรีเซ็ตกี่วินาที

function resetAll() {
  session++;                                              // ยกเลิกงานที่ค้างอยู่
  appointmentConfirmAction = null;
  resetVisitQuiz(); $('#visitReasonNotice').textContent = '';
  lookupRequest++; clearFoundPatient();
  slotRequest++; bookingSchedule = null; $('#slotPanel').hidden = true;
  $('#appointmentList').replaceChildren();
  $('#fname').textContent = ''; $('#dtitle').textContent = ''; $('#dbody').textContent = '';
  dupResolve?.(null);
  ['#idle', '#dup', '#msg'].forEach(s => $(s).hidden = true);
  $('#f').reset(); initAddress(); $('#g').reset(); $('#found').hidden = true; found = null;
  $('#triageTitle').textContent = 'คัดกรองอาการเบื้องต้น';
  resetTriageResult();
  show('home');
}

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

initAddress();        // แสดงข้อมูลสำรองทันที
loadAddressData();    // แล้วโหลดข้อมูลทั้งประเทศมาแทน

/* ===== ตั้งค่าหน้าจอและประเภทตู้สำหรับเจ้าหน้าที่ (จำค่าไว้ใน browser ของเครื่องนี้) ===== */
const settingsModal = $('#settingsModal');
const settingsPinGate = $('#settingsPinGate');
const settingsControls = $('#settingsControls');
const settingsPinForm = $('#settingsPinForm');
const settingsPinInput = $('#settingsPinInput');
const settingsPinError = $('#settingsPinError');
const settingsNewPin = $('#settingsNewPin');
const settingsConfirmPin = $('#settingsConfirmPin');
const settingsNewPinError = $('#settingsNewPinError');
const settingsPinChangeDetails = $('#settingsPinChangeDetails');
const settingsDepartmentSelect = $('#settingsDepartment');
const settingsDepartmentWrap = $('#settingsDepartmentWrap');

const KIOSK_PIN_STORAGE_KEY = 'hospitalRegistration.settingsPinHash';
const DEFAULT_SETTINGS_PIN_HASH = '0013e9fa899c77dc20b504de4ef71531cfc606656866aec0ac6b576876ee7cd0';
let settingsUnlocked = false;
let settingsPinFailures = 0;
let settingsPinLockUntil = 0;

function sha256Fallback(text) {
  const bytes = new TextEncoder().encode(text);
  const k = [0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2];
  const h = [0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19];
  const bitLen = bytes.length * 8;
  const totalLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const buf = new Uint8Array(totalLen);
  buf.set(bytes); buf[bytes.length] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(totalLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(totalLen - 4, bitLen >>> 0, false);
  const w = new Uint32Array(64);
  const rotr = (v, n) => (v >>> n) | (v << (32 - n));
  for (let i = 0; i < totalLen; i += 64) {
    for (let j = 0; j < 16; j++) w[j] = view.getUint32(i + j * 4, false);
    for (let j = 16; j < 64; j++) {
      const s0 = rotr(w[j-15], 7) ^ rotr(w[j-15], 18) ^ (w[j-15] >>> 3);
      const s1 = rotr(w[j-2], 17) ^ rotr(w[j-2], 19) ^ (w[j-2] >>> 10);
      w[j] = (w[j-16] + s0 + w[j-7] + s1) >>> 0;
    }
    let [a,b,c,d,e,f,g,hh] = h;
    for (let j = 0; j < 64; j++) {
      const t1 = (hh + (rotr(e,6)^rotr(e,11)^rotr(e,25)) + ((e&f)^(~e&g)) + k[j] + w[j]) >>> 0;
      const t2 = ((rotr(a,2)^rotr(a,13)^rotr(a,22)) + ((a&b)^(a&c)^(b&c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0]=(h[0]+a)>>>0; h[1]=(h[1]+b)>>>0; h[2]=(h[2]+c)>>>0; h[3]=(h[3]+d)>>>0;
    h[4]=(h[4]+e)>>>0; h[5]=(h[5]+f)>>>0; h[6]=(h[6]+g)>>>0; h[7]=(h[7]+hh)>>>0;
  }
  return h.map(v => v.toString(16).padStart(8, '0')).join('');
}

async function hashSettingsPin(pin) {
  const payload = 'mediqueue-kiosk-pin-v1:' + String(pin);
  if (window.crypto?.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload));
    return [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256Fallback(payload);
}

function expectedSettingsPinHash() {
  const saved = readKioskSetting(KIOSK_PIN_STORAGE_KEY);
  if (/^[a-f0-9]{64}$/.test(saved)) return saved;
  if (/^[a-f0-9]{64}$/.test(serverKioskCfg.settingsPinHash || '')) return serverKioskCfg.settingsPinHash;
  return DEFAULT_SETTINGS_PIN_HASH;
}

function populateSettingsDepartments() {
  if (!settingsDepartmentSelect) return;
  const previous = settingsDepartmentSelect.value || currentDepartmentCode || kioskDepartments[0]?.code || '';
  settingsDepartmentSelect.replaceChildren(
    ...kioskDepartments.map(dept => new Option(`${dept.name} (${dept.code})`, dept.code))
  );
  if (kioskDepartments.some(dept => dept.code === previous)) settingsDepartmentSelect.value = previous;
}

function syncSettingsDepartmentVisibility() {
  const mode = document.querySelector('input[name="kioskModeChoice"]:checked')?.value;
  if (settingsDepartmentWrap) settingsDepartmentWrap.hidden = mode !== 'department';
}

document.querySelectorAll('input[name="kioskModeChoice"]').forEach(input => {
  input.addEventListener('change', syncSettingsDepartmentVisibility);
});

let lastKioskConfigSync = 0;
async function hydrateKioskDepartments(force = false) {
  if (HospitalApi.mode === 'mock') { populateSettingsDepartments(); applyKioskModeUi(); return; }
  if (!force && Date.now() - lastKioskConfigSync < 15000) return;
  lastKioskConfigSync = Date.now();
  try {
    const cfg = await HospitalApi.getConfig();
    if (Array.isArray(cfg?.allDepartments) && cfg.allDepartments.length) {
      const merged = new Map();
      for (const item of cfg.allDepartments) merged.set(item.code, { code: item.code, name: item.name });
      for (const item of kioskDepartments) if (!merged.has(item.code)) merged.set(item.code, item);
      kioskDepartments = [...merged.values()];
    }
    if (cfg?.visitQuiz && typeof cfg.visitQuiz === 'object' && cfg.visitQuiz.symptoms) {
      visitQuizTree = cfg.visitQuiz;
    } else if (cfg && Object.prototype.hasOwnProperty.call(cfg, 'visitQuiz')) {
      visitQuizTree = { ...defaultVisitQuizTree };
    }
  } catch { /* fallback to built-in hospital departments & quiz */ }
  populateSettingsDepartments();
  applyKioskModeUi();
}

populateSettingsDepartments();
applyKioskModeUi();
void hydrateKioskDepartments(true);

function lockSettingsModal() {
  settingsUnlocked = false;
  if (settingsPinGate) settingsPinGate.hidden = false;
  if (settingsControls) settingsControls.hidden = true;
  if (settingsPinInput) settingsPinInput.value = '';
  if (settingsPinError) settingsPinError.textContent = '';
  if (settingsNewPin) settingsNewPin.value = '';
  if (settingsConfirmPin) settingsConfirmPin.value = '';
  if (settingsNewPinError) settingsNewPinError.textContent = '';
  if (settingsPinChangeDetails) settingsPinChangeDetails.open = false;
}

function unlockSettingsModal() {
  settingsUnlocked = true;
  settingsPinFailures = 0;
  populateSettingsDepartments();
  document.querySelector(`input[name="kioskModeChoice"][value="${currentKioskMode}"]`).checked = true;
  if (currentDepartmentCode && kioskDepartments.some(item => item.code === currentDepartmentCode)) {
    settingsDepartmentSelect.value = currentDepartmentCode;
  }
  syncSettingsDepartmentVisibility();
  document.querySelector(`input[name="layoutChoice"][value="${currentLayout}"]`).checked = true;
  const themeRadio = document.querySelector(`input[name="themeChoice"][value="${currentTheme}"]`);
  if (themeRadio) themeRadio.checked = true;
  if (settingsPinGate) settingsPinGate.hidden = true;
  if (settingsControls) settingsControls.hidden = false;
  $('#settingsCancel').focus();
}

function closeSettings() {
  lockSettingsModal();
  settingsModal.hidden = true;
  $('#settingsOpen').focus();
}

$('#settingsOpen').addEventListener('click', () => {
  lockSettingsModal();
  settingsModal.hidden = false;
  settingsPinInput?.focus();
});
$('#settingsPinCancel')?.addEventListener('click', closeSettings);
$('#settingsCancel').addEventListener('click', closeSettings);
settingsModal.addEventListener('click', event => {
  if (event.target === settingsModal) closeSettings();
});
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && !settingsModal.hidden) closeSettings();
});

$('#settingsPinKeypad')?.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button || !settingsPinInput) return;
  settingsPinError.textContent = '';
  if (button.dataset.pinDigit !== undefined) {
    if (settingsPinInput.value.length < 8) settingsPinInput.value += button.dataset.pinDigit;
  } else if (button.dataset.pinAction === 'back') {
    settingsPinInput.value = settingsPinInput.value.slice(0, -1);
  } else if (button.dataset.pinAction === 'clear') {
    settingsPinInput.value = '';
  }
  settingsPinInput.focus();
});

settingsPinInput?.addEventListener('input', () => {
  settingsPinInput.value = settingsPinInput.value.replace(/\D/g, '').slice(0, 8);
  settingsPinError.textContent = '';
});

settingsPinForm?.addEventListener('submit', async event => {
  event.preventDefault();
  const now = Date.now();
  if (now < settingsPinLockUntil) {
    const left = Math.ceil((settingsPinLockUntil - now) / 1000);
    settingsPinError.textContent = `กรอกรหัสผิดหลายครั้ง กรุณารอ ${left} วินาที`;
    return;
  }
  const entered = digitsOf(settingsPinInput.value);
  if (entered.length < 4) {
    settingsPinError.textContent = 'กรุณากรอกรหัสผ่านอย่างน้อย 4 หลัก';
    settingsPinInput.focus();
    return;
  }
  const digest = await hashSettingsPin(entered);
  if (digest !== expectedSettingsPinHash()) {
    settingsPinFailures += 1;
    settingsPinInput.value = '';
    if (settingsPinFailures >= 5) {
      settingsPinLockUntil = Date.now() + 10000;
      settingsPinFailures = 0;
      settingsPinError.textContent = 'กรอกรหัสผิดครบ 5 ครั้ง กรุณารอ 10 วินาที';
    } else {
      settingsPinError.textContent = 'รหัสผ่านไม่ถูกต้อง';
    }
    settingsPinInput.focus();
    return;
  }
  unlockSettingsModal();
});

$('#settingsSave').addEventListener('click', async () => {
  if (!settingsUnlocked) return;
  const selectedLayout = document.querySelector('input[name="layoutChoice"]:checked')?.value;
  const selectedTheme = document.querySelector('input[name="themeChoice"]:checked')?.value || currentTheme;
  const selectedMode = document.querySelector('input[name="kioskModeChoice"]:checked')?.value;
  const selectedDept = validDeptCode(settingsDepartmentSelect?.value || '');
  if (!validLayouts.has(selectedLayout) || !validKioskModes.has(selectedMode) || !validThemes.has(selectedTheme)) return;
  if (selectedMode === 'department' && !selectedDept) {
    showMsg('กรุณาเลือกแผนก', 'กรุณาเลือกแผนกที่ตั้งตู้ Kiosk เครื่องนี้');
    return;
  }
  const newPin = digitsOf(settingsNewPin?.value || '');
  const confirmPin = digitsOf(settingsConfirmPin?.value || '');
  if (settingsNewPinError) settingsNewPinError.textContent = '';
  let nextPinHash = null;
  if (newPin || confirmPin) {
    if (!/^\d{4,8}$/.test(newPin)) {
      if (settingsNewPinError) settingsNewPinError.textContent = 'รหัสผ่านใหม่ต้องเป็นตัวเลข 4–8 หลัก';
      settingsNewPin?.focus();
      return;
    }
    if (newPin !== confirmPin) {
      if (settingsNewPinError) settingsNewPinError.textContent = 'รหัสผ่านใหม่ทั้งสองช่องไม่ตรงกัน';
      settingsConfirmPin?.focus();
      return;
    }
    nextPinHash = await hashSettingsPin(newPin);
  }
  try {
    localStorage.setItem(LAYOUT_STORAGE_KEY, selectedLayout);
    localStorage.setItem(THEME_STORAGE_KEY, selectedTheme);
    localStorage.setItem(KIOSK_MODE_STORAGE_KEY, selectedMode);
    localStorage.setItem(KIOSK_DEPT_STORAGE_KEY, selectedMode === 'department' ? selectedDept : '');
    if (nextPinHash) localStorage.setItem(KIOSK_PIN_STORAGE_KEY, nextPinHash);
  } catch {
    showMsg('บันทึกการตั้งค่าไม่ได้', 'กรุณาเปิดเว็บผ่านเครื่องเซิร์ฟเวอร์ภายในเครื่อง แล้วลองอีกครั้ง');
    return;
  }
  currentLayout = selectedLayout;
  currentTheme = selectedTheme;
  currentKioskMode = selectedMode;
  currentDepartmentCode = selectedMode === 'department' ? selectedDept : '';
  applyLayout(selectedLayout);
  applyTheme(selectedTheme);
  applyKioskModeUi();
  const url = new URL(location.href);
  for (const param of ['layout', 'theme', 'kioskMode', 'department']) url.searchParams.delete(param);
  history.replaceState(null, '', url);
  closeSettings();
});

// Start listening on the insert-card welcome screen only after UI state exists.
syncCardWatch('home');
