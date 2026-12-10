import * as db from '../db.js';
import { state, on, emit, upcomingEntries, inMotionEntries, signalEntries, today, saveSettings } from '../store.js';
import { addCapture, resolveCapture, retryCard, answerCheckin } from '../capture.js';
import { h, mount, icon, button, toast, relTime, dots, tap } from './dom.js';
import { openSheet } from './sheet.js';
import { ring, ringCounts, setRing } from './ring.js';
import { CATEGORY_LABELS, STATE_LABELS } from '../../../shared/schema.js';
import { formatDate, formatTime, bucketFor, isIsoDate, daysBetween, weekdayLong } from '../../../shared/dates.js';

let off = null;
let deckEl, sectionsEl, headEl, headRing;
let attached = [];
const objectUrls = new Map();

export function render(container, query) {
  attached = [];
  container.classList.add('has-composer');
  headEl = h('header', { class: 'today-head' });
  deckEl = h('section', { class: 'deck stack', 'aria-label': 'To confirm' });
  sectionsEl = h('div', { class: 'now-sections' });
  mount(container, headEl, deckEl, sectionsEl, composer());
  if (query.get('share') === 'retry') toast('Sharing needs Holos to be open once first. Try sharing again.');
  if (query.get('compose') === '1') queueMicrotask(() => { const ta = container.querySelector('form.capture textarea'); if (ta) ta.focus(); });
  drawHead();
  drawDeck(query.get('welcome') === '1');
  drawSections();
  off = on((topic) => {
    if (topic === 'cards' || topic === 'card-ready' || topic === 'installable') drawDeck(false);
    if (topic === 'entries') { drawSections(); drawHead(); drawDeck(false); }
  });
}

export function unmount() {
  off && off();
  for (const u of objectUrls.values()) URL.revokeObjectURL(u);
  objectUrls.clear();
}

// ---------- header: the date, a one-line summary, and your ring ----------

function drawHead() {
  const t = today();
  const counts = ringCounts(state.entries.values());
  const soon = upcomingEntries(7).length;
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const summary = !total ? 'Nothing here yet.' : soon ? `${soon} ${soon === 1 ? 'thing' : 'things'} in the next 7 days.` : 'Nothing dated in the next 7 days.';
  if (headRing && headEl.contains(headRing)) {
    setRing(headRing, counts);
    headEl.querySelector('.summary').textContent = summary;
    return;
  }
  headRing = ring(counts, { size: 64, stroke: 7, center: true });
  const d = new Date(`${t}T12:00:00`);
  mount(headEl,
    h('h1', { class: 'today-date' },
      h('span', { class: 'dow', text: weekdayLong(t) }),
      h('span', { class: 'md', text: d.toLocaleDateString('en-US', { month: 'long', day: 'numeric' }) }),
      h('p', { class: 'summary', text: summary })),
    h('div', { class: 'head-actions' },
      h('a', { href: '#/cards', class: 'ring-link', 'aria-label': 'Your cards' }, headRing),
      h('a', { href: '#/settings', class: 'icon-btn', 'aria-label': 'Settings' }, icon('settings'))));
}

// ---------- composer ----------

function composer() {
  const ta = h('textarea', { rows: 1, placeholder: 'Add a thought, link or photo', 'aria-label': 'Something to add', maxlength: 20000, enterkeyhint: 'send' });
  const thumbs = h('div', { class: 'attachments', hidden: true });
  const note = h('input', { type: 'text', class: 'note-input', placeholder: 'Add a note, e.g. "I\'m going"', 'aria-label': 'Note about the attachment', maxlength: 600, hidden: true });
  const gallery = h('input', { type: 'file', multiple: true, accept: 'image/*,.txt,.md,text/plain', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const camera = h('input', { type: 'file', accept: 'image/*', capture: 'environment', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const send = h('button', { type: 'submit', class: 'send', 'aria-label': 'Add' }, icon('send'));
  const coarse = matchMedia('(pointer: coarse)').matches;

  const grow = () => {
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 160) + 'px';
    send.disabled = !ta.value.trim() && !attached.length;
  };
  const urlFor = (f) => {
    if (!objectUrls.has(f)) objectUrls.set(f, URL.createObjectURL(f));
    return objectUrls.get(f);
  };
  const refresh = () => {
    mount(thumbs, attached.map((f, i) =>
      h('div', { class: 'thumb' },
        /^image\//.test(f.type) ? h('img', { src: urlFor(f), alt: f.name || 'Attached image' }) : h('div', { class: 'file', text: f.name || 'file' }),
        h('button', { type: 'button', class: 'x', 'aria-label': `Remove ${f.name || 'attachment'}`, onclick: () => { attached.splice(i, 1); refresh(); } }, icon('close')))));
    thumbs.hidden = !attached.length;
    note.hidden = !attached.length;
    grow();
  };
  const addFiles = (list) => {
    for (const f of list) if (f && f.size < 25_000_000) attached.push(f);
    refresh();
  };
  for (const input of [gallery, camera]) input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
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

  const aiOff = !state.config.ai || state.settings.aiReading === false;
  const form = h('form', { class: 'capture', 'aria-label': 'Add something' },
    aiOff ? h('p', { class: 'capture-note', text: 'AI reading is off. You write the card yourself.' }) : null,
    thumbs,
    h('div', { class: 'capture-row' },
      button('Add a photo or file', () => gallery.click(), { class: 'icon-btn', icon: 'image', iconOnly: true }),
      coarse ? button('Take a photo', () => camera.click(), { class: 'icon-btn', icon: 'camera', iconOnly: true }) : null,
      ta,
      send),
    note,
    gallery, camera);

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
    send.disabled = true;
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
async function drawDeck(welcome) {
  const seq = ++drawSeq;
  const cards = state.cards;
  const empty = state.entries.size === 0 && !cards.length;
  if (!cards.length) {
    const intro = empty || welcome ? introCard() : installCard();
    if (seq === drawSeq) mount(deckEl, intro ? h('div', { class: 'deck-stage' }, intro) : null);
    return;
  }
  const node = await cardNode(cards[0]);
  if (seq !== drawSeq) return;
  mount(deckEl,
    h('div', { class: 'deck-meta' },
      h('span', { text: 'To confirm' }),
      h('span', { class: 'count', text: cards.length > 1 ? `1 of ${cards.length}` : '' })),
    h('div', { class: 'deck-stage', 'data-depth': String(Math.min(cards.length, 3)) }, node));
}

function introCard() {
  return h('article', { class: 'deck-card intro welcome' },
    h('h2', { text: 'Start with what is already known about you' }),
    h('p', { text: 'Paste what ChatGPT, Claude or Gemini remembers about you, or drop in the notes you send yourself. You check every card before it is kept.' }),
    h('div', { class: 'card-actions' },
      h('a', { href: '#/import', class: 'btn btn-primary' }, 'Bring in what you have'),
      h('span', { class: 'muted small', text: 'Or add anything below.' })));
}

function installCard() {
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  if (!window.__installPrompt || standalone || state.settings.installDismissed) return null;
  return h('article', { class: 'deck-card intro' },
    h('h2', { text: 'Put Holos on your home screen' }),
    h('p', { text: 'It opens like an app, works offline, and shows up in your share sheet.' }),
    h('div', { class: 'card-actions' },
      button('Install', async () => {
        const p = window.__installPrompt;
        window.__installPrompt = null;
        if (p) { p.prompt(); await p.userChoice.catch(() => {}); }
        drawDeck(false);
      }, { class: 'btn btn-primary', icon: 'install' }),
      button('Not now', async () => { await saveSettings({ installDismissed: true }); drawDeck(false); }, { class: 'btn btn-quiet' })));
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
    const e = state.entries.get(card.entryId);
    if (!e) { answerCheckin(card, 'skip'); return h('div'); }
    const body = h('div', { class: 'proposal', 'data-cat': e.category }, catTag(e.category), h('p', { class: 'statement', text: e.statement }));
    if (card.checkin === 'due') {
      body.append(h('p', { class: 'question', text: `This was due ${formatDate(e.date, today())}. Is it done?` }));
      const node = wrap(body, [button('Done', () => answerCheckin(card, 'done'), { class: 'btn btn-primary' }), button('Still open', () => answerCheckin(card, 'open'), { class: 'btn' }), button('Drop it', () => answerCheckin(card, 'drop'), { class: 'btn btn-quiet' })]);
      node.querySelector('.card-source').textContent = `Was due ${formatDate(e.date, today())}`;
      return swipeable(node, { right: () => answerCheckin(card, 'done'), rightLabel: 'Done' });
    }
    body.append(h('p', { class: 'question', text: "You haven't added anything about this in a while. Still true?" }));
    return swipeable(wrap(body, [button('Yes', () => answerCheckin(card, 'yes'), { class: 'btn btn-primary' }), button('Not anymore', () => answerCheckin(card, 'no'), { class: 'btn' })]),
      { right: () => answerCheckin(card, 'yes'), rightLabel: 'Still true' });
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

// ---------- coming up, in motion, lately into ----------

function entryRow(e, when) {
  const t = today();
  const meta = [e.time ? formatTime(e.time) : '', e.endDate && e.endDate !== e.date ? `to ${formatDate(e.endDate, t)}` : '', e.repeat ? `every ${e.repeat.replace('ly', '').replace('dai', 'day')}` : '', e.state === 'tentative' ? 'maybe' : '', !when && e.state ? STATE_LABELS[e.state] : ''].filter(Boolean).join(', ');
  return h('li', { 'data-cat': e.category },
    h('button', { type: 'button', class: 'row', onclick: () => openSheet({ entry: e }) },
      when ? h('span', { class: 'row-date' }, h('span', { class: 'dow', text: formatDate(when, t).split(',')[0] }), h('span', { class: 'day', text: String(+when.slice(8, 10)) })) : null,
      h('span', { class: 'row-bar', 'aria-hidden': 'true' }),
      h('span', { class: 'row-main' },
        h('span', { class: 'row-text', text: e.statement }),
        meta ? h('span', { class: 'row-meta', text: meta }) : null),
      e.private ? icon('lock', 'Private') : null));
}

function drawSections() {
  const t = today();
  if (!state.entries.size) return mount(sectionsEl);
  const up = upcomingEntries(90);
  const groups = new Map();
  for (const { e, when } of up) {
    const b = bucketFor(when, t);
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push([e, when]);
  }
  const coming = h('section', { class: 'section', 'aria-labelledby': 'h-coming' },
    h('h2', { id: 'h-coming', class: 'section-title', text: 'Coming up' }),
    up.length
      ? [...groups.entries()].map(([label, rows]) => h('div', { class: 'bucket' },
          h('h3', { class: `bucket-title${label === 'Today' ? ' today' : ''}`, text: label }),
          h('ul', { class: 'rows' }, rows.map(([e, when]) => entryRow(e, when)))))
      : h('p', { class: 'empty', text: 'Nothing with a date yet. Add an invite or a deadline and it shows up here.' }));

  const moving = inMotionEntries();
  const motion = moving.length ? h('section', { class: 'section', 'aria-labelledby': 'h-motion' },
    h('h2', { id: 'h-motion', class: 'section-title', text: 'In motion' }),
    h('ul', { class: 'rows' }, moving.slice(0, 12).map((e) => entryRow(e)))) : null;

  const sig = signalEntries();
  const into = sig.length ? h('section', { class: 'section', 'aria-labelledby': 'h-into' },
    h('h2', { id: 'h-into', class: 'section-title', text: 'Lately into' }),
    h('ul', { class: 'signals' }, sig.slice(0, 14).map((e) =>
      h('li', { 'data-cat': e.category }, h('button', { type: 'button', class: 'signal', onclick: () => openSheet({ entry: e }), title: e.count > 1 ? `Noted ${e.count} times` : 'Noted once' },
        h('span', { class: 'dot', 'aria-hidden': 'true' }),
        h('span', { text: e.statement }),
        e.count > 1 ? h('span', { class: 'strength', role: 'img', 'aria-label': `noted ${e.count} times` }, Array.from({ length: Math.min(e.count, 4) }, () => h('i'))) : null))))) : null;

  mount(sectionsEl, coming, motion, into);
}

export { isIsoDate, daysBetween, emit };
