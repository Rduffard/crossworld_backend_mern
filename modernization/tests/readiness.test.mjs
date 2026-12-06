import assert from 'node:assert/strict';
import { setTimeout } from 'node:timers/promises';
import { test } from 'node:test';

const origin = 'http://127.0.0.1:5087';
const requestTimeout = 15_000;

test('the Workshop API reads the PostgreSQL fixture over HTTP', async () => {
  let response;
  for (let attempt = 0; attempt < 30; attempt++) {
    try {
      response = await fetch(`${origin}/readyz`, { signal: AbortSignal.timeout(requestTimeout) });
      if (response.ok) break;
    } catch (error) {
      if (error.name !== 'TimeoutError' && error.cause?.code !== 'ECONNREFUSED') throw error;
    }
    await setTimeout(1000);
  }
  assert.equal(response?.status, 200, 'the database and fixture must be ready');

  const fixture = await fetch(`${origin}/workshop/fixture`, { signal: AbortSignal.timeout(requestTimeout) });
  assert.equal(fixture.status, 200);
  assert.deepEqual(await fixture.json(), { id: 1, title: 'Synthetic Squash fixture' });

  const mutation = await fetch(`${origin}/workshop/fixture`, { method: 'POST', signal: AbortSignal.timeout(requestTimeout) });
  assert.equal(mutation.status, 405);
});

test('the staging API publishes its OpenAPI contract and interactive UI', async () => {
  const spec = await fetch(`${origin}/openapi/v1.json`, { signal: AbortSignal.timeout(requestTimeout) });
  assert.equal(spec.status, 200);
  const paths = (await spec.json()).paths;
  assert.ok(paths['/readyz'].get.responses['503']);
  assert.ok(paths['/workshop/fixture'].get.responses['200'].content['application/json'].schema);
  assert.ok(paths['/workshop/fixture'].get.responses['404']);

  const ui = await fetch(`${origin}/swagger/index.html`, { signal: AbortSignal.timeout(requestTimeout) });
  assert.equal(ui.status, 200);
  assert.match(await ui.text(), /swagger-ui-bundle\.js/u);

  const bundle = await fetch(`${origin}/swagger/swagger-ui-bundle.js`, { signal: AbortSignal.timeout(requestTimeout) });
  assert.equal(bundle.status, 200);
  await bundle.body.cancel();
});
