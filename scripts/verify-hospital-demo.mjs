import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
const root = path.resolve(import.meta.dirname, '..');
const base = 'http://127.0.0.1:5502';
const cases = JSON.parse(fs.readFileSync(path.join(root,'.local/hospital-demo/cases.json'),'utf8')).cases;
const request = async (route, body, status = 200) => {
  const res = await fetch(base+'/api/v1'+route,{method:body?'POST':'GET',headers:{Origin:base,'Content-Type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
  assert.equal(res.status,status); return res.json();
};
assert.equal((await request('/config')).environment,'demo');
const counts = []; let future, arrived;
for(let index=0;index<cases.length;index++) {
  const found = await request('/patients/lookup',{key:cases[index].nationalId}); assert.ok(found.patient);
  const data = await request('/appointments/lookup',{patientId:found.patient.patientId,scope:'upcoming'}); counts.push(data.rows.length);
  if(index===0) assert.equal(data.rows[0].status,'confirmed');
  if(index===2) future={patientId:found.patient.patientId,appointmentId:data.rows[0].appointmentId};
  if(index===3) arrived={patientId:found.patient.patientId,appointmentId:data.rows[0].appointmentId};
}
assert.deepEqual(counts,[1,2,1,1,0,1]);
await request('/check-ins',future,404); assert.equal((await request('/check-ins',arrived)).alreadyCheckedIn,true);
const require = createRequire(path.join(root,'.local/browser-tests/package.json'));
const { chromium } = require('playwright');
const browser = await chromium.launch({executablePath:'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',headless:true});
try {
  const page = await browser.newPage(); const errors=[];page.on('pageerror',error=>errors.push(error.message));
  await page.goto(base+'/?card=off',{waitUntil:'networkidle'});
  assert.equal(await page.locator('#demoEnvironmentBanner').count(),1);
  await page.locator('[data-go="old"]').first().click();await page.locator('#ph').fill(cases[0].nationalId);await page.locator('#g button[type="submit"]').click();
  await page.locator('#found').waitFor({state:'visible'});
  assert.equal(await page.locator('#foundBookings .booking-summary-card').count(),1);
  assert.ok((await page.locator('#foundBookings').textContent()).includes(cases[0].bookings[0].department));
  assert.deepEqual(errors,[]);
  console.log(JSON.stringify({demoApi:true,caseAppointmentCounts:counts,futureCheckinBlocked:true,repeatedArrivalIsIdempotent:true,bannerVisible:true,firstPatientReadyForUser:true}));
} finally { await browser.close(); }
