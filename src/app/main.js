import * as db from './db.js';
import * as api from './api.js';
import { state, load, on, sweep, emit } from './store.js';
import { addCapture, processQueue, retryQueued } from './capture.js';
import * as syncMod from './sync.js';
import { h, mount, icon, toast } from './ui/dom.js';
import { ring, ringCounts, setRing } from './ui/ring.js';
import { unb64u, dec } from '../../shared/crypto.js';
import * as nowView from './ui/now.js';
import * as cardsView from './ui/cards.js';
import * as briefView from './ui/brief.js';
import * as connectView from './ui/connect.js';
import * as importView from './ui/import.js';
import * as settingsView from './ui/settings.js';

const ROUTES = { now: nowView, cards: cardsView, brief: briefView, connect: connectView, import: importView, settings: settingsView };
const TABS = [
  ['now', 'Now', 'now'],
  ['cards', 'Cards', 'cards'],
  ['brief', 'Brief', 'brief'],
  ['connect', 'Connect', 'connect'],
];

let current = null;
let viewEl;
let tabEls = {};

function parseHash() {
  const raw = location.hash.replace(/^#\/?/, '');
  const [path, qs] = raw.split('?');
  const name = path.split('/')[0] || 'now';
  return { name: ROUTES[name] ? name : 'now', query: new URLSearchParams(qs || '') };
}

function route() {
  const { name, query } = parseHash();
  if (current && current.unmount) current.unmount();
  current = ROUTES[name];
  for (const [k, el] of Object.entries(tabEls)) {
    if (k === name) el.setAttribute('aria-current', 'page');
    else el.removeAttribute('aria-current');
  }
  viewEl.scrollTop = 0;
  window.scrollTo(0, 0);
  viewEl.className = `view view-${name}`;
  current.render(viewEl, query);
  const title = { now: 'Now', cards: 'Cards', brief: 'Brief', connect: 'Connect', import: 'Start with what you have', settings: 'Settings' }[name];
  document.title = name === 'now' ? 'Holos' : `${title} – Holos`;
}

function shell() {
  const app = document.getElementById('app');
  tabEls = {};
  const railRing = ring(ringCounts(state.entries.values()), { size: 26, stroke: 4 });
  const nav = h('nav', { class: 'tabs', 'aria-label': 'Main' },
    h('a', { href: '#/now', class: 'rail-head', 'aria-label': 'Holos' }, railRing, h('span', { text: 'Holos' })),
    TABS.map(([key, label, ic]) => (tabEls[key] = h('a', { href: `#/${key}`, class: 'tab' }, h('span', { class: 'pill' }, icon(ic)), h('span', { text: label })))));
  viewEl = h('main', { id: 'view', class: 'view', tabindex: '-1' });
  mount(app, viewEl, nav);
  on((topic) => {
    if (topic === 'entries') setRing(railRing, ringCounts(state.entries.values()));
    if (topic === 'cards' || topic === 'card-ready') badge();
  });
}

// The installed app's icon shows how many cards wait to be confirmed.
function badge() {
  try {
    const n = state.cards.filter((c) => c.status !== 'reading').length;
    if (n && navigator.setAppBadge) navigator.setAppBadge(n).catch(() => {});
    else if (!n && navigator.clearAppBadge) navigator.clearAppBadge().catch(() => {});
  } catch {}
}

// Things handed to the app in the URL fragment (never sent to the server):
//   #add=<json>   from the bookmarklet     #pair=<payload>   pairing link from another device
async function handleFragment() {
  const hash = location.hash;
  if (hash.startsWith('#add=')) {
    try {
      const data = JSON.parse(decodeURIComponent(hash.slice(5)));
      await addCapture({ text: data.text || '', url: data.url || '', title: data.title || '', source: 'bookmarklet' });
      toast('Added from the page you were on.');
    } catch {
      toast("Couldn't read what the bookmark sent.");
    }
    history.replaceState(null, '', '#/now');
  } else if (hash.startsWith('#pair=')) {
    const payload = hash.slice(6);
    history.replaceState(null, '', '#/connect');
    if (!state.config.sync) {
      toast('Sync is not turned on for this site.');
      return;
    }
    try {
      await syncMod.pairWith(payload);
      toast('This device is now paired. Your cards will sync.');
    } catch (e) {
      toast(e.message || 'Pairing failed.');
    }
  }
}

// Items the service worker stored from the Android share sheet.
async function takeShared() {
  const items = await db.all('shared');
  for (const it of items) {
    try {
      const files = it.files || [];
      if (!files.length) await addCapture({ text: it.text, url: it.url, title: it.title, source: 'shared' });
      for (const f of files) {
        const file = f.blob instanceof File ? f.blob : new File([f.blob], f.name || 'shared', { type: f.type || f.blob.type });
        await addCapture({ text: files.length === 1 ? it.text : '', url: files.length === 1 ? it.url : '', title: it.title, file, source: 'shared' });
      }
    } finally {
      await db.del('shared', it.id);
    }
  }
  if (items.length) toast(items.length === 1 ? 'Shared item added.' : `${items.length} shared items added.`);
}

async function start() {
  shell();
  try {
    await load();
  } catch (e) {
    mount(viewEl, h('div', { class: 'panel' }, h('h1', { text: "Holos can't open its storage" }), h('p', { text: e.message || 'Your browser blocked local storage. Private browsing modes can do this.' })));
    return;
  }
  emit('entries');
  // The site's switches (AI reading, sync). Remembered so the app works the same offline.
  const cfg = await api.getConfig();
  if (cfg.ok) {
    Object.assign(state.config, cfg.data);
    db.setMeta('config', cfg.data).catch(() => {});
  } else {
    const last = await db.getMeta('config').catch(() => null);
    if (last) Object.assign(state.config, last);
  }
  await syncMod.init().catch((e) => console.warn('sync init', e));
  await handleFragment();
  await takeShared();
  await sweep().catch(() => {});
  window.addEventListener('hashchange', async () => {
    if (location.hash.startsWith('#add=') || location.hash.startsWith('#pair=')) await handleFragment();
    route();
  });
  if (!location.hash || location.hash === '#' || location.hash === '#/') {
    history.replaceState(null, '', state.entries.size || state.settings.onboarded ? '#/now' : '#/now?welcome=1');
  }
  route();
  badge();
  retryQueued();
  processQueue();
  setInterval(() => sweep().catch(() => {}), 3600000);
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      await takeShared();
      await sweep().catch(() => {});
    }
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (ev.data && ev.data.type === 'shared') takeShared();
    });
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__installPrompt = e;
  emit('installable');
});

start();
