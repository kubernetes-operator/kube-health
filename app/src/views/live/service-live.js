// Service Overview — user-defined service = set of (cluster_id, namespace) pairs.
// Quality is shown as six observed "vital signs"; no weighted score (docs/02: no averaging that hides failures,
// unknown is never counted as healthy). All inputs come from the per-cluster LIVE snapshots already in the browser.
import { fmt } from '../../domain/format.js';
import { worstHealth, healthLabel } from '../../domain/model.js';
import { scaleWidths, sv } from '../common.js';
import { LIVE_FILTERS, LIVE_LEGEND, node, flowEdge, declaredEdge, liveInspector, navNode, navNs, liveSignals, short, rxtx, hcls } from './common.js';

const STALE_S = 60;
const metricOf = (value, unit, source, observation = 'observed') => ({ name: source, value, unit, source, observed_at: new Date().toISOString(), window_seconds: 60, observation });
const r2 = (v) => Math.round(v * 100) / 100;

/** Resolve members against snapshots. Returns per-member context; missing snapshot → unresolved (unknown). */
export function resolveMembers(def, snaps) {
  return def.members.map((m) => {
    const snap = snaps[m.cluster_id] ?? null;
    const pods = snap ? Object.values(snap.entities).filter((e) => e.kind === 'Pod' && e.namespace === m.namespace) : [];
    return { ...m, key: `${m.cluster_id}/${m.namespace}`, snap, pods, found: !!snap && pods.length > 0 };
  });
}

function ageSeconds(snap) {
  const t = Date.parse(snap?.hub?.received_at || snap?.cluster?.observed_at || snap?.generated_at || '');
  return Number.isFinite(t) ? Math.max(0, Math.round((Date.now() - t) / 1000)) : null;
}

/** Six vital signs + overall health. Pure function of (definition, snapshots). */
export function computeVitals(def, snaps) {
  const members = resolveMembers(def, snaps);
  const inSvc = (snap, id) => { const e = snap.entities[id]; return !!e && e.kind === 'Pod' && members.some((m) => m.snap === snap && m.namespace === e.namespace); };
  const v = {};

  // 1) availability — Service endpoints in member namespaces (selector-less / empty services excluded)
  let ready = 0, declared = 0, podsReady = 0, podsActive = 0;
  for (const m of members) {
    if (!m.snap) continue;
    for (const s of Object.values(m.snap.entities)) if (s.kind === 'Service' && s.namespace === m.namespace && s.attrs.Selector === 'yes') { ready += s.attrs['Ready endpoints'] || 0; declared += s.attrs['Declared endpoints'] || 0; }
    for (const p of m.pods) if (p.attrs.Phase !== 'Succeeded') { podsActive++; if (p.health === 'healthy') podsReady++; }
  }
  const useEp = declared > 0;
  const [num, den] = useEp ? [ready, declared] : [podsReady, podsActive];
  v.availability = { label: '가용성', value: den ? `${num}/${den}` : 'N/A', detail: useEp ? 'Ready Endpoint / 선언' : 'Ready Pod / 실행 중 (Service 없음)', health: !den ? 'unknown' : num === den ? 'healthy' : num === 0 ? 'critical' : 'degraded' };

  // 2) stability — crash loops / failing pods / recent restarts
  const bad = members.flatMap((m) => m.pods.filter((p) => p.attrs.Phase !== 'Succeeded' && p.health !== 'healthy'));
  const crit = bad.filter((p) => p.health === 'critical');
  const wlDown = new Set();
  for (const m of members) for (const w of Object.values(m.snap?.entities || {})) if (w.kind === 'Workload' && w.namespace === m.namespace && w.health === 'critical') wlDown.add(`${m.cluster_id}/${w.name}`);
  v.stability = { label: '안정성', value: bad.length ? `문제 Pod ${bad.length}` : '문제 없음', detail: crit.length ? crit.slice(0, 2).map((p) => `${p.name}: ${p.attrs.Status}`).join(', ') : bad.length ? bad.slice(0, 2).map((p) => `${p.name}: ${p.attrs.Status}`).join(', ') : 'CrashLoop/재시작 없음', health: !podsActive ? 'unknown' : wlDown.size ? 'critical' : bad.length ? 'degraded' : 'healthy' };

  // 3) connectivity — Hubble drop ratio on flows touching service pods
  let f = 0, d = 0, hubbleOk = members.some((m) => m.snap?.cluster.sources?.hubble?.ok);
  const reasons = new Set();
  const snapsU = [...new Set(members.map((m) => m.snap).filter(Boolean))]; // several members may share one cluster snapshot
  for (const snap of snapsU) {
    for (const e of Object.values(snap.edges)) {
      if (e.evidence !== 'observed' || !(inSvc(snap, e.source_id) || inSvc(snap, e.destination_id))) continue;
      f += e.metrics.flows?.value ?? 0; d += e.metrics.drops?.value ?? 0;
      for (const r of e.dropReasons || []) reasons.add(r.split('×')[0]);
    }
  }
  const ratio = f + d > 0 ? d / (f + d) : 0;
  v.connectivity = { label: '연결성', value: hubbleOk ? `drop ${r2(ratio * 100)}%` : '미관측', detail: hubbleOk ? (d ? `${r2(d)} drops/s · ${[...reasons].slice(0, 2).join(', ')}` : '드롭 없음 (Hubble 60초)') : 'Hubble 미수집', health: !hubbleOk ? 'unknown' : ratio > 0.05 ? 'critical' : ratio > 0.01 ? 'degraded' : 'healthy' };

  // 4) dependencies — CoreDNS of member clusters + health of namespaces outside the service that it talks to
  const depIssues = [];
  for (const snap of new Set(members.map((m) => m.snap).filter(Boolean))) {
    const dns = snap.entities.dns;
    if (dns && dns.health !== 'healthy') depIssues.push({ h: dns.health, t: `${snap.cluster.cluster_id} CoreDNS ${healthLabel(dns.health)}` });
    for (const e of Object.values(snap.edges)) {
      if (e.evidence !== 'observed' || !inSvc(snap, e.source_id)) continue;
      const dst = snap.entities[e.destination_id];
      if (dst?.kind === 'Pod' && !inSvc(snap, dst.id) && dst.health !== 'healthy' && dst.attrs.Phase !== 'Succeeded') depIssues.push({ h: dst.health, t: `${dst.namespace}/${dst.name} ${dst.attrs.Status}` });
    }
  }
  const depH = depIssues.length ? (depIssues.some((x) => x.h === 'critical' || x.h === 'degraded') ? 'degraded' : 'unknown') : members.some((m) => m.snap) ? 'healthy' : 'unknown';
  v.dependency = { label: '의존성', value: depIssues.length ? `이상 ${depIssues.length}` : '정상', detail: depIssues.length ? depIssues.slice(0, 2).map((x) => x.t).join(', ') : 'CoreDNS · 호출 대상 정상', health: depH };

  // 5) activity — flows into the service from outside it (gateway, world, other namespaces)
  let act = 0;
  for (const snap of snapsU) {
    for (const e of Object.values(snap.edges)) if (e.evidence === 'observed' && inSvc(snap, e.destination_id) && !inSvc(snap, e.source_id)) act += e.metrics.flows?.value ?? 0;
  }
  v.activity = { label: '활동량', value: hubbleOk ? `${r2(act)} flows/s` : '미관측', detail: hubbleOk ? (act > 0 ? '외부/타 NS → 서비스 유입' : '유입 없음 (장애로 단정하지 않음)') : 'Hubble 미수집', health: hubbleOk ? 'healthy' : 'unknown', flows: hubbleOk ? act : null };

  // 6) freshness — oldest snapshot among member clusters
  const ages = members.map((m) => (m.snap ? ageSeconds(m.snap) : null));
  const missing = members.filter((m) => !m.snap).map((m) => m.cluster_id);
  const maxAge = ages.every((a) => a === null) ? null : Math.max(...ages.filter((a) => a !== null));
  v.freshness = { label: '신선도', value: missing.length ? '수신 없음' : maxAge === null ? 'N/A' : `${maxAge}초 전`, detail: missing.length ? `스냅샷 없음: ${[...new Set(missing)].join(', ')}` : `최대 지연 · 기준 ${STALE_S}초`, health: missing.length || maxAge === null || maxAge > STALE_S ? 'unknown' : 'healthy' };

  // overall: known failures dominate; unknown freshness/missing data → unknown (never healthy by default)
  const unresolved = members.filter((m) => m.snap && !m.found).map((m) => m.key);
  const core = [v.availability.health, v.stability.health, v.connectivity.health, v.dependency.health];
  let overall = worstHealth(core.filter((h) => h !== 'unknown').concat('healthy'));
  if (overall === 'healthy' && (v.freshness.health === 'unknown' || core.every((h) => h === 'unknown'))) overall = 'unknown';
  return { vitals: v, overall, members, unresolved, cause: pickCause(v) };
}

function pickCause(v) {
  const order = ['availability', 'stability', 'connectivity', 'dependency', 'freshness'];
  for (const sev of ['critical', 'degraded', 'unknown']) for (const k of order) if (v[k].health === sev) return { key: k, text: `${v[k].label} · ${v[k].value}` };
  return null;
}

/** Deterministic ECG path. width/height in px; beats from activity (log scale, capped). Not a real BPM. */
export function ecgPath(health, flows, { width = 520, height = 54 } = {}) {
  const mid = height * 0.62;
  if (health === 'unknown') return { d: `M0 ${mid} H${width}`, beats: 0, flatFrom: null };
  const beats = Math.max(3, Math.min(9, Math.round(3 + Math.log10(1 + (flows ?? 0)) * 3)));
  const amp = health === 'critical' ? 0.45 : 1;
  const flatFrom = health === 'critical' ? width * 0.55 : null; // second half flattens
  const step = width / beats;
  let d = `M0 ${mid}`;
  for (let i = 0; i < beats; i++) {
    const jitter = health === 'degraded' ? ((i * 37) % 7 - 3) * step * 0.06 : 0; // irregular rhythm, deterministic
    const x0 = i * step + step * 0.35 + jitter;
    if (flatFrom !== null && x0 > flatFrom) break;
    const A = height * 0.5 * amp;
    d += ` H${r2(x0)} l${r2(step * 0.05)} ${r2(-A * 0.18)} l${r2(step * 0.05)} ${r2(A * 0.18)}` // P
      + ` l${r2(step * 0.04)} ${r2(A * 0.12)} l${r2(step * 0.05)} ${r2(-A * 1.0)} l${r2(step * 0.06)} ${r2(A * 1.25)} l${r2(step * 0.05)} ${r2(-A * 0.37)}` // QRS
      + ` l${r2(step * 0.08)} 0 l${r2(step * 0.07)} ${r2(-A * 0.25)} l${r2(step * 0.07)} ${r2(A * 0.25)}`; // T
  }
  d += ` H${width}`;
  return { d, beats, flatFrom };
}

/** Breathing period (s) from activity: busier service breathes faster. Visual only. */
export const breathSeconds = (flows) => Math.max(2.2, Math.min(6, 6 - Math.log10(1 + (flows ?? 0)) * 1.6));

export function serviceLive(def, snaps, { selected } = {}) {
  const res = computeVitals(def, snaps);
  const { vitals: v, members } = res;
  const zones = [], nodes = [], edges = [];
  const anySnap = members.find((m) => m.snap)?.snap;
  const inSvc = (snap, id) => { const e = snap?.entities[id]; return !!e && e.kind === 'Pod' && members.some((m) => m.snap === snap && m.namespace === e.namespace); };

  // ---- entry: HTTPRoutes in member namespaces
  const routes = members.flatMap((m) => Object.values(m.snap?.entities || {}).filter((e) => e.kind === 'HTTPRoute' && e.namespace === m.namespace).map((r) => ({ r, m })));
  nodes.push(node(null, { id: 'entry', x: 40, y: 24, w: 460, h: 60, name: routes.length ? `진입점 · HTTPRoute ×${routes.length}` : '진입점 · HTTPRoute 없음', sub: short(routes.map(({ r }) => r.attrs.Hostnames).join(', ') || '클러스터 내부 전용', 64), health: routes.length ? worstHealth(routes.map(({ r }) => r.health)) : 'healthy', observation: 'observed' }));

  // ---- member zones (grid, 3 per row)
  const per = 3, zw = 250, zh = 230, gx = 20, top = 120;
  members.forEach((m, i) => {
    const x = 20 + (i % per) * (zw + gx), y = top + Math.floor(i / per) * (zh + 24);
    zones.push({ x, y, w: zw, h: zh, title: short(`${m.cluster_id} / ${m.namespace}`, 30) });
    const sid = `zone:${m.key}`;
    const wls = Object.values(m.snap?.entities || {}).filter((e) => e.kind === 'Workload' && e.namespace === m.namespace).sort((a, b) => (b.health !== 'healthy') - (a.health !== 'healthy') || a.name.localeCompare(b.name));
    const h = !m.snap ? 'unknown' : !m.found ? 'unknown' : worstHealth(m.pods.filter((p) => p.attrs.Phase !== 'Succeeded').map((p) => p.health).concat('healthy'));
    nodes.push(node(null, { id: sid, x: x + 12, y: y + 26, w: zw - 24, h: 48, name: short(m.namespace, 22), sub: !m.snap ? '스냅샷 없음' : !m.found ? 'Pod 없음 / 네임스페이스 미존재' : `pods ${m.pods.length} · workloads ${wls.length}`, health: h, observation: m.snap ? 'observed' : 'not_observed' }));
    wls.slice(0, 3).forEach((w, j) => nodes.push(node(w, { id: `${m.key}|${w.id}`, x: x + 22, y: y + 86 + j * 44, w: zw - 44, h: 38, name: short(w.name, 24), sub: '' })));
    if (wls.length > 3) nodes.push(node(null, { id: `more:${m.key}`, x: x + 22, y: y + 86 + 3 * 44, w: zw - 44, h: 0, name: '' }));
    // entry → zone (declared backendRef) and observed ingress flows
    const rIn = routes.filter((x2) => x2.m.key === m.key);
    if (rIn.length) edges.push(declaredEdge('ingress', { id: `entry>${sid}`, a: 'entry', b: sid, d: `M${110 + (i % per) * 60} 84 V${top - 8 - (i % per) * 3} H${x + zw / 2} V${y + 26}`, label: i === 0 ? 'backendRef' : '', lx: 120, ly: top - 12 }));
  });
  const rows = Math.ceil(members.length / per) || 1;
  const bottom = top + rows * (zh + 24);

  // ---- shared / external column
  const sx = 20 + per * (zw + gx) + 10;
  zones.push({ x: sx - 10, y: top, w: 1160 - sx, h: Math.max(zh, bottom - top - 24), title: 'SHARED / EXTERNAL' });
  const agg = (pred) => {
    let f = 0, d = 0, n = 0, obs = 'observed';
    for (const snap of new Set(members.map((m) => m.snap).filter(Boolean))) for (const e of Object.values(snap.edges)) if (e.evidence === 'observed' && pred(snap, e)) { f += e.metrics.flows?.value ?? 0; d += e.metrics.drops?.value ?? 0; n++; obs = e.observation; }
    const mk = (val) => metricOf(r2(val), 'flows/s', 'Hubble', obs);
    return { count: n, flows: mk(f), drops: mk(d) };
  };
  const firstZone = (pred) => members.findIndex((m) => m.snap && Object.values(m.snap.edges).some((e) => e.evidence === 'observed' && pred(m.snap, e)));
  const dnsSet = (snap) => new Set(snap.entities.dns?.refs.pods || []);
  const deps = [
    { id: 'dep:dns', name: 'CoreDNS (member clusters)', pred: (s, e) => inSvc(s, e.source_id) && dnsSet(s).has(e.destination_id), kind: 'dns', ent: anySnap?.entities.dns },
    { id: 'dep:other', name: '서비스 외부 네임스페이스', pred: (s, e) => inSvc(s, e.source_id) && s.entities[e.destination_id]?.kind === 'Pod' && !inSvc(s, e.destination_id) && !dnsSet(s).has(e.destination_id), kind: 'internal' },
    { id: 'dep:api', name: 'kube-apiserver', pred: (s, e) => inSvc(s, e.source_id) && e.destination_id === 'kube-apiserver', kind: 'control', ent: anySnap?.entities['kube-apiserver'] },
    { id: 'dep:world', name: 'World (egress)', pred: (s, e) => inSvc(s, e.source_id) && e.destination_id === 'world', kind: 'egress', ent: anySnap?.entities.world },
  ];
  deps.forEach((dp, k) => {
    const y = top + 30 + k * 58;
    const a = agg(dp.pred);
    nodes.push(node(dp.ent ?? null, { id: dp.id, x: sx, y, w: 1160 - sx - 30, h: 46, name: dp.name, sub: a.count ? sv(a.flows) : '관측 흐름 없음', health: dp.ent ? undefined : a.count ? 'healthy' : 'unknown', observation: a.count ? 'observed' : 'not_observed' }));
    const zi = firstZone(dp.pred);
    if (zi >= 0) {
      const m = members[zi];
      const zx = 20 + (zi % per) * (zw + gx) + zw - 12, zy = top + Math.floor(zi / per) * (zh + 24) + 40 + k * 6;
      edges.push(flowEdge(a, dp.kind, { id: `flow:${dp.id}`, a: `zone:${m.key}`, b: dp.id, d: `M${zx} ${zy} H${sx - 18 + k * 3} V${y + 23} H${sx}`, lx: sx - 60, ly: y + 18 }));
    }
  });
  // cross-member flows (between namespaces of the same service)
  for (let i = 0; i < members.length; i++) for (let j = 0; j < members.length; j++) {
    if (i === j || members[i].snap !== members[j].snap || !members[i].snap) continue;
    const A = members[i], B = members[j];
    const a = agg((s, e) => s === A.snap && s.entities[e.source_id]?.namespace === A.namespace && s.entities[e.source_id]?.kind === 'Pod' && s.entities[e.destination_id]?.namespace === B.namespace && s.entities[e.destination_id]?.kind === 'Pod');
    if (!a.count) continue;
    const ax = 20 + (i % per) * (zw + gx) + zw / 2, bx = 20 + (j % per) * (zw + gx) + zw / 2 + 10;
    const ay = top + Math.floor(i / per) * (zh + 24) + zh - 4, by = top + Math.floor(j / per) * (zh + 24) + zh - 4;
    const low = Math.max(ay, by) + 10 + ((i + j) % 3) * 4;
    edges.push(flowEdge(a, 'internal', { id: `x:${A.key}>${B.key}`, a: `zone:${A.key}`, b: `zone:${B.key}`, d: `M${ax} ${ay} V${low} H${bx} V${by}`, lx: Math.min(ax, bx) + 6, ly: low - 3 }));
  }

  const H = Math.max(bottom + 10, top + 30 + deps.length * 58 + 30);
  const all = members.flatMap((m) => Object.values(m.snap?.entities || {}).filter((e) => e.kind === 'Workload' && e.namespace === m.namespace).map((w) => ({ w, m })));

  const inspect = (id) => {
    if (id === 'entry') return { kicker: 'SERVICE / entry', title: '진입점', health: routes.length ? worstHealth(routes.map(({ r }) => r.health)) : 'healthy', rows: routes.map(({ r, m }) => [`${m.cluster_id}/${r.namespace}/${r.name}`, `${r.attrs.Hostnames} · ${r.attrs.Accepted === 'True' ? 'Accepted' : 'NOT accepted'}`]), meta: [], metrics: [], source: 'Gateway API (member namespaces)', note: routes.length ? '' : '이 서비스의 네임스페이스에 HTTPRoute가 없습니다.', actions: [] };
    if (id.startsWith('zone:')) {
      const m = members.find((x) => `zone:${x.key}` === id);
      return { kicker: `SERVICE / ${m.cluster_id}`, title: m.namespace, health: !m.found ? 'unknown' : worstHealth(m.pods.filter((p) => p.attrs.Phase !== 'Succeeded').map((p) => p.health).concat('healthy')), rows: [['cluster_id', m.cluster_id], ['Pods', String(m.pods.length)], ...m.pods.filter((p) => p.health !== 'healthy' && p.attrs.Phase !== 'Succeeded').slice(0, 6).map((p) => [p.name, `${p.attrs.Status} · ${p.attrs.Node}`])], meta: [['스냅샷', m.snap ? 'OK' : '없음']], metrics: [], source: 'LIVE snapshot', note: m.snap && !m.found ? '이 네임스페이스에서 Pod를 찾지 못했습니다(이름 확인 또는 삭제됨).' : '', actions: m.snap ? [navNs(m.snap, m.namespace)] : [] };
    }
    const wl = all.find(({ w, m }) => `${m.key}|${w.id}` === id);
    if (wl) return liveInspector(wl.m.snap, wl.w, { actions: [...new Set(wl.w.refs.pods.map((p) => wl.m.snap.entities[p]?.refs.node).filter(Boolean))].slice(0, 3).map((n) => navNode(wl.m.snap, n)), extraRows: wl.w.refs.pods.slice(0, 6).map((p) => [wl.m.snap.entities[p].name, `${wl.m.snap.entities[p].attrs.Status} · ${rxtx(wl.m.snap.entities[p])}`]) });
    const dp = deps.find((x) => x.id === id);
    if (dp) { const a = agg(dp.pred); return { kicker: 'SERVICE / dependency', title: dp.name, health: dp.ent?.health ?? (a.count ? 'healthy' : 'unknown'), rows: [['Flows (서비스 → 대상)', fmt(a.flows)], ['Drops', fmt(a.drops)], ['연결 수', String(a.count)]], meta: [], metrics: [], source: 'Hubble', note: '공유 의존성 연결선은 서비스 전체 합계입니다.', actions: [] }; }
    return { kicker: 'SERVICE', title: def.name, health: res.overall, rows: Object.values(v).map((x) => [x.label, `${x.value} · ${x.detail}`]), meta: [['members', String(members.length)]], metrics: [], source: 'LIVE snapshots', note: '', actions: [] };
  };

  const kv = (k) => ({ label: v[k].label, value: v[k].value, desc: v[k].detail, cls: hcls(v[k].health), metric: null });
  const signals = [];
  for (const k of ['availability', 'stability', 'connectivity', 'dependency', 'freshness']) if (v[k].health !== 'healthy') signals.push({ health: v[k].health, target: v[k].label, text: `${v[k].value} · ${v[k].detail}` });
  if (res.unresolved.length) signals.push({ health: 'unknown', target: '구성', text: `Pod 없는 네임스페이스: ${res.unresolved.join(', ')}` });
  signals.push({ health: 'unknown', target: 'L7 품질', text: '요청 지연/오류율 계측 없음 → 미관측' });
  if (!signals.some((s) => s.health === 'critical' || s.health === 'degraded')) signals.unshift({ health: res.overall, target: def.name, text: `생체 신호 정상 · 활동량 ${v.activity.value}` });

  return {
    page: 'service', live: true,
    heading: 'Service Health & Traffic Topology',
    subtitle: 'Service quality / vital signs / namespaces grouped by service',
    scopeTag: `SERVICE · ${def.name}`,
    filters: LIVE_FILTERS,
    vitals: { def, ...res },
    stats: ['availability', 'stability', 'connectivity', 'dependency', 'activity', 'freshness'].map(kv),
    graph: { title: '01 / Service live topology', hint: '네임스페이스 영역 = 서비스 구성 · 흐름: Hubble 최근 60초', viewBox: [1160, H], minWidth: 880, zones, nodes: nodes.filter((x) => x.h >= 1), edges: scaleWidths(edges.filter(Boolean)), legend: LIVE_LEGEND },
    defaultSelected: selected ?? 'entry',
    inspect,
    table: { title: '03 / Workloads in service', hint: `${all.length}개`, cols: ['Cluster / Namespace', 'Workload', 'Kind', 'Pods', 'RX/TX Mb/s', 'CPU', 'Memory'], rows: all.slice(0, 60).map(({ w, m }) => ({ id: `${m.key}|${w.id}`, cells: [{ text: m.key }, { text: w.name }, { text: w.attrs['Workload kind'] }, { text: w.attrs.Pods, cls: hcls(w.health) }, { text: rxtx(w) }, { text: fmt(w.metrics.cpu) }, { text: fmt(w.metrics.memory) }] })) },
    signals: { title: '04 / Vital signals', hint: '실측 기반 · 미관측 포함', cols: ['상태', '대상', '관측 신호'], rows: liveSignals(signals.slice(0, 10)) },
    stamp: `LIVE · 서비스 ${def.name} · ${members.length} namespaces · 클러스터 ${[...new Set(members.map((m) => m.cluster_id))].join(', ')}`,
    footer: '서비스 품질은 관측된 생체 신호로 표시합니다(가중 점수 없음). 박동·호흡 속도는 활동량(flows/s)의 시각화 값이며 실제 BPM이나 요청 수가 아닙니다. 수집되지 않는 L7 지연/오류율은 미관측입니다. 과거 이력은 저장하지 않습니다.',
  };
}
