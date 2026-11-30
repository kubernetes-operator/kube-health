// Hub + agent + auth integration test with synthetic sources (spawns real server processes).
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
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-it-'));
const ADMIN_PW = crypto.randomBytes(18).toString('base64url');
const SESSION_KEY = crypto.randomBytes(32).toString('base64url');
const procs = [];
let fakeA, fakeB, hub;

const port = () => 20000 + Math.floor(Math.random() * 20000);
function startProc(env) {
  const p = spawn(process.execPath, [SERVER], { env: { PATH: process.env.PATH, HUBBLE_ADDR: '', COLLECT_INTERVAL: '1', COOKIE_SECURE: 'false', ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = ''; p.stdout.on('data', (d) => { out += d; }); p.stderr.on('data', (d) => { out += d; });
  procs.push(p);
  return { p, log: () => out };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) { const t = Date.now(); for (;;) { try { const v = await fn(); if (v) return v; } catch { /* retry */ } if (Date.now() - t > ms) throw new Error('timeout'); await sleep(200); } }

class Client {
  constructor(base) { this.base = base; this.cookie = ''; }
  async req(method, p, body, { csrf = true, headers = {} } = {}) {
    const r = await fetch(this.base + p, { method, headers: { ...(this.cookie ? { cookie: this.cookie } : {}), ...(body ? { 'content-type': 'application/json' } : {}), ...(csrf && method !== 'GET' ? { 'x-kh-csrf': '1' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) this.cookie = sc.split(';')[0].endsWith('=') ? '' : sc.split(';')[0];
    let data = null; try { data = await r.json(); } catch { /* */ }
    return { status: r.status, data, headers: r.headers };
  }
}

before(async () => {
  fakeA = await startFakeCluster('hubside');
  fakeB = await startFakeCluster('edge');
  const hp = port();
  hub = { base: `http://127.0.0.1:${hp}`, ...startProc({ MODE: 'hub', PORT: String(hp), CLUSTER_ID: 'hubc', CLUSTER_NAME: 'Hub cluster', K8S_API: fakeA.url, PROM_URL: fakeA.url + '/prom', STATE_FILE: path.join(tmp, 'state.json'), ADMIN_PASSWORD: ADMIN_PW, SESSION_KEY, TRUST_PROXY: 'true' }) };
  await waitFor(async () => (await fetch(hub.base + '/healthz')).ok);
  await waitFor(async () => (await fetch(hub.base + '/readyz')).ok);
});
after(() => { for (const p of procs) p.kill(); fakeA?.server.close(); fakeB?.server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('unauthenticated: data and admin APIs require login; UI shell is public', async () => {
  const c = new Client(hub.base);
  assert.equal((await c.req('GET', '/api/v1/snapshot')).status, 401);
  assert.equal((await c.req('GET', '/api/v1/admin/users')).status, 401);
  assert.equal((await fetch(hub.base + '/')).status, 200);
  const me = await c.req('GET', '/api/v1/auth/me');
  assert.equal(me.data.user, null);
  assert.equal(me.data.auth.sessionKey, true);
});

test('login: wrong password rejected, CSRF header required, cookie flags', async () => {
  const c = new Client(hub.base);
  assert.equal((await c.req('POST', '/api/v1/auth/login', { username: 'admin', password: 'wrong-password-xx' })).status, 401);
  assert.equal((await c.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW }, { csrf: false })).status, 403);
  const r = await c.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  assert.equal(r.status, 200);
  assert.match(r.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  assert.equal((await c.req('GET', '/api/v1/snapshot?cluster=hubc')).status, 200);
});

test('state file stores only password hashes', () => {
  const raw = fs.readFileSync(path.join(tmp, 'state.json'), 'utf8');
  assert.ok(!raw.includes(ADMIN_PW));
  assert.match(raw, /scrypt\$/);
});

test('roles: viewer can read data but not admin APIs; last admin protected', async () => {
  const admin = new Client(hub.base);
  await admin.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  const vpw = crypto.randomBytes(15).toString('base64url');
  assert.equal((await admin.req('POST', '/api/v1/admin/users', { username: 'viewer1', password: vpw, role: 'viewer' })).status, 201);
  assert.equal((await admin.req('POST', '/api/v1/admin/users', { username: 'short', password: 'abc', role: 'viewer' })).status, 400);
  assert.equal((await admin.req('POST', '/api/v1/admin/users', { username: 'seven', password: 'x'.repeat(7), role: 'viewer' })).status, 400, '7 chars rejected');
  assert.equal((await admin.req('POST', '/api/v1/admin/users', { username: 'eight', password: crypto.randomBytes(6).toString('base64url'), role: 'viewer' })).status, 201, '8 chars accepted');
  assert.equal((await admin.req('PATCH', '/api/v1/admin/users/admin', { role: 'viewer' })).status, 400);
  const v = new Client(hub.base);
  assert.equal((await v.req('POST', '/api/v1/auth/login', { username: 'viewer1', password: vpw })).status, 200);
  assert.equal((await v.req('GET', '/api/v1/clusters')).status, 200);
  assert.equal((await v.req('GET', '/api/v1/admin/users')).status, 403);
  // disabling the viewer invalidates its session
  await admin.req('PATCH', '/api/v1/admin/users/viewer1', { disabled: true });
  assert.equal((await v.req('GET', '/api/v1/clusters')).status, 401);
});

test('agent: register → token once → agent pushes → hub lists cluster with isolated data', async () => {
  const admin = new Client(hub.base);
  await admin.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  const reg = await admin.req('POST', '/api/v1/admin/clusters', { cluster_id: 'edge-1', name: 'Edge 1' });
  assert.equal(reg.status, 201);
  assert.ok(reg.data.token.length >= 40);
  assert.ok(!fs.readFileSync(path.join(tmp, 'state.json'), 'utf8').includes(reg.data.token), 'token stored hashed');
  // wrong token rejected
  assert.equal((await fetch(hub.base + '/api/v1/ingest', { method: 'POST', headers: { authorization: 'Bearer nope', 'content-type': 'application/json' }, body: '{}' })).status, 401);
  const ap = port();
  startProc({ MODE: 'agent', PORT: String(ap), CLUSTER_ID: 'edge-1', K8S_API: fakeB.url, PROM_URL: fakeB.url + '/prom', HUB_URL: hub.base, AGENT_TOKEN: reg.data.token });
  const list = await waitFor(async () => { const r = await admin.req('GET', '/api/v1/clusters'); const e = r.data.find((c) => c.cluster_id === 'edge-1'); return e?.ready ? r.data : null; });
  assert.deepEqual(list.map((c) => c.cluster_id).sort(), ['edge-1', 'hubc']);
  const snap = (await admin.req('GET', '/api/v1/snapshot?cluster=edge-1')).data;
  assert.equal(snap.cluster.cluster_id, 'edge-1');
  assert.equal(snap.cluster.name, 'Edge 1');
  assert.ok(snap.entities['node/edge-wk'] && !snap.entities['node/hubside-wk'], 'no cross-cluster mixing');
  assert.equal(snap.hub.origin, 'agent');
  // agent cannot impersonate another cluster id
  const bad = await fetch(hub.base + '/api/v1/ingest', { method: 'POST', headers: { authorization: 'Bearer ' + reg.data.token, 'content-type': 'application/json' }, body: JSON.stringify({ ...snap, cluster: { ...snap.cluster, cluster_id: 'hubc' } }) });
  assert.equal(bad.status, 409);
  // rotate → old token invalid
  const rot = await admin.req('POST', '/api/v1/admin/clusters/edge-1/rotate');
  assert.equal(rot.status, 200);
  assert.equal((await fetch(hub.base + '/api/v1/ingest', { method: 'POST', headers: { authorization: 'Bearer ' + reg.data.token, 'content-type': 'application/json' }, body: JSON.stringify(snap) })).status, 401);
});

test('settings: IP masking applies to API output; audit log records actions', async () => {
  const admin = new Client(hub.base);
  await admin.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  const before = JSON.stringify((await admin.req('GET', '/api/v1/snapshot?cluster=hubc')).data);
  assert.match(before, /10\.9\.0\.2/);
  await admin.req('PUT', '/api/v1/admin/settings', { maskInternalIps: true });
  const after = JSON.stringify((await admin.req('GET', '/api/v1/snapshot?cluster=hubc')).data);
  assert.ok(!/10\.9\.0\.2/.test(after) && /10\.9\.x\.x/.test(after));
  const audit = (await admin.req('GET', '/api/v1/admin/audit')).data.map((a) => a.action);
  for (const a of ['bootstrap', 'login', 'login.failed', 'user.create', 'cluster.register', 'cluster.rotate', 'settings.update']) assert.ok(audit.includes(a), 'audit ' + a);
});

test('login rate limiting after repeated failures', async () => {
  const c = new Client(hub.base);
  let last;
  for (let i = 0; i < 7; i++) last = await c.req('POST', '/api/v1/auth/login', { username: 'ratelimit-probe', password: 'definitely-wrong-' + i }, { headers: { 'x-forwarded-for': `198.51.100.${i}` } });
  assert.equal(last.status, 429, 'per-user lockout even when the forwarded IP changes');
});

test('services: admin CRUD with validation, viewer can list, audit recorded', async () => {
  const admin = new Client(hub.base);
  await admin.req('POST', '/api/v1/auth/login', { username: 'admin', password: ADMIN_PW });
  assert.equal((await admin.req('POST', '/api/v1/admin/services', { name: '', members: [] })).status, 400);
  assert.equal((await admin.req('POST', '/api/v1/admin/services', { name: 'x', members: [{ cluster_id: 'Bad_ID', namespace: 'app' }] })).status, 400);
  const c = await admin.req('POST', '/api/v1/admin/services', { name: '카페 드 리옹', owner: 'team-a', members: [{ cluster_id: 'hubc', namespace: 'app' }, { cluster_id: 'hubc', namespace: 'app' }, { cluster_id: 'edge-1', namespace: 'app' }] });
  assert.equal(c.status, 201);
  assert.equal(c.data.members.length, 2, 'duplicates removed');
  const id = c.data.id;
  const u = await admin.req('PATCH', `/api/v1/admin/services/${id}`, { members: [{ cluster_id: 'hubc', namespace: 'kube-system' }] });
  assert.equal(u.data.members[0].namespace, 'kube-system');
  const vpw = crypto.randomBytes(15).toString('base64url');
  await admin.req('POST', '/api/v1/admin/users', { username: 'viewer2', password: vpw, role: 'viewer' });
  const v = new Client(hub.base);
  await v.req('POST', '/api/v1/auth/login', { username: 'viewer2', password: vpw });
  assert.equal((await v.req('GET', '/api/v1/services')).data.length, 1);
  assert.equal((await v.req('POST', '/api/v1/admin/services', { name: 'y', members: [{ cluster_id: 'hubc', namespace: 'app' }] })).status, 403);
  assert.equal((await admin.req('DELETE', `/api/v1/admin/services/${id}`)).status, 200);
  const audit = (await admin.req('GET', '/api/v1/admin/audit')).data.map((a) => a.action);
  for (const a of ['service.create', 'service.update', 'service.delete']) assert.ok(audit.includes(a), a);
});
