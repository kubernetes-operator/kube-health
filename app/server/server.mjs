// kube-health server. MODE=hub (default): UI + login + admin + local collector + agent ingest.
//                      MODE=agent: headless collector that pushes snapshots to a hub (outbound HTTPS only).
// Data sources are read-only: Kubernetes API (GET), Prometheus (instant queries), Hubble Relay (flow stream).
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { k8sClient, promClient } from './sources.mjs';
import { createHubbleStream } from './hubble-stream.mjs';
import { collect } from './collector.mjs';
import { createStore } from './store.mjs';
import { createAuth, hashPassword, validatePassword, validateUsername, sha256, newToken, verifyPassword } from './auth.mjs';
import { inClusterApi } from './kube.mjs';
import { createLeaderElector, soloLeader } from './lease.mjs';
import { createPeers } from './peers.mjs';
import { createOidc, oidcConfigFromEnv, resolveAccess } from './oidc.mjs';
import os from 'node:os';
import crypto from 'node:crypto';

const MODE = process.env.MODE || 'hub';
const ROOT = path.resolve(process.env.STATIC_ROOT || path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
const PORT = Number(process.env.PORT || 8080);
const CLUSTER_ID = process.env.CLUSTER_ID || 'lab';
const CLUSTER_NAME = process.env.CLUSTER_NAME || CLUSTER_ID;
const INTERVAL = Number(process.env.COLLECT_INTERVAL || 15) * 1000;
const HUBBLE = process.env.HUBBLE_ADDR ?? 'http://hubble-relay.kube-system.svc:80';
const LOCAL_COLLECT = process.env.LOCAL_COLLECT !== 'false';
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version;
const STALE_MS = Number(process.env.AGENT_STALE_SECONDS || 60) * 1000;
const log = (...a) => console.log(new Date().toISOString(), ...a);

// ---------------------------------------------------------------- local collector (hub and agent)
const hubble = LOCAL_COLLECT && HUBBLE ? createHubbleStream(HUBBLE, { windowSec: 60 }).start() : null;
const get = k8sClient();
const query = promClient();
let local = null; // { snap, at, via? }  via = peer that replicated it (HA follower)
let lastError = null;
let shouldCollect = () => true; // HA: only the elected leader collects; followers receive its snapshot
async function collectLoop(onSnapshot) {
  if (!shouldCollect()) { setTimeout(() => collectLoop(onSnapshot), INTERVAL); return; }
  try {
    const snap = await collect({ get, query, hubble, clusterId: CLUSTER_ID, clusterName: CLUSTER_NAME });
    local = { snap, at: Date.now() };
    lastError = null;
    log(`[collect] ${snap.cluster.totals.nodes} nodes ${snap.cluster.totals.pods} pods ${Object.keys(snap.edges).length} edges ${snap.cluster.collect_ms}ms ${Object.entries(snap.cluster.sources).map(([k, v]) => k + ':' + (v.ok ? 'ok' : 'FAIL')).join(',')}`);
    await onSnapshot?.(snap);
  } catch (e) { lastError = e.message; log('[collect] failed', e.message); }
  setTimeout(() => collectLoop(onSnapshot), INTERVAL);
}

// ---------------------------------------------------------------- AGENT MODE
if (MODE === 'agent') {
  const HUB_URL = (process.env.HUB_URL || '').replace(/\/$/, '');
  const TOKEN = process.env.AGENT_TOKEN || '';
  if (!HUB_URL || !TOKEN) log('[agent] HUB_URL and AGENT_TOKEN are required; collecting locally only');
  let lastPush = { ok: false, at: null, error: 'not yet' };
  const push = (snap) => new Promise((resolve) => {
    if (!HUB_URL || !TOKEN) return resolve();
    const body = zlib.gzipSync(Buffer.from(JSON.stringify(snap)));
    const u = new URL(HUB_URL + '/api/v1/ingest');
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(u, { method: 'POST', timeout: 20000, headers: { authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': body.length, 'user-agent': `kube-health-agent/${VERSION}` } }, (res) => {
      res.resume();
      res.on('end', () => {
        lastPush = { ok: res.statusCode < 300, at: new Date().toISOString(), error: res.statusCode < 300 ? null : 'HTTP ' + res.statusCode };
        if (!lastPush.ok) log('[agent] push failed', lastPush.error);
        resolve();
      });
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => { lastPush = { ok: false, at: new Date().toISOString(), error: e.message }; log('[agent] push error', e.message); resolve(); });
    req.end(body);
  });
  setTimeout(() => collectLoop(push), hubble ? 3000 : 0);
  http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    if (p === '/healthz') { res.writeHead(200, { 'content-type': 'text/plain' }); return res.end('ok\n'); }
    if (p === '/readyz') { res.writeHead(local ? 200 : 503, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ mode: 'agent', cluster: CLUSTER_ID, collected: !!local, push: lastPush })); }
    res.writeHead(404).end();
  }).listen(PORT, () => log(`kube-health agent ${VERSION} :${PORT} cluster=${CLUSTER_ID} hub=${HUB_URL || '(none)'}`));
} else {
  startHub();
}

// ---------------------------------------------------------------- HUB MODE
function startHub() {
  const store = createStore();
  const agents = new Map(); // cluster_id -> { snap, at }
  const cache = new Map(); // key -> { stamp, json, gz }
  const STARTED = Date.now();

  // ---- HA: replicas share state through the Secret (CAS), elect one collector, and replicate snapshots
  const POD = process.env.POD_NAME || os.hostname();
  const peers = createPeers({
    sessionKey: process.env.SESSION_KEY, port: Number(process.env.PEER_PORT || 8081), selfIp: process.env.POD_IP,
    peerDns: process.env.PEER_DNS || '', staticPeers: (process.env.PEERS || '').split(',').map((x) => x.trim()).filter(Boolean), log,
  });
  const kube = process.env.LEADER_ELECTION === 'true' ? inClusterApi() : null;
  const elector = kube ? createLeaderElector({ api: kube.api, ns: kube.ns, name: process.env.LEASE_NAME || 'kube-health-leader', identity: POD, log,
    onChange: (lead) => { if (lead && LOCAL_COLLECT) log('[leader] this replica now collects the local cluster'); } }) : soloLeader();
  shouldCollect = () => elector.isLeader();
  const auth = createAuth({ store, onAttempts: (list) => peers.broadcast('/peer/v1/attempts', list) });
  const oidcCfg = oidcConfigFromEnv();
  if (oidcCfg && !oidcCfg.redirectUrl) log('[oidc] disabled: OIDC_REDIRECT_URL is required');
  const oidc = oidcCfg?.redirectUrl ? createOidc(oidcCfg, { log }) : null;
  if (oidc) log(`[oidc] enabled issuer=${oidcCfg.issuer} client=${oidcCfg.clientId} confidential=${!!oidcCfg.clientSecret} localLogin=${auth.localLogin}`);

  const accept = (map, cid, item) => { const cur = map.get(cid); if (!cur || item.at > cur.at) { map.set(cid, item); return true; } return false; };
  peers.on('POST', '/peer/v1/snapshot', (m) => {
    if (!m?.snap?.cluster || typeof m.at !== 'number') return { ok: false };
    if (m.kind === 'local' && m.snap.cluster.cluster_id === CLUSTER_ID) { if (!local || m.at > local.at) local = { snap: m.snap, at: m.at, via: m.from }; }
    else if (m.kind === 'agent' && store.get().clusters.some((c) => c.cluster_id === m.snap.cluster.cluster_id)) accept(agents, m.snap.cluster.cluster_id, { snap: m.snap, at: m.at });
    return { ok: true };
  });
  peers.on('GET', '/peer/v1/snapshots', () => ({ local: local && { snap: local.snap, at: local.at }, agents: [...agents.values()] }));
  peers.on('POST', '/peer/v1/attempts', (list) => { auth.mergeAttempts(list); return { ok: true }; });
  const replicate = (kind, snap, at) => peers.broadcast('/peer/v1/snapshot', { kind, snap, at, from: POD });
  async function syncFromPeers() {
    for (const r of await peers.gather('/peer/v1/snapshots')) {
      if (r?.local?.snap?.cluster?.cluster_id === CLUSTER_ID && (!local || r.local.at > local.at)) local = { ...r.local, via: 'startup-sync' };
      for (const a of r?.agents || []) if (a?.snap?.cluster) accept(agents, a.snap.cluster.cluster_id, a);
    }
  }

  store.load().then(() => { store.watch(); return auth.bootstrap(); }).then((created) => log(`[store] ${store.backend} users=${store.get().users.length}${created ? ' (bootstrap admin created)' : ''} session-key=${auth.ready() ? 'set' : 'MISSING'}`)).catch((e) => log('[store] load failed', e.message));
  peers.listen();
  elector.start();
  if (peers.enabled()) setTimeout(() => syncFromPeers().catch((e) => log('[peers] sync', e.message)), 1500);
  if (LOCAL_COLLECT) setTimeout(() => collectLoop((snap) => { replicate('local', snap, local.at); }), hubble ? 3000 : 0);

  const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
  const SEC = {
    'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY',
    'content-security-policy': "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'",
    'cache-control': 'no-store, no-transform',
  };
  const send = (res, code, body, type = 'application/json', extra = {}) => { res.writeHead(code, { ...SEC, 'content-type': type, ...extra }); res.end(body); };
  const json = (res, code, obj, extra) => send(res, code, JSON.stringify(obj), 'application/json', extra);
  const readBody = (req, limit) => new Promise((resolve, reject) => {
    const chunks = []; let n = 0;
    const src = req.headers['content-encoding'] === 'gzip' ? req.pipe(zlib.createGunzip()) : req;
    src.on('data', (c) => { n += c.length; if (n > limit) { reject(Object.assign(new Error('payload too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    src.on('end', () => resolve(Buffer.concat(chunks)));
    src.on('error', reject);
  });
  const readJson = async (req, limit = 64 * 1024) => { try { return JSON.parse((await readBody(req, limit)).toString() || '{}'); } catch (e) { throw Object.assign(new Error(e.status ? e.message : 'invalid JSON'), { status: e.status || 400 }); } };

  const maskIps = (s) => s.replace(/\b(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}\b/g, '$1.$2.x.x');
  function clusterList() {
    const st = store.get();
    const list = [];
    if (LOCAL_COLLECT) list.push({ cluster_id: CLUSTER_ID, name: CLUSTER_NAME, source: 'local', live: true, ready: !!local, lastSeen: local ? new Date(local.at).toISOString() : null, stale: local ? Date.now() - local.at > STALE_MS : true, health: local?.snap.cluster.health ?? 'unknown', cni: local?.snap.cluster.cni ?? 'N/A', k8s_version: local?.snap.cluster.k8s_version ?? 'N/A' });
    for (const c of st.clusters) {
      const a = agents.get(c.cluster_id);
      list.push({ cluster_id: c.cluster_id, name: c.name, source: 'agent', live: true, ready: !!a, lastSeen: a ? new Date(a.at).toISOString() : null, stale: a ? Date.now() - a.at > STALE_MS : true, health: a && Date.now() - a.at <= STALE_MS ? a.snap.cluster.health : 'unknown', cni: a?.snap.cluster.cni ?? 'N/A', k8s_version: a?.snap.cluster.k8s_version ?? 'N/A' });
    }
    return list;
  }
  function snapshotPayload(cid) {
    const src = cid === CLUSTER_ID && LOCAL_COLLECT ? local && { snap: local.snap, at: local.at, origin: 'local' } : agents.get(cid) && { ...agents.get(cid), origin: 'agent' };
    if (!src) return null;
    const mask = !!store.get().settings.maskInternalIps;
    const key = `${cid}|${mask}`;
    const c = cache.get(key);
    if (c && c.stamp === src.at) return c;
    let s = JSON.stringify({ ...src.snap, hub: { origin: src.origin, received_at: new Date(src.at).toISOString(), stale_after_seconds: STALE_MS / 1000, masked: mask } });
    if (mask) s = maskIps(s);
    const out = { stamp: src.at, json: Buffer.from(s), gz: zlib.gzipSync(s) };
    cache.set(key, out);
    return out;
  }

  const routes = [];
  const on = (method, pattern, role, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), role, fn });

  // ---- auth
  on('GET', '/api/v1/auth/me', null, (req, res, { user }) => json(res, 200, { user, auth: { ...auth.status(), oidc: oidc?.publicInfo() ?? { enabled: false } }, mode: MODE, version: VERSION }));

  // ---- OIDC / SSO (Authorization Code + PKCE). Flow state lives in a sealed, short-lived cookie → works on any replica.
  const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const OIDC_COOKIE = 'kh_oidc';
  const oidcCookie = (v, maxAge) => `${OIDC_COOKIE}=${v}; Path=/api/v1/auth/oidc; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${auth.secureCookie ? '; Secure' : ''}`;
  // Same-origin hop: a Strict session cookie is not sent on the cross-site redirect chain from the IdP,
  // so the callback answers with a tiny page that navigates to the app itself (no script; CSP stays strict).
  const page = (res, code, title, text, to, cookies = []) => {
    res.writeHead(code, { ...SEC, 'content-type': 'text/html; charset=utf-8', 'set-cookie': cookies });
    res.end(`<!doctype html><meta charset="utf-8">${to ? `<meta http-equiv="refresh" content="0;url=${esc(to)}">` : ''}<title>${esc(title)}</title><body><h3>${esc(title)}</h3><p>${esc(text)}</p><p><a href="${esc(to || '/')}">계속</a></p>`);
  };
  on('GET', '/api/v1/auth/oidc/start', null, async (req, res, { url }) => {
    if (!oidc) return json(res, 404, { error: 'SSO가 설정되지 않았습니다.' });
    if (!auth.ready()) return json(res, 503, { error: 'SESSION_KEY missing' });
    const nx = url.searchParams.get('next') || '';
    const next = /^#\/[\w\-./%]*$/.test(nx) ? nx : ''; // only in-app hash routes (no open redirect)
    const { url: to, flow } = await oidc.start({ redirectUri: oidcCfg.redirectUrl, next });
    res.writeHead(302, { ...SEC, location: to, 'set-cookie': oidcCookie(auth.seal(flow), 600) });
    res.end();
  });
  on('GET', '/api/v1/auth/oidc/callback', null, async (req, res, { url }) => {
    if (!oidc) return json(res, 404, { error: 'SSO가 설정되지 않았습니다.' });
    const clear = oidcCookie('', 0);
    const raw = (req.headers.cookie || '').split(/;\s*/).find((c) => c.startsWith(OIDC_COOKIE + '='));
    const flow = auth.unseal(raw?.slice(OIDC_COOKIE.length + 1));
    const st = url.searchParams.get('state') || '';
    if (url.searchParams.get('error')) return page(res, 400, 'SSO 로그인 실패', `IdP 응답: ${url.searchParams.get('error')} ${url.searchParams.get('error_description') || ''}`.slice(0, 300), '/', [clear]);
    if (!flow || st.length !== flow.state.length || !crypto.timingSafeEqual(Buffer.from(st), Buffer.from(flow.state))) return page(res, 400, 'SSO 로그인 실패', '로그인 요청이 만료되었거나 올바르지 않습니다. 다시 시도하세요.', '/', [clear]);
    let claims;
    try { claims = await oidc.finish({ code: url.searchParams.get('code') || '', redirectUri: oidcCfg.redirectUrl, flow }); } catch (e) {
      log('[oidc] callback failed', e.message);
      return page(res, 502, 'SSO 로그인 실패', 'IdP 토큰 검증에 실패했습니다. 관리자에게 서버 로그 확인을 요청하세요.', '/', [clear]);
    }
    let out;
    try {
      out = await store.update((s) => {
        const r = resolveAccess(oidcCfg, claims, s.users); // re-evaluated on the latest state (CAS)
        if (r.error) { auth.audit(s, String(claims.email || claims.sub || '?').slice(0, 64), 'login.sso.denied', r.error.slice(0, 120)); return r; }
        let u = s.users.find((x) => x.username === r.username);
        if (!u) { u = { username: r.username, role: r.role, source: 'oidc', created: new Date().toISOString(), disabled: false }; s.users.push(u); }
        u.role = r.role; u.oidcSub = String(claims.sub || ''); u.lastLogin = new Date().toISOString();
        auth.audit(s, r.username, 'login.sso', `${r.created ? 'provisioned ' : ''}role=${r.role}`);
        return r;
      });
    } catch (e) { log('[oidc] store', e.message); return page(res, 500, 'SSO 로그인 실패', '상태 저장 중 오류가 발생했습니다.', '/', [clear]); }
    if (out.error) return page(res, 403, '접근 권한 없음', out.error, '/', [clear]);
    page(res, 200, '로그인되었습니다', '이동 중…', '/' + (flow.next || ''), [clear, auth.issueCookie(out.username)]);
  });
  on('POST', '/api/v1/auth/login', null, async (req, res) => {
    const b = await readJson(req);
    const r = await auth.login(req, b.username, b.password);
    if (r.error) return json(res, r.status, { error: r.error });
    json(res, 200, { user: r.user }, { 'set-cookie': r.cookie });
  });
  on('POST', '/api/v1/auth/logout', null, (req, res) => json(res, 200, { ok: true }, { 'set-cookie': auth.logoutCookie() }));
  on('POST', '/api/v1/auth/password', 'viewer', async (req, res, { user }) => {
    const b = await readJson(req);
    const err = validatePassword(b.new);
    if (err) return json(res, 400, { error: err });
    const u = store.get().users.find((x) => x.username === user.username);
    if (!(await verifyPassword(String(b.current || ''), u.hash))) return json(res, 400, { error: '현재 비밀번호가 올바르지 않습니다.' });
    const hash = await hashPassword(b.new);
    await store.update((s) => { const x = s.users.find((y) => y.username === user.username); x.hash = hash; x.pwChanged = Math.floor(Date.now() / 1000); auth.audit(s, user.username, 'password.change'); });
    json(res, 200, { ok: true }, { 'set-cookie': auth.logoutCookie() });
  });

  // ---- data
  on('GET', '/api/v1/clusters', 'viewer', (req, res) => json(res, 200, clusterList()));
  on('GET', '/api/v1/snapshot', 'viewer', (req, res, { url }) => {
    const cid = url.searchParams.get('cluster') || CLUSTER_ID;
    if (!clusterList().some((c) => c.cluster_id === cid)) return json(res, 404, { error: 'unknown cluster' });
    const p = snapshotPayload(cid);
    if (!p) return json(res, 503, { error: 'collecting', detail: cid === CLUSTER_ID ? lastError : 'agent has not reported yet' }, { 'retry-after': '5' });
    const gz = /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    send(res, 200, gz ? p.gz : p.json, 'application/json', gz ? { 'content-encoding': 'gzip' } : {});
  });

  // ---- agent ingest (bearer token per registered cluster; no cookies)
  on('POST', '/api/v1/ingest', null, async (req, res) => {
    const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const c = tok && store.get().clusters.find((x) => x.tokenHash === sha256(tok));
    if (!c) return json(res, 401, { error: 'invalid agent token' });
    const snap = JSON.parse((await readBody(req, 32 * 1024 * 1024)).toString());
    if (!snap?.cluster || !snap.entities || !snap.edges) return json(res, 400, { error: 'not a snapshot' });
    if (snap.cluster.cluster_id !== c.cluster_id) return json(res, 409, { error: `cluster_id mismatch: token is for ${c.cluster_id}` });
    snap.cluster.name = c.name; // registry is the source of truth for display name
    const at = Date.now();
    agents.set(c.cluster_id, { snap, at });
    replicate('agent', snap, at); // other replicas serve it too (agent push lands on any one replica)
    json(res, 202, { ok: true });
  });

  // ---- admin
  const pubUser = (u) => ({ username: u.username, role: u.role, source: u.source === 'oidc' ? 'sso' : 'local', disabled: !!u.disabled, created: u.created, lastLogin: u.lastLogin ?? null });
  on('GET', '/api/v1/admin/users', 'admin', (req, res) => json(res, 200, store.get().users.map(pubUser)));
  on('POST', '/api/v1/admin/users', 'admin', async (req, res, { user }) => {
    const b = await readJson(req);
    const e = validateUsername(b.username) || validatePassword(b.password) || (['viewer', 'admin'].includes(b.role) ? null : 'role은 viewer 또는 admin');
    if (e) return json(res, 400, { error: e });
    if (store.get().users.some((u) => u.username === b.username)) return json(res, 409, { error: '이미 존재하는 사용자입니다.' });
    const hash = await hashPassword(b.password);
    await store.update((s) => { if (s.users.some((u) => u.username === b.username)) throw Object.assign(new Error('이미 존재하는 사용자입니다.'), { status: 409 }); s.users.push({ username: b.username, role: b.role, hash, created: new Date().toISOString(), disabled: false }); auth.audit(s, user.username, 'user.create', `${b.username} (${b.role})`); });
    json(res, 201, { ok: true });
  });
  on('PATCH', '/api/v1/admin/users/:name', 'admin', async (req, res, { user, params }) => {
    const b = await readJson(req);
    const st = store.get();
    const target = st.users.find((u) => u.username === params.name);
    if (!target) return json(res, 404, { error: 'not found' });
    const admins = st.users.filter((u) => u.role === 'admin' && !u.disabled);
    if ((b.role === 'viewer' || b.disabled === true) && target.role === 'admin' && admins.length <= 1) return json(res, 400, { error: '마지막 관리자는 강등/비활성화할 수 없습니다.' });
    if (b.role && !['viewer', 'admin'].includes(b.role)) return json(res, 400, { error: 'invalid role' });
    if (b.password !== undefined && target.source === 'oidc') return json(res, 400, { error: 'SSO 계정은 비밀번호가 없습니다 (IdP에서 관리).' });
    if (b.password !== undefined) { const e = validatePassword(b.password); if (e) return json(res, 400, { error: e }); }
    const hash = b.password !== undefined ? await hashPassword(b.password) : null;
    await store.update((s) => {
      const x = s.users.find((u) => u.username === params.name);
      if (!x) throw Object.assign(new Error('not found'), { status: 404 });
      const changes = [];
      if (b.role) { x.role = b.role; changes.push('role=' + b.role); }
      if (typeof b.disabled === 'boolean') { x.disabled = b.disabled; changes.push('disabled=' + b.disabled); }
      if (hash) { x.hash = hash; x.pwChanged = Math.floor(Date.now() / 1000); changes.push('password reset'); }
      auth.audit(s, user.username, 'user.update', `${x.username}: ${changes.join(', ')}`);
    });
    json(res, 200, { ok: true });
  });
  on('DELETE', '/api/v1/admin/users/:name', 'admin', async (req, res, { user, params }) => {
    const st = store.get();
    if (params.name === user.username) return json(res, 400, { error: '자기 자신은 삭제할 수 없습니다.' });
    const t = st.users.find((u) => u.username === params.name);
    if (!t) return json(res, 404, { error: 'not found' });
    if (t.role === 'admin' && st.users.filter((u) => u.role === 'admin' && !u.disabled).length <= 1) return json(res, 400, { error: '마지막 관리자는 삭제할 수 없습니다.' });
    await store.update((s) => { s.users = s.users.filter((u) => u.username !== params.name); auth.audit(s, user.username, 'user.delete', params.name); });
    json(res, 200, { ok: true });
  });
  on('GET', '/api/v1/admin/clusters', 'admin', (req, res) => {
    const st = store.get();
    json(res, 200, clusterList().map((c) => ({ ...c, created: st.clusters.find((x) => x.cluster_id === c.cluster_id)?.created ?? null, tokenIssued: st.clusters.find((x) => x.cluster_id === c.cluster_id)?.tokenIssued ?? null })));
  });
  on('POST', '/api/v1/admin/clusters', 'admin', async (req, res, { user }) => {
    const b = await readJson(req);
    if (!/^[a-z0-9]([a-z0-9-]{0,38}[a-z0-9])?$/.test(b.cluster_id || '')) return json(res, 400, { error: 'cluster_id는 영소문자/숫자/- 1~40자' });
    if (b.cluster_id === CLUSTER_ID || store.get().clusters.some((c) => c.cluster_id === b.cluster_id)) return json(res, 409, { error: '이미 존재하는 cluster_id' });
    const name = String(b.name || b.cluster_id).slice(0, 60);
    const token = newToken();
    await store.update((s) => { if (s.clusters.some((c) => c.cluster_id === b.cluster_id)) throw Object.assign(new Error('이미 존재하는 cluster_id'), { status: 409 }); s.clusters.push({ cluster_id: b.cluster_id, name, tokenHash: sha256(token), created: new Date().toISOString(), tokenIssued: new Date().toISOString() }); auth.audit(s, user.username, 'cluster.register', b.cluster_id); });
    json(res, 201, { cluster_id: b.cluster_id, name, token, note: '토큰은 지금 한 번만 표시됩니다. 대상 클러스터의 agent Secret에 저장하세요.' });
  });
  on('POST', '/api/v1/admin/clusters/:id/rotate', 'admin', async (req, res, { user, params }) => {
    if (!store.get().clusters.some((c) => c.cluster_id === params.id)) return json(res, 404, { error: 'not found' });
    const token = newToken();
    await store.update((s) => { const c = s.clusters.find((x) => x.cluster_id === params.id); if (!c) throw Object.assign(new Error('not found'), { status: 404 }); c.tokenHash = sha256(token); c.tokenIssued = new Date().toISOString(); auth.audit(s, user.username, 'cluster.rotate', params.id); });
    json(res, 200, { cluster_id: params.id, token, note: '이전 토큰은 즉시 무효화되었습니다.' });
  });
  on('DELETE', '/api/v1/admin/clusters/:id', 'admin', async (req, res, { user, params }) => {
    if (!store.get().clusters.some((c) => c.cluster_id === params.id)) return json(res, 404, { error: 'not found' });
    await store.update((s) => { s.clusters = s.clusters.filter((c) => c.cluster_id !== params.id); auth.audit(s, user.username, 'cluster.delete', params.id); });
    agents.delete(params.id);
    json(res, 200, { ok: true });
  });
  // ---- services (user-defined groups of (cluster_id, namespace) pairs)
  const DNS1123 = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
  function validService(b) {
    if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 60) return 'name은 1~60자';
    if (!Array.isArray(b.members) || !b.members.length || b.members.length > 100) return 'members는 1~100개';
    for (const m of b.members) if (!m || !DNS1123.test(m.cluster_id || '') || !DNS1123.test(m.namespace || '')) return 'member는 {cluster_id, namespace} (DNS-1123)';
    if (b.owner !== undefined && (typeof b.owner !== 'string' || b.owner.length > 60)) return 'owner는 60자 이하';
    return null;
  }
  const svcOut = (x) => ({ id: x.id, name: x.name, owner: x.owner ?? '', members: x.members, created: x.created, updated: x.updated ?? null });
  const uniqMembers = (ms) => [...new Map(ms.map((m) => [`${m.cluster_id}/${m.namespace}`, { cluster_id: m.cluster_id, namespace: m.namespace }])).values()];
  on('GET', '/api/v1/services', 'viewer', (req, res) => json(res, 200, (store.get().services || []).map(svcOut)));
  on('POST', '/api/v1/admin/services', 'admin', async (req, res, { user }) => {
    const b = await readJson(req);
    const e = validService(b); if (e) return json(res, 400, { error: e });
    const ascii = b.name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30);
    const base = ascii.length >= 3 ? ascii : `svc-${sha256(b.name.trim()).slice(0, 8)}`; // non-latin names → stable short hash
    let id = base; let n = 2;
    while ((store.get().services || []).some((x) => x.id === id)) id = `${base}-${n++}`;
    const item = { id, name: b.name.trim(), owner: (b.owner || '').trim(), members: uniqMembers(b.members), created: new Date().toISOString() };
    await store.update((s) => { (s.services ||= []).push(item); auth.audit(s, user.username, 'service.create', `${item.name} (${item.members.length} namespaces)`); });
    json(res, 201, svcOut(item));
  });
  on('PATCH', '/api/v1/admin/services/:id', 'admin', async (req, res, { user, params }) => {
    const cur = (store.get().services || []).find((x) => x.id === params.id);
    if (!cur) return json(res, 404, { error: 'not found' });
    const b = { ...svcOut(cur), ...(await readJson(req)) };
    const e = validService(b); if (e) return json(res, 400, { error: e });
    await store.update((s) => { const x = s.services.find((y) => y.id === params.id); if (!x) throw Object.assign(new Error('not found'), { status: 404 }); x.name = b.name.trim(); x.owner = (b.owner || '').trim(); x.members = uniqMembers(b.members); x.updated = new Date().toISOString(); auth.audit(s, user.username, 'service.update', x.name); });
    json(res, 200, svcOut(store.get().services.find((x) => x.id === params.id)));
  });
  on('DELETE', '/api/v1/admin/services/:id', 'admin', async (req, res, { user, params }) => {
    if (!(store.get().services || []).some((x) => x.id === params.id)) return json(res, 404, { error: 'not found' });
    await store.update((s) => { s.services = s.services.filter((x) => x.id !== params.id); auth.audit(s, user.username, 'service.delete', params.id); });
    json(res, 200, { ok: true });
  });

  on('GET', '/api/v1/admin/settings', 'admin', (req, res) => json(res, 200, store.get().settings));
  on('PUT', '/api/v1/admin/settings', 'admin', async (req, res, { user }) => {
    const b = await readJson(req);
    if (typeof b.maskInternalIps !== 'boolean') return json(res, 400, { error: 'maskInternalIps must be boolean' });
    await store.update((s) => { s.settings.maskInternalIps = b.maskInternalIps; auth.audit(s, user.username, 'settings.update', 'maskInternalIps=' + b.maskInternalIps); });
    cache.clear();
    json(res, 200, store.get().settings);
  });
  on('GET', '/api/v1/admin/audit', 'admin', (req, res) => json(res, 200, store.get().audit.slice(0, 200)));
  on('GET', '/api/v1/admin/system', 'admin', async (req, res) => json(res, 200, {
    version: VERSION, mode: MODE, cluster_id: CLUSTER_ID, collectInterval: INTERVAL / 1000, store: store.backend, auth: auth.status(),
    sources: local?.snap.cluster.sources ?? null, lastCollect: local ? new Date(local.at).toISOString() : null, lastError, hubble: hubble?.status() ?? null,
    agents: [...agents.entries()].map(([id, a]) => ({ cluster_id: id, receivedAt: new Date(a.at).toISOString() })),
    ha: { pod: POD, leaderElection: elector.status(), localFrom: local ? (local.via ? `복제 수신 (${local.via})` : '이 레플리카가 직접 수집') : null, storeSync: store.status(), peers: await peers.status() },
  }));

  const RANK = { viewer: 1, admin: 2 };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    try {
      if (url.pathname === '/healthz') return send(res, 200, 'ok\n', 'text/plain');
      if (url.pathname === '/readyz') {
        // ready once state is loaded and a local snapshot exists (own or replicated); a follower that cannot
        // get one still becomes ready after 45s so a rolling update never stalls (the API then answers 503 "collecting")
        const ok = store.loaded() && (local || !LOCAL_COLLECT || Date.now() - STARTED > 45000);
        return send(res, ok ? 200 : 503, (ok ? 'ready' : 'starting') + '\n', 'text/plain');
      }
      if (url.pathname.startsWith('/api/')) {
        const r = routes.find((x) => x.method === req.method && x.re.test(url.pathname));
        if (!r) return json(res, routes.some((x) => x.re.test(url.pathname)) ? 405 : 404, { error: 'not found' });
        // CSRF: state-changing browser calls must carry a custom header (blocked cross-site without CORS) + SameSite=Strict cookie
        if (req.method !== 'GET' && url.pathname !== '/api/v1/ingest' && req.headers['x-kh-csrf'] !== '1') return json(res, 403, { error: 'missing CSRF header' });
        const user = auth.session(req);
        if (r.role && !user) return json(res, 401, { error: 'login required' });
        if (r.role && RANK[user.role] < RANK[r.role]) return json(res, 403, { error: 'forbidden' });
        const params = Object.fromEntries(Object.entries(r.re.exec(url.pathname).groups || {}).map(([k, v]) => { try { return [k, decodeURIComponent(v)]; } catch { return [k, v]; } }));
        return await r.fn(req, res, { user, url, params });
      }
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'method not allowed', 'text/plain');
      let rel = decodeURIComponent(url.pathname);
      if (rel === '/') rel = '/index.html';
      if (!(rel === '/index.html' || rel.startsWith('/src/'))) return send(res, 404, 'not found', 'text/plain');
      const file = path.normalize(path.join(ROOT, rel));
      if (!file.startsWith(ROOT + path.sep)) return send(res, 403, 'forbidden', 'text/plain');
      fs.readFile(file, (err, buf) => (err ? send(res, 404, 'not found', 'text/plain') : send(res, 200, buf, TYPES[path.extname(file)] || 'application/octet-stream', { 'cache-control': 'no-cache, no-transform' })));
    } catch (e) {
      log('[http]', req.method, url.pathname, e.message);
      if (!res.headersSent) json(res, e.status || 500, { error: e.status ? e.message : 'internal error' });
    }
  });
  server.listen(PORT, () => log(`kube-health hub ${VERSION} :${PORT} cluster=${CLUSTER_ID} localCollect=${LOCAL_COLLECT} static=${ROOT}`));
  process.on('SIGTERM', async () => {
    // hand the lease over first so another replica takes collection over immediately
    await elector.release();
    hubble?.stop(); store.stop(); peers.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 5000).unref();
  });
}
