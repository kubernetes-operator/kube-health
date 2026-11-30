// Continuous Hubble flow follower with a rolling window aggregation.
// Counting rules (docs/02: do not double count the same observation):
//  - replies are excluded from "flows/s" (direction = initiator → responder)
//  - pod-sourced flows are counted at the source (EGRESS observation),
//    non-pod sources (world/host/remote-node) at the destination (INGRESS observation)
//  - DROPPED verdicts are always counted (each drop is a separate observation)
// Flow counts are NOT request counts (RPS); unit is flows/s.
import http2 from 'node:http2';
import { decode, encVarintField } from './protobuf.mjs';
import { parseFlow } from './hubble.mjs';

export const DROP_REASONS = {
  130: 'INVALID_SOURCE_MAC', 131: 'INVALID_DESTINATION_MAC', 132: 'INVALID_SOURCE_IP', 133: 'POLICY_DENIED', 134: 'INVALID_PACKET_DROPPED',
  135: 'CT_TRUNCATED_OR_INVALID_HEADER', 136: 'CT_MISSING_TCP_ACK_FLAG', 137: 'CT_UNKNOWN_L4_PROTOCOL', 139: 'UNSUPPORTED_L3_PROTOCOL',
  140: 'MISSED_TAIL_CALL', 141: 'ERROR_WRITING_TO_PACKET', 142: 'UNKNOWN_L4_PROTOCOL', 143: 'UNKNOWN_ICMPV4_CODE', 144: 'UNKNOWN_ICMPV4_TYPE',
  146: 'UNKNOWN_ICMPV6_TYPE', 150: 'STALE_OR_UNROUTABLE_IP', 151: 'NO_MATCHING_LOCAL_CONTAINER', 152: 'ERROR_WHILE_CORRECTING_L3_CHECKSUM',
  153: 'ERROR_WHILE_CORRECTING_L4_CHECKSUM', 154: 'CT_MAP_INSERTION_FAILED', 155: 'INVALID_IPV6_EXTENSION_HEADER', 156: 'IP_FRAGMENTATION_NOT_SUPPORTED',
  157: 'SERVICE_BACKEND_NOT_FOUND', 160: 'NO_TUNNEL_OR_ENCAPSULATION_ENDPOINT', 161: 'FAILED_TO_INSERT_INTO_PROXYMAP', 162: 'REACHED_EDT_RATE_LIMITING_DROP_HORIZON',
  163: 'UNKNOWN_CONNECTION_TRACKING_STATE', 164: 'LOCAL_HOST_IS_UNREACHABLE', 165: 'NO_CONFIGURATION_AVAILABLE_TO_PERFORM_POLICY_DECISION',
  166: 'UNSUPPORTED_L2_PROTOCOL', 167: 'NO_MAPPING_FOR_NAT_MASQUERADE', 168: 'UNSUPPORTED_PROTOCOL_FOR_NAT_MASQUERADE', 169: 'FIB_LOOKUP_FAILED',
  170: 'ENCAPSULATION_TRAFFIC_IS_PROHIBITED', 171: 'INVALID_IDENTITY', 172: 'UNKNOWN_SENDER', 173: 'NAT_NOT_NEEDED', 174: 'IS_A_CLUSTERIP',
  175: 'FIRST_LOGICAL_DATAGRAM_FRAGMENT_NOT_FOUND', 176: 'FORBIDDEN_ICMPV6_MESSAGE', 177: 'DENIED_BY_LB_SRC_RANGE_CHECK', 178: 'SOCKET_LOOKUP_FAILED',
  179: 'SOCKET_ASSIGN_FAILED', 180: 'PROXY_REDIRECTION_NOT_SUPPORTED_FOR_PROTOCOL', 181: 'POLICY_DENY', 182: 'VLAN_FILTERED', 183: 'INVALID_VNI',
  184: 'INVALID_TC_BUFFER', 185: 'NO_SID', 187: 'NAT46', 188: 'NAT64', 189: 'AUTH_REQUIRED', 190: 'CT_NO_MAP_FOUND', 191: 'SNAT_NO_MAP_FOUND',
  192: 'INVALID_CLUSTER_ID', 193: 'UNSUPPORTED_PROTOCOL_FOR_DSR_ENCAP', 194: 'NO_EGRESS_GATEWAY', 195: 'UNENCRYPTED_TRAFFIC', 196: 'TTL_EXCEEDED',
  197: 'NO_NODE_ID', 198: 'DROP_RATE_LIMITED', 199: 'IGMP_HANDLED', 200: 'IGMP_SUBSCRIBED', 201: 'MULTICAST_HANDLED', 202: 'DROP_HOST_NOT_READY',
  203: 'DROP_EP_NOT_READY', 204: 'DROP_NO_EGRESS_IP',
};

function endpointKey(ep, ip, node) {
  if (!ep) return 'reserved:unknown';
  if (ep.pod && ep.namespace) return `pod/${ep.namespace}/${ep.pod}`;
  const reserved = ep.labels.find((l) => l.startsWith('reserved:'));
  if (reserved === 'reserved:host') return `host/${node}`;
  if (reserved === 'reserved:remote-node') return `nodeip:${ip}`;
  if (reserved) return reserved;
  if (ep.namespace) return `ns/${ep.namespace}`; // pod without name (e.g. terminated)
  return 'reserved:unknown';
}

export function createHubbleStream(address, { windowSec = 60, log = console } = {}) {
  const buckets = new Map(); // sec -> { edges: Map(key -> {f,d,ports:Map}), nodes: Map(node -> {f,d,reasons:Map}) }
  const state = { connected: false, since: null, lastFlowAt: null, error: null, received: 0, reconnects: 0 };
  let client = null;
  let stopped = false;

  function bucket(sec) {
    let b = buckets.get(sec);
    if (!b) {
      b = { edges: new Map(), nodes: new Map() };
      buckets.set(sec, b);
      for (const k of buckets.keys()) if (k < sec - windowSec - 2) buckets.delete(k);
    }
    return b;
  }

  function ingest(f) {
    state.received++;
    state.lastFlowAt = f.time;
    if (f.src?.labels.includes('reserved:health') || f.dst?.labels.includes('reserved:health')) return; // cilium health probes
    const dropped = f.verdict === 'DROPPED';
    const srcIsPod = !!f.src?.pod;
    const countable = dropped || (f.isReply !== true && (f.direction === 'UNKNOWN' || (srcIsPod ? f.direction === 'EGRESS' : f.direction === 'INGRESS')));
    if (!countable) return;
    const b = bucket(Math.floor(f.time || Date.now() / 1000));
    const key = endpointKey(f.src, f.srcIp, f.node) + '|' + endpointKey(f.dst, f.dstIp, f.node);
    let e = b.edges.get(key);
    if (!e) { e = { f: 0, d: 0, ports: new Map(), reasons: new Map() }; b.edges.set(key, e); }
    if (dropped) { e.d++; e.reasons.set(f.dropReason, (e.reasons.get(f.dropReason) || 0) + 1); } else e.f++;
    if (f.dport) { const p = `${f.proto}/${f.dport}`; e.ports.set(p, (e.ports.get(p) || 0) + 1); } else if (f.proto) e.ports.set(f.proto, (e.ports.get(f.proto) || 0) + 1);
    let n = b.nodes.get(f.node);
    if (!n) { n = { f: 0, d: 0, reasons: new Map() }; b.nodes.set(f.node, n); }
    if (dropped) { n.d++; n.reasons.set(f.dropReason, (n.reasons.get(f.dropReason) || 0) + 1); } else n.f++;
  }

  function connect() {
    if (stopped) return;
    let acc = Buffer.alloc(0);
    client = http2.connect(address, { settings: { initialWindowSize: 16 * 1024 * 1024 } });
    client.on('connect', () => client.setLocalWindowSize(64 * 1024 * 1024));
    const retry = (err) => {
      state.connected = false;
      state.error = err ? String(err.message || err) : 'stream ended';
      try { client.destroy(); } catch { /* ignore */ }
      if (!stopped) { state.reconnects++; setTimeout(connect, Math.min(30000, 2000 * state.reconnects)); }
    };
    client.on('error', retry);
    const msg = encVarintField(3, 1); // follow = true
    const head = Buffer.alloc(5); head.writeUInt32BE(msg.length, 1);
    const req = client.request({ ':method': 'POST', ':path': '/observer.Observer/GetFlows', 'content-type': 'application/grpc', te: 'trailers' });
    req.on('response', () => { state.connected = true; state.error = null; state.since ??= Date.now() / 1000; state.reconnects = 0; });
    req.on('data', (chunk) => {
      acc = acc.length ? Buffer.concat([acc, chunk]) : chunk;
      while (acc.length >= 5) {
        const len = acc.readUInt32BE(1);
        if (acc.length < 5 + len) break;
        try { const r = decode(acc.subarray(5, 5 + len)); if (r[1]) ingest(parseFlow(r[1][0])); } catch (e) { log.warn?.('hubble decode', e.message); }
        acc = acc.subarray(5 + len);
      }
    });
    req.on('end', () => retry());
    req.on('error', retry);
    req.end(Buffer.concat([head, msg]));
  }

  return {
    start() { connect(); return this; },
    stop() { stopped = true; client?.destroy(); },
    status() { return { ...state }; },
    /** Aggregate the last `windowSec` seconds. Rates are per second over the covered span. */
    snapshot() {
      const now = Math.floor(Date.now() / 1000);
      const from = now - windowSec;
      const span = Math.max(1, Math.min(windowSec, now - Math.floor(state.since ?? now)));
      const edges = new Map();
      const nodes = new Map();
      for (const [sec, b] of buckets) {
        if (sec < from || sec >= now) continue;
        for (const [k, e] of b.edges) {
          let t = edges.get(k);
          if (!t) { t = { f: 0, d: 0, ports: new Map(), reasons: new Map() }; edges.set(k, t); }
          t.f += e.f; t.d += e.d;
          for (const [p, c] of e.ports) t.ports.set(p, (t.ports.get(p) || 0) + c);
          for (const [r, c] of e.reasons) t.reasons.set(r, (t.reasons.get(r) || 0) + c);
        }
        for (const [k, n] of b.nodes) {
          let t = nodes.get(k);
          if (!t) { t = { f: 0, d: 0, reasons: new Map() }; nodes.set(k, t); }
          t.f += n.f; t.d += n.d;
          for (const [r, c] of n.reasons) t.reasons.set(r, (t.reasons.get(r) || 0) + c);
        }
      }
      return { span, edges, nodes, status: this.status() };
    },
  };
}
