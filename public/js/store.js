// Stato client: ultimi pacchetti, tracce dei giri, mappa del tracciato, migliori tempi.

import * as D from './shared/derive.js';
import { t } from './shared/i18n.js';

const MAP_BIN = 4; // metri per campione della mappa

export const S = {
  connected: false,
  stats: null,
  info: null,
  header: null,
  sessionUID: null,
  p: {}, // pacchetti più recenti, per id
  histories: {},
  tyreSets: {},
  events: [],
  focus: null, // indice vettura scelta a mano (null = il mio pilota)
  reference: 'own', // riferimento per il delta: own | session | last
  traces: {},
  map: null,
  version: 0, // incrementato a ogni aggiornamento
  lapChanges: [], // [{car, lap}] giri completati nell'ultimo aggiornamento
  coach: null, // analisi curva per curva dal server
};

// ---------------------------------------------------------------- accesso comodo
// Le funzioni vere sono in shared/derive.js (usate anche dal server); qui sono legate allo stato S.
export const session = () => D.sessionOf(S);
export const lapOf = (i) => D.lapOf(S, i);
export const telOf = (i) => D.telOf(S, i);
export const tel2Of = (i) => D.tel2Of(S, i);
export const statusOf = (i) => D.statusOf(S, i);
export const damageOf = (i) => D.damageOf(S, i);
export const motionOf = (i) => D.motionOf(S, i);
export const participantOf = (i) => D.participantOf(S, i);
export const setupOf = (i) => D.setupOf(S, i);
export const playerIdx = () => D.playerIdx(S);
export const focusIdx = () => (S.focus ?? playerIdx());
export const driverName = (i) => D.driverName(S, i);
export const teamOf = (i) => D.teamOf(S, i);
export const numCars = () => S.p[2]?.lapData?.length ?? 0;
export const activeCars = () => D.activeCars(S);
export const bestLap = (i) => D.bestLap(S, i);
export const bestSectors = (i) => D.bestSectors(S, i);
export const sessionBests = () => D.sessionBests(S);
export const isRace = () => D.isRace(S);
export const lapsBehind = (leaderIdx, i) => D.lapsBehind(S, leaderIdx, i);

// ---------------------------------------------------------------- applicazione dati
function resetSessionData() {
  S.p = {};
  S.histories = {};
  S.tyreSets = {};
  S.events = [];
  S.traces = {};
  // la mappa resta valida se la nuova sessione è sullo stesso circuito (vedi ingestDerived)
}

export function applySnapshot(snap) {
  resetSessionData();
  S.sessionUID = snap.sessionUID;
  S.header = snap.header;
  Object.assign(S.p, snap.packets);
  Object.assign(S.histories, snap.histories);
  Object.assign(S.tyreSets, snap.tyreSets);
  S.events = snap.events || [];
  S.stats = snap.stats;
  ingestDerived();
  S.version++;
}

export function applyUpdate(upd) {
  if (upd.reset !== undefined && upd.reset !== S.sessionUID) {
    resetSessionData();
    S.sessionUID = upd.reset;
  }
  if (upd.header) S.header = upd.header;
  Object.assign(S.p, upd.packets);
  Object.assign(S.histories, upd.histories);
  Object.assign(S.tyreSets, upd.tyreSets);
  if (upd.events?.length) {
    S.events.push(...upd.events);
    if (S.events.length > 400) S.events.splice(0, S.events.length - 400);
  }
  if (upd.packets[2] || upd.packets[0]) ingestDerived();
  S.version++;
  return upd;
}

// ---------------------------------------------------------------- tracce e mappa
function ingestDerived() {
  const laps = S.p[2]?.lapData;
  const tel = S.p[6]?.carTelemetryData;
  const sess = session();
  S.lapChanges = [];
  if (!laps) return;
  const trackLen = sess?.trackLength || 0;

  laps.forEach((l, i) => {
    if (l.resultStatus < 2) return;
    let tr = S.traces[i];
    if (!tr) tr = S.traces[i] = { cur: newTrace(l.currentLapNum), last: null, best: null };
    if (l.currentLapNum !== tr.cur.lap) {
      if (l.currentLapNum === tr.cur.lap + 1) finishTrace(tr, l, trackLen);
      S.lapChanges.push({ car: i, lap: tr.cur.lap });
      tr.cur = newTrace(l.currentLapNum);
    }
    const t = tel?.[i];
    if (!t || l.lapDistance < 0) return;
    const pts = tr.cur.pts;
    const last = pts[pts.length - 1];
    if (last && l.lapDistance < last.d - 30) {
      // flashback o reset: elimina i punti "nel futuro"
      while (pts.length && pts[pts.length - 1].d >= l.lapDistance) pts.pop();
    }
    if (!last || l.lapDistance > last.d + 0.5) {
      pts.push({ d: l.lapDistance, t: l.currentLapTimeInMS, v: t.speed, th: t.throttle, br: t.brake, g: t.gear, st: t.steer, rpm: t.engineRPM });
    }
    if (l.currentLapInvalid) tr.cur.invalid = true;
  });

  // mappa: campioni di posizione indicizzati per distanza sul giro
  const motion = S.p[0]?.carMotionData;
  if (!motion || !trackLen) return;
  if (!S.map || S.map.trackLen !== trackLen || S.map.trackId !== sess.trackId) {
    const n = Math.ceil(trackLen / MAP_BIN);
    S.map = { trackLen, trackId: sess.trackId, n, x: new Float32Array(n), z: new Float32Array(n), has: new Uint8Array(n), filled: 0, bounds: null };
  }
  const m = S.map;
  laps.forEach((l, i) => {
    if (l.resultStatus < 2 || l.pitStatus !== 0 || l.lapDistance < 0 || l.lapDistance >= trackLen) return;
    const mo = motion[i];
    if (!mo || (mo.worldPositionX === 0 && mo.worldPositionZ === 0)) return;
    const b = Math.floor(l.lapDistance / MAP_BIN);
    if (!m.has[b]) {
      m.has[b] = 1; m.x[b] = mo.worldPositionX; m.z[b] = mo.worldPositionZ; m.filled++; m.bounds = null;
    }
  });
}

function newTrace(lap) {
  return { lap, pts: [], invalid: false };
}

function finishTrace(tr, l, trackLen) {
  const pts = tr.cur.pts;
  const complete = pts.length > 20 && pts[0].d < 150 && (!trackLen || pts[pts.length - 1].d > trackLen - 150);
  if (!complete) return;
  const done = { lap: tr.cur.lap, pts, time: l.lastLapTimeInMS, invalid: tr.cur.invalid };
  tr.last = done;
  if (!done.invalid && done.time > 0 && (!tr.best || done.time < tr.best.time)) tr.best = done;
}

// Tempo sul giro (ms) alla distanza d, interpolato su una traccia
export function timeAtDistance(trace, d) {
  const pts = trace?.pts;
  if (!pts || pts.length < 2 || d < pts[0].d || d > pts[pts.length - 1].d) return null;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].d <= d) lo = mid; else hi = mid;
  }
  const a = pts[lo], b = pts[hi];
  const f = (d - a.d) / (b.d - a.d || 1);
  return a.t + (b.t - a.t) * f;
}

// Traccia di riferimento per il confronto, secondo la scelta dell'utente
export function referenceTrace(i) {
  const tr = S.traces[i];
  if (S.reference === 'last') return { trace: tr?.last, label: t('Ultimo giro') };
  if (S.reference === 'session') {
    let best = null, car = -1;
    for (const [k, t] of Object.entries(S.traces)) {
      if (t.best && (!best || t.best.time < best.time)) { best = t.best; car = Number(k); }
    }
    return { trace: best, label: car >= 0 ? t('Best sessione ({name})', { name: driverName(car) }) : t('Best sessione') };
  }
  return { trace: tr?.best, label: t('Mio best') };
}

export function liveDelta(i) {
  const l = lapOf(i);
  const ref = referenceTrace(i).trace;
  if (!l || !ref || l.lapDistance <= 0) return null;
  const refT = timeAtDistance(ref, l.lapDistance);
  return refT == null ? null : (l.currentLapTimeInMS - refT) / 1000;
}

export function mapBounds() {
  const m = S.map;
  if (!m || m.filled < 10) return null;
  if (m.bounds) return m.bounds;
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < m.n; i++) {
    if (!m.has[i]) continue;
    minX = Math.min(minX, m.x[i]); maxX = Math.max(maxX, m.x[i]);
    minZ = Math.min(minZ, m.z[i]); maxZ = Math.max(maxZ, m.z[i]);
  }
  m.bounds = { minX, maxX, minZ, maxZ };
  return m.bounds;
}
