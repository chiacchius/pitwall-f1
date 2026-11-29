// Test dell'analisi energia: regole per qualifica, gara e prove su giri sintetici,
// poi una qualifica e una gara simulate passate per tutta la catena del server.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { EnergyAnalyzer, summarizeLap, trackZones } from '../server/energy.js';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { SessionContext } from '../server/session-context.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CAP = 4e6;
const LEN = 3000;
// tre curve; rettilinei: 750-1350 (verso curva 2), 1650-2250 (verso curva 3), principale 2550-3000 + 0-450
const CORNERS = [
  { n: 1, entry: 450, apex: 600, exit: 750 },
  { n: 2, entry: 1350, apex: 1500, exit: 1650 },
  { n: 3, entry: 2250, apex: 2400, exit: 2550 },
];

// Giro sintetico: in frenata (prima della corda) recupera, in accelerazione e sui rettilinei usa energia.
// dep: J ogni 10 m a gas pieno; harv: J ogni 10 m in frenata; cornerDep: J ogni 10 m usati a gas parziale prima della corda
function lap(n, { start = CAP, dep = 12000, harv = 40000, cornerDep = 0, limit = 3e6, time = 80000, valid = true, pit = false, ot = null, sessionUID = '1', car = 0 } = {}) {
  const pts = [];
  let e = start, ed = 0, eh = 0, t = 0;
  for (let d = 0; d <= LEN - 5; d += 10) {
    const c = CORNERS.find((x) => d >= x.entry && d < x.apex);
    let th = 1, br = 0, use = 0, gain = 0;
    if (c && cornerDep) { th = 0.5; use = cornerDep; } else if (c) { th = 0; br = 0.8; gain = eh + harv <= limit ? harv : 0; } else use = dep;
    use = Math.min(use, e); // a secco: niente deploy
    e = Math.min(CAP, e - use + gain);
    ed += use; eh += gain;
    const inOt = ot && d >= ot[0] && d < ot[1];
    pts.push({ d, t, v: c ? 150 : 300, th, br, g: 7, st: 0, x: null, z: null, e, ed, eh, em: inOt ? 3 : 1, ot: inOt ? 1 : 0, aa: c ? 0 : 1, drs: 0 });
    t += time / (LEN / 10);
  }
  const last = pts[pts.length - 1];
  return { car, lap: n, time, valid, pit, trackLen: LEN, sessionUID, pts, start: { ers: start }, end: { ers: last.e, harvestLimit: limit }, energy: { deployed: last.ed, harvested: last.eh } };
}

function env(kind, { totalLaps = 20, corners = CORNERS } = {}) {
  const tracer = new EventEmitter();
  const lapData = [0, 1, 2].map((i) => ({ carPosition: i + 1, resultStatus: 2, deltaToCarInFrontInMS: 5000, currentLapNum: 1, lapDistance: 0 }));
  const state = {
    sessionUID: '1', header: { playerCarIndex: 0, sessionUID: '1' }, histories: {},
    latest: { 1: { sessionType: { gara: 15, qualifica: 5, prove: 1 }[kind], totalLaps, trackLength: LEN }, 2: { lapData } },
  };
  const en = new EnergyAnalyzer({ state, tracer, coach: { corners }, sessionCtx: { current: { sessionUID: '1', kind, weekendKey: 'w1' } } });
  return { en, state, lapData, feed: (l) => tracer.emit('lap', l), tracer };
}

const words = (s) => s.trim().split(/\s+/).length;

// ---------------------------------------------------------------- riepilogo del giro
test('riepilogo: energia usata, recuperata, limite, rettilinei e punti a secco', () => {
  const z = trackZones(CORNERS, LEN);
  assert.deepEqual(z.straights.map((s) => s.label), ['rettilineo verso curva 2', 'rettilineo verso curva 3', 'rettilineo principale']);
  const s = summarizeLap(lap(3, { start: 3e6, dep: 12000, harv: 30000, limit: 2e6 }), { zones: z });
  assert.equal(s.restricted, false);
  assert.ok(Math.abs(s.startPct - 0.75) < 1e-9);
  assert.equal(s.harvestedJ, 45 * 30000);
  assert.ok(Math.abs(s.limitUsedPct - (45 * 30000) / 2e6) < 1e-9);
  assert.equal(s.unusedHarvestJ, 2e6 - 45 * 30000);
  assert.ok(s.straightDeployPct > 0.7, `rettilinei ${s.straightDeployPct}`);
  assert.ok(s.cornerDeployPct < 0.01);
  assert.ok(Math.abs(s.straightDeployPct + s.exitDeployPct + s.cornerDeployPct - 1) < 1e-9);
  assert.equal(s.netJ, s.endJ - s.startJ);
  // deploy a gas parziale prima della corda = energia in curva
  const c = summarizeLap(lap(3, { cornerDep: 15000, harv: 0 }), { zones: z });
  assert.ok(c.cornerDeployPct > 0.15, `curva ${c.cornerDeployPct}`);
  // batteria che si svuota: rettilineo e punto
  const dry = summarizeLap(lap(3, { start: 1.2e6, dep: 15000, harv: 5000 }), { zones: z });
  assert.ok(dry.lowAt, 'punto a secco non trovato');
  assert.equal(dry.dryStraights[0].label, 'rettilineo verso curva 2');
  assert.match(dry.lowAt.where, /rettilineo verso curva 2|curva 1/);
  // telemetria riservata
  const blank = lap(1);
  for (const p of blank.pts) { p.e = 0; p.ed = 0; p.eh = 0; }
  assert.equal(summarizeLap(blank, { zones: z }).restricted, true);
});

test('capacità: 4 MJ, o di più se il gioco mostra valori superiori', () => {
  const { en, feed } = env('prove');
  feed(lap(1));
  assert.equal(en.capacity, CAP);
  const big = lap(2, { start: 5e6 });
  big.pts[0].e = 5e6;
  feed(big);
  assert.equal(en.capacity, 5e6);
  assert.ok(Math.abs(en.lapSummary(0, 2).startPct - 1) < 1e-9);
});

// ---------------------------------------------------------------- qualifica
test('qualifica: partito scarico, energia inutilizzata, a secco prima del rettilineo', () => {
  let E = env('qualifica');
  E.feed(lap(2, { start: 2e6, dep: 6000 }));
  let keys = E.en.candidates(0).map((c) => c.key);
  assert.ok(keys.includes('q-start-low'), keys.join());
  assert.match(E.en.tip(0).text, /Partito scarico, al 50%/);

  E = env('qualifica');
  E.feed(lap(2, { start: CAP, dep: 3000, harv: 20000 }));
  const t = E.en.tip(0);
  assert.equal(t.key, 'q-end-unused');
  assert.match(t.text, /^Finito con energia inutilizzata, al \d+%/);

  E = env('qualifica');
  E.feed(lap(2, { start: 1.6e6, dep: 15000, harv: 5000 }));
  const dry = E.en.tip(0);
  assert.equal(dry.key, 'q-dry-rettilineo verso curva 2');
  assert.equal(dry.text, 'Batteria a secco prima del rettilineo verso curva 2.');
});

test('qualifica: giro di lancio con recupero sotto il limite e niente ripetizioni', () => {
  const { en, feed } = env('qualifica');
  feed(lap(1, { time: 110000, start: 2e6, dep: 1000, harv: 20000, limit: 3e6 })); // lancio lento: 0,9 MJ su 3
  assert.equal(en.lapSummary(0, 1).type, 'lanciato'); // unico giro: per ora è il riferimento
  feed(lap(2, { time: 80000, start: 2.8e6, dep: 14000 }));
  assert.equal(en.lapSummary(0, 1).type, 'preparazione');
  assert.equal(en.lapSummary(0, 2).type, 'lanciato');
  const keys = en.candidates(0).map((c) => c.key);
  assert.ok(keys.includes('q-prep-harvest'), keys.join());
  // la stessa chiave non torna nel giro successivo
  const said = [];
  for (let n = 3; n <= 5; n++) {
    feed(lap(n, { time: 80000, start: 2e6, dep: 3000 }));
    said.push(en.tip(0)?.key);
  }
  assert.equal(new Set(said.filter(Boolean)).size, said.filter(Boolean).length, said.join());
});

// ---------------------------------------------------------------- gara
test('gara: tendenza che svuota la batteria → avviso con i giri rimanenti', () => {
  const { en, feed } = env('gara', { totalLaps: 30 });
  let e = CAP;
  for (let n = 1; n <= 4; n++) {
    const l = lap(n, { start: e, dep: 6000, harv: 20000 }); // circa -0,6 MJ a giro
    feed(l);
    e = l.end.ers;
  }
  const S = en.sessionSummary(0);
  assert.ok(S.trend.netPerLapJ < -3e5, JSON.stringify(S.trend));
  assert.ok(S.trend.lapsToEmpty > 0 && S.trend.lapsToEmpty <= 5, JSON.stringify(S.trend));
  const t = en.tip(0);
  assert.equal(t.key, 'r-trend');
  assert.match(t.text, /^Batteria in calo: a secco tra \d giri/);
  // bilancio neutro: nessun avviso di tendenza
  const n2 = env('gara');
  for (let n = 1; n <= 4; n++) n2.feed(lap(n, { start: 3e6, dep: 4000, harv: 30000 }));
  assert.ok(!n2.en.candidates(0).some((c) => c.key === 'r-trend'));
});

test('gara: a secco sul rettilineo principale e difesa con chi è entro un secondo', () => {
  const { en, feed, lapData } = env('gara');
  lapData[0].carPosition = 2; lapData[1].carPosition = 1; lapData[2].carPosition = 3;
  lapData[0].deltaToCarInFrontInMS = 3000;
  lapData[2].deltaToCarInFrontInMS = 600; // dietro a 0,6 s
  feed(lap(5, { start: 0.9e6, dep: 5000, harv: 10000, limit: 3e6 }));
  const L = en.lapSummary(0);
  assert.ok(L.dryStraights.some((s) => s.main), JSON.stringify(L.dryStraights));
  const keys = en.candidates(0).map((c) => c.key);
  assert.ok(keys.includes('r-dry-main'), keys.join());
  assert.ok(keys.includes('r-defend'), keys.join());
  // finito quasi vuoto: la batteria è già a secco, non "sostenibile"
  assert.equal(en.sessionSummary(0).trend.empty, true);
  assert.equal(keys[0], 'r-empty');
  assert.ok(keys.every((k) => k.startsWith('r-')));
});

test('gara: overtake disponibile e non usato (misurato con onPacket)', () => {
  const { en, feed, state } = env('gara');
  state.latest[16] = { carTelemetry2Data: [{ overtakeAvailable: 1, overtakeActive: 0 }, {}, {}] };
  state.latest[6] = { carTelemetryData: [{ throttle: 1 }, { throttle: 1 }, { throttle: 1 }] };
  const ld = (d, lapNum) => [0, 1, 2].map((i) => ({ carPosition: i + 1, resultStatus: 2, deltaToCarInFrontInMS: i ? 800 : 0, currentLapNum: lapNum, lapDistance: d }));
  for (let d = 0; d < LEN; d += 20) en.onPacket({ id: 2, header: { sessionUID: '1' }, data: { lapData: ld(d, 4) } });
  feed(lap(4, { start: 3e6, dep: 4000, harv: 30000 }));
  const L = en.lapSummary(0);
  assert.ok(L.overtake.availDist > 2500, JSON.stringify(L.overtake));
  assert.equal(L.overtake.missed, true);
  assert.equal(en.tip(0).key, 'r-ot-missed');
  // usato: non è un'occasione persa
  const E2 = env('gara');
  E2.state.latest[16] = state.latest[16];
  E2.state.latest[6] = state.latest[6];
  for (let d = 0; d < LEN; d += 20) E2.en.onPacket({ id: 2, header: { sessionUID: '1' }, data: { lapData: ld(d, 4) } });
  E2.feed(lap(4, { start: 3e6, dep: 4000, harv: 30000, ot: [800, 1300] }));
  const L2 = E2.en.lapSummary(0);
  assert.ok(L2.overtake.ms > 0 && L2.overtake.dist >= 490 && !L2.overtake.missed, JSON.stringify(L2.overtake));
  assert.ok(L2.modeShare.overtake > 0.1);
});

// ---------------------------------------------------------------- prove
test('prove: schema del giro migliore, costanza e briefing', () => {
  const { en, feed } = env('prove');
  feed(lap(1, { time: 81000, start: 3e6, dep: 6000 }));
  feed(lap(2, { time: 80500, start: 3.5e6, dep: 14000, harv: 45000 }));
  feed(lap(3, { time: 79000, start: CAP, dep: 10000, harv: 45000 }));
  const t = en.tip(0);
  assert.equal(t.key, 'p-best-3');
  assert.match(t.text, /^Miglior giro: partito al 100%, \d+% energia sui rettilinei\. Replicalo\.$/);
  const keys = en.candidates(0).map((c) => c.key);
  assert.ok(keys.includes('p-consistency'), keys.join());
  const S = en.sessionSummary(0);
  assert.equal(S.best.lap, 3);
  assert.equal(S.validLaps, 3);
  const b = en.briefing(0, 'come uso i rettilinei?');
  assert.match(b, /^ENERGIA \(prove libere/);
  assert.match(b, /Miglior giro G3/);
  assert.match(b, /Energia per rettilineo/);
  assert.ok(b.length < 1800, `briefing troppo lungo: ${b.length}`);
});

test('snapshot per la scheda: tabella giri, curve di carica e curve della pista', () => {
  const { en, feed } = env('qualifica');
  feed(lap(1, { time: 82000 }));
  feed(lap(2, { time: 79000 }));
  feed(lap(3, { time: 80000 }));
  en.tip(0);
  const s = en.snapshot(0);
  assert.equal(s.kind, 'qualifica');
  assert.equal(s.laps.length, 3);
  assert.equal(s.best.lap, 2);
  assert.equal(s.last.lap, 3);
  assert.ok(s.last.d.length <= 400 && s.last.d.length === s.last.pct.length);
  assert.equal(s.corners.length, 3);
  assert.ok(s.tip?.text);
  assert.ok(JSON.stringify(s).length < 40000);
  // evento per ogni giro
  const seen = [];
  en.on('lapEnergy', (e) => seen.push(e));
  feed(lap(4));
  assert.equal(seen[0].kind, 'qualifica');
  assert.equal(seen[0].summary.lap, 4);
});

test('tutti i consigli sono brevi (al massimo 12 parole)', () => {
  const texts = [];
  for (const kind of ['qualifica', 'gara', 'prove']) {
    const { en, feed, lapData } = env(kind);
    lapData[0].carPosition = 2; lapData[1].carPosition = 1; lapData[2].carPosition = 3; lapData[2].deltaToCarInFrontInMS = 500;
    let e = 1.5e6;
    for (let n = 1; n <= 5; n++) {
      const l = lap(n, { start: e, dep: 9000 + n * 1500, harv: 20000, time: 80000 - n * 100, cornerDep: n === 4 ? 9000 : 0 });
      feed(l);
      e = Math.max(5e5, l.end.ers);
      texts.push(...en.candidates(0).map((c) => c.text));
    }
  }
  assert.ok(texts.length >= 6);
  for (const t of texts) assert.ok(words(t) <= 12, `troppo lungo: "${t}"`);
});

// ---------------------------------------------------------------- simulatore: qualifica e gara
function runSim(kind) {
  return new Promise((resolve) => {
    const state = new RaceState();
    const sessionCtx = new SessionContext(state);
    const tracer = new LapTracer(state);
    const coach = new Coach({ state, tracer });
    const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
    const out = { kind, energy, coach, state, events: [], tips: [] };
    energy.on('lapEnergy', (e) => {
      out.events.push(e);
      if (e.car === energy.player()) { const t = energy.tip(e.car); if (t) out.tips.push({ ...t, lap: e.lap }); }
    });
    const sock = dgram.createSocket('udp4');
    sock.bind(0, '127.0.0.1', () => {
      sock.on('message', (msg) => {
        try {
          const pkt = parsePacket(msg);
          state.ingest(pkt, 'test');
          sessionCtx.onPacket(pkt);
          tracer.onPacket(pkt);
          energy.onPacket(pkt);
        } catch { /* ignora */ }
      });
      const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '10', '--rate', '60', '--session', kind, '--seed', '5'], { stdio: 'ignore' });
      (async () => {
        for (let i = 0; i < 220 && (energy.history[energy.player()]?.length ?? 0) < 4; i++) await sleep(500);
        sim.kill('SIGKILL');
        sock.close();
        resolve(out);
      })();
    });
  });
}

let Q, G;
before(async () => {
  [Q, G] = await Promise.all([runSim('qualifica'), runSim('gara')]);
}, { timeout: 120000 });

for (const which of ['qualifica', 'gara']) {
  test(`simulatore (${which}): riepiloghi sensati per tutte le vetture`, () => {
    const R = which === 'qualifica' ? Q : G;
    const me = R.energy.player();
    const mine = R.events.filter((e) => e.car === me);
    assert.ok(mine.length >= 4, `giri analizzati: ${mine.length}`);
    assert.ok(R.events.every((e) => e.kind === which));
    assert.ok(new Set(R.events.map((e) => e.car)).size >= 10, 'servono i giri di tutte le vetture');
    // simulatore: in qualifica giri di lancio (niente energia, ricarica) e giri lanciati alternati;
    // limite di recupero 4 MJ in qualifica, 3,5 MJ in gara
    const limit = which === 'qualifica' ? 4e6 : 3.5e6;
    const outLaps = mine.filter((e) => e.summary.deployedJ < 1e5);
    if (which === 'qualifica') assert.ok(outLaps.length >= 1, 'in qualifica ci sono giri di lancio senza energia usata');
    else assert.equal(outLaps.length, 0);
    for (const { summary: s } of mine) {
      assert.equal(s.restricted, false);
      assert.equal(s.harvestLimitJ, limit);
      assert.ok(s.harvestedJ > 1e6, `recuperata ${s.harvestedJ}`);
      assert.ok(s.limitUsedPct > 0.3 && s.limitUsedPct <= 1.05, `limite ${s.limitUsedPct}`);
      if (s.deployedJ < 1e5) continue; // giro di lancio: le altre verifiche riguardano i giri spinti
      assert.ok(s.deployedJ > 1e6 && s.deployedJ < 9e6, `usata ${s.deployedJ}`);
      assert.ok(s.startPct >= 0 && s.startPct <= 1.001 && s.endPct >= 0 && s.endPct <= 1.001);
      assert.ok(Math.abs(s.straightDeployPct + s.exitDeployPct + s.cornerDeployPct - 1) < 1e-6);
      assert.ok(s.straightDeployPct + s.exitDeployPct > 0.85, `rettilinei e uscite ${s.straightDeployPct + s.exitDeployPct}`);
      assert.ok(s.cornerDeployPct < 0.1, `in curva ${s.cornerDeployPct}`);
      assert.ok(s.minAt.where.length > 0);
      assert.ok(Math.abs(Object.values(s.modeShare).reduce((a, b) => a + b, 0) - 1) < 0.01);
    }
    const snap = R.energy.snapshot(me);
    assert.equal(snap.kind, which);
    assert.ok(snap.last.d.length > 50 && snap.last.d.length <= 400);
    assert.ok(snap.best && snap.corners?.length >= 8);
    const b = R.energy.briefing(me, '');
    assert.ok(b.startsWith(`ENERGIA (${which}`), b.slice(0, 40));
    assert.ok(b.length < 1800, `briefing ${b.length} caratteri`);
  });

  test(`simulatore (${which}): consigli prodotti e coerenti con la sessione`, () => {
    const R = which === 'qualifica' ? Q : G;
    assert.ok(R.tips.length >= 1, 'nessun consiglio');
    const prefix = which === 'qualifica' ? 'q-' : 'r-';
    for (const t of R.tips) {
      assert.ok(t.key.startsWith(prefix), `${t.key} in ${which}`);
      assert.ok(words(t.text) <= 12, t.text);
    }
    // la stessa chiave non si ripete prima di 3 giri
    const lastLap = {};
    for (const t of R.tips) {
      if (lastLap[t.key] != null) assert.ok(t.lap - lastLap[t.key] >= 3, `${t.key} ripetuto ai giri ${lastLap[t.key]} e ${t.lap}`);
      lastLap[t.key] = t.lap;
    }
  });
}
