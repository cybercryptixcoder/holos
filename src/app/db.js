// IndexedDB wrapper. Used by the app and by the service worker (which only writes `shared`).
export const DB_NAME = 'cardlet';
export const DB_VERSION = 1;
export const STORES = ['entries', 'captures', 'cards', 'candidates', 'meta', 'shared'];

let dbp = null;

export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      for (const s of STORES) if (!db.objectStoreNames.contains(s)) db.createObjectStore(s, { keyPath: s === 'meta' ? 'k' : 'id' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => db.close();
      resolve(db);
    };
    req.onerror = () => reject(req.error);
    req.onblocked = () => reject(new Error('Cardlet is open in another tab with an older version. Close other tabs and reload.'));
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = 'readonly') {
  const db = await openDb();
  return db.transaction(name, mode).objectStore(name);
}

export async function get(name, id) {
  return wrap((await store(name)).get(id));
}

export async function all(name) {
  return wrap((await store(name)).getAll());
}

export async function put(name, value) {
  return wrap((await store(name, 'readwrite')).put(value));
}

export async function putMany(name, values) {
  if (!values.length) return;
  const db = await openDb();
  const tx = db.transaction(name, 'readwrite');
  const s = tx.objectStore(name);
  for (const v of values) s.put(v);
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export async function del(name, id) {
  return wrap((await store(name, 'readwrite')).delete(id));
}

export async function clear(name) {
  return wrap((await store(name, 'readwrite')).clear());
}

export async function getMeta(k, dflt = null) {
  const row = await get('meta', k);
  return row ? row.v : dflt;
}

export async function setMeta(k, v) {
  return put('meta', { k, v });
}

export async function wipeAll() {
  for (const s of STORES) await clear(s);
}
