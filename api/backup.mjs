import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import dotenv from 'dotenv';
import mariadb from 'mariadb';

const tables = ['admin_sessions', 'admin_users', 'appointment_audit_logs', 'appointments', 'departments', 'display_video_departments', 'display_videos', 'system_audit_logs', 'system_settings'];
// Last schema before local kiosk registrations; retained snapshots remain readable.
const previousSchemaHash = 'f69714bbe53f027fd761fab9e183dd860c2337bb145cb78cb06768b8503d3f71';
const registrationSchemaHash = 'e2fcbe74f0ea517e95aa2022b164ab987319c930ca21a8f904ff1d2618e07cb5';
const digest = data => crypto.createHash('sha256').update(data).digest('hex');
const identifier = value => {
  if (!/^[a-zA-Z0-9_]{1,64}$/.test(value)) throw new Error('Unsupported database name.');
  return '`' + value + '`';
};
const iniValue = value => '"' + String(value).replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n').replaceAll('\r', '\\r') + '"';

export function createBackupManager({ root = path.resolve(import.meta.dirname, '..'), runtimeRoot } = {}) {
  root = path.resolve(root);
  const local = path.join(root, '.local');
  const backupRoot = path.join(local, 'backups', 'snapshots');
  const workRoot = path.join(local, 'backup-work');
  const bin = path.join(runtimeRoot || path.join(local, 'runtime', 'mariadb-11.4.13-winx64'), 'bin');
  const envPath = path.join(root, 'api', '.env');
  const mediaRoot = path.join(local, 'media');
  const config = async () => {
    const text = await fs.readFile(envPath, 'utf8'), env = dotenv.parse(text);
    identifier(env.DB_NAME || '');
    if (!['localhost', '127.0.0.1', '::1'].includes(env.DB_HOST)) throw new Error('This backup tool supports the local database only.');
    return { text, env };
  };
  const connect = env => mariadb.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER,
    password: env.DB_PASSWORD, connectTimeout: 10000, dateStrings: true, bigIntAsNumber: true });
  const schemaHash = async () => digest(await fs.readFile(path.join(root, 'database', 'schema.sql')));

  async function operation(fn, action = 'backup') {
    await fs.mkdir(workRoot, { recursive: true });
    let lock;
    try { lock = await fs.open(path.join(local, 'backup.lock'), 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') throw new Error('A backup/restore is already running, or backup.lock remains after an interruption.'); throw error; }
    let work;
    try {
      await lock.writeFile(JSON.stringify({ pid: process.pid, action, startedAt: new Date().toISOString() }));
      work = await fs.mkdtemp(path.join(workRoot, 'job-'));
      return await fn(work);
    } finally {
      // Remove only the operation directory allocated within this workspace.
      try {
        if (work && path.resolve(work).startsWith(path.resolve(workRoot) + path.sep)) await fs.rm(work, { recursive: true, force: true });
      } catch { console.error('Temporary backup files could not be cleaned up in .local/backup-work.'); }
      await lock.close();
      await fs.unlink(path.join(local, 'backup.lock')).catch(() => console.error('Remove the stale .local/backup.lock after confirming this operation has ended.'));
    }
  }

  async function client(env, work, executable, args, input) {
    const defaults = path.join(work, 'client.ini');
    await fs.writeFile(defaults, `[client]\nhost=${iniValue(env.DB_HOST)}\nport=${Number(env.DB_PORT || 3306)}\nuser=${iniValue(env.DB_USER)}\npassword=${iniValue(env.DB_PASSWORD || '')}\nprotocol=tcp\n`, { mode: 0o600 });
    const child = spawn(path.join(bin, executable), [`--defaults-file=${defaults}`, '--skip-ssl', '--default-character-set=utf8mb4', ...args],
      { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
    // SQL errors can include patient data. Report only the process status.
    child.stderr.resume();
    const finished = new Promise((resolve, reject) => {
      child.once('error', () => reject(new Error('Cannot launch the MariaDB backup client.')));
      child.once('close', code => code === 0 ? resolve() : reject(new Error(`MariaDB ${executable} failed (exit ${code}).`)));
    });
    try {
      await Promise.all([finished, input ? pipeline(Readable.from([input]), child.stdin) : Promise.resolve(child.stdin.end())]);
    } finally { if (child.exitCode === null) child.kill(); await fs.unlink(defaults).catch(() => {}); }
  }

  async function validateDatabase(db, name, env) {
    const inventory = await db.query('SELECT TABLE_NAME name,ENGINE engine FROM information_schema.TABLES WHERE TABLE_SCHEMA=? ORDER BY TABLE_NAME', [name]);
    const presentTables = inventory.map(row => row.name).sort();
    const supportedTables = [...tables, ...['kiosk_patients','kiosk_visit_requests'].filter(table => presentTables.includes(table))].sort();
    if (JSON.stringify(presentTables) !== JSON.stringify(supportedTables) || inventory.some(row => row.engine !== 'InnoDB')) {
      throw new Error('The backup must contain exactly the supported MediQueue InnoDB tables.');
    }
    const [extras] = await db.query(`SELECT
      (SELECT COUNT(*) FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA=?) +
      (SELECT COUNT(*) FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA=?) +
      (SELECT COUNT(*) FROM information_schema.EVENTS WHERE EVENT_SCHEMA=?) total`, [name, name, name]);
    if (Number(extras.total)) throw new Error('Custom triggers, routines and events require a separate backup procedure.');
    await db.query('USE ' + identifier(name));
    const counts = {};
    for (const table of supportedTables) { const [row] = await db.query('SELECT COUNT(*) total FROM ' + identifier(table)); counts[table] = Number(row.total); }
    if (!counts.departments || !counts.admin_users) throw new Error('The backup has no departments or staff accounts.');
    const [admins] = await db.query("SELECT COUNT(*) total FROM admin_users WHERE role='admin' AND is_active=1");
    if (!Number(admins.total)) throw new Error('The backup has no active administrator.');
    for (const [child, column, parent] of [
      ['appointments', 'department_id', 'departments'], ['appointment_audit_logs', 'appointment_id', 'appointments'],
      ['admin_users', 'department_id', 'departments'], ['admin_sessions', 'admin_user_id', 'admin_users'],
      ['system_audit_logs', 'admin_user_id', 'admin_users'], ['display_videos', 'created_by', 'admin_users']
      ,['display_video_departments', 'display_video_id', 'display_videos'], ['display_video_departments', 'department_id', 'departments'],
      ...(presentTables.includes('kiosk_visit_requests') ? [['kiosk_visit_requests','patient_id','kiosk_patients'],['kiosk_visit_requests','appointment_id','appointments']] : [])
    ]) {
      const [row] = await db.query(`SELECT COUNT(*) total FROM ${identifier(child)} c LEFT JOIN ${identifier(parent)} p ON p.id=c.${identifier(column)} WHERE c.${identifier(column)} IS NOT NULL AND p.id IS NULL`);
      if (Number(row.total)) throw new Error('The backup contains broken record references.');
    }
    const identifiers = await db.query('SELECT patient_identifier_type type,patient_identifier_encrypted encrypted,patient_identifier_hash hash FROM appointments WHERE patient_identifier_type IS NOT NULL OR patient_identifier_encrypted IS NOT NULL OR patient_identifier_hash IS NOT NULL');
    const profiles = presentTables.includes('kiosk_patients') ? await db.query('SELECT id,identifier_hash hash,profile_encrypted encrypted FROM kiosk_patients') : [];
    const visits = presentTables.includes('kiosk_visit_requests') ? await db.query('SELECT id,reason_encrypted encrypted FROM kiosk_visit_requests') : [];
    if (identifiers.length || profiles.length || visits.length) {
      const key = Buffer.from(env.PATIENT_ID_ENCRYPTION_KEY || '', 'base64');
      if (key.length !== 32 || key.toString('base64') !== env.PATIENT_ID_ENCRYPTION_KEY) throw new Error('The backup encryption key is missing or invalid.');
      const lookupKey = crypto.createHmac('sha256', key).update('patient-identifier-lookup-v1').digest();
      for (const row of identifiers) {
        try {
          const [version, iv, tag, ciphertext, extra] = String(row.encrypted).split(':');
          if (version !== 'v1' || extra || !['hn', 'national_id', 'passport'].includes(row.type)) throw new Error();
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
          decipher.setAAD(Buffer.from('patient-identifier:' + row.type)); decipher.setAuthTag(Buffer.from(tag, 'base64'));
          const value = Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
          if (crypto.createHmac('sha256', lookupKey).update(`${row.type}:${value}`).digest('hex') !== row.hash) throw new Error();
        } catch { throw new Error('The backup key cannot verify the encrypted patient identifiers.'); }
      }
      for (const row of profiles) {
        try {
          const [version, iv, tag, ciphertext, extra] = String(row.encrypted).split(':');
          if (version !== 'v1' || extra) throw new Error();
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
          decipher.setAAD(Buffer.from('patient-identifier:kiosk_profile:' + row.id)); decipher.setAuthTag(Buffer.from(tag, 'base64'));
          const profile = JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8'));
          if (crypto.createHmac('sha256', lookupKey).update(`national_id:${profile.citizenId}`).digest('hex') !== row.hash) throw new Error();
        } catch { throw new Error('The backup key cannot verify the encrypted kiosk registrations.'); }
      }
    }
    if (visits.length) {
      const key = Buffer.from(env.PATIENT_ID_ENCRYPTION_KEY || '', 'base64');
      for (const row of visits) {
        try {
          const [version, iv, tag, ciphertext, extra] = String(row.encrypted).split(':');
          if (version !== 'v1' || extra) throw new Error();
          const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'));
          decipher.setAAD(Buffer.from('patient-identifier:kiosk_visit:' + row.id)); decipher.setAuthTag(Buffer.from(tag, 'base64'));
          const value = JSON.parse(Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8'));
          if (typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 500) throw new Error();
        } catch { throw new Error('The backup key cannot verify the encrypted kiosk visit reasons.'); }
      }
    }
    return counts;
  }

  async function stage(env, snapshot, work, retain = false) {
    const name = (retain ? 'mq_restore_' : 'mq_verify_') + crypto.randomBytes(12).toString('hex');
    const db = await connect(env);
    let created = false, keep = false;
    try {
      await db.query('CREATE DATABASE ' + identifier(name) + ' CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'); created = true;
      await client(env, work, 'mariadb.exe', ['--batch', '--binary-mode', '--sandbox', '--skip-reconnect', name], snapshot.sql);
      const counts = await validateDatabase(db, name, dotenv.parse(snapshot.config));
      if (snapshot.manifest && JSON.stringify(counts) !== JSON.stringify(snapshot.manifest.counts)) throw new Error('Restored row counts differ from the backup manifest.');
      if (retain) await db.query('DELETE FROM admin_sessions');
      keep = retain;
      return { database: name, counts };
    } finally {
      try {
        if (created && !keep && /^mq_(verify|restore)_[a-f0-9]{24}$/.test(name)) await db.query('DROP DATABASE ' + identifier(name));
      } finally { await db.end(); }
    }
  }

  async function readSnapshot(folder) {
    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8'));
    if (manifest.format !== 'mediqueue-backup' || manifest.version !== 1 || ![await schemaHash(), previousSchemaHash, registrationSchemaHash].includes(manifest.schemaSha256)) throw new Error('Unsupported backup format or application schema version.');
    const sql = await fs.readFile(path.join(folder, 'database.sql'));
    const savedConfig = await fs.readFile(path.join(folder, 'api.env'));
    if (digest(sql) !== manifest.files?.['database.sql'] || digest(savedConfig) !== manifest.files?.['api.env']) throw new Error('Backup checksum failed; files are incomplete or modified.');
    const media = {};
    for (const [name, checksum] of Object.entries(manifest.files || {}).filter(([name]) => name.startsWith('media/'))) {
      const filename = name.slice(6);
      if (!/^[a-f0-9-]{36}\.mp4$/.test(filename)) throw new Error('Backup contains an invalid media filename.');
      const content = await fs.readFile(path.join(folder, 'media', filename));
      if (digest(content) !== checksum) throw new Error('Backup media checksum failed.');
      media[filename] = content;
    }
    // Our dumps contain one database without database selection/creation statements.
    if (/^\s*(?:USE\s|CREATE\s+DATABASE\s|DROP\s+DATABASE\s)/im.test(sql.toString('utf8'))) throw new Error('The dump contains an unexpected database selection.');
    return { sql, config: savedConfig, manifest, media };
  }

  async function saveBackup(current, work, prefix = 'backup') {
    await fs.mkdir(backupRoot, { recursive: true });
    const sqlPath = path.join(work, 'database.sql');
    const db = await connect(current.env);
    try { await validateDatabase(db, current.env.DB_NAME, current.env); } finally { await db.end(); }
    await client(current.env, work, 'mariadb-dump.exe', ['--single-transaction', '--skip-lock-tables', '--skip-add-locks', '--skip-comments', '--hex-blob', '--result-file=' + sqlPath, current.env.DB_NAME]);
    const sql = await fs.readFile(sqlPath), savedConfig = Buffer.from(current.text);
    const { counts } = await stage(current.env, { sql, config: savedConfig }, work);
    const manifest = { format: 'mediqueue-backup', version: 1, createdAt: new Date().toISOString(), schemaSha256: await schemaHash(),
      sourceDatabase: current.env.DB_NAME, counts, files: { 'database.sql': digest(sql), 'api.env': digest(savedConfig) } };
    const folder = path.join(backupRoot, `${prefix}-${manifest.createdAt.replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`);
    // Publish the manifest last: incomplete folders are never treated as usable backups.
    await fs.mkdir(folder);
    await fs.writeFile(path.join(folder, 'database.sql'), sql, { mode: 0o600 });
    await fs.writeFile(path.join(folder, 'api.env'), savedConfig, { mode: 0o600 });
    let mediaEntries = []; try { mediaEntries = await fs.readdir(mediaRoot, { withFileTypes: true }); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    const mediaFiles = mediaEntries.filter(entry => entry.isFile() && /^[a-f0-9-]{36}\.mp4$/.test(entry.name));
    if (mediaFiles.length) await fs.mkdir(path.join(folder, 'media'));
    for (const entry of mediaFiles) { const content = await fs.readFile(path.join(mediaRoot, entry.name)); manifest.files[`media/${entry.name}`] = digest(content); await fs.writeFile(path.join(folder, 'media', entry.name), content, { mode: 0o600 }); }
    await fs.writeFile(path.join(folder, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return { folder, counts, verified: true };
  }

  async function assertOffline(env) {
    let state = {};
    try { state = JSON.parse((await fs.readFile(path.join(local, 'processes.json'), 'utf8')).replace(/^\uFEFF/, '')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    for (const name of ['api', 'web']) {
      if (state[name]?.Id) {
        try { process.kill(state[name].Id, 0); }
        catch (error) { if (error.code === 'ESRCH') continue; throw error; }
        throw new Error('Stop MediQueue web and API before activating a restore.');
      }
    }
    try { await fetch(`http://127.0.0.1:${Number(env.PORT || 3000)}/api/health`, { signal: AbortSignal.timeout(3000) }); }
    catch (error) { if (error.cause?.code === 'ECONNREFUSED') return; throw new Error('Cannot confirm the API is stopped.'); }
    throw new Error('An API is still responding; stop it before activating a restore.');
  }

  return {
    backup: () => operation(async work => saveBackup(await config(), work)),
    verify: folder => operation(async work => {
      const snapshot = await readSnapshot(path.resolve(folder)), current = await config();
      const result = await stage(current.env, snapshot, work);
      return { folder: path.resolve(folder), counts: result.counts, verified: true };
    }),
    mirror: (folder, destination) => operation(async () => {
      if (!destination || !path.isAbsolute(destination)) throw new Error('An absolute secondary backup directory is required.');
      const targetRoot = path.resolve(destination);
      if (targetRoot === backupRoot || targetRoot.startsWith(backupRoot + path.sep)) throw new Error('Choose a separate backup destination.');
      const snapshot = await readSnapshot(path.resolve(folder));
      const name = 'backup-' + snapshot.manifest.createdAt.replace(/[:.]/g, '-') + '-' + snapshot.manifest.files['database.sql'].slice(0, 12);
      if (!/^backup-[a-zA-Z0-9-]+$/.test(name)) throw new Error('Invalid backup date.');
      await fs.mkdir(targetRoot, { recursive: true });
      const target = path.join(targetRoot, name);
      try {
        await fs.access(target);
        const existing = await readSnapshot(target);
        if (JSON.stringify(existing.manifest.files) !== JSON.stringify(snapshot.manifest.files)) throw new Error('The destination contains a different backup; it will not be overwritten.');
        return { folder: target, verified: true };
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
      const pending = await fs.mkdtemp(path.join(targetRoot, '.copy-'));
      try {
        await fs.writeFile(path.join(pending, 'database.sql'), snapshot.sql, { mode: 0o600 });
        await fs.writeFile(path.join(pending, 'api.env'), snapshot.config, { mode: 0o600 });
        if (Object.keys(snapshot.media).length) await fs.mkdir(path.join(pending, 'media'));
        for (const [filename, content] of Object.entries(snapshot.media)) await fs.writeFile(path.join(pending, 'media', filename), content, { mode: 0o600 });
        await fs.writeFile(path.join(pending, 'manifest.json'), JSON.stringify(snapshot.manifest, null, 2));
        await readSnapshot(pending);
        await fs.rename(pending, target);
        return { folder: target, verified: true };
      } finally {
        if (path.resolve(pending).startsWith(targetRoot + path.sep)) await fs.rm(pending, { recursive: true, force: true });
      }
    }),
    restore: folder => operation(async work => {
      const snapshot = await readSnapshot(path.resolve(folder)), current = await config();
      await assertOffline(current.env);
      // Save current records before any activation; the original database is retained too.
      const before = await saveBackup(current, work, 'before-restore');
      const restored = await stage(current.env, snapshot, work, true);
      const saved = dotenv.parse(snapshot.config);
      for (const key of ['DB_HOST', 'DB_PORT', 'DB_USER', 'DB_PASSWORD', 'PORT', 'API_HOST', 'WEB_ORIGIN']) {
        if (current.env[key] === undefined) delete saved[key]; else saved[key] = current.env[key];
      }
      saved.DB_NAME = restored.database;
      // dotenv has no serializer; reject values that cannot be represented losslessly.
      const nextText = Object.entries(saved).map(([key, value]) => {
        if (!/^[A-Z_][A-Z0-9_]*$/.test(key)) throw new Error('Unsupported configuration key.');
        const quote = ['"', "'", '`'].find(candidate => !value.includes(candidate));
        if (!quote || /[\r\n]/.test(value)) throw new Error('Unsupported multiline configuration value.');
        return `${key}=${quote}${value}${quote}`;
      }).join('\n') + '\n';
      if (JSON.stringify(dotenv.parse(nextText)) !== JSON.stringify(saved)) throw new Error('Configuration cannot be preserved safely.');
      await assertOffline(current.env);
      if (await fs.readFile(envPath, 'utf8') !== current.text) throw new Error('Configuration changed during restore; nothing was activated.');
      const pendingEnv = path.join(root, 'api', '.env.restore-' + crypto.randomBytes(6).toString('hex'));
      await fs.writeFile(pendingEnv, nextText, { mode: 0o600 });
      const result = { database: restored.database, previousDatabase: current.env.DB_NAME, beforeBackup: before.folder, source: path.resolve(folder), counts: restored.counts, sessionsReset: true };
      const pendingMedia = path.join(local, 'media.restore-' + crypto.randomBytes(6).toString('hex'));
      const previousMedia = path.join(local, 'media.before-restore-' + crypto.randomBytes(6).toString('hex'));
      let previousMoved = false, mediaActivated = false;
      try {
        await fs.mkdir(pendingMedia);
        for (const [filename, content] of Object.entries(snapshot.media)) await fs.writeFile(path.join(pendingMedia, filename), content, { mode: 0o600 });
        // Configuration is the last activation step. If moving media or replacing
        // configuration fails, put the original media back before returning.
        try { await fs.rename(mediaRoot, previousMedia); previousMoved = true; }
        catch (error) { if (error.code !== 'ENOENT') throw error; }
        await fs.rename(pendingMedia, mediaRoot); mediaActivated = true;
        await fs.rename(pendingEnv, envPath);
      } catch (error) {
        try {
          if (mediaActivated) await fs.rename(mediaRoot, pendingMedia);
          if (previousMoved) await fs.rename(previousMedia, mediaRoot);
        } catch (rollbackError) {
          // Keep both folders for manual recovery if the disk itself is failing.
          throw new AggregateError([error, rollbackError], 'Restore activation and media rollback failed; retain the media restore folders for recovery.');
        }
        if (/^mq_restore_[a-f0-9]{24}$/.test(restored.database)) {
          const cleanup = await connect(current.env);
          try { await cleanup.query('DROP DATABASE ' + identifier(restored.database)); }
          finally { await cleanup.end(); }
        }
        await fs.rm(pendingMedia, { recursive: true, force: true });
        throw error;
      } finally {
        await fs.unlink(pendingEnv).catch(() => {});
      }
      // Only nonsecret metadata is printed. Both original and restored databases remain available.
      return result;
    }, 'restore'),
    list: async () => {
      let entries;
      try { entries = await fs.readdir(backupRoot, { withFileTypes: true }); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      const rows = [];
      for (const entry of entries.filter(item => item.isDirectory())) {
        try {
          const folder = path.join(backupRoot, entry.name), manifest = JSON.parse(await fs.readFile(path.join(folder, 'manifest.json'), 'utf8'));
          if (manifest.format === 'mediqueue-backup') rows.push({ folder, createdAt: manifest.createdAt, appointments: manifest.counts.appointments });
        } catch { /* Incomplete backups are not listed. */ }
      }
      return rows.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    }
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const [action, folder] = process.argv.slice(2);
  try {
    const manager = createBackupManager();
    if (!['backup', 'verify', 'restore', 'list'].includes(action) || (['verify', 'restore'].includes(action) && !folder)) throw new Error('Usage: backup.mjs backup|list|verify <folder>|restore <folder>');
    console.log(JSON.stringify(await manager[action](folder), null, 2));
  } catch (error) { console.error('Backup operation failed:', error.code || error.message); process.exitCode = 1; }
}
