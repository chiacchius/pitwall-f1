// Riassunto compatto della situazione di gara da passare al modello a ogni domanda.
// Tenuto corto (~1-1,5k token): il piano gratuito Groq limita i token al minuto.

import * as D from '../public/js/shared/derive.js';
import { computeAlerts } from '../public/js/shared/engineer-rules.js';
import {
  TRACKS, SESSION_TYPES, WEATHER, SAFETY_CAR, compound, ACTUAL_COMPOUNDS, ERS_MODES, FUEL_MIX, RESULT_STATUS,
  PENALTY_TYPES, INFRINGEMENTS, RETIREMENT_REASONS,
} from '../public/js/shared/constants.js';
import { lapTime, surname } from '../public/js/format.js';

const s1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : 'n.d.');
const s0 = (v) => (Number.isFinite(v) ? v.toFixed(0) : 'n.d.');
const sec = (ms) => (ms > 0 ? (ms / 1000).toFixed(3) : 'n.d.');
const gapSec = (ms) => (ms >= 0 ? (ms / 1000).toFixed(3) : 'n.d.');
const wheels = (arr, fmt = s0) => `ant.sx ${fmt(arr[2])} ant.dx ${fmt(arr[3])} post.sx ${fmt(arr[0])} post.dx ${fmt(arr[1])}`;
const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

export function buildBriefing(d, carIdx = D.playerIdx(d)) {
  const sess = D.sessionOf(d);
  const me = D.lapOf(d, carIdx);
  if (!sess || !me) return 'Nessun dato di telemetria disponibile: il gioco non sta inviando dati.';
  const race = D.isRace(d);
  const cars = D.activeCars(d);
  const name = (i) => surname(D.driverName(d, i));
  const out = [];

  // ---- sessione
  const leader = cars.length ? D.lapOf(d, cars[0]) : null;
  const progress = race && sess.totalLaps
    ? `giro ${Math.min(leader?.currentLapNum ?? 0, sess.totalLaps)} di ${sess.totalLaps} (del leader)`
    : `${clock(sess.sessionTimeLeft)} rimasti`;
  const sc = SAFETY_CAR[sess.safetyCarStatus];
  out.push(`SESSIONE: ${SESSION_TYPES[sess.sessionType] ?? 'Sessione'} a ${TRACKS[sess.trackId] ?? 'pista sconosciuta'} (${sess.trackLength} m), ${progress}. ${sc ? `${sc} IN CORSO. ` : ''}Meteo: ${WEATHER[sess.weather] ?? 'n.d.'}, aria ${sess.airTemperature}°C, pista ${sess.trackTemperature}°C.`);
  if (sess.weekendStructure?.length) out.push(`Programma del weekend: ${sess.weekendStructure.map((t) => SESSION_TYPES[t] ?? t).join(', ')}.`);
  const fc = sess.weatherForecastSamples.filter((f) => f.sessionType === sess.sessionType && f.timeOffset > 0).slice(0, 5);
  if (fc.length) out.push(`Previsione: ${fc.map((f) => `+${f.timeOffset}' ${WEATHER[f.weather] ?? ''} pioggia ${f.rainPercentage}%`).join('; ')}.`);

  // ---- la mia vettura
  const st = D.statusOf(d, carIdx), t = D.telOf(d, carIdx), dmg = D.damageOf(d, carIdx), t2 = D.tel2Of(d, carIdx), setup = D.setupOf(d, carIdx);
  const pos = cars.indexOf(carIdx);
  const ahead = cars[pos - 1], behind = cars[pos + 1];
  const behindLap = behind != null ? D.lapOf(d, behind) : null;
  const myBest = D.bestLap(d, carIdx);
  const lines = [`IO: P${me.carPosition} ${D.driverName(d, carIdx)} (${D.teamOf(d, carIdx).name}), giro ${me.currentLapNum}, settore ${Math.min(3, me.sector + 1)}, tempo sul giro ${sec(me.currentLapTimeInMS)} s${me.currentLapInvalid ? ' (giro invalidato)' : ''}.`];
  lines.push(`Ultimo giro ${lapTime(me.lastLapTimeInMS)}, mio migliore ${lapTime(myBest)}. Partito P${me.gridPosition || 'n.d.'}.${me.speedTrapFastestSpeed > 0 ? ` Mia speed trap ${me.speedTrapFastestSpeed.toFixed(1)} km/h${me.speedTrapFastestLap > 0 && me.speedTrapFastestLap !== 255 ? ` (giro ${me.speedTrapFastestLap})` : ''}.` : ''}${me.pitStopShouldServePen ? ' Alla prossima sosta va scontata una penalità.' : ''}`);
  if (race) {
    const parts = [];
    if (ahead != null) parts.push(`davanti ${name(ahead)} a ${sec(me.deltaToCarInFrontInMS)} s`);
    if (behindLap) parts.push(`dietro ${name(behind)} a ${sec(behindLap.deltaToCarInFrontInMS)} s`);
    if (pos > 0) parts.push(`dal leader ${sec(me.deltaToRaceLeaderInMS)} s`);
    if (parts.length) lines.push(`Distacchi: ${parts.join(', ')}.`);
  }
  if (st && t) {
    const c = compound(st.visualTyreCompound);
    lines.push(`Gomme: ${c.name} (${ACTUAL_COMPOUNDS[st.actualTyreCompound] ?? ''}) da ${st.tyresAgeLaps} giri.${dmg ? ` Usura % ${wheels(dmg.tyresWear)}.` : ''} Temp. superficie °C ${wheels(t.tyresSurfaceTemperature)}; interna ${wheels(t.tyresInnerTemperature)}. Pressioni psi ${wheels(t.tyresPressure, s1)}.${dmg && Math.max(...dmg.tyreBlisters) > 0 ? ` Blistering % ${wheels(dmg.tyreBlisters)}.` : ''}`);
    lines.push(`Freni °C ${wheels(t.brakesTemperature)}. Motore ${t.engineTemperature}°C.`);
    const restricted = st.fuelCapacity === 0 && st.ersStoreEnergy === 0;
    if (restricted) lines.push('Carburante ed energia: non disponibili (telemetria riservata).');
    else {
      lines.push(`Carburante ${s1(st.fuelInTank)} kg, margine ${st.fuelRemainingLaps >= 0 ? '+' : ''}${st.fuelRemainingLaps.toFixed(2)} giri a fine gara (dato del volante), miscela ${FUEL_MIX[st.fuelMix] ?? st.fuelMix}.`);
      const limit = st.ersHarvestedLimitPerLap > 0 ? ` (limite recupero ${(st.ersHarvestedLimitPerLap / 1e6).toFixed(1)} MJ)` : '';
      lines.push(`ERS: batteria ${s0((st.ersStoreEnergy / 4e6) * 100)}% (${(st.ersStoreEnergy / 1e6).toFixed(2)} MJ), usata nel giro ${(st.ersDeployedThisLap / 1e6).toFixed(2)} MJ, recuperata ${((st.ersHarvestedThisLapMGUK + st.ersHarvestedThisLapMGUH) / 1e6).toFixed(2)} MJ${limit}, modalità ${ERS_MODES[st.ersDeployMode] ?? st.ersDeployMode}. Ripartizione freni ${st.frontBrakeBias}%.`);
    }
  }
  if (t2?.regulations2026) {
    lines.push(`Aerodinamica attiva: ${t2.activeAeroMode ? 'modalità rettilineo' : 'modalità curva'}${t2.activeAeroAvailable ? ', disponibile' : ''}. Overtake mode: ${t2.overtakeActive ? 'attivo' : t2.overtakeAvailable ? 'disponibile' : 'non disponibile'}.`);
  } else if (st) {
    lines.push(`DRS: ${t?.drs ? 'aperto' : st.drsAllowed ? 'disponibile' : 'non disponibile'}.`);
  }
  if (dmg) {
    lines.push(`Danni %: ala ant. sx ${dmg.frontLeftWingDamage}, ala ant. dx ${dmg.frontRightWingDamage}, ala post. ${dmg.rearWingDamage}, fondo ${dmg.floorDamage}, diffusore ${dmg.diffuserDamage}, pance ${dmg.sidepodDamage}, cambio ${dmg.gearBoxDamage}, motore ${dmg.engineDamage}. Usura power unit %: ICE ${dmg.engineICEWear}, MGU-K ${dmg.engineMGUKWear}, batteria ${dmg.engineESWear}, centralina ${dmg.engineCEWear}, turbo ${dmg.engineTCWear}.${dmg.drsFault ? ' GUASTO DRS.' : ''}${dmg.ersFault ? ' GUASTO ERS.' : ''}`);
  }
  if (setup && (setup.frontWing || setup.rearWing)) {
    lines.push(`Assetto: ali ${setup.frontWing}/${setup.rearWing}, differenziale ${setup.onThrottle}/${setup.offThrottle}%, freno motore ${setup.engineBraking}%.`);
  }
  lines.push(`Penalità ${me.penalties} s, avvertimenti ${me.totalWarnings} (limiti pista ${me.cornerCuttingWarnings})${me.numUnservedDriveThroughPens ? `, DRIVE THROUGH da scontare ${me.numUnservedDriveThroughPens}` : ''}${me.numUnservedStopGoPens ? `, STOP&GO da scontare ${me.numUnservedStopGoPens}` : ''}. Soste ${me.numPitStops}${me.pitStatus ? ` (ora ${me.pitStatus === 2 ? 'ferma ai box' : 'in pit lane'})` : ''}.`);
  if (race && sess.pitStopWindowIdealLap) lines.push(`Finestra pit consigliata: giro ${sess.pitStopWindowIdealLap}-${sess.pitStopWindowLatestLap}, rientro previsto P${sess.pitStopRejoinPosition}.`);

  // ultimi giri e stint
  const h = d.histories?.[carIdx];
  if (h?.lapHistoryData?.length) {
    const done = h.lapHistoryData.map((l, k) => ({ ...l, n: k + 1 })).filter((l) => l.lapTimeInMS > 0).slice(-4).reverse();
    if (done.length) lines.push(`Ultimi giri: ${done.map((l) => `G${l.n} ${lapTime(l.lapTimeInMS)} (${sec(l.sector1TimeInMS)}/${sec(l.sector2TimeInMS)}/${sec(l.sector3TimeInMS)})${l.lapValidBitFlags & 1 ? '' : ' non valido'}`).join('; ')}.`);
    if (h.tyreStintsHistoryData?.length) {
      let start = 1;
      lines.push(`Stint: ${h.tyreStintsHistoryData.map((s) => { const txt = s.endLap === 255 ? `${compound(s.tyreVisualCompound).name} dal giro ${start} (in uso)` : `${compound(s.tyreVisualCompound).name} giri ${start}-${s.endLap}`; start = s.endLap + 1; return txt; }).join(', ')}.`);
    }
  }
  out.push(lines.join('\n'));

  // ---- classifica
  const bests = D.sessionBests(d);
  const rows = cars.map((i, k) => {
    const l = D.lapOf(d, i), s = D.statusOf(d, i);
    const c = s ? `${compound(s.visualTyreCompound).short}${s.tyresAgeLaps}` : '?';
    let gap = '';
    if (race) {
      const lapped = k ? D.lapsBehind(d, cars[0], i) : 0;
      gap = k === 0 ? 'leader' : lapped >= 1 ? `+${lapped} giri` : `+${gapSec(l.deltaToRaceLeaderInMS)} int +${gapSec(l.deltaToCarInFrontInMS)}`;
    } else {
      const b = D.bestLap(d, i);
      gap = b && bests.lap ? (b === bests.lap ? 'miglior tempo' : `+${sec(b - bests.lap)}`) : 'nessun tempo';
    }
    const flags = [];
    if (l.pitStatus) flags.push(l.pitStatus === 2 ? 'BOX' : 'PIT');
    if (l.penalties) flags.push(`pen +${l.penalties}s`);
    if (l.resultStatus >= 3) flags.push(RESULT_STATUS[l.resultStatus]);
    if (i === carIdx) flags.push('IO');
    return `${l.carPosition} ${name(i)} ${D.teamOf(d, i).name.replace(/ '\d\d$/, '')} | ${gap} | ult ${lapTime(l.lastLapTimeInMS)} | best ${lapTime(D.bestLap(d, i))} | ${c} | soste ${l.numPitStops}${flags.length ? ` | ${flags.join(' ')}` : ''}`;
  });
  out.push(`CLASSIFICA (pos pilota squadra | distacco | ultimo | migliore | gomma+età | soste):\n${rows.join('\n')}`);
  if (bests.lap) out.push(`Giro più veloce della sessione: ${name(bests.lapCar)} ${lapTime(bests.lap)}.`);
  const trap = cars.map((i) => [i, D.lapOf(d, i).speedTrapFastestSpeed]).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1])[0];
  if (trap) out.push(`Speed trap più alta della sessione: ${name(trap[0])} ${trap[1].toFixed(1)} km/h.`);

  // ---- eventi recenti
  const evs = (d.events || []).filter((e) => !['BUTN', 'STLG', 'FLBK', 'SPTP'].includes(e.code)).slice(-8);
  if (evs.length) out.push(`EVENTI RECENTI:\n${evs.map((e) => `${clock(e.t)} ${eventLine(d, e)}`).join('\n')}`);

  // ---- avvisi
  const alerts = computeAlerts(d, carIdx);
  out.push(`AVVISI ATTIVI: ${alerts.length ? alerts.map((a) => `${a.title}${a.detail ? ` (${a.detail})` : ''}`).join('; ') : 'nessuno'}.`);
  return out.join('\n\n');
}

function eventLine(d, e) {
  const n = (i) => (i == null || i === 255 ? '?' : surname(D.driverName(d, i)));
  switch (e.code) {
    case 'SSTA': return 'sessione iniziata';
    case 'SEND': return 'sessione terminata';
    case 'FTLP': return `giro più veloce ${n(e.vehicleIdx)} ${lapTime(e.lapTime * 1000)}`;
    case 'RTMT': return `ritiro ${n(e.vehicleIdx)} (${RETIREMENT_REASONS[e.reason] ?? ''})`;
    case 'DRSE': return 'DRS abilitato';
    case 'DRSD': return 'DRS disabilitato';
    case 'TMPT': return `compagno ai box ${n(e.vehicleIdx)}`;
    case 'CHQF': return 'bandiera a scacchi';
    case 'RCWN': return `vince ${n(e.vehicleIdx)}`;
    case 'PENA': return `${n(e.vehicleIdx)}: ${PENALTY_TYPES[e.penaltyType] ?? 'penalità'}${e.time && e.time !== 255 ? ` ${e.time}s` : ''} per ${INFRINGEMENTS[e.infringementType] ?? '?'}`;
    case 'LGOT': return 'partenza';
    case 'DTSV': return `${n(e.vehicleIdx)} ha scontato il drive through`;
    case 'SGSV': return `${n(e.vehicleIdx)} ha scontato lo stop&go`;
    case 'RDFL': return 'bandiera rossa';
    case 'OVTK': return `${n(e.overtakingVehicleIdx)} supera ${n(e.beingOvertakenVehicleIdx)}`;
    case 'SCAR': return `${['', 'safety car', 'virtual safety car', 'safety car formazione'][e.safetyCarType] || 'safety car'} ${['in pista', 'rientra', 'rientrata', 'ripresa gara'][e.eventType] ?? ''}`;
    case 'COLL': return `contatto ${n(e.vehicle1Idx)}-${n(e.vehicle2Idx)}`;
    case 'PMEN': return 'modalità aero parziale attivata';
    case 'PMDI': return 'modalità aero parziale disattivata';
    case 'OVEN': return 'overtake mode abilitato';
    case 'OVDI': return 'overtake mode disabilitato';
    default: return e.code;
  }
}
