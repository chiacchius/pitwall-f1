// Test del debrief di fine sessione: una sessione di prove simulata passa per tutta la catena (archivio, coach,
// energia, strategia); a fine sessione il debrief viene generato (modello finto), salvato, e crea le note sul pilota.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';
import { SessionContext } from '../server/session-context.js';
import { EnergyAnalyzer } from '../server/energy.js';
import { StrategyEngine } from '../server/strategy.js';
import { Archive } from '../server/archive/recorder.js';
import { handleArchive } from '../server/archive/api.js';
import { Debriefer, parseDebrief } from '../server/debrief.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-debrief-'));

const MODEL_REPLY = JSON.stringify({
  sintesi: 'Sessione utile: passo costante, ma perdi tempo in frenata alla curva 3. Potenziale di tre decimi.',
  positivi: ['Giri costanti entro due decimi'],
  da_migliorare: [{ area: 'guida', curva: '3', problema: 'freni 30 m prima', azione: 'frena al cartello dei 100', guadagno_s: 0.15 }],
  prossima_sessione: 'In qualifica prepara le gomme nel giro di lancio.',
  note_pilota: [{ argomento: 'curva', curva: '3', nota: 'tende a frenare presto alla curva 3' }, { argomento: 'stile', curva: null, nota: 'apre il gas tardi nelle curve lente' }],
});

let ctx;
before(async () => {
  const state = new RaceState();
  const sessionCtx = new SessionContext(state);
  const tracer = new LapTracer(state);
  const coach = new Coach({ state, tracer });
  const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
  const strategy = new StrategyEngine({ state, tracer, sessionCtx });
  const archive = new Archive({ file: path.join(TMP, 'a.db'), state, sessionCtx, tracer, coach, log: { warn() {}, log() {} } });
  const prompts = [];
  const engineer = Object.assign(new EventEmitter(), {
    log: [{ question: 'Dove perdo tempo?', answer: 'Curva 3.', source: 'testo' }],
    complete: async (messages) => { prompts.push(messages); return { text: '```json\n' + MODEL_REPLY + '\n```', by: 'gemini' }; },
  });
  const deb = new Debriefer({ archive, engineer, sessionCtx, coach, energy, strategy, delayMs: 50 });
  const done = new Promise((r) => deb.once('debrief', r));
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  sock.on('message', (msg) => {
    try {
      const pkt = parsePacket(msg);
      state.ingest(pkt, 'test');
      sessionCtx.onPacket(pkt);
      tracer.onPacket(pkt);
      energy.onPacket(pkt);
      strategy.onPacket(pkt);
      archive.onPacket(pkt);
    } catch { /* ignora */ }
  });
  const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '12', '--rate', '60', '--session', 'prove', '--seed', '4'], { stdio: 'ignore' });
  for (let i = 0; i < 200 && (strategy.cars[strategy.player()]?.laps.length ?? 0) < 4; i++) await sleep(500);
  sim.kill('SIGKILL');
  sock.close();
  sessionCtx.shutdown();
  const result = await Promise.race([done, sleep(10000).then(() => null)]);
  ctx = { archive, deb, prompts, result, sessionCtx };
}, { timeout: 130000 });

after(() => { ctx?.archive.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('a fine sessione il debrief viene generato dal modello con il dossier completo', () => {
  assert.ok(ctx.result, 'debrief non generato');
  assert.equal(ctx.result.status, 'ok');
  assert.equal(ctx.result.model, 'gemini');
  assert.match(ctx.result.content.sintesi, /curva 3/);
  const dossier = ctx.prompts[0][1].content;
  for (const s of ['SESSIONE:', 'I MIEI GIRI', 'ANALISI GUIDA', 'STRATEGIA', 'RADIO DELLA SESSIONE']) assert.match(dossier, new RegExp(s), s);
  assert.doesNotMatch(dossier, /undefined|NaN/);
});

test('debrief salvato e letto dall\'API, note sul pilota create e unite', async () => {
  const id = ctx.result.sessionId;
  const res = await call(`/api/archive/sessions/${id}/debrief`);
  assert.equal(res.code, 200);
  assert.equal(res.body.debrief.content.da_migliorare[0].curva, '3');
  const notes = ctx.deb.notes(ctx.archive.db.prepare('SELECT track_id FROM sessions WHERE id = ?').get(id).track_id);
  assert.equal(notes.length, 2);
  assert.ok(notes.some((n) => n.topic === 'stile' && n.trackId == null));
  // secondo debrief della stessa sessione: le note uguali non si duplicano, contano le volte
  await ctx.deb.run(id);
  const again = ctx.deb.notes(notes[0].trackId ?? 42);
  assert.equal(again.length, 2);
  assert.ok(again.some((n) => n.hits === 2));
  assert.match(ctx.deb.notesBriefing(notes.find((n) => n.trackId != null).trackId), /NOTE SUL PILOTA/);
  // dimenticare una nota
  const del = await call(`/api/archive/notes/${again[0].id}`, 'DELETE');
  assert.equal(del.code, 200);
  assert.equal(ctx.deb.notes(again[0].trackId).length, 1);
});

test('senza modello: debrief calcolato dall\'app', async () => {
  const id = ctx.result.sessionId;
  ctx.deb.engineer = { complete: async () => { throw Object.assign(new Error('limite'), { kind: 'rate' }); }, log: [] };
  const r = await ctx.deb.run(id);
  assert.equal(r.status, 'locale');
  assert.match(r.content.sintesi, /senza modello/);
  assert.equal(r.error, 'limite');
});

test('parseDebrief: rifiuta testo senza sintesi, normalizza i campi', () => {
  assert.equal(parseDebrief('niente json'), null);
  assert.equal(parseDebrief('{"ciao": 1}'), null);
  const d = parseDebrief('{"sintesi": "ok", "da_migliorare": [{"problema": "x", "guadagno_s": "0.2"}, null]}');
  assert.equal(d.da_migliorare.length, 1);
  assert.equal(d.da_migliorare[0].guadagno_s, 0.2);
  assert.deepEqual(d.positivi, []);
});

function call(url, method = 'GET') {
  return new Promise((resolve) => {
    const res = {
      code: 0, headers: {}, writeHead(c, h) { this.code = c; this.headers = h; },
      end(body) { resolve({ code: this.code, body: JSON.parse(body) }); },
    };
    handleArchive({ method }, res, new URL(url, 'http://x'), ctx.archive, { debriefer: ctx.deb });
  });
}
