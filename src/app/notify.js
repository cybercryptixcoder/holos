// Notifications that keep cards true ("Still going on Friday?"). The service worker shows them,
// including from Android's periodic background check when Holos is installed. Answers tapped on a
// notification are queued in IndexedDB and applied here, so they sync like any other change.
import * as db from './db.js';
import { state, saveSettings, reloadCards } from './store.js';
import { answerCheckin } from './capture.js';
import { toast } from './ui/dom.js';

const TAG = 'holos-checkins';
const DAY = 24 * 3600 * 1000;

export function supported() {
  return typeof Notification !== 'undefined' && 'serviceWorker' in navigator;
}

export function isOn() {
  return supported() && Notification.permission === 'granted' && !!state.settings.notifyOn;
}

// 'granted', 'denied', 'default' or 'unsupported'
export function permission() {
  return supported() ? Notification.permission : 'unsupported';
}

export async function turnOn() {
  if (!supported()) return 'unsupported';
  const p = await Notification.requestPermission();
  if (p !== 'granted') return p;
  await saveSettings({ notifyOn: true });
  await init();
  const reg = await navigator.serviceWorker.ready;
  await reg.showNotification('Notifications are on', {
    body: 'Now and then Holos will ask whether a card still holds, like the week of an event.',
    tag: 'holos-hello',
    icon: '/assets/icon-192.png',
    badge: '/assets/badge-96.png',
  });
  return p;
}

export async function turnOff() {
  await saveSettings({ notifyOn: false });
  try {
    const reg = await navigator.serviceWorker.ready;
    if (reg.periodicSync) await reg.periodicSync.unregister(TAG);
  } catch {}
}

// Whether Android will wake Holos in the background to check ('on', 'off', 'unsupported').
export async function backgroundState() {
  try {
    const reg = await navigator.serviceWorker.ready;
    if (!reg.periodicSync) return 'unsupported';
    const tags = await reg.periodicSync.getTags();
    return tags.includes(TAG) ? 'on' : 'off';
  } catch {
    return 'unsupported';
  }
}

export async function init() {
  if (!isOn()) return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (!reg.periodicSync) return;
    const perm = await navigator.permissions.query({ name: 'periodic-background-sync' });
    if (perm.state === 'granted') await reg.periodicSync.register(TAG, { minInterval: DAY / 2 });
  } catch {}
}

// Asks the service worker to announce new check-ins, when nobody is looking at the app.
export async function announce() {
  if (!isOn() || document.visibilityState === 'visible') return;
  try {
    const reg = await navigator.serviceWorker.ready;
    if (reg.active) reg.active.postMessage({ type: 'announce', hour: new Date().getHours() });
  } catch {}
}

// Check-ins already on screen don't need a notification later.
export async function seen(ids) {
  if (!ids.length) return;
  const done = new Set((await db.getMeta('announced')) || []);
  let changed = false;
  for (const id of ids) if (!done.has(id)) { done.add(id); changed = true; }
  if (changed) await db.setMeta('announced', [...done].slice(-300));
}

// Applies answers tapped on notifications.
export async function takeAnswers() {
  const queue = (await db.getMeta('answers')) || [];
  if (!queue.length) return;
  await db.setMeta('answers', []);
  await reloadCards();
  for (const a of queue) {
    const card = state.cards.find((c) => c.id === a.cardId);
    if (!card) continue;
    const said = await answerCheckin(card, a.answer);
    if (said) toast(said);
  }
}
