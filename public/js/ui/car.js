// Pannello della vettura seguita: strumenti in tempo reale

import { S, focusIdx, lapOf, telOf, tel2Of, statusOf, motionOf, participantOf, driverName, teamOf, bestLap, activeCars, liveDelta, referenceTrace, isRace, session, setupOf } from '../store.js';
import { ERS_MODES, FUEL_MIX, DRIVER_STATUS, MFD_PANELS } from '../shared/constants.js';
import { lapTime, delta, fixed, surname, clamp, esc } from '../format.js';
import { $, refs, setText, fitCanvas, css } from './dom.js';
import { t, getLang } from '../shared/i18n.js';

const loc = () => (getLang() === 'en' ? 'en-GB' : 'it-IT');

let R = null;
let builtFor = null;

function build() {
  $('#carPanel').innerHTML = `
    <div class="car-head">
      <div class="car-num" data-r="num"></div>
      <div class="car-who">
        <h3 data-r="name"></h3>
        <div class="sub" data-r="sub"></div>
      </div>
      <div class="car-delta">
        <div class="big" data-r="delta">–</div>
        <div class="lbl" data-r="deltaLbl"></div>
      </div>
    </div>
    <div class="instruments">
      <div class="inst speedo">
        <div class="kmh"><span data-r="speed">0</span><small>km/h</small></div>
        <div class="gear" data-r="gear" aria-label="${t('Marcia')}">N</div>
        <div class="revs" data-r="revs">${'<i></i>'.repeat(15)}</div>
        <div class="rpm" data-r="rpm"></div>
      </div>
      <div class="inst">
        <div class="pedals">
          <div class="pedal-wrap"><div class="pedal thr"><i data-r="thr"></i></div>${t('Gas')}</div>
          <div class="pedal-wrap"><div class="pedal brk"><i data-r="brk"></i></div>${t('Freno')}</div>
          <div class="pedal-wrap"><div class="pedal clu"><i data-r="clu"></i></div>${t('Frizione')}</div>
        </div>
        <div class="steer" title="${t('Sterzo')}"><i data-r="steer" style="left:50%"></i></div>
      </div>
      <div class="inst energy">
        <div class="lbl"><span>${t('Energia')}</span><span data-r="ersMode"></span></div>
        <div class="barline"><span>${t('Batteria')}</span><span class="track"><i data-r="ersBar"></i></span><span data-r="ersPct">–</span></div>
        <div class="barline"><span>${t('Usata giro')}</span><span class="track"><i data-r="depBar"></i></span><span data-r="dep">–</span></div>
        <div class="barline"><span>${t('Recupero')}</span><span class="track"><i class="harv" data-r="harvBar"></i><b data-r="harvLimit" hidden></b></span><span data-r="harv">–</span></div>
        <div class="pills" data-r="pills"></div>
      </div>
      <div class="inst">
        <div class="lbl"><span>${t('Carburante')}</span><span data-r="mix"></span></div>
        <div class="val"><span data-r="fuel">–</span><small>kg</small> <span data-r="fuelMargin" class="val"></span></div>
        <div class="barline" style="grid-template-columns: 1fr 74px"><span class="track"><i class="fuel" data-r="fuelBar"></i></span><span data-r="fuelLaps"></span></div>
        <div style="display:flex; gap:10px; align-items:center; margin-top:8px">
          <canvas class="gcircle" data-r="g" aria-label="${t('Forze G')}"></canvas>
          <div style="font-size:12px; color:var(--ink-2); line-height:1.5" data-r="misc"></div>
        </div>
      </div>
    </div>`;
  R = refs($('#carPanel'));
}

export function renderCar() {
  if (!R) build();
  const i = focusIdx();
  const l = lapOf(i), tel = telOf(i), st = statusOf(i), t2 = tel2Of(i), p = participantOf(i);
  if (!l) return;
  const tm = teamOf(i);
  const race = isRace();
  const sess = session();

  if (builtFor !== i) {
    builtFor = i;
    $('#carPanel').style.setProperty('--team', tm.color);
  }
  setText(R.num, String(p?.raceNumber ?? i + 1));
  setText(R.name, surname(driverName(i)));

  // riga informazioni
  const cars = activeCars();
  const pos = cars.indexOf(i);
  const ahead = cars[pos - 1], behind = cars[pos + 1];
  const parts = [`<span>${esc(driverName(i))} · ${esc(tm.name)}</span>`, `<span>P<b>${l.carPosition}</b></span>`];
  parts.push(`<span>${t('Giro')} <b>${l.currentLapNum}</b>${race && sess?.totalLaps ? `/${sess.totalLaps}` : ''}</span>`);
  if (race && ahead != null && l.deltaToCarInFrontInMS) parts.push(`<span>${t('Avanti')} <b>+${(l.deltaToCarInFrontInMS / 1000).toFixed(1)}</b></span>`);
  if (race && behind != null && lapOf(behind)?.deltaToCarInFrontInMS) parts.push(`<span>${t('Dietro')} <b>−${(lapOf(behind).deltaToCarInFrontInMS / 1000).toFixed(1)}</b></span>`);
  parts.push(`<span>${t('Ultimo')} <b>${lapTime(l.lastLapTimeInMS)}</b></span>`, `<span>${t('Migliore')} <b>${lapTime(bestLap(i))}</b></span>`);
  if (l.speedTrapFastestSpeed > 0) parts.push(`<span>Speed trap <b>${l.speedTrapFastestSpeed.toFixed(1)}</b> km/h</span>`);
  if (l.pitStopShouldServePen) parts.push(`<span class="t-bad">${t('Penalità da scontare alla prossima sosta')}</span>`);
  if (l.driverStatus !== 4 && l.driverStatus !== undefined) parts.push(`<span>${t(DRIVER_STATUS[l.driverStatus] ?? '')}</span>`);
  const subHtml = parts.join('');
  if (R.sub._h !== subHtml) { R.sub.innerHTML = subHtml; R.sub._h = subHtml; }

  // delta live
  const d = liveDelta(i);
  setText(R.delta, d == null ? lapTime(l.currentLapTimeInMS) : delta(d, 3));
  R.delta.className = 'big ' + (d == null ? '' : d < 0 ? 'faster' : 'slower');
  setText(R.deltaLbl, d == null ? t('Tempo sul giro') : t('Delta vs {ref} · {time}', { ref: referenceTrace(i).label.toLowerCase(), time: lapTime(l.currentLapTimeInMS) }));

  if (tel) {
    setText(R.speed, String(tel.speed));
    const suggested = S.p[6]?.suggestedGear;
    setText(R.gear, tel.gear === 0 ? 'N' : tel.gear === -1 ? 'R' : String(tel.gear));
    R.gear.classList.toggle('suggest', !!suggested && i === S.header?.playerCarIndex && suggested !== tel.gear);
    // LED dei giri: stato esatto inviato dal gioco (bit 0 = LED più a sinistra), altrimenti dalla percentuale
    const leds = Math.round((tel.revLightsPercent / 100) * 15);
    [...R.revs.children].forEach((el, k) => el.classList.toggle('on', tel.revLightsBitValue ? !!(tel.revLightsBitValue & (1 << k)) : k < leds));
    R.clu.style.height = `${clamp(tel.clutch / 100, 0, 1) * 100}%`;
    setText(R.rpm, `${t('{n} giri/min', { n: tel.engineRPM.toLocaleString(loc()) })}${st?.maxRPM ? ` · ${t('limitatore {n}', { n: st.maxRPM.toLocaleString(loc()) })}` : ''}`);
    R.thr.style.height = `${clamp(tel.throttle, 0, 1) * 100}%`;
    R.brk.style.height = `${clamp(tel.brake, 0, 1) * 100}%`;
    R.steer.style.left = `${50 + clamp(tel.steer, -1, 1) * 50}%`;
  }

  if (st) {
    // telemetria riservata: impostazione dell'altro giocatore, o valori a zero
    const restricted = (p?.yourTelemetry === 0 && i !== S.header?.playerCarIndex) || (st.fuelCapacity === 0 && st.ersStoreEnergy === 0);
    const ersPct = clamp(st.ersStoreEnergy / 4e6, 0, 1);
    R.ersBar.style.width = `${ersPct * 100}%`;
    setText(R.ersPct, restricted ? '–' : `${(ersPct * 100).toFixed(0)}%`);
    const depMax = 4e6;
    R.depBar.style.width = `${clamp(st.ersDeployedThisLap / depMax, 0, 1) * 100}%`;
    setText(R.dep, restricted ? '–' : `${(st.ersDeployedThisLap / 1e6).toFixed(2)} MJ`);
    const harvMax = st.ersHarvestedLimitPerLap > 0 ? st.ersHarvestedLimitPerLap : 4e6;
    const harv = st.ersHarvestedThisLapMGUK + st.ersHarvestedThisLapMGUH;
    R.harvBar.style.width = `${clamp(harv / harvMax, 0, 1) * 100}%`;
    setText(R.harv, restricted ? '–' : `${(harv / 1e6).toFixed(2)} MJ`);
    R.harvBar.title = st.ersHarvestedLimitPerLap > 0 ? t('Limite di recupero per giro: {mj} MJ', { mj: (st.ersHarvestedLimitPerLap / 1e6).toFixed(2) }) : '';
    setText(R.ersMode, restricted ? t('dati riservati') : t('Modalità {m}', { m: t(ERS_MODES[st.ersDeployMode] ?? String(st.ersDeployMode)) }));

    setText(R.fuel, restricted ? '–' : fixed(st.fuelInTank, 1));
    R.fuelBar.style.width = `${st.fuelCapacity ? clamp(st.fuelInTank / st.fuelCapacity, 0, 1) * 100 : 0}%`;
    const margin = st.fuelRemainingLaps;
    setText(R.fuelLaps, restricted ? '' : t('{n} giri', { n: `${margin >= 0 ? '+' : '−'}${Math.abs(margin).toFixed(2)}` }));
    R.fuelLaps.style.color = !restricted && race && margin < -0.15 ? 'var(--bad)' : 'var(--ink)';
    R.fuelLaps.title = t('Margine di carburante mostrato sul display del volante');
    setText(R.mix, restricted ? '' : t('Miscela {m}', { m: t(FUEL_MIX[st.fuelMix] ?? String(st.fuelMix)) }));

    const setup = setupOf(i);
    const misc = [
      `${t('Bilanciamento freni')} <b style="color:var(--ink)">${st.frontBrakeBias}%</b>`,
      setup?.onThrottle ? `${t('Differenziale')} <b style="color:var(--ink)">${setup.onThrottle}%</b>` : null,
      `TC ${[t('off'), t('medio'), t('pieno')][st.tractionControl] ?? st.tractionControl} · ABS ${st.antiLockBrakes ? t('on') : t('off')}`,
      tel ? `${t('Motore')} ${tel.engineTemperature} °C` : null,
      st.enginePowerICE > 0 || st.enginePowerMGUK > 0 ? `${t('Potenza')} ICE <b style="color:var(--ink)">${Math.round(st.enginePowerICE / 1000)}</b> kW · MGU-K <b style="color:var(--ink)">${Math.round(st.enginePowerMGUK / 1000)}</b> kW` : null,
      i === S.header?.playerCarIndex && S.p[6]?.mfdPanelIndex != null && S.p[6].mfdPanelIndex !== 255 ? `Display: ${t(MFD_PANELS[S.p[6].mfdPanelIndex] ?? String(S.p[6].mfdPanelIndex))}` : null,
    ].filter(Boolean).join('<br>');
    if (R.misc._h !== misc) { R.misc.innerHTML = misc; R.misc._h = misc; }
  }

  // stato aerodinamica / overtake / DRS
  const pills = [];
  if (t2 && t2.regulations2026) {
    pills.push(`<span class="pill ${t2.activeAeroMode ? 'on' : t2.activeAeroAvailable ? 'avail' : ''}">${t2.activeAeroMode ? t('Ala: rettilineo') : t('Ala: curva')}</span>`);
    if (t2.overtakeActive) pills.push(`<span class="pill ot">${t('Overtake attivo')}</span>`);
    else if (t2.overtakeAvailable) pills.push(`<span class="pill avail">${t('Overtake disponibile')}</span>`);
    else if (t2.overtakeActivationDistance) pills.push(`<span class="pill">${t('Overtake tra {d} m', { d: t2.overtakeActivationDistance })}</span>`);
    if (!t2.activeAeroAvailable && t2.activeAeroActivationDistance) pills.push(`<span class="pill">${t('Ala mobile tra {d} m', { d: t2.activeAeroActivationDistance })}</span>`);
  } else if (st) {
    if (tel?.drs) pills.push(`<span class="pill on">${t('DRS aperto')}</span>`);
    else if (st.drsAllowed) pills.push(`<span class="pill avail">${t('DRS disponibile')}</span>`);
    else if (st.drsActivationDistance) pills.push(`<span class="pill">${t('DRS tra {d} m', { d: st.drsActivationDistance })}</span>`);
  }
  if (st?.pitLimiterStatus) pills.push(`<span class="pill warn">${t('Limitatore box')}</span>`);
  if (t2?.drivingWrongWay) pills.push(`<span class="pill warn">${t('Contromano')}</span>`);
  const ph = pills.join('');
  if (R.pills._h !== ph) { R.pills.innerHTML = ph; R.pills._h = ph; }

  drawG(i);
}

function drawG(i) {
  const m = motionOf(i);
  const { ctx, w, h } = fitCanvas(R.g);
  ctx.clearRect(0, 0, w, h);
  const cx = w / 2, cy = h / 2, r = Math.min(w, h) / 2 - 3;
  ctx.strokeStyle = css('--line-2');
  ctx.lineWidth = 1;
  for (const f of [1 / 3, 2 / 3, 1]) { ctx.beginPath(); ctx.arc(cx, cy, r * f, 0, Math.PI * 2); ctx.stroke(); }
  ctx.beginPath(); ctx.moveTo(cx - r, cy); ctx.lineTo(cx + r, cy); ctx.moveTo(cx, cy - r); ctx.lineTo(cx, cy + r); ctx.stroke();
  if (!m) return;
  const scale = r / 6; // ±6 g
  const x = cx + clamp(m.gForceLateral, -6, 6) * scale;
  const y = cy - clamp(m.gForceLongitudinal, -6, 6) * scale;
  ctx.fillStyle = css('--ink');
  ctx.beginPath(); ctx.arc(x, y, 4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = css('--ink-3');
  ctx.font = '600 10px "Barlow Semi Condensed", sans-serif';
  ctx.fillText(`${Math.hypot(m.gForceLateral, m.gForceLongitudinal).toFixed(1)} g`, 2, h - 2);
}
