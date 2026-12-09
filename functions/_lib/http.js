export const JSON_HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' };

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), { status, headers: { ...JSON_HEADERS, ...headers } });
}

export function fail(status, code, message, headers = {}) {
  return json({ error: { code, message } }, status, headers);
}

export class HttpError extends Error {
  constructor(status, code, message, headers = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.headers = headers;
  }
}

export async function readJson(request, maxBytes = 1_000_000) {
  const len = Number(request.headers.get('content-length') || 0);
  if (len && len > maxBytes) throw new HttpError(413, 'too_large', `Request is too large (limit ${Math.round(maxBytes / 1000)} kB).`);
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', `Request is too large (limit ${Math.round(maxBytes / 1000)} kB).`);
  try {
    return JSON.parse(text || '{}');
  } catch {
    throw new HttpError(400, 'bad_json', 'Request body is not valid JSON.');
  }
}

export function nowIso() {
  return new Date().toISOString();
}

export function utcDay(d = new Date()) {
  return d.toISOString().slice(0, 10);
}

export function clientIp(request) {
  return request.headers.get('cf-connecting-ip') || request.headers.get('x-real-ip') || '127.0.0.1';
}

export function secondsToUtcMidnight() {
  const now = new Date();
  const next = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(60, Math.ceil((next - now.getTime()) / 1000));
}
