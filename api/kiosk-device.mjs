import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import dotenv from 'dotenv';
import { kioskRegistryPath, readKioskRegistry, kioskTokenHash, validKioskId, kioskPermissions } from './kiosk-auth.js';

dotenv.config({ path: path.join(import.meta.dirname, '.env') });
const [action, id, name, permissionList = 'read'] = process.argv.slice(2);
const file = path.resolve(kioskRegistryPath());
let lock, pending, credentialFile;
try {
  if (action === 'list') {
    const registry = await readKioskRegistry(file);
    console.log(JSON.stringify(registry.devices.map(({ tokenHash, ...device }) => device), null, 2));
  } else {
    if (!['create', 'rotate', 'enable', 'disable', 'permissions', 'trusted-checkin'].includes(action) || !validKioskId(id)) throw new Error('Usage: node kiosk-device.mjs create <id> <name> [read,book,checkin] | rotate|enable|disable <id> | permissions <id> read,book,checkin | trusted-checkin <id> on|off | list');
    await fs.mkdir(path.dirname(file), { recursive: true });
    lock = await fs.open(file + '.lock', 'wx', 0o600);
    const registry = await readKioskRegistry(file);
    let device = registry.devices.find(item => item.id === id);
    if (action === 'create') {
      if (device) throw new Error('This kiosk ID already exists. Use rotate or enable.');
      const permissions = [...new Set(permissionList.split(','))];
      if (!name?.trim() || name.length > 120 || !permissions.length || permissions.some(value => !kioskPermissions.has(value))) throw new Error('Provide a name and permissions from read,book,checkin.');
      device = { id, name: name.trim(), enabled: true, permissions };
      registry.devices.push(device);
    } else if (!device) throw new Error('Kiosk ID not found.');
    if (action === 'permissions') {
      const permissions = [...new Set((name || '').split(','))];
      if (!permissions.length || permissions.some(value => !kioskPermissions.has(value))) throw new Error('Choose permissions from read,book,checkin.');
      device.permissions = permissions;
    }
    if (['create', 'rotate'].includes(action)) {
      const apiKey = 'mqk_' + crypto.randomBytes(32).toString('base64url');
      device.tokenHash = kioskTokenHash(apiKey);
      const directory = path.join(path.dirname(file), 'kiosk-credentials');
      await fs.mkdir(directory, { recursive: true });
      credentialFile = path.join(directory, `${id}-${crypto.randomBytes(6).toString('hex')}.json`);
      // Publish the hash only after the operator's private key file is safely saved.
      await fs.writeFile(credentialFile, JSON.stringify({ kioskId: id, apiKey, permissions: device.permissions }, null, 2), { flag: 'wx', mode: 0o600 });
    }
    if (action === 'enable' || action === 'disable') device.enabled = action === 'enable';
    if (action === 'trusted-checkin') {
      if (!['on', 'off'].includes(name)) throw new Error('Choose trusted-checkin <id> on|off');
      device.trustedCheckin = name === 'on';
    }
    pending = file + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
    await fs.writeFile(pending, JSON.stringify(registry, null, 2), { flag: 'wx', mode: 0o600 });
    await fs.rename(pending, file); pending = null;
    console.log(JSON.stringify({ id, enabled: device.enabled, permissions: device.permissions, trustedCheckin: device.trustedCheckin === true, ...(credentialFile ? { credentialsFile: credentialFile } : {}) }, null, 2));
    credentialFile = null;
  }
} catch (error) {
  console.error('Kiosk device operation failed:', error.code || error.message);
  process.exitCode = 1;
} finally {
  if (pending) await fs.unlink(pending).catch(() => {});
  if (credentialFile) await fs.unlink(credentialFile).catch(() => {});
  if (lock) { await lock.close(); await fs.unlink(file + '.lock'); }
}
