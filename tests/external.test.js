// Telemetria esterna: pacchetti F1 25 (formato 2025) generati dal simulatore di un altro progetto
// (arcticlore/f1-25-telemetry, MIT; vedi tests/fixtures/esterne/README.md). Controlla che parser e catena di analisi
// funzionino con dati che non abbiamo prodotto noi, comprese le loro scelte fuori specifica.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { SessionContext } from '../server/session-context.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';
import { EnergyAnalyzer } from '../server/energy.js';
import { StrategyEngine } from '../server/strategy.js';
import { buildBriefing } from '../server/briefing.js';
import { computeAlerts } from '../public/js/shared/engineer-rules.js';
import * as D from '../public/js/shared/derive.js';
import { surname } from '../public/js/format.js';
import { readRecording } from '../server/recorder.js';
import { readCapture, toF1rec } from '../tools/convert-capture.js';
import { importRecording } from '../tools/import-recording.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = path.join(ROOT, 'tests/fixtures/esterne/arcticlore-session_short.bin');
const SHA256 = 'ff86a4f3459b871705b04d7f77d491ce81c62c6843c5926b5d58c6d71beb1685';
// nomi scritti dal loro simulatore (RIVAL_NAMES in tools/simulate.py)
const THEIR_NAMES = ['A. Petrov', 'L. Moreau', 'K. Tanaka', 'M. Oliveira', 'S. Novak', 'J. Andersen', 'R. Silva', 'T. Kowalski',
  'D. Fischer', 'N. Haddad', 'P. Ivanov', 'C. Dubois', 'E. Larsson', 'B. Yilmaz', 'F. Rossi', 'G. Mueller', 'H. Suzuki',
  'V. Costa', 'W. Jensen', 'O. Kozlov', 'Z. Martin'];
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-ext-'));

let R;
before(() => {
  const datagrams = readCapture(FIXTURE);
  const state = new RaceState();
  const sessionCtx = new SessionContext(state);
  const tracer = new LapTracer(state);
  const coach = new Coach({ state, tracer });
  const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
  const strategy = new StrategyEngine({ state, tracer, sessionCtx });
  const laps = [];
  tracer.on('lap', (l) => laps.push(l));
  const ids = {}, errors = [], packets = [];
  let alertsOk = true;
  for (const d of datagrams) {
    let pkt;
    try { pkt = parsePacket(d); } catch (e) { errors.push(e.message); continue; }
    ids[pkt.id] = (ids[pkt.id] || 0) + 1;
    packets.push(pkt);
    state.ingest(pkt, 'test');
    sessionCtx.onPacket(pkt);
    tracer.onPacket(pkt);
    energy.onPacket(pkt);
    strategy.onPacket(pkt);
    // regole degli avvisi a ogni Lap Data: non devono mai lanciare eccezioni
    if (pkt.id === 2) {
      try { computeAlerts({ p: state.latest, histories: state.histories, header: state.header, events: state.events }, 0); } catch { alertsOk = false; }
    }
  }
  R = { datagrams, state, sessionCtx, tracer, coach, energy, strategy, laps, ids, errors, packets, alertsOk };
});

after(() => fs.rmSync(TMP, { recursive: true, force: true }));

test('il file è quello pubblicato (SHA-256)', () => {
  const h = crypto.createHash('sha256').update(fs.readFileSync(FIXTURE)).digest('hex');
  assert.equal(h, SHA256);
  assert.equal(R.datagrams.length, 2556);
});

test('tutti i datagrammi si leggono: formato 2025, tutti i 16 tipi di pacchetto', () => {
  assert.deepEqual(R.errors, []);
  assert.deepEqual(Object.keys(R.ids).map(Number).sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
  for (const p of R.packets) {
    assert.equal(p.format, 2025);
    assert.equal(p.header.gameYear, 25);
  }
});

test('valori decodificati coerenti con il loro simulatore', () => {
  const s = R.state.latest[1];
  assert.equal(s.sessionType, 15);
  assert.equal(s.trackId, 7);
  assert.equal(s.totalLaps, 2);
  const parts = R.state.latest[4];
  assert.equal(parts.numActiveCars, 22);
  const names = parts.participants.slice(0, 22).map((p) => p.name);
  for (const n of THEIR_NAMES) assert.ok(names.includes(n), `manca ${n}`);
  // posizioni: una per vettura, da 1 a 22
  const pos = R.state.latest[2].lapData.slice(0, 22).map((l) => l.carPosition).sort((a, b) => a - b);
  assert.deepEqual(pos, Array.from({ length: 22 }, (_, i) => i + 1));
  // telemetria fisicamente sensata
  for (const t of R.state.latest[6].carTelemetryData.slice(0, 22)) {
    assert.ok(t.speed >= 0 && t.speed < 400, `velocità ${t.speed}`);
    assert.ok(t.throttle >= 0 && t.throttle <= 1 && t.brake >= 0 && t.brake <= 1);
    assert.ok(t.gear >= -1 && t.gear <= 8);
  }
  assert.equal(R.sessionCtx.current.kind, 'gara');
});

test('giri ricostruiti per tutte le vetture, uguali alla Session History del gioco', () => {
  assert.equal(R.laps.length, 44, '22 vetture × 2 giri');
  const mine = R.laps.filter((l) => l.car === 0);
  assert.deepEqual(mine.map((l) => l.lap), [1, 2]);
  const hist = R.state.histories[0].lapHistoryData;
  for (const l of mine) assert.equal(l.time, hist[l.lap - 1].lapTimeInMS, `giro ${l.lap}`);
  for (const l of R.laps) {
    assert.ok(l.pts.length >= 50, `punti giro ${l.car}/${l.lap}`);
    for (let k = 1; k < l.pts.length; k++) assert.ok(l.pts[k].d > l.pts[k - 1].d, 'distanza crescente');
  }
});

test('riassunto per l\'ingegnere, strategia e avvisi senza valori rotti', () => {
  const d = { p: R.state.latest, histories: R.state.histories, header: R.state.header, events: R.state.events };
  const b = buildBriefing(d);
  assert.doesNotMatch(b, /undefined|NaN|Infinity/);
  assert.doesNotMatch(b, /settore 4/, 'settore fuori specifica (3) non deve diventare "settore 4"');
  assert.doesNotMatch(b, /\(giro 0\)/);
  assert.match(b, /Silverstone/);
  const sb = R.strategy.briefing(0);
  assert.match(sb, /STRATEGIA/);
  assert.doesNotMatch(sb, /undefined|NaN|Infinity/);
  assert.doesNotMatch(JSON.stringify(R.strategy.snapshot(0)), /NaN|Infinity/);
  assert.equal(R.strategy.analysis(0).rejoin, null, 'a gara finita niente posizione di rientro');
  assert.doesNotMatch(JSON.stringify(R.energy.snapshot(0)), /NaN/);
  assert.ok(R.alertsOk, 'le regole degli avvisi non lanciano eccezioni');
});

test('nomi con l\'iniziale puntata ("D. Fischer"): il cognome è quello giusto', () => {
  assert.equal(surname('D. Fischer'), 'FISCHER');
  assert.equal(surname('Max VERSTAPPEN'), 'VERSTAPPEN');
  assert.equal(surname('Player One'), 'ONE');
  const d = { p: R.state.latest, histories: R.state.histories, header: R.state.header };
  const all = D.activeCars(d).map((i) => surname(D.driverName(d, i)));
  assert.ok(all.every((n) => n.length > 2 && !n.endsWith('.')), all.join(', '));
});

test('conversione in .f1rec (tempi dall\'header) e importazione nell\'archivio', () => {
  const rec = path.join(TMP, 'arcticlore.f1rec');
  fs.writeFileSync(rec, toF1rec(R.datagrams));
  const back = readRecording(rec);
  assert.equal(back.length, R.datagrams.length);
  assert.ok(back.every((p, k) => k === 0 || p.t >= back[k - 1].t), 'tempi non decrescenti');
  assert.ok(back.at(-1).t > 15000 && back.at(-1).t < 60000, `durata ${back.at(-1).t} ms`);
  assert.ok(back[100].buf.equals(R.datagrams[100]));
  const r = importRecording(rec, { dataDir: TMP, log: { warn() {}, log() {} } });
  assert.equal(r.sessions.length, 1);
  assert.equal(r.sessions[0].kind, 'gara');
});
