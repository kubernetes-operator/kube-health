import { h } from '../util/dom.js';
import { api } from '../util/api.js';

/** Full-page login. Resolves after a successful login (caller reloads). */
export function renderLogin(container, { auth }) {
  const err = h('div', { class: 'status-bad login-error', role: 'alert' });
  const user = h('input', { id: 'login-user', name: 'username', autocomplete: 'username', required: true, maxlength: 32, 'aria-label': '사용자 이름' });
  const pass = h('input', { id: 'login-pass', name: 'password', type: 'password', autocomplete: 'current-password', required: true, maxlength: 256, 'aria-label': '비밀번호' });
  const btn = h('button', { type: 'submit', class: 'active', text: '로그인' });
  const notices = [];
  if (!auth.sessionKey) notices.push('서버에 세션 키가 설정되지 않아 로그인할 수 없습니다. 운영자가 부트스트랩 Secret(session-key)을 생성해야 합니다.');
  else if (auth.bootstrapPending) notices.push('아직 사용자가 없습니다. 운영자가 부트스트랩 Secret(admin-password)을 설정하면 admin 계정이 생성됩니다.');
  const oidc = auth.oidc?.enabled ? auth.oidc : null;
  const local = auth.localLogin !== false;
  // SSO: full-page navigation (the server redirects to the IdP); return to the current in-app route afterwards
  const sso = oidc ? h('a', { class: 'btn sso-btn', 'data-testid': 'sso-login', href: 'api/v1/auth/oidc/start?next=' + encodeURIComponent(/^#\/[\w\-./%]*$/.test(location.hash) ? location.hash : ''), text: `${oidc.label}로 로그인` }) : null;
  const form = h('form', { class: 'panel login', id: 'login-form' },
    h('div', { class: 'panel-head' }, h('b', { text: '로그인' }), h('small', { text: 'Kubernetes Health & Traffic Topology' })),
    h('div', { class: 'side' },
      sso,
      sso && local ? h('div', { class: 'muted login-or', text: '또는 로컬 계정' }) : null,
      ...(local ? [h('label', { for: 'login-user', text: '사용자 이름' }), user, h('label', { for: 'login-pass', text: '비밀번호' }), pass, btn] : []),
      err,
      ...notices.map((n) => h('div', { class: 'notice', text: n })),
      h('div', { class: 'muted login-foot', text: '세션은 12시간 유지됩니다. 클러스터 정보가 표시되므로 공용 PC에서는 사용 후 로그아웃하세요.' })));
  return new Promise((resolve) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      btn.disabled = true; err.textContent = '';
      try { await api('POST', 'auth/login', { username: user.value.trim(), password: pass.value }); resolve(); }
      catch (x) { err.textContent = x.message; pass.value = ''; pass.focus(); }
      finally { btn.disabled = false; }
    });
    container.replaceChildren(form);
    (local ? user : sso)?.focus();
  });
}
