import * as db from '../db.js';
import { state, saveSettings, load, emit, entriesList, today, nowIso } from '../store.js';
import { blobToDataUrl, processQueue } from '../capture.js';
import * as sync from '../sync.js';
import { h, mount, button, toast, download, icon } from './dom.js';
import { renderMarkdown } from '../../../shared/context-format.js';

// Decodes a data: URL without fetch (the page's CSP only lets fetch reach this site).
function dataUrlToBlob(url) {
  const comma = url.indexOf(',');
  const head = url.slice(0, comma);
  const data = url.slice(comma + 1);
  const type = (head.match(/^data:([^;,]+)/) || [])[1] || 'application/octet-stream';
  const bin = head.includes(';base64') ? atob(data) : decodeURIComponent(data);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], { type });
}

async function exportBackup() {
  const entries = entriesList();
  const captures = [];
  for (const c of await db.all('captures')) {
    captures.push({ ...c, image: c.image ? await blobToDataUrl(c.image) : null });
  }
  const data = { app: 'holos', version: 1, exportedAt: nowIso(), entries, captures };
  download(`holos-backup-${today()}.json`, JSON.stringify(data), 'application/json');
}

async function importBackup(file) {
  const data = JSON.parse(await file.text());
  if (!data || data.app !== 'holos' || !Array.isArray(data.entries)) throw new Error("That isn't a Holos backup.");
  let added = 0;
  for (const e of data.entries) {
    if (!e || !e.id || !e.statement) continue;
    const local = state.entries.get(e.id);
    if (!local || (e.updatedAt || '') > (local.updatedAt || '')) {
      await db.put('entries', e);
      added++;
    }
  }
  for (const c of data.captures || []) {
    if (!c || !c.id) continue;
    let image = null;
    if (typeof c.image === 'string' && c.image.startsWith('data:')) image = dataUrlToBlob(c.image);
    await db.put('captures', { ...c, image });
  }
  await load();
  for (const e of state.entries.values()) emit('entry-saved', e);
  emit('entries');
  return added;
}

async function storageInfo() {
  const out = { persisted: null, usage: null };
  try {
    if (navigator.storage && navigator.storage.persisted) out.persisted = await navigator.storage.persisted();
    if (navigator.storage && navigator.storage.estimate) out.usage = (await navigator.storage.estimate()).usage;
  } catch {}
  return out;
}

function listButton(ic, title, sub, onClick, cls = '') {
  return h('button', { type: 'button', class: `list-row ${cls}`, onclick: onClick },
    icon(ic), h('span', { class: 'list-text' }, title, sub ? h('span', { text: sub }) : null));
}

export function render(container) {
  const ai = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: state.settings.aiReading !== false });
  ai.addEventListener('change', async () => {
    await saveSettings({ aiReading: ai.checked });
    if (ai.checked) processQueue();
    toast(ai.checked ? 'AI reading is on.' : 'AI reading is off. New items wait for you to write the card.');
  });
  const storeNote = h('span', { text: 'Checking…' });
  const keepRow = h('div');
  storageInfo().then((s) => {
    const kb = s.usage != null ? `${Math.max(1, Math.round(s.usage / 1024))} kB on this device. ` : '';
    storeNote.textContent = kb + (s.persisted ? 'Your browser has promised to keep it.' : 'Your browser may clear it if the phone runs low on space.');
    if (!s.persisted && navigator.storage && navigator.storage.persist) {
      mount(keepRow, listButton('lock', 'Ask the browser to keep my cards', 'Installing Holos usually makes this automatic', async () => {
        const ok = await navigator.storage.persist();
        toast(ok ? 'Done. The browser will keep your cards.' : 'The browser said no. Install Holos, and keep a backup.');
        render(container);
      }));
    }
  });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Choose a backup file', hidden: true });
  fileIn.addEventListener('change', async () => {
    const f = fileIn.files[0];
    if (!f) return;
    try {
      const n = await importBackup(f);
      toast(`Restored ${n} card${n === 1 ? '' : 's'}.`);
    } catch (e) {
      toast(e.message || "Couldn't restore that file.");
    }
    fileIn.value = '';
  });
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const installRow = !standalone && window.__installPrompt ? listButton('install', 'Install Holos', 'Opens like an app and shows up in your share sheet', async () => {
    const p = window.__installPrompt;
    window.__installPrompt = null;
    if (p) { p.prompt(); await p.userChoice.catch(() => {}); }
    render(container);
  }) : null;

  mount(container,
    h('div', { class: 'page' },
      h('div', { class: 'page-head' }, h('h1', { text: 'Settings' })),
      installRow ? h('div', { class: 'list-rows' }, installRow) : null,
      h('h2', { class: 'list-head', text: 'Reading' }),
      h('div', { class: 'list-rows' },
        h('label', { class: 'list-row switch-row' },
          h('span', { class: 'switch-text' }, h('strong', { text: 'Read new items with AI' }),
            h('span', { text: state.config.ai ? 'Each item you add goes to DeepSeek V4.1 Flash (run by Luminal) to be understood. Nothing is kept on the server.' : 'AI reading is not available on this site right now.' })),
          ai)),
      h('h2', { class: 'list-head', text: 'Your data' }),
      h('div', { class: 'list-rows' },
        h('div', { class: 'list-row', style: { cursor: 'default' } }, icon('cards'), h('span', { class: 'list-text' }, 'Stored on this device', storeNote)),
        keepRow,
        listButton('install', 'Download a backup', 'Your cards and the items they came from', () => exportBackup().catch((e) => toast(e.message))),
        listButton('upload', 'Restore from a backup', 'Adds to what is here; newer versions win', () => fileIn.click()),
        listButton('copy', 'Export as Markdown', 'Every card, private ones included', () => download('my-cards.md', renderMarkdown(entriesList(), today(), { includePrivate: true }), 'text/markdown'))),
      fileIn,
      h('div', { class: 'list-rows' },
        listButton('trash', 'Delete everything', sync.isOn() ? 'Every card and item here, the synced copy, and all connections' : 'Every card and item on this device', async () => {
          if (!confirm('Delete all your cards and items? This cannot be undone.')) return;
          if (sync.isOn()) {
            try { await sync.deleteServerCopy(); } catch (e) { if (!confirm(`The synced copy couldn't be deleted (${e.message}). Delete this device's data anyway?`)) return; }
          }
          await db.wipeAll();
          await load();
          emit('entries');
          emit('cards');
          toast('Everything was deleted.');
          location.hash = '#/now?welcome=1';
        }, 'danger')),
      h('h2', { class: 'list-head', text: 'Privacy' }),
      h('section', { class: 'panel prose' },
        h('p', { text: 'Your cards live in this browser. Holos has no accounts and no tracking beyond anonymous page-view counts (Cloudflare Web Analytics, no cookies).' }),
        h('p', { text: 'When you add something, that one item is sent to the AI model to be read, and the answer comes back to you. Holos does not store it on the server. Health and money cards are private by default, and private cards are never sent to any AI.' }),
        state.config.sync ? h('p', { text: 'If you turn on sync, an encrypted copy of your cards is kept on the server so your devices and the AIs you connect can read them. The key stays on your devices; a connected AI only unlocks the cards that connection allows, only while answering. If this project ever becomes part of a company, synced data could transfer with it; you can delete it at any time from Connect or here.' }) : null,
        h('p', { text: 'Holos is a personal project by Shreyas Naik. Questions: hello@apparentlyworks.com' }))));
}

export function unmount() {}
