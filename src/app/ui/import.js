import { state, saveSettings, briefable, today } from '../store.js';
import * as api from '../api.js';
import { parseFiles } from '../importers/detect.js';
import { parseMemoryPaste } from '../importers/parsers.js';
import { readSource, estimate, saveCandidates, loadCandidates, keepCandidates, dropCandidates } from '../onboard.js';
import { h, mount, button, toast, copyText, icon } from './dom.js';
import { renderMd } from './brief.js';
import { openSheet } from './sheet.js';
import { CATEGORY_LABELS, CATEGORIES } from '../../../shared/schema.js';
import { formatDate, formatTime } from '../../../shared/dates.js';

let root = null;
let abort = null;

const MEMORY_PROMPT = `Please list everything you have saved in memory about me, plus any lasting context you've learned about me from our chats.
Put it all in one code block, one item per line, in this format:
[date saved, if you know it] - the memory, in my words where possible
Include personal details, what I'm working on, my plans and dates, people I've mentioned, my interests, and how I like you to answer.
Don't summarize, group or leave anything out. After the code block, tell me if the list is complete.`;

export function render(container) {
  root = container;
  loadCandidates().then((c) => (c.length ? review(c) : start()));
}

export function unmount() {
  if (abort) abort.abort();
}

function page(...kids) {
  mount(root, h('div', { class: 'page narrow' }, ...kids));
}

function start() {
  page(
    h('h1', { text: 'Start with what you already have' }),
    h('p', { class: 'lede', text: 'Most people already have context about themselves in two places: what their AIs remember, and the chat or notes app where they dump things for later. Cardlet can read both. Nothing is saved until you keep it.' }),
    h('div', { class: 'paths' },
      h('button', { type: 'button', class: 'path index-card', onclick: memoryPath },
        h('span', { class: 'path-title', text: 'Memory from an AI you use' }),
        h('span', { class: 'muted', text: 'ChatGPT, Claude, Gemini or another assistant. About two minutes.' })),
      h('button', { type: 'button', class: 'path index-card', onclick: filesPath },
        h('span', { class: 'path-title', text: 'Your notes-to-self' }),
        h('span', { class: 'muted', text: 'A WhatsApp chat with yourself, Telegram Saved Messages, Google Keep, Apple Notes, or a chat export.' }))),
    !state.config.ai ? h('p', { class: 'error', text: 'AI reading is off on this site, so importing is not available right now.' }) : null);
}

function back() {
  return button('Back', start, { class: 'btn btn-quiet', icon: 'back' });
}

function memoryPath() {
  const assistant = h('select', { 'aria-label': 'Which assistant' }, ['ChatGPT', 'Claude', 'Gemini', 'Another assistant'].map((n) => h('option', { value: n }, n)));
  const paste = h('textarea', { rows: 10, placeholder: 'Paste what the assistant answered', 'aria-label': 'What the assistant answered' });
  const go = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Read it');
  const form = h('form', { class: 'stepper' },
    h('ol', { class: 'steps' },
      h('li', null, 'Pick the assistant: ', assistant),
      h('li', null, 'Copy this message and send it in a new chat there.',
        h('pre', { class: 'code prompt', text: MEMORY_PROMPT }),
        button('Copy message', async () => toast((await copyText(MEMORY_PROMPT)) ? 'Copied. Paste it into a new chat.' : "Couldn't copy."), { class: 'btn', icon: 'copy' })),
      h('li', null, 'Paste its answer here.', paste)),
    h('p', { class: 'muted small', text: "Another assistant's memory is often out of date or wrong. You'll review every card before anything is saved." }),
    h('div', { class: 'card-actions' }, back(), go));
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const text = paste.value.trim();
    if (!text) return paste.focus();
    const name = assistant.value === 'Another assistant' ? 'Another assistant' : assistant.value;
    const src = parseMemoryPaste(text, name);
    if (!src.items.length) return toast('That paste has no lines Cardlet can read.');
    run([src]);
  });
  page(h('h1', { text: 'Memory from an AI you use' }), form);
}

function filesPath() {
  const input = h('input', { type: 'file', multiple: true, accept: '.txt,.zip,.json,.md,.markdown', 'aria-label': 'Choose export files' });
  const drop = h('label', { class: 'dropzone' }, icon('upload'), h('span', { text: 'Choose files, or drop them here' }), input);
  const result = h('div', { 'aria-live': 'polite' });
  const handle = async (files) => {
    if (!files.length) return;
    mount(result, h('p', { class: 'reading' }, h('span', { class: 'dots', 'aria-hidden': 'true' }), 'Opening…'));
    try {
      const sources = (await parseFiles(files)).filter((s) => s.items.length);
      if (!sources.length) return mount(result, h('p', { class: 'error', text: 'No messages or notes found in that file.' }));
      confirmSources(sources, result);
    } catch (e) {
      mount(result, h('p', { class: 'error', text: e.message || "Couldn't open that file." }));
    }
  };
  input.addEventListener('change', () => handle([...input.files]));
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drop'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drop'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drop'); handle([...e.dataTransfer.files]); });
  page(
    h('h1', { text: 'Your notes-to-self' }),
    h('details', { class: 'howto' }, h('summary', { text: 'How to export from each app' }),
      h('ul', { class: 'plain' },
        h('li', null, h('strong', { text: 'WhatsApp: ' }), 'open the chat (for example, the chat with yourself), tap the name, then Export chat. Without media is fine. Send the file to this device.'),
        h('li', null, h('strong', { text: 'Telegram: ' }), 'Telegram Desktop → Settings → Advanced → Export Telegram data, choose Saved Messages and Machine-readable JSON. Pick result.json.'),
        h('li', null, h('strong', { text: 'Google Keep: ' }), 'takeout.google.com → select Keep → export. Pick the .zip.'),
        h('li', null, h('strong', { text: 'Apple Notes: ' }), 'select notes, then File → Export as Markdown (iOS 26 / macOS 26). Pick the .md files.'),
        h('li', null, h('strong', { text: 'ChatGPT or Claude: ' }), 'Settings → Data controls / Privacy → Export data. Pick the .zip. Only your own messages about yourself are read.'))),
    drop,
    result,
    h('div', { class: 'card-actions' }, back()));
}

function confirmSources(sources, slot) {
  const rows = sources.map((s) => {
    const dates = s.items.map((i) => i.date).filter(Boolean).sort();
    const range = dates.length ? `${formatDate(dates[0], today())} to ${formatDate(dates[dates.length - 1], today())}` : '';
    let who = null;
    if (s.authors && s.authors.length > 1) {
      who = h('select', { 'aria-label': `Which one is you in ${s.label}` }, h('option', { value: '' }, 'Everyone in the chat'), s.authors.map((a) => h('option', { value: a, selected: a === s.authors[0] }, a)));
    }
    return { s, who, node: h('li', null,
      h('strong', { text: s.label }), ` — ${s.items.length} ${s.kind === 'notes' || s.kind === 'keep' ? 'notes' : 'messages'}${range ? `, ${range}` : ''}${s.media ? ` (${s.media} photos or files skipped)` : ''}${s.total && s.total > s.items.length ? ` (the newest ${s.items.length} of ${s.total} self-descriptions)` : ''}`,
      who ? h('div', { class: 'field inline' }, h('label', { text: 'Which one is you? ' }), who) : null) };
  });
  const total = sources.reduce((n, s) => n + s.items.length, 0);
  const est = estimate(sources.flatMap((s) => s.items));
  mount(slot,
    h('ul', { class: 'plain sources' }, rows.map((r) => r.node)),
    h('p', { class: 'muted small', text: `About ${Math.max(1, Math.round(est.seconds / 60))} minute${est.seconds > 90 ? 's' : ''} to read ${total} items. Keep this page open.` }),
    button('Read them', () => {
      const chosen = rows.map(({ s, who }) => (who && who.value ? { ...s, items: s.items.filter((i) => i.author === who.value), sourceKind: s.sourceKind + ` (only ${who.value}'s messages, which are the person's own)` } : s)).filter((s) => s.items.length);
      run(chosen);
    }, { class: 'btn btn-primary' }));
}

async function run(sources) {
  abort = new AbortController();
  const bar = h('progress', { max: 100, value: 0, 'aria-label': 'Progress' });
  const label = h('p', { class: 'muted', 'aria-live': 'polite', text: 'Reading…' });
  page(h('h1', { text: 'Reading…' }), bar, label, h('div', { class: 'card-actions' }, button('Stop', () => abort.abort(), { class: 'btn btn-quiet' })));
  let all = [];
  let problem = null;
  for (const [i, s] of sources.entries()) {
    const res = await readSource(s, {
      signal: abort.signal,
      onProgress: ({ done, total, phase }) => {
        const part = phase === 'tidying' ? 0.95 : (done / Math.max(1, total)) * 0.9;
        bar.value = Math.round(((i + part) / sources.length) * 100);
        label.textContent = phase === 'tidying' ? 'Tidying up duplicates…' : `Reading ${s.label}: part ${done} of ${total}`;
      },
    });
    all = all.concat(res.candidates);
    if (res.lastError) problem = res.lastError;
    if (abort.signal.aborted) break;
  }
  abort = null;
  if (!all.length) {
    page(h('h1', { text: 'Nothing to review' }),
      h('p', { text: problem ? problem.message : 'Cardlet found nothing lasting about you in that. Try another source.' }),
      h('div', { class: 'card-actions' }, button('Try another source', start, { class: 'btn btn-primary' })));
    return;
  }
  if (problem) toast(`Some parts couldn't be read: ${problem.message}`);
  await saveCandidates(all);
  review(all);
}

function candidateRow(c, onChange) {
  const box = h('input', { type: 'checkbox', checked: c.selected, 'aria-label': `Keep: ${c.statement}` });
  box.addEventListener('change', () => { c.selected = box.checked; onChange(); });
  const meta = [];
  if (c.date) meta.push(formatDate(c.date, today()) + (c.time ? `, ${formatTime(c.time)}` : ''));
  if (c.date && c.date < today() && !c.repeat) meta.push('past, goes to history');
  if (c.state) meta.push(c.state.replace('_', ' '));
  if (c.type === 'signal') meta.push(c.count > 1 ? `noted ${c.count} times` : 'mentioned once');
  if ((c.confidence ?? 1) < 0.55) meta.push('not sure');
  const text = h('span', { class: 'row-text', text: c.statement });
  return h('li', { class: 'cand' },
    h('label', { class: 'cand-main' }, box, h('span', { class: 'row-main' }, text, meta.length ? h('span', { class: 'row-meta', text: meta.join(', ') }) : null)),
    button(`Edit: ${c.statement}`, () => openSheet({
      entry: { ...c, private: undefined },
      title: 'Edit before keeping',
      saveLabel: 'Done',
      onSave: async (v) => { Object.assign(c, v, { selected: true }); text.textContent = c.statement; box.checked = true; onChange(); },
    }), { class: 'icon-btn', icon: 'edit', iconOnly: true }));
}

function review(cands) {
  const groups = CATEGORIES.map((cat) => [cat, cands.filter((c) => c.category === cat)]).filter(([, g]) => g.length);
  const counter = h('span', { class: 'muted' });
  const updateCount = () => { counter.textContent = `${cands.filter((c) => c.selected).length} of ${cands.length} selected`; };
  const sections = groups.map(([cat, g]) => {
    const list = h('ul', { class: 'rows cands' }, g.map((c) => candidateRow(c, updateCount)));
    return h('section', { class: 'panel group' },
      h('div', { class: 'group-head' },
        h('h2', { class: 'section-title', text: `${CATEGORY_LABELS[cat]}, ${g.length}` }),
        button('Select all', () => { g.forEach((c) => (c.selected = true)); list.querySelectorAll('input[type=checkbox]').forEach((b) => (b.checked = true)); updateCount(); }, { class: 'btn btn-quiet small' }),
        button('Select none', () => { g.forEach((c) => (c.selected = false)); list.querySelectorAll('input[type=checkbox]').forEach((b) => (b.checked = false)); updateCount(); }, { class: 'btn btn-quiet small' })),
      list);
  });
  const keep = button('Keep selected', async () => {
    keep.disabled = true;
    const n = await keepCandidates(cands);
    await saveSettings({ onboarded: true });
    toast(`Kept ${n} card${n === 1 ? '' : 's'}.`);
    done(n);
  }, { class: 'btn btn-primary' });
  updateCount();
  page(
    h('h1', { text: 'Review your cards' }),
    h('p', { class: 'lede', text: "Nothing is saved until you keep it. Uncheck anything that's wrong or that you'd rather AIs didn't know. Health and money cards are kept private." }),
    ...sections,
    h('div', { class: 'sticky-actions' }, counter, h('span', { class: 'spacer' }),
      button('Discard all', async () => { if (confirm('Discard all of these?')) { await dropCandidates(cands); start(); } }, { class: 'btn btn-quiet' }),
      keep));
}

async function done(n) {
  const out = h('div', { 'aria-live': 'polite' }, h('p', { class: 'reading' }, h('span', { class: 'dots', 'aria-hidden': 'true' }), 'Writing what any AI will now know about you…'));
  page(
    h('h1', { text: `${n} card${n === 1 ? '' : 's'} kept` }),
    h('p', { class: 'lede', text: 'This is the standing profile any AI can get from your cards right now:' }),
    out,
    h('div', { class: 'card-actions' },
      h('a', { href: '#/now', class: 'btn btn-primary' }, 'See Now'),
      h('a', { href: '#/connect', class: 'btn' }, 'Connect an AI'),
      button('Import more', start, { class: 'btn btn-quiet' })));
  const entries = briefable();
  if (!entries.length || !state.config.ai) return mount(out);
  const res = await api.profile(entries);
  if (res.ok && res.data.profile) mount(out, h('article', { class: 'index-card brief-card' }, renderMd(res.data.profile)));
  else mount(out);
}
