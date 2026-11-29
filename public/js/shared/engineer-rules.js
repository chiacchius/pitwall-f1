// Regole dell'ingegnere di pista: trasformano la telemetria in avvisi e messaggi radio.
// Condivise tra browser (pannello Ingegnere) e server (avvisi letti a voce dal Mac).

import { sessionOf, lapOf, telOf, tel2Of, statusOf, damageOf, activeCars, driverName, isRace } from './derive.js';
import { WHEELS, WHEEL_NAMES, compound } from './constants.js';
import { surname } from '../format.js';
import { t as tr } from './i18n.js';

const WHEEL_IT = { RL: 'posteriore sinistra', RR: 'posteriore destra', FL: 'anteriore sinistra', FR: 'anteriore destra' };
const isWetTyre = (v) => v === 7 || v === 8 || v === 10 || v === 15;

// Ogni avviso: { key, level: 'crit'|'warn'|'info', title, detail, radio? }
export function computeAlerts(d, i) {
  const out = [];
  const l = lapOf(d, i), t = telOf(d, i), st = statusOf(d, i), dmg = damageOf(d, i), t2 = tel2Of(d, i), sess = sessionOf(d);
  if (!l || l.resultStatus < 2) return out;
  const race = isRace(d);
  const add = (key, level, title, detail = '', radio = null) => out.push({ key, level, title, detail, radio });

  // Safety car / bandiere
  if (sess?.safetyCarStatus === 1) add('sc', 'crit', tr('Safety car in pista'), tr('Delta SC {d} s: resta positivo', { d: l.safetyCarDelta.toFixed(1) }), tr('Safety car, safety car. Rispetta il delta.'));
  if (sess?.safetyCarStatus === 2) add('vsc', 'crit', tr('Virtual safety car'), tr('Delta VSC {d} s', { d: l.safetyCarDelta.toFixed(1) }), tr('Virtual safety car. Rispetta il delta.'));
  if (st?.vehicleFiaFlags === 3) add('yellow', 'warn', tr('Bandiera gialla nel tuo settore'), tr('Nessun sorpasso, rallenta'));
  if (st?.vehicleFiaFlags === 2) add('blue', 'warn', tr('Bandiera blu'), tr('Lascia passare la vettura che ti doppia'), tr('Bandiera blu, fai passare.'));
  if (t2?.drivingWrongWay) add('wrongway', 'crit', tr('Contromano'), tr('La vettura sta andando nel verso sbagliato'));

  // Penalità
  if (l.numUnservedDriveThroughPens > 0) add('dt', 'crit', tr('Drive through da scontare'), tr('{n} da scontare', { n: l.numUnservedDriveThroughPens }), tr('Abbiamo un drive through da scontare.'));
  if (l.numUnservedStopGoPens > 0) add('sg', 'crit', tr('Stop & go da scontare'), tr('{n} da scontare', { n: l.numUnservedStopGoPens }), tr('Abbiamo uno stop and go da scontare.'));
  if (l.penalties > 0) add('pen', 'info', tr('{n} s di penalità', { n: l.penalties }), l.pitStopShouldServePen ? tr('Li sconti alla prossima sosta') : tr('Verranno aggiunti al tempo finale'));
  if (l.pitStopShouldServePen) add('penpit', 'warn', tr('Penalità da scontare alla prossima sosta'), tr('La sosta durerà di più'), tr('Alla prossima sosta scontiamo la penalità.'));
  if (l.cornerCuttingWarnings >= 2) add('cc', 'warn', tr('{n} avvertimenti per i limiti della pista', { n: l.cornerCuttingWarnings }), tr('Al prossimo rischi una penalità'), tr('Attenzione ai limiti della pista.'));
  if (l.currentLapInvalid && !race) add('invalid', 'info', tr('Giro corrente invalidato'));

  // Gomme
  if (t && st) {
    const wet = isWetTyre(st.visualTyreCompound);
    const hot = wet ? 100 : 115, cold = wet ? 45 : 75;
    let maxW = 0, minW = 0;
    t.tyresSurfaceTemperature.forEach((v, w) => {
      if (v > t.tyresSurfaceTemperature[maxW]) maxW = w;
      if (v < t.tyresSurfaceTemperature[minW]) minW = w;
    });
    const hotV = t.tyresSurfaceTemperature[maxW], coldV = t.tyresSurfaceTemperature[minW];
    if (hotV > hot) add('tyrehot', hotV > hot + 10 ? 'crit' : 'warn', tr('Gomma {w} surriscaldata', { w: WHEELS[maxW] }), tr('{v} °C in superficie ({w})', { v: hotV, w: tr(WHEEL_NAMES[WHEELS[maxW]]) }), tr('Gomma {w} troppo calda, gestisci.', { w: tr(WHEEL_IT[WHEELS[maxW]]) }));
    if (coldV < cold && t.speed > 120 && l.driverStatus !== 3) add('tyrecold', 'warn', tr('Gomma {w} fredda', { w: WHEELS[minW] }), tr('{v} °C: scalda le gomme', { v: coldV }));
    if (st.visualTyreCompound && !wet && sess?.weatherForecastSamples?.length) {
      const soon = sess.weatherForecastSamples.find((f) => f.sessionType === sess.sessionType && f.timeOffset > 0 && f.timeOffset <= 15 && f.rainPercentage >= 50);
      if (soon) add('rain', 'warn', tr('Pioggia probabile tra {m} min', { m: soon.timeOffset }), tr('{p}% di probabilità, valuta le intermedie', { p: soon.rainPercentage }), tr('Pioggia in arrivo tra {m} minuti.', { m: soon.timeOffset }));
    }
    if (wet && sess && sess.weather <= 1) add('drying', 'info', tr('Pista in asciugamento'), tr('Hai {c}: valuta le slick', { c: tr(compound(st.visualTyreCompound).name) }));
  }
  if (dmg) {
    const wear = Math.max(...dmg.tyresWear);
    if (wear >= 75) add('wear', 'crit', tr('Usura gomme {p}%', { p: wear.toFixed(0) }), tr('Gomme al limite: box consigliato'), tr('Gomme finite, box box.'));
    else if (wear >= 60) add('wear', 'warn', tr('Usura gomme {p}%', { p: wear.toFixed(0) }), tr('Prepara la sosta'));
    const blister = Math.max(...(dmg.tyreBlisters || [0]));
    if (blister >= 30) add('blister', 'warn', tr('Blistering {p}%', { p: blister }), tr('Il degrado accelererà'));
  }
  if (t && Math.max(...t.brakesTemperature) > 1050) add('brakes', 'warn', tr('Freni surriscaldati'), `${Math.max(...t.brakesTemperature)} °C`, tr('Freni caldi, gestisci in frenata.'));
  if (t && t.engineTemperature > 125) add('engtemp', 'warn', tr('Temperatura motore alta'), `${t.engineTemperature} °C`);

  // Danni
  if (dmg) {
    const fw = Math.max(dmg.frontLeftWingDamage, dmg.frontRightWingDamage);
    if (fw >= 40) add('fwing', 'crit', tr('Ala anteriore danneggiata {p}%', { p: fw }), tr('Box per sostituire l\'ala'), tr('Ala anteriore danneggiata, box questo giro.'));
    else if (fw >= 15) add('fwing', 'warn', tr('Ala anteriore danneggiata {p}%', { p: fw }), tr('Perdita di carico all\'anteriore'), tr('Abbiamo un danno all\'ala anteriore.'));
    const parts = [['rearWingDamage', 'Ala posteriore'], ['floorDamage', 'Fondo'], ['diffuserDamage', 'Diffusore'], ['sidepodDamage', 'Pance']];
    for (const [k, name] of parts) if (dmg[k] >= 20) add(k, dmg[k] >= 50 ? 'crit' : 'warn', tr('{part} danneggiato {p}%', { part: tr(name), p: dmg[k] }));
    if (dmg.gearBoxDamage >= 50) add('gb', 'warn', tr('Cambio usurato {p}%', { p: dmg.gearBoxDamage }));
    if (dmg.engineDamage >= 50) add('eng', 'warn', tr('Motore danneggiato {p}%', { p: dmg.engineDamage }));
    if (dmg.engineBlown || dmg.engineSeized) add('engdead', 'crit', tr('Motore rotto'), '', tr('Abbiamo perso il motore. Fermati.'));
    if (dmg.drsFault) add('drsfault', 'warn', tr('Guasto DRS / ala mobile'));
    if (dmg.ersFault) add('ersfault', 'crit', tr('Guasto ERS'), '', tr('Guasto ERS.'));
  }

  // Carburante ed energia
  if (st) {
    if (race && st.fuelInTank > 0 && st.fuelRemainingLaps < -0.15) {
      add('fuel', st.fuelRemainingLaps < -0.6 ? 'crit' : 'warn', tr('Carburante corto di {n} giri', { n: Math.abs(st.fuelRemainingLaps).toFixed(1) }), tr('Lift & coast prima delle frenate'), tr('Dobbiamo risparmiare carburante.'));
    }
    const ersPct = (st.ersStoreEnergy / 4e6) * 100;
    if (st.ersStoreEnergy > 0 && ersPct < 10 && l.driverStatus !== 0) add('ers', 'warn', tr('Batteria al {p}%', { p: ersPct.toFixed(0) }), tr('Ricarica prima di attaccare'));
  }

  // Strategia
  if (race && sess && sess.pitStopWindowIdealLap > 0 && l.numPitStops === 0) {
    const lap = l.currentLapNum;
    if (lap >= sess.pitStopWindowIdealLap && lap <= sess.pitStopWindowLatestLap) {
      add('window', 'info', tr('Finestra pit aperta'), tr('Giro ideale {i}, ultimo {l}; rientro previsto in P{p}', { i: sess.pitStopWindowIdealLap, l: sess.pitStopWindowLatestLap, p: sess.pitStopRejoinPosition }));
    } else if (lap > sess.pitStopWindowLatestLap) {
      add('window', 'warn', tr('Finestra pit chiusa'), tr('Era entro il giro {l}', { l: sess.pitStopWindowLatestLap }));
    }
  }

  // Battaglia in pista
  if (race && l.driverStatus >= 3 && l.pitStatus === 0) {
    const cars = activeCars(d);
    const pos = cars.indexOf(i);
    const ahead = cars[pos - 1];
    const behind = cars[pos + 1];
    const gapAhead = l.deltaToCarInFrontInMS / 1000;
    if (ahead != null && gapAhead > 0 && gapAhead < 1.0) {
      const g = gapAhead.toFixed(1);
      add('attack', 'info', tr('Attacco su {n}', { n: surname(driverName(d, ahead)) }), t2?.overtakeAvailable ? tr('{g} s davanti · Overtake disponibile', { g }) : tr('{g} s davanti', { g }));
    }
    const lb = behind != null ? lapOf(d, behind) : null;
    if (lb && lb.pitStatus === 0) {
      const gapBehind = lb.deltaToCarInFrontInMS / 1000;
      if (gapBehind > 0 && gapBehind < 1.0) add('defend', 'warn', tr('Difendi da {n}', { n: surname(driverName(d, behind)) }), tr('{g} s dietro', { g: gapBehind.toFixed(1) }), tr('{n} è a {g} dietro.', { n: surname(driverName(d, behind)), g: gapBehind.toFixed(1) }));
    }
  }

  const order = { crit: 0, warn: 1, info: 2 };
  return out.sort((a, b) => order[a.level] - order[b.level]);
}
