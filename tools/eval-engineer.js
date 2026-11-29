#!/usr/bin/env node
// Valutazione dell'ingegnere su una sessione intera: riproduce una registrazione (o una gara simulata) attraverso
// tutta la catena (giri, curve, energia, strategia, analisi del giro, verifica, esiti) e misura:
//   - giri analizzati, latenza, modelli usati
//   - numeri citati che non compaiono nei dati del giro (solo informativo: il modello è libero di calcolare e stimare)
//   - messaggi radio, istruzioni date e loro esito, previsioni giuste (degrado, rientro)
//
//   node tools/eval-engineer.js --file recordings/x.f1rec            modello finto (nessuna richiesta online)
//   node tools/eval-engineer.js --sim gara --laps 8                  gara simulata, modello finto
//   node tools/eval-engineer.js --file x.f1rec --reale --data .      modelli veri con le chiavi di settings.json
//                                                                    (consuma le richieste gratuite!)
// Opzioni: --json (risultato in JSON) · --max-laps N (ferma dopo N giri analizzati)

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import dgram from 'node:dgram';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { SessionContext } from '../server/session-context.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';
import { EnergyAnalyzer } from '../server/energy.js';
import { StrategyEngine } from '../server/strategy.js';
import { Engineer } from '../server/engineer.js';
import { LapAnalyst } from '../server/lap-analyst.js';
import { OutcomeTracker } from '../server/outcomes.js';
import { readRecording, Recorder } from '../server/recorder.js';
import { factIndex, factClaims, verifyText } from '../server/verify.js';
import { readCapture } from './convert-capture.js';
import * as realLlm from '../server/llm.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Modello finto: risponde citando i fatti del dossier (così si misura la catena, non il modello)
export const fakeLlm = {
  async chat({ messages }) {
    const dossier = messages.find((m) => m.role === 'user')?.content || '';
    const corner = dossier.match(/F\d+ \[guida\] Curva (\S+?)[ ,].*?perdi (\d+\.\d+) s su (\S+?)[ (]/);
    const qs = [...dossier.matchAll(/^([GSQP]\d)\. /gm)].map((m) => m[1]);
    const radio = corner ? `Curva ${corner[1]}: perdi ${corner[2]} s su ${corner[3]}. Lavora sull'uscita e apri il gas prima, una cosa alla volta.` : '';
    if (!/DATI DEL GIRO/.test(dossier)) { // non è un'analisi del giro: decisione di strategia
      return { text: JSON.stringify({ decisione: 'nessun cambio', parla: false, radio: '', motivazione: 'Piano confermato dai calcoli.', piano: 'invariato', confidenza: 0.6 }) };
    }
    return {
      text: JSON.stringify({
        sintesi: corner ? `Il tempo si perde soprattutto alla curva ${corner[1]} (${corner[2]} s).` : 'Giro senza perdite rilevanti.',
        analisi: [{ tema: 'Guida', testo: corner ? radio : 'Nessuna perdita rilevante.' }, ...qs.slice(0, 2).map((id) => ({ tema: id, testo: 'Dati sotto controllo.' }))],
        radio: radio ? [{ testo: radio, urgenza: 'rettilineo', priorita: 3 }] : [],
        strategia: /S8\./.test(dossier) ? { decisione: 'nessun cambio', piano: 'invariato' } : null,
        memoria: { piano: 'invariato', istruzioni: corner ? [{ curva: corner[1], metrica: 'gas', testo: 'gas prima in uscita' }] : [], ipotesi: [] },
      }),
    };
  },
  async transcribe() { return { text: '' }; },
  async listModels() { return []; },
};

class SilentSpeaker extends EventEmitter {
  constructor() { super(); this.speaking = false; this.said = []; }
  say(text, o = {}) { this.said.push({ text, ...o }); }
  stop() {}
  dropAlerts() {}
}

function loadPackets(file) {
  const head = fs.readFileSync(file).subarray(0, 4).toString();
  return head === 'F1R1' ? readRecording(file).map((p) => p.buf) : readCapture(file);
}

async function recordSim(kind, laps) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-eval-'));
  const rec = new Recorder(dir);
  const file = rec.start('sim.f1rec');
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  let lap = 0;
  sock.on('message', (m) => {
    rec.write(m);
    try { const p = parsePacket(m); if (p.id === 2) lap = p.data.lapData[p.header.playerCarIndex]?.currentLapNum ?? lap; } catch { /* ignora */ }
  });
  const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '12', '--rate', '60', '--session', kind, '--laps', String(laps + 2), '--seed', '7'], { stdio: 'ignore' });
  while (lap <= laps) await sleep(300);
  sim.kill('SIGKILL');
  sock.close();
  rec.stop();
  await sleep(200);
  return file;
}

export async function evaluate({ packets, real = false, dataDir = null, maxLaps = Infinity, log = () => {} }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-eval-'));
  const settingsFile = real ? path.join(dataDir || ROOT, 'settings.json') : path.join(dir, 'settings.json');
  if (!real) fs.writeFileSync(settingsFile, JSON.stringify({ engineer: { geminiKey: 'finta', apiKey: 'finta', speakAlerts: false } }));
  const state = new RaceState();
  const sessionCtx = new SessionContext(state);
  const tracer = new LapTracer(state);
  const coach = new Coach({ state, tracer });
  const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
  const strategy = new StrategyEngine({ state, tracer, sessionCtx });
  const speaker = new SilentSpeaker();
  const engineer = new Engineer({
    state, voice: { state: { recording: false } }, speaker, coach, sessionCtx, settingsFile, modelsDir: path.join(dir, 'models'),
    llm: real ? realLlm : fakeLlm, env: real ? process.env : {}, findLocal: () => ({ ready: false }),
  });
  // in valutazione le quote non si salvano accanto alle impostazioni dell'utente
  engineer.router.file = null;
  engineer.useEnergy(energy);
  const strategist = engineer.useStrategy(strategy);
  const analyst = new LapAnalyst({ engineer, state, tracer, coach, energy, strategy, sessionCtx });
  engineer.lapAnalyst = analyst;
  const outcomes = new OutcomeTracker({ state, strategy, lapAnalyst: analyst, strategist });
  const reports = [], outs = [], raw = [];
  analyst.on('report', (r) => { reports.push(r); log(`giro ${r.lap}: ${r.by} ${(r.ms / 1000).toFixed(1)} s · ${r.sintesi}`); });
  outcomes.on('outcome', (o) => outs.push(o));
  // per contare i numeri inventati prima della correzione: avvolgo complete
  const complete = engineer.complete.bind(engineer);
  engineer.complete = async (msgs, opts = {}) => {
    const t0 = Date.now();
    const r = await complete(msgs, opts);
    raw.push({ task: opts.task, by: r.by, ms: Date.now() - t0, text: r.text });
    return r;
  };
  let lapDone = false;
  tracer.on('lap', (l) => { if (l.car === state.header?.playerCarIndex) lapDone = true; });
  for (const buf of packets) {
    let p;
    try { p = parsePacket(buf); } catch { continue; }
    state.ingest(p, 'eval');
    sessionCtx.onPacket(p); tracer.onPacket(p); energy.onPacket(p); strategy.onPacket(p); analyst.onPacket(p); outcomes.onPacket(p);
    if (lapDone) {
      lapDone = false;
      // aspetto che l'analisi del giro finisca prima di andare avanti (come in pista, dove dura meno di un giro)
      await sleep(5);
      while (analyst.busy || strategist.busy) await sleep(20);
      if (reports.length >= maxLaps) break;
    }
  }
  while (analyst.busy) await sleep(20);
  engineer.shutdown();
  const analyses = raw.filter((x) => x.task === 'analysis');
  // controllo solo informativo: numeri citati che non compaiono nei dati del giro (stime e calcoli del modello compresi)
  let cited = 0, notInData = 0;
  for (const r of reports) {
    const ctx = { values: factIndex(r.facts || [], [r.lap, r.lap + 1, r.lap + 2]), claims: factClaims(r.facts || []) };
    for (const t of [r.sintesi, ...(r.analisi || []).map((x) => x.testo), ...(r.radio || []).map((x) => x.testo)]) {
      const v = verifyText(t, ctx);
      cited += (String(t).match(/\d/g) ? 1 : 0);
      if (!v.ok) notInData++;
    }
  }
  const res = {
    lapsAnalysed: reports.length,
    models: Object.entries(analyses.reduce((a, x) => ((a[x.by] = (a[x.by] || 0) + 1), a), {})).map(([k, v]) => `${k} ${v}`).join(', '),
    avgSeconds: reports.length ? Math.round(reports.reduce((a, r) => a + r.ms, 0) / reports.length / 100) / 10 : null,
    textsWithNumbers: cited,
    textsNotInData: notInData,
    radio: speaker.said.length,
    instructions: outs.filter((o) => o.type === 'istruzione').map((o) => ({ corner: o.predicted.corner, gainS: o.outcome.gainS, ok: o.ok })),
    outcomes: outcomes.snapshot(),
    failures: analyst.stats.failures,
    requests: raw.length,
  };
  fs.rmSync(dir, { recursive: true, force: true });
  return { res, reports };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const val = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
  const real = args.includes('--reale');
  let file = val('--file');
  if (!file && val('--sim')) {
    console.error(`[valutazione] registro una ${val('--sim')} simulata di ${val('--laps') || 6} giri…`);
    file = await recordSim(val('--sim'), Number(val('--laps') || 6));
  }
  if (!file) {
    console.error('Uso: node tools/eval-engineer.js --file <registrazione> | --sim gara|qualifica|prove --laps N [--reale --data <cartella>] [--json]');
    process.exit(1);
  }
  if (real) console.error('[valutazione] modelli veri: verranno usate le richieste gratuite di Gemini/Groq.');
  const { res } = await evaluate({
    packets: loadPackets(file), real, dataDir: val('--data') ? path.resolve(val('--data')) : null,
    maxLaps: val('--max-laps') ? Number(val('--max-laps')) : Infinity, log: (m) => console.error(`  ${m}`),
  });
  if (args.includes('--json')) console.log(JSON.stringify(res, null, 1));
  else {
    console.log(`\nGiri analizzati ${res.lapsAnalysed} · modelli: ${res.models || 'nessuno'} · tempo medio ${res.avgSeconds ?? '–'} s · richieste ${res.requests}`);
    console.log(`Testi con numeri non presenti nei dati (stime o errori, solo informativo): ${res.textsNotInData} su ${res.textsWithNumbers} · analisi fallite: ${res.failures}`);
    console.log(`Messaggi radio: ${res.radio} · istruzioni misurate: ${res.instructions.map((i) => `curva ${i.corner} ${i.gainS > 0 ? '+' : ''}${i.gainS} s ${i.ok ? '✓' : '✗'}`).join(', ') || 'nessuna'}`);
    console.log(`Esiti: ${Object.entries(res.outcomes).map(([k, v]) => `${k} ${v.okPct}% giusti su ${v.n} (errore medio ${v.meanAbsError})`).join(' · ') || 'nessuno'}`);
  }
}
