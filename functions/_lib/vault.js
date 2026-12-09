// End-to-end encrypted sync, live connections and capture links. Only active when SYNC_ENABLED=1.
// The server stores ciphertext. It never holds the vault key; it only ever holds a connection's key
// in memory while answering one request made with that connection's secret.
import { db } from './db.js';
import { HttpError, json, readJson, nowIso, utcDay } from './http.js';
import { minuteLimit, visitorId } from './limits.js';
import { sha256hex, unb64u, b64u, randomId, connectionKey, seal } from '../../shared/crypto.js';
import { clean } from '../../shared/text.js';

export function syncEnabled(env) {
  return env.SYNC_ENABLED === '1' && !!env.DB;
}

function requireSync(env) {
  if (!syncEnabled(env)) throw new HttpError(404, 'sync_off', 'Sync is not turned on for this site.');
}

const ID = /^[A-Za-z0-9_-]{8,64}$/;

async function authVault(request, env) {
  const h = request.headers.get('authorization') || '';
  const m = h.match(/^Bearer\s+([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{20,128})$/);
  if (!m) throw new HttpError(401, 'unauthorized', 'Missing or malformed sync credentials.');
  const d = await db(env);
  const row = await d.prepare(`SELECT id, auth_hash FROM vaults WHERE id = ?1`).bind(m[1]).first();
  if (!row || row.auth_hash !== (await sha256hex(m[2]))) throw new HttpError(401, 'unauthorized', 'This device is no longer paired. Pair it again from your other device.');
  return { d, vaultId: row.id };
}

export async function createVault(request, env) {
  requireSync(env);
  const body = await readJson(request, 10_000);
  if (typeof body.authHash !== 'string' || !/^[0-9a-f]{64}$/.test(body.authHash)) throw new HttpError(400, 'bad_request', 'authHash must be a SHA-256 hex digest.');
  await minuteLimit(env, 'vault:' + (await visitorId(request, env, utcDay())), 5);
  const d = await db(env);
  const id = randomId(12);
  const now = nowIso();
  await d.prepare(`INSERT INTO vaults (id, auth_hash, seq, created_at, last_seen) VALUES (?1, ?2, 0, ?3, ?3)`).bind(id, body.authHash, now).run();
  return json({ vaultId: id });
}

export async function deleteVault(request, env) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  await d.batch([
    d.prepare(`DELETE FROM items WHERE vault_id = ?1`).bind(vaultId),
    d.prepare(`DELETE FROM inbox WHERE vault_id = ?1`).bind(vaultId),
    d.prepare(`DELETE FROM connections WHERE vault_id = ?1`).bind(vaultId),
    d.prepare(`DELETE FROM vaults WHERE id = ?1`).bind(vaultId),
  ]);
  return json({ ok: true });
}

export async function pullItems(request, env, url) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const since = Math.max(0, parseInt(url.searchParams.get('since') || '0', 10) || 0);
  const rows = await d
    .prepare(`SELECT id, seq, blob, deleted FROM items WHERE vault_id = ?1 AND seq > ?2 ORDER BY seq LIMIT 300`)
    .bind(vaultId, since)
    .all();
  const items = rows.results.map((r) => ({ id: r.id, seq: r.seq, blob: r.blob, deleted: !!r.deleted }));
  const seq = items.length ? items[items.length - 1].seq : since;
  return json({ items, seq, more: items.length === 300 });
}

export async function pushItems(request, env) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const body = await readJson(request, 1_900_000);
  const items = (Array.isArray(body.items) ? body.items : []).filter((it) => it && ID.test(it.id) && (it.deleted || (typeof it.blob === 'string' && it.blob.length < 400_000)));
  if (!items.length) return json({ seq: null, accepted: 0 });
  if (items.length > 200) throw new HttpError(413, 'too_large', 'Send at most 200 items at a time.');
  const row = await d.prepare(`UPDATE vaults SET seq = seq + ?1, last_seen = ?2 WHERE id = ?3 RETURNING seq`).bind(items.length, nowIso(), vaultId).first();
  let seq = row.seq - items.length;
  const now = nowIso();
  await d.batch(
    items.map((it) => {
      seq += 1;
      return d
        .prepare(`INSERT INTO items (vault_id, id, seq, blob, deleted, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
                  ON CONFLICT (vault_id, id) DO UPDATE SET seq = excluded.seq, blob = excluded.blob, deleted = excluded.deleted, updated_at = excluded.updated_at`)
        .bind(vaultId, it.id, seq, it.deleted ? null : it.blob, it.deleted ? 1 : 0, now);
    }),
  );
  return json({ seq: row.seq, accepted: items.length });
}

function parsePerms(p) {
  const perms = { read: !!(p && p.read), suggest: !!(p && p.suggest), capture: !!(p && p.capture) };
  if (!perms.read && !perms.capture) perms.read = true;
  return perms;
}

export async function listConnections(request, env) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const rows = await d.prepare(`SELECT id, name, perms, snapshot_at, created_at, last_used_at FROM connections WHERE vault_id = ?1 ORDER BY created_at`).bind(vaultId).all();
  return json({ connections: rows.results.map((r) => ({ ...r, perms: JSON.parse(r.perms) })) });
}

export async function createConnection(request, env) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const body = await readJson(request, 20_000);
  if (!ID.test(body.id || '') || !/^[0-9a-f]{64}$/.test(body.tokenHash || '')) throw new HttpError(400, 'bad_request', 'id and tokenHash are required.');
  const count = await d.prepare(`SELECT COUNT(*) AS n FROM connections WHERE vault_id = ?1`).bind(vaultId).first();
  if (count.n >= 25) throw new HttpError(409, 'too_many', 'You have 25 connections. Remove one before adding another.');
  const perms = parsePerms(body.perms);
  await d
    .prepare(`INSERT INTO connections (id, vault_id, token_hash, name, perms, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)`)
    .bind(body.id, vaultId, body.tokenHash, clean(body.name, 60) || 'Connection', JSON.stringify(perms), nowIso())
    .run();
  return json({ ok: true });
}

export async function putSnapshot(request, env, connId) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const body = await readJson(request, 1_800_000);
  if (typeof body.blob !== 'string' || body.blob.length > 1_700_000) throw new HttpError(413, 'too_large', 'Snapshot too large.');
  const res = await d
    .prepare(`UPDATE connections SET snapshot = ?1, snapshot_at = ?2 WHERE id = ?3 AND vault_id = ?4`)
    .bind(body.blob, nowIso(), connId, vaultId)
    .run();
  if (!res.meta.changes) throw new HttpError(404, 'not_found', 'No such connection.');
  return json({ ok: true });
}

export async function deleteConnection(request, env, connId) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  await d.batch([
    d.prepare(`DELETE FROM connections WHERE id = ?1 AND vault_id = ?2`).bind(connId, vaultId),
    d.prepare(`DELETE FROM inbox WHERE connection_id = ?1 AND vault_id = ?2`).bind(connId, vaultId),
  ]);
  return json({ ok: true });
}

export async function pullInbox(request, env) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const rows = await d.prepare(`SELECT id, connection_id, blob, created_at FROM inbox WHERE vault_id = ?1 ORDER BY created_at LIMIT 50`).bind(vaultId).all();
  return json({ items: rows.results.map((r) => ({ id: r.id, connectionId: r.connection_id, blob: b64u(new Uint8Array(r.blob)), createdAt: r.created_at })) });
}

export async function ackInbox(request, env) {
  requireSync(env);
  const { d, vaultId } = await authVault(request, env);
  const body = await readJson(request, 50_000);
  const ids = (Array.isArray(body.ids) ? body.ids : []).filter((x) => ID.test(x)).slice(0, 100);
  if (ids.length) await d.batch(ids.map((id) => d.prepare(`DELETE FROM inbox WHERE id = ?1 AND vault_id = ?2`).bind(id, vaultId)));
  return json({ ok: true, removed: ids.length });
}

// Resolves a `connId.secret` token. Returns the row plus the derived key, or null.
export async function resolveConnection(env, token) {
  const m = String(token || '').match(/^([A-Za-z0-9_-]{8,64})\.([A-Za-z0-9_-]{20,128})$/);
  if (!m) return null;
  const d = await db(env);
  const row = await d.prepare(`SELECT id, vault_id, token_hash, name, perms, snapshot, snapshot_at, last_used_at FROM connections WHERE id = ?1`).bind(m[1]).first();
  if (!row || row.token_hash !== (await sha256hex(m[2]))) return null;
  const key = await connectionKey(m[2], row.id);
  return { d, row, perms: JSON.parse(row.perms), key };
}

export async function touchConnection(d, row) {
  const last = row.last_used_at ? Date.parse(row.last_used_at) : 0;
  if (Date.now() - last > 10 * 60 * 1000) {
    await d.prepare(`UPDATE connections SET last_used_at = ?1 WHERE id = ?2`).bind(nowIso(), row.id).run().catch(() => {});
  }
}

export async function addToInbox(conn, payload, bytesOverride) {
  const id = randomId(12);
  let bytes = bytesOverride;
  if (!bytes) {
    // Same framing as capture(): 4-byte header length, JSON header, no image bytes.
    const header = new TextEncoder().encode(JSON.stringify(payload));
    bytes = new Uint8Array(4 + header.length);
    new DataView(bytes.buffer).setUint32(0, header.length);
    bytes.set(header, 4);
  }
  const sealed = await seal(conn.key, bytes, `inbox:${conn.row.id}:${id}`);
  await conn.d
    .prepare(`INSERT INTO inbox (id, vault_id, connection_id, blob, created_at) VALUES (?1, ?2, ?3, ?4, ?5)`)
    .bind(id, conn.row.vault_id, conn.row.id, sealed, nowIso())
    .run();
  return id;
}

const MAX_IMAGE = 1_400_000;

// Capture links: what an iOS Shortcut (or anything else) posts to. Accepts form data or JSON.
export async function capture(request, env, token) {
  requireSync(env);
  const conn = await resolveConnection(env, token);
  if (!conn || !conn.perms.capture) throw new HttpError(404, 'not_found', 'This capture link was removed or never existed.');
  await minuteLimit(env, 'cap:' + conn.row.id, 30);
  const len = Number(request.headers.get('content-length') || 0);
  if (len > 2_000_000) throw new HttpError(413, 'too_large', 'That is too large to send. Resize images to about 1600 px first.');
  const type = request.headers.get('content-type') || '';
  let text = '', url = '', note = '', image = null;
  if (type.includes('multipart/form-data') || type.includes('application/x-www-form-urlencoded')) {
    const form = await request.formData();
    const take = (k) => {
      const v = form.get(k);
      return typeof v === 'string' ? v : '';
    };
    text = take('text');
    url = take('url');
    note = take('note');
    for (const k of ['file', 'image', 'photo']) {
      const v = form.get(k);
      if (v && typeof v === 'object' && 'arrayBuffer' in v) {
        if (/^image\//.test(v.type || '') || /\.(jpe?g|png|heic|webp|gif)$/i.test(v.name || '')) {
          if (v.size > MAX_IMAGE) throw new HttpError(413, 'too_large', 'That image is too large. Resize it to about 1600 px first.');
          image = { type: v.type || 'image/jpeg', bytes: new Uint8Array(await v.arrayBuffer()) };
        } else if (v.size < 200_000) {
          text = (text ? text + '\n' : '') + (await v.text());
        }
      } else if (typeof v === 'string' && v) {
        if (/^https?:\/\/\S+$/.test(v.trim()) && !url) url = v.trim();
        else text = (text ? text + '\n' : '') + v;
      }
    }
  } else {
    const body = await readJson(request, 2_000_000);
    text = typeof body.text === 'string' ? body.text : '';
    url = typeof body.url === 'string' ? body.url : '';
    note = typeof body.note === 'string' ? body.note : '';
    if (typeof body.image === 'string' && body.image.startsWith('data:image/')) {
      const m = body.image.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
      if (m) {
        const bytes = Uint8Array.from(atob(m[2]), (c) => c.charCodeAt(0));
        if (bytes.length > MAX_IMAGE) throw new HttpError(413, 'too_large', 'That image is too large. Resize it to about 1600 px first.');
        image = { type: m[1], bytes };
      }
    }
  }
  text = text.slice(0, 20000);
  if (!url && /^https?:\/\/\S+$/.test(text.trim())) { url = text.trim(); text = ''; }
  if (!text && !url && !image) throw new HttpError(400, 'empty', 'Nothing was sent. Share text, a link or an image.');
  // Payload layout: 4-byte JSON length, JSON header, then raw image bytes (if any).
  const header = new TextEncoder().encode(JSON.stringify({ kind: 'capture', text, url: url.slice(0, 2000), note: note.slice(0, 1000), imageType: image ? image.type : null, receivedAt: nowIso(), via: conn.row.name }));
  const total = new Uint8Array(4 + header.length + (image ? image.bytes.length : 0));
  new DataView(total.buffer).setUint32(0, header.length);
  total.set(header, 4);
  if (image) total.set(image.bytes, 4 + header.length);
  await addToInbox(conn, null, total);
  await touchConnection(conn.d, conn.row);
  return json({ ok: true, message: 'Sent to Cardlet. Open it to confirm.' });
}

export { unb64u };
