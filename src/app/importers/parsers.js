// Parsers for the places people already keep notes to themselves. Each returns
// { kind, label, sourceKind, authors, items: [{ date, time, author, text }], media }.
// Pure functions over strings/objects so they can be unit-tested in Node.

const pad = (n) => String(n).padStart(2, '0');
const isoFromParts = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

function validDate(y, m, d) {
  if (m < 1 || m > 12 || d < 1 || d > 31 || y < 1990 || y > 2100) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

const MEDIA = /^(<media omitted>|<attached: [^>]+>|(image|video|audio|sticker|gif|document|contact card) omitted|null)$/i;
// [DD/MM/YY, HH:MM:SS] Name: text   |   DD/MM/YYYY, HH:MM - Name: text   (and US / dotted / 12-hour variants)
const WA_LINE = /^[‎‏‪-‮]*\[?(\d{1,4})[/.\-](\d{1,2})[/.\-](\d{2,4}),?\s+(\d{1,2})[:.](\d{2})(?:[:.](\d{2}))?(?:[\s  ]?([AaPp])\.?\s?[Mm]\.?)?\]?\s?(?:[-–]\s)?(.*)$/;

export function looksLikeWhatsApp(text) {
  const lines = String(text).split(/\r?\n/).slice(0, 30);
  return lines.filter((l) => WA_LINE.test(l) && /:\s/.test(l.replace(WA_LINE, '$8'))).length >= 2;
}

export function parseWhatsApp(text, { label = 'WhatsApp chat', preferMonthFirst = false } = {}) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  const raw = [];
  let cur = null;
  for (const line of lines) {
    const m = line.match(WA_LINE);
    if (m) {
      if (cur) raw.push(cur);
      cur = { a: +m[1], b: +m[2], c: m[3], h: +m[4], min: +m[5], ap: m[7], rest: m[8] };
    } else if (cur) {
      cur.rest += '\n' + line;
    }
  }
  if (cur) raw.push(cur);
  // Work out the date order from the whole file.
  let order = 'dmy';
  if (raw.some((r) => String(r.a).length === 4)) order = 'ymd';
  else if (raw.some((r) => r.a > 12)) order = 'dmy';
  else if (raw.some((r) => r.b > 12)) order = 'mdy';
  else if (preferMonthFirst) order = 'mdy';
  const items = [];
  const authors = new Map();
  let media = 0;
  for (const r of raw) {
    const body = r.rest;
    const sep = body.indexOf(': ');
    if (sep <= 0 || sep > 60) continue; // system message ("Messages are end-to-end encrypted…")
    const author = body.slice(0, sep).replace(/^[‎‏~\s]+/, '').trim();
    let msg = body.slice(sep + 2).replace(/[‎‏]/g, '').trim();
    if (!msg) continue;
    if (MEDIA.test(msg) || /^<attached: /i.test(msg)) { media++; continue; }
    msg = msg.replace(/<This message was edited>$/i, '').trim();
    if (/^(this message was deleted|you deleted this message)$/i.test(msg)) continue;
    let y, mo, d;
    const yy = (s) => (s.length <= 2 ? 2000 + +s : +s);
    if (order === 'ymd') { y = r.a; mo = r.b; d = +r.c; }
    else if (order === 'mdy') { mo = r.a; d = r.b; y = yy(r.c); }
    else { d = r.a; mo = r.b; y = yy(r.c); }
    let hh = r.h;
    if (r.ap) {
      const pm = /p/i.test(r.ap);
      if (hh === 12) hh = pm ? 12 : 0;
      else if (pm) hh += 12;
    }
    const date = validDate(y, mo, d) ? isoFromParts(y, mo, d) : null;
    authors.set(author, (authors.get(author) || 0) + 1);
    items.push({ date, time: `${pad(hh)}:${pad(r.min)}`, author, text: msg });
  }
  return { kind: 'whatsapp', label, sourceKind: 'WhatsApp chat (their own notes or messages)', authors: [...authors.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n), items, media };
}

function telegramText(t) {
  if (typeof t === 'string') return t;
  if (Array.isArray(t)) return t.map((x) => (typeof x === 'string' ? x : (x && x.text) || '')).join('');
  return '';
}

export function parseTelegram(json, { label = 'Telegram' } = {}) {
  let chat = json;
  if (json && json.chats && Array.isArray(json.chats.list)) {
    chat = json.chats.list.find((c) => c.type === 'saved_messages') || json.chats.list[0] || { messages: [] };
  }
  const items = [];
  const authors = new Map();
  let media = 0;
  for (const m of (chat && chat.messages) || []) {
    if (m.type !== 'message') continue;
    const text = telegramText(m.text).trim();
    if (!text) { if (m.photo || m.file || m.media_type) media++; continue; }
    const author = m.from || m.saved_from || 'Me';
    const date = typeof m.date === 'string' ? m.date.slice(0, 10) : null;
    const time = typeof m.date === 'string' ? m.date.slice(11, 16) : null;
    authors.set(author, (authors.get(author) || 0) + 1);
    items.push({ date, time, author, text });
  }
  const saved = chat && chat.type === 'saved_messages';
  return { kind: 'telegram', label: saved ? 'Telegram Saved Messages' : `Telegram chat${chat && chat.name ? ' "' + chat.name + '"' : ''}`, sourceKind: saved ? 'Telegram Saved Messages (their own notes)' : 'Telegram chat', authors: saved ? [] : [...authors.keys()], items, media };
}

export function parseKeepNote(note) {
  if (!note || note.isTrashed) return null;
  const parts = [];
  if (note.title) parts.push(note.title);
  if (note.textContent) parts.push(note.textContent);
  if (Array.isArray(note.listContent)) parts.push(note.listContent.map((i) => `${i.isChecked ? '[x]' : '[ ]'} ${i.text}`).join('\n'));
  if (Array.isArray(note.annotations)) for (const a of note.annotations) if (a && a.url) parts.push(a.url);
  if (Array.isArray(note.labels) && note.labels.length) parts.push(note.labels.map((l) => '#' + l.name).join(' '));
  const text = parts.join('\n').trim();
  if (!text) return null;
  const us = note.userEditedTimestampUsec || note.createdTimestampUsec;
  const d = us ? new Date(Math.floor(us / 1000)) : null;
  return { date: d ? d.toISOString().slice(0, 10) : null, time: d ? d.toISOString().slice(11, 16) : null, author: null, text, archived: !!note.isArchived };
}

const SELF = /\b(i am|i'm|im|i was|i've|i have|i had|i'll|i will|i work|i study|i live|i like|i love|i hate|i prefer|i want|i need|i usually|i always|i never|i use|my|mine|i plan|i'm planning|i'm going|we're|our)\b/i;

function selfDisclosure(text) {
  return SELF.test(text);
}

function trimMessage(t) {
  t = String(t).replace(/```[\s\S]*?```/g, ' [code] ').replace(/\s+/g, ' ').trim();
  return t.length > 600 ? t.slice(0, 600) + '…' : t;
}

export function parseChatGPT(conversations) {
  const items = [];
  for (const c of Array.isArray(conversations) ? conversations : []) {
    for (const node of Object.values(c.mapping || {})) {
      const msg = node && node.message;
      if (!msg || !msg.author || msg.author.role !== 'user') continue;
      const parts = (msg.content && msg.content.parts) || [];
      const text = parts.filter((p) => typeof p === 'string').join('\n').trim();
      if (!text || !selfDisclosure(text)) continue;
      const ts = msg.create_time || c.create_time;
      const d = ts ? new Date(ts * 1000) : null;
      items.push({ date: d ? d.toISOString().slice(0, 10) : null, time: d ? d.toISOString().slice(11, 16) : null, author: null, text: trimMessage(text) });
    }
  }
  return finishChats('chatgpt', 'ChatGPT conversations', items);
}

export function parseClaude(conversations) {
  const items = [];
  for (const c of Array.isArray(conversations) ? conversations : []) {
    for (const m of c.chat_messages || []) {
      if (m.sender !== 'human') continue;
      let text = m.text || '';
      if (!text && Array.isArray(m.content)) text = m.content.filter((x) => x && x.type === 'text').map((x) => x.text).join('\n');
      text = String(text).trim();
      if (!text || !selfDisclosure(text)) continue;
      const d = m.created_at ? new Date(m.created_at) : null;
      items.push({ date: d && !isNaN(d) ? d.toISOString().slice(0, 10) : null, time: d && !isNaN(d) ? d.toISOString().slice(11, 16) : null, author: null, text: trimMessage(text) });
    }
  }
  return finishChats('claude', 'Claude conversations', items);
}

function finishChats(kind, label, items) {
  items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
  // Newest first, capped at ~150 kB of text so onboarding stays quick and cheap.
  const kept = [];
  let size = 0;
  for (const it of items) {
    if (size > 150_000) break;
    kept.push(it);
    size += it.text.length;
  }
  kept.reverse();
  return { kind, label, sourceKind: `${label}: the person's own messages, filtered to things they said about themselves`, authors: [], items: kept, media: 0, total: items.length };
}

// AI memory pasted from another assistant: one claim per line, optional "[YYYY-MM-DD] - " prefix.
export function parseMemoryPaste(text, assistant = 'another assistant') {
  const items = [];
  for (let line of String(text).replace(/\r/g, '').split('\n')) {
    line = line.replace(/^```\w*|```$/g, '').trim();
    if (!line) continue;
    line = line.replace(/^[-*•\d.)\s]+/, '').trim();
    let date = null;
    const m = line.match(/^\[?(\d{4}-\d{2}-\d{2})\]?\s*[-–:]?\s*/);
    if (m) { date = m[1]; line = line.slice(m[0].length).trim(); }
    if (line.length < 3) continue;
    items.push({ date, time: null, author: null, text: line.slice(0, 600) });
  }
  return { kind: 'memory', label: `${assistant}'s memory`, sourceKind: `${assistant}'s saved memory about them (pasted; treat each line as a claim to check)`, authors: [], items, media: 0 };
}

// Plain notes (Apple Notes Markdown export, Obsidian, .txt). One item per note, long notes split by paragraph.
export function parseNotes(files) {
  const items = [];
  for (const f of files) {
    const date = f.lastModified ? new Date(f.lastModified).toISOString().slice(0, 10) : null;
    const title = String(f.name || '').replace(/\.(md|markdown|txt)$/i, '');
    const body = String(f.text || '').replace(/\r/g, '').trim();
    if (!body) continue;
    const paras = body.length <= 600 ? [body] : body.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
    let buf = '';
    const flush = () => {
      if (buf.trim()) items.push({ date, time: null, author: null, text: (title && files.length > 1 ? `${title}: ` : '') + buf.trim().slice(0, 600) });
      buf = '';
    };
    for (const p of paras) {
      if ((buf + '\n' + p).length > 600) flush();
      buf += (buf ? '\n' : '') + p;
    }
    flush();
  }
  return { kind: 'notes', label: files.length === 1 ? `Notes in ${files[0].name}` : `${files.length} notes`, sourceKind: 'their own notes', authors: [], items, media: 0 };
}

export function formatItem(it) {
  const when = [it.date, it.time].filter(Boolean).join(' ');
  return (when ? `[${when}] ` : '') + it.text.replace(/\s*\n\s*/g, ' / ');
}
