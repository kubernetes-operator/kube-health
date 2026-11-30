// Minimal protobuf wire-format reader/writer (no dependencies). Only what Hubble's API needs.
export function readVarint(buf, pos) {
  let result = 0n, shift = 0n, b;
  do { b = buf[pos++]; result |= BigInt(b & 0x7f) << shift; shift += 7n; } while (b & 0x80);
  return [result, pos];
}

/** Decode one message into { fieldNo: [values...] }. Varints → BigInt, length-delimited → Buffer. */
export function decode(buf) {
  const out = {};
  let pos = 0;
  while (pos < buf.length) {
    let key; [key, pos] = readVarint(buf, pos);
    const field = Number(key >> 3n), wire = Number(key & 7n);
    let val;
    if (wire === 0) { [val, pos] = readVarint(buf, pos); }
    else if (wire === 2) { let len; [len, pos] = readVarint(buf, pos); val = buf.subarray(pos, pos + Number(len)); pos += Number(len); }
    else if (wire === 1) { val = buf.readDoubleLE(pos); pos += 8; }
    else if (wire === 5) { val = buf.readUInt32LE(pos); pos += 4; }
    else throw new Error('unsupported wire type ' + wire);
    (out[field] ||= []).push(val);
  }
  return out;
}

export const str = (m, f) => (m[f] ? m[f][0].toString('utf8') : '');
export const strs = (m, f) => (m[f] || []).map((b) => b.toString('utf8'));
export const num = (m, f) => (m[f] ? Number(m[f][0]) : 0);
export const sub = (m, f) => (m[f] ? decode(m[f][0]) : null);

function varint(n) {
  const out = []; let v = BigInt(n);
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return Buffer.from(out);
}
export function encVarintField(field, n) { return Buffer.concat([varint((field << 3) | 0), varint(n)]); }
export function encBytesField(field, b) { return Buffer.concat([varint((field << 3) | 2), varint(b.length), b]); }
