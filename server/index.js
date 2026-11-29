#!/usr/bin/env node
// F1 Pit Wall — ricevitore telemetria UDP + server web per la dashboard.
//
//   node server/index.js                     ascolta UDP su 20777, dashboard su http://localhost:8080
//   node server/index.js --record            registra anche i pacchetti grezzi in recordings/
//   node server/index.js --replay file.f1rec riproduce una registrazione (senza PS5)
//                                            (non scrive l'archivio, salvo --archive; per importarla: npm run import)
//
// Opzioni: --udp <porta> --http <porta> --rate <Hz verso il browser> --speed <x> --loop
//          --forward host:porta (inoltra i datagrammi ad un'altra app, es. un secondo tool)
//          --mic-test (al posto del microfono usa un tono generato, per provare il push-to-talk)
//          --mute (l'ingegnere non parla dagli altoparlanti: utile per i test)
//          --data <cartella> (impostazioni e registrazioni vocali in un'altra cartella)
//          --open (apre la dashboard nel browser all'avvio; npm start lo fa da solo)

import dgram from 'node:dgram';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parsePacket } from './parser.js';
import { RaceState, compactJSON } from './state.js';
import { Recorder, replay } from './recorder.js';
import { validateSchemas } from './schema.js';
import { Voice } from './voice.js';
import { Speaker } from './speaker.js';
import { Engineer } from './engineer.js';
import { LapTracer } from './laptrace.js';
import { Coach } from './coach.js';
import { SessionContext } from './session-context.js';
import { EnergyAnalyzer } from './energy.js';
import { StrategyEngine } from './strategy.js';
import { Debriefer } from './debrief.js';
import { LapAnalyst } from './lap-analyst.js';
import { OutcomeTracker } from './outcomes.js';
import { AiVoice } from './ai-voice.js';
import { SessionAliaser } from './session-alias.js';
import { PLATFORM, which, installHint, AI_VOICE_SUPPORTED } from './platform.js';
import { t } from '../public/js/shared/i18n.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PUBLIC = path.join(ROOT, 'public');

function parseArgs(argv) {
  const o = { udp: 20777, http: 8080, rate: 20, record: false, replay: null, archive: false, speed: 1, loop: false, forward: null, host: '0.0.0.0', micTest: false, mute: false, data: null, open: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => argv[++i];
    if (a === '--udp') o.udp = Number(next());
    else if (a === '--http') o.http = Number(next());
    else if (a === '--rate') o.rate = Math.max(1, Math.min(60, Number(next())));
    else if (a === '--record') o.record = true;
    else if (a === '--replay') o.replay = next();
    else if (a === '--archive') o.archive = true;
    else if (a === '--speed') o.speed = Number(next());
    else if (a === '--loop') o.loop = true;
    else if (a === '--forward') o.forward = next();
    else if (a === '--host') o.host = next();
    else if (a === '--mic-test') o.micTest = true;
    else if (a === '--mute') o.mute = true;
    else if (a === '--data') o.data = path.resolve(next());
    else if (a === '--open') o.open = true;
    else if (a === '--no-open') o.open = false;
    else if (a === '-h' || a === '--help') {
      console.log(fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\n').slice(1, 13).join('\n'));
      process.exit(0);
    }
  }
  return o;
}

const opts = parseArgs(process.argv.slice(2));

const schemaErrors = validateSchemas();
if (schemaErrors.length) {
  console.error('Errore interno nello schema dei pacchetti:\n' + schemaErrors.join('\n'));
  process.exit(1);
}

const state = new RaceState();
const recorder = new Recorder(path.join(ROOT, 'recordings'));
const clients = new Set();
let lastLoggedError = 0;

// ---------- Push-to-talk: tasto sulla PS5 → microfono del Mac ----------
const DATA = opts.data || ROOT;
const SETTINGS_FILE = path.join(DATA, 'settings.json');
const voice = new Voice({
  dir: path.join(DATA, 'recordings', 'voce'),
  settingsFile: SETTINGS_FILE,
  testInput: opts.micTest,
});
voice.on('change', (v) => broadcast('voice', JSON.stringify(v)));
// ---------- Coach di guida: giri di tutte le vetture → analisi curva per curva ----------
const sessionCtx = new SessionContext(state);
sessionCtx.on('start', (m) => console.log(`[sessione] ${m.kind} · circuito ${m.trackId} · weekend ${m.weekendKey}`));
const tracer = new LapTracer(state);
const coach = new Coach({ state, tracer });
let coachTimer = null;
coach.on('update', () => {
  // al massimo un invio al secondo verso la dashboard
  if (coachTimer) return;
  coachTimer = setTimeout(() => { coachTimer = null; broadcast('coach', compactJSON(coach.snapshot())); }, 1000);
});

// ---------- Archivio locale dei weekend (SQLite integrato in Node ≥ 22.5) ----------
// import dinamico: su un Node più vecchio l'app funziona lo stesso, senza archivio
let archive = null, handleArchive = null;
try {
  const { Archive } = await import('./archive/recorder.js');
  ({ handleArchive } = await import('./archive/api.js'));
  // in replay l'archivio è solo da consultare (salvo --archive): rivedere una registrazione non duplica i dati
  const live = !opts.replay || opts.archive;
  archive = new Archive({ file: path.join(DATA, 'pitwall.db'), state, sessionCtx: live ? sessionCtx : null, tracer: live ? tracer : null, coach: live ? coach : null });
  archive.recording = live;
  // nomi e numerazione ufficiale delle curve, già calcolati dal coach
  archive.setCornerNamer((_trackId, _len, corners) => corners.map((c) => ({ label: c.label ?? String(c.n), name: c.name ?? null })));
  console.log(`[archivio] ${archive.file}`);
} catch (err) {
  console.warn(`[archivio] non disponibile: ${err.message}`);
}

// ---------- Energia: gestione ERS giro per giro, secondo il tipo di sessione ----------
const energy = new EnergyAnalyzer({ state, tracer, coach, sessionCtx });
let energyTimer = null;
energy.on('lapEnergy', (e) => {
  if (archive?.recording) archive.recordLapExtra(e.sessionUID, e.car, e.lap, 'energia', e.summary);
  if (e.car !== energy.player() || energyTimer) return;
  energyTimer = setTimeout(() => { energyTimer = null; broadcast('energy', compactJSON(energy.snapshot())); }, 1000);
});

// ---------- Strategia: degrado, soste, undercut, meteo, qualifica ----------
const strategy = new StrategyEngine({ state, tracer, sessionCtx });
let strategyTimer = null;
const pushStrategy = () => {
  if (strategyTimer) return;
  strategyTimer = setTimeout(() => { strategyTimer = null; broadcast('strategy', compactJSON(strategy.snapshot())); }, 500);
};
strategy.on('update', pushStrategy);
strategy.on('call', (c) => {
  console.log(`[strategia] ${c.title}`);
  pushStrategy();
});

// ---------- Ingegnere: trascrizione → LLM → voce dal Mac ----------
// voce AI (Qwen3-TTS locale) se installata in models/tts; con --mute niente voce né modello
const aiVoice = opts.mute ? null : new AiVoice({ root: ROOT });
// --mute: nessun suono (un processo Node vuoto al posto della sintesi vocale, su ogni sistema)
const MUTE_TTS = { name: 'mute', spawnArgs: () => ({ cmd: process.execPath, args: ['-e', ''] }), list: () => Promise.resolve([]) };
const speaker = new Speaker(opts.mute ? { tts: MUTE_TTS } : { ai: aiVoice });
const engineer = new Engineer({
  state,
  voice,
  speaker,
  coach,
  sessionCtx,
  settingsFile: SETTINGS_FILE,
  modelsDir: path.join(ROOT, 'models'),
});
// voci italiane del Mac: ricontrollo ogni minuto, così una voce appena scaricata si usa senza riavviare
const refreshVoices = () => Speaker.listVoices(engineer.config.lang, speaker.tts).then((v) => engineer.setVoices(v)).catch(() => {});
refreshVoices();
engineer.on('lang', refreshVoices);
setInterval(refreshVoices, 60000).unref?.();
engineer.useEnergy(energy);
engineer.useAiVoice(aiVoice);
const strategist = engineer.useStrategy(strategy);
strategist.on('change', pushStrategy);
// ---------- Analisi di ogni giro (domande dell'ingegnere, verifica dei numeri, voce sul rettilineo) ----------
const lapAnalyst = new LapAnalyst({ engineer, state, tracer, coach, energy, strategy, sessionCtx });
engineer.lapAnalyst = lapAnalyst;
let analysisTimer = null;
const pushAnalysis = () => {
  if (analysisTimer) return;
  analysisTimer = setTimeout(() => { analysisTimer = null; broadcast('analysis', compactJSON(lapAnalyst.snapshot())); }, 300);
};
lapAnalyst.on('change', pushAnalysis);
// esiti delle previsioni misurati nel gioco (degrado, rientro, istruzioni, decisioni): nell'archivio
const outcomes = new OutcomeTracker({ state, strategy, lapAnalyst, strategist });
outcomes.on('outcome', (o) => { if (archive?.recording) archive.recordDecision(o.sessionUID, o); });
lapAnalyst.on('report', (r) => { if (archive?.recording) archive.recordLapAnalysis(lapAnalyst.sessionUID, r, lapAnalyst.memory); });
lapAnalyst.on('report', (r) => console.log(`[analisi] giro ${r.lap} (${r.by}, ${(r.ms / 1000).toFixed(1)} s): ${r.sintesi}`));
strategist.on('decision', (d) => console.log(`[stratega ${d.by}] ${d.decisione}${d.parla ? `: ${d.radio}` : ' (silenzio)'}`));
engineer.archive = archive;
engineer.on('change', (e) => broadcast('engineer', JSON.stringify(e)));

// ---------- Debrief di fine sessione (serve l'archivio) ----------
const debriefer = archive?.recording ? new Debriefer({ archive, engineer, sessionCtx, coach, energy, strategy }) : null;
if (debriefer) {
  engineer.useDebriefer(debriefer);
  debriefer.on('status', (d) => broadcast('debrief', JSON.stringify(d)));
  debriefer.on('debrief', (d) => {
    console.log(`[debrief] sessione ${d.sessionId}: ${d.status}${d.model ? ` (${d.model})` : ''}`);
    broadcast('debrief', JSON.stringify({ sessionId: d.sessionId, status: d.status }));
  });
}
speaker.on('error', (err) => console.warn(`[voce] sintesi vocale non disponibile: ${err.message}`));

voice.on('start', ({ source }) => {
  engineer.onRecordingStart();
  console.log(`[voce] registrazione avviata (${source})`);
});
voice.on('clip', (c) => {
  console.log(`[voce] salvata ${c.name} (${c.seconds} s)`);
  engineer.handleClip(c.file).catch((err) => console.warn(`[ingegnere] ${err.message}`));
});
engineer.on('change', (e) => {
  const last = e.log.at(-1);
  if (last && last.id !== lastLoggedAnswer) {
    lastLoggedAnswer = last.id;
    if (archive?.recording) archive.recordEngineerLog(last);
    console.log(`[ingegnere] D: ${last.question}\n            R: ${last.answer ?? `errore: ${last.error}`}${last.timings?.total ? ` (${(last.timings.total / 1000).toFixed(1)} s)` : ''}`);
  }
});
let lastLoggedAnswer = 0;
// livello del microfono verso la dashboard mentre è acceso
setInterval(() => {
  if (voice.state.armed && clients.size) broadcast('voicelevel', JSON.stringify({ level: voice.state.level, recordingFor: voice.state.recordingFor }));
}, 100);
if (voice.config.armed) voice.arm();
else voice.listDevices();

let forwardSock = null;
let forwardTarget = null;
if (opts.forward) {
  const [host, port] = opts.forward.split(':');
  forwardTarget = { host, port: Number(port) };
  forwardSock = dgram.createSocket('udp4');
}

// Ripresa da un salvataggio: la sessione continua quella di prima (anche dopo un riavvio dell'app, grazie all'archivio)
const aliaser = new SessionAliaser({ lookup: (wl, sl, type) => archive?.sessionUidByLink(wl, sl, type) ?? null });
aliaser.on('resume', (r) => console.log(`[sessione] ripresa da un salvataggio: continuo la stessa sessione (tempo di sessione ${Math.round(r.sessionTime)} s)`));

function handleDatagram(buf, source) {
  recorder.write(buf);
  if (forwardSock) forwardSock.send(buf, forwardTarget.port, forwardTarget.host);
  state.stats.bytes += buf.length;
  try {
    const pkt = parsePacket(buf);
    if (pkt.id === 3 && pkt.data.code === 'BUTN') voice.onButtons(pkt.data.details.buttonStatus >>> 0);
    if (!aliaser.resolve(pkt)) return; // sessione nuova non ancora classificata (al massimo mezzo secondo)
    state.ingest(pkt, source);
    sessionCtx.onPacket(pkt);
    tracer.onPacket(pkt);
    energy.onPacket(pkt);
    strategy.onPacket(pkt);
    lapAnalyst.onPacket(pkt);
    outcomes.onPacket(pkt);
    if (archive?.recording) archive.onPacket(pkt);
    state.noteSize(pkt.id, buf.length);
  } catch (err) {
    state.noteError(err, buf.length);
    if (Date.now() - lastLoggedError > 5000) {
      lastLoggedError = Date.now();
      console.warn(`[udp] ${err.message}`);
    }
  }
}

// ---------- Sorgente dati: UDP live oppure replay ----------
let replayInfo = null;
if (opts.replay) {
  replayInfo = replay(path.resolve(opts.replay), {
    speed: opts.speed,
    loop: opts.loop,
    onPacket: (buf) => handleDatagram(buf, 'replay'),
    onEnd: () => console.log('[replay] registrazione terminata (usa --loop per ripetere)'),
  });
  console.log(`[replay] ${opts.replay}: ${replayInfo.count} pacchetti, ${(replayInfo.duration / 1000).toFixed(0)} s, velocità x${opts.speed}`);
} else {
  const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  sock.on('message', (msg, rinfo) => handleDatagram(msg, `${rinfo.address}:${rinfo.port}`));
  sock.on('error', (err) => {
    console.error(`[udp] errore: ${err.message}`);
    if (err.code === 'EADDRINUSE') console.error(t('La porta UDP {port} è già in uso da un\'altra app. Chiudila o usa --udp <porta>.', { port: opts.udp }));
    process.exit(1);
  });
  sock.bind(opts.udp, () => {
    sock.setRecvBufferSize?.(4 * 1024 * 1024);
  });
}

if (opts.record) console.log(`[rec] registrazione su ${recorder.start()}`);

// ---------- Push verso i browser (Server-Sent Events) ----------
function send(res, event, payload) {
  res.write(`event: ${event}\ndata: ${payload}\n\n`);
}

function broadcast(event, payload) {
  for (const res of clients) send(res, event, payload);
}

setInterval(() => {
  const upd = state.drain();
  if (!upd || !clients.size) return;
  const payload = compactJSON(upd);
  for (const res of clients) send(res, 'update', payload);
}, 1000 / opts.rate);

let lastRate = Date.now();
setInterval(() => {
  const now = Date.now();
  state.updateRates((now - lastRate) / 1000);
  lastRate = now;
  const payload = JSON.stringify({ ...state.stats, recording: recorder.active ? { file: path.basename(recorder.file), packets: recorder.packets } : null, replay: !!opts.replay });
  for (const res of clients) send(res, 'stats', payload);
}, 1000);

setInterval(() => { for (const res of clients) res.write(': ping\n\n'); }, 15000);

// ---------- HTTP ----------
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.json': 'application/json',
};

function lanAddresses() {
  return Object.values(os.networkInterfaces()).flat()
    .filter((i) => i && i.family === 'IPv4' && !i.internal)
    .map((i) => i.address);
}

function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(obj));
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
    send(res, 'snapshot', compactJSON(state.snapshot()));
    send(res, 'voice', JSON.stringify(voice.snapshot()));
    send(res, 'engineer', JSON.stringify(engineer.snapshot()));
    send(res, 'coach', compactJSON(coach.snapshot()));
    send(res, 'energy', compactJSON(energy.snapshot()));
    send(res, 'strategy', compactJSON(strategy.snapshot()));
    send(res, 'analysis', compactJSON(lapAnalyst.snapshot()));
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/api/setup') return json(res, 200, setupStatus());
  if (url.pathname === '/api/info') {
    return json(res, 200, { lang: engineer.config.lang, udpPort: opts.udp, httpPort: opts.http, addresses: lanAddresses(), replay: opts.replay ? path.basename(opts.replay) : null, recording: recorder.active });
  }
  if (url.pathname.startsWith('/api/voice')) return handleVoice(req, res, url);
  if (url.pathname.startsWith('/api/engineer')) return handleEngineer(req, res, url);
  if (url.pathname.startsWith('/api/archive')) {
    return handleArchive ? handleArchive(req, res, url, archive, { debriefer, root: ROOT, dataDir: DATA, recordingsDir: path.join(ROOT, 'recordings') }) : json(res, 503, { error: 'Archivio non disponibile' });
  }
  if (url.pathname === '/api/energy') {
    const car = url.searchParams.has('car') ? Number(url.searchParams.get('car')) : undefined;
    return json(res, 200, JSON.parse(compactJSON(energy.snapshot(Number.isInteger(car) ? car : undefined))));
  }
  if (url.pathname === '/api/analysis') {
    const lap = Number(url.searchParams.get('lap'));
    if (Number.isInteger(lap) && lap > 0) {
      const r = lapAnalyst.report(lap);
      return r ? json(res, 200, r) : json(res, 404, { error: 'Analisi non disponibile per questo giro' });
    }
    return json(res, 200, JSON.parse(compactJSON(lapAnalyst.snapshot())));
  }
  if (url.pathname === '/api/strategy') {
    const car = url.searchParams.has('car') ? Number(url.searchParams.get('car')) : undefined;
    return json(res, 200, JSON.parse(compactJSON(strategy.snapshot(Number.isInteger(car) ? car : undefined))));
  }
  if (url.pathname === '/api/coach/corner') {
    const car = url.searchParams.has('car') ? Number(url.searchParams.get('car')) : coach.player();
    const detail = coach.cornerDetail(car, Number(url.searchParams.get('n')), url.searchParams.get('which') === 'best' ? 'best' : 'last');
    return detail ? json(res, 200, JSON.parse(compactJSON(detail))) : json(res, 404, { error: 'Curva non disponibile' });
  }
  if (url.pathname === '/api/coach') {
    const car = url.searchParams.has('car') ? Number(url.searchParams.get('car')) : undefined;
    return json(res, 200, JSON.parse(compactJSON(coach.snapshot(Number.isInteger(car) ? car : undefined))));
  }
  if (url.pathname === '/api/record' && req.method === 'POST') {
    if (recorder.active) {
      const r = recorder.stop();
      console.log(`[rec] salvata ${r.file} (${r.packets} pacchetti)`);
      return json(res, 200, { recording: false, file: path.basename(r.file), packets: r.packets });
    }
    const file = recorder.start();
    console.log(`[rec] registrazione su ${file}`);
    return json(res, 200, { recording: true, file: path.basename(file) });
  }

  // File statici
  let rel = decodeURIComponent(url.pathname);
  if (rel === '/') rel = '/index.html';
  const file = path.normalize(path.join(PUBLIC, rel));
  if (!file.startsWith(PUBLIC + path.sep)) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' }); return res.end('Non trovato'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(data);
  });
});

server.on('error', (err) => {
  console.error(`[http] ${err.message}`);
  if (err.code === 'EADDRINUSE') console.error(t('La porta {port} è occupata: usa --http <porta>.', { port: opts.http }));
  process.exit(1);
});

server.listen(opts.http, opts.host, () => {
  const ips = lanAddresses();
  console.log('');
  console.log(`  ${t('F1 Pit Wall è in ascolto')}`);
  console.log(`  ${t('Dashboard:').padEnd(20)}http://localhost:${opts.http}`);
  for (const ip of ips) console.log(`  ${t('Da altri device:').padEnd(20)}http://${ip}:${opts.http}`);
  if (!opts.replay) {
    console.log('');
    console.log(`  ${t('Sulla console, in F1 25 → Impostazioni → Telemetria UDP:')}`);
    console.log(`    ${t('Telemetria UDP: Sì   ·   Modalità broadcast: No')}`);
    console.log(`    ${t('Indirizzo IP: {ip}   ·   Porta: {port}', { ip: ips[0] || t('<IP di questo computer>'), port: opts.udp })}`);
    console.log(`    ${t('Frequenza invio: 20 o 30 Hz   ·   Formato UDP: 2026 (o 2025)')}`);
    if (PLATFORM === 'win32') console.log(`    ${t('Windows: alla prima apertura consenti a Node.js l\'accesso alle reti private nel firewall.')}`);
  }
  console.log('');
  if (opts.open) openBrowser(`http://localhost:${opts.http}`);
});

// Cosa è pronto e cosa manca su questo computer (lista di controllo nella schermata di attesa)
function setupStatus() {
  const eng = engineer.snapshot();
  const local = eng.localStt || {};
  return {
    platform: PLATFORM,
    node: process.versions.node,
    ffmpeg: { ok: !!which('ffmpeg'), hint: installHint('ffmpeg') },
    tts: { name: speaker.tts?.name || null, engine: speaker.engine },
    gemini: eng.geminiConfigured,
    groq: eng.keyConfigured,
    claude: eng.claudeAvailable,
    whisper: { ok: !!local.ready },
    aiVoice: { supported: AI_VOICE_SUPPORTED, installed: !!aiVoice?.installed, ready: !!aiVoice?.ready },
    tracks: fs.existsSync(path.join(ROOT, 'data', 'tracks.json')),
  };
}

// Apre la dashboard nel browser predefinito
function openBrowser(url) {
  const [cmd, args] = PLATFORM === 'darwin' ? ['open', [url]] : PLATFORM === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  try { spawn(cmd, args, { stdio: 'ignore', detached: true, windowsHide: true }).on('error', () => {}).unref(); } catch { /* nessun browser: l'indirizzo è scritto sopra */ }
}

// ---------- API push-to-talk ----------
function readBody(req) {
  return new Promise((resolve) => {
    let data = '';
    req.on('data', (c) => { data += c; if (data.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(data ? JSON.parse(data) : {}); } catch { resolve({}); } });
  });
}

async function handleVoice(req, res, url) {
  const route = url.pathname.slice('/api/voice'.length);
  if (req.method === 'GET' && route.startsWith('/clip/')) {
    const file = voice.clipPath(decodeURIComponent(route.slice(6)));
    if (!file) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' });
    return fs.createReadStream(file).pipe(res);
  }
  if (req.method === 'GET' && (route === '' || route === '/')) return json(res, 200, voice.snapshot());
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  const body = await readBody(req);
  if (route === '/arm') { if (body.on) await voice.arm(); else voice.disarm(); }
  else if (route === '/learn') { if (body.cancel) voice.cancelLearn(); else voice.learn(); }
  else if (route === '/config') voice.setConfig(body);
  else if (route === '/ptt') await voice.ptt(!!body.down);
  else if (route === '/devices') await voice.listDevices();
  else { res.writeHead(404); return res.end(); }
  return json(res, 200, voice.snapshot());
}

async function handleEngineer(req, res, url) {
  const route = url.pathname.slice('/api/engineer'.length);
  if (req.method === 'GET' && (route === '' || route === '/')) return json(res, 200, engineer.snapshot());
  if (req.method === 'GET' && route === '/briefing') {
    res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(engineer.briefing());
  }
  if (req.method !== 'POST') { res.writeHead(405); return res.end(); }
  const body = await readBody(req);
  if (route === '/config') engineer.setConfig(body);
  else if (route === '/ask') {
    const text = String(body.text || '').trim().slice(0, 500);
    if (!text) return json(res, 400, { error: 'Domanda vuota' });
    engineer.ask(text, { source: 'testo' }).catch((err) => console.warn(`[ingegnere] ${err.message}`));
  } else if (route === '/test-voice') speaker.say(t('Radio check. Ti sento forte e chiaro.'));
  else if (route === '/stop') engineer.stop();
  else { res.writeHead(404); return res.end(); }
  return json(res, 200, engineer.snapshot());
}

function shutdown() {
  sessionCtx.shutdown();
  archive?.close();
  engineer.shutdown();
  aiVoice?.shutdown();
  voice.shutdown();
  const r = recorder.stop();
  if (r) console.log(`[rec] salvata ${r.file} (${r.packets} pacchetti)`);
  process.exit(0);
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
