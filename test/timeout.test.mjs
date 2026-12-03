// node --no-warnings --test test/timeout.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { withTimeout } from '../src/timeout.ts';

test('a call that never answers fails after the limit; a quick one passes; 0 means no limit', async () => {
  await assert.rejects(withTimeout(new Promise(() => {}), 30, () => new Error('too slow')), /too slow/);
  assert.equal(await withTimeout(new Promise((r) => setTimeout(() => r(7), 5)), 200, () => new Error('x')), 7);
  await assert.rejects(withTimeout(Promise.reject(new Error('boom')), 200, () => new Error('x')), /boom/);
  assert.equal(await withTimeout(new Promise((r) => setTimeout(() => r(1), 40)), 0, () => new Error('x')), 1);
});
