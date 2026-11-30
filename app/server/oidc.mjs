// OIDC / SSO login (Authorization Code + PKCE). Disabled unless OIDC_ISSUER and OIDC_CLIENT_ID are set.
// No dependencies: discovery + JWKS over fetch, ID token signature verified with node:crypto (JWK import).
//
// Access policy (deny by default — an IdP such as Google may let *anyone* sign in):
//   1. groups claim ∩ OIDC_ADMIN_GROUPS  → admin
//   2. groups claim ∩ OIDC_VIEWER_GROUPS → viewer
//   3. account already provisioned (source=oidc, enabled) → its stored role (admins can change it)
//   4. verified email in OIDC_ALLOWED_DOMAINS → new viewer
//   otherwise → refused. Group mapping, when it matches, is re-applied on every login.
import crypto from 'node:crypto';

const ALGS = { RS256: 'sha256', RS384: 'sha384', RS512: 'sha512', PS256: 'sha256', PS384: 'sha384', ES256: 'sha256', ES384: 'sha384', ES512: 'sha512' };
const b64json = (s) => JSON.parse(Buffer.from(s, 'base64url').toString());
const list = (v) => String(v || '').split(',').map((x) => x.trim()).filter(Boolean);

export function oidcConfigFromEnv(env = process.env) {
  if (!env.OIDC_ISSUER || !env.OIDC_CLIENT_ID) return null;
  return {
    issuer: env.OIDC_ISSUER.replace(/\/$/, ''),
    clientId: env.OIDC_CLIENT_ID,
    clientSecret: env.OIDC_CLIENT_SECRET || '', // empty = public client (PKCE only)
    redirectUrl: env.OIDC_REDIRECT_URL || '',   // e.g. https://health.example.com/api/v1/auth/oidc/callback
    scopes: env.OIDC_SCOPES || 'openid profile email',
    usernameClaim: env.OIDC_USERNAME_CLAIM || 'email',
    groupsClaim: env.OIDC_GROUPS_CLAIM || 'groups',
    adminGroups: list(env.OIDC_ADMIN_GROUPS),
    viewerGroups: list(env.OIDC_VIEWER_GROUPS),
    allowedDomains: list(env.OIDC_ALLOWED_DOMAINS).map((d) => d.toLowerCase()),
    label: env.OIDC_LABEL || 'SSO',
  };
}

/** Verify a compact JWS against a JWKS. Returns the claims or throws. */
export function verifyJwt(token, jwks, { issuer, audience, nonce, now = Date.now() / 1000, skew = 60 }) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('id_token is not a JWS');
  const header = b64json(parts[0]);
  const hash = ALGS[header.alg];
  if (!hash) throw new Error('unsupported id_token alg ' + header.alg); // never "none" / HS*
  const keys = (jwks?.keys || []).filter((k) => (!header.kid || k.kid === header.kid) && (!k.use || k.use === 'sig'));
  if (!keys.length) throw Object.assign(new Error('no matching signing key'), { code: 'NO_KEY' });
  const data = Buffer.from(parts[0] + '.' + parts[1]);
  const sig = Buffer.from(parts[2], 'base64url');
  const ok = keys.some((jwk) => {
    try {
      const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
      const opts = header.alg.startsWith('PS') ? { key, padding: crypto.constants.RSA_PKCS1_PSS_PADDING, saltLength: crypto.constants.RSA_PSS_SALTLEN_DIGEST }
        : header.alg.startsWith('ES') ? { key, dsaEncoding: 'ieee-p1363' } : key;
      return crypto.verify(hash, data, opts, sig);
    } catch { return false; }
  });
  if (!ok) throw new Error('id_token signature invalid');
  const c = b64json(parts[1]);
  if (c.iss !== issuer) throw new Error('id_token issuer mismatch');
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(audience)) throw new Error('id_token audience mismatch');
  if (aud.length > 1 && c.azp && c.azp !== audience) throw new Error('id_token azp mismatch');
  if (typeof c.exp !== 'number' || c.exp < now - skew) throw new Error('id_token expired');
  if (typeof c.iat === 'number' && c.iat > now + skew) throw new Error('id_token issued in the future');
  if (nonce !== undefined && c.nonce !== nonce) throw new Error('id_token nonce mismatch');
  return c;
}

/** Decide username + role from claims and the current state. Returns {username, role, created} or {error}. */
export function resolveAccess(cfg, claims, users) {
  const raw = claims[cfg.usernameClaim] ?? claims.preferred_username ?? claims.email ?? claims.sub;
  const username = String(raw || '').trim().toLowerCase();
  if (!username || username.length > 64 || /[\s/\\<>"']/.test(username)) return { error: 'IdP가 사용할 수 없는 사용자 이름을 보냈습니다.' };
  const existing = users.find((u) => u.username === username);
  if (existing && existing.source !== 'oidc') return { error: `같은 이름의 로컬 계정(${username})이 있어 SSO로 로그인할 수 없습니다. 관리자에게 문의하세요.` };
  if (existing?.disabled) return { error: '비활성화된 계정입니다.' };
  const groups = [].concat(claims[cfg.groupsClaim] ?? []).map(String);
  const inAny = (want) => want.some((g) => groups.includes(g));
  if (cfg.adminGroups.length && inAny(cfg.adminGroups)) return { username, role: 'admin', created: !existing };
  if (cfg.viewerGroups.length && inAny(cfg.viewerGroups)) return { username, role: 'viewer', created: !existing };
  if (existing) return { username, role: existing.role, created: false };
  const email = String(claims.email || '').toLowerCase();
  const domain = email.includes('@') ? email.split('@').pop() : '';
  if (domain && claims.email_verified !== false && cfg.allowedDomains.includes(domain)) return { username, role: 'viewer', created: true };
  return { error: '이 계정에는 접근 권한이 없습니다. 관리자에게 그룹/도메인 허용을 요청하세요.' };
}

export function createOidc(cfg, { fetchImpl = fetch, log = () => {} } = {}) {
  let disco = null; // { at, doc }
  let jwks = null;  // { at, doc }

  async function getJson(url, init) {
    const r = await fetchImpl(url, { ...init, signal: AbortSignal.timeout(10000) });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(`IdP ${new URL(url).pathname} HTTP ${r.status}${body.error ? ' ' + body.error : ''}`), { status: 502 });
    return body;
  }
  async function discovery() {
    if (disco && Date.now() - disco.at < 3600_000) return disco.doc;
    const doc = await getJson(cfg.issuer + '/.well-known/openid-configuration');
    if (doc.issuer?.replace(/\/$/, '') !== cfg.issuer) throw new Error('discovery issuer mismatch');
    disco = { at: Date.now(), doc };
    return doc;
  }
  async function keys(force = false) {
    if (!force && jwks && Date.now() - jwks.at < 3600_000) return jwks.doc;
    if (force && jwks && Date.now() - jwks.at < 30_000) return jwks.doc; // key-rotation refetch, rate limited
    jwks = { at: Date.now(), doc: await getJson((await discovery()).jwks_uri) };
    return jwks.doc;
  }

  return {
    cfg,
    publicInfo: () => ({ enabled: true, label: cfg.label }),
    /** Build the authorization redirect. Returns {url, flow} — flow is sealed into a cookie by the caller. */
    async start({ redirectUri, next }) {
      const d = await discovery();
      const flow = { state: crypto.randomBytes(16).toString('base64url'), nonce: crypto.randomBytes(16).toString('base64url'), verifier: crypto.randomBytes(32).toString('base64url'), next, exp: Math.floor(Date.now() / 1000) + 600 };
      const u = new URL(d.authorization_endpoint);
      u.search = new URLSearchParams({ response_type: 'code', client_id: cfg.clientId, redirect_uri: redirectUri, scope: cfg.scopes, state: flow.state, nonce: flow.nonce, code_challenge: crypto.createHash('sha256').update(flow.verifier).digest('base64url'), code_challenge_method: 'S256' }).toString();
      return { url: u.toString(), flow };
    },
    /** Exchange the code and verify the ID token. Returns the claims. */
    async finish({ code, redirectUri, flow }) {
      const d = await discovery();
      const body = new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: flow.verifier, client_id: cfg.clientId });
      const headers = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
      if (cfg.clientSecret) headers.authorization = 'Basic ' + Buffer.from(`${encodeURIComponent(cfg.clientId)}:${encodeURIComponent(cfg.clientSecret)}`).toString('base64');
      const tok = await getJson(d.token_endpoint, { method: 'POST', headers, body });
      if (!tok.id_token) throw new Error('IdP returned no id_token (is the "openid" scope enabled?)');
      const opts = { issuer: d.issuer, audience: cfg.clientId, nonce: flow.nonce }; // exact iss as the IdP publishes it
      try { return verifyJwt(tok.id_token, await keys(), opts); } catch (e) {
        if (e.code !== 'NO_KEY') throw e;
        log('[oidc] unknown kid, refetching JWKS');
        return verifyJwt(tok.id_token, await keys(true), opts);
      }
    },
  };
}
