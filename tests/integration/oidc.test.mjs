// OIDC login end to end against a fake IdP (real hub process). Credentials are random per run, in memory only.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeCluster } from '../lib/fake-cluster.mjs';
import { startFakeIdp } from '../lib/fake-idp.mjs';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kh-oidc-'));
const ADMIN_PW = crypto.randomBytes(18).toString('base64url');
const CLIENT_SECRET = crypto.randomBytes(18).toString('base64url');
let fake, idp, hub, proc;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) { const t = Date.now(); for (;;) { try { if (await fn()) return; } catch { /* */ } if (Date.now() - t > ms) throw new Error('timeout'); await sleep(150); } }

before(async () => {
  fake = await startFakeCluster('hubside');
  idp = await startFakeIdp({ clientId: 'kube-health', clientSecret: CLIENT_SECRET });
  const port = 20000 + Math.floor(Math.random() * 20000);
  hub = `http://127.0.0.1:${port}`;
  proc = spawn(process.execPath, [path.join(ROOT, 'app/server/server.mjs')], { env: {
    PATH: process.env.PATH, MODE: 'hub', PORT: String(port), PEER_PORT: String(port + 1), HUBBLE_ADDR: '', COLLECT_INTERVAL: '1', COOKIE_SECURE: 'false', CLUSTER_ID: 'hubc',
    K8S_API: fake.url, PROM_URL: fake.url + '/prom', STATE_FILE: path.join(tmp, 'state.json'), ADMIN_PASSWORD: ADMIN_PW, SESSION_KEY: crypto.randomBytes(32).toString('base64url'),
    OIDC_ISSUER: idp.url, OIDC_CLIENT_ID: 'kube-health', OIDC_CLIENT_SECRET: CLIENT_SECRET, OIDC_REDIRECT_URL: hub + '/api/v1/auth/oidc/callback',
    OIDC_ADMIN_GROUPS: 'k8s-admins', OIDC_ALLOWED_DOMAINS: 'example.com', OIDC_LABEL: 'Company SSO',
  }, stdio: 'ignore' });
  await waitFor(async () => (await fetch(hub + '/readyz')).ok);
});
after(() => { proc?.kill(); fake?.server.close(); idp?.server.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

/** Browser-like walk: start → IdP authorize → callback (with the flow cookie). Returns the callback response. */
async function ssoLogin(next = '#/service/x') {
  const start = await fetch(`${hub}/api/v1/auth/oidc/start?next=${encodeURIComponent(next)}`, { redirect: 'manual' });
  assert.equal(start.status, 302);
  const flowCookie = start.headers.get('set-cookie').split(';')[0];
  assert.match(start.headers.get('set-cookie'), /SameSite=Lax/);
  const authz = await fetch(start.headers.get('location'), { redirect: 'manual' });
  assert.equal(authz.status, 302);
  const cb = await fetch(authz.headers.get('location'), { redirect: 'manual', headers: { cookie: flowCookie } });
  return { cb, html: await cb.text(), session: (cb.headers.getSetCookie().find((c) => c.startsWith('kh_session=')) || '').split(';')[0] };
}
const me = async (cookie) => (await (await fetch(hub + '/api/v1/auth/me', { headers: { cookie } })).json());

test('SSO is advertised on /auth/me (label only, no secrets)', async () => {
  const m = await me('');
  assert.deepEqual(m.auth.oidc, { enabled: true, label: 'Company SSO' });
  assert.ok(!JSON.stringify(m).includes(CLIENT_SECRET));
});

test('admin group → admin session; same-origin hop page keeps the in-app route', async () => {
  idp.next({ sub: 'a1', email: 'ops@corp.example', email_verified: true, groups: ['k8s-admins'] });
  const { cb, html, session } = await ssoLogin('#/service/shop');
  assert.equal(cb.status, 200);
  assert.match(html, /http-equiv="refresh" content="0;url=\/#\/service\/shop"/);
  assert.ok(session);
  const m = await me(session);
  assert.deepEqual(m.user, { username: 'ops@corp.example', role: 'admin', source: 'sso' });
  const users = await (await fetch(hub + '/api/v1/admin/users', { headers: { cookie: session } })).json();
  assert.equal(users.find((u) => u.username === 'ops@corp.example').source, 'sso');
  // SSO accounts have no password: reset is refused, local login with any password fails
  const r = await fetch(hub + '/api/v1/admin/users/' + encodeURIComponent('ops@corp.example'), { method: 'PATCH', headers: { cookie: session, 'x-kh-csrf': '1', 'content-type': 'application/json' }, body: JSON.stringify({ password: 'abcdefgh123' }) });
  assert.equal(r.status, 400);
});

test('allowed domain → viewer; unknown domain without groups → 403, nothing provisioned', async () => {
  idp.next({ sub: 'v1', email: 'dev@example.com', email_verified: true });
  const v = await ssoLogin();
  assert.equal((await me(v.session)).user.role, 'viewer');
  idp.next({ sub: 'x1', email: 'stranger@gmail.com', email_verified: true });
  const d = await ssoLogin();
  assert.equal(d.cb.status, 403);
  assert.equal(d.session, '');
  const st = JSON.parse(fs.readFileSync(path.join(tmp, 'state.json'), 'utf8'));
  assert.ok(!st.users.some((u) => u.username === 'stranger@gmail.com'));
  assert.ok(st.audit.some((a) => a.action === 'login.sso.denied'));
});

test('callback without the flow cookie, with a wrong state, or an open-redirect next is refused/neutralised', async () => {
  assert.equal((await fetch(hub + '/api/v1/auth/oidc/callback?code=x&state=y', { redirect: 'manual' })).status, 400);
  const start = await fetch(`${hub}/api/v1/auth/oidc/start?next=${encodeURIComponent('//evil.example')}`, { redirect: 'manual' });
  const flowCookie = start.headers.get('set-cookie').split(';')[0];
  assert.equal((await fetch(hub + '/api/v1/auth/oidc/callback?code=x&state=wrong-state-value', { redirect: 'manual', headers: { cookie: flowCookie } })).status, 400);
  idp.next({ sub: 'v2', email: 'dev2@example.com', email_verified: true });
  const { html } = await ssoLogin('//evil.example');
  assert.match(html, /content="0;url=\/"/);
});

test('local login still works next to SSO (break-glass admin)', async () => {
  const r = await fetch(hub + '/api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-kh-csrf': '1' }, body: JSON.stringify({ username: 'admin', password: ADMIN_PW }) });
  assert.equal(r.status, 200);
});
