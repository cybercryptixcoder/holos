import * as db from '../db.js';
import { state, on, upcomingEntries, inMotionEntries, signalEntries, today } from '../store.js';
import { addCapture, resolveCapture, retryCard, answerCheckin } from '../capture.js';
import { h, mount, icon, button, toast, relTime } from './dom.js';
import { openSheet } from './sheet.js';
import { CATEGORY_LABELS, STATE_LABELS } from '../../../shared/schema.js';
import { formatDate, formatTime, bucketFor, isIsoDate } from '../../../shared/dates.js';

let off = null;
let root = null;
let stackEl, comingEl, moreEl, welcomeEl;
let attached = [];
const objectUrls = new Map();

export function render(container, query) {
  root = container;
  attached = [];
  stackEl = h('section', { class: 'stack', 'aria-label': 'New cards to confirm' });
  comingEl = h('div', { class: 'now-coming' });
  moreEl = h('div', { class: 'now-more' });
  welcomeEl = h('div');
  mount(container,
    h('div', { class: 'now-grid' },
      h('div', { class: 'now-main' }, welcomeEl, captureBox(), stackEl),
      comingEl,
      moreEl));
  if (query.get('share') === 'retry') toast('Sharing needs Holos to be open once first. Try sharing again.');
  drawWelcome(query.get('welcome') === '1');
  drawStack();
  drawSections();
  off = on((topic) => {
    if (topic === 'cards' || topic === 'card-ready') drawStack();
    if (topic === 'entries') { drawSections(); drawWelcome(false); }
  });
}

export function unmount() {
  off && off();
  for (const u of objectUrls.values()) URL.revokeObjectURL(u);
  objectUrls.clear();
}

function drawWelcome(force) {
  const fresh = state.entries.size === 0 && !state.cards.length;
  if (!fresh && !force) return mount(welcomeEl);
  mount(welcomeEl,
    h('section', { class: 'welcome' },
      h('h1', { text: 'Small cards about your life that every AI can read.' }),
      h('p', { text: "Add anything you'd tell a friend who helps you plan: an invite, a deadline, a screenshot, a link to something you're into. Holos turns it into a card you confirm with one tap, and every AI you use can read your cards." }),
      h('div', { class: 'welcome-actions' },
        h('a', { href: '#/import', class: 'btn btn-primary' }, 'Start with what you already have'),
        h('span', { class: 'muted', text: 'or add your first thing below.' }))));
}

// ---------- capture ----------

function captureBox() {
  const ta = h('textarea', { rows: 3, placeholder: 'Drop a screenshot, link or thought', 'aria-label': 'Something to add', maxlength: 20000 });
  const chips = h('div', { class: 'chips' });
  const note = h('input', { type: 'text', class: 'note-input', placeholder: 'Note for Holos (optional), e.g. "I\'m going"', 'aria-label': 'Note about the attachment', maxlength: 600, hidden: true });
  const file = h('input', { type: 'file', multiple: true, accept: 'image/*,.txt,.md,text/plain', hidden: true, 'aria-hidden': 'true', tabindex: '-1' });
  const addBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Add');

  const refresh = () => {
    mount(chips, attached.map((f, i) =>
      h('span', { class: 'chip' },
        /^image\//.test(f.type) ? h('img', { src: urlFor(f), alt: '' }) : null,
        h('span', { text: f.name || 'pasted image' }),
        button(`Remove ${f.name || 'attachment'}`, () => { attached.splice(i, 1); refresh(); }, { class: 'chip-x', icon: 'close', iconOnly: true }))));
    note.hidden = !attached.length;
  };
  const urlFor = (f) => {
    if (!objectUrls.has(f)) objectUrls.set(f, URL.createObjectURL(f));
    return objectUrls.get(f);
  };
  const addFiles = (list) => {
    for (const f of list) if (f && f.size < 25_000_000) attached.push(f);
    refresh();
  };
  file.addEventListener('change', () => { addFiles(file.files); file.value = ''; });
  ta.addEventListener('paste', (e) => {
    const files = [...(e.clipboardData ? e.clipboardData.files : [])];
    if (files.length) {
      e.preventDefault();
      addFiles(files);
    }
  });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      form.requestSubmit();
    }
  });

  const form = h('form', { class: 'capture', 'aria-label': 'Add something' },
    ta, chips, note,
    h('div', { class: 'capture-bar' },
      button('Attach a file', () => file.click(), { class: 'icon-btn', icon: 'attach', iconOnly: true }),
      h('span', { class: 'hint', text: state.config.ai ? 'Holos reads it and asks you to confirm.' : 'AI reading is off; you can write the card yourself.' }),
      addBtn),
    file);

  ['dragenter', 'dragover'].forEach((t) => form.addEventListener(t, (e) => { e.preventDefault(); form.classList.add('drop'); }));
  ['dragleave', 'drop'].forEach((t) => form.addEventListener(t, (e) => { e.preventDefault(); form.classList.remove('drop'); }));
  form.addEventListener('drop', (e) => {
    const dt = e.dataTransfer;
    if (dt.files && dt.files.length) addFiles(dt.files);
    else {
      const text = dt.getData('text/uri-list') || dt.getData('text/plain');
      if (text) ta.value = (ta.value ? ta.value + '\n' : '') + text;
    }
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const text = ta.value.trim();
    if (!text && !attached.length) {
      ta.focus();
      return;
    }
    addBtn.disabled = true;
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
    } finally {
      addBtn.disabled = false;
      ta.focus();
    }
  });
  return form;
}

// ---------- the stack ----------

let drawSeq = 0;
async function drawStack() {
  const seq = ++drawSeq;
  const cards = state.cards;
  if (!cards.length) return mount(stackEl);
  const top = cards[0];
  const node = await cardNode(top);
  if (seq !== drawSeq) return;
  mount(stackEl,
    h('h2', { class: 'section-title' }, 'To confirm ', h('span', { class: 'count', text: `(${cards.length})` })),
    h('div', { class: `stack-wrap depth-${Math.min(cards.length, 3)}` }, node));
}

function sourceLine(card, capture) {
  if (card.kind === 'suggestion') return `Suggested by ${card.via || 'an AI'}, ${relTime(card.createdAt)}`;
  if (card.kind === 'checkin') return 'Check-in';
  if (!capture) return '';
  const what = capture.image ? 'a screenshot or photo' : capture.url ? 'a link' : capture.source === 'typed' ? 'what you wrote' : 'something you shared';
  const via = capture.via ? ` via ${capture.via}` : capture.source === 'shared' ? ' from your share sheet' : capture.source === 'bookmarklet' ? ' from the bookmark' : '';
  return `From ${what}${via}, ${relTime(capture.createdAt)}`;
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

function proposalView(p) {
  const meta = [];
  if (p.date) meta.push(formatDate(p.date, today()) + (p.time ? `, ${formatTime(p.time)}` : '') + (p.endDate && p.endDate !== p.date ? ` to ${formatDate(p.endDate, today())}` : '') + (p.repeat ? `, every ${p.repeat === 'yearly' ? 'year' : p.repeat === 'monthly' ? 'month' : 'week'}` : ''));
  meta.push(CATEGORY_LABELS[p.category] || p.category);
  if (p.state) meta.push(STATE_LABELS[p.state]);
  if (p.type === 'signal') meta.push('signal');
  const target = p.op === 'update' && state.entries.get(p.target);
  return h('div', { class: 'proposal' },
    target ? updateOf(target, p) : null,
    h('p', { class: 'statement', text: p.statement }),
    h('p', { class: 'meta', text: meta.join(', ') }));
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

async function cardNode(card) {
  const capture = card.captureId ? await db.get('captures', card.captureId) : null;
  const head = h('p', { class: 'card-source', text: sourceLine(card, capture) });
  const wrap = (body, actions) => h('article', { class: 'index-card', 'aria-live': 'polite' }, head, body, actions ? h('div', { class: 'card-actions' }, actions) : null);
  const discardBtn = button('Discard', async () => { await resolveCapture(card, 'discard'); toast('Discarded.'); }, { class: 'btn btn-quiet', icon: 'trash' });

  if (card.kind === 'checkin') {
    const e = state.entries.get(card.entryId);
    if (!e) { answerCheckin(card, 'skip'); return h('div'); }
    if (card.checkin === 'due') {
      return wrap(
        h('div', { class: 'proposal' }, h('p', { class: 'statement', text: e.statement }), h('p', { class: 'meta', text: `Was due ${formatDate(e.date, today())}. Is it done?` })),
        [button('Done', () => answerCheckin(card, 'done'), { class: 'btn btn-primary' }), button('Still open', () => answerCheckin(card, 'open'), { class: 'btn' }), button('Drop it', () => answerCheckin(card, 'drop'), { class: 'btn btn-quiet' })]);
    }
    return wrap(
      h('div', { class: 'proposal' }, h('p', { class: 'statement', text: e.statement }), h('p', { class: 'meta', text: "You haven't added anything about this in a while. Still true?" })),
      [button('Yes', () => answerCheckin(card, 'yes'), { class: 'btn btn-primary' }), button('Not anymore', () => answerCheckin(card, 'no'), { class: 'btn' })]);
  }

  if (card.status === 'reading' || card.status === 'queued') {
    return wrap(h('div', null,
      h('p', { class: 'reading' }, h('span', { class: 'dots', 'aria-hidden': 'true' }), card.status === 'queued' ? (card.error || 'Waiting to read this…') : 'Reading this…'),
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
    return wrap(h('div', null, h('p', { class: 'error', text: `Couldn't read this. ${card.error || ''}` }), itemPeek(capture)),
      [button('Try again', () => retryCard(card), { class: 'btn btn-primary', icon: 'refresh' }), writeOwn, keepNote, discardBtn]);
  }
  if (card.status === 'manual' || !card.result) {
    return wrap(itemPeek(capture), [writeOwn, keepNote, discardBtn]);
  }

  const r = card.result;
  const proposals = r.proposals || [];
  const body = h('div', null,
    proposals.length ? proposals.map(proposalView) : h('div', { class: 'proposal' },
      h('p', { class: 'statement', text: r.summary || 'Something you shared' }),
      h('p', { class: 'meta', text: 'No new card from this. You can keep it as a saved item.' })),
    r.question ? h('p', { class: 'question', text: r.question }) : null,
    card.kind === 'capture' ? h('details', { class: 'peek-details' }, h('summary', { text: 'Show what you added' }), itemPeek(capture)) : null);

  // The card always has its own Discard, so a model-suggested one would be a duplicate.
  const choiceBtns = (r.choices || []).filter((c) => c.effect !== 'discard').map((c, i) => button(c.label, async () => {
    const saved = await resolveCapture(card, c.effect);
    if (c.effect === 'discard') toast('Discarded.');
    else if (saved.length) toast(c.effect === 'item_only' ? 'Saved as a note.' : saved.length === 1 ? 'Kept.' : `Kept ${saved.length} cards.`, {
      action: 'Edit',
      onAction: () => openSheet({ entry: state.entries.get(saved[0].id) }),
    });
  }, { class: i === 0 ? 'btn btn-primary' : 'btn' }));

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

  return wrap(body, [...choiceBtns, edit, card.kind === 'suggestion' ? button('Not true', async () => { await resolveCapture(card, 'discard'); }, { class: 'btn btn-quiet' }) : discardBtn]);
}

// ---------- coming up, in motion, lately into ----------

function entryRow(e, when) {
  const t = today();
  return h('li', null,
    h('button', { type: 'button', class: 'row', onclick: () => openSheet({ entry: e }) },
      when ? h('span', { class: 'row-date' }, h('span', { class: 'dow', text: formatDate(when, t).split(',')[0] }), h('span', { class: 'day', text: String(+when.slice(8, 10)) })) : null,
      h('span', { class: 'row-main' },
        h('span', { class: 'row-text', text: e.statement }),
        h('span', { class: 'row-meta', text: [e.time ? formatTime(e.time) : '', e.endDate && e.endDate !== e.date ? `to ${formatDate(e.endDate, today())}` : '', e.repeat ? `every ${e.repeat.replace('ly', '').replace('dai', 'day')}` : '', e.state === 'tentative' ? 'maybe' : ''].filter(Boolean).join(', ') })),
      e.private ? icon('lock', 'Private') : null));
}

function drawSections() {
  const t = today();
  const up = upcomingEntries(90);
  const groups = new Map();
  for (const { e, when } of up) {
    const b = bucketFor(when, t);
    if (!groups.has(b)) groups.set(b, []);
    groups.get(b).push([e, when]);
  }
  const coming = h('section', { class: 'panel', 'aria-labelledby': 'h-coming' },
    h('h2', { id: 'h-coming', class: 'section-title', text: 'Coming up' }),
    up.length
      ? [...groups.entries()].map(([label, rows]) => h('div', { class: 'bucket' }, h('h3', { class: label === 'Today' ? 'today' : '', text: label }), h('ul', { class: 'rows' }, rows.map(([e, when]) => entryRow(e, when)))))
      : h('p', { class: 'empty', text: 'No dates yet.' }));

  const moving = inMotionEntries();
  const motion = h('section', { class: 'panel', 'aria-labelledby': 'h-motion' },
    h('h2', { id: 'h-motion', class: 'section-title', text: 'In motion' }),
    moving.length ? h('ul', { class: 'rows' }, moving.slice(0, 12).map((e) => entryRow(e))) : h('p', { class: 'empty', text: 'No projects or plans in progress.' }));

  const sig = signalEntries();
  const into = h('section', { class: 'panel', 'aria-labelledby': 'h-into' },
    h('h2', { id: 'h-into', class: 'section-title', text: 'Lately into' }),
    sig.length
      ? h('ul', { class: 'signals' }, sig.slice(0, 14).map((e) =>
          h('li', null, h('button', { type: 'button', class: 'signal', onclick: () => openSheet({ entry: e }), title: e.count > 1 ? `Noted ${e.count} times` : 'Noted once' },
            h('span', { text: e.statement }),
            h('span', { class: 'strength', role: 'img', 'aria-label': e.count > 1 ? `noted ${e.count} times` : 'noted once' }, '●'.repeat(e.count >= 4 ? 3 : e.count >= 2 ? 2 : 1))))))
      : h('p', { class: 'empty', text: 'Interests show up here as you add things.' }));

  mount(comingEl, coming);
  mount(moreEl, motion, into);
}

export { isIsoDate };
