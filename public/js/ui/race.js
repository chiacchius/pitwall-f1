// Scheda "Gara": passo giro per giro (colore della mescola, box e safety car) e distacchi da chi è davanti e dietro.
// Dati dal motore di strategia (S.strategy.pace, S.strategy.gaps) per il mio pilota.

import { S } from '../store.js';
import { compound } from '../shared/constants.js';
import { lapTime } from '../format.js';
import { $, fitCanvas, css, setHTML } from './dom.js';
import { t } from '../shared/i18n.js';

const FONT = '500 11px "Barlow Semi Condensed", sans-serif';

export function renderRace() {
  const snap = S.strategy;
  const pace = (snap?.pace || []).filter((p) => p.t > 0);
  const info = $('#raceInfo');
  if (!pace.length) {
    setHTML(info, `<div class="empty">${t('Il passo compare dopo il primo giro completo.')}</div>`);
    clear($('#paceCanvas'));
    clear($('#gapCanvas'));
    return;
  }
  const clean = pace.filter((p) => !p.pit && !p.sc && p.valid);
  const best = clean.length ? Math.min(...clean.map((p) => p.t)) : null;
  const last5 = clean.slice(-5);
  const avg = last5.length ? last5.reduce((a, p) => a + p.t, 0) / last5.length : null;
  const m = snap.analysis?.models?.[snap.analysis?.cur?.compound];
  setHTML(info, `<div class="race-facts">
    <span>${t('Migliore')} <b>${best ? lapTime(best * 1000) : '–'}</b></span>
    <span>${t('Media ultimi 5')} <b>${avg ? lapTime(avg * 1000) : '–'}</b></span>
    ${m ? `<span>${t('Degrado {name}', { name: m.name })} <b>${t('{n} s/giro', { n: m.deg.toFixed(3) })}</b> <small>(${m.degFrom})</small></span>` : ''}
    ${snap.analysis?.pitLoss ? `<span>${t('Perdita al pit')} <b>${snap.analysis.pitLoss.s.toFixed(1)} s</b></span>` : ''}
  </div>`);
  drawPace(pace);
  drawGaps(snap.gaps || []);
}

function clear(cv) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
}

// Tempi sul giro: asse Y limitato ai giri utili (box e safety car fuori scala, segnati in basso)
function drawPace(pace) {
  const { ctx, w, h } = fitCanvas($('#paceCanvas'));
  ctx.clearRect(0, 0, w, h);
  ctx.font = FONT;
  const L = 52, R = 10, T = 16, B = 20;
  const useful = pace.filter((p) => !p.pit && !p.sc);
  const ts = (useful.length ? useful : pace).map((p) => p.t);
  let lo = Math.min(...ts), hi = Math.max(...ts);
  const med = ts.slice().sort((a, b) => a - b)[ts.length >> 1];
  hi = Math.min(hi, med * 1.04);
  if (hi - lo < 0.6) { lo -= 0.3; hi += 0.3; }
  const l0 = pace[0].lap, l1 = pace.at(-1).lap;
  const X = (lap) => L + (l1 > l0 ? ((lap - l0) / (l1 - l0)) * (w - L - R) : (w - L - R) / 2);
  const Y = (t) => T + ((Math.min(t, hi) - lo) / (hi - lo)) * (h - T - B);
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  for (let k = 0; k <= 4; k++) {
    const t = lo + ((hi - lo) * k) / 4;
    ctx.beginPath(); ctx.moveTo(L, Y(t) + 0.5); ctx.lineTo(w - R, Y(t) + 0.5); ctx.stroke();
    ctx.fillText(lapTime(t * 1000), 4, Y(t) + 4);
  }
  ctx.textAlign = 'center';
  const step = Math.max(1, Math.ceil((l1 - l0 + 1) / 14));
  for (const p of pace) if ((p.lap - l0) % step === 0) ctx.fillText(String(p.lap), X(p.lap), h - 5);
  ctx.textAlign = 'left';
  ctx.fillText(t('Tempo sul giro'), L, 11);
  // linea del passo (solo giri utili) e punti colorati per mescola
  ctx.strokeStyle = css('--ink-3');
  ctx.lineWidth = 1;
  ctx.beginPath();
  let on = false;
  for (const p of pace) {
    if (p.pit || p.sc) { on = false; continue; }
    if (!on) { ctx.moveTo(X(p.lap), Y(p.t)); on = true; } else ctx.lineTo(X(p.lap), Y(p.t));
  }
  ctx.stroke();
  for (const p of pace) {
    const x = X(p.lap);
    if (p.pit || p.sc) {
      ctx.fillStyle = p.pit ? css('--info') : css('--warn');
      ctx.fillRect(x - 6, h - B - 12, 12, 12);
      ctx.fillStyle = css('--bg');
      ctx.font = '700 9px "Barlow Semi Condensed", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(p.pit ? 'P' : 'SC', x, h - B - 3);
      ctx.textAlign = 'left';
      ctx.font = FONT;
      continue;
    }
    ctx.fillStyle = compound(p.compound).color;
    ctx.globalAlpha = p.valid ? 1 : 0.4;
    ctx.beginPath(); ctx.arc(x, Y(p.t), 3.5, 0, Math.PI * 2); ctx.fill();
    ctx.globalAlpha = 1;
  }
}

// Distacchi: davanti (sopra lo zero) e dietro (sotto), con la zona di 1 s per l'overtake
function drawGaps(gaps) {
  const { ctx, w, h } = fitCanvas($('#gapCanvas'));
  ctx.clearRect(0, 0, w, h);
  ctx.font = FONT;
  const pts = gaps.filter((g) => g.ahead != null || g.behind != null);
  if (pts.length < 2) {
    ctx.fillStyle = css('--ink-3');
    ctx.textAlign = 'center';
    ctx.fillText(t('I distacchi giro per giro compaiono in gara dopo un paio di giri'), w / 2, h / 2);
    ctx.textAlign = 'left';
    return;
  }
  const L = 52, R = 10, T = 16, B = 20;
  const max = Math.min(10, Math.max(2, ...pts.flatMap((g) => [g.ahead ?? 0, g.behind ?? 0])));
  const l0 = pts[0].lap, l1 = pts.at(-1).lap;
  const X = (lap) => L + ((lap - l0) / Math.max(1, l1 - l0)) * (w - L - R);
  const mid = T + (h - T - B) / 2;
  const Y = (v) => mid - (Math.min(v, max) / max) * ((h - T - B) / 2);
  ctx.fillStyle = 'rgba(255, 181, 71, 0.10)';
  ctx.fillRect(L, Y(1), w - L - R, Y(-1) - Y(1));
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  for (const v of [max, 1, 0, -1, -max]) {
    ctx.beginPath(); ctx.moveTo(L, Y(v) + 0.5); ctx.lineTo(w - R, Y(v) + 0.5); ctx.stroke();
    if (Math.abs(v) !== 1 || Y(-1) - Y(1) > 30) ctx.fillText(`${v > 0 ? '+' : ''}${v.toFixed(v % 1 ? 1 : 0)} s`, 6, Y(v) + 4);
  }
  ctx.fillText(t('Davanti'), L + 4, T + 10);
  ctx.fillText(t('Dietro'), L + 4, h - B - 4);
  const line = (key, sgn, color) => {
    ctx.strokeStyle = color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    let on = false;
    for (const g of pts) {
      if (g[key] == null) { on = false; continue; }
      const y = Y(sgn * g[key]);
      if (!on) { ctx.moveTo(X(g.lap), y); on = true; } else ctx.lineTo(X(g.lap), y);
    }
    ctx.stroke();
  };
  line('ahead', 1, css('--info'));
  line('behind', -1, css('--bad'));
  ctx.textAlign = 'center';
  const step = Math.max(1, Math.ceil((l1 - l0 + 1) / 14));
  for (const g of pts) if ((g.lap - l0) % step === 0) ctx.fillText(String(g.lap), X(g.lap), h - 5);
  ctx.textAlign = 'left';
}
