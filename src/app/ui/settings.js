import * as db from '../db.js';
import { state, saveSettings, load, emit, entriesList, today, nowIso } from '../store.js';
import { blobToDataUrl, processQueue } from '../capture.js';
import * as sync from '../sync.js';
import { h, mount, button, toast, download } from './dom.js';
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
  const data = { app: 'cardlet', version: 1, exportedAt: nowIso(), entries, captures };
  download(`cardlet-backup-${today()}.json`, JSON.stringify(data), 'application/json');
}

async function importBackup(file) {
  const data = JSON.parse(await file.text());
  if (!data || data.app !== 'cardlet' || !Array.isArray(data.entries)) throw new Error("That isn't a Cardlet backup.");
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

export function render(container) {
  const ai = h('input', { type: 'checkbox', checked: state.settings.aiReading !== false });
  ai.addEventListener('change', async () => {
    await saveSettings({ aiReading: ai.checked });
    if (ai.checked) processQueue();
    toast(ai.checked ? 'AI reading is on.' : 'AI reading is off. New items wait for you to write the card.');
  });
  const store = h('div');
  storageInfo().then((s) => {
    const kb = s.usage != null ? `${Math.max(1, Math.round(s.usage / 1024))} kB used on this device.` : '';
    mount(store,
      h('p', { text: s.persisted ? `Your browser has promised to keep Cardlet's data. ${kb}` : `Your browser may clear Cardlet's data if the device runs low on space. ${kb}` }),
      !s.persisted && navigator.storage && navigator.storage.persist ? button('Ask the browser to keep my cards', async () => {
        const ok = await navigator.storage.persist();
        toast(ok ? 'Done. The browser will keep your cards.' : 'The browser said no. Installing Cardlet usually fixes this; backups help too.');
        render(container);
      }, { class: 'btn' }) : null);
  });
  const fileIn = h('input', { type: 'file', accept: '.json,application/json', 'aria-label': 'Choose a backup file' });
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

  mount(container,
    h('div', { class: 'page narrow' },
      h('h1', { text: 'Settings' }),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Reading with AI' }),
        h('label', { class: 'check' }, ai, h('span', { text: 'Read new items with AI and suggest cards' })),
        h('p', { class: 'muted small', text: state.config.ai ? 'When this is on, each item you add is sent to an AI model (DeepSeek V4.1 Flash, run by Luminal) to be understood. Cardlet does not keep it on the server.' : 'AI reading is not available on this site right now.' })),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Your data' }),
        store,
        h('div', { class: 'card-actions' },
          button('Download a backup', () => exportBackup().catch((e) => toast(e.message)), { class: 'btn' }),
          button('Export as Markdown', () => download('my-cards.md', renderMarkdown(entriesList(), today(), { includePrivate: true }), 'text/markdown'), { class: 'btn btn-quiet' })),
        h('div', { class: 'field' }, h('label', { text: 'Restore from a backup' }), fileIn),
        h('p', { class: 'muted small', text: 'Backups include your cards and the items they came from. Restoring adds to what is here; newer versions win.' })),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Delete everything' }),
        h('p', { text: sync.isOn() ? 'Removes every card and item from this device, and deletes the synced copy and all connections.' : 'Removes every card and item from this device.' }),
        button('Delete everything', async () => {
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
        }, { class: 'btn danger' })),
      h('section', { class: 'panel prose' },
        h('h2', { class: 'section-title', text: 'Privacy' }),
        h('p', { text: 'Your cards live in this browser. Cardlet has no accounts and no tracking beyond anonymous page-view counts (Cloudflare Web Analytics, no cookies).' }),
        h('p', { text: 'When you add something, that one item is sent to the AI model to be read, and the answer comes back to you. Cardlet does not store it on the server. Health and money cards are private by default, and private cards are never sent to any AI.' }),
        state.config.sync ? h('p', { text: 'If you turn on sync, an encrypted copy of your cards is kept on the server so your devices and the AIs you connect can read them. The key stays on your devices; a connected AI only unlocks the cards that connection allows, only while answering. If this project ever becomes part of a company, synced data could transfer with it; you can delete it at any time from Connect or here.' }) : null,
        h('p', { text: 'Cardlet is a personal project by Shreyas Naik. Questions: hello@apparentlyworks.com' }))));
}

export function unmount() {}
