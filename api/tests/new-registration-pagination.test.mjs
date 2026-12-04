import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTestServer } from './helpers/test-server.mjs';

test('pending registrations paginate beyond 100 without losing counts or exposing identifiers', async () => {
  const fixture = await createTestServer();
  const { origin, password, clock } = fixture;
  const post = (path, body, headers = {}) => fetch(origin + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const token = (await (await post('/api/admin/login', { username: 'test_admin', password })).json()).token;
    const get = query => fetch(origin + '/api/admin/new-registrations?date=' + clock.today + '&' + query, { headers: { Authorization: `Bearer ${token}` } });
    for (let index = 0; index < 101; index++) {
      const response = await post('/api/kiosk/v1/registration/patients', { citizenId: '099' + String(index).padStart(10, '0'), first: 'Synthetic', last: 'Pagination ' + index, addressDetail: 'Synthetic address', province: 'ชัยภูมิ', amphoe: 'จัตุรัส', tambon: 'บ้านกอก', zip: '36130' }, fixture.kioskHeaders);
      assert.equal(response.status, 201);
    }
    const first = await (await get('page=1')).json(), second = await (await get('page=2')).json();
    assert.equal(first.total, 101); assert.equal(first.rows.length, 100); assert.equal(first.pages, 2);
    assert.equal(second.total, 101); assert.equal(second.rows.length, 1); assert.equal(second.page, 2);
    assert.equal(new Set([...first.rows, ...second.rows].map(row => row.id)).size, 101);
    assert.ok(!JSON.stringify(second).includes('profile_encrypted')); assert.ok(!JSON.stringify(second).includes('0990000000'));
    const clamped = await (await get('page=999')).json(); assert.equal(clamped.page, 2); assert.equal(clamped.total, 101);
    for (const query of ['page[x]=1','page=0','page=-1','page=1.5','page=9007199254740992']) assert.equal((await get(query)).status, 400);
  } finally { await fixture.close(); }
});
