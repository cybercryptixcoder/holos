// Tiny DOM helpers: h() builds elements, icons are inline SVG built with createElementNS.
import { back as navBack } from '../nav.js';

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
      else if (k === 'dataset') Object.assign(el.dataset, v);
      else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (k === 'value') el.value = v;
      else if (k === 'checked') el.checked = !!v;
      else if (k === 'selected') el.selected = !!v;
      else if (v === true) el.setAttribute(k, '');
      else el.setAttribute(k, String(v));
    }
  }
  append(el, kids);
  return el;
}

function append(el, kids) {
  for (const k of kids) {
    if (k == null || k === false) continue;
    if (Array.isArray(k)) append(el, k);
    else if (k instanceof Node) el.appendChild(k);
    else el.appendChild(document.createTextNode(String(k)));
  }
}

export function clear(el) {
  while (el.firstChild) el.removeChild(el.firstChild);
  return el;
}

export function mount(el, ...kids) {
  clear(el);
  append(el, kids);
  return el;
}

const PATHS = {
  attach: 'M16.5 6.5 8.4 14.6a2.2 2.2 0 0 0 3.1 3.1l8.1-8.1a4.4 4.4 0 0 0-6.2-6.2l-8.4 8.4a6.6 6.6 0 0 0 9.3 9.3l7.2-7.2',
  settings: 'M12 15.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z M19.4 13a7.6 7.6 0 0 0 0-2l2-1.6-2-3.4-2.4 1a7.4 7.4 0 0 0-1.7-1L15 3.5h-4l-.4 2.5a7.4 7.4 0 0 0-1.7 1l-2.4-1-2 3.4 2 1.6a7.6 7.6 0 0 0 0 2l-2 1.6 2 3.4 2.4-1a7.4 7.4 0 0 0 1.7 1l.4 2.5h4l.4-2.5a7.4 7.4 0 0 0 1.7-1l2.4 1 2-3.4Z',
  now: 'M4 6h16M4 12h10M4 18h7',
  cards: 'M4 5h12v14H4z M8 3h12v14',
  brief: 'M5 4h14v16H5z M8 8h8 M8 12h8 M8 16h5',
  connect: 'M9 15 15 9 M10.5 6.5 12.6 4.4a4 4 0 0 1 5.7 5.7l-2.1 2.1 M13.5 17.5l-2.1 2.1a4 4 0 0 1-5.7-5.7l2.1-2.1',
  close: 'M6 6l12 12M18 6 6 18',
  back: 'M15 5 8 12l7 7',
  check: 'M5 12.5 10 17 19 7',
  edit: 'M4 20h4L19 9l-4-4L4 16v4Z M13.5 6.5l4 4',
  trash: 'M5 7h14 M10 7V4h4v3 M7 7l1 13h8l1-13',
  copy: 'M8 8h11v12H8z M5 16V4h11',
  share: 'M12 3v12 M7 8l5-5 5 5 M5 13v7h14v-7',
  search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z M15.5 15.5 20 20',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  lock: 'M6 11h12v9H6z M8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  plus: 'M12 5v14M5 12h14',
  upload: 'M12 16V4 M7 9l5-5 5 5 M4 16v4h16v-4',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7 M20 4v7h-7',
  history: 'M4 12a8 8 0 1 0 2.3-5.7 M4 4v5h5 M12 8v4l3 2',
  camera: 'M4 8.5A1.5 1.5 0 0 1 5.5 7h2.2l1.5-2h5.6l1.5 2h2.2A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5Z M12 16a3 3 0 1 0 0-6 3 3 0 0 0 0 6Z',
  image: 'M4 5h16v14H4z M4 16l4.5-4.5 4 4L15 13l5 5 M15.5 9.5a1.5 1.5 0 1 0 0-.01',
  send: 'M12 19V5 M6 11l6-6 6 6',
  chevron: 'M9 5l7 7-7 7',
  menu: 'M4 8h16 M4 16h16',
  bell: 'M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15Z M10 20.5a2.2 2.2 0 0 0 4 0',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  devices: 'M7 4h10v16H7z M11 17h2',
  sparkle: 'M12 4v4 M12 16v4 M4 12h4 M16 12h4',
  install: 'M12 4v11 M7 10l5 5 5-5 M5 20h14',
  clock: 'M12 20a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z M12 8v4.5l3 1.5',
  ai: 'M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9Z M18.5 15.5l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8Z',
};

export function icon(name, label) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'icon');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.75');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  if (label) {
    svg.setAttribute('role', 'img');
    svg.setAttribute('aria-label', label);
  } else svg.setAttribute('aria-hidden', 'true');
  for (const d of (PATHS[name] || '').split(' M').map((p, i) => (i ? 'M' + p : p))) {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }
  return svg;
}

export function button(label, onClick, opts = {}) {
  const b = h('button', { type: 'button', class: opts.class || 'btn', onclick: onClick, 'aria-label': opts.aria, title: opts.title, disabled: opts.disabled }, opts.icon ? icon(opts.icon) : null, opts.iconOnly ? null : label);
  if (opts.iconOnly && !opts.aria) b.setAttribute('aria-label', label);
  return b;
}

let liveRegion = null;
export function toast(message, { action, onAction, ms = 4200 } = {}) {
  if (!liveRegion) {
    liveRegion = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(liveRegion);
  }
  const t = h('div', { class: 'toast' }, h('span', { text: message }));
  if (action) t.appendChild(button(action, () => { onAction && onAction(); t.remove(); }, { class: 'btn btn-link' }));
  liveRegion.appendChild(t);
  while (liveRegion.children.length > 2) liveRegion.firstChild.remove();
  setTimeout(() => t.remove(), ms);
}

// Three dots that pulse while something is being read.
export function dots() {
  return h('span', { class: 'dots', 'aria-hidden': 'true' }, h('i'), h('i'), h('i'));
}

// A light tap of the phone's vibration motor, where there is one.
export function tap(ms = 8) {
  try { if (navigator.vibrate) navigator.vibrate(ms); } catch {}
}

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch {}
    ta.remove();
    return ok;
  }
}

export function download(filename, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: filename });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export function relTime(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  const m = Math.round(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs} h ago`;
  const d = Math.round(hrs / 24);
  if (d < 30) return `${d} day${d === 1 ? '' : 's'} ago`;
  return new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

// The header of a page behind the menu: Back, a title, and any actions.
export function pageHead(title, ...actions) {
  return h('div', { class: 'page-head' },
    h('button', { type: 'button', class: 'icon-btn round back-btn', 'aria-label': 'Back', onclick: () => navBack() }, icon('back')),
    title ? h('h1', { text: title }) : h('span', { class: 'spacer' }),
    ...actions);
}
