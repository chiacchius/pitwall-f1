// API dell'archivio (sola lettura, JSON): weekend, sessioni, curve, tracce dei giri, libreria circuiti.
//
//   GET /api/archive/weekends
//   GET /api/archive/weekends/:key
//   GET /api/archive/sessions/:id            ?car=N (default: il giocatore)  ?all=1 giri di tutte le vetture
//   GET /api/archive/sessions/:id/corner/:n  ?car=N
//   GET /api/archive/laps/:id/trace
//   GET /api/archive/tracks
//   GET /api/archive/sessions/:id/debrief         debrief di fine sessione (null se non c'è)
//   POST /api/archive/sessions/:id/debrief        genera di nuovo il debrief (in background)
//   GET /api/archive/notes?track=N                note sul pilota (per pista + stile)
//   DELETE /api/archive/notes/:id                 dimentica una nota
//   GET /api/archive/sessions/:id/export?format=csv|json&car=N   giri della sessione da scaricare
//   GET /api/archive/laps/:id/export                             telemetria di un giro (CSV)
//   GET /api/archive/admin                                       dimensioni, conteggi, registrazioni, importazioni, affidabilità
//   GET /api/archive/sessions/:id/analyses                       analisi dell'ingegnere giro per giro ed esiti
//   GET /api/archive/admin/dataset                               analisi verificate con gli esiti (JSONL, per il tuning)
//   DELETE /api/archive/sessions/:id · DELETE /api/archive/weekends/:key · DELETE /api/archive/laps/:id
//   DELETE /api/archive/sessions/:id/debrief · DELETE /api/archive/all?conferma=ELIMINA (tutto lo storico)
//   POST /api/archive/admin/vacuum · POST /api/archive/admin/backup
//   POST /api/archive/admin/import { name, force }               importa una registrazione di recordings/

import { stmt } from './db.js';
import { decodeTrace } from './codec.js';
import * as Q from './queries.js';
import * as A from './admin.js';

function send(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

function download(res, { name, type, body }) {
  res.writeHead(200, { 'content-type': type, 'content-disposition': `attachment; filename="${name}"`, 'cache-control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (d) => { raw += d; if (raw.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

const notFound = (res, what) => send(res, 404, { error: `${what} non trovato` });
const intParam = (v) => (v != null && /^\d+$/.test(v) ? Number(v) : null);

// ---------------------------------------------------------------- weekend
function weekends(db) {
  const rows = stmt(db, 'SELECT * FROM weekends ORDER BY started_at DESC').all();
  return {
    weekends: rows.map((w) => ({
      ...Q.weekendInfo(w),
      sessions: Q.weekendSessions(db, w.key).map((s) => Q.sessionSummary(db, s)),
    })),
  };
}

function weekend(db, key) {
  const w = Q.weekendRow(db, key);
  if (!w) return null;
  const rows = Q.weekendSessions(db, key);
  const sessions = rows.map((s) => Q.sessionSummary(db, s));

  // curve: quelle della sessione più recente che le ha, abbinate alle altre per posizione dell'apice
  const withCorners = rows.map((s) => {
    const car = Q.carFor(s);
    const report = new Map(Q.cornerReport(db, s, car).map((r) => [r.n, r]));
    return { s, list: Q.cornerList(db, s.id), report };
  }).filter((x) => x.list.length);
  const ref = withCorners.at(-1);
  const corners = !ref ? [] : ref.list.map((c) => ({
    n: c.n, label: c.label, name: c.name,
    perSession: withCorners.map(({ s, list, report }) => {
      const m = s === ref.s ? c : Q.matchCorner(list, c.apex);
      const r = m ? report.get(m.n) : null;
      return {
        sessionId: s.id, kind: s.kind, myBestMs: r?.myBestMs ?? null, myAvgMs: r?.myAvgMs ?? null,
        sessionBestMs: r?.sessionBestMs ?? null, sessionBestName: r?.sessionBestName ?? null, deltaS: r?.bestDeltaS ?? null,
      };
    }),
  }));

  const energy = rows.map((s) => ({ sessionId: s.id, kind: s.kind, ...Q.energyStats(db, s.id, Q.carFor(s)) }));
  const laps = rows.map((s) => {
    const st = Q.lapStats(db, s.id, Q.carFor(s));
    return { sessionId: s.id, kind: s.kind, bestLapMs: st.bestLapMs, avgLapMs: st.avgLapMs, validLaps: st.validLaps };
  });
  return { weekend: Q.weekendInfo(w), sessions, progression: { corners, energy, laps } };
}

// ---------------------------------------------------------------- sessione
function session(db, id, params) {
  const s = Q.sessionRow(db, id);
  if (!s) return null;
  const car = Q.carFor(s, params.get('car'));
  const all = params.get('all') === '1';
  const nameOf = Q.nameMap(db, s);
  const lapRows = all
    ? stmt(db, `SELECT l.*, t.lap_id IS NOT NULL AS has_trace FROM laps l LEFT JOIN traces t ON t.lap_id = l.id
        WHERE l.session_id = ? ORDER BY l.car, l.lap`).all(s.id)
    : stmt(db, `SELECT l.*, t.lap_id IS NOT NULL AS has_trace FROM laps l LEFT JOIN traces t ON t.lap_id = l.id
        WHERE l.session_id = ? AND l.car = ? ORDER BY l.lap`).all(s.id, car);
  return {
    session: {
      id: s.id, weekendKey: s.weekend_key, sessionUID: s.uid, kind: s.kind, sessionType: s.session_type,
      sessionName: Q.sessionName(s.session_type), trackId: s.track_id, trackName: Q.trackName(s.track_id),
      trackLength: s.track_length, totalLaps: s.total_laps, startedAt: s.started_at, endedAt: s.ended_at,
      playerCar: s.player_car, weather: s.weather,
    },
    drivers: Q.drivers(db, s),
    standings: Q.standings(db, s),
    laps: lapRows.map(Q.lapJSON),
    corners: { list: Q.cornerList(db, s.id), report: Q.cornerReport(db, s, car, nameOf) },
    events: Q.sessionEvents(db, s.id),
  };
}

function corner(db, id, n, params) {
  const s = Q.sessionRow(db, id);
  if (!s) return null;
  const c = Q.cornerList(db, s.id).find((x) => x.n === n);
  if (!c) return null;
  const car = intParam(params.get('car'));
  const nameOf = Q.nameMap(db, s);
  const sql = `SELECT r.*, l.id AS lap_id FROM corner_runs r
    LEFT JOIN laps l ON l.session_id = r.session_id AND l.car = r.car AND l.lap = r.lap
    WHERE r.session_id = ? AND r.n = ?${car != null ? ' AND r.car = ?' : ''} ORDER BY r.time_ms`;
  const rows = car != null ? stmt(db, sql).all(s.id, n, car) : stmt(db, sql).all(s.id, n);
  return {
    corner: c,
    runs: rows.map((r) => ({
      lapId: r.lap_id ?? null, car: r.car, name: nameOf(r.car), lap: r.lap, timeMs: r.time_ms,
      valid: !!r.valid, pit: !!r.pit, metrics: JSON.parse(r.metrics),
    })),
  };
}

function trace(db, lapId) {
  const l = stmt(db, `SELECT l.*, t.data, t.codec FROM laps l JOIN traces t ON t.lap_id = l.id WHERE l.id = ?`).get(lapId);
  if (!l) return null;
  const s = Q.sessionRow(db, l.session_id);
  const { cols } = decodeTrace(l.data);
  return {
    lap: {
      id: l.id, sessionId: l.session_id, car: l.car, name: Q.nameMap(db, s)(l.car), lap: l.lap, timeMs: l.time_ms,
      valid: l.valid == null ? null : !!l.valid, pit: !!l.pit,
    },
    pts: cols,
  };
}

function tracks(db) {
  const rows = stmt(db, `SELECT t.*, (SELECT COUNT(*) FROM sessions s WHERE s.track_id = t.track_id AND s.track_length = t.track_length) AS sessions
    FROM tracks t ORDER BY t.track_id, t.track_length`).all();
  const parse = (s) => { try { return s ? JSON.parse(s) : []; } catch { return []; } };
  return {
    tracks: rows.map((t) => ({
      trackId: t.track_id, trackName: Q.trackName(t.track_id), trackLength: t.track_length,
      corners: parse(t.corners).map((c) => ({ ...c, label: c.label ?? String(c.n), name: c.name ?? null })),
      outline: parse(t.outline), sessions: t.sessions, bestLapMs: t.best_lap_ms,
    })),
  };
}

// ---------------------------------------------------------------- instradamento
export function handleArchive(req, res, url, archive, { debriefer = null, root = null, dataDir = null, recordingsDir = null } = {}) {
  if (!archive || archive.closed) return send(res, 503, { error: 'Archivio non disponibile' });
  const parts = url.pathname.replace(/^\/api\/archive\/?/, '').split('/').filter(Boolean).map(decodeURIComponent);
  const db = archive.db;
  try {
    archive.flush(); // i dati più recenti sono ancora in coda: li scrivo prima di leggere
    const [a, b, c, d] = parts;
    // ---- debrief e note (anche in scrittura)
    if (a === 'sessions' && c === 'debrief' && parts.length === 3) {
      const id = intParam(b);
      if (id == null || !Q.sessionRow(db, id)) return notFound(res, 'Sessione');
      if (req.method === 'DELETE') return A.deleteDebrief(archive, id) ? send(res, 200, { ok: true }) : notFound(res, 'Debrief');
      if (!debriefer) return send(res, 503, { error: 'Debrief non disponibile' });
      if (req.method === 'POST') {
        debriefer.run(id).catch(() => { /* esito via evento */ });
        return send(res, 202, { sessionId: id, running: true });
      }
      return send(res, 200, { debrief: debriefer.get(id), running: debriefer.running.has(id) });
    }
    if (a === 'notes' && parts.length === 1 && req.method === 'GET') {
      const t = intParam(url.searchParams.get('track'));
      return send(res, 200, { notes: debriefer ? debriefer.notes(t) : [] });
    }
    if (a === 'notes' && parts.length === 2 && req.method === 'DELETE') {
      return debriefer?.deleteNote(intParam(b)) ? send(res, 200, { ok: true }) : notFound(res, 'Nota');
    }
    // ---- gestione dell'archivio
    if (a === 'admin' && parts.length === 1 && req.method === 'GET') {
      return send(res, 200, { ...A.stats(archive, { recordingsDir }), imports: A.importJobs() });
    }
    if (a === 'admin' && req.method === 'POST' && b === 'vacuum') return send(res, 200, A.vacuum(archive));
    if (a === 'admin' && req.method === 'POST' && b === 'backup') {
      if (!dataDir) return send(res, 503, { error: 'Cartella dati non configurata' });
      return send(res, 200, A.backup(archive, `${dataDir}/backups`));
    }
    if (a === 'admin' && req.method === 'POST' && b === 'import') {
      return readBody(req).then((body) => {
        try {
          return send(res, 202, A.startImport({ root, recordingsDir, dataDir, name: body.name, force: !!body.force }));
        } catch (err) {
          return send(res, err.code || 500, { error: err.message });
        }
      });
    }
    if (req.method === 'DELETE' && a === 'sessions' && parts.length === 2) {
      return A.deleteSession(archive, intParam(b)) ? send(res, 200, { ok: true }) : notFound(res, 'Sessione');
    }
    if (req.method === 'DELETE' && a === 'laps' && parts.length === 2) {
      const r = intParam(b) != null ? A.deleteLap(archive, intParam(b)) : null;
      return r ? send(res, 200, { ok: true, ...r }) : notFound(res, 'Giro');
    }
    if (req.method === 'DELETE' && a === 'all' && parts.length === 1) {
      // conferma esplicita: un DELETE sbagliato non deve poter svuotare l'archivio
      if (url.searchParams.get('conferma') !== 'ELIMINA') return send(res, 400, { error: 'Serve la conferma (?conferma=ELIMINA)' });
      return send(res, 200, { ok: true, ...A.deleteAll(archive) });
    }
    if (req.method === 'DELETE' && a === 'weekends' && parts.length === 2) {
      return A.deleteWeekend(archive, b) ? send(res, 200, { ok: true }) : notFound(res, 'Weekend');
    }
    if (req.method === 'GET' && a === 'sessions' && c === 'analyses' && parts.length === 3) {
      return intParam(b) != null && Q.sessionRow(db, intParam(b)) ? send(res, 200, A.sessionAnalyses(archive, intParam(b))) : notFound(res, 'Sessione');
    }
    if (req.method === 'GET' && a === 'admin' && b === 'dataset' && parts.length === 2) return download(res, A.dataset(archive));
    if (req.method === 'GET' && a === 'sessions' && c === 'export' && parts.length === 3) {
      const r = intParam(b) != null ? A.exportSession(archive, intParam(b), { car: url.searchParams.get('car'), format: url.searchParams.get('format') === 'csv' ? 'csv' : 'json', debriefer }) : null;
      return r ? download(res, r) : notFound(res, 'Sessione');
    }
    if (req.method === 'GET' && a === 'laps' && c === 'export' && parts.length === 3) {
      const r = intParam(b) != null ? A.exportTrace(archive, intParam(b)) : null;
      return r ? download(res, r) : notFound(res, 'Giro');
    }
    if (req.method !== 'GET') return send(res, 405, { error: 'Metodo non consentito' });
    if (a === 'weekends' && parts.length === 1) return send(res, 200, weekends(db));
    if (a === 'weekends' && parts.length === 2) {
      const r = weekend(db, b);
      return r ? send(res, 200, r) : notFound(res, 'Weekend');
    }
    if (a === 'sessions' && parts.length === 2) {
      const r = intParam(b) != null ? session(db, intParam(b), url.searchParams) : null;
      return r ? send(res, 200, r) : notFound(res, 'Sessione');
    }
    if (a === 'sessions' && c === 'corner' && parts.length === 4) {
      const r = intParam(b) != null && intParam(d) != null ? corner(db, intParam(b), intParam(d), url.searchParams) : null;
      return r ? send(res, 200, r) : notFound(res, 'Curva');
    }
    if (a === 'laps' && c === 'trace' && parts.length === 3) {
      const r = intParam(b) != null ? trace(db, intParam(b)) : null;
      return r ? send(res, 200, r) : notFound(res, 'Giro');
    }
    if (a === 'tracks' && parts.length === 1) return send(res, 200, tracks(db));
    return send(res, 404, { error: 'Percorso non trovato' });
  } catch (err) {
    return send(res, 500, { error: err.message });
  }
}
