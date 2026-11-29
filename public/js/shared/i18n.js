// Traduzioni dell'interfaccia e dei testi dell'ingegnere (condiviso tra browser e server).
//
// Le frasi si scrivono in italiano nel codice, avvolte in t(): t('Classifica'), t('Giro {n}', { n: 3 }).
// L'italiano è la lingua di partenza: con 'it' t() restituisce la frase così com'è.
// Le altre lingue sono dizionari "frase italiana → traduzione" in public/locales/<lingua>/*.json
// (più file per lingua, uniti al caricamento). Una frase senza traduzione resta in italiano.

export const LANGS = { it: 'Italiano', en: 'English' };

const dicts = {};
let lang = 'it';

export function setLang(l) {
  lang = LANGS[l] ? l : 'it';
}

export function getLang() {
  return lang;
}

export function addTranslations(l, obj) {
  dicts[l] = Object.assign(dicts[l] || {}, obj);
}

// Frase tradotta nella lingua attuale, con i segnaposto {nome} sostituiti dai parametri
export function t(s, params = null) {
  let out = lang === 'it' ? s : (dicts[lang]?.[s] ?? s);
  if (params) out = out.replace(/\{(\w+)\}/g, (m, k) => (params[k] != null ? String(params[k]) : m));
  return out;
}

// Plurale semplice: tn(n, 'giro', 'giri') con la parola tradotta
export function tn(n, one, many, params = null) {
  return t(n === 1 ? one : many, { n, ...(params || {}) });
}

// Lingua predefinita dal sistema (navigator.language o LANG): italiano se italiano, altrimenti inglese
export function systemLang(locale = '') {
  return /^it\b/i.test(String(locale)) ? 'it' : 'en';
}

// ---------------------------------------------------------------- browser
// Carica i dizionari di una lingua (elenco dei file in public/locales/<lingua>/index.json)
export async function loadLocale(l, base = 'locales') {
  setLang(l);
  if (l === 'it') return;
  try {
    const files = await (await fetch(`${base}/${l}/index.json`, { cache: 'no-store' })).json();
    const parts = await Promise.all(files.map((f) => fetch(`${base}/${l}/${f}`, { cache: 'no-store' }).then((r) => r.json()).catch(() => ({}))));
    for (const p of parts) addTranslations(l, p);
  } catch { /* nessun dizionario: resta in italiano */ }
}

// Traduce l'HTML statico della pagina: testi degli elementi e attributi title/placeholder/aria-label
export function translateDom(root = document.body) {
  if (lang === 'it') return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const raw = n.nodeValue;
    const key = raw.replace(/\s+/g, ' ').trim();
    if (!key || /^[\d\s.:,%°·/+−-]*$/.test(key)) continue;
    const tr = dicts[lang]?.[key];
    if (tr) n.nodeValue = raw.replace(raw.trim(), tr);
  }
  for (const el of root.querySelectorAll('[title],[placeholder],[aria-label]')) {
    for (const attr of ['title', 'placeholder', 'aria-label']) {
      const v = el.getAttribute(attr);
      const tr = v && dicts[lang]?.[v.replace(/\s+/g, ' ').trim()];
      if (tr) el.setAttribute(attr, tr);
    }
  }
  document.documentElement.lang = lang;
}
