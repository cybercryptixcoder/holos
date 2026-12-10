// Turning anything shared into a card to confirm: store the item, read it with AI, apply the answer.
import * as db from './db.js';
import * as api from './api.js';
import { state, saveCard, removeCard, applyProposal, putEntry, makeEntry, updateEntry, relatedTo, nowIso, emit, today } from './store.js';
import { randomId } from '../../shared/crypto.js';
import { formatShort } from '../../shared/dates.js';
import { clean, truncate } from '../../shared/text.js';

const URL_ONLY = /^\s*(https?:\/\/[^\s]+)\s*$/i;
const URL_IN_TEXT = /(https?:\/\/[^\s<>"]+)/i;

async function loadImage(blob) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(blob); } catch {}
  }
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    return img;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}

// Downscales to a JPEG no larger than `max` px on its longest side.
export async function shrinkImage(blob, max = 1600, quality = 0.82) {
  const img = await loadImage(blob);
  const w = img.width || img.naturalWidth, hgt = img.height || img.naturalHeight;
  const scale = Math.min(1, max / Math.max(w, hgt));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(hgt * scale));
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b || blob), 'image/jpeg', quality));
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

function aiOn() {
  return state.config.ai && state.settings.aiReading !== false;
}

// Adds one shared thing. Returns the pending card.
export async function addCapture({ text = '', url = '', title = '', note = '', file = null, source = 'typed', receivedAt = null, via = null }) {
  text = String(text || '').trim();
  url = String(url || '').trim();
  if (!url && URL_ONLY.test(text)) { url = text.match(URL_ONLY)[1]; text = ''; }
  if (!url && text.length < 300) {
    const m = text.match(URL_IN_TEXT);
    if (m) url = m[1];
  }
  let image = null;
  if (file) {
    if (/^image\//.test(file.type || '') || /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(file.name || '')) {
      try { image = await shrinkImage(file); } catch { image = file; }
    } else if (/^text\//.test(file.type || '') || /\.(txt|md|markdown|csv)$/i.test(file.name || '')) {
      text = [text, truncate(await file.text(), 20000)].filter(Boolean).join('\n');
    } else {
      text = [text, `(a file named ${file.name})`].filter(Boolean).join('\n');
    }
  }
  if (!text && !url && !image) return null;
  const capture = {
    id: randomId(9),
    createdAt: receivedAt || nowIso(),
    text: clean(text, 20000).length ? text.slice(0, 20000) : '',
    url,
    title: clean(title, 200),
    note: clean(note, 600),
    image,
    source,
    via,
  };
  await db.put('captures', capture);
  const card = { id: randomId(9), kind: 'capture', captureId: capture.id, createdAt: capture.createdAt, status: aiOn() ? 'reading' : 'manual' };
  await saveCard(card);
  processQueue();
  return card;
}

const MAX_PARALLEL = 2;
const busy = new Set(); // ids of cards being read right now
let retryTimer = null;

export function processQueue() {
  if (!aiOn()) return;
  const waiting = state.cards.filter((c) => c.kind === 'capture' && (c.status === 'reading' || (c.status === 'queued' && navigator.onLine)) && !busy.has(c.id));
  for (const card of waiting) {
    if (busy.size >= MAX_PARALLEL) break;
    busy.add(card.id);
    readCard(card)
      .catch((e) => saveCard({ ...card, status: 'failed', error: e.message || String(e) }).catch(() => {}))
      .finally(() => {
        busy.delete(card.id);
        processQueue();
      });
  }
}

async function readCard(card) {
  const capture = await db.get('captures', card.captureId);
  if (!capture) {
    await removeCard(card.id);
    return;
  }
  const item = { text: capture.text || '', url: capture.url || '', title: capture.title || '' };
  if (capture.preview) item.preview = capture.preview;
  if (capture.image) {
    try { item.image = await blobToDataUrl(await shrinkImage(capture.image, 1280, 0.8)); } catch {}
  }
  const related = relatedTo([capture.text, capture.title, capture.note, capture.url].filter(Boolean).join(' '));
  await saveCard({ ...card, status: 'reading', error: null });
  const res = await api.interpret(item, capture.note, related);
  const fresh = state.cards.find((c) => c.id === card.id);
  if (!fresh) return; // discarded while reading
  if (res.ok) {
    if (res.data.preview && !capture.preview) await db.put('captures', { ...capture, preview: res.data.preview });
    await saveCard({ ...fresh, status: 'ready', result: res.data, error: null });
    emit('card-ready', fresh.id);
    return;
  }
  if (res.code === 'offline' || res.code === 'network') {
    await saveCard({ ...fresh, status: 'queued', error: res.message });
  } else if (res.code === 'rate_limited' || res.code === 'ai_busy') {
    await saveCard({ ...fresh, status: 'queued', error: res.message });
    clearTimeout(retryTimer);
    retryTimer = setTimeout(retryQueued, Math.max(5, res.retryAfter || 10) * 1000);
  } else {
    await saveCard({ ...fresh, status: 'failed', error: res.message });
  }
}

export async function retryQueued() {
  for (const c of state.cards) {
    if (c.kind === 'capture' && (c.status === 'queued' || c.status === 'failed')) await saveCard({ ...c, status: 'reading', error: null });
  }
  processQueue();
}

export async function retryCard(card) {
  await saveCard({ ...card, status: 'reading', error: null });
  processQueue();
}

function noteStatement(capture, result) {
  if (result && result.summary) return result.summary;
  if (capture.preview && capture.preview.title) return capture.preview.title;
  if (capture.title) return capture.title;
  if (capture.text) return truncate(capture.text.replace(/\s+/g, ' '), 120);
  if (capture.url) return capture.url;
  return capture.image ? 'A saved image' : 'A saved item';
}

// Keep / Maybe / Just save it / Discard on a capture card. `proposals` may be edited by the person.
export async function resolveCapture(card, effect, proposals) {
  const capture = card.captureId ? await db.get('captures', card.captureId) : null;
  const list = proposals || (card.result && card.result.proposals) || [];
  const saved = [];
  if (effect === 'keep' || effect === 'keep_tentative') {
    for (const p of list) {
      let stateOverride;
      if (effect === 'keep_tentative') stateOverride = 'tentative';
      else if (p.state === 'tentative') stateOverride = 'planned';
      saved.push(await applyProposal(p, { sourceId: capture && capture.id, origin: card.kind === 'suggestion' ? 'agent' : 'capture', stateOverride }));
    }
  }
  if (effect === 'item_only' && capture) {
    const cat = (list[0] && list[0].category) || 'other';
    saved.push(await putEntry(makeEntry({ type: 'note', category: cat, statement: noteStatement(capture, card.result) }, { sourceId: capture.id, origin: 'capture' })));
  }
  if (effect === 'discard' && capture) await db.del('captures', capture.id);
  await removeCard(card.id);
  return saved.filter(Boolean);
}

// Turns an inbox suggestion from an agent into a card.
export async function addSuggestion(payload) {
  const p = {
    op: 'create',
    type: payload.type === 'signal' ? 'signal' : 'fact',
    category: payload.category || 'other',
    statement: clean(payload.statement, 240),
    date: payload.date || null,
    time: null,
    state: null,
    tags: [],
  };
  if (!p.statement) return;
  await saveCard({
    id: randomId(9),
    kind: 'suggestion',
    createdAt: payload.receivedAt || nowIso(),
    status: 'ready',
    via: payload.via || 'An AI',
    result: { summary: payload.why ? `From a chat: ${clean(payload.why, 200)}` : 'Suggested in a chat', proposals: [p], question: null, choices: [{ label: 'Keep', effect: 'keep' }] },
  });
}

export async function answerCheckin(card, answer) {
  const e = state.entries.get(card.entryId);
  let said = '';
  if (e && answer !== 'skip') {
    if (card.checkin === 'pre') {
      if (answer === 'going') {
        const x = await updateEntry(e.id, { state: 'planned' }, { origin: 'checkin' });
        if (x) await putEntry({ ...x, preAsked: true });
        said = 'Kept. Still going.';
      } else {
        await updateEntry(e.id, { status: 'archived' }, { origin: 'checkin' });
        said = 'Removed. Claude will know you are not going.';
      }
    } else if (card.checkin === 'due') {
      if (answer === 'done') { await updateEntry(e.id, { state: 'done', status: 'history' }, { origin: 'checkin' }); said = 'Marked done.'; }
      else if (answer === 'open') { await updateEntry(e.id, { state: 'in_progress', date: null, detail: [e.detail, `was due ${formatShort(e.date)}`].filter(Boolean).join('; ') }, { origin: 'checkin' }); said = 'Kept as still open.'; }
      else if (answer === 'drop') { await updateEntry(e.id, { status: 'archived' }, { origin: 'checkin' }); said = 'Dropped.'; }
    } else if (card.checkin === 'stale') {
      if (answer === 'yes') {
        const x = await updateEntry(e.id, { seen: true }, { origin: 'checkin' });
        if (x) await putEntry({ ...x, checkinAsked: false });
        said = 'Kept.';
      } else { await updateEntry(e.id, { status: 'history' }, { origin: 'checkin' }); said = 'Moved to past.'; }
    }
  }
  await removeCard(card.id);
  return said;
}

window.addEventListener('online', () => {
  state.online = true;
  retryQueued();
});
window.addEventListener('offline', () => {
  state.online = false;
});

export { today };
