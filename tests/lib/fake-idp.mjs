// Minimal OpenID Provider for tests: discovery, authorize (auto-consent), token (PKCE + client auth), JWKS.
// Keys are generated per run in memory. Claims for the next login are set with idp.next(claims).
import http from 'node:http';
import crypto from 'node:crypto';

export function signJwt(privateKey, kid, claims, alg = 'RS256') {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ alg, kid, typ: 'JWT' });
  const body = enc(claims);
  const hash = { RS256: 'sha256', ES256: 'sha256' }[alg];
  const sig = alg === 'none' ? Buffer.alloc(0) : crypto.sign(hash, Buffer.from(`${head}.${body}`), alg === 'ES256' ? { key: privateKey, dsaEncoding: 'ieee-p1363' } : privateKey);
  return `${head}.${body}.${sig.toString('base64url')}`;
}

export function startFakeIdp({ clientId, clientSecret }) {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const kid = 'k1';
  const jwk = { ...publicKey.export({ format: 'jwk' }), kid, use: 'sig', alg: 'RS256' };
  const codes = new Map();
  let claims = { sub: 'u1', email: 'someone@example.com', email_verified: true };
  let base = '';
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, base);
    const send = (code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
    if (u.pathname === '/.well-known/openid-configuration') return send(200, { issuer: base, authorization_endpoint: base + '/authorize', token_endpoint: base + '/token', jwks_uri: base + '/jwks', id_token_signing_alg_values_supported: ['RS256'] });
    if (u.pathname === '/jwks') return send(200, { keys: [jwk] });
    if (u.pathname === '/authorize') {
      const p = u.searchParams;
      if (p.get('client_id') !== clientId || p.get('code_challenge_method') !== 'S256' || !p.get('code_challenge')) return send(400, { error: 'invalid_request' });
      const code = crypto.randomBytes(12).toString('base64url');
      codes.set(code, { challenge: p.get('code_challenge'), nonce: p.get('nonce'), redirect: p.get('redirect_uri'), claims });
      const to = new URL(p.get('redirect_uri')); to.searchParams.set('code', code); to.searchParams.set('state', p.get('state'));
      res.writeHead(302, { location: to.toString() }); return res.end();
    }
    if (u.pathname === '/token' && req.method === 'POST') {
      let raw = ''; for await (const c of req) raw += c;
      const f = new URLSearchParams(raw);
      const basic = Buffer.from(String(req.headers.authorization || '').replace(/^Basic /, ''), 'base64').toString();
      if (basic !== `${clientId}:${clientSecret}`) return send(401, { error: 'invalid_client' });
      const c = codes.get(f.get('code')); codes.delete(f.get('code'));
      if (!c || c.redirect !== f.get('redirect_uri')) return send(400, { error: 'invalid_grant' });
      if (crypto.createHash('sha256').update(f.get('code_verifier') || '').digest('base64url') !== c.challenge) return send(400, { error: 'invalid_grant', error_description: 'pkce' });
      const now = Math.floor(Date.now() / 1000);
      return send(200, { access_token: 'at', token_type: 'Bearer', id_token: signJwt(privateKey, kid, { iss: base, aud: clientId, iat: now, exp: now + 300, nonce: c.nonce, ...c.claims }) });
    }
    send(404, { error: 'not found' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => {
    base = `http://127.0.0.1:${server.address().port}`;
    resolve({ url: base, server, privateKey, kid, next: (c) => { claims = c; } });
  }));
}
