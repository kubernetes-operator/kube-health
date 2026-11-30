import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMockAdapter } from '../../app/src/adapters/mock/mock-adapter.js';
import { SCENARIOS } from '../../app/src/adapters/mock/scenarios.js';
import { clusterView } from '../../app/src/views/cluster-view.js';
import { namespaceView } from '../../app/src/views/namespace-view.js';
import { nodeView, NODE_IDS } from '../../app/src/views/node-view.js';
import { fleetView } from '../../app/src/views/fleet-view.js';

const adapter = createMockAdapter();
const snap = (sc, cid = 'prod-a') => adapter.getSnapshot(cid, sc);

function allViews(s) {
  return [clusterView(s), ...['web', 'api', 'kube-system'].map((n) => namespaceView(s, n)), ...NODE_IDS.map((id) => nodeView(s, id))];
}

test('every view × scenario builds, and every node id has an inspector', () => {
  for (const sc of SCENARIOS) {
    for (const vm of allViews(snap(sc.id))) {
      assert.equal(vm.stats.length, 6, vm.page + ' 6 KPI tiles');
      const ids = vm.graph.nodes.map((n) => n.id);
      assert.equal(new Set(ids).size, ids.length, 'unique node ids ' + vm.page);
      for (const id of ids) {
        const ins = vm.inspect(id);
        assert.ok(ins.title && ins.rows, `${vm.page}/${sc.id}/${id}`);
        for (const [, v] of ins.rows) assert.ok(v !== undefined && !String(v).includes('undefined'), `${vm.page}/${id} row value`);
      }
      for (const e of vm.graph.edges) {
        assert.ok(vm.graph.nodes.some((n) => n.id === e.a) && vm.graph.nodes.some((n) => n.id === e.b), `${vm.page} edge ${e.id} endpoints drawn (${e.a}→${e.b})`);
        assert.ok(!String(e.label).includes('undefined'));
      }
    }
  }
});

test('A01: cluster view keeps the v0.1 structure (23 nodes, 27 edges, 6 zones, viewBox)', () => {
  const vm = clusterView(snap('normal'));
  assert.equal(vm.graph.nodes.length, 23);
  assert.equal(vm.graph.edges.length, 27);
  assert.equal(vm.graph.zones.length, 6);
  assert.deepEqual(vm.graph.viewBox, [1240, 750]);
  assert.deepEqual(vm.stats.map((s) => s.value), ['정상', '790 RPS', '42 ms', '0.2%', '480 QPS', '4 ms']);
});

test('A07: cni scenario changes KPI, edges, inspector and tables consistently', () => {
  const vm = clusterView(snap('cni'));
  assert.deepEqual(vm.stats.map((s) => s.value), ['장애', '510 RPS', '185 ms', '28%', '260 QPS', '4 ms']);
  assert.equal(vm.graph.nodes.find((n) => n.id === 'cni2').status, 'bad');
  assert.equal(vm.graph.edges.find((e) => e.id === 'svc-web-nginx-02').state, 'bad');
  assert.equal(vm.graph.edges.find((e) => e.id === 'svc-web-nginx-02').label, '0 RPS / drop');
  assert.equal(vm.inspect('cni2').rows.find((r) => r[0] === 'Policy / datapath drop')[1], '28%');
  assert.deepEqual(vm.table.rows[1].cells.map((c) => c.text), ['web / nginx-02', '0/1', '0', 'N/A', 'N/A', 'N/A']);
});

test('A08: storage scenario is flagged as unsupported on the cluster screen', () => {
  assert.ok(clusterView(snap('storage')).banner);
  assert.equal(clusterView(snap('normal')).banner, null);
});

test('A11: logical relations are static (no particles); inferred paths are not animated', () => {
  for (const vm of allViews(snap('normal'))) {
    for (const e of vm.graph.edges) {
      if (e.style === 'logical') assert.equal(e.animate, false, `${vm.page} ${e.id}`);
      if (e.evidence === 'inferred') assert.equal(e.animate, false, `${vm.page} ${e.id}`);
    }
  }
});

test('line width scales only within same category and unit', () => {
  const vm = clusterView(snap('normal'));
  const w = (id) => vm.graph.edges.find((e) => e.id === id).width;
  assert.equal(w('gateway-svc-web+gateway-svc-api'), 5); // max of ingress RPS group
  assert.equal(w('svcvip-gateway'), 5); // max of ingress Mb/s group (separate scale)
  assert.ok(w('svc-web-nginx-01') < 5 && w('svc-web-nginx-01') > w('svc-api-backend-01'));
});

test('VIP scenario: downstream ingress is "off" (observed 0), not missing', () => {
  const vm = clusterView(snap('vip'));
  const e = vm.graph.edges.find((x) => x.id === 'svc-web-nginx-01');
  assert.equal(e.state, 'off');
  assert.equal(e.animate, false);
  assert.equal(vm.stats[2].value, 'N/A');
});

test('no evidence → no path: Worker-01 pod has no observed egress edge', () => {
  const vm = nodeView(snap('normal'), 'w1');
  assert.ok(!vm.graph.edges.some((e) => e.id === 'cni-external'));
  assert.equal(vm.graph.nodes.find((n) => n.id === 'external').health, 'unknown');
});

test('A04: worker and control-plane nodes produce different topologies with independent health', () => {
  const w = nodeView(snap('etcd'), 'w2');
  const cp = nodeView(snap('etcd'), 'cp1');
  assert.ok(w.graph.nodes.some((n) => n.id === 'cni'));
  assert.ok(cp.graph.nodes.some((n) => n.id === 'etcd'));
  assert.equal(w.stats[1].value, '정상');
  assert.equal(cp.stats.find((s) => s.label === 'Raft role').value, 'LEADER');
  assert.equal(nodeView(snap('etcd'), 'cp2').stats.find((s) => s.label === 'Raft role').value, 'FOLLOWER');
});

test('A03: namespaces show their own pods and shared dependencies', () => {
  const web = namespaceView(snap('normal'), 'web');
  const api = namespaceView(snap('normal'), 'api');
  assert.ok(web.graph.nodes.some((n) => n.id === 'nginx-01') && web.graph.nodes.some((n) => n.id === 'pvc'));
  assert.ok(api.graph.nodes.some((n) => n.id === 'backend-01') && !api.graph.nodes.some((n) => n.id === 'pvc'));
  assert.ok(api.graph.nodes.some((n) => n.id === 'nostorage'));
  const sys = namespaceView(snap('normal'), 'kube-system');
  assert.ok(sys.graph.nodes.some((n) => n.id === 'upstream'));
  assert.equal(sys.graph.edges.find((e) => e.id === 'dns-upstream').animate, false);
});

test('A05: navigation actions keep cluster_id', () => {
  const s = snap('normal', 'dev-c');
  const ns = namespaceView(s, 'web');
  const act = ns.inspect('nginx-02').actions[0];
  assert.deepEqual(act.route, { page: 'node', cluster: 'dev-c', node: 'w2' });
  const back = nodeView(s, 'w2').inspect('nginx-02').actions[0];
  assert.deepEqual(back.route, { page: 'namespace', cluster: 'dev-c', ns: 'web' });
});

test('fleet counts health per cluster independently, including unknown', () => {
  const vm = fleetView([snap('normal', 'prod-a'), snap('cni', 'prod-b'), snap('stale', 'dev-c')], {});
  const v = Object.fromEntries(vm.stats.map((s) => [s.label, s.value]));
  assert.equal(v.Healthy, '1'); assert.equal(v.Critical, '1'); assert.equal(v.Unknown, '1');
});
