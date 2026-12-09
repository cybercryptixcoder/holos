// Works out what a dropped file is and parses it. Returns an array of parsed sources.
import { readZip } from './zip.js';
import { looksLikeWhatsApp, parseWhatsApp, parseTelegram, parseKeepNote, parseChatGPT, parseClaude, parseNotes } from './parsers.js';

const monthFirst = () => /^en-(US|PH)|^es-US/.test(navigator.language || '');

function sniffJson(json, name) {
  if (Array.isArray(json) && json.length && json[0] && json[0].mapping) return parseChatGPT(json);
  if (Array.isArray(json) && json.length && json[0] && Array.isArray(json[0].chat_messages)) return parseClaude(json);
  if (json && (Array.isArray(json.messages) || (json.chats && Array.isArray(json.chats.list)))) return parseTelegram(json);
  if (json && ('textContent' in json || 'listContent' in json)) {
    const it = parseKeepNote(json);
    return { kind: 'keep', label: 'Google Keep note', sourceKind: 'Google Keep notes (their own notes)', authors: [], items: it ? [it] : [], media: 0 };
  }
  throw new Error(`${name} isn't a format Cardlet knows. Try a WhatsApp, Telegram, Google Keep, ChatGPT or Claude export, or plain notes.`);
}

async function fromZip(file) {
  const entries = await readZip(file);
  const names = entries.map((e) => e.name);
  const out = [];
  const wa = entries.find((e) => /(^|\/)(_chat\.txt|WhatsApp Chat[^/]*\.txt)$/i.test(e.name));
  if (wa) {
    out.push(parseWhatsApp(await wa.text(), { label: file.name.replace(/\.zip$/i, ''), preferMonthFirst: monthFirst() }));
    return out;
  }
  const keepFiles = entries.filter((e) => /(^|\/)Keep\/[^/]+\.json$/i.test(e.name));
  if (keepFiles.length) {
    const items = [];
    for (const e of keepFiles) {
      try {
        const it = parseKeepNote(JSON.parse(await e.text()));
        if (it) items.push(it);
      } catch {}
    }
    out.push({ kind: 'keep', label: `Google Keep (${items.length} notes)`, sourceKind: 'Google Keep notes (their own notes)', authors: [], items, media: 0 });
    return out;
  }
  const conv = entries.filter((e) => /(^|\/)conversations(-\d+)?\.json$/i.test(e.name));
  if (conv.length) {
    let all = [];
    for (const e of conv) all = all.concat(JSON.parse(await e.text()));
    out.push(sniffJson(all, file.name));
    return out;
  }
  const tg = entries.find((e) => /(^|\/)result\.json$/i.test(e.name));
  if (tg) {
    out.push(parseTelegram(JSON.parse(await tg.text())));
    return out;
  }
  const notes = entries.filter((e) => /\.(md|markdown|txt)$/i.test(e.name) && e.size < 2_000_000);
  if (notes.length) {
    const files = [];
    for (const e of notes) files.push({ name: e.name.split('/').pop(), text: await e.text(), lastModified: null });
    out.push(parseNotes(files));
    return out;
  }
  throw new Error(`Nothing Cardlet can read in ${file.name} (${names.length} files).`);
}

export async function parseFiles(fileList) {
  const files = [...fileList];
  const results = [];
  const notes = [];
  for (const file of files) {
    const name = file.name || 'file';
    if (/\.zip$/i.test(name) || file.type === 'application/zip') {
      results.push(...(await fromZip(file)));
    } else if (/\.json$/i.test(name) || file.type === 'application/json') {
      let json;
      try { json = JSON.parse(await file.text()); } catch { throw new Error(`${name} isn't valid JSON.`); }
      results.push(sniffJson(json, name));
    } else if (/\.(txt|md|markdown)$/i.test(name) || /^text\//.test(file.type)) {
      const text = await file.text();
      if (looksLikeWhatsApp(text)) results.push(parseWhatsApp(text, { label: name.replace(/\.txt$/i, ''), preferMonthFirst: monthFirst() }));
      else notes.push({ name, text, lastModified: file.lastModified });
    } else {
      throw new Error(`${name} isn't a format Cardlet knows.`);
    }
  }
  if (notes.length) results.push(parseNotes(notes));
  return results;
}
