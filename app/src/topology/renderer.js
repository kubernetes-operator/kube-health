// SVG topology renderer. Pure presentation: consumes the declarative graph model from views.
import { s, stext, activatable, textWidth } from '../util/dom.js';
import { healthLabel } from '../domain/model.js';

const BADGE = { bad: '장애', warn: '경고', unknown: '미관측' };

/** Is an edge shown under the given filter? Storage filter also covers logical relations. */
export function edgeVisible(edge, filter) {
  return filter === 'all' || edge.cat === filter || (filter === 'storage' && edge.style === 'logical');
}

/**
 * Render graph into svg element. Returns particle specs for the animator.
 * opts: { filter, selected, onSelect(id) }
 */
export function renderGraph(svgEl, graph, { filter = 'all', selected, onSelect }) {
  svgEl.replaceChildren();
  svgEl.setAttribute('viewBox', `0 0 ${graph.viewBox[0]} ${graph.viewBox[1]}`);
  svgEl.style.minWidth = graph.minWidth + 'px';
  const defs = s('defs', {}, svgEl);
  const marker = s('marker', { id: 'arrow', markerWidth: 6, markerHeight: 6, refX: 5, refY: 3, orient: 'auto' }, defs);
  s('path', { d: 'M0 0 L6 3 L0 6 Z', fill: '#7b8792' }, marker);
  const gz = s('g', { class: 'zones' }, svgEl);
  const ge = s('g', { class: 'edges' }, svgEl);
  const gp = s('g', { class: 'particles', 'aria-hidden': 'true' }, svgEl);
  const gn = s('g', { class: 'nodes' }, svgEl);

  for (const z of graph.zones) {
    s('rect', { x: z.x, y: z.y, width: z.w, height: z.h, rx: 7, class: 'zone' }, gz);
    stext(gz, z.x + 10, z.y + 17, z.title, 'zone-title');
  }

  const visible = new Set();
  const particles = [];
  let shown = 0;
  for (const e of graph.edges) {
    const show = edgeVisible(e, filter);
    if (show) { visible.add(e.a); visible.add(e.b); shown++; }
    const g = s('g', { opacity: show ? 1 : 0.09, 'data-edge': e.id, 'data-cat': e.cat, 'data-state': e.state || 'ok' }, ge);
    const cls = ['edge', e.style, e.state].filter(Boolean).join(' ');
    const path = s('path', { d: e.d, class: cls, 'stroke-width': e.width ?? 2, 'marker-end': 'url(#arrow)' }, g);
    if (e.evidence === 'inferred') s('title', {}, path).textContent = 'Inferred · 추정 경로 (실측 아님)';
    if (show && e.label) stext(g, e.lx, e.ly, e.label, 'edge-label ' + (e.state || ''));
    if (show && e.animate) particles.push({ path, edge: e, layer: gp });
  }

  for (const n of graph.nodes) {
    const label = `${n.name}, ${healthLabel(n.health)}${n.sub ? ', ' + n.sub : ''}`;
    const g = s('g', {
      class: ['node', n.status, n.id === selected ? 'selected' : ''].filter(Boolean).join(' '),
      transform: `translate(${n.x} ${n.y})`,
      opacity: filter === 'all' || visible.has(n.id) ? 1 : 0.28,
      tabindex: 0, role: 'button', 'aria-label': label, 'aria-pressed': n.id === selected ? 'true' : 'false',
      'data-node': n.id, 'data-health': n.health,
    }, gn);
    s('title', {}, g).textContent = label;
    s('rect', { width: n.w, height: n.h, rx: 5 }, g);
    s('circle', { cx: 13, cy: 15, r: 4, class: 'dot' }, g);
    stext(g, 24, 21, n.name, 'name');
    const subY = n.h > 60 ? 41 : 42;
    if (n.h > 40 && n.sub) stext(g, 12, subY, n.sub, 'sub');
    // text status badge so state is not conveyed by colour alone; placed where it does not overlap
    if (BADGE[n.status]) {
      const badge = n.observation === 'stale' ? 'STALE' : BADGE[n.status];
      const bw = textWidth(badge, 10) + 8;
      if (24 + textWidth(n.name, 14.4) + bw < n.w - 6) stext(g, n.w - 10, 20, badge, 'badge');
      else if (n.h > 40 && 12 + textWidth(n.sub, 11) + bw < n.w - 6) stext(g, n.w - 10, subY, badge, 'badge');
      else if (n.h > 50) stext(g, n.w - 10, n.h - 7, badge, 'badge');
    }
    activatable(g, () => onSelect?.(n.id));
  }
  return { particles, shown, total: graph.edges.length };
}
