// Browser E2E for app/ (docs/04-acceptance.md). Offline: every non-localhost request is blocked and recorded.
// Playwright is NOT a project dependency. Resolve an existing local install:
//   PLAYWRIGHT_MODULE=/path/to/node_modules/playwright node tests/e2e/run-e2e.mjs
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '../lib/serve.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
let pw;
try { pw = require(process.env.PLAYWRIGHT_MODULE || 'playwright'); } catch {
  console.error('Playwright not found. Set PLAYWRIGHT_MODULE to an existing local install (no network install is performed).');
  process.exit(2);
}
const OUT = path.join(here, 'output');
fs.mkdirSync(OUT, { recursive: true });

const { server, url } = await serve(path.join(here, '../../app'));
const browser = await pw.chromium.launch();
const results = [];
const external = [];
const errors = [];

async function newPage(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...opts });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    if (u.hostname === '127.0.0.1' || u.protocol === 'data:') return route.continue();
    external.push(route.request().url());
    return route.abort();
  });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return page;
}
async function open(page, hash) {
  await page.goto(url + 'index.html' + hash);
  await page.waitForSelector('body[data-ready=true]');
  const want = hash.split('/')[1] || 'cluster';
  await page.waitForFunction((w) => document.body.dataset.page === w && location.hash.length > 1, want);
}
async function check(id, name, fn) {
  try { await fn(); results.push({ id, name, pass: true }); }
  catch (e) { results.push({ id, name, pass: false, error: String(e.message || e).split('\n')[0] }); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
const text = (page, sel) => page.locator(sel).first().innerText();
const kpi = async (page) => page.$$eval('#stats .stat b', (els) => els.map((e) => e.textContent));

const page = await newPage();

await check('A01', 'Cluster 기본 화면: v0.1 배치(23 노드/27 연결/6 영역) 및 KPI', async () => {
  await open(page, '#/cluster/prod-a');
  assert(await page.locator('#graph [data-node]').count() === 23, 'node count');
  assert(await page.locator('#graph [data-edge]').count() === 27, 'edge count');
  assert(await page.locator('#graph rect.zone').count() === 6, 'zones');
  assert((await kpi(page)).join('|') === '정상|790 RPS|42 ms|0.2%|480 QPS|4 ms', 'kpi ' + (await kpi(page)).join('|'));
  assert((await text(page, '#heading')) === 'Kubernetes Health & Traffic Topology', 'heading');
});

await check('A02', '4개 메뉴 전환 · 현재 범위/Cluster 표시', async () => {
  for (const [p, h] of [['namespace', 'Namespace Health & Traffic Topology'], ['node', 'Node Health & Traffic Topology'], ['fleet', 'Multi-Cluster Overview'], ['cluster', 'Kubernetes Health & Traffic Topology']]) {
    await page.click(`#nav [data-page=${p}]`);
    assert(await page.getAttribute(`#nav [data-page=${p}]`, 'aria-current') === 'page', 'aria-current ' + p);
    assert((await text(page, '#heading')) === h, 'heading ' + p);
    assert(await page.evaluate(() => document.body.dataset.page) === p, 'page ' + p);
  }
  await page.selectOption('#cluster', 'prod-b');
  assert((await text(page, '#scope')).startsWith('prod-b / Calico'), 'scope tag');
  assert(page.url().endsWith('#/cluster/prod-b'), 'url keeps cluster');
});

await check('A03', 'Namespace web/api/kube-system 전환 및 Pod/외부 의존', async () => {
  await open(page, '#/namespace/prod-a/web');
  for (const [ns, must] of [['web', ['nginx-01', 'nginx-02', 'pvc', 'dns', 'other']], ['api', ['backend-01', 'nostorage', 'dns', 'external']], ['kube-system', ['dns', 'api', 'etcd', 'upstream']]]) {
    await page.selectOption('#target', ns);
    for (const id of must) assert(await page.locator(`#graph [data-node="${id}"]`).count() === 1, `${ns} missing ${id}`);
  }
});

await check('A04', 'Worker / Control-Plane 별 토폴로지와 독립 Health', async () => {
  await open(page, '#/node/prod-b/w2');
  assert(await page.locator('#graph [data-node=cni]').count() === 1, 'worker cni');
  assert((await kpi(page))[1] === '장애', 'datapath critical');
  assert((await kpi(page))[0] === 'True', 'Node Ready stays True');
  for (const id of ['cp1', 'cp2', 'cp3']) {
    await page.selectOption('#target', id);
    assert(await page.locator('#graph [data-node=etcd]').count() === 1, 'cp etcd ' + id);
  }
  assert((await kpi(page))[5] === 'FOLLOWER', 'cp3 follower');
  await page.selectOption('#target', 'cp1');
  assert((await kpi(page))[5] === 'LEADER', 'cp1 leader');
});

await check('A05', 'Namespace → Node → Namespace 이동 시 cluster_id 유지', async () => {
  await open(page, '#/namespace/dev-c/web');
  await page.click('#graph [data-node="nginx-02"]');
  await page.click('#detail button:has-text("Node → Worker-02")');
  assert(page.url().endsWith('#/node/dev-c/w2'), 'to node ' + page.url());
  assert(await page.inputValue('#cluster') === 'dev-c', 'cluster select');
  await page.click('#graph [data-node="nginx-02"]');
  await page.click('#detail button:has-text("Namespace → web")');
  assert(page.url().endsWith('#/namespace/dev-c/web'), 'back to ns ' + page.url());
  await page.goBack();
  assert(page.url().endsWith('#/node/dev-c/w2'), 'history back ' + page.url());
});

await check('A06', 'Fleet 선택 및 drill-down · Cluster별 시나리오 독립', async () => {
  await open(page, '#/cluster/prod-a');
  await page.selectOption('#scenario', 'etcd');
  await page.click('#nav [data-page=fleet]');
  assert(await page.locator('#fleet [data-cluster]').count() === 3, '3 cards');
  const a = await text(page, '#fleet [data-cluster=prod-a]');
  const b = await text(page, '#fleet [data-cluster=prod-b]');
  assert(a.includes('etcd 디스크 지연') && b.includes('Worker-02 CNI 장애'), 'independent scenarios');
  await page.click('#fleet [data-cluster=prod-b]');
  assert(page.url().endsWith('#/cluster/prod-b'), 'drill-down');
  assert(await page.inputValue('#scenario') === 'cni', 'prod-b keeps cni');
  await page.selectOption('#cluster', 'prod-a');
  assert(await page.inputValue('#scenario') === 'etcd', 'prod-a keeps etcd');
});

await check('A07', '시나리오별 KPI/연결선/Inspector/표 일관 변경', async () => {
  await open(page, '#/cluster/prod-a');
  const expect = { normal: '정상|790 RPS', cni: '장애|510 RPS', dns: '경고|660 RPS', etcd: '경고|790 RPS', vip: '장애|0 RPS', stale: '미관측|790 RPS (stale)' };
  for (const [sc, k] of Object.entries(expect)) {
    await page.selectOption('#scenario', sc);
    const v = await kpi(page);
    assert(v.slice(0, 2).join('|') === k, `${sc}: ${v.join('|')}`);
    await page.screenshot({ path: path.join(OUT, `cluster-${sc}.png`), fullPage: true });
  }
  await page.selectOption('#scenario', 'cni');
  assert(await page.getAttribute('#graph [data-node=cni2]', 'data-health') === 'critical', 'node');
  assert(await page.getAttribute('#graph [data-edge="svc-web-nginx-02"]', 'data-state') === 'bad', 'edge');
  assert((await text(page, '#detail')).includes('28%'), 'inspector');
  assert((await text(page, '#table')).includes('0/1'), 'table');
  assert((await text(page, '#signals')).includes('Policy drop 28%'), 'signals');
});

await check('A08', 'Storage 시나리오: Cluster 화면 비활성 + 안내', async () => {
  await open(page, '#/cluster/prod-a');
  assert(await page.locator('#scenario option[value=storage]').isDisabled(), 'disabled');
  await page.click('#nav [data-page=namespace]');
  assert(!(await page.locator('#scenario option[value=storage]').isDisabled()), 'enabled on namespace');
  await page.selectOption('#scenario', 'storage');
  assert(await page.getAttribute('#graph [data-node=nas]', 'data-health') === 'critical', 'nas critical');
  await page.click('#nav [data-page=cluster]');
  assert(await page.locator('#banner').isVisible(), 'banner');
  await page.selectOption('#scenario', 'normal');
});

await check('A09', 'Ingress/Egress/CNI/DNS/Storage/Control/Internal 필터', async () => {
  await open(page, '#/namespace/prod-a/web');
  for (const f of ['ingress', 'egress', 'cni', 'dns', 'storage', 'control', 'internal']) {
    await page.click(`#filters [data-filter=${f}]`);
    assert(await page.getAttribute(`#filters [data-filter=${f}]`, 'aria-pressed') === 'true', 'pressed ' + f);
    const states = await page.$$eval('#graph [data-edge]', (els) => els.map((e) => [e.dataset.cat, e.getAttribute('opacity'), e.querySelector('path').getAttribute('class')]));
    for (const [cat, op, cls] of states) {
      const match = cat === f || (f === 'storage' && cls.includes('logical'));
      assert((op === '1') === match, `${f}: ${cat} opacity ${op}`);
    }
    assert((await text(page, '[data-testid=filter-note]')).includes('0이 아님'), 'hidden ≠ 0 note');
  }
  await open(page, '#/cluster/prod-a');
  await page.click('#filters [data-filter=dns]');
  const note = await text(page, '[data-testid=filter-note]');
  assert(note.includes('3/27'), 'cluster dns 3/27: ' + note);
});

await check('A10a', '흐름 일시정지/재개', async () => {
  await open(page, '#/cluster/prod-a');
  const pos = () => page.$$eval('#graph circle.particle', (els) => els.slice(0, 5).map((e) => e.getAttribute('cx') + ',' + e.getAttribute('cy')).join(' '));
  assert(await page.locator('#graph circle.particle').count() > 10, 'particles exist');
  const p1 = await pos(); await page.waitForTimeout(300); const p2 = await pos();
  assert(p1 !== p2, 'moving');
  await page.click('#pause');
  assert(await page.getAttribute('#pause', 'aria-pressed') === 'true', 'pressed');
  const q1 = await pos(); await page.waitForTimeout(300); const q2 = await pos();
  assert(q1 === q2, 'paused');
  await page.click('#pause');
  await page.waitForTimeout(300);
  assert(q2 !== (await pos()), 'resumed');
  await page.screenshot({ path: path.join(OUT, 'cluster-1440x900.png') });
});

await check('A10b', 'prefers-reduced-motion: 기본 정지, 입자 숨김', async () => {
  const p = await newPage({ reducedMotion: 'reduce' });
  await open(p, '#/cluster/prod-a');
  assert((await p.innerText('#pause')) === '흐름 재생', 'paused by default');
  const disp = await p.$eval('#graph circle.particle', (e) => getComputedStyle(e).display);
  assert(disp === 'none', 'hidden: ' + disp);
  await p.context().close();
});

await check('A10c', '키보드 탐색: Tab/Enter로 구성요소 선택, 상태 텍스트', async () => {
  await open(page, '#/cluster/prod-a');
  await page.focus('#graph [data-node=dns]');
  await page.keyboard.press('Enter');
  assert((await text(page, '#detail h2')) === 'CoreDNS', 'inspector');
  await page.keyboard.press('Tab');
  const next = await page.evaluate(() => document.activeElement.dataset.node);
  assert(next, 'tab moves to next node');
  const lbl = await page.getAttribute('#graph [data-node=nas]', 'aria-label');
  assert(lbl.includes('미관측'), 'status in aria-label');
  await page.selectOption('#scenario', 'cni');
  assert((await page.locator('#graph [data-node=cni2] .badge').textContent()) === '장애', 'text badge');
  await page.selectOption('#scenario', 'normal');
});

await check('A11', '논리 관계 정적 점선 · 추정 경로 표시 · 단위/시각 명시', async () => {
  await open(page, '#/namespace/prod-a/kube-system');
  const inf = await page.$eval('#graph [data-edge="dns-upstream"] path', (e) => [e.getAttribute('class'), e.querySelector('title')?.textContent]);
  assert(inf[0].includes('unknown') && inf[1].includes('Inferred'), 'inferred: ' + inf);
  assert((await text(page, '#stamp')).includes('관측 2026-11-27') && (await text(page, '#stamp')).includes('집계 60s'), 'stamp');
  await page.click('#graph [data-node=dns]');
  await page.click('#detail details summary');
  assert((await text(page, '#detail details')).includes('60s'), 'metric window');
});

await check('A12', 'Unknown/Stale/미관측/0 구별', async () => {
  await open(page, '#/cluster/dev-c');
  await page.selectOption('#scenario', 'stale');
  assert((await kpi(page))[0] === '미관측', 'health unknown');
  assert((await page.locator('#graph .node.unknown').count()) >= 20, 'unknown boxes');
  assert((await page.locator('#graph .badge:text("STALE")').count()) > 0, 'stale badge');
  await page.selectOption('#scenario', 'vip');
  assert((await kpi(page))[1] === '0 RPS' && (await kpi(page))[2] === 'N/A', '0 vs N/A');
  await page.selectOption('#scenario', 'dns');
});

await check('A14', '동명 Node가 다른 클러스터에 있어도 데이터 혼합 없음', async () => {
  await open(page, '#/node/prod-a/w2');
  const a = await text(page, '#detail');
  await page.selectOption('#cluster', 'prod-b');
  const b = await text(page, '#detail');
  const uid = (t) => (t.match(/UID\s*\n?\s*(demo-[\w-]+)/) || [])[1];
  assert(uid(a) && uid(b) && uid(a) !== uid(b), `uids ${uid(a)} ${uid(b)}`);
  assert(a.includes('prod-a') && b.includes('prod-b'), 'cluster_id shown');
  assert(page.url().endsWith('#/node/prod-b/w2'), 'url');
});

await check('A15', '1440×900 / 390×844 메뉴·상세 접근, 페이지 가로 스크롤 없음', async () => {
  for (const [w, h] of [[1440, 900], [390, 844]]) {
    const p = await newPage({ viewport: { width: w, height: h } });
    for (const route of ['#/cluster/prod-a', '#/namespace/prod-a/web', '#/node/prod-a/w2', '#/fleet']) {
      await open(p, route);
      const over = await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      assert(over <= 1, `${w}x${h} ${route} page overflow ${over}px`);
      for (const b of ['cluster', 'namespace', 'node', 'fleet']) assert(await p.locator(`#nav [data-page=${b}]`).isVisible(), 'nav ' + b);
      if (route !== '#/fleet') {
        await p.locator('#detail').scrollIntoViewIfNeeded();
        assert(await p.locator('#detail h2').isVisible(), 'inspector visible');
      }
      await p.screenshot({ path: path.join(OUT, `${route.split('/')[1]}-${w}x${h}.png`), fullPage: true });
    }
    await p.context().close();
  }
});

await check('A16', '외부 요청 0건 · 콘솔 오류 0건 (A01~A15 전체 구간)', async () => {
  assert(external.length === 0, 'external: ' + external.join(', '));
  assert(errors.length === 0, 'errors: ' + errors.join(' | '));
});

await browser.close();
server.close();

const pass = results.filter((r) => r.pass).length;
const lines = results.map((r) => `${r.pass ? 'PASS' : 'FAIL'}  ${r.id.padEnd(5)} ${r.name}${r.pass ? '' : '  → ' + r.error}`);
const summary = `E2E (chromium ${browser.version?.() ?? ''}) ${new Date().toISOString()}\n${lines.join('\n')}\n${pass}/${results.length} passed · external requests: ${external.length} · console errors: ${errors.length}\n`;
fs.writeFileSync(path.join(OUT, 'e2e-result.txt'), summary);
console.log(summary);
process.exit(pass === results.length ? 0 : 1);
