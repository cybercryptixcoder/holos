import * as api from '../api.js';
import { state, briefable, entriesList, today } from '../store.js';
import { h, mount, button, toast, copyText, download, dots, icon } from './dom.js';
import { renderMarkdown, describeEntry, upcoming, inMotion } from '../../../shared/context-format.js';
import { formatDate } from '../../../shared/dates.js';

let last = { task: '', brief: '', used: [], profile: '' };

// Renders the model's small markdown subset: **bold** lines, "- " bullets, paragraphs.
export function renderMd(md) {
  const out = h('div', { class: 'md' });
  let ul = null;
  for (const raw of String(md).split('\n')) {
    const line = raw.trimEnd();
    if (!line.trim()) { ul = null; continue; }
    const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
    if (bullet) {
      if (!ul) { ul = h('ul'); out.appendChild(ul); }
      ul.appendChild(h('li', null, inline(bullet[1])));
    } else {
      ul = null;
      const head = line.match(/^#{1,4}\s+(.*)$/);
      out.appendChild(head ? h('h3', null, inline(head[1])) : h('p', null, inline(line)));
    }
  }
  return out;
}

function inline(text) {
  const parts = [];
  const re = /\*\*(.+?)\*\*/g;
  let i = 0, m;
  while ((m = re.exec(text))) {
    if (m.index > i) parts.push(text.slice(i, m.index));
    parts.push(h('strong', { text: m[1] }));
    i = m.index + m[0].length;
  }
  if (i < text.length) parts.push(text.slice(i));
  return parts;
}

// Brief without AI: the cards most likely to matter, as plain bullets.
function templateBrief(task) {
  const t = today();
  const cur = entriesList().filter((e) => e.status === 'current' && !e.private && e.type !== 'note');
  const lines = [`Context about me (as of ${formatDate(t, t)}), from my own notes:`];
  const pick = (title, list) => {
    if (!list.length) return;
    lines.push('', `**${title}**`);
    for (const e of list.slice(0, 8)) lines.push(`- ${describeEntry(e, t)}`);
  };
  pick('About me', cur.filter((e) => e.category === 'about' || e.category === 'work'));
  pick('Coming up', upcoming(cur, t, 30));
  pick('In progress', inMotion(cur));
  pick('How I like answers', cur.filter((e) => e.category === 'preferences'));
  if (task) lines.push('', `What I'm doing now: ${task}`);
  return lines.join('\n');
}

const IDEAS = ['Plan my week', 'Prep for a meeting', 'Write a short bio', 'Help me pick a gift'];

export function render(container) {
  const task = h('textarea', { rows: 2, placeholder: 'e.g. Make a study plan for my finals', maxlength: 600, id: 'brief-task' });
  task.value = last.task;
  const past = h('input', { type: 'checkbox' });
  const out = h('div', { class: 'brief-out', 'aria-live': 'polite' });
  const write = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Write brief');
  const cardCount = briefable().length;

  const tools = (text, label) => h('div', { class: 'brief-tools' },
    button('Copy', async () => toast((await copyText(text)) ? `${label} copied. Paste it at the start of your chat.` : "Couldn't copy. Select the text instead."), { class: 'btn btn-primary', icon: 'copy' }),
    navigator.share ? button('Share', () => navigator.share({ text }).catch(() => {}), { class: 'btn', icon: 'share' }) : null);

  const showBrief = () => {
    if (!last.brief) return mount(out);
    const used = last.used.map((id) => state.entries.get(id)).filter(Boolean);
    mount(out,
      h('article', { class: 'brief-card' }, renderMd(last.brief),
        used.length ? h('details', { class: 'used' }, h('summary', { text: `Used ${used.length} of your cards` }), h('ul', null, used.map((e) => h('li', { text: e.statement })))) : null),
      tools(last.brief, 'Brief'));
  };

  const ideas = h('div', { class: 'chips-row task-ideas', role: 'group', 'aria-label': 'Ideas' },
    IDEAS.map((idea) => h('button', { type: 'button', class: 'chip-opt', onclick: () => { task.value = idea; task.focus(); } }, idea)));
  const form = h('form', { class: 'brief-form' },
    h('label', { class: 'big-label', for: 'brief-task', text: 'What are you about to do?' }),
    task,
    ideas,
    h('div', { class: 'capture-bar' }, h('label', { class: 'check' }, past, h('span', { text: 'Include past cards' })), h('span', { class: 'spacer' }), write));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const t = task.value.trim();
    if (!t) return task.focus();
    last.task = t;
    const entries = briefable({ includeHistory: past.checked });
    if (!entries.length) {
      mount(out, h('p', { class: 'empty', text: 'You have no cards to brief from yet. Add a few on Now first.' }));
      return;
    }
    write.disabled = true;
    mount(out, h('p', { class: 'reading' }, dots(), 'Picking the cards that help…'));
    const res = state.config.ai ? await api.brief(t, entries) : { ok: false, message: 'AI writing is off on this site.' };
    write.disabled = false;
    if (res.ok && res.data.brief) {
      last.brief = res.data.brief;
      last.used = res.data.use;
    } else {
      last.brief = templateBrief(t);
      last.used = [];
      toast(res.ok ? 'No card matched closely, so here is a general brief.' : `${res.message} Here is a simple brief instead.`);
    }
    showBrief();
  });

  const profileOut = h('div', { class: 'brief-out', 'aria-live': 'polite' });
  const showProfile = () => {
    if (!last.profile) return mount(profileOut);
    mount(profileOut,
      h('article', { class: 'brief-card' }, h('p', { class: 'pre', text: last.profile }), h('p', { class: 'muted small', style: { marginTop: '12px' }, text: `${last.profile.length} of 1,500 characters` })),
      tools(last.profile, 'Profile'));
  };
  const profileBtn = h('button', { type: 'button', class: 'list-row' },
    icon('ai'), h('span', { class: 'list-text' }, 'Write my standing profile', h('span', { text: 'For the "about you" box in ChatGPT, Claude or Gemini settings' })), icon('chevron'));
  profileBtn.addEventListener('click', async () => {
    const entries = briefable();
    if (!entries.length) return toast('Add a few cards first.');
    profileBtn.disabled = true;
    mount(profileOut, h('p', { class: 'reading' }, dots(), 'Writing…'));
    const res = state.config.ai ? await api.profile(entries) : { ok: false, message: 'AI writing is off on this site.' };
    profileBtn.disabled = false;
    last.profile = res.ok && res.data.profile ? res.data.profile : templateBrief('').slice(0, 1400);
    if (!res.ok) toast(res.message);
    showProfile();
  });

  mount(container,
    h('div', { class: 'page' },
      h('div', { class: 'page-head' }, h('h1', { text: 'Brief an AI' })),
      h('p', { class: 'page-sub', text: `Holos picks the cards that help with what you're doing and writes a short brief to paste into any AI.` }),
      form,
      out,
      h('p', { class: 'muted small', text: `Private cards are never included. ${cardCount} of your cards can be used.` }),
      h('h2', { class: 'list-head', text: 'More ways to share' }),
      h('div', { class: 'list-rows' },
        profileBtn,
        h('button', { type: 'button', class: 'list-row', onclick: async () => toast((await copyText(renderMarkdown(entriesList(), today()))) ? 'All cards copied.' : "Couldn't copy.") },
          icon('copy'), h('span', { class: 'list-text' }, 'Copy all cards', h('span', { text: 'Everything except private cards, as Markdown' }))),
        h('button', { type: 'button', class: 'list-row', onclick: () => download('my-cards.md', renderMarkdown(entriesList(), today()), 'text/markdown') },
          icon('install'), h('span', { class: 'list-text' }, 'Download as a file', h('span', { text: 'For a project file or a custom GPT' })))),
      profileOut));
  showBrief();
  showProfile();
}

export function unmount() {}
