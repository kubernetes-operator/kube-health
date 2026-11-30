// Collector + LIVE views tested against synthetic stub sources (no real cluster data in the repo).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { collect } from '../../app/server/collector.mjs';
import { decode, encVarintField, encBytesField } from '../../app/server/protobuf.mjs';
import { parseFlow } from '../../app/server/hubble.mjs';
import { toContract } from '../../app/src/adapters/contract.js';
import { validate } from '../lib/mini-schema.mjs';
import { clusterLive } from '../../app/src/views/live/cluster-live.js';
import { namespaceLive } from '../../app/src/views/live/namespace-live.js';
import { nodeLive, nodeIds } from '../../app/src/views/live/node-live.js';
import { fleetView } from '../../app/src/views/fleet-view.js';

const schema = JSON.parse(fs.readFileSync(new URL('../../contracts/topology.schema.json', import.meta.url)));
const ready = (s = 'True') => [{ type: 'Ready', status: s }];
const node = (name, role, ip, readyS = 'True') => ({ metadata: { name, uid: 'u-' + name, labels: role ? { ['node-role.kubernetes.io/' + role]: '' } : {} }, spec: {}, status: { conditions: ready(readyS), addresses: [{ type: 'InternalIP', address: ip }], nodeInfo: { kubeletVersion: 'v1.34.0' } } });
const pod = (ns, name, nodeName, ip, o = {}) => ({
  metadata: { namespace: ns, name, uid: 'u-' + name, ownerReferences: o.owner ? [o.owner] : [] },
  spec: { nodeName, hostNetwork: !!o.hostNetwork, volumes: o.pvc ? [{ persistentVolumeClaim: { claimName: o.pvc } }] : [] },
  status: { phase: o.phase ?? 'Running', podIP: ip, conditions: ready(o.ready ?? 'True'), containerStatuses: [{ restartCount: o.restarts ?? 0, state: o.waiting ? { waiting: { reason: o.waiting } } : { running: {} } }] },
});
const rs = (n) => ({ kind: 'ReplicaSet', name: n + '-7d9f8c6b5' });

const K8S = {
  '/api/v1/nodes': [node('cp-1', 'control-plane', '10.0.0.1'), node('wk-1', null, '10.0.0.11'), node('wk-2', null, '10.0.0.12', 'False')],
  '/api/v1/pods': [
    pod('kube-system', 'coredns-7d9f8c6b5-aaaaa', 'wk-1', '10.1.0.2', { owner: rs('coredns') }),
    pod('kube-system', 'coredns-7d9f8c6b5-bbbbb', 'wk-2', '10.1.0.3', { owner: rs('coredns') }),
    pod('shop', 'web-7d9f8c6b5-ccccc', 'wk-1', '10.1.0.10', { owner: rs('web'), pvc: 'data' }),
    pod('shop', 'api-7d9f8c6b5-ddddd', 'wk-2', '10.1.0.11', { owner: rs('api'), waiting: 'CrashLoopBackOff', ready: 'False' }),
    pod('kube-system', 'kube-proxy-eeeee', 'wk-1', '10.0.0.11', { owner: { kind: 'DaemonSet', name: 'kube-proxy' }, hostNetwork: true }),
  ],
  '/api/v1/services': [{ metadata: { namespace: 'shop', name: 'web', uid: 'u-svc-web' }, spec: { type: 'ClusterIP', selector: { app: 'web' }, ports: [{ port: 80, protocol: 'TCP' }] }, status: {} }],
  '/apis/discovery.k8s.io/v1/endpointslices': [{ metadata: { namespace: 'shop', name: 'web-x', labels: { 'kubernetes.io/service-name': 'web' } }, endpoints: [{ conditions: { ready: true }, targetRef: { kind: 'Pod', name: 'web-7d9f8c6b5-ccccc' } }] }],
  '/api/v1/persistentvolumeclaims': [{ metadata: { namespace: 'shop', name: 'data', uid: 'u-pvc' }, spec: { storageClassName: 'nfs', volumeName: 'pv-1', accessModes: ['ReadWriteMany'], resources: { requests: { storage: '1Gi' } } }, status: { phase: 'Bound' } }],
  '/api/v1/persistentvolumes': [{ metadata: { name: 'pv-1', uid: 'u-pv' }, spec: { storageClassName: 'nfs', capacity: { storage: '1Gi' }, csi: { driver: 'nfs.csi.k8s.io' } }, status: { phase: 'Bound' } }],
  '/apis/storage.k8s.io/v1/storageclasses': [{ metadata: { name: 'nfs', uid: 'u-sc' }, provisioner: 'nfs.csi.k8s.io' }],
  '/apis/gateway.networking.k8s.io/v1/gateways': [],
  '/apis/gateway.networking.k8s.io/v1/httproutes': [],
  '/api/v1/namespaces': [{ metadata: { name: 'kube-system' } }, { metadata: { name: 'shop' } }],
  '/apis/cilium.io/v2/ciliumnodes': [],
};
const get = async (p) => {
  if (p.startsWith('/apis/coordination.k8s.io')) return { spec: { holderIdentity: 'cp-1_abc' } };
  if (p === '/version') return { major: '1', minor: '34' };
  if (!(p in K8S)) throw new Error('404 ' + p);
  return { items: K8S[p] };
};
const PROM = {
  dnsQps: [{ labels: {}, value: 12.5 }],
  podRx: [{ labels: { namespace: 'shop', pod: 'web-7d9f8c6b5-ccccc' }, value: 125000 }, { labels: { namespace: 'kube-system', pod: 'kube-proxy-eeeee' }, value: 9e6 }],
  pvcUsed: [{ labels: { namespace: 'shop', persistentvolumeclaim: 'data' }, value: 2 * 1073741824 }],
  nodeCpu: [{ labels: { instance: '10.0.0.11:9100' }, value: 0.25 }],
  apiRps: [{ labels: { instance: '10.0.0.1:6443' }, value: 9 }],
};
const query = async (q) => {
  if (q.includes('coredns_dns_requests_total')) return PROM.dnsQps;
  if (q.includes('container_network_receive')) return PROM.podRx;
  if (q.includes('kubelet_volume_stats_used')) return PROM.pvcUsed;
  if (q.includes('node_cpu_seconds_total')) return PROM.nodeCpu;
  if (q.startsWith('sum by (instance)(rate(apiserver_request_total[5m]))')) return PROM.apiRps;
  return [];
};
const hubble = {
  snapshot: () => ({
    span: 60,
    status: { connected: true },
    nodes: new Map([['wk-1', { f: 120, d: 6, reasons: new Map([[133, 6]]) }]]),
    edges: new Map([
      ['pod/shop/web-7d9f8c6b5-ccccc|pod/kube-system/coredns-7d9f8c6b5-aaaaa', { f: 60, d: 0, ports: new Map([['UDP/53', 60]]), reasons: new Map() }],
      ['pod/shop/web-7d9f8c6b5-ccccc|reserved:world', { f: 30, d: 0, ports: new Map([['TCP/443', 30]]), reasons: new Map() }],
      ['pod/shop/web-7d9f8c6b5-ccccc|pod/shop/api-7d9f8c6b5-ddddd', { f: 12, d: 12, ports: new Map([['TCP/8080', 24]]), reasons: new Map([[133, 12]]) }],
      ['nodeip:10.0.0.12|pod/shop/web-7d9f8c6b5-ccccc', { f: 6, d: 0, ports: new Map([['TCP/80', 6]]), reasons: new Map() }],
    ]),
  }),
};

const snap = await collect({ get, query, hubble, clusterId: 'test', clusterName: 'Test cluster' });

test('live snapshot conforms to the wire contract', () => {
  assert.deepEqual(validate(schema, toContract(snap)), []);
  assert.equal(snap.demo, false);
});

test('health: NotReady node critical, CrashLoopBackOff pod critical, missing etcd not_observed', () => {
  assert.equal(snap.entities['node/wk-2'].health, 'critical');
  assert.equal(snap.entities['pod/shop/api-7d9f8c6b5-ddddd'].health, 'critical');
  assert.equal(snap.entities.etcd.observation, 'not_observed');
  assert.equal(snap.entities.etcd.health, 'unknown');
  assert.equal(snap.cluster.health, 'critical');
});

test('unobserved metrics stay null (never 0); hostNetwork pod bytes not attributed', () => {
  assert.equal(snap.entities['pod/shop/api-7d9f8c6b5-ddddd'].metrics.rx.value, null);
  assert.equal(snap.entities['pod/shop/api-7d9f8c6b5-ddddd'].metrics.rx.observation, 'not_observed');
  const kp = snap.entities['pod/kube-system/kube-proxy-eeeee'].metrics.rx;
  assert.equal(kp.value, null);
  assert.equal(kp.observation, 'not_supported');
  assert.equal(snap.entities['pod/shop/web-7d9f8c6b5-ccccc'].metrics.rx.value, 1); // 125000 B/s → 1 Mb/s
});

test('flows: rates per second, kinds classified, drops make edge critical, node IP resolved', () => {
  const dns = snap.edges['flow/pod/shop/web-7d9f8c6b5-ccccc|pod/kube-system/coredns-7d9f8c6b5-aaaaa'];
  assert.equal(dns.kind, 'dns');
  assert.equal(dns.metrics.flows.value, 1);
  assert.equal(dns.metrics.flows.unit, 'flows/s');
  assert.equal(snap.edges['flow/pod/shop/web-7d9f8c6b5-ccccc|world'].kind, 'egress');
  assert.equal(snap.edges['flow/pod/shop/web-7d9f8c6b5-ccccc|pod/shop/api-7d9f8c6b5-ddddd'].health, 'critical');
  assert.ok(snap.edges['flow/node/wk-2|pod/shop/web-7d9f8c6b5-ccccc'], 'remote-node IP resolved to node');
});

test('leases, NFS shared usage flag, declared storage edges', () => {
  assert.equal(snap.cluster.leaders.scheduler, 'node/cp-1');
  assert.equal(snap.entities['node/cp-1'].attrs['Scheduler lease'], 'LEADER');
  assert.match(snap.entities['pvc/shop/data'].attrs['Usage scope'], /^shared-fs/);
  assert.equal(snap.edges['mount/pod/shop/web-7d9f8c6b5-ccccc|pvc/shop/data'].evidence, 'declared');
});

test('source failure → not_observed, never healthy-by-default', async () => {
  const s2 = await collect({ get, query: async () => { throw new Error('down'); }, hubble: null, clusterId: 't2', clusterName: 'x' });
  assert.equal(s2.cluster.sources.prometheus.ok, false);
  assert.equal(s2.entities.dns.metrics.queries.observation, 'not_observed');
  assert.equal(s2.entities['node/wk-1'].metrics.cpu.value, null);
  assert.ok(s2.signals.some((x) => x.target === 'source:prometheus'));
  assert.equal(Object.values(s2.edges).filter((e) => e.evidence === 'observed').length, 0, 'no flows without Hubble');
});

test('LIVE views build for every node and namespace, endpoints resolve, no "undefined"', () => {
  const vms = [clusterLive(snap), namespaceLive(snap, 'shop'), namespaceLive(snap, 'kube-system'), ...nodeIds(snap).map((n) => nodeLive(snap, n.id))];
  for (const vm of vms) {
    assert.equal(vm.stats.length, 6);
    const ids = new Set(vm.graph.nodes.map((n) => n.id));
    assert.equal(ids.size, vm.graph.nodes.length, 'unique ids ' + vm.page);
    for (const e of vm.graph.edges) assert.ok(ids.has(e.a) && ids.has(e.b), `${vm.page} edge ${e.id} ${e.a}->${e.b}`);
    for (const n of vm.graph.nodes) { const ins = vm.inspect(n.id); for (const [, v] of ins.rows) assert.ok(!String(v).includes('undefined'), `${vm.page}/${n.id}`); }
    for (const s of vm.stats) assert.ok(!String(s.value).includes('undefined'));
  }
});

test('LIVE cluster KPIs: L7 p95 and etcd shown as not observed, flows not labelled RPS', () => {
  const vm = clusterLive(snap);
  const v = Object.fromEntries(vm.stats.map((s) => [s.label, s.value]));
  assert.equal(v['Service p95'], '미관측');
  assert.equal(v['etcd WAL p99'], '미관측');
  assert.equal(v['DNS load'], '12.5 QPS');
  assert.ok(!vm.graph.edges.some((e) => /RPS/.test(e.label)), 'no RPS labels on flow edges');
});

test('fleet mixes LIVE and DEMO cards with explicit labels', () => {
  const vm = fleetView([snap], {});
  assert.match(vm.fleet.cards[0].kicker, /LIVE/);
});

test('protobuf: Hubble flow decoding (synthetic message)', () => {
  const str = (f, s) => encBytesField(f, Buffer.from(s));
  const ep = (ns, podName) => Buffer.concat([encVarintField(2, 1234), str(3, ns), str(5, podName)]);
  const tcp = encBytesField(1, Buffer.concat([encVarintField(1, 40000), encVarintField(2, 443)]));
  const flow = Buffer.concat([encBytesField(1, encVarintField(1, 1700000000)), encVarintField(2, 2), encBytesField(6, tcp), encBytesField(8, ep('a', 'p1')), encBytesField(9, ep('b', 'p2')), str(11, 'wk-1'), encVarintField(22, 2), encVarintField(25, 133)]);
  const f = parseFlow(flow);
  assert.equal(f.verdict, 'DROPPED');
  assert.equal(f.dropReason, 133);
  assert.equal(f.src.namespace, 'a'); assert.equal(f.dst.pod, 'p2');
  assert.equal(f.proto, 'TCP'); assert.equal(f.dport, 443);
  assert.equal(f.direction, 'EGRESS'); assert.equal(f.node, 'wk-1');
  assert.ok(decode(flow)[1]);
});
