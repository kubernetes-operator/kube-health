// Builds a live snapshot (same contract shape as the mock adapter) from read-only sources.
// Missing sources/metrics are marked not_observed — never 0 or healthy.
import { DROP_REASONS } from './hubble-stream.mjs';

const WIN = 300; // Prometheus rate window (s) used for metric observations

function metric(name, value, unit, source, observed_at, window_seconds = WIN, observation = 'observed') {
  if (value === null || value === undefined || Number.isNaN(value)) {
    return { name, value: null, unit, source, observed_at, window_seconds, observation: observation === 'observed' ? 'not_observed' : observation };
  }
  return { name, value: round(value), unit, source, observed_at, window_seconds, observation };
}
const round = (v) => (Math.abs(v) >= 100 ? Math.round(v) : Math.abs(v) >= 10 ? Math.round(v * 10) / 10 : Math.round(v * 100) / 100);
const shortHash = (s) => s.replace(/-[a-z0-9]{8,10}-[a-z0-9]{5}$/, '').replace(/-[a-z0-9]{5}$/, '');

function ownerWorkload(pod) {
  const o = (pod.metadata.ownerReferences || [])[0];
  if (!o) return { kind: 'Pod', name: pod.metadata.name };
  if (o.kind === 'ReplicaSet') return { kind: 'Deployment', name: o.name.replace(/-[a-z0-9]{6,10}$/, '') };
  if (o.kind === 'Job') return { kind: o.name.match(/-\d{8,}$/) ? 'CronJob' : 'Job', name: o.name.replace(/-\d{8,}$/, '') };
  return { kind: o.kind, name: o.name };
}

function podHealth(p) {
  const st = p.status || {};
  if (st.phase === 'Succeeded') return ['healthy', 'Completed'];
  if (st.phase === 'Failed') return ['critical', st.reason || 'Failed'];
  const cs = (st.containerStatuses || []).concat(st.initContainerStatuses || []);
  const waiting = cs.map((c) => c.state?.waiting?.reason).find(Boolean);
  if (waiting && /CrashLoopBackOff|ImagePullBackOff|ErrImagePull|CreateContainerConfigError|RunContainerError|InvalidImageName/.test(waiting)) return ['critical', waiting];
  if (st.phase === 'Pending') return ['degraded', waiting || 'Pending'];
  if (st.phase === 'Unknown') return ['unknown', 'Unknown'];
  const ready = (st.conditions || []).find((c) => c.type === 'Ready')?.status === 'True';
  if (p.metadata.deletionTimestamp) return ['degraded', 'Terminating'];
  if (!ready) return ['degraded', waiting || 'NotReady'];
  const recent = cs.map((c) => c.lastState?.terminated).filter(Boolean).find((t) => Date.now() - Date.parse(t.finishedAt) < 30 * 60 * 1000);
  if (recent) return ['degraded', `최근 재시작 (${recent.reason || 'terminated'}, 30분 내)`];
  return ['healthy', 'Running'];
}

async function safe(fn, label, errors) {
  try { return await fn(); } catch (e) { errors.push(`${label}: ${e.message}`); return null; }
}

export async function collect({ get, query, hubble, clusterId, clusterName }) {
  const t0 = Date.now();
  const now = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const errors = [];
  const sources = {};

  // ---------------- Kubernetes API (read-only list calls)
  const list = (p) => safe(() => get(p).then((r) => r.items), p, errors);
  const [nodes, pods, svcs, slices, pvcs, pvs, scs, gateways, routes, nss] = await Promise.all([
    list('/api/v1/nodes'), list('/api/v1/pods'), list('/api/v1/services'), list('/apis/discovery.k8s.io/v1/endpointslices'),
    list('/api/v1/persistentvolumeclaims'), list('/api/v1/persistentvolumes'), list('/apis/storage.k8s.io/v1/storageclasses'),
    list('/apis/gateway.networking.k8s.io/v1/gateways'), list('/apis/gateway.networking.k8s.io/v1/httproutes'), list('/api/v1/namespaces'),
  ]);
  const ciliumNodes = await safe(() => get('/apis/cilium.io/v2/ciliumnodes').then((r) => r.items), 'ciliumnodes', errors);
  const leases = {};
  for (const n of ['kube-scheduler', 'kube-controller-manager']) {
    const l = await safe(() => get(`/apis/coordination.k8s.io/v1/namespaces/kube-system/leases/${n}`), 'lease ' + n, errors);
    leases[n] = l?.spec?.holderIdentity?.split('_')[0] ?? null;
  }
  const version = await safe(() => get('/version'), 'version', errors);
  sources.kubernetes = { ok: !!(nodes && pods), observed_at: now, detail: nodes ? `${nodes.length} nodes · ${pods?.length ?? 0} pods` : 'unavailable' };

  // ---------------- Prometheus
  const pq = async (q) => safe(() => query(q), 'prometheus', errors);
  const P = {};
  const promQueries = {
    nodeCpu: '1 - avg by (instance)(rate(node_cpu_seconds_total{mode="idle"}[5m]))',
    nodeMem: '1 - node_memory_MemAvailable_bytes / node_memory_MemTotal_bytes',
    nodeRx: 'sum by (instance)(rate(node_network_receive_bytes_total{device!~"lo|veth.*|lxc.*|cilium.*|docker.*|br-.*"}[5m]))',
    nodeTx: 'sum by (instance)(rate(node_network_transmit_bytes_total{device!~"lo|veth.*|lxc.*|cilium.*|docker.*|br-.*"}[5m]))',
    podRx: 'sum by (namespace,pod)(rate(container_network_receive_bytes_total[5m]))',
    podTx: 'sum by (namespace,pod)(rate(container_network_transmit_bytes_total[5m]))',
    podCpu: 'sum by (namespace,pod)(rate(container_cpu_usage_seconds_total{container!="",container!="POD"}[5m]))',
    podMem: 'sum by (namespace,pod)(container_memory_working_set_bytes{container!="",container!="POD"})',
    apiRps: 'sum by (instance)(rate(apiserver_request_total[5m]))',
    apiP99: 'histogram_quantile(0.99, sum by (instance,le)(rate(apiserver_request_duration_seconds_bucket{verb!~"WATCH|CONNECT"}[5m])))',
    apiErr: 'sum by (instance)(rate(apiserver_request_total{code=~"5.."}[5m]))',
    apiQueue: 'sum by (instance)(apiserver_flowcontrol_current_inqueue_requests)',
    apiUp: 'up{job="apiserver"}',
    dnsQps: 'sum(rate(coredns_dns_requests_total[5m]))',
    dnsP95: 'histogram_quantile(0.95, sum by (le)(rate(coredns_dns_request_duration_seconds_bucket[5m])))',
    dnsServfail: 'sum(rate(coredns_dns_responses_total{rcode="SERVFAIL"}[5m])) / sum(rate(coredns_dns_responses_total[5m]))',
    dnsUp: 'up{job="coredns"}',
    etcdUp: 'up{job=~".*etcd.*"}',
    schedUp: 'up{job="kube-scheduler"}',
    cmUp: 'up{job="kube-controller-manager"}',
    pvcUsed: 'max by (namespace,persistentvolumeclaim)(kubelet_volume_stats_used_bytes)',
    pvcCap: 'max by (namespace,persistentvolumeclaim)(kubelet_volume_stats_capacity_bytes)',
  };
  await Promise.all(Object.entries(promQueries).map(async ([k, q]) => { P[k] = await pq(q); }));
  const promOk = Object.values(P).some((r) => r !== null);
  sources.prometheus = { ok: promOk, observed_at: now, detail: promOk ? 'kube-prometheus-stack' : 'unavailable' };
  const byInst = (r) => new Map((r || []).map((x) => [String(x.labels.instance).replace(/:\d+$/, ''), x.value]));
  const byPod = (r) => new Map((r || []).map((x) => [`${x.labels.namespace}/${x.labels.pod}`, x.value]));
  const scalar = (r) => (r && r.length ? r[0].value : null);
  const obsIf = (r) => (r === null ? 'not_observed' : 'observed');

  // ---------------- Hubble window
  const hs = hubble ? hubble.snapshot() : null;
  sources.hubble = hs
    ? { ok: hs.status.connected, observed_at: now, window_seconds: hs.span, detail: hs.status.connected ? `follow stream · ${hs.span}s window` : `disconnected: ${hs.status.error || 'n/a'}` }
    : { ok: false, observed_at: now, detail: 'not configured' };
  const flowObs = hs?.status.connected ? 'observed' : hs ? 'stale' : 'not_observed';
  const FW = hs?.span ?? 60;

  // ---------------- Entities
  const entities = {};
  const edges = {};
  const cid = clusterId;
  const ent = (id, kind, name, o = {}) => (entities[id] = {
    cluster_id: cid, id, uid: o.uid ?? null, kind, name, namespace: o.namespace ?? null,
    health: o.health ?? 'healthy', observation: o.observation ?? 'observed', source: o.source ?? 'Kubernetes API', observed_at: now,
    metrics: o.metrics ?? {}, attrs: o.attrs ?? {}, refs: o.refs ?? {}, summary: null, note: o.note ?? '',
  });

  // Nodes
  const nodeByIp = new Map();
  const cpCpu = byInst(P.nodeCpu), cpMem = byInst(P.nodeMem), nRx = byInst(P.nodeRx), nTx = byInst(P.nodeTx);
  for (const n of nodes || []) {
    const name = n.metadata.name;
    const ip = (n.status.addresses || []).find((a) => a.type === 'InternalIP')?.address;
    if (ip) nodeByIp.set(ip, name);
    const labels = n.metadata.labels || {};
    const roles = Object.keys(labels).filter((l) => l.startsWith('node-role.kubernetes.io/')).map((l) => l.split('/')[1]);
    const isCp = roles.includes('control-plane') || roles.includes('master');
    const conds = Object.fromEntries((n.status.conditions || []).map((c) => [c.type, c.status]));
    const ready = conds.Ready ?? 'Unknown';
    const pressure = ['MemoryPressure', 'DiskPressure', 'PIDPressure'].filter((c) => conds[c] === 'True');
    const cpu = cpCpu.has(ip) ? cpCpu.get(ip) * 100 : null;
    const mem = cpMem.has(ip) ? cpMem.get(ip) * 100 : null;
    const hn = hs?.nodes.get(name);
    let health = ready === 'True' ? 'healthy' : ready === 'False' ? 'critical' : 'unknown';
    if (health === 'healthy' && (pressure.length || (cpu ?? 0) > 90 || (mem ?? 0) > 90)) health = 'degraded';
    const reasons = hn ? [...hn.reasons.entries()].sort((a, b) => b[1] - a[1]).map(([r, c]) => `${DROP_REASONS[r] || r} (${c})`) : [];
    ent(`node/${name}`, 'Node', name, {
      uid: n.metadata.uid, health,
      source: 'Kubernetes API + node-exporter + Hubble',
      attrs: {
        role: isCp ? 'control-plane' : roles.includes('infra') ? 'infra' : 'worker',
        roles: roles.join(', ') || '(none)',
        'Node Ready': ready, Pressure: pressure.join(', ') || 'none',
        'Kubelet': n.status.nodeInfo?.kubeletVersion, Runtime: n.status.nodeInfo?.containerRuntimeVersion,
        Kernel: n.status.nodeInfo?.kernelVersion, OS: n.status.nodeInfo?.osImage, InternalIP: ip,
        'Drop reasons': reasons.slice(0, 3).join(', ') || (hn ? 'none' : 'N/A'),
        Unschedulable: n.spec.unschedulable ? 'true' : 'false',
      },
      metrics: {
        cpu: metric('cpu', cpu, '%', 'node_cpu_seconds_total', now, WIN, obsIf(P.nodeCpu)),
        memory: metric('memory', mem, '%', 'node_memory_MemAvailable_bytes', now, WIN, obsIf(P.nodeMem)),
        rx: metric('rx', nRx.has(ip) ? nRx.get(ip) * 8 / 1e6 : null, 'Mb/s', 'node_network_receive_bytes_total', now),
        tx: metric('tx', nTx.has(ip) ? nTx.get(ip) * 8 / 1e6 : null, 'Mb/s', 'node_network_transmit_bytes_total', now),
        flows: metric('flows', hn ? hn.f / FW : null, 'flows/s', 'Hubble (observed at node)', now, FW, hn ? flowObs : 'not_observed'),
        drops: metric('drops', hn ? hn.d / FW : (hs?.status.connected ? 0 : null), 'flows/s', 'Hubble DROPPED verdicts', now, FW, hs ? flowObs : 'not_observed'),
      },
      refs: { pods: [] },
    });
  }

  // Cilium internal IPs (cilium_host) → node, so remote-node flows resolve to the real node
  for (const cn of ciliumNodes || []) for (const a of cn.spec?.addresses || []) if (a.ip) nodeByIp.set(a.ip, cn.metadata.name);

  // API server instances on control-plane nodes
  const aRps = byInst(P.apiRps), aP99 = byInst(P.apiP99), aErr = byInst(P.apiErr), aQ = byInst(P.apiQueue), aUp = byInst(P.apiUp);
  for (const e of Object.values(entities).filter((x) => x.attrs.role === 'control-plane')) {
    const ip = e.attrs.InternalIP;
    e.metrics.api_requests = metric('api_requests', aRps.get(ip) ?? null, 'requests/s', 'apiserver_request_total', now, WIN, obsIf(P.apiRps));
    e.metrics.api_p99 = metric('api_p99', aP99.has(ip) ? aP99.get(ip) * 1000 : null, 'ms', 'apiserver_request_duration_seconds (non-watch)', now, WIN, obsIf(P.apiP99));
    e.metrics.api_5xx = metric('api_5xx', aErr.get(ip) ?? (aRps.has(ip) ? 0 : null), 'requests/s', 'apiserver_request_total{code=5xx}', now);
    e.metrics.apf_queue = metric('apf_queue', aQ.get(ip) ?? null, 'count', 'apiserver_flowcontrol_current_inqueue_requests', now, 0, obsIf(P.apiQueue));
    e.attrs['apiserver up'] = aUp.has(ip) ? (aUp.get(ip) === 1 ? 'up' : 'down') : 'N/A';
    if (aUp.get(ip) === 0) e.health = 'critical';
    else if ((e.metrics.api_p99.value ?? 0) > 1000 && e.health === 'healthy') e.health = 'degraded';
    e.attrs['Scheduler lease'] = leases['kube-scheduler'] === e.name ? 'LEADER' : 'standby';
    e.attrs['Controller lease'] = leases['kube-controller-manager'] === e.name ? 'LEADER' : 'standby';
  }

  // etcd: not scraped in this cluster → explicitly not observed
  const etcdUp = P.etcdUp && P.etcdUp.length ? P.etcdUp : null;
  ent('etcd', 'EtcdCluster', 'etcd', {
    health: etcdUp ? (etcdUp.every((x) => x.value === 1) ? 'healthy' : 'critical') : 'unknown',
    observation: etcdUp ? 'observed' : 'not_observed',
    source: 'Prometheus up{job=~etcd}',
    attrs: { 'Scrape targets': etcdUp ? `${etcdUp.filter((x) => x.value === 1).length}/${etcdUp.length} up` : '없음', 'Raft leader': '미관측', Quorum: '미관측' },
    metrics: { wal_p99: metric('wal_p99', null, 'ms', 'etcd_disk_wal_fsync_duration_seconds', now, WIN, 'not_observed') },
    note: 'etcd 지표가 Prometheus에 수집되지 않습니다(수집 대상 없음). 리더/quorum/WAL 지연은 판정하지 않으며 정상으로 간주하지 않습니다.',
  });

  // Pods
  const pRx = byPod(P.podRx), pTx = byPod(P.podTx), pCpu = byPod(P.podCpu), pMem = byPod(P.podMem);
  const podIdByIp = new Map();
  for (const p of pods || []) {
    const ns = p.metadata.namespace, name = p.metadata.name, key = `${ns}/${name}`;
    const [health, reason] = podHealth(p);
    const wl = ownerWorkload(p);
    const restarts = (p.status.containerStatuses || []).reduce((a, c) => a + (c.restartCount || 0), 0);
    const nodeName = p.spec.nodeName;
    const id = `pod/${key}`;
    if (p.status.podIP && !p.spec.hostNetwork) podIdByIp.set(p.status.podIP, id);
    const done = p.status.phase === 'Succeeded' || p.status.phase === 'Failed';
    ent(id, 'Pod', name, {
      uid: p.metadata.uid, namespace: ns, health,
      source: 'Kubernetes API + cAdvisor (kubelet) + Hubble',
      attrs: {
        Phase: p.status.phase, Status: reason, Ready: (p.status.conditions || []).find((c) => c.type === 'Ready')?.status ?? 'N/A',
        Restarts: restarts, Workload: `${wl.kind}/${wl.name}`, Node: nodeName ?? '(unscheduled)', 'Host network': p.spec.hostNetwork ? 'true' : 'false',
        QoS: p.status.qosClass,
      },
      refs: { node: nodeName ? `node/${nodeName}` : null, workload: `wl/${ns}/${wl.kind}/${wl.name}`, pvcs: (p.spec.volumes || []).filter((v) => v.persistentVolumeClaim).map((v) => `pvc/${ns}/${v.persistentVolumeClaim.claimName}`) },
      metrics: done ? {} : {
        // hostNetwork pods report the node's interfaces → not attributable to the pod
        rx: p.spec.hostNetwork ? metric('rx', null, 'Mb/s', 'hostNetwork: 노드 NIC 공유 (Pod 귀속 불가)', now, WIN, 'not_supported') : metric('rx', pRx.has(key) ? pRx.get(key) * 8 / 1e6 : null, 'Mb/s', 'container_network_receive_bytes_total', now),
        tx: p.spec.hostNetwork ? metric('tx', null, 'Mb/s', 'hostNetwork: 노드 NIC 공유 (Pod 귀속 불가)', now, WIN, 'not_supported') : metric('tx', pTx.has(key) ? pTx.get(key) * 8 / 1e6 : null, 'Mb/s', 'container_network_transmit_bytes_total', now),
        cpu: metric('cpu', pCpu.has(key) ? pCpu.get(key) * 1000 : null, 'mcore', 'container_cpu_usage_seconds_total', now),
        memory: metric('memory', pMem.has(key) ? pMem.get(key) / 1048576 : null, 'MiB', 'container_memory_working_set_bytes', now, 0),
      },
    });
    if (nodeName && entities[`node/${nodeName}`]) entities[`node/${nodeName}`].refs.pods.push(id);
  }

  // Workloads (aggregation of pods by owner)
  for (const p of Object.values(entities).filter((e) => e.kind === 'Pod')) {
    const wid = p.refs.workload;
    const [, ns, kind, ...rest] = wid.split('/');
    const w = entities[wid] || ent(wid, 'Workload', rest.join('/'), { namespace: ns, attrs: { 'Workload kind': kind }, refs: { pods: [] }, source: 'Kubernetes API (ownerReferences)' });
    w.refs.pods.push(p.id);
  }
  for (const w of Object.values(entities).filter((e) => e.kind === 'Workload')) {
    const ps = w.refs.pods.map((id) => entities[id]);
    const active = ps.filter((p) => p.attrs.Phase !== 'Succeeded');
    const sum = (k) => { const v = active.map((p) => p.metrics[k]?.value).filter((x) => typeof x === 'number'); return v.length ? v.reduce((a, b) => a + b, 0) : null; };
    w.metrics = {
      rx: metric('rx', sum('rx'), 'Mb/s', 'Σ pod rx', now), tx: metric('tx', sum('tx'), 'Mb/s', 'Σ pod tx', now),
      cpu: metric('cpu', sum('cpu'), 'mcore', 'Σ pod cpu', now), memory: metric('memory', sum('memory'), 'MiB', 'Σ pod memory', now, 0),
    };
    const ready = active.filter((p) => p.health === 'healthy').length;
    w.attrs.Pods = `${ready}/${active.length} ready` + (ps.length > active.length ? ` (+${ps.length - active.length} completed)` : '');
    w.attrs.Nodes = [...new Set(ps.map((p) => p.attrs.Node))].join(', ');
    const hs2 = active.map((p) => p.health);
    w.health = !active.length ? 'healthy' : hs2.includes('critical') ? (ready === 0 ? 'critical' : 'degraded') : hs2.includes('degraded') ? 'degraded' : 'healthy';
  }

  // Services + EndpointSlices
  const sliceBySvc = new Map();
  for (const s of slices || []) {
    const svc = s.metadata.labels?.['kubernetes.io/service-name'];
    if (!svc) continue;
    const k = `${s.metadata.namespace}/${svc}`;
    const acc = sliceBySvc.get(k) || { ready: 0, total: 0, pods: new Set() };
    for (const ep of s.endpoints || []) {
      acc.total++; if (ep.conditions?.ready) acc.ready++;
      if (ep.targetRef?.kind === 'Pod') acc.pods.add(`pod/${ep.targetRef.namespace || s.metadata.namespace}/${ep.targetRef.name}`);
    }
    sliceBySvc.set(k, acc);
  }
  for (const s of svcs || []) {
    const k = `${s.metadata.namespace}/${s.metadata.name}`;
    const sl = sliceBySvc.get(k) || { ready: 0, total: 0, pods: new Set() };
    const hasSelector = !!s.spec.selector && Object.keys(s.spec.selector).length > 0;
    const health = !hasSelector || s.spec.type === 'ExternalName' ? 'healthy' : sl.total === 0 ? 'degraded' : sl.ready === 0 ? 'critical' : sl.ready < sl.total ? 'degraded' : 'healthy';
    const lb = (s.status.loadBalancer?.ingress || []).map((i) => i.ip || i.hostname).join(', ');
    ent(`svc/${k}`, 'Service', s.metadata.name, {
      uid: s.metadata.uid, namespace: s.metadata.namespace, health, source: 'Kubernetes API (Service + EndpointSlice)',
      attrs: { Type: s.spec.type, 'Ready endpoints': sl.ready, 'Declared endpoints': sl.total, Selector: hasSelector ? 'yes' : 'none (manual)', Ports: (s.spec.ports || []).map((p) => `${p.port}/${p.protocol}`).join(', '), ...(lb ? { 'LB address': lb } : {}) },
      refs: { pods: [...sl.pods].filter((id) => entities[id]) },
    });
    for (const pid of sl.pods) {
      if (!entities[pid]) continue;
      edges[`svc-ep/${k}|${pid}`] = { cluster_id: cid, id: `svc-ep/${k}|${pid}`, source_id: `svc/${k}`, destination_id: pid, kind: 'ownership', evidence: 'declared', health: 'healthy', observation: 'observed', source: 'EndpointSlice', observed_at: now, metrics: {}, label: 'endpoint', labelOverride: null };
    }
  }

  // Gateway API
  for (const g of gateways || []) {
    const addr = (g.status?.addresses || []).map((a) => a.value).join(', ');
    const programmed = (g.status?.conditions || []).find((c) => c.type === 'Programmed')?.status;
    ent(`gw/${g.metadata.namespace}/${g.metadata.name}`, 'Gateway', `${g.metadata.namespace}/${g.metadata.name}`, {
      uid: g.metadata.uid, namespace: g.metadata.namespace, health: programmed === 'True' ? 'healthy' : programmed === 'False' ? 'critical' : 'unknown', source: 'Gateway API',
      attrs: { Class: g.spec.gatewayClassName, Address: addr || 'N/A', Listeners: (g.spec.listeners || []).map((l) => `${l.name}:${l.port}/${l.protocol}`).join(', '), Programmed: programmed ?? 'N/A' },
    });
  }
  for (const r of routes || []) {
    const ns = r.metadata.namespace;
    const rid = `route/${ns}/${r.metadata.name}`;
    const accepted = (r.status?.parents || []).every((p) => (p.conditions || []).find((c) => c.type === 'Accepted')?.status === 'True');
    const backends = [...new Set((r.spec.rules || []).flatMap((ru) => (ru.backendRefs || []).map((b) => `svc/${b.namespace || ns}/${b.name}`)))];
    ent(rid, 'HTTPRoute', r.metadata.name, {
      uid: r.metadata.uid, namespace: ns, health: accepted ? 'healthy' : 'degraded', source: 'Gateway API',
      attrs: { Hostnames: (r.spec.hostnames || []).join(', ') || '*', Parents: (r.spec.parentRefs || []).map((p) => `${p.namespace || ns}/${p.name}${p.sectionName ? ':' + p.sectionName : ''}`).join(', '), Accepted: accepted ? 'True' : 'False', Backends: backends.map((b) => b.slice(4)).join(', ') },
      refs: { backends },
    });
    for (const b of backends) {
      edges[`route/${rid}|${b}`] = { cluster_id: cid, id: `route/${rid}|${b}`, source_id: rid, destination_id: b, kind: 'ownership', evidence: 'declared', health: 'healthy', observation: 'observed', source: 'HTTPRoute backendRefs', observed_at: now, metrics: {}, label: 'backendRef', labelOverride: null };
    }
  }

  // Storage
  const used = new Map((P.pvcUsed || []).map((x) => [`${x.labels.namespace}/${x.labels.persistentvolumeclaim}`, x.value]));
  const cap = new Map((P.pvcCap || []).map((x) => [`${x.labels.namespace}/${x.labels.persistentvolumeclaim}`, x.value]));
  for (const sc of scs || []) {
    ent(`sc/${sc.metadata.name}`, 'StorageClass', sc.metadata.name, { uid: sc.metadata.uid, attrs: { Provisioner: sc.provisioner, Reclaim: sc.reclaimPolicy, Default: sc.metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true' ? 'yes' : 'no', Binding: sc.volumeBindingMode }, note: 'StorageClass는 프로비저닝 정책이며 I/O 경로가 아닙니다.' });
  }
  for (const pv of pvs || []) {
    ent(`pv/${pv.metadata.name}`, 'PersistentVolume', pv.metadata.name, { uid: pv.metadata.uid, health: pv.status.phase === 'Failed' ? 'critical' : 'healthy', attrs: { Phase: pv.status.phase, Capacity: pv.spec.capacity?.storage, StorageClass: pv.spec.storageClassName || '(none)', Driver: pv.spec.csi?.driver || (pv.spec.nfs ? 'nfs' : pv.spec.hostPath ? 'hostPath' : pv.spec.local ? 'local' : 'other'), Reclaim: pv.spec.persistentVolumeReclaimPolicy } });
  }
  for (const c of pvcs || []) {
    const k = `${c.metadata.namespace}/${c.metadata.name}`;
    const id = `pvc/${k}`;
    const phase = c.status.phase;
    ent(id, 'PersistentVolumeClaim', c.metadata.name, {
      uid: c.metadata.uid, namespace: c.metadata.namespace, health: phase === 'Bound' ? 'healthy' : phase === 'Lost' ? 'critical' : 'degraded', source: 'Kubernetes API + kubelet volume stats',
      attrs: { Phase: phase, Request: c.spec.resources?.requests?.storage, 'Access mode': (c.spec.accessModes || []).join(','), StorageClass: c.spec.storageClassName || '(none)', Volume: c.spec.volumeName || '(none)', 'Usage scope': /nfs/i.test(entities[`sc/${c.spec.storageClassName}`]?.attrs.Provisioner || '') ? 'shared-fs (NFS 공유 파일시스템 전체 값 · PVC별 귀속 불가)' : 'volume' },
      metrics: {
        used: metric('used', used.has(k) ? used.get(k) / 1073741824 : null, 'GiB', 'kubelet_volume_stats_used_bytes', now, 0),
        capacity: metric('capacity', cap.has(k) ? cap.get(k) / 1073741824 : null, 'GiB', 'kubelet_volume_stats_capacity_bytes', now, 0),
      },
      note: '사용량은 마운트된 Pod가 있는 kubelet 통계입니다. 마운트되지 않았거나 CSI가 지원하지 않으면 미관측입니다. IOPS/지연은 수집하지 않습니다.',
    });
    const mk = (src, dst, label) => { const eid = `bind/${src}|${dst}`; edges[eid] = { cluster_id: cid, id: eid, source_id: src, destination_id: dst, kind: 'binding', evidence: 'declared', health: 'healthy', observation: 'observed', source: 'Kubernetes API', observed_at: now, metrics: {}, label, labelOverride: null }; };
    if (c.spec.volumeName && entities[`pv/${c.spec.volumeName}`]) mk(id, `pv/${c.spec.volumeName}`, 'bind');
    if (c.spec.storageClassName && entities[`sc/${c.spec.storageClassName}`]) mk(id, `sc/${c.spec.storageClassName}`, 'class');
  }
  for (const p of Object.values(entities).filter((e) => e.kind === 'Pod')) {
    for (const v of p.refs.pvcs) if (entities[v]) { const eid = `mount/${p.id}|${v}`; edges[eid] = { cluster_id: cid, id: eid, source_id: p.id, destination_id: v, kind: 'storage', evidence: 'declared', health: 'healthy', observation: 'observed', source: 'Pod.spec.volumes', observed_at: now, metrics: {}, label: 'mount', labelOverride: null }; }
  }

  // CoreDNS aggregate
  const dnsPods = Object.values(entities).filter((e) => e.kind === 'Pod' && e.namespace === 'kube-system' && /coredns/.test(e.name) && e.attrs.Phase !== 'Succeeded');
  const servfail = scalar(P.dnsServfail);
  const dnsP95 = scalar(P.dnsP95);
  ent('dns', 'Deployment', 'CoreDNS', {
    namespace: 'kube-system', source: 'CoreDNS /metrics (Prometheus) + Kubernetes API',
    health: !dnsPods.length ? 'critical' : dnsPods.every((p) => p.health === 'healthy') ? ((servfail ?? 0) > 0.05 ? 'critical' : (servfail ?? 0) > 0.01 ? 'degraded' : 'healthy') : 'degraded',
    attrs: { Replicas: `${dnsPods.filter((p) => p.health === 'healthy').length} / ${dnsPods.length}`, 'Scrape targets': P.dnsUp ? `${P.dnsUp.filter((x) => x.value === 1).length}/${P.dnsUp.length} up` : 'N/A' },
    refs: { pods: dnsPods.map((p) => p.id) },
    metrics: {
      queries: metric('queries', scalar(P.dnsQps), 'queries/s', 'coredns_dns_requests_total', now, WIN, obsIf(P.dnsQps)),
      p95: metric('p95', dnsP95 !== null ? dnsP95 * 1000 : null, 'ms', 'coredns_dns_request_duration_seconds', now, WIN, obsIf(P.dnsP95)),
      servfail: metric('servfail', servfail !== null ? servfail * 100 : null, '%', 'coredns_dns_responses_total{rcode=SERVFAIL}', now, WIN, obsIf(P.dnsServfail)),
    },
    note: 'CoreDNS 지표에는 호출 Pod가 없습니다. Pod별 DNS 흐름은 Hubble(UDP/TCP 53) 관측으로 별도 집계합니다.',
  });

  // Reserved / external endpoints
  ent('world', 'External', 'World (cluster 외부)', { source: 'Hubble reserved:world', attrs: { Scope: 'Cluster 외부 IP', 'Physical route': 'Not observed' }, note: '외부 물리 경로와 SNAT 이후 상세는 관측하지 않습니다.' });
  ent('kube-apiserver', 'External', 'kube-apiserver (reserved)', { source: 'Hubble reserved:kube-apiserver', attrs: { Scope: 'API server identity' } });
  ent('unknown', 'External', 'Unknown identity', { health: 'unknown', source: 'Hubble reserved:unknown', attrs: { Scope: '식별 불가 (identity 미해결)' } });
  ent('remote-node', 'External', 'Remote node (미식별)', { health: 'unknown', source: 'Hubble reserved:remote-node', attrs: { Scope: 'IP로 노드를 확정하지 못한 원격 노드' } });

  // ---------------- Hubble edges
  const resolve = (k) => {
    if (k.startsWith('pod/')) return entities[k] ? k : null; // pod no longer listed → drop
    if (k.startsWith('host/')) return entities[`node/${k.slice(5)}`] ? `node/${k.slice(5)}` : null;
    if (k.startsWith('nodeip:')) { const n = nodeByIp.get(k.slice(7)); return n ? `node/${n}` : 'remote-node'; }
    if (k === 'reserved:world') return 'world';
    if (k === 'reserved:kube-apiserver') return 'kube-apiserver';
    if (k.startsWith('reserved:')) {
      if (k === 'reserved:unknown') return 'unknown';
      const id = k; // other reserved identities (ingress, host-firewall, ...) as their own external entity
      if (!entities[id]) ent(id, 'External', 'Cilium ' + k, { source: 'Hubble ' + k, attrs: { Scope: 'Cilium reserved identity' } });
      return id;
    }
    return null;
  };
  const dnsPodSet = new Set(dnsPods.map((p) => p.id));
  let totalFlows = 0, totalDrops = 0;
  if (hs) {
    for (const [k, v] of hs.edges) {
      const [a, b] = k.split('|').map(resolve);
      if (!a || !b || a === b) continue;
      totalFlows += v.f; totalDrops += v.d;
      const ports = [...v.ports.entries()].sort((x, y) => y[1] - x[1]).slice(0, 3).map(([p]) => p);
      const ea = entities[a], eb = entities[b];
      let kind = 'internal';
      if (dnsPodSet.has(b) && ports.some((p) => /\/53$/.test(p))) kind = 'dns';
      else if (b === 'world') kind = 'egress';
      else if (a === 'world') kind = 'ingress';
      else if (b === 'kube-apiserver' || a === 'kube-apiserver') kind = 'control';
      else if (ea.kind === 'Node' || eb.kind === 'Node') kind = 'cni';
      else if (ea.namespace && eb.namespace && ea.namespace !== eb.namespace) kind = 'cross_namespace';
      const id = `flow/${a}|${b}`;
      const prev = edges[id];
      const f = (prev ? prev._f : 0) + v.f, d = (prev ? prev._d : 0) + v.d;
      const reasons = [...v.reasons.entries()].map(([r, c]) => `${DROP_REASONS[r] || r}×${c}`);
      edges[id] = {
        cluster_id: cid, id, source_id: a, destination_id: b, kind, evidence: 'observed',
        health: d > 0 && d >= f ? 'critical' : d > 0 ? 'degraded' : 'healthy',
        observation: flowObs, source: 'Hubble flows (deduplicated, non-reply)', observed_at: now,
        metrics: { flows: metric('flows', f / FW, 'flows/s', 'Hubble', now, FW, flowObs), ...(d ? { drops: metric('drops', d / FW, 'flows/s', 'Hubble DROPPED', now, FW, flowObs) } : {}) },
        label: '', labelOverride: null, ports: [...new Set([...(prev?.ports || []), ...ports])].slice(0, 3), dropReasons: reasons, _f: f, _d: d,
      };
    }
  }
  for (const e of Object.values(edges)) { delete e._f; delete e._d; }

  // per-pod flow totals (for ranking & inspector)
  for (const e of Object.values(edges)) {
    if (e.evidence !== 'observed') continue;
    const fl = e.metrics.flows?.value ?? 0;
    for (const [id, dir] of [[e.source_id, 'out'], [e.destination_id, 'in']]) {
      const x = entities[id]; if (!x) continue;
      x._flows ??= { in: 0, out: 0, drops: 0 };
      x._flows[dir] += fl; x._flows.drops += e.metrics.drops?.value ?? 0;
    }
  }
  for (const x of Object.values(entities)) {
    if (!x._flows) { if (x.kind === 'Pod' && x.attrs.Phase === 'Running') { x.metrics.flows_in = metric('flows_in', hs?.status.connected ? 0 : null, 'flows/s', 'Hubble', now, FW, flowObs); x.metrics.flows_out = metric('flows_out', hs?.status.connected ? 0 : null, 'flows/s', 'Hubble', now, FW, flowObs); } continue; }
    x.metrics.flows_in = metric('flows_in', x._flows.in, 'flows/s', 'Hubble', now, FW, flowObs);
    x.metrics.flows_out = metric('flows_out', x._flows.out, 'flows/s', 'Hubble', now, FW, flowObs);
    if (x._flows.drops) x.metrics.drops = metric('drops', x._flows.drops, 'flows/s', 'Hubble DROPPED', now, FW, flowObs);
    delete x._flows;
  }

  // ---------------- Cluster rollup + signals
  const nodeEnts = Object.values(entities).filter((e) => e.kind === 'Node');
  const cps = nodeEnts.filter((e) => e.attrs.role === 'control-plane');
  const badPods = Object.values(entities).filter((e) => e.kind === 'Pod' && e.health !== 'healthy');
  const core = [...nodeEnts.map((e) => e.health), entities.dns.health];
  const rank = { healthy: 0, unknown: 1, degraded: 2, critical: 3 };
  let health = core.reduce((w, h) => (rank[h] > rank[w] && h !== 'unknown' ? h : w), 'healthy');
  if (badPods.some((p) => p.namespace === 'kube-system' && p.health === 'critical')) health = rank[health] < 2 ? 'degraded' : health;
  if (!sources.kubernetes.ok) health = 'unknown';

  const signals = [];
  for (const n of nodeEnts.filter((e) => e.health !== 'healthy')) signals.push({ health: n.health, target: n.name, text: `Ready=${n.attrs['Node Ready']} · pressure ${n.attrs.Pressure} · CPU ${n.metrics.cpu.value ?? 'N/A'}% · Mem ${n.metrics.memory.value ?? 'N/A'}%` });
  if (entities.dns.health !== 'healthy') signals.push({ health: entities.dns.health, target: 'CoreDNS', text: `replicas ${entities.dns.attrs.Replicas} · SERVFAIL ${entities.dns.metrics.servfail.value ?? 'N/A'}%` });
  for (const p of badPods.sort((a, b) => rank[b.health] - rank[a.health]).slice(0, 8)) signals.push({ health: p.health, target: `${p.namespace}/${p.name}`, text: `${p.attrs.Status} · restarts ${p.attrs.Restarts} · ${p.attrs.Node}` });
  const dropNodes = nodeEnts.filter((n) => (n.metrics.drops.value ?? 0) > 0).sort((a, b) => b.metrics.drops.value - a.metrics.drops.value);
  for (const n of dropNodes.slice(0, 3)) signals.push({ health: 'degraded', target: `${n.name} · CNI`, text: `drop ${n.metrics.drops.value}/s · ${n.attrs['Drop reasons']}` });
  signals.push({ health: 'unknown', target: 'etcd', text: 'Prometheus 수집 대상 없음 → 리더/quorum/WAL 미관측' });
  for (const [k, s] of Object.entries(sources)) if (!s.ok) signals.push({ health: 'unknown', target: `source:${k}`, text: s.detail });
  if (!signals.some((s) => s.health === 'critical' || s.health === 'degraded')) signals.unshift({ health: 'healthy', target: 'Cluster', text: `Node ${nodeEnts.filter((n) => n.health === 'healthy').length}/${nodeEnts.length} 정상 · CoreDNS 정상` });

  const scheduler = leases['kube-scheduler'] ? `node/${leases['kube-scheduler']}` : null;
  const controller = leases['kube-controller-manager'] ? `node/${leases['kube-controller-manager']}` : null;
  return {
    schema_version: '0.2', demo: false, live: true, generated_at: now, scenario: 'live',
    cluster: {
      cluster_id: cid, name: clusterName, cni: 'Cilium', k8s_version: version ? `v${version.major}.${version.minor}` : 'N/A',
      collector_state: sources.kubernetes.ok ? 'connected' : 'disconnected', observed_at: now, health,
      leaders: { scheduler, controller, etcd: null },
      sources, errors: errors.slice(0, 20), collect_ms: Date.now() - t0,
      totals: { nodes: nodeEnts.length, controlPlanes: cps.length, pods: Object.values(entities).filter((e) => e.kind === 'Pod').length, badPods: badPods.length, services: (svcs || []).length, namespaces: (nss || []).length, flows: totalFlows / FW, drops: totalDrops / FW, flowWindow: FW },
      unobserved: Object.values(entities).filter((e) => e.observation === 'not_observed').map((e) => e.id),
    },
    entities, edges, signals,
  };
}
