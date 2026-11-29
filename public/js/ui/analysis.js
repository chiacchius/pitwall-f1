// Schede di analisi: telemetria sul giro, giri, posizioni, set gomme, assetto, risultati, diagnostica

import { S, session, focusIdx, lapOf, driverName, teamOf, referenceTrace, timeAtDistance, setupOf, activeCars, sessionBests, bestSectors, participantOf } from '../store.js';
import { compound, ACTUAL_COMPOUNDS, PACKET_NAMES, RESULT_STATUS, SESSION_TYPES, RETIREMENT_REASONS } from '../shared/constants.js';
import { lapTime, sectorTime, esc, surname, fixed, clamp, delta } from '../format.js';
import { $, $$, fitCanvas, css, setHTML, store } from './dom.js';
import { t, getLang } from '../shared/i18n.js';

const loc = () => (getLang() === 'en' ? 'en-GB' : 'it-IT');

export let activeTab = store('pw.tab') || 'trace';
let hoverX = null;

export function initAnalysis(onChange) {
  for (const b of $$('[role="tab"]')) {
    b.addEventListener('click', () => select(b.dataset.tab));
    b.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      const tabs = $$('[role="tab"]');
      const k = tabs.indexOf(b) + (e.key === 'ArrowRight' ? 1 : -1);
      const next = tabs[(k + tabs.length) % tabs.length];
      next.focus();
      select(next.dataset.tab);
    });
  }
  const sel = $('#refSelect');
  sel.value = store('pw.ref') || 'own';
  S.reference = sel.value;
  sel.addEventListener('change', () => { S.reference = sel.value; store('pw.ref', sel.value); onChange(); });
  const cv = $('#traceCanvas');
  cv.addEventListener('mousemove', (e) => { hoverX = e.offsetX; });
  cv.addEventListener('mouseleave', () => { hoverX = null; });
  select(activeTab);
  function select(tab) {
    activeTab = tab;
    store('pw.tab', tab);
    for (const b of $$('[role="tab"]')) b.setAttribute('aria-selected', String(b.dataset.tab === tab));
    for (const body of $$('[data-body]')) body.hidden = body.dataset.body !== tab;
    $('#traceTools').style.visibility = tab === 'trace' ? 'visible' : 'hidden';
    onChange();
  }
}

// ---------------------------------------------------------------- telemetria sul giro
export function drawTraces() {
  const canvas = $('#traceCanvas');
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const i = focusIdx();
  const tr = S.traces[i];
  const sess = session();
  const len = sess?.trackLength || 0;
  const ink3 = css('--ink-3'), line = css('--line'), ink = css('--ink');
  ctx.font = '500 11px "Barlow Semi Condensed", sans-serif';
  if (!tr || !len) {
    ctx.fillStyle = ink3;
    ctx.textAlign = 'center';
    ctx.fillText(t('La traccia appare quando la vettura è in pista'), w / 2, h / 2);
    ctx.textAlign = 'left';
    return;
  }
  const ref = referenceTrace(i);
  const cur = tr.cur.pts;
  const L = 44, Rp = 12, T = 8, B = 18;
  const pw = w - L - Rp;
  const bands = [
    { key: 'speed', h: 0.42, label: t('Velocità') },
    { key: 'pedals', h: 0.2, label: t('Gas / freno') },
    { key: 'gear', h: 0.14, label: t('Marcia') },
    { key: 'delta', h: 0.24, label: 'Delta' },
  ];
  const avail = h - T - B - 6 * (bands.length - 1);
  let y = T;
  for (const b of bands) { b.y = y; b.hh = avail * b.h; y += b.hh + 6; }
  const X = (d) => L + (d / len) * pw;

  // griglia e settori
  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  for (const b of bands) { ctx.strokeRect(L + 0.5, b.y + 0.5, pw, b.hh); }
  ctx.setLineDash([3, 4]);
  for (const sd of [sess.sector2LapDistanceStart, sess.sector3LapDistanceStart]) {
    if (!sd) continue;
    ctx.beginPath(); ctx.moveTo(X(sd), T); ctx.lineTo(X(sd), h - B); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.fillStyle = ink3;
  for (const b of bands) ctx.fillText(b.label, 4, b.y + 12);
  ctx.textAlign = 'center';
  ['S1', 'S2', 'S3'].forEach((s, k) => {
    const a = [0, sess.sector2LapDistanceStart, sess.sector3LapDistanceStart, len];
    ctx.fillText(s, X((a[k] + a[k + 1]) / 2), h - 5);
  });
  ctx.textAlign = 'left';

  const refPts = ref.trace?.pts || [];
  const maxV = Math.max(340, ...cur.map((p) => p.v), ...refPts.map((p) => p.v));
  const plot = (pts, band, fn, color, width = 1.5) => {
    if (pts.length < 2) return;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath();
    let started = false;
    for (const p of pts) {
      const v = fn(p);
      if (v == null) { started = false; continue; }
      const yy = band.y + band.hh - clamp(v, 0, 1) * band.hh;
      if (!started) { ctx.moveTo(X(p.d), yy); started = true; } else ctx.lineTo(X(p.d), yy);
    }
    ctx.stroke();
  };
  const [bS, bP, bG, bD] = bands;
  const refColor = css('--ink-3');
  // riferimento
  plot(refPts, bS, (p) => p.v / maxV, refColor, 1.2);
  plot(refPts, bP, (p) => p.th, 'rgba(61,220,132,0.35)', 1.2);
  plot(refPts, bP, (p) => p.br, 'rgba(255,90,82,0.35)', 1.2);
  plot(refPts, bG, (p) => p.g / 8, refColor, 1.2);
  // giro corrente
  const team = teamOf(i).color;
  plot(cur, bS, (p) => p.v / maxV, team, 2);
  plot(cur, bP, (p) => p.th, css('--throttle'), 1.6);
  plot(cur, bP, (p) => p.br, css('--brake'), 1.6);
  plot(cur, bG, (p) => p.g / 8, ink, 1.6);

  // asse velocità
  ctx.fillStyle = ink3;
  ctx.textAlign = 'right';
  for (const v of [100, 200, 300]) {
    const yy = bS.y + bS.hh - (v / maxV) * bS.hh;
    ctx.fillText(String(v), L - 4, yy + 4);
    ctx.strokeStyle = 'rgba(67,76,88,0.5)';
    ctx.beginPath(); ctx.moveTo(L, yy + 0.5); ctx.lineTo(L + pw, yy + 0.5); ctx.stroke();
  }
  ctx.textAlign = 'left';

  // delta
  let range = 1;
  const deltas = [];
  if (ref.trace) {
    for (const p of cur) {
      const rt = timeAtDistance(ref.trace, p.d);
      if (rt != null) deltas.push({ d: p.d, v: (p.t - rt) / 1000 });
    }
    range = Math.max(0.5, Math.min(5, Math.max(...deltas.map((x) => Math.abs(x.v)), 0) * 1.2));
  }
  const zeroY = bD.y + bD.hh / 2;
  ctx.strokeStyle = css('--line-2');
  ctx.beginPath(); ctx.moveTo(L, zeroY + 0.5); ctx.lineTo(L + pw, zeroY + 0.5); ctx.stroke();
  ctx.fillStyle = ink3;
  ctx.textAlign = 'right';
  ctx.fillText(`+${range.toFixed(1)}`, L - 4, bD.y + 11);
  ctx.fillText(`−${range.toFixed(1)}`, L - 4, bD.y + bD.hh - 2);
  ctx.textAlign = 'left';
  if (deltas.length > 1) {
    ctx.lineWidth = 1.8;
    for (let k = 1; k < deltas.length; k++) {
      const a = deltas[k - 1], b = deltas[k];
      ctx.strokeStyle = b.v <= 0 ? css('--green') : css('--bad');
      ctx.beginPath();
      ctx.moveTo(X(a.d), zeroY - (clamp(a.v, -range, range) / range) * (bD.hh / 2));
      ctx.lineTo(X(b.d), zeroY - (clamp(b.v, -range, range) / range) * (bD.hh / 2));
      ctx.stroke();
    }
  }
  if (!ref.trace) {
    ctx.fillStyle = ink3;
    ctx.fillText(t('Serve un giro completo come riferimento'), L + 8, zeroY - 4);
  }

  // legenda
  ctx.textAlign = 'right';
  ctx.fillStyle = team;
  ctx.fillText(`${t('Giro {n}', { n: tr.cur.lap })}${tr.cur.invalid ? ` (${t('invalidato')})` : ''}`, L + pw - 4, bS.y + 12);
  ctx.fillStyle = refColor;
  ctx.fillText(ref.trace ? `${ref.label}: ${lapTime(ref.trace.time)}` : `${ref.label}: ${t('non ancora disponibile')}`, L + pw - 4, bS.y + 25);
  ctx.textAlign = 'left';

  // lettura al passaggio del mouse
  if (hoverX != null && hoverX > L && hoverX < L + pw) {
    const d = ((hoverX - L) / pw) * len;
    const near = (pts) => pts.reduce((best, p) => (Math.abs(p.d - d) < Math.abs((best?.d ?? Infinity) - d) ? p : best), null);
    const c = near(cur), r = near(refPts);
    ctx.strokeStyle = css('--ink-2');
    ctx.beginPath(); ctx.moveTo(hoverX + 0.5, T); ctx.lineTo(hoverX + 0.5, h - B); ctx.stroke();
    const lines = [`${Math.round(d)} m`];
    if (c && Math.abs(c.d - d) < 40) lines.push(t('Ora {v} km/h · G {g} · gas {th}% · freno {br}%', { v: c.v, g: c.g, th: (c.th * 100).toFixed(0), br: (c.br * 100).toFixed(0) }));
    if (r && Math.abs(r.d - d) < 40) lines.push(t('Rif. {v} km/h · G {g} · gas {th}% · freno {br}%', { v: r.v, g: r.g, th: (r.th * 100).toFixed(0), br: (r.br * 100).toFixed(0) }));
    const dl = deltas.length ? near(deltas) : null;
    if (dl && Math.abs(dl.d - d) < 40) lines.push(`Delta ${delta(dl.v)}`);
    const bw = Math.max(...lines.map((s) => ctx.measureText(s).width)) + 14;
    const bx = hoverX + bw + 10 > w ? hoverX - bw - 6 : hoverX + 6;
    ctx.fillStyle = 'rgba(26,31,38,0.92)';
    ctx.fillRect(bx, T + 4, bw, lines.length * 15 + 8);
    ctx.fillStyle = ink;
    lines.forEach((s, k) => ctx.fillText(s, bx + 7, T + 18 + k * 15));
  }
}

// ---------------------------------------------------------------- giri
export function renderLaps() {
  const i = focusIdx();
  const h = S.histories[i];
  const el = $('[data-body="laps"]');
  if (!h || !h.lapHistoryData.length) { setHTML(el, `<div class="empty">${t('La cronologia dei giri arriva dal gioco circa una volta al secondo per ogni vettura.')}</div>`); return; }
  const bests = sessionBests();
  const pbs = bestSectors(i);
  const pbLap = h.bestLapTimeLapNum > 0 ? h.lapHistoryData[h.bestLapTimeLapNum - 1]?.lapTimeInMS : 0;
  const stintFor = (lapNum) => h.tyreStintsHistoryData.find((s) => s.endLap === 255 || lapNum <= s.endLap);
  const cls = (v, pb, sb) => (!v ? '' : sb && v <= sb ? 't-purple' : pb && v <= pb ? 't-green' : '');
  const rows = h.lapHistoryData.map((lap, k) => {
    const n = k + 1;
    const valid = lap.lapValidBitFlags & 0x01;
    const st = stintFor(n);
    const c = st ? compound(st.tyreVisualCompound) : null;
    const isCurrent = !lap.lapTimeInMS;
    const diff = lap.lapTimeInMS && pbLap ? lap.lapTimeInMS - pbLap : null;
    return `<tr class="${!valid && !isCurrent ? 'invalid' : ''}">
      <td>${n}${isCurrent ? ` <span class="muted">${t('in corso')}</span>` : ''}</td>
      <td class="r ${lap.lapTimeInMS && lap.lapTimeInMS === bests.lap ? 't-purple' : lap.lapTimeInMS === pbLap ? 't-green' : ''}">${lapTime(lap.lapTimeInMS)}</td>
      <td class="r ${cls(lap.sector1TimeInMS, pbs[0], bests.sec[0])}">${sectorTime(lap.sector1TimeInMS)}</td>
      <td class="r ${cls(lap.sector2TimeInMS, pbs[1], bests.sec[1])}">${sectorTime(lap.sector2TimeInMS)}</td>
      <td class="r ${cls(lap.sector3TimeInMS, pbs[2], bests.sec[2])}">${sectorTime(lap.sector3TimeInMS)}</td>
      <td class="r">${diff == null ? '' : diff === 0 ? `<span class="t-green">${t('best')}</span>` : `+${(diff / 1000).toFixed(3)}`}</td>
      <td>${c ? `<span style="color:${c.color}">●</span> ${t(c.name)}` : ''}</td>
    </tr>`;
  }).reverse();
  setHTML(el, `<table class="grid-table"><thead><tr><th>${t('Giro')}</th><th class="r">${t('Tempo')}</th><th class="r">S1</th><th class="r">S2</th><th class="r">S3</th><th class="r">${t('Dal best')}</th><th>${t('Gomma')}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`);
}

// ---------------------------------------------------------------- grafico posizioni
export function drawChart() {
  const canvas = $('#chartCanvas');
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const lp = S.p[15];
  const cars = activeCars();
  ctx.font = '500 11px "Barlow Semi Condensed", sans-serif';
  if (!lp || !lp.laps?.length || !cars.length) {
    ctx.fillStyle = css('--ink-3');
    ctx.textAlign = 'center';
    ctx.fillText(t('Il grafico delle posizioni compare dopo il primo giro di gara'), w / 2, h / 2);
    ctx.textAlign = 'left';
    return;
  }
  const laps = lp.laps.filter(Boolean);
  const n = cars.length;
  const L = 34, Rp = 70, T = 12, B = 22;
  const X = (k) => L + (laps.length > 1 ? (k / (laps.length - 1)) * (w - L - Rp) : 0);
  const Y = (pos) => T + ((pos - 1) / Math.max(1, n - 1)) * (h - T - B);
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  for (let p = 1; p <= n; p++) {
    ctx.beginPath(); ctx.moveTo(L, Y(p) + 0.5); ctx.lineTo(w - Rp, Y(p) + 0.5); ctx.stroke();
    if (p === 1 || p % 5 === 0) ctx.fillText(String(p), 8, Y(p) + 4);
  }
  const step = Math.ceil(laps.length / 12);
  ctx.textAlign = 'center';
  laps.forEach((_, k) => { if (k % step === 0) ctx.fillText(k === 0 ? t('Griglia') : `${k}`, X(k), h - 6); });
  ctx.textAlign = 'left';
  const focus = focusIdx();
  const order = cars.filter((c) => c !== focus).concat(cars.includes(focus) ? [focus] : []);
  for (const c of order) {
    const isF = c === focus;
    ctx.strokeStyle = teamOf(c).color;
    ctx.globalAlpha = isF ? 1 : 0.55;
    ctx.lineWidth = isF ? 3 : 1.4;
    ctx.beginPath();
    let started = false, lastK = 0, lastPos = 0;
    laps.forEach((row, k) => {
      const pos = row[c];
      if (!pos) return;
      if (!started) { ctx.moveTo(X(k), Y(pos)); started = true; } else ctx.lineTo(X(k), Y(pos));
      lastK = k; lastPos = pos;
    });
    ctx.stroke();
    ctx.globalAlpha = 1;
    if (lastPos) {
      ctx.fillStyle = isF ? css('--ink') : teamOf(c).color;
      ctx.font = `${isF ? 700 : 500} 11px "Barlow Semi Condensed", sans-serif`;
      ctx.fillText(surname(driverName(c)).slice(0, 10), X(lastK) + 6, Y(lastPos) + 4);
    }
  }
}

// ---------------------------------------------------------------- set gomme
export function renderTyreSets() {
  const i = focusIdx();
  const ts = S.tyreSets[i];
  const el = $('[data-body="tyresets"]');
  if (!ts) { setHTML(el, `<div class="empty">${t('Nessun dato sui set di gomme per questa vettura. Per gli altri giocatori online servono i dati pubblici.')}</div>`); return; }
  const rows = ts.tyreSetData.filter((s) => s.visualTyreCompound).map((s, k) => {
    const c = compound(s.visualTyreCompound);
    return `<tr class="${s.fitted ? 'fitted' : ''}">
      <td><span style="color:${c.color}">●</span> ${t(c.name)} <span class="muted">${t(ACTUAL_COMPOUNDS[s.actualTyreCompound] ?? '')}</span>${s.fitted ? ` <span class="badge">${t('montata')}</span>` : ''}</td>
      <td class="r">${s.wear}%</td>
      <td class="r">${s.lifeSpan}/${s.usableLife}</td>
      <td class="r">${s.lapDeltaTime ? `${s.lapDeltaTime > 0 ? '+' : '−'}${(Math.abs(s.lapDeltaTime) / 1000).toFixed(3)}` : '–'}</td>
      <td>${s.available ? t('Sì') : `<span class="muted">${t('No')}</span>`}</td>
      <td class="muted">${t(SESSION_TYPES[s.recommendedSession] ?? '')}</td>
    </tr>`;
  });
  setHTML(el, `<table class="grid-table"><thead><tr><th>${t('Set')}</th><th class="r">${t('Usura')}</th><th class="r">${t('Vita residua (giri)')}</th><th class="r">${t('Delta sul giro')}</th><th>${t('Disponibile')}</th><th>${t('Consigliato per')}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`);
}

// ---------------------------------------------------------------- assetto
export function renderSetup() {
  const i = focusIdx();
  const s = setupOf(i);
  const sess = session();
  const el = $('[data-body="setup"]');
  const kv = (pairs) => `<div class="kv">${pairs.map(([k, v]) => `<div><span>${t(k)}</span><b>${v}</b></div>`).join('')}</div>`;
  let html = '';
  if (s && (s.frontWing || s.rearWing)) {
    html += `<div class="kv-title">${t('Assetto')}</div>` + kv([
      ['Ala anteriore', s.frontWing + (i === S.header?.playerCarIndex && S.p[5]?.nextFrontWingValue ? ` → ${t('{n} al pit', { n: fixed(S.p[5].nextFrontWingValue, 0) })}` : '')],
      ['Ala posteriore', s.rearWing], ['Differenziale in trazione', `${s.onThrottle}%`], ['Differenziale in rilascio', `${s.offThrottle}%`],
      ['Campanatura ant.', `${fixed(s.frontCamber, 2)}°`], ['Campanatura post.', `${fixed(s.rearCamber, 2)}°`],
      ['Convergenza ant.', `${fixed(s.frontToe, 2)}°`], ['Convergenza post.', `${fixed(s.rearToe, 2)}°`],
      ['Sospensione ant.', s.frontSuspension], ['Sospensione post.', s.rearSuspension],
      ['Barra antirollio ant.', s.frontAntiRollBar], ['Barra antirollio post.', s.rearAntiRollBar],
      ['Altezza ant.', s.frontSuspensionHeight], ['Altezza post.', s.rearSuspensionHeight],
      ['Pressione freni', `${s.brakePressure}%`], ['Ripartizione freni', `${s.brakeBias}%`], ['Freno motore', `${s.engineBraking}%`],
      ['Pressione ant. sx/dx', `${fixed(s.frontLeftTyrePressure, 1)} / ${fixed(s.frontRightTyrePressure, 1)} psi`],
      ['Pressione post. sx/dx', `${fixed(s.rearLeftTyrePressure, 1)} / ${fixed(s.rearRightTyrePressure, 1)} psi`],
      ['Zavorra', s.ballast], ['Carburante caricato', `${fixed(s.fuelLoad, 1)} kg`],
    ]);
  } else {
    html += `<div class="empty">${t('Assetto non disponibile: in multiplayer il gioco invia solo quello della tua vettura.')}</div>`;
  }
  if (sess) {
    const on = (v) => (v ? t('Sì') : t('No'));
    html += `<div class="kv-title">${t('Aiuti e regole della sessione')}</div>` + kv([
      ['Cambio', t(['', 'Manuale', 'Manuale + suggerito', 'Automatico'][sess.gearboxAssist] ?? sess.gearboxAssist)],
      ['Aiuto frenata', t(['No', 'Basso', 'Medio', 'Alto'][sess.brakingAssist] ?? sess.brakingAssist)],
      ['Sterzo assistito', on(sess.steeringAssist)], ['Controllo trazione', sess.tractionControlAssist != null ? t(['No', 'Medio', 'Pieno'][sess.tractionControlAssist]) : '–'],
      ['ABS', sess.antiLockBrakesAssist != null ? on(sess.antiLockBrakesAssist) : '–'], ['Traiettoria ideale', t(['No', 'Solo curve', 'Completa'][sess.dynamicRacingLine])],
      ['ERS assistito', on(sess.ERSAssist)], ['Pit assistito', on(sess.pitAssist)],
      ['Danni', t(['No', 'Ridotti', 'Standard', 'Simulazione'][sess.carDamage])], ['Safety car', t(['No', 'Ridotta', 'Standard', 'Aumentata'][sess.safetyCar])],
      ['Difficoltà IA', sess.aiDifficulty], ['Limite velocità box', `${sess.pitSpeedLimit} km/h`],
      ['Tempo di reazione al via', sess.startReactionTime ? `${fixed(sess.startReactionTime, 3)} s` : '–'],
      ['Stato aero attiva', sess.activeAeroTrackStatus != null ? (sess.activeAeroTrackStatus ? t('Parziale') : t('Completa')) : '–'],
    ]);
  }
  setHTML(el, html);
}

// ---------------------------------------------------------------- risultati
export function renderResults() {
  const fc = S.p[8];
  const el = $('[data-body="results"]');
  if (!fc) { setHTML(el, `<div class="empty">${t('La classifica finale arriva dal gioco al termine della gara.')}</div>`); return; }
  const rows = fc.classificationData.map((r, i) => ({ ...r, i })).filter((r) => r.position > 0).sort((a, b) => a.position - b.position).map((r) => {
    const stints = r.tyreStintsVisual.slice(0, r.numTyreStints).map((v) => { const c = compound(v); return `<span style="color:${c.color}" title="${t(c.name)}">${c.short}</span>`; }).join(' ');
    return `<tr><td>${r.position}</td><td><span style="color:${teamOf(r.i).color}">▍</span>${esc(driverName(r.i))}</td>
      <td class="r">${r.numLaps}</td><td class="r">${r.gridPosition}</td><td class="r">${lapTime(r.bestLapTimeInMS)}</td>
      <td class="r">${r.totalRaceTime ? lapTime(r.totalRaceTime * 1000) : '–'}${r.penaltiesTime ? ` <span class="t-bad">+${r.penaltiesTime}s</span>` : ''}</td>
      <td class="r">${r.numPitStops}</td><td>${stints}</td><td class="r">${r.points}</td>
      <td class="muted">${t(RESULT_STATUS[r.resultStatus] ?? '')}${r.resultReason > 2 ? ` · ${t(RETIREMENT_REASONS[r.resultReason])}` : ''}</td></tr>`;
  });
  setHTML(el, `<table class="grid-table"><thead><tr><th>${t('Pos')}</th><th>${t('Pilota')}</th><th class="r">${t('Giri')}</th><th class="r">${t('Griglia')}</th><th class="r">${t('Migliore')}</th><th class="r">${t('Tempo totale')}</th><th class="r">${t('Soste')}</th><th>${t('Gomme')}</th><th class="r">${t('Punti')}</th><th>${t('Stato')}</th></tr></thead><tbody>${rows.join('')}</tbody></table>`);
}

// ---------------------------------------------------------------- diagnostica
export function renderDebug() {
  const st = S.stats;
  const el = $('[data-body="debug"]');
  if (!st) { setHTML(el, `<div class="empty">${t('Nessuna statistica.')}</div>`); return; }
  const ids = Object.keys(st.byId).map(Number).sort((a, b) => a - b);
  const totalRate = ids.reduce((a, k) => a + (st.byId[k].rate || 0), 0);
  const kv = [
    ['Formato UDP', st.format ?? '–'], ['Versione gioco', st.gameVersion ?? '–'], ['Sorgente', st.source ?? '–'],
    ['Pacchetti ricevuti', st.totalPackets.toLocaleString(loc())], ['Pacchetti al secondo', totalRate.toFixed(0)],
    ['Dati ricevuti', `${(st.bytes / 1e6).toFixed(1)} MB`], ['Errori di decodifica', st.errors],
    ['Indirizzi di questo computer', (S.info?.addresses || []).join(', ') || '–'], ['Porta UDP', S.info?.udpPort ?? '–'],
  ];
  const rows = ids.map((k) => {
    const b = st.byId[k];
    return `<tr><td>${k}</td><td>${PACKET_NAMES[k] ?? b.name}</td><td class="r">${b.count.toLocaleString(loc())}</td><td class="r">${(b.rate || 0).toFixed(1)}</td><td class="r">${b.size}</td></tr>`;
  }).join('');
  const err = st.lastError ? `<div class="empty t-bad">${t('Ultimo errore: {msg} ({n} byte)', { msg: esc(st.lastError.message), n: st.lastError.size })}</div>` : '';
  // dinamica del mio pilota (Motion Ex): ruote in ordine ant. sx, ant. dx, post. sx, post. dx
  const mx = S.p[13], mo = S.p[0]?.carMotionData?.[S.header?.playerCarIndex ?? 0];
  const w4 = (a, f = (x) => x.toFixed(2)) => (a ? [a[2], a[3], a[0], a[1]].map(f).join(' / ') : '–');
  const dyn = mx ? [
    ['Slittamento ruote', w4(mx.wheelSlipRatio)], ['Angolo di deriva (rad)', w4(mx.wheelSlipAngle, (x) => x.toFixed(3))],
    ['Carico verticale (N)', w4(mx.wheelVertForce, (x) => Math.round(x))], ['Forza laterale (N)', w4(mx.wheelLatForce, (x) => Math.round(x))],
    ['Forza longitudinale (N)', w4(mx.wheelLongForce, (x) => Math.round(x))], ['Sospensioni (posizione)', w4(mx.suspensionPosition, (x) => x.toFixed(1))],
    ['Velocità sospensioni', w4(mx.suspensionVelocity, (x) => x.toFixed(0))], ['Campanatura (°)', w4(mx.wheelCamber, (x) => ((x * 180) / Math.PI).toFixed(2))],
    ['Guadagno di campanatura (°)', w4(mx.wheelCamberGain, (x) => ((x * 180) / Math.PI).toFixed(2))], ['Velocità ruote (m/s)', w4(mx.wheelSpeed, (x) => x.toFixed(1))],
    ['Altezza da terra ant./post. (mm)', `${(mx.frontAeroHeight * 1000).toFixed(0)} / ${(mx.rearAeroHeight * 1000).toFixed(0)}`],
    ['Rollio ant./post. (°)', `${((mx.frontRollAngle * 180) / Math.PI).toFixed(2)} / ${((mx.rearRollAngle * 180) / Math.PI).toFixed(2)}`],
    ['Imbardata/beccheggio telaio (°)', `${((mx.chassisYaw * 180) / Math.PI).toFixed(2)} / ${((mx.chassisPitch * 180) / Math.PI).toFixed(2)}`],
    ['Angolo ruote anteriori (°)', ((mx.frontWheelsAngle * 180) / Math.PI).toFixed(1)], ['Baricentro da terra (m)', mx.heightOfCOGAboveGround.toFixed(3)],
    ['Velocità locale X/Y/Z (m/s)', `${mx.localVelocityX.toFixed(1)} / ${mx.localVelocityY.toFixed(1)} / ${mx.localVelocityZ.toFixed(1)}`],
    ['Velocità angolare X/Y/Z (rad/s)', `${mx.angularVelocityX.toFixed(2)} / ${mx.angularVelocityY.toFixed(2)} / ${mx.angularVelocityZ.toFixed(2)}`],
  ] : [];
  if (mo) dyn.push(['Beccheggio/rollio (°)', `${((mo.pitch * 180) / Math.PI).toFixed(2)} / ${((mo.roll * 180) / Math.PI).toFixed(2)}`], ['Velocità nel mondo (m/s)', Math.hypot(mo.worldVelocityX, mo.worldVelocityY, mo.worldVelocityZ).toFixed(1)]);
  setHTML(el, `<div class="kv">${kv.map(([k, v]) => `<div><span>${t(k)}</span><b>${esc(v)}</b></div>`).join('')}</div>${err}
    ${dyn.length ? `<div class="kv-title">${t('Dinamica della vettura (dal vivo)')}</div><div class="kv">${dyn.map(([k, v]) => `<div><span>${t(k)}</span><b>${esc(String(v))}</b></div>`).join('')}</div>` : ''}
    <table class="grid-table"><thead><tr><th>ID</th><th>${t('Pacchetto')}</th><th class="r">${t('Ricevuti')}</th><th class="r">${t('Al secondo')}</th><th class="r">${t('Byte')}</th></tr></thead><tbody>${rows}</tbody></table>`);
}
