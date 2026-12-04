import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createTestServer } from './helpers/test-server.mjs';

const request = async (origin, url, options = {}) => {
  const response = await fetch(origin + url, options);
  const type = response.headers.get('content-type') || '';
  const body = type.includes('json') ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { response, body };
};

test('local educational videos upload, stream, reorder and delete', async t => {
  const fixture = await createTestServer(); t.after(fixture.close);
  const login = await request(fixture.origin, '/api/admin/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: 'test_admin', password: fixture.password }) });
  assert.equal(login.response.status, 200); const headers = { Authorization: `Bearer ${login.body.token}` };
  const mp4 = Buffer.concat([Buffer.from([0,0,0,24]), Buffer.from('ftypisom'), Buffer.alloc(128, 7)]);
  const uploaded = await request(fixture.origin, '/api/admin/display-videos/upload?title=' + encodeURIComponent('ล้างมือให้ถูกต้อง') + '&departmentIds=1', { method: 'POST', headers: { ...headers, 'Content-Type': 'video/mp4' }, body: mp4 });
  assert.equal(uploaded.response.status, 201);
  const list = await request(fixture.origin, '/api/admin/display-videos', { headers });
  assert.equal(list.body.rows.length, 1); assert.equal(list.body.rows[0].source_type, 'local'); assert.deepEqual(list.body.rows[0].department_ids, [1]);
  const filename = list.body.rows[0].media_filename;
  const ranged = await request(fixture.origin, '/api/display-media/' + filename, { headers: { Range: 'bytes=4-11' } });
  assert.equal(ranged.response.status, 206); assert.equal(ranged.body.toString(), 'ftypisom');
  const publicList = await request(fixture.origin, '/api/display-videos?department=MED');
  assert.equal(publicList.body.rows[0].media_filename, filename);
  const otherDepartment = await request(fixture.origin, '/api/display-videos?department=PED');
  assert.equal(otherDepartment.body.rows.length, 0);
  const future = await request(fixture.origin, '/api/admin/display-videos', { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'อนาคต', youtubeUrl: 'https://www.youtube.com/watch?v=abcdefghijk', startsAt: '2099-01-01T08:00', endsAt: '2099-01-02T08:00', departmentIds: [] }) });
  assert.equal(future.response.status, 201);
  assert.equal((await request(fixture.origin, '/api/display-videos?department=MED')).body.rows.length, 1);
  const badOrder = await request(fixture.origin, '/api/admin/display-videos/' + uploaded.body.id, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ sortOrder: 0 }) });
  assert.equal(badOrder.response.status, 400);
  const edited = await request(fixture.origin, '/api/admin/display-videos/' + uploaded.body.id, { method: 'PATCH', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'ล้างมือ (แก้ไข)', departmentIds: [], startsAt: '', endsAt: '', sortOrder: 2 }) });
  assert.equal(edited.response.status, 200);
  const reordered = await request(fixture.origin, '/api/admin/display-videos', { headers });
  assert.equal(reordered.body.rows.length, 2);
  assert.equal(reordered.body.rows[0].id, future.body.id);
  assert.equal(reordered.body.rows[1].title, 'ล้างมือ (แก้ไข)');
  assert.deepEqual(reordered.body.rows[1].department_ids, []);
  const deleted = await request(fixture.origin, '/api/admin/display-videos/' + uploaded.body.id, { method: 'DELETE', headers });
  assert.equal(deleted.response.status, 200);
  const root = path.resolve(import.meta.dirname, '../..');
  await assert.rejects(fs.access(path.join(root, '.local', 'media', filename)));
});
