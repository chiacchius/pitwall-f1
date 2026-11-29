#!/usr/bin/env node
// Simulatore di gara: genera pacchetti UDP nel formato F1 25 (2026 Season Pack o 2025)
// e li invia al ricevitore, così la dashboard si può provare senza PS5.
//
//   node tools/simulator.js [--host 127.0.0.1] [--port 20777] [--rate 20] [--laps 12] [--format 2026] [--speed 1]
//                           [--session gara|prove|qualifica] [--perfect (nessun errore di guida voluto)]

import dgram from 'node:dgram';
import { encode, encodeStruct } from '../server/codec.js';
import { HEADER, SCHEMAS, EVENT_DETAILS, EVENT_DETAILS_SIZE } from '../server/schema.js';
import { detectCorners } from '../server/corners.js';

// ------------------------------------------------------------------ opzioni
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const HOST = opt('host', '127.0.0.1');
const PORT = Number(opt('port', 20777));
const RATE = Number(opt('rate', 20));
const LAPS = Number(opt('laps', 12));
const FORMAT = Number(opt('format', 2026));
const SPEED = Number(opt('speed', 1));
const SEED = Number(opt('seed', 7));
// tipo di sessione mostrato al ricevitore: gara (default), prove o qualifica
const SESSION_TYPE = { gara: 15, prove: 1, qualifica: 5 }[opt('session', 'gara')] ?? 15;
const IS_QUALI = SESSION_TYPE >= 5 && SESSION_TYPE <= 14;
// stesso identificativo di weekend per prove, qualifica e gara lanciate con lo stesso seed (come fa il gioco)
const WEEKEND_ID = Number(opt('weekend', String(1000 + Number(opt('seed', 7)))));
const HARVEST_LIMIT = IS_QUALI ? 4e6 : 3.5e6; // energia recuperabile per giro (J)
const schema = SCHEMAS[FORMAT];
if (!schema) { console.error(`Formato ${FORMAT} non supportato (2026 o 2025)`); process.exit(1); }
const NSLOTS = schema.numCars;

// ------------------------------------------------------------------ utilità
function mulberry32(a) {
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
let rnd = mulberry32(SEED);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const gauss = () => (rnd() + rnd() + rnd() - 1.5) / 1.5;

// ------------------------------------------------------------------ pista
const TRACK_LEN = 5120;
const N_PTS = 2048;
// Circuito immaginario: punti di controllo uniti da una spline Catmull-Rom
const CONTROL = [
  [0, 0], [4.5, 0], [9, 0], [10.1, 0.25], [10.4, 1.1], [9.7, 1.9], [8.4, 2.3], [7.4, 3.1], [7.5, 4.3],
  [8.6, 5.2], [10, 6], [11, 7.2], [11.1, 8.6], [10.4, 9.7], [8.6, 10.1], [6, 10.1], [3.6, 10.2], [2.75, 9.95],
  [2.55, 9.3], [3.1, 8.6], [4.3, 7.8], [4.75, 6.7], [4.1, 5.6], [2.6, 5.1], [1.1, 4.4], [-0.4, 3.4], [-0.9, 2.2],
  [-0.85, 0.9], [-0.45, 0.2],
];
function catmullRom(points, samplesPerSeg) {
  const n = points.length;
  const out = [];
  for (let i = 0; i < n; i++) {
    const p0 = points[(i - 1 + n) % n], p1 = points[i], p2 = points[(i + 1) % n], p3 = points[(i + 2) % n];
    for (let k = 0; k < samplesPerSeg; k++) {
      const t = k / samplesPerSeg, t2 = t * t, t3 = t2 * t;
      const f = (a, b, c, d) => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push([f(p0[0], p1[0], p2[0], p3[0]), f(p0[1], p1[1], p2[1], p3[1])]);
    }
  }
  return out;
}
function buildTrack() {
  const raw = catmullRom(CONTROL, 200);
  const R = raw.length;
  let len = 0;
  for (let i = 0; i < R; i++) {
    const [x1, y1] = raw[i];
    const [x2, y2] = raw[(i + 1) % R];
    len += Math.hypot(x2 - x1, y2 - y1);
  }
  const scale = TRACK_LEN / len;
  const pts = raw.map(([x, y]) => [x * scale, y * scale]);
  // ricampionamento a passo costante
  const step = TRACK_LEN / N_PTS;
  const cum = [0];
  for (let i = 1; i <= R; i++) {
    const [x1, y1] = pts[i - 1];
    const [x2, y2] = pts[i % R];
    cum.push(cum[i - 1] + Math.hypot(x2 - x1, y2 - y1));
  }
  const out = [];
  let j = 0;
  for (let i = 0; i < N_PTS; i++) {
    const d = i * step;
    while (cum[j + 1] < d) j++;
    const t = (d - cum[j]) / (cum[j + 1] - cum[j]);
    const [x1, y1] = pts[j];
    const [x2, y2] = pts[(j + 1) % R];
    out.push({ x: lerp(x1, x2, t), z: lerp(y1, y2, t) });
  }
  // curvatura, direzione e profilo di velocità
  for (let i = 0; i < N_PTS; i++) {
    const a = out[(i - 3 + N_PTS) % N_PTS];
    const b = out[i];
    const c = out[(i + 3) % N_PTS];
    const abx = b.x - a.x, abz = b.z - a.z, bcx = c.x - b.x, bcz = c.z - b.z;
    const cross = abx * bcz - abz * bcx;
    const la = Math.hypot(abx, abz), lb = Math.hypot(bcx, bcz), lc = Math.hypot(c.x - a.x, c.z - a.z);
    b.curv = (2 * cross) / (la * lb * lc);
    b.yaw = Math.atan2(c.x - a.x, c.z - a.z);
  }
  const vmaxTop = 92; // m/s ≈ 330 km/h
  const v = out.map((p) => Math.min(vmaxTop, Math.sqrt((4.0 * 9.81) / Math.max(Math.abs(p.curv), 1e-4))));
  for (let pass = 0; pass < 3; pass++) {
    for (let k = N_PTS * 2; k >= 0; k--) {
      const i = k % N_PTS, n = (i + 1) % N_PTS;
      v[i] = Math.min(v[i], Math.sqrt(v[n] * v[n] + 2 * 47 * step));
    }
    for (let k = 0; k <= N_PTS * 2; k++) {
      const i = k % N_PTS, p = (i - 1 + N_PTS) % N_PTS;
      const acc = 13 * (1 - v[p] / 100) + 1.5;
      v[i] = Math.min(v[i], Math.sqrt(v[p] * v[p] + 2 * acc * step));
    }
  }
  out.forEach((p, i) => { p.v = v[i]; });
  // zone ad alta velocità → zone DRS / aerodinamica attiva
  const zones = [];
  let startIdx = -1;
  for (let k = 0; k <= N_PTS; k++) {
    const i = k % N_PTS;
    const fast = out[i].v > 75 && Math.abs(out[i].curv) < 0.0025;
    if (fast && startIdx < 0) startIdx = k;
    if ((!fast || k === N_PTS) && startIdx >= 0) {
      if ((k - startIdx) * step > 380) zones.push({ zoneStart: startIdx / N_PTS, zoneEnd: (k % N_PTS) / N_PTS });
      startIdx = -1;
    }
  }
  const speedTrap = out.reduce((best, p, i) => (p.v > out[best].v ? i : best), 0) / N_PTS;
  return { pts: out, step, zones: zones.slice(0, 4), speedTrap };
}
const TRACK = buildTrack();
if (process.env.SIM_DEBUG) {
  const v = TRACK.pts.map((p) => p.v * 3.6);
  let corners = 0;
  for (let i = 1; i < v.length; i++) { const p = v[(i - 1)], n = v[(i + 1) % v.length]; if (v[i] < p && v[i] <= n && v[i] < 250) corners++; }
  console.log('min', Math.min(...v).toFixed(0), 'max', Math.max(...v).toFixed(0), 'curve', corners, 'zone', JSON.stringify(TRACK.zones));
  let t = 0; for (const p of TRACK.pts) t += TRACK.step / p.v; console.log('giro ideale', t.toFixed(1), 's');
  process.exit(0);
}
// Posizione sulla pista con uno scostamento laterale (traiettoria personale del pilota)
function lineAt(c) {
  const p = trackAt(c.lapDist);
  const d = ((c.lapDist % TRACK_LEN) + TRACK_LEN) % TRACK_LEN;
  let lat = Math.sin(d / 180 + c.idx) * 0.35; // piccole differenze naturali tra piloti
  if (c.idx === PLAYER) {
    const m = MISTAKES.find((x) => x.kind === 'frenata anticipata');
    if (m) {
      const k = m.corner, span = Math.max(40, (k.exit - k.entry) / 2);
      const w = Math.max(0, 1 - Math.abs(d - k.apex) / span);
      const inside = trackAt(k.apex).curv > 0 ? -1 : 1; // lato interno rispetto al vettore "destra"
      lat += -inside * 2.6 * w * w * (3 - 2 * w); // corda più larga di ~2,6 m
    }
  }
  const rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw); // vettore "destra" (come worldRightDir)
  return { ...p, x: p.x + rx * lat, z: p.z + rz * lat };
}

function trackAt(lapDist) {
  const d = ((lapDist % TRACK_LEN) + TRACK_LEN) % TRACK_LEN;
  const f = d / TRACK.step;
  const i = Math.floor(f) % N_PTS;
  const n = (i + 1) % N_PTS;
  const t = f - Math.floor(f);
  const a = TRACK.pts[i], b = TRACK.pts[n];
  return { x: lerp(a.x, b.x, t), z: lerp(a.z, b.z, t), v: lerp(a.v, b.v, t), curv: lerp(a.curv, b.curv, t), yaw: a.yaw };
}
const inZone = (frac) => TRACK.zones.some((z) => (z.zoneStart < z.zoneEnd ? frac >= z.zoneStart && frac <= z.zoneEnd : frac >= z.zoneStart || frac <= z.zoneEnd));

// ------------------------------------------------------------------ griglia
const GRID = [
  ['George Russell', 50, 476, 63, 10], ['Andrea Kimi Antonelli', 165, 476, 12, 41],
  ['Charles Leclerc', 58, 477, 16, 53], ['Lewis Hamilton', 7, 477, 44, 10],
  ['Max Verstappen', 9, 478, 3, 22], ['Isack Hadjar', 149, 478, 6, 28],
  ['Alexander Albon', 62, 479, 23, 80], ['Carlos Sainz', 0, 479, 55, 77],
  ['Fernando Alonso', 3, 480, 14, 77], ['Lance Stroll', 19, 480, 18, 13],
  ['Pierre Gasly', 59, 481, 10, 28], ['Franco Colapinto', 162, 481, 43, 2],
  ['Liam Lawson', 113, 482, 30, 54], ['Arvid Lindblad', 188, 482, 41, 10],
  ['Esteban Ocon', 17, 483, 31, 28], ['Oliver Bearman', 147, 483, 87, 10],
  ['Lando Norris', 54, 484, 4, 10], ['Oscar Piastri', 112, 484, 81, 3],
  ['Nico Hülkenberg', 10, 485, 27, 29], ['Gabriel Bortoleto', 161, 485, 5, 9],
  ['Sergio Pérez', 14, 486, 11, 52], ['Valtteri Bottas', 15, 486, 77, 27],
];
const TEAM_PACE = { 476: 0.996, 477: 0.995, 478: 0.993, 484: 0.997, 480: 0.984, 479: 0.985, 481: 0.979, 482: 0.981, 483: 0.98, 485: 0.977, 486: 0.972 };
const PLAYER = 2; // Leclerc

// Errori di guida voluti del pilota (per provare il coach). --perfect li disattiva.
const SIM_CORNERS = detectCorners(TRACK.pts.map((p, i) => ({ d: i * TRACK.step, v: p.v * 3.6, t: 0, th: 1, br: 0, g: 1 })), TRACK_LEN);
const MISTAKES = args.includes('--perfect') ? [] : [
  { kind: 'frenata anticipata', corner: SIM_CORNERS[2] },
  { kind: 'gas riaperto tardi', corner: SIM_CORNERS[Math.min(5, SIM_CORNERS.length - 1)] },
].filter((m) => m.corner);
// altri errori voluti, per bloccaggi, pattinamento e superficie
const SLIP_ERR = args.includes('--perfect') ? {} : { lock: SIM_CORNERS[0], spin: SIM_CORNERS[4], noKerb: SIM_CORNERS[7], grass: SIM_CORNERS[9] };
const lapPos = (c) => ((c.lapDist % TRACK_LEN) + TRACK_LEN) % TRACK_LEN;

// superficie sotto le ruote (RL, RR, FL, FR): cordolo in uscita di ogni curva; il pilota sbaglia in due curve
function surfaceFor(c) {
  const d = lapPos(c);
  for (const k of SIM_CORNERS) {
    if (d > k.apex + 10 && d < k.apex + 50) {
      if (c.idx === PLAYER && k === SLIP_ERR.grass && d > k.apex + 20) return [7, 0, 7, 0]; // erba con due ruote
      if (c.idx === PLAYER && k === SLIP_ERR.noKerb) return [0, 0, 0, 0];
      return [1, 0, 1, 0]; // ruote esterne sul cordolo
    }
  }
  return [0, 0, 0, 0];
}
const NCARS = GRID.length;
const MAX_ERS = 4e6;
const FUEL_PER_LAP = 1.55;

// ------------------------------------------------------------------ sessione
let session;
function newSession() {
  rnd = mulberry32(SEED + Math.floor(Date.now() / 1000));
  const order = [...Array(NCARS).keys()].sort((a, b) => TEAM_PACE[GRID[b][2]] + gauss() * 0.004 - (TEAM_PACE[GRID[a][2]] + gauss() * 0.004));
  const cars = GRID.map(([name, driverId, teamId, num, nat], i) => {
    const gridPos = order.indexOf(i) + 1;
    const startCompound = rnd() < 0.6 ? 17 : 16;
    return {
      idx: i, name, driverId, teamId, num, nat,
      basePace: TEAM_PACE[teamId] * (1 + gauss() * 0.002), lapPace: 1,
      gridPos, pos: gridPos,
      lapDist: -(gridPos - 1) * 8 - 20, totalDist: -(gridPos - 1) * 8 - 20, lap: 1,
      speed: 0, prevSpeed: 0, throttle: 0, brake: 0, gear: 1, rpm: 4000, steer: 0, drs: 0, aeroMode: 0, overtakeActive: 0,
      lapStart: 0, sectorTimes: [0, 0], sector: 0, invalid: 0, laps: [], best: 0, bestLapNum: 0,
      bestS: [Infinity, Infinity, Infinity], bestSLap: [0, 0, 0],
      tyre: { visual: startCompound, actual: startCompound === 16 ? 18 : 19, age: 0, wear: [0, 0, 0, 0] },
      stints: [], tyreSurf: [70, 70, 70, 70], tyreInner: [80, 80, 80, 80], brakeTemp: [350, 350, 350, 350],
      fuel: FUEL_PER_LAP * LAPS + 3 + rnd() * 2, ers: MAX_ERS * 0.9, ersDeployMode: 1,
      harvestedK: 0, deployed: 0,
      pitLap: Math.round(LAPS * (0.35 + rnd() * 0.3)), pitPhase: null, pitTimer: 0, numPitStops: 0,
      pitLaneTime: 0, pitStopTime: 0,
      penalties: 0, warnings: 0, ccWarnings: 0, status: 4, result: 2,
      finished: false, finishTime: 0, timeAt: new Float64Array(Math.ceil(((LAPS + 2) * TRACK_LEN) / 10)).fill(-1),
      damage: { flw: 0, frw: 0, rw: 0, floor: 0, diff: 0, side: 0, gb: 0, eng: 0 },
      speedTrap: 0, speedTrapLap: 255, gLat: 0, gLon: 0, yaw: 0,
    };
  });
  session = {
    uid: BigInt(Math.floor(rnd() * 2 ** 52)) * 4096n + BigInt(Math.floor(rnd() * 4096)),
    t: 0, frame: 0, cars, phase: 'grid', lightsTimer: 0, lights: 0, events: [],
    safetyCar: 0, vscLap: Math.max(3, Math.round(LAPS * (0.4 + rnd() * 0.3))), vscTimer: 0,
    fastestLap: Infinity, fastestSpeed: 0, fastestSpeedCar: 255, lapPositions: [],
    finishedOrder: [], endTimer: 0, weatherSeed: rnd(), histCursor: 0, tyreCursor: 0,
    drsEnabled: false, overtakeEnabled: false,
  };
  session.lapPositions[0] = cars.map((c) => c.gridPos);
  pushEvent('SSTA', {});
  console.log(`[sim] nuova sessione: ${NCARS} vetture, ${LAPS} giri, formato ${FORMAT}, pista ${TRACK_LEN} m`);
}

function pushEvent(code, details) {
  session.events.push({ code, details });
}

// ------------------------------------------------------------------ fisica semplificata
function stepCar(c, dt, s) {
  if (c.finished && c.speed < 1) { c.speed = 0; return; }
  const frac = ((c.lapDist % TRACK_LEN) + TRACK_LEN) % TRACK_LEN / TRACK_LEN;
  const here = trackAt(c.lapDist);
  const ahead = trackAt(c.lapDist + 25);
  let target = Math.min(here.v, ahead.v + 10);
  const tyrePenalty = 1 - (c.tyre.wear.reduce((a, b) => a + b, 0) / 400) * 0.06;
  const compoundBonus = c.tyre.visual === 16 ? 1.004 : c.tyre.visual === 18 ? 0.996 : 1;
  target *= c.basePace * c.lapPace * tyrePenalty * compoundBonus * (1 + (c.fuel / 100) * -0.01);
  if (c.aeroMode === 1) target *= 1.02;
  if (c.overtakeActive) target *= 1.012;
  if (c.idx === PLAYER && s.phase === 'race') {
    const d = ((c.lapDist % TRACK_LEN) + TRACK_LEN) % TRACK_LEN;
    for (const m of MISTAKES) {
      const k = m.corner;
      // frenata anticipata: guida come se la curva arrivasse 45 m prima (frena prima, arriva più lento)
      if (m.kind === 'frenata anticipata' && d > k.entry - 150 && d < k.apex) target = Math.min(target, trackAt(c.lapDist + 45).v * c.basePace * 0.97);
      // gas riaperto tardi: dopo la corda resta a gas parziale senza accelerare
      if (m.kind === 'gas riaperto tardi' && d > k.apex - 5 && d < k.apex + (k.exit - k.apex) * 0.6) {
        if (c.holdLap !== c.lap) { c.holdLap = c.lap; c.holdSpeed = c.speed; }
        target = Math.min(target, c.holdSpeed * 1.005);
      }
    }
  }
  if (s.safetyCar === 2) target = Math.min(target, 50);
  if (c.finished) target = Math.min(target, 35);

  // pit stop
  if (c.pitPhase === 'in' || c.pitPhase === 'out') {
    target = Math.min(target, 80 / 3.6);
    c.pitLaneTime += dt;
  }
  if (c.pitPhase === 'stop') {
    target = 0;
    c.pitTimer -= dt;
    c.pitLaneTime += dt;
    c.pitStopTime += dt;
    if (c.pitTimer <= 0) {
      c.stints.push({ endLap: c.lap - 1, actual: c.tyre.actual, visual: c.tyre.visual });
      const next = c.tyre.visual === 18 ? 17 : 18;
      c.tyre = { visual: next, actual: next === 18 ? 20 : 19, age: 0, wear: [0, 0, 0, 0] };
      c.pitPhase = 'out';
      c.numPitStops++;
      if (c.damage.flw > 0 || c.damage.frw > 0) { c.damage.flw = 0; c.damage.frw = 0; }
    }
  }
  if (s.phase === 'grid' || s.phase === 'lights') target = 0;

  const acc = 13 * (1 - c.speed / 100) + 1.5;
  c.prevSpeed = c.speed;
  if (target >= c.speed) c.speed = Math.min(target, c.speed + acc * dt);
  else c.speed = Math.max(target, c.speed - 47 * dt);
  const a = (c.speed - c.prevSpeed) / dt;

  // input pilota
  let thr, brk;
  if (a < -3) { brk = clamp(-a / 45, 0.2, 1); thr = 0; } else if (a > 0.8) { thr = 1; brk = 0; } else { thr = c.speed > 0.5 ? clamp(0.45 + c.speed / 200, 0, 0.95) : 0; brk = 0; }
  const k = 1 - Math.exp(-dt * 9);
  c.throttle = lerp(c.throttle, thr, k);
  c.brake = brk > 0 ? lerp(c.brake, brk, k * 1.5) : c.brake * (1 - k * 1.5);
  if (c.brake < 0.02) c.brake = 0;
  const kmh = c.speed * 3.6;
  c.gear = c.speed < 0.3 && s.phase !== 'race' ? 1 : clamp(Math.ceil(kmh / 41), 1, 8);
  const gearLow = (c.gear - 1) * 41;
  c.rpm = Math.round(clamp(c.gear === 1 ? 4500 + (kmh / 41) * 7000 : 9800 + ((kmh - gearLow) / 41) * 2600, 4000, 12600));
  let saw = 0;
  if (c.idx === PLAYER) {
    const d = ((c.lapDist % TRACK_LEN) + TRACK_LEN) % TRACK_LEN;
    const m = MISTAKES.find((x) => x.kind === 'gas riaperto tardi');
    if (m && d > m.corner.entry && d < m.corner.exit) saw = Math.sin(d / 9) * 0.1; // correzioni di sterzo (ogni ~55 m)
  }
  c.steer = clamp(-here.curv * 70 + saw + gauss() * 0.01, -1, 1);
  c.gLat = (c.speed * c.speed * here.curv) / 9.81;
  c.gLon = a / 9.81;
  c.yaw = here.yaw;

  // aerodinamica attiva (2026) / DRS
  const zone = inZone(frac);
  c.aeroMode = zone && s.drsEnabled && s.safetyCar === 0 ? 1 : 0;
  c.drs = FORMAT === 2025 ? c.aeroMode : 0;

  // ERS
  const outLap = IS_QUALI && c.lap % 2 === 1;
  c.ersDeployMode = outLap ? 0 : IS_QUALI ? 2 : 1;
  const power = outLap ? 0 : IS_QUALI ? 95000 : 66000; // W erogati a gas pieno (in gara bilancio leggermente negativo)
  const deploy = c.throttle > 0.9 && c.ers > 0.02 * MAX_ERS ? power * dt * (c.overtakeActive ? 1.6 : 1) : 0;
  const harvestPower = c.brake > 0 ? 300000 : c.throttle < 0.6 ? 80000 : outLap ? 60000 : 0;
  const harvest = c.harvestedK >= HARVEST_LIMIT ? 0 : harvestPower * dt;
  c.ers = clamp(c.ers - deploy + harvest, 0, MAX_ERS);
  c.deployed += deploy;
  c.harvestedK += harvest;

  // temperature
  const lat = Math.abs(c.gLat);
  for (let w = 0; w < 4; w++) {
    const front = w >= 2;
    const outer = here.curv > 0 ? (w === 0 || w === 2) : (w === 1 || w === 3);
    const load = lat * (outer ? 1.25 : 0.7) + c.brake * (front ? 2.2 : 1) + c.throttle * (front ? 0.2 : 0.6);
    const targetSurf = 82 + load * 4.5 + kmh / 60 + gauss() * 1.5 - (c.pitPhase ? 10 : 0);
    c.tyreSurf[w] = lerp(c.tyreSurf[w], targetSurf, 1 - Math.exp(-dt * 1.4));
    c.tyreInner[w] = lerp(c.tyreInner[w], 92 + load * 2.5 + kmh / 80, 1 - Math.exp(-dt * 0.12));
    const bTarget = c.brake > 0 ? 450 + c.brake * 650 * (front ? 1 : 0.85) : 330 + kmh * 0.4;
    c.brakeTemp[w] = lerp(c.brakeTemp[w], bTarget, 1 - Math.exp(-dt * (c.brake > 0 ? 2.5 : 0.5)));
    if (s.phase === 'race' && c.speed > 1) {
      const rate = (c.tyre.visual === 16 ? 2.6 : c.tyre.visual === 17 ? 1.8 : 1.25) / TRACK_LEN;
      c.tyre.wear[w] += c.speed * dt * rate * (0.6 + load * 0.25) * (front && w === 3 ? 1.15 : 1);
    }
  }
  if (s.phase === 'race') c.fuel = Math.max(0, c.fuel - (FUEL_PER_LAP / TRACK_LEN) * c.speed * dt * (0.6 + c.throttle * 0.5));

  // avanzamento
  const ds = c.speed * dt;
  const prevLapDist = c.lapDist;
  c.lapDist += ds;
  c.totalDist += ds;
  if (c.totalDist > 0) {
    const bin = Math.floor(c.totalDist / 10);
    for (let b = Math.max(0, Math.floor((c.totalDist - ds) / 10)); b <= bin && b < c.timeAt.length; b++) if (c.timeAt[b] < 0) c.timeAt[b] = s.t;
  }

  // settori
  const lapTimeMs = (s.t - c.lapStart) * 1000;
  const crossMs = (line) => (s.t - dt * ((c.lapDist - line) / (ds || 1)) - c.lapStart) * 1000; // istante esatto di passaggio
  if (c.sector === 0 && c.lapDist >= TRACK_LEN / 3 && prevLapDist < TRACK_LEN / 3) { c.sectorTimes[0] = crossMs(TRACK_LEN / 3); c.sector = 1; }
  if (c.sector === 1 && c.lapDist >= (2 * TRACK_LEN) / 3 && prevLapDist < (2 * TRACK_LEN) / 3) { c.sectorTimes[1] = crossMs((2 * TRACK_LEN) / 3) - c.sectorTimes[0]; c.sector = 2; }

  // ingresso box
  if (c.pitPhase === null && c.lap === c.pitLap && c.lapDist > TRACK_LEN - 350 && !c.finished && s.phase === 'race') {
    c.pitPhase = 'in';
    c.pitLaneTime = 0;
    c.pitStopTime = 0;
    if (c.idx === (PLAYER + 1) % NCARS || c.idx === PLAYER - 1) pushEvent('TMPT', { vehicleIdx: c.idx });
  }
  if (c.pitPhase === 'in' && c.lapDist >= 90 && c.lapDist < TRACK_LEN / 2) { c.pitPhase = 'stop'; c.pitTimer = 2.3 + Math.abs(gauss()) * 0.8; }
  if (c.pitPhase === 'out' && c.lapDist > 380 && c.lapDist < TRACK_LEN / 2) c.pitPhase = 'done';

  // giro completato
  if (c.lapDist >= TRACK_LEN && prevLapDist < TRACK_LEN) {
    const lineMs = crossMs(TRACK_LEN);
    c.lapDist -= TRACK_LEN;
    if (c.lap >= 1 && s.phase === 'race' && c.totalDist > TRACK_LEN * 0.5) completeLap(c, s, lineMs);
    else { c.lapStart = s.t; c.sector = 0; }
    c.lapStart = s.t - (lapTimeMs - lineMs) / 1000;
  }

  // eventi casuali per il giro
  if (s.phase === 'race' && !c.finished && rnd() < 0.00002 * (dt * 60)) {
    c.invalid = 1;
    c.ccWarnings++;
    c.warnings++;
    pushEvent('PENA', { penaltyType: 5, infringementType: 7, vehicleIdx: c.idx, otherVehicleIdx: 255, time: 255, lapNum: c.lap, placesGained: 255 });
    if (c.warnings % 3 === 0) {
      c.penalties += 5;
      pushEvent('PENA', { penaltyType: 4, infringementType: 21, vehicleIdx: c.idx, otherVehicleIdx: 255, time: 5, lapNum: c.lap, placesGained: 255 });
    }
  }
}

function completeLap(c, s, lapTimeMs) {
  if (c.finished) { c.lapStart = s.t; c.sector = 0; return; }
  const s1 = c.sectorTimes[0], s2 = c.sectorTimes[1];
  const s3 = lapTimeMs - s1 - s2;
  const valid = !c.invalid;
  c.laps.push({ time: Math.round(lapTimeMs), s: [s1, s2, s3].map(Math.round), valid });
  [s1, s2, s3].forEach((v, i) => { if (valid && v < c.bestS[i]) { c.bestS[i] = v; c.bestSLap[i] = c.lap; } });
  if (valid && (!c.best || lapTimeMs < c.best)) { c.best = lapTimeMs; c.bestLapNum = c.lap; }
  if (valid && lapTimeMs < s.fastestLap && c.lap > 1) {
    s.fastestLap = lapTimeMs;
    pushEvent('FTLP', { vehicleIdx: c.idx, lapTime: lapTimeMs / 1000 });
  }
  c.lastLap = Math.round(lapTimeMs);
  c.lapStart = s.t;
  c.sector = 0;
  c.sectorTimes = [0, 0];
  c.invalid = 0;
  c.tyre.age++;
  c.harvestedK = 0;
  c.deployed = 0;
  c.lapPace = 1 + gauss() * 0.003;
  if (c.pitPhase === 'done') c.pitPhase = null;
  if (c.lap === 3 && c.idx === PLAYER && rnd() < 0.7) {
    c.damage.flw = 12 + Math.round(rnd() * 15);
    const other = (PLAYER + 3) % NCARS;
    pushEvent('COLL', { vehicle1Idx: c.idx, vehicle2Idx: other, severity: 0 });
  }
  if (c.lap >= LAPS) {
    c.finished = true;
    c.result = 3;
    c.finishTime = s.t;
    s.finishedOrder.push(c.idx);
    if (s.finishedOrder.length === 1) { pushEvent('CHQF', {}); pushEvent('RCWN', { vehicleIdx: c.idx }); }
  } else {
    c.lap++;
    (s.lapPositions[c.lap - 1] ||= new Array(NCARS).fill(0))[c.idx] = c.pos;
  }
}

function updateRace(dt) {
  const s = session;
  s.t += dt;
  if (s.phase === 'grid' && s.t > 3) { s.phase = 'lights'; s.lightsTimer = 0; }
  if (s.phase === 'lights') {
    s.lightsTimer += dt;
    const n = Math.min(5, Math.floor(s.lightsTimer));
    if (n > s.lights) { s.lights = n; pushEvent('STLG', { numLights: n }); }
    if (s.lightsTimer > 6.2) { s.phase = 'race'; pushEvent('LGOT', {}); for (const c of s.cars) c.lapStart = s.t; }
  }
  for (const c of s.cars) stepCar(c, dt, s);

  if (s.phase === 'race') {
    const leaderLap = Math.max(...s.cars.map((c) => c.lap));
    if (!s.drsEnabled && leaderLap >= 3) { s.drsEnabled = true; pushEvent('DRSE', {}); }
    if (FORMAT === 2026 && !s.overtakeEnabled && leaderLap >= 3) { s.overtakeEnabled = true; pushEvent('OVEN', {}); }
    // VSC
    if (s.safetyCar === 0 && leaderLap === s.vscLap && s.vscTimer === 0) {
      s.safetyCar = 2; s.vscTimer = 35;
      pushEvent('SCAR', { safetyCarType: 2, eventType: 0 });
      pushEvent('DRSD', { reason: 1 });
      s.drsEnabled = false;
    }
    if (s.safetyCar === 2) {
      s.vscTimer -= dt;
      if (s.vscTimer < 5 && !s.vscEnding) { s.vscEnding = true; pushEvent('SCAR', { safetyCarType: 2, eventType: 1 }); }
      if (s.vscTimer <= 0) { s.safetyCar = 0; s.vscTimer = -1; pushEvent('SCAR', { safetyCarType: 2, eventType: 3 }); s.drsEnabled = true; pushEvent('DRSE', {}); }
    }
  }

  // classifica
  const before = new Map(s.cars.map((c) => [c.idx, c.pos]));
  const ranked = [...s.cars].sort((a, b) => {
    const fa = s.finishedOrder.indexOf(a.idx), fb = s.finishedOrder.indexOf(b.idx);
    if (fa >= 0 || fb >= 0) return (fa < 0 ? 999 : fa) - (fb < 0 ? 999 : fb);
    return b.totalDist - a.totalDist;
  });
  ranked.forEach((c, i) => { c.pos = i + 1; });
  if (s.phase === 'race' && s.safetyCar === 0) {
    for (const c of ranked) {
      const was = before.get(c.idx);
      if (c.pos < was && !c.pitPhase && !c.finished) {
        const victim = ranked[c.pos];
        if (victim && before.get(victim.idx) === c.pos && !victim.pitPhase) pushEvent('OVTK', { overtakingVehicleIdx: c.idx, beingOvertakenVehicleIdx: victim.idx });
      }
    }
  }
  // overtake mode: entro 1 s dalla vettura davanti
  for (let i = 0; i < ranked.length; i++) {
    const c = ranked[i];
    const front = ranked[i - 1];
    c.gapFront = front ? gapBetween(front, c, s.t) : 0;
    c.gapLeader = i ? gapBetween(ranked[0], c, s.t) : 0;
    c.overtakeAvail = FORMAT === 2026 && s.overtakeEnabled && front && c.gapFront < 1 && !c.finished ? 1 : 0;
    c.overtakeActive = c.overtakeAvail && c.aeroMode === 1 && c.ers > MAX_ERS * 0.2 ? 1 : 0;
  }

  // speed trap
  for (const c of s.cars) {
    const frac = c.lapDist / TRACK_LEN;
    if (s.phase === 'race' && Math.abs(frac - TRACK.speedTrap) < (c.speed * dt) / TRACK_LEN + 1e-6 && c.lap > 1) {
      const kmh = c.speed * 3.6;
      if (kmh > c.speedTrap) {
        c.speedTrap = kmh;
        c.speedTrapLap = c.lap;
        const overall = kmh > s.fastestSpeed;
        if (overall) { s.fastestSpeed = kmh; s.fastestSpeedCar = c.idx; }
        if (overall || c.idx === PLAYER) pushEvent('SPTP', { vehicleIdx: c.idx, speed: kmh, isOverallFastestInSession: overall ? 1 : 0, isDriverFastestInSession: 1, fastestVehicleIdxInSession: s.fastestSpeedCar, fastestSpeedInSession: s.fastestSpeed });
      }
    }
  }

  // fine gara
  if (s.finishedOrder.length === NCARS && s.phase === 'race') {
    s.phase = 'finished';
    s.endTimer = 12;
    sendFinalClassification();
    pushEvent('SEND', {});
  }
  if (s.phase === 'finished') {
    s.endTimer -= dt;
    if (s.endTimer <= 0) newSession();
  }
  return ranked;
}

function gapBetween(front, back, now) {
  if (back.totalDist <= 0) return 0;
  const bin = Math.floor(back.totalDist / 10);
  const t = front.timeAt[bin];
  return t >= 0 ? Math.max(0, now - t) : 0;
}

// ------------------------------------------------------------------ codifica pacchetti
const sock = dgram.createSocket('udp4');
let sentPackets = 0;

function send(id, body) {
  const s = session;
  const bodySchema = schema.packets[id];
  const buf = new Uint8Array(HEADER.size + bodySchema.size);
  const view = new DataView(buf.buffer);
  encodeStruct(view, 0, HEADER, {
    packetFormat: FORMAT, gameYear: 25, gameMajorVersion: 1, gameMinorVersion: 20, packetVersion: 1, packetId: id,
    sessionUID: s.uid, sessionTime: s.t, frameIdentifier: s.frame, overallFrameIdentifier: s.frame,
    playerCarIndex: PLAYER, secondaryPlayerCarIndex: 255,
  });
  encodeStruct(view, HEADER.size, bodySchema, body);
  sock.send(buf, PORT, HOST);
  sentPackets++;
}

const pad = (arr, filler = {}) => { const out = arr.slice(); while (out.length < NSLOTS) out.push(filler); return out; };
const msParts = (ms) => ({ min: Math.floor(ms / 60000), ms: Math.round(ms % 60000) });

function sendEvent(code, details) {
  const key = code === 'COLL' ? `COLL${FORMAT}` : code === 'PMDI' ? 'PMEN' : code;
  const det = new Uint8Array(EVENT_DETAILS_SIZE);
  if (EVENT_DETAILS[key]) det.set(encode(EVENT_DETAILS[key], details));
  send(3, { eventStringCode: [...code].map((ch) => ch.charCodeAt(0)), eventDetails: [...det] });
}

function sendMotion() {
  send(0, {
    carMotionData: pad(session.cars.map((c) => {
      const p = lineAt(c);
      const fx = Math.sin(c.yaw), fz = Math.cos(c.yaw);
      const g = FORMAT === 2026 ? 1000 : 1;
      return {
        worldPositionX: p.x, worldPositionY: 0, worldPositionZ: p.z,
        worldVelocityX: fx * c.speed, worldVelocityY: 0, worldVelocityZ: fz * c.speed,
        worldForwardDirX: Math.round(fx * 32767), worldForwardDirY: 0, worldForwardDirZ: Math.round(fz * 32767),
        worldRightDirX: Math.round(fz * 32767), worldRightDirY: 0, worldRightDirZ: Math.round(-fx * 32767),
        gForceLateral: Math.round(clamp(c.gLat, -6, 6) * g * (FORMAT === 2026 ? 1 : 1000)) / (FORMAT === 2026 ? 1 : 1000),
        gForceLongitudinal: Math.round(clamp(c.gLon, -6, 6) * g * (FORMAT === 2026 ? 1 : 1000)) / (FORMAT === 2026 ? 1 : 1000),
        gForceVertical: FORMAT === 2026 ? 1000 : 1, yaw: c.yaw, pitch: 0, roll: 0,
      };
    })),
  });
}

function sendLapData() {
  const s = session;
  send(2, {
    lapData: pad(s.cars.map((c) => {
      const curMs = s.phase === 'race' ? Math.max(0, (s.t - c.lapStart) * 1000) : 0;
      const s1 = c.sector >= 1 ? msParts(c.sectorTimes[0]) : { min: 0, ms: 0 };
      const s2 = c.sector >= 2 ? msParts(c.sectorTimes[1]) : { min: 0, ms: 0 };
      const gf = msParts(c.gapFront * 1000), gl = msParts(c.gapLeader * 1000);
      return {
        lastLapTimeInMS: c.lastLap || 0, currentLapTimeInMS: Math.round(curMs),
        sector1TimeMSPart: s1.ms, sector1TimeMinutesPart: s1.min, sector2TimeMSPart: s2.ms, sector2TimeMinutesPart: s2.min,
        deltaToCarInFrontMSPart: gf.ms, deltaToCarInFrontMinutesPart: gf.min,
        deltaToRaceLeaderMSPart: gl.ms, deltaToRaceLeaderMinutesPart: gl.min,
        lapDistance: c.lapDist, totalDistance: c.totalDist, safetyCarDelta: s.safetyCar ? gauss() * 0.4 : 0,
        carPosition: c.pos, currentLapNum: c.lap, pitStatus: c.pitPhase === 'stop' ? 2 : c.pitPhase === 'in' || c.pitPhase === 'out' ? 1 : 0,
        numPitStops: c.numPitStops, sector: c.sector, currentLapInvalid: c.invalid, penalties: c.penalties,
        totalWarnings: c.warnings, cornerCuttingWarnings: c.ccWarnings, numUnservedDriveThroughPens: 0,
        numUnservedStopGoPens: 0, gridPosition: c.gridPos, driverStatus: c.finished ? 2 : c.pitPhase ? 3 : IS_QUALI ? (c.lap % 2 === 1 ? 3 : 1) : SESSION_TYPE < 15 ? 1 : 4,
        resultStatus: c.result, pitLaneTimerActive: c.pitPhase && c.pitPhase !== 'done' ? 1 : 0,
        pitLaneTimeInLaneInMS: Math.round(c.pitLaneTime * 1000), pitStopTimerInMS: Math.round(c.pitStopTime * 1000),
        pitStopShouldServePen: 0, speedTrapFastestSpeed: c.speedTrap, speedTrapFastestLap: c.speedTrapLap,
      };
    }), { resultStatus: 0 }),
    timeTrialPBCarIdx: 255, timeTrialRivalCarIdx: 255,
  });
}

function sendTelemetry() {
  const s = session;
  send(6, {
    carTelemetryData: pad(s.cars.map((c) => ({
      speed: Math.round(c.speed * 3.6), throttle: c.throttle, steer: c.steer, brake: c.brake, clutch: 0, gear: c.gear,
      engineRPM: c.rpm, drs: c.drs, revLightsPercent: Math.round(clamp((c.rpm - 9500) / 3000, 0, 1) * 100),
      revLightsBitValue: 0, brakesTemperature: c.brakeTemp.map(Math.round), tyresSurfaceTemperature: c.tyreSurf.map((v) => Math.round(clamp(v, 0, 255))),
      tyresInnerTemperature: c.tyreInner.map((v) => Math.round(clamp(v, 0, 255))), engineTemperature: Math.round(98 + c.throttle * 12),
      tyresPressure: c.tyreSurf.map((v, w) => (w >= 2 ? 22.5 : 21) + (v - 80) * 0.035), surfaceType: surfaceFor(c),
    }))),
    mfdPanelIndex: 255, mfdPanelIndexSecondaryPlayer: 255, suggestedGear: 0,
  });
}

function sendTelemetry2() {
  if (FORMAT !== 2026) return;
  send(16, {
    carTelemetry2Data: pad(session.cars.map((c) => ({
      activeAeroMode: c.aeroMode, activeAeroAvailable: session.drsEnabled ? 1 : 0, activeAeroActivationDistance: 0,
      overtakeAvailable: c.overtakeAvail, overtakeActive: c.overtakeActive, overtakeActivationDistance: 0,
      regulations2026: 1, drivingWrongWay: 0,
    }))),
  });
}

function sendStatus() {
  const lapsLeft = (c) => LAPS - c.lap + 1 - c.lapDist / TRACK_LEN;
  send(7, {
    carStatusData: pad(session.cars.map((c) => ({
      tractionControl: 0, antiLockBrakes: 0, fuelMix: 1, frontBrakeBias: 56, pitLimiterStatus: c.pitPhase && c.pitPhase !== 'done' ? 1 : 0,
      fuelInTank: c.fuel, fuelCapacity: 110, fuelRemainingLaps: c.fuel / FUEL_PER_LAP - lapsLeft(c),
      maxRPM: 12600, idleRPM: 4000, maxGears: 8, drsAllowed: session.drsEnabled ? 1 : 0, drsActivationDistance: 0,
      actualTyreCompound: c.tyre.actual, visualTyreCompound: c.tyre.visual, tyresAgeLaps: c.tyre.age,
      vehicleFiaFlags: session.safetyCar ? 3 : 0, enginePowerICE: 400000 * c.throttle, enginePowerMGUK: c.throttle > 0.9 ? 120000 : 0,
      ersStoreEnergy: c.ers, ersDeployMode: c.overtakeActive ? 3 : c.ersDeployMode, ersHarvestedThisLapMGUK: c.harvestedK,
      ersHarvestedThisLapMGUH: 0, ersHarvestedLimitPerLap: HARVEST_LIMIT, ersDeployedThisLap: c.deployed, networkPaused: 0,
    }))),
  });
}

function sendDamage() {
  send(10, {
    carDamageData: pad(session.cars.map((c) => ({
      tyresWear: c.tyre.wear, tyresDamage: c.tyre.wear.map((w) => Math.round(Math.max(0, w - 40) / 2)), brakesDamage: [0, 0, 0, 0],
      tyreBlisters: c.tyre.wear.map((w) => Math.round(Math.max(0, w - 55) * 1.5)),
      frontLeftWingDamage: c.damage.flw, frontRightWingDamage: c.damage.frw, rearWingDamage: c.damage.rw, floorDamage: c.damage.floor,
      diffuserDamage: c.damage.diff, sidepodDamage: c.damage.side, drsFault: 0, ersFault: 0, gearBoxDamage: 8 + c.idx % 5,
      engineDamage: 4, engineMGUHWear: 0, engineESWear: 11, engineCEWear: 9, engineICEWear: 14, engineMGUKWear: 12, engineTCWear: 10,
      engineBlown: 0, engineSeized: 0,
    }))),
  });
}

function sendSession() {
  const s = session;
  const forecast = [0, 5, 10, 15, 30, 45].map((off, i) => ({
    sessionType: SESSION_TYPE, timeOffset: off, weather: i < 3 ? 1 : i < 5 ? 2 : 3, trackTemperature: 34 - i, trackTemperatureChange: i ? 1 : 2,
    airTemperature: 24 - Math.floor(i / 2), airTemperatureChange: i > 1 ? 1 : 2, rainPercentage: [5, 8, 15, 30, 55, 70][i],
  }));
  const marshal = Array.from({ length: 18 }, (_, i) => ({ zoneStart: i / 18, zoneFlag: s.safetyCar ? 3 : 0 }));
  send(1, {
    weather: 1, trackTemperature: 34, airTemperature: 24, totalLaps: LAPS, trackLength: TRACK_LEN, sessionType: SESSION_TYPE, trackId: 42,
    formula: FORMAT === 2026 ? 13 : 0, sessionTimeLeft: Math.max(0, 7200 - Math.round(s.t)), sessionDuration: 7200, pitSpeedLimit: 80,
    gamePaused: 0, isSpectating: 0, spectatorCarIndex: 255, sliProNativeSupport: 0, numMarshalZones: marshal.length, marshalZones: marshal,
    safetyCarStatus: s.safetyCar, networkGame: 0, numWeatherForecastSamples: forecast.length, weatherForecastSamples: forecast,
    forecastAccuracy: 1, aiDifficulty: 95, weekendLinkIdentifier: WEEKEND_ID, seasonLinkIdentifier: 7, sessionLinkIdentifier: SESSION_TYPE, pitStopWindowIdealLap: Math.round(LAPS * 0.4), pitStopWindowLatestLap: Math.round(LAPS * 0.6),
    pitStopRejoinPosition: Math.min(NCARS, s.cars[PLAYER].pos + 4), gearboxAssist: 1, gameMode: 4, ruleSet: 1, timeOfDay: 900,
    sessionLength: 7, speedUnitsLeadPlayer: 1, numVirtualSafetyCarPeriods: s.vscTimer !== 0 ? 1 : 0, carDamage: 2, carDamageRate: 1,
    collisions: 2, safetyCar: 2, formationLap: 0, redFlags: 2, numSessionsInWeekend: 5, weekendStructure: [1, 2, 3, 7, 15],
    sector2LapDistanceStart: TRACK_LEN / 3, sector3LapDistanceStart: (2 * TRACK_LEN) / 3,
    activeAeroTrackStatus: 0, numActiveAeroZonesFull: TRACK.zones.length, activeAeroZonesFull: TRACK.zones,
    numActiveAeroZonesPartial: 0, activeAeroZonesPartial: [], numDRSZones: 0, drsZones: [], startReactionTime: 0.21,
  });
}

function sendParticipants() {
  send(4, {
    numActiveCars: NCARS,
    participants: pad(session.cars.map((c) => ({
      aiControlled: c.idx === PLAYER ? 0 : 1, driverId: c.driverId, networkId: 255, teamId: FORMAT === 2026 ? c.teamId : (c.teamId <= 485 ? c.teamId - 476 : 41), myTeam: 0, raceNumber: c.num,
      nationality: c.nat, name: c.name, yourTelemetry: 1, showOnlineNames: 1, techLevel: 0, platform: 255, numColours: 0, liveryColours: [],
    }))),
  });
}

function sendSetups() {
  send(5, {
    carSetups: pad(session.cars.map((c) => (c.idx === PLAYER ? {
      frontWing: 28, rearWing: 24, onThrottle: 60, offThrottle: 55, frontCamber: -3.2, rearCamber: -1.8, frontToe: 0.05, rearToe: 0.2,
      frontSuspension: 30, rearSuspension: 12, frontAntiRollBar: 14, rearAntiRollBar: 6, frontSuspensionHeight: 24, rearSuspensionHeight: 52,
      brakePressure: 100, brakeBias: 56, engineBraking: 70, rearLeftTyrePressure: 21.5, rearRightTyrePressure: 21.5,
      frontLeftTyrePressure: 23.0, frontRightTyrePressure: 23.0, ballast: 6, fuelLoad: 22,
    } : {}))),
    nextFrontWingValue: 28,
  });
}

function sendHistory(c) {
  const laps = c.laps.map((l) => {
    const p = l.s.map(msParts);
    return {
      lapTimeInMS: l.time, sector1TimeMSPart: p[0].ms, sector1TimeMinutesPart: p[0].min, sector2TimeMSPart: p[1].ms,
      sector2TimeMinutesPart: p[1].min, sector3TimeMSPart: p[2].ms, sector3TimeMinutesPart: p[2].min, lapValidBitFlags: l.valid ? 0x0f : 0x00,
    };
  });
  if (!c.finished) {
    const p1 = msParts(c.sector >= 1 ? c.sectorTimes[0] : 0), p2 = msParts(c.sector >= 2 ? c.sectorTimes[1] : 0);
    laps.push({ lapTimeInMS: 0, sector1TimeMSPart: p1.ms, sector1TimeMinutesPart: p1.min, sector2TimeMSPart: p2.ms, sector2TimeMinutesPart: p2.min, lapValidBitFlags: c.invalid ? 0 : 0x0f });
  }
  const stints = [...c.stints.map((st) => ({ endLap: st.endLap, tyreActualCompound: st.actual, tyreVisualCompound: st.visual })),
    { endLap: 255, tyreActualCompound: c.tyre.actual, tyreVisualCompound: c.tyre.visual }];
  send(11, {
    carIdx: c.idx, numLaps: laps.length, numTyreStints: stints.length, bestLapTimeLapNum: c.bestLapNum,
    bestSector1LapNum: c.bestSLap[0], bestSector2LapNum: c.bestSLap[1], bestSector3LapNum: c.bestSLap[2],
    lapHistoryData: laps, tyreStintsHistoryData: stints,
  });
}

function sendTyreSets(c) {
  const sets = [];
  const dry = [[16, 18], [16, 18], [16, 18], [16, 18], [16, 18], [16, 18], [16, 18], [16, 18], [17, 19], [17, 19], [17, 19], [18, 20], [18, 20]];
  dry.forEach(([v, a]) => sets.push({ visualTyreCompound: v, actualTyreCompound: a, wear: 0, available: 1, recommendedSession: 15, lifeSpan: v === 16 ? 14 : v === 17 ? 22 : 30, usableLife: v === 16 ? 14 : v === 17 ? 22 : 30, lapDeltaTime: v === 16 ? -450 : v === 18 ? 520 : 0, fitted: 0 }));
  for (let i = 0; i < 4; i++) sets.push({ visualTyreCompound: 7, actualTyreCompound: 7, wear: 0, available: 1, lifeSpan: 30, usableLife: 30, lapDeltaTime: 3500 });
  for (let i = 0; i < 3; i++) sets.push({ visualTyreCompound: 8, actualTyreCompound: 8, wear: 0, available: 1, lifeSpan: 40, usableLife: 40, lapDeltaTime: 6500 });
  const fittedIdx = sets.findIndex((st) => st.visualTyreCompound === c.tyre.visual);
  const avgWear = c.tyre.wear.reduce((a, b) => a + b, 0) / 4;
  sets[fittedIdx] = { ...sets[fittedIdx], fitted: 1, wear: Math.round(avgWear), lifeSpan: Math.max(0, sets[fittedIdx].usableLife - c.tyre.age), lapDeltaTime: 0 };
  send(12, { carIdx: c.idx, tyreSetData: sets, fittedIdx });
}

function sendLapPositions() {
  const lp = session.lapPositions;
  const n = Math.min(50, lp.length);
  const flat = new Array(50 * NSLOTS).fill(0);
  for (let l = 0; l < n; l++) for (let i = 0; i < NCARS; i++) flat[l * NSLOTS + i] = lp[l]?.[i] ?? 0;
  send(15, { numLaps: n, lapStart: 0, positionForVehicleIdx: flat });
}

function sendMotionEx() {
  const c = session.cars[PLAYER];
  const ws = c.speed;
  const slip = (c.throttle > 0.9 ? 0.04 : 0) - c.brake * 0.06;
  const d = lapPos(c);
  const slips = [slip, slip, slip * 0.5, slip * 0.5];
  if (SLIP_ERR.lock && c.brake > 0.3 && d > SLIP_ERR.lock.apex - 120 && d < SLIP_ERR.lock.apex) slips[2] = -0.35; // bloccaggio anteriore sinistra
  if (SLIP_ERR.spin && c.throttle > 0.3 && d > SLIP_ERR.spin.apex && d < SLIP_ERR.spin.apex + 70) { slips[0] = 0.28; slips[1] = 0.25; } // pattinamento
  send(13, {
    suspensionPosition: [12, 12, 8, 8].map((v) => v + c.gLon * 2 + gauss()), suspensionVelocity: [0, 0, 0, 0].map(() => gauss() * 20),
    suspensionAcceleration: [0, 0, 0, 0].map(() => gauss() * 200), wheelSpeed: [ws, ws, ws, ws].map((v) => v * (1 + slip)),
    wheelSlipRatio: slips, wheelSlipAngle: [0, 0, 0, 0].map(() => c.steer * 0.05),
    wheelLatForce: [1, 1, 1, 1].map(() => c.gLat * 2500), wheelLongForce: [1, 1, 1, 1].map(() => c.gLon * 2500),
    heightOfCOGAboveGround: 0.28, localVelocityX: 0, localVelocityY: 0, localVelocityZ: c.speed, angularVelocityX: 0,
    angularVelocityY: c.speed * trackAt(c.lapDist).curv, angularVelocityZ: 0, angularAccelerationX: 0, angularAccelerationY: 0,
    angularAccelerationZ: 0, frontWheelsAngle: c.steer * 0.3, wheelVertForce: [4000, 4000, 3500, 3500].map((v) => v + c.speed * c.speed * 0.5),
    frontAeroHeight: 0.03 - c.speed * 0.0001, rearAeroHeight: 0.07 - c.speed * 0.0002, frontRollAngle: c.gLat * 0.003,
    rearRollAngle: c.gLat * 0.002, chassisYaw: c.steer * 0.02, chassisPitch: c.gLon * 0.004, wheelCamber: [-0.03, -0.03, -0.055, -0.055],
    wheelCamberGain: [0, 0, 0, 0],
  });
}

function sendFinalClassification() {
  const s = session;
  send(8, {
    numCars: NCARS,
    classificationData: pad(s.cars.map((c) => {
      const stints = [...c.stints, { endLap: c.lap, actual: c.tyre.actual, visual: c.tyre.visual }];
      return {
        position: c.pos, numLaps: c.laps.length, gridPosition: c.gridPos, points: [25, 18, 15, 12, 10, 8, 6, 4, 2, 1][c.pos - 1] || 0,
        numPitStops: c.numPitStops, resultStatus: 3, resultReason: 2, bestLapTimeInMS: Math.round(c.best || 0),
        totalRaceTime: c.finishTime, penaltiesTime: c.penalties, numPenalties: c.penalties ? 1 : 0, numTyreStints: stints.length,
        tyreStintsActual: stints.map((st) => st.actual), tyreStintsVisual: stints.map((st) => st.visual), tyreStintsEndLaps: stints.map((st) => st.endLap),
      };
    })),
  });
}

// ------------------------------------------------------------------ loop principale
newSession();
const dtFrame = 1 / RATE;
let tick = 0;
setInterval(() => {
  const s = session;
  const sub = 4;
  for (let i = 0; i < sub; i++) updateRace((dtFrame * SPEED) / sub);
  s.frame++;
  tick++;
  for (const e of s.events.splice(0)) sendEvent(e.code, e.details);
  sendMotion();
  sendLapData();
  sendTelemetry();
  sendTelemetry2();
  sendStatus();
  sendMotionEx();
  const every = (hz) => tick % Math.max(1, Math.round(RATE / hz)) === 0;
  if (every(2) || tick === 1) { sendSession(); sendSetups(); }
  if (every(10) || tick === 1) sendDamage();
  if (every(0.2) || tick === 1) sendParticipants();
  if (every(1)) sendLapPositions();
  // Session History e Tyre Sets: 20 al secondo, una vettura alla volta
  const perFrame = Math.max(1, Math.round(20 / RATE));
  for (let k = 0; k < perFrame; k++) {
    sendHistory(s.cars[s.histCursor++ % NCARS]);
    sendTyreSets(s.cars[s.tyreCursor++ % NCARS]);
  }
}, 1000 / RATE);

setInterval(() => {
  const c = session.cars[PLAYER];
  console.log(`[sim] t=${session.t.toFixed(0)}s  fase=${session.phase}  ${c.name}: P${c.pos} giro ${c.lap}/${LAPS}  pacchetti inviati=${sentPackets}`);
}, 10000);

console.log(`[sim] invio a ${HOST}:${PORT} a ${RATE} Hz (velocità x${SPEED})`);
if (MISTAKES.length) console.log(`[sim] errori voluti di ${GRID[PLAYER][0]}: ${MISTAKES.map((m) => `curva ${m.corner.n} (${m.kind})`).join(', ')} · --perfect per toglierli`);
