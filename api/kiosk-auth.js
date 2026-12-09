import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

export const kioskRegistryPath = () => process.env.KIOSK_DEVICES_FILE || path.resolve(import.meta.dirname, '../.local/kiosk-devices.json');
export const kioskPermissions = new Set(['read', 'book', 'checkin']);
export const validKioskId = id => typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,39}$/.test(id);
export const kioskTokenHash = token => crypto.createHash('sha256').update(token).digest('hex');

export async function readKioskRegistry(file = kioskRegistryPath()) {
  let registry;
  try { registry = JSON.parse((await fs.readFile(file, 'utf8')).replace(/^\uFEFF/, '')); }
  catch (error) { if (error.code === 'ENOENT') return { version: 1, devices: [] }; throw error; }
  if (registry.version !== 1 || !Array.isArray(registry.devices) || new Set(registry.devices.map(device => device.id)).size !== registry.devices.length || registry.devices.some(device =>
    !validKioskId(device.id) || typeof device.name !== 'string' || !device.name.trim() || device.name.length > 120 || typeof device.enabled !== 'boolean' ||
    (device.trustedCheckin !== undefined && typeof device.trustedCheckin !== 'boolean') ||
    !/^[a-f0-9]{64}$/.test(device.tokenHash) || !Array.isArray(device.permissions) || device.permissions.some(permission => !kioskPermissions.has(permission))
  )) throw new Error('Invalid kiosk registry');
  return registry;
}

export function requireKiosk() {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const id = req.get('X-Kiosk-Id'), authorization = req.get('Authorization') || '';
    const match = /^Bearer (mqk_[A-Za-z0-9_-]{43})$/.exec(authorization);
    if (!validKioskId(id) || !match) return res.status(401).json({ code: 'KIOSK_UNAUTHORIZED', error: 'คีย์หรือรหัสตู้ไม่ถูกต้อง' });
    try {
      const registry = await readKioskRegistry();
      const device = registry.devices.find(item => item.id === id);
      const actual = Buffer.from(kioskTokenHash(match[1]), 'hex');
      const expected = Buffer.from(device?.tokenHash || '0'.repeat(64), 'hex');
      if (!device || !crypto.timingSafeEqual(actual, expected)) return res.status(401).json({ code: 'KIOSK_UNAUTHORIZED', error: 'คีย์หรือรหัสตู้ไม่ถูกต้อง' });
      if (!device.enabled) return res.status(401).json({ code: 'KIOSK_DISABLED', error: 'ตู้เครื่องนี้ปิดให้บริการชั่วคราว กรุณาติดต่อเจ้าหน้าที่' });
      req.kiosk = { id: device.id, name: device.name, permissions: device.permissions, trustedCheckin: device.trustedCheckin === true };
      next();
    } catch {
      res.status(503).json({ code: 'KIOSK_UNAVAILABLE', error: 'ระบบตรวจสอบตู้ยังไม่พร้อม กรุณาติดต่อผู้ดูแล' });
    }
  };
}

export const requireKioskPermission = permission => (req, res, next) => req.kiosk.permissions.includes(permission)
  ? next() : res.status(403).json({ code: 'KIOSK_FORBIDDEN', error: 'ตู้นี้ไม่มีสิทธิ์ทำรายการนี้' });
