// Numerazione e nomi UFFICIALI delle curve (dati in data/tracks.json, generati da tools/build-tracks.js).
// Il coach riconosce le curve dove si rallenta e le numera 1..N: qui le si ri-etichetta con i numeri
// ufficiali del circuito, confrontando la posizione sul giro in frazione (0..1), perché la lunghezza
// del giro nel gioco differisce di poco da quella del tracciato reale.

import fs from 'node:fs';
import { t } from '../public/js/shared/i18n.js';

const DATA_URL = new URL('../data/tracks.json', import.meta.url);
let cache = null;

function load() {
  if (cache) return cache;
  try {
    cache = JSON.parse(fs.readFileSync(DATA_URL, 'utf8')).tracks || {};
  } catch (e) {
    console.warn(`tracks: impossibile leggere data/tracks.json (${e.message}); uso la numerazione interna`);
    cache = {};
  }
  return cache;
}

// Dati ufficiali di un tracciato del gioco, o null se non disponibili. Non modificare l'oggetto.
export function officialTrack(trackId) {
  if (trackId == null) return null;
  return load()[String(trackId)] || null;
}

// distanza circolare tra due frazioni di giro
const circ = (a, b) => {
  const d = Math.abs((((a - b) % 1) + 1) % 1);
  return Math.min(d, 1 - d);
};
// scarto con segno (b rispetto ad a) nell'intervallo [-0.5, 0.5)
const signed = (a, b) => ((((b - a + 0.5) % 1) + 1) % 1) - 0.5;

// Etichetta combinata: "4-5" se le curve ufficiali sono consecutive, altrimenti "4/6"
function joinLabels(list, all) {
  if (list.length === 1) return list[0].label;
  const idx = list.map((o) => all.indexOf(o));
  const consecutive = idx.every((v, k) => !k || v === idx[k - 1] + 1);
  return consecutive ? `${list[0].label}-${list[list.length - 1].label}` : list.map((o) => o.label).join('/');
}

function joinNames(list) {
  const names = [...new Set(list.map((o) => o.name).filter((n) => typeof n === 'string' && n))];
  return names.length ? names.join(' / ') : null;
}

const own = (c, k) => ({ ...c, label: String(c.n ?? k + 1), name: null, official: [] });

// Restituisce un NUOVO array con le curve rilevate estese con { label, name, official: [etichette ufficiali] }.
// Ogni curva ufficiale va alla curva rilevata con l'apice più vicino, entro la tolleranza
// (default: 4% del giro, al massimo 200 m). Le curve ufficiali in pieno (senza curva rilevata vicina)
// vengono ignorate; le curve rilevate senza corrispondenza tengono il proprio numero.
export function labelCorners(corners, trackId, gameTrackLength, { toleranceM = 200, toleranceFrac = 0.04 } = {}) {
  if (!Array.isArray(corners)) return [];
  const track = officialTrack(trackId);
  const len = Number(gameTrackLength) > 0 ? Number(gameTrackLength) : track?.lengthM;
  if (!track?.corners?.length || !len) return corners.map(own);

  const tol = Math.min(toleranceM, toleranceFrac * len) / len;
  const apexF = corners.map((c) => (Number.isFinite(c?.apex) ? c.apex / len : null));
  const matched = corners.map(() => []);
  for (const o of track.corners) {
    let best = -1, bestD = Infinity;
    apexF.forEach((f, i) => {
      if (f == null) return;
      const d = circ(f, o.fraction);
      if (d < bestD) { bestD = d; best = i; }
    });
    if (best >= 0 && bestD <= tol) matched[best].push(o);
  }

  return corners.map((c, i) => {
    const list = matched[i];
    if (!list.length) return own(c, i);
    // ordine lungo il giro attorno all'apice (gestisce le curve a cavallo del traguardo)
    list.sort((a, b) => signed(apexF[i], a.fraction) - signed(apexF[i], b.fraction));
    return { ...c, label: joinLabels(list, track.corners), name: joinNames(list), official: list.map((o) => o.label) };
  });
}

// Testo per lo schermo: "4-5 · Variante della Roggia" oppure "7"
export function cornerTitle(c) {
  const label = c?.label ?? String(c?.n ?? '?');
  return c?.name ? `${label} · ${c.name}` : label;
}

// Testo per la voce: il nome se c'è, altrimenti "curva 4" / "curve 4 e 5" (il trattino non si legge bene)
export function spokenCorner(c) {
  if (c?.name) return c.name;
  const label = String(c?.label ?? c?.n ?? '');
  const parts = label.split(/[-/]/);
  return parts.length > 1 ? t('curve {list}', { list: parts.reduce((a, b) => t('{a} e {b}', { a, b })) }) : t('curva {n}', { n: label });
}
