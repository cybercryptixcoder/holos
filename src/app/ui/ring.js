// The Holos ring: one arc per category, sized by how many current cards it holds.
import { CATEGORIES, CATEGORY_LABELS } from '../../../shared/schema.js';

const NS = 'http://www.w3.org/2000/svg';

export function ringCounts(entries) {
  const counts = new Map();
  for (const e of entries) {
    if (e.deleted || e.type === 'note' || e.status !== 'current') continue;
    counts.set(e.category, (counts.get(e.category) || 0) + 1);
  }
  return counts;
}

function el(tag, attrs) {
  const n = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
  return n;
}

function describe(counts, total) {
  if (!total) return 'No cards yet';
  const parts = CATEGORIES.filter((c) => counts.get(c)).map((c) => `${counts.get(c)} ${CATEGORY_LABELS[c].toLowerCase()}`);
  return `${total} card${total === 1 ? '' : 's'}: ${parts.join(', ')}`;
}

// size: outer diameter in px. center: show the total in the middle.
export function ring(counts, { size = 56, stroke = 6, center = false } = {}) {
  const svg = el('svg', { viewBox: `0 0 ${size} ${size}`, width: size, height: size, class: 'ring', role: 'img' });
  svg.dataset.size = size;
  svg.dataset.stroke = stroke;
  svg.dataset.center = center ? '1' : '';
  const r = (size - stroke) / 2;
  const g = el('g', { transform: `rotate(-90 ${size / 2} ${size / 2})` });
  svg.appendChild(g);
  const track = el('circle', { cx: size / 2, cy: size / 2, r, fill: 'none', stroke: 'var(--line)', 'stroke-width': stroke });
  g.appendChild(track);
  for (const c of CATEGORIES) {
    g.appendChild(el('circle', {
      cx: size / 2, cy: size / 2, r, fill: 'none', 'stroke-width': stroke, 'stroke-linecap': 'round',
      stroke: `var(--c-${c})`, pathLength: 100, 'stroke-dasharray': '0 100', 'stroke-dashoffset': 0, 'data-cat': c,
    }));
  }
  if (center) {
    const t = el('text', { x: '50%', y: '50%', 'text-anchor': 'middle', 'dominant-baseline': 'central', class: 'ring-count', 'font-size': Math.round(size * 0.3) });
    svg.appendChild(t);
  }
  setRing(svg, counts, false);
  return svg;
}

// Moves the arcs to new counts; the CSS transition animates the change.
export function setRing(svg, counts, animate = true) {
  const total = [...counts.values()].reduce((a, b) => a + b, 0);
  const present = CATEGORIES.filter((c) => counts.get(c));
  const stroke = Number(svg.dataset.stroke) || 6;
  const size = Number(svg.dataset.size) || 56;
  // Round caps reach past the dash ends, so the gap has to cover them.
  const capUnits = (stroke / (Math.PI * (size - stroke))) * 100;
  const gap = present.length > 1 ? capUnits + 1.8 : 0;
  const usable = 100 - gap * present.length;
  let start = 0;
  svg.querySelector('circle').style.opacity = total ? '0' : '1';
  for (const circle of svg.querySelectorAll('circle[data-cat]')) {
    if (!animate) circle.style.transition = 'none';
    const n = counts.get(circle.dataset.cat) || 0;
    circle.style.opacity = n && total ? '1' : '0';
    if (!n || !total) {
      circle.setAttribute('stroke-dasharray', '0 100');
      circle.setAttribute('stroke-dashoffset', String(-start));
      continue;
    }
    const len = present.length === 1 ? 100 : Math.max(0.01, (usable * n) / total);
    circle.setAttribute('stroke-dasharray', `${len.toFixed(2)} ${(100 - len).toFixed(2)}`);
    circle.setAttribute('stroke-dashoffset', String((-(start + gap / 2)).toFixed(2)));
    start += len + gap;
    if (!animate) requestAnimationFrame(() => { circle.style.transition = ''; });
  }
  const t = svg.querySelector('text');
  if (t) t.textContent = total ? String(total) : '';
  svg.setAttribute('aria-label', describe(counts, total));
}
