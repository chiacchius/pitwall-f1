// Test dell'ingegnere: briefing su una gara simulata e flusso domanda → risposta con un finto server Groq.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import { parsePacket } from '../server/parser.js';
import { RaceState } from '../server/state.js';
import { buildBriefing } from '../server/briefing.js';
import { Engineer, sessionGoal, parseAnswer, capWords, classifyQuestion, bestVoice, speechSeconds } from '../server/engineer.js';
import { GROQ_BASE } from '../server/llm.js';
import * as llm from '../server/llm.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------- gara simulata (pacchetti UDP reali)
let state;
before(async () => {
  state = new RaceState();
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  sock.on('message', (msg) => { try { state.ingest(parsePacket(msg), 'test'); } catch { /* ignora */ } });
  const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '10', '--seed', '3'], { stdio: 'ignore' });
  await sleep(6000); // ~60 s di gara simulata
  sim.kill('SIGKILL');
  sock.close();
}, { timeout: 60000 });

// ---------------------------------------------------------------- finto server compatibile OpenAI
let mock, mockUrl;
const calls = [];
let replies = {};
before(async () => {
  mock = http.createServer((req, res) => {
    let body = Buffer.alloc(0);
    req.on('data', (c) => { body = Buffer.concat([body, c]); });
    req.on('end', () => {
      const route = req.url.replace('/v1', '');
      calls.push({ route, headers: req.headers, body: route.includes('chat') ? JSON.parse(body) : body.toString('latin1') });
      const r = replies[route] || { status: 404, json: {} };
      res.writeHead(r.status, { 'content-type': 'application/json', ...(r.headers || {}) });
      res.end(JSON.stringify(r.json));
    });
  });
  await new Promise((r) => mock.listen(0, '127.0.0.1', r));
  mockUrl = `http://127.0.0.1:${mock.address().port}/v1`;
});
after(() => mock.close());

class FakeSpeaker extends EventEmitter {
  constructor() { super(); this.said = []; this.speaking = false; }
  say(text, opts = {}) { this.said.push({ text, ...opts }); }
  stop() {}
  dropAlerts() {}
}

function makeEngineer(t, { key = 'test-key', local = null, gemini = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-eng-'));
  const speaker = new FakeSpeaker();
  const eng = new Engineer({
    state,
    voice: { state: { recording: false } },
    speaker,
    settingsFile: path.join(dir, 'settings.json'),
    modelsDir: path.join(dir, 'models'),
    env: gemini ? { GEMINI_API_KEY: 'gem-key', GEMINI_BASE_URL: mockUrl.replace('/v1', '/gemini/v1') } : {},
    findLocal: () => (local ? { bin: 'x', model: 'y', ready: true } : { bin: null, model: null, ready: false }),
    localStt: local || (() => Promise.reject(new Error('no'))),
  });
  eng.setConfig({ apiKey: key || '', speakAlerts: false });
  eng.config.baseUrl = mockUrl;
  const clip = path.join(dir, 'domanda.wav');
  fs.writeFileSync(clip, Buffer.alloc(3244));
  t.after(() => { eng.shutdown(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { eng, speaker, clip };
}

const chatOk = (text) => ({ status: 200, json: { choices: [{ message: { content: text }, finish_reason: 'stop' }], usage: { total_tokens: 1500 } } });
const sttOk = (text) => ({ status: 200, json: { text } });

// ---------------------------------------------------------------- test
test('il briefing della gara simulata è completo e compatto', () => {
  const d = { p: state.latest, histories: state.histories, header: state.header, events: state.events };
  const b = buildBriefing(d);
  for (const part of ['SESSIONE:', 'IO: P', 'Gomme:', 'Carburante', 'ERS:', 'CLASSIFICA', 'AVVISI ATTIVI']) assert.ok(b.includes(part), `manca "${part}"`);
  assert.ok(!/undefined|NaN|\[object/.test(b), 'valori non validi nel briefing');
  assert.ok(b.length < 6500, `briefing troppo lungo: ${b.length} caratteri`);
  assert.equal((b.match(/^\d+ \S+/gm) || []).length >= 20, true, 'classifica incompleta');
});

test('domanda a voce: trascrizione → modello → risposta detta', async (t) => {
  const { eng, speaker, clip } = makeEngineer(t);
  calls.length = 0;
  replies = { '/audio/transcriptions': sttOk('Come stanno le gomme?'), '/chat/completions': chatOk('Le gomme sono **ok**, spingi.') };
  await eng.handleClip(clip);
  assert.equal(speaker.said.at(-1).text, 'Le gomme sono ok, spingi.');
  const stt = calls.find((c) => c.route === '/audio/transcriptions');
  assert.match(stt.body, /whisper-large-v3\r\n/, 'Whisper grande, più accurato');
  assert.match(stt.body, /name="language"\r\n\r\nit/);
  assert.equal(stt.headers.authorization, 'Bearer test-key');
  const chat = calls.find((c) => c.route === '/chat/completions').body;
  assert.equal(chat.model, 'openai/gpt-oss-120b', 'senza Gemini le domande vanno al modello Groq grande, più accurato');
  assert.equal(chat.reasoning_effort, 'low');
  assert.equal(chat.include_reasoning, false);
  assert.equal(chat.messages[0].role, 'system');
  assert.match(chat.messages.at(-1).content, /DATI AGGIORNATI:[\s\S]*DOMANDA DEL PILOTA: Come stanno le gomme\?/);
  const entry = eng.snapshot().log.at(-1);
  assert.equal(entry.sttBy, 'groq');
  assert.equal(entry.question, 'Come stanno le gomme?');
  assert.ok(entry.timings.total >= 0);
  assert.equal(eng.snapshot().keyConfigured, true);
  assert.equal(JSON.stringify(eng.snapshot()).includes('test-key'), false, 'la chiave non deve uscire dal server');
});

test('la conversazione ricorda le battute precedenti senza ripetere i dati', async (t) => {
  const { eng } = makeEngineer(t);
  replies = { '/chat/completions': chatOk('Russell è a quattro decimi.') };
  await eng.ask('Chi ho davanti?');
  calls.length = 0;
  replies = { '/chat/completions': chatOk('Sì, ha le medie.') };
  await eng.ask('E che gomme ha?');
  const msgs = calls[0].body.messages;
  assert.deepEqual(msgs.slice(1, 3).map((m) => m.content), ['Chi ho davanti?', JSON.stringify({ radio: 'Russell è a quattro decimi.', dettaglio: '' })]);
  assert.equal(msgs.filter((m) => m.role === 'user' && m.content.includes('DATI AGGIORNATI:')).length, 1);
});

test('limite Groq sulla trascrizione: passa a Whisper locale', async (t) => {
  let usedLocal = false;
  const { eng, speaker, clip } = makeEngineer(t, { local: async () => { usedLocal = true; return { text: 'quanta benzina ho' }; } });
  replies = { '/audio/transcriptions': { status: 429, json: { error: { message: 'rate' } }, headers: { 'retry-after': '20' } }, '/chat/completions': chatOk('Hai due giri di margine.') };
  await eng.handleClip(clip);
  assert.ok(usedLocal);
  assert.equal(eng.snapshot().log.at(-1).sttBy, 'locale');
  assert.equal(speaker.said.at(-1).text, 'Hai due giri di margine.');
});

test('senza chiave e senza Whisper locale lo dice a voce', async (t) => {
  const { eng, speaker, clip } = makeEngineer(t, { key: null });
  calls.length = 0;
  await eng.handleClip(clip);
  assert.equal(calls.length, 0);
  assert.match(speaker.said.at(-1).text, /inserisci la chiave Groq/);
  assert.equal(eng.snapshot().lastError.kind, 'nokey');
});

test('limite Groq sul modello: messaggio chiaro', async (t) => {
  const { eng, speaker } = makeEngineer(t);
  replies = { '/chat/completions': { status: 429, json: { error: { message: 'tokens per minute' } } } };
  await eng.ask('Come va?');
  assert.match(speaker.said.at(-1).text, /limite gratuito/);
  assert.equal(eng.snapshot().lastError.kind, 'rate');
});

test('gli avvisi nuovi vengono letti una volta sola (modalità "Tutto")', async (t) => {
  const { eng, speaker } = makeEngineer(t);
  eng.setConfig({ speakAlerts: true, voiceMode: 'completo' });
  await sleep(700); // il primo giro registra gli avvisi già attivi senza leggerli
  const me = state.header.playerCarIndex;
  const dmg = state.latest[10].carDamageData[me];
  const before = dmg.frontLeftWingDamage;
  dmg.frontLeftWingDamage = 55;
  await sleep(1300);
  dmg.frontLeftWingDamage = before;
  const wing = speaker.said.filter((s) => /ala anteriore/i.test(s.text));
  assert.equal(wing.length, 1);
  assert.equal(wing[0].priority, 1);
});

test('il briefing indica tipo e obiettivo della sessione', async (t) => {
  const { eng } = makeEngineer(t);
  const b = eng.briefing('dove perdo tempo?');
  assert.match(b, /^SESSIONE IN CORSO: gara: passo costante/);
  assert.match(sessionGoal('qualifica'), /giro di lancio/);
  assert.match(sessionGoal('prove'), /raccogliere dati/);
});

test('Gemini prima scelta con tutti i dati, Groq di riserva quando Gemini è al limite', async (t) => {
  const { eng, speaker } = makeEngineer(t, { gemini: true });
  calls.length = 0;
  replies = { '/gemini/chat/completions': chatOk('Risposta da Gemini.'), '/chat/completions': chatOk('Risposta da Groq.') };
  await eng.ask('Dove perdo tempo?');
  assert.equal(speaker.said.at(-1).text, 'Risposta da Gemini.');
  assert.equal(eng.snapshot().log.at(-1).by, 'gemini');
  const gem = calls.find((c) => c.route === '/gemini/chat/completions');
  assert.equal(gem.headers.authorization, 'Bearer gem-key');
  assert.equal(gem.body.model, 'gemini-3.5-flash-lite');
  assert.ok('max_tokens' in gem.body);
  assert.equal(gem.body.reasoning_effort, 'medium', 'le domande usano il ragionamento medio');
  assert.match(gem.body.messages.at(-1).content, /TUTTI I MIEI GIRI/);
  // Gemini al limite: risponde Groq con il riassunto compatto, e Gemini viene messo in pausa
  calls.length = 0;
  replies['/gemini/chat/completions'] = { status: 429, json: { error: { message: 'quota' } }, headers: { 'retry-after': '120' } };
  await eng.ask('E la curva 3?');
  assert.equal(speaker.said.at(-1).text, 'Risposta da Groq.');
  const last = eng.snapshot().log.at(-1);
  assert.equal(last.by, 'groq');
  assert.equal(last.fallback, true);
  const groq = calls.find((c) => c.route === '/chat/completions');
  assert.doesNotMatch(groq.body.messages.at(-1).content, /TUTTI I MIEI GIRI/);
  assert.ok(eng.snapshot().geminiPausedUntil > Date.now() + 100000);
  calls.length = 0;
  await eng.ask('Ancora?');
  assert.equal(calls.filter((c) => c.route === '/gemini/chat/completions').length, 0, 'in pausa non si riprova Gemini');
  assert.equal(JSON.stringify(eng.snapshot()).includes('gem-key'), false, 'la chiave Gemini non esce dal server');
});

test('modello Gemini non disponibile per la chiave: passa da solo a un Flash-Lite gratuito', async (t) => {
  const { eng } = makeEngineer(t, { gemini: true });
  eng.config.geminiModel = 'gemini-3.8-flash'; // salvato in precedenza, non incluso nel piano gratuito
  replies['/gemini/models'] = { status: 200, json: { data: [{ id: 'models/gemini-3.5-flash' }, { id: 'models/gemini-3.5-flash-lite' }, { id: 'models/gemini-3.1-flash-image' }] } };
  await eng.refreshGeminiModels();
  assert.equal(eng.config.geminiModel, 'gemini-3.5-flash-lite');
  assert.deepEqual(eng.snapshot().geminiModels, ['gemini-3.5-flash', 'gemini-3.5-flash-lite']);
});

test('client Groq: errore di rete riconosciuto', async () => {
  await assert.rejects(
    llm.chat({ baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'x', model: 'm', messages: [], timeoutMs: 2000 }),
    (e) => e.kind === 'network' || e.kind === 'timeout',
  );
  assert.equal(GROQ_BASE, 'https://api.groq.com/openai/v1');
});

test('risposta JSON: radio letto a voce, dettaglio solo a schermo', async (t) => {
  const { eng, speaker } = makeEngineer(t);
  replies = { '/chat/completions': chatOk('```json\n{"radio": "Box questo giro, rientri sesto.", "dettaglio": "Perdita al pit 22 s; Alonso a 24 s dietro."}\n```') };
  await eng.ask('Quando mi fermo?');
  assert.equal(speaker.said.at(-1).text, 'Box questo giro, rientri sesto.');
  const last = eng.snapshot().log.at(-1);
  assert.equal(last.detail, 'Perdita al pit 22 s; Alonso a 24 s dietro.');
  assert.equal(last.category, 'strategia');
});

test('parseAnswer e capWords: testo libero, JSON troncato, risposte troppo lunghe', () => {
  assert.deepEqual(parseAnswer('Gomme ok, continua così.'), { radio: 'Gomme ok, continua così.', detail: null });
  assert.equal(parseAnswer('{"radio": "Spingi adesso, hai la batteria piena", "dettag').radio, 'Spingi adesso, hai la batteria piena');
  const long = Array.from({ length: 120 }, (_, i) => `parola${i}`).join(' ');
  assert.ok(capWords(long).split(' ').length <= 50, 'al massimo 50 parole a voce');
  assert.equal(capWords(Array.from({ length: 48 }, () => 'ok').join(' ')).split(' ').length, 48, 'sotto il limite il messaggio resta intero');
  assert.equal(capWords('Uno due tre. Quattro cinque sei sette.', 4), 'Uno due tre.');
});

test('classifyQuestion instrada le domande', () => {
  assert.equal(classifyQuestion('Quando mi fermo ai box?'), 'strategia');
  assert.equal(classifyQuestion('Dove perdo tempo?'), 'guida');
  assert.equal(classifyQuestion('Come va la batteria?'), 'energia');
  assert.equal(classifyQuestion('Come stanno le gomme?'), 'gomme');
  assert.equal(classifyQuestion('Arriva la pioggia?'), 'meteo');
  assert.equal(classifyQuestion('Chi ho davanti?'), 'classifica');
  assert.equal(classifyQuestion('Tutto bene?'), 'generale');
});

test('prompt di Whisper con gergo e piloti della sessione', (t) => {
  const { eng } = makeEngineer(t);
  const p = eng.sttPrompt();
  assert.match(p, /undercut/);
  assert.ok(p.length <= 900);
});

test('voce: passa da sola a una voce Premium o Migliorata appena è installata', (t) => {
  const { eng, speaker } = makeEngineer(t);
  eng.setConfig({ voice: 'Reed (Italiano (Italia))' });
  eng.setVoices(['Alice', 'Reed (Italiano (Italia))']);
  assert.equal(eng.config.voice, 'Reed (Italiano (Italia))', 'senza voci di qualità resta quella scelta');
  eng.setVoices(['Alice', 'Luca (Enhanced)', 'Federica (Premium)', 'Reed (Italiano (Italia))']);
  assert.equal(eng.config.voice, 'Federica (Premium)');
  assert.equal(speaker.voice, 'Federica (Premium)');
  // l'utente sceglie un'altra voce di qualità: non viene sovrascritta
  eng.setConfig({ voice: 'Luca (Enhanced)' });
  eng.setVoices(['Luca (Enhanced)', 'Federica (Premium)']);
  assert.equal(eng.config.voice, 'Luca (Enhanced)');
  assert.equal(bestVoice(['Alice', 'Reed']), null);
});

// WAV 16 kHz mono: silenzio (rumore a −50 dB) o "voce" (tono a −20 dB) per i secondi indicati
function wav(file, { voiceS = 0, totalS = 1.5 } = {}) {
  const n = Math.round(totalS * 16000);
  const data = Buffer.alloc(n * 2);
  for (let i = 0; i < n; i++) {
    const amp = i < voiceS * 16000 ? 0.1 : 0.003;
    data.writeInt16LE(Math.round(Math.sin(i / 7) * amp * 32767), i * 2);
  }
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  fs.writeFileSync(file, Buffer.concat([h, data]));
  return file;
}

test('registrazione senza voce: "non ti ho sentito", senza mandarla a Whisper', async (t) => {
  const { eng, speaker } = makeEngineer(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-wav-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const mute = wav(path.join(dir, 'muta.wav'), { voiceS: 0 });
  const spoken = wav(path.join(dir, 'voce.wav'), { voiceS: 1 });
  assert.equal(speechSeconds(mute), 0);
  assert.ok(speechSeconds(spoken) > 0.9);
  calls.length = 0;
  await eng.handleClip(mute);
  assert.equal(calls.filter((c) => c.route.includes('transcriptions')).length, 0, 'nessuna richiesta a Whisper');
  assert.equal(speaker.said.at(-1).text, 'Non ti ho sentito, ripeti.');
});

test('trascrizioni inventate da Whisper sul rumore ("Grazie.") non diventano domande', async (t) => {
  const { eng, speaker } = makeEngineer(t);
  replies = { '/audio/transcriptions': sttOk(' Grazie.'), '/chat/completions': chatOk('Non dovrebbe rispondere.') };
  calls.length = 0;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-wav-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await eng.handleClip(wav(path.join(dir, 'v.wav'), { voiceS: 1 }));
  assert.equal(calls.filter((c) => c.route === '/chat/completions').length, 0);
  assert.equal(speaker.said.at(-1).text, 'Non ho capito, ripeti.');
  assert.match(eng.snapshot().log.at(-1).question, /Grazie/);
});

test('voce essenziale (predefinita): niente avvisi a voce, il suggerimento a Whisper non contiene nomi', async (t) => {
  const { eng, speaker } = makeEngineer(t);
  assert.equal(eng.config.voiceMode, 'essenziale');
  eng.setConfig({ speakAlerts: true });
  await sleep(1300);
  assert.equal(speaker.said.filter((x) => x.priority === 1).length, 0, 'nessun avviso letto');
  assert.doesNotMatch(eng.sttPrompt(), /Piloti:|Curve:/);
});

test('impostazioni vecchie: Whisper turbo passa al modello grande, voce essenziale', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-old-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ engineer: { sttModel: 'whisper-large-v3-turbo', speakAlerts: true, voice: 'Luca (Enhanced)' } }));
  const eng = new Engineer({ state, voice: { state: { recording: false } }, speaker: new FakeSpeaker(), settingsFile: file, modelsDir: dir, env: {}, findLocal: () => ({ ready: false }) });
  t.after(() => eng.shutdown());
  assert.equal(eng.config.sttModel, 'whisper-large-v3');
  assert.equal(eng.config.voiceMode, 'essenziale');
  assert.equal(eng.config.voice, 'Luca (Enhanced)');
});
