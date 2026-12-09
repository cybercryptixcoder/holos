import { state, on } from '../store.js';
import * as sync from '../sync.js';
import { h, mount, button, toast, copyText, relTime, icon } from './dom.js';
import { CATEGORIES, CATEGORY_LABELS, PRIVATE_BY_DEFAULT } from '../../../shared/schema.js';

let off = null;
let justCreated = null;
const openIds = new Set(); // connection panels the person has opened, kept open across redraws

const CLIENTS = [
  ['Claude', (u) => [
    'On claude.ai or in the Claude app, go to Customize > Connectors and choose Add custom connector.',
    'Name it Cardlet and paste the address above as the server URL. Leave the OAuth settings empty: Cardlet needs no sign-in. Add it.',
    'In a chat, turn Cardlet on from the + menu. Free plans can add one custom connector; on Team and Enterprise plans an Owner adds it.',
  ]],
  ['ChatGPT', (u) => [
    'On chatgpt.com, go to chatgpt.com/plugins, select the + button, then Add custom MCP server. (If you don\'t see it, turn on Developer mode in Settings first.)',
    'Paste the address above. Set authentication to No authentication and create it.',
    'Pick Cardlet from the tools menu in a chat.',
  ]],
  ['Gemini', (u) => [
    "In the Gemini web app, open Connected apps in settings and add a custom app with the address above (Keep Activity must be on).",
    'After that it also works in the Gemini mobile app.',
  ]],
  ['Cursor', (u) => ['Settings → MCP → Add a server with this URL, or add it to ~/.cursor/mcp.json:', { code: JSON.stringify({ mcpServers: { cardlet: { url: u } } }, null, 2) }]],
  ['Claude Code', (u) => ['Run in a terminal:', { code: `claude mcp add --transport http cardlet ${u}` }]],
  ['Codex', (u) => ['Run in a terminal (also used by the ChatGPT desktop app):', { code: `codex mcp add cardlet --url ${u}` }]],
];

function secretField(value, label) {
  const input = h('input', { type: 'text', readonly: true, value, class: 'mono', 'aria-label': label });
  input.addEventListener('focus', () => input.select());
  return h('div', { class: 'secret' }, input, button('Copy', async () => toast((await copyText(value)) ? 'Copied.' : "Couldn't copy."), { class: 'btn', icon: 'copy' }));
}

function steps(lines) {
  return h('ol', { class: 'steps' }, lines.map((l) => h('li', null, typeof l === 'string' ? l : h('pre', { class: 'code', text: l.code }))));
}

function setupGuide(url) {
  const panes = h('div', { class: 'guide-pane' });
  const tabs = h('div', { class: 'filters', role: 'tablist', 'aria-label': 'Where to connect' });
  const show = (i) => {
    mount(tabs, CLIENTS.map(([name], j) => h('button', { type: 'button', role: 'tab', class: 'filter', 'aria-selected': String(i === j), onclick: () => show(j) }, name)));
    mount(panes, steps(CLIENTS[i][1](url)));
  };
  show(0);
  return h('div', { class: 'guide' }, tabs, panes);
}

function bookmarklet() {
  const code = `javascript:(()=>{const d={url:location.href,title:document.title,text:String(getSelection()||'').slice(0,4000)};window.open('${location.origin}/#add='+encodeURIComponent(JSON.stringify(d)),'_blank')})()`;
  const a = h('a', { href: code, class: 'bookmarklet', onclick: (e) => { e.preventDefault(); toast('Drag this button to your bookmarks bar.'); } }, icon('plus'), 'Send to Cardlet');
  return h('section', { class: 'panel' },
    h('h2', { class: 'section-title', text: 'On a computer' }),
    h('p', { text: 'Drag this button to your bookmarks bar. On any page, click it to send the page (and any text you selected) to Cardlet.' }),
    a);
}

function installPanel() {
  const ua = navigator.userAgent;
  const ios = /iPhone|iPad|iPod/.test(ua);
  const android = /Android/.test(ua);
  const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const kids = [h('h2', { class: 'section-title', text: 'On your phone' })];
  if (android || !ios) {
    kids.push(h('p', { text: 'Android: install Cardlet and it appears in your share sheet. Share a screenshot, link or text to it from any app.' }));
    if (window.__installPrompt && !standalone) kids.push(button('Install Cardlet', async () => { window.__installPrompt.prompt(); window.__installPrompt = null; }, { class: 'btn btn-primary' }));
  }
  if (ios || !android) {
    kids.push(h('p', { text: "iPhone: in Safari, tap Share, then Add to Home Screen. That also keeps your cards safe (Safari clears website data that isn't on the Home Screen after a week without a visit). To share into Cardlet from other apps you need a capture link, which needs sync." }));
  }
  return h('section', { class: 'panel' }, kids);
}

function syncOffSite(container) {
  mount(container,
    h('div', { class: 'page narrow' },
      h('h1', { text: 'Connect' }),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Live connections' }),
        h('p', { text: 'Live connections let Claude, ChatGPT, Gemini and other AIs read your cards directly. They need sync, which is not turned on for this site yet.' }),
        h('p', { text: 'Meanwhile, Brief works with any AI: say what you are doing and paste the brief into the chat.' }),
        h('a', { href: '#/brief', class: 'btn btn-primary' }, 'Brief an AI')),
      installPanel(),
      bookmarklet()));
}

function syncOffDevice(container) {
  const go = button('Turn on sync', async () => {
    go.disabled = true;
    try {
      await sync.turnOn();
      sync.sync.notice = null;
      toast('Sync is on.');
      render(container);
    } catch (e) {
      go.disabled = false;
      toast(e.message || "Couldn't turn on sync.");
    }
  }, { class: 'btn btn-primary' });
  mount(container,
    h('div', { class: 'page narrow' },
      h('h1', { text: 'Connect' }),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Sync and live connections' }),
        h('p', { text: 'Turning on sync keeps an encrypted copy of your cards on Cardlet\'s server so your devices stay in step and the AIs you connect can read them.' }),
        h('ul', { class: 'plain' },
          h('li', { text: 'Your cards are encrypted on this device with a key that never leaves your devices.' }),
          h('li', { text: 'Each AI you connect gets its own link. It can only read the categories you allow, never private cards, and you can remove it at any time.' }),
          h('li', { text: 'An AI can suggest new cards, but they only reach your inbox. Nothing is added until you confirm it.' })),
        sync.sync.notice ? h('p', { class: 'error', text: sync.sync.notice }) : null,
        go,
        h('p', { class: 'muted small', text: 'Already using Cardlet on another device? Open the pairing link from that device here instead.' })),
      installPanel(),
      bookmarklet()));
}

function connectionForm(onDone) {
  const name = h('select', { 'aria-label': 'Which AI' }, ['Claude', 'ChatGPT', 'Gemini', 'Cursor', 'Claude Code', 'Codex', 'Other'].map((n) => h('option', { value: n }, n)));
  const suggest = h('input', { type: 'checkbox', checked: true });
  const priv = h('input', { type: 'checkbox' });
  const cats = CATEGORIES.map((c) => [c, h('input', { type: 'checkbox', checked: !PRIVATE_BY_DEFAULT.has(c), value: c })]);
  const create = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Create connection');
  const form = h('form', { class: 'conn-form' },
    h('div', { class: 'field' }, h('label', { text: 'Which AI?' }), name),
    h('label', { class: 'check' }, suggest, h('span', { text: 'Let it suggest new cards (they go to your inbox)' })),
    h('details', null, h('summary', { text: 'Which cards it can read' }),
      h('div', { class: 'cat-grid' }, cats.map(([c, box]) => h('label', { class: 'check' }, box, h('span', { text: CATEGORY_LABELS[c] })))),
      h('label', { class: 'check' }, priv, h('span', { text: 'Include cards marked private' }))),
    create);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    create.disabled = true;
    try {
      const conn = await sync.createConnection({ name: name.value, suggest: suggest.checked, categories: cats.filter(([, b]) => b.checked).map(([c]) => c), includePrivate: priv.checked });
      justCreated = conn.id;
      onDone();
    } catch (err) {
      toast(err.message || "Couldn't create the connection.");
      create.disabled = false;
    }
  });
  return form;
}

function connectionItem(c, redraw) {
  const url = c.perms.capture && !c.perms.read ? sync.captureUrl(c) : sync.connectionUrl(c);
  const open = justCreated === c.id || openIds.has(c.id);
  if (open) openIds.add(c.id);
  const det = h('details', { class: 'conn', open },
    h('summary', null,
      h('span', { class: 'conn-name', text: c.name }),
      h('span', { class: 'muted small', text: c.missing ? 'removed on the server' : c.lastUsedAt ? `last used ${relTime(c.lastUsedAt)}` : 'not used yet' })),
    h('div', { class: 'conn-body' },
      h('p', { class: 'small muted', text: c.perms.capture ? 'Capture link: anything posted to it lands in your inbox.' : `Reads ${c.categories.length} categor${c.categories.length === 1 ? 'y' : 'ies'}${c.includePrivate ? ', including private cards' : ''}${c.perms.suggest ? ', can suggest cards' : ', read only'}.` }),
      secretField(url, `${c.name} address`),
      h('p', { class: 'small muted', text: 'Treat this address like a password: anyone who has it can read the cards it covers.' }),
      c.perms.capture ? shortcutSteps(url) : setupGuide(url),
      h('div', { class: 'card-actions' }, button('Remove connection', async () => {
        if (!confirm(`Remove ${c.name}? It will stop working immediately.`)) return;
        try { await sync.removeConnection(c.id); toast('Removed.'); redraw(); } catch (e) { toast(e.message); }
      }, { class: 'btn btn-quiet danger', icon: 'trash' }))));
  det.addEventListener('toggle', () => (det.open ? openIds.add(c.id) : openIds.delete(c.id)));
  return det;
}

function shortcutSteps(url) {
  return h('div', { class: 'guide' },
    h('p', { class: 'small', text: 'iPhone shortcut, about two minutes to set up:' }),
    steps([
      'Open Shortcuts, tap +, and name the shortcut "Send to Cardlet".',
      'Open its settings (the i button) and turn on Show in Share Sheet. Let it receive Images, Text and URLs.',
      'Add the action "Get Contents of URL". Set the URL to the address above, Method to POST, and Request Body to Form.',
      'Add a form field named file, type File, and set it to Shortcut Input.',
      'For photos, add "Convert Image" (JPEG) and "Resize Image" (width 1600) before that step, so big photos fit.',
      'Optional: add "Dictate Text" first and a form field named note set to the dictated text, to speak a note like "I\'m going".',
      'Now share anything to Send to Cardlet. Open Cardlet to confirm it.',
    ]),
    button('Send a test', async () => {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Test from the Connect page', note: 'just testing' }) });
      toast(res.ok ? 'Test sent. It will appear on Now in a moment.' : 'The test did not go through.');
      setTimeout(() => sync.syncNow(), 800);
    }, { class: 'btn' }));
}

function syncOn(container) {
  const status = h('p', { class: 'sync-status', 'aria-live': 'polite' });
  const list = h('div', { class: 'conn-list' });
  const captureList = h('div', { class: 'conn-list' });
  const formSlot = h('div');
  const pair = h('div');
  const drawStatus = () => {
    const s = sync.sync;
    mount(status, s.status === 'error' ? h('span', { class: 'error', text: `Sync problem: ${s.error}` }) : s.status === 'syncing' ? 'Syncing…' : s.lastSync ? `Synced ${relTime(s.lastSync)}` : 'Sync is on.');
  };
  let drawnSig = null;
  const draw = () => {
    drawStatus();
    const sig = JSON.stringify(sync.sync.connections.map((c) => [c.id, c.name, c.lastUsedAt, c.missing, c.categories, c.perms]));
    if (sig === drawnSig) return;
    drawnSig = sig;
    const conns = sync.sync.connections.filter((c) => c.perms.read || c.perms.suggest);
    const caps = sync.sync.connections.filter((c) => c.perms.capture && !c.perms.read);
    mount(list, conns.length ? conns.map((c) => connectionItem(c, draw)) : h('p', { class: 'empty', text: 'No AI is connected yet.' }));
    mount(captureList, caps.map((c) => connectionItem(c, draw)));
  };
  const newConn = button('Connect an AI', () => { mount(formSlot, connectionForm(() => { mount(formSlot); newConn.hidden = false; draw(); })); newConn.hidden = true; }, { class: 'btn btn-primary', icon: 'plus' });
  const newCap = button('Make a capture link', async () => {
    try {
      const c = await sync.createConnection({ name: 'iPhone shortcut', read: false, capture: true, categories: [] });
      justCreated = c.id;
      draw();
    } catch (e) { toast(e.message); }
  }, { class: 'btn', icon: 'plus' });
  const showPair = button('Show pairing link', () => {
    const link = sync.pairLink();
    mount(pair,
      h('p', { class: 'small', text: 'Open this link on your other device (send it to yourself). Anyone with it can read and change all your cards, so keep it private.' }),
      secretField(link, 'Pairing link'),
      navigator.share ? button('Share to my other device', () => navigator.share({ url: link }).catch(() => {}), { class: 'btn', icon: 'share' }) : null);
  }, { class: 'btn' });

  mount(container,
    h('div', { class: 'page narrow' },
      h('div', { class: 'page-head' }, h('h1', { text: 'Connect' }), button('Sync now', () => sync.syncNow(), { class: 'btn btn-quiet', icon: 'refresh' })),
      status,
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Live connections' }),
        h('p', { text: 'Each AI gets its own private address. It reads your cards when your chat needs them, and only the categories you allow.' }),
        list, newConn, formSlot),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Share into Cardlet from iPhone' }),
        h('p', { text: 'A capture link lets an iPhone shortcut send screenshots, links and text straight to your inbox.' }),
        captureList, newCap),
      installPanel(),
      bookmarklet(),
      h('section', { class: 'panel' },
        h('h2', { class: 'section-title', text: 'Your devices' }),
        h('p', { text: 'Pair another phone or computer so your cards stay the same everywhere.' }),
        showPair, pair,
        h('div', { class: 'card-actions' },
          button('Turn off sync on this device', async () => {
            if (!confirm('Stop syncing on this device? Your cards stay here, and the synced copy stays on your other devices.')) return;
            await sync.turnOffHere();
            render(container);
          }, { class: 'btn btn-quiet' }),
          button('Delete the synced copy', async () => {
            if (!confirm('Delete the encrypted copy on the server, every connection and every pairing? Cards on this device stay.')) return;
            try { await sync.deleteServerCopy(); toast('Synced copy deleted.'); render(container); } catch (e) { toast(e.message); }
          }, { class: 'btn btn-quiet danger' })))));
  draw();
  off = on((topic) => {
    if (topic !== 'sync') return;
    if (!sync.isOn()) render(container);
    else draw();
  });
}

export function render(container) {
  off && off();
  off = null;
  if (!state.config.sync) return syncOffSite(container);
  if (!sync.isOn()) return syncOffDevice(container);
  syncOn(container);
  sync.syncNow();
}

export function unmount() {
  off && off();
  justCreated = null;
}
