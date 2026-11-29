// Calcoli derivati dalla telemetria, condivisi tra browser e server.
// Tutte le funzioni lavorano su un oggetto dati `d = { p, histories, header, traces? }`:
// - p: ultimo pacchetto per id (0 motion, 1 session, 2 lap data, 4 participants, ...)
// - histories: Session History per vettura
// - header: ultimo header ricevuto
// - traces (solo browser): tracce dei giri, usate come ripiego per il miglior giro

import { DRIVERS, team, isRaceSession } from './constants.js';

export const sessionOf = (d) => d.p[1];
export const lapOf = (d, i) => d.p[2]?.lapData?.[i];
export const telOf = (d, i) => d.p[6]?.carTelemetryData?.[i];
export const tel2Of = (d, i) => d.p[16]?.carTelemetry2Data?.[i];
export const statusOf = (d, i) => d.p[7]?.carStatusData?.[i];
export const damageOf = (d, i) => d.p[10]?.carDamageData?.[i];
export const motionOf = (d, i) => d.p[0]?.carMotionData?.[i];
export const participantOf = (d, i) => d.p[4]?.participants?.[i];
export const setupOf = (d, i) => d.p[5]?.carSetups?.[i];

export function playerIdx(d) {
  const s = sessionOf(d);
  if (s?.isSpectating && s.spectatorCarIndex !== 255) return s.spectatorCarIndex;
  const p = d.header?.playerCarIndex;
  return p == null || p === 255 ? 0 : p;
}

export function driverName(d, i) {
  const p = participantOf(d, i);
  if (p?.name) return p.name;
  if (p && DRIVERS[p.driverId]) return DRIVERS[p.driverId];
  return `Vettura ${i + 1}`;
}

export function teamOf(d, i) {
  const p = participantOf(d, i);
  const t = team(p?.teamId);
  // My Team e squadre non in tabella: colore principale della livrea inviato dal gioco
  const lc = p?.liveryColours?.[0];
  if (lc && (p.myTeam || t.name.startsWith('Team ') || p.teamId === 104)) {
    return { ...t, color: `rgb(${lc.red}, ${lc.green}, ${lc.blue})` };
  }
  return t;
}

// Vetture con dati validi, ordinate per posizione
export function activeCars(d) {
  const laps = d.p[2]?.lapData;
  if (!laps) return [];
  const nActive = d.p[4]?.numActiveCars;
  const out = [];
  laps.forEach((l, i) => {
    if (l.resultStatus >= 2 && l.carPosition > 0) out.push(i);
    else if (l.resultStatus === 0 && nActive && i < nActive && l.carPosition > 0) out.push(i);
  });
  return out.sort((a, b) => laps[a].carPosition - laps[b].carPosition);
}

export function bestLap(d, i) {
  const h = d.histories?.[i];
  const fromHist = h && h.bestLapTimeLapNum > 0 ? h.lapHistoryData[h.bestLapTimeLapNum - 1]?.lapTimeInMS : 0;
  return fromHist || d.traces?.[i]?.best?.time || 0;
}

export function bestSectors(d, i) {
  const h = d.histories?.[i];
  if (!h) return [0, 0, 0];
  const get = (lapNum, k) => (lapNum > 0 ? h.lapHistoryData[lapNum - 1]?.[`sector${k}TimeInMS`] || 0 : 0);
  return [get(h.bestSector1LapNum, 1), get(h.bestSector2LapNum, 2), get(h.bestSector3LapNum, 3)];
}

export function sessionBests(d) {
  let lap = 0, lapCar = -1;
  const sec = [0, 0, 0];
  for (const i of activeCars(d)) {
    const b = bestLap(d, i);
    if (b && (!lap || b < lap)) { lap = b; lapCar = i; }
    bestSectors(d, i).forEach((v, k) => { if (v && (!sec[k] || v < sec[k])) sec[k] = v; });
  }
  return { lap, lapCar, sec };
}

export const isRace = (d) => isRaceSession(sessionOf(d)?.sessionType);

// Distanza in giri tra due vetture (per mostrare "+1 giro")
export function lapsBehind(d, leaderIdx, i) {
  const a = lapOf(d, leaderIdx), b = lapOf(d, i);
  const len = sessionOf(d)?.trackLength;
  if (!a || !b || !len) return 0;
  return Math.floor((a.totalDistance - b.totalDistance) / len);
}
