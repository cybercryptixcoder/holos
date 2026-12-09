// Calendar-date helpers. Dates are plain 'YYYY-MM-DD' strings and all arithmetic is done in UTC
// on those strings, so nothing shifts when the reader's time zone differs from the writer's.

const DAY = 86400000;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
export const HH_MM = /^([01]\d|2[0-3]):[0-5]\d$/;

export function isIsoDate(s) {
  if (typeof s !== 'string' || !ISO_DATE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

export function todayIn(tz, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: tz || 'UTC', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function toUtc(iso) {
  return Date.UTC(+iso.slice(0, 4), +iso.slice(5, 7) - 1, +iso.slice(8, 10));
}

export function fromUtc(ms) {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(iso, n) {
  return fromUtc(toUtc(iso) + n * DAY);
}

export function daysBetween(a, b) {
  return Math.round((toUtc(b) - toUtc(a)) / DAY);
}

export function weekdayOf(iso) {
  return WEEKDAYS[new Date(toUtc(iso)).getUTCDay()];
}

export function weekdayLong(iso) {
  return new Date(toUtc(iso)).toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' });
}

// "Wed, Dec 16" (adds the year when it differs from `today`).
export function formatDate(iso, today) {
  if (!isIsoDate(iso)) return '';
  const d = new Date(toUtc(iso));
  let s = `${WEEKDAYS[d.getUTCDay()]}, ${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
  if (!today || iso.slice(0, 4) !== today.slice(0, 4)) s += `, ${iso.slice(0, 4)}`;
  return s;
}

export function formatShort(iso) {
  if (!isIsoDate(iso)) return '';
  const d = new Date(toUtc(iso));
  return `${MONTHS[d.getUTCMonth()]} ${d.getUTCDate()}`;
}

// "7:00 pm"
export function formatTime(hhmm) {
  if (!hhmm || !HH_MM.test(hhmm)) return '';
  let h = +hhmm.slice(0, 2);
  const m = hhmm.slice(3, 5);
  const ap = h >= 12 ? 'pm' : 'am';
  h = h % 12 || 12;
  return m === '00' ? `${h} ${ap}` : `${h}:${m} ${ap}`;
}

// Next date on or after `today` for a repeating card; the card's own date otherwise.
export function nextOccurrence(entry, today) {
  if (!isIsoDate(entry.date)) return null;
  if (!entry.repeat) return entry.date;
  let d = entry.date;
  if (d >= today) return d;
  if (entry.repeat === 'weekly') {
    const k = Math.ceil(daysBetween(d, today) / 7);
    return addDays(d, k * 7);
  }
  const y0 = +d.slice(0, 4), m0 = +d.slice(5, 7), day = +d.slice(8, 10);
  const clamp = (y, m) => {
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return `${y}-${String(m).padStart(2, '0')}-${String(Math.min(day, last)).padStart(2, '0')}`;
  };
  if (entry.repeat === 'yearly') {
    let y = +today.slice(0, 4);
    let c = clamp(y, m0);
    if (c < today) c = clamp(y + 1, m0);
    return c;
  }
  if (entry.repeat === 'monthly') {
    let y = +today.slice(0, 4), m = +today.slice(5, 7);
    let c = clamp(y, m);
    if (c < today) {
      m += 1;
      if (m > 12) { m = 1; y += 1; }
      c = clamp(y, m);
    }
    return c < `${y0}-${String(m0).padStart(2, '0')}-01` ? d : c;
  }
  return d;
}

// Monday-based week bucket labels relative to today.
export function bucketFor(iso, today) {
  const diff = daysBetween(today, iso);
  if (diff < 0) return 'Past';
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  const dow = (new Date(toUtc(today)).getUTCDay() + 6) % 7; // 0 = Monday
  const daysLeftThisWeek = 6 - dow;
  if (diff <= daysLeftThisWeek) return 'This week';
  if (diff <= daysLeftThisWeek + 7) return 'Next week';
  return 'Later';
}

export function weekContext(today) {
  const dow = (new Date(toUtc(today)).getUTCDay() + 6) % 7;
  const monday = addDays(today, -dow);
  const sunday = addDays(monday, 6);
  return `Today is ${weekdayLong(today)} ${today}. This week runs ${monday} to ${sunday}; next week runs ${addDays(sunday, 1)} to ${addDays(sunday, 7)}.`;
}
