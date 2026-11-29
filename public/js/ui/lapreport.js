// Scheda "Analisi": l'analisi libera dell'ingegnere per ogni giro (temi scelti dal modello), messaggi radio,
// decisione di strategia, piano, istruzioni aperte, giri precedenti.

import { S } from '../store.js';
import { esc } from '../format.js';
import { setHTML } from './dom.js';
import { t, tn } from '../shared/i18n.js';

const AREA = { G: 'Guida', S: 'Strategia', Q: 'Qualifica', P: 'Prove' };
const BY = { claude: 'Claude', gemini: 'Gemini', groq: 'Groq', regole: 'regole dell\'app' };
let chosen = null; // giro scelto dall'utente (null = l'ultimo)
let cache = { lap: null, report: null };

export function initLapReport(body, onChange) {
  body.addEventListener('click', (e) => {
    const b = e.target.closest('[data-lap]');
    if (!b) return;
    const lap = Number(b.dataset.lap);
    chosen = S.analysis?.last?.lap === lap ? null : lap;
    if (chosen != null && cache.lap !== chosen) {
      fetch(`/api/analysis?lap=${lap}`).then((r) => (r.ok ? r.json() : null)).then((r) => { cache = { lap, report: r }; onChange(); }).catch(() => {});
    }
    onChange();
  });
}

export function renderLapReport(body) {
  const a = S.analysis;
  if (!a) { setHTML(body, `<div class="empty">${t('In attesa del server.')}</div>`); return; }
  const r = chosen != null ? (cache.lap === chosen ? cache.report : null) : a.last;
  const head = statusLine(a);
  if (!r) {
    const why = !a.active ? t('L\'analisi AI è spenta o manca una chiave Gemini/Groq (Radio → impostazioni). Intanto parlano le regole dell\'app.')
      : a.busy ? t('L\'ingegnere sta analizzando il giro…') : t('L\'analisi compare alla fine del primo giro completo.');
    setHTML(body, `<div class="lr-wrap">${head}<div class="empty">${why}</div></div>`);
    return;
  }
  // analisi libera (temi scelti dal modello); le analisi salvate prima avevano le risposte domanda per domanda
  const qs = new Map((r.questions || []).map((q) => [q.id, q.text]));
  const items = r.analisi || (r.risposte || []).map((x) => ({ tema: qs.get(x.id) || (AREA[x.id[0]] ? t(AREA[x.id[0]]) : x.id), testo: x.risposta }));
  const qa = items.length ? `<section class="lr-group"><ol>${items.map((x) => `
      <li>${x.tema ? `<span class="lr-q">${esc(x.tema)}</span>` : ''}<span class="lr-a">${esc(x.testo)}</span></li>`).join('')}</ol></section>` : '';
  const radio = (r.radio || []).map((m) => `<li class="${m.urgenza}">“${esc(m.testo)}”</li>`).join('');
  const mem = a.memory || {};
  const laps = (a.laps || []).slice(-12).reverse().map((x) => `<button type="button" data-lap="${x.lap}" class="${x.lap === r.lap ? 'on' : ''}" title="${esc(x.sintesi || '')}">${t('G{n}', { n: x.lap })}</button>`).join('');
  const html = `<div class="lr-wrap">
    ${head}
    <div class="lr-top">
      <div class="lr-sum"><b>${t('Giro {n}', { n: r.lap })}</b> · ${esc(t(BY[r.by] || r.by || ''))} · ${(r.ms / 1000).toFixed(1)} s<p>${esc(r.sintesi || '')}</p></div>
      ${laps ? `<div class="lr-laps" role="group" aria-label="${t('Giri analizzati')}">${laps}</div>` : ''}
    </div>
    ${radio ? `<div class="lr-radio"><h3>Radio</h3><ul>${radio}</ul></div>` : ''}
    ${r.strategia ? `<div class="lr-strat"><h3>${t('Decisione di strategia')}</h3><b>${esc(r.strategia.decisione)}</b>${r.strategia.piano ? ` · ${esc(r.strategia.piano)}` : ''}</div>` : ''}
    <div class="lr-mem">
      ${mem.plan ? `<div><h3>${t('Piano')}</h3><p>${esc(mem.plan)}</p></div>` : ''}
      ${mem.instructions?.length ? `<div><h3>${t('Istruzioni aperte')}</h3><ul>${mem.instructions.map((i) => `<li>${t('Curva {n}', { n: esc(i.corner) })} · ${esc(i.metric)}: ${esc(i.text)} <small>(${t('dal giro {n}', { n: i.lapGiven })})</small></li>`).join('')}</ul></div>` : ''}
      ${mem.hypotheses?.length ? `<div><h3>${t('Da verificare')}</h3><ul>${mem.hypotheses.map((h) => `<li>${esc(h)}</li>`).join('')}</ul></div>` : ''}
    </div>
    ${qa}
  </div>`;
  setHTML(body, html);
}

function statusLine(a) {
  const q = (a.queue || []).length;
  const bits = [a.busy ? `<span class="lr-busy">${t('analisi in corso…')}</span>` : null, q ? tn(q, '{n} messaggio in attesa del rettilineo', '{n} messaggi in attesa del rettilineo') : null,
    a.stats ? `${t('{n} giri analizzati', { n: a.stats.analyses })}${a.stats.failures ? ` · ${t('{n} non riusciti', { n: a.stats.failures })}` : ''}` : null,
    a.lastError ? `<span class="bad">${t('ultimo errore: {msg}', { msg: esc(a.lastError.message) })}</span>` : null].filter(Boolean);
  return bits.length ? `<div class="lr-status">${bits.join(' · ')}</div>` : '';
}
