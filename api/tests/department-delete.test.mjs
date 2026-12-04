import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('only admins can delete unused departments; linked data and history are preserved', async () => {
  const fixture = await createTestServer({ kioskDepartmentMap: { OPD: 'MAP' } });
  const { db, origin, password, clock } = fixture;
  const login = async username => (await (await fetch(origin + '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }) })).json()).token;
  const remove = (id, token) => fetch(origin + '/api/admin/departments/' + id, { method: 'DELETE', headers: token ? { Authorization: `Bearer ${token}` } : {} });
  const create = async code => (await db.query('INSERT INTO departments (name,code) VALUES (?,?)', ['Synthetic ' + code, code])).insertId;
  try {
    const admin = await login('test_admin'), reception = await login('test_reception'), clinic = await login('test_med');
    const id = await create('DEL');
    assert.equal((await remove(id)).status, 401);
    assert.equal((await remove(id, clinic)).status, 403);
    assert.equal((await remove(id, reception)).status, 403);
    for (const invalid of ['bad','0','-1','1.5','9007199254740992']) assert.equal((await remove(invalid, admin)).status, 400);
    assert.equal((await remove(999999, admin)).status, 404);
    await db.query('INSERT INTO system_settings (setting_key,setting_value) VALUES (?,?)', ['department_booking_' + id, '{}']);
    const results = await Promise.all([remove(id, admin), remove(id, admin)]);
    assert.deepEqual(results.map(response => response.status).sort(), [200,404]);
    const [removed] = await db.query('SELECT COUNT(*) total FROM departments WHERE id=?', [id]); assert.equal(removed.total, 0);
    const [settings] = await db.query('SELECT COUNT(*) total FROM system_settings WHERE setting_key=?', ['department_booking_' + id]); assert.equal(settings.total, 0);
    const [audit] = await db.query("SELECT COUNT(*) total FROM system_audit_logs WHERE action='department_deleted' AND target_id=?", [String(id)]); assert.equal(audit.total, 1);
    const linked = await create('HIST');
    await db.query("INSERT INTO appointments (queue_number,department_id,patient_name,symptoms,phone,appointment_date,appointment_time,status) VALUES ('001',?,'Synthetic history','','',?,'09:00','cancelled')", [linked, clock.today]);
    assert.equal((await remove(linked, admin)).status, 409, 'Even cancelled history must not be deleted');
    const staffId = await create('STAFF'); await db.query("UPDATE admin_users SET department_id=? WHERE username='test_med'", [staffId]);
    assert.equal((await remove(staffId, admin)).status, 409);
    const videoId = await create('VIDEO'); const video = await db.query("INSERT INTO display_videos (title) VALUES ('Synthetic video')");
    await db.query('INSERT INTO display_video_departments (display_video_id,department_id) VALUES (?,?)', [video.insertId, videoId]);
    assert.equal((await remove(videoId, admin)).status, 409, 'Must not silently broaden a department-specific video to all departments');
    const mappedId = await create('MAP'); assert.equal((await remove(mappedId, admin)).status, 409);
    const [links] = await db.query('SELECT COUNT(*) total FROM display_video_departments WHERE department_id=?', [videoId]); assert.equal(links.total, 1);
    const [staff] = await db.query("SELECT department_id FROM admin_users WHERE username='test_med'"); assert.equal(staff.department_id, staffId);
    const [history] = await db.query('SELECT COUNT(*) total FROM appointments WHERE department_id=?', [linked]); assert.equal(history.total, 1);
    const inactive = await create('INACT'); await db.query('UPDATE departments SET is_active=0 WHERE id=?', [inactive]); assert.equal((await remove(inactive, admin)).status, 200);
  } finally { await fixture.close(); }
});
