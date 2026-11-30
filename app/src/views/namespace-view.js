// Namespace Overview — v0.2 layout (mockup/index.html namespaceModel/systemModel), snapshot-driven.
import { fmt, sumMetrics, maxMetric } from '../domain/format.js';
import { worstHealth, healthLabel } from '../domain/model.js';
import {
  viewNode, viewEdge, scaleWidths, sv, staleSuffix, stat, healthStat,
  inspectorFor, inspectorStatic, navNode, navNs, signalRows, dataStamp,
} from './common.js';
import { NAMESPACES } from '../adapters/mock/template.js';

export const DETAIL_FILTERS = [['all', '전체'], ['ingress', 'Ingress'], ['egress', 'Egress'], ['cni', 'CNI'], ['dns', 'DNS'], ['storage', 'Storage'], ['control', 'Control'], ['internal', 'Internal']];

export const DETAIL_LEGEND = [
  { sample: '', text: '관측 트래픽 예시' },
  { sample: 'dashed', text: '논리 관계' },
  { sample: 'warn', text: '경고' },
  { sample: 'bad', text: '장애' },
  { sample: 'unknown', text: '회색 점선: 미관측/Stale/추정' },
  { text: '선 굵기는 동일 단위 내 비교' },
];

export const DETAIL_FOOTER = '설계 목업 · 모든 수치는 합성 데이터입니다. 실제 클러스터, 저장소, L4 장비에 접속하지 않습니다. Namespace와 Node의 경계 밖 공유 컴포넌트는 의존 대상으로 표현합니다. 애니메이션은 집계된 방향성 예시이며 패킷 재현이 아닙니다.';

/** Synthetic display edge for aggregate relations (values still come from snapshot metrics). */
export function synth(kind, health, observation, metrics = {}, label = '', evidence = 'observed') {
  return { kind, evidence, health, observation, metrics, label, labelOverride: null };
}

/** Health of a scope: own objects at full weight; shared dependency failures propagate as at most "degraded". */
export function scopeHealth(own, deps, collectorOk) {
  if (!collectorOk) return 'unknown';
  const depH = deps.map((h) => (h === 'critical' ? 'degraded' : h)).filter((h) => h !== 'unknown');
  return worstHealth(own.filter((h) => h !== 'unknown').concat(depH, 'healthy'));
}

export function storageBlock(snap, { x = 70, y = 500 } = {}) {
  const E = snap.entities;
  const zones = [{ x: x - 18, y: y - 28, w: 1060, h: 125, title: 'STORAGE / DECLARED RELATIONSHIPS · I/O 별도 수집' }];
  const nas = E.nas;
  const nodes = [
    viewNode(E.pvc, { x, y, w: 220, h: 60, name: 'PVC / ' + E.pvc.name, sub: `${E.pvc.attrs.Phase} · ${E.pvc.attrs['Access mode']}` }),
    viewNode(E.pv, { x: x + 275, y, w: 220, h: 60, name: 'PV / ' + E.pv.name, sub: `${E.pv.attrs.Phase} · ${E.pv.attrs.Driver}` }),
    viewNode(E.sc, { x: x + 550, y, w: 200, h: 60, name: 'StorageClass', sub: E.sc.name }),
    viewNode(nas, { x: x + 810, y, w: 210, h: 60, name: nas.name, sub: nas.summary ?? 'I/O 지표 미수집' }),
  ];
  const edges = [
    viewEdge(snap.edges['pvc-pv'], { d: `M${x + 220} ${y + 30}H${x + 275}`, cat: 'storage', w: 1, label: 'binding', lx: x + 228, ly: y + 22 }),
    viewEdge(snap.edges['pv-sc'], { d: `M${x + 495} ${y + 30}H${x + 550}`, cat: 'storage', w: 1, label: 'class', lx: x + 500, ly: y + 22 }),
    viewEdge(snap.edges['pv-nas'], { d: `M${x + 385} ${y + 60}V${y + 78}H${x + 915}V${y + 60}`, cat: 'storage', w: 1, label: 'backend reference', lx: x + 590, ly: y + 76 }),
  ];
  return { zones, nodes, edges };
}

export function storageInspect(snap, id) {
  const e = snap.entities[id];
  return inspectorFor(snap, e, { kicker: `STORAGE / ${id}`, actions: e.namespace ? [navNs(snap, e.namespace)] : [] });
}

export function dnsSub(snap) {
  const d = snap.entities.dns;
  return `${sv(d.metrics.queries)} · p95 ${sv(d.metrics.p95)}` + staleSuffix(d);
}

export function namespaceView(snap, ns) {
  if (!NAMESPACES.includes(ns)) ns = 'web';
  if (ns === 'kube-system') return systemView(snap);
  const E = snap.entities;
  const c = snap.cluster;
  const collectorOk = c.collector_state === 'connected';
  const pods = Object.values(E).filter((e) => e.kind === 'Pod' && e.namespace === ns);
  const svc = Object.values(E).find((e) => e.kind === 'Service' && e.namespace === ns);
  const web = Object.values(E).some((e) => e.kind === 'PersistentVolumeClaim' && e.namespace === ns);
  const n = pods.length;
  const vip = E.svcvip;

  const zones = [
    { x: 20, y: 120, w: 805, h: 310, title: 'NAMESPACE / ' + ns },
    { x: 850, y: 120, w: 290, h: 310, title: 'SHARED / EXTERNAL DEPENDENCIES' },
  ];
  const nodes = [
    viewNode(vip, { id: 'vip', x: 70, y: 24, w: 230, h: 60, sub: (vip.summary ?? 'HTTPS 443') + staleSuffix(vip) }),
    viewNode(E.gateway, { id: 'gw', x: 360, y: 24, w: 240, h: 60, name: 'Gateway / HTTPRoute', sub: ns + ' route' + staleSuffix(E.gateway) }),
    viewNode(svc, { id: 'svc', x: 310, y: 150, w: 260, h: 65, name: 'Service / EndpointSlice', sub: `${svc.attrs['Ready endpoints']} / ${svc.attrs['Declared endpoints']} Ready` + staleSuffix(svc) }),
  ];
  const edges = [
    viewEdge(snap.edges['svcvip-gateway'], { a: 'vip', b: 'gw', d: 'M300 54H360', cat: 'ingress', w: 3, label: 'HTTPS', lx: 308, ly: 47, metric: null }),
    viewEdge(snap.edges['gateway-' + svc.id], { a: 'gw', b: 'svc', d: 'M480 84V150', cat: 'ingress', w: 4, lx: 490, ly: 112 }),
  ];
  const podX = (i) => (n === 1 ? 325 : 80 + i * 400);
  pods.forEach((p, i) => {
    const x = podX(i);
    const host = E[p.refs.node];
    nodes.push(viewNode(p, { x, y: 300, w: 250, h: 70, name: `${p.namespace} / ${p.name}`, sub: (p.summary ?? `${sv(p.metrics.requests)} · ${sv(p.metrics.p95)}`) + ' · ' + host.name + staleSuffix(p) }));
    edges.push(viewEdge(snap.edges[`${svc.id}-${p.id}`], { a: 'svc', b: p.id, d: `M${n === 1 ? 440 : 395 + i * 90} 215V255H${x + 125}V300`, cat: 'ingress', w: 3, lx: x + 135, ly: 247 }));
    nodes.push(viewNode(host, { id: 'host-' + host.id, x, y: 385, w: 250, h: 35, name: host.name + ' / CNI', sub: '' }));
    edges.push(viewEdge(synth('cni', host.health === 'critical' ? 'critical' : 'healthy', host.observation), { id: `${p.id}-host`, a: p.id, b: 'host-' + host.id, d: `M${x + 125} 370V385`, cat: 'cni', w: 2, label: '', animate: false }));
    if (web && snap.edges[`${p.id}-pvc`]) edges.push(viewEdge(snap.edges[`${p.id}-pvc`], { a: p.id, b: 'pvc', d: `M${x + 25} 370V448H180V500`, cat: 'storage', w: 1, label: 'mount', lx: x + 30, ly: 444 }));
  });

  // Shared / external
  nodes.push(viewNode(E.dns, { id: 'dns', x: 875, y: 155, w: 240, h: 65, name: 'CoreDNS / kube-system', sub: dnsSub(snap) }));
  const cross = Object.values(snap.edges).find((e) => e.kind === 'cross_namespace' && (pods.some((p) => p.id === e.source_id) || e.destination_id === svc.id));
  let otherEntity = null;
  if (cross) {
    const outgoing = pods.some((p) => p.id === cross.source_id);
    otherEntity = outgoing ? E[cross.destination_id] : E[cross.source_id];
    const otherName = outgoing ? `${otherEntity.namespace} / ${otherEntity.name} service` : `${otherEntity.namespace} / ${otherEntity.name}`;
    nodes.push(viewNode(otherEntity, { id: 'other', x: 875, y: 260, w: 240, h: 60, name: otherName, sub: outgoing ? 'Cross-namespace dependency' : 'Cross-namespace client' }));
    const local = outgoing ? pods.find((p) => p.id === cross.source_id) : pods[pods.length - 1];
    const ox = podX(pods.indexOf(local));
    edges.push(viewEdge(cross, outgoing
      ? { a: local.id, b: 'other', d: `M${ox + 250} 330H835V290H875`, cat: 'internal', w: 1.5, lx: 750, ly: 325 }
      : { a: 'other', b: local.id, d: `M875 290H835V330H${ox + 250}`, cat: 'internal', w: 1.5, lx: 750, ly: 325 }));
  }
  nodes.push(viewNode(E.external, { id: 'external', x: 875, y: 360, w: 240, h: 55, name: 'External service', sub: 'Egress · path beyond edge unknown' }));
  pods.forEach((p, i) => {
    const x = podX(i);
    edges.push(viewEdge(snap.edges[`${p.id}-dns`], { a: p.id, b: 'dns', d: `M${x + 250} 315H${x + 275}V${235 + i * 9}H995V220`, cat: 'dns', w: 2, lx: x + 265, ly: 230 + i * 9 }));
    const eg = snap.edges[`${p.id}-external`];
    if (eg) edges.push(viewEdge(eg, { a: p.id, b: 'external', d: `M${x + 250} 345H${x + 280}V${435 + i * 8}H995V415`, cat: 'egress', w: 2, lx: x + 290, ly: 431 + i * 8 }));
  });

  if (web) {
    const st = storageBlock(snap);
    zones.push(...st.zones); nodes.push(...st.nodes); edges.push(...st.edges);
  } else {
    zones.push({ x: 52, y: 470, w: 1050, h: 105, title: 'STORAGE' });
    nodes.push(viewNode(null, { id: 'nostorage', x: 380, y: 500, w: 390, h: 50, name: 'No PVC declared', sub: '이 Namespace의 예시 Workload는 PVC 미사용', health: 'healthy', observation: 'observed' }));
  }

  // KPI
  const own = [svc.health, ...pods.map((p) => p.health)];
  const deps = [E.dns.health, vip.health, web ? E.nas.health : null].filter(Boolean);
  const nsHealth = scopeHealth(own, deps, collectorOk);
  const ingress = sumMetrics(pods.map((p) => p.metrics.requests), 'ingress');
  const worstP95 = maxMetric(pods.map((p) => p.metrics.p95), 'worst_p95');
  const dnsQ = sumMetrics(pods.map((p) => p.metrics.dns), 'dns');
  const stats = [
    healthStat('Namespace health', nsHealth, '자체 객체 + 의존성(최대 경고)'),
    stat('Endpoints', `${svc.attrs['Ready endpoints']}/${svc.attrs['Declared endpoints']}`, 'Ready / declared', { health: svc.health === 'healthy' ? undefined : svc.health }),
    stat('Ingress', fmt(ingress), 'L7 관측 · Pod 합계', { metric: ingress }),
    stat('Worst endpoint p95', fmt(worstP95), '개별 p95 최대값', { metric: worstP95 }),
    stat('DNS requests', fmt(dnsQ), 'Workload 질의량', { metric: dnsQ }),
    stat('PVC references', web ? '1' : '0', '마운트 선언'),
  ];

  const inspect = (id) => {
    if (id === 'vip') return inspectorFor(snap, vip, { kicker: 'NAMESPACE / vip', note: '공유 VIP입니다. Namespace별 수치는 L7 attribution이 필요합니다.' });
    if (id === 'gw') return inspectorFor(snap, E.gateway, { kicker: 'NAMESPACE / gw' });
    if (id === 'svc') return inspectorFor(snap, svc, { kicker: 'NAMESPACE / svc', sub: `${svc.attrs['Ready endpoints']} / ${svc.attrs['Declared endpoints']} Ready` });
    if (id === 'dns') return inspectorFor(snap, E.dns, { kicker: 'SHARED / dns', actions: [navNs(snap, 'kube-system')] });
    if (id === 'external') return inspectorFor(snap, E.external, { kicker: 'EXTERNAL / external', note: '외부 물리 경로는 미관측입니다. 관측된 Egress flow만 표시합니다.' });
    if (id === 'other' && otherEntity) return inspectorFor(snap, otherEntity, { kicker: 'CROSS-NS / ' + otherEntity.id, actions: [navNs(snap, otherEntity.namespace)], extraRows: cross ? [['Cross-ns flow', fmt(cross.metrics.requests) + ' · ' + cross.evidence]] : [] });
    if (id === 'nostorage') return inspectorStatic({ kicker: 'STORAGE / none', title: 'No PVC declared', health: 'healthy', rows: [['PVC', '0']], source: 'Kubernetes API', note: 'ephemeral volume은 별도 표시 가능' });
    if (id.startsWith('host-')) { const h = E[id.slice(5)]; return inspectorFor(snap, h, { kicker: 'NODE / ' + h.id, actions: [navNode(snap, h.id)] }); }
    if (['pvc', 'pv', 'sc', 'nas'].includes(id)) return storageInspect(snap, id);
    const p = E[id];
    if (p && p.kind === 'Pod') return inspectorFor(snap, p, { kicker: 'POD / ' + p.id, actions: [navNode(snap, p.refs.node)] });
    return inspectorFor(snap, svc, { kicker: 'NAMESPACE / svc' });
  };

  const sig = (h, target, okText, badText) => ({ health: h, target, text: h === 'healthy' ? okText : badText });
  const badPod = pods.find((p) => p.health === 'critical');
  const signals = [
    sig(badPod ? 'critical' : pods.some((p) => p.health === 'unknown') ? 'unknown' : 'healthy', 'Endpoint', 'Ready / probe 정상', badPod ? `${E[badPod.refs.node].name} 연결 실패` : '판정 불가 (stale)'),
    sig(E.dns.health, 'CoreDNS', '공유 DNS 정상', E.dns.health === 'unknown' ? '판정 불가 (stale)' : '공유 DNS 지연 관측'),
    sig(vip.health, 'Service VIP', 'Probe 정상', vip.health === 'unknown' ? '판정 불가 (stale)' : '외부 접근 실패'),
    web ? sig(E.nas.health === 'critical' ? 'critical' : 'healthy', 'Storage', 'PVC Bound · I/O 미관측', 'NAS I/O probe 실패, PVC Bound 유지') : { health: 'healthy', target: 'Storage', text: 'PVC 없음' },
  ];

  return {
    page: 'namespace',
    heading: 'Namespace Health & Traffic Topology',
    subtitle: 'Service quality / workload dependencies / shared infrastructure',
    scopeTag: `${c.cluster_id} / ${c.cni}`,
    target: { label: 'Namespace', value: ns, options: NAMESPACES.map((x) => ({ value: x, label: x })) },
    filters: DETAIL_FILTERS,
    stats,
    graph: { title: '01 / Namespace live topology', hint: '구성 요소 선택: Inspector · 흐름: 합성 예시', viewBox: [1160, 650], minWidth: 880, zones, nodes, edges: scaleWidths(edges), legend: DETAIL_LEGEND },
    defaultSelected: 'svc',
    inspect,
    table: {
      title: '03 / Workload & Endpoint quality', hint: '행 선택: 상세 조회',
      cols: ['Workload / Pod', 'Node', 'Endpoint', 'RPS', 'p95', 'DNS QPS'],
      rows: pods.map((p) => ({ id: p.id, cells: [{ text: p.name }, { text: E[p.refs.node].name }, { text: p.attrs.Endpoint, cls: p.attrs.Endpoint === 'Ready' ? '' : 'status-bad' }, { text: fmt(p.metrics.requests).replace(' RPS', '') }, { text: fmt(p.metrics.p95) }, { text: fmt(p.metrics.dns).replace(' QPS', '') }] })),
    },
    signals: { title: '04 / Health signals', hint: '원인 후보 / 관측 범위', cols: ['상태', '대상', '관측 신호'], rows: signalRows(signals) },
    stamp: dataStamp(snap),
    footer: DETAIL_FOOTER,
  };
}

function systemView(snap) {
  const E = snap.entities;
  const c = snap.cluster;
  const cps = ['cp1', 'cp2', 'cp3'].map((id) => E[id]);
  const members = ['et1', 'et2', 'et3'].map((id) => E[id]);
  const workers = ['w1', 'w2', 'w3'].map((id) => E[id]);
  const L = c.leaders;
  const apiH = worstHealth(cps.map((x) => x.health));
  const etcdH = worstHealth(members.map((x) => x.health));
  const cniH = worstHealth(workers.map((x) => x.health));
  const apiRps = sumMetrics(cps.map((x) => x.metrics.api_requests), 'api_requests');
  const wal = maxMetric(members.map((m) => m.metrics.wal_p99), 'worst_wal');
  const drop = maxMetric(workers.map((w) => w.metrics.drop), 'worst_drop');
  const stale = c.collector_state === 'connected' ? '' : ' · stale';
  const short = (id) => 'CP-0' + id.slice(2);

  const nodes = [
    viewNode(null, { id: 'clients', x: 410, y: 25, w: 320, h: 60, name: 'Application Namespaces', sub: 'web / api → shared services', health: 'healthy', observation: 'observed' }),
    viewNode(E.dns, { id: 'dns', x: 110, y: 175, w: 260, h: 65, name: 'CoreDNS / kube-system', sub: dnsSub(snap) }),
    viewNode(null, { id: 'api', x: 450, y: 175, w: 260, h: 65, name: 'API Server / active-active', sub: '3 instances' + stale, health: apiH, observation: cps[0].observation }),
    viewNode(null, { id: 'scheduler', x: 800, y: 175, w: 260, h: 65, name: 'Scheduler / Controller', sub: `${short(L.scheduler)} / ${short(L.controller)} leaders` + stale, health: c.collector_state === 'connected' ? 'healthy' : 'unknown', observation: cps[0].observation }),
    viewNode(null, { id: 'etcd', x: 450, y: 350, w: 260, h: 65, name: 'etcd / external or static', sub: `Leader ${E[L.etcd].name.replace(' ', '-')} · ${sv(wal)}` + stale, health: etcdH, observation: members[0].observation }),
    viewNode(null, { id: 'cni', x: 110, y: 350, w: 260, h: 65, name: c.cni + ' / Node agents', sub: 'Worker agents · worst drop ' + sv(drop) + stale, health: cniH, observation: workers[0].observation }),
    viewNode(E.upstream, { id: 'upstream', x: 800, y: 350, w: 260, h: 65, sub: '외부 경로 미관측' }),
  ];
  const obs = c.collector_state === 'connected' ? 'observed' : 'stale';
  const hOr = (h) => (obs === 'stale' ? 'unknown' : h);
  const edges = scaleWidths([
    viewEdge(synth('dns', hOr(E.dns.health === 'degraded' ? 'degraded' : 'healthy'), obs, { queries: E.dns.metrics.queries }), { id: 'clients-dns', a: 'clients', b: 'dns', d: 'M500 85V105H240V175', cat: 'dns', w: 4, lx: 260, ly: 100 }),
    viewEdge(synth('control', hOr('healthy'), obs), { id: 'clients-api', a: 'clients', b: 'api', d: 'M570 85V175', cat: 'control', w: 2, label: 'API requests', lx: 580, ly: 135 }),
    viewEdge(synth('control', hOr('healthy'), obs), { id: 'scheduler-api', a: 'scheduler', b: 'api', d: 'M800 205H710', cat: 'control', w: 2, label: 'watch / write', lx: 725, ly: 198 }),
    viewEdge(synth('control', hOr(etcdH === 'degraded' ? 'degraded' : 'healthy'), obs), { id: 'api-etcd', a: 'api', b: 'etcd', d: 'M580 240V350', cat: 'control', w: 3, label: 'read / write', lx: 590, ly: 298 }),
    viewEdge(synth('control', hOr('healthy'), obs), { id: 'cni-api', a: 'cni', b: 'api', d: 'M370 380H410V205H450', cat: 'control', w: 2, label: 'watch', lx: 380, ly: 370 }),
    viewEdge(snap.edges['dns-upstream'], { a: 'dns', b: 'upstream', d: 'M370 230H390V460H930V415', cat: 'dns', w: 2, lx: 700, ly: 453 }),
  ]);

  const nsHealth = c.collector_state !== 'connected' ? 'unknown' : worstHealth([E.dns.health, apiH, etcdH, cniH]);
  const stats = [
    healthStat('Namespace health', nsHealth, '시스템 컴포넌트'),
    stat('DNS requests', fmt(E.dns.metrics.queries), '클러스터 전체', { metric: E.dns.metrics.queries }),
    stat('DNS replicas', E.dns.attrs.Replicas.replace(/ /g, ''), 'Ready'),
    stat('API RPS', fmt(apiRps), '3 instances 합계', { metric: apiRps }),
    stat('etcd WAL', fmt(wal), '최대 p99', { metric: wal }),
    stat('PVC references', '0', '예시'),
  ];

  const inspect = (id) => {
    if (id === 'dns') return inspectorFor(snap, E.dns, { kicker: 'KUBE-SYSTEM / dns' });
    if (id === 'upstream') return inspectorFor(snap, E.upstream, { kicker: 'EXTERNAL / upstream', note: '기본 CoreDNS 지표로는 upstream 경로를 확인할 수 없습니다. 연결선은 추정(Inferred)입니다.' });
    if (id === 'api') return inspectorStatic({ kicker: 'KUBE-SYSTEM / api', title: 'API Server / active-active', health: apiH, rows: cps.map((x) => [x.name, `${fmt(x.metrics.api_requests)} · write p99 ${fmt(x.metrics.api_write_p99)}`]).concat([['APF queue (max)', fmt(maxMetric(cps.map((x) => x.metrics.apf_queue), 'apf'))]]), meta: [['cluster_id', c.cluster_id]], source: 'kube-apiserver /metrics', note: 'API Server는 active-active이며 단일 리더가 없습니다.', actions: cps.map((x) => navNode(snap, x.id)) });
    if (id === 'scheduler') return inspectorStatic({ kicker: 'KUBE-SYSTEM / leases', title: 'Scheduler / Controller', health: c.collector_state === 'connected' ? 'healthy' : 'unknown', rows: [['kube-scheduler lease', E[L.scheduler].name], ['kube-controller-manager lease', E[L.controller].name], ['etcd Raft leader (별개)', E[L.etcd].name]], meta: [['cluster_id', c.cluster_id]], source: 'kube-system Lease holderIdentity', note: 'Scheduler, Controller Manager, etcd 리더는 서로 독립적으로 선출됩니다.', actions: [navNode(snap, L.scheduler), navNode(snap, L.controller)] });
    if (id === 'etcd') return inspectorStatic({ kicker: 'KUBE-SYSTEM / etcd', title: 'etcd / external or static', health: etcdH, rows: members.map((m) => [m.name + (L.etcd === m.id ? ' · LEADER' : ''), `WAL p99 ${fmt(m.metrics.wal_p99)} · pending ${fmt(m.metrics.proposals_pending)}`]).concat([['Quorum', members[0].attrs.Quorum]]), meta: [['cluster_id', c.cluster_id]], source: 'etcd /metrics + endpoint status', note: 'etcd는 설치 방식에 따라 kube-system Pod가 아닐 수 있습니다. 공유 인프라로 표시.', actions: members.map((m) => navNode(snap, m.refs.node)) });
    if (id === 'cni') return inspectorStatic({ kicker: 'KUBE-SYSTEM / cni', title: c.cni + ' / Node agents', health: cniH, rows: workers.map((w) => [w.name, `${w.attrs['Agent state']} · drop ${fmt(w.metrics.drop)}`]), meta: [['cluster_id', c.cluster_id]], source: 'CNI agent metrics', note: '정책에 의한 정상 Deny와 의도하지 않은 Drop은 분리해야 합니다.', actions: workers.map((w) => navNode(snap, w.id)) });
    return inspectorStatic({ kicker: 'KUBE-SYSTEM / clients', title: 'Application Namespaces', health: 'healthy', rows: [['Namespaces', 'web, api']], meta: [['cluster_id', c.cluster_id]], source: 'Kubernetes API', note: '', actions: [navNs(snap, 'web'), navNs(snap, 'api')] });
  };

  const comp = [['dns', 'CoreDNS / kube-system', E.dns.health, dnsSub(snap)], ['api', 'API Server / active-active', apiH, `${fmt(apiRps)} (합계)`], ['scheduler', 'Scheduler / Controller', c.collector_state === 'connected' ? 'healthy' : 'unknown', `${short(L.scheduler)} / ${short(L.controller)} leaders`], ['etcd', 'etcd', etcdH, 'WAL p99 max ' + fmt(wal)], ['cni', c.cni + ' / Node agents', cniH, 'worst drop ' + fmt(drop)]];
  return {
    page: 'namespace',
    heading: 'Namespace Health & Traffic Topology',
    subtitle: 'Service quality / workload dependencies / shared infrastructure',
    scopeTag: `${c.cluster_id} / ${c.cni}`,
    target: { label: 'Namespace', value: 'kube-system', options: NAMESPACES.map((x) => ({ value: x, label: x })) },
    filters: DETAIL_FILTERS,
    stats,
    graph: { title: '01 / Namespace live topology', hint: '구성 요소 선택: Inspector · 흐름: 합성 예시', viewBox: [1160, 650], minWidth: 880, zones: [{ x: 25, y: 120, w: 1110, h: 445, title: 'KUBE-SYSTEM / SHARED SERVICES' }], nodes, edges, legend: DETAIL_LEGEND },
    defaultSelected: 'api',
    inspect,
    table: { title: '03 / Workload & Endpoint quality', hint: '행 선택: 상세 조회', cols: ['Component', 'State', 'Signal'], rows: comp.map(([id, name, h, sig]) => ({ id, cells: [{ text: name }, { text: healthLabel(h), cls: { critical: 'status-bad', degraded: 'status-warn', unknown: 'status-unknown' }[h] || '' }, { text: sig }] })) },
    signals: { title: '04 / Health signals', hint: '원인 후보 / 관측 범위', cols: ['상태', '대상', '관측 신호'], rows: signalRows([{ health: E.dns.health, target: 'CoreDNS', text: 'DNS QPS / SERVFAIL ' + fmt(E.dns.metrics.servfail) }, { health: etcdH, target: 'etcd', text: 'WAL / API latency' }, { health: cniH, target: 'CNI', text: 'Node flow / drops' }]) },
    stamp: dataStamp(snap),
    footer: DETAIL_FOOTER,
  };
}
