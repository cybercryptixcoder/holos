// Best-effort link preview: oEmbed for sites that offer it, then page title and Open Graph tags.
// Short timeouts and size caps; a failure just means the model sees the bare link.
import { clean } from '../../shared/text.js';

const OEMBED = [
  [/(^|\.)youtube\.com$|(^|\.)youtu\.be$/, (u) => `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(u)}`],
  [/(^|\.)vimeo\.com$/, (u) => `https://vimeo.com/api/oembed.json?url=${encodeURIComponent(u)}`],
  [/(^|\.)spotify\.com$/, (u) => `https://open.spotify.com/oembed?url=${encodeURIComponent(u)}`],
  [/(^|\.)twitter\.com$|(^|\.)x\.com$/, (u) => `https://publish.twitter.com/oembed?omit_script=1&url=${encodeURIComponent(u)}`],
  [/(^|\.)tiktok\.com$/, (u) => `https://www.tiktok.com/oembed?url=${encodeURIComponent(u)}`],
  [/(^|\.)soundcloud\.com$/, (u) => `https://soundcloud.com/oembed?format=json&url=${encodeURIComponent(u)}`],
];

function safeUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password) return null;
  const h = u.hostname.toLowerCase();
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.localhost')) return null;
  if (/^(\d+\.){3}\d+$/.test(h) || h.includes(':')) return null; // no raw IPs
  if (u.port && u.port !== '80' && u.port !== '443') return null;
  return u;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'" };
function decode(s) {
  return String(s || '').replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (ENTITIES[k]) return ENTITIES[k];
    if (k[0] === '#') {
      const n = k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : '';
    }
    return m;
  });
}

async function fetchWithTimeout(url, ms, accept) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal, redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (compatible; Cardlet/1.0; +https://cardlet.apparentlyworks.com)', accept } });
  } finally {
    clearTimeout(t);
  }
}

async function readCapped(res, max) {
  const reader = res.body.getReader();
  const chunks = [];
  let size = 0;
  while (size < max) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    size += value.length;
  }
  reader.cancel().catch(() => {});
  const all = new Uint8Array(Math.min(size, max));
  let off = 0;
  for (const c of chunks) {
    const take = Math.min(c.length, all.length - off);
    all.set(c.subarray(0, take), off);
    off += take;
    if (off >= all.length) break;
  }
  return new TextDecoder().decode(all);
}

export async function unfurl(raw) {
  const u = safeUrl(raw);
  if (!u) return null;
  const host = u.hostname.toLowerCase();
  try {
    for (const [re, make] of OEMBED) {
      if (!re.test(host)) continue;
      const res = await fetchWithTimeout(make(u.href), 3500, 'application/json');
      if (!res.ok) break;
      const d = await res.json();
      let text = '';
      if (d.html && /twitter|x\.com/.test(host)) {
        const m = String(d.html).match(/<p[^>]*>([\s\S]*?)<\/p>/i);
        if (m) text = decode(m[1].replace(/<[^>]+>/g, ' '));
      }
      const title = clean(decode(d.title || ''), 200);
      if (title || text || d.author_name) {
        return { site: clean(d.provider_name || host, 60), title, author: clean(decode(d.author_name || ''), 80), description: clean(text, 400) };
      }
      break;
    }
    const res = await fetchWithTimeout(u.href, 4000, 'text/html,application/xhtml+xml');
    if (!res.ok || !/html/i.test(res.headers.get('content-type') || '')) return null;
    const html = await readCapped(res, 200_000);
    const meta = (name) => {
      const re1 = new RegExp(`<meta[^>]+(?:property|name)=["']${name}["'][^>]*content=["']([^"']*)["']`, 'i');
      const re2 = new RegExp(`<meta[^>]+content=["']([^"']*)["'][^>]*(?:property|name)=["']${name}["']`, 'i');
      const m = html.match(re1) || html.match(re2);
      return m ? decode(m[1]) : '';
    };
    const t = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = clean(meta('og:title') || (t ? decode(t[1]) : ''), 200);
    const description = clean(meta('og:description') || meta('description') || meta('twitter:description'), 400);
    const site = clean(meta('og:site_name') || host.replace(/^www\./, ''), 60);
    if (!title && !description) return null;
    return { site, title, description, author: '' };
  } catch {
    return null;
  }
}
