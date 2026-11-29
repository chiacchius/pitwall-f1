// Registra il giro di ogni vettura come traccia (distanza, tempo, velocità, pedali, marcia)
// alla frequenza piena del gioco e segnala i giri completati.

import { EventEmitter } from 'node:events';

const KERB = new Set([1, 11]); // cordolo, superficie rigata
const OFF = new Set([3, 4, 5, 6, 7, 8]); // roccia, ghiaia, fango, sabbia, erba, acqua

export function surfaceCode(types) {
  if (!types) return null;
  let kerb = 0, off = 0;
  for (const s of types) { if (KERB.has(s)) kerb++; else if (OFF.has(s)) off++; }
  return off >= 2 ? 2 : kerb >= 1 ? 1 : 0;
}

export class LapTracer extends EventEmitter {
  constructor(state) {
    super();
    this.state = state;
    this.reset(null);
  }

  reset(sessionUID) {
    this.sessionUID = sessionUID;
    this.cars = {};
    this.lapFrame = -1;
    this.telFrame = -1;
    this.doneFrame = -1;
  }

  // Da chiamare per ogni pacchetto, dopo state.ingest
  onPacket(pkt) {
    if (pkt.id !== 2 && pkt.id !== 6) return;
    if (pkt.header.sessionUID !== this.sessionUID) this.reset(pkt.header.sessionUID);
    const frame = pkt.header.overallFrameIdentifier;
    if (pkt.id === 2) this.lapFrame = frame; else this.telFrame = frame;
    // lap data e telemetria dello stesso frame: campione completo
    if (this.lapFrame === this.telFrame && frame !== this.doneFrame) {
      this.doneFrame = frame;
      this.#sample();
    } else if (pkt.id === 2 && this.lapFrame - this.telFrame > 2 && frame !== this.doneFrame) {
      this.doneFrame = frame; // telemetria persa: uso l'ultima disponibile
      this.#sample();
    }
  }

  #sample() {
    const laps = this.state.latest[2]?.lapData;
    const tel = this.state.latest[6]?.carTelemetryData;
    const motion = this.state.latest[0]?.carMotionData;
    const status = this.state.latest[7]?.carStatusData;
    const tel2 = this.state.latest[16]?.carTelemetry2Data;
    const me = this.state.header?.playerCarIndex;
    const mex = this.state.latest[13]; // Motion Ex: solo la vettura del giocatore
    const trackLen = this.state.latest[1]?.trackLength || 0;
    if (!laps) return;
    laps.forEach((l, i) => {
      if (l.resultStatus < 2) return;
      let c = this.cars[i];
      if (c && !c.done && l.resultStatus >= 3 && l.lastLapTimeInMS > 0 && l.lastLapTimeInMS !== c.prevLast) {
        // traguardo finale: il gioco non passa al giro successivo, ma aggiorna il tempo dell'ultimo giro
        this.#finish(i, c, l, trackLen);
        // il giro di rientro va in una traccia nuova: quella appena consegnata non deve più cambiare
        c = this.cars[i] = { lap: l.currentLapNum, pts: [], invalid: false, pit: false, prevLast: l.lastLapTimeInMS, done: true, start: null };
      }
      if (!c || l.currentLapNum !== c.lap) {
        if (c && !c.done && l.currentLapNum === c.lap + 1) this.#finish(i, c, l, trackLen);
        const st0 = status?.[i];
        c = this.cars[i] = {
          lap: l.currentLapNum, pts: [], invalid: false, pit: false, prevLast: l.lastLapTimeInMS,
          done: !!c?.done, // dopo il traguardo finale i giri di rientro non si registrano
          // dati di inizio giro (gomme, carburante, energia)
          start: st0 ? { compound: st0.visualTyreCompound, actual: st0.actualTyreCompound, tyreAge: st0.tyresAgeLaps, fuel: st0.fuelInTank, ers: st0.ersStoreEnergy } : null,
        };
      }
      const t = tel?.[i];
      if (!t || l.lapDistance < 0) return;
      const pts = c.pts;
      const last = pts[pts.length - 1];
      if (last && l.lapDistance < last.d - 30) {
        while (pts.length && pts[pts.length - 1].d >= l.lapDistance) pts.pop(); // flashback
      }
      if (!last || l.lapDistance > last.d + 0.3) {
        const mo = motion?.[i];
        const hasPos = mo && (mo.worldPositionX !== 0 || mo.worldPositionZ !== 0);
        const es = status?.[i], t2 = tel2?.[i];
        pts.push({
          d: l.lapDistance, t: l.currentLapTimeInMS, v: t.speed, th: t.throttle, br: t.brake, g: t.gear, st: t.steer,
          x: hasPos ? mo.worldPositionX : null, z: hasPos ? mo.worldPositionZ : null,
          // energia (J) e modalità: e = batteria, ed = usata nel giro, eh = recuperata nel giro (MGU-K + MGU-H)
          e: es ? es.ersStoreEnergy : null, ed: es ? es.ersDeployedThisLap : null,
          eh: es ? es.ersHarvestedThisLapMGUK + es.ersHarvestedThisLapMGUH : null, em: es ? es.ersDeployMode : null,
          ot: t2 ? t2.overtakeActive : null, aa: t2 ? t2.activeAeroMode : null, drs: t.drs,
          // superficie: 0 asfalto, 1 almeno una ruota su cordolo, 2 almeno due ruote fuori (erba, ghiaia, sabbia…)
          sf: surfaceCode(t.surfaceType),
          // slittamento di ogni ruota (RL, RR, FL, FR): <0 bloccaggio, >0 pattinamento
          sr: i === me && mex ? mex.wheelSlipRatio.map((x) => Math.round(x * 1000) / 1000) : undefined,
          // direzione della vettura (vettori normalizzati in avanti e a destra)
          fx: mo ? mo.worldForwardDirX : null, fy: mo ? mo.worldForwardDirY : null, fz: mo ? mo.worldForwardDirZ : null,
          rx: mo ? mo.worldRightDirX : null, ry: mo ? mo.worldRightDirY : null, rz: mo ? mo.worldRightDirZ : null,
        });
      }
      if (l.currentLapInvalid) c.invalid = true;
      if (l.pitStatus !== 0) c.pit = true;
      if (l.driverStatus === 1) c.flying = true; // giro lanciato (qualifica/prove)
    });
  }

  #finish(car, c, l, trackLen) {
    const pts = c.pts;
    if (pts.length < 50 || pts[0].d > 80 || (trackLen && pts[pts.length - 1].d < trackLen - 80)) return;
    const st = this.state.latest[7]?.carStatusData?.[car];
    this.emit('lap', {
      car, lap: c.lap, time: l.lastLapTimeInMS, valid: !c.invalid, pit: c.pit, flying: !!c.flying, pts, trackLen,
      sessionUID: this.sessionUID,
      start: c.start,
      end: st ? { compound: st.visualTyreCompound, tyreAge: st.tyresAgeLaps, fuel: st.fuelInTank, ers: st.ersStoreEnergy, harvestLimit: st.ersHarvestedLimitPerLap ?? null } : null,
      // energia del giro appena chiuso: ultimo campione prima del traguardo (i contatori ripartono da zero al nuovo giro)
      energy: pts.length ? { deployed: pts[pts.length - 1].ed, harvested: pts[pts.length - 1].eh } : null,
    });
  }

  // Traccia del giro in corso (per l'analisi "live")
  current(car) {
    return this.cars[car] || null;
  }
}
