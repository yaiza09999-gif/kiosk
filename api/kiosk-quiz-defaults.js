// Default Kiosk symptom screening quiz tree and strict validator.
// Stored in system_settings under key 'kiosk_visit_quiz' when customized by an admin.

export const KIOSK_QUIZ_SETTING_KEY = 'kiosk_visit_quiz';

export const DEFAULT_KIOSK_QUIZ = Object.freeze({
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
});

const NODE_KEY_RE = /^[A-Za-z0-9_-]{1,40}$/;

export function validateKioskQuizTree(raw, validDeptCodes = []) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { error: 'รูปแบบชุดคำถามไม่ถูกต้อง' };
  }
  const keys = Object.keys(raw);
  if (!keys.length || keys.length > 50) {
    return { error: 'จำนวนชุดคำถามต้องอยู่ระหว่าง 1 ถึง 50 ชุด' };
  }
  if (!Object.prototype.hasOwnProperty.call(raw, 'symptoms')) {
    return { error: 'ต้องมีชุดคำถามหลัก "symptoms" (คำถามแรกหน้าตู้ห้องบัตร)' };
  }
  const keySet = new Set(keys);
  const deptSet = new Set(['ER', ...validDeptCodes.map(c => String(c || '').trim().toUpperCase()).filter(Boolean)]);
  const cleaned = {};

  for (const key of keys) {
    if (!NODE_KEY_RE.test(key)) return { error: `รหัสชุดคำถาม "${key}" ไม่ถูกต้อง (ใช้ได้เฉพาะ A-Z, 0-9, _, -)` };
    const node = raw[key];
    if (!node || typeof node !== 'object' || Array.isArray(node)) return { error: `ข้อมูลชุดคำถาม "${key}" ไม่ถูกต้อง` };
    const question = typeof node.question === 'string' ? node.question.trim() : '';
    if (!question || question.length > 240 || /[\x00-\x1f]/.test(question)) {
      return { error: `กรุณากรอกข้อความคำถามของ "${key}" (1–240 ตัวอักษร)` };
    }
    if (!Array.isArray(node.choices) || !node.choices.length || node.choices.length > 16) {
      return { error: `ชุดคำถาม "${key}" ต้องมีตัวเลือกอย่างน้อย 1 ข้อ และไม่เกิน 16 ข้อ` };
    }
    const choices = [];
    for (let i = 0; i < node.choices.length; i += 1) {
      const ch = node.choices[i];
      if (!ch || typeof ch !== 'object') return { error: `ตัวเลือกที่ ${i + 1} ของ "${key}" ไม่ถูกต้อง` };
      const label = typeof ch.label === 'string' ? ch.label.trim() : '';
      if (!label || label.length > 240 || /[\x00-\x1f]/.test(label)) {
        return { error: `กรุณากรอกข้อความตัวเลือกที่ ${i + 1} ของ "${key}"` };
      }
      const shortRaw = typeof ch.short === 'string' ? ch.short.trim() : '';
      const short = (shortRaw || label.slice(0, 60)).slice(0, 120);
      const next = typeof ch.next === 'string' ? ch.next.trim() : '';
      if (!next || (!keySet.has(next) && !deptSet.has(next.toUpperCase()))) {
        return { error: `ปลายทาง "${next}" ในตัวเลือกที่ ${i + 1} ของ "${key}" ไม่พบในระบบ` };
      }
      const resolvedNext = keySet.has(next) ? next : next.toUpperCase();
      if (resolvedNext === key) {
        return { error: `ตัวเลือกที่ ${i + 1} ของ "${key}" ไม่สามารถชี้กลับมาที่คำถามเดิมได้` };
      }
      const item = { label, short, next: resolvedNext };
      if (ch.urgent === true) item.urgent = true;
      choices.push(item);
    }
    cleaned[key] = { question, choices };
  }
  const serialized = JSON.stringify(cleaned);
  if (Buffer.byteLength(serialized, 'utf8') > 60000) {
    return { error: 'ขนาดข้อมูลชุดคำถามใหญ่เกินกำหนด (สูงสุด 60 KB)' };
  }
  return { quiz: cleaned, serialized };
}

export async function loadKioskQuizFromDb(db) {
  const rows = await db.query('SELECT setting_value FROM system_settings WHERE setting_key=? LIMIT 1', [KIOSK_QUIZ_SETTING_KEY]);
  const raw = rows[0]?.setting_value;
  if (!raw) return { quiz: DEFAULT_KIOSK_QUIZ, isCustom: false };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.symptoms) {
      return { quiz: parsed, isCustom: true };
    }
  } catch {}
  return { quiz: DEFAULT_KIOSK_QUIZ, isCustom: false };
}
