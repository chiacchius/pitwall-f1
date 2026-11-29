// Letture dall'archivio condivise tra API e contesto per l'ingegnere.
// Tempi in ms, energia in J, distanze in m.

import { stmt } from './db.js';
import { TRACKS, SESSION_TYPES, DRIVERS, RESULT_STATUS, team } from '../../public/js/shared/constants.js';

export const trackName = (id) => TRACKS[id] ?? (id == null ? null : `Circuito ${id}`);
export const sessionName = (t) => SESSION_TYPES[t] ?? 'Sessione';

const json = (s, def = null) => { if (s == null) return def; try { return JSON.parse(s); } catch { return def; } };
const num = (v) => (v == null ? null : Number(v));

// ---------------------------------------------------------------- sessioni e weekend
export function sessionRow(db, id) {
  return stmt(db, 'SELECT * FROM sessions WHERE id = ?').get(id) ?? null;
}

export function weekendRow(db, key) {
  return stmt(db, 'SELECT * FROM weekends WHERE key = ?').get(key) ?? null;
}

export function weekendSessions(db, key) {
  return stmt(db, 'SELECT * FROM sessions WHERE weekend_key = ? ORDER BY started_at, id').all(key);
}

export function weekendInfo(w) {
  return { key: w.key, trackId: w.track_id, trackName: trackName(w.track_id), startedAt: w.started_at, endedAt: w.ended_at };
}

// Vettura di riferimento per una sessione: quella richiesta o quella del giocatore
export function carFor(s, car) {
  if (car != null && Number.isInteger(Number(car)) && Number(car) >= 0) return Number(car);
  return s.player_car ?? 0;
}

// Riepilogo dei giri di una vettura: migliore, media dei giri validi senza soste, numero
export function lapStats(db, sessionId, car) {
  const r = stmt(db, `SELECT
      MIN(CASE WHEN valid = 1 THEN time_ms END) AS best,
      AVG(CASE WHEN valid = 1 AND NOT pit THEN time_ms END) AS avg,
      SUM(CASE WHEN valid = 1 THEN 1 ELSE 0 END) AS valid,
      COUNT(time_ms) AS laps
    FROM laps WHERE session_id = ? AND car = ? AND time_ms > 0`).get(sessionId, car);
  return { bestLapMs: num(r.best), avgLapMs: r.avg == null ? null : Math.round(r.avg), validLaps: r.valid ?? 0, laps: r.laps ?? 0 };
}

export function energyStats(db, sessionId, car) {
  const r = stmt(db, `SELECT COUNT(*) AS laps, AVG(deployed_j) AS dep, AVG(harvested_j) AS harv, AVG(harvest_limit_j) AS lim,
      AVG(ers_start) AS es, AVG(ers_end) AS ee
    FROM laps WHERE session_id = ? AND car = ? AND deployed_j IS NOT NULL AND NOT COALESCE(pit, 0)`).get(sessionId, car);
  const r0 = (v) => (v == null ? null : Math.round(v));
  return { laps: r.laps, avgDeployedJ: r0(r.dep), avgHarvestedJ: r0(r.harv), avgHarvestLimitJ: r0(r.lim), avgErsStartJ: r0(r.es), avgErsEndJ: r0(r.ee) };
}

export function playerPosition(db, s) {
  if (s.player_car == null) return null;
  return stmt(db, 'SELECT position FROM final_classification WHERE session_id = ? AND car = ?').get(s.id, s.player_car)?.position ?? null;
}

export function sessionSummary(db, s) {
  const me = carFor(s);
  const st = lapStats(db, s.id, me);
  return {
    id: s.id, sessionUID: s.uid, kind: s.kind, sessionType: s.session_type, sessionName: sessionName(s.session_type),
    startedAt: s.started_at, endedAt: s.ended_at,
    playerLaps: st.laps, bestLapMs: st.bestLapMs, position: playerPosition(db, s), weather: s.weather,
  };
}

// ---------------------------------------------------------------- piloti
export function drivers(db, s) {
  const rows = stmt(db, 'SELECT * FROM drivers WHERE session_id = ? ORDER BY car').all(s.id);
  return rows.map((d) => {
    const t = team(d.team_id);
    return {
      car: d.car, name: d.name || DRIVERS[d.driver_id] || `Vettura ${d.car + 1}`,
      team: t.name, teamColor: t.color, raceNumber: d.race_number, isPlayer: d.car === s.player_car,
    };
  });
}

export function nameMap(db, s) {
  const m = new Map();
  for (const d of drivers(db, s)) m.set(d.car, d.name);
  return (car) => m.get(car) ?? `Vettura ${car + 1}`;
}

// ---------------------------------------------------------------- classifica
export function standings(db, s) {
  const fc = stmt(db, 'SELECT * FROM final_classification WHERE session_id = ? AND position > 0 ORDER BY position').all(s.id);
  if (fc.length) {
    return fc.map((r) => ({
      car: r.car, position: r.position, bestLapMs: r.best_lap_ms || null, laps: r.num_laps, pitStops: r.num_pit_stops,
      status: RESULT_STATUS[r.result_status] ?? null, totalTimeS: r.total_race_time || null,
    }));
  }
  // nessuna classifica dal gioco: la ricostruisco dai giri registrati
  const rows = stmt(db, `SELECT car, COUNT(time_ms) AS laps, MIN(CASE WHEN valid = 1 THEN time_ms END) AS best,
      SUM(time_ms) AS total, SUM(CASE WHEN pit THEN 1 ELSE 0 END) AS pits
    FROM laps WHERE session_id = ? AND time_ms > 0 GROUP BY car`).all(s.id);
  const race = s.kind === 'gara';
  rows.sort((a, b) => (race ? b.laps - a.laps || a.total - b.total : (a.best ?? Infinity) - (b.best ?? Infinity)));
  return rows.map((r, i) => ({
    car: r.car, position: i + 1, bestLapMs: num(r.best), laps: r.laps, pitStops: null, status: null,
    totalTimeS: race ? r.total / 1000 : null,
  }));
}

// ---------------------------------------------------------------- curve
// Elenco curve della sessione con numerazione e nome (se noti)
export function cornerList(db, sessionId) {
  const list = json(stmt(db, 'SELECT list FROM corners WHERE session_id = ?').get(sessionId)?.list, []);
  return list.map((c) => ({ ...c, label: c.label ?? String(c.n), name: c.name ?? null }));
}

// Per ogni curva e vettura: miglior passaggio, media e numero (solo giri validi senza soste)
export function cornerStats(db, sessionId) {
  return stmt(db, `SELECT n, car, MIN(time_ms) AS best, AVG(time_ms) AS avg, COUNT(*) AS cnt
    FROM corner_runs WHERE session_id = ? AND valid = 1 AND NOT pit AND time_ms IS NOT NULL GROUP BY n, car`).all(sessionId);
}

// Report per curva di una vettura contro il migliore della sessione
export function cornerReport(db, s, car, nameOf = nameMap(db, s)) {
  const stats = cornerStats(db, s.id);
  const byN = new Map();
  for (const r of stats) {
    const e = byN.get(r.n) ?? { best: null, mine: null };
    if (!e.best || r.best < e.best.best) e.best = r;
    if (r.car === car) e.mine = r;
    byN.set(r.n, e);
  }
  return cornerList(db, s.id).map((c) => {
    const e = byN.get(c.n) ?? {};
    const myBest = e.mine ? Math.round(e.mine.best) : null;
    const sb = e.best ? Math.round(e.best.best) : null;
    return {
      n: c.n, label: c.label, myBestMs: myBest, myAvgMs: e.mine ? Math.round(e.mine.avg) : null, myLaps: e.mine?.cnt ?? 0,
      sessionBestMs: sb, sessionBestCar: e.best?.car ?? null, sessionBestName: e.best ? nameOf(e.best.car) : null,
      bestDeltaS: myBest != null && sb != null ? (myBest - sb) / 1000 : null,
    };
  });
}

// Curve "di riferimento" del weekend: le curve di una sessione si abbinano alle altre per posizione dell'apice
// (la numerazione può cambiare se il riconoscimento è stato rifatto dopo un riavvio del server)
export function matchCorner(list, apex, tol = 60) {
  let best = null;
  for (const c of list) {
    const d = Math.abs(c.apex - apex);
    if (d <= tol && (!best || d < best.d)) best = { c, d };
  }
  return best?.c ?? null;
}

// ---------------------------------------------------------------- giri
export function lapJSON(r) {
  const out = {
    id: r.id, car: r.car, lap: r.lap, timeMs: r.time_ms, valid: r.valid == null ? null : !!r.valid, pit: !!r.pit,
    s1Ms: r.s1_ms, s2Ms: r.s2_ms, s3Ms: r.s3_ms, compound: r.compound, tyreAge: r.tyre_age,
    fuelStart: r.fuel_start, fuelEnd: r.fuel_end, ersStart: r.ers_start, ersEnd: r.ers_end,
    deployedJ: r.deployed_j, harvestedJ: r.harvested_j, harvestLimitJ: r.harvest_limit_j,
    hasTrace: !!r.has_trace,
  };
  if (r.extras) out.extras = json(r.extras, {});
  return out;
}

export function sessionEvents(db, sessionId) {
  return stmt(db, 'SELECT t, code, details FROM events WHERE session_id = ? ORDER BY t, id').all(sessionId)
    .map((e) => ({ t: e.t, code: e.code, ...json(e.details, {}) }));
}
