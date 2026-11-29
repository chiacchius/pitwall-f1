// Scorciatoie da tastiera della dashboard (la barra spaziatrice resta il push-to-talk)

import { $, $$ } from './dom.js';
import { t } from '../shared/i18n.js';

const HELP = [
  ['Spazio', 'tieni premuto per parlare con l\'ingegnere'],
  ['/', 'scrivi una domanda all\'ingegnere'],
  ['1 … 9, 0', 'schede di analisi (Telemetria, Curve, Energia, Passo, …)'],
  ['M', 'torna al mio pilota'],
  ['S', 'zittisci l\'ingegnere'],
  ['Esc', 'chiudi il pannello ingrandito o questo aiuto'],
  ['?', 'mostra o nascondi questo aiuto'],
];

const typing = (el) => el && (el.isContentEditable || /^(INPUT|SELECT|TEXTAREA)$/.test(el.tagName));

export function initShortcuts({ focusMe, stopEngineer }) {
  const dlg = document.createElement('div');
  dlg.className = 'kbd-help';
  dlg.hidden = true;
  dlg.setAttribute('role', 'dialog');
  dlg.setAttribute('aria-label', t('Scorciatoie da tastiera'));
  dlg.innerHTML = `<div class="kbd-card"><h2>${t('Scorciatoie da tastiera')}</h2><dl>${HELP.map(([k, v]) => `<dt><kbd>${t(k)}</kbd></dt><dd>${t(v)}</dd>`).join('')}</dl></div>`;
  dlg.addEventListener('click', () => { dlg.hidden = true; });
  document.body.appendChild(dlg);
  $('#btnKeys')?.addEventListener('click', () => { dlg.hidden = !dlg.hidden; });

  window.addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || typing(document.activeElement)) return;
    if (e.key === 'Escape' && !dlg.hidden) { dlg.hidden = true; return; }
    if (e.key === '?') { dlg.hidden = !dlg.hidden; e.preventDefault(); return; }
    if (e.key === '/') { e.preventDefault(); $('#askInput')?.focus(); return; }
    if (e.key === 'm' || e.key === 'M') { focusMe(); return; }
    if (e.key === 's' || e.key === 'S') { stopEngineer(); return; }
    if (/^[0-9]$/.test(e.key)) {
      const tabs = $$('[role="tab"]');
      const k = e.key === '0' ? 9 : Number(e.key) - 1;
      if (tabs[k]) { tabs[k].click(); e.preventDefault(); }
    }
  });
}
