// Scheda "Curve": report di sessione curva per curva e dettaglio di una curva
// (traiettoria, velocità, pedali, sterzo e misure contro il più veloce).

import { S, focusIdx, playerIdx, teamOf } from '../store.js';
import { $, fitCanvas, css, setHTML, store } from './dom.js';
import { esc } from '../format.js';
import { engineerLog } from './engineer.js';
import { t } from '../shared/i18n.js';

let selected = null; // numero della curva selezionata
let which = 'last'; // 'last' (ultimo giro) | 'best' (mio miglior passaggio)
let detail = null; // dati della curva selezionata
let detailKey = '';
let lastFetch = 0;
let focusData = null; // analisi di una vettura diversa dal mio pilota
let asked = null; // domanda inviata all'ingegnere da questa scheda
let changed = () => {};

const fmtD = (s) => (s == null ? '–' : `${s >= 0 ? '+' : '−'}${Math.abs(s).toFixed(2)}`);
const cls = (s) => (s == null ? '' : s < 0.03 ? 't-green' : s < 0.1 ? 't-yellow' : 't-bad');

export function initCorners(onChange) {
  changed = onChange;
  const body = $('[data-body="corners"]');
  body.addEventListener('click', (e) => {
    const row = e.target.closest('tr[data-corner]');
    if (row) { select(Number(row.dataset.corner)); onChange(); return; }
    const w = e.target.closest('[data-which]');
    if (w) { which = w.dataset.which; detailKey = ''; onChange(); return; }
    if (e.target.closest('#askCorner') && selected) {
      const c = S.coach?.corners?.find((x) => x.n === selected);
      asked = t('Come miglioro la curva {n}?', { n: `${c?.label ?? selected}${c?.name ? ` (${c.name})` : ''}` });
      fetch('/api/engineer/ask', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: asked }) });
      onChange();
    }
  });
  body.addEventListener('keydown', (e) => {
    const row = e.target.closest('tr[data-corner]');
    if (row && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); select(Number(row.dataset.corner)); onChange(); }
  });
}

export function select(n) {
  selected = n;
  detailKey = '';
}

export const selectedCorner = () => selected;

function coachFor() {
  const car = focusIdx();
  if (car === playerIdx() || car === S.coach?.car) return S.coach;
  // altra vettura seguita: chiedo la sua analisi al server (al massimo ogni 2 s)
  if (Date.now() - lastFetch > 2000) {
    lastFetch = Date.now();
    fetch(`/api/coach?car=${car}`).then((r) => r.json()).then((d) => { focusData = d; changed(); }).catch(() => {});
  }
  return focusData?.car === car ? focusData : null;
}

async function loadDetail(car) {
  const key = `${car}:${selected}:${which}:${S.coach?.analysis?.lap ?? ''}`;
  if (key === detailKey) return;
  detailKey = key;
  try {
    const r = await fetch(`/api/coach/corner?car=${car}&n=${selected}&which=${which}`);
    detail = r.ok ? await r.json() : null;
  } catch { detail = null; }
  changed();
}

export function renderCorners() {
  const el = $('[data-body="corners"]');
  const C = coachFor();
  if (!C?.corners) {
    setHTML(el, `<div class="empty">${t('Le curve vengono riconosciute dopo il primo giro pulito di una qualsiasi vettura. Poi, a ogni tuo giro, qui trovi dove perdi tempo e perché.')}</div>`);
    return;
  }
  const rep = C.report;
  const an = C.analysis;
  const rows = rep?.rows || [];
  const lastByN = new Map((an?.rows || []).map((r) => [r.n, r]));
  if (selected == null || !rows.some((r) => r.n === selected)) {
    const worst = [...rows].filter((r) => r.lastDelta != null || r.bestDelta != null).sort((a, b) => (b.lastDelta ?? b.bestDelta) - (a.lastDelta ?? a.bestDelta))[0];
    selected = worst?.n ?? rows[0]?.n ?? null;
  }
  const sorted = [...rows].sort((a, b) => (b.lastDelta ?? b.bestDelta ?? -9) - (a.lastDelta ?? a.bestDelta ?? -9));
  const table = sorted.map((r) => {
    const last = lastByN.get(r.n);
    const issues = (last?.findings || []).slice(0, 2).map((f) => f.short).join(' · ');
    return `<tr data-corner="${r.n}" tabindex="0" class="${r.n === selected ? 'sel' : ''}">
      <td><b>${esc(r.label ?? r.n)}</b> <span class="muted">${r.dir ? (r.dir === 'sinistra' ? t('sx') : t('dx')) : ''}${r.sector ? ` · S${r.sector}` : ''}</span>${r.name ? `<small class="cname">${esc(r.name)}</small>` : ''}</td>
      <td class="r ${r.fastest && r.lastDelta != null && r.lastDelta < 0.03 ? 't-purple' : cls(r.lastDelta)}">${r.fastest && (r.lastDelta ?? 0) < 0.03 ? t('migliore') : fmtD(r.lastDelta)}</td>
      <td class="r ${cls(r.bestDelta)}">${r.fastest ? '–' : fmtD(r.bestDelta)}</td>
      <td class="r muted">${r.spread != null ? `±${(r.spread / 1000).toFixed(2)}` : '–'}</td>
      <td>${esc(r.sessionBest?.name ?? '–')}</td>
      <td class="issues">${esc(issues)}</td>
    </tr>`;
  }).join('');
  const summary = rep ? `<p class="corners-sum">${an ? `${t('Giro {n}', { n: an.lap })}${an.valid ? '' : ` (${t('non valido')})`}: ${t('perdi <b>{s} s</b> nelle curve.', { s: an.lost.toFixed(2) })} ` : ''}${rep.laps ? t('In {n} giri validi il tuo potenziale è <b>{s} s</b>.', { n: rep.laps, s: rep.potential.toFixed(2) }) : ''} <span class="muted">${t('Riferimento: il più veloce in ogni curva della sessione. Numerazione ufficiale del circuito quando disponibile.')}</span></p>` : '';

  const car = C.car ?? focusIdx();
  if (selected != null) loadDetail(car);
  setHTML(el, `<div class="corners">
    <div class="corners-list">${summary}
      <table class="grid-table corners-table"><thead><tr><th>${t('Curva')}</th><th class="r" title="${t('Ultimo giro contro il più veloce')}">${t('Ultimo')}</th><th class="r" title="${t('Il tuo miglior passaggio contro il più veloce')}">${t('Tuo best')}</th><th class="r" title="${t('Quanto varia il tuo tempo in questa curva')}">${t('Costanza')}</th><th>${t('Più veloce')}</th><th>${t('Cosa cambiare')}</th></tr></thead><tbody>${table}</tbody></table>
    </div>
    <div class="corner-detail">${detailHTML(car)}</div>
  </div>`);
  drawDetail(car);
}

function detailHTML(car) {
  const d = detail;
  if (!d || d.corner?.n !== selected) return `<div class="empty">${t('Seleziona una curva.')}</div>`;
  const c = d.corner;
  const head = d.fastest ? t('sei il più veloce qui') : d.delta != null ? t('perdi {s} s su {name}', { s: d.delta.toFixed(2), name: esc(d.ref?.name ?? '') }) : t('nessun confronto disponibile');
  const m = d.mine?.metrics, f = d.ref?.metrics;
  const val = (x, u = '') => (x == null ? '–' : `${Math.round(x)}${u}`);
  const sec = (ms) => (ms == null ? '–' : `${(ms / 1000).toFixed(2)} s`);
  const rows = m && f ? [
    ['Inizio frenata', val(m.brakeD, ' m'), val(f.brakeD, ' m'), m.brakeD != null && f.brakeD != null ? `${Math.round(Math.abs(f.brakeD - m.brakeD))} m ${f.brakeD - m.brakeD >= 0 ? t('prima') : t('dopo')}` : ''],
    ['Freno massimo', val(m.brakePeak, '%'), val(f.brakePeak, '%'), ''],
    ['Freno mentre sterzi', sec(m.trailMs), sec(f.trailMs), ''],
    ['Velocità minima', val(m.minV, ' km/h'), val(f.minV, ' km/h'), `${m.minV - f.minV >= 0 ? '+' : ''}${m.minV - f.minV} km/h`],
    ['Gas pieno', val(m.throttleD, ' m'), val(f.throttleD, ' m'), m.throttleD != null && f.throttleD != null ? `${Math.round(Math.abs(m.throttleD - f.throttleD))} m ${m.throttleD - f.throttleD > 0 ? t('dopo') : t('prima')}` : ''],
    ['Velocità in uscita', val(m.exitV, ' km/h'), val(f.exitV, ' km/h'), `${m.exitV - f.exitV >= 0 ? '+' : ''}${m.exitV - f.exitV} km/h`],
    ['Marcia più bassa', m.minGear ? `${m.minGear}ª` : '–', f.minGear ? `${f.minGear}ª` : '–', ''],
    ['Correzioni di sterzo', val(m.corrections), val(f.corrections), ''],
    ['Controsterzo', sec(m.counterMs), sec(f.counterMs), ''],
    ['Senza pedali', sec(m.coastMs), sec(f.coastMs), ''],
    ['Cordolo in entrata', sec(m.kerbInMs), sec(f.kerbInMs), ''],
    ['Cordolo in uscita', sec(m.kerbOutMs), sec(f.kerbOutMs), ''],
    ['Fuori pista', m.offMs ? `${sec(m.offMs)} ${t(m.offPhase ?? '')}` : sec(m.offMs), sec(f.offMs), ''],
    // bloccaggi e pattinamento: il gioco li invia solo per la tua vettura
    ...(m.lockMs != null ? [['Bloccaggi in frenata', m.lockMs ? `${sec(m.lockMs)}${m.lockWheel ? ` · ${t(m.lockWheel)}` : ''}` : t('nessuno'), '–', ''], ['Pattinamento in uscita', m.spinMs ? sec(m.spinMs) : t('nessuno'), '–', '']] : []),
  ] : [];
  if (d.line) {
    const ln = (x) => (x == null ? '–' : `${Math.abs(x).toFixed(1)} m ${x >= 0 ? t('più interno') : t('più largo')}`);
    rows.push(['Traiettoria: inserimento', ln(d.line.in), '', ''], ['Traiettoria: corda', ln(d.line.apex), '', ''], ['Traiettoria: uscita', ln(d.line.out), '', '']);
  }
  const log = asked ? engineerLog().filter((x) => x.question === asked).at(-1) : null;
  const answer = asked ? `<p class="corner-answer">${log ? (log.answer ? esc(log.answer) : `<span class="t-bad">${esc(log.error || '')}</span>`) : t('L\'ingegnere sta pensando…')}</p>` : '';
  return `<div class="cd-head">
      <h3>${t('Curva {n}', { n: esc(c.label ?? c.n) })}${c.name ? ` · ${esc(c.name)}` : ''}${c.dir ? ` <small>${t(c.dir === 'sinistra' ? 'a sinistra' : c.dir === 'destra' ? 'a destra' : `a ${c.dir}`)}${c.sector ? `, ${t('settore {n}', { n: c.sector })}` : ''}</small>` : ''}</h3>
      <span class="${d.fastest ? 't-purple' : cls(d.delta)}">${head}</span>
      <div class="seg" role="group" aria-label="${t('Quale passaggio')}">
        <button type="button" data-which="last" aria-pressed="${which === 'last'}">${t('Ultimo giro')}</button>
        <button type="button" data-which="best" aria-pressed="${which === 'best'}">${t('Mio migliore')}</button>
      </div>
    </div>
    ${d.findings?.length ? `<ul class="advice">${d.findings.map((x) => `<li>${esc(x.text.charAt(0).toUpperCase() + x.text.slice(1))}</li>`).join('')}</ul>` : ''}
    <div class="cd-grid">
      <figure><canvas id="cdLine" aria-label="${t('Traiettoria a confronto')}"></canvas><figcaption><i class="sw me" style="background:${teamOf(car).color}"></i>${t('Tu')} <i class="sw ref"></i>${esc(d.ref?.name ?? t('Riferimento'))} · ${t('▼ frenata ● punto più lento ▲ gas pieno')}</figcaption></figure>
      <figure><canvas id="cdTrace" aria-label="${t('Velocità, pedali e sterzo a confronto')}"></canvas></figure>
    </div>
    <table class="grid-table cd-metrics"><thead><tr><th></th><th class="r">${t('Tu')}</th><th class="r">${esc(d.ref?.name ?? t('Più veloce'))}</th><th class="r">${t('Differenza')}</th></tr></thead>
      <tbody>${rows.map(([k, a, b, x]) => `<tr><td>${t(k)}</td><td class="r">${a}</td><td class="r">${b}</td><td class="r">${x}</td></tr>`).join('')}</tbody></table>
    <div class="cd-ask"><button class="btn" type="button" id="askCorner">${t('Chiedi all\'ingegnere come migliorarla')}</button>${answer}</div>`;
}

function drawDetail(car) {
  const d = detail;
  if (!d || d.corner?.n !== selected) return;
  const lineCv = document.getElementById('cdLine');
  const traceCv = document.getElementById('cdTrace');
  const meColor = teamOf(car).color;
  const refColor = css('--ink-3');
  if (lineCv) drawLine(lineCv, d, meColor, refColor);
  if (traceCv) drawTrace(traceCv, d, meColor, refColor);
}

function drawLine(cv, d, meColor, refColor) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const c = d.corner;
  const inZone = (p) => p.x != null && p.d >= c.entry - 40 && p.d <= c.exit + 30;
  const mine = (d.mine?.pts || []).filter(inZone), ref = (d.ref?.pts || []).filter(inZone);
  const all = [...mine, ...ref];
  if (all.length < 4) {
    ctx.fillStyle = css('--ink-3');
    ctx.font = '500 12px Barlow, sans-serif';
    ctx.fillText(t('Posizioni non disponibili'), 10, 20);
    return;
  }
  // stessa rotazione/specchiatura della mappa principale
  const rot = (Number(store('pw.mapRot') || 0) * Math.PI) / 180, mirror = store('pw.mapMirror') === '1';
  const cx = all.reduce((a, p) => a + p.x, 0) / all.length, cz = all.reduce((a, p) => a + p.z, 0) / all.length;
  const tf = (p) => { let dx = p.x - cx; const dz = p.z - cz; if (mirror) dx = -dx; return [dx * Math.cos(rot) - dz * Math.sin(rot), dx * Math.sin(rot) + dz * Math.cos(rot)]; };
  const pts = all.map(tf);
  const minX = Math.min(...pts.map((p) => p[0])), maxX = Math.max(...pts.map((p) => p[0]));
  const minY = Math.min(...pts.map((p) => p[1])), maxY = Math.max(...pts.map((p) => p[1]));
  const pad = 16, s = Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1));
  const X = (p) => { const [a, b] = tf(p); return [w / 2 + (a - (minX + maxX) / 2) * s, h / 2 + (b - (minY + maxY) / 2) * s]; };
  const path = (arr, color, width) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round'; ctx.beginPath();
    arr.forEach((p, i) => { const [x, y] = X(p); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.stroke();
  };
  // pista indicativa: corridoio attorno al riferimento
  ctx.globalAlpha = 0.5;
  path(ref, css('--line-2'), Math.max(6, 12 * s));
  ctx.globalAlpha = 1;
  path(ref, refColor, 2);
  path(mine, meColor, 2.5);
  const mark = (arr, dist, shape, color) => {
    if (dist == null) return;
    const p = arr.reduce((best, q) => (Math.abs(q.d - dist) < Math.abs((best?.d ?? Infinity) - dist) ? q : best), null);
    if (!p) return;
    const [x, y] = X(p);
    ctx.fillStyle = color;
    ctx.beginPath();
    if (shape === 'down') { ctx.moveTo(x - 5, y - 4); ctx.lineTo(x + 5, y - 4); ctx.lineTo(x, y + 4); }
    else if (shape === 'up') { ctx.moveTo(x - 5, y + 4); ctx.lineTo(x + 5, y + 4); ctx.lineTo(x, y - 4); }
    else ctx.arc(x, y, 4, 0, Math.PI * 2);
    ctx.fill();
  };
  for (const [arr, m, color] of [[ref, d.ref?.metrics, refColor], [mine, d.mine?.metrics, meColor]]) {
    if (!m) continue;
    mark(arr, m.brakeD, 'down', color);
    mark(arr, m.minD, 'dot', color);
    mark(arr, m.throttleD, 'up', color);
  }
}

function drawTrace(cv, d, meColor, refColor) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const c = d.corner;
  const mine = d.mine?.pts || [], ref = d.ref?.pts || [];
  const all = [...mine, ...ref];
  if (!all.length) return;
  const d0 = Math.min(...all.map((p) => p.d)), d1 = Math.max(...all.map((p) => p.d));
  const L = 40, R = 8, T = 6, B = 16;
  const bands = [{ h: 0.45, label: 'km/h' }, { h: 0.3, label: t('Pedali') }, { h: 0.25, label: t('Sterzo') }];
  let y = T;
  const avail = h - T - B - 8;
  for (const b of bands) { b.y = y; b.hh = avail * b.h; y += b.hh + 4; }
  const X = (dd) => L + ((dd - d0) / (d1 - d0 || 1)) * (w - L - R);
  ctx.font = '500 10px "Barlow Semi Condensed", sans-serif';
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  for (const b of bands) { ctx.strokeRect(L + 0.5, b.y + 0.5, w - L - R, b.hh); ctx.fillText(b.label, 2, b.y + 11); }
  ctx.setLineDash([3, 3]);
  for (const [dist, label] of [[c.entry, t('entrata')], [c.apex, t('corda')], [c.exit, t('uscita')]]) {
    const x = X(dist);
    ctx.beginPath(); ctx.moveTo(x, T); ctx.lineTo(x, h - B); ctx.stroke();
    ctx.fillText(label, x + 2, h - 4);
  }
  ctx.setLineDash([]);
  const vmin = Math.min(...all.map((p) => p.v)) - 10, vmax = Math.max(...all.map((p) => p.v)) + 5;
  const [bv, bp, bs] = bands;
  const plot = (arr, band, fn, color, width = 1.6) => {
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.beginPath();
    arr.forEach((p, i) => { const v = fn(p); const yy = band.y + band.hh - Math.max(0, Math.min(1, v)) * band.hh; if (i) ctx.lineTo(X(p.d), yy); else ctx.moveTo(X(p.d), yy); });
    ctx.stroke();
  };
  plot(ref, bv, (p) => (p.v - vmin) / (vmax - vmin), refColor, 1.4);
  plot(mine, bv, (p) => (p.v - vmin) / (vmax - vmin), meColor, 2);
  plot(ref, bp, (p) => p.th, 'rgba(61,220,132,0.4)', 1.3);
  plot(ref, bp, (p) => p.br, 'rgba(255,90,82,0.4)', 1.3);
  plot(mine, bp, (p) => p.th, css('--throttle'), 1.7);
  plot(mine, bp, (p) => p.br, css('--brake'), 1.7);
  plot(ref, bs, (p) => 0.5 + (p.st ?? 0) / 2, refColor, 1.3);
  plot(mine, bs, (p) => 0.5 + (p.st ?? 0) / 2, meColor, 1.7);
  ctx.fillStyle = css('--ink-3');
  ctx.textAlign = 'right';
  ctx.fillText(String(Math.round(vmax)), L - 3, bv.y + 10);
  ctx.fillText(String(Math.round(vmin)), L - 3, bv.y + bv.hh - 2);
  ctx.textAlign = 'left';
}
