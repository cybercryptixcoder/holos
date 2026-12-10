import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantsPreCheck, wantsDueCheck, wantsStaleCheck, checkinsToAdd, checkinText } from '../../shared/checkins.js';

const T = '2026-12-10';
const plan = (over = {}) => ({ id: 'p', type: 'fact', category: 'plans', statement: 'Jazz night', date: '2026-12-13', time: '19:00', status: 'current', state: 'planned', createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z', ...over });

test('a plan later this week, written a while ago, asks "Still going?"', () => {
  assert.equal(wantsPreCheck(plan(), T), true);
  assert.equal(wantsPreCheck(plan({ updatedAt: '2026-12-09T22:00:00Z' }), T), false, 'just written: no need to ask');
  assert.equal(wantsPreCheck(plan({ date: '2026-12-10' }), T), false, 'today is too late to ask');
  assert.equal(wantsPreCheck(plan({ date: '2026-12-20' }), T), false, 'more than six days out');
  assert.equal(wantsPreCheck(plan({ preAsked: true }), T), false, 'asked once');
  assert.equal(wantsPreCheck(plan({ repeat: 'weekly' }), T), false, 'repeating plans are not asked');
  assert.equal(wantsPreCheck(plan({ category: 'work' }), T), false, 'only plans and events');
});

test('a passed plan with an unknown outcome asks "Did it happen?"', () => {
  assert.equal(wantsDueCheck(plan({ date: '2026-12-08' }), T), true);
  assert.equal(wantsDueCheck(plan({ date: '2026-12-08', state: null }), T), false);
  assert.equal(wantsDueCheck(plan({ date: '2026-11-01' }), T), false, 'too long ago');
  assert.equal(wantsDueCheck(plan({ date: '2026-12-08', checkinAsked: true }), T), false);
});

test('an interest unseen for six months asks "Still true?", one a day', () => {
  const sig = (id, lastSeen) => ({ id, type: 'signal', category: 'interests', statement: id, status: 'current', lastSeen, createdAt: '2025-01-01T00:00:00Z' });
  assert.equal(wantsStaleCheck(sig('a', '2026-01-01'), T), true);
  assert.equal(wantsStaleCheck(sig('a', '2026-11-01'), T), false);
  const add = checkinsToAdd([sig('a', '2026-01-01'), sig('b', '2025-12-01'), plan()], [], T, {});
  assert.deepEqual(add, [{ checkin: 'pre', entryId: 'p' }, { checkin: 'stale', entryId: 'b' }]);
  assert.deepEqual(checkinsToAdd([sig('a', '2026-01-01')], [], T, { lastCheckin: T }), []);
});

test('nothing is asked twice while a check-in is waiting', () => {
  assert.deepEqual(checkinsToAdd([plan()], [{ kind: 'checkin', entryId: 'p' }], T, {}), []);
});

test('the words of a check-in name the card and its date', () => {
  const w = checkinText('pre', plan(), T);
  assert.equal(w.title, 'Still going?');
  assert.equal(w.body, 'Jazz night, Sun, Dec 13, 7 pm');
  assert.deepEqual(w.answers.map(([a]) => a), ['going', 'not']);
});
