// Onboarding: read a source in batches, tidy the candidates, then let the person review them.
import * as api from './api.js';
import * as db from './db.js';
import { state, applyProposal, today } from './store.js';
import { randomId } from '../../shared/crypto.js';
import { formatItem } from './importers/parsers.js';
import { jaccard, tokenSet } from '../../shared/text.js';

const BATCH_ITEMS = 120;
const BATCH_CHARS = 22000;
const PARALLEL = 3;

export function batchesOf(items) {
  const out = [];
  let cur = [];
  let size = 0;
  for (const it of items) {
    const line = formatItem(it);
    if (cur.length && (cur.length >= BATCH_ITEMS || size + line.length > BATCH_CHARS)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(line);
    size += line.length;
  }
  if (cur.length) out.push(cur);
  return out;
}

export function estimate(items) {
  const batches = batchesOf(items).length;
  const seconds = Math.ceil(batches / PARALLEL) * 14 + 12;
  return { batches, seconds };
}

// Worth another try: busy, rate limited, timed out, or a server hiccup.
function transient(res) {
  return ['rate_limited', 'ai_busy', 'timeout', 'network'].includes(res.code) || res.status >= 500;
}

// Runs extraction and consolidation. onProgress({ done, total, phase }). Returns candidates.
export async function readSource(source, { onProgress, signal } = {}) {
  const batches = batchesOf(source.items);
  const total = batches.length;
  let done = 0;
  const raw = [];
  let failed = 0;
  let lastError = null;
  const queue = batches.map((b, i) => ({ b, i }));
  async function worker() {
    while (queue.length) {
      if (signal && signal.aborted) return;
      const { b } = queue.shift();
      let res = await api.extract(source.sourceKind, b);
      for (let attempt = 1; attempt <= 2 && !res.ok && transient(res) && !(signal && signal.aborted); attempt++) {
        await new Promise((r) => setTimeout(r, Math.max(3, res.retryAfter || 4 * attempt) * 1000));
        res = await api.extract(source.sourceKind, b);
      }
      if (res.ok) {
        for (const c of res.data.candidates) raw.push({ ...c, count: Math.max(1, (c.evidence || []).length) });
      } else {
        failed++;
        lastError = res;
        if (res.code === 'daily_budget' || res.code === 'daily_limit' || res.code === 'offline') queue.length = 0;
      }
      done++;
      onProgress && onProgress({ done, total, phase: 'reading' });
    }
  }
  await Promise.all(Array.from({ length: Math.min(PARALLEL, total) }, worker));
  if (signal && signal.aborted) return { candidates: [], failed, lastError };
  if (!raw.length) return { candidates: [], failed, lastError };

  onProgress && onProgress({ done, total, phase: 'tidying' });
  let merged = await tidy(raw);
  merged = merged.map((c) => ({ ...c, id: randomId(9), source: source.label, selected: (c.confidence ?? 0.7) >= 0.55 }));
  return { candidates: merged, failed, lastError };
}

// Merges duplicates across batches with the model, falling back to a local merge.
async function tidy(raw) {
  const out = [];
  for (let i = 0; i < raw.length; i += 200) {
    const chunk = raw.slice(i, i + 200);
    const res = chunk.length > 3 ? await api.consolidate(chunk) : { ok: false };
    if (res.ok && res.data.entries.length) {
      for (const e of res.data.entries) {
        const parts = e.from.map((n) => chunk[n - 1]).filter(Boolean);
        out.push({ ...e, count: parts.reduce((s, p) => s + (p.count || 1), 0) || 1, notedOn: parts.map((p) => p.notedOn).filter(Boolean).sort().pop() || null });
      }
    } else {
      out.push(...localMerge(chunk));
    }
  }
  return out.length > 60 ? localMerge(out) : out;
}

export function localMerge(list) {
  const groups = [];
  for (const c of list) {
    const t = tokenSet(c.statement);
    const g = groups.find((x) => x.type === c.type && x.category === c.category && (x.date || null) === (c.date || null) && jaccard(t, x._t) >= 0.5);
    if (g) {
      g.count = (g.count || 1) + (c.count || 1);
      if ((c.notedOn || '') > (g.notedOn || '')) g.notedOn = c.notedOn;
      g.confidence = Math.max(g.confidence || 0, c.confidence || 0);
    } else groups.push({ ...c, _t: t });
  }
  return groups.map(({ _t, ...rest }) => rest);
}

export async function saveCandidates(cands) {
  await db.putMany('candidates', cands);
}

export async function loadCandidates() {
  return db.all('candidates');
}

// Keeps the selected candidates as cards. Past-dated facts land in history automatically.
export async function keepCandidates(cands) {
  let kept = 0;
  for (const c of cands) {
    if (!c.selected) continue;
    await applyProposal({ ...c, op: 'create' }, { origin: 'import' });
    kept++;
  }
  for (const c of cands) await db.del('candidates', c.id);
  return kept;
}

export async function dropCandidates(cands) {
  for (const c of cands) await db.del('candidates', c.id);
}

export { today, state };
