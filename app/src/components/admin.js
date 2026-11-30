// Admin page: users, clusters (agent registration), settings, system, audit. Admin role only (server enforced).
import { h } from '../util/dom.js';
import { api } from '../util/api.js';
import { renderTable } from './table.js';

const panel = (title, hint, ...body) => h('section', { class: 'panel admin-panel' }, h('div', { class: 'panel-head' }, h('b', { text: title }), h('small', { text: hint })), h('div', { class: 'side' }, ...body));
const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
const msg = () => h('div', { class: 'admin-msg', role: 'status' });
const show = (el, text, bad = false) => { el.textContent = text; el.className = 'admin-msg ' + (bad ? 'status-bad' : 'status-ok'); };

export async function renderAdmin(container, { me, live, clusters: allClusters = [], onClustersChanged, onServicesChanged = () => {} }) {
  container.replaceChildren(h('div', { class: 'muted', text: '불러오는 중…' }));
  const [users, clusters, settings, system, audit, services] = await Promise.all(['admin/users', 'admin/clusters', 'admin/settings', 'admin/system', 'admin/audit', 'services'].map((p) => api('GET', p)));
  const reload = () => renderAdmin(container, { me, live, clusters: allClusters, onClustersChanged, onServicesChanged });

  // ---- users
  const uMsg = msg();
  const uTable = h('div', { class: 'tablewrap' });
  renderTable(uTable, { cols: ['사용자', '방식', '역할', '상태', '마지막 로그인', ''], rows: users.map((u) => ({ cells: [{ text: u.username }, { text: u.source === 'sso' ? 'SSO' : '로컬' }, { text: u.role }, { text: u.disabled ? '비활성' : '활성', cls: u.disabled ? 'status-unknown' : '' }, { text: u.lastLogin ? u.lastLogin.replace('T', ' ').slice(0, 19) : '-' }, { text: '' }] })) });
  // action buttons (appended into the last cell of each row)
  uTable.querySelectorAll('tbody tr').forEach((tr, i) => {
    const u = users[i];
    const td = tr.lastElementChild;
    const act = async (fn, okText) => { try { await fn(); show(uMsg, okText); reload(); } catch (e) { show(uMsg, e.message, true); } };
    td.append(...[
      h('button', { type: 'button', text: u.role === 'admin' ? 'viewer로' : 'admin으로', onclick: () => act(() => api('PATCH', `admin/users/${encodeURIComponent(u.username)}`, { role: u.role === 'admin' ? 'viewer' : 'admin' }), '역할 변경됨') }),
      h('button', { type: 'button', text: u.disabled ? '활성화' : '비활성화', onclick: () => act(() => api('PATCH', `admin/users/${encodeURIComponent(u.username)}`, { disabled: !u.disabled }), '상태 변경됨') }),
      u.source === 'sso' ? null : h('button', { type: 'button', text: '비밀번호 재설정', onclick: () => { const pw = prompt(`${u.username}의 새 비밀번호 (8자 이상)`); if (pw) act(() => api('PATCH', `admin/users/${encodeURIComponent(u.username)}`, { password: pw }), '비밀번호가 재설정되었습니다 (기존 세션 만료)'); } }),
      u.username === me.username ? null : h('button', { type: 'button', text: '삭제', onclick: () => { if (confirm(`${u.username} 사용자를 삭제할까요?`)) act(() => api('DELETE', `admin/users/${encodeURIComponent(u.username)}`), '삭제됨'); } }),
    ].filter(Boolean));
    td.className = 'admin-actions';
  });
  const nu = h('input', { name: 'new-username', placeholder: 'username', maxlength: 32, autocomplete: 'off' });
  const np = h('input', { name: 'new-password', type: 'password', placeholder: '8자 이상', maxlength: 256, autocomplete: 'new-password' });
  const nr = h('select', { name: 'new-role' }, h('option', { value: 'viewer', text: 'viewer (조회)' }), h('option', { value: 'admin', text: 'admin (관리)' }));
  const addUser = h('form', { class: 'admin-form' }, field('사용자 이름', nu), field('비밀번호', np), field('역할', nr), h('button', { type: 'submit', text: '사용자 추가' }));
  addUser.addEventListener('submit', async (e) => { e.preventDefault(); try { await api('POST', 'admin/users', { username: nu.value.trim(), password: np.value, role: nr.value }); show(uMsg, '추가됨'); reload(); } catch (x) { show(uMsg, x.message, true); } });

  // ---- clusters
  const cMsg = msg();
  const tokenBox = h('div', { class: 'token-box hidden', role: 'alert' });
  const cTable = h('div', { class: 'tablewrap' });
  const age = (iso) => (iso ? `${Math.round((Date.now() - Date.parse(iso)) / 1000)}초 전` : '수신 없음');
  renderTable(cTable, { cols: ['cluster_id', '이름', '방식', '상태', '마지막 수신', ''], rows: clusters.map((c) => ({ cells: [{ text: c.cluster_id }, { text: c.name }, { text: c.source === 'local' ? 'hub 로컬 수집' : 'agent push' }, { text: c.stale ? (c.ready ? 'Stale' : '대기') : 'OK', cls: c.stale ? 'status-unknown' : '' }, { text: age(c.lastSeen) }, { text: '' }] })) });
  const showToken = (r, verb) => {
    tokenBox.classList.remove('hidden');
    tokenBox.replaceChildren(
      h('b', { text: `${r.cluster_id} 에이전트 토큰 (${verb}) — 지금 한 번만 표시됩니다` }),
      h('code', { class: 'token', text: r.token }),
      h('div', { class: 'muted', text: '대상 클러스터에서 아래처럼 Secret을 만들고 Helm(agent 모드)으로 설치하세요. 토큰을 채팅/문서에 붙여넣지 마세요.' }),
      h('pre', { text: `kubectl create namespace playcehealth\nkubectl -n playcehealth create secret generic kube-health-agent --from-literal=token='<위 토큰>'\nhelm upgrade --install kube-health charts/kube-health -n playcehealth \\\n  --set mode=agent --set cluster.id=${r.cluster_id} --set "cluster.name=${r.name ?? r.cluster_id}" \\\n  --set agent.hubUrl=${location.origin} --set agent.existingSecret=kube-health-agent` }),
      h('button', { type: 'button', text: '숨기기', onclick: () => tokenBox.replaceChildren() || tokenBox.classList.add('hidden') }),
    );
  };
  cTable.querySelectorAll('tbody tr').forEach((tr, i) => {
    const c = clusters[i];
    const td = tr.lastElementChild;
    td.className = 'admin-actions';
    if (c.source !== 'agent') { td.textContent = '-'; return; }
    td.append(
      h('button', { type: 'button', text: '토큰 재발급', onclick: async () => { if (!confirm(`${c.cluster_id}의 토큰을 재발급하면 기존 에이전트 연결이 끊깁니다. 계속할까요?`)) return; try { showToken({ ...(await api('POST', `admin/clusters/${c.cluster_id}/rotate`)), name: c.name }, '재발급'); } catch (e) { show(cMsg, e.message, true); } } }),
      h('button', { type: 'button', text: '삭제', onclick: async () => { if (!confirm(`${c.cluster_id} 등록을 삭제할까요?`)) return; try { await api('DELETE', `admin/clusters/${c.cluster_id}`); show(cMsg, '삭제됨'); onClustersChanged(); reload(); } catch (e) { show(cMsg, e.message, true); } } }),
    );
  });
  const cid = h('input', { name: 'cluster-id', placeholder: 'prod-b', maxlength: 40, autocomplete: 'off' });
  const cname = h('input', { name: 'cluster-name', placeholder: 'Production B', maxlength: 60, autocomplete: 'off' });
  const addCluster = h('form', { class: 'admin-form' }, field('cluster_id', cid), field('표시 이름', cname), h('button', { type: 'submit', text: '클러스터 등록 (토큰 발급)' }));
  addCluster.addEventListener('submit', async (e) => { e.preventDefault(); try { const r = await api('POST', 'admin/clusters', { cluster_id: cid.value.trim(), name: cname.value.trim() }); showToken(r, '신규'); show(cMsg, '등록됨 — 에이전트 설치 후 15초 내 수신됩니다'); onClustersChanged(); cid.value = ''; cname.value = ''; } catch (x) { show(cMsg, x.message, true); } });

  // ---- services (name + selected (cluster, namespace) pairs)
  const svMsg = msg();
  const nsByCluster = clusters.map((c) => {
    const snap = live?.getSnapshot(c.cluster_id);
    const nss = snap ? [...new Set(Object.values(snap.entities).filter((e) => e.kind === 'Pod').map((e) => e.namespace))].sort() : [];
    return { cluster_id: c.cluster_id, name: c.name, nss };
  });
  const svTable = h('div', { class: 'tablewrap' });
  renderTable(svTable, { cols: ['서비스', '네임스페이스', '담당', ''], rows: services.map((x) => ({ cells: [{ text: x.name }, { text: x.members.map((m) => `${m.cluster_id}/${m.namespace}`).join(', ') }, { text: x.owner || '-' }, { text: '' }] })) });
  const svName = h('input', { name: 'svc-name', placeholder: '예: 카페 드 리옹', maxlength: 60, autocomplete: 'off' });
  const svOwner = h('input', { name: 'svc-owner', placeholder: '담당 (선택)', maxlength: 60, autocomplete: 'off' });
  const svFilter = h('input', { name: 'svc-filter', placeholder: '네임스페이스 검색', autocomplete: 'off' });
  let editing = null;
  const boxes = h('div', { class: 'ns-picker' }, ...nsByCluster.map((c) => h('fieldset', {}, h('legend', { text: `${c.name} (${c.cluster_id})` }),
    ...(c.nss.length ? c.nss.map((n) => h('label', { class: 'check ns-item', 'data-ns': n }, h('input', { type: 'checkbox', value: `${c.cluster_id}/${n}` }), h('span', { text: ' ' + n })))
      : [h('span', { class: 'muted', text: '스냅샷 수신 전 — 잠시 후 다시 열어 주세요' })]))));
  svFilter.addEventListener('input', () => { const q = svFilter.value.trim(); boxes.querySelectorAll('.ns-item').forEach((l) => l.classList.toggle('hidden', !!q && !l.dataset.ns.includes(q))); });
  const svBtn = h('button', { type: 'submit', text: '서비스 저장' });
  const svCancel = h('button', { type: 'button', class: 'hidden', text: '편집 취소', onclick: () => reload() });
  const svForm = h('form', { class: 'svc-form' }, h('div', { class: 'admin-form' }, field('서비스 이름', svName), field('담당', svOwner), field('필터', svFilter)), boxes, h('div', { class: 'admin-actions' }, svBtn, svCancel));
  svForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const members = [...boxes.querySelectorAll('input:checked')].map((b) => { const [cluster_id, namespace] = b.value.split('/'); return { cluster_id, namespace }; });
    try {
      if (editing) await api('PATCH', `admin/services/${editing}`, { name: svName.value.trim(), owner: svOwner.value.trim(), members });
      else await api('POST', 'admin/services', { name: svName.value.trim(), owner: svOwner.value.trim(), members });
      show(svMsg, '저장됨 — Service Overview에서 확인하세요'); await onServicesChanged(); reload();
    } catch (x) { show(svMsg, x.message, true); }
  });
  svTable.querySelectorAll('tbody tr').forEach((tr, i) => {
    const x = services[i];
    const td = tr.lastElementChild; td.className = 'admin-actions';
    td.append(
      h('button', { type: 'button', text: '편집', onclick: () => { editing = x.id; svName.value = x.name; svOwner.value = x.owner || ''; boxes.querySelectorAll('input').forEach((b) => { b.checked = x.members.some((m) => `${m.cluster_id}/${m.namespace}` === b.value); }); svBtn.textContent = '변경 저장'; svCancel.classList.remove('hidden'); svName.focus(); } }),
      h('button', { type: 'button', text: '삭제', onclick: async () => { if (!confirm(`서비스 "${x.name}"을(를) 삭제할까요? (네임스페이스/리소스에는 영향 없음)`)) return; try { await api('DELETE', `admin/services/${x.id}`); await onServicesChanged(); show(svMsg, '삭제됨'); reload(); } catch (e) { show(svMsg, e.message, true); } } }),
    );
  });

  // ---- settings
  const sMsg = msg();
  const mask = h('input', { type: 'checkbox', name: 'mask-ips', checked: !!settings.maskInternalIps });
  mask.addEventListener('change', async () => { try { await api('PUT', 'admin/settings', { maskInternalIps: mask.checked }); show(sMsg, '저장됨 · 다음 갱신부터 적용'); } catch (e) { show(sMsg, e.message, true); mask.checked = !mask.checked; } });

  // ---- system
  const sys = [
    ['버전 / 모드', `${system.version} / ${system.mode}`], ['로컬 cluster_id', system.cluster_id], ['수집 주기', system.collectInterval + 's'],
    ['상태 저장소', system.store], ['세션 키', system.auth.sessionKey ? '설정됨' : '없음 (로그인 불가)'], ['마지막 로컬 수집', system.lastCollect ?? 'N/A'],
    ...Object.entries(system.sources || {}).map(([k, v]) => [`소스: ${k}`, `${v.ok ? 'OK' : 'FAIL'} · ${v.detail}`]),
    ['Hubble 스트림', system.hubble ? `${system.hubble.connected ? 'connected' : 'disconnected'} · 수신 ${system.hubble.received}` : '사용 안 함'],
    ...haRows(system.ha),
  ];

  container.replaceChildren(
    h('div', { class: 'admin-grid' },
      panel('사용자', '역할: viewer=조회, admin=관리 · 비밀번호는 해시로만 저장', uTable, addUser, uMsg),
      panel('클러스터', '에이전트가 hub로 스냅샷을 push · 토큰은 해시로만 저장', cTable, addCluster, tokenBox, cMsg),
      panel('설정', '표시 정책', h('label', { class: 'check' }, mask, h('span', { text: ' 내부 IP 마스킹 (예: 192.168.x.x) — API 응답 단계에서 적용' })), sMsg),
      panel('시스템', '수집/저장 상태', ...sys.map(([k, v]) => h('div', { class: 'kv' }, h('span', { text: k }), h('b', { text: String(v) })))),
    ),
    panel('서비스', '사용자가 이름을 정한 네임스페이스 묶음 · (클러스터, 네임스페이스) 단위', svTable, svForm, svMsg),
    panel('감사 로그', '최근 200건 (로그인, 사용자/클러스터/설정 변경)', (() => { const t = h('div', { class: 'tablewrap' }); renderTable(t, { cols: ['시각', '사용자', '동작', '내용'], rows: audit.map((a) => ({ cells: [{ text: a.at.replace('T', ' ').slice(0, 19) }, { text: a.actor }, { text: a.action, cls: a.action === 'login.failed' ? 'status-warn' : '' }, { text: a.detail }] })) }); return t; })()),
  );
}

/** HA rows for the system panel (this page is served by whichever replica the request reached). */
export function haRows(ha) {
  if (!ha) return [];
  const le = ha.leaderElection || {};
  const peers = ha.peers?.peers || [];
  return [
    ['응답한 레플리카', ha.pod],
    ['리더 선출', le.enabled ? `${le.leader ? '이 레플리카가 리더(수집 담당)' : '팔로워'} · 현재 리더 ${le.holder ?? '없음'}${le.lastError ? ' · 오류 ' + le.lastError : ''}` : '사용 안 함 (단일 레플리카)'],
    ['로컬 스냅샷 출처', ha.localFrom ?? 'N/A'],
    ['피어', ha.peers?.enabled ? (peers.length ? peers.map((p) => `${p.peer} ${p.ok === null ? '미확인' : p.ok ? 'OK' : 'FAIL'}`).join(', ') : '없음 (단일 레플리카)') : '사용 안 함'],
    ['상태 동기화', ha.storeSync ? `마지막 재조회 ${ha.storeSync.lastRefresh?.replace('T', ' ').slice(0, 19) ?? 'N/A'} · 쓰기 ${ha.storeSync.writes} · 충돌 재시도 ${ha.storeSync.conflicts}` : 'N/A'],
  ];
}
