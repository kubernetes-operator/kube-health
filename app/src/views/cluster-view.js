// Cluster Overview — approved v0.1 layout (reference/cluster-v01.html), driven by the snapshot.
import { fmt } from '../domain/format.js';
import {
  viewNode, viewEdge, aggregateEdge, scaleWidths, sv, staleSuffix, stat, healthStat, worstOf,
  inspectorFor, inspectorStatic, navNode, navNs, signalRows, dataStamp,
} from './common.js';
import { worstHealth } from '../domain/model.js';

// [layoutId, x, y, w, h, entityId]  — coordinates copied from v0.1
const NODE_LAYOUT = [
  ['client', 30, 28, 170, 58, 'client'], ['apivip', 300, 28, 170, 58, 'apivip'], ['svcVip', 755, 28, 190, 58, 'svcvip'], ['external', 1040, 28, 170, 58, 'external'],
  ['cp1', 45, 151, 180, 76, 'cp1'], ['cp2', 250, 151, 180, 76, 'cp2'], ['cp3', 455, 151, 180, 76, 'cp3'],
  ['et1', 45, 267, 180, 60, 'et1'], ['et2', 250, 267, 180, 60, 'et2'], ['et3', 455, 267, 180, 60, 'et3'],
  ['gateway', 755, 151, 190, 70, 'gateway'], ['dns', 1030, 151, 180, 70, 'dns'], ['service', 755, 275, 190, 58, null],
  ['cni1', 45, 408, 330, 62, 'w1'], ['cni2', 455, 408, 330, 62, 'w2'], ['cni3', 865, 408, 330, 62, 'w3'],
  ['pod1', 65, 510, 290, 66, 'nginx-01'], ['pod2', 475, 510, 290, 66, 'nginx-02'], ['pod3', 885, 510, 290, 66, 'backend-01'],
  ['pvc', 45, 660, 180, 58, 'pvc'], ['pv', 295, 660, 180, 58, 'pv'], ['sc', 545, 660, 180, 58, 'sc'], ['nas', 1010, 660, 185, 58, 'nas'],
];

// [edgeId(s), filterCat, path, defaultWidth, showLabel, lx, ly]  — paths copied from v0.1
const EDGE_LAYOUT = [
  ['client-apivip', 'control', 'M200 49 H300', 2, true, 246, 44],
  ['client-svcvip', 'ingress', 'M200 70 H235 V99 H725 V70 H755', 4, true, 640, 94],
  ['apivip-cp1', 'control', 'M340 86 V112 H135 V151', 2, false],
  ['apivip-cp2', 'control', 'M385 86 V151', 3, false],
  ['apivip-cp3', 'control', 'M430 86 V112 H545 V151', 2, false],
  ['cp1-et1', 'etcd', 'M135 227 V267', 2, false],
  ['cp2-et2', 'etcd', 'M340 227 V267', 2, false],
  ['cp3-et3', 'etcd', 'M545 227 V267', 2, false],
  ['et1-et2', 'etcd', 'M225 297 H250', 2, false],
  ['et1-et3', 'etcd', 'M135 327 V345 H545 V327', 2, true, 340, 340],
  ['svcvip-gateway', 'ingress', 'M850 86 V151', 5, true, 860, 120],
  [['gateway-svc-web', 'gateway-svc-api'], 'ingress', 'M850 221 V275', 5, true, 860, 252, 'gateway', 'service'],
  ['svc-web-nginx-01', 'ingress', 'M780 333 V369 H110 V408 M110 470 V510', 4, true, 130, 385, 'service', 'pod1'],
  ['svc-web-nginx-02', 'ingress', 'M825 333 V383 H600 V408 M600 470 V510', 4, true, 625, 397, 'service', 'pod2'],
  ['svc-api-backend-01', 'ingress', 'M885 333 V368 H1000 V408 M1000 470 V510', 3, true, 1030, 383, 'service', 'pod3'],
  ['w1-w2', 'cni', 'M375 438 H455', 3, true, 384, 429],
  ['w2-w3', 'cni', 'M785 438 H865', 3, true, 795, 429],
  ['nginx-01-dns', 'dns', 'M355 540 H395 V390 H1130 V221', 2, true, 405, 389],
  ['nginx-02-dns', 'dns', 'M765 550 H810 V399 H1160 V221', 2, true, 820, 396],
  ['backend-01-dns', 'dns', 'M1175 540 H1223 V187 H1210', 2, true, 1177, 487],
  ['backend-01-external', 'egress', 'M1130 510 V484 H1231 V57 H1210', 4, true, 1177, 96],
  ['nginx-02-external', 'egress', 'M740 576 V606 H1235 V44 H1210', 2, true, 1080, 601],
  ['nginx-01-pvc', 'storage', 'M180 576 V660', 1.5, true, 190, 625],
  ['nginx-02-pvc', 'storage', 'M620 576 V632 H160 V660', 1.5, true, 435, 627],
  ['pvc-pv', 'storage', 'M225 689 H295', 1.5, true, 245, 682],
  ['pv-sc', 'storage', 'M475 689 H545', 1.5, true, 493, 682],
  ['pv-nas', 'storage', 'M385 718 V737 H1100 V718', 1.5, true, 665, 732],
];

const ZONES = [
  [20, 118, 640, 240, 'CONTROL PLANE / ETCD'], [735, 118, 490, 240, 'SERVICE / DNS'],
  [25, 390, 370, 203, 'NODE 01'], [435, 390, 370, 203, 'NODE 02'], [845, 390, 370, 203, 'NODE 03'],
  [25, 638, 1190, 88, 'STORAGE DEPENDENCIES'],
];

export const CLUSTER_FILTERS = [['all', '전체'], ['ingress', 'Ingress'], ['egress', 'Egress'], ['cni', 'CNI'], ['dns', 'DNS'], ['control', 'Control Plane'], ['etcd', 'etcd'], ['storage', 'Storage']];

const ENTITY_TO_LAYOUT = Object.fromEntries(NODE_LAYOUT.filter((n) => n[5]).map((n) => [n[5], n[0]]));

function nodeText(snap, layoutId, e) {
  const L = snap.cluster.leaders;
  const svcs = ['svc-web', 'svc-api'].map((id) => snap.entities[id]);
  const st = staleSuffix(e);
  const t = baseText();
  if (e?.summary) t.sub = e.summary + st;
  return t;
  function baseText() {
  switch (layoutId) {
    case 'client': return { sub: 'kubectl / application' };
    case 'apivip': return { sub: 'TCP 6443' };
    case 'svcVip': return { sub: 'HTTPS 443' + st };
    case 'external': return { sub: 'API / repository' + st };
    case 'cp1': case 'cp2': case 'cp3': {
      const role = L.scheduler === e.id ? 'Scheduler LEADER' : L.controller === e.id ? 'Controller LEADER' : 'Standby controllers';
      return { sub: 'API · ' + role + st };
    }
    case 'et1': case 'et2': case 'et3':
      return { name: e.name + (L.etcd === e.id ? ' · LEADER' : ''), sub: 'WAL p99  ' + sv(e.metrics.wal_p99) + st };
    case 'gateway': return { sub: 'HTTPRoute → Service' + st };
    case 'dns': return { sub: `${e.attrs.Replicas.split(' ')[0]} replicas · ${sv(e.metrics.queries, { thousands: true })}` + st };
    case 'service': {
      const ready = svcs.reduce((a, s) => a + s.attrs['Ready endpoints'], 0);
      const decl = svcs.reduce((a, s) => a + s.attrs['Declared endpoints'], 0);
      return { name: 'Service / EndpointSlice', sub: `${ready} / ${decl} Ready` + staleSuffix(svcs[0]) };
    }
    case 'cni1': case 'cni2': case 'cni3':
      return { name: e.name + ' / CNI', sub: `${e.attrs['Node Ready'] === 'True' ? 'Ready' : 'NotReady'} · CPU ${sv(e.metrics.cpu)} · ${sv(e.metrics.drop)} drop` + st };
    case 'pod1': case 'pod2': case 'pod3':
      return { name: `${e.namespace} / ${e.name}`, sub: `${sv(e.metrics.requests)} · p95 ${sv(e.metrics.p95)}` + st };
    case 'pvc': return { name: 'PVC / ' + e.name, sub: `${e.attrs.Phase} · ${e.attrs['Access mode']}` };
    case 'pv': return { name: 'PV / ' + e.name, sub: `${e.metrics.used.value} / ${sv(e.metrics.capacity)}*` + st };
    case 'sc': return { name: 'StorageClass', sub: e.name };
    case 'nas': return { sub: 'Backend exporter · I/O 미수집' };
    default: return { sub: '' };
  }
  }
}

export function clusterView(snap) {
  const E = snap.entities;
  const svcs = ['svc-web', 'svc-api'].map((id) => E[id]);
  const serviceHealth = worstHealth(svcs.map((s) => s.health));

  const nodes = NODE_LAYOUT.map(([lid, x, y, w, h, eid]) => {
    const e = eid ? E[eid] : null;
    const t = nodeText(snap, lid, e);
    return viewNode(e, { id: lid, x, y, w, h, name: t.name ?? e?.name, sub: t.sub, health: e ? undefined : serviceHealth, observation: e ? undefined : svcs[0].observation });
  });

  const edges = scaleWidths(EDGE_LAYOUT.map(([ids, cat, d, w, showLabel, lx, ly, a, b]) => {
    const list = [].concat(ids).map((id) => snap.edges[id]);
    const edge = list.length > 1 ? aggregateEdge(list, 'gateway-service', 'ingress') : list[0];
    const va = a ?? ENTITY_TO_LAYOUT[edge.source_id];
    const vb = b ?? ENTITY_TO_LAYOUT[edge.destination_id];
    const ve = viewEdge(edge, { id: [].concat(ids).join('+'), a: va, b: vb, d, cat, w, lx, ly });
    if (!showLabel) ve.label = '';
    return ve;
  }));

  // ---- KPI (v0.1 tiles)
  const c = snap.cluster;
  const workers = ['w1', 'w2', 'w3'].map((id) => E[id]);
  const members = ['et1', 'et2', 'et3'].map((id) => E[id]);
  const drop = worstOf(workers.map((w) => w.metrics.drop), 'worst_drop');
  const wal = worstOf(members.map((m) => m.metrics.wal_p99), 'worst_wal');
  const stats = [
    healthStat('Cluster health', c.health, c.collector_state === 'connected' ? '관측 데이터 종합' : 'Collector 연결 끊김'),
    stat('Ingress requests', fmt(E.gateway.metrics.requests), 'Gateway 관측', { metric: E.gateway.metrics.requests }),
    stat('Service p95', fmt(E.gateway.metrics.p95), '서비스 요청 지연', { metric: E.gateway.metrics.p95 }),
    stat('Worst node drop', fmt(drop), '관측 verdict 기준 · 최댓값', { metric: drop }),
    stat('DNS load', fmt(E.dns.metrics.queries), 'CoreDNS 처리량', { metric: E.dns.metrics.queries }),
    stat('etcd WAL p99', fmt(wal), '최대 멤버 지연', { metric: wal }),
  ];

  // ---- Inspector
  const inspect = (lid) => {
    const def = NODE_LAYOUT.find((n) => n[0] === lid) ?? NODE_LAYOUT.find((n) => n[0] === 'cni2');
    const eid = def[5];
    const cat = { client: 'edge', apivip: 'edge', svcVip: 'edge', external: 'edge', gateway: 'service', dns: 'dns', pvc: 'storage', pv: 'storage', sc: 'storage', nas: 'storage' }[lid]
      ?? (lid.startsWith('cp') ? 'control' : lid.startsWith('et') ? 'etcd' : lid.startsWith('cni') ? 'cni' : 'service');
    if (!eid) {
      const ready = svcs.reduce((a, s) => a + s.attrs['Ready endpoints'], 0);
      const decl = svcs.reduce((a, s) => a + s.attrs['Declared endpoints'], 0);
      return inspectorStatic({
        kicker: 'SERVICE / service',
        title: 'Service / EndpointSlice',
        health: serviceHealth,
        rows: [['Ready endpoints', `${ready} / ${decl}`], ['Ingress RPS', fmt(E.gateway.metrics.requests)], ...svcs.map((s) => [`${s.namespace} / ${s.name}`, `${s.attrs['Ready endpoints']} / ${s.attrs['Declared endpoints']} Ready · ${fmt(s.metrics.requests)}`])],
        meta: [['cluster_id', c.cluster_id], ['구성', '클러스터 내 Service 집계 (동일 단위 RPS 합)']],
        source: 'EndpointSlice API + Gateway / L7 telemetry',
        note: 'EndpointSlice는 상태와 연결 관계를 제공하며 실제 요청량과 지연은 별도 측정합니다.',
        actions: svcs.map((s) => navNs(snap, s.namespace)),
      });
    }
    const e = E[eid];
    const actions = [];
    if (e.kind === 'Pod') actions.push(navNode(snap, e.refs.node), navNs(snap, e.namespace));
    if (e.kind === 'Node') actions.push(navNode(snap, e.id));
    if (e.kind === 'EtcdMember') actions.push(navNode(snap, e.refs.node));
    if (e.id === 'dns') actions.push(navNs(snap, 'kube-system'));
    if (e.kind === 'PersistentVolumeClaim') actions.push(navNs(snap, e.namespace));
    return inspectorFor(snap, e, { kicker: `${cat.toUpperCase()} / ${lid}`, actions });
  };

  // ---- Tables
  const pods = ['nginx-01', 'nginx-02', 'backend-01'].map((id) => E[id]);
  const tableRows = pods.map((p) => {
    const na = (m) => (m.value === null ? 'N/A' : null);
    const rxtx = p.metrics.rx.value === null ? 'N/A' : `${p.metrics.rx.value}/${p.metrics.tx.value} Mb/s`;
    return {
      id: ENTITY_TO_LAYOUT[p.id],
      cells: [
        { text: `${p.namespace} / ${p.name}` },
        { text: p.attrs.Endpoint === 'Ready' ? '1/1' : '0/1' },
        { text: p.metrics.requests.value === null ? 'N/A' : String(p.metrics.requests.value) + (p.metrics.requests.observation === 'stale' ? ' (stale)' : '') },
        { text: na(p.metrics.p95) ?? fmt(p.metrics.p95) },
        { text: na(p.metrics.err5xx) ?? fmt(p.metrics.err5xx) },
        { text: rxtx },
      ],
    };
  });

  const unsupported = snap.scenario === 'storage';
  return {
    page: 'cluster',
    heading: 'Kubernetes Health & Traffic Topology',
    subtitle: 'Cluster overview / Service health / Infrastructure dependency',
    scopeTag: `${c.cluster_id} / ${c.cni} · DEMO`,
    target: null,
    filters: CLUSTER_FILTERS,
    stats,
    banner: unsupported ? 'Storage 시나리오는 승인된 v0.1 Cluster 화면에 정의되어 있지 않아 이 화면에서 선택할 수 없습니다. 현재 값은 다른 화면에서 선택된 스토리지 장애 데이터이며, 상세는 Namespace(web) 또는 Node 화면에서 확인하세요.' : null,
    graph: {
      title: '01 / Cluster live topology',
      hint: '노드 선택: 상세 지표 · 작은 점: 방향성 · 선 굵기: 계층 내 트래픽',
      viewBox: [1240, 750],
      minWidth: 950,
      zones: ZONES.map(([x, y, w, h, title]) => ({ x, y, w, h, title })),
      nodes,
      edges,
      legend: [
        { sample: '', text: '관측 트래픽(예시)' },
        { sample: 'dashed', text: '논리 관계 / DNS 점선' },
        { sample: 'warn', text: '경고 경로' },
        { sample: 'bad', text: '장애 경로' },
        { sample: 'unknown', text: '회색 점선 박스: 미관측/Stale' },
        { text: '회색: 정상 · 황색: 경고 · 적색: 장애' },
        { text: '단위가 다른 계층 간 선 굵기는 직접 비교하지 않음' },
      ],
    },
    defaultSelected: ({ normal: 'cni2', cni: 'cni2', dns: 'dns', etcd: 'et1', vip: 'svcVip', storage: 'nas', stale: 'cni2' })[snap.scenario] ?? 'cni2',
    inspect,
    table: { title: '03 / Workload service quality', hint: '최근 5분 예시', cols: ['Workload', 'Endpoint', 'RPS', 'p95', '5xx', 'RX/TX'], rows: tableRows },
    signals: { title: '04 / Health signals', hint: '시나리오에 따른 상관관계', cols: ['상태', '대상', '관측 신호'], rows: signalRows(snap.signals) },
    stamp: dataStamp(snap),
    footer: '이 화면은 실제 클러스터에 연결하지 않는 설계 목업입니다. 표시 수치와 경로는 모두 합성 예시이며, 흐름 애니메이션은 패킷 단위 재현이 아닙니다. 스토리지 점선은 선언된 마운트 및 바인딩 관계이며 실제 I/O 경로를 뜻하지 않습니다. 브라우저에서 인터넷 없이 실행됩니다.',
  };
}
