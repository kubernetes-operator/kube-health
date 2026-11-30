// HA building blocks: Lease leader election (fake API with resourceVersion CAS) and state CAS on a shared file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createLeaderElector } from '../../app/server/lease.mjs';
import { createStore } from '../../app/server/store.mjs';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function fakeLeaseApi() {
  let obj = null; let rv = 0; let down = false;
  const api = async (method, p, body) => {
    if (down) throw Object.assign(new Error('unreachable'), { status: 503 });
    if (method === 'GET') { if (!obj) throw Object.assign(new Error('nf'), { status: 404 }); return structuredClone(obj); }
    if (method === 'POST') { if (obj) throw Object.assign(new Error('exists'), { status: 409 }); obj = { ...body, metadata: { ...body.metadata, resourceVersion: String(++rv) } }; return obj; }
    if (method === 'PUT') {
      if (body.metadata.resourceVersion !== String(rv)) throw Object.assign(new Error('conflict'), { status: 409 });
      obj = { ...body, metadata: { ...body.metadata, resourceVersion: String(++rv) } }; return obj;
    }
    throw new Error('unexpected ' + method + p);
  };
  return { api, get: () => obj, setDown: (v) => { down = v; } };
}

test('lease: exactly one leader; release hands over; micro-time format accepted by the API server', async () => {
  const f = fakeLeaseApi();
  const a = createLeaderElector({ api: f.api, ns: 'ns', name: 'l', identity: 'pod-a', durationSec: 1 });
  const b = createLeaderElector({ api: f.api, ns: 'ns', name: 'l', identity: 'pod-b', durationSec: 1 });
  await a.tick(); await b.tick();
  assert.equal(a.isLeader(), true);
  assert.equal(b.isLeader(), false);
  assert.match(f.get().spec.renewTime, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/);
  await a.tick(); await b.tick();
  assert.equal(a.isLeader() && !b.isLeader(), true, 'leader keeps renewing, follower stays follower');
  await a.release();
  assert.equal(f.get().spec.holderIdentity, null);
  await b.tick();
  assert.equal(b.isLeader(), true, 'released lease is taken over on the next tick');
  assert.equal(f.get().spec.leaseTransitions, 1);
});

test('lease: a holder that stops renewing expires (judged on the follower\'s own clock)', async () => {
  const f = fakeLeaseApi();
  const a = createLeaderElector({ api: f.api, ns: 'ns', name: 'l', identity: 'pod-a', durationSec: 1 });
  const b = createLeaderElector({ api: f.api, ns: 'ns', name: 'l', identity: 'pod-b', durationSec: 1 });
  await a.tick(); await b.tick();
  assert.equal(b.isLeader(), false);
  await sleep(1100); // pod-a crashed: no more renewals
  await b.tick();
  assert.equal(b.isLeader(), true);
  assert.equal(f.get().spec.holderIdentity, 'pod-b');
});

test('lease: a leader that cannot reach the API steps down after the lease duration', async () => {
  const f = fakeLeaseApi();
  const a = createLeaderElector({ api: f.api, ns: 'ns', name: 'l', identity: 'pod-a', durationSec: 1 });
  await a.tick();
  assert.equal(a.isLeader(), true);
  f.setDown(true);
  await a.tick();
  assert.equal(a.isLeader(), true, 'a single failed renew is tolerated');
  await sleep(1100);
  await a.tick();
  assert.equal(a.isLeader(), false);
  assert.match(a.status().lastError, /unreachable/);
});

test('store: concurrent writers on shared state lose no updates (CAS + re-apply), and see each other on refresh', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ha-'));
  const file = path.join(dir, 'state.json');
  try {
    const s1 = createStore({ file, refreshMs: 0 });
    const s2 = createStore({ file, refreshMs: 0 });
    await s1.load(); await s2.load();
    await Promise.all(Array.from({ length: 10 }, (_, i) => (i % 2 ? s1 : s2).update((st) => { st.audit.push({ action: 'n' + i }); })));
    await s1.refresh(); await s2.refresh();
    assert.equal(s1.get().audit.length, 10);
    assert.deepEqual(s1.get().audit.map((a) => a.action).sort(), s2.get().audit.map((a) => a.action).sort());
    assert.ok(s1.status().conflicts + s2.status().conflicts > 0, 'conflicts actually happened and were retried');
    // a mutation that throws leaves the in-memory state untouched
    await assert.rejects(s1.update((st) => { st.users.push({ username: 'x' }); throw Object.assign(new Error('nope'), { status: 409 }); }));
    assert.equal(s1.get().users.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
