#!/usr/bin/env node
// Importa nell'archivio una registrazione .f1rec (fatta con il pulsante "Registra" o --record):
// i pacchetti passano per la stessa catena del server (giri, curve, energia), alla massima velocità.
//
//   node tools/import-recording.js recordings/sessione-….f1rec [--data <cartella>] [--force] [--keep-others]
//
// --data         cartella dell'archivio (default: la cartella del progetto, file pitwall.db)
// --force        reimporta anche le sessioni già presenti nell'archivio
// --keep-others  conserva anche i giri degli altri piloti (di default restano solo i miei)
// Stampa una riga JSON finale con l'esito (usata dalla pagina Storico).

import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readRecording } from '../server/recorder.js';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { SessionContext } from '../server/session-context.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';
import { EnergyAnalyzer } from '../server/energy.js';
import { Archive } from '../server/archive/recorder.js';
import { SessionAliaser } from '../server/session-alias.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function importRecording(file, { dataDir = ROOT, force = false, keepOthers = false, log = console } = {}) {
  const packets = readRecording(file);
  const archive = new Archive({ file: path.join(dataDir, 'pitwall.db'), state: null, sessionCtx: null, tracer: null, coach: null, log });
  // sessioni già nell'archivio: saltate (salvo --force)
  const known = new Set(archive.db.prepare('SELECT uid FROM sessions').all().map((r) => r.uid));
  archive.close();

  const state = new RaceState();
  const sessionCtx = new SessionContext(state);
  const tracer = new LapTracer(state);
  const coach = new Coach({ state, tracer });
  const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
  const skip = new Set();
  const seen = new Set();
  // filtro: i pacchetti delle sessioni già importate non arrivano all'archivio
  const gate = (uid) => !skip.has(uid);
  const arch = new Archive({ file: path.join(dataDir, 'pitwall.db'), state, sessionCtx: filtered(sessionCtx, (m) => gate(m.sessionUID)), tracer: filtered(tracer, (l) => gate(l.sessionUID)), coach: filtered(coach, (a) => gate(a.sessionUID)), log, keepOthers });
  arch.setCornerNamer((_t, _l, corners) => corners.map((c) => ({ label: c.label ?? String(c.n), name: c.name ?? null })));
  energy.on('lapEnergy', (e) => { if (gate(e.sessionUID)) arch.recordLapExtra(e.sessionUID, e.car, e.lap, 'energia', e.summary); });

  let bad = 0;
  // registrazioni con una ripresa da salvataggio: una sola sessione (come dal vivo)
  const aliaser = new SessionAliaser({ lookup: (wl, sl, type) => arch.sessionUidByLink(wl, sl, type) });
  for (const { buf } of packets) {
    let pkt;
    try { pkt = parsePacket(buf); } catch { bad++; continue; }
    if (!aliaser.resolve(pkt)) continue;
    const uid = pkt.header.sessionUID;
    if (uid !== '0' && !seen.has(uid)) {
      seen.add(uid);
      if (known.has(uid) && !force) skip.add(uid);
    }
    state.ingest(pkt, 'import');
    sessionCtx.onPacket(pkt);
    tracer.onPacket(pkt);
    energy.onPacket(pkt);
    if (gate(uid)) arch.onPacket(pkt);
  }
  sessionCtx.shutdown();
  arch.flush();
  const imported = [...seen].filter((u) => !skip.has(u));
  const rows = imported.length
    ? arch.db.prepare(`SELECT id, uid, kind FROM sessions WHERE uid IN (${imported.map(() => '?').join(',')})`).all(...imported)
    : [];
  arch.close();
  return { file: path.basename(file), packets: packets.length, unreadable: bad, sessions: rows.map((r) => ({ id: r.id, kind: r.kind })), skipped: skip.size };
}

// Inoltra gli eventi di un emettitore solo se passano il filtro
function filtered(src, ok) {
  return { on: (ev, fn) => src.on(ev, (x) => { if (ok(x || {})) fn(x); }) };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const file = args.find((a) => !a.startsWith('--') && args[args.indexOf(a) - 1] !== '--data');
  const di = args.indexOf('--data');
  if (!file) {
    console.error('Uso: node tools/import-recording.js <file.f1rec> [--data <cartella>] [--force] [--keep-others]');
    process.exit(1);
  }
  try {
    const r = importRecording(path.resolve(file), {
      dataDir: di >= 0 ? path.resolve(args[di + 1]) : ROOT, force: args.includes('--force'), keepOthers: args.includes('--keep-others'),
      log: { warn: (m) => console.error(m), log() {} },
    });
    console.error(`[import] ${r.file}: ${r.packets} pacchetti, ${r.sessions.length} sessioni importate, ${r.skipped} già presenti`);
    console.log(JSON.stringify(r));
  } catch (err) {
    console.error(`[import] ${err.message}`);
    console.log(JSON.stringify({ error: err.message }));
    process.exit(1);
  }
}
