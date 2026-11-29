// Analisi di guida curva per curva.
// - detectCorners: trova le curve dal profilo di velocità di un giro pulito
// - cornerMetrics: misura come una vettura ha affrontato ogni curva in un giro
// - compareCorner: confronta con il riferimento e produce diagnosi e consigli

import { t } from '../public/js/shared/i18n.js';

const STEP = 5; // metri tra un campione e l'altro dopo il ricampionamento

// Interpola una grandezza della traccia alla distanza d
export function valueAt(pts, d, key) {
  if (!pts.length || d < pts[0].d || d > pts[pts.length - 1].d) return null;
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (pts[mid].d <= d) lo = mid; else hi = mid;
  }
  const a = pts[lo], b = pts[hi];
  const f = b.d === a.d ? 0 : (d - a.d) / (b.d - a.d);
  return a[key] + (b[key] - a[key]) * f;
}

function resampleSpeed(pts, trackLen) {
  const n = Math.floor(trackLen / STEP);
  const v = new Float64Array(n);
  let j = 0;
  for (let k = 0; k < n; k++) {
    const d = k * STEP;
    while (j < pts.length - 2 && pts[j + 1].d < d) j++;
    const a = pts[j], b = pts[Math.min(j + 1, pts.length - 1)];
    if (d <= a.d) v[k] = a.v;
    else if (d >= b.d) v[k] = b.v;
    else v[k] = a.v + ((b.v - a.v) * (d - a.d)) / (b.d - a.d);
  }
  // media mobile per togliere il rumore
  const s = new Float64Array(n);
  for (let k = 0; k < n; k++) {
    let sum = 0, c = 0;
    for (let w = -3; w <= 3; w++) { const i = k + w; if (i >= 0 && i < n) { sum += v[i]; c++; } }
    s[k] = sum / c;
  }
  return s;
}

const maxIn = (v, a, b) => { let m = -Infinity, at = a; for (let i = Math.max(0, a); i <= Math.min(v.length - 1, b); i++) if (v[i] > m) { m = v[i]; at = i; } return { m, at }; };
const minIn = (v, a, b) => { let m = Infinity, at = a; for (let i = Math.max(0, a); i <= Math.min(v.length - 1, b); i++) if (v[i] < m) { m = v[i]; at = i; } return { m, at }; };

// Trova le curve: punti dove la velocità scende di almeno MIN_DROP km/h rispetto al rettilineo precedente.
// Le curve piene (senza rallentare) non vengono considerate: lì non c'è nulla da correggere col pedale.
export function detectCorners(pts, trackLen, { minDrop = 12 } = {}) {
  if (!pts?.length || !trackLen) return [];
  const v = resampleSpeed(pts, trackLen);
  const n = v.length;
  const W = Math.round(60 / STEP); // finestra per il minimo locale
  const BACK = Math.round(450 / STEP); // quanto guardare indietro per il rettilineo
  let apexes = [];
  for (let i = 1; i < n - 1; i++) {
    const { at } = minIn(v, i - W, i + W);
    if (at !== i) continue;
    const before = maxIn(v, i - BACK, i).m;
    const after = maxIn(v, i, i + BACK).m;
    if (before - v[i] >= minDrop && after - v[i] >= minDrop * 0.6) apexes.push(i);
  }
  // minimi molto vicini (chicane, plateau): tengo il più lento
  const merged = [];
  for (const i of apexes) {
    const prev = merged[merged.length - 1];
    if (prev != null && (i - prev) * STEP < 110) {
      if (v[i] < v[prev]) merged[merged.length - 1] = i;
    } else merged.push(i);
  }
  apexes = merged;

  const corners = apexes.map((i, k) => {
    const prevApex = k ? apexes[k - 1] : -Infinity;
    const nextApex = k < apexes.length - 1 ? apexes[k + 1] : Infinity;
    // entrata: dove inizia a calare la velocità (massimo prima della curva), con un piccolo margine
    const peakBefore = maxIn(v, Math.max(i - BACK, Number.isFinite(prevApex) ? prevApex : 0), i);
    let entry = Math.max(peakBefore.at - Math.round(25 / STEP), 0);
    // uscita: quando ha recuperato l'85% della velocità del rettilineo successivo
    const lim = Math.min(n - 1, Number.isFinite(nextApex) ? nextApex : n - 1, i + BACK);
    const peakAfter = maxIn(v, i, lim);
    let exit = peakAfter.at;
    const target = v[i] + 0.85 * (peakAfter.m - v[i]);
    for (let j = i; j <= peakAfter.at; j++) if (v[j] >= target) { exit = j; break; }
    return { apex: i * STEP, entry: entry * STEP, exit: exit * STEP, refMinSpeed: Math.round(v[i]) };
  });
  // niente sovrapposizioni tra curve vicine
  for (let k = 1; k < corners.length; k++) {
    if (corners[k].entry < corners[k - 1].exit) {
      const mid = Math.round((corners[k - 1].apex + corners[k].apex) / 2 / STEP) * STEP;
      corners[k - 1].exit = Math.min(corners[k - 1].exit, mid);
      corners[k].entry = Math.max(corners[k].entry, mid);
    }
  }
  return corners.map((c, k) => {
    let sum = 0, cnt = 0;
    for (const p of pts) if (p.d >= c.entry && p.d <= c.exit && Number.isFinite(p.st)) { sum += p.st; cnt++; }
    const mean = cnt ? sum / cnt : 0;
    const steerSign = mean < -0.02 ? -1 : mean > 0.02 ? 1 : 0;
    return { n: k + 1, ...c, steerSign, dir: steerSign < 0 ? 'sinistra' : steerSign > 0 ? 'destra' : null };
  });
}

// Misure di una curva in un giro (null se la traccia non copre la curva)
export function cornerMetrics(pts, c) {
  const tIn = valueAt(pts, c.entry, 't');
  const tOut = valueAt(pts, c.exit, 't');
  if (tIn == null || tOut == null) return null;
  const pre = c.entry - Math.max(60, (c.apex - c.entry) * 0.6); // frenate molto anticipate iniziano prima dell'entrata
  let brakeD = null, liftD = null, brakePeak = 0, minV = Infinity, minD = c.apex, minGear = 99, coastMs = 0, throttleD = null;
  const win = [];
  let prev = null;
  for (const p of pts) {
    if (p.d < pre) { prev = p; continue; }
    if (p.d > c.exit) break;
    win.push(p);
    if (p.d >= c.entry) {
      if (p.v < minV) { minV = p.v; minD = p.d; }
      if (p.g > 0) minGear = Math.min(minGear, p.g);
      if (prev && p.th < 0.1 && p.br < 0.1) coastMs += p.t - prev.t;
    }
    prev = p;
  }
  // frenata che porta alla curva: dall'ultimo istante con freno premuto prima del punto più lento,
  // risale finché il freno resta premuto (tollera brevi interruzioni). Ignora tocchi di freno precedenti.
  let j = -1;
  for (let k = win.length - 1; k >= 0; k--) if (win[k].d <= minD + 10 && win[k].br >= 0.15) { j = k; break; }
  if (j >= 0) {
    let k = j, gap = 0, start = j;
    while (k > 0) {
      k--;
      if (win[k].br >= 0.08) { start = k; gap = 0; } else if (++gap > 3) break;
    }
    brakeD = win[start].d;
    for (let i = start; i <= j; i++) brakePeak = Math.max(brakePeak, win[i].br);
  }
  // alzata del piede (curve senza frenata): ultimo tratto a gas parzializzato prima del punto più lento
  for (let k = win.length - 1; k >= 0; k--) {
    if (win[k].d > minD) continue;
    if (win[k].th >= 0.6) { liftD = win[k + 1]?.d ?? win[k].d; break; }
  }
  for (const p of pts) {
    if (p.d < minD) continue;
    if (p.d > c.exit + 150) break;
    if (p.th >= 0.9) { throttleD = p.d; break; }
  }
  // sterzo: inserimento, frenata mentre si sterza (trail braking), correzioni, controsterzo
  const zone = win.filter((p) => p.d >= c.entry && Number.isFinite(p.st));
  let turnInD = null, brakeAtTurnIn = null, trailMs = 0, counterMs = 0, maxSteer = 0, corrections = null;
  if (zone.length > 4) {
    const sign = c.steerSign || Math.sign(zone.reduce((a, p) => a + p.st, 0)) || 1;
    for (let k = 0; k < zone.length; k++) {
      const p = zone[k], dt = k ? p.t - zone[k - 1].t : 0;
      const s = p.st * sign; // positivo = sterzo verso l'interno della curva
      if (turnInD == null && s >= 0.1) { turnInD = p.d; brakeAtTurnIn = Math.round(p.br * 100); }
      if (p.br >= 0.1 && s >= 0.08 && p.d <= Math.max(minD, c.apex)) trailMs += dt; // frenata mentre sterzi, fino alla corda
      if (p.d > minD && s <= -0.04) counterMs += dt;
      maxSteer = Math.max(maxSteer, Math.abs(p.st));
    }
    // inversioni del movimento del volante più ampie di 0,05: la prima (ritorno dopo il picco) è normale
    const sm = zone.map((p, k) => (zone[Math.max(0, k - 1)].st + p.st + zone[Math.min(zone.length - 1, k + 1)].st) / 3);
    let dir = 0, ext = sm[0], rev = 0;
    for (let k = 1; k < sm.length; k++) {
      const dv = sm[k] - sm[k - 1];
      if (dir >= 0 && dv > 0) ext = Math.max(ext, sm[k]);
      if (dir <= 0 && dv < 0) ext = Math.min(ext, sm[k]);
      const nd = dv > 0 ? 1 : dv < 0 ? -1 : dir;
      if (dir && nd !== dir && Math.abs(sm[k] - ext) >= 0.05) { rev++; dir = nd; ext = sm[k]; }
      else if (!dir) dir = nd;
    }
    corrections = Math.max(0, rev - 1);
  }
  // bloccaggi e pattinamento (solo se c'è lo slittamento delle ruote, cioè per il mio pilota)
  const WHEEL = ['posteriore sinistra', 'posteriore destra', 'anteriore sinistra', 'anteriore destra'];
  let lockMs = null, spinMs = null, lockWheel = null;
  const hasSlip = win.some((p) => Array.isArray(p.sr));
  if (hasSlip) {
    lockMs = 0; spinMs = 0;
    const perWheel = [0, 0, 0, 0];
    for (let k = 1; k < win.length; k++) {
      const p = win[k], dt = p.t - win[k - 1].t;
      if (!Array.isArray(p.sr)) continue;
      if (p.br >= 0.1 && p.d <= minD + 10) {
        let w = 0;
        for (let x = 1; x < 4; x++) if (p.sr[x] < p.sr[w]) w = x;
        if (p.sr[w] <= -0.12) { lockMs += dt; perWheel[w] += dt; }
      }
      if (p.th >= 0.3 && p.d >= minD && Math.max(p.sr[0], p.sr[1]) >= 0.12) spinMs += dt;
    }
    lockWheel = lockMs ? WHEEL[perWheel.indexOf(Math.max(...perWheel))] : null;
  }
  // superficie: cordoli prima e dopo il punto più lento, uscite di pista
  let kerbInMs = null, kerbOutMs = null, offMs = null, offPhase = null;
  if (win.some((p) => p.sf != null)) {
    kerbInMs = 0; kerbOutMs = 0; offMs = 0;
    for (let k = 1; k < win.length; k++) {
      const p = win[k], dt = p.t - win[k - 1].t;
      if (p.d < c.entry) continue;
      if (p.sf === 1) { if (p.d < minD) kerbInMs += dt; else kerbOutMs += dt; }
      if (p.sf === 2) { offMs += dt; offPhase ??= p.d < minD ? 'in entrata' : 'in uscita'; }
    }
  }
  return {
    lockMs: lockMs == null ? null : Math.round(lockMs), lockWheel, spinMs: spinMs == null ? null : Math.round(spinMs),
    kerbInMs: kerbInMs == null ? null : Math.round(kerbInMs), kerbOutMs: kerbOutMs == null ? null : Math.round(kerbOutMs),
    offMs: offMs == null ? null : Math.round(offMs), offPhase,
    turnInD, brakeAtTurnIn, trailMs: Math.round(trailMs), counterMs: Math.round(counterMs),
    maxSteer: Math.round(maxSteer * 100), corrections,
    time: tOut - tIn,
    brakeD, liftD, brakePeak: Math.round(brakePeak * 100),
    minV: Math.round(minV), minD: Math.round(minD), minGear: minGear === 99 ? null : minGear,
    throttleD, coastMs: Math.round(coastMs),
    entryV: Math.round(valueAt(pts, c.entry, 'v')), exitV: Math.round(valueAt(pts, c.exit, 'v')),
  };
}

// Traiettoria: scostamento laterale (metri) rispetto al riferimento a parità di distanza sul giro,
// in inserimento, alla corda e in uscita. Positivo = più all'interno della curva del riferimento.
export function lineOffsets(mine, ref, c, refMetrics) {
  if (!mine?.length || !ref?.length || mine[0].x == null || ref[0].x == null) return null;
  const pose = (pts, d) => {
    const x = valueAt(pts, d, 'x'), z = valueAt(pts, d, 'z');
    const xa = valueAt(pts, d - 8, 'x'), za = valueAt(pts, d - 8, 'z'), xb = valueAt(pts, d + 8, 'x'), zb = valueAt(pts, d + 8, 'z');
    if ([x, z, xa, za, xb, zb].some((v) => v == null)) return null;
    const tx = xb - xa, tz = zb - za, n = Math.hypot(tx, tz) || 1;
    return { x, z, tx: tx / n, tz: tz / n };
  };
  const a = pose(ref, c.entry), b = pose(ref, c.exit);
  if (!a || !b) return null;
  const turn = Math.sign(a.tx * b.tz - a.tz * b.tx); // verso di rotazione della curva
  if (!turn) return null;
  const at = (d) => {
    const P = pose(ref, d);
    const x = valueAt(mine, d, 'x'), z = valueAt(mine, d, 'z');
    if (!P || x == null || z == null) return null;
    const off = P.tx * (z - P.z) - P.tz * (x - P.x); // lato rispetto alla direzione di marcia
    return Math.round(off * turn * 10) / 10;
  };
  const turnIn = refMetrics?.turnInD ?? c.entry + (c.apex - c.entry) * 0.4;
  const apex = refMetrics?.minD ?? c.apex;
  return { in: at(turnIn), apex: at(apex), out: at(c.exit) };
}

// Confronto tra le mie misure e quelle del riferimento: elenco di differenze ordinate per importanza.
// Ogni voce: { key, text (per la radio), short (per la tabella) }
export function compareCorner(mine, ref, line = null) {
  if (!mine || !ref) return [];
  const out = [];
  const m = (x) => Math.round(Math.abs(x));
  const brakeDiff = mine.brakeD != null && ref.brakeD != null ? ref.brakeD - mine.brakeD : null; // >0: freno prima di lui
  const minVDiff = mine.minV - ref.minV; // <0: più lento a centro curva
  const thrDiff = mine.throttleD != null && ref.throttleD != null ? mine.throttleD - ref.throttleD : null; // >0: gas pieno più tardi
  const exitDiff = mine.exitV - ref.exitV;
  const coastDiff = mine.coastMs - ref.coastMs;

  if (brakeDiff != null && brakeDiff >= 8 && minVDiff <= 3) {
    out.push({ key: 'brake-early', w: brakeDiff * 1.2, text: t('frena {m} metri più tardi', { m: m(brakeDiff) }), short: t('frenata {m} m prima', { m: Math.round(brakeDiff) }) });
  } else if (brakeDiff != null && brakeDiff <= -8 && minVDiff <= -4) {
    out.push({ key: 'brake-late', w: -brakeDiff, text: t('stai frenando troppo tardi e arrivi lungo: anticipa la frenata di {m} metri', { m: m(brakeDiff) }), short: t('frenata {m} m dopo, entri lungo', { m: Math.round(-brakeDiff) }) });
  } else if (mine.brakeD == null && ref.brakeD != null && minVDiff <= -4) {
    out.push({ key: 'no-brake', w: 10, text: t('qui serve una frenata decisa invece di alzare solo il piede'), short: t('nessuna frenata') });
  }
  if (ref.brakePeak - mine.brakePeak >= 15 && mine.brakeD != null) {
    out.push({ key: 'brake-soft', w: (ref.brakePeak - mine.brakePeak) / 2, text: t('pesta più forte il freno all\'inizio, sei al {a} per cento contro {b}', { a: mine.brakePeak, b: ref.brakePeak }), short: t('freno {a}% vs {b}%', { a: mine.brakePeak, b: ref.brakePeak }) });
  }
  if (minVDiff <= -4) {
    out.push({ key: 'min-speed', w: -minVDiff * 2, text: t('porta {v} chilometri orari in più a centro curva, rilascia prima il freno', { v: Math.round(-minVDiff) }), short: t('minima {a} vs {b} km/h', { a: mine.minV, b: ref.minV }) });
  }
  if (thrDiff != null && thrDiff >= 10) {
    out.push({ key: 'throttle-late', w: thrDiff, text: t('riapri il gas pieno {m} metri prima, raddrizza la macchina in uscita', { m: m(thrDiff) }), short: t('gas pieno {m} m dopo', { m: Math.round(thrDiff) }) });
  }
  if (coastDiff >= 150) {
    out.push({ key: 'coast', w: coastDiff / 15, text: t('eviti i tratti senza gas né freno, perdi {s} secondi in folle', { s: (coastDiff / 1000).toFixed(1).replace('.', ' virgola '), sec: (coastDiff / 1000).toFixed(1) }), short: t('{s} s senza pedali', { s: (coastDiff / 1000).toFixed(2) }) });
  }
  if (exitDiff <= -5 && !out.some((o) => o.key === 'throttle-late')) {
    out.push({ key: 'exit', w: -exitDiff * 1.5, text: t('esci più veloce: {v} chilometri orari in meno in uscita', { v: Math.round(-exitDiff) }), short: t('uscita {a} vs {b} km/h', { a: mine.exitV, b: ref.exitV }) });
  }
  // frenata in curva (trail braking)
  if (mine.trailMs != null && ref.trailMs != null) {
    if (ref.trailMs - mine.trailMs >= 250 && minVDiff <= -3) {
      out.push({ key: 'trail-less', w: (ref.trailMs - mine.trailMs) / 40, text: t('porta un filo di freno dentro la curva e rilascialo piano mentre sterzi'), short: t('freno in curva {a} vs {b} s', { a: (mine.trailMs / 1000).toFixed(1), b: (ref.trailMs / 1000).toFixed(1) }) });
    } else if (mine.trailMs - ref.trailMs >= 300 && (minVDiff <= -3 || exitDiff <= -4)) {
      out.push({ key: 'trail-more', w: (mine.trailMs - ref.trailMs) / 40, text: t('stai frenando troppo mentre sterzi: finisci la frenata prima e lascia girare la macchina'), short: t('freno in curva {a} vs {b} s', { a: (mine.trailMs / 1000).toFixed(1), b: (ref.trailMs / 1000).toFixed(1) }) });
    }
  }
  // sterzo: correzioni e controsterzo
  if (mine.corrections != null && ref.corrections != null && mine.corrections - ref.corrections >= 2) {
    out.push({ key: 'corrections', w: (mine.corrections - ref.corrections) * 4, text: t('correggi lo sterzo {a} volte, lui {b}: inserisciti più pulito e sii più dolce col volante', { a: mine.corrections, b: ref.corrections }), short: t('{a} correzioni vs {b}', { a: mine.corrections, b: ref.corrections }) });
  }
  if (mine.counterMs >= 150 && ref.counterMs < 60) {
    out.push({ key: 'countersteer', w: mine.counterMs / 25, text: t('controsterzi in uscita: la macchina sovrasterza, dosa il gas'), short: t('controsterzo {s} s', { s: (mine.counterMs / 1000).toFixed(2) }) });
  }
  // traiettoria
  if (line) {
    if (line.apex != null && line.apex <= -1.2) {
      out.push({ key: 'line-wide', w: -line.apex * 6, text: t('alla corda sei {m} metri più largo: stringi verso il cordolo interno', { m: Math.round(-line.apex) }), short: t('corda {m} m più larga', { m: (-line.apex).toFixed(1) }) });
    } else if (line.apex != null && line.apex >= 1.5 && minVDiff <= -3) {
      out.push({ key: 'line-tight', w: line.apex * 4, text: t('tagli troppo la corda: ritarda il punto di corda e porta più velocità'), short: t('corda {m} m più stretta', { m: line.apex.toFixed(1) }) });
    }
    if (line.in != null && line.in >= 1.5) {
      out.push({ key: 'turnin-tight', w: line.in * 3, text: t('inserisciti più dall\'esterno per aprire la curva'), short: t('inserimento {m} m più interno', { m: line.in.toFixed(1) }) });
    }
    if (line.out != null && line.out >= 1.5) {
      out.push({ key: 'exit-unused', w: line.out * 3, text: t('in uscita non usi tutta la pista: lascia scorrere la macchina fino al cordolo esterno'), short: t('uscita {m} m più interna', { m: line.out.toFixed(1) }) });
    }
  }
  // cordoli usati da chi fa meglio la curva
  if (mine.kerbOutMs != null && ref.kerbOutMs != null && ref.kerbOutMs - mine.kerbOutMs >= 200 && exitDiff <= -3) {
    out.push({ key: 'kerb-exit', w: (ref.kerbOutMs - mine.kerbOutMs) / 40, text: t('in uscita usa il cordolo esterno come lui, per allargare e riaprire prima il gas'), short: t('cordolo in uscita non usato') });
  }
  if (mine.kerbInMs != null && ref.kerbInMs != null && ref.kerbInMs - mine.kerbInMs >= 200 && minVDiff <= -3) {
    out.push({ key: 'kerb-apex', w: (ref.kerbInMs - mine.kerbInMs) / 40, text: t('alla corda appoggiati al cordolo interno come lui'), short: t('cordolo interno non usato') });
  }
  out.push(...selfFindings(mine));
  if (mine.minGear && ref.minGear && mine.minGear !== ref.minGear) {
    out.push({ key: 'gear', w: 4, text: t('usa la {b}ª marcia invece della {a}ª', { a: mine.minGear, b: ref.minGear }), short: t('marcia {a}ª vs {b}ª', { a: mine.minGear, b: ref.minGear }) });
  }
  return out.sort((a, b) => b.w - a.w);
}

// Problemi che si vedono dai miei dati, senza confronto: bloccaggi, pattinamento, uscite di pista
export function selfFindings(mine) {
  const out = [];
  if (!mine) return out;
  if (mine.lockMs >= 120) {
    out.push({ key: 'lockup', w: mine.lockMs / 15, text: t('blocchi la ruota {w} in frenata: alleggerisci il pedale nel primo tratto e rilascialo più gradualmente', { w: t(String(mine.lockWheel)) }), short: t('bloccaggio {w} {s} s', { w: t(String(mine.lockWheel)), s: (mine.lockMs / 1000).toFixed(2) }) });
  }
  if (mine.spinMs >= 200) {
    out.push({ key: 'wheelspin', w: mine.spinMs / 20, text: t('pattini in uscita: apri il gas più progressivamente finché la macchina non è dritta'), short: t('pattinamento {s} s', { s: (mine.spinMs / 1000).toFixed(2) }) });
  }
  if (mine.offMs >= 100) {
    out.push({ key: 'offtrack', w: mine.offMs / 10, text: t('esci di pista {ph}: resta dentro i limiti, perdi aderenza e rischi la penalità', { ph: t(mine.offPhase ?? '') }), short: t('fuori pista {ph} {s} s', { ph: t(mine.offPhase ?? ''), s: (mine.offMs / 1000).toFixed(2) }) });
  }
  return out;
}

// Decimi di secondo detti a voce ("2 decimi", "mezzo secondo", "1 secondo e 3")
export function spokenGap(sec) {
  const s = Math.abs(sec);
  if (s < 0.1) return t('{n} centesimi', { n: Math.round(s * 100) });
  if (s < 1) {
    const d = Math.round(s * 10);
    return d === 1 ? t('un decimo') : d === 5 ? t('mezzo secondo') : t('{n} decimi', { n: d });
  }
  const whole = Math.floor(s);
  const tenth = Math.round((s - whole) * 10);
  if (tenth) return whole === 1 ? t('un secondo e {t}', { t: tenth }) : t('{n} secondi e {t}', { n: whole, t: tenth });
  return whole === 1 ? t('un secondo') : t('{n} secondi', { n: whole });
}
