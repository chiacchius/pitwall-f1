// Colonna laterale: mappa del tracciato, gomme, danni

import { S, session, focusIdx, activeCars, lapOf, motionOf, teamOf, telOf, statusOf, damageOf, participantOf, mapBounds } from '../store.js';
import { compound, ACTUAL_COMPOUNDS, WHEELS } from '../shared/constants.js';
import { tyreTempColor, brakeTempColor, wearColor, fixed, clamp } from '../format.js';
import { $, fitCanvas, css, setHTML, setText, store } from './dom.js';
import { select as selectCorner, selectedCorner } from './corners.js';
import { t } from '../shared/i18n.js';

let cornerLabels = []; // posizioni delle etichette delle curve sulla mappa (per il clic)

// ---------------------------------------------------------------- mappa
let rotation = Number(store('pw.mapRot') || 0);
let mirror = store('pw.mapMirror') === '1';

export function initMap() {
  const head = $('.map-panel .panel-head');
  const mk = (label, title, fn) => {
    const b = document.createElement('button');
    b.className = 'btn';
    b.type = 'button';
    b.textContent = label;
    b.title = title;
    b.style.padding = '3px 8px';
    b.addEventListener('click', fn);
    head.appendChild(b);
  };
  mk(t('Ruota'), t('Ruota la mappa di 90°'), () => { rotation = (rotation + 90) % 360; store('pw.mapRot', String(rotation)); });
  mk(t('Specchia'), t('Specchia la mappa'), () => { mirror = !mirror; store('pw.mapMirror', mirror ? '1' : '0'); });
  // clic su un numero di curva: apre la sua analisi nella scheda Curve
  $('#mapCanvas').addEventListener('click', (e) => {
    const hit = cornerLabels.find((l) => Math.hypot(l.x - e.offsetX, l.y - e.offsetY) < 14);
    if (!hit) return;
    selectCorner(hit.n);
    document.querySelector('[data-tab="corners"]')?.click();
  });
}

function projector(w, h) {
  const b = mapBounds();
  if (!b) return null;
  const pad = 18;
  const rot = (rotation * Math.PI) / 180;
  const cos = Math.cos(rot), sin = Math.sin(rot);
  const cxw = (b.minX + b.maxX) / 2, czw = (b.minZ + b.maxZ) / 2;
  const tf = (x, z) => {
    let dx = x - cxw, dz = z - czw;
    if (mirror) dx = -dx;
    return [dx * cos - dz * sin, dx * sin + dz * cos];
  };
  const corners = [[b.minX, b.minZ], [b.maxX, b.minZ], [b.minX, b.maxZ], [b.maxX, b.maxZ]].map(([x, z]) => tf(x, z));
  const spanX = Math.max(...corners.map((c) => c[0])) - Math.min(...corners.map((c) => c[0])) || 1;
  const spanY = Math.max(...corners.map((c) => c[1])) - Math.min(...corners.map((c) => c[1])) || 1;
  const s = Math.min((w - pad * 2) / spanX, (h - pad * 2) / spanY);
  return (x, z) => {
    const [a, c] = tf(x, z);
    return [w / 2 + a * s, h / 2 + c * s];
  };
}

function segmentPath(ctx, proj, fromFrac, toFrac, m) {
  const a = Math.floor(fromFrac * m.n), bEnd = Math.floor(toFrac * m.n);
  const end = bEnd < a ? bEnd + m.n : bEnd;
  let started = false;
  ctx.beginPath();
  for (let k = a; k <= end; k++) {
    const i = k % m.n;
    if (!m.has[i]) { started = false; continue; }
    const [x, y] = proj(m.x[i], m.z[i]);
    if (!started) { ctx.moveTo(x, y); started = true; } else ctx.lineTo(x, y);
  }
}

export function drawMap() {
  const canvas = $('#mapCanvas');
  const { ctx, w, h } = fitCanvas(canvas);
  ctx.clearRect(0, 0, w, h);
  const m = S.map;
  const sess = session();
  const proj = projector(w, h);
  if (!m || !proj) {
    ctx.fillStyle = css('--ink-3');
    ctx.font = '500 13px Barlow, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(t('La mappa si disegna mentre le vetture girano'), w / 2, h / 2);
    setText($('#mapNote'), '');
    return;
  }
  const coverage = m.filled / m.n;
  setText($('#mapNote'), coverage < 0.97 ? t('{n}% rilevato', { n: Math.round(coverage * 100) }) : '');

  // tracciato
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.strokeStyle = css('--line-2');
  ctx.lineWidth = 9;
  segmentPath(ctx, proj, 0, 0.9999, m);
  ctx.stroke();
  ctx.strokeStyle = css('--panel-2');
  ctx.lineWidth = 5;
  ctx.stroke();

  // zone aerodinamica attiva / DRS
  const zones = [...(sess?.activeAeroZonesFull || []), ...(sess?.drsZones || [])];
  ctx.strokeStyle = css('--aero');
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 5;
  for (const z of zones) { segmentPath(ctx, proj, z.zoneStart, z.zoneEnd, m); ctx.stroke(); }
  ctx.globalAlpha = 1;

  // settori di bandiera gialla
  const mz = sess?.marshalZones || [];
  ctx.strokeStyle = css('--yellow');
  ctx.lineWidth = 6;
  mz.forEach((z, k) => {
    if (z.zoneFlag !== 3) return;
    const next = mz[k + 1]?.zoneStart ?? 1;
    segmentPath(ctx, proj, z.zoneStart, next, m);
    ctx.stroke();
  });

  // traguardo e intertempi
  const tick = (frac, color, width) => {
    const i = Math.floor(frac * m.n) % m.n;
    const j = (i + 3) % m.n;
    if (!m.has[i] || !m.has[j]) return;
    const [x1, y1] = proj(m.x[i], m.z[i]);
    const [x2, y2] = proj(m.x[j], m.z[j]);
    const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * 9, ny = (dx / len) * 9;
    ctx.strokeStyle = color;
    ctx.lineWidth = width;
    ctx.beginPath(); ctx.moveTo(x1 - nx, y1 - ny); ctx.lineTo(x1 + nx, y1 + ny); ctx.stroke();
  };
  tick(0, css('--ink'), 3);
  if (sess?.trackLength) {
    tick(sess.sector2LapDistanceStart / sess.trackLength, css('--ink-3'), 2);
    tick(sess.sector3LapDistanceStart / sess.trackLength, css('--ink-3'), 2);
  }

  // curve riconosciute dal coach: numero colorato in base al tempo perso nell'ultimo giro
  cornerLabels = [];
  const coach = S.coach;
  if (coach?.corners && m.trackLen === coach.reference?.trackLen) {
    const rows = new Map((coach.analysis?.rows || []).map((r) => [r.n, r]));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    for (const c of coach.corners) {
      const r = rows.get(c.n);
      const lost = r?.delta;
      const color = r?.fastest && (lost ?? 0) < 0.03 ? css('--purple') : lost == null ? css('--ink-3') : lost >= 0.1 ? css('--bad') : lost >= 0.03 ? css('--warn') : css('--ok');
      if (lost != null && lost >= 0.1) { // evidenzia il tratto dove perdi di più
        ctx.strokeStyle = css('--bad'); ctx.globalAlpha = 0.45; ctx.lineWidth = 7;
        segmentPath(ctx, proj, c.entry / m.trackLen, c.exit / m.trackLen, m); ctx.stroke(); ctx.globalAlpha = 1;
      }
      const i = Math.floor(c.apex / m.trackLen * m.n) % m.n, j = (i + 4) % m.n;
      if (!m.has[i] || !m.has[j]) continue;
      const [x1, y1] = proj(m.x[i], m.z[i]);
      const [x2, y2] = proj(m.x[j], m.z[j]);
      const len = Math.hypot(x2 - x1, y2 - y1) || 1;
      let nx = -(y2 - y1) / len, ny = (x2 - x1) / len;
      // etichetta verso l'esterno della pista (lontano dal centro della mappa)
      if ((x1 + nx * 16 - w / 2) ** 2 + (y1 + ny * 16 - h / 2) ** 2 < (x1 - w / 2) ** 2 + (y1 - h / 2) ** 2) { nx = -nx; ny = -ny; }
      const lx = x1 + nx * 17, ly = y1 + ny * 17;
      const sel = selectedCorner() === c.n;
      ctx.fillStyle = sel ? css('--ink') : css('--panel');
      ctx.beginPath(); ctx.arc(lx, ly, 9, 0, Math.PI * 2); ctx.fill();
      ctx.lineWidth = 2; ctx.strokeStyle = color; ctx.stroke();
      ctx.fillStyle = sel ? css('--bg') : color;
      const text = String(c.label ?? c.n);
      ctx.font = `700 ${text.length > 2 ? 8 : 10}px "Barlow Semi Condensed", sans-serif`;
      ctx.fillText(text, lx, ly + 0.5);
      cornerLabels.push({ n: c.n, x: lx, y: ly });
    }
    ctx.textBaseline = 'alphabetic';
  }

  // vetture (la vettura seguita per ultima, sopra le altre)
  const focus = focusIdx();
  const cars = activeCars().filter((i) => i !== focus).reverse();
  if (lapOf(focus)) cars.push(focus);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const i of cars) {
    const mo = motionOf(i);
    const l = lapOf(i);
    if (!mo || !l || l.resultStatus > 3) continue;
    const [x, y] = proj(mo.worldPositionX, mo.worldPositionZ);
    const isF = i === focus;
    const r = isF ? 10 : 7.5;
    ctx.fillStyle = teamOf(i).color;
    ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = isF ? 2.5 : 1;
    ctx.strokeStyle = isF ? css('--ink') : css('--bg');
    ctx.stroke();
    ctx.fillStyle = '#11161C';
    ctx.font = `700 ${isF ? 11 : 9}px "Barlow Semi Condensed", sans-serif`;
    ctx.fillText(String(l.carPosition), x, y + 0.5);
  }
  ctx.textBaseline = 'alphabetic';
}

// ---------------------------------------------------------------- gomme
function tyreBox(w, tl, dmg, wet) {
  const surf = tl.tyresSurfaceTemperature[w];
  const inner = tl.tyresInnerTemperature[w];
  const wear = dmg ? dmg.tyresWear[w] : null;
  const blis = dmg?.tyreBlisters?.[w] ?? 0;
  return `<div class="tyre" style="--tc:${tyreTempColor(surf, wet)}">
    <div class="t1"><span class="surf" style="color:${tyreTempColor(surf, wet)}">${surf}<small>°C</small></span><span class="wear" style="color:${wear == null ? 'var(--ink-3)' : wearColor(wear)}">${wear == null ? '–' : `${wear.toFixed(0)}%`}</span></div>
    <div class="t2"><span>${t('Interna')} <b style="color:${tyreTempColor(inner, wet)}">${inner}°</b></span><span><b>${fixed(tl.tyresPressure[w], 1)}</b> psi</span></div>
    <div class="t2"><span>${t('Freno')} <b style="color:${brakeTempColor(tl.brakesTemperature[w])}">${tl.brakesTemperature[w]}°</b></span><span>${blis ? `Blister <b>${blis}%</b>` : `${WHEELS[w]}`}</span></div>
    <div class="wearbar"><i style="width:${wear == null ? 0 : clamp(wear, 0, 100)}%;background:${wear == null ? 'transparent' : wearColor(wear)}"></i></div>
  </div>`;
}

export function renderTyres() {
  const i = focusIdx();
  const tl = telOf(i), st = statusOf(i), dmg = damageOf(i);
  const el = $('#tyresPanel');
  if (!tl || !st) { setHTML(el, `<div class="empty">${t('Nessun dato gomme.')}</div>`); return; }
  const c = compound(st.visualTyreCompound);
  const wet = st.visualTyreCompound === 7 || st.visualTyreCompound === 8;
  const chassis = `<div class="chassis">
      <svg viewBox="0 0 40 94" aria-hidden="true">
        <rect x="16" y="4" width="8" height="18" rx="2" fill="var(--line-2)"/>
        <rect x="6" y="2" width="28" height="5" rx="1" fill="var(--line-2)"/>
        <rect x="12" y="20" width="16" height="58" rx="6" fill="var(--line-2)"/>
        <rect x="4" y="84" width="32" height="6" rx="1" fill="var(--line-2)"/>
      </svg>
      <div class="cmp" style="color:${c.color}">${t(c.name)}<small>${t(ACTUAL_COMPOUNDS[st.actualTyreCompound] ?? '')} · ${t('{n} giri', { n: st.tyresAgeLaps })}</small></div>
    </div>`;
  // ordine visivo: anteriori sopra (FL, FR), posteriori sotto (RL, RR)
  const html = `<div class="tyres">${tyreBox(2, tl, dmg, wet)}${chassis}${tyreBox(3, tl, dmg, wet)}${tyreBox(0, tl, dmg, wet)}${tyreBox(1, tl, dmg, wet)}</div>`;
  setHTML(el, html);
}

// ---------------------------------------------------------------- danni
export function renderDamage() {
  const i = focusIdx();
  const d = damageOf(i);
  const el = $('#damagePanel');
  if (!d) { setHTML(el, `<div class="empty">${t('Nessun dato.')}</div>`); return; }
  const row = (label, v, warnAt = 20) => {
    const col = v >= 50 ? 'var(--bad)' : v >= warnAt ? 'var(--warn)' : 'var(--ink-3)';
    return `<div class="dmg${v >= 50 ? ' bad' : ''}"><span>${t(label)}</span><span class="track"><i style="width:${clamp(v, 0, 100)}%;background:${col}"></i></span><b>${v}%</b></div>`;
  };
  const flags = [];
  if (d.drsFault) flags.push(t('Guasto DRS'));
  if (d.ersFault) flags.push(t('Guasto ERS'));
  if (d.engineBlown) flags.push(t('Motore rotto'));
  if (d.engineSeized) flags.push(t('Motore grippato'));
  const note = $('#damageNote');
  setText(note, flags.join(' · '));
  note.style.color = flags.length ? 'var(--bad)' : '';
  const html = `<div class="damage">
      ${row('Ala ant. sx', d.frontLeftWingDamage, 10)}${row('Motore ICE', d.engineICEWear, 60)}
      ${row('Ala ant. dx', d.frontRightWingDamage, 10)}${row('MGU-K', d.engineMGUKWear, 60)}
      ${row('Ala post.', d.rearWingDamage)}${row('Batteria (ES)', d.engineESWear, 60)}
      ${row('Fondo', d.floorDamage)}${row('Centralina (CE)', d.engineCEWear, 60)}
      ${row('Diffusore', d.diffuserDamage)}${row('Turbo (TC)', d.engineTCWear, 60)}
      ${row('Pance', d.sidepodDamage)}${row('Cambio', d.gearBoxDamage, 50)}
    </div>`;
  setHTML(el, html);
}
