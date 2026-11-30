// Test dell'archivio dei weekend: schema, codifica delle tracce, registrazione di un weekend simulato
// (prove, qualifica, gara) e tutte le rotte /api/archive.
import { test, describe, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';
import { SessionContext } from '../server/session-context.js';
import { openDatabase, SCHEMA_VERSION } from '../server/archive/db.js';
import zlib from 'node:zlib';
import { encodeTrace, decodeTrace, COLUMNS, columnValue } from '../server/archive/codec.js';
import { Archive } from '../server/archive/recorder.js';
import { handleArchive } from '../server/archive/api.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-archive-'));

// Tolleranze della quantizzazione (vedi COLUMNS in server/archive/codec.js)
const TOL = Object.fromEntries(COLUMNS.map((c) => [c.key, 0.5 / c.scale + 1e-9]));

function assertTraceEqual(orig, cols, label) {
  for (const col of COLUMNS) {
    const { key } = col;
    const got = cols[key];
    assert.equal(got.length, orig.length, `${label}: lunghezza ${key}`);
    for (let i = 0; i < orig.length; i++) {
      const a = columnValue(col, orig[i]), b = got[i];
      if (a == null || !Number.isFinite(a)) { assert.equal(b, null, `${label}: ${key}[${i}] doveva essere null`); continue; }
      assert.ok(Math.abs(a - b) <= TOL[key], `${label}: ${key}[${i}] ${a} → ${b}`);
    }
  }
}

// ---------------------------------------------------------------- unità
test('schema: creazione, versione e riapertura', () => {
  const file = path.join(TMP, 'schema.db');
  let db = openDatabase(file);
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name);
  for (const t of ['weekends', 'sessions', 'drivers', 'laps', 'traces', 'corners', 'corner_runs', 'events', 'engineer_log', 'final_classification', 'tracks', 'schema_version']) {
    assert.ok(tables.includes(t), `tabella ${t} mancante`);
  }
  assert.equal(db.prepare('SELECT MAX(version) v FROM schema_version').get().v, SCHEMA_VERSION);
  db.close();
  db = openDatabase(file); // seconda apertura: nessuna migrazione ripetuta
  assert.equal(db.prepare('SELECT COUNT(*) c FROM schema_version').get().c, SCHEMA_VERSION);
  db.close();
});

test('codifica tracce: le tracce salvate con meno colonne si leggono ancora', () => {
  // simula una traccia del formato precedente: solo le prime 16 colonne
  const pts = [{ d: 1, t: 2, v: 100, th: 1, br: 0, g: 3, st: 0.1, x: 5, z: 6, e: 1000, ed: 0, eh: 0, em: 1, ot: 0, aa: 0, drs: 0 }];
  const raw = zlib.inflateSync(encodeTrace(pts));
  const n = raw.readUInt32LE(1);
  const head = Buffer.from(raw.subarray(0, 6));
  head.writeUInt8(16, 5);
  // lunghezza in byte delle prime 16 colonne per 1 campione
  const sizes = { i8: 1, i16: 2, i32: 4 };
  const len16 = COLUMNS.slice(0, 16).reduce((a, c) => a + sizes[c.type] * n, 0);
  const old = zlib.deflateSync(Buffer.concat([head, raw.subarray(6, 6 + len16)]));
  const { cols } = decodeTrace(old);
  assert.equal(cols.v[0], 100);
  assert.equal(cols.sf, undefined);
  assert.equal(cols.fx, undefined);
});

test('codifica tracce: superficie, slittamento ruote e direzione', () => {
  const pts = [
    { d: 0, t: 0, v: 200, sf: 1, sr: [0.02, 0.03, -0.31, 0.01], fx: 0.7071, fy: 0, fz: 0.7071, rx: 0.7071, ry: 0, rz: -0.7071 },
    { d: 5, t: 90, v: 199, sf: 2, sr: undefined, fx: 0.71, fy: 0.001, fz: 0.704, rx: 0.704, ry: 0, rz: -0.71 },
  ];
  const { cols } = decodeTrace(encodeTrace(pts));
  assert.deepEqual(cols.sf, [1, 2]);
  assert.equal(cols.sr2[0], -0.31);
  assert.equal(cols.sr2[1], null);
  assert.ok(Math.abs(cols.fx[1] - 0.71) < 1e-4 && Math.abs(cols.rz[0] + 0.7071) < 1e-4);
});

test('codifica tracce: andata e ritorno con valori nulli', () => {
  const pts = Array.from({ length: 1500 }, (_, i) => ({
    d: i * 3.37, t: i * 41, v: 80 + 220 * Math.abs(Math.sin(i / 90)), th: Math.random(), br: i % 7 ? 0 : Math.random(),
    g: 1 + (i % 8), st: Math.sin(i / 40) * 0.8, x: i % 50 === 0 ? null : 1200 * Math.cos(i / 240), z: i % 50 === 0 ? null : -800 + i * 0.4,
    e: 4e6 - i * 900.25, ed: i * 812, eh: i * 301, em: 1, ot: i % 100 < 10 ? 1 : 0, aa: i % 3 ? null : 1, drs: 0,
  }));
  const blob = encodeTrace(pts);
  const { n, cols } = decodeTrace(blob);
  assert.equal(n, pts.length);
  assertTraceEqual(pts, cols, 'sintetica');
  assert.ok(blob.length < JSON.stringify(pts).length / 4, `compressione scarsa: ${blob.length} byte`);
  assert.equal(decodeTrace(encodeTrace([])).n, 0);
});

// ---------------------------------------------------------------- weekend simulato
describe('weekend simulato (prove, qualifica, gara)', () => {
  let archive, srv, base, sessionsSeen = [];
  const originals = new Map(); // `${uid}:${car}:${lap}` → pts del tracciatore (per il confronto)
  const report = {};

  async function runSession(kind, sock, ctx) {
    const t0 = Date.now();
    const ended = new Promise((resolve) => {
      const onEnd = (m) => { if (m.kind === kind) { ctx.off('end', onEnd); resolve(m); } };
      ctx.on('end', onEnd);
    });
    const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port),
      '--speed', '10', '--rate', '60', '--laps', '4', '--session', kind, '--seed', '11'], { stdio: 'ignore' });
    try {
      const m = await Promise.race([ended, sleep(110000).then(() => null)]);
      assert.ok(m, `la sessione ${kind} non è terminata`);
      sessionsSeen.push(m);
    } finally {
      sim.kill('SIGKILL');
    }
    report[`durata ${kind}`] = `${((Date.now() - t0) / 1000).toFixed(1)} s`;
    await sleep(300); // ultimi pacchetti in volo
  }

  before(async () => {
    const state = new RaceState();
    const sessionCtx = new SessionContext(state);
    const tracer = new LapTracer(state);
    const coach = new Coach({ state, tracer });
    archive = new Archive({
      // keepOthers: questi test verificano i dati di tutte le vetture; la pulizia di fine sessione è provata a parte
      file: path.join(TMP, 'pitwall.db'), state, sessionCtx, tracer, coach, log: { warn: (m) => console.warn(m) }, keepOthers: true,
      cornerNames: (trackId, len, corners) => corners.map((c) => (c.n === 1 ? { label: '1', name: 'Curva della prova' } : null)),
    });
    tracer.on('lap', (l) => { if (originals.size < 200) originals.set(`${l.sessionUID}:${l.car}:${l.lap}`, l.pts.map((p) => ({ ...p }))); });

    // tempo speso nella pipeline per pacchetto (per verificare che l'archivio non rallenti l'UDP)
    let pktTime = 0, pkts = 0;
    const sock = dgram.createSocket('udp4');
    await new Promise((r) => sock.bind(0, '127.0.0.1', r));
    sock.on('message', (msg) => {
      const t = performance.now();
      try {
        const pkt = parsePacket(msg);
        state.ingest(pkt, 'test');
        sessionCtx.onPacket(pkt);
        tracer.onPacket(pkt);
        archive.onPacket(pkt);
      } catch (err) { console.warn(err.message); }
      pktTime += performance.now() - t; pkts++;
    });
    try {
      for (const kind of ['prove', 'qualifica', 'gara']) await runSession(kind, sock, sessionCtx);
    } finally {
      sock.close();
    }
    archive.flush();
    report['pacchetti'] = pkts;
    report['pipeline per pacchetto'] = `${((pktTime / pkts) * 1000).toFixed(0)} µs`;
    report['flush'] = `${archive.stats.flushes} transazioni, max ${archive.stats.maxFlushMs.toFixed(1)} ms, ultima ${archive.stats.lastFlushMs.toFixed(1)} ms`;

    srv = http.createServer((req, res) => handleArchive(req, res, new URL(req.url, 'http://localhost'), archive));
    await new Promise((r) => srv.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${srv.address().port}/api/archive`;
  }, { timeout: 360000 });

  after(() => {
    srv?.close();
    archive?.close();
    console.log('\n[archivio] misure:', JSON.stringify(report, null, 2));
    fs.rmSync(TMP, { recursive: true, force: true });
  });

  const get = async (p) => {
    const r = await fetch(base + p);
    return { status: r.status, body: await r.json() };
  };

  test('le tre sessioni finiscono nello stesso weekend', async () => {
    assert.equal(sessionsSeen.length, 3);
    assert.equal(new Set(sessionsSeen.map((m) => m.sessionUID)).size, 3, 'sessionUID diversi');
    const { status, body } = await get('/weekends');
    assert.equal(status, 200);
    assert.equal(body.weekends.length, 1);
    const w = body.weekends[0];
    assert.equal(w.key, sessionsSeen[0].weekendKey);
    assert.equal(w.trackId, 42);
    assert.equal(w.trackName, 'Madrid');
    assert.ok(w.startedAt > 0 && w.endedAt >= w.startedAt);
    assert.deepEqual(w.sessions.map((s) => s.kind), ['prove', 'qualifica', 'gara']);
    for (const s of w.sessions) {
      for (const k of ['id', 'sessionUID', 'kind', 'sessionType', 'sessionName', 'startedAt', 'endedAt', 'playerLaps', 'bestLapMs', 'position', 'weather']) {
        assert.ok(k in s, `campo ${k} mancante nella sessione`);
      }
      assert.ok(s.playerLaps >= 3, `giri del giocatore: ${s.playerLaps}`);
      assert.ok(s.bestLapMs > 30000, `miglior giro: ${s.bestLapMs}`);
      assert.ok(s.position >= 1);
    }
    assert.equal(w.sessions[2].sessionName, 'Gara');
    assert.equal(w.sessions[0].sessionName, 'Prove libere 1');
  });

  test('dettaglio weekend: progressione per curve, energia e giri', async () => {
    const key = sessionsSeen[0].weekendKey;
    const { status, body } = await get(`/weekends/${encodeURIComponent(key)}`);
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(body.weekend).sort(), ['endedAt', 'key', 'startedAt', 'trackId', 'trackName']);
    assert.equal(body.sessions.length, 3);
    const { corners, energy, laps } = body.progression;
    assert.ok(corners.length >= 8, `curve: ${corners.length}`);
    assert.equal(corners[0].label, '1');
    assert.equal(corners[0].name, 'Curva della prova');
    assert.equal(corners[1].label, String(corners[1].n));
    for (const c of corners) {
      assert.equal(c.perSession.length, 3);
      for (const p of c.perSession) {
        assert.deepEqual(Object.keys(p).sort(), ['deltaS', 'kind', 'myAvgMs', 'myBestMs', 'sessionBestMs', 'sessionBestName', 'sessionId']);
      }
    }
    const measured = corners.flatMap((c) => c.perSession).filter((p) => p.myBestMs != null);
    assert.ok(measured.length >= corners.length * 2, 'troppe curve senza misure');
    assert.ok(measured.every((p) => p.deltaS >= 0 && typeof p.sessionBestName === 'string'));
    assert.equal(energy.length, 3);
    for (const e of energy) {
      for (const k of ['sessionId', 'kind', 'laps', 'avgDeployedJ', 'avgHarvestedJ', 'avgHarvestLimitJ', 'avgErsStartJ', 'avgErsEndJ']) assert.ok(k in e, k);
      assert.ok(e.laps >= 1 && e.avgDeployedJ > 0, JSON.stringify(e)); // con 4 giri e una sosta resta almeno un giro pulito
    }
    assert.equal(laps.length, 3);
    // la media esclude i giri con i box: su una macchina lenta la qualifica simulata può avere solo giri di
    // uscita e rientro, e allora la media manca (giusto così); se c'è, non è mai sotto il giro migliore
    for (const l of laps) assert.ok(l.bestLapMs > 0 && (l.avgLapMs == null || l.avgLapMs >= l.bestLapMs) && l.validLaps >= 1, JSON.stringify(l));
    assert.ok(laps.some((l) => l.avgLapMs != null), `nessuna sessione con una media: ${JSON.stringify(laps)}`);
    assert.equal((await get('/weekends/inesistente')).status, 404);
  });

  test('sessione: piloti, classifica, giri con settori, curve ed eventi', async () => {
    const id = (await get('/weekends')).body.weekends[0].sessions[2].id;
    const { status, body } = await get(`/sessions/${id}`);
    assert.equal(status, 200);
    const s = body.session;
    assert.equal(s.kind, 'gara');
    assert.equal(s.trackName, 'Madrid');
    assert.equal(s.trackLength, 5120);
    assert.equal(s.totalLaps, 4);
    assert.equal(s.weekendKey, sessionsSeen[2].weekendKey);
    assert.equal(s.playerCar, sessionsSeen[2].playerCarIndex);
    assert.ok(body.drivers.length >= 20);
    const me = body.drivers.find((d) => d.isPlayer);
    assert.ok(me && me.car === s.playerCar && me.name && me.team && /^#/.test(me.teamColor) && me.raceNumber > 0);
    assert.ok(body.standings.length >= 20);
    assert.equal(body.standings[0].position, 1);
    for (const k of ['car', 'position', 'bestLapMs', 'laps', 'pitStops', 'status', 'totalTimeS']) assert.ok(k in body.standings[0], k);
    assert.equal(body.standings[0].status, 'Arrivato'); // classifica finale dal gioco (pacchetto 8)
    // giri del giocatore (default)
    assert.ok(body.laps.length >= 3);
    assert.ok(body.laps.every((l) => l.car === s.playerCar));
    const full = body.laps.find((l) => l.s1Ms && l.s2Ms && l.s3Ms && l.hasTrace && l.fuelStart != null);
    assert.ok(full, 'nessun giro con i tre settori, la traccia e i dati di inizio giro');
    assert.ok(Math.abs(full.s1Ms + full.s2Ms + full.s3Ms - full.timeMs) <= 3, JSON.stringify(full));
    for (const k of ['id', 'car', 'lap', 'timeMs', 'valid', 'pit', 's1Ms', 's2Ms', 's3Ms', 'compound', 'tyreAge', 'fuelStart', 'fuelEnd',
      'ersStart', 'ersEnd', 'deployedJ', 'harvestedJ', 'harvestLimitJ']) assert.ok(k in full, k);
    assert.ok(full.fuelStart > full.fuelEnd, 'il carburante deve calare nel giro');
    assert.ok(full.deployedJ > 0);
    // tutti i giri di tutte le vetture
    const all = (await get(`/sessions/${id}?all=1`)).body.laps;
    assert.ok(new Set(all.map((l) => l.car)).size >= 20, 'servono i giri di tutte le vetture');
    const other = (await get(`/sessions/${id}?car=0`)).body.laps;
    assert.ok(other.length && other.every((l) => l.car === 0));
    // curve
    assert.ok(body.corners.list.length >= 8);
    for (const k of ['n', 'label', 'name', 'entry', 'apex', 'exit', 'dir', 'sector']) assert.ok(k in body.corners.list[0], k);
    const rep = body.corners.report;
    assert.equal(rep.length, body.corners.list.length);
    for (const k of ['n', 'myBestMs', 'myAvgMs', 'myLaps', 'sessionBestMs', 'sessionBestCar', 'sessionBestName', 'bestDeltaS']) assert.ok(k in rep[0], k);
    assert.ok(rep.some((r) => r.bestDeltaS > 0.05), 'il giocatore ha errori voluti: deve perdere tempo in qualche curva');
    // eventi (senza i tasti)
    assert.ok(body.events.some((e) => e.code === 'SSTA') || body.events.some((e) => e.code === 'SEND'));
    assert.ok(body.events.every((e) => e.code !== 'BUTN' && typeof e.t === 'number'));
    assert.equal((await get('/sessions/99999')).status, 404);
    assert.equal((await get('/sessions/abc')).status, 404);
  });

  test('curva: passaggi di tutte le vetture ordinati per tempo', async () => {
    const id = (await get('/weekends')).body.weekends[0].sessions[1].id;
    const { status, body } = await get(`/sessions/${id}/corner/1`);
    assert.equal(status, 200);
    assert.equal(body.corner.n, 1);
    assert.equal(body.corner.name, 'Curva della prova');
    assert.ok(body.runs.length >= 20);
    for (let i = 1; i < body.runs.length; i++) assert.ok(body.runs[i].timeMs >= body.runs[i - 1].timeMs);
    const r = body.runs[0];
    for (const k of ['lapId', 'car', 'name', 'lap', 'timeMs', 'valid', 'metrics']) assert.ok(k in r, k);
    assert.ok(r.lapId > 0 && r.metrics.minV > 0);
    const mine = await get(`/sessions/${id}/corner/1?car=3`);
    assert.ok(mine.body.runs.length >= 1 && mine.body.runs.every((x) => x.car === 3));
    assert.equal((await get(`/sessions/${id}/corner/999`)).status, 404);
  });

  test('traccia di un giro: colonnare e identica a quella registrata', async () => {
    const w = (await get('/weekends')).body.weekends[0];
    let checked = 0;
    for (const s of w.sessions) {
      const laps = (await get(`/sessions/${s.id}?all=1`)).body.laps.filter((l) => l.hasTrace);
      for (const l of laps.slice(0, 15)) {
        const orig = originals.get(`${s.sessionUID}:${l.car}:${l.lap}`);
        if (!orig) continue;
        const { status, body } = await get(`/laps/${l.id}/trace`);
        assert.equal(status, 200);
        assert.deepEqual(Object.keys(body.lap).sort(), ['car', 'id', 'lap', 'name', 'pit', 'sessionId', 'timeMs', 'valid']);
        for (const k of ['d', 't', 'v', 'th', 'br', 'g', 'st', 'x', 'z', 'e', 'ed', 'eh', 'ot', 'aa']) assert.ok(Array.isArray(body.pts[k]), k);
        assertTraceEqual(orig, body.pts, `giro ${l.id}`);
        checked++;
      }
    }
    assert.ok(checked >= 10, `giri confrontati: ${checked}`);
    assert.equal((await get('/laps/999999/trace')).status, 404);
  });

  test('libreria circuiti: curve, contorno e miglior giro', async () => {
    const { status, body } = await get('/tracks');
    assert.equal(status, 200);
    assert.equal(body.tracks.length, 1);
    const t = body.tracks[0];
    assert.equal(t.trackId, 42);
    assert.equal(t.trackLength, 5120);
    assert.equal(t.sessions, 3);
    assert.ok(t.corners.length >= 8 && t.corners[0].label === '1');
    assert.ok(t.outline.length > 300 && t.outline.every((p) => p.length === 2 && Number.isFinite(p[0])), `contorno: ${t.outline.length}`);
    assert.ok(t.bestLapMs > 30000);
    assert.equal((await get('/nulla')).status, 404);
  });

  test('contesto weekend per l\'ingegnere, extra dei giri e radio', async () => {
    const m = sessionsSeen[2];
    const ctx = archive.weekendContext(m.weekendKey, m.playerCarIndex);
    assert.equal(ctx.sessions.length, 3);
    for (const s of ctx.sessions) {
      assert.ok(s.kind && s.sessionUID && s.bestLapMs > 0 && (s.avgLapMs == null || s.avgLapMs >= s.bestLapMs), JSON.stringify(s));
      assert.ok(Array.isArray(s.worstCorners) && s.worstCorners.length <= 3);
      for (const c of s.worstCorners) assert.ok(c.n > 0 && typeof c.label === 'string' && c.deltaS > 0);
      assert.ok(s.energy && s.energy.avgDeployedJ > 0);
    }
    assert.ok(ctx.sessions.some((s) => s.worstCorners.length), 'con gli errori voluti qualche curva peggiore deve esserci');
    assert.ok(JSON.stringify(ctx).length < 4000, 'contesto troppo grande per il prompt');
    assert.equal(archive.weekendContext('nessuno', 0), null);

    // dato extra su un giro esistente e su uno nuovo
    const me = m.playerCarIndex;
    assert.ok(archive.recordLapExtra(m.sessionUID, me, 2, 'energia', { score: 0.8, note: 'ok' }));
    assert.ok(archive.recordLapExtra(m.sessionUID, me, 2, 'altro', [1, 2]));
    assert.ok(!archive.recordLapExtra(m.sessionUID, me, 2, 'chiave non valida', 1));
    archive.recordEngineerLog({ at: Date.now(), question: 'Come va?', answer: 'Bene.', error: null, source: 'testo', timings: { total: 900 } });
    archive.flush();
    const id = (await get('/weekends')).body.weekends[0].sessions[2].id;
    const lap2 = (await get(`/sessions/${id}`)).body.laps.find((l) => l.lap === 2);
    assert.deepEqual(lap2.extras, { energia: { score: 0.8, note: 'ok' }, altro: [1, 2] });
    assert.ok(lap2.timeMs > 0, 'l\'extra non deve cancellare i dati del giro');
    const log = archive.db.prepare('SELECT * FROM engineer_log').all();
    assert.equal(log.length, 1);
    assert.equal(log[0].question, 'Come va?');
  });

  test('fine sessione: restano solo i miei dati (più classifica e migliori passaggi in curva)', async () => {
    const gara = sessionsSeen[2];
    const before = (await get(`/sessions/${(await get('/weekends')).body.weekends[0].sessions[2].id}?all=1`)).body;
    const me = before.session.playerCar;
    assert.ok(before.laps.some((l) => l.car !== me), 'prima della pulizia ci sono i giri degli altri');
    archive.pruneOthers(gara.sessionUID);
    const after = (await get(`/sessions/${before.session.id}?all=1`)).body;
    assert.ok(after.laps.length > 0 && after.laps.every((l) => l.car === me), 'restano solo i miei giri');
    assert.equal(after.standings.length, before.standings.length, 'la classifica resta');
    const rep = after.corners.report.filter((r) => r.sessionBestMs != null);
    assert.ok(rep.length >= 3, 'i riferimenti delle curve restano');
    const n = after.corners.list[0].n;
    const runs = (await get(`/sessions/${before.session.id}/corner/${n}`)).body.runs;
    assert.ok(runs.filter((r) => r.car !== me).length <= 1, 'degli altri resta al massimo il miglior passaggio');
  });

  test('dimensione del database', () => {
    const db = archive.db;
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    const file = path.join(TMP, 'pitwall.db');
    const size = fs.statSync(file).size;
    const laps = db.prepare('SELECT COUNT(*) c FROM laps').get().c;
    const tr = db.prepare('SELECT COUNT(*) c, SUM(LENGTH(data)) bytes, AVG(n) pts FROM traces').get();
    const runs = db.prepare('SELECT COUNT(*) c FROM corner_runs').get().c;
    const perSession = db.prepare('SELECT s.kind, COUNT(l.id) laps FROM sessions s JOIN laps l ON l.session_id = s.id GROUP BY s.id ORDER BY s.id').all();
    const bytesPerPt = tr.bytes / tr.c / tr.pts;
    Object.assign(report, {
      'file db': `${(size / 1024).toFixed(0)} kB`,
      'giri / tracce': `${laps} / ${tr.c}`,
      'giri per sessione': perSession.map((r) => `${r.kind} ${r.laps}`).join(', '),
      'passaggi in curva': runs,
      'campioni medi per giro (simulatore x10)': Math.round(tr.pts),
      'traccia compressa media': `${(tr.bytes / tr.c / 1024).toFixed(1)} kB (${bytesPerPt.toFixed(2)} byte/campione)`,
      'db per giro (tutto incluso)': `${(size / laps / 1024).toFixed(1)} kB`,
    });
    // stima a frequenza reale: un giro a 60 Hz ha ~10 volte i campioni del simulatore accelerato x10
    const [one] = originals.values();
    const dense = [];
    for (let i = 0; i < one.length - 1; i++) {
      for (let k = 0; k < 10; k++) {
        const a = one[i], b = one[i + 1], f = k / 10, j = () => (Math.random() - 0.5);
        const mix = (key) => (a[key] == null || b[key] == null ? a[key] : a[key] + (b[key] - a[key]) * f);
        dense.push({ ...a, d: mix('d'), t: Math.round(mix('t')), v: Math.round(mix('v')), th: Math.min(1, Math.max(0, mix('th') + j() * 0.01)),
          br: mix('br'), st: mix('st') + j() * 0.004, x: mix('x') + j() * 0.01, z: mix('z') + j() * 0.01, e: Math.round(mix('e')), ed: Math.round(mix('ed')), eh: Math.round(mix('eh')) });
      }
    }
    const denseBytes = encodeTrace(dense).length;
    report['stima giro reale 60 Hz'] = `${dense.length} campioni → ${(denseBytes / 1024).toFixed(1)} kB (≈ ${((denseBytes * 22 * 57) / 1048576).toFixed(0)} MB per gara di 57 giri con 22 vetture)`;
    assert.ok(bytesPerPt < 12, `troppi byte per campione: ${bytesPerPt}`);
    assert.ok(size / laps < 64 * 1024, `troppi byte per giro: ${size / laps}`);
  });
});
