// Helpers for LIVE views (real cluster data). Same visual grammar as the approved screens.
import { fmt, fmtTime } from '../../domain/format.js';
import { observationLabel, healthLabel } from '../../domain/model.js';
import { viewNode, viewEdge, sv, stat } from '../common.js';

export const LIVE_FILTERS = [['all', '전체'], ['ingress', 'Ingress'], ['egress', 'Egress'], ['cni', 'CNI'], ['dns', 'DNS'], ['storage', 'Storage'], ['control', 'Control'], ['internal', 'Internal']];

export const LIVE_LEGEND = [
  { sample: '', text: '관측 흐름 (Hubble, flows/s)' },
  { sample: 'dashed', text: '선언 관계 (spec/EndpointSlice/PVC)' },
  { sample: 'warn', text: '드롭 일부' },
  { sample: 'bad', text: '드롭 우세' },
  { sample: 'unknown', text: '회색 점선: 미관측' },
  { text: '선 굵기는 같은 계층·같은 단위 안에서만 비교 · flows/s는 요청 수(RPS)가 아님' },
];

export const LIVE_FOOTER = 'LIVE 데이터 · Kubernetes API(조회 전용), Prometheus(kube-prometheus-stack), Hubble Relay 흐름(최근 60초, 응답·중복 관측 제외)을 표시합니다. 흐름 입자는 관측된 방향의 시각화이며 패킷 수·속도가 아닙니다. 수집되지 않는 지표(etcd, L7 요청/지연, NAS I/O)는 미관측으로 표시합니다.';

export const short = (s, n = 26) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
export const flowsOf = (e) => e?.metrics?.flows?.value ?? 0;

/** Sum flows over edges matching predicate; returns a flows/s metric (observation from first edge). */
export function sumFlows(snap, pred) {
  let v = 0, d = 0, obs = null, n = 0;
  for (const e of Object.values(snap.edges)) {
    if (e.evidence !== 'observed' || !pred(e)) continue;
    v += e.metrics.flows?.value ?? 0; d += e.metrics.drops?.value ?? 0; obs ??= e.observation; n++;
  }
  const src = snap.cluster.sources.hubble;
  const observation = src.ok ? 'observed' : obs ?? 'not_observed';
  return {
    flows: { name: 'flows', value: src.ok || n ? round(v) : null, unit: 'flows/s', source: 'Hubble', observed_at: snap.generated_at, window_seconds: src.window_seconds ?? 60, observation },
    drops: { name: 'drops', value: src.ok || n ? round(d) : null, unit: 'flows/s', source: 'Hubble DROPPED', observed_at: snap.generated_at, window_seconds: src.window_seconds ?? 60, observation },
    count: n,
  };
}
const round = (v) => (v >= 100 ? Math.round(v) : v >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100);

/** A synthetic display edge carrying a flows metric. Absent traffic → no edge (no evidence → no path). */
export function flowEdge(agg, kind, layout) {
  if (!agg || !agg.count || !(agg.flows.value > 0 || agg.drops.value > 0)) return null;
  const d = agg.drops.value, f = agg.flows.value;
  const edge = { kind, evidence: 'observed', health: d > 0 && d >= f ? 'critical' : d > 0 ? 'degraded' : 'healthy', observation: agg.flows.observation, metrics: { flows: agg.flows }, label: '', labelOverride: null };
  return viewEdge(edge, { cat: kind, ...layout });
}

export function declaredEdge(kind, layout) {
  return viewEdge({ kind, evidence: 'declared', health: 'healthy', observation: 'observed', metrics: {}, label: layout.label ?? '', labelOverride: null }, { cat: kind === 'binding' ? 'storage' : kind, style: 'logical', animate: false, w: 1, ...layout });
}

export const node = viewNode;

export function podTraffic(p) {
  return (p.metrics.rx?.value ?? 0) + (p.metrics.tx?.value ?? 0);
}

export function rxtx(e) {
  if (!e.metrics.rx || e.metrics.rx.value === null) return '미관측';
  return `${sv(e.metrics.rx)} / ${sv(e.metrics.tx)}`.replace(' Mb/s /', ' /');
}

const ORDER = ['role', 'roles', 'Node Ready', 'Pressure', 'Phase', 'Status', 'Ready', 'Restarts', 'Workload', 'Workload kind', 'Pods', 'Node', 'Nodes', 'Type', 'Ready endpoints', 'Declared endpoints'];
const HIDE = new Set(['role']);

/** Generic inspector for live entities: attributes + every metric with its observation state. */
export function liveInspector(snap, e, { kicker, actions = [], note, extraRows = [], title } = {}) {
  if (!e) return { kicker: kicker ?? 'N/A', title: 'N/A', health: 'unknown', rows: [], meta: [], metrics: [], source: '', note: '', actions };
  const attrs = Object.entries(e.attrs).filter(([k]) => !HIDE.has(k)).sort(([a], [b]) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const rows = [
    ...attrs.map(([k, v]) => [k, v === undefined || v === null || v === '' ? 'N/A' : String(v)]),
    ...Object.values(e.metrics).map((m) => [labelOf(m.name), fmt(m)]),
    ...extraRows,
  ];
  const windows = [...new Set(Object.values(e.metrics).map((m) => m.window_seconds).filter(Boolean))];
  return {
    kicker: kicker ?? `${e.kind.toUpperCase()} / ${e.namespace ? e.namespace + '/' : ''}${e.name}`,
    title: title ?? (e.kind === 'Pod' || e.kind === 'Workload' ? `${e.namespace} / ${e.name}` : e.name),
    health: e.health,
    rows,
    meta: [
      ['cluster_id', e.cluster_id], ['UID', e.uid ?? 'N/A (집계/예약 identity)'], ['관측 상태', observationLabel(e.observation)],
      ['관측 시각', fmtTime(e.observed_at)], ['집계 창', windows.length ? windows.map((w) => w + 's').join(', ') : 'N/A (상태값)'],
    ],
    metrics: Object.values(e.metrics),
    source: e.source,
    note: note ?? e.note,
    actions,
  };
}

const LABELS = { rx: 'RX', tx: 'TX', cpu: 'CPU', memory: 'Memory', flows: 'Flows (node)', drops: 'Drops', flows_in: 'Flows in', flows_out: 'Flows out', api_requests: 'API requests', api_p99: 'API p99 (non-watch)', api_5xx: 'API 5xx', apf_queue: 'APF queue', queries: 'DNS QPS', p95: 'p95', servfail: 'SERVFAIL', used: 'Used', capacity: 'Capacity', wal_p99: 'WAL fsync p99' };
const labelOf = (n) => LABELS[n] ?? n;

export function navNode(snap, nodeId) {
  return { label: 'Node → ' + (snap.entities[nodeId]?.name ?? nodeId), route: { page: 'node', cluster: snap.cluster.cluster_id, node: nodeId } };
}
export function navNs(snap, ns) {
  return { label: 'Namespace → ' + ns, route: { page: 'namespace', cluster: snap.cluster.cluster_id, ns } };
}

export function liveStamp(snap) {
  const c = snap.cluster;
  const src = Object.entries(c.sources).map(([k, v]) => `${k} ${v.ok ? 'OK' : 'FAIL'}`).join(' · ');
  return `LIVE · ${c.cluster_id} · 수집 ${fmtTime(c.observed_at)} (15s 주기) · ${src}`;
}

export function hcls(h) {
  return { critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[h] || '';
}

export function liveSignals(list) {
  return list.map((sg) => ({ cells: [{ text: healthLabel(sg.health), cls: hcls(sg.health) }, { text: sg.target }, { text: sg.text }] }));
}

export { stat, sv, fmt };
