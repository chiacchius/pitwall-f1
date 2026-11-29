// Classifica in tempo reale (timing tower)

import { S, activeCars, lapOf, statusOf, tel2Of, telOf, driverName, teamOf, bestLap, bestSectors, sessionBests, focusIdx, playerIdx, lapsBehind, isRace, participantOf } from '../store.js';
import { compound, RESULT_STATUS, NATIONALITIES } from '../shared/constants.js';
import { lapTime, esc, surname, clamp } from '../format.js';
import { $, setHTML, setText } from './dom.js';
import { t, tn } from '../shared/i18n.js';

let gapMode = 'interval';

export function initTiming(onSelect) {
  $('#timingBody').addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-idx]');
    if (tr) onSelect(Number(tr.dataset.idx));
  });
  $('#timingBody').addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const tr = e.target.closest('tr[data-idx]');
    if (tr) { e.preventDefault(); onSelect(Number(tr.dataset.idx)); }
  });
  for (const b of document.querySelectorAll('[data-gap]')) {
    b.addEventListener('click', () => {
      gapMode = b.dataset.gap;
      for (const o of document.querySelectorAll('[data-gap]')) o.setAttribute('aria-pressed', String(o === b));
    });
  }
}

function sectorClass(v, pb, sb) {
  if (!v) return '';
  if (sb && v <= sb) return 'p';
  if (pb && v <= pb) return 'g';
  return 'y';
}

function currentSectors(i, l) {
  // settori del giro in corso; a inizio giro mostra quelli del giro precedente
  const h = S.histories[i];
  if (l.sector === 0 && h?.lapHistoryData?.length >= 2) {
    const prev = h.lapHistoryData[h.lapHistoryData.length - 2];
    return [prev.sector1TimeInMS, prev.sector2TimeInMS, prev.sector3TimeInMS];
  }
  return [l.sector >= 1 ? l.sector1TimeInMS : 0, l.sector >= 2 ? l.sector2TimeInMS : 0, 0];
}

export function renderTiming() {
  const cars = activeCars();
  const race = isRace();
  const focus = focusIdx();
  const me = playerIdx();
  const bests = sessionBests();
  const leader = cars[0];
  setText($('#gapHead'), race ? (gapMode === 'interval' ? t('Intervallo') : t('Dal leader')) : t('Distacco'));

  const rows = cars.map((i, k) => {
    const l = lapOf(i);
    const st = statusOf(i);
    const t2 = tel2Of(i);
    const tel = telOf(i);
    const tm = teamOf(i);
    const p = participantOf(i);
    const name = driverName(i);
    const best = bestLap(i);
    const pbs = bestSectors(i);
    const out = l.resultStatus >= 3;

    // distacco
    let gapTxt = '', gapMs = 0;
    if (race) {
      if (k === 0) gapTxt = t('Giro {n}', { n: l.currentLapNum });
      else {
        const lapped = lapsBehind(leader, i);
        const ms = gapMode === 'interval' ? l.deltaToCarInFrontInMS : l.deltaToRaceLeaderInMS;
        gapMs = l.deltaToCarInFrontInMS;
        if (gapMode === 'leader' && lapped >= 1) gapTxt = tn(lapped, '+{n} giro', '+{n} giri');
        else gapTxt = ms > 0 ? `+${(ms / 1000).toFixed(gapMode === 'interval' ? 1 : 3)}` : '–';
      }
    } else {
      gapTxt = k === 0 ? (best ? lapTime(best) : '–') : best && bests.lap ? `+${((best - bests.lap) / 1000).toFixed(3)}` : '–';
    }
    const close = race && k > 0 && gapMs > 0 && gapMs < 1000;
    const bar = race && k > 0 && gapMs > 0 ? `<i class="bar${close ? ' close' : ''}" style="width:${clamp(gapMs / 3000, 0.04, 1) * 70}px"></i>` : '';

    // tempi
    const last = l.lastLapTimeInMS;
    const lastCls = last && bests.lap && last <= bests.lap ? 't-purple' : last && best && last <= best ? 't-green' : '';
    const bestCls = best && best === bests.lap ? 't-purple' : '';
    const secs = currentSectors(i, l).map((v, s) => `<i class="${sectorClass(v, pbs[s], bests.sec[s])}"></i>`).join('');

    // gomma
    const c = compound(st?.visualTyreCompound);
    const tyre = st ? `<span class="tyre-chip"><span class="ring" style="--c:${c.color};color:${c.color}"><span>${c.short}</span></span><span class="age">${st.tyresAgeLaps}</span></span>` : '';

    // ERS
    const ersPct = st && st.ersStoreEnergy > 0 ? clamp(st.ersStoreEnergy / 4e6, 0, 1) : null;
    const ers = ersPct == null ? '<span class="t-muted">–</span>' : `<div class="minibar" title="${(ersPct * 100).toFixed(0)}%"><i style="width:${ersPct * 100}%"></i></div>`;

    // stato
    const badges = [];
    if (l.pitStatus === 1) badges.push('<span class="badge pit">PIT</span>');
    if (l.pitStatus === 2) badges.push('<span class="badge pit">BOX</span>');
    if (t2?.activeAeroMode === 1) badges.push(`<span class="badge aero" title="${t('Aerodinamica attiva in modalità rettilineo')}">AERO</span>`);
    else if (tel?.drs) badges.push('<span class="badge aero">DRS</span>');
    if (t2?.overtakeActive) badges.push(`<span class="badge ot" title="${t('Overtake mode attivo')}">OT</span>`);
    if (l.numUnservedDriveThroughPens) badges.push('<span class="badge pen">DT</span>');
    if (l.numUnservedStopGoPens) badges.push('<span class="badge pen">SG</span>');
    if (l.penalties) badges.push(`<span class="badge warn">+${l.penalties}s</span>`);
    if (l.resultStatus >= 4) badges.push(`<span class="badge out">${t(RESULT_STATUS[l.resultStatus] ?? '')}</span>`);
    if (st?.networkPaused) badges.push(`<span class="badge out" title="${t('Giocatore in pausa (partita online)')}">${t('PAUSA')}</span>`);
    if (l.resultStatus === 3) badges.push('<span class="badge out">FIN</span>');

    // posizioni guadagnate rispetto alla griglia
    let chg = '';
    if (race && l.gridPosition) {
      const d = l.gridPosition - l.carPosition;
      if (d > 0) chg = `<span class="chg up" aria-label="${t('guadagnate {n}', { n: d })}">▲${d}</span>`;
      else if (d < 0) chg = `<span class="chg down" aria-label="${t('perse {n}', { n: -d })}">▼${-d}</span>`;
    }

    const cls = [i === focus ? 'is-focus' : '', i === me ? 'is-player' : '', out ? 'is-out' : ''].join(' ');
    return `<tr data-idx="${i}" class="${cls}" tabindex="0" aria-label="${t('{name}, posizione {pos}', { name: esc(name), pos: l.carPosition })}">
      <td class="c-pos">${l.carPosition}${chg}</td>
      <td class="c-slab"><span class="slab" style="background:${tm.color}">${p?.raceNumber ?? ''}</span></td>
      <td class="c-name" title="${esc(name)} · ${esc(tm.name)}${p?.nationality ? ` · ${esc(t(NATIONALITIES[p.nationality] ?? ''))}` : ''}${p?.techLevel ? ` · ${t('livello tecnico {n}', { n: p.techLevel })}` : ''}${p && !p.aiControlled ? ` · ${t('giocatore')}` : ''}">${esc(surname(name))}</td>
      <td class="c-gap">${gapTxt}${bar}</td>
      <td class="c-time ${lastCls}">${lapTime(last)}</td>
      <td class="c-time ${bestCls}">${lapTime(best)}</td>
      <td class="c-sec"><div class="secs">${secs}</div></td>
      <td class="c-tyre">${tyre}</td>
      <td class="c-num">${l.numPitStops}</td>
      <td class="c-ers">${ers}</td>
      <td class="c-flags"><div class="badges">${badges.join('')}</div></td>
    </tr>`;
  });
  setHTML($('#timingBody'), rows.join(''));
}
