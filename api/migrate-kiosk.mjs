import fs from 'node:fs/promises';
import path from 'node:path';
import dotenv from 'dotenv';
import mariadb from 'mariadb';
import { createBackupManager } from './backup.mjs';

// Explicit operator action; never runs as a side effect of starting the API.
try {
  const root = path.resolve(import.meta.dirname, '..');
  const env = dotenv.parse(await fs.readFile(path.join(root, 'api/.env'), 'utf8'));
  const backup = await createBackupManager({ root }).backup();
  console.log('Verified pre-migration backup:', backup.folder);
  const db = await mariadb.createConnection({ host: env.DB_HOST, port: Number(env.DB_PORT || 3306), user: env.DB_USER, password: env.DB_PASSWORD, database: env.DB_NAME });
  try {
    for (const file of ['020_kiosk_patients.sql', '021_kiosk_visit_requests.sql']) await db.query(await fs.readFile(path.join(root, 'database/migrations', file), 'utf8'));
  }
  finally { await db.end(); }
  console.log('Kiosk registration table ready; no existing patient or department records changed.');
} catch (error) { console.error('Kiosk migration failed:', error.code || error.name); process.exitCode = 1; }
