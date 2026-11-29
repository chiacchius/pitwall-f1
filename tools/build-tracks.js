#!/usr/bin/env node
// build-tracks.js — genera data/tracks.json con la numerazione UFFICIALE delle curve di ogni circuito.
//
// Fonte: API pubblica (non ufficiale) di MultiViewer, la stessa usata da FastF1 (`Session.get_circuit_info()`):
//   GET https://api.multiviewer.app/api/v1/circuits/<circuitKey>/<anno>
// Restituisce il tracciato (x/y in decimetri) di un giro "candidato" e le curve con numero, lettera,
// angolo dell'etichetta, posizione e `length` = distanza dalla linea del traguardo lungo quel giro (dm).
// Le chiavi dei circuiti sono quelle del live timing F1 (le stesse di OpenF1 `circuit_key`).
// L'API restituisce l'ultimo anno che possiede per quel circuito (l'anno chiesto fa da "massimo"):
// chiediamo l'anno corrente e salviamo l'anno effettivo.
//
// Distanza delle curve sul giro: si usa `length` di MultiViewer; come controllo si proietta anche la
// posizione x/y di ogni curva sul tracciato e si misura la distanza cumulativa dal primo punto
// (che coincide con la linea del traguardo: il primo marshal light ha length 0 lì). Se le due misure
// divergono oltre 60 m lo script lo segnala; se `length` manca usa la proiezione.
// La frazione del giro (0..1) è ciò che serve all'app: la lunghezza del gioco differisce di poco.
//
// Layout inversi del gioco (39, 40, 41): derivati dal layout diretto, stesso traguardo, curve in
// ordine inverso con frazione 1 − f, rinumerate 1..N dal nuovo via; i nomi restano.
//
// Nomi delle curve: tabella NAMES qui sotto, scritta a mano solo per i nomi noti con sicurezza.
//
// Uso:  node tools/build-tracks.js [--cache <cartella>] [--out data/tracks.json] [--verbose]
//   --cache  salva/riusa le risposte scaricate (utile per rilanciare senza rete)
//   --verbose stampa per ogni curva frazione, verso (S/D) e scarto tra length e proiezione

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const API = 'https://api.multiviewer.app/api/v1/circuits';
const SOURCE = 'MultiViewer circuit API (api.multiviewer.app), via FastF1 get_circuit_info()';
const MAX_OUTLINE = 600;

// trackId del gioco → chiave circuito del live timing F1
const CIRCUITS = {
  0: { key: 10, name: 'Melbourne' },
  2: { key: 49, name: 'Shanghai' },
  3: { key: 63, name: 'Sakhir' },
  4: { key: 15, name: 'Catalunya' },
  5: { key: 22, name: 'Monaco' },
  6: { key: 23, name: 'Montréal' },
  7: { key: 2, name: 'Silverstone' },
  9: { key: 4, name: 'Hungaroring' },
  10: { key: 7, name: 'Spa-Francorchamps' },
  11: { key: 39, name: 'Monza' },
  12: { key: 61, name: 'Singapore' },
  13: { key: 46, name: 'Suzuka' },
  14: { key: 70, name: 'Abu Dhabi' },
  15: { key: 9, name: 'Austin' },
  16: { key: 14, name: 'Interlagos' },
  17: { key: 19, name: 'Red Bull Ring' },
  19: { key: 65, name: 'Città del Messico' },
  20: { key: 144, name: 'Baku' },
  26: { key: 55, name: 'Zandvoort' },
  27: { key: 6, name: 'Imola' },
  29: { key: 149, name: 'Jeddah' },
  30: { key: 151, name: 'Miami' },
  31: { key: 152, name: 'Las Vegas' },
  32: { key: 150, name: 'Losail' },
  42: { key: 153, name: 'Madrid' }, // Madring (2026): al momento MultiViewer risponde 404
};

// layout inversi del gioco → layout diretto da cui derivarli
const REVERSED = {
  39: { from: 7, name: 'Silverstone (inversa)' },
  40: { from: 17, name: 'Red Bull Ring (inversa)' },
  41: { from: 26, name: 'Zandvoort (inversa)' },
};

// Nomi delle curve per numero ufficiale (etichetta: "4" o "1a"). Solo nomi noti con sicurezza.
const NAMES = {
  4: { 1: 'Elf', 3: 'Renault', 4: 'Repsol', 5: 'Seat', 9: 'Campsa', 10: 'La Caixa' },
  5: {
    1: 'Sainte-Dévote', 2: 'Beau Rivage', 3: 'Massenet', 4: 'Casino', 5: 'Mirabeau Haute',
    6: 'Tornante del Grand Hotel', 7: 'Mirabeau Bas', 8: 'Portier', 9: 'Tunnel',
    10: 'Nouvelle Chicane', 11: 'Nouvelle Chicane', 12: 'Tabac', 13: 'Piscine', 14: 'Piscine',
    15: 'Piscine', 16: 'Piscine', 18: 'La Rascasse', 19: 'Anthony Noghès',
  },
  6: { 1: 'Virage Senna', 2: 'Virage Senna', 10: "L'Épingle" },
  7: {
    1: 'Abbey', 2: 'Farm', 3: 'Village', 4: 'The Loop', 5: 'Aintree', 6: 'Brooklands', 7: 'Luffield',
    8: 'Woodcote', 9: 'Copse', 10: 'Maggotts', 11: 'Maggotts', 12: 'Becketts', 13: 'Becketts',
    14: 'Chapel', 15: 'Stowe', 16: 'Vale', 17: 'Club', 18: 'Club',
  },
  10: {
    1: 'La Source', 2: 'Eau Rouge', 3: 'Raidillon', 4: 'Raidillon', 5: 'Les Combes', 6: 'Les Combes',
    7: 'Malmedy', 8: 'Rivage', 10: 'Pouhon', 11: 'Pouhon', 12: 'Fagnes', 13: 'Fagnes',
    17: 'Blanchimont', 18: 'Bus Stop', 19: 'Bus Stop',
  },
  11: {
    1: 'Variante del Rettifilo', 2: 'Variante del Rettifilo', 3: 'Curva Biassono',
    4: 'Variante della Roggia', 5: 'Variante della Roggia', 6: 'Lesmo 1', 7: 'Lesmo 2',
    8: 'Variante Ascari', 9: 'Variante Ascari', 10: 'Variante Ascari', 11: 'Curva Alboreto',
  },
  13: {
    1: 'First Curve', 2: 'First Curve', 3: 'S Curves', 4: 'S Curves', 5: 'S Curves', 6: 'S Curves',
    7: 'Dunlop', 8: 'Degner 1', 9: 'Degner 2', 11: 'Hairpin', 13: 'Spoon', 14: 'Spoon', 15: '130R',
    16: 'Casio Triangle', 17: 'Casio Triangle',
  },
  16: {
    1: 'S do Senna', 2: 'S do Senna', 3: 'Curva do Sol', 4: 'Descida do Lago', 5: 'Descida do Lago',
    6: 'Ferradura', 7: 'Ferradura', 8: 'Laranjinha', 9: 'Pinheirinho', 10: 'Bico de Pato', 11: 'Mergulho',
    12: 'Junção',
  },
  17: { 1: 'Niki Lauda Kurve', 3: 'Remus' },
  19: { 17: 'Peraltada' },
  26: { 1: 'Tarzan', 2: 'Gerlach', 3: 'Hugenholtz', 4: 'Hunserug', 6: 'Scheivlak', 14: 'Arie Luyendyk' },
  27: {
    2: 'Variante Tamburello', 3: 'Variante Tamburello', 4: 'Variante Tamburello',
    5: 'Variante Villeneuve', 6: 'Variante Villeneuve', 7: 'Tosa', 9: 'Piratella',
    11: 'Acque Minerali', 12: 'Acque Minerali', 14: 'Variante Alta', 15: 'Variante Alta',
    17: 'Rivazza', 18: 'Rivazza',
  },
};

// ---------- geometria ----------

const r1 = (n) => Math.round(n * 10) / 10;

// distanze cumulative lungo la polilinea (chiusa: include il tratto ultimo → primo punto)
function cumulative(pts) {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));
  const last = pts[pts.length - 1];
  const total = cum[cum.length - 1] + Math.hypot(pts[0][0] - last[0], pts[0][1] - last[1]);
  return { cum, total };
}

// proietta il punto p sulla polilinea: distanza dal primo punto del segmento più vicino
function project(pts, cum, p) {
  let best = { dist: Infinity, along: 0 };
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i], b = pts[(i + 1) % pts.length];
    const dx = b[0] - a[0], dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const t = len2 ? Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) : 0;
    const dist = Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
    if (dist < best.dist) best = { dist, along: cum[i] + t * Math.sqrt(len2) };
  }
  return best;
}

// verso della curva alla distanza d (controllo a occhio dei nomi: es. Monza 1 D / 2 S, Imola Rivazza S-S): segno del prodotto vettoriale
// tra la direzione 60 m prima e 60 m dopo. Con l'asse y verso l'alto: + = sinistra.
function turnSide(pts, cum, total, d) {
  const at = (s) => {
    s = ((s % total) + total) % total;
    let i = cum.findIndex((c) => c > s);
    if (i <= 0) i = i === 0 ? 1 : pts.length - 1;
    return pts[i];
  };
  const a = at(d - 60), b = at(d), c = at(d + 60);
  const cross = (b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]);
  return cross > 0 ? 'S' : 'D';
}

// riduce i punti a max n mantenendo la forma (passo uniforme sulla distanza)
function downsample(pts, cum, total, n) {
  if (pts.length <= n) return pts.map(([x, y]) => [r1(x), r1(y)]);
  const out = [];
  let j = 0;
  for (let k = 0; k < n; k++) {
    const s = (k / n) * total;
    while (j < pts.length - 1 && cum[j + 1] <= s) j++;
    const a = pts[j], b = pts[(j + 1) % pts.length];
    const seg = (j + 1 < cum.length ? cum[j + 1] : total) - cum[j];
    const f = seg ? (s - cum[j]) / seg : 0;
    out.push([r1(a[0] + (b[0] - a[0]) * f), r1(a[1] + (b[1] - a[1]) * f)]);
  }
  return out;
}

// ---------- scaricamento ----------

async function fetchCircuit(key, year, cacheDir) {
  const file = cacheDir && path.join(cacheDir, `circuit-${key}-${year}.json`);
  if (file && fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8'));
  const res = await fetch(`${API}/${key}/${year}`, { headers: { 'User-Agent': 'f1-pitwall-telemetry/1.0 (build-tracks)' } });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (file) fs.writeFileSync(file, JSON.stringify(json));
  return json;
}

// ---------- elaborazione ----------

function buildForward(trackId, info, raw, verbose) {
  // decimetri → metri
  const pts = raw.x.map((x, i) => [x / 10, raw.y[i] / 10]);
  const { cum, total } = cumulative(pts);
  const names = NAMES[trackId] || {};
  const corners = raw.corners
    .map((c) => {
      const proj = project(pts, cum, [c.trackPosition.x / 10, c.trackPosition.y / 10]);
      const d = Number.isFinite(c.length) ? c.length / 10 : proj.along;
      const letter = c.letter ? String(c.letter).toLowerCase() : null;
      const label = `${c.number}${letter || ''}`;
      return {
        number: c.number, letter, label, name: names[label] ?? null,
        distanceM: r1(d), fraction: Math.round((d / total) * 1e5) / 1e5,
        angle: Number.isFinite(c.angle) ? Math.round(c.angle) : null,
        _check: { projM: proj.along, offM: proj.dist, side: turnSide(pts, cum, total, d) },
      };
    })
    .sort((a, b) => a.distanceM - b.distanceM);
  const warnings = [];
  for (const c of corners) {
    const diff = Math.abs(c._check.projM - c.distanceM);
    if (Math.min(diff, total - diff) > 60) warnings.push(`curva ${c.label}: length ${c.distanceM} m vs proiezione ${r1(c._check.projM)} m`);
  }
  if (verbose) {
    console.log(`  ${corners.map((c) => `${c.label}${c._check.side}@${c.fraction.toFixed(3)}`).join(' ')}`);
  }
  for (const c of corners) delete c._check;
  return {
    trackId: Number(trackId), name: info.name, circuitKey: info.key, circuitName: raw.circuitName ?? null,
    year: raw.year ?? null, source: SOURCE, lengthM: Math.round(total), rotation: raw.rotation ?? 0,
    corners, outline: downsample(pts, cum, total, MAX_OUTLINE), warnings,
  };
}

function buildReversed(trackId, rev, fwd) {
  const corners = fwd.corners.slice().reverse().map((c, i) => ({
    number: i + 1, letter: null, label: String(i + 1), name: c.name,
    distanceM: r1(fwd.lengthM - c.distanceM), fraction: Math.round((1 - c.fraction) * 1e5) / 1e5,
    angle: c.angle, forwardLabel: c.label,
  }));
  // stesso punto di partenza, percorso al contrario
  const outline = [fwd.outline[0], ...fwd.outline.slice(1).reverse()];
  return {
    trackId: Number(trackId), name: rev.name, circuitKey: fwd.circuitKey, circuitName: fwd.circuitName,
    year: fwd.year, source: `${fwd.source}; derivato dal layout ${fwd.trackId} invertito`,
    lengthM: fwd.lengthM, rotation: fwd.rotation, reversed: true, corners, outline,
  };
}

async function main() {
  const args = process.argv.slice(2);
  const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const verbose = args.includes('--verbose');
  const cacheDir = opt('--cache') ? path.resolve(opt('--cache')) : null;
  const out = path.resolve(opt('--out') || path.join(ROOT, 'data', 'tracks.json'));
  const year = Number(opt('--year')) || new Date().getFullYear();
  if (cacheDir) fs.mkdirSync(cacheDir, { recursive: true });

  const tracks = {};
  const missing = [];
  for (const [trackId, info] of Object.entries(CIRCUITS)) {
    try {
      const raw = await fetchCircuit(info.key, year, cacheDir);
      if (!raw?.corners?.length || !raw?.x?.length) throw new Error('risposta senza curve o tracciato');
      if (verbose) console.log(`${trackId} ${info.name} (key ${info.key}, anno ${raw.year})`);
      const t = buildForward(trackId, info, raw, verbose);
      for (const w of t.warnings) console.warn(`  ! ${info.name}: ${w}`);
      delete t.warnings;
      tracks[trackId] = t;
    } catch (e) {
      console.warn(`× ${info.name} (key ${info.key}): ${e.message}`);
      missing.push({ trackId: Number(trackId), name: info.name, circuitKey: info.key, reason: e.message });
    }
  }
  for (const [trackId, rev] of Object.entries(REVERSED)) {
    if (tracks[rev.from]) tracks[trackId] = buildReversed(trackId, rev, tracks[rev.from]);
    else missing.push({ trackId: Number(trackId), name: rev.name, circuitKey: null, reason: `manca il layout ${rev.from}` });
  }

  const doc = {
    meta: {
      generatedAt: new Date().toISOString().slice(0, 10), source: SOURCE, endpoint: `${API}/<circuitKey>/<anno>`,
      note: 'Dati pubblici non ufficiali. distanceM/fraction dalla linea del traguardo nel verso di marcia; outline in metri.',
      missing,
    },
    tracks,
  };
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, JSON.stringify(doc) + '\n');
  const kb = Math.round(fs.statSync(out).size / 1024);
  console.log(`Scritto ${path.relative(ROOT, out)}: ${Object.keys(tracks).length} tracciati, ${kb} KB` +
    (missing.length ? `; mancano: ${missing.map((m) => m.name).join(', ')}` : ''));
}

main().catch((e) => { console.error(e); process.exit(1); });
