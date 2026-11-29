// Gestione dell'archivio: statistiche, eliminazione di sessioni e weekend, compattazione, copia di sicurezza,
// esportazione CSV/JSON, elenco e importazione delle registrazioni .f1rec.

import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { stmt } from './db.js';
import { decodeTrace } from './codec.js';
import * as Q from './queries.js';

const size = (f) => { try { return fs.statSync(f).size; } catch { return 0; } };

export function stats(archive, { recordingsDir } = {}) {
  const db = archive.db;
  const count = (t) => stmt(db, `SELECT COUNT(*) AS n FROM ${t}`).get().n;
  const tb = stmt(db, 'SELECT COALESCE(SUM(LENGTH(data)), 0) AS b FROM traces').get().b;
  const imported = new Set(stmt(db, 'SELECT uid FROM sessions').all().map((r) => r.uid));
  return {
    file: path.basename(archive.file),
    sizeBytes: size(archive.file) + size(`${archive.file}-wal`),
    counts: {
      weekends: count('weekends'), sessions: count('sessions'), laps: count('laps'), traces: count('traces'),
      debriefs: count('debriefs'), notes: stmt(db, 'SELECT COUNT(*) AS n FROM driver_notes WHERE active = 1').get().n,
    },
    traceBytes: Number(tb),
    reliability: reliability(db),
    recordings: recordings(recordingsDir),
    importedSessions: imported.size,
  };
}

export function recordings(dir) {
  if (!dir) return [];
  let names = [];
  try { names = fs.readdirSync(dir).filter((n) => n.endsWith('.f1rec')); } catch { return []; }
  return names.map((name) => {
    const st = fs.statSync(path.join(dir, name));
    return { name, sizeBytes: st.size, modifiedAt: st.mtimeMs };
  }).sort((a, b) => b.modifiedAt - a.modifiedAt);
}

// Dopo un'eliminazione: niente riferimenti a giri che non esistono più (miglior giro della libreria circuiti)
function clearDangling(db) {
  stmt(db, 'UPDATE tracks SET best_lap_id = NULL, best_lap_ms = NULL WHERE best_lap_id IS NOT NULL AND best_lap_id NOT IN (SELECT id FROM laps)').run();
}

// Esegue fn in una transazione
function tx(db, fn) {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; } catch (err) { db.exec('ROLLBACK'); throw err; }
}

// Un giro: telemetria, passaggi in curva e (se è del pilota) analisi dell'ingegnere di quel giro
export function deleteLap(archive, lapId) {
  archive.flush();
  const db = archive.db;
  const l = stmt(db, 'SELECT l.*, s.player_car FROM laps l JOIN sessions s ON s.id = l.session_id WHERE l.id = ?').get(lapId);
  if (!l) return null;
  tx(db, () => {
    stmt(db, 'DELETE FROM corner_runs WHERE session_id = ? AND car = ? AND lap = ?').run(l.session_id, l.car, l.lap);
    if (l.car === l.player_car) {
      stmt(db, 'DELETE FROM lap_analyses WHERE session_id = ? AND lap = ?').run(l.session_id, l.lap);
      stmt(db, 'DELETE FROM decisions WHERE session_id = ? AND lap = ?').run(l.session_id, l.lap);
    }
    stmt(db, 'DELETE FROM laps WHERE id = ?').run(lapId); // la traccia si cancella a cascata
    clearDangling(db);
  });
  return { sessionId: l.session_id, car: l.car, lap: l.lap };
}

export function deleteDebrief(archive, sessionId) {
  archive.flush();
  return Number(stmt(archive.db, 'DELETE FROM debriefs WHERE session_id = ?').run(sessionId).changes) > 0;
}

// Tutto lo storico: weekend, sessioni, giri, analisi, debrief, note sul pilota. Resta la libreria dei circuiti
// (tracciati e curve, utili alle prossime sessioni), senza i migliori giri.
export function deleteAll(archive) {
  archive.flush();
  const db = archive.db;
  const uids = stmt(db, 'SELECT uid FROM sessions').all().map((r) => r.uid);
  const n = stmt(db, 'SELECT COUNT(*) AS n FROM sessions').get().n;
  tx(db, () => {
    stmt(db, 'DELETE FROM sessions').run();
    stmt(db, 'DELETE FROM weekends').run();
    stmt(db, 'DELETE FROM driver_notes').run();
    stmt(db, 'DELETE FROM engineer_log').run();
    stmt(db, 'DELETE FROM decisions').run();
    clearDangling(db);
  });
  for (const u of uids) archive.forget?.(u);
  vacuum(archive);
  return { sessions: n };
}

export function deleteSession(archive, id) {
  archive.flush();
  const s = Q.sessionRow(archive.db, id);
  if (!s) return false;
  archive.db.exec('BEGIN');
  try {
    stmt(archive.db, 'DELETE FROM sessions WHERE id = ?').run(id);
    stmt(archive.db, 'DELETE FROM weekends WHERE key = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE weekend_key = ?)').run(s.weekend_key, s.weekend_key);
    clearDangling(archive.db);
    archive.db.exec('COMMIT');
  } catch (err) {
    archive.db.exec('ROLLBACK');
    throw err;
  }
  archive.forget?.(s.uid);
  return true;
}

export function deleteWeekend(archive, key) {
  archive.flush();
  if (!Q.weekendRow(archive.db, key)) return false;
  const uids = stmt(archive.db, 'SELECT uid FROM sessions WHERE weekend_key = ?').all(key).map((r) => r.uid);
  archive.db.exec('BEGIN');
  try {
    stmt(archive.db, 'DELETE FROM sessions WHERE weekend_key = ?').run(key);
    stmt(archive.db, 'DELETE FROM weekends WHERE key = ?').run(key);
    clearDangling(archive.db);
    archive.db.exec('COMMIT');
  } catch (err) {
    archive.db.exec('ROLLBACK');
    throw err;
  }
  for (const u of uids) archive.forget?.(u);
  return true;
}

export function vacuum(archive) {
  archive.flush();
  const before = size(archive.file) + size(`${archive.file}-wal`);
  archive.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  archive.db.exec('VACUUM');
  archive.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); // il VACUUM passa dal WAL: lo riporto nel file principale
  return { before, after: size(archive.file) + size(`${archive.file}-wal`) };
}

// Copia coerente del database (VACUUM INTO), in <cartella dati>/backups
export function backup(archive, dir) {
  archive.flush();
  fs.mkdirSync(dir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const file = path.join(dir, `pitwall-${stamp}.db`);
  archive.db.prepare('VACUUM INTO ?').run(file);
  return { file: path.basename(file), sizeBytes: size(file) };
}

// ---------------------------------------------------------------- esportazione
const LAP_COLS = [
  ['lap', 'giro'], ['time_ms', 'tempo_ms'], ['valid', 'valido'], ['pit', 'box'], ['s1_ms', 's1_ms'], ['s2_ms', 's2_ms'], ['s3_ms', 's3_ms'],
  ['compound', 'mescola'], ['tyre_age', 'eta_gomma'], ['fuel_start', 'benzina_inizio_kg'], ['fuel_end', 'benzina_fine_kg'],
  ['ers_start', 'batteria_inizio_j'], ['ers_end', 'batteria_fine_j'], ['deployed_j', 'energia_usata_j'], ['harvested_j', 'energia_recuperata_j'],
  ['harvest_limit_j', 'limite_recupero_j'],
];

export function csv(rows) {
  const cell = (v) => {
    if (v == null) return '';
    const s = typeof v === 'number' ? String(v) : String(v);
    return /[",;\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return rows.map((r) => r.map(cell).join(',')).join('\n') + '\n';
}

export function exportSession(archive, id, { car = null, format = 'json', debriefer = null } = {}) {
  archive.flush();
  const db = archive.db;
  const s = Q.sessionRow(db, id);
  if (!s) return null;
  const c = Q.carFor(s, car);
  const laps = stmt(db, 'SELECT * FROM laps WHERE session_id = ? AND car = ? ORDER BY lap').all(s.id, c);
  const base = `${Q.trackName(s.track_id) ?? 'pista'}-${s.kind}-${new Date(s.started_at).toISOString().slice(0, 10)}`.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
  if (format === 'csv') {
    const rows = [LAP_COLS.map(([, h]) => h), ...laps.map((l) => LAP_COLS.map(([k]) => l[k]))];
    return { name: `${base}.csv`, type: 'text/csv; charset=utf-8', body: csv(rows) };
  }
  const nameOf = Q.nameMap(db, s);
  const body = {
    session: { id: s.id, weekendKey: s.weekend_key, kind: s.kind, sessionName: Q.sessionName(s.session_type), trackId: s.track_id, trackName: Q.trackName(s.track_id), trackLength: s.track_length, startedAt: s.started_at, endedAt: s.ended_at, car: c, driver: nameOf(c) },
    laps: laps.map(Q.lapJSON),
    standings: Q.standings(db, s),
    corners: { list: Q.cornerList(db, s.id), report: Q.cornerReport(db, s, c, nameOf) },
    debrief: debriefer?.get(s.id)?.content ?? null,
    radio: stmt(db, 'SELECT at, question, answer, detail, source FROM engineer_log WHERE session_id = ? ORDER BY at').all(s.id),
  };
  return { name: `${base}.json`, type: 'application/json', body: JSON.stringify(body, null, 1) };
}

// Telemetria di un giro, punto per punto
export function exportTrace(archive, lapId) {
  archive.flush();
  const l = stmt(archive.db, 'SELECT l.*, t.data FROM laps l JOIN traces t ON t.lap_id = l.id WHERE l.id = ?').get(lapId);
  if (!l) return null;
  const { cols } = decodeTrace(l.data);
  const keys = Object.keys(cols).filter((k) => cols[k].some((v) => v != null));
  const n = cols.d?.length ?? 0;
  const rows = [keys];
  for (let i = 0; i < n; i++) rows.push(keys.map((k) => cols[k][i]));
  return { name: `giro-${l.lap}-auto-${l.car}.csv`, type: 'text/csv; charset=utf-8', body: csv(rows) };
}

// ---------------------------------------------------------------- importazione (processo separato)
const jobs = new Map();

export function startImport({ root, recordingsDir, dataDir, name, force = false }) {
  if (!/^[\w.\-]+\.f1rec$/.test(name || '')) throw Object.assign(new Error('Nome di registrazione non valido'), { code: 400 });
  const file = path.join(recordingsDir, name);
  if (!fs.existsSync(file)) throw Object.assign(new Error('Registrazione non trovata'), { code: 404 });
  const running = jobs.get(name);
  if (running?.status === 'running') return running;
  const job = { name, status: 'running', startedAt: Date.now(), result: null, error: null };
  jobs.set(name, job);
  const args = [path.join(root, 'tools/import-recording.js'), file, '--data', dataDir];
  if (force) args.push('--force');
  const child = spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { err += d; });
  child.on('close', (code) => {
    job.endedAt = Date.now();
    try { job.result = JSON.parse(out.trim().split('\n').at(-1)); } catch { /* niente */ }
    job.status = code === 0 ? 'done' : 'error';
    if (code !== 0) job.error = job.result?.error || err.trim().split('\n').at(-1) || `uscita ${code}`;
  });
  return job;
}

export const importJobs = () => [...jobs.values()];

// ---------------------------------------------------------------- affidabilità dell'ingegnere
// Previsioni giuste per tipo (misurate nel gioco) e numeri verificati nelle analisi del giro
export function reliability(db) {
  const types = stmt(db, `SELECT type, COUNT(*) AS n, SUM(ok) AS ok, AVG(ABS(error)) AS mae
    FROM decisions WHERE ok IS NOT NULL GROUP BY type`).all()
    .map((r) => ({ type: r.type, n: r.n, okPct: r.n ? Math.round((r.ok / r.n) * 100) : null, meanAbsError: r.mae == null ? null : Math.round(r.mae * 1000) / 1000 }));
  const a = stmt(db, 'SELECT COUNT(*) AS n, AVG(ms) AS ms FROM lap_analyses').get();
  const decisions = stmt(db, `SELECT COUNT(*) AS n, SUM(CASE WHEN predicted LIKE '%"status":"arbitrata"%' THEN 1 ELSE 0 END) AS arb,
    SUM(CASE WHEN predicted LIKE '%"status":"confermata"%' THEN 1 ELSE 0 END) AS conf FROM decisions WHERE type = 'strategia'`).get();
  return {
    predictions: types,
    analyses: { n: a.n, avgSeconds: a.ms == null ? null : Math.round(a.ms / 100) / 10 },
    strategy: { n: decisions.n, confirmed: decisions.conf ?? 0, arbitrated: decisions.arb ?? 0 },
  };
}

// Analisi del giro di una sessione (per lo Storico)
export function sessionAnalyses(archive, id) {
  archive.flush();
  const parse = (x) => { try { return JSON.parse(x); } catch { return null; } };
  const rows = stmt(archive.db, 'SELECT * FROM lap_analyses WHERE session_id = ? ORDER BY lap').all(id);
  const outcomes = stmt(archive.db, 'SELECT * FROM decisions WHERE session_id = ? ORDER BY lap, at').all(id);
  return {
    analyses: rows.map((r) => ({ lap: r.lap, kind: r.kind, at: r.at, by: r.model, ms: r.ms, verified: !!r.verified, repaired: !!r.repaired, ...parse(r.analysis), dossier: parse(r.dossier) })),
    outcomes: outcomes.map((o) => ({ lap: o.lap, type: o.type, source: o.source, predicted: parse(o.predicted), outcome: parse(o.outcome), ok: o.ok == null ? null : !!o.ok, error: o.error })),
  };
}

// Esportazione delle analisi: una riga JSONL per giro (dati → analisi del modello) con gli esiti misurati
export function dataset(archive) {
  archive.flush();
  const rows = stmt(archive.db, `SELECT a.*, s.kind AS skind, s.track_id FROM lap_analyses a JOIN sessions s ON s.id = a.session_id
    ORDER BY a.session_id, a.lap`).all();
  const outs = stmt(archive.db, 'SELECT session_id, lap, type, ok, error FROM decisions WHERE ok IS NOT NULL').all();
  const key = (s, l) => `${s}:${l}`;
  const byLap = new Map();
  for (const o of outs) (byLap.get(key(o.session_id, o.lap)) ?? byLap.set(key(o.session_id, o.lap), []).get(key(o.session_id, o.lap))).push({ type: o.type, ok: !!o.ok, error: o.error });
  const lines = rows.map((r) => JSON.stringify({
    session: r.session_id, lap: r.lap, kind: r.skind, track: r.track_id, model: r.model,
    input: JSON.parse(r.dossier), output: JSON.parse(r.analysis), outcomes: byLap.get(key(r.session_id, r.lap)) || [],
  }));
  return { name: `pitwall-analisi-${new Date().toISOString().slice(0, 10)}.jsonl`, type: 'application/x-ndjson', body: lines.join('\n') + (lines.length ? '\n' : '') };
}
