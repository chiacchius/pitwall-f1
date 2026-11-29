// Test degli esiti misurati nel gioco (degrado, rientro, decisioni) e del loro salvataggio (analisi, affidabilità, dataset).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { OutcomeTracker } from '../server/outcomes.js';
import { Archive } from '../server/archive/recorder.js';
import { reliability, dataset, sessionAnalyses } from '../server/archive/admin.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-outcomes-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

function env() {
  const lapData = [{ carPosition: 5, currentLapNum: 10, pitStatus: 0, resultStatus: 2, lapDistance: 100, deltaToRaceLeaderInMS: 0 }];
  const state = {
    header: { playerCarIndex: 0 }, histories: {},
    latest: { 1: { sessionType: 15, trackLength: 5000 }, 2: { lapData }, 7: { carStatusData: [{ tyresAgeLaps: 4, fuelInTank: 20 }] } },
  };
  const cars = { 0: { laps: [] } };
  const strategy = Object.assign(new EventEmitter(), {
    cars,
    analysis: () => ({ race: true, cur: { compound: 17 }, models: { 17: { base: 90, deg: 0.05, degFrom: 'miei giri' } }, pitLoss: { s: 22 } }),
    rejoin: () => ({ position: 9, loss: 22, ahead: { name: 'Ocon' } }),
  });
  const strategist = new EventEmitter();
  const lapAnalyst = new EventEmitter();
  const t = new OutcomeTracker({ state, strategy, lapAnalyst, strategist });
  const out = [];
  t.on('outcome', (o) => out.push(o));
  const pkt = () => t.onPacket({ id: 2, header: { sessionUID: 'u1' } });
  pkt();
  return { t, state, lapData, cars, strategy, strategist, lapAnalyst, out, pkt };
}

test('degrado: il tempo previsto per il giro dopo viene confrontato con quello reale', () => {
  const { strategy, cars, out, t } = env();
  cars[0].laps.push({ lap: 10, t: 90.4, pit: false, sc: false, valid: true });
  strategy.emit('update');
  // previsione per il giro 11: 90 + 0.05·4 + 20·0.03 = 90.8
  cars[0].laps.push({ lap: 11, t: 90.9, pit: false, sc: false, valid: true });
  strategy.emit('update');
  const o = out.find((x) => x.type === 'degrado');
  assert.ok(o);
  assert.equal(o.predicted.t, 90.8);
  assert.equal(o.error, 0.1);
  assert.equal(o.ok, true);
  assert.equal(t.snapshot().degrado.okPct, 100);
  // giro con sosta: nessun confronto
  cars[0].laps.push({ lap: 12, t: 112, pit: true, sc: false, valid: true });
  strategy.emit('update');
  assert.equal(out.filter((x) => x.type === 'degrado').length, 1);
});

test('rientro e decisione di box: previsione all\'ingresso in pit lane, esito all\'uscita', () => {
  const { lapData, out, pkt, strategist } = env();
  strategist.emit('decision', { lap: 10, by: 'gemini', decisione: 'box', piano: 'medie', check: { status: 'confermata' } });
  strategist.emit('decision', { lap: 10, by: 'gemini', decisione: 'resta fuori' });
  lapData[0].pitStatus = 1;
  pkt();
  lapData[0].pitStatus = 2;
  pkt();
  lapData[0].pitStatus = 0;
  lapData[0].carPosition = 10;
  pkt();
  const rj = out.find((x) => x.type === 'rientro');
  assert.equal(rj.predicted.position, 9);
  assert.equal(rj.outcome.position, 10);
  assert.equal(rj.error, 1);
  assert.equal(rj.ok, true);
  const dec = out.filter((x) => x.type === 'strategia');
  assert.equal(dec.length, 2);
  const box = dec.find((x) => x.predicted.decisione === 'box');
  assert.equal(box.outcome.pitted, true);
  assert.match(box.source, /confermata/);
});

test('archivio: analisi del giro ed esiti salvati, affidabilità e dataset', () => {
  const ctx = new EventEmitter();
  const meta = { sessionUID: 'u1', weekendKey: 'w9', trackId: 7, trackLength: 5000, kind: 'gara', sessionType: 15, playerCarIndex: 0, startedAt: Date.now() };
  ctx.current = meta;
  const ar = new Archive({ file: path.join(TMP, 'a.db'), state: null, sessionCtx: ctx, tracer: null, coach: null, log: { warn() {}, log() {} } });
  ctx.emit('start', meta);
  const report = {
    lap: 4, kind: 'gara', at: Date.now(), by: 'gemini', ms: 12000,
    sintesi: 'Perdi 0.24 s alla curva 3.', analisi: [{ tema: 'Curva 3', testo: 'Freni 42 m prima: stima di 0.2 s da recuperare.' }],
    radio: [{ testo: 'Curva 3: frena più tardi.', urgenza: 'rettilineo' }], strategia: { decisione: 'nessun cambio', piano: 'una sosta' },
    facts: [{ id: 'F1', area: 'guida', text: 'Curva 3: perdi 0.24 s' }], questions: [{ id: 'G2', text: 'Dove perdo?' }],
  };
  ar.recordLapAnalysis('u1', report, { plan: 'una sosta' });
  ar.recordLapAnalysis('u1', { ...report, sintesi: 'Rifatta.' }, null); // stesso giro: aggiornata
  ar.recordDecision('u1', { type: 'degrado', lap: 4, source: 'modello', predicted: { t: 90.8 }, outcome: { t: 90.9 }, ok: true, error: 0.1 });
  ar.recordDecision('u1', { type: 'degrado', lap: 5, source: 'modello', predicted: { t: 90.8 }, outcome: { t: 91.4 }, ok: false, error: 0.6 });
  ar.recordDecision('u1', { type: 'strategia', lap: 4, source: 'gemini', predicted: { decisione: 'box', check: { status: 'arbitrata' } } });
  ar.flush();
  const sid = ar.db.prepare('SELECT id FROM sessions WHERE uid = ?').get('u1').id;
  const sa = sessionAnalyses(ar, sid);
  assert.equal(sa.analyses.length, 1);
  assert.equal(sa.analyses[0].sintesi, 'Rifatta.');
  assert.equal(sa.analyses[0].analisi[0].tema, 'Curva 3');
  assert.equal(sa.outcomes.length, 3);
  const rel = reliability(ar.db);
  const deg = rel.predictions.find((x) => x.type === 'degrado');
  assert.equal(deg.n, 2);
  assert.equal(deg.okPct, 50);
  assert.equal(deg.meanAbsError, 0.35);
  assert.equal(rel.analyses.n, 1);
  assert.equal(rel.strategy.arbitrated, 1);
  // esportazione: tutte le analisi, con gli esiti del giro
  ar.recordLapAnalysis('u1', { ...report, lap: 5 }, null);
  const ds = dataset(ar);
  const lines = ds.body.trim().split('\n').map((x) => JSON.parse(x));
  assert.equal(lines.length, 2);
  const line = lines.find((x) => x.lap === 5);
  assert.equal(line.output.analisi[0].testo, 'Freni 42 m prima: stima di 0.2 s da recuperare.');
  assert.equal(line.input.facts[0].id, 'F1');
  assert.deepEqual(line.outcomes, [{ type: 'degrado', ok: false, error: 0.6 }]);
  ar.close();
});
