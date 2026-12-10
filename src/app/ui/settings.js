import * as db from '../db.js';
import { state, saveSettings, load, emit, entriesList, today, nowIso } from '../store.js';
import { blobToDataUrl, processQueue } from '../capture.js';
import * as sync from '../sync.js';
import { h, mount, toast, download, icon, copyText, relTime, pageHead } from './dom.js';
import { openSheet } from './sheet.js';
import * as notify from '../notify.js';
import { go } from '../nav.js';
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
    icon(ic), h('span', { class: 'list-text' }, title, sub ? h('span', { text: sub }) : null), cls.includes('nav') ? icon('chevron') : null);
}

function switchRow(ic, title, sub, input) {
  return h('label', { class: 'list-row switch-row' }, icon(ic), h('span', { class: 'list-text' }, title, sub), input);
}

function connectionSub() {
  if (!state.config.sync) return 'Not available on this site yet';
  const readers = sync.isOn() ? sync.sync.connections.filter((c) => c.perms && c.perms.read && !c.missing) : [];
  if (!readers.length) return 'Let Claude read your cards in any chat';
  const last = readers.filter((c) => c.lastUsedAt).sort((a, b) => String(b.lastUsedAt).localeCompare(String(a.lastUsedAt)))[0];
  return last ? `Connected. ${last.name} read your cards ${relTime(last.lastUsedAt)}` : `Connected to ${readers.map((c) => c.name).join(', ')}`;
}

function notificationsRow() {
  const sub = h('span', { text: '' });
  const box = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: notify.isOn() });
  const describe = async () => {
    const p = notify.permission();
    if (p === 'unsupported') { sub.textContent = 'This browser can\'t show notifications.'; box.disabled = true; return; }
    if (p === 'denied') { sub.textContent = 'Blocked for this site. Allow notifications in your browser settings first.'; box.disabled = true; box.checked = false; return; }
    if (!notify.isOn()) { sub.textContent = 'Asks before an event if you are still going'; return; }
    const bg = await notify.backgroundState();
    sub.textContent = bg === 'on' ? 'Checks about once a day, between 9 am and 9 pm' : 'Install Holos so it can check while closed';
  };
  box.addEventListener('change', async () => {
    if (box.checked) {
      const p = await notify.turnOn();
      box.checked = p === 'granted';
      toast(p === 'granted' ? 'Notifications are on.' : p === 'denied' ? 'Notifications are blocked for this site.' : 'Notifications stayed off.');
    } else {
      await notify.turnOff();
      toast('Notifications are off.');
    }
    describe();
  });
  describe();
  return switchRow('bell', 'Notifications', sub, box);
}

export function render(container) {
  const ai = h('input', { type: 'checkbox', role: 'switch', class: 'switch', checked: state.settings.aiReading !== false, disabled: !state.config.ai });
  ai.addEventListener('change', async () => {
    await saveSettings({ aiReading: ai.checked });
    if (ai.checked) processQueue();
    toast(ai.checked ? 'AI reading is on.' : 'AI reading is off. You write each card yourself.');
  });
  const storeNote = h('p', { class: 'fine', text: '' });
  const keepRow = h('div');
  storageInfo().then((s) => {
    const kb = s.usage != null ? `${Math.max(1, Math.round(s.usage / 1024))} kB on this device. ` : '';
    storeNote.textContent = kb + (s.persisted ? 'Your browser has promised to keep it.' : 'Your browser may clear it if the phone runs low on space, so keep a backup.');
    if (!s.persisted && navigator.storage && navigator.storage.persist) {
      mount(keepRow, listButton('lock', 'Ask the browser to keep my cards', 'Installing Holos usually does this', async () => {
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
  const installRow = !standalone && window.__installPrompt ? listButton('install', 'Install Holos', 'Puts it in your share sheet', async () => {
    const p = window.__installPrompt;
    window.__installPrompt = null;
    if (p) { p.prompt(); await p.userChoice.catch(() => {}); }
    render(container);
  }) : null;

  mount(container,
    h('div', { class: 'page' },
      pageHead('Settings'),
      h('div', { class: 'list-rows' },
        listButton('connect', 'Connect Claude', connectionSub(), () => go('#/connect'), 'nav'),
        notificationsRow(),
        installRow),
      h('div', { class: 'list-rows' },
        listButton('edit', 'Write a card yourself', null, () => openSheet({})),
        listButton('upload', 'Bring in what another AI knows', null, () => go('#/import'), 'nav'),
        switchRow('ai', 'Read what I add with AI', h('span', { text: state.config.ai ? 'DeepSeek V4.1 Flash via Luminal. Not stored.' : 'Not available on this site right now.' }), ai)),
      h('div', { class: 'list-rows' },
        listButton('copy', 'Copy all my cards', 'To paste into any AI, without private cards', async () => toast((await copyText(renderMarkdown(entriesList(), today()))) ? 'Copied.' : "Couldn't copy.")),
        listButton('install', 'Download a backup', 'Every card and the items they came from', () => exportBackup().catch((e) => toast(e.message))),
        listButton('history', 'Restore from a backup', 'Adds to what is here; newer versions win', () => fileIn.click()),
        keepRow),
      storeNote,
      fileIn,
      h('div', { class: 'list-rows' },
        listButton('trash', 'Delete everything', sync.isOn() ? 'Every card here, the synced copy, and all connections' : 'Every card on this device', async () => {
          if (!confirm('Delete all your cards and items? This cannot be undone.')) return;
          if (sync.isOn()) {
            try { await sync.deleteServerCopy(); } catch (e) { if (!confirm(`The synced copy couldn't be deleted (${e.message}). Delete this device's data anyway?`)) return; }
          }
          await db.wipeAll();
          await load();
          emit('entries');
          emit('cards');
          toast('Everything was deleted.');
          location.hash = '#/now';
        }, 'danger')),
      h('details', { class: 'privacy' },
        h('summary', { text: 'Privacy' }),
        h('div', { class: 'prose selectable' },
          h('p', { text: 'Your cards live in this browser. Holos has no accounts and no tracking beyond anonymous page-view counts (Cloudflare Web Analytics, no cookies).' }),
          h('p', { text: 'When you add something, that one item is sent to the AI model to be read, and the answer comes back to you. Holos does not store it on the server. Health and money cards are private by default, and private cards are never sent to any AI.' }),
          state.config.sync ? h('p', { text: 'If you connect Claude or another AI, an encrypted copy of your cards is kept on the server so your devices and the AIs you connect can read them. The key stays on your devices; a connected AI only unlocks the cards that connection allows, only while answering. If this project ever becomes part of a company, synced data could transfer with it; you can delete it at any time here.' }) : null,
          h('p', { text: 'Holos is a personal project by Shreyas Naik. Questions: hello@apparentlyworks.com' })))));
}

export function unmount() {}
