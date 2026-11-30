// LIVE E2E: runs against a running health-api (local dev or deployed URL). Read-only.
//   PLAYWRIGHT_MODULE=... node tests/e2e/run-live-e2e.mjs https://health.example.com/
// Expectations are derived from the API itself (no cluster names are hard-coded).
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const BASE = (process.argv[2] || 'http://127.0.0.1:8080/').replace(/\/?$/, '/');
const OUT = path.join(here, 'output'); fs.mkdirSync(OUT, { recursive: true });
const origin = new URL(BASE).origin;

const browser = await pw.chromium.launch();
const results = [], errors = [], external = [];
async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  if (cookie) { const [n, v] = cookie.split('='); await ctx.addCookies([{ name: n, value: v, url: origin }]); }
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' && !/cloudflareinsights|Content Security Policy/.test(m.text())) errors.push(m.text()); });
  // CDN-injected analytics (e.g. Cloudflare) is blocked by our CSP and not part of the app
  page.on('request', (r) => { const u = r.url(); if (!u.startsWith(origin) && !u.startsWith('data:') && !/cloudflareinsights/.test(u)) external.push(u); });
  return page;
}
const assert = (c, m) => { if (!c) throw new Error(m); };
async function check(id, name, fn) {
  try { await fn(); results.push({ id, name, pass: true }); } catch (e) { results.push({ id, name, pass: false, error: String(e.message).split('\n')[0] }); }
}
async function open(page, hash) {
  await page.goto(BASE + hash);
  await page.waitForSelector('body[data-ready=true]');
  await page.waitForFunction((w) => document.body.dataset.page === w, hash.split('/')[1] || 'cluster');
}
const kpi = (p) => p.$$eval('#stats .stat b', (e) => e.map((x) => x.textContent));

// Login (hub with auth): credentials only from environment (KH_USER / KH_PASS), never stored.
let cookie = '';
if (process.env.KH_USER) {
  const r = await fetch(BASE + 'api/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json', 'x-kh-csrf': '1' }, body: JSON.stringify({ username: process.env.KH_USER, password: process.env.KH_PASS }) });
  if (!r.ok) { console.error('login failed', r.status); process.exit(2); }
  cookie = r.headers.get('set-cookie').split(';')[0];
}
const H = cookie ? { cookie } : {};
const clusters = await (await fetch(BASE + 'api/v1/clusters', { headers: H })).json();
const cid = clusters[0].cluster_id;
const snap = await (await fetch(BASE + `api/v1/snapshot?cluster=${cid}`, { headers: H })).json();
const nodes = Object.values(snap.entities).filter((e) => e.kind === 'Node');
const page = await newPage();

await check('L01', 'API 스냅샷: demo=false, 3개 소스 상태 제공, 계약 필드', async () => {
  assert(snap.demo === false && snap.live === true, 'live flag');
  for (const k of ['kubernetes', 'prometheus', 'hubble']) assert(k in snap.cluster.sources, 'source ' + k);
  assert(Object.values(snap.entities).every((e) => e.cluster_id === cid && 'observation' in e), 'cluster_id/observation on entities');
});

await check('L02', '기본 화면 = LIVE 클러스터, DEMO 시나리오 비활성, LIVE 표시', async () => {
  await open(page, '');
  assert(await page.inputValue('#cluster') === cid, 'default cluster live');
  assert((await page.innerText('#scope')).includes('LIVE'), 'scope tag');
  assert(await page.locator('#scenario').isDisabled(), 'scenario disabled');
  assert((await page.innerText('#stamp')).startsWith('LIVE'), 'stamp');
});

await check('L03', 'Cluster: 실제 노드 수만큼 Node 박스, etcd/L7 미관측 표시', async () => {
  await open(page, `#/cluster/${cid}`);
  for (const n of nodes) assert(await page.locator(`#graph [data-node="${n.id}"]`).count() === 1, 'missing ' + n.name);
  const v = await kpi(page);
  assert(v[2] === '미관측', 'p95 not observed: ' + v[2]);
  assert(v[5] === '미관측' || snap.entities.etcd.observation === 'observed', 'etcd');
  await page.screenshot({ path: path.join(OUT, 'live-cluster-1440.png'), fullPage: true });
});

await check('L04', 'Node: 모든 노드 선택 가능, 역할별 토폴로지', async () => {
  await open(page, `#/node/${cid}/${encodeURIComponent(nodes[0].id)}`);
  for (const n of nodes) {
    await page.selectOption('#target', n.id);
    const need = n.attrs.role === 'control-plane' ? 'api' : 'cni';
    assert(await page.locator(`#graph [data-node="${need}"]`).count() === 1, `${n.name} ${need}`);
  }
});

await check('L05', 'Namespace: 목록 = 실제 Pod 네임스페이스, Node 이동 시 cluster 유지', async () => {
  const nss = [...new Set(Object.values(snap.entities).filter((e) => e.kind === 'Pod').map((e) => e.namespace))];
  await open(page, `#/namespace/${cid}/kube-system`);
  const opts = await page.$$eval('#target option', (o) => o.map((x) => x.value));
  assert(nss.every((n) => opts.includes(n)), 'namespaces listed');
  const wl = await page.locator('#graph [data-node^="wl/"]').first();
  await wl.click();
  const btn = page.locator('#detail button:has-text("Node →")').first();
  await btn.click();
  assert(page.url().includes(`#/node/${cid}/`), 'navigated with cluster ' + page.url());
});

await check('L06', 'Fleet: LIVE 카드와 DEMO 카드 구분, drill-down', async () => {
  await open(page, '#/fleet');
  const live = await page.innerText(`#fleet [data-cluster="${cid}"]`);
  assert(live.includes('LIVE'), 'live card');
  assert((await page.innerText('#fleet [data-cluster="prod-a"]')).includes('DEMO'), 'demo card');
  await page.click(`#fleet [data-cluster="${cid}"]`);
  assert(page.url().endsWith(`#/cluster/${cid}`), 'drill-down');
});

await check('L07', '15초 주기 자동 갱신 (수집 시각 변경)', async () => {
  await open(page, `#/cluster/${cid}`);
  const a = await page.innerText('#stamp');
  await page.waitForFunction((x) => document.getElementById('stamp').textContent !== x, a, { timeout: 40000 });
});

await check('L08', '390×844: 페이지 가로 넘침 없음, Inspector 접근', async () => {
  const p = await newPage({ viewport: { width: 390, height: 844 } });
  for (const r of [`#/cluster/${cid}`, `#/namespace/${cid}/kube-system`, `#/node/${cid}/${encodeURIComponent(nodes[0].id)}`, '#/fleet']) {
    await open(p, r);
    const over = await p.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert(over <= 1, `${r} overflow ${over}`);
  }
  await p.screenshot({ path: path.join(OUT, 'live-fleet-390.png'), fullPage: true });
  await p.context().close();
});

await check('L09', '외부 요청 0 · 콘솔 오류 0 (CDN 주입 스크립트 제외)', async () => {
  assert(!external.length, external.join(', '));
  assert(!errors.length, errors.join(' | '));
});

await browser.close();
const pass = results.filter((r) => r.pass).length;
const txt = `LIVE E2E ${new Date().toISOString()} target=${new URL(BASE).host}\n` + results.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.id} ${r.name}${r.pass ? '' : '  → ' + r.error}`).join('\n') + `\n${pass}/${results.length} passed\n`;
fs.writeFileSync(path.join(OUT, 'live-e2e-result.txt'), txt);
console.log(txt);
process.exit(pass === results.length ? 0 : 1);
