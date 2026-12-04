import 'dotenv/config';
import crypto from 'node:crypto';
import mariadb from 'mariadb';
import { promisify } from 'node:util';

const scrypt = promisify(crypto.scrypt);
const [username, password, ...nameParts] = process.argv.slice(2);
const displayName = nameParts.join(' ') || username;

if (!username || !password || username.length < 3 || password.length < 8) {
  console.error('วิธีใช้: npm run create-admin -- <username> <passwordอย่างน้อย8ตัว> <ชื่อที่แสดง>');
  process.exit(1);
}

const salt = crypto.randomBytes(16).toString('hex');
const derivedKey = await scrypt(password, salt, 64);
const passwordHash = `scrypt:${salt}:${Buffer.from(derivedKey).toString('hex')}`;
const pool = mariadb.createPool({
  host: process.env.DB_HOST, port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER, password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME, connectionLimit: 1, bigIntAsNumber: true, insertIdAsNumber: true
});

try {
  await pool.query(
    `INSERT INTO admin_users (username,display_name,password_hash,role) VALUES (?,?,?,'admin')
     ON DUPLICATE KEY UPDATE display_name=VALUES(display_name),password_hash=VALUES(password_hash),role='admin',is_active=1`,
    [username.trim().toLowerCase(), displayName, passwordHash]
  );
  console.log(`สร้างหรืออัปเดตบัญชี ${username} เรียบร้อย`);
} finally {
  await pool.end();
}
