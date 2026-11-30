// Scenario overlays applied on a base snapshot, followed by derivation of aggregates.
// Views never hard-code scenario values: they read the resulting snapshot only.
import { metric, DEMO_TIME } from './template.js';
import { worstHealth } from '../../domain/model.js';

export const SCENARIOS = [
  { id: 'normal', label: '정상 운영' },
  { id: 'cni', label: 'Worker-02 CNI 장애' },
  { id: 'dns', label: 'CoreDNS 과부하' },
  { id: 'etcd', label: 'etcd 디스크 지연' },
  { id: 'vip', label: 'Service VIP 장애' },
  { id: 'storage', label: '스토리지 장애' },
  { id: 'stale', label: 'Collector 지연 (Stale)' },
];

/** Which scenarios each screen can represent (docs/01: unsupported → disabled). */
export const SCENARIO_SUPPORT = {
  cluster: ['normal', 'cni', 'dns', 'etcd', 'vip', 'stale'],
  namespace: ['normal', 'cni', 'dns', 'etcd', 'vip', 'storage', 'stale'],
  node: ['normal', 'cni', 'dns', 'etcd', 'vip', 'storage', 'stale'],
};

function toolkit(snap) {
  const E = (id) => {
    const e = snap.entities[id];
    if (!e) throw new Error('unknown entity ' + id);
    return e;
  };
  const ED = (id) => {
    const e = snap.edges[id];
    if (!e) throw new Error('unknown edge ' + id);
    return e;
  };
  return {
    observed(id) { E(id).observation = 'observed'; },
    health(ids, h) { for (const id of [].concat(ids)) E(id).health = h; },
    value(id, key, value) { const m = E(id).metrics[key]; m.value = value; },
    attr(id, key, value) { E(id).attrs[key] = value; },
    summary(id, text) { E(id).summary = text; },
    edgeHealth(ids, h) { for (const id of [].concat(ids)) ED(id).health = h; },
    edgeLabel(id, text) { ED(id).labelOverride = text; },
    edgeValue(id, key, value) { ED(id).metrics[key].value = value; },
    edges(pred) { return Object.values(snap.edges).filter(pred).map((e) => e.id); },
    signals(list) { snap.signals = list.map(([health, target, text]) => ({ health, target, text })); },
  };
}

const OVERLAYS = {
  normal(t) {
    t.signals([
      ['healthy', 'etcd', 'Quorum 3/3 · 리더 유지'],
      ['healthy', 'CNI', '노드 간 연결 정상'],
      ['healthy', 'CoreDNS', 'SERVFAIL 0.1%'],
    ]);
  },
  cni(t) {
    t.health(['w2', 'nginx-02'], 'critical');
    t.attr('w2', 'Agent state', 'Degraded');
    t.value('w2', 'drop', 28);
    t.value('w2', 'rtt', null); t.attr('w2', 'Inter-node RTT', 'Timeout');
    t.summary('w2', 'Node Ready · CNI drop 28%');
    t.attr('nginx-02', 'Endpoint', 'NotReady');
    t.attr('nginx-02', 'Probe', 'Failed');
    t.value('nginx-02', 'requests', 0);
    t.value('nginx-02', 'p95', null);
    t.value('nginx-02', 'err5xx', null);
    t.value('nginx-02', 'dns', 0);
    t.value('nginx-02', 'rx', null);
    t.value('nginx-02', 'tx', null);
    t.summary('nginx-02', '0 RPS · timeout');
    t.value('gateway', 'p95', 185);
    t.edgeHealth(t.edges((e) => ['w2', 'nginx-02'].some((x) => e.source_id === x || e.destination_id === x) && e.kind !== 'storage'), 'critical');
    t.edgeLabel('svc-web-nginx-02', '0 RPS / drop');
    t.signals([
      ['critical', 'Worker-02', 'Policy drop 28% · 연결 실패'],
      ['critical', 'nginx-02', 'Endpoint 접근 실패'],
      ['degraded', 'Service', 'Ready 2/3 · 처리량 감소'],
    ]);
  },
  dns(t) {
    t.health(['dns', 'nginx-01', 'nginx-02', 'backend-01'], 'degraded');
    t.value('dns', 'p95', 240);
    t.value('dns', 'servfail', 12);
    const vals = { 'nginx-01': [260, 250, 620], 'nginx-02': [240, 310, 920], 'backend-01': [160, 290, 560] };
    for (const [id, [rps, p95, dns]] of Object.entries(vals)) {
      t.value(id, 'requests', rps); t.value(id, 'p95', p95); t.value(id, 'dns', dns);
    }
    t.value('gateway', 'p95', 310);
    t.edgeHealth(t.edges((e) => e.kind === 'dns' && e.evidence === 'observed'), 'degraded');
    t.signals([
      ['degraded', 'CoreDNS', 'SERVFAIL 12% · p95 240 ms'],
      ['degraded', 'Workloads', 'DNS timeout / 재시도 증가'],
    ]);
  },
  etcd(t) {
    t.health(['et1', 'cp1', 'cp2', 'cp3'], 'degraded');
    t.value('et1', 'wal_p99', 85);
    for (const i of [1, 2, 3]) {
      t.value('et' + i, 'proposals_pending', 36);
      t.value('cp' + i, 'api_requests', 165);
      t.value('cp' + i, 'api_write_p99', 920);
      t.value('cp' + i, 'apf_queue', 42);
      t.edgeValue('apivip-cp' + i, 'requests', 165);
    }
    t.edgeHealth(t.edges((e) => e.kind === 'control' && e.source_id !== 'client'), 'degraded');
    t.signals([
      ['degraded', 'etcd-01', 'WAL fsync p99 85 ms'],
      ['degraded', 'API Server', '쓰기 지연 · APF 대기 증가'],
    ]);
  },
  vip(t) {
    t.health('svcvip', 'critical');
    t.health('gateway', 'degraded');
    t.attr('svcvip', 'Probe', 'Failed');
    t.summary('svcvip', 'External probe FAILED');
    t.value('svcvip', 'throughput', 0);
    t.edgeValue('svcvip-gateway', 'throughput', 0);
    for (const id of ['nginx-01', 'nginx-02', 'backend-01']) {
      t.value(id, 'requests', 0); t.value(id, 'p95', null); t.value(id, 'err5xx', null); t.value(id, 'rx', null); t.value(id, 'tx', null);
      t.summary(id, 'Internal probe OK · ingress 0');
    }
    t.value('gateway', 'p95', null);
    t.edgeHealth(['client-svcvip', 'svcvip-gateway'], 'critical');
    for (const id of t.edges((e) => e.kind === 'ingress')) t.edgeLabel(id, '0 / blocked');
    t.edgeLabel('client-svcvip', '0 / blocked');
    t.signals([
      ['critical', 'Service VIP', '외부 probe 실패 · 0 RPS'],
      ['healthy', 'Pod Endpoint', '내부 직접 접근 정상'],
      ['healthy', 'API VIP', '관리 API 정상'],
    ]);
  },
  storage(t) {
    t.health('nas', 'critical');
    t.observed('nas'); // the failed probe is itself an observation; I/O metrics stay not_observed
    t.attr('nas', 'Probe', 'Failed (예시)');
    t.summary('nas', 'Mount / I/O probe 실패');
    t.edgeHealth('pv-nas', 'critical');
    t.signals([
      ['critical', 'NFS / NAS', 'Mount / I/O probe 실패 · PVC Bound 유지'],
      ['degraded', 'web Workloads', 'RWX 볼륨 사용 Pod 영향 가능'],
      ['healthy', 'CNI / DNS', '정상'],
    ]);
  },
  stale(t, snap) {
    const staleAt = '2026-11-27T06:53:00Z';
    snap.cluster.collector_state = 'disconnected';
    snap.cluster.observed_at = staleAt;
    for (const e of Object.values(snap.entities)) {
      if (e.observation === 'not_observed') continue;
      e.observation = 'stale'; e.observed_at = staleAt; e.health = 'unknown';
      for (const m of Object.values(e.metrics)) if (m.observation === 'observed') { m.observation = 'stale'; m.observed_at = staleAt; }
    }
    for (const e of Object.values(snap.edges)) {
      if (e.observation === 'not_observed') continue;
      e.observation = 'stale'; e.observed_at = staleAt; e.health = 'unknown';
      for (const m of Object.values(e.metrics)) if (m.observation === 'observed') { m.observation = 'stale'; m.observed_at = staleAt; }
    }
    t.signals([
      ['unknown', 'Collector', '마지막 수집 06:53:00Z · 7분 지연 · 연결 끊김'],
      ['unknown', 'Cluster health', '판정 불가 (마지막 값은 stale 표시, 정상으로 간주하지 않음)'],
    ]);
  },
};

/** Recompute aggregates so every view reads consistent numbers. */
export function derive(snap) {
  const E = snap.entities;
  const pods = Object.values(E).filter((e) => e.kind === 'Pod');
  const copy = (m, name) => (m ? { ...m, name } : m);
  const sumOf = (list, name, unit, src) => {
    const obs = list.some((m) => m.observation === 'stale') ? 'stale' : 'observed';
    const vals = list.map((m) => m.value);
    return metric(name, vals.every((v) => typeof v === 'number') ? vals.reduce((a, v) => a + v, 0) : null, unit, src, 60, obs, list[0]?.observed_at ?? DEMO_TIME);
  };

  for (const svc of Object.values(E).filter((e) => e.kind === 'Service')) {
    const mine = pods.filter((p) => p.refs.service === svc.id);
    svc.metrics.requests = sumOf(mine.map((p) => p.metrics.requests), 'requests', 'requests/s', 'L7 request counter (sum of endpoints)');
    const ready = mine.filter((p) => p.attrs.Endpoint === 'Ready').length;
    svc.attrs['Ready endpoints'] = ready;
    svc.refs.pods = mine.map((p) => p.id);
    if (svc.health === 'healthy' && ready < mine.length) svc.health = 'degraded';
    if (snap.cluster.collector_state !== 'connected') svc.health = 'unknown';
    for (const p of mine) snap.edges[`${svc.id}-${p.id}`].metrics.requests = copy(p.metrics.requests, 'requests');
    snap.edges[`gateway-${svc.id}`].metrics.requests = copy(svc.metrics.requests, 'requests');
  }
  const svcs = Object.values(E).filter((e) => e.kind === 'Service');
  E.gateway.metrics.requests = sumOf(svcs.map((s) => s.metrics.requests), 'requests', 'requests/s', 'gateway request counter');
  for (const p of pods) snap.edges[`${p.id}-dns`].metrics.queries = copy(p.metrics.dns, 'queries');
  E.dns.metrics.queries = sumOf(pods.map((p) => p.metrics.dns), 'queries', 'queries/s', 'coredns_dns_requests_total');

  // Cluster health: known failures dominate; collector loss → unknown. Not-observed-by-design items
  // (NAS I/O, upstream DNS) are reported separately, never counted as healthy.
  const core = Object.values(E).filter((e) => e.observation !== 'not_observed');
  snap.cluster.health = snap.cluster.collector_state !== 'connected' ? 'unknown' : worstHealth(core.map((e) => e.health).filter((h) => h !== 'unknown').concat('healthy'));
  snap.cluster.unobserved = Object.values(E).filter((e) => e.observation === 'not_observed').map((e) => e.id);
  return snap;
}

export function applyScenario(snap, scenarioId) {
  const fn = OVERLAYS[scenarioId];
  if (!fn) throw new Error('unknown scenario ' + scenarioId);
  snap.scenario = scenarioId;
  fn(toolkit(snap), snap);
  return derive(snap);
}
