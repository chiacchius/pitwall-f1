// Pannello Strategia (mio pilota): prima la decisione, poi i numeri che la sostengono.
// Dati: S.strategy dal motore di strategia del server (degrado misurato, perdita al pit, piano, rientro, rivali).

import { compound } from '../shared/constants.js';
import { esc } from '../format.js';
import { t } from '../shared/i18n.js';

const f1 = (v) => (v == null ? '–' : Number(v).toFixed(1));
const sign = (v, d = 1) => (v == null ? '–' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(d)}`);
const chip = (c) => {
  const x = compound(c);
  return `<span class="tchip" style="--c:${x.color}" title="${esc(t(x.name))}">${x.short}</span>`;
};

export function strategyHTML(snap, { lap, totalLaps, lapAnalysis = null } = {}) {
  const a = snap?.analysis;
  if (!a) return '';
  const out = [aiHTML(snap.ai, lapAnalysis)];
  if (a.race) out.push(decisionRace(a, totalLaps));
  else if (snap.quali) out.push(decisionQuali(snap.quali));
  else if (a.longRuns) out.push(longRunsHTML(a.longRuns));
  if (a.race) out.push(rivalsHTML(a));
  out.push(tyreHTML(a));
  const facts = [];
  if (a.race) facts.push([t('Perdita al pit'), `${f1(a.pitLoss.s)} s`, a.pitLoss.from === 'misurata' ? t('misurata su {n} soste', { n: a.pitLoss.n }) : t('stima: si aggiorna con le prime soste')]);
  if (a.fuel) {
    const m = a.fuel.marginLaps;
    facts.push([t('Carburante'), `<b class="${m < -0.15 ? 'bad' : 'good'}">${t('{n} giri', { n: sign(m, 2) })}</b>`, a.fuel.saveKgPerLap ? t('risparmia {n} kg/giro', { n: a.fuel.saveKgPerLap }) : a.fuel.perLap ? t('{n} kg/giro', { n: a.fuel.perLap }) : '']);
  }
  if (a.weather?.rainIn) facts.push([t('Pioggia'), `≈ ${t('{n} giri', { n: a.weather.rainIn.laps })}`, t('{pct}% tra {min}′', { pct: a.weather.rainIn.pct, min: a.weather.rainIn.min })]);
  if (a.weather?.advice) facts.push([t('Meteo'), `<b class="bad">${esc(a.weather.advice)}</b>`, '']);
  if (facts.length) out.push(`<div class="sfacts">${facts.map(([k, v, n]) => `<div><span>${k}</span>${v.startsWith('<b') ? v : `<b>${v}</b>`}${n ? `<small>${esc(n)}</small>` : ''}</div>`).join('')}</div>`);
  const calls = (snap.calls || []).slice(-3).reverse();
  if (calls.length) out.push(`<ol class="scalls">${calls.map((c) => `<li class="${c.level}"><b>${t('G{n}', { n: c.lap })}</b> ${esc(c.title)}</li>`).join('')}</ol>`);
  return out.join('');
}

// ---------------------------------------------------------------- decisione dello stratega AI
const MODEL = { claude: 'Claude Sonnet', gemini: 'Gemini', groq: 'Groq', regole: 'regole dell\'app' };

// Chi decide la strategia e l'ultima decisione: Claude Sonnet a fine giro (analisi dell'ingegnere) e nei momenti
// decisivi (stratega, con seconda opinione di Groq e arbitro Gemini Flash); Gemini e Groq di riserva
function aiHTML(ai, la) {
  if (!ai) return '';
  if (!ai.enabled) return `<div class="ai-dec off"><span class="ai-tag">${t('Strategia: solo regole dell\'app')}</span><small>${t('Lo stratega AI è spento (Radio → impostazioni).')}</small></div>`;
  const lap = la?.last?.strategia ? la.last : null;
  const evt = ai.last;
  // la decisione più recente tra fine giro e momento decisivo
  const last = ai.last; // decisione sui momenti decisivi (in ogni modalità)
  const useEvt = last && (!lap || (last.at || 0) > (lap.at || 0));
  const busy = (useEvt ? ai.busy : la?.busy) ? `<span class="ai-busy">${t('sta ragionando…')}</span>` : '';
  const who = t('Decide Claude Sonnet: a fine giro e nei momenti decisivi (box, safety car, pioggia, undercut), con seconda opinione di Groq. Riserva: Gemini.');
  if (!lap && !evt) {
    const err = ai.lastError ? `<small class="bad">${esc(ai.lastError.message)}: ${t('parlano le regole dell\'app.')}</small>` : '';
    return `<div class="ai-dec"><span class="ai-tag">${t('Strategia AI')} ${busy}</span><small>${who} ${t('La prima decisione arriva a fine giro.')}</small>${err}</div>`;
  }
  if (useEvt) {
    const d = evt;
    const conf = d.confidenza != null ? ` · ${t('fiducia {n}%', { n: Math.round(d.confidenza * 100) })}` : '';
    return `<div class="ai-dec">
      <span class="ai-tag">${t('Momento decisivo')} · ${t(MODEL[d.by] || d.by || '')}${d.lap ? ` · ${t('G{n}', { n: d.lap })}` : ''}${conf} ${busy}</span>
      <div class="ai-head">${esc(d.decisione)}${d.piano ? ` <span class="ai-plan">${esc(d.piano)}</span>` : ''}</div>
      ${d.parla ? `<p class="ai-radio">“${esc(d.radio)}”</p>` : ''}
      ${d.motivazione ? `<p class="ai-why">${esc(d.motivazione)}</p>` : ''}
      <small>${who}</small>
    </div>`;
  }
  const why = (lap.analisi || []).find((x) => /strateg/i.test(x.tema || ''))?.testo || '';
  return `<div class="ai-dec">
    <span class="ai-tag">${t('Fine giro {lap}', { lap: t('G{n}', { n: lap.lap }) })} · ${t(MODEL[lap.by] || lap.by || '')} ${busy}</span>
    <div class="ai-head">${esc(lap.strategia.decisione)}${lap.strategia.piano ? ` <span class="ai-plan">${esc(lap.strategia.piano)}</span>` : ''}</div>
    ${why ? `<p class="ai-why">${esc(why)}</p>` : ''}
    <small>${who}</small>
  </div>`;
}

// ---------------------------------------------------------------- gara: il calcolo
function decisionRace(a, totalLaps) {
  const p = a.plan;
  const best = p?.best;
  let head, sub = '';
  if (!best) head = a.lapsLeft <= 1 ? t('Ultimo giro: porta a casa') : t('Piano in calcolo…');
  else if (!best.stops.length) head = t('Nessuna sosta: arriva in fondo');
  else {
    const s = best.stops[0];
    const now = s.lap === a.lap;
    head = now ? `${t('Box questo giro')} ${chip(s.compound)}` : `${t('Box giro {n}', { n: s.lap })} ${chip(s.compound)}`;
    if (best.stops[1]) head += ` <span class="then">${t('poi {lap}', { lap: t('G{n}', { n: best.stops[1].lap }) })} ${chip(best.stops[1].compound)}</span>`;
    if (p.window) sub = t('finestra G{a}–{b}', { a: p.window.from, b: p.window.to });
  }
  const alt = p?.oneStop && p?.twoStop ? t('1 sosta {a} s · 2 soste {b} s', { a: sign(p.oneStop.total - (best?.total ?? p.oneStop.total)), b: sign(p.twoStop.total - (best?.total ?? p.twoStop.total)) }) : '';
  const rj = a.rejoin ? `${t('Se entri ora:')} <b>P${a.rejoin.position}</b>${a.rejoin.ahead ? ` · ${t('{s} s dietro {name}', { s: f1(a.rejoin.ahead.gap), name: esc(a.rejoin.ahead.name) })}` : ''}${a.rejoin.behind ? ` · ${t('{s} s su {name}', { s: f1(a.rejoin.behind.gap), name: esc(a.rejoin.behind.name) })}` : ''}` : '';
  return `<div class="decision calc${best?.stops[0]?.lap === a.lap ? ' now' : ''}">
    <span class="calc-tag">${t('Calcolo del muretto')}</span>
    <div class="d-head">${head}</div>
    ${sub || alt ? `<div class="d-sub">${[sub, alt].filter(Boolean).join(' · ')}${p?.gameWindow ? ` · ${t('gioco: G{a}–{b}', { a: p.gameWindow.ideal, b: p.gameWindow.latest })}` : ''}</div>` : ''}
    ${windowBar(a, totalLaps)}
    ${rj ? `<div class="d-rejoin">${rj}</div>` : ''}
  </div>`;
}

// Barra dei giri: giro attuale, finestra utile, sosta ottimale, finestra del gioco
function windowBar(a, totalLaps) {
  const total = totalLaps || a.lap + a.lapsLeft - 1;
  if (!total || total < 2) return '';
  const pct = (l) => `${Math.max(0, Math.min(100, ((l - 1) / (total - 1)) * 100)).toFixed(1)}%`;
  const parts = [];
  const w = a.plan?.window;
  if (w) parts.push(`<i class="wb-win" style="left:${pct(w.from)};width:calc(${pct(w.to)} - ${pct(w.from)} + 4px)"></i>`);
  const g = a.plan?.gameWindow;
  if (g) parts.push(`<i class="wb-game" style="left:${pct(g.ideal)};width:calc(${pct(g.latest)} - ${pct(g.ideal)} + 2px)" title="${t('Finestra indicata dal gioco')}"></i>`);
  for (const s of a.plan?.best?.stops || []) parts.push(`<i class="wb-stop" style="left:${pct(s.lap)}" title="${t('Sosta ottimale: giro {n}', { n: s.lap })}"></i>`);
  parts.push(`<i class="wb-now" style="left:${pct(a.lap)}" title="${t('Giro attuale')}"></i>`);
  return `<div class="wbar" aria-hidden="true">${parts.join('')}</div><div class="wbar-axis"><span>${t('G{n}', { n: 1 })}</span><span>${t('G{n}', { n: total })}</span></div>`;
}

function decisionQuali(q) {
  const mm = Math.floor(q.timeLeft / 60), ss = String(q.timeLeft % 60).padStart(2, '0');
  const enough = q.timeLeft >= q.runNeedS;
  let head;
  if (q.cutoff && q.margin != null) head = q.margin >= 0 ? t('Dentro: {s} s sul P{p}', { s: sign(q.margin, 3), p: q.cutoff + 1 }) : t('Fuori: {s} s dal P{p}', { s: sign(q.margin, 3), p: q.cutoff });
  else head = q.position ? `P${q.position}` : t('Nessun tempo');
  return `<div class="decision ${q.margin != null && q.margin < 0 ? 'now' : ''}">
    <div class="d-head">${head}</div>
    <div class="d-sub">${t('{time} rimasti · un tentativo ≈ {min}′', { time: `${mm}:${ss}`, min: Math.round(q.runNeedS / 60 * 10) / 10 })} ${enough ? '' : `· <b class="bad">${t('non c\'è più tempo')}</b>`}${q.refName ? ` · ${t('riferimento {name}', { name: esc(q.refName) })}` : ''}</div>
    ${q.evolution ? `<div class="d-rejoin">${t('Pista: {s} s ogni 10′', { s: sign(q.evolution.per10min, 2) })}</div>` : ''}
  </div>`;
}

function longRunsHTML(lr) {
  if (!lr.mine.length) return `<div class="decision"><div class="d-head">${t('Prove: fai uno stint di almeno 4 giri')}</div><div class="d-sub">${t('Serve per misurare passo e degrado delle gomme.')}</div></div>`;
  const rows = lr.mine.map((r) => {
    const ref = lr.best.find((b) => b.compound === r.compound);
    const d = ref ? r.avgFuelCorr - ref.avgFuelCorr : null;
    return `<tr><td>${chip(r.compound)}</td><td>${t('{n} giri', { n: r.laps })}</td><td>${f1(r.avg)}</td><td>${r.deg != null ? t('{n}/g', { n: sign(r.deg, 3) }) : '–'}</td><td class="${d > 0 ? 'bad' : 'good'}">${d != null ? t('{s} su {name}', { s: sign(d, 2), name: esc(ref.name) }) : ''}</td></tr>`;
  }).join('');
  return `<div class="decision"><div class="d-head">${t('Long run')}</div><table class="lr">${rows}</table></div>`;
}

// ---------------------------------------------------------------- rivali vicini
function rivalsHTML(a) {
  const row = (x, side) => {
    if (!x) return '';
    const tr = x.trend == null ? '' : x.trend > 0.05 ? `<span class="tr up" title="${t('Il distacco cresce')}">▲ ${x.trend.toFixed(2)}</span>` : x.trend < -0.05 ? `<span class="tr down" title="${t('Il distacco cala')}">▼ ${Math.abs(x.trend).toFixed(2)}</span>` : '<span class="tr">=</span>';
    const flags = [];
    if (x.inPit) flags.push(`<em class="pit">${t('box')}</em>`);
    if (x.undercutThreat) flags.push('<em class="bad">undercut</em>');
    if (x.undercutWorks) flags.push(`<em class="good">${t('undercut possibile')}</em>`);
    if (x.lapsTo1s != null) flags.push(`<em>${t('a 1 s tra {n} g', { n: x.lapsTo1s })}</em>`);
    return `<div class="rival ${side}"><span class="side">${side === 'ahead' ? t('Davanti') : t('Dietro')}</span><b>${esc(x.name)}</b><span class="gap">${f1(x.gap)}</span>${tr}${x.compound != null ? `<span>${chip(x.compound)}${x.age ?? ''}</span>` : ''}<span class="flags">${flags.join('')}</span></div>`;
  };
  const html = row(a.ahead, 'ahead') + row(a.behind, 'behind');
  return html ? `<div class="rivals">${html}</div>` : '';
}

// ---------------------------------------------------------------- gomma attuale
function tyreHTML(a) {
  const ty = a.tyre;
  if (!ty) return '';
  const life = ty.life || 1;
  const used = Math.min(100, (ty.age / life) * 100);
  const cls = used > 90 ? 'bad' : used > 70 ? 'warn' : 'good';
  return `<div class="tyrelife">
    <span>${chip(ty.compound)} ${t('{n} giri', { n: ty.age })}${ty.wear != null ? ` · ${t('usura {n}%', { n: ty.wear })}` : ''}</span>
    <div class="tl-bar"><i class="${cls}" style="width:${used.toFixed(0)}%"></i></div>
    <small>${ty.deg != null ? t('degrado {n} s/giro', { n: ty.deg.toFixed(3) }) : ''}${ty.lapsToLife != null ? ` · ${t('vita utile')} ${ty.lapsToLife > 0 ? t('ancora {n} giri', { n: ty.lapsToLife }) : t('superata')}` : ''}${ty.lapsTo70 != null ? ` · ${t('70% tra {n} g', { n: ty.lapsTo70 })}` : ''}</small>
  </div>`;
}
