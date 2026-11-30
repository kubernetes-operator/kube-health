// "Alive" banner for a service: breathing cell emblem + ECG strip + vital readings.
// Every visual is data-driven; motion is decorative-free (rate = activity) and stops for pause / reduced motion.
import { h, s } from '../util/dom.js';
import { healthLabel } from '../domain/model.js';
import { ecgPath, breathSeconds } from '../views/live/service-live.js';

const COLOR = { healthy: '#6d7c88', degraded: '#a36b18', critical: '#b23e37', unknown: '#9aa6af' };
const WORD = { healthy: '건강함', degraded: '주의', critical: '위험', unknown: '판정 불가' };
let seq = 0;

export function renderVitals(el, vm, { paused }) {
  const { def, vitals: v, overall, members, cause } = vm.vitals;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const animate = !paused && !reduced && overall !== 'unknown';
  const flows = v.activity.flows ?? 0;
  const id = 'v' + ++seq;

  // ---- cell emblem (membrane = connectivity, organelles = member namespaces, nucleus = service)
  const cell = s('svg', { viewBox: '0 0 100 100', class: 'cell' + (animate ? ' alive' : ''), role: 'img', 'aria-label': `${def.name} 상태 ${healthLabel(overall)}` });
  const g = s('g', { class: 'breath' }, cell);
  if (animate) g.style.animationDuration = breathSeconds(flows).toFixed(2) + 's';
  const memH = v.connectivity.health === 'healthy' ? overall : v.connectivity.health;
  s('circle', { cx: 50, cy: 50, r: 36, fill: '#fafbfc', stroke: COLOR[memH] ?? COLOR.unknown, 'stroke-width': memH === 'critical' ? 2.4 : 1.6, 'stroke-dasharray': memH === 'unknown' ? '3 4' : memH === 'critical' ? '7 4' : '' }, g);
  const ring = s('g', { class: 'cilia' + (animate && flows > 0 ? ' spin' : '') }, g);
  for (let i = 0; i < 16; i++) { const a = (i / 16) * Math.PI * 2; s('line', { x1: 50 + Math.cos(a) * 38, y1: 50 + Math.sin(a) * 38, x2: 50 + Math.cos(a) * (flows > 0 ? 43 : 40), y2: 50 + Math.sin(a) * (flows > 0 ? 43 : 40), stroke: '#b4bdc4', 'stroke-width': 1.2, 'stroke-linecap': 'round' }, ring); }
  const shown = members.slice(0, 6);
  shown.forEach((m, i) => {
    const a = (i / Math.max(1, shown.length)) * Math.PI * 2 - Math.PI / 2;
    const mh = !m.snap || !m.found ? 'unknown' : m.pods.some((p) => p.health === 'critical' && p.attrs.Phase !== 'Succeeded') ? 'critical' : m.pods.some((p) => p.health === 'degraded') ? 'degraded' : 'healthy';
    const c = s('circle', { cx: 50 + Math.cos(a) * 20, cy: 50 + Math.sin(a) * 20, r: 7, fill: '#fff', stroke: COLOR[mh], 'stroke-width': mh === 'healthy' ? 1.3 : 2, 'stroke-dasharray': mh === 'unknown' ? '2 2' : '' }, g);
    s('title', {}, c).textContent = `${m.key}: ${healthLabel(mh)}`;
  });
  s('circle', { cx: 50, cy: 50, r: 6, fill: overall === 'unknown' ? '#c3cad0' : '#26323d' }, g);

  // ---- ECG strip
  const W = 560, Hh = 56;
  const { d, flatFrom } = ecgPath(overall, flows, { width: W, height: Hh });
  const ecg = s('svg', { viewBox: `0 0 ${W} ${Hh}`, class: 'ecg', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
  const defs = s('defs', {}, ecg);
  const clip = s('clipPath', { id: id + 'c' }, defs);
  const from = overall === 'critical' ? (flatFrom ?? W * 0.55) : overall === 'degraded' ? W * 0.68 : W + 1;
  s('rect', { x: from, y: 0, width: W, height: Hh }, clip);
  for (let x = 0; x <= W; x += 28) s('line', { x1: x, y1: 0, x2: x, y2: Hh, stroke: '#eef1f3', 'stroke-width': 1 }, ecg);
  const base = s('path', { id: id + 'p', d, fill: 'none', stroke: overall === 'unknown' ? COLOR.unknown : COLOR.healthy, 'stroke-width': 1.8, 'stroke-linejoin': 'round', 'stroke-dasharray': overall === 'unknown' ? '2 6' : '' }, ecg);
  void base;
  if (overall === 'degraded' || overall === 'critical') s('path', { d, fill: 'none', stroke: COLOR[overall], 'stroke-width': 2.2, 'clip-path': `url(#${id}c)`, 'stroke-linejoin': 'round' }, ecg);
  if (animate) {
    const dot = s('circle', { r: 3.4, fill: '#26323d', class: 'ecg-dot' }, ecg);
    const mo = s('animateMotion', { dur: Math.max(2.5, 9 - Math.log10(1 + flows) * 2.2).toFixed(1) + 's', repeatCount: 'indefinite', rotate: '0' }, dot);
    s('mpath', { href: '#' + id + 'p' }, mo);
  } else if (overall !== 'unknown') {
    s('circle', { r: 3.4, fill: '#26323d', cx: W - 2, cy: Hh * 0.62 }, ecg);
  }

  const chips = ['availability', 'stability', 'connectivity', 'dependency', 'activity', 'freshness', 'l7'].map((k) => {
    if (k === 'l7') return h('span', { class: 'vital status-unknown', title: 'L7 요청 지연/오류율 계측 없음' }, h('i', { class: 'vdot unknown' }), 'L7 지연/오류 ', h('b', { text: '미관측' }));
    const x = v[k];
    return h('span', { class: 'vital ' + (x.health === 'healthy' ? '' : 'v-' + x.health), title: x.detail }, h('i', { class: 'vdot ' + x.health }), x.label + ' ', h('b', { text: x.value }));
  });

  el.replaceChildren(h('section', { class: 'panel vitals v-' + overall, 'aria-label': '서비스 생체 신호' },
    h('div', { class: 'vitals-emblem' }, cell, h('small', { class: 'muted', text: animate ? '호흡 = 활동량' : paused ? '정지됨' : reduced ? '움직임 줄이기' : '신호 없음' })),
    h('div', { class: 'vitals-main' },
      h('div', { class: 'vitals-head' },
        h('h2', { text: def.name }),
        h('b', { class: 'vitals-word ' + ({ critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[overall] || ''), text: WORD[overall], 'data-testid': 'service-health' }),
        cause && overall !== 'healthy' ? h('span', { class: 'muted', text: '· ' + cause.text }) : null,
        h('span', { class: 'muted vitals-owner', text: [def.owner ? `담당 ${def.owner}` : '', overall === 'unknown' ? '신호 없음' : `박동 = 활동량 ${v.activity.value} (시각화 값)`].filter(Boolean).join(' · ') })),
      ecg,
      h('div', { class: 'vitals-chips' }, ...chips))));
}
