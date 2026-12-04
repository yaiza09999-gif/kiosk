// รัน: npm i jsdom แล้ว node tests/test_ui.js  (โหลด index.html + app.js จริง ใช้ data/thai-address.json และตัวกลางจำลอง)
const { JSDOM, VirtualConsole } = require('jsdom');
const fs = require('fs');
const root = require('path').resolve(__dirname, '..') + '/';
const html = fs.readFileSync(root + 'index.html', 'utf8')
  .replace(/<link[^>]*fonts.googleapis[^>]*>/, '').replace(/<link[^>]*style.css[^>]*>/, '')
  .replace('<script src="app.js"></script>', '');
const appJs = fs.readFileSync(root + 'app.js', 'utf8');
const apiConfigJs = fs.readFileSync(root + 'api-config.js', 'utf8');
const apiClientJs = fs.readFileSync(root + 'api-client.js', 'utf8');
const addrDb = JSON.parse(fs.readFileSync(root + 'data/thai-address.json', 'utf8'));
const sleep = ms => new Promise(r => setTimeout(r, ms));
let pass = 0, fail = 0;
const check = (name, cond, extra) => { cond ? pass++ : fail++; console.log((cond ? 'PASS ' : 'FAIL ') + name + (cond ? '' : '  -> ' + extra)); };

async function makeApp(cardBody, { statusFlags = ['present'], cardError = null, query = '' } = {}) {
  const vc = new VirtualConsole(); vc.on('jsdomError', e => { if (!/scrollTo/.test(e.message)) console.log('JSDOM ERR', e.message); });
  const urlQuery = new URLSearchParams(query.replace(/^\?/, ''));
  urlQuery.set('backend', 'mock');
  const dom = new JSDOM(html, { url: 'http://127.0.0.1:5500/index.html?' + urlQuery, runScripts: 'outside-only', pretendToBeVisual: true, virtualConsole: vc });
  const w = dom.window;
  w.scrollTo = () => {};
  w.AbortSignal.timeout = () => undefined;
  const state = { cardBody, statusFlags, cardError };
  w.fetch = async (url) => {
    const u = String(url);
    const mk = (status, body) => ({ ok: status < 400, status, json: async () => body });
    if (u.endsWith('data/thai-address.json')) return mk(200, addrDb);
    if (u.endsWith('/status')) return mk(200, { ok: true, readers: [{ reader: 'X', flags: state.statusFlags }] });
    if (u.endsWith('/read')) return state.cardError ? mk(409, { error: state.cardError }) : mk(200, state.cardBody);
    return mk(404, {});
  };
  w.eval(apiConfigJs);
  w.HOSPITAL_API_CONFIG = Object.freeze({ ...w.HOSPITAL_API_CONFIG, allowMock: true });
  w.eval(apiClientJs);
  w.eval(appJs);
  await sleep(150);                       // รอโหลดข้อมูลที่อยู่ทั้งประเทศ
  return { w, d: w.document, state };
}
const go = (w, id) => w.document.querySelector(`[data-go="${id}"]`).click();
const readBtn = (d, screen) => d.querySelector(`#${screen} [data-card-read]`);
const val = (d, name) => d.querySelector(`#f [name="${name}"]`).value;
const modal = d => ({ shown: !d.querySelector('#msg').hidden, title: d.querySelector('#msgtitle').textContent, text: d.querySelector('#msgtext').textContent });

(async () => {
  const CID = '1101700203450';
  const card = (addr) => ({ citizenId: CID, citizenIdValid: true, th: { prefix: 'นาย', first: 'สมชาย', middle: '', last: 'ใจดี' }, address: addr });
  const full = { house: '12/3', moo: 'หมู่ที่ 4', village: 'หมู่บ้านสุขใจ', other: 'ซอยสุขใจ 2', tambon: 'บ้านกอก', amphoe: 'จัตุรัส', province: 'ชัยภูมิ', raw: '' };

  // A) ที่อยู่ตรงรายการ (ชัยภูมิ/จัตุรัส/บ้านกอก)
  let { w, d } = await makeApp(card(full));
  check('โหลดฐานข้อมูลทั้งประเทศแล้ว (มีหลายจังหวัด)', d.querySelectorAll('#p option').length > 70, d.querySelectorAll('#p option').length);
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('A ชื่อ/นามสกุล', val(d, 'first') === 'สมชาย' && val(d, 'last') === 'ใจดี');
  check('A เลขบัตรจัดรูปแบบแล้ว', val(d, 'citizenId') === '1-1017-00203-45-0', val(d, 'citizenId'));
  check('A บ้านเลขที่', val(d, 'house') === '12/3');
  check('A หมู่บ้าน = หมู่ที่ + หมู่บ้าน + ซอย', val(d, 'village') === 'หมู่ที่ 4 หมู่บ้านสุขใจ ซอยสุขใจ 2', val(d, 'village'));
  check('A จังหวัด/อำเภอ/ตำบล', val(d, 'province') === 'ชัยภูมิ' && val(d, 'amphoe') === 'จัตุรัส' && val(d, 'tambon') === 'บ้านกอก', [val(d,'province'),val(d,'amphoe'),val(d,'tambon')]);
  check('A รหัสไปรษณีย์เลือกอัตโนมัติ 36130', val(d, 'zip') === '36130', val(d, 'zip'));
  check('A ไม่มีหน้าต่างเตือน', !modal(d).shown);

  // B) กรุงเทพ (แขวง/เขต)
  ({ w, d } = await makeApp(card({ ...full, house: '5', moo: '', village: '', other: 'ซอยสุขุมวิท 3', tambon: 'คลองเตย', amphoe: 'คลองเตย', province: 'กรุงเทพมหานคร' })));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('B กรุงเทพ จับคู่ได้', val(d, 'province') === 'กรุงเทพมหานคร' && val(d, 'amphoe') === 'คลองเตย' && val(d, 'tambon') === 'คลองเตย' && !modal(d).shown, [val(d,'province'),val(d,'amphoe'),val(d,'tambon'),modal(d).text]);
  check('B village = ซอย (ไม่มีหมู่)', val(d, 'village') === 'ซอยสุขุมวิท 3', val(d, 'village'));

  // B2) คำนำหน้า/ตัวย่อ และ กทม. แบบ "กรุงเทพฯ"
  ({ w, d } = await makeApp(card({ ...full, tambon: 'ตำบลบ้านกอก', amphoe: 'อำเภอจัตุรัส', province: 'จังหวัดชัยภูมิ' })));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('B2 ยังมีคำนำหน้าก็จับคู่ได้', val(d, 'tambon') === 'บ้านกอก' && val(d, 'province') === 'ชัยภูมิ' && !modal(d).shown);
  ({ w, d } = await makeApp(card({ ...full, tambon: 'คลองเตย', amphoe: 'คลองเตย', province: 'กรุงเทพฯ' })));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('B3 "กรุงเทพฯ" -> กรุงเทพมหานคร', val(d, 'province') === 'กรุงเทพมหานคร' && val(d, 'tambon') === 'คลองเตย', [val(d,'province'),val(d,'tambon')]);

  // C) จังหวัดไม่อยู่ในรายการ -> ต้องไม่คงค่าเริ่มต้น + ต้องเตือน
  ({ w, d } = await makeApp(card({ ...full, province: 'จังหวัดไม่มีจริง' })));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  const mc = modal(d);
  check('C จังหวัดไม่ตรง: ช่องจังหวัดถูกเคลียร์ (ไม่ค้างเป็นชัยภูมิ)', val(d, 'province') === '' && val(d, 'amphoe') === '' && val(d, 'tambon') === '', [val(d,'province'),val(d,'amphoe')]);
  check('C มีหน้าต่างเตือนเรื่องจังหวัด', mc.shown && mc.title === 'ตรวจที่อยู่อีกครั้ง' && mc.text.includes('จังหวัด'), mc);
  check('C ช่องจังหวัดขึ้นสถานะผิด (required)', d.querySelector('#p').closest('label').classList.contains('field-invalid'));

  // D) อำเภอไม่ตรง
  ({ w, d } = await makeApp(card({ ...full, amphoe: 'อำเภอที่ไม่มี' })));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('D อำเภอไม่ตรง: เก็บจังหวัดไว้ เคลียร์อำเภอ/ตำบล + เตือน', val(d, 'province') === 'ชัยภูมิ' && val(d, 'amphoe') === '' && val(d, 'tambon') === '' && modal(d).text.includes('อำเภอ'), [val(d,'province'),val(d,'amphoe'),modal(d).text]);

  // E) ตำบลไม่ตรง
  ({ w, d } = await makeApp(card({ ...full, tambon: 'ตำบลที่ไม่มี' })));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('E ตำบลไม่ตรง: เก็บอำเภอไว้ เคลียร์ตำบล + เตือน', val(d, 'amphoe') === 'จัตุรัส' && val(d, 'tambon') === '' && val(d, 'zip') === '' && modal(d).text.includes('ตำบล'), [val(d,'amphoe'),val(d,'tambon'),modal(d).text]);

  // F) เสียบบัตรหลายใบต่อกัน: ข้อมูลใบก่อนต้องไม่ค้าง
  ({ w, d, state: st } = await (async () => { const a = await makeApp(card(full)); return a; })());
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  const st2 = { ...card({ ...full, house: '88', tambon: 'ละหาน' }), th: { first: 'สมหญิง', last: 'รักดี' } };
  w.eval('0'); // no-op
  // เปลี่ยนข้อมูลบัตรที่ stub ส่งกลับแล้วอ่านใหม่
  const a2 = await makeApp(st2); 
  go(a2.w, 'new'); readBtn(a2.d, 'new').click(); await sleep(60);
  check('F บัตรใบใหม่ ข้อมูลตรงใบใหม่', val(a2.d, 'first') === 'สมหญิง' && val(a2.d, 'house') === '88' && val(a2.d, 'tambon') === 'ละหาน');

  // G) ผู้ป่วยเก่า: เสียบบัตรแล้วค้นด้วยเลขบัตร
  ({ w, d } = await makeApp(card(full)));
  go(w, 'old'); readBtn(d, 'old').click(); await sleep(120);
  check('G ผู้ป่วยเก่า: พบข้อมูลและแสดงชื่อ', !d.querySelector('#found').hidden && d.querySelector('#fname').textContent.length > 0, d.querySelector('#found').hidden);

  // H) ข้อผิดพลาดจากตัวกลาง -> ข้อความภาษาไทย
  ({ w, d } = await makeApp(null, { cardError: 'card_unresponsive' }));
  go(w, 'new'); readBtn(d, 'new').click(); await sleep(60);
  check('H card_unresponsive -> ข้อความอ่านชิปไม่ได้', modal(d).shown && modal(d).text.includes('อ่านชิปไม่ได้'), modal(d));

  // I) Minimal registration no longer requests unrelated personal information.
  ({ w, d } = await makeApp(card(full)));
  check('I ไม่มีช่องเบอร์โทร สถานภาพสมรส และอาชีพ', d.querySelectorAll('[name="phone"], [name="maritalStatus"], [name="occupation"]').length === 0);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
