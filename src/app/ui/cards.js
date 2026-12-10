import { state, on, entriesList, today } from '../store.js';
import { h, mount, icon, button } from './dom.js';
import { openSheet } from './sheet.js';
import { CATEGORIES, CATEGORY_LABELS, STATE_LABELS } from '../../../shared/schema.js';
import { formatDate, formatTime, nextOccurrence } from '../../../shared/dates.js';
import { matchScore } from '../../../shared/text.js';

let off = null;
const ui = { q: '', filter: 'current', category: '' };

const FILTERS = [
  ['current', 'Current'],
  ['fact', 'Facts'],
  ['signal', 'Signals'],
  ['note', 'Saved items'],
  ['history', 'Past'],
  ['private', 'Private'],
];

export function render(container) {
  const list = h('div', { class: 'card-list' });
  const search = h('input', { type: 'search', placeholder: 'Search your cards', 'aria-label': 'Search your cards', value: ui.q, enterkeyhint: 'search' });
  const filters = h('div', { class: 'chips-row filters', role: 'group', 'aria-label': 'Show' });
  const drawFilters = () => mount(filters, FILTERS.map(([k, label]) => h('button', { type: 'button', class: 'chip-opt filter', 'aria-pressed': String(ui.filter === k), onclick: () => { ui.filter = k; drawFilters(); draw(); } }, label)));
  drawFilters();
  search.addEventListener('input', () => { ui.q = search.value; draw(); });
  const heading = h('h1', null);

  const draw = () => {
    const all = entriesList().filter((e) => e.status !== 'archived');
    let items = all.filter((e) => {
      switch (ui.filter) {
        case 'current': return e.status === 'current' && e.type !== 'note';
        case 'fact': return e.type === 'fact' && e.status === 'current';
        case 'signal': return e.type === 'signal' && e.status === 'current';
        case 'note': return e.type === 'note';
        case 'history': return e.status === 'history';
        case 'private': return !!e.private;
        default: return true;
      }
    });
    if (ui.q.trim()) {
      items = items.map((e) => [matchScore(e, ui.q), e]).filter(([sc]) => sc > 0.15).sort((a, b) => b[0] - a[0]).map(([, e]) => e);
    }
    mount(heading, 'Cards ', h('span', { class: 'count', text: String(all.length) }));
    if (!items.length) {
      mount(list, h('p', { class: 'empty', text: all.length ? 'No cards match.' : 'No cards yet. Add something on Now, or bring in what you already have.' }),
        all.length ? null : h('a', { href: '#/import', class: 'btn' }, 'Bring in what you have'));
      return;
    }
    if (ui.q.trim()) {
      mount(list, h('ul', { class: 'rows' }, items.map(row)));
      return;
    }
    const groups = CATEGORIES.map((c) => [c, items.filter((e) => e.category === c)]).filter(([, g]) => g.length);
    mount(list, groups.map(([c, g]) => h('section', { class: 'group', 'data-cat': c },
      h('h2', { class: 'group-title' }, h('span', { class: 'dot', 'aria-hidden': 'true' }), CATEGORY_LABELS[c], h('span', { class: 'count', text: String(g.length) })),
      h('ul', { class: 'rows' }, sortGroup(g).map(row)))));
  };

  mount(container,
    h('div', { class: 'page' },
      h('div', { class: 'page-head' }, heading, h('button', { type: 'button', class: 'fab', onclick: () => openSheet({}) }, icon('plus'), 'New card')),
      h('div', { class: 'search' }, icon('search'), search),
      filters,
      list));
  draw();
  off = on((topic) => { if (topic === 'entries') draw(); });
}

export function unmount() {
  off && off();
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

function row(e) {
  const t = today();
  const meta = [];
  const when = e.repeat ? nextOccurrence(e, t) : e.date;
  if (when) meta.push(formatDate(when, t) + (e.time ? `, ${formatTime(e.time)}` : '') + (e.repeat ? `, every ${e.repeat.replace('ly', '')}` : ''));
  if (e.state) meta.push(STATE_LABELS[e.state]);
  if (e.type === 'signal') meta.push(e.count > 1 ? `noted ${e.count} times` : 'noted once');
  if (e.type === 'note') meta.push('saved item');
  if (e.status === 'history') meta.push('past');
  return h('li', { 'data-cat': e.category },
    h('button', { type: 'button', class: 'row', onclick: () => openSheet({ entry: e }) },
      h('span', { class: 'row-bar', 'aria-hidden': 'true' }),
      h('span', { class: 'row-main' }, h('span', { class: 'row-text', text: e.statement }), meta.length ? h('span', { class: 'row-meta', text: meta.join(', ') }) : null),
      e.private ? icon('lock', 'Private') : null));
}
