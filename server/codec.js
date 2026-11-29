// Decoder/encoder binario generico guidato da schema.
// Uno struct è { fields: [[nome, tipo, count?], ...] } dove tipo è una primitiva,
// 'str' (stringa UTF-8 a lunghezza fissa, count = byte) oppure un altro struct.
// Tutti i dati sono little endian e "packed" (nessun padding), come da specifica.

const PRIMS = {
  u8: [1, (v, o) => v.getUint8(o), (v, o, x) => v.setUint8(o, x)],
  i8: [1, (v, o) => v.getInt8(o), (v, o, x) => v.setInt8(o, x)],
  u16: [2, (v, o) => v.getUint16(o, true), (v, o, x) => v.setUint16(o, x, true)],
  i16: [2, (v, o) => v.getInt16(o, true), (v, o, x) => v.setInt16(o, x, true)],
  u32: [4, (v, o) => v.getUint32(o, true), (v, o, x) => v.setUint32(o, x, true)],
  f32: [4, (v, o) => v.getFloat32(o, true), (v, o, x) => v.setFloat32(o, x, true)],
  f64: [8, (v, o) => v.getFloat64(o, true), (v, o, x) => v.setFloat64(o, x, true)],
  // uint64 → stringa, per non perdere precisione (es. sessionUID)
  u64: [8, (v, o) => v.getBigUint64(o, true).toString(), (v, o, x) => v.setBigUint64(o, BigInt(x ?? 0), true)],
};

const utf8 = new TextDecoder('utf-8');
const utf8enc = new TextEncoder();

export function struct(fields) {
  const s = { fields };
  s.size = fields.reduce((acc, [, type, count]) => acc + sizeOfType(type, count), 0);
  return s;
}

function sizeOfType(type, count) {
  if (type === 'str') return count;
  const one = typeof type === 'string' ? PRIMS[type][0] : type.size;
  if (one === undefined) throw new Error(`Tipo sconosciuto: ${type}`);
  return one * (count ?? 1);
}

function readOne(view, off, type) {
  if (typeof type === 'string') return PRIMS[type][1](view, off);
  return decodeStruct(view, off, type);
}

export function decodeStruct(view, offset, s) {
  const out = {};
  let off = offset;
  for (const [name, type, count] of s.fields) {
    if (type === 'str') {
      const bytes = new Uint8Array(view.buffer, view.byteOffset + off, count);
      const end = bytes.indexOf(0);
      out[name] = utf8.decode(end >= 0 ? bytes.subarray(0, end) : bytes);
      off += count;
    } else if (count !== undefined) {
      const step = typeof type === 'string' ? PRIMS[type][0] : type.size;
      const arr = new Array(count);
      for (let i = 0; i < count; i++) arr[i] = readOne(view, off + i * step, type);
      out[name] = arr;
      off += step * count;
    } else {
      out[name] = readOne(view, off, type);
      off += sizeOfType(type);
    }
  }
  return out;
}

function writeOne(view, off, type, value) {
  if (typeof type === 'string') PRIMS[type][2](view, off, value ?? 0);
  else encodeStruct(view, off, type, value ?? {});
}

export function encodeStruct(view, offset, s, obj) {
  let off = offset;
  for (const [name, type, count] of s.fields) {
    const value = obj[name];
    if (type === 'str') {
      const bytes = utf8enc.encode(value ?? '').subarray(0, count - 1);
      new Uint8Array(view.buffer, view.byteOffset + off, count).set(bytes);
      off += count;
    } else if (count !== undefined) {
      const step = typeof type === 'string' ? PRIMS[type][0] : type.size;
      for (let i = 0; i < count; i++) writeOne(view, off + i * step, type, value?.[i]);
      off += step * count;
    } else {
      writeOne(view, off, type, value);
      off += sizeOfType(type);
    }
  }
  return off;
}

export function decode(buf, s, offset = 0) {
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  return decodeStruct(view, offset, s);
}

export function encode(s, obj) {
  const buf = new Uint8Array(s.size);
  encodeStruct(new DataView(buf.buffer), 0, s, obj);
  return buf;
}
