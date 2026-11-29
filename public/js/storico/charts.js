// Disegno su canvas per lo Storico: sagoma del tracciato, energia per giro,
// grafici del giro sulla distanza (sincronizzati) e mappa con le due traiettorie.

import { fitCanvas, css, store } from '../ui/dom.js';
import { clamp } from '../format.js';
import { t } from '../shared/i18n.js';

const FONT = '"Barlow Semi Condensed", "Arial Narrow", sans-serif';

// ---------------------------------------------------------------- orientamento mappa (condiviso con la dashboard)
export function mapView() {
  return { rot: Number(store('pw.mapRot') || 0), mirror: store('pw.mapMirror') === '1' };
}
export function setMapView(v) {
  store('pw.mapRot', String(v.rot));
  store('pw.mapMirror', v.mirror ? '1' : '0');
}
function rotator(view) {
  const r = (view.rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return (x, z) => { const dx = view.mirror ? -x : x; return [dx * c - z * s, dx * s + z * c]; };
}

// Sagoma SVG del tracciato per le schede dei weekend
export function outlineSVG(outline, W = 120, H = 84) {
  if (!outline?.length) return '';
  const tf = rotator(mapView());
  const pts = outline.map(([x, z]) => tf(x, z));
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = 6, s = Math.min((W - pad * 2) / (maxX - minX || 1), (H - pad * 2) / (maxY - minY || 1));
  const ox = (W - (maxX - minX) * s) / 2, oy = (H - (maxY - minY) * s) / 2;
  const d = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${(ox + (x - minX) * s).toFixed(1)} ${(oy + (y - minY) * s).toFixed(1)}`).join('') + 'Z';
  return `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}"><path d="${d}" fill="none" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/></svg>`;
}

// ---------------------------------------------------------------- energia giro per giro
export function drawEnergyLaps(cv, laps, hover) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const L = 34, R = 8, T = 10, B = 20;
  const pw = w - L - R, ph = h - T - B;
  const n = laps.length;
  const maxJ = Math.max(4e6, ...laps.map((l) => Math.max(l.deployedJ || 0, l.harvestedJ || 0, l.harvestLimitJ || 0, l.ersStart || 0))) * 1.05;
  const Y = (j) => T + ph - (j / maxJ) * ph;
  const slot = pw / Math.max(1, n);
  const bw = Math.max(2, Math.min(14, slot * 0.36));
  ctx.font = `500 11px ${FONT}`;
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  ctx.textAlign = 'right';
  for (let mj = 0; mj <= maxJ / 1e6; mj++) {
    const y = Math.round(Y(mj * 1e6)) + 0.5;
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(L + pw, y); ctx.stroke();
    ctx.fillText(String(mj), L - 6, y + 4);
  }
  ctx.textAlign = 'center';
  const every = Math.ceil(n / Math.max(1, Math.floor(pw / 26)));
  laps.forEach((l, k) => {
    const cx = L + slot * (k + 0.5);
    if (hover === k) { ctx.fillStyle = 'rgba(232,236,241,0.06)'; ctx.fillRect(L + slot * k, T, slot, ph); }
    ctx.globalAlpha = l.pit ? 0.45 : 1;
    ctx.fillStyle = css('--ers');
    ctx.fillRect(cx - bw - 1, Y(l.deployedJ || 0), bw, T + ph - Y(l.deployedJ || 0));
    ctx.fillStyle = css('--info');
    ctx.fillRect(cx + 1, Y(l.harvestedJ || 0), bw, T + ph - Y(l.harvestedJ || 0));
    ctx.globalAlpha = 1;
    if (l.harvestLimitJ) {
      ctx.strokeStyle = css('--ink-2');
      ctx.setLineDash([2, 2]);
      ctx.beginPath(); ctx.moveTo(cx - 1, Math.round(Y(l.harvestLimitJ)) + 0.5); ctx.lineTo(cx + bw + 3, Math.round(Y(l.harvestLimitJ)) + 0.5); ctx.stroke();
      ctx.setLineDash([]);
    }
    if (k % every === 0 || hover === k) { ctx.fillStyle = hover === k ? css('--ink') : css('--ink-3'); ctx.fillText(`${l.lap}${l.pit ? '·B' : ''}`, cx, h - 5); }
  });
  // carica a inizio giro
  ctx.strokeStyle = css('--ink');
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  laps.forEach((l, k) => { const x = L + slot * (k + 0.5), y = Y(l.ersStart || 0); if (k) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
  ctx.stroke();
  ctx.fillStyle = css('--ink');
  laps.forEach((l, k) => { ctx.beginPath(); ctx.arc(L + slot * (k + 0.5), Y(l.ersStart || 0), hover === k ? 3.5 : 2, 0, Math.PI * 2); ctx.fill(); });
  ctx.lineWidth = 1;
  ctx.textAlign = 'left';
  return (px) => (px < L || px > L + pw ? null : clamp(Math.floor((px - L) / slot), 0, n - 1));
}

// ---------------------------------------------------------------- dati di un giro
// Normalizza le colonne della traccia: distanza crescente, valori numerici.
export function prepTrace(pts) {
  const d = pts?.d || [];
  const idx = [];
  let last = -Infinity;
  for (let i = 0; i < d.length; i++) if (Number.isFinite(d[i]) && d[i] > last) { idx.push(i); last = d[i]; }
  const col = (k) => { const a = pts?.[k]; return a && a.length === d.length ? idx.map((i) => a[i]) : null; };
  const L = { n: idx.length, d: idx.map((i) => d[i]) };
  for (const k of ['t', 'v', 'th', 'br', 'g', 'st', 'x', 'z', 'e', 'ed', 'eh']) L[k] = col(k);
  L.hasXZ = !!(L.x && L.z && L.x.some((v) => v != null));
  L.hasE = !!(L.e && L.e.some((v) => v > 0));
  return L;
}
export function idxAt(L, d) {
  let lo = 0, hi = L.n - 1;
  if (!L.n || d <= L.d[0]) return 0;
  if (d >= L.d[hi]) return hi;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (L.d[m] <= d) lo = m; else hi = m; }
  return lo;
}
export function valAt(L, key, d) {
  const a = L[key];
  if (!a || !L.n) return null;
  const i = idxAt(L, d);
  if (key === 'g' || i >= L.n - 1) return a[i];
  const j = i + 1, f = clamp((d - L.d[i]) / (L.d[j] - L.d[i] || 1), 0, 1);
  if (a[i] == null || a[j] == null) return a[i] ?? a[j];
  return a[i] + (a[j] - a[i]) * f;
}
// delta tempo di A rispetto a B lungo la distanza di A (s; positivo = A più lento)
export function deltaSeries(A, B) {
  if (!A.t || !B.t) return null;
  const end = Math.min(A.d[A.n - 1], B.d[B.n - 1]);
  const d = [], v = [];
  for (let i = 0; i < A.n; i++) {
    if (A.d[i] > end) break;
    const tb = valAt(B, 't', A.d[i]);
    if (tb == null || A.t[i] == null) continue;
    d.push(A.d[i]); v.push((A.t[i] - tb) / 1000);
  }
  return { n: d.length, d, v };
}

// ---------------------------------------------------------------- grafici sulla distanza
const BANDS = [
  { key: 'v', label: 'Velocità', h: 0.3 },
  { key: 'ped', label: 'Gas / freno', h: 0.15 },
  { key: 'st', label: 'Sterzo', h: 0.1 },
  { key: 'g', label: 'Marcia', h: 0.1 },
  { key: 'e', label: 'Batteria', h: 0.13 },
  { key: 'dl', label: 'Delta', h: 0.17 },
];
export const CH = { L: 50, R: 12, T: 22, B: 22, GAP: 8 };

export function chartLayout(w, h, hasE) {
  const bands = BANDS.filter((b) => hasE || b.key !== 'e').map((b) => ({ ...b }));
  const tot = bands.reduce((a, b) => a + b.h, 0);
  const avail = h - CH.T - CH.B - CH.GAP * (bands.length - 1);
  let y = CH.T;
  for (const b of bands) { b.y = y; b.hh = (avail * b.h) / tot; y += b.hh + CH.GAP; }
  return { bands, pw: w - CH.L - CH.R };
}

// S = { A, B, delta, x0, x1, corners, sectors, colA, colB }
export function drawLapChart(cv, S, cursor, selection) {
  const { ctx, w, h } = fitCanvas(cv);
  const hasE = S.A.hasE || S.B?.hasE;
  const key = `${w}x${h}|${S.x0}|${S.x1}|${S.version}`;
  if (!cv._base || cv._baseKey !== key) {
    const off = document.createElement('canvas');
    const dpr = window.devicePixelRatio || 1;
    off.width = Math.round(w * dpr); off.height = Math.round(h * dpr);
    const o = off.getContext('2d');
    o.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawBase(o, w, h, S, hasE);
    cv._base = off; cv._baseKey = key;
  }
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.drawImage(cv._base, 0, 0);
  ctx.restore();
  const { bands, pw } = chartLayout(w, h, hasE);
  const X = (d) => CH.L + ((d - S.x0) / (S.x1 - S.x0)) * pw;
  if (selection) {
    ctx.fillStyle = 'rgba(108,180,255,0.14)';
    const a = Math.min(selection[0], selection[1]), b = Math.max(selection[0], selection[1]);
    ctx.fillRect(a, CH.T, b - a, h - CH.T - CH.B);
  }
  if (cursor == null || cursor < S.x0 || cursor > S.x1) return;
  const x = Math.round(X(cursor)) + 0.5;
  ctx.strokeStyle = css('--ink-2');
  ctx.lineWidth = 1;
  ctx.beginPath(); ctx.moveTo(x, CH.T - 4); ctx.lineTo(x, h - CH.B); ctx.stroke();
  // punti sulle curve
  const dot = (band, val, color, hollow) => {
    if (val == null) return;
    ctx.beginPath(); ctx.arc(x, val, 3.5, 0, Math.PI * 2);
    if (hollow) { ctx.strokeStyle = color; ctx.lineWidth = 1.5; ctx.stroke(); } else { ctx.fillStyle = color; ctx.fill(); }
  };
  const yOf = bandScales(bands, S);
  for (const b of bands) {
    const f = yOf[b.key];
    if (!f) continue;
    for (const [L, col, hollow] of [[S.B, S.colB, true], [S.A, S.colA, false]]) {
      if (!L) continue;
      if (b.key === 'ped') { dot(b, f(valAt(L, 'th', cursor)), css('--throttle'), hollow); dot(b, f(valAt(L, 'br', cursor)), css('--brake'), hollow); }
      else if (b.key === 'dl') { if (L === S.A && S.delta?.n) dot(b, f(seriesAt(S.delta, cursor)), css('--ink'), false); }
      else { const v = valAt(L, b.key, cursor); dot(b, v == null ? null : f(v), col, hollow); }
    }
  }
  // distanza sul cursore
  ctx.font = `600 11px ${FONT}`;
  const lbl = `${Math.round(cursor)} m`;
  const tw = ctx.measureText(lbl).width + 10;
  const bx = clamp(x - tw / 2, CH.L, w - CH.R - tw);
  ctx.fillStyle = css('--ink');
  ctx.fillRect(bx, h - CH.B + 3, tw, 16);
  ctx.fillStyle = css('--bg');
  ctx.textAlign = 'center';
  ctx.fillText(lbl, bx + tw / 2, h - CH.B + 15);
  ctx.textAlign = 'left';
}

export function seriesAt(s, d) {
  if (!s?.n) return null;
  let lo = 0, hi = s.n - 1;
  if (d <= s.d[0]) return s.v[0];
  if (d >= s.d[hi]) return s.v[hi];
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (s.d[m] <= d) lo = m; else hi = m; }
  const f = (d - s.d[lo]) / (s.d[hi] - s.d[lo] || 1);
  return s.v[lo] + (s.v[hi] - s.v[lo]) * f;
}

// funzioni valore → y per ciascuna banda (calcolate dai dati, uguali per base e cursore)
function bandScales(bands, S) {
  const out = {};
  const inRange = (L, k) => { const r = []; if (!L?.[k]) return r; for (let i = 0; i < L.n; i++) if (L.d[i] >= S.x0 && L.d[i] <= S.x1 && L[k][i] != null) r.push(L[k][i]); return r; };
  for (const b of bands) {
    const y0 = b.y + b.hh, hh = b.hh;
    if (b.key === 'v') {
      const vs = [...inRange(S.A, 'v'), ...inRange(S.B, 'v')];
      const zoomed = S.x1 - S.x0 < (S.len || Infinity) * 0.6;
      const lo = zoomed && vs.length ? Math.max(0, Math.floor((Math.min(...vs) - 15) / 50) * 50) : 0;
      const hi = vs.length ? Math.ceil((Math.max(...vs) + 5) / 50) * 50 : 350;
      b.lo = lo; b.hi = hi;
      out.v = (v) => y0 - ((v - lo) / (hi - lo || 1)) * hh;
    } else if (b.key === 'ped') out.ped = (v) => (v == null ? null : y0 - 2 - clamp(v, 0, 1) * (hh - 4));
    else if (b.key === 'st') out.st = (v) => (v == null ? null : b.y + hh / 2 - clamp(v, -1, 1) * (hh / 2 - 2));
    else if (b.key === 'g') out.g = (v) => (v == null ? null : y0 - 2 - (clamp(v, 0, 8) / 8) * (hh - 4));
    else if (b.key === 'e') {
      const es = [...inRange(S.A, 'e'), ...inRange(S.B, 'e')].filter((v) => v > 0);
      const hi = Math.max(4, Math.ceil(Math.max(0, ...es) / 1e6));
      b.hi = hi;
      out.e = (v) => (v == null ? null : y0 - clamp(v / 1e6 / hi, 0, 1) * hh); // v in J
    } else if (b.key === 'dl') {
      const r = [];
      if (S.delta) for (let i = 0; i < S.delta.n; i++) if (S.delta.d[i] >= S.x0 && S.delta.d[i] <= S.x1) r.push(Math.abs(S.delta.v[i]));
      const range = clamp(Math.max(0, ...r) * 1.15, 0.1, 20);
      b.range = range;
      out.dl = (v) => (v == null ? null : b.y + hh / 2 - clamp(v / range, -1, 1) * (hh / 2));
    }
  }
  return out;
}

function drawBase(ctx, w, h, S, hasE) {
  const { bands, pw } = chartLayout(w, h, hasE);
  const X = (d) => CH.L + ((d - S.x0) / (S.x1 - S.x0)) * pw;
  const line = css('--line'), ink3 = css('--ink-3'), ink2 = css('--ink-2');
  const yOf = bandScales(bands, S);
  ctx.font = `500 11px ${FONT}`;

  // zone delle curve
  for (const c of S.corners || []) {
    if (c.exit < S.x0 || c.entry > S.x1) continue;
    const a = Math.max(CH.L, X(c.entry)), b = Math.min(CH.L + pw, X(c.exit));
    ctx.fillStyle = c.sel ? 'rgba(108,180,255,0.10)' : 'rgba(232,236,241,0.035)';
    ctx.fillRect(a, CH.T, b - a, h - CH.T - CH.B);
  }
  // cornici e nomi delle bande
  ctx.strokeStyle = line;
  ctx.lineWidth = 1;
  for (const b of bands) ctx.strokeRect(CH.L + 0.5, Math.round(b.y) + 0.5, pw - 1, Math.round(b.hh));
  ctx.fillStyle = ink3;
  ctx.textAlign = 'left';
  for (const b of bands) { ctx.save(); ctx.translate(11, b.y + b.hh / 2); ctx.rotate(-Math.PI / 2); ctx.textAlign = 'center'; ctx.fillText(t(b.label), 0, 0); ctx.restore(); }

  // griglie e assi
  const hline = (y) => { ctx.beginPath(); ctx.moveTo(CH.L, Math.round(y) + 0.5); ctx.lineTo(CH.L + pw, Math.round(y) + 0.5); ctx.stroke(); };
  const ylab = (txt, y) => { ctx.fillText(txt, CH.L - 5, y + 4); };
  ctx.textAlign = 'right';
  ctx.strokeStyle = 'rgba(67,76,88,0.45)';
  for (const b of bands) {
    if (b.key === 'v') {
      const step = b.hi - b.lo > 200 ? 100 : 50;
      for (let v = Math.ceil(b.lo / step) * step; v <= b.hi; v += step) { const y = yOf.v(v); if (y > b.y + 6 && y < b.y + b.hh - 2) { hline(y); ylab(String(v), y); } }
    } else if (b.key === 'ped') { ylab('100', yOf.ped(1) + 3); ylab('0', yOf.ped(0) - 2); }
    else if (b.key === 'st') { hline(b.y + b.hh / 2); ylab(t('dx'), b.y + 9); ylab(t('sx'), b.y + b.hh - 5); }
    else if (b.key === 'g') { for (const g of [2, 4, 6, 8]) { const y = yOf.g(g); hline(y); ylab(String(g), y); } }
    else if (b.key === 'e') { for (let mj = 0; mj <= b.hi; mj += b.hi > 4 ? 2 : 1) { const y = yOf.e(mj * 1e6); if (y > b.y + 4) { hline(y); ylab(`${mj}`, y); } } }
    else if (b.key === 'dl') {
      ctx.strokeStyle = css('--line-2'); hline(b.y + b.hh / 2); ctx.strokeStyle = 'rgba(67,76,88,0.45)';
      ylab(`+${b.range.toFixed(b.range < 1 ? 2 : 1)}`, b.y + 8); ylab('0', b.y + b.hh / 2); ylab(`−${b.range.toFixed(b.range < 1 ? 2 : 1)}`, b.y + b.hh - 4);
    }
  }
  // asse distanza
  const span = S.x1 - S.x0;
  const step = [25, 50, 100, 200, 250, 500, 1000].find((s) => span / s <= Math.max(4, pw / 90)) || 1000;
  ctx.textAlign = 'center';
  ctx.fillStyle = ink3;
  for (let d = Math.ceil(S.x0 / step) * step; d <= S.x1; d += step) {
    const x = X(d);
    ctx.fillRect(Math.round(x), h - CH.B, 1, 4);
    ctx.fillText(d >= 1000 && step >= 500 ? `${(d / 1000).toFixed(1)} km` : `${d}`, x, h - CH.B + 15);
  }
  // settori
  ctx.strokeStyle = ink3;
  ctx.setLineDash([3, 4]);
  for (const sd of S.sectors || []) {
    if (sd == null || sd < S.x0 || sd > S.x1) continue;
    const x = Math.round(X(sd)) + 0.5;
    ctx.beginPath(); ctx.moveTo(x, CH.T); ctx.lineTo(x, h - CH.B); ctx.stroke();
  }
  ctx.setLineDash([]);
  ctx.textAlign = 'left';
  (S.sectors || []).forEach((sd, k) => { if (sd != null && sd >= S.x0 && sd <= S.x1) { ctx.fillStyle = ink3; ctx.fillText(`S${k + 2}`, X(sd) + 4, CH.T + 12); } });
  ctx.textAlign = 'center';
  // etichette delle curve sopra la velocità
  // etichette delle curve: quelle troppo vicine (chicane) vengono unite in un gruppo "4·5"
  ctx.font = `700 11px ${FONT}`;
  const vis = (S.corners || []).filter((c) => c.apex >= S.x0 && c.apex <= S.x1).sort((a, b) => a.apex - b.apex);
  const groups = [];
  for (const c of vis) {
    const g = groups[groups.length - 1];
    if (g && X(c.apex) - X(g[g.length - 1].apex) < ctx.measureText(g.map((k) => k.label).join('·')).width / 2 + 10) g.push(c);
    else groups.push([c]);
  }
  for (const g of groups) {
    const parts = g.map((c) => ({ t: c.label, col: c.color || ink2 }));
    const full = parts.map((p) => p.t).join('·');
    let x = (X(g[0].apex) + X(g[g.length - 1].apex)) / 2 - ctx.measureText(full).width / 2;
    ctx.textAlign = 'left';
    parts.forEach((p, k) => {
      if (k) { ctx.fillStyle = ink3; ctx.fillText('·', x, CH.T - 8); x += ctx.measureText('·').width; }
      ctx.fillStyle = p.col; ctx.fillText(p.t, x, CH.T - 8); x += ctx.measureText(p.t).width;
    });
    ctx.textAlign = 'center';
  }
  ctx.font = `500 11px ${FONT}`;

  // tracce: prima il riferimento, poi il giro
  ctx.save();
  ctx.beginPath(); ctx.rect(CH.L, 0, pw, h); ctx.clip();
  const plot = (L, key, f, color, width, step = false) => {
    if (!L?.[key]) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = 'round';
    ctx.beginPath();
    let on = false, py = 0;
    const i0 = Math.max(0, idxAt(L, S.x0) - 1), i1 = Math.min(L.n - 1, idxAt(L, S.x1) + 1);
    for (let i = i0; i <= i1; i++) {
      const raw = L[key][i];
      const y = raw == null ? null : f(raw);
      if (y == null) { on = false; continue; }
      const x = X(L.d[i]);
      if (!on) { ctx.moveTo(x, y); on = true; } else { if (step) ctx.lineTo(x, py); ctx.lineTo(x, y); }
      py = y;
    }
    ctx.stroke();
  };
  const fade = (hex, a) => hexA(hex, a);
  for (const [L, col, ref] of [[S.B, S.colB, true], [S.A, S.colA, false]]) {
    if (!L) continue;
    const wdt = ref ? 1.3 : 1.8;
    plot(L, 'v', yOf.v, col, ref ? 1.4 : 2);
    plot(L, 'th', yOf.ped, ref ? fade(css('--throttle'), 0.4) : css('--throttle'), wdt);
    plot(L, 'br', yOf.ped, ref ? fade(css('--brake'), 0.4) : css('--brake'), wdt);
    plot(L, 'st', yOf.st, col, wdt);
    plot(L, 'g', yOf.g, col, wdt, true);
    if (yOf.e && L.hasE) plot(L, 'e', (v) => yOf.e(v), ref ? fade(css('--ers'), 0.45) : css('--ers'), wdt);
  }
  // delta: verde dove guadagni, rosso dove perdi
  const D = S.delta;
  const dl = bands.find((b) => b.key === 'dl');
  if (D?.n > 1 && dl) {
    const zero = dl.y + dl.hh / 2;
    const green = css('--green'), red = css('--bad');
    ctx.lineWidth = 1.8;
    const i0 = Math.max(1, idxAt({ d: D.d, n: D.n }, S.x0)), i1 = Math.min(D.n - 1, idxAt({ d: D.d, n: D.n }, S.x1) + 1);
    for (let i = i0; i <= i1; i++) {
      ctx.strokeStyle = D.v[i] <= 0 ? green : red;
      ctx.beginPath(); ctx.moveTo(X(D.d[i - 1]), yOf.dl(D.v[i - 1])); ctx.lineTo(X(D.d[i]), yOf.dl(D.v[i])); ctx.stroke();
    }
    ctx.fillStyle = D.v[i1] <= 0 ? green : red;
    ctx.font = `700 12px ${FONT}`;
    ctx.textAlign = 'right';
    const last = D.v[i1];
    ctx.fillText(`${last >= 0 ? '+' : '−'}${Math.abs(last).toFixed(3)}`, CH.L + pw - 6, last >= 0 ? zero + 15 : zero - 6);
  } else if (dl) {
    ctx.fillStyle = ink3; ctx.textAlign = 'left';
    ctx.fillText(t('Delta non disponibile: manca il riferimento'), CH.L + 8, dl.y + dl.hh / 2 - 4);
  }
  ctx.restore();
  ctx.textAlign = 'left';
  ctx.lineWidth = 1;
}

export function hexA(color, a) {
  const m = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return color;
  const n = parseInt(m[1], 16);
  return `rgba(${n >> 16},${(n >> 8) & 255},${n & 255},${a})`;
}

// ---------------------------------------------------------------- mappa con le due traiettorie
// M = { A, B, x0, x1, full, corners, colA, colB, cursor }
export function drawLapMap(cv, M) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const base = M.A.hasXZ ? M.A : M.B?.hasXZ ? M.B : null;
  if (!base) {
    ctx.fillStyle = css('--ink-3'); ctx.font = `500 13px ${FONT}`; ctx.textAlign = 'center';
    ctx.fillText(t('Posizioni in pista non salvate per questo giro'), w / 2, h / 2);
    ctx.textAlign = 'left';
    return null;
  }
  const tf = rotator(mapView());
  const zoomed = !M.full;
  const pick = (L) => {
    const out = [];
    if (!L?.hasXZ) return out;
    for (let i = 0; i < L.n; i++) {
      if (L.x[i] == null || L.z[i] == null) continue;
      if (zoomed && (L.d[i] < M.x0 || L.d[i] > M.x1)) continue;
      out.push(i);
    }
    return out;
  };
  const ia = pick(M.A), ib = pick(M.B);
  const all = [...ia.map((i) => tf(M.A.x[i], M.A.z[i])), ...ib.map((i) => tf(M.B.x[i], M.B.z[i]))];
  if (all.length < 2) return null;
  const xs = all.map((p) => p[0]), ys = all.map((p) => p[1]);
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
  const pad = zoomed ? 34 : 30;
  const s = Math.min((w - pad * 2) / (maxX - minX || 1), (h - pad * 2) / (maxY - minY || 1));
  const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const P = (x, z) => { const [a, b] = tf(x, z); return [w / 2 + (a - cx) * s, h / 2 + (b - cy) * s]; };
  const path = (L, idx) => {
    ctx.beginPath();
    let on = false, pd = null;
    for (const i of idx) {
      const [x, y] = P(L.x[i], L.z[i]);
      if (!on || (pd != null && L.d[i] - pd > 60)) { ctx.moveTo(x, y); on = true; } else ctx.lineTo(x, y);
      pd = L.d[i];
    }
  };
  ctx.lineJoin = 'round'; ctx.lineCap = 'round';
  // corridoio della pista (dalla traccia completa, anche fuori zoom per dare contesto)
  const allBase = [];
  for (let i = 0; i < base.n; i++) if (base.x[i] != null) allBase.push(i);
  const corridor = Math.max(9, 13 * s);
  path(base, allBase);
  ctx.strokeStyle = css('--line-2'); ctx.lineWidth = corridor; ctx.stroke();
  ctx.strokeStyle = css('--panel-2'); ctx.lineWidth = Math.max(5, corridor - 4); ctx.stroke();
  // traguardo
  if (base.n > 3) {
    const [x1, y1] = P(base.x[0], base.z[0]), [x2, y2] = P(base.x[3], base.z[3]);
    const len = Math.hypot(x2 - x1, y2 - y1) || 1, nx = (-(y2 - y1) / len) * (corridor / 2 + 3), ny = ((x2 - x1) / len) * (corridor / 2 + 3);
    ctx.strokeStyle = css('--ink'); ctx.lineWidth = 3;
    ctx.beginPath(); ctx.moveTo(x1 - nx, y1 - ny); ctx.lineTo(x1 + nx, y1 + ny); ctx.stroke();
  }
  // traiettorie
  if (M.B?.hasXZ) { path(M.B, zoomed ? ib : allIdx(M.B)); ctx.strokeStyle = M.colB; ctx.lineWidth = zoomed ? 2 : 1.4; ctx.stroke(); }
  if (M.A.hasXZ) { path(M.A, zoomed ? ia : allIdx(M.A)); ctx.strokeStyle = M.colA; ctx.lineWidth = zoomed ? 2.6 : 1.8; ctx.stroke(); }

  // etichette delle curve, verso l'esterno
  const labels = [];
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  for (const c of M.corners || []) {
    if (zoomed && (c.apex < M.x0 || c.apex > M.x1)) continue;
    const at = (d) => { const x = valAt(base, 'x', d), z = valAt(base, 'z', d); return x == null || z == null ? null : P(x, z); };
    const pA = at(c.apex - 45), pB = at(c.apex), pC = at(c.apex + 45);
    if (!pB) continue;
    const [x1, y1] = pB;
    // lato esterno della curva: lontano dal punto medio della corda (che sta all'interno)
    let nx = 0, ny = 0;
    if (pA && pC) { nx = x1 - (pA[0] + pC[0]) / 2; ny = y1 - (pA[1] + pC[1]) / 2; }
    let len = Math.hypot(nx, ny);
    if (len < 0.5) { nx = x1 - w / 2; ny = y1 - h / 2; len = Math.hypot(nx, ny) || 1; }
    nx /= len; ny /= len;
    const off = corridor / 2 + 12;
    const lx = clamp(x1 + nx * off, 12, w - 12), ly = clamp(y1 + ny * off, 12, h - 12);
    const r = c.label.length > 2 ? 11 : 9.5;
    ctx.fillStyle = c.sel ? css('--ink') : css('--panel');
    ctx.beginPath(); ctx.arc(lx, ly, r, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 2; ctx.strokeStyle = c.color || css('--ink-3'); ctx.stroke();
    ctx.fillStyle = c.sel ? css('--bg') : c.color || css('--ink-2');
    ctx.font = `700 ${c.label.length > 2 ? 9 : 10.5}px ${FONT}`;
    ctx.fillText(c.label, lx, ly + 0.5);
    labels.push({ n: c.n, x: lx, y: ly });
  }
  ctx.textBaseline = 'alphabetic';

  // cursore
  if (M.cursor != null) {
    for (const [L, col, hollow] of [[M.B, M.colB, true], [M.A, M.colA, false]]) {
      if (!L?.hasXZ) continue;
      const x = valAt(L, 'x', M.cursor), z = valAt(L, 'z', M.cursor);
      if (x == null || z == null) continue;
      const [px, py] = P(x, z);
      ctx.beginPath(); ctx.arc(px, py, hollow ? 7 : 5.5, 0, Math.PI * 2);
      if (hollow) { ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.stroke(); }
      else { ctx.fillStyle = col; ctx.fill(); ctx.strokeStyle = css('--bg'); ctx.lineWidth = 1.5; ctx.stroke(); }
    }
  }
  ctx.textAlign = 'left';
  // punti proiettati per il passaggio del mouse
  const hitIdx = M.A.hasXZ ? (zoomed ? ia : allIdx(M.A)) : [];
  const proj = hitIdx.map((i) => [...P(M.A.x[i], M.A.z[i]), M.A.d[i]]);
  return {
    labels,
    nearest(px, py) {
      let best = null, bd = 28 * 28;
      for (const [x, y, d] of proj) { const q = (x - px) ** 2 + (y - py) ** 2; if (q < bd) { bd = q; best = d; } }
      return best;
    },
  };
}
const allIdx = (L) => { const r = []; for (let i = 0; i < L.n; i++) if (L.x[i] != null && L.z[i] != null) r.push(i); return r; };
