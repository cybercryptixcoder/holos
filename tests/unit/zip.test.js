import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { readZip } from '../../src/app/importers/zip.js';

test('reads stored and deflated zip entries', async () => {
  const bytes = readFileSync(new URL('./fixtures/export.zip', import.meta.url));
  const entries = await readZip(new File([bytes], 'export.zip'));
  const names = entries.map((e) => e.name).sort();
  assert.deepEqual(names, ['Keep/Packing.json', 'WhatsApp Chat with Notes.txt']);
  const chat = await entries.find((e) => e.name.endsWith('.txt')).text();
  assert.match(chat, /pocketmap/);
  const keep = JSON.parse(await entries.find((e) => e.name.endsWith('.json')).text());
  assert.equal(keep.title, 'Packing');
});

test('rejects a file that is not a zip', async () => {
  await assert.rejects(readZip(new File([new Uint8Array(100)], 'nope.zip')));
});
