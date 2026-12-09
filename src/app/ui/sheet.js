// The card editor: a <dialog> used to edit a saved card, write a new one, or adjust a proposal before keeping it.
import * as db from '../db.js';
import { state, updateEntry, deleteEntry, putEntry, makeEntry } from '../store.js';
import { h, icon, button, toast, relTime, download } from './dom.js';
import { CATEGORIES, CATEGORY_LABELS, STATES, STATE_LABELS, REPEATS, PRIVATE_BY_DEFAULT } from '../../../shared/schema.js';
import { formatDate, formatTime, isIsoDate } from '../../../shared/dates.js';
import { today } from '../store.js';

let dialog = null;

function ensureDialog() {
  if (dialog) return dialog;
  dialog = h('dialog', { class: 'sheet', 'aria-labelledby': 'sheet-title' });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  document.body.appendChild(dialog);
  return dialog;
}

function field(label, control, hint) {
  const id = 'f-' + Math.random().toString(36).slice(2, 8);
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id, text: label }), control, hint ? h('p', { class: 'hint', text: hint }) : null);
}

function select(options, value) {
  return h('select', null, options.map(([v, l]) => h('option', { value: v, selected: v === (value ?? '') }, l)));
}

// Opens the editor. `entry` may be a saved card, a proposal (unsaved), or null for a blank card.
// onSave(values) handles proposals; saved cards are updated here.
export function openSheet({ entry = null, title, onSave, saveLabel = 'Save' } = {}) {
  const d = ensureDialog();
  const e = entry || { type: 'fact', category: 'about', statement: '', private: false };
  const isSaved = !!(entry && entry.id && state.entries.has(entry.id));

  const statement = h('textarea', { rows: 2, maxlength: 240, required: true, placeholder: 'One short line, e.g. "STAT 318 final, Wed Dec 16 at 8 am"' });
  statement.value = e.statement || '';
  const kind = select([['fact', 'Fact about my world'], ['signal', 'Interest, preference or habit'], ['note', 'Saved item']], e.type);
  const category = select(CATEGORIES.map((c) => [c, CATEGORY_LABELS[c]]), e.category);
  const date = h('input', { type: 'date', value: e.date || '' });
  const time = h('input', { type: 'time', value: e.time || '' });
  const repeat = select([['', 'Does not repeat'], ...REPEATS.map((r) => [r, r[0].toUpperCase() + r.slice(1)])], e.repeat || '');
  const endDate = h('input', { type: 'date', value: e.endDate || '' });
  const st = select([['', 'No state'], ...STATES.map((s) => [s, STATE_LABELS[s]])], e.state || '');
  const detail = h('textarea', { rows: 2, maxlength: 600, placeholder: 'Optional detail' });
  detail.value = e.detail || '';
  const priv = h('input', { type: 'checkbox', checked: e.private != null ? e.private : PRIVATE_BY_DEFAULT.has(e.category) });
  category.addEventListener('change', () => {
    if (!isSaved) priv.checked = PRIVATE_BY_DEFAULT.has(category.value);
  });

  const dateGroup = h('div', { class: 'row-fields' }, field('Date', date), field('Time', time));
  const moreDate = h('div', { class: 'row-fields' }, field('Repeats', repeat), field('Ends', endDate));
  const syncKind = () => {
    const isFact = kind.value === 'fact';
    dateGroup.hidden = !isFact;
    moreDate.hidden = !isFact || !date.value; // repeating and end dates only make sense once there is a date
  };
  kind.addEventListener('change', syncKind);
  date.addEventListener('input', syncKind);
  date.addEventListener('change', syncKind);
  syncKind();

  const evidence = h('div', { class: 'evidence' });
  if (isSaved && e.sourceIds && e.sourceIds.length) {
    db.get('captures', e.sourceIds[e.sourceIds.length - 1]).then((c) => {
      if (!c) {
        evidence.append(h('p', { class: 'hint', text: 'The item this came from is on another device, or was removed.' }));
        return;
      }
      evidence.append(h('h3', { text: 'Where this came from' }), sourcePreview(c));
    });
  }

  const versions = isSaved && e.versions && e.versions.length
    ? h('details', { class: 'versions' },
        h('summary', { text: `Changed ${e.versions.length} time${e.versions.length === 1 ? '' : 's'}` }),
        h('ul', null, [...e.versions].reverse().map((v) => h('li', null, h('span', { class: 'muted', text: relTime(v.changedAt) + ': ' }), describeVersion(v)))))
    : null;

  const form = h('form', { method: 'dialog', class: 'sheet-form' },
    h('div', { class: 'sheet-head' },
      h('h2', { id: 'sheet-title', text: title || (isSaved ? 'Edit card' : 'New card') }),
      button('Close', () => d.close(), { class: 'icon-btn', icon: 'close', iconOnly: true })),
    field('What should AIs know?', statement),
    h('div', { class: 'row-fields' }, field('Kind', kind), field('Category', category)),
    dateGroup,
    moreDate,
    field('State', st),
    field('Detail', detail),
    h('label', { class: 'check' }, priv, h('span', null, icon('lock'), ' Private: never sent to any AI')),
    evidence,
    versions,
    h('div', { class: 'sheet-actions' },
      isSaved ? button('Delete', async () => {
        if (!confirm('Delete this card? This cannot be undone.')) return;
        await deleteEntry(e.id);
        d.close();
        toast('Card deleted.');
      }, { class: 'btn btn-quiet danger', icon: 'trash' }) : null,
      isSaved && isIsoDate(e.date) ? button('Add to calendar', () => download(`${slug(e.statement)}.ics`, ics(e), 'text/calendar'), { class: 'btn btn-quiet', icon: 'calendar' }) : null,
      h('span', { class: 'spacer' }),
      h('button', { type: 'submit', class: 'btn btn-primary' }, saveLabel)));

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const text = statement.value.trim();
    if (!text) {
      statement.focus();
      return;
    }
    const isFact = kind.value === 'fact';
    const values = {
      type: kind.value,
      category: category.value,
      statement: text,
      detail: detail.value.trim(),
      date: isFact && date.value ? date.value : null,
      time: isFact && date.value && time.value ? time.value : null,
      repeat: isFact && date.value && repeat.value ? repeat.value : null,
      endDate: isFact && date.value && endDate.value && endDate.value >= date.value ? endDate.value : null,
      state: st.value || null,
      private: priv.checked,
      tags: e.tags || [],
    };
    if (onSave) await onSave(values);
    else if (isSaved) await updateEntry(e.id, values, { origin: 'edit' });
    else await putEntry(makeEntry(values, { origin: 'manual' }));
    d.close();
    if (!onSave) toast(isSaved ? 'Card saved.' : 'Card added.');
  });

  d.replaceChildren(form);
  d.showModal();
  statement.focus();
}

function describeVersion(v) {
  const parts = [];
  if ('statement' in v) parts.push(`was "${v.statement}"`);
  if ('date' in v) parts.push(v.date ? `date was ${formatDate(v.date, today())}` : 'had no date');
  if ('state' in v) parts.push(v.state ? `state was ${STATE_LABELS[v.state] || v.state}` : 'had no state');
  if ('category' in v) parts.push(`category was ${CATEGORY_LABELS[v.category] || v.category}`);
  if ('private' in v) parts.push(v.private ? 'was private' : 'was not private');
  if (!parts.length) parts.push('details changed');
  return parts.join(', ');
}

export function sourcePreview(c) {
  const kids = [];
  if (c.image) {
    const url = URL.createObjectURL(c.image);
    kids.push(h('img', { src: url, alt: 'The image you added', class: 'source-img', loading: 'lazy' }));
  }
  const title = (c.preview && c.preview.title) || c.title;
  if (c.url) kids.push(h('a', { href: c.url, target: '_blank', rel: 'noopener noreferrer', class: 'source-link', text: title || c.url }));
  if (c.text) kids.push(h('p', { class: 'source-text', text: c.text.length > 600 ? c.text.slice(0, 600) + '…' : c.text }));
  if (c.note) kids.push(h('p', { class: 'muted', text: `Your note: ${c.note}` }));
  kids.push(h('p', { class: 'muted small', text: `Added ${relTime(c.createdAt)}${c.via ? ` via ${c.via}` : ''}` }));
  return h('div', { class: 'source' }, kids);
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'event';
}

function icsEscape(s) {
  return String(s).replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\n/g, '\\n');
}

export function ics(e) {
  const d = e.date.replace(/-/g, '');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Cardlet//EN', 'BEGIN:VEVENT', `UID:${e.id}@cardlet`, `DTSTAMP:${stamp}`];
  if (e.time) {
    const start = `${d}T${e.time.replace(':', '')}00`;
    lines.push(`DTSTART:${start}`);
    const [hh, mm] = e.time.split(':').map(Number);
    const endH = String(Math.min(23, hh + 1)).padStart(2, '0');
    lines.push(`DTEND:${d}T${endH}${String(mm).padStart(2, '0')}00`);
  } else {
    lines.push(`DTSTART;VALUE=DATE:${d}`);
    const end = e.endDate || e.date;
    const next = new Date(Date.UTC(+end.slice(0, 4), +end.slice(5, 7) - 1, +end.slice(8, 10) + 1)).toISOString().slice(0, 10).replace(/-/g, '');
    lines.push(`DTEND;VALUE=DATE:${next}`);
  }
  if (e.repeat) lines.push(`RRULE:FREQ=${e.repeat.toUpperCase()}`);
  lines.push(`SUMMARY:${icsEscape(e.statement)}`);
  if (e.detail) lines.push(`DESCRIPTION:${icsEscape(e.detail)}`);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.join('\r\n') + '\r\n';
}

export { formatTime };
