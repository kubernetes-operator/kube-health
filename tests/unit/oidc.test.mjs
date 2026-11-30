// OIDC building blocks: ID token verification and the deny-by-default access policy.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { verifyJwt, resolveAccess, oidcConfigFromEnv } from '../../app/server/oidc.mjs';
import { signJwt } from '../lib/fake-idp.mjs';

const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const ec = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
const jwks = { keys: [{ ...rsa.publicKey.export({ format: 'jwk' }), kid: 'r1', use: 'sig' }, { ...ec.publicKey.export({ format: 'jwk' }), kid: 'e1' }] };
const now = Math.floor(Date.now() / 1000);
const base = { iss: 'https://idp.example', aud: 'kh', iat: now, exp: now + 300, nonce: 'n1', sub: 's1' };
const opts = { issuer: 'https://idp.example', audience: 'kh', nonce: 'n1' };

test('verifyJwt: RS256 and ES256 accepted; claims returned', () => {
  assert.equal(verifyJwt(signJwt(rsa.privateKey, 'r1', base), jwks, opts).sub, 's1');
  assert.equal(verifyJwt(signJwt(ec.privateKey, 'e1', base, 'ES256'), jwks, opts).sub, 's1');
});

test('verifyJwt: rejects wrong iss/aud/nonce, expired, tampered, alg none, unknown kid', () => {
  const bad = (claims, msg, key = rsa.privateKey, kid = 'r1', alg = 'RS256') => assert.throws(() => verifyJwt(signJwt(key, kid, { ...base, ...claims }, alg), jwks, opts), msg);
  bad({ iss: 'https://evil' }, /issuer/);
  bad({ aud: 'other' }, /audience/);
  bad({ aud: ['kh', 'x'], azp: 'x' }, /azp/);
  bad({ nonce: 'n2' }, /nonce/);
  bad({ exp: now - 3600 }, /expired/);
  bad({}, /signature/, crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey);
  assert.throws(() => verifyJwt(signJwt(null, 'r1', base, 'none'), jwks, opts), /unsupported/);
  assert.throws(() => verifyJwt(signJwt(rsa.privateKey, 'zz', base), jwks, opts), (e) => e.code === 'NO_KEY');
  const [h, b, s] = signJwt(rsa.privateKey, 'r1', base).split('.');
  const forged = Buffer.from(JSON.stringify({ ...base, sub: 'admin' })).toString('base64url');
  assert.throws(() => verifyJwt(`${h}.${forged}.${s}`, jwks, opts), /signature/);
  void b;
});

test('resolveAccess: groups → role, existing account keeps role, domain allowlist → viewer, otherwise denied', () => {
  const cfg = oidcConfigFromEnv({ OIDC_ISSUER: 'https://idp.example/', OIDC_CLIENT_ID: 'kh', OIDC_ADMIN_GROUPS: 'k8s-admins', OIDC_VIEWER_GROUPS: 'k8s-viewers', OIDC_ALLOWED_DOMAINS: 'Example.com' });
  assert.equal(cfg.issuer, 'https://idp.example');
  assert.deepEqual(resolveAccess(cfg, { email: 'A@x.org', groups: ['k8s-admins'] }, []), { username: 'a@x.org', role: 'admin', created: true });
  assert.equal(resolveAccess(cfg, { email: 'b@x.org', groups: ['k8s-viewers'] }, []).role, 'viewer');
  assert.equal(resolveAccess(cfg, { email: 'c@example.com', email_verified: true }, []).role, 'viewer');
  assert.match(resolveAccess(cfg, { email: 'c@example.com', email_verified: false }, []).error, /권한/);
  assert.match(resolveAccess(cfg, { email: 'd@gmail.com' }, []).error, /권한/);
  assert.equal(resolveAccess(cfg, { email: 'd@gmail.com' }, [{ username: 'd@gmail.com', source: 'oidc', role: 'admin' }]).role, 'admin');
  assert.match(resolveAccess(cfg, { email: 'd@gmail.com' }, [{ username: 'd@gmail.com', source: 'oidc', role: 'viewer', disabled: true }]).error, /비활성/);
  assert.match(resolveAccess(cfg, { preferred_username: 'admin', email: undefined }, [{ username: 'admin', role: 'admin' }]).error, /로컬 계정/);
  assert.match(resolveAccess(cfg, { email: 'x y@example.com' }, []).error, /사용자 이름/);
  assert.equal(oidcConfigFromEnv({ OIDC_ISSUER: 'x' }), null, 'disabled unless issuer and client id are set');
});
