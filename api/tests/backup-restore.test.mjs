import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import net from 'node:net';
import { once } from 'node:events';
import dotenv from 'dotenv';
import { createBackupManager } from '../backup.mjs';
import { createTestServer } from './helpers/test-server.mjs';

test('verified backups and non-destructive restore activation', async t => {
  const projectRoot = path.resolve(import.meta.dirname, '../..');
  const parent = path.join(projectRoot, '.local', 'backup-tests');
  await fs.mkdir(parent, { recursive: true });
  const root = await fs.mkdtemp(path.join(parent, 'run-'));
  const key = crypto.randomBytes(32).toString('base64');
  const fixture = await createTestServer({ identifierKey: key });
  const [{ name: originalDatabase }] = await fixture.db.query('SELECT DATABASE() name');
  const reservation = net.createServer().listen(0, '127.0.0.1'); await once(reservation, 'listening');
  const unusedPort = reservation.address().port; await new Promise(resolve => reservation.close(resolve));
  const env = { ...dotenv.parse(await fs.readFile(path.join(projectRoot, 'api', '.env'))), DB_NAME: originalDatabase, PATIENT_ID_ENCRYPTION_KEY: key, PORT: String(unusedPort) };
  const envPath = path.join(root, 'api', '.env');
  const writeEnv = values => fs.writeFile(envPath, Object.entries(values).map(([name, value]) => `${name}=${JSON.stringify(value)}`).join('\n') + '\n');
  const manager = createBackupManager({ root, runtimeRoot: path.join(projectRoot, '.local/runtime/mariadb-11.4.13-winx64') });
  const retained = [];
  let backup;
  const book = async name => {
    const result = await fetch(fixture.origin + '/api/appointments', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
      department: 'อายุรกรรม', date: fixture.clock.today, time: '09:00', patientName: name, phone: '0910000088', symptoms: 'ข้อมูลทดสอบสำรอง',
      patientIdentifierType: 'hn', patientIdentifier: name === 'สำรองผู้ป่วย ก' ? 'TEST-BACKUP-A' : 'TEST-BACKUP-B'
    }) });
    assert.equal(result.status, 201);
  };
  const copyBackup = async suffix => {
    const target = path.join(root, suffix); await fs.cp(backup.folder, target, { recursive: true }); return target;
  };
  const rehash = async (folder, filename) => {
    const file = path.join(folder, 'manifest.json'), manifest = JSON.parse(await fs.readFile(file));
    manifest.files[filename] = crypto.createHash('sha256').update(await fs.readFile(path.join(folder, filename))).digest('hex');
    await fs.writeFile(file, JSON.stringify(manifest));
  };
  try {
    await fs.mkdir(path.join(root, 'api')); await fs.mkdir(path.join(root, 'database'));
    await fs.copyFile(path.join(projectRoot, 'database', 'schema.sql'), path.join(root, 'database', 'schema.sql'));
    await writeEnv(env); await book('สำรองผู้ป่วย ก');
    const profileId = crypto.randomUUID(), iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), iv);
    cipher.setAAD(Buffer.from('patient-identifier:kiosk_profile:' + profileId));
    const profile = { citizenId: '0123456789016', first: 'Synthetic backup', last: 'Kiosk' };
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify(profile)), cipher.final()]);
    const sealedProfile = ['v1',iv.toString('base64'),cipher.getAuthTag().toString('base64'),ciphertext.toString('base64')].join(':');
    const lookupKey = crypto.createHmac('sha256', Buffer.from(key, 'base64')).update('patient-identifier-lookup-v1').digest();
    const profileHash = crypto.createHmac('sha256', lookupKey).update('national_id:' + profile.citizenId).digest('hex');
    await fixture.db.query('INSERT INTO kiosk_patients (id,identifier_hash,profile_encrypted) VALUES (?,?,?)', [profileId,profileHash,sealedProfile]);
    const visitId = crypto.randomUUID(), visitIv = crypto.randomBytes(12);
    const visitCipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(key, 'base64'), visitIv);
    visitCipher.setAAD(Buffer.from('patient-identifier:kiosk_visit:' + visitId));
    const visitCiphertext = Buffer.concat([visitCipher.update(JSON.stringify({ reason: 'Synthetic backup visit reason' })), visitCipher.final()]);
    const sealedVisit = ['v1',visitIv.toString('base64'),visitCipher.getAuthTag().toString('base64'),visitCiphertext.toString('base64')].join(':');
    await fixture.db.query('INSERT INTO kiosk_visit_requests (id,patient_id,visit_date,reason_encrypted) VALUES (?,?,CURRENT_DATE,?)', [visitId, profileId, sealedVisit]);
    await fixture.db.query("INSERT INTO system_settings (setting_key,setting_value) VALUES ('backup_test','ภาษาไทย และ single '' quote')");
    const login = await fetch(fixture.origin + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test_admin', password: fixture.password }) });
    assert.equal(login.status, 200);
    await t.test('backup verifies restored records and the encryption key while the source stays online', async () => {
      backup = await manager.backup(); assert.equal(backup.verified, true); assert.equal(backup.counts.appointments, 1);
      assert.equal(backup.counts.kiosk_patients, 1);
      assert.equal(backup.counts.kiosk_visit_requests, 1);
      assert.equal(backup.counts.admin_sessions, 1);
      const checked = await manager.verify(backup.folder); assert.deepEqual(checked.counts, backup.counts);
      assert.equal((await manager.list()).length, 1);
      const [source] = await fixture.db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(source.total, 1);
    });
    await t.test('corrupt encrypted kiosk profiles prevent a new backup', async () => {
      await fixture.db.query('UPDATE kiosk_patients SET profile_encrypted=? WHERE id=?', ['v1:bad:bad:bad',profileId]);
      try { await assert.rejects(manager.backup(), /cannot verify the encrypted kiosk/); }
      finally { await fixture.db.query('UPDATE kiosk_patients SET profile_encrypted=? WHERE id=?', [sealedProfile,profileId]); }
    });
    await t.test('corrupt encrypted visit reasons prevent a new backup', async () => {
      await fixture.db.query('UPDATE kiosk_visit_requests SET reason_encrypted=? WHERE id=?', ['v1:bad:bad:bad', visitId]);
      try { await assert.rejects(manager.backup(), /cannot verify the encrypted kiosk visit reasons/); }
      finally { await fixture.db.query('UPDATE kiosk_visit_requests SET reason_encrypted=? WHERE id=?', [sealedVisit, visitId]); }
    });
    await t.test('modified files and incorrect encryption keys are rejected without activation', async () => {
      const before = await fs.readFile(envPath, 'utf8');
      const corrupt = await copyBackup('corrupt');
      await fs.appendFile(path.join(corrupt, 'database.sql'), '\n-- modified');
      await assert.rejects(manager.verify(corrupt), /checksum/);
      await assert.rejects(manager.restore(corrupt), /checksum/);
      const wrongKey = await copyBackup('wrong-key');
      const settings = await fs.readFile(path.join(wrongKey, 'api.env'), 'utf8');
      await fs.writeFile(path.join(wrongKey, 'api.env'), settings.replace(/^PATIENT_ID_ENCRYPTION_KEY=.*$/m, 'PATIENT_ID_ENCRYPTION_KEY=' + crypto.randomBytes(32).toString('base64')));
      await rehash(wrongKey, 'api.env');
      await assert.rejects(manager.verify(wrongKey), /cannot verify/);
      assert.equal(await fs.readFile(envPath, 'utf8'), before);
    });
    await t.test('secondary copy verifies all files, supports retry and refuses to overwrite a modified copy', async () => {
      const destination = path.join(root, 'secondary');
      const copy = await manager.mirror(backup.folder, destination);
      assert.equal(copy.verified, true);
      assert.deepEqual((await manager.verify(copy.folder)).counts, backup.counts);
      assert.equal((await manager.mirror(backup.folder, destination)).folder, copy.folder);
      await fs.appendFile(path.join(copy.folder, 'database.sql'), '\n-- modified destination');
      await assert.rejects(manager.mirror(backup.folder, destination), /checksum/);
      assert.equal((await manager.verify(backup.folder)).verified, true);
      await assert.rejects(manager.mirror(backup.folder, path.dirname(backup.folder)), /separate backup/);
    });
    await t.test('restore refuses to activate while an API is listening', async () => {
      await writeEnv({ ...env, PORT: new URL(fixture.origin).port });
      await assert.rejects(manager.restore(backup.folder), /API is still responding/);
      await writeEnv(env);
    });
    await t.test('restore keeps the current database, saves a rollback copy, restores settings and clears sessions', async () => {
      await book('สำรองผู้ป่วย ข');
      await writeEnv({ ...env, WEB_ORIGIN: 'http://localhost:9999', HOSPITAL_NAME: 'Changed after backup' });
      const result = await manager.restore(backup.folder); retained.push(result.database);
      assert.notEqual(result.database, originalDatabase);
      assert.equal(result.previousDatabase, originalDatabase);
      assert.equal(result.counts.appointments, 1);
      const restoredEnv = dotenv.parse(await fs.readFile(envPath));
      assert.equal(restoredEnv.DB_NAME, result.database);
      assert.equal(restoredEnv.PATIENT_ID_ENCRYPTION_KEY, key);
      assert.equal(restoredEnv.WEB_ORIGIN, 'http://localhost:9999');
      assert.equal(restoredEnv.HOSPITAL_NAME, env.HOSPITAL_NAME);
      const before = JSON.parse(await fs.readFile(path.join(result.beforeBackup, 'manifest.json')));
      assert.equal(before.counts.appointments, 2);
      const [original] = await fixture.db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(original.total, 2);
      const [restored] = await fixture.db.query(`SELECT COUNT(*) total FROM \`${result.database}\`.appointments`); assert.equal(restored.total, 1);
      const [sessions] = await fixture.db.query(`SELECT COUNT(*) total FROM \`${result.database}\`.admin_sessions`); assert.equal(sessions.total, 0);
      const [staff] = await fixture.db.query(`SELECT password_hash FROM \`${result.database}\`.admin_users WHERE username='test_admin'`);
      const [, salt, hash] = staff.password_hash.split(':');
      assert.equal(crypto.scryptSync(fixture.password, salt, 64).toString('hex') === hash, true);
      const [setting] = await fixture.db.query(`SELECT setting_value FROM \`${result.database}\`.system_settings WHERE setting_key='backup_test'`);
      assert.equal(setting.setting_value, "ภาษาไทย และ single ' quote");
    });
    await t.test('media preparation, media activation and config activation failures roll back without switching databases', async () => {
      const mediaRoot = path.join(root, '.local', 'media');
      await fs.mkdir(mediaRoot, { recursive: true });
      const sentinel = path.join(mediaRoot, crypto.randomUUID() + '.mp4');
      await fs.writeFile(sentinel, 'original media');
      const before = await fs.readFile(envPath, 'utf8');
      const originalRename = fs.rename, originalMkdir = fs.mkdir;
      for (const phase of ['prepare', 'media', 'config']) {
        const failure = () => Object.assign(new Error('Injected filesystem failure'), { code: 'EACCES' });
        fs.mkdir = async (folder, ...args) => {
          if (phase === 'prepare' && String(folder).startsWith(path.join(root, '.local', 'media.restore-'))) throw failure();
          return originalMkdir(folder, ...args);
        };
        fs.rename = async (from, to) => {
          if (phase === 'media' && String(from).startsWith(path.join(root, '.local', 'media.restore-')) && to === mediaRoot) throw failure();
          if (phase === 'config' && to === envPath && String(from).includes('.env.restore-')) throw failure();
          return originalRename(from, to);
        };
        try { await assert.rejects(manager.restore(backup.folder), { code: 'EACCES' }); }
        finally { fs.rename = originalRename; fs.mkdir = originalMkdir; }
        assert.equal(await fs.readFile(envPath, 'utf8'), before, phase);
        assert.equal(await fs.readFile(sentinel, 'utf8'), 'original media', phase);
      }
    });
    await t.test('SQL import failures leave the active configuration and source records untouched', async () => {
      const malformed = await copyBackup('bad-sql');
      await fs.appendFile(path.join(malformed, 'database.sql'), '\nTHIS_IS_NOT_SQL;\n'); await rehash(malformed, 'database.sql');
      const before = await fs.readFile(envPath, 'utf8');
      await assert.rejects(manager.restore(malformed), /failed/);
      assert.equal(await fs.readFile(envPath, 'utf8'), before);
      const [source] = await fixture.db.query('SELECT COUNT(*) total FROM appointments'); assert.equal(source.total, 2);
    });
    await t.test('operation lock prevents overlapping backup and restore commands', async () => {
      const lock = path.join(root, '.local', 'backup.lock');
      await fs.writeFile(lock, 'test lock');
      try { await assert.rejects(manager.backup(), /already running/); assert.equal(await fs.readFile(lock, 'utf8'), 'test lock'); }
      finally { await fs.unlink(lock); }
    });
  } finally {
    for (const database of retained) {
      if (!/^mq_restore_[a-f0-9]{24}$/.test(database)) throw new Error('Unexpected test restore database');
      await fixture.db.query('DROP DATABASE `' + database + '`');
    }
    await fixture.close();
    if (!path.resolve(root).startsWith(path.resolve(parent) + path.sep)) throw new Error('Unsafe test cleanup path');
    await fs.rm(root, { recursive: true, force: true });
  }
});
