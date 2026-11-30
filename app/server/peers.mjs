// Hub replica-to-replica channel (HA). Runs on a separate port that only the headless "peers" Service
// exposes (never the Gateway/Ingress), and every message is authenticated with an HMAC derived from the
// shared session key, bound to method, path, timestamp and body hash (60s replay window).
//
// Discovery: PEERS="host:port,..." (static, tests) or PEER_DNS=<headless service FQDN> (A records = pod IPs).
import http from 'node:http';
import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import zlib from 'node:zlib';

const MAX = 48 * 1024 * 1024;

export function createPeers({ sessionKey, port, selfIp, peerDns, staticPeers = [], log = () => {} }) {
  const key = sessionKey && sessionKey.length >= 32 ? crypto.createHmac('sha256', sessionKey).update('kube-health/peer/v1').digest() : null;
  const handlers = new Map(); // "METHOD path" -> async (body) => obj
  const health = new Map(); // peer -> { ok, at, error }
  let server = null;
  let cached = { at: 0, list: [] };

  const mac = (method, p, ts, body) => crypto.createHmac('sha256', key).update(`${method}\n${p}\n${ts}\n`).update(crypto.createHash('sha256').update(body).digest()).digest('base64url');
  const verify = (method, p, header, body) => {
    const [ts, sig] = String(header || '').split('.');
    if (!key || !ts || !sig || Math.abs(Date.now() / 1000 - Number(ts)) > 60) return false;
    const want = Buffer.from(mac(method, p, ts, body)); const got = Buffer.from(sig);
    return got.length === want.length && crypto.timingSafeEqual(got, want);
  };

  async function discover() {
    if (staticPeers.length) return staticPeers;
    if (!peerDns) return [];
    if (Date.now() - cached.at < 5000) return cached.list;
    try {
      const ips = await dns.resolve4(peerDns);
      cached = { at: Date.now(), list: ips.filter((ip) => ip !== selfIp).map((ip) => `${ip}:${port}`) };
    } catch (e) { if (e.code !== 'ENOTFOUND' && e.code !== 'ENODATA') log('[peers] dns', e.code || e.message); cached = { at: Date.now(), list: [] }; }
    return cached.list;
  }

  function request(peer, method, p, obj) {
    const body = obj === undefined ? Buffer.alloc(0) : zlib.gzipSync(Buffer.from(JSON.stringify(obj)));
    const ts = Math.floor(Date.now() / 1000);
    const [host, prt] = peer.split(':');
    return new Promise((resolve, reject) => {
      const req = http.request({ host, port: Number(prt), path: p, method, timeout: 5000, headers: { 'x-kh-peer': `${ts}.${mac(method, p, ts, body)}`, 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': body.length } }, (res) => {
        const chunks = []; res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          if (res.statusCode >= 300) return reject(new Error('HTTP ' + res.statusCode));
          try { const b = Buffer.concat(chunks); resolve(b.length ? JSON.parse(zlib.gunzipSync(b).toString()) : null); } catch (e) { reject(e); }
        });
      });
      req.on('timeout', () => req.destroy(new Error('timeout')));
      req.on('error', reject);
      req.end(body);
    }).then((r) => { health.set(peer, { ok: true, at: new Date().toISOString(), error: null }); return r; },
      (e) => { health.set(peer, { ok: false, at: new Date().toISOString(), error: e.message }); throw e; });
  }

  return {
    enabled: () => !!key && (staticPeers.length > 0 || !!peerDns),
    on(method, p, fn) { handlers.set(`${method} ${p}`, fn); },
    /** Fire-and-forget to every peer; resolves when all attempts finished. */
    async broadcast(p, obj) {
      if (!key) return [];
      const list = await discover();
      return Promise.allSettled(list.map((peer) => request(peer, 'POST', p, obj)));
    },
    /** GET from every peer; returns successful responses. */
    async gather(p) {
      if (!key) return [];
      const list = await discover();
      const rs = await Promise.allSettled(list.map((peer) => request(peer, 'GET', p)));
      return rs.filter((r) => r.status === 'fulfilled').map((r) => r.value);
    },
    async status() {
      const list = await discover();
      return { enabled: !!key && (staticPeers.length > 0 || !!peerDns), port, discovery: staticPeers.length ? 'static' : peerDns ? 'dns' : 'none', peers: list.map((p) => ({ peer: p.replace(/:\d+$/, ''), ...(health.get(p) || { ok: null, at: null, error: null }) })) };
    },
    listen() {
      if (!key) { log('[peers] disabled: SESSION_KEY missing'); return this; }
      server = http.createServer((req, res) => {
        const chunks = []; let n = 0;
        req.on('data', (c) => { n += c.length; if (n > MAX) req.destroy(); else chunks.push(c); });
        req.on('end', async () => {
          const raw = Buffer.concat(chunks);
          const p = new URL(req.url, 'http://x').pathname;
          if (!verify(req.method, req.url, req.headers['x-kh-peer'], raw)) { res.writeHead(401).end(); return; }
          const fn = handlers.get(`${req.method} ${p}`);
          if (!fn) { res.writeHead(404).end(); return; }
          try {
            const out = await fn(raw.length ? JSON.parse(zlib.gunzipSync(raw).toString()) : null);
            const b = out === undefined ? Buffer.alloc(0) : zlib.gzipSync(Buffer.from(JSON.stringify(out)));
            res.writeHead(200, { 'content-type': 'application/json', 'content-encoding': 'gzip' }).end(b);
          } catch (e) { log('[peers] handler', p, e.message); res.writeHead(500).end(); }
        });
      });
      server.listen(port, () => log(`[peers] listening :${port} discovery=${staticPeers.length ? 'static' : peerDns || 'none'}`));
      return this;
    },
    close() { server?.close(); },
  };
}
