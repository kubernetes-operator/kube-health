// Bootstrap: adapter → store → views → components.
import { $, h, s, stext, activatable } from './util/dom.js';
import { createMockAdapter } from './adapters/mock/mock-adapter.js';
import { SCENARIO_SUPPORT } from './adapters/mock/scenarios.js';
import { createStore, parseHash, toHash } from './shell/store.js';
import { clusterView } from './views/cluster-view.js';
import { namespaceView } from './views/namespace-view.js';
import { nodeView } from './views/node-view.js';
import { fleetView } from './views/fleet-view.js';
import { renderGraph } from './topology/renderer.js';
import { createAnimator } from './topology/animator.js';
import { renderInspector } from './components/inspector.js';
import { renderTable } from './components/table.js';
import { healthLabel } from './domain/model.js';
import { createLiveAdapter } from './adapters/live/live-adapter.js';
import { clusterLive } from './views/live/cluster-live.js';
import { namespaceLive } from './views/live/namespace-live.js';
import { nodeLive } from './views/live/node-live.js';
import { renderLogin } from './components/login.js';
import { renderAdmin } from './components/admin.js';
import { api } from './util/api.js';
import { serviceLive } from './views/live/service-live.js';
import { renderVitals } from './components/vitals.js';

const adapter = createMockAdapter();
let rerender = () => {};

// ---- authentication gate (hub backend). No backend (static preview) → DEMO only, no login.
let me = null;
const authInfo = await fetch('api/v1/auth/me', { cache: 'no-store', credentials: 'same-origin' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
if (authInfo?.auth && !authInfo.user) {
  for (const id of ['tools', 'stats', 'details', 'fleet', 'banner']) $(id).classList.add('hidden');
  $('heading').textContent = 'Kubernetes Health & Traffic Topology';
  $('subtitle').textContent = '로그인이 필요합니다';
  $('scope').textContent = 'LOGIN';
  $('nav').classList.add('hidden');
  document.querySelector('.shell label').classList.add('hidden');
  $('mode-tag').classList.add('hidden');
  $('login').classList.remove('hidden');
  document.body.dataset.page = 'login';
  document.body.dataset.ready = 'true';
  await renderLogin($('login'), { auth: authInfo.auth });
  location.reload();
  await new Promise(() => {}); // stop here until reload
}
if (authInfo?.user) {
  me = authInfo.user;
  $('user-box').classList.remove('hidden');
  $('user-name').textContent = `${me.username} (${me.role})`;
  if (me.role === 'admin') $('nav-admin').classList.remove('hidden');
  $('logout-btn').addEventListener('click', async () => { await api('POST', 'auth/logout').catch(() => {}); location.hash = ''; location.reload(); });
  if (me.source === 'sso') $('pw-btn').classList.add('hidden'); // password is managed by the IdP
  $('pw-btn').addEventListener('click', async () => {
    const current = prompt('현재 비밀번호'); if (!current) return;
    const next = prompt('새 비밀번호 (8자 이상)'); if (!next) return;
    try { await api('POST', 'auth/password', { current, new: next }); alert('변경되었습니다. 다시 로그인하세요.'); location.reload(); } catch (e) { alert(e.message); }
  });
}
// LIVE first (same-origin hub). Falls back to DEMO-only when no backend is present.
const live = authInfo?.user ? await createLiveAdapter({ onUpdate: (cid) => rerender(cid), onUnauthorized: () => location.reload() }) : null;
$('mode-tag').textContent = live ? 'LIVE + DEMO' : 'DEMO / OFFLINE';
let services = [];
async function loadServices() { try { services = live ? await api('GET', 'services') : []; } catch { services = []; } }
await loadServices();
if (live) $('nav-service').classList.remove('hidden');
const liveClusters = live ? live.listClusters() : [];
const liveIds = new Set(liveClusters.map((c) => c.cluster_id));
const clusters = [...liveClusters, ...adapter.listClusters()];
const scenarios = adapter.scenarios();
const scenarioLabels = Object.fromEntries(scenarios.map((x) => [x.id, x.label]));
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = createStore({ clusters, reducedMotion: reduced });
const animator = createAnimator();
animator.setPaused(store.get().paused);

// expose read-only hooks for automated tests (no data mutation)
window.__khealth = { store, animator, adapter, live };

let firstRender = true;
let metricsOpen = false;

function snapshotFor(cid) {
  if (liveIds.has(cid) || live?.status(cid)?.registered) return live.getSnapshot(cid);
  const st = store.get();
  return adapter.getSnapshot(cid, st.scenarios[cid]);
}

function loadingView(st) {
  const stt = live?.status(st.cluster);
  return {
    page: st.page, live: true, heading: 'Kubernetes Health & Traffic Topology', subtitle: 'LIVE 데이터 수집 대기', scopeTag: `${st.cluster} · LIVE`,
    filters: [], stats: [], target: null, banner: `실데이터 스냅샷을 아직 받지 못했습니다 (${stt?.error ?? '수집 중'}). 15초 주기로 재시도합니다. 값은 0이나 정상으로 표시하지 않습니다.`,
    graph: { title: '01 / Live topology', hint: '', viewBox: [1240, 200], minWidth: 600, zones: [], nodes: [], edges: [], legend: [] },
    defaultSelected: null, inspect: () => ({ kicker: 'LIVE', title: '수집 대기', health: 'unknown', rows: [], meta: [], metrics: [], source: 'health-api', note: '', actions: [] }),
    table: { title: '03 / Workloads', hint: '', cols: [], rows: [] }, signals: { title: '04 / Health signals', hint: '', cols: [], rows: [] }, stamp: 'LIVE · 대기', footer: '',
  };
}

function serviceEmpty(msg) {
  return { page: 'service', live: true, heading: 'Service Health & Traffic Topology', subtitle: 'Service quality / vital signs / namespaces grouped by service', scopeTag: 'SERVICE', filters: [], stats: [], target: null, banner: msg,
    graph: { title: '01 / Service live topology', hint: '', viewBox: [1160, 120], minWidth: 600, zones: [], nodes: [], edges: [], legend: [] }, defaultSelected: null,
    inspect: () => ({ kicker: 'SERVICE', title: '서비스 없음', health: 'unknown', rows: [], meta: [], metrics: [], source: '', note: '', actions: [] }),
    table: { title: '03 / Workloads in service', hint: '', cols: [], rows: [] }, signals: { title: '04 / Vital signals', hint: '', cols: [], rows: [] }, stamp: 'SERVICE', footer: '' };
}

function buildView(st) {
  if (st.page === 'service') {
    if (!live) return serviceEmpty('Service Overview는 LIVE 백엔드(hub)에서만 사용할 수 있습니다.');
    if (!services.length) return serviceEmpty(me?.role === 'admin' ? '정의된 서비스가 없습니다. Admin → 서비스에서 이름을 정하고 네임스페이스를 묶어 주세요.' : '정의된 서비스가 없습니다. 관리자에게 서비스 정의를 요청하세요.');
    const def = services.find((x) => x.id === st.service) ?? services[0];
    const snaps = Object.fromEntries([...new Set(def.members.map((m) => m.cluster_id))].map((cid) => [cid, live.getSnapshot(cid)]).filter(([, v]) => v));
    const vm = serviceLive(def, snaps, { selected: st.selected });
    vm.target = { label: 'Service', value: def.id, options: services.map((x) => ({ value: x.id, label: x.name })) };
    return vm;
  }
  if (st.page === 'fleet') return fleetView(clusters.map((c) => snapshotFor(c.cluster_id)).filter(Boolean), scenarioLabels);
  const snap = snapshotFor(st.cluster);
  if (!snap) return loadingView(st);
  if (snap.live) {
    const stt = live.status(st.cluster);
    const vm = st.page === 'namespace' ? namespaceLive(snap, st.ns) : st.page === 'node' ? nodeLive(snap, st.node) : clusterLive(snap);
    if (stt.error) vm.banner = `최근 갱신 실패 (${stt.error}, ${stt.failures}회). 마지막 수집값을 표시 중이며 수집 시각을 확인하세요.`;
    else if (stt.stale) vm.banner = `${stt.source === 'agent' ? '에이전트' : '수집기'} 마지막 수신 ${stt.lastSeen ? Math.round((Date.now() - Date.parse(stt.lastSeen)) / 1000) + '초 전' : '없음'} — Stale. 표시 값은 최신이 아니며 정상으로 간주하지 않습니다.`;
    return vm;
  }
  if (st.page === 'namespace') return namespaceView(snap, st.ns);
  if (st.page === 'node') return nodeView(snap, st.node);
  return clusterView(snap);
}

// ---------------------------------------------------------------- shell
$('cluster').replaceChildren(...clusters.map((c) => h('option', { value: c.cluster_id, text: `${c.name} (${c.live ? 'LIVE' : 'DEMO'})` })));
$('cluster').addEventListener('change', (e) => {
  const st = store.get();
  store.go({ cluster: e.target.value, page: st.page === 'fleet' ? 'cluster' : st.page });
});
$('nav').addEventListener('click', (e) => {
  const p = e.target.closest('button')?.dataset.page;
  if (p) { store.go({ page: p }); window.scrollTo(0, 0); }
});
$('target').addEventListener('change', (e) => {
  const st = store.get();
  store.set(st.page === 'namespace' ? { ns: e.target.value, selected: null } : st.page === 'service' ? { service: e.target.value, selected: null } : { node: e.target.value, selected: null });
});
$('scenario').addEventListener('change', (e) => { store.set({ selected: null }, { silent: true }); store.setScenario(store.get().cluster, e.target.value); });
$('pause').addEventListener('click', () => { store.set({ paused: !store.get().paused }); });
window.addEventListener('hashchange', () => {
  if (location.hash === toHash(store.get())) return; // our own push/replace
  store.go(parseHash(location.hash));
});

// ---------------------------------------------------------------- render
function renderShell(st, vm) {
  for (const b of $('nav').querySelectorAll('button')) {
    const on = b.dataset.page === st.page;
    b.classList.toggle('active', on);
    if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  }
  $('cluster').value = st.cluster;
  $('heading').textContent = vm.heading;
  $('subtitle').textContent = vm.subtitle;
  $('scope').textContent = vm.scopeTag;
  document.title = `${vm.heading} · ${st.page === 'fleet' ? 'ALL' : st.cluster} (DEMO)`;
  $('stamp').textContent = vm.stamp;
  $('footer').textContent = vm.footer;
  $('stats').replaceChildren(...vm.stats.map((x) => h('div', { class: 'stat' },
    h('small', { text: x.label }), h('b', { class: x.cls || null, text: x.value }), h('small', { text: x.desc }))));
}

function renderToolbar(st, vm) {
  const isFleet = st.page === 'fleet';
  $('tools').classList.toggle('hidden', isFleet);
  if (isFleet) return;
  const hasTarget = !!vm.target;
  $('targetLabel').classList.toggle('hidden', !hasTarget);
  $('target').classList.toggle('hidden', !hasTarget);
  if (hasTarget) {
    $('targetLabel').textContent = vm.target.label;
    $('target').setAttribute('aria-label', vm.target.label + ' 선택');
    $('target').replaceChildren(...vm.target.options.map((o) => h('option', { value: o.value, text: o.label })));
    $('target').value = vm.target.value;
  }
  const lbl = $('scenarioLabel');
  lbl.className = hasTarget ? 'muted' : '';
  lbl.replaceChildren(hasTarget ? '시나리오' : h('strong', { text: '시나리오' }));
  if (vm.live) {
    $('scenario').replaceChildren(h('option', { value: 'live', text: '실데이터 (LIVE · 시나리오 없음)' }));
    $('scenario').disabled = true;
  } else {
  $('scenario').disabled = false;
  const supported = SCENARIO_SUPPORT[st.page];
  $('scenario').replaceChildren(...scenarios.map((x) => h('option', {
    value: x.id,
    disabled: !supported.includes(x.id),
    text: supported.includes(x.id) ? x.label : `${x.label} (이 화면 미지원)`,
  })));
  $('scenario').value = st.scenarios[st.cluster];
  }
  $('filters').replaceChildren(...vm.filters.map(([key, label]) => h('button', {
    type: 'button', class: st.filter === key ? 'active' : null, 'aria-pressed': st.filter === key ? 'true' : 'false', 'data-filter': key, text: label,
    onclick: () => store.set({ filter: key }),
  })));
  $('pause').textContent = st.paused ? '흐름 재생' : '흐름 일시정지';
  $('pause').setAttribute('aria-pressed', st.paused ? 'true' : 'false');
}

function select(id) {
  store.set({ selected: id });
}

function navigate(route) {
  store.go(route);
  window.scrollTo(0, 0);
}

function renderDetails(st, vm) {
  $('banner').classList.toggle('hidden', !vm.banner);
  $('banner').textContent = vm.banner || '';
  const ids = new Set(vm.graph.nodes.map((n) => n.id));
  const selected = ids.has(st.selected) ? st.selected : vm.defaultSelected;
  $('graphTitle').textContent = vm.graph.title;
  $('graphHint').textContent = vm.graph.hint;
  const focused = document.activeElement?.closest?.('[data-node]')?.dataset.node;
  const out = renderGraph($('graph'), vm.graph, { filter: st.filter, selected, onSelect: select });
  animator.set(out.particles);
  if (focused) $('graph').querySelector(`[data-node="${CSS.escape(focused)}"]`)?.focus();
  $('legend').replaceChildren(
    ...vm.graph.legend.map((l) => h('span', {}, l.sample !== undefined ? h('i', { class: 'sample ' + l.sample }) : null, l.text)),
    h('span', { class: 'filter-note', 'data-testid': 'filter-note', text: st.filter === 'all' ? `연결 ${out.total}개 표시` : `필터: 연결 ${out.shown}/${out.total}개 표시 · 흐린 연결은 숨김이며 0이 아님` }),
  );
  renderInspector($('detail'), vm.inspect(selected), { onNavigate: navigate });
  const det = $('detail').querySelector('details');
  if (det) { det.open = metricsOpen; det.addEventListener('toggle', () => { metricsOpen = det.open; }); }
  $('tableTitle').textContent = vm.table.title;
  $('tableHint').textContent = vm.table.hint;
  renderTable($('table'), vm.table, { onSelect: (id) => ids.has(id) && select(id), selected });
  $('signalsTitle').textContent = vm.signals.title;
  $('signalsHint').textContent = vm.signals.hint;
  renderTable($('signals'), vm.signals);
}

function renderFleet(vm) {
  const cards = vm.fleet.cards.map((c) => {
    const cls = { critical: 'bad', degraded: 'warn', unknown: 'unknown' }[c.health] || 'ok';
    const open = () => navigate({ page: 'cluster', cluster: c.cluster_id });
    const panel = h('section', { class: 'panel ' + cls, tabindex: 0, role: 'link', 'data-cluster': c.cluster_id, 'aria-label': `${c.name}, ${healthLabel(c.health)} — Cluster Overview 열기` },
      h('small', { text: c.kicker }),
      h('h2', { text: c.name }),
      h('b', { class: 'status-' + cls, text: healthLabel(c.health) }),
      ...c.lines.map(([k, v]) => h('div', { class: 'line' }, h('span', { text: k }), h('b', { text: v }))),
      h('button', { type: 'button', tabindex: -1, text: 'Cluster Overview 열기' }));
    activatable(panel, open);
    return panel;
  });
  // independent collection boundary diagram (data-collection links only, not service traffic)
  const svgEl = s('svg', { viewBox: '0 0 1160 300', role: 'img', 'aria-label': '클러스터별 독립 수집 경계' });
  svgEl.style.minWidth = '750px';
  s('rect', { x: 390, y: 20, width: 380, height: 55, rx: 5, fill: 'white', stroke: '#87939d' }, svgEl);
  stext(svgEl, 580, 43, 'Central Health API / Fleet UI', '', { 'text-anchor': 'middle', 'font-size': 15, 'font-weight': 600 });
  stext(svgEl, 580, 62, 'cluster_id · tenant · freshness · capability', '', { 'text-anchor': 'middle', 'font-size': 11, fill: '#64748b' });
  const nC = vm.fleet.cards.length;
  const bw = Math.min(330, (1100 - (nC - 1) * 25) / nC);
  vm.fleet.cards.forEach((c, i) => {
    const x = 30 + i * (bw + 25);
    const mid = x + bw / 2;
    const lost = c.collector !== 'Synthetic / not connected';
    const fs = bw < 300 ? 11 : 13;
    s('path', { d: `M${mid} 120V96H580V75`, stroke: lost ? '#9aa6af' : '#78848e', 'stroke-dasharray': lost ? '2 5' : '5 4', fill: 'none' }, svgEl);
    s('rect', { x, y: 120, width: bw, height: 150, rx: 5, fill: '#f9fafb', stroke: c.live ? '#26323d' : '#9aa6af', 'stroke-dasharray': c.live ? '' : '5 4' }, svgEl);
    stext(svgEl, mid, 145, `${c.name}${c.live ? ' · LIVE' : ' · DEMO'}`, '', { 'text-anchor': 'middle', 'font-size': 14, 'font-weight': 600 });
    s('rect', { x: x + 15, y: 160, width: bw - 30, height: 40, rx: 4, fill: 'white', stroke: '#87939d' }, svgEl);
    stext(svgEl, mid, 184, `${c.collectorLabel ?? 'Local Collector (DEMO)'}${lost ? ' · STALE' : ''}`, '', { 'text-anchor': 'middle', 'font-size': fs });
    s('rect', { x: x + 15, y: 215, width: bw - 30, height: 35, rx: 4, fill: 'white', stroke: '#87939d' }, svgEl);
    stext(svgEl, mid, 237, c.live ? 'K8s API · Prometheus · Hubble' : 'K8s API · Metrics · Flow (가상)', '', { 'text-anchor': 'middle', 'font-size': fs - 1 });
    s('path', { d: `M${mid} 200V215`, stroke: '#78848e' }, svgEl);
  });
  $('fleet').replaceChildren(
    h('div', { class: 'fleet' }, ...cards),
    h('section', { class: 'panel' },
      h('div', { class: 'panel-head' }, h('b', { text: 'Fleet / independent collection boundary' }), h('small', { text: '클러스터별 인증 · 데이터 신선도 · 기능 지원 범위' })),
      h('div', { class: 'canvas' }, svgEl),
      h('div', { class: 'legend', text: '점선: 수집 데이터 연결 · 클러스터 간 서비스 트래픽을 의미하지 않음 · 연결 장애 시 개별 클러스터 Unknown / Stale 처리' })),
  );
}

function renderAdminPage(st) {
  for (const b of $('nav').querySelectorAll('button')) { const on = b.dataset.page === 'admin'; b.classList.toggle('active', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
  for (const id of ['tools', 'stats', 'details', 'fleet', 'banner', 'vitals']) $(id).classList.add('hidden');
  $('admin').classList.remove('hidden');
  $('heading').textContent = 'Administration';
  $('subtitle').textContent = '사용자 · 클러스터 등록 · 표시 정책 · 감사 로그';
  $('scope').textContent = 'ADMIN';
  $('footer').textContent = '관리 작업은 감사 로그에 기록됩니다. 비밀번호와 에이전트 토큰은 해시로만 저장됩니다.';
  animator.clear();
  renderAdmin($('admin'), { me, live, clusters, onClustersChanged: () => live?.refresh(), onServicesChanged: loadServices }).catch((e) => { $('admin').textContent = '관리 화면을 불러오지 못했습니다: ' + e.message; });
  if (location.hash !== '#/admin') history.pushState(null, '', '#/admin');
  document.body.dataset.page = 'admin';
  document.body.dataset.ready = 'true';
}

function render(st) {
  if (st.page === 'admin') {
    if (me?.role === 'admin') return renderAdminPage(st);
    st.page = 'cluster';
  }
  $('admin').classList.add('hidden');
  $('stats').classList.remove('hidden');
  const vm = buildView(st);
  $('vitals').classList.toggle('hidden', !vm.vitals);
  if (vm.vitals) renderVitals($('vitals'), vm, { paused: st.paused }); else $('vitals').replaceChildren();
  renderShell(st, vm);
  renderToolbar(st, vm);
  const isFleet = st.page === 'fleet';
  $('fleet').classList.toggle('hidden', !isFleet);
  $('details').classList.toggle('hidden', isFleet);
  if (isFleet) { animator.clear(); $('banner').classList.add('hidden'); renderFleet(vm); } else renderDetails(st, vm);
  animator.setPaused(st.paused);
  // keep store in sync with the view's resolved target (e.g. fallback namespace/node for this cluster)
  if (vm.target && !isFleet) {
    const key = st.page === 'namespace' ? 'ns' : st.page === 'service' ? 'service' : 'node';
    if (st[key] !== vm.target.value) store.set({ [key]: vm.target.value }, { silent: true });
  }
  const hash = toHash(st);
  if (hash !== location.hash) { history[firstRender ? 'replaceState' : 'pushState'](null, '', hash); }
  firstRender = false;
  document.body.dataset.page = st.page;
  document.body.dataset.ready = 'true';
}

store.subscribe(render);
rerender = (cid) => {
  const st = store.get();
  if (st.page === 'admin') return;
  if (st.page === 'fleet' || st.cluster === cid) {
    const y = window.scrollY;
    render(st);
    window.scrollTo(0, y);
  }
};
store.go(parseHash(location.hash));
