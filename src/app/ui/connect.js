// Connect Claude (and any other AI) so it can read your cards on its own.
// One tap turns on encrypted sync and makes Claude its own address; everything else is folded away.
import { state, on } from '../store.js';
import * as sync from '../sync.js';
import { h, mount, button, toast, copyText, relTime, icon, pageHead } from './dom.js';
import { CATEGORIES, CATEGORY_LABELS, PRIVATE_BY_DEFAULT } from '../../../shared/schema.js';

let off = null;
const openIds = new Set(); // connection panels the person has opened, kept open across redraws

// A line for Claude's instructions, so it looks things up in Holos without being asked.
const INSTRUCTION = 'I keep my plans, people, projects, preferences and the things I share in Holos. When something about me would change your answer, check Holos first and use it the way you would use memory, without announcing it.';

const CLAUDE_STEPS = [
  'On claude.ai, go to Customize, then Connectors. Choose + Add, then Add custom connector.',
  'Paste the address above and choose Continue. Keep the name Holos, set the sign-in method to No sign-in, and choose Add.',
  'In a chat, choose + then Connectors, and turn Holos on. Free plans can add one custom connector; on Team and Enterprise plans an Owner adds it for you.',
];

const OTHER_CLIENTS = [
  ['ChatGPT', () => [
    'On chatgpt.com, go to chatgpt.com/plugins, select the + button, then Add custom MCP server. (If you don\'t see it, turn on Developer mode in Settings first.)',
    'Paste the address above. Set authentication to No authentication and create it.',
    'Pick Holos from the tools menu in a chat.',
  ]],
  ['Gemini', () => [
    'In the Gemini web app, open Connected apps in settings and add a custom app with the address above (Keep Activity must be on).',
    'After that it also works in the Gemini mobile app.',
  ]],
  ['Cursor', (u) => ['Settings, then MCP, then add a server with this address, or add it to ~/.cursor/mcp.json:', { code: JSON.stringify({ mcpServers: { holos: { url: u } } }, null, 2) }]],
  ['Claude Code', (u) => ['Run in a terminal:', { code: `claude mcp add --transport http holos ${u}` }]],
  ['Codex', (u) => ['Run in a terminal (also used by the ChatGPT desktop app):', { code: `codex mcp add holos --url ${u}` }]],
];

function secretField(value, label) {
  const input = h('input', { type: 'text', readonly: true, value, class: 'mono', 'aria-label': label });
  input.addEventListener('focus', () => input.select());
  return h('div', { class: 'secret' }, input, button('Copy', async () => toast((await copyText(value)) ? 'Copied.' : "Couldn't copy."), { class: 'btn', icon: 'copy' }));
}

function steps(lines) {
  return h('ol', { class: 'steps' }, lines.map((l) => h('li', null, typeof l === 'string' ? l : h('pre', { class: 'code', text: l.code }))));
}

function lastRead(c) {
  if (c.missing) return 'Removed on the server';
  return c.lastUsedAt ? `Read your cards ${relTime(c.lastUsedAt)}` : 'Not used yet';
}

function scopeLine(c) {
  if (c.perms.capture && !c.perms.read) return 'Capture link: anything sent to it waits on your home screen for a yes.';
  const n = c.categories.length;
  return `Reads ${n === CATEGORIES.length ? 'every category' : `${n} categor${n === 1 ? 'y' : 'ies'}`}${c.includePrivate ? ', private cards too' : ', never private cards'}${c.perms.suggest ? '. Can suggest cards for you to confirm.' : '. Read only.'}`;
}

function removeButton(c, redraw) {
  return button('Remove', async () => {
    if (!confirm(`Remove ${c.name}? Its address stops working immediately.`)) return;
    try { await sync.removeConnection(c.id); openIds.delete(c.id); toast('Removed.'); redraw(); } catch (e) { toast(e.message); }
  }, { class: 'btn btn-quiet danger', icon: 'trash' });
}

// The Claude connection, set out as the main thing on the page.
function claudeCard(c, redraw) {
  const url = sync.connectionUrl(c);
  return h('section', { class: 'panel claude-card' },
    h('div', { class: 'claude-head' },
      h('h2', { text: c.name }),
      h('span', { class: `pill-status${c.lastUsedAt ? ' live' : ''}`, text: lastRead(c) })),
    h('p', { class: 'small muted', text: scopeLine(c) }),
    secretField(url, `${c.name} address`),
    h('p', { class: 'small muted', text: 'Treat this address like a password: anyone with it can read the cards it covers.' }),
    steps(CLAUDE_STEPS),
    h('div', { class: 'callout' },
      h('h3', { text: 'Let Claude use it like memory' }),
      h('p', { text: 'Claude checks connectors when it thinks they will help. To make it look in Holos on its own, open Settings in Claude and add this to your instructions for Claude:' }),
      h('p', { class: 'quote selectable', text: INSTRUCTION }),
      button('Copy this line', async () => toast((await copyText(INSTRUCTION)) ? 'Copied. Paste it into your instructions for Claude.' : "Couldn't copy."), { class: 'btn', icon: 'copy' })),
    h('div', { class: 'card-actions' }, removeButton(c, redraw)));
}

function otherItem(c, redraw) {
  const url = c.perms.capture && !c.perms.read ? sync.captureUrl(c) : sync.connectionUrl(c);
  const guide = OTHER_CLIENTS.find(([n]) => n === c.name);
  const det = h('details', { class: 'conn', open: openIds.has(c.id) },
    h('summary', null, h('span', { class: 'conn-name', text: c.name }), h('span', { class: 'muted small', text: lastRead(c) })),
    h('div', { class: 'conn-body' },
      h('p', { class: 'small muted', text: scopeLine(c) }),
      secretField(url, `${c.name} address`),
      c.perms.capture && !c.perms.read ? shortcutSteps(url) : guide ? steps(guide[1](url)) : h('p', { class: 'small', text: 'Add this address to your AI as a remote MCP server with no sign-in.' }),
      h('div', { class: 'card-actions' }, removeButton(c, redraw))));
  det.addEventListener('toggle', () => (det.open ? openIds.add(c.id) : openIds.delete(c.id)));
  return det;
}

function connectionForm(onDone) {
  const name = h('select', { 'aria-label': 'Which AI' }, ['ChatGPT', 'Gemini', 'Cursor', 'Claude Code', 'Codex', 'Claude', 'Other'].map((n) => h('option', { value: n }, n)));
  const suggest = h('input', { type: 'checkbox', checked: true });
  const priv = h('input', { type: 'checkbox' });
  const cats = CATEGORIES.map((c) => [c, h('input', { type: 'checkbox', checked: !PRIVATE_BY_DEFAULT.has(c), value: c })]);
  const create = h('button', { type: 'submit', class: 'btn btn-primary' }, 'Make its address');
  const form = h('form', { class: 'conn-form' },
    h('div', { class: 'field' }, h('label', { text: 'Which AI?' }), name),
    h('label', { class: 'check' }, suggest, h('span', { text: 'Let it suggest cards for me to confirm' })),
    h('details', null, h('summary', { text: 'Which cards it can read' }),
      h('div', { class: 'cat-grid' }, cats.map(([c, box]) => h('label', { class: 'check' }, box, h('span', { text: CATEGORY_LABELS[c] })))),
      h('label', { class: 'check' }, priv, h('span', { text: 'Include cards marked private' }))),
    create);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    create.disabled = true;
    try {
      const conn = await sync.createConnection({ name: name.value, suggest: suggest.checked, categories: cats.filter(([, b]) => b.checked).map(([c]) => c), includePrivate: priv.checked });
      openIds.add(conn.id);
      onDone();
    } catch (err) {
      toast(err.message || "Couldn't make the connection.");
      create.disabled = false;
    }
  });
  return form;
}

function bookmarklet() {
  if (matchMedia('(pointer: coarse)').matches) return null; // a bookmarks bar is a computer thing
  const code = `javascript:(()=>{const d={url:location.href,title:document.title,text:String(getSelection()||'').slice(0,4000)};window.open('${location.origin}/#add='+encodeURIComponent(JSON.stringify(d)),'_blank')})()`;
  const a = h('a', { href: code, class: 'bookmarklet', onclick: (e) => { e.preventDefault(); toast('Drag this button to your bookmarks bar.'); } }, icon('plus'), 'Send to Holos');
  return h('div', null,
    h('p', { class: 'small', text: 'Drag this button to your bookmarks bar. On any page, click it to send the page (and any text you selected) to Holos.' }),
    a);
}

function shortcutSteps(url) {
  return h('div', { class: 'guide' },
    h('p', { class: 'small', text: 'iPhone shortcut, about two minutes to set up:' }),
    steps([
      'Open Shortcuts, tap +, and name the shortcut "Send to Holos".',
      'Open its settings (the i button) and turn on Show in Share Sheet. Let it receive Images, Text and URLs.',
      'Add the action "Get Contents of URL". Set the URL to the address above, Method to POST, and Request Body to Form.',
      'Add a form field named file, type File, and set it to Shortcut Input.',
      'For photos, add "Convert Image" (JPEG) and "Resize Image" (width 1600) before that step, so big photos fit.',
      'Optional: add "Dictate Text" first and a form field named note set to the dictated text, to speak a note like "I\'m going".',
      'Now share anything to Send to Holos. Open Holos to confirm it.',
    ]),
    button('Send a test', async () => {
      const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Test from the Connect page', note: 'just testing' }) });
      toast(res.ok ? 'Test sent. It will show up on your home screen in a moment.' : 'The test did not go through.');
      setTimeout(() => sync.syncNow(), 800);
    }, { class: 'btn' }));
}

function siteOff(container) {
  mount(container,
    h('div', { class: 'page' },
      pageHead('Connect Claude'),
      h('section', { class: 'panel' },
        h('p', { text: 'Live connections to Claude and other AIs are not switched on for this site yet.' }),
        h('p', { text: 'Until then, Copy all my cards in the menu gives you everything as text to paste into a chat.' }))));
}

// Turns on sync if needed and makes a Claude connection, in one go.
async function connectClaude() {
  if (!sync.isOn()) await sync.turnOn();
  const existing = sync.sync.connections.find((c) => c.name === 'Claude' && c.perms.read);
  if (existing) return existing;
  return sync.createConnection({ name: 'Claude', suggest: true });
}

function notConnected(container) {
  const go = button('Connect Claude', async () => {
    go.disabled = true;
    try {
      await connectClaude();
      sync.sync.notice = null;
      render(container);
    } catch (e) {
      go.disabled = false;
      toast(e.message || "Couldn't connect.");
    }
  }, { class: 'btn btn-primary btn-big' });
  mount(container,
    h('div', { class: 'page' },
      pageHead('Connect Claude'),
      h('section', { class: 'panel hero' },
        h('h2', { text: 'Let Claude read your cards' }),
        h('ul', { class: 'plain' },
          h('li', { text: 'Claude gets its own private address and reads your cards when a chat needs them.' }),
          h('li', { text: 'Encrypted on this phone. The key never leaves your devices.' }),
          h('li', { text: 'Never private cards. Anything Claude suggests waits for your yes.' })),
        sync.sync.notice ? h('p', { class: 'error', text: sync.sync.notice }) : null,
        h('div', { class: 'card-actions' }, go)),
      h('p', { class: 'fine', text: 'Using Holos on another device already? Open the pairing link from that device here instead.' })));
}

function connected(container) {
  const status = h('p', { class: 'fine sync-status', 'aria-live': 'polite' });
  const main = h('div');
  const others = h('div', { class: 'conn-list' });
  const captures = h('div', { class: 'conn-list' });
  const formSlot = h('div');
  const pair = h('div');
  let drawnSig = null;
  const drawStatus = () => {
    const s = sync.sync;
    mount(status, s.status === 'error' ? h('span', { class: 'error', text: `Sync problem: ${s.error}` }) : s.status === 'syncing' ? 'Syncing…' : s.lastSync ? `Synced ${relTime(s.lastSync)}.` : 'Sync is on.');
  };
  const draw = (force = false) => {
    drawStatus();
    const sig = JSON.stringify(sync.sync.connections.map((c) => [c.id, c.name, c.lastUsedAt, c.missing, c.categories, c.perms]));
    if (sig === drawnSig && force !== true) return;
    drawnSig = sig;
    const readers = sync.sync.connections.filter((c) => c.perms.read || c.perms.suggest);
    const claude = readers.find((c) => c.name === 'Claude');
    mount(main, claude ? claudeCard(claude, draw) : h('section', { class: 'panel hero' },
      h('h2', { text: 'Connect Claude' }),
      h('p', { text: 'Make Claude its own private address to your cards.' }),
      h('div', { class: 'card-actions' }, button('Connect Claude', async () => { try { await connectClaude(); draw(true); } catch (e) { toast(e.message); } }, { class: 'btn btn-primary btn-big' }))));
    mount(others, readers.filter((c) => c !== claude).map((c) => otherItem(c, draw)));
    mount(captures, sync.sync.connections.filter((c) => c.perms.capture && !c.perms.read).map((c) => otherItem(c, draw)));
  };
  const newConn = button('Add another AI', () => { mount(formSlot, connectionForm(() => { mount(formSlot); newConn.hidden = false; draw(true); })); newConn.hidden = true; }, { class: 'btn', icon: 'plus' });
  const newCap = button('Make a capture link', async () => {
    try {
      const c = await sync.createConnection({ name: 'iPhone shortcut', read: false, capture: true, categories: [] });
      openIds.add(c.id);
      draw(true);
    } catch (e) { toast(e.message); }
  }, { class: 'btn', icon: 'plus' });
  const showPair = button('Show pairing link', () => {
    const link = sync.pairLink();
    mount(pair,
      h('p', { class: 'small', text: 'Open this link on your other device. Anyone with it can read and change all your cards, so keep it private.' }),
      secretField(link, 'Pairing link'),
      navigator.share ? button('Send to my other device', () => navigator.share({ url: link }).catch(() => {}), { class: 'btn', icon: 'share' }) : null);
  }, { class: 'btn' });
  const fold = (title, sub, ...kids) => h('details', { class: 'fold' }, h('summary', null, h('span', { class: 'fold-title', text: title }), sub ? h('span', { class: 'fold-sub', text: sub }) : null), h('div', { class: 'fold-body' }, ...kids));
  const coarse = matchMedia('(pointer: coarse)').matches;

  mount(container,
    h('div', { class: 'page' },
      pageHead('Connect Claude'),
      main,
      h('div', { class: 'folds' },
        fold('Other AIs', 'ChatGPT, Gemini, Cursor, Claude Code, Codex', others, newConn, formSlot),
        fold('Share from an iPhone', 'A shortcut that sends things to Holos', h('p', { class: 'small', text: 'Android has Holos in its share sheet once installed. On an iPhone, a capture link lets a shortcut do the same.' }), captures, newCap),
        fold('Your other devices', 'Keep your cards the same everywhere',
          showPair, pair,
          h('div', { class: 'card-actions' },
            button('Stop syncing on this device', async () => {
              if (!confirm('Stop syncing on this device? Your cards stay here, and the synced copy stays on your other devices.')) return;
              await sync.turnOffHere();
              render(container);
            }, { class: 'btn btn-quiet' }),
            button('Delete the synced copy', async () => {
              if (!confirm('Delete the encrypted copy on the server, every connection and every pairing? Cards on this device stay.')) return;
              try { await sync.deleteServerCopy(); toast('Synced copy deleted.'); render(container); } catch (e) { toast(e.message); }
            }, { class: 'btn btn-quiet danger' }))),
        coarse ? null : fold('On a computer', 'A bookmark that sends any page to Holos', bookmarklet())),
      h('div', { class: 'sync-line' }, status, button('Sync now', () => sync.syncNow(), { class: 'btn btn-quiet small', icon: 'refresh' }))));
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
  if (!state.config.sync) return siteOff(container);
  if (!sync.isOn()) return notConnected(container);
  connected(container);
  sync.syncNow();
}

export function unmount() {
  off && off();
}
