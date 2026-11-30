import { h, activatable } from '../util/dom.js';

export function renderTable(el, { cols, rows }, { onSelect, selected } = {}) {
  const tbody = h('tbody');
  for (const r of rows) {
    const tr = h('tr', r.id && onSelect ? { class: 'clickrow', tabindex: 0, 'data-id': r.id, 'aria-selected': r.id === selected ? 'true' : 'false' } : {},
      ...r.cells.map((c) => h('td', { class: c.cls || null, text: c.text })));
    if (r.id && onSelect) activatable(tr, () => onSelect(r.id));
    tbody.append(tr);
  }
  el.replaceChildren(h('table', {}, h('thead', {}, h('tr', {}, ...cols.map((c) => h('th', { scope: 'col', text: c })))), tbody));
}
