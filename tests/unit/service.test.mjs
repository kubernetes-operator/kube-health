import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeVitals, ecgPath, breathSeconds, serviceLive } from '../../app/src/views/live/service-live.js';

const now = () => new Date().toISOString();
function snapshot(cid, { podHealth = 'healthy', drops = 0, ready = 2, hubble = true, age = 0, dnsHealth = 'healthy', depHealth = 'healthy' } = {}) {
  const t = new Date(Date.now() - age * 1000).toISOString();
  const pod = (ns, name, health, wl) => ({ cluster_id: cid, id: `pod/${ns}/${name}`, kind: 'Pod', name, namespace: ns, health, observation: 'observed', attrs: { Phase: 'Running', Status: health === 'healthy' ? 'Running' : health === 'critical' ? 'CrashLoopBackOff' : 'NotReady', Node: 'n1', Restarts: 0 }, refs: { node: 'node/n1', workload: `wl/${ns}/Deployment/${wl}`, pvcs: [] }, metrics: { rx: { value: 1, unit: 'Mb/s', observation: 'observed' }, tx: { value: 1, unit: 'Mb/s', observation: 'observed' } } });
  const ents = {
    'pod/shop/web-1': pod('shop', 'web-1', podHealth, 'web'),
    'pod/shop/web-2': pod('shop', 'web-2', 'healthy', 'web'),
    'pod/pay/api-1': pod('pay', 'api-1', 'healthy', 'api'),
    'pod/other/db-1': pod('other', 'db-1', depHealth, 'db'),
    'wl/shop/Deployment/web': { kind: 'Workload', id: 'wl/shop/Deployment/web', name: 'web', namespace: 'shop', health: podHealth === 'critical' ? 'degraded' : 'healthy', attrs: { 'Workload kind': 'Deployment', Pods: '2/2 ready' }, refs: { pods: ['pod/shop/web-1', 'pod/shop/web-2'] }, metrics: { rx: { value: 2, unit: 'Mb/s', observation: 'observed' }, tx: { value: 2, unit: 'Mb/s', observation: 'observed' } } },
    'wl/pay/Deployment/api': { kind: 'Workload', id: 'wl/pay/Deployment/api', name: 'api', namespace: 'pay', health: 'healthy', attrs: { 'Workload kind': 'Deployment', Pods: '1/1 ready' }, refs: { pods: ['pod/pay/api-1'] }, metrics: {} },
    'svc/shop/web': { kind: 'Service', id: 'svc/shop/web', name: 'web', namespace: 'shop', health: 'healthy', attrs: { Selector: 'yes', 'Ready endpoints': ready, 'Declared endpoints': 2 }, refs: {} },
    'route/shop/web': { kind: 'HTTPRoute', id: 'route/shop/web', name: 'web', namespace: 'shop', health: 'healthy', attrs: { Hostnames: 'shop.example', Accepted: 'True' }, refs: {} },
    dns: { kind: 'Deployment', id: 'dns', name: 'CoreDNS', health: dnsHealth, attrs: {}, refs: { pods: ['pod/kube-system/coredns-1'] }, metrics: {} },
    'pod/kube-system/coredns-1': pod('kube-system', 'coredns-1', 'healthy', 'coredns'),
    world: { kind: 'External', id: 'world', name: 'World', health: 'healthy', attrs: {}, refs: {}, metrics: {} },
    'kube-apiserver': { kind: 'External', id: 'kube-apiserver', name: 'kube-apiserver', health: 'healthy', attrs: {}, refs: {}, metrics: {} },
  };
  const fe = (a, b, f, d = 0) => ({ id: `flow/${a}|${b}`, source_id: a, destination_id: b, evidence: 'observed', observation: 'observed', kind: 'internal', health: d ? 'degraded' : 'healthy', metrics: { flows: { value: f, unit: 'flows/s', observation: 'observed' }, ...(d ? { drops: { value: d, unit: 'flows/s', observation: 'observed' } } : {}) }, dropReasons: d ? ['POLICY_DENIED×3'] : [] });
  const edges = hubble ? Object.fromEntries([
    fe('world', 'pod/shop/web-1', 10), fe('pod/shop/web-1', 'pod/pay/api-1', 5, drops), fe('pod/shop/web-2', 'pod/kube-system/coredns-1', 2),
    fe('pod/pay/api-1', 'pod/other/db-1', 1),
  ].map((e) => [e.id, e])) : {};
  return { live: true, generated_at: t, hub: { received_at: t }, cluster: { cluster_id: cid, observed_at: t, sources: { hubble: { ok: hubble } } }, entities: ents, edges };
}
const def = { id: 'shop', name: '쇼핑몰', members: [{ cluster_id: 'c1', namespace: 'shop' }, { cluster_id: 'c1', namespace: 'pay' }] };

test('healthy service: all vitals healthy, activity counts only inflow from outside the service', () => {
  const r = computeVitals(def, { c1: snapshot('c1') });
  assert.equal(r.overall, 'healthy');
  assert.equal(r.vitals.availability.value, '2/2');
  assert.equal(r.vitals.activity.flows, 10); // world → shop only; shop → pay is internal to the service
  assert.equal(r.vitals.connectivity.value, 'drop 0%');
});

test('failures dominate: endpoint 0 → critical; crashloop → stability; drops >5% → connectivity critical', () => {
  assert.equal(computeVitals(def, { c1: snapshot('c1', { ready: 0 }) }).vitals.availability.health, 'critical');
  const r = computeVitals(def, { c1: snapshot('c1', { podHealth: 'critical' }) });
  assert.equal(r.vitals.stability.health, 'degraded');
  const d = computeVitals(def, { c1: snapshot('c1', { drops: 2 }) });
  assert.equal(d.vitals.connectivity.health, 'critical');
  assert.equal(d.overall, 'critical');
  assert.match(d.vitals.connectivity.detail, /POLICY_DENIED/);
});

test('dependency failures are capped at degraded (shared/external)', () => {
  const r = computeVitals(def, { c1: snapshot('c1', { dnsHealth: 'critical', depHealth: 'critical' }) });
  assert.equal(r.vitals.dependency.health, 'degraded');
  assert.equal(r.overall, 'degraded');
});

test('unknown is never healthy: missing snapshot, stale data, no Hubble', () => {
  assert.equal(computeVitals(def, {}).overall, 'unknown');
  assert.equal(computeVitals(def, { c1: snapshot('c1', { age: 300 }) }).overall, 'unknown');
  const nh = computeVitals(def, { c1: snapshot('c1', { hubble: false }) });
  assert.equal(nh.vitals.connectivity.value, '미관측');
  assert.equal(nh.vitals.activity.flows, null);
});

test('namespace that does not exist is reported, not silently healthy', () => {
  const r = computeVitals({ ...def, members: [...def.members, { cluster_id: 'c1', namespace: 'ghost' }] }, { c1: snapshot('c1') });
  assert.deepEqual(r.unresolved, ['c1/ghost']);
});

test('ECG: deterministic, beats scale with activity (capped), unknown = flat, critical flattens', () => {
  assert.equal(ecgPath('healthy', 10).d, ecgPath('healthy', 10).d);
  assert.ok(ecgPath('healthy', 1000).beats > ecgPath('healthy', 0).beats);
  assert.ok(ecgPath('healthy', 1e9).beats <= 9);
  assert.equal(ecgPath('unknown', 50).beats, 0);
  assert.ok(ecgPath('critical', 50).d.split('l').length < ecgPath('healthy', 50).d.split('l').length);
  assert.ok(breathSeconds(1000) < breathSeconds(0));
});

test('service view: 6 vital KPIs, zones per member, edges resolve, no "undefined"', () => {
  const vm = serviceLive(def, { c1: snapshot('c1', { drops: 1 }) });
  assert.equal(vm.stats.length, 6);
  const ids = new Set(vm.graph.nodes.map((n) => n.id));
  assert.ok(ids.has('zone:c1/shop') && ids.has('zone:c1/pay'));
  for (const e of vm.graph.edges) assert.ok(ids.has(e.a) && ids.has(e.b), e.id);
  for (const n of vm.graph.nodes) for (const [, v] of vm.inspect(n.id).rows) assert.ok(!String(v).includes('undefined'));
  assert.ok(vm.signals.rows.some((r) => r.cells[1].text === 'L7 품질'));
});
