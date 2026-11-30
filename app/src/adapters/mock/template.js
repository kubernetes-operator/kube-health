// Deterministic demo topology template. Every object carries cluster_id + UID.
// Values reproduce the approved v0.1/v0.2 mockup numbers (all DEMO).

export const DEMO_TIME = '2026-11-27T07:00:00Z';
export const DEMO_SOURCE = 'demo-fixture';

export const CLUSTERS = [
  { cluster_id: 'prod-a', name: 'Production A', cni: 'Cilium', k8s_version: 'v1.34 (demo)', default_scenario: 'normal' },
  { cluster_id: 'prod-b', name: 'Production B', cni: 'Calico', k8s_version: 'v1.33 (demo)', default_scenario: 'cni' },
  { cluster_id: 'dev-c', name: 'Development C', cni: 'Cilium', k8s_version: 'v1.34 (demo)', default_scenario: 'dns' },
];

export const NAMESPACES = ['web', 'api', 'kube-system'];

/** metric factory */
export function metric(name, value, unit, source, window_seconds = 60, observation = 'observed', observed_at = DEMO_TIME) {
  if (observation === 'not_observed' || observation === 'not_supported') value = null;
  return { name, value, unit, source, observed_at, window_seconds, observation };
}

function uidFor(cid, id) {
  // deterministic pseudo UID, distinct per cluster even for identical names
  let h = 2166136261;
  for (const ch of cid + '/' + id) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  const hex = h.toString(16).padStart(8, '0');
  return `demo-${hex.slice(0, 4)}-${hex.slice(4)}-${cid}`;
}

export function buildBaseSnapshot(clusterDef) {
  const cid = clusterDef.cluster_id;
  const entities = {};
  const edges = {};

  const ent = (id, kind, name, opts = {}) => {
    entities[id] = {
      cluster_id: cid,
      id,
      uid: opts.uid === null ? null : uidFor(cid, id),
      kind,
      name,
      namespace: opts.namespace ?? null,
      health: opts.health ?? 'healthy',
      observation: opts.observation ?? 'observed',
      source: opts.source ?? DEMO_SOURCE,
      observed_at: DEMO_TIME,
      metrics: {},
      attrs: opts.attrs ?? {},
      refs: opts.refs ?? {},
      summary: null,
      note: opts.note ?? '',
    };
    for (const [k, v] of Object.entries(opts.metrics ?? {})) entities[id].metrics[k] = metric(k, ...v);
    return entities[id];
  };

  const edge = (id, source_id, destination_id, kind, evidence, opts = {}) => {
    edges[id] = {
      cluster_id: cid,
      id,
      source_id,
      destination_id,
      kind,
      evidence,
      health: opts.health ?? 'healthy',
      observation: opts.observation ?? 'observed',
      source: opts.source ?? DEMO_SOURCE,
      observed_at: DEMO_TIME,
      metrics: {},
      label: opts.label ?? '',
      labelOverride: null,
    };
    for (const [k, v] of Object.entries(opts.metrics ?? {})) edges[id].metrics[k] = metric(k, ...v);
    return edges[id];
  };

  // ---- Edge / external
  ent('client', 'External', 'External clients', { uid: null, attrs: { Scope: 'External source', Coverage: 'LB / edge observation required' }, source: 'L4 LB exporter / logs + edge probe' });
  ent('apivip', 'VIP', 'API VIP / L4', { uid: null, attrs: { Scope: 'Management ingress', Port: 'TCP 6443', Probe: 'OK', Coverage: 'LB / edge observation required' }, source: 'L4 LB exporter / kube-vip + probe' });
  ent('svcvip', 'VIP', 'Service VIP / L4', {
    uid: null,
    attrs: { Scope: 'Application ingress', Port: 'HTTPS 443', Probe: 'OK', Coverage: 'LB / edge observation required' },
    metrics: { throughput: [96, 'Mb/s', 'L4 LB exporter'] },
    source: 'L4 LB exporter / logs + CNI flow + edge probe',
  });
  ent('external', 'External', 'External services', {
    uid: null,
    attrs: { Scope: 'Egress destination', Destination: 'API / repository (예시)', 'Physical route': 'Not observed', Probe: 'OK' },
    source: 'CNI flow + egress probe',
  });

  // ---- Control plane (nodes host apiserver + leases), etcd members
  const leaders = { scheduler: 'cp1', controller: 'cp2', etcd: 'et1' };
  [1, 2, 3].forEach((i) => {
    ent('cp' + i, 'Node', 'Control-Plane 0' + i, {
      attrs: { role: 'control-plane', 'Node Ready': 'True', Runtime: 'containerd' },
      refs: { etcd: 'et' + i },
      metrics: {
        api_requests: [240, 'requests/s', 'apiserver_request_total'],
        api_write_p99: [68, 'ms', 'apiserver_request_duration_seconds'],
        cpu: [32, '%', 'node-exporter / cgroup'],
        memory: [46, '%', 'node-exporter / cgroup'],
        apf_queue: [0, 'count', 'apiserver_flowcontrol_current_inqueue_requests'],
      },
      source: 'Lease API + kube-apiserver /metrics + process/cgroup',
    });
    ent('et' + i, 'EtcdMember', 'etcd 0' + i, {
      attrs: { Quorum: '3 / 3', 'DB / quota': '1.2 / 8 GiB' },
      refs: { node: 'cp' + i },
      metrics: {
        wal_p99: [[3, 4, 3][i - 1], 'ms', 'etcd_disk_wal_fsync_duration_seconds'],
        commit_p99: [8, 'ms', 'etcd_disk_backend_commit_duration_seconds'],
        proposals_pending: [0, 'count', 'etcd_server_proposals_pending'],
        peer_rtt: [0.8, 'ms', 'etcd_network_peer_round_trip_time_seconds'],
      },
      source: 'etcd /metrics + endpoint status',
    });
  });

  // ---- Workers (Node Ready and CNI datapath are separate signals)
  const workerVals = [
    { cpu: 38, mem: 46, drop: 0.1, rx: 40, tx: 34 },
    { cpu: 62, mem: 48, drop: 0.2, rx: 42, tx: 36 },
    { cpu: 24, mem: 30, drop: 0.1, rx: 30, tx: 28 },
  ];
  workerVals.forEach((v, idx) => {
    const i = idx + 1;
    ent('w' + i, 'Node', 'Worker-0' + i, {
      attrs: { role: 'worker', 'Node Ready': 'True', 'Agent state': 'OK', Runtime: 'containerd', 'CT table': '42% (예시)', 'NAT / routes': 'configured (예시)', MTU: '1500 (예시)', 'Interface errors': '0 (예시)' },
      metrics: {
        cpu: [v.cpu, '%', 'node-exporter'],
        memory: [v.mem, '%', 'node-exporter'],
        drop: [v.drop, '%', 'CNI drop verdict metrics'],
        rtt: [0.8, 'ms', 'active probe'],
        rx: [v.rx, 'Mb/s', 'node-exporter'],
        tx: [v.tx, 'Mb/s', 'node-exporter'],
      },
      source: 'CNI metrics + flow collector + node exporter + active probe',
    });
  });

  // ---- Services, Gateway, DNS
  ent('gateway', 'Gateway', 'Gateway / NodePort', {
    attrs: { Route: 'HTTPRoute → Service', Accepted: 'True (예시)', Protocol: 'HTTP / TCP' },
    metrics: { p95: [42, 'ms', 'gateway request histogram'] },
    source: 'Gateway API + Envoy/L7 telemetry',
  });
  ent('svc-web', 'Service', 'nginx', { namespace: 'web', attrs: { 'Declared endpoints': 2 }, source: 'EndpointSlice API + L7 metrics' });
  ent('svc-api', 'Service', 'backend', { namespace: 'api', attrs: { 'Declared endpoints': 1 }, source: 'EndpointSlice API + L7 metrics' });
  ent('dns', 'Deployment', 'CoreDNS', {
    namespace: 'kube-system',
    attrs: { Replicas: '2 / 2' },
    metrics: { p95: [6, 'ms', 'coredns_dns_request_duration_seconds'], servfail: [0.1, '%', 'coredns_dns_responses_total'] },
    source: 'CoreDNS /metrics + DNS query / flow collector',
    note: 'CoreDNS 기본 지표만으로는 호출 Pod를 식별할 수 없습니다. Pod별 QPS는 DNS Flow 관측 예시입니다.',
  });
  ent('upstream', 'External', 'Upstream DNS', { uid: null, health: 'unknown', observation: 'not_observed', attrs: { 'Physical route': 'Not observed' }, metrics: { latency: [null, 'ms', 'DNS logs / flow', 60, 'not_observed'] }, source: 'DNS logs / flow (미연동)' });

  // ---- Pods
  const pods = [
    { id: 'nginx-01', ns: 'web', node: 'w1', svc: 'svc-web', rps: 320, p95: 24, err: 0.1, dns: 140, rx: 18, tx: 22, cpu: 22, mem: 128 },
    { id: 'nginx-02', ns: 'web', node: 'w2', svc: 'svc-web', rps: 280, p95: 31, err: 0.2, dns: 220, rx: 14, tx: 19, cpu: 31, mem: 156 },
    { id: 'backend-01', ns: 'api', node: 'w3', svc: 'svc-api', rps: 190, p95: 42, err: 0.1, dns: 120, rx: 12, tx: 32, cpu: 19, mem: 212 },
  ];
  for (const p of pods) {
    ent(p.id, 'Pod', p.id, {
      namespace: p.ns,
      refs: { node: p.node, service: p.svc },
      attrs: { Endpoint: 'Ready', Probe: 'OK', Protocol: 'HTTP / TCP' },
      metrics: {
        requests: [p.rps, 'requests/s', 'L7 request counter'],
        p95: [p.p95, 'ms', 'L7 request histogram'],
        err5xx: [p.err, '%', 'L7 response counter'],
        dns: [p.dns, 'queries/s', 'DNS flow (per client)'],
        rx: [p.rx, 'Mb/s', 'kubelet / cAdvisor'],
        tx: [p.tx, 'Mb/s', 'kubelet / cAdvisor'],
        cpu: [p.cpu, '%', 'kubelet / cAdvisor'],
        memory: [p.mem, 'MiB', 'kubelet / cAdvisor'],
      },
      source: 'EndpointSlice API + Gateway / L7 telemetry + synthetic probe',
    });
  }

  // ---- Storage (declared relationships; backend I/O not collected)
  ent('pvc', 'PersistentVolumeClaim', 'shared-data', { namespace: 'web', attrs: { Phase: 'Bound', 'Access mode': 'RWX', Request: '100 GiB', 'Mount refs': 'web/nginx-01, web/nginx-02' }, source: 'Kubernetes API', note: 'Bound는 실제 마운트·I/O 성공을 보장하지 않습니다.' });
  ent('pv', 'PersistentVolume', 'pvc-7b13', {
    attrs: { Phase: 'Bound', Driver: 'NFS CSI', Reclaim: 'Delete' },
    metrics: { capacity: [100, 'GiB', 'PV spec'], used: [72, 'GiB', 'kubelet_volume_stats_used_bytes'] },
    source: 'Kubernetes API + kubelet volume stats',
    note: '* 용량은 가상값. NFS CSI에서는 개별 PVC 사용량이 아니라 공유 파일시스템 전체 값일 수 있습니다.',
  });
  ent('sc', 'StorageClass', 'nfs-nas-sc', { uid: null, attrs: { Provisioner: 'nfs.csi.k8s.io' }, source: 'Kubernetes API', note: 'StorageClass는 데이터 경로가 아닌 프로비저닝 정책입니다.' });
  ent('nas', 'StorageBackend', 'NFS / NAS', {
    uid: null,
    health: 'unknown',
    observation: 'not_observed',
    attrs: { Probe: 'Not observed' },
    metrics: { io_latency: [null, 'ms', 'NAS exporter', 300, 'not_observed'], iops: [null, 'count', 'NAS exporter', 300, 'not_observed'] },
    source: 'CSI / NAS exporter (미연동)',
    note: 'Backend I/O는 NAS/CSI 수집기가 필요합니다. 미수집 값을 정상 또는 0으로 표시하지 않습니다.',
  });

  // ---- Edges
  edge('client-apivip', 'client', 'apivip', 'control', 'observed', { label: 'API' });
  edge('client-svcvip', 'client', 'svcvip', 'ingress', 'observed', { label: 'HTTPS ingress' });
  [1, 2, 3].forEach((i) => {
    edge('apivip-cp' + i, 'apivip', 'cp' + i, 'control', 'observed', { metrics: { requests: [240, 'requests/s', 'apiserver_request_total'] } });
    edge('cp' + i + '-et' + i, 'cp' + i, 'et' + i, 'control', 'observed');
  });
  edge('et1-et2', 'et1', 'et2', 'control', 'observed', { label: 'Raft replication' });
  edge('et1-et3', 'et1', 'et3', 'control', 'observed', { label: 'Raft replication' });
  edge('svcvip-gateway', 'svcvip', 'gateway', 'ingress', 'observed', { metrics: { throughput: [96, 'Mb/s', 'L4 LB exporter'] } });
  edge('gateway-svc-web', 'gateway', 'svc-web', 'ingress', 'observed');
  edge('gateway-svc-api', 'gateway', 'svc-api', 'ingress', 'observed');
  for (const p of pods) {
    edge(`${p.svc}-${p.id}`, p.svc, p.id, 'ingress', 'observed');
    edge(`${p.id}-dns`, p.id, 'dns', 'dns', 'observed');
  }
  edge('w1-w2', 'w1', 'w2', 'cni', 'observed', { metrics: { throughput: [24, 'Mb/s', 'CNI flow'] } });
  edge('w2-w3', 'w2', 'w3', 'cni', 'observed', { metrics: { throughput: [18, 'Mb/s', 'CNI flow'] } });
  edge('backend-01-external', 'backend-01', 'external', 'egress', 'observed', { metrics: { throughput: [32, 'Mb/s', 'CNI flow / NAT correlation'] } });
  edge('nginx-02-external', 'nginx-02', 'external', 'egress', 'observed', { metrics: { throughput: [12, 'Mb/s', 'CNI flow / NAT correlation'] } });
  edge('nginx-02-svc-api', 'nginx-02', 'svc-api', 'cross_namespace', 'observed', { metrics: { requests: [45, 'requests/s', 'CNI L7 flow'] } });
  edge('nginx-01-pvc', 'nginx-01', 'pvc', 'storage', 'declared', { label: 'mount' });
  edge('nginx-02-pvc', 'nginx-02', 'pvc', 'storage', 'declared', { label: 'RWX' });
  edge('pvc-pv', 'pvc', 'pv', 'binding', 'declared', { label: 'bind' });
  edge('pv-sc', 'pv', 'sc', 'binding', 'declared', { label: 'class' });
  edge('pv-nas', 'pv', 'nas', 'binding', 'declared', { label: 'backing storage · logical' });
  edge('dns-upstream', 'dns', 'upstream', 'dns', 'inferred', { label: 'forward (inferred)', observation: 'not_observed', health: 'unknown' });

  return {
    schema_version: '0.2',
    demo: true,
    generated_at: DEMO_TIME,
    scenario: 'normal',
    cluster: {
      cluster_id: cid,
      name: clusterDef.name,
      cni: clusterDef.cni,
      k8s_version: clusterDef.k8s_version,
      collector_state: 'connected',
      observed_at: DEMO_TIME,
      health: 'healthy',
      leaders,
    },
    entities,
    edges,
    signals: [],
  };
}
