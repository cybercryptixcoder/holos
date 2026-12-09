import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes, aesKey, sealJson, openJson, connectionKey, b64u, unb64u, randomId } from '../../shared/crypto.js';

test('sealed JSON opens with the same key and AAD only', async () => {
  const key = await aesKey(randomBytes(32));
  const blob = await sealJson(key, { a: 1, s: 'héllo' }, 'v1:e_1');
  assert.deepEqual(await openJson(key, blob, 'v1:e_1'), { a: 1, s: 'héllo' });
  await assert.rejects(openJson(key, blob, 'v1:e_2'));
  const other = await aesKey(randomBytes(32));
  await assert.rejects(openJson(other, blob, 'v1:e_1'));
});

test('connection keys are derived per connection', async () => {
  const secret = b64u(randomBytes(32));
  const k1 = await connectionKey(secret, 'c1');
  const k1b = await connectionKey(secret, 'c1');
  const k2 = await connectionKey(secret, 'c2');
  const blob = await sealJson(k1, { ok: true }, 'snapshot:c1');
  assert.deepEqual(await openJson(k1b, blob, 'snapshot:c1'), { ok: true });
  await assert.rejects(openJson(k2, blob, 'snapshot:c1'));
});

test('base64url round trip and ids', () => {
  const b = randomBytes(33);
  assert.deepEqual(unb64u(b64u(b)), b);
  assert.match(randomId(), /^[A-Za-z0-9_-]{16}$/);
});
