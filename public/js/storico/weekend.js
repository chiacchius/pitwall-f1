// Vista 2: panoramica del weekend — sessioni affiancate, progressione curva per curva, energia

import { lapTime, esc } from '../format.js';
import { api } from './api.js';
import { kindBadge, kindOf, fmtRange, fmtDay, fmtHour, pos, weatherText, dS, lossCls, MJ, BATTERY_J, cornerCell, cornerTitle, emptyState, minBy } from './util.js';
import { t, tn } from '../shared/i18n.js';

export async function renderWeekend(el, ctx, key) {
  const data = await api.weekend(key);
  if (!ctx.current()) return;
  const w = data.weekend || {};
  const sessions = [...(data.sessions || [])].sort((a, b) => a.startedAt - b.startedAt);
  const prog = data.progression || {};
  ctx.crumbs([{ label: w.trackName || t('Weekend') }]);
  if (!sessions.length) {
    el.innerHTML = head(w, sessions) + emptyState(t('Weekend senza sessioni'), t('Questo weekend non contiene ancora sessioni complete. Guida almeno qualche giro e torna qui.'));
    return;
  }
  el.innerHTML = `${head(w, sessions)}
    <section class="panel st-panel" aria-labelledby="h-sess">
      <div class="panel-head"><h2 id="h-sess">${t('Sessioni')}</h2><span class="muted">${t('dalle prove alla gara')}</span></div>
      <div class="sess-cols">${sessionCols(sessions, prog.laps || [])}</div>
    </section>
    <section class="panel st-panel" aria-labelledby="h-prog">
      <div class="panel-head"><h2 id="h-prog">${t('Progressione curva per curva')}</h2><span class="muted">${t('distacco dal più veloce della sessione, tuo miglior passaggio')}</span></div>
      ${progression(prog.corners || [], sessions)}
    </section>
    <section class="panel st-panel" aria-labelledby="h-en">
      <div class="panel-head"><h2 id="h-en">${t('Energia per sessione')}</h2><span class="muted">${t('media per giro, giri ai box esclusi')}</span></div>
      ${energy(prog.energy || [], sessions)}
    </section>`;
}

function head(w, sessions) {
  const del = `<button class="btn danger" type="button" data-delete="/api/archive/weekends/${encodeURIComponent(w.key)}" data-after="#/" data-confirm="${esc(t('Eliminare tutto il weekend di {track} ({n} sessioni)? Non si può annullare.', { track: w.trackName || t('questo circuito'), n: sessions.length }))}">${t('Elimina weekend')}</button>`;
  const race = [...sessions].reverse().find((s) => s.kind === 'gara');
  const quali = [...sessions].reverse().find((s) => s.kind === 'qualifica');
  const best = minBy(sessions, (s) => s.bestLapMs);
  const stat = (lbl, val, cls = '') => `<div class="stat"><span>${lbl}</span><b class="${cls}">${val}</b></div>`;
  return `<div class="page-head">
    <div><h1>${esc(w.trackName || t('Weekend'))}</h1><p class="sub">${esc(fmtRange(w.startedAt, w.endedAt))} · ${tn(sessions.length, '{n} sessione', '{n} sessioni')}</p></div>
    <div class="stats">
      ${quali ? stat(t('Qualifica'), pos(quali.position)) : ''}
      ${race ? stat(t('Gara'), pos(race.position)) : ''}
      ${best ? stat(`${t('Miglior giro')} · ${esc(kindOf(best.kind).label)}`, lapTime(best.bestLapMs), 't-purple') : ''}
      ${w.key ? del : ''}
    </div>
  </div>`;
}

function sessionCols(sessions, lapStats) {
  const byId = new Map(lapStats.map((l) => [String(l.sessionId), l]));
  const wkBest = minBy(sessions, (s) => s.bestLapMs);
  let prevBest = null;
  return sessions.map((s) => {
    const ls = byId.get(String(s.id)) || {};
    const best = ls.bestLapMs ?? s.bestLapMs;
    const vsPrev = best && prevBest ? (best - prevBest) / 1000 : null;
    if (best) prevBest = best;
    const row = (k, v, cls = '') => `<div class="kvr"><span>${k}</span><b class="${cls}">${v}</b></div>`;
    return `<article class="sess-col">
      <div class="sc-head">${kindBadge(s.kind, true)}<span class="sub">${esc(fmtDay(s.startedAt))} ${esc(fmtHour(s.startedAt))}</span></div>
      <h3>${esc(s.sessionName || kindOf(s.kind).label)} <button class="linkbtn danger-link sc-del" type="button" data-delete="/api/archive/sessions/${encodeURIComponent(s.id)}" data-confirm="${esc(t('Eliminare la sessione {name} con tutti i suoi giri? Non si può annullare.', { name: s.sessionName || '' }))}" title="${t('Elimina questa sessione')}">${t('Elimina')}</button></h3>
      <div class="sc-pos">${pos(s.position)}</div>
      ${row(t('Miglior giro'), lapTime(best), s === wkBest ? 't-purple' : '')}
      ${vsPrev != null ? row(t('Rispetto alla sessione prima'), dS(vsPrev), vsPrev < 0 ? 't-green' : 't-bad') : ''}
      ${row(t('Media giri validi'), lapTime(ls.avgLapMs))}
      ${row(t('Giri validi'), `${ls.validLaps ?? '–'} <small>/ ${s.playerLaps ?? '–'}</small>`)}
      ${s.weather != null ? row(t('Meteo'), esc(weatherText(s.weather))) : ''}
      <a class="btn sc-open" href="#/session/${encodeURIComponent(s.id)}">${t('Apri la sessione')}</a>
    </article>`;
  }).join('');
}

function progression(corners, sessions) {
  if (!corners.length) return `<div class="empty">${t('Le curve compaiono dopo che il tracciato è stato riconosciuto (serve almeno un giro pulito in una sessione).')}</div>`;
  const order = sessions.map((s) => String(s.id));
  const cols = sessions;
  const maxD = Math.max(0.05, ...corners.flatMap((c) => (c.perSession || []).map((p) => p.deltaS ?? 0)));
  let better = 0, worse = 0, counted = 0;
  let worst = null;
  const rows = [...corners].sort((a, b) => a.n - b.n).map((c) => {
    const per = new Map((c.perSession || []).map((p) => [String(p.sessionId), p]));
    const vals = order.map((id) => per.get(id)).filter((p) => p?.deltaS != null);
    const first = vals[0], last = vals[vals.length - 1];
    let trend = '<span class="t-muted">–</span>';
    if (vals.length >= 2) {
      const ch = last.deltaS - first.deltaS;
      counted++;
      if (ch < -0.005) { better++; trend = `<span class="t-green">▼ ${dS(ch)}</span>`; }
      else if (ch > 0.005) { worse++; trend = `<span class="t-bad">▲ ${dS(ch)}</span>`; }
      else trend = `<span class="t-muted">${t('stabile')}</span>`;
    }
    if (last && (!worst || last.deltaS > worst.p.deltaS)) worst = { c, p: last };
    const cells = order.map((id) => {
      const p = per.get(id);
      if (!p || p.deltaS == null) return '<td class="r t-muted">–</td>';
      const tip = t('Tuo best {best} s · media {avg} s · più veloce {who} {fast} s', { best: (p.myBestMs / 1000).toFixed(3), avg: p.myAvgMs ? (p.myAvgMs / 1000).toFixed(3) : '–', who: p.sessionBestName ?? '', fast: p.sessionBestMs ? (p.sessionBestMs / 1000).toFixed(3) : '' });
      return `<td class="r heat" title="${esc(tip)}"><span class="${lossCls(p.deltaS)}">${p.deltaS <= 0.005 ? t('migliore') : dS(p.deltaS)}</span><i class="hbar" style="width:${Math.round(Math.min(1, Math.max(0, p.deltaS) / maxD) * 80)}px"></i></td>`;
    }).join('');
    return `<tr><td>${cornerCell(c)}</td>${cells}<td class="r">${trend}</td></tr>`;
  }).join('');
  const lastKind = cols.length ? kindOf(cols[cols.length - 1].kind).label.toLowerCase() : '';
  const sum = counted
    ? `<p class="lead">${tn(better, 'Dalla prima all\'ultima sessione ti sei avvicinato al più veloce in <b>{n}</b> curva su {tot}', 'Dalla prima all\'ultima sessione ti sei avvicinato al più veloce in <b>{n}</b> curve su {tot}', { tot: counted })}${worse ? t(', ti sei allontanato in <b>{n}</b>', { n: worse }) : ''}.${worst && worst.p.deltaS > 0.02 ? ` ${t('Il margine più grande resta in <b>{corner}</b>: {d} s in {kind}.', { corner: esc(cornerTitle(worst.c)), d: dS(worst.p.deltaS), kind: esc(lastKind) })}` : ''}</p>`
    : `<p class="lead">${t('Serve almeno una curva presente in due sessioni per vedere la progressione.')}</p>`;
  return `${sum}<div class="tbl-wrap"><table class="grid-table prog-table">
    <thead><tr><th>${t('Curva')}</th>${cols.map((s) => `<th class="r">${kindBadge(s.kind)} <span class="th-sub">${esc(s.sessionName || '')}</span></th>`).join('')}<th class="r" title="${esc(t('Distacco nell\'ultima sessione meno distacco nella prima'))}">${t('Andamento')}</th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}

function energy(list, sessions) {
  if (!list.length) return `<div class="empty">${t('Nessun dato di energia salvato per questo weekend.')}</div>`;
  const byId = new Map(list.map((e) => [String(e.sessionId), e]));
  const scale = Math.max(BATTERY_J, ...list.map((e) => Math.max(e.avgDeployedJ || 0, e.avgHarvestedJ || 0, e.avgHarvestLimitJ || 0))) * 1.05;
  const pct = (j) => `${Math.max(0, Math.min(100, ((j || 0) / scale) * 100)).toFixed(1)}%`;
  const cols = sessions.map((s) => {
    const e = byId.get(String(s.id));
    if (!e) return '';
    if (!e.avgDeployedJ && !e.avgHarvestedJ) {
      return `<article class="en-col"><div class="sc-head">${kindBadge(s.kind, true)}<span class="sub">${esc(s.sessionName || '')}</span></div><p class="muted">${t('Nessun dato di energia.')}</p></article>`;
    }
    const bal = (e.avgHarvestedJ || 0) - (e.avgDeployedJ || 0);
    const lim = e.avgHarvestLimitJ;
    const harvPct = lim ? (e.avgHarvestedJ / lim) * 100 : null;
    return `<article class="en-col">
      <div class="sc-head">${kindBadge(s.kind, true)}<span class="sub">${esc(s.sessionName || '')} · ${t('{n} giri', { n: e.laps ?? '–' })}</span></div>
      <div class="barline"><span>${t('Scaricata')}</span><span class="track"><i style="width:${pct(e.avgDeployedJ)}"></i></span><span>${MJ(e.avgDeployedJ)}</span></div>
      <div class="barline"><span>${t('Recuperata')}</span><span class="track"><i class="harv" style="width:${pct(e.avgHarvestedJ)}"></i>${lim ? `<b style="left:${pct(lim)}" title="${t('Limite di recupero {v} MJ', { v: MJ(lim) })}"></b>` : ''}</span><span>${MJ(e.avgHarvestedJ)}</span></div>
      <div class="barline batt"><span>${t('Batteria')}</span><span class="track"><i class="lvl" style="left:${pct(Math.min(e.avgErsStartJ, e.avgErsEndJ))};width:${pct(Math.abs((e.avgErsStartJ || 0) - (e.avgErsEndJ || 0)))}"></i><em style="left:${pct(e.avgErsStartJ)}"></em><em class="end" style="left:${pct(e.avgErsEndJ)}"></em></span><span>${MJ(e.avgErsStartJ, 1)}→${MJ(e.avgErsEndJ, 1)}</span></div>
      <p class="en-note">${harvPct != null ? `${t('Usi il <b>{pct}%</b> del limite di recupero ({lim} MJ).', { pct: harvPct.toFixed(0), lim: MJ(lim) })} ` : ''}${t('Bilancio per giro')} <b class="${bal >= 0 ? 't-green' : 't-yellow'}">${bal >= 0 ? '+' : '−'}${MJ(Math.abs(bal))} MJ</b>${t(bal < -2e5 ? ': la batteria si svuota giro dopo giro.' : bal > 2e5 ? ': recuperi più di quanto usi, puoi spingere di più.' : ': in equilibrio.')}</p>
    </article>`;
  }).join('');
  return `<div class="en-cols">${cols}</div><p class="muted en-legend">${t('Valori in MJ.')} <i class="sw" style="background:var(--ers)"></i>${t('scaricata')} <i class="sw" style="background:var(--info)"></i>${t('recuperata')} <i class="sw" style="background:var(--ink)"></i>${t('limite · batteria: inizio giro ▏ fine giro (capacità {v} MJ)', { v: MJ(BATTERY_J, 0) })}</p>`;
}
