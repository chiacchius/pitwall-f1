// Registrazione e riproduzione dei datagrammi UDP grezzi.
// Formato file .f1rec: magic "F1R1", poi per ogni pacchetto [u32 ms dall'inizio][u16 lunghezza][byte].

import fs from 'node:fs';
import path from 'node:path';

const MAGIC = Buffer.from('F1R1');

export class Recorder {
  constructor(dir) {
    this.dir = dir;
    this.stream = null;
    this.file = null;
    this.t0 = 0;
    this.packets = 0;
  }

  get active() {
    return !!this.stream;
  }

  start(name) {
    if (this.stream) return this.file;
    fs.mkdirSync(this.dir, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    this.file = path.join(this.dir, name || `sessione-${stamp}.f1rec`);
    this.stream = fs.createWriteStream(this.file);
    this.stream.write(MAGIC);
    this.t0 = Date.now();
    this.packets = 0;
    return this.file;
  }

  write(buf) {
    if (!this.stream) return;
    const head = Buffer.alloc(6);
    head.writeUInt32LE(Date.now() - this.t0, 0);
    head.writeUInt16LE(buf.length, 4);
    this.stream.write(head);
    this.stream.write(buf);
    this.packets++;
  }

  stop() {
    if (!this.stream) return null;
    this.stream.end();
    const file = this.file;
    this.stream = null;
    return { file, packets: this.packets };
  }
}

export function readRecording(file) {
  const data = fs.readFileSync(file);
  if (!data.subarray(0, 4).equals(MAGIC)) throw new Error(`${file} non è una registrazione .f1rec valida`);
  const out = [];
  let off = 4;
  while (off + 6 <= data.length) {
    const t = data.readUInt32LE(off);
    const len = data.readUInt16LE(off + 4);
    off += 6;
    if (off + len > data.length) break;
    out.push({ t, buf: data.subarray(off, off + len) });
    off += len;
  }
  return out;
}

// Riproduce una registrazione chiamando onPacket(buf) con la temporizzazione originale
export function replay(file, { speed = 1, loop = false, onPacket, onEnd }) {
  const packets = readRecording(file);
  let i = 0;
  let start = Date.now();
  let stopped = false;
  const tick = () => {
    if (stopped) return;
    const elapsed = (Date.now() - start) * speed;
    while (i < packets.length && packets[i].t <= elapsed) onPacket(packets[i++].buf);
    if (i >= packets.length) {
      if (loop) { i = 0; start = Date.now(); } else { onEnd?.(); return; }
    }
    setTimeout(tick, 5);
  };
  tick();
  return { count: packets.length, duration: packets.at(-1)?.t ?? 0, stop: () => { stopped = true; } };
}
