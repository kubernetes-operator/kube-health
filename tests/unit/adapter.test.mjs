import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createMockAdapter } from '../../app/src/adapters/mock/mock-adapter.js';
import { SCENARIOS } from '../../app/src/adapters/mock/scenarios.js';
import { toContract } from '../../app/src/adapters/contract.js';
import { validate } from '../lib/mini-schema.mjs';

const adapter = createMockAdapter();
const schema = JSON.parse(fs.readFileSync(new URL('../../contracts/topology.schema.json', import.meta.url)));
const fixture = JSON.parse(fs.readFileSync(new URL('../../fixtures/topology.example.json', import.meta.url)));

test('mini-schema validator accepts the shipped example fixture (validator sanity)', () => {
  assert.deepEqual(validate(schema, fixture), []);
});

test('every cluster × scenario snapshot conforms to contracts/topology.schema.json', () => {
  for (const c of adapter.listClusters()) {
    for (const s of SCENARIOS) {
      const errors = validate(schema, toContract(adapter.getSnapshot(c.cluster_id, s.id)));
      assert.deepEqual(errors, [], `${c.cluster_id}/${s.id}`);
    }
  }
});

test('A14: same names in different clusters never share UID or objects', () => {
  const a = adapter.getSnapshot('prod-a', 'normal');
  const b = adapter.getSnapshot('prod-b', 'normal');
  assert.equal(a.entities.w1.name, b.entities.w1.name);
  assert.notEqual(a.entities.w1.uid, b.entities.w1.uid);
  assert.notEqual(a.entities.w1, b.entities.w1);
  for (const s of [a, b]) {
    for (const e of Object.values(s.entities)) assert.equal(e.cluster_id, s.cluster.cluster_id);
    for (const e of Object.values(s.edges)) {
      assert.equal(e.cluster_id, s.cluster.cluster_id);
      assert.ok(s.entities[e.source_id] && s.entities[e.destination_id], 'edge refs resolve inside own cluster: ' + e.id);
    }
  }
  const uids = (s) => Object.values(s.entities).map((e) => e.uid).filter(Boolean);
  const overlap = uids(a).filter((u) => uids(b).includes(u));
  assert.deepEqual(overlap, []);
});

test('A06: scenarios are isolated per cluster', () => {
  const cni = adapter.getSnapshot('prod-b', 'cni');
  const normal = adapter.getSnapshot('prod-a', 'normal');
  assert.equal(cni.entities.w2.health, 'critical');
  assert.equal(normal.entities.w2.health, 'healthy');
});

test('A07: v0.1 reference numbers reproduced and aggregates consistent', () => {
  const expect = { normal: [790, 480, 'healthy'], cni: [510, 260, 'critical'], dns: [660, 2100, 'degraded'], etcd: [790, 480, 'degraded'], vip: [0, 480, 'critical'] };
  for (const [sc, [rps, dns, health]] of Object.entries(expect)) {
    const s = adapter.getSnapshot('prod-a', sc);
    assert.equal(s.entities.gateway.metrics.requests.value, rps, sc + ' rps');
    assert.equal(s.entities.dns.metrics.queries.value, dns, sc + ' dns');
    assert.equal(s.cluster.health, health, sc + ' health');
    const pods = Object.values(s.entities).filter((e) => e.kind === 'Pod');
    assert.equal(pods.reduce((a, p) => a + p.metrics.requests.value, 0), rps, sc + ' gateway = Σ pods');
    for (const p of pods) assert.equal(s.edges[`${p.refs.service}-${p.id}`].metrics.requests.value, p.metrics.requests.value);
  }
});

test('A12: stale scenario makes health unknown and keeps last values marked stale', () => {
  const s = adapter.getSnapshot('dev-c', 'stale');
  assert.equal(s.cluster.health, 'unknown');
  assert.equal(s.cluster.collector_state, 'disconnected');
  assert.equal(s.entities['nginx-01'].metrics.requests.observation, 'stale');
  assert.equal(s.entities['nginx-01'].health, 'unknown');
});

test('NAS I/O is not observed (never 0, never healthy) unless a probe failure is observed', () => {
  const n = adapter.getSnapshot('prod-a', 'normal').entities.nas;
  assert.equal(n.health, 'unknown');
  assert.equal(n.metrics.io_latency.value, null);
  const st = adapter.getSnapshot('prod-a', 'storage').entities.nas;
  assert.equal(st.health, 'critical');
  assert.equal(st.metrics.io_latency.observation, 'not_observed');
});

test('leaders: scheduler, controller and etcd leaders are separate; apiserver has none', () => {
  const s = adapter.getSnapshot('prod-a', 'normal');
  assert.deepEqual(s.cluster.leaders, { scheduler: 'cp1', controller: 'cp2', etcd: 'et1' });
});

test('StorageClass is a binding relation, never an I/O path; storage edges are declared', () => {
  const s = adapter.getSnapshot('prod-a', 'normal');
  for (const e of Object.values(s.edges).filter((x) => ['storage', 'binding'].includes(x.kind))) {
    assert.equal(e.evidence, 'declared', e.id);
    assert.equal(Object.keys(e.metrics).length, 0, e.id);
  }
});
