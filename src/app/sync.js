// End-to-end encrypted sync between devices, live connections for AIs, and the inbox
// (capture links and agent suggestions). Only used when the server has SYNC_ENABLED.
import * as db from './db.js';
import * as api from './api.js';
import { state, on, emit, putEntry, deleteEntry, tz, nowIso } from './store.js';
import { addCapture, addSuggestion } from './capture.js';
import { randomBytes, b64u, unb64u, aesKey, sealJson, openJson, connectionKey, open, sha256hex, randomId, dec } from '../../shared/crypto.js';
import { PRIVATE_BY_DEFAULT, CATEGORIES } from '../../shared/schema.js';

let creds = null; // { vaultId, syncSecret, key }
let vaultKey = null;
let applying = false;
let pushTimer = null;
let snapTimer = null;
let pulling = false;

export const sync = { enabled: false, status: 'off', lastSync: null, error: null, notice: null, connections: [] };

function httpError(res) {
  const e = new Error(res.message);
  e.status = res.status;
  return e;
}

function setStatus(s, error = null) {
  sync.status = s;
  sync.error = error;
  if (s === 'ok') sync.lastSync = nowIso();
  emit('sync');
}

export function credentials() {
  return creds;
}

export async function init() {
  sync.enabled = !!state.config.sync;
  const saved = await db.getMeta('sync');
  sync.connections = (await db.getMeta('connections', [])) || [];
  if (saved && saved.vaultId) {
    creds = saved;
    vaultKey = await aesKey(unb64u(saved.key));
  }
  on((topic, detail) => {
    if (applying) return;
    if (topic === 'entry-saved') queue('e_' + detail.id);
    if (topic === 'entry-deleted') queue('e_' + detail.id);
    if (topic === 'entry-saved' || topic === 'entry-deleted') scheduleSnapshots();
  });
  if (creds && sync.enabled) {
    setStatus('syncing');
    await syncNow();
    setInterval(() => document.visibilityState === 'visible' && syncNow(), 60000);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && syncNow());
  } else emit('sync');
}

export function isOn() {
  return !!(creds && sync.enabled);
}

// ---------- vault ----------

export async function turnOn() {
  const syncSecret = b64u(randomBytes(32));
  const key = b64u(randomBytes(32));
  const res = await api.createVault(await sha256hex(syncSecret));
  if (!res.ok) throw httpError(res);
  creds = { vaultId: res.data.vaultId, syncSecret, key, seq: 0 };
  vaultKey = await aesKey(unb64u(key));
  await db.setMeta('sync', creds);
  for (const e of state.entries.values()) await queue('e_' + e.id, false);
  for (const c of sync.connections) await queue('c_' + c.id, false);
  await syncNow();
  setInterval(() => document.visibilityState === 'visible' && syncNow(), 60000);
  return creds;
}

export function pairLink() {
  if (!creds) return '';
  const payload = b64u(new TextEncoder().encode(JSON.stringify({ v: creds.vaultId, s: creds.syncSecret, k: creds.key })));
  return `${location.origin}/#pair=${payload}`;
}

export async function pairWith(payload) {
  const obj = JSON.parse(dec.decode(unb64u(payload)));
  if (!obj.v || !obj.s || !obj.k) throw new Error('That pairing link is incomplete.');
  creds = { vaultId: obj.v, syncSecret: obj.s, key: obj.k, seq: 0 };
  vaultKey = await aesKey(unb64u(obj.k));
  const test = await api.vaultCall('/items?since=0', creds);
  if (!test.ok) {
    creds = null;
    vaultKey = null;
    throw new Error(test.status === 401 ? 'That pairing link no longer works. Make a new one on your other device.' : test.message);
  }
  await db.setMeta('sync', creds);
  for (const e of state.entries.values()) await queue('e_' + e.id, false);
  await syncNow();
}

export async function turnOffHere() {
  clearTimeout(pushTimer);
  clearTimeout(snapTimer);
  creds = null;
  vaultKey = null;
  await db.setMeta('sync', null);
  await db.setMeta('syncQueue', []);
  setStatus('off');
}

export async function deleteServerCopy() {
  if (!creds) return;
  const mine = creds;
  // Stop this device's own sync first so nothing races the delete.
  creds = null;
  clearTimeout(pushTimer);
  clearTimeout(snapTimer);
  const res = await api.vaultCall('', mine, { method: 'DELETE' });
  if (!res.ok && res.status !== 401) {
    creds = mine;
    throw httpError(res);
  }
  sync.connections = [];
  await db.setMeta('connections', []);
  await turnOffHere();
}

// ---------- push / pull ----------

async function queue(id, schedule = true) {
  const q = new Set((await db.getMeta('syncQueue', [])) || []);
  q.add(id);
  await db.setMeta('syncQueue', [...q]);
  if (schedule && isOn()) {
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => syncNow(), 1500);
  }
}

async function itemFor(id) {
  if (id.startsWith('e_')) {
    const e = state.entries.get(id.slice(2));
    if (!e) return { id, deleted: true };
    return { id, blob: await sealJson(vaultKey, { kind: 'entry', entry: e }, `${creds.vaultId}:${id}`) };
  }
  if (id.startsWith('c_')) {
    const c = sync.connections.find((x) => x.id === id.slice(2));
    if (!c) return { id, deleted: true };
    return { id, blob: await sealJson(vaultKey, { kind: 'conn', conn: c }, `${creds.vaultId}:${id}`) };
  }
  return null;
}

async function push() {
  const ids = (await db.getMeta('syncQueue', [])) || [];
  if (!ids.length) return;
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const items = (await Promise.all(chunk.map(itemFor))).filter(Boolean);
    const res = await api.vaultCall('/items', creds, { method: 'POST', body: { items } });
    if (!res.ok) throw httpError(res);
    const left = new Set((await db.getMeta('syncQueue', [])) || []);
    chunk.forEach((x) => left.delete(x));
    await db.setMeta('syncQueue', [...left]);
  }
}

async function pull() {
  let more = true;
  let changed = false;
  while (more) {
    const res = await api.vaultCall(`/items?since=${creds.seq || 0}`, creds);
    if (!res.ok) {
      if (res.status === 401) {
        await turnOffHere();
        throw new Error('This device was unpaired because the synced copy was deleted.');
      }
      throw httpError(res);
    }
    const pending = new Set((await db.getMeta('syncQueue', [])) || []);
    applying = true;
    try {
      for (const it of res.data.items) {
        if (pending.has(it.id)) continue; // local change not pushed yet wins
        if (it.id.startsWith('e_')) {
          const id = it.id.slice(2);
          if (it.deleted) {
            if (state.entries.has(id)) { await deleteEntry(id); changed = true; }
            continue;
          }
          const { entry } = await openJson(vaultKey, it.blob, `${creds.vaultId}:${it.id}`);
          const local = state.entries.get(id);
          if (!local || (entry.updatedAt || '') > (local.updatedAt || '')) { await putEntry(entry); changed = true; }
        } else if (it.id.startsWith('c_')) {
          const id = it.id.slice(2);
          if (it.deleted) sync.connections = sync.connections.filter((c) => c.id !== id);
          else {
            const { conn } = await openJson(vaultKey, it.blob, `${creds.vaultId}:${it.id}`);
            sync.connections = [...sync.connections.filter((c) => c.id !== id), conn];
          }
          await db.setMeta('connections', sync.connections);
          changed = true;
        }
      }
    } finally {
      applying = false;
    }
    creds.seq = res.data.seq;
    await db.setMeta('sync', creds);
    more = res.data.more;
  }
  if (changed) emit('entries');
  return changed;
}

async function pullInbox() {
  const res = await api.vaultCall('/inbox', creds);
  if (!res.ok || !res.data.items.length) return 0;
  const done = [];
  for (const it of res.data.items) {
    const conn = sync.connections.find((c) => c.id === it.connectionId);
    if (!conn) continue;
    try {
      const key = await connectionKey(conn.secret, conn.id);
      const bytes = await open(key, unb64u(it.blob), `inbox:${conn.id}:${it.id}`);
      const len = new DataView(bytes.buffer, bytes.byteOffset).getUint32(0);
      const header = JSON.parse(dec.decode(bytes.subarray(4, 4 + len)));
      if (header.kind === 'capture') {
        const imageBytes = bytes.subarray(4 + len);
        const file = imageBytes.length ? new File([imageBytes], 'shared.jpg', { type: header.imageType || 'image/jpeg' }) : null;
        await addCapture({ text: header.text, url: header.url, note: header.note, file, source: 'capture-link', receivedAt: header.receivedAt, via: header.via });
      } else if (header.kind === 'suggestion') {
        await addSuggestion(header);
      }
      done.push(it.id);
    } catch (e) {
      console.warn('inbox item unreadable', e);
      done.push(it.id);
    }
  }
  if (done.length) await api.vaultCall('/inbox/ack', creds, { method: 'POST', body: { ids: done } });
  return done.length;
}

export async function syncNow() {
  if (!isOn() || pulling) return;
  pulling = true;
  setStatus('syncing');
  try {
    await push();
    const changed = await pull();
    await pullInbox();
    await refreshConnections();
    if (changed) scheduleSnapshots(0);
    setStatus('ok');
  } catch (e) {
    if (e.status === 401 && creds) {
      // The vault is gone: deleted from another device. Keep the cards here, stop syncing.
      sync.connections = [];
      await db.setMeta('connections', []);
      await turnOffHere();
      sync.notice = 'The synced copy was deleted from another device, so sync is off here. Your cards are still on this device.';
      emit('sync');
    } else setStatus('error', e.message || String(e));
  } finally {
    pulling = false;
  }
}

// ---------- connections ----------

export function connectionUrl(c) {
  return `${location.origin}/mcp/${c.id}.${c.secret}`;
}

export function captureUrl(c) {
  return `${location.origin}/api/capture/${c.id}.${c.secret}`;
}

export const DEFAULT_CATEGORIES = CATEGORIES.filter((c) => !PRIVATE_BY_DEFAULT.has(c));

export async function createConnection({ name, suggest = false, capture = false, read = true, categories = DEFAULT_CATEGORIES, includePrivate = false }) {
  if (!isOn()) throw new Error('Turn on sync first.');
  const conn = { id: randomId(12), secret: b64u(randomBytes(32)), name: name || 'AI', perms: { read, suggest, capture }, categories, includePrivate, createdAt: nowIso() };
  const res = await api.vaultCall('/connections', creds, { method: 'POST', body: { id: conn.id, tokenHash: await sha256hex(conn.secret), name: conn.name, perms: conn.perms } });
  if (!res.ok) throw httpError(res);
  sync.connections = [...sync.connections, conn];
  await db.setMeta('connections', sync.connections);
  await queue('c_' + conn.id);
  if (read) await uploadSnapshot(conn, true);
  emit('sync');
  return conn;
}

export async function removeConnection(id) {
  const res = await api.vaultCall(`/connections/${id}`, creds, { method: 'DELETE' });
  if (!res.ok && res.status !== 404) throw httpError(res);
  sync.connections = sync.connections.filter((c) => c.id !== id);
  await db.setMeta('connections', sync.connections);
  await queue('c_' + id);
  emit('sync');
}

async function refreshConnections() {
  const res = await api.vaultCall('/connections', creds);
  if (!res.ok) return;
  const server = new Map(res.data.connections.map((c) => [c.id, c]));
  for (const c of sync.connections) {
    const s = server.get(c.id);
    c.lastUsedAt = s ? s.last_used_at : null;
    c.missing = !s;
  }
}

export function snapshotFor(conn) {
  const allowed = new Set(conn.categories || DEFAULT_CATEGORIES);
  const entries = [...state.entries.values()]
    .filter((e) => e.status !== 'archived' && allowed.has(e.category) && (conn.includePrivate || !e.private))
    .map((e) => ({ id: e.id, type: e.type, category: e.category, statement: e.statement, detail: e.detail || '', date: e.date, time: e.time, endDate: e.endDate, repeat: e.repeat, state: e.state, tags: e.tags, status: e.status, count: e.count, lastSeen: e.lastSeen, updatedAt: e.updatedAt }));
  return { v: 1, generatedAt: nowIso(), tz, entries };
}

async function uploadSnapshot(conn, force = false) {
  const snap = snapshotFor(conn);
  const sig = await sha256hex(JSON.stringify(snap.entries));
  const sigs = (await db.getMeta('snapshotSigs', {})) || {};
  if (!force && sigs[conn.id] === sig) return;
  const key = await connectionKey(conn.secret, conn.id);
  const blob = await sealJson(key, snap, `snapshot:${conn.id}`);
  const res = await api.vaultCall(`/connections/${conn.id}/snapshot`, creds, { method: 'PUT', body: { blob } });
  if (!res.ok) throw httpError(res);
  sigs[conn.id] = sig;
  await db.setMeta('snapshotSigs', sigs);
}

export function scheduleSnapshots(ms = 2500) {
  if (!isOn()) return;
  clearTimeout(snapTimer);
  snapTimer = setTimeout(async () => {
    try {
      for (const c of sync.connections) if (c.perms && c.perms.read && !c.missing) await uploadSnapshot(c);
    } catch (e) {
      setStatus('error', e.message);
    }
  }, ms);
}

export async function updateConnection(id, patch) {
  const c = sync.connections.find((x) => x.id === id);
  if (!c) return;
  Object.assign(c, patch);
  await db.setMeta('connections', sync.connections);
  await queue('c_' + id);
  if (c.perms.read) await uploadSnapshot(c, true);
  emit('sync');
}
