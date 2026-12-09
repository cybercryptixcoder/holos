// Calls to Cardlet's own server. Returns { ok, data } or { ok: false, status, code, message, retryAfter }.
import { tz, today } from './store.js';

async function call(path, { method = 'GET', body, headers = {}, timeoutMs = 70000 } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(path, {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json', ...headers } : headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
    });
    let data = null;
    try { data = await res.json(); } catch {}
    if (res.ok) return { ok: true, data };
    return {
      ok: false,
      status: res.status,
      code: (data && data.error && data.error.code) || 'http_' + res.status,
      message: (data && data.error && data.error.message) || `The server answered ${res.status}.`,
      retryAfter: Number(res.headers.get('retry-after')) || 0,
    };
  } catch (e) {
    const offline = !navigator.onLine;
    return {
      ok: false,
      status: 0,
      code: offline ? 'offline' : e.name === 'AbortError' ? 'timeout' : 'network',
      message: offline ? "You're offline. It's saved and will be read when you're back online." : e.name === 'AbortError' ? 'That took too long. Try again.' : "Couldn't reach Cardlet's server. Try again.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export const getConfig = () => call('/api/config', { timeoutMs: 8000 });
export const interpret = (item, note, related) => call('/api/ai/interpret', { method: 'POST', body: { item, note, related, today: today(), tz } });
export const extract = (sourceKind, items) => call('/api/ai/extract', { method: 'POST', body: { sourceKind, items, today: today(), tz } });
export const consolidate = (candidates) => call('/api/ai/consolidate', { method: 'POST', body: { candidates, today: today(), tz } });
export const brief = (task, entries) => call('/api/ai/brief', { method: 'POST', body: { task, entries, today: today(), tz } });
export const profile = (entries) => call('/api/ai/profile', { method: 'POST', body: { entries, today: today(), tz } });

export function vaultCall(path, creds, opts = {}) {
  return call('/api/vault' + path, { ...opts, headers: { authorization: `Bearer ${creds.vaultId}.${creds.syncSecret}`, ...(opts.headers || {}) } });
}
export const createVault = (authHash) => call('/api/vault', { method: 'POST', body: { authHash } });
