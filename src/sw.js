// Holos service worker: offline app shell, the Android share sheet (Web Share Target),
// and check-in notifications. The API and MCP endpoints are never cached.
import { put, all, getMeta, setMeta } from './app/db.js';
import { checkinsToAdd, checkinText } from '../shared/checkins.js';
import { todayIn } from '../shared/dates.js';

const BUILD = '__BUILD__';
const CACHE = `holos-${BUILD}`;
const SHELL = [
  '/',
  `/app.js?v=${BUILD}`,
  `/styles.css?v=${BUILD}`,
  '/manifest.webmanifest',
  '/assets/favicon.svg',
  '/assets/icon-192.png',
  '/assets/fonts/figtree-latin-wght-normal.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('holos-') && k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function takeShare(request) {
  try {
    const form = await request.formData();
    const files = form.getAll('files').filter((f) => f && typeof f === 'object' && f.size > 0);
    const item = {
      id: `s_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
      at: new Date().toISOString(),
      title: String(form.get('title') || '').slice(0, 500),
      text: String(form.get('text') || '').slice(0, 20000),
      url: String(form.get('url') || '').slice(0, 2000),
      files: files.slice(0, 6).map((f) => ({ name: f.name || 'shared', type: f.type || '', blob: f })),
    };
    await put('shared', item);
    const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    for (const c of clients) c.postMessage({ type: 'shared' });
    return Response.redirect('/#/now', 303);
  } catch {
    return Response.redirect('/#/now?share=retry', 303);
  }
}

async function shell(request) {
  try {
    const res = await fetch(request);
    if (res.ok) {
      const cache = await caches.open(CACHE);
      cache.put('/', res.clone());
    }
    return res;
  } catch {
    const cached = await caches.match('/');
    return cached || new Response('Holos is offline and has not been opened on this device before.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
  }
}

async function asset(request) {
  const cached = await caches.match(request);
  if (cached) return cached;
  const res = await fetch(request);
  if (res.ok && request.method === 'GET') {
    const cache = await caches.open(CACHE);
    cache.put(request, res.clone());
  }
  return res;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (request.method === 'POST' && url.pathname === '/share-target') {
    event.respondWith(takeShare(request));
    return;
  }
  if (request.method !== 'GET') return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/mcp/')) return;
  if (request.mode === 'navigate') {
    event.respondWith(shell(request));
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.searchParams.has('v') || url.pathname === '/manifest.webmanifest') {
    event.respondWith(asset(request));
  }
});

// ---------- check-in notifications ----------

const tz = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
})();
const rid = () => Math.random().toString(36).slice(2, 11);

async function tellClients(msg) {
  const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const w of wins) w.postMessage(msg);
  return wins;
}

// Adds any check-ins that are due (same rules as the app), then announces the new ones.
// `hour` is the person's local hour when the app asks; the periodic check uses the worker's clock.
async function checkIn(hour) {
  const settings = (await getMeta('settings')) || {};
  if (!settings.notifyOn || Notification.permission !== 'granted') return;
  const t = todayIn(tz);
  const entries = (await all('entries')).filter((e) => !e.deleted);
  const cards = await all('cards');
  const add = checkinsToAdd(entries, cards, t, settings);
  for (const a of add) await put('cards', { id: rid(), kind: 'checkin', checkin: a.checkin, entryId: a.entryId, createdAt: new Date().toISOString(), status: 'ready' });
  if (add.some((a) => a.checkin === 'stale')) await setMeta('settings', { ...settings, lastCheckin: t });
  if (add.length) await tellClients({ type: 'cards' });
  await announce(hour);
}

// One notification per new check-in, at most three at a time, never at night.
async function announce(hour = new Date().getHours()) {
  const settings = (await getMeta('settings')) || {};
  if (!settings.notifyOn || Notification.permission !== 'granted') return;
  if (hour < 9 || hour >= 21) return;
  const t = todayIn(tz);
  const done = new Set((await getMeta('announced')) || []);
  const entries = new Map((await all('entries')).filter((e) => !e.deleted).map((e) => [e.id, e]));
  const fresh = (await all('cards')).filter((c) => c.kind === 'checkin' && !done.has(c.id) && entries.has(c.entryId));
  for (const c of fresh.slice(0, 3)) {
    const words = checkinText(c.checkin, entries.get(c.entryId), t);
    await self.registration.showNotification(words.title, {
      body: words.body,
      tag: `checkin-${c.id}`,
      data: { cardId: c.id },
      actions: words.answers.map(([action, title]) => ({ action, title })),
      icon: '/assets/icon-192.png',
      badge: '/assets/badge-96.png',
    });
    done.add(c.id);
  }
  await setMeta('announced', [...done].slice(-300));
}

self.addEventListener('periodicsync', (event) => {
  if (event.tag === 'holos-checkins') event.waitUntil(checkIn());
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'announce') event.waitUntil(checkIn(Number.isInteger(event.data.hour) ? event.data.hour : undefined));
});

// A tap on an answer queues it and opens Holos, which applies it and syncs it to your AIs.
self.addEventListener('notificationclick', (event) => {
  const n = event.notification;
  n.close();
  const cardId = n.data && n.data.cardId;
  event.waitUntil((async () => {
    if (cardId && event.action) {
      const queue = (await getMeta('answers')) || [];
      queue.push({ cardId, answer: event.action, at: Date.now() });
      await setMeta('answers', queue);
    }
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === self.location.origin);
    if (win) {
      await win.focus();
      win.postMessage({ type: 'answers' });
    } else {
      await self.clients.openWindow('/#/now');
    }
  })());
});
