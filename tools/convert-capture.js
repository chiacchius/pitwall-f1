#!/usr/bin/env node
// Converte una cattura "<u16 lunghezza><datagramma>" (formato usato da altri tool F1 25, es. arcticlore/f1-25-telemetry)
// in una registrazione .f1rec di Pit Wall, da rivedere con  npm start -- --replay <file.f1rec>
// I tempi vengono dal sessionTime dell'header di ogni pacchetto (la cattura non li contiene).
//
//   node tools/convert-capture.js <cattura.bin> <uscita.f1rec>

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePacket } from '../server/parser.js';

// Datagrammi di una cattura <u16 lunghezza><datagramma>
export function readCapture(file) {
  const buf = fs.readFileSync(file);
  const out = [];
  for (let o = 0; o + 2 <= buf.length;) {
    const len = buf.readUInt16LE(o);
    if (o + 2 + len > buf.length) break; // file troncato
    out.push(buf.subarray(o + 2, o + 2 + len));
    o += 2 + len;
  }
  return out;
}

// .f1rec: "F1R1", poi per ogni pacchetto [u32 ms dall'inizio][u16 lunghezza][byte]
export function toF1rec(datagrams) {
  const parts = [Buffer.from('F1R1')];
  let t0 = null, last = 0;
  for (const d of datagrams) {
    let t = last;
    try {
      const st = parsePacket(d).header.sessionTime;
      if (Number.isFinite(st)) {
        if (t0 == null) t0 = st;
        t = Math.max(last, Math.round((st - t0) * 1000)); // mai indietro (cambio sessione, flashback)
      }
    } catch { /* pacchetto illeggibile: stesso istante del precedente */ }
    last = t;
    const head = Buffer.alloc(6);
    head.writeUInt32LE(t, 0);
    head.writeUInt16LE(d.length, 4);
    parts.push(head, d);
  }
  return Buffer.concat(parts);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [src, dst] = process.argv.slice(2);
  if (!src || !dst) {
    console.error('Uso: node tools/convert-capture.js <cattura.bin> <uscita.f1rec>');
    process.exit(1);
  }
  const d = readCapture(src);
  fs.writeFileSync(dst, toF1rec(d));
  console.log(`${d.length} pacchetti → ${dst}`);
}
