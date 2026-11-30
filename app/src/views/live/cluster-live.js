// LIVE Cluster Overview — same zones/KPI/legend as approved v0.1, laid out for the real node count.
import { fmt, maxMetric, sumMetrics } from '../../domain/format.js';
import { sv } from '../common.js';
import { worstHealth } from '../../domain/model.js';
import { scaleWidths, healthStat, stat } from '../common.js';
import {
  LIVE_FILTERS, LIVE_LEGEND, LIVE_FOOTER, node, flowEdge, declaredEdge, sumFlows, liveInspector, navNode, navNs,
  liveStamp, liveSignals, short, podTraffic, rxtx, hcls,
} from './common.js';

export function gatewayPods(snap) {
  const E = snap.entities;
  const gw = Object.values(E).find((e) => e.kind === 'Gateway');
  const addr = gw?.attrs.Address;
  const lb = Object.values(E).find((e) => e.kind === 'Service' && addr && e.attrs['LB address'] && e.attrs['LB address'].split(', ').includes(addr));
  return { gw, lb, pods: new Set(lb?.refs.pods ?? []) };
}

export function clusterLive(snap) {
  const E = snap.entities;
  const c = snap.cluster;
  const all = Object.values(E);
  const nodesAll = all.filter((e) => e.kind === 'Node');
  const cps = nodesAll.filter((n) => n.attrs.role === 'control-plane').sort((a, b) => a.name.localeCompare(b.name));
  const workers = nodesAll.filter((n) => n.attrs.role !== 'control-plane').sort((a, b) => a.name.localeCompare(b.name));
  const podNode = (id) => E[id]?.refs?.node;
  const dnsPods = new Set(E.dns.refs.pods);
  const { gw, lb, pods: gwPods } = gatewayPods(snap);
  const gwWorkload = gwPods.size ? E[E[[...gwPods][0]].refs.workload] : null;
  const routes = all.filter((e) => e.kind === 'HTTPRoute');
  const svcs = all.filter((e) => e.kind === 'Service');

  const nodes = [];
  const edges = [];
  const zones = [];
  const W = 1240;

  // ---- top row
  const apiAgg = sumMetrics(cps.map((n) => n.metrics.api_requests).filter(Boolean), 'api');
  const ingressAgg = sumFlows(snap, (e) => gwPods.has(e.destination_id) && !gwPods.has(e.source_id) && !E[e.source_id]?.namespace);
  nodes.push(node(E.world, { id: 'world-in', x: 30, y: 28, w: 170, h: 58, name: 'External clients', sub: 'World / remote · flows 관측' }));
  nodes.push(node(null, { id: 'apiep', x: 300, y: 28, w: 170, h: 58, name: 'API endpoint / L4', sub: `TCP 6443 · ${sv(apiAgg).replace('RPS', 'req/s')}`, health: worstHealth(cps.map((n) => n.health)), observation: 'observed' }));
  nodes.push(node(gw ?? null, { id: 'gwvip', x: 755, y: 28, w: 190, h: 58, name: 'Gateway VIP / L4', sub: gw ? `${gw.attrs.Address} · HTTP/HTTPS` : 'Gateway 없음', health: gw ? undefined : 'unknown', observation: gw ? undefined : 'not_observed' }));
  nodes.push(node(E.world, { id: 'world-out', x: 1040, y: 28, w: 170, h: 58, name: 'External services', sub: 'Egress destination (world)' }));

  // ---- control plane / etcd
  zones.push({ x: 20, y: 118, w: 640, h: 240, title: 'CONTROL PLANE / ETCD' });
  const n = Math.max(1, cps.length);
  const cw = Math.min(180, (590 - (n - 1) * 25) / n);
  cps.forEach((cp, i) => {
    const x = 45 + i * (cw + 25);
    const roles = [cp.attrs['Scheduler lease'] === 'LEADER' ? 'Scheduler' : null, cp.attrs['Controller lease'] === 'LEADER' ? 'Controller' : null].filter(Boolean);
    nodes.push(node(cp, { id: cp.id, x, y: 151, w: cw, h: 76, name: cp.name, sub: `API ${sv(cp.metrics.api_requests).replace(' RPS', ' req/s')} · ${roles.length ? roles.map((r) => r.slice(0, 5)).join('+') + ' LEADER' : 'standby'}` }));
    const cx = Math.round(x + cw / 2);
    edges.push(flowLike(cp.metrics.api_requests, 'control', { id: 'apiep-' + cp.id, a: 'apiep', b: cp.id, d: `M385 86 V112 H${cx} V151`, lx: 0, ly: 0, label: '' }, cp.health));
    edges.push(declaredEdge('control', { id: `${cp.id}-etcd`, a: cp.id, b: 'etcd', d: `M${cx} 227 V267`, label: '' }));
  });
  nodes.push(node(E.etcd, { id: 'etcd', x: 45, y: 267, w: 590, h: 60, name: 'etcd · 지표 미수집', sub: 'Prometheus 수집 대상 없음 · Raft 리더/quorum/WAL 판정 불가 (정상으로 간주하지 않음)' }));

  // ---- service / dns
  zones.push({ x: 735, y: 118, w: 490, h: 240, title: 'SERVICE / DNS' });
  const readyEp = svcs.reduce((a, s) => a + (s.attrs['Ready endpoints'] || 0), 0);
  const totalEp = svcs.reduce((a, s) => a + (s.attrs['Declared endpoints'] || 0), 0);
  const svcHealth = worstHealth(svcs.map((s) => (s.health === 'degraded' && s.attrs['Declared endpoints'] === 0 ? 'healthy' : s.health)));
  nodes.push(node(gwWorkload, { id: 'gateway', x: 755, y: 151, w: 190, h: 70, name: 'Gateway / ' + short(gwWorkload?.name ?? 'N/A', 12), sub: `${gwPods.size} pod · ${sv(ingressAgg.flows)}`, health: gwWorkload ? undefined : 'unknown', observation: gwWorkload ? undefined : 'not_observed' }));
  nodes.push(node(E.dns, { id: 'dns', x: 1030, y: 151, w: 180, h: 70, name: 'CoreDNS', sub: `${E.dns.attrs.Replicas.split(' ')[0]} replicas · ${sv(E.dns.metrics.queries)}` }));
  nodes.push(node(null, { id: 'service', x: 755, y: 275, w: 190, h: 58, name: 'Service / EndpointSlice', sub: `${readyEp} / ${totalEp} Ready · ${svcs.length} svc`, health: svcHealth, observation: 'observed' }));
  const accepted = routes.filter((r) => r.attrs.Accepted === 'True').length;
  nodes.push(node(null, { id: 'routes', x: 1030, y: 275, w: 180, h: 58, name: 'HTTPRoute', sub: `${accepted} / ${routes.length} Accepted`, health: accepted === routes.length ? 'healthy' : 'degraded', observation: 'observed' }));
  edges.push(flowEdge(ingressAgg, 'ingress', { id: 'gwvip-gateway', a: 'gwvip', b: 'gateway', d: 'M850 86 V151', lx: 860, ly: 120 }));
  edges.push(flowEdge(sumFlows(snap, (e) => (e.kind === 'ingress' || !E[e.source_id]?.namespace) && gwPods.has(e.destination_id) && E[e.source_id]?.id === 'world'), 'ingress', { id: 'world-gwvip', a: 'world-in', b: 'gwvip', d: 'M200 70 H235 V99 H725 V70 H755', lx: 600, ly: 94 }));
  edges.push(flowEdge(sumFlows(snap, (e) => gwPods.has(e.source_id) && E[e.destination_id]?.kind === 'Pod'), 'ingress', { id: 'gateway-service', a: 'gateway', b: 'service', d: 'M850 221 V275', lx: 860, ly: 252 }));
  edges.push(declaredEdge('ownership', { id: 'routes-gateway', a: 'routes', b: 'gateway', d: 'M1030 300 H990 V190 H945', label: 'parentRef', lx: 960, ly: 296 }));

  // ---- nodes (workers + infra)
  const nodesTop = 390;
  const perRow = Math.min(5, Math.max(1, workers.length));
  const zw = (1190 - (perRow - 1) * 20) / perRow;
  const zh = 203;
  const rows = Math.ceil(workers.length / perRow) || 1;
  const cross = new Map(); // "a|b" → flows between nodes (pod-level + host)
  for (const e of Object.values(snap.edges)) {
    if (e.evidence !== 'observed') continue;
    const na = E[e.source_id]?.kind === 'Node' ? e.source_id : podNode(e.source_id);
    const nb = E[e.destination_id]?.kind === 'Node' ? e.destination_id : podNode(e.destination_id);
    if (!na || !nb || na === nb) continue;
    const k = [na, nb].sort().join('|');
    const cur = cross.get(k) || { f: 0, d: 0, obs: e.observation };
    cur.f += e.metrics.flows?.value ?? 0; cur.d += e.metrics.drops?.value ?? 0;
    cross.set(k, cur);
  }
  workers.forEach((w, i) => {
    const r = Math.floor(i / perRow), col = i % perRow;
    const x = 25 + col * (zw + 20), y = nodesTop + r * (zh + 22);
    zones.push({ x, y, w: zw, h: zh, title: w.attrs.role === 'infra' ? `INFRA / ${short(w.name, 18)}` : `NODE / ${short(w.name, 18)}` });
    const bx = x + 12, bw = zw - 24, by = y + 26;
    nodes.push(node(w, { id: w.id, x: bx, y: by, w: bw, h: 58, name: short(w.name, 20) + ' / CNI', sub: `${w.attrs['Node Ready'] === 'True' ? 'Ready' : 'NotReady'} · CPU ${sv(w.metrics.cpu)} · drop ${sv(w.metrics.drops).replace(' flows/s', '/s')}` }));
    const pods = w.refs.pods.map((id) => E[id]).filter((p) => p.attrs.Phase === 'Running').sort((a, b) => rankPod(b) - rankPod(a));
    pods.slice(0, 2).forEach((p, j) => {
      nodes.push(node(p, { id: p.id, x: bx + 10, y: by + 72 + j * 46, w: bw - 20, h: 40, name: short(`${p.namespace}/${p.name.replace(/-[a-z0-9]{8,10}-[a-z0-9]{5}$/, '')}`, Math.floor((bw - 40) / 7.6)), sub: '' }));
      edges.push(declaredEdge('ownership', { id: `${w.id}-${p.id}`, a: w.id, b: p.id, d: `M${bx + 18} ${by + 58} V${by + 92 + j * 46} H${bx + 10}`, label: '', style: 'logical', cat: 'cni' }));
    });
    const rest = pods.length - 2;
    nodes.push(node(null, { id: 'more-' + w.id, x: bx + 10, y: by + 164, w: bw - 20, h: 24, name: `+${Math.max(0, rest)} · 전체 ${pods.length} Pods →`, health: 'healthy', observation: 'observed' }));

    const cx = Math.round(bx + bw / 2);
    // gateway → pods on this node (ingress)
    edges.push(flowEdge(sumFlows(snap, (e) => gwPods.has(e.source_id) && podNode(e.destination_id) === w.id), 'ingress',
      { id: `gateway-${w.id}`, a: 'gateway', b: w.id, d: `M800 221 V${nodesTop - 30} H${cx - 30} V${by}`, lx: cx - 26, ly: by - 4 - 0 }));
    // pods on this node (and its host) → CoreDNS
    edges.push(flowEdge(sumFlows(snap, (e) => dnsPods.has(e.destination_id) && (podNode(e.source_id) === w.id || e.source_id === w.id)), 'dns',
      { id: `${w.id}-dns`, a: w.id, b: 'dns', d: `M${cx} ${by} V${nodesTop - 18} H1130 V221`, lx: cx + 4, ly: nodesTop - 20 }));
    // pods on this node → world (egress)
    edges.push(flowEdge(sumFlows(snap, (e) => e.destination_id === 'world' && (podNode(e.source_id) === w.id || e.source_id === w.id)), 'egress',
      { id: `${w.id}-world`, a: w.id, b: 'world-out', d: `M${cx + 30} ${by} V${nodesTop - 8} H1231 V57 H1210`, lx: cx + 34, ly: nodesTop - 10 }));
    // cross-node flows to the next node zone in the same row
    const next = workers[i + 1];
    if (next && Math.floor((i + 1) / perRow) === r) {
      const v = cross.get([w.id, next.id].sort().join('|'));
      if (v && (v.f || v.d)) {
        const m = { name: 'flows', value: Math.round(v.f * 100) / 100, unit: 'flows/s', source: 'Hubble', observed_at: snap.generated_at, window_seconds: 60, observation: v.obs };
        edges.push(flowEdge({ count: 1, flows: m, drops: { ...m, value: v.d } }, 'cni', { id: `${w.id}~${next.id}`, a: w.id, b: next.id, d: `M${bx + bw} ${by + 29} H${bx + bw + 24}`, lx: bx + bw - 6, ly: by + 22 }));
      }
    }
  });

  // ---- storage
  const sy = nodesTop + rows * (zh + 22) + 26;
  zones.push({ x: 25, y: sy - 28, w: 1190, h: 92, title: 'STORAGE DEPENDENCIES · 선언 관계 · I/O 미수집' });
  const pvcs = all.filter((e) => e.kind === 'PersistentVolumeClaim');
  const bound = pvcs.filter((p) => p.attrs.Phase === 'Bound').length;
  nodes.push(node(null, { id: 'pvcs', x: 45, y: sy, w: 220, h: 50, name: `PVC ${bound} / ${pvcs.length} Bound`, sub: `Pending/Lost ${pvcs.length - bound}`, health: bound === pvcs.length ? 'healthy' : 'degraded', observation: 'observed' }));
  const scs = all.filter((e) => e.kind === 'StorageClass').slice(0, 4);
  scs.forEach((sc, i) => {
    const mine = pvcs.filter((p) => p.attrs.StorageClass === sc.name);
    const vals = mine.map((p) => p.metrics.used).filter((m) => m.value !== null);
    const shared = mine.some((p) => p.attrs['Usage scope']?.startsWith('shared'));
    // shared filesystems (NFS) report the same FS-wide value per PVC → never summed
    const usedTxt = !vals.length ? '미관측' : shared ? `공유FS ${sv(maxMetric(vals, 'used'))}` : sv(sumMetrics(vals, 'used'));
    const x = 330 + i * 225;
    nodes.push(node(sc, { id: sc.id, x, y: sy, w: 205, h: 50, name: short(sc.name, 22), sub: `SC · PVC ${mine.length} · ${usedTxt}` }));
    edges.push(declaredEdge('binding', { id: 'pvcs-' + sc.id, a: 'pvcs', b: sc.id, d: `M265 ${sy + 25} H${x}`, label: i === 0 ? 'class' : '', lx: 280, ly: sy + 18 }));
  });
  const H = sy + 80;

  // ---- KPI (same six tiles as v0.1, real sources)
  const drop = maxMetric(workers.concat(cps).map((w) => w.metrics.drops), 'worst_drop');
  const notObs = (name, unit, why) => ({ name, value: null, unit, source: why, observed_at: snap.generated_at, window_seconds: 300, observation: 'not_observed' });
  const stats = [
    healthStat('Cluster health', c.health, c.sources.kubernetes.ok ? `Node ${nodesAll.filter((x) => x.health === 'healthy').length}/${nodesAll.length} · 문제 Pod ${c.totals.badPods}` : 'Kubernetes API 연결 실패'),
    stat('Gateway ingress', fmt(ingressAgg.flows), 'Hubble 관측 · flows/s (RPS 아님)', { metric: ingressAgg.flows }),
    stat('Service p95', fmt(notObs('p95', 'ms', 'L7 계측 없음')), 'L7 지연 계측 없음', { metric: notObs('p95', 'ms', '') }),
    stat('Worst node drop', fmt(drop), 'Hubble DROPPED · 최댓값', { metric: drop }),
    stat('DNS load', fmt(E.dns.metrics.queries), 'CoreDNS 처리량', { metric: E.dns.metrics.queries }),
    stat('etcd WAL p99', fmt(E.etcd.metrics.wal_p99), 'Prometheus 수집 대상 없음', { metric: E.etcd.metrics.wal_p99 }),
  ];

  const inspect = (id) => {
    if (E[id] && id !== 'etcd') {
      const e = E[id];
      const actions = [];
      if (e.kind === 'Node') actions.push(navNode(snap, e.id));
      if (e.kind === 'Pod') actions.push(navNode(snap, e.refs.node), navNs(snap, e.namespace));
      if (e.kind === 'StorageClass') { /* cluster scoped */ }
      return liveInspector(snap, e, { actions });
    }
    if (id === 'etcd') return liveInspector(snap, E.etcd, { kicker: 'ETCD / cluster' });
    if (id === 'world-in' || id === 'world-out') return liveInspector(snap, E.world, { kicker: 'EDGE / world', extraRows: [['Gateway ingress (world)', fmt(sumFlows(snap, (e) => e.source_id === 'world').flows)], ['Egress to world', fmt(sumFlows(snap, (e) => e.destination_id === 'world').flows)]] });
    if (id === 'gwvip') return gw ? liveInspector(snap, gw, { kicker: 'EDGE / gateway', extraRows: lb ? [['LB Service', `${lb.namespace}/${lb.name}`]] : [] }) : liveInspector(snap, null);
    if (id === 'gateway') return gwWorkload ? liveInspector(snap, gwWorkload, { kicker: 'SERVICE / gateway', actions: [navNs(snap, gwWorkload.namespace)], extraRows: [['Ingress flows', fmt(ingressAgg.flows)]] }) : liveInspector(snap, null);
    if (id === 'dns') return liveInspector(snap, E.dns, { actions: [navNs(snap, 'kube-system')] });
    if (id === 'apiep') return { kicker: 'EDGE / apiserver', title: 'API endpoint / L4', health: worstHealth(cps.map((x) => x.health)), rows: cps.map((x) => [x.name, `${fmt(x.metrics.api_requests)} · p99 ${fmt(x.metrics.api_p99)} · ${x.attrs['apiserver up']}`]), meta: [['cluster_id', c.cluster_id]], metrics: [], source: 'apiserver_request_total / up{job=apiserver}', note: 'API Server는 active-active이며 단일 리더가 없습니다. 외부 L4(VIP) 경로는 관측하지 않습니다.', actions: cps.map((x) => navNode(snap, x.id)) };
    if (id === 'service') {
      const bad = svcs.filter((s) => s.health !== 'healthy').slice(0, 8);
      return { kicker: 'SERVICE / all', title: 'Service / EndpointSlice', health: svcHealth, rows: [['Services', String(svcs.length)], ['Ready endpoints', `${readyEp} / ${totalEp}`], ...bad.map((s) => [`${s.namespace}/${s.name}`, `${s.attrs['Ready endpoints']}/${s.attrs['Declared endpoints']} ready`])], meta: [['cluster_id', c.cluster_id]], metrics: [], source: 'Kubernetes API (EndpointSlice)', note: 'Endpoint 0개인 selector 없는 Service는 수동 관리 대상이므로 판정에서 제외합니다.', actions: [] };
    }
    if (id === 'routes') return { kicker: 'GATEWAY / routes', title: 'HTTPRoute', health: accepted === routes.length ? 'healthy' : 'degraded', rows: routes.slice(0, 14).map((r) => [`${r.namespace}/${r.name}`, `${r.attrs.Hostnames} · ${r.attrs.Accepted === 'True' ? 'Accepted' : 'NOT accepted'}`]), meta: [['cluster_id', c.cluster_id]], metrics: [], source: 'Gateway API', note: '', actions: [] };
    if (id === 'pvcs') return { kicker: 'STORAGE / pvc', title: 'PersistentVolumeClaims', health: bound === pvcs.length ? 'healthy' : 'degraded', rows: pvcs.slice().sort((a, b) => (b.metrics.used.value ?? -1) - (a.metrics.used.value ?? -1)).slice(0, 10).map((p) => [`${p.namespace}/${p.name}`, `${p.attrs.Phase} · ${fmt(p.metrics.used)} / ${p.attrs.Request}`]), meta: [['cluster_id', c.cluster_id]], metrics: [], source: 'Kubernetes API + kubelet volume stats', note: '사용량 상위 10개. IOPS·지연은 수집하지 않습니다.', actions: [] };
    if (id.startsWith('more-')) { const w = E[id.slice(5)]; return liveInspector(snap, w, { kicker: 'NODE / pods', actions: [navNode(snap, w.id)], extraRows: [['Pods on node', String(w.refs.pods.length)]] }); }
    return liveInspector(snap, null);
  };

  // ---- tables
  const wls = all.filter((e) => e.kind === 'Workload').sort((a, b) => rankPod(b) - rankPod(a)).slice(0, 12);
  return {
    page: 'cluster',
    live: true,
    heading: 'Kubernetes Health & Traffic Topology',
    subtitle: 'Cluster overview / Service health / Infrastructure dependency',
    scopeTag: `${c.cluster_id} / ${c.cni} · LIVE`,
    target: null,
    filters: LIVE_FILTERS,
    stats,
    graph: { title: '01 / Cluster live topology', hint: '노드 선택: 상세 지표 · 작은 점: 관측 방향 · 선 굵기: 계층 내 flows/s', viewBox: [W, H], minWidth: 950, zones, nodes, edges: scaleWidths(edges.filter(Boolean)), legend: LIVE_LEGEND },
    defaultSelected: workers[0]?.id ?? cps[0]?.id,
    inspect,
    table: {
      title: '03 / Workload traffic & resources', hint: '문제·흐름·트래픽 상위 12 · hostNetwork는 귀속 불가',
      cols: ['Workload', 'Pods', 'RX/TX Mb/s', 'CPU', 'Memory', 'Flows in/out'],
      rows: wls.map((w) => ({ id: null, cells: [{ text: `${w.namespace} / ${w.name}` }, { text: w.attrs.Pods, cls: hcls(w.health) }, { text: rxtx(w) }, { text: fmt(w.metrics.cpu) }, { text: fmt(w.metrics.memory) }, { text: flowsText(snap, w) }] })),
    },
    signals: { title: '04 / Health signals', hint: '실측 기반 · 미관측 항목 포함', cols: ['상태', '대상', '관측 신호'], rows: liveSignals(snap.signals) },
    stamp: liveStamp(snap),
    footer: LIVE_FOOTER,
  };
}

/** Rank pods for display: problems first, then observed flows, then attributable bytes. */
export function rankPod(p) {
  const bad = p.health === 'critical' ? 1e6 : p.health === 'degraded' ? 1e5 : 0;
  return bad + ((p.metrics.flows_in?.value ?? 0) + (p.metrics.flows_out?.value ?? 0)) * 100 + podTraffic(p);
}

function flowLike(m, kind, layout, health) {
  if (!m || m.value === null) return declaredEdge(kind, layout);
  return flowEdge({ count: 1, flows: m, drops: { ...m, value: 0 } }, kind, layout) ?? declaredEdge(kind, layout);
}

export function flowsText(snap, w) {
  let fi = 0, fo = 0;
  for (const pid of w.refs.pods) { const p = snap.entities[pid]; fi += p.metrics.flows_in?.value ?? 0; fo += p.metrics.flows_out?.value ?? 0; }
  if (!snap.cluster.sources.hubble.ok) return '미관측';
  return `${Math.round(fi * 100) / 100} / ${Math.round(fo * 100) / 100}`;
}
