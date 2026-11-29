// Vista 1: elenco dei weekend salvati

import { lapTime, esc } from '../format.js';
import { api } from './api.js';
import { kindBadge, fmtRange, fmtDay, pos, emptyState, minBy } from './util.js';
import { outlineSVG } from './charts.js';
import { t, tn } from '../shared/i18n.js';

export async function renderWeekends(el, ctx) {
  const [{ weekends = [] }, tracks] = await Promise.all([api.weekends(), api.tracks()]);
  if (!ctx.current()) return;
  ctx.crumbs([]);
  if (!weekends.length) {
    el.innerHTML = emptyState(
      t('Nessun weekend salvato'),
      t('Guida una sessione con l\'app aperta e la ritroverai qui: prove, qualifica e gara vengono salvate da sole, con tutti i giri, le curve e l\'energia, pronte per il debrief.'),
      `<a class="btn" href="./">${t('Apri la dashboard live')}</a>`,
    );
    return;
  }
  const outlines = new Map((tracks?.tracks || []).map((t) => [t.trackId, t.outline]));
  const nSess = weekends.reduce((a, w) => a + (w.sessions?.length || 0), 0);
  el.innerHTML = `
    <div class="page-head">
      <div><h1>${t('Weekend salvati')}</h1><p class="sub">${t('{n} weekend', { n: weekends.length })} · ${tn(nSess, '{n} sessione', '{n} sessioni')} · ${t('dal più recente')}</p></div>
    </div>
    <div class="wk-grid">${weekends.map((w) => card(w, outlines.get(w.trackId))).join('')}</div>`;
}

function card(w, outline) {
  const sess = [...(w.sessions || [])].sort((a, b) => a.startedAt - b.startedAt);
  const race = [...sess].reverse().find((s) => s.kind === 'gara');
  const quali = [...sess].reverse().find((s) => s.kind === 'qualifica');
  const final = race || quali || sess[sess.length - 1];
  const best = minBy(sess, (s) => s.bestLapMs);
  const laps = sess.reduce((a, s) => a + (s.playerLaps || 0), 0);
  const href = `#/weekend/${encodeURIComponent(w.key)}`;
  const rows = sess.map((s) => `
    <li><a href="#/session/${encodeURIComponent(s.id)}">
      ${kindBadge(s.kind)}
      <span class="nm">${esc(s.sessionName || '')}<small>${esc(fmtDay(s.startedAt))}</small></span>
      <span class="best ${s === best ? 't-purple' : ''}">${lapTime(s.bestLapMs)}</span>
      <span class="ps">${pos(s.position)}</span>
    </a></li>`).join('');
  return `<article class="wk-card">
    <a class="wk-link" href="${href}" aria-label="${esc(t('Apri il weekend di {track}', { track: w.trackName }))}">
      <div class="wk-map" aria-hidden="true">${outline ? outlineSVG(outline) : ''}</div>
      <div class="wk-title">
        <h2>${esc(w.trackName || t('Tracciato sconosciuto'))}</h2>
        <span class="sub">${esc(fmtRange(w.startedAt, w.endedAt))}</span>
      </div>
      <div class="wk-result">
        <span class="lbl">${final ? esc(t(final.kind === 'gara' ? 'Arrivo' : final.kind === 'qualifica' ? 'Qualifica' : 'Ultima sessione')) : ''}</span>
        <b>${final ? pos(final.position) : '–'}</b>
      </div>
    </a>
    <ol class="wk-sessions" aria-label="${t('Sessioni')}">${rows || `<li class="t-muted">${t('Nessuna sessione')}</li>`}</ol>
    <div class="wk-foot"><span>${t('Miglior giro')} <b class="t-purple">${lapTime(best?.bestLapMs)}</b></span><span>${t('{n} giri guidati', { n: laps })}</span>
      <button class="linkbtn danger-link" type="button" data-delete="/api/archive/weekends/${encodeURIComponent(w.key)}" data-confirm="${esc(t('Eliminare il weekend di {track} con tutte le sue sessioni, i giri e le analisi? Non si può annullare.', { track: w.trackName || t('questo circuito') }))}">${t('Elimina')}</button></div>
  </article>`;
}
