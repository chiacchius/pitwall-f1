// Archivio dei weekend: salva in SQLite prove, qualifica e gara (raggruppate per weekendKey)
// con tutti i giri di tutte le vetture, le tracce complete compresse, le curve, gli eventi,
// le domande all'ingegnere e la classifica finale.
//
// Le scritture finiscono in una coda svuotata ogni ~500 ms in un'unica transazione,
// così la ricezione UDP non aspetta mai il disco.

import { openDatabase, stmt } from './db.js';
import { encodeTrace, CODEC_VERSION } from './codec.js';
import * as Q from './queries.js';

const FLUSH_MS = 500;
const OUTLINE_STEP = 10; // metri tra i punti del contorno del circuito
const WORST_MIN_DELTA = 0.03; // sotto i 3 centesimi la differenza in curva è rumore

const r1 = (v) => (v == null || !Number.isFinite(v) ? null : Math.round(v * 10) / 10);
const orNull = (v) => (v == null || Number.isNaN(v) ? null : v);

// Campi delle curve da conservare (il resto del riconoscimento non serve all'archivio)
function cornerRecord(c, names) {
  return {
    n: c.n, entry: c.entry, apex: c.apex, exit: c.exit, dir: c.dir ?? null, sector: c.sector ?? null,
    refMinSpeed: c.refMinSpeed ?? null, steerSign: c.steerSign ?? null,
    label: names?.label ?? null, name: names?.name ?? null,
  };
}

// Contorno del circuito da un giro pulito: un punto ogni OUTLINE_STEP metri, arrotondato al decimetro
function outlineOf(pts) {
  const out = [];
  let next = 0;
  for (const p of pts) {
    if (p.x == null || p.z == null || p.d < next) continue;
    out.push([r1(p.x), r1(p.z)]);
    next = p.d + OUTLINE_STEP;
  }
  return out;
}

export class Archive {
  // cornerNames(trackId, trackLength, corners) → [{ label, name }] allineato alle curve, oppure null
  // keepOthers: false = a fine sessione restano solo i dati del mio pilota (degli altri solo classifica e migliori passaggi in curva)
  constructor({ file, state, sessionCtx, tracer, coach, cornerNames = null, flushMs = FLUSH_MS, log = console, keepOthers = false }) {
    this.keepOthers = keepOthers;
    this.db = openDatabase(file);
    this.file = file;
    this.state = state;
    this.sessionCtx = sessionCtx;
    this.cornerNames = cornerNames;
    this.flushMs = flushMs;
    this.log = log;
    this.queue = [];
    this.timer = null;
    this.closed = false;
    this.stats = { flushes: 0, ops: 0, lastFlushMs: 0, maxFlushMs: 0, errors: 0, lastError: null, laps: 0, traceBytes: 0 };
    this.sessions = new Map(); // sessionUID → { id, weekendKey, trackId, trackLength, playerCar }
    this.seen = new Map(); // firme dei dati già scritti, per non riscrivere pacchetti identici
    this.trackBest = new Map(); // `${trackId}:${len}` → miglior giro noto della libreria circuiti
    this.ctxCache = new Map(); // contesto weekend delle sessioni concluse (non cambia più)

    sessionCtx?.on('start', (m) => this.#onStart(m));
    sessionCtx?.on('end', (m) => this.#onEnd(m));
    tracer?.on('lap', (lap) => this.#onLap(lap));
    coach?.on('lapAnalysed', (a) => this.#onAnalysed(a));
  }

  setCornerNamer(fn) {
    this.cornerNames = fn;
  }

  // ---------------------------------------------------------------- coda di scrittura
  #enqueue(op) {
    if (this.closed) return;
    this.queue.push(op);
    if (!this.timer) {
      this.timer = setTimeout(() => this.flush(), this.flushMs);
      this.timer.unref?.();
    }
  }

  // Scrive tutto quello che è in coda in un'unica transazione
  flush() {
    if (this.timer) { clearTimeout(this.timer); this.timer = null; }
    if (this.closed || !this.queue.length) return;
    const ops = this.queue;
    this.queue = [];
    const t0 = performance.now();
    this.db.exec('BEGIN');
    for (const op of ops) {
      try { op(); } catch (err) { this.#error(err); }
    }
    this.db.exec('COMMIT');
    const ms = performance.now() - t0;
    const s = this.stats;
    s.flushes++; s.ops += ops.length; s.lastFlushMs = ms; s.maxFlushMs = Math.max(s.maxFlushMs, ms);
  }

  #error(err) {
    this.stats.errors++;
    if (this.stats.lastError !== err.message) this.log?.warn?.(`[archivio] ${err.message}`);
    this.stats.lastError = err.message;
  }

  // ---------------------------------------------------------------- sessioni
  // Riga della sessione (creata subito, non in coda: serve l'id per tutto il resto)
  #ensureSession(m) {
    const now = m.startedAt ?? Date.now();
    stmt(this.db, `INSERT INTO weekends (key, track_id, track_length, link_id, started_at, ended_at) VALUES (?, ?, ?, ?, ?, NULL)
      ON CONFLICT(key) DO UPDATE SET started_at = MIN(started_at, excluded.started_at), ended_at = NULL`)
      .run(m.weekendKey, m.trackId ?? null, m.trackLength ?? null, m.weekendLinkIdentifier ?? null, now);
    const player = m.playerCarIndex == null || m.playerCarIndex === 255 ? null : m.playerCarIndex;
    const row = stmt(this.db, `INSERT INTO sessions (uid, weekend_key, session_type, kind, track_id, track_length, total_laps, weather,
        formula, game_mode, network_game, packet_format, player_car, session_link, season_link, started_at, ended_at, meta)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?)
      ON CONFLICT(uid) DO UPDATE SET ended_at = NULL, end_reason = NULL, player_car = excluded.player_car
      RETURNING id`).get(
      m.sessionUID, m.weekendKey, m.sessionType ?? null, m.kind ?? null, m.trackId ?? null, m.trackLength ?? null,
      m.totalLaps ?? null, m.weather ?? null, m.formula ?? null, m.gameMode ?? null, m.networkGame ?? null,
      m.packetFormat ?? null, player, m.sessionLinkIdentifier ?? null, m.seasonLinkIdentifier ?? null, now, JSON.stringify(m),
    );
    const info = { id: row.id, weekendKey: m.weekendKey, trackId: m.trackId, trackLength: m.trackLength, playerCar: player, cornerSig: null };
    this.sessions.set(m.sessionUID, info);
    return info;
  }

  // Sessione già nota (in memoria, quella in corso o una salvata prima di un riavvio)
  #session(uid) {
    if (!uid || uid === '0') return null;
    const known = this.sessions.get(uid);
    if (known) return known;
    if (this.sessionCtx?.current?.sessionUID === uid) return this.#ensureSession(this.sessionCtx.current);
    const r = stmt(this.db, 'SELECT * FROM sessions WHERE uid = ?').get(uid);
    if (!r) return null;
    const info = { id: r.id, weekendKey: r.weekend_key, trackId: r.track_id, trackLength: r.track_length, playerCar: r.player_car, cornerSig: null };
    this.sessions.set(uid, info);
    return info;
  }

  #onStart(m) {
    if (this.closed) return;
    try {
      this.flush();
      const s = this.#ensureSession(m);
      // partecipanti già ricevuti prima del pacchetto Session
      const p = this.state?.sessionUID === m.sessionUID ? this.state.latest?.[4] : null;
      if (p) this.#participants(s, p);
    } catch (err) { this.#error(err); }
  }

  #onEnd(m) {
    if (this.closed) return;
    const s = this.#session(m.sessionUID);
    if (!s) return;
    const ended = m.endedAt ?? Date.now();
    // ultima situazione in pista come classifica di riserva (quella del gioco, se arriva, la sostituisce)
    const laps = this.state?.sessionUID === m.sessionUID ? this.state.latest?.[2]?.lapData : null;
    const hist = this.state?.histories || {};
    this.#enqueue(() => {
      stmt(this.db, 'UPDATE sessions SET ended_at = ?, end_reason = ?, total_laps = ?, weather = ? WHERE id = ?')
        .run(ended, m.endReason ?? null, m.totalLaps ?? null, m.weather ?? null, s.id);
      stmt(this.db, 'UPDATE weekends SET ended_at = MAX(COALESCE(ended_at, 0), ?) WHERE key = ?').run(ended, s.weekendKey);
      if (!laps) return;
      const ins = stmt(this.db, `INSERT INTO final_classification (session_id, car, source, position, num_laps, num_pit_stops, result_status, best_lap_ms)
        VALUES (?, ?, 'live', ?, ?, ?, ?, ?) ON CONFLICT(session_id, car) DO NOTHING`);
      laps.forEach((l, car) => {
        if (!l || l.carPosition <= 0 || l.resultStatus < 2) return;
        const h = hist[car];
        const best = h && h.bestLapTimeLapNum > 0 ? h.lapHistoryData[h.bestLapTimeLapNum - 1]?.lapTimeInMS || null : null;
        ins.run(s.id, car, l.carPosition, Math.max(0, l.currentLapNum - 1), l.numPitStops ?? null, l.resultStatus, best);
      });
    });
    if (!this.keepOthers && s.playerCar != null) this.#enqueue(() => this.#pruneOthers(s));
    // sessione abbandonata o ripartita senza giri miei: non serve nello storico
    this.#enqueue(() => {
      const mine = stmt(this.db, 'SELECT COUNT(*) AS n FROM laps WHERE session_id = ? AND car = ? AND time_ms > 0').get(s.id, s.playerCar ?? -1);
      if (s.playerCar != null && !mine.n) {
        stmt(this.db, 'DELETE FROM sessions WHERE id = ?').run(s.id);
        stmt(this.db, 'DELETE FROM weekends WHERE key = ? AND NOT EXISTS (SELECT 1 FROM sessions WHERE weekend_key = ?)').run(s.weekendKey, s.weekendKey);
        this.sessions.delete(m.sessionUID);
      }
    });
    this.flush();
    this.flush();
    this.ctxCache.clear();
  }

  // Sessione salvata con lo stesso identificativo di collegamento (per le riprese da un salvataggio dopo un riavvio)
  sessionUidByLink(weekendLink, sessionLink, sessionType) {
    if (this.closed || !weekendLink || !sessionLink) return null;
    const r = stmt(this.db, `SELECT uid FROM sessions WHERE weekend_key = ? AND session_link = ? AND session_type = ?
      ORDER BY started_at DESC LIMIT 1`).get(`w${weekendLink}`, sessionLink, sessionType);
    return r?.uid ?? null;
  }

  // Sessione eliminata dall'archivio: la dimentico (se ricomincia, viene ricreata)
  forget(uid) {
    this.sessions.delete(uid);
    this.ctxCache.clear();
  }

  // Fine sessione: i dati degli altri piloti servivano dal vivo; nel database restano solo i miei.
  // Degli altri tengo il miglior passaggio di ogni curva (riferimento per lo storico) e la classifica.
  pruneOthers(sessionUID) {
    this.flush();
    const s = this.#session(sessionUID);
    if (s && s.playerCar != null) this.#pruneOthers(s);
  }

  #pruneOthers(s) {
    const me = s.playerCar;
    stmt(this.db, `DELETE FROM corner_runs WHERE session_id = ? AND car <> ? AND (n, car, lap) NOT IN (
        SELECT n, car, lap FROM (
          SELECT n, car, lap, ROW_NUMBER() OVER (PARTITION BY n ORDER BY time_ms) AS rn
          FROM corner_runs WHERE session_id = ? AND car <> ? AND valid = 1 AND NOT pit AND time_ms IS NOT NULL)
        WHERE rn = 1)`).run(s.id, me, s.id, me);
    // le tracce si cancellano a cascata con i giri
    const r = stmt(this.db, 'DELETE FROM laps WHERE session_id = ? AND car <> ?').run(s.id, me);
    this.stats.prunedLaps = (this.stats.prunedLaps || 0) + Number(r.changes || 0);
  }

  // ---------------------------------------------------------------- giri e tracce
  #onLap(lap) {
    if (this.closed) return;
    const s = this.#session(lap.sessionUID);
    if (!s) return;
    const st = lap.start || {}, en = lap.end || {}, energy = lap.energy || {};
    const pts = lap.pts;
    const recordedAt = Date.now();
    this.#enqueue(() => {
      const row = stmt(this.db, `INSERT INTO laps (session_id, car, lap, time_ms, trace_valid, pit, compound, actual_compound, tyre_age,
          end_compound, end_tyre_age, fuel_start, fuel_end, ers_start, ers_end, deployed_j, harvested_j, harvest_limit_j, track_len, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, car, lap) DO UPDATE SET
          time_ms = COALESCE(laps.time_ms, excluded.time_ms), trace_valid = excluded.trace_valid, pit = excluded.pit,
          compound = excluded.compound, actual_compound = excluded.actual_compound, tyre_age = excluded.tyre_age,
          end_compound = excluded.end_compound, end_tyre_age = excluded.end_tyre_age,
          fuel_start = excluded.fuel_start, fuel_end = excluded.fuel_end, ers_start = excluded.ers_start, ers_end = excluded.ers_end,
          deployed_j = excluded.deployed_j, harvested_j = excluded.harvested_j, harvest_limit_j = excluded.harvest_limit_j,
          track_len = excluded.track_len, recorded_at = excluded.recorded_at
        RETURNING id`).get(
        s.id, lap.car, lap.lap, lap.time > 0 ? lap.time : null, lap.valid ? 1 : 0, lap.pit ? 1 : 0,
        orNull(st.compound), orNull(st.actual), orNull(st.tyreAge), orNull(en.compound), orNull(en.tyreAge),
        orNull(st.fuel), orNull(en.fuel), orNull(st.ers), orNull(en.ers),
        orNull(energy.deployed), orNull(energy.harvested), orNull(en.harvestLimit), lap.trackLen || null, recordedAt,
      );
      const blob = encodeTrace(pts);
      stmt(this.db, 'INSERT OR REPLACE INTO traces (lap_id, codec, n, data) VALUES (?, ?, ?, ?)').run(row.id, CODEC_VERSION, pts.length, blob);
      this.stats.laps++;
      this.stats.traceBytes += blob.length;
      this.#trackBestLap(s, lap, row.id);
    });
  }

  // Libreria circuiti: il contorno viene dal miglior giro pulito con le posizioni
  #trackBestLap(s, lap, lapId) {
    if (!lap.valid || lap.pit || !(lap.time > 0) || s.trackId == null) return;
    const len = s.trackLength || lap.trackLen;
    const key = `${s.trackId}:${len}`;
    if (!this.trackBest.has(key)) {
      const r = stmt(this.db, 'SELECT best_lap_ms FROM tracks WHERE track_id = ? AND track_length = ?').get(s.trackId, len);
      this.trackBest.set(key, r?.best_lap_ms ?? null);
    }
    const best = this.trackBest.get(key);
    if (best != null && best <= lap.time) return;
    const outline = outlineOf(lap.pts);
    if (outline.length < 20) return;
    this.trackBest.set(key, lap.time);
    stmt(this.db, `INSERT INTO tracks (track_id, track_length, outline, best_lap_ms, best_lap_id, updated_at) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(track_id, track_length) DO UPDATE SET outline = excluded.outline, best_lap_ms = excluded.best_lap_ms,
        best_lap_id = excluded.best_lap_id, updated_at = excluded.updated_at`)
      .run(s.trackId, len, JSON.stringify(outline), lap.time, lapId, Date.now());
  }

  // ---------------------------------------------------------------- curve
  #onAnalysed(a) {
    if (this.closed) return;
    const s = this.#session(a.sessionUID);
    if (!s || !a.corners?.length) return;
    const sig = a.corners.map((c) => `${c.n}@${Math.round(c.apex)}`).join(',');
    if (s.cornerSig !== sig) {
      s.cornerSig = sig;
      let names = null;
      try { names = this.cornerNames?.(s.trackId, s.trackLength, a.corners) ?? null; } catch (err) { this.#error(err); }
      const list = JSON.stringify(a.corners.map((c, k) => cornerRecord(c, names?.[k])));
      this.#enqueue(() => {
        stmt(this.db, 'INSERT INTO corners (session_id, list, updated_at) VALUES (?, ?, ?) ON CONFLICT(session_id) DO UPDATE SET list = excluded.list, updated_at = excluded.updated_at')
          .run(s.id, list, Date.now());
        if (s.trackId == null) return;
        stmt(this.db, `INSERT INTO tracks (track_id, track_length, corners, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(track_id, track_length) DO UPDATE SET corners = excluded.corners, updated_at = excluded.updated_at`)
          .run(s.trackId, s.trackLength, list, Date.now());
      });
    }
    const runs = [];
    a.metrics.forEach((m, k) => { if (m && a.corners[k]) runs.push([a.corners[k].n, m]); });
    if (!runs.length) return;
    this.#enqueue(() => {
      const ins = stmt(this.db, `INSERT OR REPLACE INTO corner_runs (session_id, n, car, lap, time_ms, valid, pit, metrics) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const [n, m] of runs) ins.run(s.id, n, a.car, a.lap, orNull(m.time), a.valid ? 1 : 0, a.pit ? 1 : 0, JSON.stringify(m));
    });
  }

  // ---------------------------------------------------------------- pacchetti
  // Da chiamare per ogni pacchetto, dopo sessionCtx.onPacket e tracer.onPacket
  onPacket(pkt) {
    if (this.closed) return;
    const { id } = pkt;
    if (id !== 3 && id !== 4 && id !== 8 && id !== 11) return;
    if (id === 3 && pkt.data.code === 'BUTN') return;
    try {
      const s = this.#session(pkt.header.sessionUID);
      if (!s) return;
      if (id === 3) this.#event(s, pkt);
      else if (id === 4) this.#participants(s, pkt.data);
      else if (id === 8) this.#classification(s, pkt.data);
      else this.#history(s, pkt.data);
    } catch (err) { this.#error(err); }
  }

  // true se il dato è cambiato dall'ultima scrittura (e ricorda la nuova firma)
  #changed(key, sig) {
    if (this.seen.get(key) === sig) return false;
    this.seen.set(key, sig);
    return true;
  }

  #event(s, pkt) {
    const h = pkt.header;
    const details = JSON.stringify(pkt.data.details ?? {});
    this.#enqueue(() => {
      stmt(this.db, 'INSERT INTO events (session_id, t, frame, code, details) VALUES (?, ?, ?, ?, ?)')
        .run(s.id, h.sessionTime, h.frameIdentifier, pkt.data.code, details);
    });
  }

  #participants(s, data) {
    const n = data.numActiveCars || 0;
    const rows = [];
    data.participants.slice(0, n).forEach((p, car) => {
      const sig = `${p.name}|${p.driverId}|${p.teamId}|${p.raceNumber}|${p.aiControlled}|${p.networkId}`;
      if (this.#changed(`p:${s.id}:${car}`, sig)) rows.push([car, p]);
    });
    if (!rows.length) return;
    this.#enqueue(() => {
      const up = stmt(this.db, `INSERT INTO drivers (session_id, car, name, driver_id, team_id, race_number, nationality, ai, network_id, platform)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, car) DO UPDATE SET name = excluded.name, driver_id = excluded.driver_id, team_id = excluded.team_id,
          race_number = excluded.race_number, nationality = excluded.nationality, ai = excluded.ai,
          network_id = excluded.network_id, platform = excluded.platform`);
      for (const [car, p] of rows) {
        up.run(s.id, car, p.name || null, p.driverId, p.teamId, p.raceNumber, p.nationality, p.aiControlled, p.networkId, p.platform ?? null);
      }
    });
  }

  // Session History: tempi dei settori e validità di ogni giro, stint gomme
  #history(s, h) {
    const car = h.carIdx;
    const laps = [];
    h.lapHistoryData.forEach((l, k) => {
      if (!(l.lapTimeInMS > 0)) return; // giro in corso
      const sig = `${l.lapTimeInMS}|${l.sector1TimeInMS}|${l.sector2TimeInMS}|${l.sector3TimeInMS}|${l.lapValidBitFlags}`;
      if (this.#changed(`h:${s.id}:${car}:${k}`, sig)) laps.push([k + 1, l]);
    });
    const stints = JSON.stringify(h.tyreStintsHistoryData.map((t) => ({ endLap: t.endLap, actual: t.tyreActualCompound, visual: t.tyreVisualCompound })));
    const stintsChanged = this.#changed(`st:${s.id}:${car}`, stints);
    if (!laps.length && !stintsChanged) return;
    this.#enqueue(() => {
      const up = stmt(this.db, `INSERT INTO laps (session_id, car, lap, time_ms, s1_ms, s2_ms, s3_ms, hist_flags) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, car, lap) DO UPDATE SET time_ms = excluded.time_ms, s1_ms = excluded.s1_ms, s2_ms = excluded.s2_ms,
          s3_ms = excluded.s3_ms, hist_flags = excluded.hist_flags`);
      for (const [lap, l] of laps) {
        up.run(s.id, car, lap, l.lapTimeInMS, l.sector1TimeInMS || null, l.sector2TimeInMS || null, l.sector3TimeInMS || null, l.lapValidBitFlags);
      }
      if (stintsChanged) {
        stmt(this.db, 'INSERT INTO drivers (session_id, car, stints) VALUES (?, ?, ?) ON CONFLICT(session_id, car) DO UPDATE SET stints = excluded.stints')
          .run(s.id, car, stints);
      }
    });
  }

  #classification(s, data) {
    const rows = data.classificationData.slice(0, data.numCars).map((r, car) => [car, r]).filter(([, r]) => r.position > 0);
    this.#enqueue(() => {
      const up = stmt(this.db, `INSERT OR REPLACE INTO final_classification (session_id, car, source, position, num_laps, grid_position, points,
          num_pit_stops, result_status, result_reason, best_lap_ms, total_race_time, penalties_time, num_penalties, tyre_stints)
        VALUES (?, ?, 'gioco', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      for (const [car, r] of rows) {
        const stints = Array.from({ length: r.numTyreStints }, (_, i) => ({ actual: r.tyreStintsActual[i], visual: r.tyreStintsVisual[i], endLap: r.tyreStintsEndLaps[i] }));
        up.run(s.id, car, r.position, r.numLaps, r.gridPosition, r.points, r.numPitStops, r.resultStatus, r.resultReason,
          r.bestLapTimeInMS || null, r.totalRaceTime, r.penaltiesTime, r.numPenalties, JSON.stringify(stints));
      }
    });
  }

  // ---------------------------------------------------------------- dati da altri moduli
  // entry = { at, question, answer, detail, category, error, source, timings }
  recordEngineerLog(entry) {
    if (this.closed || !entry) return;
    const cur = this.sessionCtx?.current;
    const s = cur ? this.#session(cur.sessionUID) : null;
    const row = [s?.id ?? null, cur?.weekendKey ?? null, entry.at ?? Date.now(), entry.question ?? null, entry.answer ?? null,
      entry.error ?? null, entry.source ?? null, entry.timings ? JSON.stringify(entry.timings) : null, entry.detail ?? null, entry.category ?? null];
    this.#enqueue(() => {
      stmt(this.db, 'INSERT INTO engineer_log (session_id, weekend_key, at, question, answer, error, source, timings, detail, category) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...row);
    });
  }

  // Analisi dell'ingegnere di un giro (lap-analyst.js), con dossier e memoria
  recordLapAnalysis(sessionUID, report, memory) {
    if (this.closed || !report) return;
    const s = this.#session(sessionUID);
    if (!s) return;
    const dossier = JSON.stringify({ facts: report.facts, questions: report.questions });
    const analysis = JSON.stringify({ sintesi: report.sintesi, analisi: report.analisi, radio: report.radio, strategia: report.strategia });
    const mem = JSON.stringify(memory ?? null);
    this.#enqueue(() => {
      stmt(this.db, `INSERT INTO lap_analyses (session_id, lap, kind, at, model, ms, verified, repaired, dossier, analysis, memory)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id, lap) DO UPDATE SET at = excluded.at, model = excluded.model, ms = excluded.ms, verified = excluded.verified,
          repaired = excluded.repaired, dossier = excluded.dossier, analysis = excluded.analysis, memory = excluded.memory`)
        .run(s.id, report.lap, report.kind ?? null, report.at ?? Date.now(), report.by ?? null, report.ms ?? null,
          report.verified == null ? null : report.verified ? 1 : 0, report.repaired == null ? null : report.repaired ? 1 : 0, dossier, analysis, mem);
    });
  }

  // Decisione o previsione con il suo esito (outcomes.js). Restituisce subito; l'id non serve ai chiamanti.
  recordDecision(sessionUID, d) {
    if (this.closed || !d) return;
    const s = this.#session(sessionUID);
    const row = [s?.id ?? null, d.lap ?? null, d.at ?? Date.now(), d.type ?? null, d.source ?? null,
      JSON.stringify(d.predicted ?? null), d.outcome != null ? JSON.stringify(d.outcome) : null,
      d.ok == null ? null : d.ok ? 1 : 0, Number.isFinite(d.error) ? d.error : null];
    this.#enqueue(() => {
      stmt(this.db, 'INSERT INTO decisions (session_id, lap, at, type, source, predicted, outcome, ok, error) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)').run(...row);
    });
  }

  // Dato aggiuntivo di un giro (es. analisi energia di un altro modulo), salvato in laps.extras[key]
  recordLapExtra(sessionUID, car, lap, key, value) {
    if (this.closed || !/^[A-Za-z0-9_]{1,64}$/.test(String(key))) return false;
    const s = this.#session(sessionUID);
    if (!s) return false;
    const v = JSON.stringify(value ?? null);
    const pathKey = `$.${key}`;
    this.#enqueue(() => {
      stmt(this.db, `INSERT INTO laps (session_id, car, lap, extras) VALUES (?, ?, ?, json_object(?, json(?)))
        ON CONFLICT(session_id, car, lap) DO UPDATE SET extras = json_set(COALESCE(laps.extras, '{}'), ?, json(?))`)
        .run(s.id, car, lap, key, v, pathKey, v);
    });
    return true;
  }

  // ---------------------------------------------------------------- contesto per l'ingegnere
  // Riassunto compatto delle sessioni del weekend per una vettura (di default: il giocatore di ogni sessione)
  weekendContext(weekendKey, car) {
    if (this.closed) return null;
    this.flush();
    const w = Q.weekendRow(this.db, weekendKey);
    if (!w) return null;
    const curPlayer = this.sessionCtx?.current?.playerCarIndex;
    const sessions = Q.weekendSessions(this.db, weekendKey).map((s) => {
      // in sessioni diverse il giocatore può avere un indice diverso: se chiede "me", uso il giocatore di ognuna
      const c = car == null || car === curPlayer ? Q.carFor(s) : car;
      const key = `${s.id}:${c}`;
      if (s.ended_at && this.ctxCache.has(key)) return this.ctxCache.get(key);
      const laps = Q.lapStats(this.db, s.id, c);
      const en = Q.energyStats(this.db, s.id, c);
      const worstCorners = Q.cornerReport(this.db, s, c)
        .filter((r) => r.bestDeltaS != null && r.bestDeltaS >= WORST_MIN_DELTA && r.sessionBestCar !== c)
        .sort((a, b) => b.bestDeltaS - a.bestDeltaS).slice(0, 3)
        .map((r) => ({ n: r.n, label: r.label, deltaS: Math.round(r.bestDeltaS * 1000) / 1000 }));
      const out = {
        sessionId: s.id, sessionUID: s.uid, kind: s.kind, sessionName: Q.sessionName(s.session_type), car: c,
        startedAt: s.started_at, endedAt: s.ended_at,
        bestLapMs: laps.bestLapMs, avgLapMs: laps.avgLapMs, validLaps: laps.validLaps, laps: laps.laps,
        position: c === s.player_car ? Q.playerPosition(this.db, s) : null,
        worstCorners,
        energy: en.laps ? { laps: en.laps, avgDeployedJ: en.avgDeployedJ, avgHarvestedJ: en.avgHarvestedJ, avgHarvestLimitJ: en.avgHarvestLimitJ } : null,
      };
      if (s.ended_at) this.ctxCache.set(key, out);
      return out;
    });
    return { weekendKey, trackId: w.track_id, trackName: Q.trackName(w.track_id), sessions };
  }

  close() {
    if (this.closed) return;
    this.flush();
    this.closed = true;
    try { this.db.exec('PRAGMA optimize'); } catch { /* facoltativo */ }
    this.db.close();
  }
}
