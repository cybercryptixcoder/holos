// Small text utilities shared by the app and the server: tokenising, similarity and search scoring.

const STOP = new Set(('a an and are as at be but by for from has have i in is it its me my of on or our so that the their them they this to was were will with you your about into just also very really ' +
  'wants want likes like has had been being am im i\'m').split(/\s+/));

export function tokens(s) {
  return String(s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9+#]+/g, ' ')
    .split(' ')
    .filter((w) => w.length > 1 && !STOP.has(w));
}

export function tokenSet(s) {
  return new Set(tokens(s));
}

export function jaccard(a, b) {
  const A = a instanceof Set ? a : tokenSet(a);
  const B = b instanceof Set ? b : tokenSet(b);
  if (!A.size || !B.size) return 0;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

// Score how well an entry matches a free-text query (0 = no match).
export function matchScore(entry, query) {
  const q = tokens(query);
  if (!q.length) return 0;
  const hay = tokens([entry.statement, entry.detail, (entry.tags || []).join(' '), entry.category, entry.date || ''].join(' '));
  if (!hay.length) return 0;
  const set = new Set(hay);
  let score = 0;
  for (const t of q) {
    if (set.has(t)) score += 2;
    else if (t.length >= 3 && hay.some((h) => h.startsWith(t) || t.startsWith(h) && h.length >= 4)) score += 1;
  }
  const raw = String(query).trim().toLowerCase();
  if (raw.length >= 3 && String(entry.statement || '').toLowerCase().includes(raw)) score += 3;
  if (/^\d{4}-\d{2}(-\d{2})?$/.test(raw) && String(entry.date || '').startsWith(raw)) score += 5;
  return score / (q.length * 2);
}

export function truncate(s, n) {
  s = String(s || '');
  return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s;
}

export function clean(s, max = 400) {
  return truncate(String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim(), max);
}
