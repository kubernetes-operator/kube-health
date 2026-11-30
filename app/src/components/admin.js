// Admin page: users, clusters (agent registration), settings, system, audit. Admin role only (server enforced).
import { h } from '../util/dom.js';
import { api } from '../util/api.js';
import { renderTable } from './table.js';

const panel = (title, hint, ...body) => h('section', { class: 'panel admin-panel' }, h('div', { class: 'panel-head' }, h('b', { text: title }), h('small', { text: hint })), h('div', { class: 'side' }, ...body));
const field = (label, input) => h('label', { class: 'field' }, h('span', { text: label }), input);
const msg = () => h('div', { class: 'admin-msg', role: 'status' });
const show = (el, text, bad = false) => { el.textContent = text; el.className = 'admin-msg ' + (bad ? 'status-bad' : 'status-ok'); };

export async function renderAdmin(container, { me, onClustersChanged }) {
  container.replaceChildren(h('div', { class: 'muted', text: '불러오는 중…' }));
  const [users, clusters, settings, system, audit] = await Promise.all(['admin/users', 'admin/clusters', 'admin/settings', 'admin/system', 'admin/audit'].map((p) => api('GET', p)));
  const reload = () => renderAdmin(container, { me, onClustersChanged });

  // ---- users
  const uMsg = msg();
  const uTable = h('div', { class: 'tablewrap' });
  renderTable(uTable, { cols: ['사용자', '역할', '상태', '마지막 로그인', ''], rows: users.map((u) => ({ cells: [{ text: u.username }, { text: u.role }, { text: u.disabled ? '비활성' : '활성', cls: u.disabled ? 'status-unknown' : '' }, { text: u.lastLogin ? u.lastLogin.replace('T', ' ').slice(0, 19) : '-' }, { text: '' }] })) });
  // action buttons (appended into the last cell of each row)
  uTable.querySelectorAll('tbody tr').forEach((tr, i) => {
    const u = users[i];
    const td = tr.lastElementChild;
    const act = async (fn, okText) => { try { await fn(); show(uMsg, okText); reload(); } catch (e) { show(uMsg, e.message, true); } };
    td.append(...[
      h('button', { type: 'button', text: u.role === 'admin' ? 'viewer로' : 'admin으로', onclick: () => act(() => api('PATCH', `admin/users/${encodeURIComponent(u.username)}`, { role: u.role === 'admin' ? 'viewer' : 'admin' }), '역할 변경됨') }),
      h('button', { type: 'button', text: u.disabled ? '활성화' : '비활성화', onclick: () => act(() => api('PATCH', `admin/users/${encodeURIComponent(u.username)}`, { disabled: !u.disabled }), '상태 변경됨') }),
      h('button', { type: 'button', text: '비밀번호 재설정', onclick: () => { const pw = prompt(`${u.username}의 새 비밀번호 (12자 이상)`); if (pw) act(() => api('PATCH', `admin/users/${encodeURIComponent(u.username)}`, { password: pw }), '비밀번호가 재설정되었습니다 (기존 세션 만료)'); } }),
      u.username === me.username ? null : h('button', { type: 'button', text: '삭제', onclick: () => { if (confirm(`${u.username} 사용자를 삭제할까요?`)) act(() => api('DELETE', `admin/users/${encodeURIComponent(u.username)}`), '삭제됨'); } }),
    ].filter(Boolean));
    td.className = 'admin-actions';
  });
  const nu = h('input', { name: 'new-username', placeholder: 'username', maxlength: 32, autocomplete: 'off' });
  const np = h('input', { name: 'new-password', type: 'password', placeholder: '12자 이상', maxlength: 256, autocomplete: 'new-password' });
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
  ];

  container.replaceChildren(
    h('div', { class: 'admin-grid' },
      panel('사용자', '역할: viewer=조회, admin=관리 · 비밀번호는 해시로만 저장', uTable, addUser, uMsg),
      panel('클러스터', '에이전트가 hub로 스냅샷을 push · 토큰은 해시로만 저장', cTable, addCluster, tokenBox, cMsg),
      panel('설정', '표시 정책', h('label', { class: 'check' }, mask, h('span', { text: ' 내부 IP 마스킹 (예: 192.168.x.x) — API 응답 단계에서 적용' })), sMsg),
      panel('시스템', '수집/저장 상태', ...sys.map(([k, v]) => h('div', { class: 'kv' }, h('span', { text: k }), h('b', { text: String(v) })))),
    ),
    panel('감사 로그', '최근 200건 (로그인, 사용자/클러스터/설정 변경)', (() => { const t = h('div', { class: 'tablewrap' }); renderTable(t, { cols: ['시각', '사용자', '동작', '내용'], rows: audit.map((a) => ({ cells: [{ text: a.at.replace('T', ' ').slice(0, 19) }, { text: a.actor }, { text: a.action, cls: a.action === 'login.failed' ? 'status-warn' : '' }, { text: a.detail }] })) }); return t; })()),
  );
}
