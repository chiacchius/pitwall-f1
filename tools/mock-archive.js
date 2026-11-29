// Server di prova per la pagina Storico: serve public/ e risponde alle rotte /api/archive/*
// con dati finti ma plausibili (generati qui, deterministici). Zero dipendenze.
//   node tools/mock-archive.js [--port 8790] [--empty]
// --empty simula un archivio vuoto (per vedere i messaggi "nessun weekend").

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg('--port', 8790));
const EMPTY = process.argv.includes('--empty');

// ---------------------------------------------------------------- numeri casuali ripetibili
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const gauss = (r) => (r() + r() + r() + r() - 2) / 0.58;

// ---------------------------------------------------------------- tracciati
// Segmenti: [lunghezza] rettilineo, [lunghezza, gradi] curva (+ destra). `adj` = curva che assorbe
// l'errore di direzione; `fix` = rettilinei allungati/accorciati per chiudere l'anello.
const MONZA = {
  trackId: 11, trackName: 'Monza', sectorFrac: [0.335, 0.7],
  segs: [
    { len: 600, fix: 1 },
    { r: 14, deg: 88, c: ['1', 'Variante del Rettifilo'] }, { len: 18 }, { r: 16, deg: -80, c: ['2', 'Variante del Rettifilo'] },
    { len: 90 }, { r: 340, deg: 95, adj: 1 }, { len: 420 },
    { r: 20, deg: -55, c: ['4', 'Variante della Roggia'] }, { len: 14 }, { r: 22, deg: 62, c: ['5', 'Variante della Roggia'] },
    { len: 260 }, { r: 70, deg: 80, c: ['6', 'Prima di Lesmo'] }, { len: 170 }, { r: 58, deg: 58, c: ['7', 'Seconda di Lesmo'] },
    { len: 420, fix: 2 }, { r: 600, deg: -12 }, { len: 380 },
    { r: 70, deg: -48, c: ['8', 'Variante Ascari'] }, { len: 30 }, { r: 48, deg: 72 }, { len: 40 }, { r: 90, deg: -42, c: ['10', 'Variante Ascari'] },
    { len: 1000 }, { r: 92, deg: 70, c: ['11', 'Curva Alboreto'] }, { r: 140, deg: 60 }, { r: 230, deg: 50, adj: 1 },
    { len: 520, fix: 1 },
  ],
};
const MADRID = {
  trackId: 42, trackName: 'Madrid', sectorFrac: [0.31, 0.66],
  segs: [
    { len: 650, fix: 1 },
    { r: 30, deg: 95, c: ['1', null] }, { len: 160 }, { r: 45, deg: -75, c: ['2', null] }, { len: 120 },
    { r: 60, deg: 85, c: ['3', null] }, { len: 380, fix: 2 }, { r: 28, deg: 100, c: ['5', null] }, { len: 90 },
    { r: 35, deg: -70, c: ['6', null] }, { len: 300 }, { r: 160, deg: 150, adj: 1, c: ['12', 'La Monumental'] }, { len: 520 },
    { r: 25, deg: -80, c: ['14', null] }, { len: 60 }, { r: 30, deg: 85, c: ['15', null] }, { len: 450 },
    { r: 55, deg: 95, adj: 1, c: ['18', null] }, { len: 500, fix: 1 },
  ],
};

function buildTrack(def) {
  const segs = def.segs.map((s) => ({ ...s }));
  // 1) la somma delle curve deve fare 360°
  const tot = segs.reduce((a, s) => a + (s.deg || 0), 0);
  const adj = segs.filter((s) => s.adj);
  for (const s of adj) s.deg += (360 - tot) / adj.length;
  // 2) chiusura: allungo due gruppi di rettilinei (direzioni diverse) risolvendo un sistema 2x2
  const walk = () => {
    let h = 0, x = 0, z = 0;
    const dirs = { 1: [0, 0], 2: [0, 0] };
    for (const s of segs) {
      if (s.len != null) {
        if (s.fix) { dirs[s.fix][0] += Math.sin(h); dirs[s.fix][1] += -Math.cos(h); }
        x += Math.sin(h) * s.len; z += -Math.cos(h) * s.len;
      } else {
        const th = (s.deg * Math.PI) / 180, n = 60;
        for (let k = 0; k < n; k++) { h += th / n / 2; x += Math.sin(h) * (s.r * Math.abs(th)) / n; z += -Math.cos(h) * (s.r * Math.abs(th)) / n; h += th / n / 2; }
      }
    }
    return { x, z, dirs };
  };
  const w0 = walk();
  const [a1, b1] = w0.dirs[1], [a2, b2] = w0.dirs[2];
  const det = a1 * b2 - a2 * b1;
  const k1 = (-w0.x * b2 + w0.z * a2) / det, k2 = (-a1 * w0.z + b1 * w0.x) / det;
  for (const s of segs) { if (s.fix === 1) s.len += k1; if (s.fix === 2) s.len += k2; if (s.len != null && s.len < 20) s.len = 20; }

  // 3) campionamento ogni ds metri
  const ds = 5;
  const X = [], Z = [], H = [], K = [], segOf = [];
  let h = 0, x = 0, z = 0, len = 0;
  segs.forEach((s, si) => {
    const L = s.len != null ? s.len : s.r * Math.abs((s.deg * Math.PI) / 180);
    const kappa = s.len != null ? 0 : ((s.deg * Math.PI) / 180) / L;
    s.start = len; s.end = len + L;
    let rem = L;
    while (rem > 1e-6) {
      const step = Math.min(rem, ds - (len % ds || 0) || ds);
      h += (kappa * step) / 2; x += Math.sin(h) * step; z += -Math.cos(h) * step; h += (kappa * step) / 2;
      len += step; rem -= step;
      if (Math.abs(len / ds - Math.round(len / ds)) < 1e-6) { X.push(x); Z.push(z); H.push(h); K.push(kappa); segOf.push(si); }
    }
  });
  const n = X.length;
  // chiusura residua distribuita lungo il giro
  const ex = X[n - 1], ez = Z[n - 1];
  for (let i = 0; i < n; i++) { X[i] -= (ex * (i + 1)) / n; Z[i] -= (ez * (i + 1)) / n; }
  // curvatura levigata (le curve reali non hanno spigoli)
  const Ks = K.map((_, i) => { let a = 0; for (let j = -2; j <= 2; j++) a += K[(i + j + n) % n]; return a / 5; });
  // il campione i rappresenta la distanza (i+1)*ds: sposto a d = i*ds
  X.unshift(X.pop()); Z.unshift(Z.pop()); H.unshift(H.pop()); Ks.unshift(Ks.pop()); segOf.unshift(segOf.pop());

  const trackLength = Math.round(n * ds);
  const corners = [];
  segs.forEach((s) => {
    if (!s.c) return;
    corners.push({ label: s.c[0], name: s.c[1], segStart: s.start, segEnd: s.end, dir: s.deg > 0 ? 'destra' : 'sinistra' });
  });
  // le curve consecutive dello stesso nome senza etichetta propria (es. Ascari 9) restano nel tratto
  const list = corners.map((c, k) => {
    const apex = Math.round((c.segStart + c.segEnd) / 2);
    const sector = apex < def.sectorFrac[0] * trackLength ? 1 : apex < def.sectorFrac[1] * trackLength ? 2 : 3;
    return { n: k + 1, label: c.label, name: c.name, entry: Math.round(c.segStart - 70), apex, exit: Math.round(c.segEnd + 50), dir: c.dir, sector };
  });
  // traiettoria ideale: esterno-interno-esterno attorno a ogni corda
  const lineShape = list.map((c) => ({ apex: c.apex, sign: c.dir === 'destra' ? 1 : -1, sig: Math.max(25, (c.exit - c.entry) / 3.2) }));
  const outline = [];
  for (let i = 0; i < n; i += 4) outline.push([+X[i].toFixed(1), +Z[i].toFixed(1)]);
  return { ...def, n, ds, X, Z, H, K: Ks, trackLength, corners: list, lineShape, outline };
}

// ---------------------------------------------------------------- simulazione di un giro
// p: { vs (scala velocità), grip, brake, power, cg (moltiplicatori per curva), lineW, lineShift,
//      ers0, budget, harvestLimit, pitIn, pitOut, ot, seed }
const G = (x, s) => Math.exp(-(x * x) / (2 * s * s));
function simLap(T, p) {
  const { n, ds } = T;
  const r = rng(p.seed);
  const cAt = new Int16Array(n).fill(-1);
  T.corners.forEach((c, k) => { for (let d = c.entry; d <= c.exit; d += ds) cAt[((Math.round(d / ds) % n) + n) % n] = k; });
  const vmax = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const g = (cAt[i] >= 0 ? p.cg[cAt[i]] : 1) * p.grip;
    const k = Math.abs(T.K[i]);
    const den = k - 0.0011 * g;
    vmax[i] = den <= 0 ? 99 : Math.min(99, Math.sqrt((31 * g) / den));
    const d = i * ds;
    if (p.pitOut && d < 380) vmax[i] = Math.min(vmax[i], 22.2);
    if (p.pitIn && d > T.trackLength - 320) vmax[i] = Math.min(vmax[i], 22.2);
  }
  const acc = (v) => Math.min(13, (950 * p.power) / Math.max(v, 5)) - 0.00104 * v * v;
  const dec = (v) => (29 + 0.0013 * v * v) * p.brake;
  const vf = new Float64Array(n), v = new Float64Array(n);
  let s = p.pitOut ? 22 : 60;
  for (let pass = 0; pass < (p.pitOut ? 1 : 2); pass++) for (let i = 0; i < n; i++) { s = Math.min(s, vmax[i]); vf[i] = s; s = Math.sqrt(s * s + 2 * Math.max(0.2, acc(s)) * ds); }
  let w = 60;
  for (let pass = 0; pass < 2; pass++) for (let i = n - 1; i >= 0; i--) { w = Math.min(w, vf[i]); v[i] = w; w = Math.sqrt(w * w + 2 * dec(w) * ds); }

  const o = { d: [], t: [], v: [], th: [], br: [], g: [], st: [], x: [], z: [], e: [], ed: [], eh: [], ot: [], aa: [] };
  let t = 0, e = p.ers0, ed = 0, eh = 0, brakeRun = 0, brakeLen = 1, thrRun = 0;
  for (let i = 0; i < n; i++) {
    const vi = v[i] * p.vs, vn = v[(i + 1) % n] * p.vs;
    const braking = v[i] < vf[i] - 0.05 && v[(i + 1) % n] < v[i];
    const accel = !braking && vn > vi + 0.02;
    let th, br;
    if (braking) {
      if (brakeRun === 0) { let j = i; while (j < n - 1 && v[j] < vf[j] - 0.05 && v[j + 1] < v[j]) j++; brakeLen = Math.max(1, j - i); }
      const f = brakeRun / brakeLen;
      br = Math.max(0.25, 0.97 - 0.7 * f * f) * (p.pitIn && i * ds > T.trackLength - 400 ? 0.4 : 1);
      th = 0; brakeRun++; thrRun = 0;
    } else {
      brakeRun = 0;
      if (accel || vi > 94 * p.vs) { thrRun++; th = Math.min(1, 0.45 + thrRun * 0.11); } else { thrRun = 0; th = 0.35 + 0.35 * (vi / 90); }
      br = 0;
    }
    const kk = T.K[i];
    const st = Math.max(-1, Math.min(1, kk * 13 + gauss(r) * 0.012 + (Math.abs(kk) > 0.01 ? gauss(r) * 0.03 : 0)));
    const gear = vi * 3.6 < 85 ? (vi * 3.6 < 60 ? 2 : 3) : vi * 3.6 < 125 ? 4 : vi * 3.6 < 165 ? 5 : vi * 3.6 < 205 ? 6 : vi * 3.6 < 255 ? 7 : 8;
    // posizione: centro pista + scostamento della traiettoria
    const d = i * ds;
    let off = 0;
    for (const c of T.lineShape) {
      let dd = d - (c.apex + p.lineShift);
      if (dd > T.trackLength / 2) dd -= T.trackLength; else if (dd < -T.trackLength / 2) dd += T.trackLength;
      if (Math.abs(dd) > 6 * c.sig) continue;
      off += c.sign * p.lineW * (G(dd, c.sig) - 0.85 * G(dd + 1.7 * c.sig, c.sig) - 0.85 * G(dd - 1.7 * c.sig, c.sig));
    }
    off = Math.max(-5.5, Math.min(5.5, off));
    const h = T.H[i];
    const x = T.X[i] + Math.cos(h) * off, z = T.Z[i] + Math.sin(h) * off;
    // energia: scarico in accelerazione, recupero in frenata (limite per giro)
    const dt = ds / Math.max(1, (vi + vn) / 2);
    let dep = 0, har = 0;
    if (th > 0.98 && vi < 92 && ed < p.budget && e > 2e5) dep = 350e3 * dt;
    if (br > 0) har = 350e3 * br * dt;
    else if (th < 0.9 && !braking) har = 60e3 * dt;
    har = Math.min(har, Math.max(0, p.harvestLimit - eh));
    e = Math.max(0, Math.min(4e6, e - dep + har)); ed += dep; eh += har;
    const aa = vi > 70 && Math.abs(kk) < 0.0015 && th > 0.95 ? 1 : 0;
    o.d.push(d); o.t.push(Math.round(t)); o.v.push(+(vi * 3.6).toFixed(1)); o.th.push(+th.toFixed(2)); o.br.push(+br.toFixed(2));
    o.g.push(gear); o.st.push(+st.toFixed(3)); o.x.push(+x.toFixed(1)); o.z.push(+z.toFixed(1));
    o.e.push(Math.round(e)); o.ed.push(Math.round(ed)); o.eh.push(Math.round(eh)); o.ot.push(p.ot && aa && d > T.trackLength * 0.8 ? 1 : 0); o.aa.push(aa);
    t += dt * 1000;
  }
  return { pts: o, timeMs: Math.round(t), ersEnd: Math.round(e), deployed: Math.round(ed), harvested: Math.round(eh) };
}

const tAt = (pts, d) => {
  let k = 0;
  while (k < pts.d.length - 1 && pts.d[k + 1] < d) k++;
  if (k >= pts.d.length - 1) return pts.t[pts.t.length - 1];
  const f = (d - pts.d[k]) / (pts.d[k + 1] - pts.d[k]);
  return pts.t[k] + f * (pts.t[k + 1] - pts.t[k]);
};

function cornerMetrics(T, sim, c) {
  const P = sim.pts, ds = T.ds;
  const i0 = Math.max(0, Math.round(c.entry / ds)), i1 = Math.min(P.d.length - 1, Math.round(c.exit / ds));
  const time = Math.round(tAt(P, c.exit) - tAt(P, c.entry));
  let minV = 999, minI = i0, brakeD = null, peak = 0, trail = 0, maxSteer = 0;
  for (let i = Math.max(0, i0 - 30); i <= i1; i++) {
    if (i >= i0 && P.v[i] < minV) { minV = P.v[i]; minI = i; }
    if (brakeD == null && P.br[i] > 0.1 && i <= Math.round(c.apex / ds)) brakeD = P.d[i];
    peak = Math.max(peak, P.br[i]);
    if (i >= i0 && P.br[i] > 0.05 && Math.abs(P.st[i]) > 0.1) trail += ds / Math.max(1, P.v[i] / 3.6) * 1000;
    if (i >= i0) maxSteer = Math.max(maxSteer, Math.abs(P.st[i]));
  }
  let throttleD = null;
  for (let i = minI; i <= Math.min(P.d.length - 1, i1 + 20); i++) if (P.th[i] >= 0.98) { throttleD = P.d[i]; break; }
  return {
    time, brakeD, liftD: null, brakePeak: Math.round(peak * 100), minV: Math.round(minV), minD: P.d[minI], minGear: P.g[minI],
    throttleD, coastMs: 0, entryV: Math.round(P.v[i0]), exitV: Math.round(P.v[i1]), turnInD: c.entry + 40,
    brakeAtTurnIn: brakeD != null ? Math.round(peak * 40) : 0, trailMs: Math.round(trail), counterMs: 0,
    maxSteer: +maxSteer.toFixed(2), corrections: Math.round(Math.abs(P.st[minI] * 3)),
  };
}

// ---------------------------------------------------------------- piloti e generazione del weekend
const GRID = [
  ['Max Verstappen', 'Red Bull Racing', '#3671C6', 1, 0.0], ['Lando Norris', 'McLaren', '#FF8000', 4, 0.06],
  ['Charles Leclerc', 'Ferrari', '#E8002D', 16, 0.12], ['Oscar Piastri', 'McLaren', '#FF8000', 81, 0.15],
  ['George Russell', 'Mercedes', '#27F4D2', 63, 0.22], ['Lewis Hamilton', 'Ferrari', '#E8002D', 44, 0.33],
  ['Andrea Kimi Antonelli', 'Mercedes', '#27F4D2', 12, 0.38], ['Isack Hadjar', 'Red Bull Racing', '#3671C6', 6, 0.55],
  ['Fernando Alonso', 'Aston Martin', '#229971', 14, 0.6], ['Luca Moretti', 'Williams', '#64C4FF', 21, 0.34],
  ['Carlos Sainz', 'Williams', '#64C4FF', 55, 0.5], ['Pierre Gasly', 'Alpine', '#0093CC', 10, 0.7],
  ['Liam Lawson', 'RB', '#6692FF', 30, 0.78], ['Arvid Lindblad', 'RB', '#6692FF', 41, 0.9],
  ['Oliver Bearman', 'Haas', '#B6BABD', 87, 0.8], ['Esteban Ocon', 'Haas', '#B6BABD', 31, 0.85],
  ['Nico Hülkenberg', 'Audi', '#C1002B', 27, 0.88], ['Gabriel Bortoleto', 'Audi', '#C1002B', 5, 0.95],
  ['Lance Stroll', 'Aston Martin', '#229971', 18, 1.0], ['Franco Colapinto', 'Alpine', '#0093CC', 43, 1.05],
  ['Sergio Pérez', 'Cadillac', '#D4AF37', 11, 1.15], ['Valtteri Bottas', 'Cadillac', '#D4AF37', 77, 1.2],
];
const PLAYER = 9;

let nextSessionId = 101, nextLapId = 1;
const SESSIONS = new Map(); // id → sessione completa (interna)
const LAPS = new Map(); // id lap → { lap, T, params, sessionId }
const WEEKENDS = [];

const DAY = 86400000;

function genSession(T, wk, spec, r) {
  const id = nextSessionId++;
  const startedAt = spec.at;
  const drivers = GRID.map(([name, teamName, color, num], car) => ({ car, name, team: teamName, teamColor: color, raceNumber: num, isPlayer: car === PLAYER }));
  const laps = [];
  const race = spec.kind === 'gara';
  const dnfCar = race ? 19 : -1;
  const sessionGrip = spec.evo; // evoluzione della pista nel weekend
  for (const drv of drivers) {
    const skill = GRID[drv.car][4] / 100 * 1.6; // ~ % di velocità persa
    const dr = rng(drv.car * 977 + id * 31);
    // talento per curva (il giocatore migliora in alcune curve nel corso del weekend)
    const cgBase = T.corners.map((_, k) => 1 - Math.abs(gauss(dr)) * 0.035 - (drv.isPlayer ? (spec.playerCorner?.[k] ?? 0) : 0));
    const lineW = 3.6 + dr() * 1.6, lineShift = gauss(dr) * 4;
    let fuel = race ? 100 : spec.kind === 'qualifica' ? 12 : 35;
    let compound = race ? 17 : spec.kind === 'qualifica' ? 16 : (dr() < 0.5 ? 17 : 16);
    let tyreAge = race ? 3 : 0;
    let ers = 4e6, pits = 0;
    const nLaps = race ? (drv.car === dnfCar ? 15 : spec.laps) : spec.laps - Math.floor(dr() * 3);
    const pitLap = race ? 11 + Math.floor(dr() * 6) : 0;
    for (let lap = 1; lap <= nLaps; lap++) {
      // nelle prove e in qualifica: giro di uscita, giri lanciati, rientro ogni ~5 giri
      const runLap = race ? 0 : (lap - 1) % 5;
      const pitOut = race ? lap === pitLap + 1 : runLap === 0;
      const pitIn = race ? lap === pitLap : runLap === 4 || lap === nLaps;
      const cooldown = !race && runLap === 2 && spec.kind === 'qualifica';
      if (pitOut && !race) { tyreAge = lap > 1 && compound === 16 ? 0 : tyreAge; if (lap > 1) fuel = Math.max(fuel, 12); }
      const deg = tyreAge * (compound === 16 ? 0.0011 : compound === 17 ? 0.0007 : 0.0005);
      const vs = (1 - skill) * (1 - fuel * 0.00032) * (1 - deg) * (1 + sessionGrip) * (1 + gauss(dr) * 0.0028) * (cooldown ? 0.93 : 1) * (compound === 16 ? 1.006 : compound === 18 ? 0.995 : 1);
      const params = {
        vs, grip: 1 + gauss(dr) * 0.004, brake: 0.97 + dr() * 0.05, power: 1, cg: cgBase.map((g) => g * (1 + gauss(dr) * 0.006)),
        lineW: lineW + gauss(dr) * 0.2, lineShift: lineShift + gauss(dr) * 2, ers0: Math.round(ers), budget: race ? 2.75e6 + gauss(dr) * 1e5 : 3.3e6,
        harvestLimit: 4e6, pitIn, pitOut, ot: race && dr() < 0.25, seed: drv.car * 100003 + lap * 7 + id * 13,
      };
      const sim = simLap(T, params);
      const timeMs = sim.timeMs + (pitIn && race ? 9000 : 0) + (pitOut && race ? 12000 : 0);
      const s1 = Math.round(tAt(sim.pts, T.sectorFrac[0] * T.trackLength)), s2 = Math.round(tAt(sim.pts, T.sectorFrac[1] * T.trackLength)) - s1;
      const valid = !pitIn && !pitOut && !cooldown && dr() > (race ? 0.04 : 0.1);
      const cornersT = T.corners.map((c) => cornerMetrics(T, sim, c));
      const lapId = nextLapId++;
      const fuelEnd = Math.max(0.5, fuel - (race ? 1.55 : 1.6) - dr() * 0.1);
      const L = {
        id: lapId, car: drv.car, lap, timeMs, valid, pit: pitIn || pitOut, s1Ms: s1, s2Ms: s2, s3Ms: timeMs - s1 - s2,
        compound, tyreAge, fuelStart: +fuel.toFixed(2), fuelEnd: +fuelEnd.toFixed(2), ersStart: Math.round(ers), ersEnd: sim.ersEnd,
        deployedJ: sim.deployed, harvestedJ: sim.harvested, harvestLimitJ: 4e6,
      };
      if (!drv.isPlayer && dr() < 0.08) { L.deployedJ = 0; L.harvestedJ = 0; L.ersStart = 0; L.ersEnd = 0; } // telemetria riservata
      laps.push(L);
      LAPS.set(lapId, { lap: L, T, params, sessionId: id, corners: cornersT, name: drv.name, extraMs: timeMs - sim.timeMs });
      fuel = fuelEnd; ers = sim.ersEnd; tyreAge++;
      if (race && pitIn) { compound = 18; tyreAge = 0; pits++; }
      if (!race && pitIn) { ers = 4e6; compound = dr() < 0.6 ? 16 : compound; tyreAge = compound === 16 ? 0 : tyreAge; pits++; }
    }
    drv._pits = pits;
  }
  // classifica
  const byCar = new Map();
  for (const l of laps) { if (!byCar.has(l.car)) byCar.set(l.car, []); byCar.get(l.car).push(l); }
  const st = drivers.map((d) => {
    const ls = byCar.get(d.car) || [];
    const valid = ls.filter((l) => l.valid);
    return {
      car: d.car, bestLapMs: valid.length ? Math.min(...valid.map((l) => l.timeMs)) : null, laps: ls.length, pitStops: d._pits,
      status: race ? (d.car === dnfCar ? 'Ritirato' : 'Arrivato') : 'Attivo',
      totalTimeS: race && d.car !== dnfCar ? +(ls.reduce((a, l) => a + l.timeMs, 0) / 1000).toFixed(3) : null,
    };
  });
  st.sort((a, b) => race ? (a.totalTimeS == null) - (b.totalTimeS == null) || (a.totalTimeS ?? -a.laps) - (b.totalTimeS ?? -b.laps) : (a.bestLapMs ?? 1e9) - (b.bestLapMs ?? 1e9));
  st.forEach((s, k) => { s.position = k + 1; });
  for (const d of drivers) delete d._pits;

  // report curve per un pilota
  const cornerReport = (car) => T.corners.map((c, k) => {
    const mine = laps.filter((l) => l.car === car && l.valid).map((l) => LAPS.get(l.id).corners[k].time);
    let best = null;
    for (const l of laps) {
      if (!l.valid) continue;
      const tm = LAPS.get(l.id).corners[k].time;
      if (!best || tm < best.t) best = { t: tm, car: l.car };
    }
    const myBest = mine.length ? Math.min(...mine) : null;
    return {
      n: c.n, myBestMs: myBest, myAvgMs: mine.length ? Math.round(mine.reduce((a, b) => a + b, 0) / mine.length) : null, myLaps: mine.length,
      sessionBestMs: best?.t ?? null, sessionBestCar: best?.car ?? null, sessionBestName: best ? GRID[best.car][0] : null,
      bestDeltaS: myBest != null && best ? +((myBest - best.t) / 1000).toFixed(3) : null,
    };
  });

  // eventi
  const er = rng(id * 7);
  const events = [{ t: 0, code: 'SSTA' }];
  const fastest = [...laps].filter((l) => l.valid).sort((a, b) => a.id - b.id);
  let ft = Infinity, tt = 30;
  for (const l of fastest) { tt += l.timeMs / 1000 / 22; if (l.timeMs < ft) { ft = l.timeMs; events.push({ t: Math.round(tt), code: 'FTLP', vehicleIdx: l.car, lapTime: l.timeMs / 1000 }); } }
  events.push({ t: 410, code: 'PENA', penaltyType: 5, infringementType: 27, vehicleIdx: PLAYER, otherVehicleIdx: 255, time: 255, lapNum: 4, placesGained: 255 });
  events.push({ t: 655, code: 'SPTP', vehicleIdx: 2, speed: 351.4, isOverallFastestInSession: 1, isDriverFastestInSession: 1, fastestVehicleIdxInSession: 2, fastestSpeedInSession: 351.4 });
  if (race) {
    events.push({ t: 2, code: 'LGOT' });
    for (let k = 0; k < 9; k++) { const a = Math.floor(er() * 22), b = (a + 1 + Math.floor(er() * 3)) % 22; events.push({ t: Math.round(60 + er() * 1900), code: 'OVTK', overtakingVehicleIdx: a, beingOvertakenVehicleIdx: b }); }
    events.push({ t: 1180, code: 'COLL', vehicle1Idx: 19, vehicle2Idx: 20, severity: 2 });
    events.push({ t: 1215, code: 'RTMT', vehicleIdx: 19, reason: 3 });
    events.push({ t: 1220, code: 'SCAR', safetyCarType: 2, eventType: 0 });
    events.push({ t: 1300, code: 'SCAR', safetyCarType: 2, eventType: 2 });
    events.push({ t: 1302, code: 'PENA', penaltyType: 4, infringementType: 7, vehicleIdx: 12, otherVehicleIdx: 255, time: 5, lapNum: 17, placesGained: 255 });
    events.push({ t: Math.round(st[0].totalTimeS), code: 'CHQF' }, { t: Math.round(st[0].totalTimeS) + 1, code: 'RCWN', vehicleIdx: st[0].car });
  }
  events.push({ t: race ? Math.round(st[0].totalTimeS) + 90 : 3600, code: 'SEND' });
  events.sort((a, b) => a.t - b.t);

  const me = st.find((s) => s.car === PLAYER);
  const S = {
    session: {
      id, weekendKey: wk.key, sessionUID: String(9e15 + id * 1234567), kind: spec.kind, sessionType: spec.sessionType, sessionName: spec.name,
      trackId: T.trackId, trackName: T.trackName, trackLength: T.trackLength, totalLaps: race ? spec.laps : 0,
      startedAt, endedAt: startedAt + (race ? me.totalTimeS * 1000 + 6e5 : 3600e3), playerCar: PLAYER, weather: spec.weather,
    },
    drivers, standings: st, laps, events, cornerReport, T,
    corners: T.corners.map(({ n, label, name, entry, apex, exit, dir, sector }) => ({ n, label, name, entry, apex, exit, dir, sector })),
  };
  SESSIONS.set(id, S);
  return S;
}

function summary(S) {
  const s = S.session;
  const mine = S.laps.filter((l) => l.car === PLAYER);
  const valid = mine.filter((l) => l.valid);
  return {
    id: s.id, sessionUID: s.sessionUID, kind: s.kind, sessionType: s.sessionType, sessionName: s.sessionName,
    startedAt: s.startedAt, endedAt: s.endedAt, playerLaps: mine.length,
    bestLapMs: valid.length ? Math.min(...valid.map((l) => l.timeMs)) : null,
    position: S.standings.find((x) => x.car === PLAYER)?.position ?? null, weather: s.weather,
  };
}

function genWeekend(def, key, start, specs) {
  const T = buildTrack(def);
  const wk = { key, trackId: T.trackId, trackName: T.trackName, startedAt: start, endedAt: start, sessions: [] };
  const r = rng(start % 1e6);
  for (const sp of specs) {
    const S = genSession(T, wk, { ...sp, at: start + sp.dayOff * DAY + sp.hour * 3600e3 }, r);
    wk.sessions.push(S);
  }
  wk.endedAt = Math.max(...wk.sessions.map((S) => S.session.endedAt));
  WEEKENDS.push(wk);
}

const now = Date.UTC(2026, 10, 14, 13, 0);
if (!EMPTY) {
  console.time('fixture');
  genWeekend(MONZA, 'w8123456789', now - 2 * DAY, [
    { kind: 'prove', sessionType: 1, name: 'Prove libere 1', laps: 13, dayOff: 0, hour: 0, evo: 0, weather: 1, playerCorner: [0.03, 0.02, 0.025, 0.02, 0.03, 0.015, 0.02, 0.01, 0.025] },
    { kind: 'qualifica', sessionType: 8, name: 'Qualifica breve', laps: 9, dayOff: 1, hour: 1, evo: 0.003, weather: 0, playerCorner: [0.015, 0.01, 0.02, 0.012, 0.012, 0.018, 0.008, 0.012, 0.01] },
    { kind: 'gara', sessionType: 15, name: 'Gara', laps: 27, dayOff: 2, hour: 1, evo: 0.005, weather: 0, playerCorner: [0.006, 0.004, 0.012, 0.01, 0.004, 0.02, 0.003, 0.016, 0.004] },
  ]);
  genWeekend(MADRID, 'w7001122334', now - 12 * DAY, [
    { kind: 'prove', sessionType: 4, name: 'Prove brevi', laps: 10, dayOff: 0, hour: 0, evo: 0, weather: 2 },
    { kind: 'qualifica', sessionType: 9, name: 'Qualifica one-shot', laps: 3, dayOff: 0, hour: 2, evo: 0.002, weather: 3 },
  ]);
  WEEKENDS.sort((a, b) => b.startedAt - a.startedAt);
  console.timeEnd('fixture');
}

// ---------------------------------------------------------------- risposte API
function weekendDetail(wk) {
  const sess = [...wk.sessions].sort((a, b) => a.session.startedAt - b.session.startedAt);
  const T = sess[0].T;
  const corners = T.corners.map((c, k) => ({
    n: c.n, label: c.label, name: c.name,
    perSession: sess.map((S) => {
      const r = S.cornerReport(PLAYER)[k];
      return { sessionId: S.session.id, kind: S.session.kind, myBestMs: r.myBestMs, myAvgMs: r.myAvgMs, sessionBestMs: r.sessionBestMs, sessionBestName: r.sessionBestName, deltaS: r.bestDeltaS };
    }),
  }));
  const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
  const energy = sess.map((S) => {
    const ls = S.laps.filter((l) => l.car === PLAYER && !l.pit);
    return {
      sessionId: S.session.id, kind: S.session.kind, laps: ls.length, avgDeployedJ: avg(ls.map((l) => l.deployedJ)), avgHarvestedJ: avg(ls.map((l) => l.harvestedJ)),
      avgHarvestLimitJ: avg(ls.map((l) => l.harvestLimitJ)), avgErsStartJ: avg(ls.map((l) => l.ersStart)), avgErsEndJ: avg(ls.map((l) => l.ersEnd)),
    };
  });
  const laps = sess.map((S) => {
    const v = S.laps.filter((l) => l.car === PLAYER && l.valid);
    return { sessionId: S.session.id, kind: S.session.kind, bestLapMs: v.length ? Math.min(...v.map((l) => l.timeMs)) : null, avgLapMs: avg(v.map((l) => l.timeMs)), validLaps: v.length };
  });
  return {
    weekend: { key: wk.key, trackId: wk.trackId, trackName: wk.trackName, startedAt: wk.startedAt, endedAt: wk.endedAt },
    sessions: sess.map(summary), progression: { corners, energy, laps },
  };
}

function sessionDetail(S, q) {
  const car = q.get('car') != null ? Number(q.get('car')) : PLAYER;
  const all = q.get('all') === '1';
  const report = S.cornerReport(car);
  return {
    session: S.session, drivers: S.drivers, standings: S.standings,
    laps: all ? S.laps : S.laps.filter((l) => l.car === car),
    corners: { list: S.corners, report }, events: S.events,
  };
}

function cornerRuns(S, n, q) {
  const k = S.corners.findIndex((c) => c.n === n);
  if (k < 0) return null;
  const car = q.get('car') != null ? Number(q.get('car')) : null;
  const runs = S.laps.filter((l) => car == null || l.car === car).map((l) => {
    const L = LAPS.get(l.id);
    return { lapId: l.id, car: l.car, name: L.name, lap: l.lap, timeMs: L.corners[k].time, valid: l.valid, metrics: L.corners[k] };
  }).sort((a, b) => a.timeMs - b.timeMs);
  return { corner: S.corners[k], runs };
}

function lapTrace(id) {
  const L = LAPS.get(id);
  if (!L) return null;
  const sim = simLap(L.T, L.params);
  // tempi di box aggiunti alla fine (ingresso) o all'inizio (uscita): li spalmo sul tratto lento
  if (L.extraMs) {
    const P = sim.pts, n = P.t.length;
    for (let i = 0; i < n; i++) {
      const d = P.d[i];
      const f = L.params.pitOut ? Math.min(1, d / 380) : Math.max(0, (d - (L.T.trackLength - 320)) / 320);
      P.t[i] = Math.round(P.t[i] + L.extraMs * f);
    }
  }
  const l = L.lap;
  return { lap: { id: l.id, sessionId: L.sessionId, car: l.car, name: L.name, lap: l.lap, timeMs: l.timeMs, valid: l.valid, pit: l.pit }, pts: sim.pts };
}

// ---------------------------------------------------------------- http
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png' };
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); res.end(JSON.stringify(body)); };

function api(p, q, res) {
  let m;
  if (p === '/api/archive/weekends') {
    return json(res, 200, { weekends: WEEKENDS.map((w) => ({ key: w.key, trackId: w.trackId, trackName: w.trackName, startedAt: w.startedAt, endedAt: w.endedAt, sessions: w.sessions.map(summary) })) });
  }
  if ((m = p.match(/^\/api\/archive\/weekends\/([^/]+)$/))) {
    const wk = WEEKENDS.find((w) => w.key === decodeURIComponent(m[1]));
    return wk ? json(res, 200, weekendDetail(wk)) : json(res, 404, { error: 'Weekend non trovato' });
  }
  if ((m = p.match(/^\/api\/archive\/sessions\/(\d+)$/))) {
    const S = SESSIONS.get(Number(m[1]));
    return S ? json(res, 200, sessionDetail(S, q)) : json(res, 404, { error: 'Sessione non trovata' });
  }
  if ((m = p.match(/^\/api\/archive\/sessions\/(\d+)\/corner\/(\d+)$/))) {
    const S = SESSIONS.get(Number(m[1]));
    const out = S && cornerRuns(S, Number(m[2]), q);
    return out ? json(res, 200, out) : json(res, 404, { error: 'Curva non trovata' });
  }
  if ((m = p.match(/^\/api\/archive\/laps\/(\d+)\/trace$/))) {
    const out = lapTrace(Number(m[1]));
    return out ? json(res, 200, out) : json(res, 404, { error: 'Giro non trovato' });
  }
  if (p === '/api/archive/tracks') {
    const seen = new Map();
    for (const w of WEEKENDS) {
      const T = w.sessions[0].T;
      const best = Math.min(...w.sessions.map((S) => summary(S).bestLapMs ?? Infinity));
      const prev = seen.get(T.trackId);
      seen.set(T.trackId, { trackId: T.trackId, trackName: T.trackName, trackLength: T.trackLength, corners: w.sessions[0].corners, outline: T.outline, sessions: (prev?.sessions || 0) + w.sessions.length, bestLapMs: Math.min(prev?.bestLapMs ?? Infinity, best) });
    }
    return json(res, 200, { tracks: [...seen.values()] });
  }
  return json(res, 404, { error: 'Rotta sconosciuta' });
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname.startsWith('/api/archive')) {
    // piccolo ritardo per vedere gli stati di caricamento
    return setTimeout(() => api(url.pathname, url.searchParams, res), 60);
  }
  if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Non disponibile nel server di prova' });
  let file = path.normalize(path.join(ROOT, decodeURIComponent(url.pathname === '/' ? '/storico.html' : url.pathname)));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, buf) => {
    if (err) { res.writeHead(404); return res.end('Non trovato'); }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
    res.end(buf);
  });
});
server.listen(PORT, () => console.log(`Archivio di prova: http://localhost:${PORT}/storico.html${EMPTY ? ' (vuoto)' : ''}`));
