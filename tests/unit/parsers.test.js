import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { looksLikeWhatsApp, parseWhatsApp, parseMemoryPaste, parseTelegram, parseKeepNote, parseChatGPT, parseClaude, parseNotes } from '../../src/app/importers/parsers.js';

const fixture = readFileSync(new URL('../e2e/fixtures/selfchat.txt', import.meta.url), 'utf8');

test('WhatsApp iOS export, day first', () => {
  assert.ok(looksLikeWhatsApp(fixture));
  const s = parseWhatsApp(fixture);
  assert.equal(s.items[0].date, '2026-09-14');
  assert.equal(s.items[0].time, '08:12');
  assert.equal(s.items[0].author, 'Maya');
  assert.equal(s.media, 1);
  assert.equal(s.items.length, 11);
  assert.deepEqual(s.authors, ['Maya']);
});

test('WhatsApp Android export, month first with 12-hour times and multi-line messages', () => {
  const text = [
    '12/24/25, 9:05 PM - Messages and calls are end-to-end encrypted.',
    '12/24/25, 9:05 PM - Ana: flight home jan 3',
    'gate opens 6am',
    '1/2/26, 12:15 AM - Ana: <Media omitted>',
    '1/2/26, 12:16 AM - Ben: ok',
  ].join('\n');
  const s = parseWhatsApp(text);
  assert.equal(s.items.length, 2);
  assert.equal(s.items[0].date, '2025-12-24');
  assert.equal(s.items[0].time, '21:05');
  assert.equal(s.items[0].text, 'flight home jan 3\ngate opens 6am');
  assert.equal(s.items[1].time, '00:16');
  assert.equal(s.media, 1);
  assert.deepEqual(s.authors.sort(), ['Ana', 'Ben']);
});

test('WhatsApp ambiguous dates follow the locale hint', () => {
  const text = '03/04/26, 10:00 - Me: note one\n05/06/26, 11:00 - Me: note two';
  assert.equal(parseWhatsApp(text).items[0].date, '2026-04-03');
  assert.equal(parseWhatsApp(text, { preferMonthFirst: true }).items[0].date, '2026-03-04');
});

test('memory paste: dates, bullets and code fences', () => {
  const s = parseMemoryPaste('```\n[2025-02-11] - Works in Toronto.\n- Likes short answers\n\n```\nThat is everything.', 'ChatGPT');
  assert.equal(s.items.length, 3);
  assert.equal(s.items[0].date, '2025-02-11');
  assert.equal(s.items[0].text, 'Works in Toronto.');
  assert.equal(s.items[1].text, 'Likes short answers');
  assert.match(s.label, /ChatGPT/);
});

test('Telegram saved messages JSON', () => {
  const s = parseTelegram({ name: 'Saved Messages', messages: [
    { type: 'message', date: '2026-11-03T12:15:52', from: 'Maya', text: 'call the bank' },
    { type: 'message', date: '2026-11-04T09:00:00', from: 'Maya', text: [{ type: 'link', text: 'https://x.y' }, ' read later'] },
    { type: 'service', date: '2026-11-04T09:00:00', text: '' },
  ] });
  assert.equal(s.items.length, 2);
  assert.equal(s.items[0].date, '2026-11-03');
  assert.equal(s.items[1].text, 'https://x.y read later');
});

test('Google Keep note', () => {
  const it = parseKeepNote({ title: 'Packing', textContent: '', listContent: [{ text: 'passport', isChecked: false }, { text: 'charger', isChecked: true }], userEditedTimestampUsec: Date.UTC(2026, 10, 1) * 1000, isTrashed: false });
  assert.equal(it.date, '2026-11-01');
  assert.match(it.text, /Packing/);
  assert.match(it.text, /passport/);
  assert.equal(parseKeepNote({ title: 'x', textContent: 'gone', isTrashed: true }), null);
});

test('ChatGPT and Claude exports keep only self-descriptions', () => {
  const gpt = parseChatGPT([{ title: 't', mapping: {
    a: { message: { author: { role: 'user' }, create_time: 1765000000, content: { parts: ["I'm a nurse in Leeds and I'm training for a 10k"] } } },
    b: { message: { author: { role: 'user' }, create_time: 1765000100, content: { parts: ['What is the capital of Peru?'] } } },
    c: { message: { author: { role: 'assistant' }, create_time: 1765000200, content: { parts: ['I am an AI'] } } },
  } }]);
  assert.equal(gpt.items.length, 1);
  assert.match(gpt.items[0].text, /nurse/);
  const claude = parseClaude([{ name: 'c', chat_messages: [
    { sender: 'human', created_at: '2026-10-02T10:00:00Z', text: 'My sister is getting married in June, help me plan a toast' },
    { sender: 'assistant', created_at: '2026-10-02T10:00:05Z', text: 'Sure' },
  ] }]);
  assert.equal(claude.items.length, 1);
  assert.equal(claude.items[0].date, '2026-10-02');
});

test('plain notes split long notes by paragraph', () => {
  const long = Array.from({ length: 6 }, (_, i) => `Paragraph ${i} ` + 'x'.repeat(200)).join('\n\n');
  const s = parseNotes([{ name: 'a.md', text: 'short note', lastModified: Date.UTC(2026, 0, 2) }, { name: 'b.md', text: long }]);
  assert.equal(s.items[0].date, '2026-01-02');
  assert.ok(s.items.length >= 4);
  assert.ok(s.items.every((i) => i.text.length <= 610));
});
