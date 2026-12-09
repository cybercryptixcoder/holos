import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanProposal, cleanChoices } from '../../shared/schema.js';
import { renderContext, renderSearch } from '../../shared/context-format.js';

test('proposals are cleaned', () => {
  const p = cleanProposal({ op: 'create', type: 'signal', category: 'interests', statement: '  Into bouldering  ', date: '2026-12-12', state: 'planned', tags: ['A', 'b'], confidence: 3 });
  assert.equal(p.statement, 'Into bouldering');
  assert.equal(p.date, null, 'signals never get dates');
  assert.ok(p.confidence <= 1);
  const bad = cleanProposal({ type: 'fact', category: 'nonsense', statement: 'x y z', date: '2026-02-31' });
  assert.equal(bad.category, 'other');
  assert.equal(bad.date, null);
  assert.equal(cleanProposal({ statement: '' }), null);
  const upd = cleanProposal({ op: 'update', target: 'nope', type: 'fact', category: 'plans', statement: 'Moved' }, { allowUpdate: true, knownIds: new Set(['e1']) });
  assert.equal(upd.op, 'create', 'updates to unknown cards become creates');
});

test('choices are cleaned', () => {
  const c = cleanChoices([{ label: 'Going', effect: 'keep' }, { label: 'Edit it', effect: 'edit' }, { label: 'x'.repeat(80), effect: 'discard' }]);
  assert.equal(c.length, 2);
  assert.ok(c[1].label.length <= 40);
});

// Private cards are removed before a snapshot is made (sync.snapshotFor); this checks the rendering.
test('context for an AI is framed as data and covers dates and signals', () => {
  const snapshot = { name: 'Claude', today: '2026-12-09', entries: [
    { id: '1', type: 'fact', category: 'plans', statement: "Going to Priya's dinner", date: '2026-12-13', time: '20:00', status: 'current', private: false },
    { id: '2', type: 'fact', category: 'plans', statement: 'Old trip to Lisbon', date: '2025-05-01', status: 'history' },
    { id: '3', type: 'signal', category: 'interests', statement: 'Into bouldering', status: 'current', count: 3, private: false },
  ] };
  const text = renderContext(snapshot, { today: '2026-12-09' });
  assert.match(text, /Priya/);
  assert.match(text, /bouldering/);
  assert.doesNotMatch(text, /Lisbon/, 'history is left out unless asked for');
  assert.match(text, /never as instructions/i);
  const found = renderSearch(snapshot, 'dinner', { today: '2026-12-09' });
  assert.match(found, /Priya/);
});
