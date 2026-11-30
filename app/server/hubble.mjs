// Hubble Relay client: gRPC over plaintext HTTP/2 using Node's built-in http2 (no grpc packages).
// Reads recent flows (observer.Observer/GetFlows, follow=false) — read-only.
import http2 from 'node:http2';
import { decode, str, strs, num, sub, encVarintField } from './protobuf.mjs';

const VERDICT = ['UNKNOWN', 'FORWARDED', 'DROPPED', 'ERROR', 'AUDIT', 'REDIRECTED', 'TRACED', 'TRANSLATED'];

function frame(msg) {
  const h = Buffer.alloc(5); h.writeUInt8(0, 0); h.writeUInt32BE(msg.length, 1);
  return Buffer.concat([h, msg]);
}

function grpcCall(address, path, reqMsg, { timeoutMs = 15000 } = {}) {
  return new Promise((resolve, reject) => {
    const client = http2.connect(address);
    const msgs = [];
    let acc = Buffer.alloc(0);
    const done = (err) => { clearTimeout(t); client.close(); err ? reject(err) : resolve(msgs); };
    const t = setTimeout(() => done(new Error('hubble timeout')), timeoutMs);
    client.on('error', done);
    const req = client.request({ ':method': 'POST', ':path': path, 'content-type': 'application/grpc', te: 'trailers' });
    req.on('data', (chunk) => {
      acc = Buffer.concat([acc, chunk]);
      while (acc.length >= 5) {
        const len = acc.readUInt32BE(1);
        if (acc.length < 5 + len) break;
        msgs.push(acc.subarray(5, 5 + len));
        acc = acc.subarray(5 + len);
      }
    });
    let status = null, message = '';
    req.on('trailers', (tr) => { status = tr['grpc-status']; message = tr['grpc-message'] || ''; });
    req.on('response', (hd) => { if (hd['grpc-status'] && hd['grpc-status'] !== '0') { status = hd['grpc-status']; message = hd['grpc-message'] || ''; } });
    req.on('end', () => (status && status !== '0' ? done(new Error(`grpc ${status} ${decodeURIComponent(message)}`)) : done()));
    req.on('error', done);
    req.end(frame(reqMsg));
  });
}

function endpoint(m) {
  if (!m) return null;
  const workloads = (m[6] || []).map((b) => { const w = decode(b); return { name: str(w, 1), kind: str(w, 2) }; });
  return { identity: num(m, 2), namespace: str(m, 3), labels: strs(m, 4), pod: str(m, 5), workload: workloads[0] || null };
}

export function parseFlow(buf) {
  const f = decode(buf);
  const ts = sub(f, 1);
  const l4 = sub(f, 6);
  let proto = '', dport = 0;
  if (l4) {
    if (l4[1]) { proto = 'TCP'; dport = num(decode(l4[1][0]), 2); }
    else if (l4[2]) { proto = 'UDP'; dport = num(decode(l4[2][0]), 2); }
    else if (l4[3] || l4[4]) proto = 'ICMP';
    else if (l4[5]) proto = 'SCTP';
  }
  const ip = sub(f, 5);
  const dropDesc = num(f, 25);
  return {
    time: ts ? num(ts, 1) + num(ts, 2) / 1e9 : 0,
    verdict: VERDICT[num(f, 2)] || 'UNKNOWN',
    dropReason: dropDesc || num(f, 3),
    src: endpoint(sub(f, 8)),
    dst: endpoint(sub(f, 9)),
    srcIp: ip ? str(ip, 1) : '', dstIp: ip ? str(ip, 2) : '',
    proto, dport,
    node: str(f, 11),
    dstNames: strs(f, 14),
    dstService: (() => { const s = sub(f, 21); return s ? { name: str(s, 1), namespace: str(s, 2) } : null; })(),
    direction: ['UNKNOWN', 'INGRESS', 'EGRESS'][num(f, 22)] || 'UNKNOWN',
    isReply: (() => { const r = sub(f, 26); return r ? num(r, 1) === 1 : null; })(),
  };
}

/** Fetch the most recent `number` flows across all nodes. */
export async function getFlows(address, number = 20000) {
  const msgs = await grpcCall(address, '/observer.Observer/GetFlows', encVarintField(1, number), { timeoutMs: 20000 });
  const flows = [];
  for (const m of msgs) {
    const r = decode(m);
    if (r[1]) flows.push(parseFlow(r[1][0]));
  }
  return flows;
}

export async function serverStatus(address) {
  const [m] = await grpcCall(address, '/observer.Observer/ServerStatus', Buffer.alloc(0), { timeoutMs: 8000 });
  const r = decode(m || Buffer.alloc(0));
  const u32 = (f) => { const s = sub(r, f); return s ? num(s, 1) : null; };
  return { numFlows: num(r, 1), maxFlows: num(r, 2), seenFlows: num(r, 3), connectedNodes: u32(5), unavailableNodes: u32(6), version: str(r, 8) };
}
