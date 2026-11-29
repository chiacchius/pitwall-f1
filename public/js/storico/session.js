// Vista 3: una sessione — classifica, giri (settori colorati), curve, energia per giro, eventi

import { lapTime, sectorTime, esc, surname, clock } from '../format.js';
import { api, maybe } from './api.js';
import {
  kindBadge, kindOf, fmtDay, fmtHour, pos, weatherText, statusText, dS, lossCls, MJ, kg, tyreChip,
  teamColor, teamName, driverMap, cornerCell, cornerTitle, eventText, emptyState, mean, stdev, minBy, sec3,
} from './util.js';
import { drawEnergyLaps } from './charts.js';
import { renderDebrief } from './debrief.js';
import { renderAnalyses } from './analyses.js';
import { t, tn } from '../shared/i18n.js';

let openCorner = null; // { sid, n } curva aperta nel report

export async function renderSession(el, ctx, id, q) {
  const all = q.get('all') === '1';
  const carQ = q.get('car') != null && q.get('car') !== '' ? Number(q.get('car')) : null;
  const [full, base] = await Promise.all([
    api.session(id, 'all=1'),
    carQ != null && !all ? api.session(id, `car=${carQ}`) : api.session(id),
  ]);
  if (!ctx.current()) return;
  const s = base.session || full.session || {};
  const wk = s.weekendKey != null ? await maybe(`/api/archive/weekends/${encodeURIComponent(s.weekendKey)}`) : null;
  if (!ctx.current()) return;

  const drivers = driverMap(full.drivers || base.drivers);
  const me = s.playerCar;
  const car = all ? me : carQ ?? me;
  const nameOf = (c) => drivers.get(c)?.name || t('Vettura {n}', { n: c });
  const isMe = car === me;
  ctx.crumbs([
    { label: s.trackName || wk?.weekend?.trackName || t('Weekend'), href: s.weekendKey != null ? `#/weekend/${encodeURIComponent(s.weekendKey)}` : null },
    { label: s.sessionName || kindOf(s.kind).label },
  ]);

  const allLaps = full.laps || [];
  const carLaps = (base.laps && !all ? base.laps : allLaps.filter((l) => l.car === car)).slice().sort((a, b) => a.lap - b.lap);
  const sb = sessionBests(allLaps);
  const standings = [...(full.standings || base.standings || [])].sort((a, b) => (a.position || 99) - (b.position || 99));

  const siblings = (wk?.sessions || []).slice().sort((a, b) => a.startedAt - b.startedAt);
  const tabs = siblings.length > 1 ? `<nav class="sess-tabs" aria-label="${t('Sessioni del weekend')}">${siblings.map((x) => `<a href="#/session/${encodeURIComponent(x.id)}"${String(x.id) === String(s.id) ? ' aria-current="page"' : ''}>${kindBadge(x.kind)} ${esc(x.sessionName || '')}</a>`).join('')}</nav>` : '';

  const meta = [s.trackName, `${fmtDay(s.startedAt)} ${fmtHour(s.startedAt)}`, s.totalLaps ? t('{n} giri', { n: s.totalLaps }) : '', weatherText(s.weather)].filter(Boolean).map(esc).join(' · ');
  const mine = standings.find((x) => x.car === me);

  el.innerHTML = `
    <div class="page-head">
      <div><div class="eyebrow">${kindBadge(s.kind, true)}</div><h1>${esc(s.sessionName || kindOf(s.kind).label)}</h1><p class="sub">${meta}</p></div>
      <div class="stats">
        ${mine ? `<div class="stat"><span>${t('Posizione')}</span><b>${pos(mine.position)}</b></div>` : ''}
        ${mine ? `<div class="stat"><span>${t('Tuo miglior giro')}</span><b class="${mine.bestLapMs && mine.bestLapMs === sb.lap ? 't-purple' : ''}">${lapTime(mine.bestLapMs)}</b></div>` : ''}
        <div class="stat"><span>${t('Migliore della sessione')}</span><b class="t-purple">${lapTime(sb.lap)}</b></div>
      </div>
    </div>
    ${tabs}
    <div class="sess-tools">
      <a class="btn" href="/api/archive/sessions/${encodeURIComponent(id)}/export?format=csv${isMe ? '' : `&car=${car}`}" download>${t('Scarica giri (CSV)')}</a>
      <a class="btn" href="/api/archive/sessions/${encodeURIComponent(id)}/export?format=json" download>${t('Scarica sessione (JSON)')}</a>
      <button class="btn danger" type="button" data-delete="/api/archive/sessions/${encodeURIComponent(id)}" data-after="${s.weekendKey != null ? `#/weekend/${encodeURIComponent(s.weekendKey)}` : '#/'}" data-confirm="${esc(t('Eliminare questa sessione ({name}) con tutti i giri, le analisi e il debrief? Non si può annullare.', { name: s.sessionName || '' }))}">${t('Elimina sessione')}</button>
    </div>
    <section class="panel st-panel" id="debriefBox" aria-label="${t('Debrief')}" hidden></section>
    <section class="panel st-panel" id="analysesBox" aria-label="${esc(t('Analisi dell\'ingegnere giro per giro'))}" hidden></section>
    <div class="sess-grid">
      <section class="panel st-panel standings" aria-labelledby="h-st">
        <div class="panel-head"><h2 id="h-st">${t('Classifica')}</h2><span class="muted">${t('clic su un pilota per vedere i suoi giri')}</span></div>
        <div class="tbl-wrap">${standingsTable(standings, drivers, s, car, me, all, id)}</div>
      </section>
      <section class="panel st-panel" aria-labelledby="h-laps">
        <div class="panel-head">
          <h2 id="h-laps">${all ? t('Tutti i giri') : isMe ? t('I tuoi giri') : t('Giri di {who}', { who: esc(surname(nameOf(car))) })}</h2>
          <label class="sel"><span class="sr">${t('Pilota')}</span>
            <select id="carSel">${driverOptions(standings, drivers, me, car, all)}</select></label>
        </div>
        ${all ? '' : lapSummary(carLaps, sb)}
        <div class="tbl-wrap laps-wrap">${lapsTable(all ? allLaps : carLaps, sb, all, drivers)}</div>
      </section>
    </div>
    <div class="sess-grid2">
      <section class="panel st-panel" aria-labelledby="h-cr">
        <div class="panel-head"><h2 id="h-cr">${t(all || isMe ? 'Curve: dove perdi tempo' : 'Curve: dove perde tempo')}</h2><span class="muted">${all || isMe ? t('tuo miglior passaggio contro il più veloce') : t('{who} miglior passaggio contro il più veloce', { who: esc(surname(nameOf(base.laps?.[0]?.car ?? car))) })}</span></div>
        <div id="cornersBox"></div>
      </section>
      <div class="col-stack">
        <section class="panel st-panel" aria-labelledby="h-en">
          <div class="panel-head"><h2 id="h-en">${t('Energia per giro')}</h2><span class="muted">${all ? t('tuoi giri') : esc(surname(nameOf(car)))}</span></div>
          ${energyBlock(all ? allLaps.filter((l) => l.car === me).sort((a, b) => a.lap - b.lap) : carLaps)}
        </section>
        <section class="panel st-panel" aria-labelledby="h-ev">
          <div class="panel-head"><h2 id="h-ev">${t('Eventi')}</h2><span class="muted">${t('{n} registrati', { n: (full.events || base.events || []).length })}</span></div>
          ${eventsList(full.events || base.events || [], nameOf, me)}
        </section>
      </div>
    </div>`;

  renderDebrief(el.querySelector('#debriefBox'), id, ctx);
  renderAnalyses(el.querySelector('#analysesBox'), id, ctx);

  // selettore pilota
  el.querySelector('#carSel').addEventListener('change', (e) => {
    const v = e.target.value;
    location.hash = v === 'all' ? `#/session/${encodeURIComponent(id)}?all=1` : Number(v) === me ? `#/session/${encodeURIComponent(id)}` : `#/session/${encodeURIComponent(id)}?car=${v}`;
  });

  // curve
  const cornersBox = el.querySelector('#cornersBox');
  const cornersCtx = { id, list: base.corners?.list || full.corners?.list || [], report: base.corners?.report || [], car: all ? me : car, nameOf, carLaps: all ? allLaps.filter((l) => l.car === me) : carLaps, ctx };
  renderCorners(cornersBox, cornersCtx);
  cornersBox.addEventListener('click', (e) => {
    const tr = e.target.closest('tr[data-corner]');
    if (!tr || e.target.closest('a')) return;
    toggleCorner(cornersBox, cornersCtx, Number(tr.dataset.corner));
  });
  cornersBox.addEventListener('keydown', (e) => {
    const tr = e.target.closest('tr[data-corner]');
    if (tr && e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleCorner(cornersBox, cornersCtx, Number(tr.dataset.corner)); }
  });

  // grafico energia
  const cv = el.querySelector('#energyCv');
  if (cv) {
    const laps = all ? allLaps.filter((l) => l.car === me).sort((a, b) => a.lap - b.lap) : carLaps;
    const out = el.querySelector('#energyRead');
    let hover = null;
    const draw = () => { const hit = drawEnergyLaps(cv, laps, hover); cv._hit = hit; };
    const readout = (k) => {
      const l = laps[k];
      out.innerHTML = l ? `${t('Giro')} <b>${l.lap}</b> · ${t('scaricata')} <b>${MJ(l.deployedJ)}</b> · ${t('recuperata')} <b>${MJ(l.harvestedJ)}</b>${l.harvestLimitJ ? ` / ${MJ(l.harvestLimitJ)}` : ''} · ${t('batteria')} <b>${MJ(l.ersStart, 1)}→${MJ(l.ersEnd, 1)}</b> MJ${l.pit ? ` · ${t('box')}` : ''}` : t('Passa sul grafico per i valori di ogni giro.');
    };
    const move = (e) => {
      const r = cv.getBoundingClientRect();
      const k = cv._hit ? cv._hit(e.clientX - r.left) : null;
      if (k !== hover) { hover = k; draw(); readout(k); }
    };
    cv.addEventListener('pointermove', move);
    cv.addEventListener('pointerleave', () => { hover = null; draw(); readout(null); });
    cv.addEventListener('keydown', (e) => {
      if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
      e.preventDefault();
      hover = Math.max(0, Math.min(laps.length - 1, (hover ?? -1) + (e.key === 'ArrowRight' ? 1 : -1)));
      draw(); readout(hover);
    });
    draw(); readout(null);
    const ro = new ResizeObserver(() => draw());
    ro.observe(cv);
    ctx.onCleanup(() => ro.disconnect());
  }
}

// ---------------------------------------------------------------- calcoli
function sessionBests(laps) {
  const v = laps.filter((l) => l.valid && !l.pit);
  const m = (f) => { const a = v.map(f).filter((x) => x > 0); return a.length ? Math.min(...a) : null; };
  return { lap: m((l) => l.timeMs), sec: [m((l) => l.s1Ms), m((l) => l.s2Ms), m((l) => l.s3Ms)] };
}
function personalBests(laps) {
  const v = laps.filter((l) => l.valid);
  const m = (f) => { const a = v.map(f).filter((x) => x > 0); return a.length ? Math.min(...a) : null; };
  return { lap: m((l) => l.timeMs), sec: [m((l) => l.s1Ms), m((l) => l.s2Ms), m((l) => l.s3Ms)] };
}
const secCls = (v, pb, sb) => (!v ? '' : sb && v <= sb ? 't-purple' : pb && v <= pb ? 't-green' : '');

// ---------------------------------------------------------------- classifica
function standingsTable(rows, drivers, s, car, me, all, id) {
  if (!rows.length) return `<div class="empty">${t('Classifica non disponibile.')}</div>`;
  const race = s.kind === 'gara';
  const lead = rows[0];
  const best = Math.min(...rows.map((r) => r.bestLapMs || Infinity));
  const body = rows.map((r) => {
    const d = drivers.get(r.car) || {};
    let gap;
    if (race) {
      if (r === lead) gap = r.totalTimeS ? lapTime(r.totalTimeS * 1000) : '–';
      else if (r.totalTimeS == null || !lead.totalTimeS) gap = `<span class="t-muted">${esc(t(statusText(r.status)) || '–')}</span>`;
      else if ((lead.laps || 0) > (r.laps || 0)) gap = tn(lead.laps - r.laps, '+{n} giro', '+{n} giri');
      else gap = `+${(r.totalTimeS - lead.totalTimeS).toFixed(3)}`;
    } else {
      gap = r.bestLapMs ? (r.bestLapMs === best ? '–' : `+${((r.bestLapMs - best) / 1000).toFixed(3)}`) : '–';
    }
    const href = r.car === me ? `#/session/${encodeURIComponent(id)}` : `#/session/${encodeURIComponent(id)}?car=${r.car}`;
    const cls = [r.car === car && !all ? 'is-focus' : '', r.car === me ? 'is-player' : '', /dnf|ritir|dsq|squal/i.test(statusText(r.status)) ? 'is-out' : ''].join(' ');
    return `<tr class="${cls}" data-href="${href}" tabindex="0" aria-label="${esc(t('{name}, posizione {pos}', { name: d.name || '', pos: r.position }))}">
      <td class="c-pos">${r.position ?? '–'}</td>
      <td class="c-slab"><span class="slab" style="background:${teamColor(d)}">${esc(d.raceNumber ?? '')}</span></td>
      <td class="c-name" title="${esc(d.name || '')} · ${esc(teamName(d))}"><a href="${href}">${esc(surname(d.name) || `#${r.car}`)}</a>${r.car === me ? ` <span class="you">${t('tu')}</span>` : ''}</td>
      <td class="r ${r.bestLapMs && r.bestLapMs === best ? 't-purple' : ''}">${lapTime(r.bestLapMs)}</td>
      <td class="r">${gap}</td>
      <td class="r">${r.laps ?? '–'}</td>
      <td class="r">${r.pitStops ?? '–'}</td>
    </tr>`;
  }).join('');
  return `<table class="timing st-timing"><thead><tr><th class="c-pos">${t('Pos')}</th><th colspan="2">${t('Pilota')}</th><th class="r">${t('Migliore')}</th><th class="r">${t(race ? 'Distacco' : 'Dal migliore')}</th><th class="r">${t('Giri')}</th><th class="r" title="${t('Soste ai box')}">${t('Box')}</th></tr></thead><tbody>${body}</tbody></table>`;
}

function driverOptions(standings, drivers, me, car, all) {
  const seen = new Set();
  const opts = standings.map((r) => {
    seen.add(r.car);
    const d = drivers.get(r.car) || {};
    return `<option value="${r.car}"${!all && r.car === car ? ' selected' : ''}>${pos(r.position)} · ${esc(surname(d.name) || `#${r.car}`)}${r.car === me ? ` (${t('tu')})` : ''}</option>`;
  });
  for (const [c, d] of drivers) if (!seen.has(c)) opts.push(`<option value="${c}"${!all && c === car ? ' selected' : ''}>${esc(surname(d.name))}${c === me ? ` (${t('tu')})` : ''}</option>`);
  return `<option value="all"${all ? ' selected' : ''}>${t('Tutti i piloti, dal più veloce')}</option>${opts.join('')}`;
}

// ---------------------------------------------------------------- giri
function lapSummary(laps, sb) {
  const valid = laps.filter((l) => l.valid && !l.pit);
  if (!valid.length) return '';
  const pb = personalBests(laps);
  const bestLap = minBy(valid, (l) => l.timeMs);
  const times = valid.map((l) => l.timeMs / 1000);
  const ideal = pb.sec.every(Boolean) ? pb.sec.reduce((a, b) => a + b, 0) : null;
  const sd = stdev(times);
  return `<p class="lead laps-lead">${t('Migliore')} <b class="${bestLap.timeMs === sb.lap ? 't-purple' : 't-green'}">${lapTime(bestLap.timeMs)}</b> ${t('al giro {n}', { n: bestLap.lap })}
    · ${t('media')} <b>${lapTime(mean(times) * 1000)}</b> ${t('su {n} giri validi', { n: valid.length })}${sd != null ? ` · ${t('costanza')} <b>±${sd.toFixed(2)} s</b>` : ''}
    ${ideal ? ` · ${t('giro ideale (settori migliori)')} <b>${lapTime(ideal)}</b> <span class="t-muted">(${dS((ideal - bestLap.timeMs) / 1000)})</span>` : ''}</p>`;
}

function lapsTable(laps, sb, all, drivers) {
  if (!laps.length) return `<div class="empty">${t('Nessun giro completato salvato per questo pilota.')}</div>`;
  const byCar = new Map();
  for (const l of laps) { if (!byCar.has(l.car)) byCar.set(l.car, []); byCar.get(l.car).push(l); }
  const pbs = new Map([...byCar].map(([c, ls]) => [c, personalBests(ls)]));
  const rows = all ? [...laps].sort((a, b) => (b.valid - a.valid) || (a.pit - b.pit) || a.timeMs - b.timeMs) : laps;
  const energyKnown = laps.some((l) => l.deployedJ || l.harvestedJ || l.ersStart);
  const body = rows.map((l) => {
    const pb = pbs.get(l.car);
    const d = drivers.get(l.car) || {};
    const timeCls = !l.valid ? '' : l.timeMs === sb.lap ? 't-purple' : l.timeMs === pb.lap ? 't-green' : '';
    const diff = l.valid && pb.lap ? (l.timeMs - pb.lap) / 1000 : null;
    const ref = all ? sb.lap : pb.lap;
    const diffAll = l.valid && ref ? (l.timeMs - ref) / 1000 : null;
    const badges = [l.pit ? `<span class="badge pit">${t('BOX')}</span>` : '', !l.valid ? `<span class="badge out" title="${t('Giro non valido')}">${t('NV')}</span>` : ''].join('');
    const href = `#/lap/${encodeURIComponent(l.id)}`;
    return `<tr class="${!l.valid && !l.pit ? 'invalid' : ''} ${l.pit ? 'pitlap' : ''}" data-href="${href}" tabindex="0" aria-label="${esc(all ? t('Giro {n} di {who}, {time}: apri l\'analisi', { n: l.lap, who: d.name || '', time: lapTime(l.timeMs) }) : t('Giro {n}, {time}: apri l\'analisi', { n: l.lap, time: lapTime(l.timeMs) }))}">
      ${all ? `<td class="drvc"><i class="tick" style="background:${teamColor(d)}"></i>${esc(surname(d.name) || `#${l.car}`)}</td>` : ''}
      <td class="r"><a href="${href}">${l.lap}</a></td>
      <td class="r strong ${timeCls}">${lapTime(l.timeMs)}</td>
      <td class="r">${(all ? diffAll : diff) == null ? '' : (all ? diffAll : diff) === 0 ? `<span class="t-green">${t('best')}</span>` : dS(all ? diffAll : diff)}</td>
      <td class="r ${l.valid ? secCls(l.s1Ms, all ? null : pb.sec[0], sb.sec[0]) : ''}">${sectorTime(l.s1Ms)}</td>
      <td class="r ${l.valid ? secCls(l.s2Ms, all ? null : pb.sec[1], sb.sec[1]) : ''}">${sectorTime(l.s2Ms)}</td>
      <td class="r ${l.valid ? secCls(l.s3Ms, all ? null : pb.sec[2], sb.sec[2]) : ''}">${sectorTime(l.s3Ms)}</td>
      <td>${tyreChip(l.compound, l.tyreAge)}</td>
      <td class="r">${kg(l.fuelStart)}<span class="arr">→</span>${kg(l.fuelEnd)}</td>
      ${!energyKnown ? '' : !(l.deployedJ || l.harvestedJ || l.ersStart || l.ersEnd) ? `<td class="r t-muted" colspan="3" title="${t('Telemetria riservata: energia non disponibile')}">–</td>` : `<td class="r">${MJ(l.ersStart, 1)}<span class="arr">→</span>${MJ(l.ersEnd, 1)}</td><td class="r">${MJ(l.deployedJ)}</td><td class="r">${MJ(l.harvestedJ)}</td>`}
      <td><div class="badges">${badges}</div></td>
      <td class="r"><button class="lap-del" type="button" data-delete="/api/archive/laps/${encodeURIComponent(l.id)}" data-confirm="${esc(t('Eliminare il giro {n} ({time})? Spariscono anche la sua telemetria e i passaggi in curva.', { n: l.lap, time: lapTime(l.timeMs) }))}" title="${t('Elimina questo giro')}" aria-label="${t('Elimina il giro {n}', { n: l.lap })}">✕</button></td>
    </tr>`;
  }).join('');
  return `<table class="grid-table laps-table"><thead><tr>
    ${all ? `<th>${t('Pilota')}</th>` : ''}<th class="r">${t('Giro')}</th><th class="r">${t('Tempo')}</th><th class="r">${t(all ? 'Dal migliore' : 'Dal tuo best')}</th>
    <th class="r">S1</th><th class="r">S2</th><th class="r">S3</th><th>${t('Gomma')}</th><th class="r" title="${t('Carburante a inizio e fine giro (kg)')}">${t('Benzina kg')}</th>
    ${energyKnown ? `<th class="r" title="${t('Carica della batteria a inizio e fine giro (MJ)')}">${t('Batteria MJ')}</th><th class="r" title="${t('Energia scaricata nel giro (MJ)')}">${t('Usata')}</th><th class="r" title="${t('Energia recuperata nel giro (MJ)')}">${t('Recup.')}</th>` : ''}
    <th><span class="sr">${t('Stato')}</span></th><th><span class="sr">${t('Elimina')}</span></th></tr></thead><tbody>${body}</tbody></table>`;
}

// ---------------------------------------------------------------- curve
function renderCorners(box, c) {
  const list = new Map(c.list.map((x) => [x.n, x]));
  const rows = c.report.filter((r) => list.has(r.n));
  if (!rows.length) {
    box.innerHTML = `<div class="empty">${t('Nessun report delle curve: servono almeno un giro valido di questo pilota e il tracciato riconosciuto.')}</div>`;
    return;
  }
  const sorted = [...rows].sort((a, b) => (b.bestDeltaS ?? -1) - (a.bestDeltaS ?? -1));
  const maxD = Math.max(0.05, ...rows.map((r) => r.bestDeltaS ?? 0));
  const total = rows.reduce((a, r) => a + Math.max(0, r.bestDeltaS ?? 0), 0);
  const top = sorted.filter((r) => (r.bestDeltaS ?? 0) > 0.02).slice(0, 3);
  const lead = `<p class="lead">${t('Sommando i distacchi curva per curva il potenziale è <b>{s} s</b> al giro.', { s: total.toFixed(2) })}${top.length ? ` ${t('Inizia da {list}.', { list: top.map((r) => `<b>${esc(cornerTitle(list.get(r.n)))}</b> (${dS(r.bestDeltaS, 2)})`).join(', ') })}` : ` ${t('Sei già vicino al più veloce ovunque.')}`}</p>`;
  const body = sorted.map((r) => {
    const cn = list.get(r.n);
    const open = openCorner?.sid === c.id && openCorner.n === r.n;
    const fastest = (r.bestDeltaS ?? 1) <= 0.005;
    return `<tr data-corner="${r.n}" tabindex="0" class="${open ? 'sel' : ''}" aria-expanded="${open}">
      <td>${cornerCell(cn)}</td>
      <td class="r">${sec3(r.myBestMs)}</td>
      <td class="r t-muted">${sec3(r.myAvgMs)}</td>
      <td class="r">${sec3(r.sessionBestMs)}</td>
      <td class="who">${fastest ? `<span class="t-purple">${t('tu')}</span>` : esc(surname(r.sessionBestName || (r.sessionBestCar != null ? c.nameOf(r.sessionBestCar) : '')))}</td>
      <td class="r loss"><span class="${lossCls(r.bestDeltaS)}">${fastest ? t('migliore') : dS(r.bestDeltaS)}</span><i class="hbar ${lossCls(r.bestDeltaS)}" style="width:${Math.round(Math.min(1, Math.max(0, r.bestDeltaS ?? 0) / maxD) * 80)}px"></i></td>
      <td class="r t-muted">${r.myLaps ?? '–'}</td>
    </tr>${open ? `<tr class="cd-row"><td colspan="7"><div class="cd-box" id="cdBox">${t('Carico i passaggi…')}</div></td></tr>` : ''}`;
  }).join('');
  box.innerHTML = `${lead}<div class="tbl-wrap"><table class="grid-table corners-tbl"><thead><tr><th>${t('Curva')}</th><th class="r">${t('Tuo best')}</th><th class="r">${t('Media')}</th><th class="r">${t('Più veloce')}</th><th>${t('Di chi')}</th><th class="r">${t('Perdi')}</th><th class="r" title="${t('Passaggi validi')}">${t('Giri')}</th></tr></thead><tbody>${body}</tbody></table></div>
    <p class="muted foot">${t('Tempi in secondi dall\'entrata all\'uscita della curva. Clic su una curva per vedere i passaggi più veloci e confrontare i giri.')}</p>`;
  if (openCorner?.sid === c.id) loadCornerDetail(box, c, openCorner.n);
}

function toggleCorner(box, c, n) {
  openCorner = openCorner?.sid === c.id && openCorner.n === n ? null : { sid: c.id, n };
  renderCorners(box, c);
  box.querySelector(`tr[data-corner="${n}"]`)?.focus({ preventScroll: true });
}

async function loadCornerDetail(box, c, n) {
  let data;
  try { data = await api.corner(c.id, n); } catch (e) {
    const el = box.querySelector('#cdBox');
    if (el) el.innerHTML = `<span class="t-bad">${t('Passaggi non disponibili ({msg}).', { msg: esc(e.message) })}</span>`;
    return;
  }
  const el = box.querySelector('#cdBox');
  if (!el || openCorner?.n !== n || !c.ctx.current()) return;
  const runs = (data.runs || []).filter((r) => r.valid !== false);
  const mineRuns = runs.filter((r) => r.car === c.car);
  const myBest = mineRuns[0];
  // il mio giro più veloce (per confronto completo) se il miglior passaggio non è nella lista
  const myLapId = myBest?.lapId ?? minBy(c.carLaps.filter((l) => l.valid), (l) => l.timeMs)?.id;
  const topOthers = [];
  const seen = new Set();
  for (const r of runs) { if (r.car === c.car || seen.has(r.car)) continue; seen.add(r.car); topOthers.push(r); if (topOthers.length >= 5) break; }
  const show = [myBest, ...topOthers].filter(Boolean).sort((a, b) => a.timeMs - b.timeMs);
  const fmt = (v, u = '') => (v == null ? '–' : `${Math.round(v)}${u}`);
  const m0 = myBest?.metrics;
  const rows = show.map((r) => {
    const m = r.metrics || {};
    const isMine = r === myBest;
    const diff = myBest ? (r.timeMs - myBest.timeMs) / 1000 : null;
    const cmp = !isMine && myLapId != null ? `<a class="linkbtn" href="#/lap/${encodeURIComponent(myLapId)}?ref=${encodeURIComponent(r.lapId)}">${t('Confronta')}</a>` : isMine ? `<a class="linkbtn" href="#/lap/${encodeURIComponent(r.lapId)}">${t('Apri giro')}</a>` : '';
    // rosso = qui l'altro pilota ti batte
    const dv = (a, b) => (m0 && !isMine && a != null && b != null && Math.round(a - b) !== 0 ? ` <small class="${a - b > 0 ? 't-bad' : 't-green'}">${a - b > 0 ? '+' : '−'}${Math.abs(Math.round(a - b))}</small>` : '');
    return `<tr class="${isMine ? 'is-mine' : ''}">
      <td>${isMine ? `<b>${t('Tu')}</b>` : esc(surname(r.name || c.nameOf(r.car)))} <span class="t-muted">${t('G{n}', { n: r.lap })}</span></td>
      <td class="r">${sec3(r.timeMs)}${!isMine && diff != null ? ` <small class="${diff < 0 ? 't-bad' : 't-green'}">${dS(diff)}</small>` : ''}</td>
      <td class="r">${fmt(m.brakeD, ' m')}</td><td class="r">${fmt(m.entryV)}</td>
      <td class="r">${fmt(m.minV)}${dv(m.minV, m0?.minV)}</td><td class="r">${m.minGear ? `${m.minGear}ª` : '–'}</td>
      <td class="r">${fmt(m.throttleD, ' m')}</td><td class="r">${fmt(m.exitV)}${dv(m.exitV, m0?.exitV)}</td>
      <td class="r">${cmp}</td>
    </tr>`;
  }).join('');
  el.innerHTML = rows ? `<div class="tbl-wrap"><table class="grid-table cd-tbl"><thead><tr><th>${t('Passaggio')}</th><th class="r">${t('Tempo')}</th><th class="r">${t('Frenata')}</th><th class="r">${t('V entrata')}</th><th class="r">${t('V minima')}</th><th class="r">${t('Marcia')}</th><th class="r">${t('Gas pieno')}</th><th class="r">${t('V uscita')}</th><th><span class="sr">${t('Azioni')}</span></th></tr></thead><tbody>${rows}</tbody></table></div>
    <p class="muted foot">${t('Velocità in km/h, punti in metri dal traguardo. Il tuo miglior passaggio contro i più veloci (uno per pilota): in rosso dove l\'altro ti batte.')}</p>` : `<span class="t-muted">${t('Nessun passaggio valido registrato.')}</span>`;
}

// ---------------------------------------------------------------- energia
function energyBlock(laps) {
  if (!laps.length) return `<div class="empty">${t('Nessun giro.')}</div>`;
  if (!laps.some((l) => l.deployedJ || l.harvestedJ || l.ersStart)) return `<div class="empty">${t('Dati di energia non disponibili per questo pilota (telemetria riservata o non inviata dal gioco).')}</div>`;
  return `<div class="energy-chart"><canvas id="energyCv" tabindex="0" aria-label="${t('Energia scaricata e recuperata giro per giro; frecce sinistra e destra per scorrere i giri')}"></canvas></div>
    <p class="en-read" id="energyRead" aria-live="polite"></p>
    <p class="muted en-legend"><i class="sw" style="background:var(--ers)"></i>${t('scaricata')} <i class="sw" style="background:var(--info)"></i>${t('recuperata')} <i class="sw dash"></i>${t('limite di recupero')} <i class="sw" style="background:var(--ink)"></i>${t('batteria a inizio giro (MJ)')}</p>`;
}

// ---------------------------------------------------------------- eventi
function eventsList(events, nameOf, me) {
  const list = events.filter((e) => e.code !== 'STLG' && e.code !== 'BUTN');
  if (!list.length) return `<div class="empty">${t('Nessun evento registrato in questa sessione.')}</div>`;
  const involves = (e) => [e.vehicleIdx, e.otherVehicleIdx, e.overtakingVehicleIdx, e.beingOvertakenVehicleIdx, e.vehicle1Idx, e.vehicle2Idx].includes(me);
  return `<ol class="feed st-feed">${list.map((e) => {
    const [txt, cls] = eventText(e, nameOf);
    return `<li class="${involves(e) ? 'mine' : ''}"><time>${e.t != null ? clock(e.t) : ''}</time><span class="${cls}">${txt}</span></li>`;
  }).join('')}</ol>`;
}
