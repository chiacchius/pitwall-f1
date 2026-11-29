// Barra sessione, avvisi dell'ingegnere, direzione gara, strategia, meteo

import { S, session, focusIdx, lapOf, statusOf, damageOf, driverName, activeCars, isRace, playerIdx } from '../store.js';
import {
  TRACKS, SESSION_TYPES, WEATHER, PENALTY_TYPES, INFRINGEMENTS, RETIREMENT_REASONS, DRS_DISABLED_REASONS,
  SC_EVENT_TYPES, COLLISION_SEVERITY, compound, FORMULA,
} from '../shared/constants.js';
import { lapTime, clock, esc, surname, fixed } from '../format.js';
import { $, setHTML } from './dom.js';
import { strategyHTML } from './strategy.js';
import { t, tn } from '../shared/i18n.js';

// ---------------------------------------------------------------- barra sessione
export function renderSessionBar() {
  const s = session();
  if (!s) { setHTML($('#sessionInfo'), ''); return; }
  const cars = activeCars();
  const leader = cars.length ? lapOf(cars[0]) : null;
  const race = isRace();
  const track = TRACKS[s.trackId] != null ? t(TRACKS[s.trackId]) : (s.trackId === -1 ? t('Pista sconosciuta') : t('Pista {n}', { n: s.trackId }));
  let progress = '';
  if (race && s.totalLaps) {
    progress = `<span class="laps">${t('Giro {n}', { n: Math.min(leader?.currentLapNum ?? 0, s.totalLaps) })}<small>/${s.totalLaps}</small></span>`;
  } else {
    progress = `<span class="laps">${clock(s.sessionTimeLeft)}<small> ${t('rimasti')}</small></span>`;
  }
  const html = `<span class="track">${esc(track)}</span>
    <span class="stype">${t(SESSION_TYPES[s.sessionType] ?? 'Sessione')}${FORMULA[s.formula] && s.formula !== 0 ? ` · ${t(FORMULA[s.formula])}` : ''}</span>
    ${progress}
    <span class="cond">${t(WEATHER[s.weather] ?? '')} · ${t('aria')} <b>${s.airTemperature}°</b> · ${t('pista')} <b>${s.trackTemperature}°</b></span>`;
  setHTML($('#sessionInfo'), html);

  // banner bandiere
  const banner = $('#flagBanner');
  const recent = (code, sec) => S.events.some((e) => e.code === code && (S.header?.sessionTime ?? 0) - e.t < sec);
  let cls = '', txt = '';
  if (recent('RDFL', 60)) { cls = 'red'; txt = t('Bandiera rossa'); }
  else if (s.safetyCarStatus === 1) { cls = 'sc'; txt = t('Safety car'); }
  else if (s.safetyCarStatus === 2) { cls = 'vsc'; txt = t('Virtual safety car'); }
  else if (s.safetyCarStatus === 3) { cls = 'sc'; txt = t('Giro di formazione'); }
  else if (S.events.some((e) => e.code === 'CHQF')) { cls = 'chq'; txt = t('Bandiera a scacchi'); }
  banner.hidden = !cls;
  banner.className = `flag-banner ${cls}`;
  banner.textContent = txt;
  banner.setAttribute('aria-label', txt);
}

// ---------------------------------------------------------------- avvisi
let prevKeys = new Set();
export function renderAlerts(alerts) {
  const i = focusIdx();
  $('#alertsFor').textContent = i === playerIdx() ? t('per il tuo pilota') : t('per {name}', { name: surname(driverName(i)) });
  if (!alerts.length) {
    setHTML($('#alerts'), `<li class="ok"><span>${t('Nessun problema: tutto nei parametri.')}</span></li>`);
    prevKeys = new Set();
    return;
  }
  const html = alerts.map((a) => `<li class="${a.level}${prevKeys.has(a.key) ? '' : ' new'}"><span class="a-title">${esc(a.title)}</span><span class="a-detail">${esc(a.detail)}</span></li>`).join('');
  setHTML($('#alerts'), html);
  prevKeys = new Set(alerts.map((a) => a.key));
}

// ---------------------------------------------------------------- direzione gara
const name = (idx) => (idx == null || idx === 255 ? '?' : `<span class="drv">${esc(surname(driverName(idx)))}</span>`);

export function eventText(e) {
  switch (e.code) {
    case 'SSTA': return [t('Sessione iniziata'), ''];
    case 'SEND': return [t('Sessione terminata'), ''];
    case 'FTLP': return [t('Giro più veloce: {name} {time}', { name: name(e.vehicleIdx), time: lapTime(e.lapTime * 1000) }), 'ev-ftlp'];
    case 'RTMT': return [t('Ritiro: {name} ({reason})', { name: name(e.vehicleIdx), reason: t(RETIREMENT_REASONS[e.reason] ?? String(e.reason)) }), 'ev-ret'];
    case 'DRSE': return [t('DRS abilitato'), ''];
    case 'DRSD': return [`${t('DRS disabilitato')}${DRS_DISABLED_REASONS[e.reason] ? ` (${t(DRS_DISABLED_REASONS[e.reason])})` : ''}`, ''];
    case 'TMPT': return [t('Compagno di squadra ai box: {name}', { name: name(e.vehicleIdx) }), ''];
    case 'CHQF': return [t('Bandiera a scacchi'), ''];
    case 'RCWN': return [t('Vince {name}', { name: name(e.vehicleIdx) }), 'ev-ftlp'];
    case 'PENA': {
      const extra = e.time && e.time !== 255 ? ` +${e.time} s` : '';
      const other = e.otherVehicleIdx !== 255 && e.otherVehicleIdx != null ? ` ${t('con {name}', { name: name(e.otherVehicleIdx) })}` : '';
      return [`${name(e.vehicleIdx)}: ${t(PENALTY_TYPES[e.penaltyType] ?? 'Penalità')}${extra} · ${t(INFRINGEMENTS[e.infringementType] ?? '')}${other}${e.lapNum ? ` (${t('giro {n}', { n: e.lapNum })})` : ''}`, 'ev-pen'];
    }
    case 'SPTP': return [`Speed trap: ${name(e.vehicleIdx)} ${fixed(e.speed, 1)} km/h${e.isOverallFastestInSession ? ` · ${t('record della sessione')}` : ''}`, ''];
    case 'STLG': return [tn(e.numLights, 'Semaforo: {n} luce', 'Semaforo: {n} luci'), ''];
    case 'LGOT': return [t('Spegnimento semafori: via!'), ''];
    case 'DTSV': return [t('{name} ha scontato il drive through', { name: name(e.vehicleIdx) }), 'ev-pen'];
    case 'SGSV': return [t('{name} ha scontato lo stop & go ({s} s)', { name: name(e.vehicleIdx), s: fixed(e.stopTime, 1) }), 'ev-pen'];
    case 'FLBK': return [t('Flashback usato'), ''];
    case 'RDFL': return [t('Bandiera rossa'), 'ev-ret'];
    case 'OVTK': return [t('{a} supera {b}', { a: name(e.overtakingVehicleIdx), b: name(e.beingOvertakenVehicleIdx) }), ''];
    case 'SCAR': {
      const type = ['', 'Safety car', 'Virtual safety car', 'Safety car del giro di formazione'][e.safetyCarType] || 'Safety car';
      return [`${t(type)} ${t(SC_EVENT_TYPES[e.eventType] ?? '')}`, 'ev-sc'];
    }
    case 'COLL': return [`${t('Contatto tra {a} e {b}', { a: name(e.vehicle1Idx), b: name(e.vehicle2Idx) })}${e.severity != null ? ` (${t(COLLISION_SEVERITY[e.severity] ?? '')})` : ''}`, 'ev-pen'];
    case 'PMEN': return [`${t('Modalità aerodinamica parziale attivata')}${DRS_DISABLED_REASONS[e.reason] ? ` (${t(DRS_DISABLED_REASONS[e.reason])})` : ''}`, 'ev-sc'];
    case 'PMDI': return [t('Modalità aerodinamica parziale disattivata'), ''];
    case 'OVEN': return [t('Overtake mode abilitato'), ''];
    case 'OVDI': return [t('Overtake mode disabilitato'), ''];
    default: return [e.code, ''];
  }
}

function important(e, focus) {
  const involves = [e.vehicleIdx, e.overtakingVehicleIdx, e.beingOvertakenVehicleIdx, e.vehicle1Idx, e.vehicle2Idx, e.otherVehicleIdx].includes(focus);
  if (e.code === 'STLG' || e.code === 'FLBK') return false;
  if (e.code === 'OVTK') return involves;
  if (e.code === 'SPTP') return involves || e.isOverallFastestInSession;
  if (e.code === 'PENA' && e.penaltyType === 5) return involves; // semplici avvertimenti: solo per il mio pilota
  return true;
}

export function renderFeed() {
  const all = $('#feedAll').checked;
  const focus = focusIdx();
  const list = S.events.filter((e) => all || important(e, focus)).slice(-80).reverse();
  if (!list.length) { setHTML($('#feed'), `<li><time></time><span class="muted">${t('Nessun evento per ora.')}</span></li>`); return; }
  const html = list.map((e) => {
    const [txt, cls] = eventText(e);
    return `<li><time>${clock(e.t)}</time><span class="${cls}">${txt}</span></li>`;
  }).join('');
  setHTML($('#feed'), html);
}

// ---------------------------------------------------------------- strategia
export function renderStrategy() {
  const i = focusIdx();
  const l = lapOf(i), st = statusOf(i), dmg = damageOf(i), s = session();
  const el = $('#strategyPanel');
  if (!l || !st) { setHTML(el, `<div class="empty">${t('In attesa dei dati.')}</div>`); return; }
  const race = isRace();
  const rows = [];
  const lapsLeft = race && s?.totalLaps ? Math.max(0, s.totalLaps - l.currentLapNum + 1) : null;
  if (lapsLeft != null) rows.push(['Giri rimanenti', `${lapsLeft}`]);
  if (race && s?.pitStopWindowIdealLap && i === playerIdx()) {
    rows.push(['Finestra pit', t('giro {a}–{b}', { a: s.pitStopWindowIdealLap, b: s.pitStopWindowLatestLap })]);
    rows.push(['Rientro previsto', s.pitStopRejoinPosition ? `P${s.pitStopRejoinPosition}` : '–']);
  }
  if (dmg) {
    const maxWear = Math.max(...dmg.tyresWear);
    const age = st.tyresAgeLaps;
    const rate = age > 0 ? maxWear / age : null;
    rows.push(['Usura massima', `${maxWear.toFixed(0)}%${rate ? ` · ${t('{n}%/giro', { n: rate.toFixed(1) })}` : ''}`]);
    if (rate && rate > 0) {
      const toLimit = Math.max(0, (70 - maxWear) / rate);
      const cls = lapsLeft != null && toLimit < lapsLeft ? 'bad' : 'good';
      rows.push(['Giri al 70% di usura', `<b class="${cls}">≈ ${toLimit.toFixed(0)}</b>`]);
    }
  }
  if (st.fuelCapacity > 0) {
    const m = st.fuelRemainingLaps;
    rows.push(['Margine carburante', `<b class="${m < -0.15 ? 'bad' : 'good'}">${t('{n} giri', { n: `${m >= 0 ? '+' : '−'}${Math.abs(m).toFixed(2)}` })}</b>`]);
  }
  rows.push(['Soste effettuate', String(l.numPitStops)]);
  if (l.pitLaneTimerActive) rows.push(['In pit lane da', `${(l.pitLaneTimeInLaneInMS / 1000).toFixed(1)} s`]);
  else if (l.pitStopTimerInMS) rows.push(['Ultima sosta', t('{n} s ferma', { n: (l.pitStopTimerInMS / 1000).toFixed(1) })]);
  if (l.penalties || l.totalWarnings) rows.push(['Penalità · avvertimenti', `${l.penalties} s · ${l.totalWarnings}`]);

  // stint dalla cronologia
  const h = S.histories[i];
  let stints = '';
  if (h?.tyreStintsHistoryData?.length) {
    const total = Math.max(s?.totalLaps || 0, l.currentLapNum);
    let prevEnd = 0;
    stints = '<div class="stints" aria-label="Stint">' + h.tyreStintsHistoryData.map((stt) => {
      const end = stt.endLap === 255 ? l.currentLapNum : stt.endLap;
      const len = Math.max(1, end - prevEnd);
      prevEnd = end;
      const c = compound(stt.tyreVisualCompound);
      return `<i style="flex:${len} 0 0;background:${c.color}" title="${t(c.name)}: ${t('{n} giri', { n: len })}">${c.short}</i>`;
    }).join('') + (race && total > prevEnd ? `<i style="flex:${total - prevEnd} 0 0;background:var(--line)"></i>` : '') + '</div>';
  }
  $('#strategyNote').textContent = surname(driverName(i));
  // mio pilota: il pannello decisionale del motore di strategia, poi stint e timer della pit lane
  if (i === playerIdx() && S.strategy?.analysis) {
    const extra = rows.filter(([k]) => ['In pit lane da', 'Ultima sosta', 'Penalità · avvertimenti'].includes(k));
    setHTML(el, `<div class="strat strat2">${strategyHTML(S.strategy, { lap: l.currentLapNum, totalLaps: s?.totalLaps, lapAnalysis: S.analysis })}${stints}${extra.map(([k, v]) => `<div class="row"><span>${t(k)}</span><b>${v}</b></div>`).join('')}</div>`);
    return;
  }
  const html = `<div class="strat">${rows.map(([k, v]) => `<div class="row"><span>${t(k)}</span>${v.startsWith('<b') ? v : `<b>${v}</b>`}</div>`).join('')}${stints}</div>`;
  setHTML(el, html);
}

// ---------------------------------------------------------------- meteo
function weatherIcon(w) {
  const sun = '<circle cx="9" cy="9" r="4.5" fill="var(--yellow)"/>';
  const cloud = (fill) => `<path d="M7 19h12a4 4 0 0 0 0-8 5.5 5.5 0 0 0-10.4 1.4A3.4 3.4 0 0 0 7 19z" fill="${fill}"/>`;
  const drops = (n) => Array.from({ length: n }, (_, k) => `<line x1="${9 + k * 4}" y1="20.5" x2="${8 + k * 4}" y2="23" stroke="var(--info)" stroke-width="1.6" stroke-linecap="round"/>`).join('');
  const inner = [
    sun,
    sun + cloud('var(--ink-2)'),
    cloud('var(--ink-2)'),
    cloud('var(--ink-3)') + drops(2),
    cloud('var(--ink-3)') + drops(3),
    cloud('var(--line-2)') + drops(3) + '<path d="M15 12l-2 4h3l-2 4" stroke="var(--yellow)" stroke-width="1.4" fill="none"/>',
  ][w] ?? cloud('var(--ink-3)');
  return `<svg viewBox="0 0 26 24" role="img" aria-label="${t(WEATHER[w] ?? '')}">${inner}</svg>`;
}

export function renderWeather() {
  const s = session();
  const el = $('#weatherPanel');
  if (!s) { setHTML(el, `<div class="empty">${t('In attesa dei dati.')}</div>`); return; }
  let samples = s.weatherForecastSamples.filter((f) => f.sessionType === s.sessionType);
  if (!samples.length) samples = s.weatherForecastSamples.slice(0, 6);
  const arrow = (c) => (c === 0 ? '↑' : c === 1 ? '↓' : '');
  const fc = samples.slice(0, 7).map((f) => `<div class="fc">
      <span class="when">${f.timeOffset ? `+${f.timeOffset}′` : t('Ora')}</span>
      ${weatherIcon(f.weather)}
      <span class="temps">${f.trackTemperature}°${arrow(f.trackTemperatureChange)} · ${f.airTemperature}°</span>
      <span class="rain" title="${t('Probabilità di pioggia')}"><i style="height:${f.rainPercentage}%"></i></span>
      <span class="rp">${f.rainPercentage}%</span>
    </div>`).join('');
  $('#weatherNote').textContent = s.forecastAccuracy ? t('previsione approssimativa') : t('previsione esatta');
  const html = `<div class="weather-now"><span>${t(WEATHER[s.weather] ?? '')}</span><span>${t('Aria')} <b>${s.airTemperature}°</b></span><span>${t('Pista')} <b>${s.trackTemperature}°</b></span></div>
    <div class="forecast">${fc || `<span class="muted">${t('Nessuna previsione disponibile.')}</span>`}</div>`;
  setHTML(el, html);
}
