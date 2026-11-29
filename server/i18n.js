// Traduzioni lato server: carica i dizionari di public/locales/<lingua>/*.json e imposta la lingua attuale
// (vedi public/js/shared/i18n.js). Una sola lingua per installazione: quella scelta nelle impostazioni.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addTranslations, setLang } from '../public/js/shared/i18n.js';

const LOCALES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/locales');
const loaded = new Set();

export function useLang(l) {
  if (l !== 'it' && !loaded.has(l)) {
    loaded.add(l);
    let files = [];
    try { files = JSON.parse(fs.readFileSync(path.join(LOCALES, l, 'index.json'), 'utf8')); } catch { files = []; }
    for (const f of files) {
      try { addTranslations(l, JSON.parse(fs.readFileSync(path.join(LOCALES, l, f), 'utf8'))); } catch { /* file mancante o non valido */ }
    }
  }
  setLang(l);
}
