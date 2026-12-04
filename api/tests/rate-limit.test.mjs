import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clearRateLimits, clientAddress, createRateLimiter } from '../rate-limit.js';

const response = () => ({
  headers: {}, statusCode: 200, body: null,
  set(name, value) { this.headers[name] = value; return this; },
  status(value) { this.statusCode = value; return this; },
  json(value) { this.body = value; return this; }
});

test('rate limiter blocks excess requests and returns retry metadata', () => {
  clearRateLimits();
  const limiter = createRateLimiter({ name: 'test', limit: 2, windowMs: 60_000, key: () => 'client' });
  const req = {};
  for (let attempt = 0; attempt < 2; attempt++) {
    const res = response(); let continued = false;
    limiter(req, res, () => { continued = true; });
    assert.equal(continued, true); assert.equal(res.headers['RateLimit-Limit'], '2');
  }
  const blocked = response(); let continued = false;
  limiter(req, blocked, () => { continued = true; });
  assert.equal(continued, false); assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers['Retry-After']) >= 1);
  assert.match(blocked.body.error, /บ่อยเกินไป/);
});

test('trusted loopback proxy address is used without trusting remote spoofing', () => {
  assert.equal(clientAddress({ socket: { remoteAddress: '127.0.0.1' }, get: () => '192.0.2.5' }), '192.0.2.5');
  assert.equal(clientAddress({ socket: { remoteAddress: '198.51.100.8' }, get: () => '192.0.2.5' }), '198.51.100.8');
});
