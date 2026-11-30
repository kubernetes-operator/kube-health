// DOM helpers. Text is always assigned via textContent; no string HTML insertion of data.
export const SVG_NS = 'http://www.w3.org/2000/svg';

export function esc(value) {
  return String(value).replace(/[&<>"']/g, (m) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[m]));
}

function apply(el, attrs) {
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.setAttribute('class', v);
    else if (k === 'text') el.textContent = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

/** h('div', {class:'x'}, child, 'text') */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  apply(el, attrs);
  append(el, children);
  return el;
}

export function s(tag, attrs, parent) {
  const el = document.createElementNS(SVG_NS, tag);
  apply(el, attrs);
  if (parent) parent.append(el);
  return el;
}

export function stext(parent, x, y, value, cls, extra = {}) {
  const el = s('text', { x, y, class: cls, ...extra }, parent);
  el.textContent = value;
  return el;
}

/** Approximate rendered text width (CJK ≈ 1em, latin ≈ 0.58em). Used only for layout fallbacks. */
export function textWidth(str, size) {
  let w = 0;
  for (const ch of String(str)) w += ch.codePointAt(0) > 0x2e80 ? size : size * 0.58;
  return w;
}

export const $ = (id) => document.getElementById(id);

/** Activate on click and Enter/Space for non-button elements. */
export function activatable(el, fn) {
  el.addEventListener('click', fn);
  el.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fn(e); }
  });
}
