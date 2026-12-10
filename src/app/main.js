import * as db from './db.js';
import * as api from './api.js';
import { state, load, on, sweep, emit, reloadCards } from './store.js';
import { addCapture, processQueue, retryQueued } from './capture.js';
import * as syncMod from './sync.js';
import * as notify from './notify.js';
import { visited } from './nav.js';
import { h, mount, toast } from './ui/dom.js';
import * as homeView from './ui/now.js';
import * as connectView from './ui/connect.js';
import * as importView from './ui/import.js';
import * as settingsView from './ui/settings.js';

// One home screen, and a few pages behind its menu. Old links (#/cards, #/brief) land on home.
const ROUTES = { now: homeView, connect: connectView, import: importView, settings: settingsView };
const TITLES = { connect: 'Connect Claude', import: 'Bring in what you have', settings: 'Settings' };

let current = null;
let viewEl;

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
  visited(name);
  window.scrollTo(0, 0);
  viewEl.className = `view view-${name}`;
  current.render(viewEl, query);
  document.title = name === 'now' ? 'Holos' : `${TITLES[name]} – Holos`;
}

// Focus rings only for people moving around with a keyboard, never on a tap.
function inputModality() {
  const root = document.documentElement;
  window.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key.startsWith('Arrow')) root.classList.add('kb'); }, true);
  window.addEventListener('pointerdown', () => root.classList.remove('kb'), true);
  // A long press on the app's own controls shouldn't open the browser's link or image menu.
  document.addEventListener('contextmenu', (e) => {
    const t = e.target;
    if (t.closest('input, textarea, .selectable, a[target="_blank"]')) return;
    if (t.closest('button, a, img, .row, .deck-card, .topbar')) e.preventDefault();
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
  if (items.length) toast(items.length === 1 ? 'Got it. Reading it now.' : `Got ${items.length} things. Reading them now.`);
}

async function start() {
  inputModality();
  viewEl = h('main', { id: 'view', class: 'view', tabindex: '-1' });
  mount(document.getElementById('app'), viewEl);
  try {
    await load();
  } catch (e) {
    mount(viewEl, h('div', { class: 'panel' }, h('h1', { text: "Holos can't open its storage" }), h('p', { text: e.message || 'Your browser blocked local storage. Private browsing modes can do this.' })));
    return;
  }
  on((topic) => { if (topic === 'cards' || topic === 'card-ready') badge(); });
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
  await notify.takeAnswers().catch((e) => console.warn('answers', e));
  window.addEventListener('hashchange', async () => {
    if (location.hash.startsWith('#add=') || location.hash.startsWith('#pair=')) await handleFragment();
    route();
  });
  if (!location.hash || location.hash === '#' || location.hash === '#/') history.replaceState(null, '', '#/now');
  route();
  badge();
  retryQueued();
  processQueue();
  setInterval(() => sweep().then(() => notify.announce()).catch(() => {}), 3600000);
  document.addEventListener('visibilitychange', async () => {
    if (document.visibilityState === 'visible') {
      await reloadCards().catch(() => {});
      await takeShared();
      await sweep().catch(() => {});
      await notify.takeAnswers().catch(() => {});
    }
  });
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').then(() => notify.init()).catch(() => {});
    navigator.serviceWorker.addEventListener('message', (ev) => {
      if (!ev.data) return;
      if (ev.data.type === 'shared') takeShared();
      if (ev.data.type === 'answers') notify.takeAnswers();
      if (ev.data.type === 'cards') reloadCards();
    });
  }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window.__installPrompt = e;
  emit('installable');
});

start();
