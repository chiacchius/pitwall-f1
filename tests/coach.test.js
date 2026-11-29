// Test del coach di guida: riconoscimento curve, diagnosi e consigli su una sessione simulata.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { detectCorners, cornerMetrics, compareCorner, spokenGap, lineOffsets } from '../server/corners.js';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach, coachBriefing } from '../server/coach.js';
import { Engineer } from '../server/engineer.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Giro sintetico: rettilinei a 300 km/h con tre curve a velocità diverse
function syntheticLap({ brakeShift = 0, lateThrottle = 0 } = {}) {
  const len = 3000;
  const corners = [{ apex: 600, v: 90 }, { apex: 1500, v: 160 }, { apex: 2400, v: 220 }];
  const pts = [];
  let t = 0;
  for (let d = 0; d <= len; d += 4) {
    let v = 300, th = 1, br = 0;
    for (const [k, c] of corners.entries()) {
      const brakeLen = (300 - c.v) * 1.1 + (k === 0 ? brakeShift : 0);
      const accLen = (300 - c.v) * 2.2 + (k === 1 ? lateThrottle : 0);
      if (d >= c.apex - brakeLen && d < c.apex) { v = Math.min(v, c.v + (300 - c.v) * ((c.apex - d) / brakeLen)); br = 0.9; th = 0; }
      if (d >= c.apex && d < c.apex + accLen) {
        v = Math.min(v, c.v + (300 - c.v) * ((d - c.apex) / accLen));
        th = k === 1 && d < c.apex + lateThrottle ? 0.5 : 1;
        br = 0;
      }
    }
    if (pts.length) t += (4 / (((v + pts[pts.length - 1].v) / 2) / 3.6)) * 1000;
    pts.push({ d, t, v, th, br, g: Math.max(2, Math.ceil(v / 40)) });
  }
  return { pts, len };
}

test('riconosce le curve dal profilo di velocità', () => {
  const { pts, len } = syntheticLap();
  const cs = detectCorners(pts, len);
  assert.equal(cs.length, 3);
  assert.deepEqual(cs.map((c) => Math.round(c.apex / 50) * 50), [600, 1500, 2400]);
  for (const c of cs) assert.ok(c.entry < c.apex && c.apex < c.exit);
});

test('diagnosi: frenata anticipata e gas riaperto tardi', () => {
  const ref = syntheticLap();
  const me = syntheticLap({ brakeShift: 40, lateThrottle: 60 });
  const cs = detectCorners(ref.pts, ref.len);
  const a = compareCorner(cornerMetrics(me.pts, cs[0]), cornerMetrics(ref.pts, cs[0]));
  assert.equal(a[0].key, 'brake-early');
  assert.match(a[0].text, /frena \d+ metri più tardi/);
  const b = compareCorner(cornerMetrics(me.pts, cs[1]), cornerMetrics(ref.pts, cs[1]));
  assert.ok(b.some((x) => x.key === 'throttle-late'), JSON.stringify(b));
  assert.equal(compareCorner(cornerMetrics(ref.pts, cs[2]), cornerMetrics(ref.pts, cs[2])).length, 0);
});

test('traiettoria: corda più larga riconosciuta in metri', () => {
  // curva a sinistra di 90° (arco di raggio 60 m); io allargo fino a 2,5 m a centro curva
  const R = 60, arc = (wide) => {
    const pts = [];
    for (let a = -0.3; a <= 1.9; a += 0.01) {
      const d = R * a;
      const bump = wide * Math.max(0, 1 - Math.abs(d - R * Math.PI / 4) / 40);
      const r = R + bump;
      pts.push({ d, x: r * Math.cos(a), z: r * Math.sin(a), t: d * 30, v: 150, th: 1, br: 0, g: 4, st: -0.3 });
    }
    return pts;
  };
  const c = { entry: 0, apex: R * Math.PI / 4, exit: R * Math.PI / 2 };
  const off = lineOffsets(arc(2.5), arc(0), c, { minD: c.apex });
  assert.ok(off.apex <= -2.3 && off.apex >= -2.7, `corda ${off.apex}`);
  assert.ok(Math.abs(off.in) < 1 && Math.abs(off.out) < 1);
  const f = compareCorner({ ...cornerMetrics(arc(0), { ...c, steerSign: -1 }), minV: 150 }, cornerMetrics(arc(0), { ...c, steerSign: -1 }), off);
  assert.equal(f[0].key, 'line-wide');
  assert.match(f[0].text, /alla corda sei 3 metri più largo|alla corda sei 2 metri più largo/);
});

test('sterzo: correzioni e frenata in curva', () => {
  const lap = (saw, trail) => {
    const pts = [];
    for (let d = 0; d <= 300; d += 3) {
      const inCorner = d > 100 && d < 220;
      const base = inCorner ? -0.35 * Math.sin(((d - 100) / 120) * Math.PI) : 0;
      const st = base + (inCorner ? saw * Math.sin(d / 6) : 0);
      const br = d > 60 && d < 100 + trail ? 0.8 : 0;
      pts.push({ d, t: d * 25, v: br ? 140 : 160, th: br ? 0 : 1, br, g: 4, st });
    }
    return pts;
  };
  const c = { entry: 90, apex: 160, exit: 230, steerSign: -1 };
  const smooth = cornerMetrics(lap(0, 40), c), shaky = cornerMetrics(lap(0.1, 0), c);
  assert.equal(smooth.corrections, 0);
  assert.ok(shaky.corrections >= 2, `correzioni ${shaky.corrections}`);
  assert.ok(smooth.trailMs > shaky.trailMs);
  const f = compareCorner({ ...shaky, minV: smooth.minV - 6 }, smooth);
  assert.ok(f.some((x) => x.key === 'corrections'), JSON.stringify(f.map((x) => x.key)));
});

test('distacchi detti a voce', () => {
  assert.equal(spokenGap(0.04), '4 centesimi');
  assert.equal(spokenGap(0.1), 'un decimo');
  assert.equal(spokenGap(0.26), '3 decimi');
  assert.equal(spokenGap(0.5), 'mezzo secondo');
  assert.equal(spokenGap(1.34), 'un secondo e 3');
});

// ---------------------------------------------------------------- sessione di prove simulata
let state, coach, said, engineer;
before(async () => {
  state = new RaceState();
  const tracer = new LapTracer(state);
  coach = new Coach({ state, tracer });
  said = [];
  const speaker = Object.assign(new EventEmitter(), { speaking: false, say: (text, o = {}) => said.push({ text, ...o }), stop() {}, dropAlerts() {} });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-coach-'));
  engineer = new Engineer({ state, voice: { state: { recording: false } }, speaker, coach, settingsFile: path.join(dir, 's.json'), modelsDir: dir, env: {}, findLocal: () => ({ ready: false }) });
  engineer.setConfig({ speakAlerts: false, voiceMode: 'completo' }); // consigli di guida a voce: modalità "Tutto"

  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  sock.on('message', (msg) => {
    try {
      const pkt = parsePacket(msg);
      state.ingest(pkt, 'test');
      tracer.onPacket(pkt);
    } catch { /* ignora */ }
  });
  const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '10', '--rate', '60', '--session', 'prove', '--seed', '5'], { stdio: 'ignore' });
  // aspetta che il pilota completi almeno tre giri analizzati
  for (let i = 0; i < 200 && !(coach.analysis(state.header?.playerCarIndex ?? 2)?.lap >= 4); i++) await sleep(500);
  sim.kill('SIGKILL');
  sock.close();
  engineer.shutdown();
}, { timeout: 120000 });

test('sessione simulata: trova le curve con gli errori voluti e il perché', () => {
  const me = state.header.playerCarIndex;
  const a = coach.analysis(me);
  assert.ok(a, 'analisi non disponibile');
  assert.ok(coach.corners.length >= 8, `curve trovate: ${coach.corners.length}`);
  const top2 = [...a.rows].filter((r) => r.delta != null).sort((x, y) => y.delta - x.delta).slice(0, 2);
  const keys = (r) => r.findings.map((f) => f.key);
  const dump = JSON.stringify(top2.map((r) => [r.n, r.delta, keys(r)]));
  // curva con la frenata anticipata voluta: è anche quella con la corda larga
  const early = top2.find((r) => keys(r).includes('line-wide'));
  assert.ok(early, `corda larga non riconosciuta: ${dump}`);
  assert.ok(keys(early).includes('brake-early'), `frenata anticipata non riconosciuta: ${dump}`);
  const late = top2.find((r) => r !== early);
  assert.ok(keys(late).includes('throttle-late'), `gas tardivo non riconosciuto: ${dump}`);
  assert.ok(keys(late).some((k) => k === 'corrections' || k === 'countersteer'), `correzioni di sterzo non riconosciute: ${dump}`);
  // bloccaggio (curva 1), pattinamento (curva 5) e uscita sull'erba (curva 10) voluti nel simulatore
  const byN = (n) => a.rows.find((r) => r.n === n);
  assert.ok(keys(byN(1)).includes('lockup'), `bloccaggio non riconosciuto: ${JSON.stringify(keys(byN(1)))}`);
  assert.match(byN(1).findings.find((f) => f.key === 'lockup').text, /anteriore sinistra/);
  assert.ok(keys(byN(5)).includes('wheelspin'), `pattinamento non riconosciuto: ${JSON.stringify(keys(byN(5)))}`);
  assert.ok(keys(byN(10)).includes('offtrack'), `uscita di pista non riconosciuta: ${JSON.stringify(keys(byN(10)))}`);
  assert.ok(byN(3).mine.kerbOutMs > 0, 'cordoli in uscita misurati');
  // report di sessione e dettaglio curva
  const rep = coach.report(me);
  assert.ok(rep.laps >= 2 && rep.potential > 0.2, JSON.stringify({ laps: rep.laps, potential: rep.potential }));
  const det = coach.cornerDetail(me, early.n);
  assert.ok(det.mine.pts.length > 20 && det.ref.pts.length > 20);
  assert.ok(det.mine.pts.every((p) => p.x != null && p.st != null));
  const brief = coachBriefing(coach, me, 'come faccio la curva 1?');
  assert.match(brief, /ANALISI GUIDA/);
  assert.match(brief, /Curva 1[ ,]/, 'la curva chiesta deve essere nel dettaglio');
});

test('in prova il consiglio arriva a voce a fine giro', () => {
  const tips = said.filter((s) => s.key === 'coach-tip');
  assert.ok(tips.length >= 1, 'nessun consiglio detto');
  assert.match(tips[0].text, /^(Curva \d+ meglio\. )?Curva \d+, .+: .+\.$/);
  assert.equal(tips[0].priority, 2);
  const logged = engineer.snapshot().log.filter((m) => m.source === 'coach');
  assert.ok(logged.length >= 1);
});
