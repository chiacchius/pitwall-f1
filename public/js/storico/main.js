// Storico: debrief dei weekend salvati. Router su hash:
//   #/                       elenco dei weekend
//   #/weekend/<key>          panoramica del weekend
//   #/session/<id>?car=N     sessione (classifica, giri, curve, energia, eventi); ?all=1 tutti i giri
//   #/lap/<id>?ref=<id>      giro contro un riferimento (grafici sincronizzati + mappa)
//   #/dati                   gestione dell'archivio: spazio, copie, registrazioni, note, eliminazioni

import { esc } from '../format.js';
import { emptyState } from './util.js';
import { renderWeekends } from './weekends.js';
import { renderWeekend } from './weekend.js';
import { renderSession } from './session.js';
import { renderLap } from './lap.js';
import { renderDati } from './dati.js';
import { send } from './api.js';
import { loadLocale, translateDom, t } from '../shared/i18n.js';

const view = document.getElementById('view');
const crumbsEl = document.getElementById('crumbs');
let token = 0;
let cleanups = [];
let lastPath = '';

function parse() {
  const h = location.hash.replace(/^#/, '') || '/';
  const [p, qs] = h.split('?');
  return { path: p, parts: p.split('/').filter(Boolean).map(decodeURIComponent), q: new URLSearchParams(qs || '') };
}

function setCrumbs(items) {
  const all = [{ label: t('Weekend'), href: '#/' }, ...items];
  crumbsEl.innerHTML = all.map((c, k) => {
    const last = k === all.length - 1;
    return `<li>${last || !c.href ? `<span${last ? ' aria-current="page"' : ''}>${esc(c.label)}</span>` : `<a href="${esc(c.href)}">${esc(c.label)}</a>`}</li>`;
  }).join('');
  document.title = [...items.map((c) => c.label).reverse(), t('Storico · Pit Wall')].join(' · ');
}

async function route() {
  const my = ++token;
  for (const fn of cleanups) { try { fn(); } catch { /* niente */ } }
  cleanups = [];
  const { path, parts, q } = parse();
  const samePage = path === lastPath;
  lastPath = path;
  const scrollY = window.scrollY;
  // indicatore di caricamento solo se la risposta tarda
  const slow = setTimeout(() => { if (my === token) view.setAttribute('aria-busy', 'true'); }, 160);
  const ctx = {
    current: () => my === token,
    crumbs: setCrumbs,
    onCleanup: (fn) => cleanups.push(fn),
  };
  try {
    const [kind, id] = parts;
    if (!kind) await renderWeekends(view, ctx);
    else if (kind === 'weekend' && id) await renderWeekend(view, ctx, id);
    else if (kind === 'session' && id) await renderSession(view, ctx, id, q);
    else if (kind === 'lap' && id) await renderLap(view, ctx, id, q);
    else if (kind === 'dati') await renderDati(view, ctx);
    else {
      setCrumbs([{ label: t('Pagina sconosciuta') }]);
      view.innerHTML = emptyState(t('Pagina non trovata'), t('Questo indirizzo non corrisponde a nessuna vista dello storico.'), `<a class="btn" href="#/">${t('Vai all\'elenco dei weekend')}</a>`);
    }
    if (my === token) {
      if (samePage) window.scrollTo(0, scrollY);
      else { window.scrollTo(0, 0); view.focus({ preventScroll: true }); }
    }
  } catch (e) {
    if (my !== token) return;
    console.error(e);
    setCrumbs([{ label: t('Errore') }]);
    const notFound = e.status === 404;
    view.innerHTML = notFound
      ? emptyState(t('Non trovato'), t('{msg}. Forse è stato eliminato o il collegamento è vecchio.', { msg: esc(e.message || t('Elemento non presente nell\'archivio')) }), `<a class="btn" href="#/">${t('Torna all\'elenco dei weekend')}</a>`)
      : emptyState(t('Archivio non disponibile'), t('Non riesco a leggere i dati salvati ({msg}). Controlla che l\'app sia avviata con <code>npm start</code> e ricarica la pagina.', { msg: esc(e.message || t('errore sconosciuto')) }), `<button class="btn" type="button" data-retry>${t('Riprova')}</button>`);
  } finally {
    clearTimeout(slow);
    if (my === token) view.removeAttribute('aria-busy');
  }
}

view.addEventListener('click', (e) => { if (e.target.closest('[data-retry]')) route(); });
// Pulsanti "Elimina" di tutte le viste: data-delete = indirizzo, data-confirm = domanda, data-after = pagina dopo
view.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-delete]');
  if (!b) return;
  e.preventDefault();
  e.stopPropagation();
  if (!confirm(b.dataset.confirm || t('Eliminare? Non si può annullare.'))) return;
  b.disabled = true;
  try {
    await send('DELETE', b.dataset.delete);
    const after = b.dataset.after;
    if (after && after !== location.hash) location.hash = after;
    else route();
  } catch (err) {
    b.disabled = false;
    alert(t('Eliminazione non riuscita: {msg}', { msg: err.message }));
  }
});
// righe di tabella cliccabili: l'intera riga segue il collegamento della prima cella
view.addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (!tr || e.target.closest('a, button, select, input')) return;
  location.hash = tr.dataset.href;
});
view.addEventListener('keydown', (e) => {
  const tr = e.target.closest('tr[data-href]');
  if (tr && e.target === tr && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); location.hash = tr.dataset.href; }
});
window.addEventListener('hashchange', route);
// lingua: dizionari caricati e HTML statico tradotto prima della prima vista
try {
  const info = await (await fetch('/api/info')).json();
  await loadLocale(info.lang || 'it');
} catch { /* italiano */ }
translateDom(document.body);
route();
