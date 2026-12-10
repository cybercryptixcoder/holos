// Home: the only everyday screen. Cards waiting for a yes, everything Holos knows, and a way to add more.
import * as db from '../db.js';
import { state, on, today, saveSettings, entriesList } from '../store.js';
import { addCapture, resolveCapture, retryCard, answerCheckin } from '../capture.js';
import * as sync from '../sync.js';
import * as notify from '../notify.js';
import { go } from '../nav.js';
import { h, mount, icon, button, toast, relTime, dots, tap } from './dom.js';
import { openSheet } from './sheet.js';
import { ring, ringCounts, setRing } from './ring.js';
import { CATEGORIES, CATEGORY_LABELS, STATE_LABELS } from '../../../shared/schema.js';
import { formatDate, formatShort, formatTime, nextOccurrence } from '../../../shared/dates.js';
import { matchScore } from '../../../shared/text.js';
import { checkinText } from '../../../shared/checkins.js';

let off = null;
let topEl, topRing, deckEl, listEl, searchEl, countEl;
let attached = [];
const objectUrls = new Map();
const ui = { q: '', open: new Set(), past: false };
const PER_GROUP = 5;
// What changes most comes first.
const LIST_ORDER = ['plans', 'work', 'projects', 'people', 'about', 'interests', 'preferences', 'ideas', 'health', 'money', 'other'];

export function render(container, query) {
  attached = [];
  container.classList.add('has-composer');
  topEl = h('header', { class: 'topbar' });
  topRing = null;
  deckEl = h('section', { class: 'deck', 'aria-label': 'To confirm' });
  listEl = h('div', { class: 'context-list' });
  searchEl = searchField();
  countEl = h('span', { class: 'muted' });
  const head = h('div', { class: 'context-head' }, h('h2', { text: 'Your context' }), countEl);
  mount(container, topEl, deckEl, h('section', { class: 'context', 'aria-label': 'Your context' }, head, searchEl, listEl), composer());
  if (query.get('share') === 'retry') toast('Sharing needs Holos to be open once first. Try sharing again.');
  if (query.get('search') === '1') queueMicrotask(() => { searchEl.hidden = false; searchEl.querySelector('input').focus(); });
  if (query.get('compose') === '1') queueMicrotask(() => { const ta = container.querySelector('form.capture textarea'); if (ta) ta.focus(); });
  drawTop();
  drawDeck();
  drawList();
  off = on((topic) => {
    if (topic === 'cards' || topic === 'card-ready' || topic === 'installable') drawDeck();
    if (topic === 'entries') { drawList(); drawTop(); drawDeck(); }
    if (topic === 'sync') drawTop();
  });
}

export function unmount() {
  off && off();
  for (const u of objectUrls.values()) URL.revokeObjectURL(u);
  objectUrls.clear();
}

// ---------- top: your ring, and whether Claude can see your cards ----------

function connectionLine() {
  if (!state.config.sync) return { text: 'Kept on this phone', live: false };
  const readers = sync.isOn() ? sync.sync.connections.filter((c) => c.perms && c.perms.read && !c.missing) : [];
  if (!readers.length) return { text: "Claude can't see these yet", live: false };
  const last = readers.filter((c) => c.lastUsedAt).sort((a, b) => String(b.lastUsedAt).localeCompare(String(a.lastUsedAt)))[0];
  if (!last) return { text: `Connected to ${readers[0].name}, not read yet`, live: true };
  return { text: `${last.name} read these ${relTime(last.lastUsedAt)}`, live: true };
}

function drawTop() {
  const counts = ringCounts(state.entries.values());
  const line = connectionLine();
  if (!topRing) {
    topRing = ring(counts, { size: 44, stroke: 6 });
    mount(topEl,
      h('div', { class: 'brand' }, topRing,
        h('div', { class: 'brand-text' },
          h('h1', { text: 'Holos' }),
          h('button', { type: 'button', class: 'status', onclick: () => go('#/connect') }, h('span', { class: 'live-dot', 'aria-hidden': 'true' }), h('span', { class: 'status-text' })))),
      h('button', { type: 'button', class: 'icon-btn round menu-btn', 'aria-label': 'Menu', onclick: () => go('#/settings') }, icon('menu')));
  } else setRing(topRing, counts);
  const status = topEl.querySelector('.status');
  status.classList.toggle('live', line.live);
  status.querySelector('.status-text').textContent = line.text;
}

// ---------- composer ----------

function composer() {
  const coarse = matchMedia('(pointer: coarse)').matches;
  const ta = h('textarea', { rows: 1, placeholder: 'Add something', 'aria-label': 'Something to add', maxlength: 20000, enterkeyhint: 'send' });
  const thumbs = h('div', { class: 'attachments', hidden: true });
  const note = h('input', { type: 'text', class: 'note-input', placeholder: 'Add a note, like "I\'m going"', 'aria-label': 'Note about the photo', maxlength: 600, hidden: true });
  // Photos only on phones, so Android opens its photo picker rather than a file browser.
  const photos = h('input', { type: 'file', multiple: true, accept: coarse ? 'image/*' : 'image/*,.txt,.md,text/plain', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  // On a phone the right-hand button is the camera until there is something to send.
  const action = h('button', { type: 'submit', class: 'send' });
  let cameraMode = false;

  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
    const has = !!ta.value.trim() || attached.length > 0;
    const nextMode = coarse && !has;
    if (nextMode !== cameraMode || !action.firstChild) {
      cameraMode = nextMode;
      mount(action, icon(cameraMode ? 'camera' : 'send'));
      action.setAttribute('aria-label', cameraMode ? 'Take a photo' : 'Add');
      action.classList.toggle('as-camera', cameraMode);
    }
    action.disabled = !cameraMode && !has;
  };
  const urlFor = (f) => {
    if (!objectUrls.has(f)) objectUrls.set(f, URL.createObjectURL(f));
    return objectUrls.get(f);
  };
  const refresh = () => {
    mount(thumbs, attached.map((f, i) =>
      h('div', { class: 'thumb' },
        /^image\//.test(f.type) ? h('img', { src: urlFor(f), alt: f.name || 'Attached photo' }) : h('div', { class: 'file', text: f.name || 'file' }),
        h('button', { type: 'button', class: 'x', 'aria-label': `Remove ${f.name || 'attachment'}`, onclick: () => { attached.splice(i, 1); refresh(); } }, icon('close')))));
    thumbs.hidden = !attached.length;
    note.hidden = !attached.length;
    grow();
  };
  const addFiles = (list) => {
    for (const f of list) if (f && f.size < 25_000_000) attached.push(f);
    refresh();
  };
  for (const input of [photos, camera]) input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
  ta.addEventListener('input', grow);
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])];
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && ((!coarse && !e.shiftKey) || e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  action.addEventListener('click', (e) => {
    if (!cameraMode) return;
    e.preventDefault();
    camera.click();
  });

  const aiOff = !state.config.ai || state.settings.aiReading === false;
  const form = h('form', { class: 'capture', 'aria-label': 'Add something' },
    aiOff ? h('p', { class: 'capture-note', text: 'AI reading is off. You write each card yourself.' }) : null,
    thumbs,
    h('div', { class: 'capture-row' },
      button(coarse ? 'Add photos' : 'Add photos or a file', () => photos.click(), { class: 'icon-btn', icon: 'image', iconOnly: true }),
      ta,
      action),
    note,
    photos, camera);

  ['dragenter', 'dragover'].forEach((t) => form.addEventListener(t, (e) => { e.preventDefault(); form.classList.add('drop'); }));
  ['dragleave', 'drop'].forEach((t) => form.addEventListener(t, (e) => { e.preventDefault(); form.classList.remove('drop'); }));
  form.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    if (dt.files && dt.files.length) addFiles(dt.files);
    else {
      const text = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (text) { ta.value = (ta.value ? ta.value + '\n' : '') + text; grow(); }
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text && !attached.length) return ta.focus();
    action.disabled = true;
    tap();
    try {
      if (attached.length) {
        for (const [i, f] of attached.entries()) await addCapture({ text: i === 0 ? text : '', note: note.value.trim(), file: f, source: 'typed' });
      } else {
        await addCapture({ text, source: 'typed' });
      }
      ta.value = '';
      note.value = '';
      attached = [];
      refresh();
      if (coarse) ta.blur();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      grow();
    }
  });
  queueMicrotask(grow);
  return h('div', { class: 'composer-dock' }, form);
}

// ---------- the deck ----------

let drawSeq = 0;
async function drawDeck() {
  const seq = ++drawSeq;
  const cards = state.cards;
  if (!cards.length) {
    const extra = installCard();
    if (seq === drawSeq) mount(deckEl, extra ? h('div', { class: 'deck-stage' }, extra) : null);
    deckEl.hidden = !extra;
    return;
  }
  const node = await cardNode(cards[0]);
  if (seq !== drawSeq) return;
  deckEl.hidden = false;
  mount(deckEl,
    h('div', { class: 'deck-meta' },
      h('span', { text: 'To confirm' }),
      h('span', { class: 'count', text: cards.length > 1 ? `1 of ${cards.length}` : '' })),
    h('div', { class: 'deck-stage', 'data-depth': String(Math.min(cards.length, 3)) }, node));
  const checkins = cards.filter((c) => c.kind === 'checkin').map((c) => c.id);
  if (checkins.length && document.visibilityState === 'visible') notify.seen(checkins).catch(() => {});
}

function installCard() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!window.__installPrompt || standalone || state.settings.installDismissed || !state.entries.size) return null;
  return h('article', { class: 'deck-card intro' },
    h('h2', { text: 'Put Holos in your share sheet' }),
    h('p', { text: 'Install it and you can share photos, links and screenshots to it from any app.' }),
    h('div', { class: 'card-actions' },
      button('Install', async () => {
        const p = window.__installPrompt;
        window.__installPrompt = null;
        if (p) { p.prompt(); await p.userChoice.catch(() => {}); }
        drawDeck();
      }, { class: 'btn btn-primary', icon: 'install' }),
      button('Not now', async () => { await saveSettings({ installDismissed: true }); drawDeck(); }, { class: 'btn btn-quiet' })));
}

// Where a card came from, in a few words: "A screenshot or photo from your share sheet".
function sourceLine(card, capture) {
  if (card.kind === 'suggestion') return `Suggested by ${card.via || 'an AI'}`;
  if (card.kind === 'checkin') return 'Check-in';
  if (!capture) return '';
  const what = capture.image ? 'A screenshot or photo' : capture.url ? 'A link' : capture.source === 'typed' ? 'What you wrote' : 'Something you shared';
  const via = capture.via ? ` via ${capture.via}` : capture.source === 'shared' ? ' from your share sheet' : capture.source === 'bookmarklet' ? ' from the bookmark' : '';
  return what + via;
}

function itemPeek(capture) {
  if (!capture) return null;
  const kids = [];
  if (capture.image) {
    const url = URL.createObjectURL(capture.image);
    objectUrls.set(capture.id, url);
    kids.push(h('img', { src: url, alt: 'Your screenshot or photo', class: 'peek-img' }));
  }
  const title = (capture.preview && capture.preview.title) || capture.title;
  if (capture.url) kids.push(h('a', { href: capture.url, target: '_blank', rel: 'noopener noreferrer', class: 'peek-link', text: title || capture.url }));
  if (capture.text) kids.push(h('p', { class: 'peek-text', text: capture.text.length > 280 ? capture.text.slice(0, 280) + '…' : capture.text }));
  if (capture.note) kids.push(h('p', { class: 'peek-note', text: `Your note: ${capture.note}` }));
  return h('div', { class: 'peek' }, kids);
}

function whenText(x) {
  if (!x.date) return '';
  let s = formatDate(x.date, today()) + (x.time ? `, ${formatTime(x.time)}` : '');
  if (x.endDate && x.endDate !== x.date) s += ` to ${formatDate(x.endDate, today())}`;
  if (x.repeat) s += `, every ${x.repeat === 'yearly' ? 'year' : x.repeat === 'monthly' ? 'month' : 'week'}`;
  return s;
}

function catTag(category) {
  return h('span', { class: 'cat-tag', 'data-cat': category }, h('span', { class: 'dot' }), CATEGORY_LABELS[category] || category);
}

function proposalView(p, showTag) {
  const meta = [];
  if (p.state) meta.push(STATE_LABELS[p.state]);
  if (p.type === 'signal') meta.push('An interest or habit');
  const target = p.op === 'update' && state.entries.get(p.target);
  const when = whenText(p);
  return h('div', { class: 'proposal', 'data-cat': p.category },
    showTag ? catTag(p.category) : null,
    target ? updateOf(target, p) : null,
    h('p', { class: 'statement', text: p.statement }),
    when ? h('p', { class: 'when' }, icon('calendar'), when) : null,
    meta.length ? h('p', { class: 'meta', text: meta.join(', ') }) : null);
}

// "Updates: <old card>", striking out only what changes (the wording, the date, or both).
function updateOf(target, p) {
  const when = (x) => (x.date ? formatDate(x.date, today()) + (x.time ? `, ${formatTime(x.time)}` : '') : '');
  const oldWhen = when(target);
  const wordsChanged = target.statement.trim() !== p.statement.trim();
  const whenChanged = oldWhen !== when(p);
  return h('p', { class: 'update-of' },
    h('span', { text: 'Updates: ' }),
    wordsChanged ? h('s', { text: target.statement }) : h('span', { text: target.statement }),
    oldWhen ? h('span', { text: ', ' }) : null,
    oldWhen ? (whenChanged ? h('s', { text: oldWhen }) : h('span', { text: oldWhen })) : null);
}

// Swipe the card right to take its first answer, left to discard. Buttons do the same.
function swipeable(card, { right, left, rightLabel, leftLabel }) {
  const hintR = right ? h('span', { class: 'swipe-hint right', 'aria-hidden': 'true', text: rightLabel }) : null;
  const hintL = left ? h('span', { class: 'swipe-hint left', 'aria-hidden': 'true', text: leftLabel }) : null;
  if (hintR) card.append(hintR);
  if (hintL) card.append(hintL);
  let x0 = 0, y0 = 0, dx = 0, active = false, decided = false, id = null;
  const reset = () => { card.classList.remove('dragging'); card.style.transform = ''; if (hintR) hintR.style.opacity = 0; if (hintL) hintL.style.opacity = 0; };
  card.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('button, a, input, textarea, summary, select')) return;
    x0 = e.clientX; y0 = e.clientY; dx = 0; active = true; decided = false; id = e.pointerId;
  });
  card.addEventListener('pointermove', (e) => {
    if (!active || e.pointerId !== id) return;
    const mx = e.clientX - x0, my = e.clientY - y0;
    if (!decided) {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      decided = true;
      if (Math.abs(my) > Math.abs(mx)) { active = false; return; }
      card.setPointerCapture(id);
      card.classList.add('dragging');
    }
    dx = mx;
    if ((dx > 0 && !right) || (dx < 0 && !left)) dx /= 4;
    card.style.transform = `translateX(${dx}px) rotate(${dx / 24}deg)`;
    if (hintR) hintR.style.opacity = Math.max(0, Math.min(1, dx / 90));
    if (hintL) hintL.style.opacity = Math.max(0, Math.min(1, -dx / 90));
  });
  const end = async () => {
    if (!active) return;
    active = false;
    if (dx > 100 && right) {
      tap(12);
      card.classList.remove('dragging');
      card.classList.add('leave-right');
      setTimeout(right, 220);
    } else if (dx < -100 && left) {
      tap(12);
      card.classList.remove('dragging');
      card.classList.add('leave-left');
      setTimeout(left, 220);
    } else reset();
  };
  card.addEventListener('pointerup', end);
  card.addEventListener('pointercancel', () => { active = false; reset(); });
  return card;
}

async function cardNode(card) {
  const capture = card.captureId ? await db.get('captures', card.captureId) : null;
  const firstCat = card.result && card.result.proposals && card.result.proposals[0] ? card.result.proposals[0].category : null;
  const multi = card.result && card.result.proposals && card.result.proposals.length > 1;
  const when = card.kind === 'suggestion' ? sourceLine(card, capture) + ', ' + relTime(card.createdAt) : relTime(capture ? capture.createdAt : card.createdAt);
  const top = h('div', { class: 'card-top' },
    firstCat && !multi ? catTag(firstCat) : null,
    h('p', { class: 'card-source', text: card.kind === 'checkin' ? 'Check-in' : when }));
  const wrap = (body, actions) => h('article', { class: 'deck-card index-card', 'aria-live': 'polite', 'data-cat': firstCat || undefined }, top, body, actions ? h('div', { class: 'card-actions' }, actions) : null);
  const discard = async () => { await resolveCapture(card, 'discard'); toast('Discarded.'); };
  const discardBtn = button('Discard', discard, { class: 'btn btn-quiet' });

  if (card.kind === 'checkin') {
    // Only drop a check-in when its card is really gone, not just missing from what this tab loaded.
    const e = state.entries.get(card.entryId) || await db.get('entries', card.entryId);
    if (!e || e.deleted) { answerCheckin(card, 'skip'); return h('div'); }
    const words = checkinText(card.checkin, e, today());
    const answer = async (a) => { const said = await answerCheckin(card, a); if (said) toast(said); };
    const body = h('div', { class: 'proposal', 'data-cat': e.category }, h('p', { class: 'statement', text: e.statement }), h('p', { class: 'question', text: words.question }));
    const btns = words.answers.map(([a, label], i) => button(label, () => answer(a), { class: i === 0 ? 'btn btn-primary' : 'btn' }));
    if (card.checkin === 'due') btns.push(button('Drop it', () => answer('drop'), { class: 'btn btn-quiet' }));
    const node = wrap(body, btns);
    node.dataset.cat = e.category;
    mount(node.querySelector('.card-top'), catTag(e.category), h('p', { class: 'card-source', text: 'Check-in' }));
    const [yes, no] = words.answers;
    return swipeable(node, { right: () => answer(yes[0]), rightLabel: yes[1], left: card.checkin === 'due' ? null : () => answer(no[0]), leftLabel: no[1] });
  }

  if (card.status === 'reading' || card.status === 'queued') {
    return wrap(h('div', null,
      h('p', { class: 'reading' }, dots(), card.status === 'queued' ? (card.error || 'Waiting to read this…') : 'Reading this…'),
      h('p', { class: 'meta', text: sourceLine(card, capture) }),
      itemPeek(capture)), [discardBtn]);
  }

  const writeOwn = button('Write the card', () => openSheet({
    entry: { type: 'fact', category: 'about', statement: capture && (capture.text || capture.title || '').slice(0, 200) },
    title: 'Write the card',
    saveLabel: 'Keep',
    onSave: async (v) => { await resolveCapture(card, 'keep', [{ ...v, op: 'create' }]); toast('Kept.'); },
  }), { class: 'btn', icon: 'edit' });
  const keepNote = button('Keep as a note', async () => { await resolveCapture(card, 'item_only'); toast('Saved as a note.'); }, { class: 'btn' });

  if (card.status === 'failed') {
    return swipeable(wrap(h('div', null, h('p', { class: 'error', text: `Couldn't read this. ${card.error || ''}` }), itemPeek(capture)),
      [button('Try again', () => retryCard(card), { class: 'btn btn-primary', icon: 'refresh' }), writeOwn, keepNote, discardBtn]), { left: discard, leftLabel: 'Discard' });
  }
  if (card.status === 'manual' || !card.result) {
    return swipeable(wrap(itemPeek(capture), [writeOwn, keepNote, discardBtn]), { left: discard, leftLabel: 'Discard' });
  }

  const r = card.result;
  const proposals = r.proposals || [];
  const body = h('div', null,
    proposals.length ? proposals.map((p) => proposalView(p, multi)) : h('div', { class: 'proposal' },
      h('p', { class: 'statement', text: r.summary || 'Something you shared' }),
      h('p', { class: 'meta', text: 'No new card from this. You can keep it as a saved item.' })),
    r.question ? h('p', { class: 'question', text: r.question }) : null,
    card.kind === 'capture' ? h('details', { class: 'peek-details' }, h('summary', { text: sourceLine(card, capture) }), itemPeek(capture)) : null);

  const choose = async (c) => {
    const saved = await resolveCapture(card, c.effect);
    if (saved.length) toast(c.effect === 'item_only' ? 'Saved as a note.' : saved.length === 1 ? 'Kept.' : `Kept ${saved.length} cards.`, {
      action: 'Edit',
      onAction: () => openSheet({ entry: state.entries.get(saved[0].id) }),
    });
  };
  // The card always has its own Discard, so a model-suggested one would be a duplicate.
  const choices = (r.choices || []).filter((c) => c.effect !== 'discard');
  const choiceBtns = choices.map((c, i) => button(c.label, () => choose(c), { class: i === 0 ? 'btn btn-primary' : 'btn' }));

  const edit = proposals.length ? button('Edit', () => {
    const p = proposals[0];
    openSheet({
      entry: { ...p, private: undefined },
      title: proposals.length > 1 ? 'Edit the first card' : 'Edit before keeping',
      saveLabel: 'Keep',
      onSave: async (v) => {
        const edited = [{ ...p, ...v, op: p.op, target: p.target }, ...proposals.slice(1)];
        await resolveCapture(card, 'keep', edited);
        toast('Kept.');
      },
    });
  }, { class: 'btn btn-quiet', icon: 'edit' }) : null;

  const isSuggestion = card.kind === 'suggestion';
  const reject = isSuggestion ? async () => { await resolveCapture(card, 'discard'); } : discard;
  const node = wrap(body, [...choiceBtns, edit, isSuggestion ? button('Not true', reject, { class: 'btn btn-quiet' }) : discardBtn]);
  return swipeable(node, {
    right: choices[0] ? () => choose(choices[0]) : null, rightLabel: choices[0] ? choices[0].label : '',
    left: reject, leftLabel: isSuggestion ? 'Not true' : 'Discard',
  });
}

// ---------- everything Holos knows, in one list ----------

function searchField() {
  const input = h('input', { type: 'search', placeholder: 'Search', 'aria-label': 'Search your cards', value: ui.q, enterkeyhint: 'search', autocomplete: 'off' });
  input.addEventListener('input', () => { ui.q = input.value; drawList(); });
  return h('div', { class: 'search' }, icon('search'), input);
}

function sortGroup(g) {
  const t = today();
  return [...g].sort((a, b) => {
    const da = a.date ? (a.repeat ? nextOccurrence(a, t) : a.date) : '';
    const db = b.date ? (b.repeat ? nextOccurrence(b, t) : b.date) : '';
    if (da && db) return a.status === 'history' ? db.localeCompare(da) : da.localeCompare(db);
    if (da || db) return da ? -1 : 1;
    return (b.count || 1) - (a.count || 1) || String(b.updatedAt).localeCompare(String(a.updatedAt));
  });
}

// One card in the list: its line, a few words of detail, and its date in a pill.
function row(e) {
  const t = today();
  const meta = [];
  const when = e.repeat ? nextOccurrence(e, t) : e.date;
  if (when) {
    if (e.time) meta.push(formatTime(e.time));
    if (e.endDate && e.endDate !== e.date) meta.push(`to ${formatDate(e.endDate, t)}`);
    if (e.repeat) meta.push(`every ${e.repeat === 'yearly' ? 'year' : e.repeat === 'monthly' ? 'month' : 'week'}`);
  }
  if (e.state && e.state !== 'planned') meta.push(STATE_LABELS[e.state]);
  if (e.type === 'signal' && e.count > 1) meta.push(`noted ${e.count} times`);
  if (e.status === 'history') meta.push('past');
  const pill = when ? (when === t ? 'Today' : when.slice(0, 4) === t.slice(0, 4) ? formatShort(when) : formatDate(when, t).split(', ').slice(1).join(', ')) : '';
  return h('li', { 'data-cat': e.category },
    h('button', { type: 'button', class: 'row', onclick: () => openSheet({ entry: e }) },
      h('span', { class: 'row-bar', 'aria-hidden': 'true' }),
      h('span', { class: 'row-main' }, h('span', { class: 'row-text', text: e.statement }), meta.length ? h('span', { class: 'row-meta', text: meta.join(', ') }) : null),
      e.private ? icon('lock', 'Private') : null,
      pill ? h('span', { class: 'date-pill', text: pill }) : null));
}

function group(key, label, items, cat) {
  const open = ui.open.has(key);
  const shown = open ? items : items.slice(0, PER_GROUP);
  const more = items.length - shown.length;
  return h('section', { class: 'group', 'data-cat': cat },
    h('h2', { class: 'group-title' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), label, h('span', { class: 'count', text: String(items.length) })),
    h('ul', { class: 'rows' }, shown.map(row)),
    more > 0 ? h('button', { type: 'button', class: 'more', onclick: () => { ui.open.add(key); drawList(); } }, `Show ${more} more`) : null);
}

function emptyState() {
  return h('div', { class: 'empty-state' },
    h('h2', { text: 'Nothing here yet' }),
    h('p', { text: 'Share a photo, link or screenshot to Holos from any app, or type below. You check each card before any AI can see it.' }),
    h('div', { class: 'card-actions' },
      h('a', { href: '#/import', class: 'btn btn-primary' }, 'Bring in what another AI knows'),
      state.config.sync ? h('a', { href: '#/connect', class: 'btn' }, 'Connect Claude') : null));
}

function drawList() {
  const all = entriesList().filter((e) => e.status !== 'archived');
  const live = all.filter((e) => e.status === 'current').length;
  countEl.textContent = live ? `${live} card${live === 1 ? '' : 's'}` : '';
  countEl.parentElement.hidden = !all.length;
  searchEl.hidden = all.length < 4 && !ui.q;
  if (!all.length) return mount(listEl, emptyState());
  if (ui.q.trim()) {
    const hits = all.map((e) => [matchScore(e, ui.q), e]).filter(([sc]) => sc > 0.15).sort((a, b) => b[0] - a[0]).map(([, e]) => e);
    return mount(listEl, hits.length ? h('ul', { class: 'rows results' }, hits.slice(0, 60).map(row)) : h('p', { class: 'empty', text: 'Nothing matches.' }));
  }
  const current = all.filter((e) => e.status === 'current');
  const past = all.filter((e) => e.status === 'history');
  const groups = LIST_ORDER.map((c) => [c, sortGroup(current.filter((e) => e.category === c && e.type !== 'note'))]).filter(([, g]) => g.length);
  const saved = sortGroup(current.filter((e) => e.type === 'note'));
  mount(listEl,
    groups.map(([c, g]) => group(c, CATEGORY_LABELS[c], g, c)),
    saved.length ? group('saved', 'Saved things', saved, 'other') : null,
    past.length ? (ui.past
      ? group('past', 'Past', sortGroup(past), 'other')
      : h('button', { type: 'button', class: 'more past-toggle', onclick: () => { ui.past = true; drawList(); } }, `Show ${past.length} past card${past.length === 1 ? '' : 's'}`)) : null);
}
