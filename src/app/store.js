// App state: entries (confirmed cards), pending cards (to confirm), captures (source items), settings.
// Everything persists to IndexedDB; listeners re-render views and the sync module pushes changes.
import * as db from './db.js';
import { randomId } from '../../shared/crypto.js';
import { todayIn, isIsoDate, daysBetween, nextOccurrence } from '../../shared/dates.js';
import { jaccard, tokenSet, matchScore, clean } from '../../shared/text.js';
import { PRIVATE_BY_DEFAULT, CATEGORIES } from '../../shared/schema.js';

export const tz = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();
export const today = () => todayIn(tz);
export const nowIso = () => new Date().toISOString();

export const state = {
  entries: new Map(),
  cards: [],
  settings: { aiReading: true, onboarded: false, lastCheckin: null },
  config: { ai: false, sync: false },
  online: navigator.onLine,
};

const listeners = new Set();
export function on(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
export function emit(topic, detail) {
  for (const fn of [...listeners]) {
    try { fn(topic, detail); } catch (e) { console.error(e); }
  }
}

export async function load() {
  const [entries, cards, settings] = await Promise.all([db.all('entries'), db.all('cards'), db.getMeta('settings')]);
  state.entries = new Map(entries.filter((e) => !e.deleted).map((e) => [e.id, e]));
  state.cards = cards.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  if (settings) Object.assign(state.settings, settings);
}

export async function saveSettings(patch) {
  Object.assign(state.settings, patch);
  await db.setMeta('settings', state.settings);
  emit('settings');
}

// ---------- entries ----------

export function entriesList() {
  return [...state.entries.values()];
}

export function currentEntries() {
  return entriesList().filter((e) => e.status === 'current');
}

// A recently passed plan or deadline with an unknown outcome: ask before filing it away.
function needsCheckin(e, t) {
  return (e.state === 'planned' || e.state === 'in_progress') && ['work', 'projects', 'plans'].includes(e.category) && daysBetween(e.endDate || e.date, t) <= 14;
}

function statusFor(e, t = today()) {
  if (!isIsoDate(e.date) || e.repeat) return 'current';
  const end = e.endDate || e.date;
  if (end >= t) return 'current';
  return needsCheckin(e, t) && !e.checkinAsked ? 'current' : 'history';
}

export function makeEntry(p, extra = {}) {
  const t = nowIso();
  const category = CATEGORIES.includes(p.category) ? p.category : 'other';
  const e = {
    id: randomId(9),
    type: ['fact', 'signal', 'note'].includes(p.type) ? p.type : 'fact',
    category,
    statement: clean(p.statement, 240),
    detail: clean(p.detail || '', 600),
    date: isIsoDate(p.date) ? p.date : null,
    time: p.time || null,
    endDate: isIsoDate(p.endDate) ? p.endDate : null,
    repeat: p.repeat || null,
    state: p.state || null,
    tags: Array.isArray(p.tags) ? p.tags.slice(0, 6) : [],
    private: p.private != null ? !!p.private : PRIVATE_BY_DEFAULT.has(category),
    status: 'current',
    count: Math.max(1, p.count || 1),
    lastSeen: p.notedOn || today(),
    sourceIds: [],
    createdAt: t,
    updatedAt: t,
    versions: [],
    origin: extra.origin || 'capture',
  };
  if (!e.date) { e.time = null; e.repeat = null; e.endDate = null; }
  e.status = statusFor(e);
  if (extra.sourceId) e.sourceIds.push(extra.sourceId);
  return e;
}

async function persist(e) {
  e.updatedAt = e.updatedAt || nowIso();
  state.entries.set(e.id, e);
  await db.put('entries', e);
  emit('entries', { id: e.id });
  emit('entry-saved', e);
}

export async function putEntry(e) {
  await persist(e);
  return e;
}

const TRACKED = ['type', 'category', 'statement', 'detail', 'date', 'time', 'endDate', 'repeat', 'state', 'tags', 'private'];

export async function updateEntry(id, changes, { sourceId, origin } = {}) {
  const cur = state.entries.get(id);
  if (!cur) return null;
  const before = {};
  let changed = false;
  for (const k of TRACKED) {
    if (!(k in changes)) continue;
    const a = JSON.stringify(cur[k] ?? null);
    const b = JSON.stringify(changes[k] ?? null);
    if (a !== b) { before[k] = cur[k] ?? null; changed = true; }
  }
  const next = { ...cur, ...pick(changes, TRACKED) };
  if (!isIsoDate(next.date)) { next.date = null; next.time = null; next.repeat = null; next.endDate = null; }
  if (changed) next.versions = [...(cur.versions || []), { ...before, changedAt: nowIso(), origin: origin || 'edit' }].slice(-20);
  if (sourceId && !next.sourceIds.includes(sourceId)) next.sourceIds = [...next.sourceIds, sourceId];
  if (changes.seen) { next.count = (cur.count || 1) + 1; next.lastSeen = today(); }
  next.status = changes.status || statusFor(next);
  next.updatedAt = nowIso();
  await persist(next);
  return next;
}

function pick(o, keys) {
  const out = {};
  for (const k of keys) if (k in o) out[k] = o[k];
  return out;
}

export async function deleteEntry(id) {
  const e = state.entries.get(id);
  if (!e) return;
  state.entries.delete(id);
  await db.put('entries', { id, deleted: true, updatedAt: nowIso() });
  emit('entries', { id });
  emit('entry-deleted', { id });
}

// Finds an existing card the proposal duplicates (same signal topic, or same dated fact).
export function findDuplicate(p) {
  const pt = tokenSet(p.statement);
  let best = null;
  let bestScore = 0;
  for (const e of state.entries.values()) {
    if (e.status === 'archived') continue;
    if (p.type === 'signal' && e.type === 'signal' && e.category === p.category) {
      const s = jaccard(pt, tokenSet(e.statement));
      if (s >= 0.45 && s > bestScore) { best = e; bestScore = s; }
    } else if (p.type === 'fact' && e.type === 'fact' && p.date && e.date === p.date) {
      const s = jaccard(pt, tokenSet(e.statement));
      if (s >= 0.6 && s > bestScore) { best = e; bestScore = s; }
    }
  }
  return best;
}

// Applies one confirmed proposal. Merges repeat signals instead of duplicating them.
export async function applyProposal(p, { sourceId, origin = 'capture', stateOverride } = {}) {
  const fields = { ...p };
  if (stateOverride !== undefined) fields.state = stateOverride;
  if (p.op === 'update' && p.target && state.entries.has(p.target)) {
    const changes = pick(fields, ['type', 'category', 'statement', 'date', 'time', 'endDate', 'repeat', 'state', 'tags']);
    if (p.type === 'signal') changes.seen = true;
    return updateEntry(p.target, changes, { sourceId, origin });
  }
  const dup = findDuplicate(fields);
  if (dup) {
    const changes = { seen: dup.type === 'signal' };
    if (fields.statement.length > dup.statement.length + 8 && dup.type === 'signal') changes.statement = fields.statement;
    if (fields.state && fields.state !== dup.state) changes.state = fields.state;
    if (fields.time && !dup.time) changes.time = fields.time;
    return updateEntry(dup.id, changes, { sourceId, origin });
  }
  const e = makeEntry(fields, { sourceId, origin });
  if (fields.notedOn) e.lastSeen = fields.notedOn;
  if (fields.count) e.count = fields.count;
  return putEntry(e);
}

// Cards the model should see as possibly related to a new capture. Private cards are never sent.
export function relatedTo(text, limit = 8) {
  if (!text) return [];
  return currentEntries()
    .filter((e) => !e.private)
    .map((e) => [matchScore(e, text), e])
    .filter(([s]) => s > 0.15)
    .sort((a, b) => b[0] - a[0])
    .slice(0, limit)
    .map(([, e]) => ({ id: e.id, type: e.type, category: e.category, date: e.date, state: e.state, statement: e.statement }));
}

// ---------- pending cards ----------

export async function saveCard(c) {
  const i = state.cards.findIndex((x) => x.id === c.id);
  if (i >= 0) state.cards[i] = c;
  else state.cards.push(c);
  await db.put('cards', c);
  emit('cards');
}

export async function removeCard(id) {
  state.cards = state.cards.filter((c) => c.id !== id);
  await db.del('cards', id);
  emit('cards');
}

// ---------- keeping it true ----------

// Moves past dated cards to history and queues at most one check-in a day.
export async function sweep() {
  const t = today();
  const changed = [];
  let wantCheckin = state.settings.lastCheckin !== t;
  const pendingCheckins = new Set(state.cards.filter((c) => c.kind === 'checkin').map((c) => c.entryId));
  for (const e of state.entries.values()) {
    if (e.status !== 'current') continue;
    if (isIsoDate(e.date) && !e.repeat && (e.endDate || e.date) < t) {
      const needsAnswer = needsCheckin(e, t);
      if (needsAnswer && !e.checkinAsked && !pendingCheckins.has(e.id)) {
        await saveCard({ id: randomId(9), kind: 'checkin', checkin: 'due', entryId: e.id, createdAt: nowIso(), status: 'ready' });
        changed.push({ ...e, checkinAsked: true });
      } else if (!needsAnswer || e.checkinAsked) {
        changed.push({ ...e, status: 'history', updatedAt: nowIso() });
      }
    }
  }
  if (wantCheckin) {
    const stale = currentEntries()
      .filter((e) => e.type === 'signal' && !e.checkinAsked && daysBetween(e.lastSeen || e.createdAt.slice(0, 10), t) > 180 && !pendingCheckins.has(e.id))
      .sort((a, b) => (a.lastSeen || '').localeCompare(b.lastSeen || ''))[0];
    if (stale) {
      await saveCard({ id: randomId(9), kind: 'checkin', checkin: 'stale', entryId: stale.id, createdAt: nowIso(), status: 'ready' });
      changed.push({ ...stale, checkinAsked: true });
      await saveSettings({ lastCheckin: t });
    }
  }
  for (const e of changed) await persist(e);
  return changed.length;
}

// ---------- views of the data ----------

export function upcomingEntries(days = 90) {
  const t = today();
  return currentEntries()
    .filter((e) => isIsoDate(e.date))
    .map((e) => ({ e, when: e.repeat ? nextOccurrence(e, t) : e.date }))
    .filter(({ e, when }) => when && (e.endDate || when) >= t && daysBetween(t, when) <= days)
    .sort((a, b) => (a.when + (a.e.time || '')).localeCompare(b.when + (b.e.time || '')));
}

export function inMotionEntries() {
  return currentEntries().filter((e) => !e.date && e.type !== 'note' && (e.state === 'in_progress' || e.state === 'planned' || (e.category === 'projects' && e.state !== 'done' && e.state !== 'idea')));
}

export function signalEntries() {
  return currentEntries()
    .filter((e) => e.type === 'signal' && e.category !== 'preferences')
    .sort((a, b) => (b.lastSeen || '').localeCompare(a.lastSeen || '') || (b.count || 1) - (a.count || 1));
}

// Cards safe to send for a brief: current (or all), never private, never saved items.
export function briefable({ includeHistory = false } = {}) {
  return entriesList()
    .filter((e) => !e.private && e.type !== 'note' && (e.status === 'current' || (includeHistory && e.status === 'history')))
    .map((e) => ({ id: e.id, type: e.type, category: e.category, date: e.date, time: e.time, endDate: e.endDate, repeat: e.repeat, state: e.state, statement: e.statement + (e.detail ? ` — ${e.detail}` : '') }));
}
