// Vista "Dati": spazio occupato, copia di sicurezza, compattazione, registrazioni da importare,
// note sul pilota ed eliminazione di weekend e sessioni.

import { esc, lapTime } from '../format.js';
import { send, fresh } from './api.js';
import { kindBadge, fmtDay, fmtRange } from './util.js';
import { reliabilityHTML } from './analyses.js';
import { t } from '../shared/i18n.js';

const mb = (b) => `${(b / 1048576).toFixed(b > 104857600 ? 0 : 1)} MB`;
const TOPIC = { curva: 'Curva', energia: 'Energia', strategia: 'Strategia', gomme: 'Gomme', stile: 'Stile di guida' };

export async function renderDati(el, ctx) {
  const [st, wk, notes] = await Promise.all([
    fresh('/api/archive/admin'),
    fresh('/api/archive/weekends'),
    fresh('/api/archive/notes').catch(() => ({ notes: [] })),
  ]);
  if (!ctx.current()) return;
  ctx.crumbs([{ label: t('Dati') }]);
  const jobs = new Map((st.imports || []).map((j) => [j.name, j]));
  const c = st.counts;
  el.innerHTML = `
    <div class="page-head">
      <div><h1>${t('Dati')}</h1><p class="sub">${t('Archivio <code>{file}</code> su questo computer · nulla viene inviato fuori', { file: esc(st.file) })}</p></div>
      <div class="stats">
        <div class="stat"><span>${t('Spazio occupato')}</span><b>${mb(st.sizeBytes)}</b></div>
        <div class="stat"><span>${t('Weekend')}</span><b>${c.weekends}</b></div>
        <div class="stat"><span>${t('Sessioni')}</span><b>${c.sessions}</b></div>
        <div class="stat"><span>${t('Giri')}</span><b>${c.laps}</b></div>
        <div class="stat"><span>${t('Telemetria')}</span><b>${mb(st.traceBytes)}</b></div>
      </div>
    </div>
    <div class="dati-grid">
      ${reliabilityHTML(st.reliability)}
      <section class="panel st-panel">
        <div class="panel-head"><h2>${t('Manutenzione')}</h2></div>
        <div class="dati-actions">
          <div><button class="btn" type="button" data-act="backup">${t('Crea una copia di sicurezza')}</button><p class="muted">${t('Copia completa dell\'archivio nella cartella <code>backups/</code>.')}</p></div>
          <div><button class="btn" type="button" data-act="vacuum">${t('Compatta l\'archivio')}</button><p class="muted">${t('Recupera lo spazio lasciato dalle sessioni eliminate.')}</p></div>
          <div><button class="btn danger" type="button" data-act="wipe">${t('Svuota tutto lo storico')}</button><p class="muted">${t('Elimina weekend, sessioni, giri, analisi, debrief e note sul pilota. Restano solo i tracciati dei circuiti. Fai prima una copia di sicurezza se vuoi poter tornare indietro.')}</p></div>
          <p class="dati-msg" id="datiMsg" role="status"></p>
        </div>
      </section>
      <section class="panel st-panel">
        <div class="panel-head"><h2>${t('Registrazioni')}</h2><span class="muted">${t('file .f1rec nella cartella recordings/')}</span></div>
        ${st.recordings.length ? `<table class="grid-table dati-tbl"><tbody>${st.recordings.map((r) => {
          const j = jobs.get(r.name);
          const state = !j ? '' : j.status === 'running' ? t('importazione…') : j.status === 'error' ? t('errore: {msg}', { msg: esc(j.error || '') }) : `${t('importata: {n} sessioni', { n: j.result?.sessions?.length ?? 0 })}${j.result?.skipped ? `, ${t('{n} già presenti', { n: j.result.skipped })}` : ''}`;
          return `<tr><td>${esc(r.name)}<small>${fmtDay(r.modifiedAt)} · ${mb(r.sizeBytes)}</small></td><td class="r">${state ? `<span class="muted">${state}</span> ` : ''}<button class="btn" type="button" data-import="${esc(r.name)}"${j?.status === 'running' ? ' disabled' : ''}>${t('Importa')}</button></td></tr>`;
        }).join('')}</tbody></table>` : `<p class="lead">${t('Nessuna registrazione. Usa il pulsante <b>Registra</b> nella dashboard per salvare i pacchetti di una sessione.')}</p>`}
      </section>
      <section class="panel st-panel">
        <div class="panel-head"><h2>${t('Note sul pilota')}</h2><span class="muted">${t('abitudini che l\'ingegnere ricorda tra le sessioni')}</span></div>
        ${notes.notes.length ? `<ul class="dati-notes">${notes.notes.map((n) => `<li><span class="db-area">${esc(TOPIC[n.topic] ? t(TOPIC[n.topic]) : n.topic)}${n.cornerN != null ? ` · ${t('curva {n}', { n: n.cornerN })}` : ''}${n.hits > 1 ? ` · ${t('{n} volte', { n: n.hits })}` : ''}</span><p>${esc(n.note)}</p><button class="linkbtn" type="button" data-note="${n.id}">${t('Dimentica')}</button></li>`).join('')}</ul>` : `<p class="lead">${t('Ancora nessuna nota: nascono dai debrief di fine sessione.')}</p>`}
      </section>
      <section class="panel st-panel dati-wide">
        <div class="panel-head"><h2>${t('Weekend e sessioni')}</h2><span class="muted">${t('l\'eliminazione non si può annullare')}</span></div>
        ${(wk.weekends || []).length ? `<table class="grid-table dati-tbl"><tbody>${wk.weekends.map((w) => `
          <tr class="wk-row"><td><b>${esc(w.trackName || t('Tracciato sconosciuto'))}</b><small>${esc(fmtRange(w.startedAt, w.endedAt))}</small></td><td class="r"><button class="btn danger" type="button" data-del-wk="${esc(w.key)}" data-label="${esc(w.trackName || '')}">${t('Elimina weekend')}</button></td></tr>
          ${(w.sessions || []).map((s) => `<tr><td class="ind">${kindBadge(s.kind)} <a href="#/session/${encodeURIComponent(s.id)}">${esc(s.sessionName || '')}</a> <small>${t('{n} giri', { n: s.playerLaps })} · ${lapTime(s.bestLapMs)}</small></td><td class="r"><button class="linkbtn" type="button" data-del-s="${s.id}" data-label="${esc(s.sessionName || '')}">${t('Elimina')}</button></td></tr>`).join('')}`).join('')}</tbody></table>` : `<p class="lead">${t('Nessun weekend salvato.')}</p>`}
      </section>
    </div>`;

  const msg = el.querySelector('#datiMsg');
  const again = () => renderDati(el, ctx);
  // un solo gestore per la vista (viene sostituito a ogni aggiornamento e tolto quando si cambia pagina)
  ctx.onCleanup(() => { el.onclick = null; });
  el.onclick = async (e) => {
    const b = e.target.closest('button');
    if (!b || !ctx.current()) return;
    try {
      if (b.dataset.act === 'backup') {
        b.disabled = true;
        const r = await send('POST', '/api/archive/admin/backup');
        msg.textContent = t('Copia salvata: backups/{file} ({size})', { file: r.file, size: mb(r.sizeBytes) });
        b.disabled = false;
      } else if (b.dataset.act === 'vacuum') {
        b.disabled = true;
        const r = await send('POST', '/api/archive/admin/vacuum');
        msg.textContent = t('Archivio compattato: da {a} a {b}', { a: mb(r.before), b: mb(r.after) });
        b.disabled = false;
      } else if (b.dataset.act === 'wipe') {
        const ok = prompt(t('Per eliminare TUTTO lo storico scrivi ELIMINA (in maiuscolo). Non si può annullare.'));
        if (ok !== 'ELIMINA') return;
        b.disabled = true;
        const r = await send('DELETE', '/api/archive/all?conferma=ELIMINA');
        msg.textContent = t('Storico svuotato: {n} sessioni eliminate.', { n: r.sessions });
        again();
      } else if (b.dataset.import) {
        await send('POST', '/api/archive/admin/import', { name: b.dataset.import });
        b.disabled = true;
        watchImports(el, ctx, again);
      } else if (b.dataset.note) {
        await send('DELETE', `/api/archive/notes/${b.dataset.note}`);
        again();
      } else if (b.dataset.delS) {
        if (!confirm(t('Eliminare la sessione "{name}" con tutti i suoi giri? Non si può annullare.', { name: b.dataset.label }))) return;
        await send('DELETE', `/api/archive/sessions/${b.dataset.delS}`);
        again();
      } else if (b.dataset.delWk) {
        if (!confirm(t('Eliminare l\'intero weekend di {track}? Tutte le sessioni e i giri andranno persi.', { track: b.dataset.label }))) return;
        await send('DELETE', `/api/archive/weekends/${encodeURIComponent(b.dataset.delWk)}`);
        again();
      }
    } catch (err) {
      msg.textContent = err.message;
      b.disabled = false;
    }
  };
  if ((st.imports || []).some((j) => j.status === 'running')) watchImports(el, ctx, again);
}

function watchImports(el, ctx, again) {
  const t = setInterval(async () => {
    if (!ctx.current()) { clearInterval(t); return; }
    const st = await fresh('/api/archive/admin').catch(() => null);
    if (!st || !(st.imports || []).some((j) => j.status === 'running')) { clearInterval(t); again(); }
  }, 1500);
  ctx.onCleanup(() => clearInterval(t));
}
