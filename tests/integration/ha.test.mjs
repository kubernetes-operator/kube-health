// Two hub replicas (real processes) sharing one state store, talking over the authenticated peer channel.
// Test-only credentials are random per run, held in memory only, never written or printed.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeCluster } from '../lib/fake-cluster.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SERVER = path.join(ROOT, 'app/server/server.mjs');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-ha-'));
const ADMIN_PW = crypto.randomBytes(18).toString('base64url');
const SESSION_KEY = crypto.randomBytes(32).toString('base64url');
const procs = [];
let fake, A, B;

const port = () => 20000 + Math.floor(Math.random() * 20000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) { const t = Date.now(); for (;;) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } if (Date.now() - t > ms) throw new Error('timeout'); await sleep(150); } }

function startHub(name, httpPort, peerPort, otherPeerPort) {
  const p = spawn(process.execPath, [SERVER], { env: {
    PATH: process.env.PATH, MODE: 'hub', PORT: String(httpPort), PEER_PORT: String(peerPort), PEERS: `127.0.0.1:${otherPeerPort}`, POD_NAME: name,
    HUBBLE_ADDR: '', COLLECT_INTERVAL: '1', COOKIE_SECURE: 'false', CLUSTER_ID: 'hubc', K8S_API: fake.url, PROM_URL: fake.url + '/prom',
    STATE_FILE: path.join(tmp, 'state.json'), STATE_REFRESH_SECONDS: '1', ADMIN_PASSWORD: ADMIN_PW, SESSION_KEY, TRUST_PROXY: 'true',
  }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  procs.push(p);
  return { base: `http://127.0.0.1:${httpPort}`, peer: `http://127.0.0.1:${peerPort}`, log: () => out };
}

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, p, body, { headers = {} } = {}) {
    const r = await fetch(this.base + p, { method, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(method !== 'GET' ? { 'x-kh-csrf': '1' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    let data = null; try { data = await r.json(); } catch { /* */ }
    return { status: r.status, data };
  }
}

before(async () => {
  fake = await startFakeCluster('hubside');
  const [ha, hb, pa, pb] = [port(), port(), port(), port()];
  A = startHub('hub-a', ha, pa, pb);
  await waitFor(async () => (await fetch(A.base + '/readyz')).ok); // A bootstraps the admin first
  B = startHub('hub-b', hb, pb, pa);
  await waitFor(async () => (await fetch(B.base + '/readyz')).ok);
});
after(() => { for (const p of procs) p.kill(); fake?.server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('one bootstrap admin across replicas; a session issued by A is valid on B (shared key, stateless cookie)', async () => {
  const c = new Client(A.base);
  assert.equal((await c.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW })).status, 200);
  const onB = new Client(B.base); onB.cookie = c.cookie;
  const users = await onB.req('GET', '/api/v1/admin/users');
  assert.equal(users.status, 200);
  assert.equal(users.data.filter((u) => u.username === 'admin').length, 1);
});

test('state written through A is visible on B within the refresh interval (users, revoked by disable)', async () => {
  const a = new Client(A.base); await a.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  const vpw = crypto.randomBytes(12).toString('base64url');
  assert.equal((await a.req('POST', '/api/v1/admin/users', { username: 'viewer-ha', password: vpw, role: 'viewer' })).status, 201);
  const v = new Client(B.base);
  await waitFor(async () => (await v.req('POST', '/api/v1/auth/login', { username: 'viewer-ha', password: vpw })).status === 200, 5000);
  assert.equal((await v.req('GET', '/api/v1/clusters')).status, 200);
  await a.req('PATCH', '/api/v1/admin/users/viewer-ha', { disabled: true });
  await waitFor(async () => (await v.req('GET', '/api/v1/clusters')).status === 401, 5000); // B sees the disable
  // concurrent writes from both replicas are all kept (CAS)
  const b = new Client(B.base); b.cookie = a.cookie;
  await Promise.all([1, 2, 3, 4].map((i) => (i % 2 ? a : b).req('POST', '/api/v1/admin/services', { name: 'svc-ha-' + i, members: [{ cluster_id: 'hubc', namespace: 'shop' }] })));
  await waitFor(async () => (await a.req('GET', '/api/v1/services')).data.filter((s) => s.name.startsWith('svc-ha-')).length === 4, 5000);
});

test('an agent push that lands on A is served by B (snapshot replication)', async () => {
  const a = new Client(A.base); await a.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  const reg = await a.req('POST', '/api/v1/admin/clusters', { cluster_id: 'edge-ha', name: 'Edge HA' });
  assert.equal(reg.status, 201);
  const b = new Client(B.base); b.cookie = a.cookie;
  await waitFor(async () => (await b.req('GET', '/api/v1/clusters')).data.some((c) => c.cluster_id === 'edge-ha'), 5000); // registry reached B
  const snap = { cluster: { cluster_id: 'edge-ha', name: 'x', health: 'healthy', totals: { nodes: 1, pods: 1 }, sources: {} }, entities: { n: { id: 'n', kind: 'Node' } }, edges: {} };
  assert.equal((await fetch(A.base + '/api/v1/ingest', { method: 'POST', headers: { authorization: 'Bearer ' + reg.data.token, 'content-type': 'application/json' }, body: JSON.stringify(snap) })).status, 202);
  const got = await waitFor(async () => { const r = await b.req('GET', '/api/v1/snapshot?cluster=edge-ha'); return r.status === 200 && r.data; }, 5000);
  assert.equal(got.cluster.cluster_id, 'edge-ha');
  assert.equal(got.cluster.name, 'Edge HA');
});

test('login lockout is shared: 5 failures on A lock the same user on B', async () => {
  const a = new Client(A.base);
  for (let i = 0; i < 5; i++) await a.req('POST', '/api/v1/auth/login', { username: 'locked-user', password: 'wrong-password-' + i }, { headers: { 'x-forwarded-for': '198.51.100.' + i } });
  await sleep(300);
  const r = await new Client(B.base).req('POST', '/api/v1/auth/login', { username: 'locked-user', password: 'whatever-123' }, { headers: { 'x-forwarded-for': '203.0.113.9' } });
  assert.equal(r.status, 429);
});

test('peer channel rejects unsigned / tampered requests; HA status is reported', async () => {
  assert.equal((await fetch(A.peer + '/peer/v1/snapshots')).status, 401);
  assert.equal((await fetch(A.peer + '/peer/v1/snapshots', { headers: { 'x-kh-peer': `${Math.floor(Date.now() / 1000)}.AAAA` } })).status, 401);
  const a = new Client(A.base); await a.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  const sys = await a.req('GET', '/api/v1/admin/system');
  assert.equal(sys.data.ha.pod, 'hub-a');
  assert.equal(sys.data.ha.peers.enabled, true);
  assert.equal(sys.data.ha.peers.peers.length, 1);
  assert.equal(sys.data.ha.peers.peers[0].ok, true);
  assert.equal(sys.data.ha.leaderElection.enabled, false); // no Kubernetes Lease outside a cluster → each replica collects
});
