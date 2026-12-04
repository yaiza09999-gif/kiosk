import crypto from 'node:crypto';

export const identifierLabels = { hn: 'HN', national_id: 'เลขบัตรประชาชน', passport: 'เลขหนังสือเดินทาง' };
const invalid = message => Object.assign(new Error(message), { status: 400, field: 'patientIdentifier' });
const asciiDigits = value => value.replace(/[๐-๙]/g, digit => String(digit.charCodeAt(0) - 0x0e50));

export function parsePatientIdentifier(type, value, { checkDigit = true } = {}) {
  if ((type == null || type === '') && (value == null || value === '')) return null;
  if (typeof type !== 'string' || !Object.hasOwn(identifierLabels, type)) throw invalid('กรุณาเลือกประเภทข้อมูลระบุตัวผู้ป่วย');
  if (typeof value !== 'string' || !value.trim()) throw invalid(type === 'national_id' ? 'กรุณากรอกเลขบัตรประชาชนของผู้ป่วย 13 หลัก' : 'กรุณากรอกหมายเลข หรือเลือกไม่ระบุข้อมูล');
  if (value.length > 80) throw invalid('หมายเลขยาวเกินกำหนด');
  let normalized = asciiDigits(value.trim()).toUpperCase();
  if (type === 'national_id') {
    normalized = normalized.replace(/[\s-]/g, '');
    if (!/^\d{13}$/.test(normalized) || (checkDigit && /^(\d)\1{12}$/.test(normalized))) throw invalid('กรุณากรอกเลขบัตรประชาชน 13 หลักให้ถูกต้อง');
    if (checkDigit) {
      const sum = [...normalized.slice(0, 12)].reduce((total, digit, index) => total + Number(digit) * (13 - index), 0);
      if ((11 - sum % 11) % 10 !== Number(normalized[12])) throw invalid('เลขบัตรประชาชนไม่ผ่านการตรวจเลขตรวจสอบ กรุณาตรวจอีกครั้ง');
    }
  } else if (type === 'hn') {
    if (!/^[A-Z0-9][A-Z0-9/_-]{0,29}$/.test(normalized)) throw invalid('HN ใช้ตัวอักษรอังกฤษ ตัวเลข / _ หรือ - ความยาวไม่เกิน 30 ตัว');
  } else if (!/^[A-Z0-9]{5,20}$/.test(normalized)) {
    throw invalid('เลขหนังสือเดินทางใช้ตัวอักษรอังกฤษและตัวเลข 5–20 ตัว');
  }
  return { type, value: normalized };
}

function encryptionKey() {
  const configured = process.env.PATIENT_ID_ENCRYPTION_KEY || '';
  const key = Buffer.from(configured, 'base64');
  if (key.length !== 32 || key.toString('base64') !== configured) {
    throw Object.assign(new Error('ระบบยังไม่พร้อมรับข้อมูลระบุตัวผู้ป่วย กรุณาติดต่อเจ้าหน้าที่'), { status: 503 });
  }
  return key;
}

export function identifierHash(identifier, key = encryptionKey()) {
  const lookupKey = crypto.createHmac('sha256', key).update('patient-identifier-lookup-v1').digest();
  return crypto.createHmac('sha256', lookupKey).update(`${identifier.type}:${identifier.value}`).digest('hex');
}

export function encryptIdentifier(identifier) {
  if (!identifier) return { type: null, encrypted: null, hash: null, last4: null };
  const key = encryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from('patient-identifier:' + identifier.type));
  const ciphertext = Buffer.concat([cipher.update(identifier.value, 'utf8'), cipher.final()]);
  return {
    type: identifier.type,
    encrypted: ['v1', iv.toString('base64'), cipher.getAuthTag().toString('base64'), ciphertext.toString('base64')].join(':'),
    hash: identifierHash(identifier, key),
    last4: identifier.value.length > 4 ? identifier.value.slice(-4) : ''
  };
}

export function decryptIdentifier(type, encrypted) {
  const [version, iv, tag, ciphertext, extra] = String(encrypted).split(':');
  if (version !== 'v1' || !iv || !tag || !ciphertext || extra) throw new Error('Invalid encrypted identifier');
  const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(iv, 'base64'));
  decipher.setAAD(Buffer.from('patient-identifier:' + type));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64')), decipher.final()]).toString('utf8');
}

export function maskedIdentifier(type, last4) {
  return type ? { type, label: identifierLabels[type], masked: '••••' + (last4 || '') } : null;
}
