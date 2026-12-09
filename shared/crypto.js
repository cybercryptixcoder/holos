// WebCrypto helpers shared by the browser app and the Cloudflare Functions.
// Everything here uses only standard WebCrypto, available in both places.

export const enc = new TextEncoder();
export const dec = new TextDecoder();

export function randomBytes(n) {
  const out = new Uint8Array(n);
  crypto.getRandomValues(out);
  return out;
}

export function b64u(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function unb64u(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function randomId(bytes = 12) {
  return b64u(randomBytes(bytes));
}

export async function sha256(data) {
  const bytes = typeof data === 'string' ? enc.encode(data) : data;
  return new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
}

export async function sha256hex(data) {
  return Array.from(await sha256(data), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function aesKey(raw) {
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

// Derives the AES key a connection's secret unlocks. Both the devices and the server compute it;
// the server only ever holds it in memory while answering a request.
export async function connectionKey(secretB64u, connId) {
  const ikm = await crypto.subtle.importKey('raw', unb64u(secretB64u), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: enc.encode(connId), info: enc.encode('cardlet-conn-v1') },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

// iv (12 bytes) followed by ciphertext.
export async function seal(key, plain, aad) {
  const iv = randomBytes(12);
  const data = typeof plain === 'string' ? enc.encode(plain) : plain;
  const params = { name: 'AES-GCM', iv };
  if (aad) params.additionalData = enc.encode(aad);
  const ct = new Uint8Array(await crypto.subtle.encrypt(params, key, data));
  const out = new Uint8Array(12 + ct.length);
  out.set(iv, 0);
  out.set(ct, 12);
  return out;
}

export async function open(key, sealed, aad) {
  const bytes = sealed instanceof Uint8Array ? sealed : new Uint8Array(sealed);
  const params = { name: 'AES-GCM', iv: bytes.subarray(0, 12) };
  if (aad) params.additionalData = enc.encode(aad);
  return new Uint8Array(await crypto.subtle.decrypt(params, key, bytes.subarray(12)));
}

export async function sealJson(key, value, aad) {
  return b64u(await seal(key, JSON.stringify(value), aad));
}

export async function openJson(key, blobB64u, aad) {
  return JSON.parse(dec.decode(await open(key, unb64u(blobB64u), aad)));
}
