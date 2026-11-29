// Analisi dell'ingegnere giro per giro nello Storico, con gli esiti delle previsioni misurati nel gioco.

import { esc } from '../format.js';
import { fresh } from './api.js';
import { t } from '../shared/i18n.js';

const BY = { claude: 'Claude', gemini: 'Gemini', groq: 'Groq', regole: 'regole' };
const AREA = { G: 'Guida', S: 'Strategia', Q: 'Qualifica', P: 'Prove' };
const TYPE = { degrado: 'Previsione del tempo sul giro', rientro: 'Posizione al rientro dai box', istruzione: 'Istruzione di guida', strategia: 'Decisione di strategia' };

export async function renderAnalyses(box, id, ctx) {
  let data;
  try { data = await fresh(`/api/archive/sessions/${encodeURIComponent(id)}/analyses`); } catch { box.hidden = true; return; }
  if (!ctx.current()) return;
  const { analyses = [], outcomes = [] } = data;
  if (!analyses.length && !outcomes.length) { box.hidden = true; return; }
  box.hidden = false;
  const byLap = new Map();
  for (const o of outcomes) (byLap.get(o.lap) ?? byLap.set(o.lap, []).get(o.lap)).push(o);
  const qText = (a, qid) => a.dossier?.questions?.find?.((q) => q.id === qid || q[0] === qid);
  const rows = analyses.map((a) => {
    const outs = byLap.get(a.lap) || [];
    // analisi libera (temi del modello); le analisi salvate prima avevano le risposte domanda per domanda
    const items = a.analisi || (a.risposte || []).map((r) => { const q = qText(a, r.id); return { tema: q?.text ?? q?.[1] ?? (AREA[r.id[0]] ? t(AREA[r.id[0]]) : r.id), testo: r.risposta }; });
    const qa = items.map((x) => `<div class="an-g">${x.tema ? `<h4>${esc(x.tema)}</h4>` : ''}<p>${esc(x.testo)}</p></div>`).join('');
    return `<details class="an-row">
      <summary><b>${t('G{n}', { n: a.lap })}</b><span class="an-sum">${esc(a.sintesi || '')}</span><span class="an-meta">${esc(BY[a.by] ? t(BY[a.by]) : a.by || '')}${outs.length ? ` · ${t('{n} esiti', { n: outs.length })}` : ''}</span></summary>
      ${(a.radio || []).length ? `<p class="an-radio">${a.radio.map((m) => `“${esc(m.testo)}”`).join(' ')}</p>` : ''}
      ${a.strategia ? `<p class="an-strat">${t('Strategia:')} <b>${esc(a.strategia.decisione)}</b>${a.strategia.piano ? ` · ${esc(a.strategia.piano)}` : ''}</p>` : ''}
      <div class="an-qa">${qa}</div>
      ${outs.length ? `<ul class="an-out">${outs.map(outcomeLi).join('')}</ul>` : ''}
    </details>`;
  }).join('');
  const orphan = outcomes.filter((o) => !analyses.some((a) => a.lap === o.lap));
  box.innerHTML = `<div class="panel-head"><h2>${t('Analisi dell\'ingegnere')}</h2><span class="muted">${t('{n} giri analizzati · gli esiti sono misurati nel gioco nei giri successivi', { n: analyses.length })}</span></div>
    <div class="an-list">${rows}${orphan.length ? `<div class="an-row an-extra"><h4>${t('Altri esiti')}</h4><ul class="an-out">${orphan.map(outcomeLi).join('')}</ul></div>` : ''}</div>`;
}

function outcomeLi(o) {
  const mark = o.ok == null ? '<i class="o-na">·</i>' : o.ok ? '<i class="o-ok">✓</i>' : '<i class="o-ko">✗</i>';
  let txt = '';
  const p = o.predicted || {}, r = o.outcome || {};
  if (o.type === 'degrado') txt = t('previsto {p} s, reale {r} s ({e} s)', { p: p.t?.toFixed?.(3), r: r.t?.toFixed?.(3), e: `${o.error > 0 ? '+' : ''}${o.error?.toFixed?.(3)}` });
  else if (o.type === 'rientro') txt = t('previsto P{p}, reale P{r}', { p: p.position, r: r.position });
  else if (o.type === 'istruzione') txt = `${t('curva {n}', { n: esc(p.corner) })} (${esc(p.metric)}): ${esc(p.text || '')} → ${t(r.gainS > 0 ? 'guadagnati {s} s in media su {n} giri' : 'persi {s} s in media su {n} giri', { s: Math.abs(r.gainS ?? 0).toFixed(2), n: r.laps })}`;
  else if (o.type === 'strategia') txt = `${esc(p.decisione || '')}${p.check?.status ? ` (${esc(p.check.status)})` : ''}${r.pitted != null ? ` → ${t(r.pitted ? 'sosta fatta' : 'sosta non fatta')}` : ''}`;
  return `<li>${mark}<span class="o-type">${TYPE[o.type] ? t(TYPE[o.type]) : o.type}</span> ${txt} <small>${esc(o.source || '')}</small></li>`;
}

// Pannello "Affidabilità dell'ingegnere" per la pagina Dati
export function reliabilityHTML(rel) {
  if (!rel) return '';
  const p = rel.predictions || [];
  const a = rel.analyses || {};
  const st = rel.strategy || {};
  const unit = { degrado: 's', rientro: t('posizioni'), istruzione: t('s guadagnati') };
  return `<section class="panel st-panel">
    <div class="panel-head"><h2>${t('Affidabilità dell\'ingegnere')}</h2><span class="muted">${t('previsioni controllate sui dati del gioco')}</span></div>
    <div class="rel">
      <div class="stat sm"><span>${t('Giri analizzati')}</span><b>${a.n ?? 0}</b></div>
      <div class="stat sm"><span>${t('Tempo medio')}</span><b>${a.avgSeconds ?? '–'}${a.avgSeconds != null ? ' s' : ''}</b></div>
      <div class="stat sm"><span>${t('Decisioni critiche')}</span><b>${st.n ?? 0}</b><small>${t('{c} confermate · {a} arbitrate', { c: st.confirmed ?? 0, a: st.arbitrated ?? 0 })}</small></div>
    </div>
    ${p.length ? `<table class="grid-table dati-tbl"><tbody>${p.map((x) => `<tr><td>${TYPE[x.type] ? t(TYPE[x.type]) : x.type}<small>${t('{n} misure', { n: x.n })}</small></td><td class="r"><b>${x.okPct}%</b> ${t('giuste')}${x.meanAbsError != null ? ` · ${t('errore medio')} ${x.meanAbsError} ${unit[x.type] || ''}` : ''}</td></tr>`).join('')}</tbody></table>` : `<p class="lead">${t('Gli esiti compaiono dopo le prime sessioni con l\'analisi AI attiva.')}</p>`}
    <p class="foot"><a class="btn" href="/api/archive/admin/dataset" download>${t('Scarica le analisi (JSONL)')}</a> <span class="muted">${t('dati del giro, analisi e esiti misurati')}</span></p>
  </section>`;
}
