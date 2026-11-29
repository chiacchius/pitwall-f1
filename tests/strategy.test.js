// Test del motore di strategia: modello delle gomme, piano di soste, poi una gara simulata passata per tutta la catena.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { StrategyEngine, pooledSlope, stintTime, planStops, slope, DEFAULT_PIT_LOSS_S } from '../server/strategy.js';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { SessionContext } from '../server/session-context.js';
import { LapTracer } from '../server/laptrace.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- matematica
test('pooledSlope: degrado comune a stint con passo diverso', () => {
  const a = [0, 1, 2, 3, 4].map((x) => ({ x, y: 90 + 0.08 * x }));
  const b = [0, 1, 2, 3].map((x) => ({ x, y: 91.5 + 0.08 * x }));
  const r = pooledSlope([a, b, [{ x: 0, y: 1 }]]);
  assert.ok(Math.abs(r.slope - 0.08) < 1e-9);
  assert.equal(r.n, 9);
  assert.equal(slope([3, 2.8, 2.6, 2.4]).toFixed(2), '-0.20');
});

test('stintTime: forma chiusa uguale alla somma giro per giro, con il crollo oltre la vita utile', () => {
  const m = { base: 90, deg: 0.1, life: 5 };
  let sum = 0;
  for (let a = 3; a < 3 + 6; a++) sum += 90 + 0.1 * a + (a >= 5 ? 0.25 * (a - 5 + 1) : 0);
  assert.ok(Math.abs(stintTime(m, 3, 6) - sum) < 1e-9);
  assert.equal(stintTime(m, 0, 0), 0);
});

test('planStops: una sosta quando le gomme reggono, finestra coerente, regola delle due mescole', () => {
  const models = { 16: { base: 89.6, deg: 0.09, life: 15 }, 17: { base: 90, deg: 0.05, life: 25 }, 18: { base: 90.4, deg: 0.03, life: 35 } };
  const r = planStops({ models, cur: { compound: 17, age: 2 }, laps: 30, pitLoss: 22, available: [16, 17, 18], need2: true });
  assert.equal(r.best.stops.length, 1);
  assert.notEqual(r.best.stops[0].compound, 17, 'serve una mescola diversa');
  assert.ok(r.window.from <= r.best.stops[0].k && r.window.to >= r.best.stops[0].k);
  // senza obbligo e con gomme che durano: nessuna sosta
  const r0 = planStops({ models, cur: { compound: 18, age: 0 }, laps: 20, pitLoss: 22, available: [16, 17, 18], need2: false });
  assert.equal(r0.best.stops.length, 0);
  // gomme molto degradanti e sosta che costa poco: due soste
  const hot = { 16: { base: 89, deg: 0.4, life: 8 }, 17: { base: 89.5, deg: 0.3, life: 10 } };
  const r2 = planStops({ models: hot, cur: { compound: 16, age: 0 }, laps: 30, pitLoss: 12, available: [16, 17], need2: true });
  assert.equal(r2.best.stops.length, 2);
});

// ---------------------------------------------------------------- giri sintetici
function env({ kind = 'gara', totalLaps = 30 } = {}) {
  const tracer = new EventEmitter();
  const lapData = [0, 1, 2].map((i) => ({ carPosition: i + 1, resultStatus: 2, deltaToCarInFrontInMS: i ? 1500 : 0, deltaToRaceLeaderInMS: i * 1500, currentLapNum: 1, lapDistance: 0, pitStatus: 0, numPitStops: 0, driverStatus: 4 }));
  const status = [0, 1, 2].map(() => ({ visualTyreCompound: 17, actualTyreCompound: 19, tyresAgeLaps: 0, fuelInTank: 50, fuelCapacity: 110, fuelRemainingLaps: 1 }));
  const state = {
    sessionUID: '1', header: { playerCarIndex: 1, sessionUID: '1' }, histories: {}, tyreSets: {},
    latest: {
      1: { sessionType: kind === 'gara' ? 15 : 1, totalLaps, trackLength: 5000, safetyCarStatus: 0, weather: 0, weatherForecastSamples: [] },
      2: { lapData }, 7: { carStatusData: status },
    },
  };
  const st = new StrategyEngine({ state, tracer, sessionCtx: { current: { kind } } });
  st.sessionUID = '1';
  const calls = [];
  st.on('call', (c) => calls.push(c));
  const lap = (car, n, t, extra = {}) => tracer.emit('lap', { car, lap: n, time: t * 1000, valid: true, pit: false, sessionUID: '1', start: { compound: 17, tyreAge: n - 1, fuel: 50 - n }, end: { compound: 17, tyreAge: n, fuel: 49 - n }, ...extra });
  return { st, state, lapData, status, calls, lap };
}

test('degrado misurato dai giri, perdita al pit misurata dalle soste altrui', () => {
  const { st, lap } = env();
  for (let n = 2; n <= 12; n++) {
    // passo al netto benzina: 90 + 0.07·età (la benzina scende di 1 kg/giro → −0,03 s/giro)
    for (const car of [0, 1, 2]) lap(car, n, 90 + car * 0.2 + 0.07 * (n - 1) + (50 - n) * 0.03);
  }
  // sosta della vettura 2: giri 13 (ingresso) e 14 (uscita) 22 s più lenti in totale
  lap(2, 13, 90.4 + 0.07 * 12 + 37 * 0.03 + 12, { pit: true });
  lap(2, 14, 90.4 + 37 * 0.03 + 10, { pit: true, start: { compound: 18, tyreAge: 0, fuel: 36 } });
  const m = st.models(1)[17];
  assert.equal(m.degFrom, 'miei giri');
  assert.ok(Math.abs(m.deg - 0.07) < 0.005, `degrado ${m.deg}`);
  assert.ok(Math.abs(m.base - 90.2) < 0.05, `base ${m.base}`);
  const pl = st.pitLoss();
  assert.equal(pl.from, 'misurata');
  assert.ok(Math.abs(pl.s - 22) < 1.5, `perdita ${pl.s}`);
});

test('tendenza dei distacchi: chi mi raggiunge e quando', () => {
  const { st, lapData, lap } = env();
  for (let n = 2; n <= 8; n++) {
    lapData[2].deltaToCarInFrontInMS = 3000 - (n - 2) * 300; // la vettura dietro recupera 0,3 s al giro
    lapData[1].currentLapNum = n + 1;
    lap(1, n, 91);
  }
  const a = st.analysis(1);
  assert.equal(a.behind.trend, -0.3);
  assert.ok(a.behind.lapsTo1s >= 1 && a.behind.lapsTo1s <= 2, `giri ${a.behind.lapsTo1s}`);
});

test('safety car vicino alla finestra: chiamata di box a prezzo ridotto', () => {
  const { st, state, lapData, status, calls, lap } = env({ totalLaps: 20 });
  status[1].tyresAgeLaps = 12;
  for (let n = 2; n <= 12; n++) { lapData[1].currentLapNum = n + 1; lap(1, n, 90 + 0.12 * (n - 1)); }
  st.onPacket({ id: 1, header: { sessionUID: '1' }, data: { ...state.latest[1], safetyCarStatus: 1 } });
  const sc = calls.find((c) => c.key === 'sc-box');
  assert.ok(sc, `chiamate: ${calls.map((c) => c.key)}`);
  assert.match(sc.radio, /box/i);
  assert.ok(sc.radio.includes(String(Math.round(DEFAULT_PIT_LOSS_S / 2))));
});

test('safety car con gomme appena montate: niente "box", il messaggio dice di restare fuori', () => {
  const { st, state, lapData, status, calls, lap } = env({ totalLaps: 20 });
  for (let n = 2; n <= 12; n++) { lapData[1].currentLapNum = n + 1; lap(1, n, 90 + 0.12 * (n - 1)); }
  status[1].tyresAgeLaps = 1; // appena cambiate
  st.onPacket({ id: 1, header: { sessionUID: '1' }, data: { ...state.latest[1], safetyCarStatus: 1 } });
  assert.equal(calls.filter((c) => c.key === 'sc-box').length, 0);
  const sc = calls.find((c) => c.key === 'sc');
  assert.ok(sc, `chiamate: ${calls.map((c) => c.key)}`);
  assert.match(sc.title, /gomme appena montate/);
  assert.match(sc.radio, /restiamo fuori/);
  assert.doesNotMatch(sc.radio, /box/i);
  assert.equal(sc.level, 'crit', 'momento decisivo: lo valuta comunque il modello');
});

// ---------------------------------------------------------------- gara simulata
function runRace() {
  return new Promise((resolve) => {
    const state = new RaceState();
    const sessionCtx = new SessionContext(state);
    const tracer = new LapTracer(state);
    const st = new StrategyEngine({ state, tracer, sessionCtx });
    const out = { st, calls: [], updates: 0 };
    st.on('call', (c) => out.calls.push(c));
    st.on('update', () => out.updates++);
    const sock = dgram.createSocket('udp4');
    sock.bind(0, '127.0.0.1', () => {
      sock.on('message', (msg) => {
        try {
          const pkt = parsePacket(msg);
          state.ingest(pkt, 'test');
          sessionCtx.onPacket(pkt);
          tracer.onPacket(pkt);
          st.onPacket(pkt);
        } catch { /* ignora */ }
      });
      const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '12', '--rate', '60', '--session', 'gara', '--laps', '12', '--seed', '3'], { stdio: 'ignore' });
      (async () => {
        for (let i = 0; i < 230; i++) {
          await sleep(500);
          const stops = Object.values(st.cars).filter((c) => c.laps.some((l) => l.pit)).length;
          if ((st.cars[st.player()]?.laps.length ?? 0) >= 9 && stops >= 6) break;
        }
        sim.kill('SIGKILL');
        sock.close();
        resolve(out);
      })();
    });
  });
}

let R;
before(async () => { R = await runRace(); }, { timeout: 130000 });

test('gara simulata: modello, perdita al pit, piano e rientro sensati', () => {
  const a = R.st.analysis();
  assert.ok(a?.race, 'analisi di gara');
  const cur = a.models[a.cur.compound];
  assert.ok(cur.base > 30 && cur.base < 200, `passo ${cur.base}`);
  assert.ok(cur.deg >= 0 && cur.deg < 0.6);
  assert.ok(a.pitLoss.s >= 8 && a.pitLoss.s <= 60, `perdita ${a.pitLoss.s}`);
  if (a.lapsLeft > 1) assert.ok(a.plan?.best, 'piano di soste');
  assert.ok(a.rejoin?.position >= 1);
  assert.ok(R.updates >= 3);
  const text = R.st.briefing();
  assert.match(text, /STRATEGIA/);
  assert.match(text, /Perdita al pit/);
  assert.doesNotMatch(text, /undefined|NaN/);
  const snap = JSON.stringify(R.st.snapshot());
  assert.doesNotMatch(snap, /NaN/);
  for (const c of R.calls) assert.ok(c.radio && c.title && c.level, JSON.stringify(c));
  if (process.env.PEEK) console.log(JSON.stringify({ calls: R.calls, plan: a.plan, rejoin: a.rejoin, pit: a.pitLoss, tyre: a.tyre, ahead: a.ahead, behind: a.behind }, null, 1), text);
});
