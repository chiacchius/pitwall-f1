// Codifica compatta delle tracce dei giri: colonne di interi quantizzati, differenze tra campioni
// consecutivi, byte riordinati per piani (i byte alti sono quasi sempre zero) e compressione deflate.
// Un giro di 5000 campioni passa da ~1 MB di JSON a qualche decina di kB.
//
// Formato v1: [u8 versione][u32 campioni][u8 colonne] poi ogni colonna nell'ordine di COLUMNS,
// valori nulli = minimo del tipo (sentinella). Tutto compresso con zlib.
// Le colonne nuove si aggiungono SOLO in coda: le tracce salvate prima ne hanno meno e si leggono lo stesso.

import zlib from 'node:zlib';

export const CODEC_VERSION = 1;

// Precisione: d/x/z 1 cm, t 1 ms, v 0,1 km/h, pedali e sterzo 1/10000, energia 1 J
export const COLUMNS = [
  { key: 'd', type: 'i32', scale: 100, delta: true },
  { key: 't', type: 'i32', scale: 1, delta: true },
  { key: 'v', type: 'i16', scale: 10, delta: true },
  { key: 'th', type: 'i16', scale: 10000, delta: true },
  { key: 'br', type: 'i16', scale: 10000, delta: true },
  { key: 'g', type: 'i8', scale: 1, delta: false },
  { key: 'st', type: 'i16', scale: 10000, delta: true },
  { key: 'x', type: 'i32', scale: 100, delta: true },
  { key: 'z', type: 'i32', scale: 100, delta: true },
  { key: 'e', type: 'i32', scale: 1, delta: true },
  { key: 'ed', type: 'i32', scale: 1, delta: true },
  { key: 'eh', type: 'i32', scale: 1, delta: true },
  { key: 'em', type: 'i8', scale: 1, delta: false },
  { key: 'ot', type: 'i8', scale: 1, delta: false },
  { key: 'aa', type: 'i8', scale: 1, delta: false },
  { key: 'drs', type: 'i8', scale: 1, delta: false },
  // superficie sotto le ruote: 0 asfalto, 1 cordolo, 2 fuori pista
  { key: 'sf', type: 'i8', scale: 1, delta: false },
  // slittamento delle ruote (solo per il mio pilota): RL, RR, FL, FR, precisione 1/1000
  { key: 'sr0', type: 'i16', scale: 1000, delta: false, get: (p) => p.sr?.[0] },
  { key: 'sr1', type: 'i16', scale: 1000, delta: false, get: (p) => p.sr?.[1] },
  { key: 'sr2', type: 'i16', scale: 1000, delta: false, get: (p) => p.sr?.[2] },
  { key: 'sr3', type: 'i16', scale: 1000, delta: false, get: (p) => p.sr?.[3] },
  // direzione della vettura nel mondo: vettore in avanti e vettore a destra (normalizzati), precisione 1/10000
  { key: 'fx', type: 'i16', scale: 10000, delta: true },
  { key: 'fy', type: 'i16', scale: 10000, delta: true },
  { key: 'fz', type: 'i16', scale: 10000, delta: true },
  { key: 'rx', type: 'i16', scale: 10000, delta: true },
  { key: 'ry', type: 'i16', scale: 10000, delta: true },
  { key: 'rz', type: 'i16', scale: 10000, delta: true },
];

// Valore di una colonna per un campione (alcune colonne vengono da campi composti)
export const columnValue = (col, p) => (col.get ? col.get(p) : p[col.key]);

const TYPES = {
  i8: { bytes: 1, Arr: Int8Array, min: -128 },
  i16: { bytes: 2, Arr: Int16Array, min: -32768 },
  i32: { bytes: 4, Arr: Int32Array, min: -2147483648 },
};

// Limite dei valori: con le differenze serve metà dell'intervallo per non andare in overflow
function limit(col) {
  const t = TYPES[col.type];
  const max = -t.min - 1;
  return col.delta ? Math.floor(max / 2) : max;
}

function encodeColumn(pts, col) {
  const { bytes, Arr, min } = TYPES[col.type];
  const n = pts.length;
  const vals = new Arr(n);
  const lim = limit(col);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const raw = columnValue(col, pts[i]);
    if (raw == null || !Number.isFinite(raw)) { vals[i] = min; continue; }
    const q = Math.max(-lim, Math.min(lim, Math.round(raw * col.scale)));
    vals[i] = col.delta ? q - prev : q;
    if (col.delta) prev = q;
  }
  // riordino per piani di byte (prima tutti i byte bassi, poi i successivi)
  const src = new Uint8Array(vals.buffer);
  const out = new Uint8Array(n * bytes);
  for (let b = 0; b < bytes; b++) for (let i = 0; i < n; i++) out[b * n + i] = src[i * bytes + b];
  return out;
}

function decodeColumn(buf, off, n, col) {
  const { bytes, Arr, min } = TYPES[col.type];
  const raw = new Uint8Array(n * bytes);
  for (let b = 0; b < bytes; b++) for (let i = 0; i < n; i++) raw[i * bytes + b] = buf[off + b * n + i];
  const vals = new Arr(raw.buffer);
  const out = new Array(n);
  let prev = 0;
  for (let i = 0; i < n; i++) {
    const v = vals[i];
    if (v === min) { out[i] = null; continue; }
    const q = col.delta ? (prev += v) : v;
    out[i] = col.scale === 1 ? q : q / col.scale;
  }
  return { values: out, size: n * bytes };
}

// pts: array di campioni { d, t, v, ... } come prodotti da LapTracer → Buffer compresso
export function encodeTrace(pts) {
  const n = pts.length;
  const cols = COLUMNS.map((c) => encodeColumn(pts, c));
  const head = Buffer.alloc(6);
  head.writeUInt8(CODEC_VERSION, 0);
  head.writeUInt32LE(n, 1);
  head.writeUInt8(COLUMNS.length, 5);
  return zlib.deflateSync(Buffer.concat([head, ...cols]), { level: 6 });
}

// Buffer compresso → { n, cols: { d: [...], t: [...], ... } } (colonnare, null dove mancava il dato)
export function decodeTrace(blob) {
  const buf = zlib.inflateSync(blob);
  const version = buf.readUInt8(0);
  if (version !== CODEC_VERSION) throw new Error(`Formato traccia ${version} non supportato`);
  const n = buf.readUInt32LE(1);
  const ncols = buf.readUInt8(5);
  const cols = {};
  let off = 6;
  for (const col of COLUMNS.slice(0, ncols)) {
    const { values, size } = decodeColumn(buf, off, n, col);
    cols[col.key] = values;
    off += size;
  }
  return { n, cols };
}
