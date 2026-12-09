// Cardlet service worker: offline app shell, and the Android share sheet (Web Share Target).
// The API and MCP endpoints are never cached.
import { put } from './app/db.js';

const BUILD = '__BUILD__';
const CACHE = `cardlet-${BUILD}`;
const SHELL = [
  '/',
  `/app.js?v=${BUILD}`,
  `/styles.css?v=${BUILD}`,
  '/manifest.webmanifest',
  '/assets/favicon.svg',
  '/assets/icon-192.png',
  '/assets/fonts/atkinson-hyperlegible-next-latin-400-normal.woff2',
  '/assets/fonts/atkinson-hyperlegible-next-latin-600-normal.woff2',
  '/assets/fonts/atkinson-hyperlegible-next-latin-700-normal.woff2',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL.map((u) => new Request(u, { cache: 'reload' })))).then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('cardlet-') && k !== CACHE).map((k) => caches.delete(k))))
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
    return cached || new Response('Cardlet is offline and has not been opened on this device before.', { status: 503, headers: { 'content-type': 'text/plain; charset=utf-8' } });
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
