// Vista 4: un giro contro un riferimento — grafici sincronizzati sulla distanza,
// delta tempo, mappa con le due traiettorie, curva per curva.

import { lapTime, sectorTime, esc, surname, clamp } from '../format.js';
import { css } from '../ui/dom.js';
import { api } from './api.js';
import { kindBadge, kindOf, dS, sec3, lineColor, teamColor, driverMap, cornerTitle, emptyState, minBy, MJ } from './util.js';
import { prepTrace, deltaSeries, valAt, seriesAt, drawLapChart, drawLapMap, chartLayout, CH, mapView, setMapView } from './charts.js';
import { t } from '../shared/i18n.js';

export async function renderLap(el, ctx, lapId, q) {
  const trA = await api.trace(lapId);
  if (!ctx.current()) return;
  const sid = trA.lap?.sessionId;
  const full = await api.session(sid, 'all=1');
  if (!ctx.current()) return;
  const s = full.session || {};
  const laps = full.laps || [];
  const drivers = driverMap(full.drivers);
  const nameOf = (c) => drivers.get(c)?.name || t('Vettura {n}', { n: c });
  const lapRow = (id) => laps.find((l) => String(l.id) === String(id));

  // riferimento: quello richiesto, altrimenti il giro valido più veloce della sessione (escluso questo)
  const fastest = [...laps].filter((l) => l.valid && !l.pit && String(l.id) !== String(lapId)).sort((a, b) => a.timeMs - b.timeMs)[0];
  let refId = q.get('ref') || fastest?.id || null;

  const st = {
    aId: String(lapId), bId: refId != null ? String(refId) : null,
    A: prepTrace(trA.pts), aLap: trA.lap, B: null, bLap: null,
    x0: 0, x1: 1, len: s.trackLength || 0, cursor: null, sel: null, version: 0, delta: null,
  };
  if (st.bId) {
    try {
      const trB = await api.trace(st.bId);
      st.B = prepTrace(trB.pts); st.bLap = trB.lap;
    } catch { st.bId = null; }
  }
  if (!ctx.current()) return;
  st.len = st.len || Math.max(st.A.d[st.A.n - 1] || 0, st.B?.d[st.B.n - 1] || 0);
  st.x1 = st.len;

  const corners = full.corners?.list || [];
  const crumbsFor = () => ctx.crumbs([
    { label: s.trackName || t('Weekend'), href: s.weekendKey != null ? `#/weekend/${encodeURIComponent(s.weekendKey)}` : null },
    { label: s.sessionName || kindOf(s.kind).label, href: `#/session/${encodeURIComponent(s.id ?? sid)}${st.aLap.car !== s.playerCar ? `?car=${st.aLap.car}` : ''}` },
    { label: `${t('Giro {n}', { n: st.aLap.lap })}${st.aLap.car !== s.playerCar ? ` · ${surname(nameOf(st.aLap.car))}` : ''}` },
  ]);
  crumbsFor();

  if (!st.A.n) {
    el.innerHTML = emptyState(t('Traccia non disponibile'), t('Per questo giro non sono stati salvati i dati di telemetria (velocità, pedali, posizione). Scegli un altro giro dalla sessione.'), `<a class="btn" href="#/session/${encodeURIComponent(sid)}">${t('Torna alla sessione')}</a>`);
    return;
  }

  el.innerHTML = `
    <div class="page-head lap-head" id="lapHead"></div>
    <div class="lap-controls" role="group" aria-label="${t('Scelta dei giri')}">
      <label class="ctl"><span>${t('Giro')}</span><select id="selA"></select></label>
      <label class="ctl"><span>${t('Confronta con')}</span><select id="selB"></select></label>
      <button class="btn" type="button" id="btnSwap" title="${t('Inverti giro e riferimento')}">${t('Scambia')}</button>
      <button class="btn" type="button" id="btnFull" hidden>${t('Giro intero')}</button>
      <span class="muted ctl-hint">${t('Trascina sul grafico per ingrandire un tratto, doppio clic per tornare al giro intero. Frecce ← → per muovere il cursore.')}</span>
    </div>
    <div class="lap-main">
      <section class="panel st-panel chart-panel" aria-label="${t('Grafici sulla distanza')}">
        <div class="legend" id="legend"></div>
        <div class="lap-chart"><canvas id="lapCv" tabindex="0" aria-label="${t('Velocità, pedali, sterzo, marcia, batteria e delta lungo il giro. Frecce sinistra e destra per spostare il cursore, più e meno per ingrandire, Esc per il giro intero.')}"></canvas></div>
      </section>
      <div class="lap-side">
        <section class="panel st-panel map-box" aria-labelledby="h-map">
          <div class="panel-head"><h2 id="h-map">${t('Traiettorie')}</h2>
            <span class="muted" id="mapNote"></span>
            <div class="map-tools"><button class="pane-btn txt" type="button" id="mapRot" title="${t('Ruota la mappa di 90° (vale anche per la dashboard)')}">${t('Ruota')}</button><button class="pane-btn txt" type="button" id="mapMir" title="${t('Specchia la mappa (vale anche per la dashboard)')}">${t('Specchia')}</button></div>
          </div>
          <div class="lap-map"><canvas id="mapCv" aria-label="${t('Mappa del tracciato con le due traiettorie')}"></canvas></div>
        </section>
        <section class="panel st-panel" aria-labelledby="h-read">
          <div class="panel-head"><h2 id="h-read">${t('Al cursore')}</h2><span class="muted" id="readD"></span></div>
          <div id="readout" aria-live="off"></div>
        </section>
      </div>
    </div>
    <section class="panel st-panel" aria-labelledby="h-cc">
      <div class="panel-head"><h2 id="h-cc">${t('Curva per curva')}</h2><span class="muted">${t('clic per ingrandire la curva su grafici e mappa')}</span></div>
      <div id="cornerCmp"></div>
    </section>`;

  const $ = (sel) => el.querySelector(sel);
  const cv = $('#lapCv'), mapCv = $('#mapCv');
  let mapHit = null;

  // ------------------------------------------------------------ colori e derivati
  const colors = () => {
    const a = lineColor(teamColor(drivers.get(st.aLap.car)), css('--info'));
    return { a, b: css('--ink-2') };
  };
  const cornerStats = () => corners.map((c) => {
    const tA = valAt(st.A, 't', c.exit) - valAt(st.A, 't', c.entry);
    const tB = st.B ? valAt(st.B, 't', c.exit) - valAt(st.B, 't', c.entry) : null;
    const minV = (L) => { if (!L?.v) return null; let m = Infinity; for (let i = 0; i < L.n; i++) if (L.d[i] >= c.entry && L.d[i] <= c.exit && L.v[i] != null) m = Math.min(m, L.v[i]); return Number.isFinite(m) ? m : null; };
    return { c, tA, tB, diff: tB != null && Number.isFinite(tA) && Number.isFinite(tB) ? (tA - tB) / 1000 : null, vA: minV(st.A), vB: minV(st.B) };
  });
  const diffColor = (d) => (d == null ? css('--ink-3') : d < -0.02 ? css('--green') : d < 0.03 ? css('--ink-2') : d < 0.1 ? css('--warn') : css('--bad'));
  const sectorDists = () => {
    const r = lapRow(st.aId);
    if (!r?.s1Ms || !st.A.t) return [];
    const at = (ms) => { for (let i = 1; i < st.A.n; i++) if (st.A.t[i] >= ms) return st.A.d[i]; return null; };
    return [at(r.s1Ms), r.s2Ms ? at(r.s1Ms + r.s2Ms) : null];
  };
  let derived = null;
  const recompute = () => {
    st.delta = st.B ? deltaSeries(st.A, st.B) : null;
    st.version++;
    const cs = cornerStats();
    derived = { cs, sectors: sectorDists(), col: colors() };
  };

  // ------------------------------------------------------------ intestazione e selettori
  function header() {
    const a = st.aLap, b = st.bLap;
    const ra = lapRow(st.aId), rb = st.bId ? lapRow(st.bId) : null;
    const d = b ? (a.timeMs - b.timeMs) / 1000 : null;
    const sec = (k) => {
      const va = ra?.[`s${k}Ms`], vb = rb?.[`s${k}Ms`];
      const df = va && vb ? (va - vb) / 1000 : null;
      return `<div class="stat sm"><span>S${k}</span><b>${sectorTime(va)}</b>${df != null ? `<small class="${df <= 0 ? 't-green' : 't-bad'}">${dS(df)}</small>` : ''}</div>`;
    };
    const { col } = derived;
    $('#lapHead').innerHTML = `
      <div>
        <div class="eyebrow">${kindBadge(s.kind, true)} <span class="sub">${esc(s.sessionName || '')} · ${esc(s.trackName || '')}</span></div>
        <h1><span class="who-sw" style="background:${col.a}"></span>${t('Giro {n}', { n: a.lap })} · ${esc(surname(a.name || nameOf(a.car)))} <span class="lt">${lapTime(a.timeMs)}</span>${!a.valid ? ` <span class="badge out">${t('non valido')}</span>` : ''}${a.pit ? ` <span class="badge pit">${t('BOX')}</span>` : ''}</h1>
        <p class="sub">${b ? `${t('contro')} <span class="who-sw ref" style="border-color:${col.b}"></span><b>${esc(surname(b.name || nameOf(b.car)))}</b>, ${t('giro {n}', { n: b.lap })} · ${lapTime(b.timeMs)}${!b.valid ? ` (${t('non valido')})` : ''}` : t('Nessun riferimento: scegline uno qui sotto.')}</p>
      </div>
      <div class="stats">
        ${d != null ? `<div class="stat"><span>${t('Distacco')}</span><b class="${d <= 0 ? 't-green' : 't-bad'}">${dS(d)}</b></div>` : ''}
        ${sec(1)}${sec(2)}${sec(3)}
        <a class="btn" href="/api/archive/laps/${encodeURIComponent(a.id)}/export" download title="${t('Telemetria del giro punto per punto')}">${t('Scarica telemetria (CSV)')}</a>
        <button class="btn danger" type="button" data-delete="/api/archive/laps/${encodeURIComponent(a.id)}" data-after="#/session/${encodeURIComponent(a.sessionId)}" data-confirm="${esc(t('Eliminare il giro {n} con la sua telemetria? Non si può annullare.', { n: a.lap }))}">${t('Elimina giro')}</button>
      </div>`;
    $('#legend').innerHTML = `<span><i class="sw" style="background:${col.a}"></i>${t('Giro {n}', { n: a.lap })} ${esc(surname(a.name || nameOf(a.car)))}</span>
      ${b ? `<span><i class="sw" style="background:${col.b}"></i>${esc(surname(b.name || nameOf(b.car)))} ${t('giro {n}', { n: b.lap })}</span>` : ''}
      <span><i class="sw" style="background:var(--throttle)"></i>${t('gas')}</span><span><i class="sw" style="background:var(--brake)"></i>${t('freno')}</span>
      ${st.A.hasE || st.B?.hasE ? `<span><i class="sw" style="background:var(--ers)"></i>${t('batteria MJ')}</span>` : ''}
      <span class="muted">${t('delta: <b class="t-green">verde</b> guadagni, <b class="t-bad">rosso</b> perdi')}</span>`;
  }

  const lapLabel = (l, withName) => `${withName ? `${surname(nameOf(l.car))} · ` : ''}${t('G{n}', { n: l.lap })} · ${lapTime(l.timeMs)}${l.pit ? ` · ${t('box')}` : !l.valid ? ` · ${t('non valido')}` : ''}`;
  function fillSelects() {
    const mine = laps.filter((l) => l.car === st.aLap.car).sort((a, b) => a.lap - b.lap);
    const bestMine = minBy(mine.filter((l) => l.valid), (l) => l.timeMs);
    $('#selA').innerHTML = mine.map((l) => `<option value="${esc(l.id)}"${String(l.id) === st.aId ? ' selected' : ''}>${esc(lapLabel(l))}${l === bestMine ? ' ★' : ''}</option>`).join('')
      || `<option value="${esc(st.aId)}">${t('Giro {n}', { n: st.aLap.lap })}</option>`;
    const order = [...(full.standings || [])].sort((a, b) => (a.position || 99) - (b.position || 99)).map((r) => r.car);
    for (const c of drivers.keys()) if (!order.includes(c)) order.push(c);
    const sessBest = minBy(laps.filter((l) => l.valid && !l.pit), (l) => l.timeMs);
    const myBest = minBy(laps.filter((l) => l.car === s.playerCar && l.valid), (l) => l.timeMs);
    const sug = [];
    if (sessBest) sug.push(`<option value="${esc(sessBest.id)}">${t('Migliore della sessione')} · ${esc(lapLabel(sessBest, true))}</option>`);
    if (myBest && myBest !== sessBest) sug.push(`<option value="${esc(myBest.id)}">${t('Tuo migliore')} · ${esc(lapLabel(myBest))}</option>`);
    const groups = order.map((c) => {
      const ls = laps.filter((l) => l.car === c).sort((a, b) => (b.valid - a.valid) || (a.pit - b.pit) || a.timeMs - b.timeMs);
      if (!ls.length) return '';
      const d = drivers.get(c);
      return `<optgroup label="${esc(surname(d?.name) || `#${c}`)}${c === s.playerCar ? ` (${t('tu')})` : ''}">${ls.map((l) => `<option value="${esc(l.id)}">${esc(lapLabel(l))}</option>`).join('')}</optgroup>`;
    }).join('');
    $('#selB').innerHTML = `${st.bId ? '' : `<option value="" selected>${t('Scegli un giro…')}</option>`}${sug.length ? `<optgroup label="${t('Suggeriti')}">${sug.join('')}</optgroup>` : ''}${groups}`;
    if (st.bId) {
      // seleziona l'opzione nel gruppo del pilota (non quella dei suggeriti)
      const opts = [...$('#selB').options].filter((o) => o.value === st.bId);
      (opts[opts.length - 1] || opts[0]) && ((opts[opts.length - 1] || opts[0]).selected = true);
    }
  }

  // ------------------------------------------------------------ disegno
  let raf = 0;
  const draw = () => {
    if (raf) return;
    raf = requestAnimationFrame(() => { raf = 0; drawNow(); });
  };
  function drawNow() {
    const col = derived.col;
    const selN = st.zoomCorner;
    const cs = derived.cs.map((x) => ({ ...x.c, label: x.c.label ?? String(x.c.n), color: diffColor(x.diff), sel: x.c.n === selN }));
    drawLapChart(cv, { A: st.A, B: st.B, delta: st.delta, x0: st.x0, x1: st.x1, len: st.len, corners: cs, sectors: derived.sectors, colA: col.a, colB: col.b, version: st.version }, st.cursor, st.sel);
    mapHit = drawLapMap(mapCv, { A: st.A, B: st.B, x0: st.x0, x1: st.x1, full: st.x0 <= 0 && st.x1 >= st.len, corners: cs, colA: col.a, colB: col.b, cursor: st.cursor });
    $('#btnFull').hidden = st.x0 <= 0 && st.x1 >= st.len;
    $('#mapNote').textContent = st.x0 <= 0 && st.x1 >= st.len ? '' : `${Math.round(st.x0)}–${Math.round(st.x1)} m`;
    readout();
  }

  function readout() {
    const d = st.cursor;
    const box = $('#readout');
    $('#readD').textContent = d == null ? '' : t('{d} m dal traguardo', { d: Math.round(d) });
    if (d == null) { box.innerHTML = `<p class="empty">${t('Passa sul grafico o sulla mappa per leggere i valori dei due giri nello stesso punto.')}</p>`; return; }
    const A = st.A, B = st.B;
    const f = (L, k, fmt) => { if (!L) return '–'; const v = valAt(L, k, d); return v == null ? '–' : fmt(v); };
    const diff = (k, fmt, unit = '') => { if (!B) return ''; const a = valAt(A, k, d), b = valAt(B, k, d); if (a == null || b == null) return ''; const x = a - b; return `<span class="${x > 0 ? 't-green' : x < 0 ? 't-bad' : 't-muted'}">${x > 0 ? '+' : x < 0 ? '−' : '±'}${fmt(Math.abs(x))}${unit}</span>`; };
    const pct = (v) => `${Math.round(v * 100)}%`;
    const rows = [
      [t('Velocità'), f(A, 'v', (v) => `${Math.round(v)}`), f(B, 'v', (v) => `${Math.round(v)}`), diff('v', (v) => Math.round(v), '')],
      [t('Gas'), f(A, 'th', pct), f(B, 'th', pct), ''],
      [t('Freno'), f(A, 'br', pct), f(B, 'br', pct), ''],
      [t('Marcia'), f(A, 'g', (v) => `${v}ª`), f(B, 'g', (v) => `${v}ª`), ''],
      [t('Sterzo'), f(A, 'st', steer), f(B, 'st', steer), ''],
    ];
    if (A.hasE || B?.hasE) rows.push([t('Batteria'), f(A, 'e', (v) => MJ(v)), f(B, 'e', (v) => MJ(v)), '']);
    rows.push([t('Tempo nel giro'), f(A, 't', (v) => sec3(v)), f(B, 't', (v) => sec3(v)), '']);
    const dl = st.delta ? seriesAt(st.delta, d) : null;
    box.innerHTML = `<table class="grid-table read-tbl"><thead><tr><th></th><th class="r"><i class="sw" style="background:${derived.col.a}"></i>${t('Giro')}</th><th class="r"><i class="sw" style="background:${derived.col.b}"></i>${t('Rif.')}</th><th class="r">${t('Diff.')}</th></tr></thead>
      <tbody>${rows.map(([k, a, b, x]) => `<tr><td>${k}</td><td class="r">${a}</td><td class="r">${b}</td><td class="r">${x}</td></tr>`).join('')}</tbody></table>
      ${dl != null ? `<p class="read-delta">${t('Delta al cursore')} <b class="${dl <= 0 ? 't-green' : 't-bad'}">${dS(dl)} s</b> <span class="muted">${t(dl <= 0 ? 'davanti al riferimento' : 'dietro al riferimento')}</span></p>` : ''}`;
  }
  const steer = (v) => (Math.abs(v) < 0.02 ? t('dritto') : `${Math.round(Math.abs(v) * 100)}% ${v > 0 ? t('dx') : t('sx')}`);

  function cornerTable() {
    const rows = derived.cs;
    if (!rows.length) { $('#cornerCmp').innerHTML = `<div class="empty">${t('Curve non riconosciute per questa sessione.')}</div>`; return; }
    const tot = rows.reduce((a, r) => a + (r.diff ?? 0), 0);
    const worst = [...rows].filter((r) => r.diff != null).sort((a, b) => b.diff - a.diff)[0];
    const best = [...rows].filter((r) => r.diff != null).sort((a, b) => a.diff - b.diff)[0];
    const lead = st.B && worst ? `<p class="lead">${t(tot >= 0 ? 'Nelle curve perdi in tutto <b>{s} s</b>.' : 'Nelle curve guadagni in tutto <b>{s} s</b>.', { s: Math.abs(tot).toFixed(2) })} ${t('Il distacco maggiore è in <b>{corner}</b> ({d} s)', { corner: esc(cornerTitle(worst.c)), d: dS(worst.diff, 2) })}${best && best.diff < -0.01 ? t('; guadagni di più in <b>{corner}</b> ({d} s)', { corner: esc(cornerTitle(best.c)), d: dS(best.diff, 2) }) : ''}.</p>` : '';
    $('#cornerCmp').innerHTML = `${lead}<div class="tbl-wrap"><table class="grid-table cc-tbl"><thead><tr><th>${t('Curva')}</th><th class="r">${t('Giro')}</th><th class="r">${t('Rif.')}</th><th class="r">${t('Diff.')}</th><th class="r">${t('V min giro')}</th><th class="r">${t('V min rif.')}</th><th><span class="sr">${t('Ingrandisci')}</span></th></tr></thead><tbody>
      ${rows.map((r) => `<tr class="${st.zoomCorner === r.c.n ? 'sel' : ''}">
        <td><b>${esc(r.c.label ?? String(r.c.n))}</b> ${r.c.name ? esc(r.c.name) : `<span class="t-muted">${t('Curva')}</span>`}</td>
        <td class="r">${sec3(r.tA)}</td><td class="r">${sec3(r.tB)}</td>
        <td class="r" style="color:${diffColor(r.diff)}">${r.diff == null ? '–' : dS(r.diff)}</td>
        <td class="r">${r.vA != null ? Math.round(r.vA) : '–'}</td><td class="r">${r.vB != null ? Math.round(r.vB) : '–'}</td>
        <td class="r"><button class="linkbtn" type="button" data-zoom="${r.c.n}" aria-pressed="${st.zoomCorner === r.c.n}">${t(st.zoomCorner === r.c.n ? 'Giro intero' : 'Ingrandisci')}</button></td>
      </tr>`).join('')}</tbody></table></div>`;
  }

  // ------------------------------------------------------------ zoom
  const setRange = (a, b, corner = null) => {
    const span = Math.max(40, b - a);
    const mid = (a + b) / 2;
    st.x0 = clamp(mid - span / 2, 0, Math.max(0, st.len - span));
    st.x1 = Math.min(st.len, st.x0 + span);
    st.zoomCorner = corner;
    cornerTable();
    draw();
  };
  const fullLap = () => setRange(0, st.len);
  const zoomCorner = (n) => {
    if (st.zoomCorner === n) return fullLap();
    const c = corners.find((x) => x.n === n);
    if (c) { setRange(c.entry - 120, c.exit + 120, n); st.cursor = c.apex; draw(); }
  };

  // ------------------------------------------------------------ interazione grafico
  const dAtX = (px) => {
    const { pw } = chartLayout(cv.clientWidth, cv.clientHeight, st.A.hasE || st.B?.hasE);
    return st.x0 + clamp((px - CH.L) / pw, 0, 1) * (st.x1 - st.x0);
  };
  let drag = null;
  cv.addEventListener('pointerdown', (e) => {
    if (e.pointerType !== 'mouse' || e.button !== 0) return;
    drag = { x: e.offsetX };
    cv.setPointerCapture(e.pointerId);
  });
  cv.addEventListener('pointermove', (e) => {
    st.cursor = dAtX(e.offsetX);
    if (drag && Math.abs(e.offsetX - drag.x) > 4) st.sel = [drag.x, e.offsetX];
    draw();
  });
  cv.addEventListener('pointerup', (e) => {
    if (drag && st.sel && Math.abs(st.sel[1] - st.sel[0]) > 12) {
      const a = dAtX(Math.min(...st.sel)), b = dAtX(Math.max(...st.sel));
      st.sel = null; drag = null;
      setRange(a, b);
      return;
    }
    st.sel = null; drag = null; draw();
  });
  cv.addEventListener('pointerleave', () => { if (!drag) { st.cursor = null; draw(); } });
  cv.addEventListener('dblclick', fullLap);
  cv.addEventListener('keydown', (e) => {
    const span = st.x1 - st.x0;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      e.preventDefault();
      const stp = span / 100 * (e.shiftKey ? 5 : 1);
      st.cursor = clamp((st.cursor ?? st.x0) + (e.key === 'ArrowRight' ? stp : -stp), st.x0, st.x1);
      draw();
    } else if (e.key === '+' || e.key === '=') {
      e.preventDefault(); const c = st.cursor ?? (st.x0 + st.x1) / 2; setRange(c - span / 4, c + span / 4);
    } else if (e.key === '-') {
      e.preventDefault(); const c = st.cursor ?? (st.x0 + st.x1) / 2; setRange(c - span, c + span);
    } else if (e.key === 'Escape' || e.key === '0') { fullLap(); }
    else if (e.key === 'Home') { st.cursor = st.x0; draw(); } else if (e.key === 'End') { st.cursor = st.x1; draw(); }
  });
  cv.addEventListener('focus', () => { if (st.cursor == null) { st.cursor = (st.x0 + st.x1) / 2; draw(); } });

  // ------------------------------------------------------------ interazione mappa
  mapCv.addEventListener('pointermove', (e) => {
    if (!mapHit) return;
    const d = mapHit.nearest(e.offsetX, e.offsetY);
    const onLabel = mapHit.labels.some((l) => (l.x - e.offsetX) ** 2 + (l.y - e.offsetY) ** 2 < 144);
    mapCv.style.cursor = onLabel ? 'pointer' : 'crosshair';
    if (d != null && d !== st.cursor) { st.cursor = d; draw(); }
  });
  mapCv.addEventListener('pointerleave', () => { st.cursor = null; draw(); });
  mapCv.addEventListener('click', (e) => {
    const l = mapHit?.labels.find((x) => (x.x - e.offsetX) ** 2 + (x.y - e.offsetY) ** 2 < 144);
    if (l) zoomCorner(l.n);
  });
  $('#mapRot').addEventListener('click', () => { const v = mapView(); v.rot = (v.rot + 90) % 360; setMapView(v); draw(); });
  $('#mapMir').addEventListener('click', () => { const v = mapView(); v.mirror = !v.mirror; setMapView(v); draw(); });

  // ------------------------------------------------------------ controlli
  $('#cornerCmp').addEventListener('click', (e) => { const b = e.target.closest('[data-zoom]'); if (b) zoomCorner(Number(b.dataset.zoom)); });
  $('#btnFull').addEventListener('click', fullLap);
  const syncUrl = () => history.replaceState(null, '', `#/lap/${encodeURIComponent(st.aId)}${st.bId ? `?ref=${encodeURIComponent(st.bId)}` : ''}`);
  async function load(which, id) {
    const sel = $(which === 'A' ? '#selA' : '#selB');
    sel.disabled = true;
    try {
      const tr = await api.trace(id);
      if (!ctx.current()) return;
      if (which === 'A') { st.aId = String(id); st.A = prepTrace(tr.pts); st.aLap = tr.lap; crumbsFor(); }
      else { st.bId = String(id); st.B = prepTrace(tr.pts); st.bLap = tr.lap; }
      syncUrl();
      refresh();
    } catch (err) {
      alert(t('Impossibile caricare il giro: {msg}', { msg: err.message }));
      fillSelects();
    } finally { sel.disabled = false; }
  }
  $('#selA').addEventListener('change', (e) => load('A', e.target.value));
  $('#selB').addEventListener('change', (e) => { if (e.target.value) load('B', e.target.value); });
  $('#btnSwap').addEventListener('click', () => {
    if (!st.B) return;
    [st.A, st.B] = [st.B, st.A]; [st.aLap, st.bLap] = [st.bLap, st.aLap]; [st.aId, st.bId] = [st.bId, st.aId];
    syncUrl(); crumbsFor(); refresh();
  });

  function refresh() {
    recompute();
    header();
    fillSelects();
    cornerTable();
    draw();
  }

  const ro = new ResizeObserver(() => draw());
  ro.observe(cv); ro.observe(mapCv);
  ctx.onCleanup(() => { ro.disconnect(); cancelAnimationFrame(raf); });
  refresh();
}
