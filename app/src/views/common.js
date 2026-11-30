// Shared view-model helpers. Views turn a snapshot into a declarative page model; components render it.
import { fmt, valueText, isLive, maxMetric, fmtTime } from '../domain/format.js';
import { statusClass, healthLabel, observationLabel, evidenceLabel, worstHealth } from '../domain/model.js';

export const LOGICAL_KINDS = new Set(['storage', 'binding', 'ownership', 'logical']);
const TRAFFIC_KEYS = ['requests', 'throughput', 'queries'];
const KIND_MAX_WIDTH = { ingress: 5, egress: 4, cni: 3, dns: 2.5, control: 3, etcd: 3, internal: 2.5, cross_namespace: 2.5 };

export function trafficMetric(edge) {
  for (const k of TRAFFIC_KEYS) if (edge?.metrics?.[k]) return edge.metrics[k];
  return null;
}

/**
 * Display state of an edge: '' | warn | bad | off | unknown.
 * off  = observed and value 0 (no traffic) — never used for missing data.
 * unknown = stale / not observed / inferred-without-observation.
 */
export function edgeState(edge) {
  if (!edge) return 'unknown';
  if (edge.health === 'critical') return 'bad';
  if (edge.health === 'degraded') return 'warn';
  if (edge.health === 'unknown' || edge.observation !== 'observed') return 'unknown';
  const m = trafficMetric(edge);
  if (m && isLive(m) && m.value === 0) return 'off';
  return '';
}

export function edgeLabel(edge) {
  if (!edge) return '';
  if (edge.labelOverride) return edge.labelOverride;
  const m = trafficMetric(edge);
  if (m) return fmt(m);
  return edge.label || '';
}

/** Particles only for observed communication that is currently flowing (or visibly failing). */
export function animates(edge, state, cat) {
  if (!edge || LOGICAL_KINDS.has(cat) || LOGICAL_KINDS.has(edge.kind)) return false;
  if (edge.evidence !== 'observed') return false;
  return state === '' || state === 'warn' || state === 'bad';
}

/**
 * Assign stroke widths: edges with a traffic metric are scaled only against edges of the same
 * category AND unit within the same view (never across RPS/QPS/Mb/s). Others keep the layout width.
 */
export function scaleWidths(viewEdges) {
  const groups = new Map();
  for (const ve of viewEdges) {
    const m = ve.metric;
    if (!m || typeof m.value !== 'number') continue;
    const key = ve.cat + '|' + m.unit;
    groups.set(key, Math.max(groups.get(key) || 0, m.value));
  }
  for (const ve of viewEdges) {
    const m = ve.metric;
    if (ve.state === 'off') { ve.width = 1; continue; }
    if (!m || typeof m.value !== 'number') { ve.width = ve.width ?? 2; continue; }
    const max = groups.get(ve.cat + '|' + m.unit);
    const hi = KIND_MAX_WIDTH[ve.cat] ?? 3;
    ve.width = max > 0 ? +(1.5 + (hi - 1.5) * Math.sqrt(m.value / max)).toFixed(2) : 1;
  }
  return viewEdges;
}

/** Build a renderable edge from an entity edge (or aggregate) + layout. */
export function viewEdge(edge, layout) {
  const state = layout.state ?? edgeState(edge);
  const cat = layout.cat ?? edge?.kind;
  return {
    id: layout.id ?? edge?.id,
    a: layout.a ?? edge?.source_id,
    b: layout.b ?? edge?.destination_id,
    d: layout.d,
    cat,
    kind: edge?.kind ?? cat,
    evidence: edge?.evidence ?? 'declared',
    state,
    metric: layout.metric !== undefined ? layout.metric : trafficMetric(edge),
    width: layout.w,
    label: layout.label !== undefined ? layout.label : edgeLabel(edge),
    lx: layout.lx ?? 0,
    ly: layout.ly ?? 0,
    animate: layout.animate ?? animates(edge, state, cat),
    style: layout.style ?? (LOGICAL_KINDS.has(cat) || LOGICAL_KINDS.has(edge?.kind) ? 'logical' : cat === 'dns' ? 'dns' : ''),
  };
}

/** Aggregate several entity edges into one display edge (same unit only). */
export function aggregateEdge(edges, id, kind) {
  const list = edges.filter(Boolean);
  const ms = list.map(trafficMetric).filter(Boolean);
  let metric = null;
  if (ms.length) {
    const vals = ms.map((m) => m.value);
    metric = { ...ms[0], value: vals.every((v) => typeof v === 'number') ? vals.reduce((a, v) => a + v, 0) : null, observation: ms.some((m) => m.observation === 'stale') ? 'stale' : ms[0].observation };
  }
  return {
    id, kind, evidence: list[0]?.evidence ?? 'observed',
    source_id: list[0]?.source_id, destination_id: id,
    health: worstHealth(list.map((e) => e.health)),
    observation: list.some((e) => e.observation === 'stale') ? 'stale' : list[0]?.observation ?? 'not_observed',
    metrics: metric ? { requests: metric } : {},
    labelOverride: list.find((e) => e.labelOverride)?.labelOverride ?? null,
    label: '',
  };
}

/** Short subtitle value: no "(stale)" decoration, the box style + suffix shows staleness. */
export function sv(m, opts) {
  if (!m) return '미관측';
  if (m.observation === 'not_observed') return '미관측';
  if (m.observation === 'not_supported') return '미지원';
  return valueText(m, opts) ?? 'N/A';
}

export function staleSuffix(entity) {
  return entity?.observation === 'stale' ? ' · stale' : '';
}

export function viewNode(entity, layout) {
  const health = layout.health ?? entity?.health ?? 'unknown';
  return {
    id: layout.id ?? entity.id,
    entityId: entity?.id ?? null,
    x: layout.x, y: layout.y, w: layout.w, h: layout.h,
    name: layout.name ?? entity?.name,
    sub: layout.sub ?? '',
    status: statusClass(health),
    health,
    observation: layout.observation ?? entity?.observation ?? 'not_observed',
  };
}

export function stat(label, value, desc, { health, metric } = {}) {
  let cls = '';
  if (health) cls = { critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[health] || '';
  else if (metric && metric.observation !== 'observed') cls = 'status-unknown';
  return { label, value, desc, cls, metric: metric ?? null };
}

export function healthStat(label, health, desc) {
  return stat(label, healthLabel(health), desc, { health });
}

export function worstOf(metrics, name) {
  return maxMetric(metrics.filter(Boolean), name);
}

// ---------------------------------------------------------------- Inspector

const stl = (...ms) => (ms.some((m) => m?.observation === 'stale') ? ' (stale)' : '');
const pct = (e, a, b) => `${sv(e.metrics[a])} / ${sv(e.metrics[b])}` + stl(e.metrics[a], e.metrics[b]);

/** Inspector model for an entity, identical in every view (A07 consistency). */
export function inspectorFor(snap, entity, { kicker, extraRows = [], actions = [], note, sub, title } = {}) {
  const e = entity;
  const L = snap.cluster.leaders;
  let rows = [];
  if (e.kind === 'Node' && e.attrs.role === 'control-plane') {
    rows = [
      ['API RPS', fmt(e.metrics.api_requests)],
      ['API write p99', fmt(e.metrics.api_write_p99)],
      ['CPU / Memory', pct(e, 'cpu', 'memory')],
      ['Scheduler', L.scheduler === e.id ? 'LEADER' : 'standby'],
      ['Controller', L.controller === e.id ? 'LEADER' : 'standby'],
      ['APF queue', fmt(e.metrics.apf_queue)],
    ];
    note ??= 'API Server는 active-active이며 단일 리더가 없습니다. Scheduler·Controller Manager·etcd 리더는 서로 독립입니다.';
  } else if (e.kind === 'EtcdMember') {
    rows = [
      ['Raft role', L.etcd === e.id ? 'LEADER' : 'FOLLOWER'],
      ['Quorum', e.attrs.Quorum],
      ['WAL fsync p99', fmt(e.metrics.wal_p99)],
      ['Backend commit p99', fmt(e.metrics.commit_p99)],
      ['Pending proposals', fmt(e.metrics.proposals_pending)],
      ['DB / quota', e.attrs['DB / quota']],
    ];
    note ??= '리더가 있다고 반드시 정상인 것은 아닙니다. quorum, 디스크, peer RTT도 확인합니다.';
  } else if (e.kind === 'Node') {
    rows = [
      ['Node Ready', e.attrs['Node Ready']],
      ['Agent state', e.attrs['Agent state']],
      ['Policy / datapath drop', fmt(e.metrics.drop)],
      ['Inter-node RTT', e.metrics.rtt.value === null && e.attrs['Inter-node RTT'] ? e.attrs['Inter-node RTT'] : fmt(e.metrics.rtt)],
      ['RX / TX', `${sv(e.metrics.rx)} / ${sv(e.metrics.tx)}`.replace(' Mb/s /', ' /') + stl(e.metrics.rx)],
      ['CPU / Memory', pct(e, 'cpu', 'memory')],
    ];
    note ??= 'Node Ready와 CNI 데이터패스 상태를 독립적으로 판정합니다.';
  } else if (e.id === 'dns') {
    const pods = Object.values(snap.entities).filter((p) => p.kind === 'Pod' && typeof p.metrics.dns.value === 'number');
    const top = pods.sort((a, b) => b.metrics.dns.value - a.metrics.dns.value)[0];
    rows = [
      ['DNS QPS', fmt(e.metrics.queries)],
      ['p95', fmt(e.metrics.p95)],
      ['SERVFAIL', fmt(e.metrics.servfail)],
      ['Top client (flow)', top ? `${top.namespace} / ${top.name} · ${sv(top.metrics.dns)}` : 'N/A'],
      ['Replicas', e.attrs.Replicas],
    ];
  } else if (e.kind === 'Pod') {
    rows = [
      ['Endpoint', e.attrs.Endpoint],
      ['Ingress RPS', fmt(e.metrics.requests)],
      ['p95', fmt(e.metrics.p95)],
      ['5xx', fmt(e.metrics.err5xx)],
      ['Probe', e.attrs.Probe],
      ['DNS', fmt(e.metrics.dns)],
      ['CPU / Memory', `${sv(e.metrics.cpu)} / ${sv(e.metrics.memory)}` + stl(e.metrics.cpu)],
      ['RX / TX', `${sv(e.metrics.rx)} / ${sv(e.metrics.tx)}` + stl(e.metrics.rx)],
      ['Node', snap.entities[e.refs.node]?.name ?? 'N/A'],
    ];
    note ??= 'EndpointSlice Ready는 실제 접근 성공을 보장하지 않습니다. 요청량·지연은 L7 계측으로 별도 측정합니다.';
  } else if (e.kind === 'Service') {
    title ??= 'Service / EndpointSlice';
    rows = [
      ['Service', `${e.namespace} / ${e.name}`],
      ['Namespace', e.namespace],
      ['Ready endpoints', `${e.attrs['Ready endpoints']} / ${e.attrs['Declared endpoints']}`],
      ['RPS', fmt(e.metrics.requests)],
    ];
    note ??= 'EndpointSlice는 상태와 연결 관계를 제공하며 실제 요청량과 지연은 별도 측정합니다.';
  } else if (e.kind === 'Gateway') {
    rows = [
      ['Ingress RPS', fmt(e.metrics.requests)],
      ['Service p95', fmt(e.metrics.p95)],
      ['Route', e.attrs.Route],
      ['Protocol', e.attrs.Protocol],
    ];
    note ??= 'p95는 Gateway histogram을 합산 후 계산한 값입니다(개별 p95 평균 아님).';
  } else if (e.kind === 'VIP' || e.kind === 'External') {
    rows = Object.entries(e.attrs).map(([k, v]) => [k, String(v)]);
    if (e.metrics.throughput) rows.splice(1, 0, ['Traffic', fmt(e.metrics.throughput)]);
    note ??= '외부 장비의 실제 경로는 Kubernetes API만으로 확인할 수 없습니다.';
  } else {
    rows = Object.entries(e.attrs).map(([k, v]) => [k, String(v)]);
    for (const m of Object.values(e.metrics)) rows.push([m.name, fmt(m)]);
  }
  rows = rows.concat(extraRows);
  if (e.observation === 'stale') rows.unshift(['데이터 상태', 'STALE · 마지막 수집값 (속성 포함)']);
  const windows = [...new Set(Object.values(e.metrics).map((m) => m.window_seconds))];
  return {
    kicker: kicker ?? `${e.kind.toUpperCase()} / ${e.id}`,
    title: title ?? (e.kind === 'Pod' ? `${e.namespace} / ${e.name}` : e.name),
    health: e.health,
    sub: sub ?? null,
    rows,
    meta: [
      ['cluster_id', e.cluster_id],
      ['UID', e.uid ?? 'N/A (클러스터 외부/비객체)'],
      ['관측 상태', observationLabel(e.observation)],
      ['관측 시각', fmtTime(e.observed_at)],
      ['집계 창', windows.length ? windows.map((w) => w + 's').join(', ') : 'N/A'],
    ],
    metrics: Object.values(e.metrics),
    source: e.source,
    note: note ?? e.note,
    actions,
  };
}

/** Inspector for a synthetic/aggregate node (no single backing entity). */
export function inspectorStatic({ kicker, title, health, sub, rows = [], source, note, actions = [], meta = [] }) {
  return { kicker, title, health, sub, rows, meta, metrics: [], source, note, actions };
}

export function edgeInspector(snap, edge) {
  return {
    kicker: `EDGE / ${edge.kind}`,
    title: `${snap.entities[edge.source_id]?.name ?? edge.source_id} → ${snap.entities[edge.destination_id]?.name ?? edge.destination_id}`,
    health: edge.health,
    rows: [['Evidence', evidenceLabel(edge.evidence)], ['Traffic', trafficMetric(edge) ? fmt(trafficMetric(edge)) : 'N/A (관계)']],
    meta: [['cluster_id', edge.cluster_id], ['관측 상태', observationLabel(edge.observation)], ['관측 시각', fmtTime(edge.observed_at)]],
    metrics: Object.values(edge.metrics),
    source: edge.source,
    note: '',
    actions: [],
  };
}

export function navNode(snap, nodeId) {
  const n = snap.entities[nodeId];
  return { label: 'Node → ' + (n?.name ?? nodeId), route: { page: 'node', cluster: snap.cluster.cluster_id, node: nodeId } };
}
export function navNs(snap, ns) {
  return { label: 'Namespace → ' + ns, route: { page: 'namespace', cluster: snap.cluster.cluster_id, ns } };
}

export function signalRows(list) {
  return list.map((sg) => ({ cells: [{ text: healthLabel(sg.health), cls: { critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[sg.health] || '' }, { text: sg.target }, { text: sg.text }] }));
}

export function dataStamp(snap) {
  const c = snap.cluster;
  return `DEMO 데이터 · ${c.cluster_id} · 관측 ${fmtTime(c.observed_at)} · 집계 60s · Collector ${c.collector_state === 'connected' ? 'connected (demo)' : 'disconnected'}`;
}
