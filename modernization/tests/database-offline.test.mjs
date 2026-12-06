import assert from 'node:assert/strict';
import { test } from 'node:test';

test('readiness reports service unavailable with PostgreSQL stopped', async () => {
  const readiness = await fetch('http://127.0.0.1:5087/readyz', {
    signal: AbortSignal.timeout(15_000),
  });
  assert.equal(readiness.status, 503);
});
