import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextOccurrence, bucketFor, formatDate, formatTime, daysBetween, addDays, todayIn, weekContext } from '../../shared/dates.js';

test('repeating dates roll forward', () => {
  assert.equal(nextOccurrence({ date: '2024-12-21', repeat: 'yearly' }, '2026-12-09'), '2026-12-21');
  assert.equal(nextOccurrence({ date: '2024-03-02', repeat: 'yearly' }, '2026-12-09'), '2027-03-02');
  assert.equal(nextOccurrence({ date: '2024-02-29', repeat: 'yearly' }, '2026-12-09'), '2027-02-28');
  assert.equal(nextOccurrence({ date: '2026-11-01', repeat: 'monthly' }, '2026-12-09'), '2027-01-01');
  assert.equal(nextOccurrence({ date: '2026-10-31', repeat: 'monthly' }, '2026-11-09'), '2026-11-30');
  assert.equal(nextOccurrence({ date: '2026-12-01', repeat: 'weekly' }, '2026-12-09'), '2026-12-15');
  assert.equal(nextOccurrence({ date: '2026-12-20' }, '2026-12-09'), '2026-12-20');
  assert.equal(nextOccurrence({ date: null }, '2026-12-09'), null);
});

test('week buckets are Monday-based', () => {
  const wed = '2026-12-09';
  assert.equal(bucketFor('2026-12-09', wed), 'Today');
  assert.equal(bucketFor('2026-12-10', wed), 'Tomorrow');
  assert.equal(bucketFor('2026-12-13', wed), 'This week');
  assert.equal(bucketFor('2026-12-14', wed), 'Next week');
  assert.equal(bucketFor('2026-12-20', wed), 'Next week');
  assert.equal(bucketFor('2026-12-21', wed), 'Later');
  assert.equal(bucketFor('2026-12-01', wed), 'Past');
});

test('formatting', () => {
  assert.equal(formatTime('19:00'), '7 pm');
  assert.equal(formatTime('00:30'), '12:30 am');
  assert.equal(formatTime('12:05'), '12:05 pm');
  assert.match(formatDate('2026-12-16', '2026-12-09'), /Wed, Dec 16/);
  assert.equal(daysBetween('2026-12-09', '2027-01-01'), 23);
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
});

test('today in a time zone', () => {
  const now = new Date('2026-12-10T03:30:00Z');
  assert.equal(todayIn('America/New_York', now), '2026-12-09');
  assert.equal(todayIn('Asia/Kolkata', now), '2026-12-10');
});

test('week context names the coming days', () => {
  const w = weekContext('2026-12-09');
  assert.match(w, /2026-12-09/);
  assert.match(w, /Wednesday/);
  assert.match(w, /2026-12-07 to 2026-12-13/);
  assert.match(w, /2026-12-14 to 2026-12-20/);
});
