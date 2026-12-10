// Check-ins keep the cards true. They never plan anything; they only ask whether a card still holds.
// Pure functions over plain card objects, so the app and the service worker decide the same way.
import { isIsoDate, daysBetween, formatDate, formatTime } from './dates.js';

// A plan in the next few days that was written down a while ago: "Still going?"
export function wantsPreCheck(e, t) {
  if (e.status !== 'current' || e.type !== 'fact' || e.category !== 'plans') return false;
  if (!isIsoDate(e.date) || e.repeat || e.preAsked || e.state === 'done' || e.state === 'idea') return false;
  const until = daysBetween(t, e.date);
  if (until < 1 || until > 6) return false;
  const written = String(e.updatedAt || e.createdAt || '').slice(0, 10);
  return isIsoDate(written) && daysBetween(written, t) >= 2;
}

// A plan or deadline that has passed with its outcome unknown: "Did it happen?"
export function wantsDueCheck(e, t) {
  if (e.status !== 'current' || !isIsoDate(e.date) || e.repeat || e.checkinAsked) return false;
  if (!(e.state === 'planned' || e.state === 'in_progress')) return false;
  if (!['work', 'projects', 'plans'].includes(e.category)) return false;
  const end = e.endDate || e.date;
  return end < t && daysBetween(end, t) <= 14;
}

// An interest or habit not seen in six months: "Still true?"
export function wantsStaleCheck(e, t) {
  if (e.status !== 'current' || e.type !== 'signal' || e.checkinAsked) return false;
  const seen = e.lastSeen || String(e.createdAt || '').slice(0, 10);
  return isIsoDate(seen) && daysBetween(seen, t) > 180;
}

// The check-ins to add now. At most one stale-interest question a day; dated ones as they come up.
export function checkinsToAdd(entries, cards, t, { lastCheckin } = {}) {
  const pending = new Set(cards.filter((c) => c.kind === 'checkin').map((c) => c.entryId));
  const out = [];
  for (const e of entries) {
    if (pending.has(e.id)) continue;
    if (wantsPreCheck(e, t)) out.push({ checkin: 'pre', entryId: e.id });
    else if (wantsDueCheck(e, t)) out.push({ checkin: 'due', entryId: e.id });
  }
  if (lastCheckin !== t) {
    const stale = entries
      .filter((e) => !pending.has(e.id) && wantsStaleCheck(e, t))
      .sort((a, b) => String(a.lastSeen || '').localeCompare(String(b.lastSeen || '')))[0];
    if (stale) out.push({ checkin: 'stale', entryId: stale.id });
  }
  return out;
}

const whenOf = (e, t) => formatDate(e.date, t) + (e.time ? `, ${formatTime(e.time)}` : '');

// The words for a check-in, on the card and in the notification. Answers are [id, label].
export function checkinText(kind, e, t) {
  if (kind === 'pre') {
    return { title: 'Still going?', body: `${e.statement}, ${whenOf(e, t)}`, question: `This is ${whenOf(e, t)}. Still going?`, answers: [['going', 'Still going'], ['not', 'Not anymore']] };
  }
  if (kind === 'due') {
    return { title: 'Did this happen?', body: `${e.statement}, ${formatDate(e.date, t)}`, question: `This was ${formatDate(e.date, t)}. Did it happen?`, answers: [['done', 'Done'], ['open', 'Still open']] };
  }
  return { title: 'Still true?', body: e.statement, question: "You haven't added anything about this in a while. Still true?", answers: [['yes', 'Yes'], ['no', 'Not anymore']] };
}
