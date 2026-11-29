// Debrief di fine sessione nello Storico: sintesi, cosa è andato bene, cosa migliorare (curva per curva),
// piano per la sessione successiva. Si può rigenerare (es. dopo aver inserito la chiave Gemini).

import { esc } from '../format.js';
import { send, fresh } from './api.js';
import { t, getLang } from '../shared/i18n.js';

const AREA = { guida: 'Guida', energia: 'Energia', strategia: 'Strategia', gomme: 'Gomme' };

export async function renderDebrief(box, id, ctx) {
  let data;
  try { data = await fresh(`/api/archive/sessions/${encodeURIComponent(id)}/debrief`); } catch { box.hidden = true; return; }
  if (!ctx.current()) return;
  const d = data.debrief;
  const running = data.running;
  box.hidden = false;
  if (!d && !running) {
    box.innerHTML = `<div class="panel-head"><h2>${t('Debrief')}</h2></div>
      <p class="lead">${t('Nessun debrief per questa sessione.')} <button class="btn" type="button" data-regen>${t('Genera il debrief')}</button></p>`;
  } else if (!d || running) {
    box.innerHTML = `<div class="panel-head"><h2>${t('Debrief')}</h2></div><p class="lead">${t('L\'ingegnere sta scrivendo il debrief…')}</p>`;
  } else {
    const c = d.content || {};
    const by = d.status === 'ok' ? t('scritto con {model}', { model: { claude: 'Claude', gemini: 'Gemini', groq: 'Groq' }[d.model] || d.model }) : t('calcolato dall\'app (modello non disponibile)');
    const imp = (c.da_migliorare || []).map((x) => `<li>
        <span class="db-area">${esc(AREA[x.area] ? t(AREA[x.area]) : x.area || '')}${x.curva ? ` · ${t('curva {n}', { n: esc(x.curva) })}` : ''}</span>
        <p><b>${esc(x.problema || '')}</b></p>
        ${x.azione ? `<p class="db-act">${esc(x.azione)}</p>` : ''}
        ${x.guadagno_s ? `<span class="db-gain">≈ ${t('{s} s/giro', { s: Number(x.guadagno_s).toFixed(2) })}</span>` : ''}
      </li>`).join('');
    box.innerHTML = `<div class="panel-head"><h2>${t('Debrief')}</h2><span class="muted">${esc(by)} · ${new Date(d.createdAt).toLocaleString(getLang() === 'en' ? 'en-GB' : 'it-IT', { dateStyle: 'short', timeStyle: 'short' })} <button class="linkbtn" type="button" data-regen>${t('Rigenera')}</button> <button class="linkbtn danger-link" type="button" data-delete="/api/archive/sessions/${encodeURIComponent(id)}/debrief" data-confirm="${esc(t('Eliminare il debrief di questa sessione?'))}">${t('Elimina')}</button></span></div>
      <div class="debrief">
        <p class="db-sum">${esc(c.sintesi || '')}</p>
        ${imp ? `<div><h3>${t('Da migliorare')}</h3><ol class="db-imp">${imp}</ol></div>` : ''}
        <div class="db-side">
          ${(c.positivi || []).length ? `<div><h3>${t('Bene')}</h3><ul class="db-pos">${c.positivi.map((p) => `<li>${esc(p)}</li>`).join('')}</ul></div>` : ''}
          ${c.prossima_sessione ? `<div><h3>${t('Prossima sessione')}</h3><p>${esc(c.prossima_sessione)}</p></div>` : ''}
        </div>
        ${d.error && d.status !== 'ok' ? `<p class="muted">${t('Motivo: {msg}', { msg: esc(d.error) })}</p>` : ''}
      </div>`;
  }
  box.querySelector('[data-regen]')?.addEventListener('click', async () => {
    try { await send('POST', `/api/archive/sessions/${encodeURIComponent(id)}/debrief`); } catch (e) { alert(e.message); return; }
    box.innerHTML = `<div class="panel-head"><h2>${t('Debrief')}</h2></div><p class="lead">${t('L\'ingegnere sta scrivendo il debrief…')}</p>`;
    poll(box, id, ctx);
  });
  if (running) poll(box, id, ctx);
}

function poll(box, id, ctx) {
  const t = setInterval(async () => {
    if (!ctx.current()) { clearInterval(t); return; }
    try {
      const r = await fresh(`/api/archive/sessions/${encodeURIComponent(id)}/debrief`);
      if (!r.running) { clearInterval(t); renderDebrief(box, id, ctx); }
    } catch { clearInterval(t); }
  }, 2000);
  ctx.onCleanup(() => clearInterval(t));
}
