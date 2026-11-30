import { h } from '../util/dom.js';
import { healthLabel, observationLabel } from '../domain/model.js';
import { fmt, fmtTime } from '../domain/format.js';

const hcls = (hh) => ({ critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[hh] || '');

export function renderInspector(el, model, { onNavigate }) {
  const kv = ([k, v]) => h('div', { class: 'kv' }, h('span', { text: k }), h('b', { text: String(v) }));
  el.replaceChildren(...[
    h('small', { text: model.kicker }),
    h('h2', { text: model.title }),
    h('b', { class: hcls(model.health), text: healthLabel(model.health), 'data-testid': 'inspector-health' }),
    model.sub ? h('div', { class: 'muted sub', text: model.sub }) : null,
    ...model.rows.map(kv),
    h('h3', { text: '수집 출처' }),
    h('div', { class: 'muted', text: model.source || '설계 예시' }),
    model.note ? h('div', { class: 'notice', text: model.note }) : null,
    model.meta?.length ? h('div', { class: 'meta' }, h('h3', { text: '관측 메타' }), ...model.meta.map(kv)) : null,
    model.metrics?.length
      ? h('details', {},
        h('summary', { text: `지표 상세 (${model.metrics.length}) · 단위/집계 창/관측 상태` }),
        h('table', {},
          h('thead', {}, h('tr', {}, ...['metric', '값', '창', '상태'].map((t) => h('th', { text: t })))),
          h('tbody', {}, ...model.metrics.map((m) => h('tr', { title: `source: ${m.source} · observed_at: ${fmtTime(m.observed_at)}` },
            h('td', { text: m.name }), h('td', { text: fmt(m) }), h('td', { text: m.window_seconds + 's' }), h('td', { text: observationLabel(m.observation) })))),
        ))
      : null,
    model.actions?.length
      ? h('div', { class: 'detail-actions' }, ...model.actions.map((a) => h('button', { type: 'button', text: a.label, onclick: () => onNavigate(a.route) })))
      : null,
  ].filter(Boolean));
}
