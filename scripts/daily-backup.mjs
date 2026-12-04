import fs from 'node:fs/promises';
import path from 'node:path';
import { createBackupManager } from '../api/backup.mjs';

const root = path.resolve(import.meta.dirname, '..');
const local = path.join(root, '.local');
const configFile = path.join(local, 'backup-schedule.json');
const resultFile = path.join(local, 'backup-last-run.json');
const manager = createBackupManager({ root });
const result = { startedAt: new Date().toISOString(), status: 'running', localFolder: null, secondaryFolder: null };
try {
  const config = JSON.parse((await fs.readFile(configFile, 'utf8')).replace(/^\uFEFF/, ''));
  const backup = await manager.backup(); result.localFolder = backup.folder;
  if (config.destination) {
    const copied = await manager.mirror(backup.folder, config.destination); result.secondaryFolder = copied.folder;
    result.status = 'success';
  } else { result.status = 'local_only'; }
  console.log(JSON.stringify(result));
} catch (error) {
  result.status = 'failed'; result.error = error.code || error.message;
  console.error('Scheduled backup failed:', result.error);
  process.exitCode = 1;
} finally {
  result.finishedAt = new Date().toISOString();
  const pending = resultFile + '.tmp';
  await fs.writeFile(pending, JSON.stringify(result, null, 2));
  await fs.rename(pending, resultFile);
}
