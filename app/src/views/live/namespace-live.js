// LIVE Namespace Overview — workloads (pods aggregated by owner), services, shared dependencies, storage.
import { fmt, sumMetrics } from '../../domain/format.js';
import { sv } from '../common.js';
import { worstHealth } from '../../domain/model.js';
import { scaleWidths, healthStat, stat } from '../common.js';
import {
  LIVE_FILTERS, LIVE_LEGEND, LIVE_FOOTER, node, flowEdge, declaredEdge, sumFlows, liveInspector, navNode, navNs,
  liveStamp, liveSignals, short, podTraffic, rxtx, hcls,
} from './common.js';
import { gatewayPods, flowsText, rankPod } from './cluster-live.js';

export function namespacesOf(snap) {
  const counts = new Map();
  for (const e of Object.values(snap.entities)) if (e.kind === 'Pod') counts.set(e.namespace, (counts.get(e.namespace) || 0) + 1);
  return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0]));
}

export function namespaceLive(snap, ns) {
  const E = snap.entities;
  const c = snap.cluster;
  const all = Object.values(E);
  const nsList = namespacesOf(snap);
  if (!nsList.some(([n]) => n === ns)) ns = nsList.find(([n]) => n === 'kube-system')?.[0] ?? nsList[0]?.[0];
  const inNs = (id) => E[id]?.namespace === ns && E[id]?.kind === 'Pod';
  const pods = all.filter((e) => e.kind === 'Pod' && e.namespace === ns);
  const wls = all.filter((e) => e.kind === 'Workload' && e.namespace === ns).sort((a, b) => rankPod(b) - rankPod(a) || a.name.localeCompare(b.name));
  const svcs = all.filter((e) => e.kind === 'Service' && e.namespace === ns).sort((a, b) => (b.attrs['Declared endpoints'] || 0) - (a.attrs['Declared endpoints'] || 0));
  const routes = all.filter((e) => e.kind === 'HTTPRoute' && e.namespace === ns);
  const pvcs = all.filter((e) => e.kind === 'PersistentVolumeClaim' && e.namespace === ns);
  const { gw, pods: gwPods } = gatewayPods(snap);
  const dnsPods = new Set(E.dns.refs.pods);
  const wlOf = (pid) => E[pid]?.refs?.workload;

  const zones = [], nodes = [], edges = [];
  // ---- top: gateway + routes
  if (routes.length) {
    nodes.push(node(gw ?? null, { id: 'gwvip', x: 70, y: 24, w: 230, h: 60, name: 'Gateway VIP / L4', sub: gw ? gw.attrs.Address : 'N/A', health: gw ? undefined : 'unknown' }));
    nodes.push(node(null, { id: 'routes', x: 360, y: 24, w: 300, h: 60, name: `HTTPRoute ×${routes.length}`, sub: short(routes.map((r) => r.attrs.Hostnames).join(', '), 44), health: worstHealth(routes.map((r) => r.health)), observation: 'observed' }));
    edges.push(declaredEdge('ingress', { id: 'gwvip-routes', a: 'gwvip', b: 'routes', d: 'M300 54H360', label: 'parentRef', lx: 306, ly: 47 }));
  }

  // ---- namespace zone
  const shownSvcs = svcs.slice(0, 4);
  const shownWls = wls.slice(0, 8);
  const zoneH = 330;
  zones.push({ x: 20, y: 120, w: 805, h: zoneH, title: `NAMESPACE / ${ns} · pods ${pods.length} · workloads ${wls.length}` });
  zones.push({ x: 850, y: 120, w: 290, h: zoneH, title: 'SHARED / EXTERNAL DEPENDENCIES' });
  shownSvcs.forEach((s, i) => {
    nodes.push(node(s, { id: s.id, x: 40 + i * 150, y: 150, w: 140, h: 55, name: short('svc/' + s.name, 17), sub: `${s.attrs['Ready endpoints']}/${s.attrs['Declared endpoints']} Ready · ${s.attrs.Type === 'ClusterIP' ? 'CIP' : s.attrs.Type}` }));
  });
  const scope = { id: 'scope', x: 650, y: 150, w: 160, h: 55 };
  const nsHealth = worstHealth(pods.filter((p) => p.attrs.Phase !== 'Succeeded').map((p) => p.health).concat('healthy'));
  nodes.push(node(null, { ...scope, name: `${short(ns, 12)} 전체`, sub: `in ${sv(sumFlows(snap, (e) => inNs(e.destination_id) && !inNs(e.source_id)).flows).replace(' flows/s', '')} · out ${sv(sumFlows(snap, (e) => inNs(e.source_id) && !inNs(e.destination_id)).flows).replace(' flows/s', '')} f/s`, health: nsHealth, observation: 'observed' }));
  const wx = (i) => 40 + (i % 4) * 195, wy = (i) => 250 + Math.floor(i / 4) * 95;
  shownWls.forEach((w, i) => {
    nodes.push(node(w, { id: w.id, x: wx(i), y: wy(i), w: 180, h: 62, name: short(w.name, 20), sub: `${w.attrs['Workload kind']} · ${w.attrs.Pods.split(' ')[0]} · ${rxtx(w)}`.slice(0, 38) }));
  });
  if (wls.length > shownWls.length) nodes.push(node(null, { id: 'more', x: 40, y: 430 - 6, w: 760, h: 24, name: `+${wls.length - shownWls.length} workloads (아래 표 참고)`, health: 'healthy', observation: 'observed' }));

  // service → workload (declared via EndpointSlice)
  const shownW = new Set(shownWls.map((w) => w.id));
  shownSvcs.forEach((s, i) => {
    const targets = [...new Set(s.refs.pods.map(wlOf))].filter((id) => shownW.has(id));
    targets.slice(0, 2).forEach((wid, k) => {
      const j = shownWls.findIndex((w) => w.id === wid);
      const sx = 40 + i * 150 + 40 + k * 50, tx = wx(j) + 90;
      edges.push(declaredEdge('ownership', { id: `${s.id}>${wid}`, a: s.id, b: wid, d: `M${sx} 205 V${228 + (i % 2) * 6} H${tx} V${wy(j)}`, label: '', cat: 'internal' }));
    });
  });
  // route → service (declared)
  if (routes.length) {
    const backends = new Set(routes.flatMap((r) => r.refs.backends));
    shownSvcs.forEach((s, i) => { if (backends.has(s.id)) edges.push(declaredEdge('ingress', { id: `routes>${s.id}`, a: 'routes', b: s.id, d: `M${420 + i * 20} 84 V118 H${110 + i * 150} V150`, label: i === 0 ? 'backendRef' : '', lx: 424, ly: 108 })); });
    // observed ingress: gateway pods → this namespace
    edges.push(flowEdge(sumFlows(snap, (e) => gwPods.has(e.source_id) && inNs(e.destination_id)), 'ingress', { id: 'gw-flows', a: 'routes', b: 'scope', d: 'M660 54 H730 V150', lx: 670, ly: 48 }));
  }
  // internal flows between shown workloads
  const pair = new Map();
  for (const e of Object.values(snap.edges)) {
    if (e.evidence !== 'observed' || !inNs(e.source_id) || !inNs(e.destination_id)) continue;
    const a = wlOf(e.source_id), b = wlOf(e.destination_id);
    if (!shownW.has(a) || !shownW.has(b) || a === b) continue;
    const k = a + '>' + b; const cur = pair.get(k) || { f: 0, d: 0, obs: e.observation };
    cur.f += e.metrics.flows?.value ?? 0; cur.d += e.metrics.drops?.value ?? 0; pair.set(k, cur);
  }
  [...pair.entries()].sort((x, y) => y[1].f - x[1].f).slice(0, 6).forEach(([k, v], n) => {
    const [a, b] = k.split('>');
    const ia = shownWls.findIndex((w) => w.id === a), ib = shownWls.findIndex((w) => w.id === b);
    const ax = wx(ia) + 60 + n * 8, bx = wx(ib) + 120 - n * 8, ay = wy(ia) + 62, by = wy(ib) + 62;
    const yLow = Math.max(ay, by) + 10 + n * 4;
    const m = { name: 'flows', value: Math.round(v.f * 100) / 100, unit: 'flows/s', source: 'Hubble', observed_at: snap.generated_at, window_seconds: 60, observation: v.obs };
    edges.push(flowEdge({ count: 1, flows: m, drops: { ...m, value: v.d } }, 'internal', { id: 'int:' + k, a, b, d: `M${ax} ${ay} V${yLow} H${bx} V${by}`, lx: Math.min(ax, bx) + 4, ly: yLow - 3 }));
  });

  // ---- shared deps (aggregated from the namespace scope node)
  const dnsAgg = sumFlows(snap, (e) => inNs(e.source_id) && dnsPods.has(e.destination_id));
  nodes.push(node(E.dns, { id: 'dns', x: 875, y: 150, w: 240, h: 55, name: 'CoreDNS / kube-system', sub: `cluster ${sv(E.dns.metrics.queries)} · p95 ${sv(E.dns.metrics.p95)}` }));
  edges.push(flowEdge(dnsAgg, 'dns', { id: 'scope-dns', a: 'scope', b: 'dns', d: 'M810 170 H875', lx: 815, ly: 164 }));
  const peers = new Map();
  for (const e of Object.values(snap.edges)) {
    if (e.evidence !== 'observed') continue;
    const sa = E[e.source_id], sb = E[e.destination_id];
    if (!sa || !sb) continue;
    let other = null, dir = null;
    if (inNs(sa.id) && sb.namespace && sb.namespace !== ns && !dnsPods.has(sb.id)) { other = sb.namespace; dir = 'out'; }
    else if (inNs(sb.id) && sa.namespace && sa.namespace !== ns && !gwPods.has(sa.id)) { other = sa.namespace; dir = 'in'; }
    if (!other) continue;
    const cur = peers.get(other) || { in: 0, out: 0 }; cur[dir] += e.metrics.flows?.value ?? 0; peers.set(other, cur);
  }
  const topPeers = [...peers.entries()].sort((a, b) => b[1].in + b[1].out - a[1].in - a[1].out).slice(0, 2);
  topPeers.forEach(([pns, v], i) => {
    const y = 220 + i * 62;
    nodes.push(node(null, { id: 'peer:' + pns, x: 875, y, w: 240, h: 52, name: short(pns, 22) + ' (namespace)', sub: `in ${Math.round(v.in * 100) / 100} · out ${Math.round(v.out * 100) / 100} flows/s`, health: 'healthy', observation: 'observed' }));
    const agg = sumFlows(snap, (e) => (inNs(e.source_id) && E[e.destination_id]?.namespace === pns) || (inNs(e.destination_id) && E[e.source_id]?.namespace === pns));
    edges.push(flowEdge(agg, 'cross_namespace', { id: 'scope-peer:' + pns, a: 'scope', b: 'peer:' + pns, d: `M${790 - i * 12} 205 V${y + 26} H875`, lx: 820, ly: y + 20, cat: 'internal' }));
  });
  const apiAgg = sumFlows(snap, (e) => inNs(e.source_id) && e.destination_id === 'kube-apiserver');
  nodes.push(node(E['kube-apiserver'], { id: 'kube-apiserver', x: 875, y: 346, w: 240, h: 40, name: 'kube-apiserver', sub: '' }));
  edges.push(flowEdge(apiAgg, 'control', { id: 'scope-api', a: 'scope', b: 'kube-apiserver', d: 'M760 205 V366 H875', lx: 800, ly: 360 }));
  const egAgg = sumFlows(snap, (e) => inNs(e.source_id) && e.destination_id === 'world');
  nodes.push(node(E.world, { id: 'world', x: 875, y: 396, w: 240, h: 40, name: 'World (egress)', sub: '' }));
  edges.push(flowEdge(egAgg, 'egress', { id: 'scope-world', a: 'scope', b: 'world', d: 'M740 205 V416 H875', lx: 800, ly: 410 }));

  // ---- storage
  const sy = 120 + zoneH + 50;
  zones.push({ x: 52, y: sy - 28, w: 1060, h: 96, title: 'STORAGE / DECLARED RELATIONSHIPS · I/O 미수집' });
  if (pvcs.length) {
    const scSet = new Map();
    pvcs.slice(0, 4).forEach((p, i) => {
      nodes.push(node(p, { id: p.id, x: 70 + i * 190, y: sy, w: 175, h: 52, name: short('PVC/' + p.name, 20), sub: `${p.attrs.Phase} · ${p.metrics.used.value !== null ? sv(p.metrics.used) + ' / ' : ''}${p.attrs.Request}` }));
      const scId = 'sc/' + p.attrs.StorageClass;
      if (E[scId]) { if (!scSet.has(scId)) scSet.set(scId, scSet.size); edges.push(declaredEdge('binding', { id: `${p.id}>${scId}`, a: p.id, b: scId, d: `M${157 + i * 190} ${sy + 52} V${sy + 62} H${880 + scSet.get(scId) * 115} V${sy + 52}`, label: '' })); }
      // workload → pvc mounts (declared)
      const mounter = pods.find((pp) => pp.refs.pvcs.includes(p.id));
      const wi = mounter ? shownWls.findIndex((w) => w.id === mounter.refs.workload) : -1;
      if (wi >= 0) edges.push(declaredEdge('storage', { id: `mount:${p.id}`, a: shownWls[wi].id, b: p.id, d: `M${wx(wi) + 20} ${wy(wi) + 62} V${sy - 34} H${100 + i * 190} V${sy}`, label: 'mount', lx: 104 + i * 190, ly: sy - 4 }));
    });
    for (const [scId, k] of scSet) nodes.push(node(E[scId], { id: scId, x: 830 + k * 115, y: sy, w: 105, h: 52, name: 'SC', sub: short(E[scId].name, 14) }));
  } else {
    nodes.push(node(null, { id: 'nostorage', x: 380, y: sy, w: 390, h: 50, name: 'No PVC declared', sub: '이 Namespace는 PVC를 사용하지 않음', health: 'healthy', observation: 'observed' }));
  }
  const H = sy + 82;

  // ---- KPI
  const active = pods.filter((p) => p.attrs.Phase !== 'Succeeded');
  const readyPods = active.filter((p) => p.health === 'healthy').length;
  const rd = svcs.reduce((a, s) => a + (s.attrs['Ready endpoints'] || 0), 0), td = svcs.reduce((a, s) => a + (s.attrs['Declared endpoints'] || 0), 0);
  const ingress = sumFlows(snap, (e) => inNs(e.destination_id) && !inNs(e.source_id));
  const usedVals = pvcs.map((p) => p.metrics.used).filter((m) => m.value !== null);
  const sharedFs = pvcs.some((p) => p.attrs['Usage scope']?.startsWith('shared'));
  const usedM = usedVals.length && !sharedFs ? sumMetrics(usedVals, 'used') : null;
  const stats = [
    healthStat('Namespace health', nsHealth, `문제 Pod ${active.length - readyPods}`),
    stat('Pods', `${readyPods}/${active.length}`, 'Ready / running' + (pods.length > active.length ? ` (+${pods.length - active.length} completed)` : ''), { health: readyPods < active.length ? 'degraded' : undefined }),
    stat('Endpoints', `${rd}/${td}`, `Ready / declared · svc ${svcs.length}`),
    stat('Ingress flows', fmt(ingress.flows), '외부·타 NS → 이 NS (flows/s)', { metric: ingress.flows }),
    stat('DNS flows', fmt(dnsAgg.flows), 'Hubble UDP/TCP 53', { metric: dnsAgg.flows }),
    stat('PVC', String(pvcs.length), usedM ? `used ${sv(usedM)}` : sharedFs ? 'NFS 공유FS · PVC별 사용량 귀속 불가' : 'used 미관측'),
  ];

  const inspect = (id) => {
    const e = E[id];
    if (e) {
      const acts = [];
      if (e.kind === 'Workload') { for (const nn of [...new Set(e.refs.pods.map((p) => E[p].refs.node).filter(Boolean))].slice(0, 4)) acts.push(navNode(snap, nn)); }
      if (e.kind === 'Pod') acts.push(navNode(snap, e.refs.node));
      if (e.id === 'dns') acts.push(navNs(snap, 'kube-system'));
      const extra = e.kind === 'Workload' ? e.refs.pods.slice(0, 8).map((pid) => [E[pid].name, `${E[pid].attrs.Status} · ${E[pid].attrs.Node} · ${rxtx(E[pid])}`]) : [];
      return liveInspector(snap, e, { actions: acts, extraRows: extra });
    }
    if (id === 'scope') return { kicker: 'NAMESPACE / ' + ns, title: ns, health: nsHealth, rows: [['Pods', `${readyPods}/${active.length} ready`], ['Workloads', String(wls.length)], ['Services', String(svcs.length)], ['HTTPRoutes', String(routes.length)], ['Ingress flows', fmt(ingress.flows)], ['DNS flows', fmt(dnsAgg.flows)], ['→ kube-apiserver', fmt(apiAgg.flows)], ['→ world', fmt(egAgg.flows)]], meta: [['cluster_id', c.cluster_id]], metrics: [], source: 'Kubernetes API + Hubble', note: '공유 의존성으로의 연결선은 Namespace 전체 합계입니다(개별 Pod 귀속은 표·Inspector에서 확인).', actions: [] };
    if (id === 'routes' || id === 'gwvip') return { kicker: 'GATEWAY / routes', title: 'HTTPRoute', health: worstHealth(routes.map((r) => r.health)), rows: routes.map((r) => [r.name, `${r.attrs.Hostnames} → ${r.attrs.Backends}`]), meta: [['cluster_id', c.cluster_id], ['Gateway', gw?.name ?? 'N/A']], metrics: [], source: 'Gateway API', note: '', actions: [] };
    if (id.startsWith('peer:')) return { kicker: 'CROSS-NS', title: id.slice(5), health: 'healthy', rows: [['Flows in', String(peers.get(id.slice(5))?.in.toFixed(2))], ['Flows out', String(peers.get(id.slice(5))?.out.toFixed(2))]], meta: [['cluster_id', c.cluster_id]], metrics: [], source: 'Hubble', note: '', actions: [navNs(snap, id.slice(5))] };
    return { kicker: 'NAMESPACE', title: id === 'nostorage' ? 'No PVC declared' : '기타', health: 'healthy', rows: [], meta: [], metrics: [], source: '', note: '', actions: [] };
  };

  const issues = active.filter((p) => p.health !== 'healthy').map((p) => ({ health: p.health, target: p.name, text: `${p.attrs.Status} · restarts ${p.attrs.Restarts} · ${p.attrs.Node}` }));
  for (const s of svcs.filter((s) => s.health === 'critical')) issues.push({ health: 'critical', target: 'svc/' + s.name, text: 'Ready endpoint 0' });
  const drops = sumFlows(snap, (e) => (inNs(e.source_id) || inNs(e.destination_id)) && (e.metrics.drops?.value ?? 0) > 0);
  if (drops.count) issues.push({ health: 'degraded', target: 'CNI drops', text: `${fmt(drops.drops)} · 연결 ${drops.count}개` });
  if (!issues.length) issues.push({ health: 'healthy', target: ns, text: `Pod ${readyPods}/${active.length} Ready · Endpoint ${rd}/${td}` });

  return {
    page: 'namespace', live: true,
    heading: 'Namespace Health & Traffic Topology',
    subtitle: 'Service quality / workload dependencies / shared infrastructure',
    scopeTag: `${c.cluster_id} / ${c.cni} · LIVE`,
    target: { label: 'Namespace', value: ns, options: nsList.map(([n, k]) => ({ value: n, label: `${n} (${k})` })) },
    filters: LIVE_FILTERS,
    stats,
    graph: { title: '01 / Namespace live topology', hint: '구성 요소 선택: Inspector · 흐름: Hubble 최근 60초', viewBox: [1160, H], minWidth: 880, zones, nodes: nodes.filter((x) => x.h >= 1), edges: scaleWidths(edges.filter(Boolean)), legend: LIVE_LEGEND },
    defaultSelected: 'scope',
    inspect,
    table: {
      title: '03 / Workloads', hint: `${wls.length}개 · 행 선택: 상세`,
      cols: ['Workload', 'Kind', 'Pods', 'Nodes', 'RX/TX Mb/s', 'CPU', 'Memory', 'Flows in/out'],
      rows: wls.slice(0, 40).map((w) => ({ id: w.id, cells: [{ text: w.name }, { text: w.attrs['Workload kind'] }, { text: w.attrs.Pods, cls: hcls(w.health) }, { text: short(w.attrs.Nodes, 30) }, { text: rxtx(w) }, { text: fmt(w.metrics.cpu) }, { text: fmt(w.metrics.memory) }, { text: flowsText(snap, w) }] })),
    },
    signals: { title: '04 / Health signals', hint: '실측 기반', cols: ['상태', '대상', '관측 신호'], rows: liveSignals(issues.slice(0, 10)) },
    stamp: liveStamp(snap),
    footer: LIVE_FOOTER,
  };
}
