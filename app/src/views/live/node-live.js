// LIVE Node Overview — worker/infra datapath view and control-plane view from real data.
import { fmt } from '../../domain/format.js';
import { sv } from '../common.js';
import { healthLabel } from '../../domain/model.js';
import { scaleWidths, healthStat, stat } from '../common.js';
import {
  LIVE_FILTERS, LIVE_LEGEND, LIVE_FOOTER, node, flowEdge, declaredEdge, sumFlows, liveInspector, navNode, navNs,
  liveStamp, liveSignals, short, podTraffic, rxtx, hcls,
} from './common.js';
import { gatewayPods, rankPod } from './cluster-live.js';

export function nodeIds(snap) {
  const order = { 'control-plane': 0, worker: 1, infra: 2 };
  return Object.values(snap.entities).filter((e) => e.kind === 'Node').sort((a, b) => order[a.attrs.role] - order[b.attrs.role] || a.name.localeCompare(b.name));
}

function base(snap, n) {
  const c = snap.cluster;
  return {
    page: 'node', live: true,
    heading: 'Node Health & Traffic Topology',
    subtitle: 'Datapath / local workloads / node resources / control-plane',
    scopeTag: `${c.cluster_id} / ${c.cni} · LIVE`,
    target: { label: 'Node', value: n.id, options: nodeIds(snap).map((x) => ({ value: x.id, label: `${x.name} (${x.attrs.role})` })) },
    filters: LIVE_FILTERS,
    stamp: liveStamp(snap),
    footer: LIVE_FOOTER,
  };
}

export function nodeLive(snap, nodeId) {
  const list = nodeIds(snap);
  const n = snap.entities[nodeId]?.kind === 'Node' ? snap.entities[nodeId] : list.find((x) => x.attrs.role === 'worker') ?? list[0];
  return n.attrs.role === 'control-plane' ? cpLive(snap, n) : workerLive(snap, n);
}

function localPods(snap, n) {
  return n.refs.pods.map((id) => snap.entities[id]);
}

function datapathHealth(n) {
  const f = n.metrics.flows?.value ?? 0, d = n.metrics.drops?.value ?? 0;
  if (n.metrics.drops?.observation !== 'observed') return 'unknown';
  const ratio = f + d > 0 ? d / (f + d) : 0;
  return ratio > 0.05 ? 'critical' : ratio > 0.01 ? 'degraded' : 'healthy';
}

function workerLive(snap, w) {
  const E = snap.entities;
  const pods = localPods(snap, w);
  const running = pods.filter((p) => p.attrs.Phase === 'Running').sort((a, b) => rankPod(b) - rankPod(a));
  const onNode = (id) => E[id]?.refs?.node === w.id || id === w.id;
  const local = new Set(pods.map((p) => p.id));
  const { pods: gwPods } = gatewayPods(snap);
  const dnsPods = new Set(E.dns.refs.pods);
  const agent = pods.find((p) => p.namespace === 'kube-system' && /^cilium-(?!envoy|operator)[a-z0-9]{5}$/.test(p.name));
  const dpHealth = agent && agent.health !== 'healthy' ? 'critical' : datapathHealth(w);

  const zones = [{ x: 20, y: 118, w: 800, h: 360, title: `NODE / ${w.name} (${w.attrs.role})` }, { x: 850, y: 118, w: 290, h: 360, title: 'REMOTE / SHARED' }];
  const nodes = [], edges = [];
  const ingress = sumFlows(snap, (e) => gwPods.has(e.source_id) && local.has(e.destination_id));
  nodes.push(node(E.world, { id: 'world-in', x: 55, y: 25, w: 220, h: 60, name: 'External / World', sub: 'Gateway 경유 유입' }));
  nodes.push(node(null, { id: 'gw', x: 320, y: 25, w: 230, h: 60, name: 'Gateway (nginx)', sub: `→ 이 노드 Pod ${sv(ingress.flows)}`, health: 'healthy', observation: 'observed' }));
  edges.push(declaredEdge('ingress', { id: 'world-gw', a: 'world-in', b: 'gw', d: 'M275 55H320', label: '' }));
  nodes.push(node(w, { id: 'nic', x: 70, y: 150, w: 235, h: 65, name: 'NIC (node-exporter)', sub: `RX ${sv(w.metrics.rx)} · TX ${sv(w.metrics.tx)}`, health: w.metrics.rx.observation === 'observed' ? 'healthy' : 'unknown' }));
  nodes.push(node(agent ?? null, { id: 'cni', x: 355, y: 150, w: 400, h: 65, name: `${snap.cluster.cni} / Datapath`, sub: `flows ${sv(w.metrics.flows)} · drop ${sv(w.metrics.drops)}${agent ? ' · agent ' + agent.attrs.Status : ''}`, health: dpHealth, observation: w.metrics.flows.observation }));
  nodes.push(node(w, { id: 'kubelet', x: 70, y: 280, w: 235, h: 70, name: 'kubelet / containerd', sub: `${w.attrs['Node Ready'] === 'True' ? 'Ready' : 'Ready=' + w.attrs['Node Ready']} · ${w.attrs.Kubelet}` }));
  edges.push(flowEdge(ingress, 'ingress', { id: 'gw-cni', a: 'gw', b: 'cni', d: 'M435 85V150', lx: 445, ly: 118 }));
  if (w.metrics.rx.value !== null) edges.push(flowEdge({ count: 1, flows: w.metrics.rx, drops: { ...w.metrics.rx, value: 0 } }, 'cni', { id: 'nic-cni', a: 'nic', b: 'cni', d: 'M305 182H355', label: 'RX/TX', lx: 310, ly: 174 }));

  const shown = running.slice(0, 6);
  shown.forEach((p, i) => {
    const x = 355 + (i % 2) * 205, y = 250 + Math.floor(i / 2) * 62;
    nodes.push(node(p, { id: p.id, x, y, w: 195, h: 52, name: short(`${p.namespace}/${p.name.replace(/-[a-z0-9]{8,10}-[a-z0-9]{5}$/, '')}`, 24), sub: `${rxtx(p)} · ${sv(p.metrics.cpu)}` }));
    const pin = sumFlows(snap, (e) => e.destination_id === p.id);
    edges.push(flowEdge(pin, 'internal', { id: 'cni>' + p.id, a: 'cni', b: p.id, d: `M${x + 30 + (i % 2) * 10} 215 V${y}`, label: '', lx: 0, ly: 0 }));
  });
  if (shown.length) edges.push(declaredEdge('ownership', { id: 'kubelet-pods', a: 'kubelet', b: shown[0].id, d: 'M305 315H355', label: 'manages', lx: 308, ly: 307, cat: 'storage' }));
  nodes.push(node(null, { id: 'more', x: 355, y: 440, w: 400, h: 26, name: `Pods ${pods.length}개 (running ${running.length}) · 전체 목록은 아래 표`, health: 'healthy', observation: 'observed' }));

  // remote / shared
  const peers = new Map();
  for (const e of Object.values(snap.edges)) {
    if (e.evidence !== 'observed') continue;
    const a = E[e.source_id]?.kind === 'Node' ? e.source_id : E[e.source_id]?.refs?.node;
    const b = E[e.destination_id]?.kind === 'Node' ? e.destination_id : E[e.destination_id]?.refs?.node;
    if (!a || !b || a === b || (a !== w.id && b !== w.id)) continue;
    const o = a === w.id ? b : a;
    const cur = peers.get(o) || { f: 0, d: 0 }; cur.f += e.metrics.flows?.value ?? 0; cur.d += e.metrics.drops?.value ?? 0; peers.set(o, cur);
  }
  const top = [...peers.entries()].sort((a, b) => b[1].f - a[1].f).slice(0, 2);
  top.forEach(([pid, v], i) => {
    const y = 145 + i * 58;
    nodes.push(node(E[pid], { id: 'peer:' + pid, x: 875, y, w: 240, h: 50, name: short(E[pid].name, 24), sub: `cross-node ${Math.round(v.f * 100) / 100} flows/s` }));
    const agg = sumFlows(snap, (e) => { const a = E[e.source_id]?.kind === 'Node' ? e.source_id : E[e.source_id]?.refs?.node; const b = E[e.destination_id]?.kind === 'Node' ? e.destination_id : E[e.destination_id]?.refs?.node; return (a === w.id && b === pid) || (a === pid && b === w.id); });
    edges.push(flowEdge(agg, 'cni', { id: 'cni-peer:' + pid, a: 'cni', b: 'peer:' + pid, d: `M755 ${175 + i * 8} H${815 - i * 10} V${y + 25} H875`, lx: 765, ly: 170 + i * 8 }));
  });
  const dnsAgg = sumFlows(snap, (e) => onNode(e.source_id) && dnsPods.has(e.destination_id));
  nodes.push(node(E.dns, { id: 'dns', x: 875, y: 270, w: 240, h: 55, name: 'CoreDNS / kube-system', sub: `이 노드 → ${sv(dnsAgg.flows)}` }));
  edges.push(flowEdge(dnsAgg, 'dns', { id: 'cni-dns', a: 'cni', b: 'dns', d: 'M740 215 V240 H840 V297 H875', lx: 770, ly: 236 }));
  const apiAgg = sumFlows(snap, (e) => onNode(e.source_id) && e.destination_id === 'kube-apiserver');
  nodes.push(node(E['kube-apiserver'], { id: 'kube-apiserver', x: 875, y: 340, w: 240, h: 45, name: 'kube-apiserver', sub: '' }));
  edges.push(flowEdge(apiAgg, 'control', { id: 'cni-api', a: 'cni', b: 'kube-apiserver', d: 'M750 215 V232 H830 V362 H875', lx: 780, ly: 356 }));
  const egAgg = sumFlows(snap, (e) => onNode(e.source_id) && e.destination_id === 'world');
  nodes.push(node(egAgg.count ? E.world : null, { id: 'world-out', x: 875, y: 400, w: 240, h: 55, name: 'Egress / SNAT / World', sub: egAgg.count ? `${sv(egAgg.flows)} · 물리 경로 미관측` : '이 노드의 Egress flow 미관측', health: egAgg.count ? undefined : 'unknown', observation: egAgg.count ? undefined : 'not_observed' }));
  edges.push(flowEdge(egAgg, 'egress', { id: 'cni-world', a: 'cni', b: 'world-out', d: 'M755 205 H822 V428 H875', lx: 790, ly: 452 }));

  // storage: PVCs mounted by pods on this node
  const pvcIds = [...new Set(pods.flatMap((p) => p.refs.pvcs))].filter((id) => E[id]).slice(0, 4);
  const sy = 528;
  zones.push({ x: 52, y: sy - 28, w: 1060, h: 92, title: 'STORAGE / 이 노드 Pod가 마운트한 PVC · I/O 미수집' });
  if (pvcIds.length) {
    pvcIds.forEach((id, i) => {
      const p = E[id];
      nodes.push(node(p, { id, x: 70 + i * 255, y: sy, w: 240, h: 50, name: short(`PVC ${p.namespace}/${p.name}`, 28), sub: `${p.attrs.Phase} · ${p.metrics.used.value !== null ? sv(p.metrics.used) + ' / ' : ''}${p.attrs.Request} · ${p.attrs.StorageClass}` }));
    });
  } else nodes.push(node(null, { id: 'nostorage', x: 380, y: sy, w: 390, h: 45, name: 'No PVC mounted', sub: '이 노드의 Pod는 PVC를 마운트하지 않음', health: 'healthy', observation: 'observed' }));

  const stats = [
    stat('Node Ready', w.attrs['Node Ready'], `Kubelet condition · pressure ${w.attrs.Pressure}`, { health: w.attrs['Node Ready'] === 'True' ? undefined : 'critical' }),
    healthStat('Datapath', dpHealth, `${snap.cluster.cni} · Node Ready와 별개`),
    stat('CPU / Memory', `${sv(w.metrics.cpu)} / ${sv(w.metrics.memory)}`, 'node-exporter · 5분', { metric: w.metrics.cpu }),
    stat('Pods', `${running.length}/${pods.length}`, `running / total · 문제 ${pods.filter((p) => p.health !== 'healthy').length}`),
    stat('Drop', fmt(w.metrics.drops), 'Hubble DROPPED (60s)', { metric: w.metrics.drops }),
    stat('Flows', fmt(w.metrics.flows), '이 노드에서 관측 (60s)', { metric: w.metrics.flows }),
  ];

  const inspect = (id) => {
    const e = E[id];
    if (id === 'cni') return liveInspector(snap, w, { kicker: 'NODE / cni', title: `${snap.cluster.cni} / Datapath`, note: '정책 Deny와 의도치 않은 Drop은 사유(drop reason)로 구분합니다. Node Ready와 데이터패스 상태는 독립 판정입니다.', extraRows: agent ? [['cilium agent', `${agent.name} · ${agent.attrs.Status} · restarts ${agent.attrs.Restarts}`]] : [['cilium agent', '미확인']] });
    if (id === 'nic' || id === 'kubelet') return liveInspector(snap, w, { kicker: 'NODE / ' + id, note: id === 'kubelet' ? '관리 계층입니다. 패킷이 kubelet/runtime을 통과하지 않으므로 논리 관계(점선)로 표시합니다.' : 'NIC 카운터(node-exporter)와 Hubble flow는 관측 위치가 다릅니다.' });
    if (id.startsWith('peer:')) return liveInspector(snap, E[id.slice(5)], { actions: [navNode(snap, id.slice(5))], extraRows: [['Cross-node flows', String(peers.get(id.slice(5))?.f.toFixed(2)) + ' flows/s']] });
    if (e && e.kind === 'Pod') return liveInspector(snap, e, { actions: [navNs(snap, e.namespace)] });
    if (e) return liveInspector(snap, e, { actions: e.namespace ? [navNs(snap, e.namespace)] : [] });
    if (id === 'world-in' || id === 'world-out') return liveInspector(snap, E.world, { extraRows: [['Egress from node', fmt(egAgg.flows)]] });
    if (id === 'gw') return { kicker: 'EDGE / gateway', title: 'Gateway → this node', health: 'healthy', rows: [['Flows to local pods', fmt(ingress.flows)]], meta: [['cluster_id', w.cluster_id]], metrics: [], source: 'Hubble', note: '', actions: [] };
    return { kicker: 'NODE / pods', title: `Pods on ${w.name}`, health: 'healthy', rows: [['Pods', String(pods.length)], ['Running', String(running.length)]], meta: [], metrics: [], source: 'Kubernetes API', note: '', actions: [] };
  };

  const sig = [];
  if (w.health !== 'healthy') sig.push({ health: w.health, target: w.name, text: `Ready=${w.attrs['Node Ready']} · pressure ${w.attrs.Pressure}` });
  sig.push({ health: dpHealth, target: 'CNI', text: `drop ${sv(w.metrics.drops)} · ${w.attrs['Drop reasons']}` });
  for (const p of pods.filter((x) => x.health !== 'healthy').slice(0, 6)) sig.push({ health: p.health, target: `${p.namespace}/${p.name}`, text: `${p.attrs.Status} · restarts ${p.attrs.Restarts}` });
  sig.push({ health: E.dns.health, target: 'CoreDNS', text: `cluster ${fmt(E.dns.metrics.queries)} · SERVFAIL ${fmt(E.dns.metrics.servfail)}` });

  return {
    ...base(snap, w),
    stats,
    graph: { title: '01 / Node live topology', hint: '구성 요소 선택: Inspector · 흐름: Hubble 최근 60초', viewBox: [1160, sy + 80], minWidth: 880, zones, nodes, edges: scaleWidths(edges.filter(Boolean)), legend: LIVE_LEGEND },
    defaultSelected: 'cni',
    inspect,
    table: {
      title: '03 / Local workloads & components', hint: `Pod ${pods.length}개 중 상위 25 · 문제/흐름/트래픽 순`,
      cols: ['Namespace', 'Pod', 'Status', 'Restarts', 'RX/TX Mb/s', 'CPU', 'Memory'],
      rows: pods.slice().sort((a, b) => rankPod(b) - rankPod(a)).slice(0, 25).map((p) => ({ id: p.id, cells: [{ text: p.namespace }, { text: short(p.name, 40) }, { text: p.attrs.Status, cls: hcls(p.health) }, { text: String(p.attrs.Restarts) }, { text: rxtx(p) }, { text: fmt(p.metrics.cpu ?? null) }, { text: fmt(p.metrics.memory ?? null) }] })),
    },
    signals: { title: '04 / Health signals', hint: '실측 기반', cols: ['상태', '대상', '관측 신호'], rows: liveSignals(sig) },
  };
}

function cpLive(snap, cp) {
  const E = snap.entities;
  const pods = localPods(snap, cp);
  const isSched = cp.attrs['Scheduler lease'] === 'LEADER', isCtrl = cp.attrs['Controller lease'] === 'LEADER';
  const holder = (id) => (id ? E[id]?.name : 'N/A');
  const zones = [{ x: 25, y: 125, w: 805, h: 430, title: 'CONTROL PLANE / ' + cp.name }, { x: 855, y: 125, w: 280, h: 430, title: 'REMOTE PEERS / SHARED' }];
  const sp = (re) => pods.find((p) => p.namespace === 'kube-system' && re.test(p.name));
  const apiPod = sp(/^kube-apiserver-/), schedPod = sp(/^kube-scheduler-/), ctrlPod = sp(/^kube-controller-manager-/);
  const nodes = [
    node(null, { id: 'apiep', x: 300, y: 25, w: 260, h: 60, name: 'API endpoint / L4', sub: 'TCP 6443 · 외부 L4 경로 미관측', health: 'healthy', observation: 'observed' }),
    node(cp, { id: 'api', x: 300, y: 160, w: 260, h: 65, name: 'kube-apiserver', sub: `${cp.attrs['apiserver up']} · ${sv(cp.metrics.api_requests).replace('RPS', 'req/s')} · p99 ${sv(cp.metrics.api_p99)}` }),
    node(schedPod ?? null, { id: 'scheduler', x: 55, y: 285, w: 230, h: 65, name: 'kube-scheduler', sub: (isSched ? 'LEADER' : 'Standby') + ` (lease: ${holder(snap.cluster.leaders.scheduler)})`.slice(0, 26), health: schedPod ? undefined : 'unknown', observation: schedPod ? undefined : 'not_observed' }),
    node(ctrlPod ?? null, { id: 'controller', x: 580, y: 285, w: 230, h: 65, name: 'controller-manager', sub: (isCtrl ? 'LEADER' : 'Standby'), health: ctrlPod ? undefined : 'unknown', observation: ctrlPod ? undefined : 'not_observed' }),
    node(E.etcd, { id: 'etcd', x: 300, y: 420, w: 260, h: 65, name: 'etcd · 미관측', sub: 'Prometheus 수집 대상 없음' }),
    node(null, { id: 'peers', x: 880, y: 420, w: 230, h: 65, name: 'Other control planes', sub: Object.values(E).filter((e) => e.kind === 'Node' && e.attrs.role === 'control-plane' && e.id !== cp.id).map((e) => short(e.name, 16)).join(', '), health: 'healthy', observation: 'observed' }),
    node(cp, { id: 'kubelet', x: 55, y: 420, w: 230, h: 65, name: 'kubelet / runtime', sub: `Ready=${cp.attrs['Node Ready']} · pods ${pods.length}` }),
    node(null, { id: 'clients', x: 880, y: 160, w: 230, h: 65, name: 'Cluster clients', sub: `pods → kube-apiserver ${sv(sumFlows(snap, (e) => e.destination_id === 'kube-apiserver').flows)}`, health: 'healthy', observation: 'observed' }),
  ];
  const req = cp.metrics.api_requests;
  const edges = scaleWidths([
    req?.value !== null ? flowEdge({ count: 1, flows: req, drops: { ...req, value: 0 } }, 'control', { id: 'apiep-api', a: 'apiep', b: 'api', d: 'M430 85V160', lx: 440, ly: 125 }) : declaredEdge('control', { id: 'apiep-api', a: 'apiep', b: 'api', d: 'M430 85V160' }),
    flowEdge(sumFlows(snap, (e) => e.destination_id === 'kube-apiserver'), 'control', { id: 'clients-api', a: 'clients', b: 'api', d: 'M880 195H560', lx: 675, ly: 188 }),
    declaredEdge('control', { id: 'scheduler-api', a: 'scheduler', b: 'api', d: 'M170 285V255H350V225', label: 'watch / write', lx: 180, ly: 248 }),
    declaredEdge('control', { id: 'controller-api', a: 'controller', b: 'api', d: 'M695 285V255H510V225', label: 'watch / write', lx: 595, ly: 248 }),
    declaredEdge('control', { id: 'api-etcd', a: 'api', b: 'etcd', d: 'M430 225V420', label: 'read / write (미관측)', lx: 440, ly: 390 }),
    declaredEdge('control', { id: 'etcd-peers', a: 'etcd', b: 'peers', d: 'M560 452H880', label: 'Raft (미관측)', lx: 655, ly: 444 }),
    declaredEdge('ownership', { id: 'kubelet-etcd', a: 'kubelet', b: 'etcd', d: 'M285 452H300', label: '', cat: 'storage' }),
  ].filter(Boolean));
  const stats = [
    stat('Node Ready', cp.attrs['Node Ready'], 'Kubelet', { health: cp.attrs['Node Ready'] === 'True' ? undefined : 'critical' }),
    stat('API Requests', fmt(cp.metrics.api_requests).replace('RPS', 'req/s'), 'Local instance · 5분', { metric: cp.metrics.api_requests }),
    stat('API p99', fmt(cp.metrics.api_p99), 'non-watch · histogram 집계', { metric: cp.metrics.api_p99 }),
    stat('CPU / Memory', `${sv(cp.metrics.cpu)} / ${sv(cp.metrics.memory)}`, 'node-exporter', { metric: cp.metrics.cpu }),
    stat('etcd WAL p99', fmt(E.etcd.metrics.wal_p99), 'Prometheus 수집 대상 없음', { metric: E.etcd.metrics.wal_p99 }),
    stat('Leases', [isSched ? 'Sched' : null, isCtrl ? 'Ctrl' : null].filter(Boolean).join('+') || 'standby', 'Scheduler / Controller 리더 (etcd 리더와 별개)'),
  ];
  const inspect = (id) => {
    if (id === 'api' || id === 'kubelet') return liveInspector(snap, cp, { kicker: 'CONTROL / ' + id, note: 'API Server는 active-active이며 단일 리더가 없습니다.', actions: [navNs(snap, 'kube-system')], extraRows: apiPod ? [['apiserver pod', `${apiPod.name} · ${apiPod.attrs.Status}`]] : [] });
    if (id === 'scheduler' || id === 'controller') { const p = id === 'scheduler' ? schedPod : ctrlPod; return liveInspector(snap, p, { kicker: 'CONTROL / ' + id, note: 'Lease holderIdentity 기준. Scheduler, Controller Manager, etcd 리더는 서로 독립입니다.', extraRows: [['Lease holder (scheduler)', holder(snap.cluster.leaders.scheduler)], ['Lease holder (controller)', holder(snap.cluster.leaders.controller)]], actions: [navNs(snap, 'kube-system')] }); }
    if (id === 'etcd') return liveInspector(snap, E.etcd);
    if (id === 'peers') { const o = Object.values(E).filter((e) => e.kind === 'Node' && e.attrs.role === 'control-plane' && e.id !== cp.id); return { kicker: 'REMOTE / peers', title: 'Other control planes', health: 'healthy', rows: o.map((x) => [x.name, `${healthLabel(x.health)} · API ${fmt(x.metrics.api_requests)}`]), meta: [], metrics: [], source: 'Kubernetes API + Prometheus', note: '', actions: o.map((x) => navNode(snap, x.id)) }; }
    return { kicker: 'EDGE / ' + id, title: id === 'apiep' ? 'API endpoint / L4' : 'Cluster clients', health: 'healthy', rows: [['Requests to this instance', fmt(cp.metrics.api_requests)]], meta: [['cluster_id', cp.cluster_id]], metrics: [], source: 'apiserver_request_total', note: '', actions: [] };
  };
  return {
    ...base(snap, cp),
    stats,
    graph: { title: '01 / Node live topology', hint: '구성 요소 선택: Inspector · 실선: 실측 · 점선: 선언/미관측', viewBox: [1160, 650], minWidth: 880, zones, nodes, edges, legend: LIVE_LEGEND },
    defaultSelected: 'api',
    inspect,
    table: { title: '03 / Local workloads & components', hint: `Pod ${pods.length}개`, cols: ['Namespace', 'Pod', 'Status', 'Restarts', 'CPU', 'Memory'], rows: pods.slice().sort((a, b) => a.namespace.localeCompare(b.namespace)).map((p) => ({ id: p.id, cells: [{ text: p.namespace }, { text: short(p.name, 40) }, { text: p.attrs.Status, cls: hcls(p.health) }, { text: String(p.attrs.Restarts) }, { text: fmt(p.metrics.cpu ?? null) }, { text: fmt(p.metrics.memory ?? null) }] })) },
    signals: { title: '04 / Health signals', hint: '실측 기반', cols: ['상태', '대상', '관측 신호'], rows: liveSignals([{ health: cp.health, target: 'API Server', text: `${cp.attrs['apiserver up']} · p99 ${fmt(cp.metrics.api_p99)} · 5xx ${fmt(cp.metrics.api_5xx)}` }, { health: 'unknown', target: 'etcd', text: '미관측 (수집 대상 없음)' }, { health: 'healthy', target: 'Lease', text: `scheduler=${holder(snap.cluster.leaders.scheduler)} · controller=${holder(snap.cluster.leaders.controller)}` }]) },
  };
}
