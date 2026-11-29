// Scheda "Energia": gestione della batteria giro per giro, letta in modo diverso per
// prove, qualifica e gara (dati da EnergyAnalyzer.snapshot sul server).
//   renderEnergy(container, snapshot, opts)
// - intestazione: tipo di sessione, consiglio corrente, numeri chiave per la sessione
// - grafico batteria % lungo il giro: ultimo giro contro il migliore (curve in ombra)
// - barre per giro: energia usata, recuperata e limite di recupero
// - tabella dei giri

import { fitCanvas, css, setHTML } from './dom.js';
import { lapTime, esc } from '../format.js';
import { t } from '../shared/i18n.js';

const KIND = { qualifica: 'Qualifica', gara: 'Gara', prove: 'Prove libere', timetrial: 'Prova a tempo', altro: 'Sessione' };
const LOW = 8; // % sotto cui la batteria è a secco (come sul server)
const FONT = '500 10px "Barlow Semi Condensed", "Arial Narrow", sans-serif';

const pc = (v) => (v == null ? '–' : `${Math.round(v * 100)}%`);
const mj = (j) => (j == null ? '–' : (j / 1e6).toFixed(2));
const sec = (ms) => (ms ? `${(ms / 1000).toFixed(1)} s` : '–');

// Numeri chiave dell'intestazione, scelti in base al tipo di sessione
function tiles(s) {
  const S = s.summary;
  const laps = s.laps.filter((l) => !l.restricted);
  const last = laps[laps.length - 1];
  if (!S || !last) return [];
  const rules = s.kind === 'gara' ? 'gara' : s.kind === 'qualifica' || s.kind === 'timetrial' ? 'qualifica' : 'prove';
  const tone = (ok, warn) => (ok ? 'ok' : warn ? 'warn' : 'bad');
  if (rules === 'gara') {
    const tr = S.trend;
    const net = tr.netPerLapJ;
    return [
      { k: t('Batteria fine giro'), v: pc(last.endPct), c: tone(last.endPct > 0.3, last.endPct > 0.12) },
      { k: t('Bilancio medio/giro'), v: net == null ? '–' : `${net >= 0 ? '+' : '−'}${mj(Math.abs(net))} MJ`, c: tone(net == null || net > -0.05 * s.capacity, net > -0.12 * s.capacity) },
      { k: t('A secco tra'), v: tr.empty ? t('già a secco') : tr.lapsToEmpty == null ? t('sostenibile') : t('{n} giri', { n: tr.lapsToEmpty.toFixed(1) }), c: tone(!tr.empty && (tr.lapsToEmpty == null || tr.lapsToEmpty > 8), !tr.empty && tr.lapsToEmpty > 4) },
      { k: t('Overtake usato'), v: sec(S.overtake.ms), c: S.overtake.missedLaps.length ? 'warn' : '' },
    ];
  }
  if (rules === 'qualifica') {
    const push = laps.find((l) => l.lap === S.best?.lap) || last;
    const prep = laps.find((l) => l.lap === push.lap - 1 && l.type === 'preparazione');
    return [
      { k: t('Partenza {lap}', { lap: t('G{n}', { n: push.lap }) }), v: pc(push.startPct), c: tone(push.startPct >= 0.9, push.startPct >= 0.75) },
      { k: t('Fine {lap}', { lap: t('G{n}', { n: push.lap }) }), v: pc(push.endPct), c: tone(push.endPct <= 0.1, push.endPct <= 0.2) },
      { k: t('Recupero nel lancio'), v: prep ? pc(prep.limitUsedPct) : '–', c: prep ? tone(prep.limitUsedPct >= 0.95, prep.limitUsedPct >= 0.85) : '' },
      { k: t('Deploy sui rettilinei'), v: pc(push.straightDeployPct), c: tone((push.cornerDeployPct ?? 0) < 0.06, (push.cornerDeployPct ?? 0) < 0.12) },
    ];
  }
  const b = S.best;
  return [
    { k: b ? `${t('Miglior giro')} ${t('G{n}', { n: b.lap })}` : t('Miglior giro'), v: b ? `${pc(b.startPct)} → ${pc(b.endPct)}` : '–', c: '' },
    { k: t('Deploy rettilinei (best)'), v: pc(b?.straightDeployPct), c: '' },
    { k: t('Costanza deploy'), v: S.deployCv == null ? '–' : `±${pc(S.deployCv)}`, c: S.deployCv == null ? '' : tone(S.deployCv < 0.08, S.deployCv < 0.15) },
    { k: t('Limite recupero (media)'), v: pc(S.avg.limitUsedPct), c: S.avg.limitUsedPct == null ? '' : tone(S.avg.limitUsedPct >= 0.9, S.avg.limitUsedPct >= 0.7) },
  ];
}

function head(s, opts) {
  const tip = s.tip?.text;
  const tl = tiles(s);
  return `<header class="en-head">
    <div class="en-title">
      <span class="en-kind" data-kind="${esc(s.kind)}">${esc(t(KIND[s.kind] ?? 'Sessione'))}</span>
      <h3>${t('Energia')}${opts.name ?? s.name ? ` · ${esc(opts.name ?? s.name)}` : ''}</h3>
      <span class="muted">${t('batteria {n} MJ', { n: (s.capacity / 1e6).toFixed(1) })}</span>
    </div>
    <p class="en-tip${tip ? '' : ' none'}">${tip ? `<span class="en-tip-k">Radio · ${t('G{n}', { n: s.tip.lap ?? '' })}</span>${esc(tip)}` : t('Nessun consiglio sull\'energia per ora.')}</p>
    ${tl.length ? `<div class="en-tiles">${tl.map((x) => `<div class="en-tile ${x.c}"><span>${esc(x.k)}</span><b>${esc(x.v)}</b></div>`).join('')}</div>` : ''}
  </header>`;
}

function table(s) {
  const bestLap = s.summary?.best?.lap;
  const rows = [...s.laps].reverse().map((l) => {
    const cls = [l.valid ? '' : 'invalid', l.lap === bestLap ? 'en-best' : ''].filter(Boolean).join(' ');
    if (l.restricted) return `<tr class="${cls}"><td>${l.lap}</td><td class="r">${lapTime(l.time)}</td><td colspan="7" class="muted">${t('dati energia non disponibili')}</td></tr>`;
    const lim = l.limitUsedPct;
    const limCls = lim == null ? '' : lim >= 0.95 ? 't-green' : lim < 0.7 ? 't-yellow' : '';
    const endCls = l.endPct * 100 <= LOW ? 't-bad' : '';
    return `<tr class="${cls}">
      <td>${l.lap}${l.pit ? ` <span class="muted">${t('box')}</span>` : ''}</td>
      <td class="r">${lapTime(l.time)}</td>
      <td class="en-c-type">${l.type === 'lanciato' ? t('lanciato') : `<span class="muted">${t('prep.')}</span>`}</td>
      <td class="r">${pc(l.startPct)} → <span class="${endCls}">${pc(l.endPct)}</span></td>
      <td class="r">${mj(l.deployedJ)}</td>
      <td class="r">${mj(l.harvestedJ)}</td>
      <td class="r ${limCls}">${pc(lim)}</td>
      <td class="r en-c-str">${pc(l.straightDeployPct)}${l.cornerDeployPct > 0.12 ? ` <span class="t-yellow" title="${t('energia usata in curva')}">●</span>` : ''}</td>
      <td class="r en-c-ot">${l.otMs ? sec(l.otMs) : '–'}${l.otMissed ? ` <span class="t-yellow" title="${t('overtake disponibile e non usato')}">!</span>` : ''}</td>
    </tr>`;
  }).join('');
  return `<div class="en-table-wrap"><table class="grid-table en-table">
    <thead><tr><th>${t('Giro')}</th><th class="r">${t('Tempo')}</th><th class="en-c-type">${t('Tipo')}</th><th class="r">${t('Batteria')}</th>
      <th class="r" title="${t('Energia usata (MJ)')}">${t('Usata')}</th><th class="r" title="${t('Energia recuperata (MJ)')}">${t('Recup.')}</th>
      <th class="r" title="${t('Quota del limite di recupero per giro')}">${t('% limite')}</th><th class="r en-c-str" title="${t('Quota del deploy sui rettilinei')}">${t('Rettil.')}</th>
      <th class="r en-c-ot">Overtake</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function html(s, opts) {
  const best = s.best && s.last && s.best.lap !== s.last.lap;
  return `<div class="energy" data-kind="${esc(s.kind)}">
    ${head(s, opts)}
    <div class="en-charts">
      <figure class="en-fig en-fig-trace">
        <canvas data-en="trace" aria-label="${t('Batteria lungo il giro')}"></canvas>
        <figcaption><span class="en-sw last"></span>${t('ultimo giro')}${s.last ? ` (${t('G{n}', { n: s.last.lap })})` : ''}${best ? `<span class="en-sw best"></span>${t('migliore')} (${t('G{n}', { n: s.best.lap })})` : ''}<span class="en-sw ot"></span>overtake${s.corners?.length ? `<span class="en-sw corner"></span>${t('curve')}` : ''}</figcaption>
      </figure>
      <figure class="en-fig en-fig-bars">
        <canvas data-en="bars" aria-label="${t('Energia usata e recuperata per giro')}"></canvas>
        <figcaption><span class="en-sw dep"></span>${t('usata')}<span class="en-sw harv"></span>${t('recuperata')}<span class="en-sw lim"></span>${t('limite (MJ)')}</figcaption>
      </figure>
    </div>
    ${table(s)}
  </div>`;
}

// ---------------------------------------------------------------- grafici
function drawTrace(cv, s) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const len = s.trackLen || Math.max(...(s.last?.d || [1]), ...(s.best?.d || [1]));
  const L = 30, R = 8, T = 8, B = 18;
  const X = (d) => L + (d / (len || 1)) * (w - L - R);
  const Y = (p) => T + (1 - Math.max(0, Math.min(100, p)) / 100) * (h - T - B);
  ctx.font = FONT;
  // curve in ombra
  if (s.corners?.length) {
    ctx.fillStyle = css('--panel-2');
    ctx.globalAlpha = 0.9;
    for (const c of s.corners) ctx.fillRect(X(c.entry), T, Math.max(1, X(c.exit) - X(c.entry)), h - T - B);
    ctx.globalAlpha = 1;
    ctx.fillStyle = css('--ink-3');
    ctx.textAlign = 'center';
    for (const c of s.corners) if (X(c.exit) - X(c.entry) > 10) ctx.fillText(c.label ?? c.n, (X(c.entry) + X(c.exit)) / 2, T + 10);
  }
  // griglia
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  ctx.lineWidth = 1;
  ctx.textAlign = 'right';
  for (const p of [0, 25, 50, 75, 100]) {
    const y = Math.round(Y(p)) + 0.5;
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke();
    ctx.fillText(`${p}%`, L - 4, y + 3);
  }
  ctx.textAlign = 'center';
  const stepKm = len > 4000 ? 1000 : 500;
  for (let d = stepKm; d < len; d += stepKm) ctx.fillText(`${(d / 1000).toFixed(stepKm < 1000 ? 1 : 0)} km`, X(d), h - 4);
  // soglia "a secco"
  ctx.strokeStyle = css('--bad');
  ctx.setLineDash([4, 4]);
  ctx.globalAlpha = 0.7;
  ctx.beginPath(); ctx.moveTo(L, Y(LOW)); ctx.lineTo(w - R, Y(LOW)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  const line = (tr, color, width, dash = []) => {
    if (!tr?.d?.length) return;
    ctx.strokeStyle = color; ctx.lineWidth = width; ctx.setLineDash(dash); ctx.lineJoin = 'round';
    ctx.beginPath();
    tr.d.forEach((d, i) => { const x = X(d), y = Y(tr.pct[i]); if (i) ctx.lineTo(x, y); else ctx.moveTo(x, y); });
    ctx.stroke();
    ctx.setLineDash([]);
  };
  if (s.best && s.best.lap !== s.last?.lap) line(s.best, css('--ink-3'), 1.5, [5, 3]);
  line(s.last, css('--ers'), 2.25);
  // overtake attivo nell'ultimo giro: striscia sotto il grafico
  if (s.last?.ot?.some(Boolean)) {
    ctx.fillStyle = css('--purple');
    const yb = h - B + 2;
    for (let i = 1; i < s.last.d.length; i++) if (s.last.ot[i]) ctx.fillRect(X(s.last.d[i - 1]), yb, Math.max(1, X(s.last.d[i]) - X(s.last.d[i - 1])), 3);
  }
}

function drawBars(cv, s) {
  const { ctx, w, h } = fitCanvas(cv);
  ctx.clearRect(0, 0, w, h);
  const L = 30, R = 6, T = 8, B = 18;
  const groupW = 22;
  const n = Math.max(1, Math.floor((w - L - R) / groupW));
  const laps = s.laps.filter((l) => !l.restricted).slice(-n);
  if (!laps.length) return;
  const max = Math.max(1e6, ...laps.map((l) => Math.max(l.deployedJ || 0, l.harvestedJ || 0, l.harvestLimitJ || 0))) * 1.08;
  const Y = (j) => T + (1 - j / max) * (h - T - B);
  ctx.font = FONT;
  ctx.strokeStyle = css('--line');
  ctx.fillStyle = css('--ink-3');
  ctx.textAlign = 'right';
  const step = max > 6e6 ? 2e6 : 1e6;
  for (let j = 0; j <= max; j += step) {
    const y = Math.round(Y(j)) + 0.5;
    ctx.beginPath(); ctx.moveTo(L, y); ctx.lineTo(w - R, y); ctx.stroke();
    ctx.fillText(String(j / 1e6), L - 4, y + 3);
  }
  const gw = Math.min(40, (w - L - R) / laps.length);
  const bw = Math.max(3, (gw - 6) / 2);
  const colors = { dep: css('--ers'), harv: css('--ok'), lim: css('--ink-2') };
  ctx.textAlign = 'center';
  laps.forEach((l, i) => {
    const x0 = L + i * gw + (gw - bw * 2 - 1) / 2;
    ctx.globalAlpha = l.pit || !l.valid ? 0.45 : 1;
    ctx.fillStyle = colors.dep;
    ctx.fillRect(x0, Y(l.deployedJ || 0), bw, Y(0) - Y(l.deployedJ || 0));
    ctx.fillStyle = colors.harv;
    ctx.fillRect(x0 + bw + 1, Y(l.harvestedJ || 0), bw, Y(0) - Y(l.harvestedJ || 0));
    if (l.harvestLimitJ) {
      ctx.strokeStyle = colors.lim; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(x0 + bw - 1, Y(l.harvestLimitJ)); ctx.lineTo(x0 + bw * 2 + 3, Y(l.harvestLimitJ)); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.fillStyle = css('--ink-3');
    if (laps.length <= 14 || i % 2 === laps.length % 2) ctx.fillText(String(l.lap), x0 + bw, h - 4);
  });
}

// ---------------------------------------------------------------- ingresso
// opts: { name } per sovrascrivere il nome del pilota nell'intestazione
export function renderEnergy(container, snapshot, opts = {}) {
  if (!container) return;
  const s = snapshot;
  if (!s || !s.laps?.length) {
    setHTML(container, `<div class="empty">${t('L\'analisi dell\'energia parte dal primo giro completo: batteria a inizio e fine giro, energia usata e recuperata, limite di recupero, overtake. I consigli cambiano tra prove, qualifica e gara.')}</div>`);
    return;
  }
  if (s.laps.every((l) => l.restricted)) {
    setHTML(container, `<div class="empty">${t('Dati energia non disponibili per questa vettura (telemetria riservata dal giocatore).')}</div>`);
    return;
  }
  setHTML(container, html(s, opts));
  const trace = container.querySelector('[data-en="trace"]');
  const bars = container.querySelector('[data-en="bars"]');
  if (trace) drawTrace(trace, s);
  if (bars) drawBars(bars, s);
}
