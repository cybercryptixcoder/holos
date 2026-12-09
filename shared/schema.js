// The card vocabulary, shared by the app (validation, labels) and the server (cleaning model output).
import { isIsoDate, HH_MM } from './dates.js';
import { clean } from './text.js';

export const TYPES = ['fact', 'signal', 'note'];
export const CATEGORIES = ['about', 'work', 'projects', 'plans', 'people', 'interests', 'preferences', 'ideas', 'health', 'money', 'other'];
export const PRIVATE_BY_DEFAULT = new Set(['health', 'money']);
export const STATES = ['idea', 'planned', 'in_progress', 'done', 'tentative'];
export const REPEATS = ['weekly', 'monthly', 'yearly'];
export const EFFECTS = ['keep', 'keep_tentative', 'item_only', 'discard'];

export const CATEGORY_LABELS = {
  about: 'About me',
  work: 'Work and school',
  projects: 'Projects',
  plans: 'Plans and events',
  people: 'People',
  interests: 'Interests',
  preferences: 'How I like things',
  ideas: 'Ideas',
  health: 'Health',
  money: 'Money',
  other: 'Other',
};

export const STATE_LABELS = {
  idea: 'Idea',
  planned: 'Planned',
  in_progress: 'In progress',
  done: 'Done',
  tentative: 'Maybe',
};

export const TYPE_LABELS = { fact: 'Fact', signal: 'Signal', note: 'Saved item' };

const pick = (v, list, dflt = null) => (list.includes(v) ? v : dflt);

// Cleans one proposal or candidate coming back from the model. Returns null if unusable.
export function cleanProposal(p, { allowUpdate = false, knownIds = null } = {}) {
  if (!p || typeof p !== 'object') return null;
  const statement = clean(p.statement, 240);
  if (!statement) return null;
  let category = String(p.category || '').toLowerCase().trim();
  if (category === 'school' || category === 'job') category = 'work';
  if (category === 'project') category = 'projects';
  if (category === 'events' || category === 'event') category = 'plans';
  category = pick(category, CATEGORIES, 'other');
  let type = pick(String(p.type || '').toLowerCase(), TYPES, 'fact');
  if (type === 'note') type = 'fact';
  const out = {
    op: 'create',
    type,
    category,
    statement,
    date: isIsoDate(p.date) ? p.date : null,
    time: typeof p.time === 'string' && HH_MM.test(p.time) ? p.time : null,
    endDate: isIsoDate(p.end_date ?? p.endDate) ? (p.end_date ?? p.endDate) : null,
    repeat: pick(p.repeat, REPEATS),
    state: pick(p.state, STATES),
    tags: Array.isArray(p.tags) ? p.tags.map((t) => clean(t, 32).toLowerCase()).filter(Boolean).slice(0, 4) : [],
    confidence: typeof p.confidence === 'number' ? Math.max(0, Math.min(1, p.confidence)) : 0.7,
  };
  if (type === 'signal') out.date = null; // interests and habits are not events
  if (out.endDate && out.date && out.endDate < out.date) out.endDate = null;
  if (!out.date) { out.time = null; out.repeat = null; out.endDate = null; }
  if (p.noted_on && isIsoDate(p.noted_on)) out.notedOn = p.noted_on;
  if (Array.isArray(p.evidence)) out.evidence = p.evidence.filter((n) => Number.isInteger(n)).slice(0, 50);
  if (Array.isArray(p.from)) out.from = p.from.filter((n) => Number.isInteger(n)).slice(0, 200);
  if (allowUpdate && p.op === 'update' && typeof p.target === 'string' && (!knownIds || knownIds.has(p.target))) {
    out.op = 'update';
    out.target = p.target;
  }
  return out;
}

export function cleanChoices(choices) {
  const out = [];
  for (const c of Array.isArray(choices) ? choices : []) {
    const label = clean(c && c.label, 28);
    const effect = pick(c && c.effect, EFFECTS);
    if (label && effect && !out.some((o) => o.label.toLowerCase() === label.toLowerCase())) out.push({ label, effect });
    if (out.length >= 3) break;
  }
  return out;
}
