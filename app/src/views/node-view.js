// Node Overview — Worker and Control-Plane variants (mockup nodeModel/cpModel), snapshot-driven.
// Management components (kubelet/runtime) are drawn as logical relations, not as packet paths.
import { fmt, maxMetric } from '../domain/format.js';
import { healthLabel, worstHealth } from '../domain/model.js';
import {
  viewNode, viewEdge, aggregateEdge, scaleWidths, sv, staleSuffix, stat, healthStat,
  inspectorFor, inspectorStatic, navNode, navNs, signalRows, dataStamp,
} from './common.js';
import { DETAIL_FILTERS, DETAIL_LEGEND, DETAIL_FOOTER, synth, storageBlock, storageInspect, dnsSub } from './namespace-view.js';

export const NODE_IDS = ['w1', 'w2', 'w3', 'cp1', 'cp2', 'cp3'];

const hcls = (h) => ({ critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[h] || '');

function base(snap, nodeId) {
  const c = snap.cluster;
  return {
    page: 'node',
    heading: 'Node Health & Traffic Topology',
    subtitle: 'Datapath / local workloads / node resources / control-plane',
    scopeTag: `${c.cluster_id} / ${c.cni}`,
    target: { label: 'Node', value: nodeId, options: NODE_IDS.map((id) => ({ value: id, label: snap.entities[id].name })) },
    filters: DETAIL_FILTERS,
    stamp: dataStamp(snap),
    footer: DETAIL_FOOTER,
  };
}

export function nodeView(snap, nodeId) {
  if (!NODE_IDS.includes(nodeId)) nodeId = 'w2';
  const n = snap.entities[nodeId];
  return n.attrs.role === 'control-plane' ? controlPlaneView(snap, n) : workerView(snap, n);
}

function workerView(snap, w) {
  const E = snap.entities;
  const c = snap.cluster;
  const pods = Object.values(E).filter((e) => e.kind === 'Pod' && e.refs.node === w.id);
  const p = pods[0];
  const svcEdge = snap.edges[`${p.refs.service}-${p.id}`];
  const bad = w.health === 'critical';
  const vip = E.svcvip;
  const st = staleSuffix(w);

  const zones = [
    { x: 20, y: 118, w: 800, h: 335, title: 'NODE / ' + w.name },
    { x: 850, y: 118, w: 290, h: 335, title: 'REMOTE / SHARED' },
  ];
  const peerEdges = Object.values(snap.edges).filter((e) => e.kind === 'cni' && (e.source_id === w.id || e.destination_id === w.id));
  const peerIds = peerEdges.map((e) => (e.source_id === w.id ? e.destination_id : e.source_id));
  const peerEdge = aggregateEdge(peerEdges, 'peer', 'cni');
  peerEdge.labelOverride = 'node flow';
  const egress = snap.edges[`${p.id}-external`];

  const nodes = [
    viewNode(vip, { id: 'vip', x: 55, y: 25, w: 220, h: 60, sub: (vip.summary ?? 'Observed ingress') + staleSuffix(vip) }),
    viewNode(E.gateway, { id: 'gw', x: 320, y: 25, w: 230, h: 60, name: 'Gateway / NodePort', sub: 'Service ingress' + staleSuffix(E.gateway) }),
    viewNode(w, { id: 'iface', x: 70, y: 150, w: 235, h: 65, name: 'NIC / eth0', sub: 'RX / TX · link up' + st, health: w.observation === 'stale' ? 'unknown' : 'healthy' }),
    viewNode(w, { id: 'cni', x: 355, y: 150, w: 400, h: 65, name: c.cni + ' / Datapath', sub: `Drop ${sv(w.metrics.drop)} · probe ${bad ? 'failed' : w.observation === 'stale' ? 'stale' : 'OK'}` }),
    viewNode(p, { id: p.id, x: 355, y: 280, w: 400, h: 70, name: `${p.namespace} / ${p.name}`, sub: `${sv(p.metrics.requests)} · ${sv(p.metrics.p95)} · ${w.name}` + staleSuffix(p) }),
    viewNode(w, { id: 'kubelet', x: 70, y: 280, w: 235, h: 70, name: 'kubelet / containerd', sub: `${w.attrs['Node Ready'] === 'True' ? 'Ready' : 'NotReady'} · runtime OK` + st, health: w.observation === 'stale' ? 'unknown' : 'healthy' }),
    viewNode(null, { id: 'peer', x: 875, y: 150, w: 240, h: 65, name: 'Other worker nodes', sub: bad ? 'Cross-node probe FAILED' : 'Observed node-to-node flow' + st, health: peerEdge.health, observation: peerEdge.observation }),
    viewNode(E.dns, { id: 'dns', x: 875, y: 260, w: 240, h: 65, name: 'CoreDNS / kube-system', sub: dnsSub(snap) }),
    egress
      ? viewNode(E.external, { id: 'external', x: 875, y: 375, w: 240, h: 60, name: 'Egress / SNAT / External', sub: '외부 경로 미관측 · flow 관측' })
      : viewNode(null, { id: 'external', x: 875, y: 375, w: 240, h: 60, name: 'Egress / SNAT / External', sub: '이 노드의 Egress flow 미관측', health: 'unknown', observation: 'not_observed' }),
  ];
  const nodeHealthEdge = (metrics) => synth('cni', bad ? 'critical' : w.observation === 'stale' ? 'unknown' : 'healthy', w.observation, metrics);
  const edges = [
    viewEdge(snap.edges['svcvip-gateway'], { a: 'vip', b: 'gw', d: 'M275 55H320', cat: 'ingress', w: 3, label: 'HTTPS', lx: 280, ly: 48, metric: null }),
    viewEdge(svcEdge, { id: 'gw-iface', a: 'gw', b: 'iface', d: 'M435 85V105H188V150', cat: 'ingress', w: 3, lx: 205, ly: 100, state: svcEdge.health === 'critical' ? 'off' : undefined, label: svcEdge.health === 'critical' ? fmt(svcEdge.metrics.requests) : undefined }),
    viewEdge(nodeHealthEdge({ throughput: w.metrics.rx }), { id: 'iface-cni', a: 'iface', b: 'cni', d: 'M305 182H355', cat: 'cni', w: 4, label: 'RX/TX', lx: 310, ly: 174 }),
    viewEdge(svcEdge, { id: 'cni-pod', a: 'cni', b: p.id, d: 'M555 215V280', cat: 'ingress', w: 3, lx: 565, ly: 250, label: svcEdge.labelOverride && svcEdge.health === 'critical' ? fmt(svcEdge.metrics.requests) : undefined }),
    viewEdge(peerEdge, { id: 'cni-peer', a: 'cni', b: 'peer', d: 'M755 182H875', cat: 'cni', w: 3, lx: 768, ly: 174 }),
    viewEdge(synth('ownership', 'healthy', 'observed', {}, 'manages', 'declared'), { id: 'kubelet-pod', a: 'kubelet', b: p.id, d: 'M305 315H355', cat: 'storage', style: 'logical', w: 1, label: 'manages', lx: 308, ly: 307, animate: false }),
    viewEdge(snap.edges[`${p.id}-dns`], { a: p.id, b: 'dns', d: 'M755 300H875', cat: 'dns', w: 2, lx: 763, ly: 292 }),
    viewEdge(synth('egress', p.health === 'critical' ? 'critical' : p.observation === 'stale' ? 'unknown' : 'healthy', p.observation, { throughput: p.metrics.tx }), { id: 'pod-cni', a: p.id, b: 'cni', d: 'M725 280V215', cat: 'egress', w: 2, label: 'TX', lx: 730, ly: 254 }),
  ];
  if (egress) edges.push(viewEdge(egress, { id: 'cni-external', a: 'cni', b: 'external', d: 'M755 198H820V405H875', cat: 'egress', w: 3, label: 'egress flow', lx: 806, ly: 452 }));

  if (snap.edges[`${p.id}-pvc`]) {
    const s = storageBlock(snap);
    zones.push(...s.zones); nodes.push(...s.nodes); edges.push(...s.edges);
    edges.push(viewEdge(snap.edges[`${p.id}-pvc`], { a: p.id, b: 'pvc', d: 'M450 350V470H180V500', cat: 'storage', w: 1, label: 'mount', lx: 185, ly: 466 }));
  } else {
    zones.push({ x: 52, y: 480, w: 1050, h: 95, title: 'STORAGE' });
    nodes.push(viewNode(null, { id: 'nostorage', x: 380, y: 505, w: 390, h: 45, name: 'No PVC declared', sub: 'Local workload has no PVC', health: 'healthy', observation: 'observed' }));
  }

  const stats = [
    stat('Node Ready', w.attrs['Node Ready'] + (w.observation === 'stale' ? ' (stale)' : ''), 'Kubelet condition', { health: w.observation === 'stale' ? 'unknown' : undefined }),
    healthStat('Datapath', w.health, c.cni + ' · Node Ready와 별개'),
    stat('CPU / Memory', `${sv(w.metrics.cpu)} / ${sv(w.metrics.memory)}`, 'Node resource', { metric: w.metrics.cpu }),
    stat('Ingress', fmt(p.metrics.requests), 'Local workload', { metric: p.metrics.requests }),
    stat('Drop ratio', fmt(w.metrics.drop), 'Observed verdict', { metric: w.metrics.drop }),
    stat('DNS', fmt(p.metrics.dns), 'Local workload', { metric: p.metrics.dns }),
  ];

  const inspect = (id) => {
    if (id === 'cni') return inspectorFor(snap, w, { kicker: 'NODE / cni', sub: `Drop ${sv(w.metrics.drop)} · probe ${bad ? 'failed' : 'OK'}`, note: '정책에 의한 정상 Deny와 의도하지 않은 Drop은 분리해야 합니다. Node Ready와 CNI 데이터패스 상태는 독립 판정입니다.' });
    if (id === 'iface') return inspectorStatic({ kicker: 'NODE / iface', title: 'NIC / eth0', health: w.observation === 'stale' ? 'unknown' : 'healthy', rows: [['RX / TX', `${sv(w.metrics.rx)} / ${sv(w.metrics.tx)}`], ['MTU', w.attrs.MTU], ['Interface errors', w.attrs['Interface errors']]], meta: [['cluster_id', w.cluster_id], ['Node UID', w.uid]], source: 'Node exporter', note: 'CNI flow와 NIC counters는 관측 위치가 다릅니다.' });
    if (id === 'kubelet') return inspectorStatic({ kicker: 'NODE / kubelet', title: 'kubelet / containerd', health: w.observation === 'stale' ? 'unknown' : 'healthy', rows: [['Node Ready', w.attrs['Node Ready']], ['Runtime', w.attrs.Runtime]], meta: [['cluster_id', w.cluster_id]], source: 'kubelet metrics + API', note: '관리 계층입니다. 패킷이 kubelet/runtime을 통과하지 않으므로 논리 관계(점선)로 표시합니다.' });
    if (id === 'peer') return inspectorStatic({ kicker: 'REMOTE / peer', title: 'Other worker nodes', health: peerEdge.health, rows: peerIds.map((pid) => [E[pid].name, `${healthLabel(E[pid].health)} · RTT ${fmt(E[pid].metrics.rtt)}`]).concat([['Node flow (합계)', fmt(peerEdge.metrics.requests)]]), meta: [['cluster_id', w.cluster_id]], source: 'CNI flow + probe', note: '물리 스위치 경로는 미관측', actions: peerIds.map((pid) => navNode(snap, pid)) });
    if (id === 'dns') return inspectorFor(snap, E.dns, { kicker: 'SHARED / dns', actions: [navNs(snap, 'kube-system')] });
    if (id === 'external') return egress ? inspectorFor(snap, E.external, { kicker: 'EXTERNAL / egress', extraRows: [['Egress flow', fmt(egress.metrics.throughput)], ['NAT correlation', 'Collector required']], note: 'SNAT 이후 Pod 식별과 물리 경로는 별도 수집이 필요합니다.' })
      : inspectorStatic({ kicker: 'EXTERNAL / egress', title: 'Egress / SNAT / External', health: 'unknown', rows: [['Egress flow', '미관측']], meta: [['cluster_id', w.cluster_id]], source: 'CNI flow', note: '관측된 Egress flow가 없어 경로를 그리지 않습니다 (0으로 간주하지 않음).' });
    if (id === 'vip') return inspectorFor(snap, vip, { kicker: 'EDGE / vip' });
    if (id === 'gw') return inspectorFor(snap, E.gateway, { kicker: 'EDGE / gw' });
    if (id === 'nostorage') return inspectorStatic({ kicker: 'STORAGE / none', title: 'No PVC declared', health: 'healthy', rows: [['PVC', '0']], source: 'Kubernetes API' });
    if (['pvc', 'pv', 'sc', 'nas'].includes(id)) return storageInspect(snap, id);
    return inspectorFor(snap, p, { kicker: 'POD / ' + p.id, actions: [navNs(snap, p.namespace)] });
  };

  const sig = (h, target, ok, badT) => ({ health: h, target, text: h === 'healthy' ? ok : h === 'unknown' ? '판정 불가 (stale)' : badT });
  return {
    ...base(snap, w.id),
    stats,
    graph: { title: '01 / Node live topology', hint: '구성 요소 선택: Inspector · 흐름: 합성 예시', viewBox: [1160, 650], minWidth: 880, zones, nodes, edges: scaleWidths(edges), legend: DETAIL_LEGEND },
    defaultSelected: 'cni',
    inspect,
    table: {
      title: '03 / Local workloads & components', hint: '행 선택: 상세 조회',
      cols: ['Namespace', 'Pod', 'Endpoint', 'RPS', 'p95', 'CPU / Mem'],
      rows: pods.map((x) => ({ id: x.id, cells: [{ text: x.namespace }, { text: x.name }, { text: x.attrs.Endpoint, cls: x.attrs.Endpoint === 'Ready' ? '' : 'status-bad' }, { text: fmt(x.metrics.requests).replace(' RPS', '') }, { text: fmt(x.metrics.p95) }, { text: `${sv(x.metrics.cpu)} / ${sv(x.metrics.memory)}` }] })),
    },
    signals: {
      title: '04 / Health signals', hint: '원인 후보 / 관측 범위', cols: ['상태', '대상', '관측 신호'],
      rows: signalRows([
        sig(w.health, 'CNI', 'Peer connectivity OK', 'Node Ready=True / datapath failed'),
        sig(E.dns.health, 'CoreDNS', 'DNS probe OK', 'Shared DNS overloaded'),
        sig(vip.health, 'Ingress VIP', 'External probe OK', 'External probe failed'),
        snap.edges[`${p.id}-pvc`] ? sig(E.nas.health === 'critical' ? 'critical' : 'healthy', 'Storage', 'Declared relationship only', 'NAS probe failed') : { health: 'healthy', target: 'Storage', text: 'No PVC' },
      ]),
    },
  };
}

function controlPlaneView(snap, cp) {
  const E = snap.entities;
  const c = snap.cluster;
  const L = c.leaders;
  const et = E[cp.refs.etcd];
  const isLeader = L.etcd === et.id;
  const others = ['et1', 'et2', 'et3'].filter((id) => id !== et.id).map((id) => E[id]);
  const raftEdges = isLeader ? others.map((o) => snap.edges[`${et.id}-${o.id}`]) : [snap.edges[`${L.etcd}-${et.id}`]];
  const raft = aggregateEdge(raftEdges, 'raft', 'control');
  raft.labelOverride = 'Raft replication';
  const st = staleSuffix(cp);
  const live = cp.observation === 'stale' ? 'unknown' : 'healthy';

  const zones = [
    { x: 25, y: 125, w: 805, h: 430, title: 'CONTROL PLANE / ' + cp.name },
    { x: 855, y: 125, w: 280, h: 430, title: 'REMOTE PEERS / SHARED' },
  ];
  const nodes = [
    viewNode(E.apivip, { id: 'apivip', x: 300, y: 25, w: 260, h: 60, sub: 'TCP 6443' }),
    viewNode(cp, { id: 'api', x: 300, y: 160, w: 260, h: 65, name: 'kube-apiserver', sub: `Active · ${sv(cp.metrics.api_requests)}` + st }),
    viewNode(cp, { id: 'scheduler', x: 55, y: 285, w: 230, h: 65, name: 'kube-scheduler', sub: (L.scheduler === cp.id ? 'LEADER' : 'Standby') + st, health: live }),
    viewNode(cp, { id: 'controller', x: 580, y: 285, w: 230, h: 65, name: 'controller-manager', sub: (L.controller === cp.id ? 'LEADER' : 'Standby') + st, health: live }),
    viewNode(et, { id: 'etcd', x: 300, y: 420, w: 260, h: 65, name: et.name.replace(' ', '-'), sub: `${isLeader ? 'LEADER' : 'FOLLOWER'} · WAL ${sv(et.metrics.wal_p99)}` + staleSuffix(et) }),
    viewNode(null, { id: 'peers', x: 880, y: 420, w: 230, h: 65, name: 'Other etcd members', sub: 'Raft peer replication', health: worstHealth(others.map((o) => o.health)), observation: others[0].observation }),
    viewNode(cp, { id: 'kubelet', x: 55, y: 420, w: 230, h: 65, name: 'kubelet / runtime', sub: (cp.attrs['Node Ready'] === 'True' ? 'Ready' : 'NotReady') + st, health: live }),
    viewNode(null, { id: 'clients', x: 880, y: 160, w: 230, h: 65, name: 'Cluster controllers / clients', sub: 'API calls', health: live, observation: cp.observation }),
  ];
  const ctl = (h) => synth('control', cp.observation === 'stale' ? 'unknown' : h, cp.observation);
  const edges = scaleWidths([
    viewEdge(snap.edges['apivip-' + cp.id], { a: 'apivip', b: 'api', d: 'M430 85V160', cat: 'control', w: 3, lx: 440, ly: 125 }),
    viewEdge(ctl('healthy'), { id: 'clients-api', a: 'clients', b: 'api', d: 'M880 195H560', cat: 'control', w: 2, label: 'requests', lx: 675, ly: 188 }),
    viewEdge(ctl('healthy'), { id: 'scheduler-api', a: 'scheduler', b: 'api', d: 'M170 285V255H350V225', cat: 'control', w: 2, label: 'watch / write', lx: 180, ly: 248 }),
    viewEdge(ctl('healthy'), { id: 'controller-api', a: 'controller', b: 'api', d: 'M695 285V255H510V225', cat: 'control', w: 2, label: 'watch / write', lx: 595, ly: 248 }),
    viewEdge(snap.edges[`${cp.id}-${et.id}`], { a: 'api', b: 'etcd', d: 'M430 225V420', cat: 'control', w: 3, label: 'read / write', lx: 440, ly: 390 }),
    viewEdge(raft, isLeader ? { a: 'etcd', b: 'peers', d: 'M560 452H880', cat: 'control', w: 3, lx: 655, ly: 444 } : { a: 'peers', b: 'etcd', d: 'M880 452H560', cat: 'control', w: 3, lx: 655, ly: 444 }),
    viewEdge(synth('ownership', 'healthy', 'observed', {}, '', 'declared'), { id: 'kubelet-etcd', a: 'kubelet', b: 'etcd', d: 'M285 452H300', cat: 'storage', style: 'logical', w: 1, label: '', animate: false }),
  ]);

  const stats = [
    stat('Node Ready', cp.attrs['Node Ready'] + (cp.observation === 'stale' ? ' (stale)' : ''), 'Kubelet', { health: cp.observation === 'stale' ? 'unknown' : undefined }),
    stat('API Requests', fmt(cp.metrics.api_requests), 'Local instance', { metric: cp.metrics.api_requests }),
    stat('API write p99', fmt(cp.metrics.api_write_p99), 'Local instance', { metric: cp.metrics.api_write_p99 }),
    stat('CPU / Memory', `${sv(cp.metrics.cpu)} / ${sv(cp.metrics.memory)}`, 'Node resource', { metric: cp.metrics.cpu }),
    stat('etcd WAL p99', fmt(et.metrics.wal_p99), 'Local member', { metric: et.metrics.wal_p99 }),
    stat('Raft role', isLeader ? 'LEADER' : 'FOLLOWER', 'etcd (Scheduler/Controller 리더와 별개)'),
  ];

  const leaseRows = [['kube-scheduler lease', E[L.scheduler].name], ['controller-manager lease', E[L.controller].name], ['etcd Raft leader', E[L.etcd].name]];
  const inspect = (id) => {
    if (id === 'api') return inspectorFor(snap, cp, { kicker: 'CONTROL / api', actions: [navNs(snap, 'kube-system')] });
    if (id === 'etcd') return inspectorFor(snap, et, { kicker: 'ETCD / ' + et.id });
    if (id === 'apivip') return inspectorFor(snap, E.apivip, { kicker: 'EDGE / apivip' });
    if (id === 'scheduler' || id === 'controller') {
      const holder = id === 'scheduler' ? L.scheduler : L.controller;
      return inspectorStatic({ kicker: 'CONTROL / ' + id, title: id === 'scheduler' ? 'kube-scheduler' : 'controller-manager', health: live, rows: [['This instance', holder === cp.id ? 'LEADER' : 'Standby'], ...leaseRows], meta: [['cluster_id', cp.cluster_id], ['Node UID', cp.uid]], source: 'kube-system Lease holderIdentity', note: 'Scheduler, Controller Manager, etcd 리더는 서로 독립입니다. API Server는 단일 리더가 없습니다.', actions: [navNs(snap, 'kube-system'), ...(holder !== cp.id ? [navNode(snap, holder)] : [])] });
    }
    if (id === 'peers') return inspectorStatic({ kicker: 'REMOTE / peers', title: 'Other etcd members', health: worstHealth(others.map((o) => o.health)), rows: others.map((o) => [o.name + (L.etcd === o.id ? ' · LEADER' : ''), `WAL p99 ${fmt(o.metrics.wal_p99)} · RTT ${fmt(o.metrics.peer_rtt)}`]), meta: [['cluster_id', cp.cluster_id]], source: 'etcd metrics', note: 'quorum은 멤버십·연결·합의 근거와 함께 판단합니다.', actions: others.map((o) => navNode(snap, o.refs.node)) });
    if (id === 'kubelet') return inspectorStatic({ kicker: 'NODE / kubelet', title: 'kubelet / runtime', health: live, rows: [['Node Ready', cp.attrs['Node Ready']], ['Runtime', cp.attrs.Runtime]], meta: [['cluster_id', cp.cluster_id]], source: 'kubelet metrics', note: 'static Pod 관리 관계(논리)이며 데이터 경로가 아닙니다.' });
    return inspectorStatic({ kicker: 'REMOTE / clients', title: 'Cluster controllers / clients', health: live, rows: [['Requests to this instance', fmt(cp.metrics.api_requests)]], meta: [['cluster_id', cp.cluster_id]], source: 'apiserver_request_total', note: 'verb/resource/instance별 집계, watch와 일반 요청 구분 필요.' });
  };

  const comp = [['api', 'kube-apiserver', cp.health, `Active · ${fmt(cp.metrics.api_requests)}`], ['scheduler', 'kube-scheduler', live, L.scheduler === cp.id ? 'LEADER' : 'Standby'], ['controller', 'controller-manager', live, L.controller === cp.id ? 'LEADER' : 'Standby'], ['etcd', et.name, et.health, `${isLeader ? 'LEADER' : 'FOLLOWER'} · WAL ${fmt(et.metrics.wal_p99)}`], ['kubelet', 'kubelet / runtime', live, 'Ready']];
  const pend = maxMetric([et.metrics.proposals_pending], 'pending');
  return {
    ...base(snap, cp.id),
    stats,
    graph: { title: '01 / Node live topology', hint: '구성 요소 선택: Inspector · 흐름: 합성 예시', viewBox: [1160, 650], minWidth: 880, zones, nodes, edges, legend: DETAIL_LEGEND },
    defaultSelected: 'api',
    inspect,
    table: { title: '03 / Local workloads & components', hint: '행 선택: 상세 조회', cols: ['Component', 'Health', 'Role / Signal'], rows: comp.map(([id, name, h, sig]) => ({ id, cells: [{ text: name }, { text: healthLabel(h), cls: hcls(h) }, { text: sig }] })) },
    signals: {
      title: '04 / Health signals', hint: '원인 후보 / 관측 범위', cols: ['상태', '대상', '관측 신호'],
      rows: signalRows([
        { health: et.health, target: 'etcd', text: `WAL p99 ${fmt(et.metrics.wal_p99)} · pending ${fmt(pend)} · quorum ${et.attrs.Quorum}` },
        { health: cp.health, target: 'API Server', text: `Write p99 ${fmt(cp.metrics.api_write_p99)} · APF ${fmt(cp.metrics.apf_queue)}` },
        { health: live, target: 'Lease', text: 'Scheduler / Controller leader independent' },
      ]),
    },
  };
}
