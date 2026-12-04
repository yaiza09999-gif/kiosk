import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import dotenv from '../api/node_modules/dotenv/lib/main.js';
import mariadb from '../api/node_modules/mariadb/promise.js';
import { encryptIdentifier, identifierHash, parsePatientIdentifier } from '../api/patient-identifiers.js';
import { createGateway } from '../kiosk/gateway.mjs';

const root = path.resolve(import.meta.dirname, '..');
const directory = path.join(root, '.local/hospital-demo');
const stateFile = path.join(directory, 'state.json');
const production = dotenv.parse(await fs.readFile(path.join(root, 'api/.env'), 'utf8'));
const connect = () => mariadb.createConnection({ host: production.DB_HOST, port: Number(production.DB_PORT || 3306), user: production.DB_USER, password: production.DB_PASSWORD, multipleStatements: true, bigIntAsNumber: true, insertIdAsNumber: true, dateStrings: true });
const validateDatabase = database => {
  if (!/^mq_kiosk_demo_[a-f0-9]{16}$/.test(database) || database === production.DB_NAME) throw new Error('Refusing non-demo database');
};
const syntheticId = sequence => {
  const prefix = '0123456789' + String(sequence).padStart(2, '0');
  return prefix + ((11 - [...prefix].reduce((sum, digit, index) => sum + Number(digit) * (13 - index), 0) % 11) % 10);
};
const readState = async () => {
  const state = JSON.parse(await fs.readFile(stateFile, 'utf8')); validateDatabase(state.database);
  return state;
};
async function init() {
  await fs.mkdir(directory, { recursive: true });
  try { const state = await readState(); console.log(JSON.stringify({ existing: true, database: state.database, casesFile: path.join(directory, 'cases.json'), url: 'http://127.0.0.1:5502/?card=off' })); return; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const database = 'mq_kiosk_demo_' + crypto.randomBytes(8).toString('hex'); validateDatabase(database);
  const encryptionKey = crypto.randomBytes(32).toString('base64');
  const apiKey = 'mqk_' + crypto.randomBytes(32).toString('base64url');
  process.env.PATIENT_ID_ENCRYPTION_KEY = encryptionKey;
  const db = await connect();
  const cases = [];
  try {
    await db.query((await fs.readFile(path.join(root, 'database/schema.sql'), 'utf8')).replaceAll('hospital_queue', database));
    await db.query("UPDATE system_settings SET setting_value='โรงพยาบาลทดสอบ MediQueue (ข้อมูลสมมติ)' WHERE setting_key='hospital_name'");
    for (const [key, value] of [['booking_weekdays','[0,1,2,3,4,5,6]'],['booking_start_time','00:00'],['booking_end_time','23:59'],['booking_slot_minutes','10']]) await db.query('UPDATE system_settings SET setting_value=? WHERE setting_key=?', [value,key]);
    const [clock] = await db.query("SELECT DATE_FORMAT(CURRENT_DATE,'%Y-%m-%d') today,DATE_FORMAT(CURRENT_DATE+INTERVAL 1 DAY,'%Y-%m-%d') tomorrow,TIME_FORMAT(CURTIME(),'%H:%i') time,HOUR(CURTIME()) hour");
    const descriptions = ['นัดวันนี้ พร้อมเช็กอิน','หลายแผนก ให้เลือกนัด','นัดพรุ่งนี้ ยังเช็กอินไม่ได้','แจ้งมาถึงแล้ว ทดสอบกดซ้ำ','นัดยกเลิก ไม่แสดงเป็นคิวรอ','นัดล่วงหน้าอีก 3 วัน'];
    const names = ['ทดสอบ หนึ่ง','ทดสอบ สอง','ทดสอบ สาม','ทดสอบ สี่','ทดสอบ ห้า','ทดสอบ หก'];
    for (let index = 0; index < names.length; index++) {
      const nationalId = syntheticId(index+1), id = crypto.randomUUID();
      const identifier = parsePatientIdentifier('national_id', nationalId), encrypted = encryptIdentifier(identifier);
      const profile = { citizenId: nationalId, first: 'ทดสอบ', last: names[index].split(' ')[1], phone: '', addressDetail: 'ข้อมูลทดสอบ ไม่ใช่ที่อยู่จริง', province: 'ข้อมูลทดสอบ', amphoe: 'ข้อมูลทดสอบ', tambon: 'ข้อมูลทดสอบ', zip: '00000' };
      await db.query('INSERT INTO kiosk_patients (id,identifier_hash,profile_encrypted) VALUES (?,?,?)', [id, identifierHash(identifier), encryptIdentifier({ type: 'kiosk_profile:'+id, value: JSON.stringify(profile) }).encrypted]);
      const visits = index === 1 ? [{ department: 1, day: 0, status: 'confirmed' },{ department: 2, day: 0, status: 'confirmed' }] : [{ department: [1,1,1,3,4,6][index], day: index === 2 ? 1 : index === 5 ? 3 : 0, status: index === 3 ? 'checked_in' : index === 4 ? 'cancelled' : 'confirmed' }];
      const bookings = [];
      for (const visit of visits) {
        const [next] = await db.query('SELECT COUNT(*)+1 n FROM appointments WHERE department_id=? AND appointment_date=DATE_ADD(CURRENT_DATE,INTERVAL ? DAY)', [visit.department,visit.day]);
        const queue = String(next.n).padStart(3,'0'), time = visit.day ? '09:00' : clock.time;
        const result = await db.query(`INSERT INTO appointments (queue_number,department_id,patient_name,patient_identifier_type,patient_identifier_encrypted,patient_identifier_hash,patient_identifier_last4,symptoms,phone,appointment_date,appointment_time,status,checked_in_at)
          VALUES (?,?,?,?,?,?,?,?,?,DATE_ADD(CURRENT_DATE,INTERVAL ? DAY),?,?,${visit.status === 'checked_in' ? 'NOW()' : 'NULL'})`, [queue,visit.department,names[index],encrypted.type,encrypted.encrypted,encrypted.hash,encrypted.last4,'ข้อมูลทดสอบเท่านั้น ไม่ใช่ประวัติการรักษาจริง','',visit.day,time,visit.status]);
        await db.query('INSERT INTO appointment_audit_logs (appointment_id,action,new_status,actor) VALUES (?,?,?,?)', [result.insertId,'demo_seed',visit.status,'demo:synthetic']);
        const [department] = await db.query('SELECT name FROM departments WHERE id=?',[visit.department]);
        bookings.push({ department: department.name, dayOffset: visit.day, time, queue, status: visit.status });
      }
      cases.push({ name: names[index], nationalId, scenario: descriptions[index], bookings });
    }
    // Separate demo staff account; never copy real accounts or sessions.
    const staffPassword = crypto.randomBytes(18).toString('base64url'), salt = crypto.randomBytes(16).toString('hex');
    await db.query('INSERT INTO admin_users (username,display_name,password_hash,role) VALUES (?,?,?,?)', ['demo_admin','ผู้ดูแลจำลอง','scrypt:'+salt+':'+crypto.scryptSync(staffPassword,salt,64).toString('hex'),'admin']);
    await fs.writeFile(path.join(directory,'staff-login.json'),JSON.stringify({username:'demo_admin',password:staffPassword}),{mode:0o600,flag:'wx'});
    await fs.writeFile(path.join(directory,'credentials.json'),JSON.stringify({kioskId:'demo-kiosk',apiKey}),{mode:0o600,flag:'wx'});
    await fs.writeFile(path.join(directory,'devices.json'),JSON.stringify({version:1,devices:[{id:'demo-kiosk',name:'Synthetic test kiosk',enabled:true,permissions:['read','book','checkin'],tokenHash:crypto.createHash('sha256').update(apiKey).digest('hex')}]}),{mode:0o600,flag:'wx'});
    await fs.writeFile(path.join(directory,'cases.json'),JSON.stringify({label:'ข้อมูลสมมติเท่านั้น ไม่ใช่ข้อมูลผู้ป่วยจริง',createdForDate:clock.today,cases},null,2),{flag:'wx'});
    await fs.writeFile(stateFile,JSON.stringify({database,encryptionKey,apiPort:3002,webPort:5502},null,2),{mode:0o600,flag:'wx'});
    console.log(JSON.stringify({database,patients:cases.length,appointments:cases.reduce((n,row)=>n+row.bookings.length,0),casesFile:path.join(directory,'cases.json'),url:'http://127.0.0.1:5502/?card=off'}));
  } finally { await db.end(); }
}
async function serve() {
  const state = await readState();
  const api = spawn(process.execPath,['server.js'],{cwd:path.join(root,'api'),windowsHide:true,env:{...production,...process.env,DB_NAME:state.database,PORT:String(state.apiPort),PATIENT_ID_ENCRYPTION_KEY:state.encryptionKey,KIOSK_DEVICES_FILE:path.join(directory,'devices.json'),KIOSK_DEPARTMENT_MAP:'{}',KIOSK_TRIAGE_APPROVED:'0',WEB_ORIGIN:'http://127.0.0.1:'+state.webPort,HOSPITAL_LATITUDE:'0',HOSPITAL_LONGITUDE:'0'},stdio:['ignore','pipe','pipe']});
  api.stdout.on('data',()=>{}); api.stderr.on('data',()=>{});
  let gateway;
  const shutdown = async () => { if(gateway){gateway.closeAllConnections();await new Promise(resolve=>gateway.close(resolve));} if(api.exitCode===null&&api.signalCode===null){const exited=once(api,'exit');api.kill();await exited;} };
  process.once('SIGTERM',()=>{void shutdown().then(()=>process.exit());});process.once('SIGINT',()=>{void shutdown().then(()=>process.exit());});
  try {
    let ready = false;
    for(let attempt=0;attempt<100;attempt++){if(api.exitCode!==null)throw new Error('Demo API stopped');try{const response=await fetch(`http://127.0.0.1:${state.apiPort}/api/health`,{signal:AbortSignal.timeout(500)});if(response.ok){ready=true;break;}}catch{}await delay(100);}
    if(!ready)throw new Error('Demo API unavailable');
    gateway=await createGateway({baseUrl:`http://127.0.0.1:${state.apiPort}/api/kiosk/v1`,credentialsFile:path.join(directory,'credentials.json'),location:{latitude:0,longitude:0,accuracy:5},demoMode:true},{allowInsecureLoopback:true});
    gateway.listen(state.webPort,'127.0.0.1');await once(gateway,'listening');
    api.once('exit',()=>{if(gateway.listening){gateway.closeAllConnections();gateway.close();}process.exitCode=1;});
    console.log(`DEMO ONLY: http://127.0.0.1:${state.webPort}/?card=off`);
  }catch(error){await shutdown();throw error;}
}
try {
  if(process.argv[2]==='init')await init();
  else if(process.argv[2]==='serve')await serve();
  else throw new Error('Usage: hospital-demo.mjs init|serve');
}catch(error){console.error('Hospital demo:',error.code||error.name);process.exitCode=1;}
