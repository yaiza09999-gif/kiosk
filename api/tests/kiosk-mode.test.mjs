import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import vm from 'node:vm';
import { once } from 'node:events';
import { createGateway } from '../../kiosk/gateway.mjs';

test('client simulation requires server-marked demo config and a visible demo banner', async () => {
  const parent = path.resolve(import.meta.dirname, '../../.local/kiosk-tests');
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, 'mode-'));
  const credentialsFile = path.join(directory, 'credentials.json');
  await fs.writeFile(credentialsFile, JSON.stringify({ kioskId: 'mode-test', apiKey: 'mqk_' + crypto.randomBytes(32).toString('base64url') }));
  const client = await fs.readFile(path.resolve(import.meta.dirname, '../../kiosk/api-client.js'), 'utf8');
  try {
    for (const demoMode of [false, true]) {
      const gateway = await createGateway({ baseUrl: 'http://127.0.0.1:1/api/kiosk/v1', credentialsFile, demoMode }, { allowInsecureLoopback: true });
      try {
        gateway.listen(0, '127.0.0.1'); await once(gateway, 'listening');
        const base = `http://127.0.0.1:${gateway.address().port}`;
        const config = await (await fetch(base + '/api-config.js')).text();
        const html = await (await fetch(base + '/')).text();
        assert.equal(html.includes('id="demoEnvironmentBanner"'), demoMode);
        for (const search of ['', '?backend=mock']) {
          const context = vm.createContext({ window: {}, location: { search }, URLSearchParams });
          vm.runInContext(config, context); vm.runInContext(client, context);
          assert.equal(context.window.HOSPITAL_API_CONFIG.allowMock, demoMode);
          assert.equal(context.window.HospitalApi.mode, demoMode && search ? 'mock' : 'api');
        }
      } finally {
        gateway.closeAllConnections(); await new Promise(resolve => gateway.close(resolve));
      }
    }
  } finally {
    if (directory.startsWith(parent + path.sep)) await fs.rm(directory, { recursive: true, force: true });
  }
});
