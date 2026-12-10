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

let uid = 0;
function field(label, control, hint) {
  const id = 'f-' + (++uid);
  control.id = id;
  return h('div', { class: 'field' }, h('label', { for: id, text: label }), control, hint ? h('p', { class: 'hint', text: hint }) : null);
}

function select(options, value) {
  return h('select', null, options.map(([v, l]) => h('option', { value: v, selected: v === (value ?? '') }, l)));
}

// A row of radio chips. Returns { el, get value(), onChange(fn) }.
function chipGroup(label, name, options, value, { cats = false, segmented = false } = {}) {
  const inputs = [];
  const group = h('div', { class: segmented ? 'segmented' : 'chips-row', role: 'radiogroup', 'aria-label': label },
    options.map(([v, l]) => {
      const input = h('input', { type: 'radio', name, value: v, checked: v === (value ?? '') });
      inputs.push(input);
      return h('label', { class: segmented ? '' : 'chip-opt', 'data-cat': cats ? v : undefined }, input, cats ? h('span', { class: 'dot', 'aria-hidden': 'true' }) : null, l);
    }));
  const checked = inputs.find((i) => i.checked);
  if (checked && !segmented) queueMicrotask(() => checked.parentElement.scrollIntoView({ block: 'nearest', inline: 'center' }));
  return {
    el: h('div', { class: 'field' }, h('span', { class: 'field-label', text: label }), group),
    get value() { const i = inputs.find((x) => x.checked); return i ? i.value : ''; },
    onChange(fn) { for (const i of inputs) i.addEventListener('change', fn); },
  };
}

// Drag the grabber down to close the sheet.
function dragToClose(d, handle) {
  let y0 = null, dy = 0;
  handle.addEventListener('pointerdown', (e) => { y0 = e.clientY; dy = 0; handle.setPointerCapture(e.pointerId); d.style.transition = 'none'; });
  handle.addEventListener('pointermove', (e) => {
    if (y0 == null) return;
    dy = Math.max(0, e.clientY - y0);
    d.style.transform = `translateY(${dy}px)`;
  });
  const end = () => {
    if (y0 == null) return;
    y0 = null;
    d.style.transition = 'transform 0.25s cubic-bezier(0.2, 0.8, 0.2, 1)';
    if (dy > 110) {
      d.style.transform = 'translateY(100%)';
      setTimeout(() => { d.close(); d.style.transform = ''; d.style.transition = ''; }, 220);
    } else d.style.transform = '';
  };
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

// Opens the editor. `entry` may be a saved card, a proposal (unsaved), or null for a blank card.
// onSave(values) handles proposals; saved cards are updated here.
export function openSheet({ entry = null, title, onSave, saveLabel = 'Save' } = {}) {
  const d = ensureDialog();
  d.style.transform = '';
  const e = entry || { type: 'fact', category: 'about', statement: '', private: false };
  const isSaved = !!(entry && entry.id && state.entries.has(entry.id));

  const statement = h('textarea', { rows: 3, maxlength: 240, required: true, class: 'sheet-statement', placeholder: 'One short line, e.g. "Final exam on Wed, Dec 16 at 8 am"' });
  statement.value = e.statement || '';
  const kind = chipGroup('Kind', 'kind', [['fact', 'Fact'], ['signal', 'Interest or habit'], ['note', 'Saved item']], e.type, { segmented: true });
  const category = chipGroup('Category', 'category', CATEGORIES.map((c) => [c, CATEGORY_LABELS[c]]), e.category, { cats: true });
  const date = h('input', { type: 'date', value: e.date || '' });
  const time = h('input', { type: 'time', value: e.time || '' });
  const repeat = select([['', 'Never'], ...REPEATS.map((r) => [r, r[0].toUpperCase() + r.slice(1)])], e.repeat || '');
  const endDate = h('input', { type: 'date', value: e.endDate || '' });
  const st = chipGroup('State', 'state', [['', 'None'], ...STATES.map((s) => [s, STATE_LABELS[s]])], e.state || '');
  const detail = h('textarea', { rows: 2, maxlength: 600, placeholder: 'Anything else worth knowing' });
  detail.value = e.detail || '';
  const priv = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: e.private != null ? e.private : PRIVATE_BY_DEFAULT.has(e.category) });
  statement.dataset.cat = category.value || 'other';
  category.onChange(() => {
    statement.dataset.cat = category.value || 'other';
    if (!isSaved) priv.checked = PRIVATE_BY_DEFAULT.has(category.value);
  });

  const dateGroup = h('div', { class: 'row-fields' }, field('Date', date), field('Time', time));
  const moreDate = h('div', { class: 'row-fields' }, field('Repeats', repeat), field('Ends', endDate));
  const syncKind = () => {
    const isFact = kind.value === 'fact';
    dateGroup.hidden = !isFact;
    moreDate.hidden = !isFact || !date.value; // repeating and end dates only make sense once there is a date
  };
  kind.onChange(syncKind);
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

  const statementId = 'f-statement';
  statement.id = statementId;
  const grabber = h('div', { class: 'grabber', 'aria-hidden': 'true' });
  const form = h('form', { method: 'dialog', class: 'sheet-form', tabindex: '-1' },
    grabber,
    h('div', { class: 'sheet-head' },
      h('h2', { id: 'sheet-title', text: title || (isSaved ? 'Edit card' : 'New card') }),
      button('Close', () => d.close(), { class: 'icon-btn', icon: 'close', iconOnly: true })),
    h('div', { class: 'sheet-body' },
      h('label', { for: statementId, class: 'visually-hidden', text: 'What should AIs know?' }),
      statement,
      h('div', { class: 'sheet-section' }, category.el),
      dateGroup,
      // The everyday edit is the line, its category and its date; the rest is folded away.
      h('details', { class: 'sheet-more', open: !!(e.detail || e.repeat || e.endDate || (e.type && e.type !== 'fact')) },
        h('summary', { text: 'More' }),
        kind.el,
        moreDate,
        st.el,
        field('Detail', detail)),
      h('div', { class: 'sheet-group' },
        h('label', { class: 'switch-row' },
          h('span', { class: 'switch-text' }, h('strong', { text: 'Private' }), h('span', { text: 'Stays on your devices. Never sent to any AI.' })),
          priv)),
      evidence,
      versions),
    h('div', { class: 'sheet-actions' },
      isSaved ? button('Delete', async () => {
        if (!confirm('Delete this card? This cannot be undone.')) return;
        await deleteEntry(e.id);
        d.close();
        toast('Card deleted.');
      }, { class: 'btn btn-quiet danger', icon: 'trash' }) : null,
      isSaved && isIsoDate(e.date) ? button('Add to calendar', () => download(`${slug(e.statement)}.ics`, ics(e), 'text/calendar'), { class: 'icon-btn', icon: 'calendar', iconOnly: true }) : null,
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
      type: kind.value || 'fact',
      category: category.value || 'other',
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
  dragToClose(d, grabber);
  d.showModal();
  // On a phone, opening a saved card should not pop the keyboard.
  if (!isSaved || !matchMedia('(pointer: coarse)').matches) statement.focus();
  else form.focus({ preventScroll: true });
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
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Holos//EN', 'BEGIN:VEVENT', `UID:${e.id}@holos`, `DTSTAMP:${stamp}`];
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
