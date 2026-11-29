// Test dell'analisi del giro: verificatore dei numeri, dossier, ciclo completo su una gara simulata con un modello finto
// (correzione dei numeri inventati, memoria e istruzioni misurate al giro dopo, voce sul rettilineo, riserva senza modello).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { numbersIn, numberOk, cornersIn, verifyText, stripUnverified, factIndex } from '../server/verify.js';
import { LapAnalyst, parseAnalysis } from '../server/lap-analyst.js';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { SessionContext } from '../server/session-context.js';
import { LapTracer } from '../server/laptrace.js';
import { Coach } from '../server/coach.js';
import { EnergyAnalyzer } from '../server/energy.js';
import { StrategyEngine } from '../server/strategy.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- verificatore
test('numeri e tempi estratti dal testo (virgola decimale, segni, tempi sul giro)', () => {
  const n = numbersIn('Giro in 1:12.345, perdi 0,24 s in curva 4; frena 40 m prima, P6, −0.120 sul migliore.');
  const vals = n.map((x) => x.value);
  assert.ok(Math.abs(vals[0] - 72.345) < 1e-9 && n[0].time);
  assert.deepEqual(vals.slice(1), [0.24, 4, 40, 6, -0.12]);
});

test('numeri ammessi: arrotondamenti, ms scritti in secondi, piccoli conteggi; rifiutati quelli inventati', () => {
  const values = factIndex([{ text: 'Curva 4: perdi 0.214 s; frenata a 1574 m contro 1616 m (freno 42 m prima). Giro 1:12.927. Settore S2 25012 ms.' }]);
  const ok = (t) => numbersIn(t).every((x) => numberOk(x, values));
  assert.ok(ok('perdi 0.2 s alla curva 4, freni 42 m prima'));
  assert.ok(ok('giro in 1:12.927, 1:12.9'));
  assert.ok(ok('S2 in 25.012 s'));
  assert.ok(ok('una cosa alla volta, 2 curve'));
  assert.ok(!ok('perdi 0.5 s'));
  assert.ok(!ok('frena 60 m prima'));
  assert.ok(!ok('1:11.900'));
});

test('curve citate e frasi non verificate tolte', () => {
  assert.deepEqual(cornersIn('Curva 4 e curve 9, 10 e 12'), ['4', '9', '10', '12']);
  const ctx = { values: [0.24, 42, 4], corners: ['3', '4'] };
  assert.equal(verifyText('In curva 7 perdi 0.24 s.', ctx).badCorners[0], '7');
  assert.equal(stripUnverified('Perdi 0.24 s alla curva 4. Freni 90 m prima. Spingi!', ctx), 'Perdi 0.24 s alla curva 4. Spingi!');
});

test('direzione di frenata e gas: descrizioni, ordini e consigli senza numeri controllati sui fatti', async () => {
  const { factClaims } = await import('../server/verify.js');
  const facts = [{ text: 'Curva 6, a sinistra: perdi 0.38 s su Russell; freni 3 m prima di Russell; apri il gas 188 m più tardi di Russell.' },
    { text: 'Curva 3, a destra: freni 28 m prima di Russell; apri il gas 44 m prima di Russell.' }];
  const ctx = { values: factIndex(facts), claims: factClaims(facts) };
  const ok = (t) => verifyText(t, ctx).ok;
  assert.ok(ok('In curva 6 freni 3 m prima di Russell.'));
  assert.ok(!ok('Curva 6: freni 3 m dopo.'), 'descrizione al contrario');
  assert.ok(ok('Frena 28 m più tardi in curva 3.'), 'ordine che corregge');
  assert.ok(!ok('Frena 28 m prima.'), 'ordine che peggiora');
  assert.ok(!ok('In curva 3 apri il gas 28 m prima.'), 'numero della frenata usato per il gas');
  assert.ok(!ok('In curva 6 mantieni la traiettoria e gas pieno più tardi.'), 'consiglio senza numeri al contrario');
  assert.ok(ok('In curva 6 apri il gas prima e frena più tardi.'));
  assert.ok(ok('In curva 6 apri il gas più tardi di Russell.'), 'descrizione del confronto, non consiglio');
});

test('parseAnalysis accetta forme diverse senza toccare il contenuto del modello', () => {
  assert.equal(parseAnalysis('niente'), null);
  const a = parseAnalysis('```json\n{"sintesi":"ok","analisi":[{"tema":"Curva 4","testo":"Stimo 0.3 s da recuperare frenando più tardi."}],"radio":[{"testo":"vai","urgenza":"boh"}],"strategia":{"decisione":"box"}}\n```');
  assert.equal(a.analisi[0].testo, 'Stimo 0.3 s da recuperare frenando più tardi.');
  assert.equal(a.radio[0].urgenza, 'rettilineo');
  assert.equal(a.strategia.piano, '');
  // analisi come testo unico, o come oggetto per temi, o con le vecchie "risposte"
  assert.equal(parseAnalysis('{"analisi":"tutto libero"}').analisi[0].testo, 'tutto libero');
  assert.deepEqual(parseAnalysis('{"analisi":{"Gomme":"ok","Passo":"buono"}}').analisi.map((x) => x.tema), ['Gomme', 'Passo']);
  assert.equal(parseAnalysis('{"risposte":[{"id":"G2","risposta":"curva 6"}]}').analisi[0].testo, 'curva 6');
  assert.deepEqual(parseAnalysis('{"radio":["Box questo giro."]}').radio, [{ testo: 'Box questo giro.', urgenza: 'rettilineo' }]);
});

// ---------------------------------------------------------------- gara simulata con modello finto
function fakeEngineer({ fail = false } = {}) {
  const calls = [], spoken = [], announced = [];
  const eng = {
    config: { aiAnalysis: true }, status: 'idle', voice: { state: { recording: false } },
    strategist: { history: [] }, debriefer: null, briefing: () => 'QUADRO',
    router: { plan: () => [{ id: 'finto' }] },
    announce: (entry, opts) => announced.push({ entry, opts }),
    speak: (text, opts) => { spoken.push({ text, opts, at: eng.where?.() }); return true; },
    complete: async (messages, opts) => {
      const msgs = typeof messages === 'function' ? messages({ extended: true, by: 'gemini' }) : messages;
      calls.push({ msgs, opts });
      if (fail) throw Object.assign(new Error('limite gratuito'), { kind: 'rate' });
      const dossier = msgs[1].content;
      // una stima propria del modello (9.87 s, non presente nei dati): con la libertà di analisi deve restare così
      const c = dossier.match(/F\d+ \[guida\] Curva (\S+?)[ ,].*?perdi (\d+\.\d+) s su (\S+)/);
      const corner = c?.[1], loss = c?.[2];
      const radio = corner ? `Alla curva ${corner} perdi ${loss} s, stimo 9.87 s in tutta la gara: anticipa il gas in uscita.` : 'Giro pulito, continua così e tieni questo ritmo costante per tutto lo stint.';
      return {
        by: 'gemini',
        text: JSON.stringify({
          sintesi: corner ? `Il giro perde ${loss} s alla curva ${corner}.` : 'Giro senza curve analizzate.',
          analisi: [{ tema: 'Dove perdo', testo: radio }, { tema: 'Strategia', testo: 'Nessun cambio.' }],
          radio: [{ testo: radio, urgenza: 'rettilineo', priorita: 3 }],
          strategia: { decisione: 'nessun cambio', piano: 'una sosta' },
          memoria: { piano: 'una sosta', istruzioni: corner ? [{ curva: corner, metrica: 'gas', testo: 'gas prima in uscita' }] : [], ipotesi: ['gomme stabili'] },
        }),
      };
    },
  };
  return { eng, calls, spoken, announced };
}

function runRace(fe, laps = 5) {
  return new Promise((resolve) => {
    const state = new RaceState();
    const sessionCtx = new SessionContext(state);
    const tracer = new LapTracer(state);
    const coach = new Coach({ state, tracer });
    const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
    const strategy = new StrategyEngine({ state, tracer, sessionCtx });
    const an = new LapAnalyst({ engineer: fe.eng, state, tracer, coach, energy, strategy, sessionCtx });
    fe.eng.where = () => state.latest[2]?.lapData?.[state.header.playerCarIndex]?.lapDistance;
    const sock = dgram.createSocket('udp4');
    sock.bind(0, '127.0.0.1', () => {
      sock.on('message', (msg) => {
        try {
          const p = parsePacket(msg);
          state.ingest(p, 'test'); sessionCtx.onPacket(p); tracer.onPacket(p); energy.onPacket(p); strategy.onPacket(p); an.onPacket(p);
        } catch { /* ignora */ }
      });
      const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '12', '--rate', '60', '--session', 'gara', '--laps', '14', '--seed', '6'], { stdio: 'ignore' });
      (async () => {
        for (let i = 0; i < 240; i++) {
          await sleep(500);
          if (an.reports.length >= laps && fe.spoken.length >= 2) break;
          if (fe.calls.length && !an.reports.length && an.stats.failures >= laps) break;
        }
        sim.kill('SIGKILL');
        sock.close();
        resolve({ an, coach, state });
      })();
    });
  });
}

let R, F;
before(async () => {
  const fe = fakeEngineer();
  const ff = fakeEngineer({ fail: true });
  const [r, f] = await Promise.all([runRace(fe), runRace(ff, 3)]);
  R = { ...r, ...fe };
  F = { ...f, ...ff };
}, { timeout: 150000 });

test('un\'analisi a ogni giro: tutti i dati al modello, e la sua analisi resta com\'è', () => {
  const { an, calls } = R;
  assert.ok(an.reports.length >= 5, `analisi ${an.reports.length}`);
  const dossier = calls[0].msgs[1].content;
  for (const s of ['DATI DEL GIRO', 'SPUNTI', 'G1.', 'S8.', 'QUADRO DELLA SESSIONE']) assert.ok(dossier.includes(s), s);
  assert.doesNotMatch(dossier, /NaN|undefined/);
  assert.match(calls[0].msgs[0].content, /piena libertà/);
  assert.equal(calls[0].opts.task, 'analysis');
  // una sola richiesta per giro: nessuna correzione o taglio da parte dell'app
  assert.equal(calls.filter((c) => c.opts.task === 'analysis').length, an.reports.length);
  const withCorner = an.reports.filter((r) => /curva/i.test(r.radio?.[0]?.testo || ''));
  assert.ok(withCorner.length >= 1);
  for (const r of withCorner) {
    assert.match(r.radio[0].testo, /9\.87/, 'la stima del modello resta');
    assert.equal(r.analisi[0].tema, 'Dove perdo');
  }
});

test('memoria: istruzione con il valore di partenza, misurata nei giri successivi', () => {
  const { an, calls } = R;
  const ins = an.memory.instructions;
  assert.ok(ins.length >= 1);
  assert.ok(ins[0].before != null && ins[0].beforeTime != null, JSON.stringify(ins[0]));
  assert.equal(an.memory.plan, 'una sosta');
  const later = calls.slice(2).map((c) => c.msgs[1].content);
  assert.ok(later.some((t) => /Istruzione del giro \d+ per la curva/.test(t)), 'le istruzioni tornano nel dossier dopo');
  assert.ok(later.some((t) => /Piano: una sosta/.test(t)));
  // la decisione di strategia arriva allo stratega degli eventi
  assert.ok(R.eng.strategist.history.some((h) => h.decisione === 'nessun cambio'));
});

test('voce: i messaggi vengono detti su un rettilineo', () => {
  const { an, spoken } = R;
  assert.ok(spoken.length >= 2, `messaggi ${spoken.length}`);
  const st = an.zones.straights;
  for (const s of spoken) {
    assert.ok(st.some((z) => z.ranges.some(([a, b]) => s.at >= a && s.at <= b)), `detto a ${s.at} m, fuori dai rettilinei`);
  }
});

test('modello non disponibile: consigli delle regole dell\'app, dichiarati', () => {
  const { an, announced } = F;
  assert.equal(an.reports.length, 0);
  assert.ok(an.stats.failures >= 1);
  assert.equal(an.lastError.message, 'limite gratuito');
  const rules = announced.filter((a) => a.entry.by === 'regole');
  assert.ok(rules.length >= 1, 'nessun consiglio di riserva');
  assert.match(rules[0].entry.question, /AI non disponibile/);
});
