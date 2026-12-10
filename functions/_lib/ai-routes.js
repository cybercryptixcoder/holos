import { HttpError, json, readJson } from './http.js';
import { reserve } from './limits.js';
import { chatJson, estimateMicro } from './luminal.js';
import { INTERPRET, EXTRACT, CONSOLIDATE, BRIEF, PROFILE } from './prompts.js';
import { unfurl } from './unfurl.js';
import { cleanProposal, cleanChoices } from '../../shared/schema.js';
import { isIsoDate, weekContext, todayIn } from '../../shared/dates.js';
import { clean, jaccard, tokenSet } from '../../shared/text.js';

const MAX_IMAGE_CHARS = 2_200_000; // ~1.6 MB JPEG as a data URL

function todayFrom(body) {
  if (isIsoDate(body.today)) return body.today;
  return todayIn(typeof body.tz === 'string' ? body.tz : 'UTC');
}

// Runs one model call inside the spending cap and settles the real cost afterwards.
async function metered(request, env, { messages, maxTokens, chars, images = 0, effort = 'none' }) {
  const settle = await reserve(request, env, estimateMicro(chars, maxTokens, images));
  try {
    const out = await chatJson(env, { messages, maxTokens, effort });
    await settle(out.micro);
    return out.data;
  } catch (e) {
    await settle(e.micro || 0).catch(() => {});
    throw e;
  }
}

function relatedLines(related) {
  const list = Array.isArray(related) ? related.slice(0, 10) : [];
  const ids = new Set();
  const lines = [];
  for (const r of list) {
    if (!r || typeof r.id !== 'string' || !r.statement) continue;
    ids.add(r.id);
    const bits = [r.type, r.category, r.date, r.state].filter(Boolean).join(', ');
    lines.push(`- [${clean(r.id, 40)}] (${clean(bits, 80)}) ${clean(r.statement, 200)}`);
  }
  return { ids, text: lines.join('\n') };
}

// Two proposals for the same dated thing ("Sam's birthday Dec 21" twice): keep the first.
function sameThing(a, b) {
  return !!a.date && a.date === b.date && a.op === 'create' && b.op === 'create' && jaccard(tokenSet(a.statement), tokenSet(b.statement)) >= 0.35;
}

export async function interpret(request, env) {
  const body = await readJson(request, 3_000_000);
  const item = body.item || {};
  const text = clean(item.text, 6000);
  const url = typeof item.url === 'string' && /^https?:\/\//i.test(item.url) ? item.url.slice(0, 2000) : '';
  const image = typeof item.image === 'string' && item.image.startsWith('data:image/') ? item.image : '';
  if (image.length > MAX_IMAGE_CHARS) throw new HttpError(413, 'too_large', 'That image is too large to read. Try a smaller screenshot.');
  if (!text && !url && !image) throw new HttpError(400, 'empty', 'Nothing to read.');
  const today = todayFrom(body);
  const tz = clean(body.tz, 60) || 'UTC';

  let preview = item.preview && typeof item.preview === 'object' ? item.preview : null;
  if (url && !preview) preview = await unfurl(url);

  const { ids, text: related } = relatedLines(body.related);
  const parts = [`${weekContext(today)} Time zone: ${tz}.`];
  if (related) parts.push(`Existing cards that may be related:\n${related}`);
  parts.push(`Their note: ${clean(body.note, 600) || '(none)'}`);
  let shared = '';
  if (text) shared += text + '\n';
  if (url) shared += `Link: ${url}\n`;
  if (item.title) shared += `Title: ${clean(item.title, 200)}\n`;
  if (preview) shared += `Link preview: ${[preview.site, preview.title, preview.author, preview.description].filter(Boolean).join(' | ')}\n`;
  if (image) shared += '(a screenshot or photo is attached)\n';
  parts.push(`Shared item:\n<<<\n${shared.trim()}\n>>>`);
  const userText = parts.join('\n\n');
  const content = image ? [{ type: 'text', text: userText }, { type: 'image_url', image_url: { url: image } }] : userText;

  const data = await metered(request, env, {
    messages: [{ role: 'system', content: INTERPRET }, { role: 'user', content }],
    maxTokens: 1400,
    chars: INTERPRET.length + userText.length,
    images: image ? 1 : 0,
  });
  const proposals = (Array.isArray(data.proposals) ? data.proposals : [])
    .map((p) => cleanProposal(p, { allowUpdate: true, knownIds: ids }))
    .filter(Boolean)
    .slice(0, 3)
    .map((p) => (p.type === 'signal' ? { ...p, date: null, time: null, repeat: null, endDate: null } : p))
    .filter((p, i, all) => !all.slice(0, i).some((q) => sameThing(q, p)));
  let choices = cleanChoices(data.choices);
  if (!proposals.length) choices = choices.filter((c) => c.effect === 'item_only' || c.effect === 'discard');
  if (proposals.length && !choices.some((c) => c.effect === 'keep')) choices.unshift({ label: 'Keep', effect: 'keep' });
  if (!choices.length) choices = [{ label: 'Save the item', effect: 'item_only' }];
  return json({
    summary: clean(data.summary, 120) || (url ? 'A link' : image ? 'An image' : 'A note'),
    proposals,
    question: clean(data.question, 160) || null,
    choices,
    preview: preview || null,
  });
}

export async function extract(request, env) {
  const body = await readJson(request, 200_000);
  const items = (Array.isArray(body.items) ? body.items : []).map((s) => clean(s, 600)).filter(Boolean).slice(0, 160);
  if (!items.length) throw new HttpError(400, 'empty', 'Nothing to read.');
  const today = todayFrom(body);
  const source = clean(body.sourceKind, 120) || 'their own notes';
  const userText = `Today: ${today}.\nSource: ${source}\nItems:\n` + items.map((s, i) => `#${i + 1} ${s}`).join('\n');
  if (userText.length > 60_000) throw new HttpError(413, 'too_large', 'That batch is too large.');
  const data = await metered(request, env, {
    messages: [{ role: 'system', content: EXTRACT }, { role: 'user', content: userText }],
    maxTokens: 5000,
    chars: EXTRACT.length + userText.length,
  });
  const candidates = (Array.isArray(data.candidates) ? data.candidates : [])
    .map((c) => {
      const p = cleanProposal(c);
      if (!p) return null;
      if (p.type === 'signal') { p.date = null; p.time = null; p.repeat = null; p.endDate = null; }
      p.evidence = (p.evidence || []).filter((n) => n >= 1 && n <= items.length);
      return p;
    })
    .filter(Boolean)
    .slice(0, 30);
  return json({ candidates });
}

export async function consolidate(request, env) {
  const body = await readJson(request, 300_000);
  const cands = (Array.isArray(body.candidates) ? body.candidates : []).slice(0, 220);
  if (!cands.length) return json({ entries: [] });
  const lines = cands.map((c, i) => {
    const p = cleanProposal(c) || { type: 'fact', category: 'other', statement: clean(c && c.statement, 200) };
    return `#${i + 1} [${p.type}/${p.category}] ${p.statement} | date=${p.date || '-'} time=${p.time || '-'} end_date=${p.endDate || '-'} repeat=${p.repeat || '-'} state=${p.state || '-'} noted=${(c && c.notedOn) || '-'} evidence=${(c && c.count) || (c && c.evidence && c.evidence.length) || 1} conf=${p.confidence}`;
  });
  const userText = 'Candidates:\n' + lines.join('\n');
  const data = await metered(request, env, {
    messages: [{ role: 'system', content: CONSOLIDATE }, { role: 'user', content: userText }],
    maxTokens: 7000,
    chars: CONSOLIDATE.length + userText.length,
  });
  const seen = new Set();
  const entries = [];
  for (const e of Array.isArray(data.entries) ? data.entries : []) {
    const p = cleanProposal(e);
    if (!p) continue;
    const from = (p.from || []).filter((n) => n >= 1 && n <= cands.length && !seen.has(n));
    if (!from.length) continue;
    from.forEach((n) => seen.add(n));
    if (p.type === 'signal') { p.date = null; p.time = null; p.repeat = null; p.endDate = null; }
    entries.push({ ...p, from });
  }
  return json({ entries });
}

function cardLines(entries) {
  const list = (Array.isArray(entries) ? entries : []).slice(0, 400);
  const ids = new Set();
  const lines = [];
  for (const e of list) {
    if (!e || typeof e.id !== 'string' || !e.statement) continue;
    ids.add(e.id);
    const when = [e.date, e.time, e.endDate && e.endDate !== e.date ? `to ${e.endDate}` : '', e.repeat ? `repeats ${e.repeat}` : ''].filter(Boolean).join(' ');
    lines.push(`[${clean(e.id, 40)}] ${e.type || 'fact'}/${e.category || 'other'}${when ? ' ' + when : ''}${e.state ? ' (' + e.state + ')' : ''}: ${clean(e.statement, 220)}`);
  }
  return { ids, text: lines.join('\n') };
}

export async function brief(request, env) {
  const body = await readJson(request, 400_000);
  const task = clean(body.task, 600);
  if (!task) throw new HttpError(400, 'empty', 'Say what you are about to do.');
  const today = todayFrom(body);
  const { ids, text } = cardLines(body.entries);
  if (!text) return json({ use: [], brief: '' });
  const userText = `${weekContext(today)}\nTask: ${task}\nCards:\n${text}`;
  const data = await metered(request, env, {
    messages: [{ role: 'system', content: BRIEF }, { role: 'user', content: userText }],
    maxTokens: 900,
    chars: BRIEF.length + userText.length,
  });
  const use = (Array.isArray(data.use) ? data.use : []).filter((id) => ids.has(id));
  return json({ use, brief: String(data.brief || '').slice(0, 3000) });
}

export async function profile(request, env) {
  const body = await readJson(request, 400_000);
  const today = todayFrom(body);
  const { text } = cardLines(body.entries);
  if (!text) return json({ profile: '' });
  const userText = `${weekContext(today)}\nCards:\n${text}`;
  const data = await metered(request, env, {
    messages: [{ role: 'system', content: PROFILE }, { role: 'user', content: userText }],
    maxTokens: 900,
    chars: PROFILE.length + userText.length,
  });
  return json({ profile: String(data.profile || '').slice(0, 1500) });
}
