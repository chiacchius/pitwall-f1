// Ingegnere di pista: domanda registrata → trascrizione → LLM con i dati di gara → risposta a voce.
// Legge anche a voce gli avvisi importanti calcolati dalle regole condivise (senza usare il modello).

import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import * as llmDefault from './llm.js';
import { GROQ_BASE, GEMINI_BASE } from './llm.js';
import { transcribeLocal, findWhisper } from './stt-local.js';
import { buildBriefing } from './briefing.js';
import { coachBriefing } from './coach.js';
import { PRIORITY } from './speaker.js';
import { Strategist } from './strategist.js';
import { ModelRouter, pickBestFlash } from './model-router.js';
import { claudeChat, findClaude } from './claude-cli.js';
import { useLang } from './i18n.js';
import { systemLang, t } from '../public/js/shared/i18n.js';
import { computeAlerts } from '../public/js/shared/engineer-rules.js';
import * as D from '../public/js/shared/derive.js';

const DEFAULTS = {
  baseUrl: GROQ_BASE,
  geminiBase: GEMINI_BASE,
  geminiModel: 'gemini-3.5-flash-lite', // gratuito e veloce; i Flash "pieni" sul piano gratuito restano appesi
  sttModel: 'whisper-large-v3', // il modello Whisper più accurato (sulle domande in gara sbaglia meno della versione turbo)
  chatModel: 'openai/gpt-oss-20b', // Groq veloce: riserva per le domande
  bigModel: 'openai/gpt-oss-120b', // Groq grande: seconda opinione e riserva per le analisi
  geminiBestModel: null, // il miglior Gemini Flash gratuito (scelto da solo leggendo i modelli della chiave)
  voice: 'Reed (Italiano (Italia))',
  rate: 195,
  speakAlerts: true,
  coaching: 'auto', // consigli di guida a voce: 'auto' (secondo la sessione) | 'off'
  aiStrategy: true, // le decisioni di strategia le prende il modello (false: solo le regole dell'app)
  aiAnalysis: true, // analisi di ogni giro con le domande dell'ingegnere (lap-analyst.js)
  // cosa dice a voce: 'essenziale' = solo l'analisi di fine giro e le risposte alle domande del pilota;
  // 'completo' = anche avvisi, chiamate di strategia, consigli di guida ed energia, debrief
  voiceMode: 'essenziale',
  voiceEngine: 'ai', // 'ai' = voce AI locale (Qwen3-TTS) se installata · 'mac' = voci di macOS
  aiSpeaker: 'Aiden', // voce preimpostata di Qwen3-TTS
  claude: true, // Claude (abbonamento, tramite Claude Code) per l'analisi di fine giro e il debrief
  claudeModel: 'sonnet',
  configVersion: 2,
};

const SYSTEM_PROMPT = `Sei l'ingegnere di pista del pilota nel videogioco F1 25 con la stagione 2026 (regole 2026: aerodinamica attiva, overtake mode, limite di recupero ERS per giro). Parli via radio durante la sessione: calmo, diretto, concreto, come un vero ingegnere di un top team.

COME RISPONDERE
- Rispondi SOLO con un oggetto JSON: {"radio": "...", "dettaglio": "..."}.
  - "radio": quello che dici al pilota, letto ad alta voce: al massimo 50 parole. Niente elenchi, markdown o emoji.
  - "dettaglio": per lo schermo, lungo quanto vuoi (facoltativo).
- Hai piena libertà di analisi: ragiona sui dati, fai i calcoli e le stime che servono, usa la tua conoscenza di guida, assetto e strategia in F1. Se un numero è una tua stima, dillo.
- Numeri facili da ascoltare: distacchi con un decimale, temperature e percentuali intere; i tempi sul giro in forma compatta ("uno quattordici sei" per 1:14.608). Le distanze in metri arrotondate alla decina.
- Piloti per cognome; ruote: anteriore/posteriore sinistra/destra; curve con il nome ufficiale se c'è, altrimenti "curva" più il numero indicato nei dati.

SPUNTI (non obblighi)
- Guida ("dove perdo tempo", "come faccio la curva"): usa ANALISI GUIDA: la curva, quanto perdi e contro chi, UNA correzione concreta (metri di frenata, velocità minima, punto in cui riaprire il gas, marcia, cordolo, traiettoria). Una cosa alla volta, la più redditizia.
- Strategia ("quando mi fermo", "undercut", "che gomma", "cosa faccio"): usa STRATEGIA: finestra, perdita al pit, dove rientri e dietro a chi, minaccia o opportunità di undercut, tendenza dei distacchi, meteo. Dai una decisione, non un elenco di opzioni.
- Energia: usa ENERGIA: batteria, energia usata e recuperata rispetto al limite, dove la batteria va a secco, overtake mode.
- Gomme e carburante: usura, temperature, età, margine di carburante in giri, lift and coast.
- Adatta tutto al tipo di sessione (SESSIONE IN CORSO): prove = imparare e raccogliere dati; qualifica = un solo giro perfetto, gomme ed energia preparate nel giro di lancio; gara = passo costante, gestione, attacco e difesa.
- Se ci sono NOTE SUL PILOTA o la sezione WEEKEND, collegati: "come in prova, qui freni presto".
- Se la domanda non riguarda la sessione, una frase e riporta l'attenzione alla guida.
- La domanda arriva da una trascrizione vocale e può contenere errori ("Wolkenberg" = Hülkenberg, "in che curve berdo" = in che curve perdo): rispondi alla domanda più probabile. Se non ha nessun senso, rispondi solo "Non ho capito, ripeti."
- Regolazioni, valori e dati della macchina: quelli che sono nei dati. Non proporre interventi che in gara non si possono fare (es. cambiare le ali senza sosta).

ESEMPI DI BUON "radio"
- "Russell è a quattro decimi e guadagna un decimo al giro: tra tre giri ti attacca. Difendi con la batteria piena sul rettilineo principale, usa l'overtake quando è a meno di un secondo."
- "Alla Variante della Roggia perdi due decimi su Piastri: freni quaranta metri troppo presto. Porta la frenata al cartello dei cento e rilascia il freno mentre inserisci."
- "Box questo giro: perdita ventidue secondi, rientri sesto dietro Alonso con gomme nuove e sette giri di vantaggio su chi ti insegue. Medie fino alla fine."`;

const MAX_TURNS = 6;
const MAX_LOG = 30;
const RADIO_MAX_WORDS = 50; // risposte a voce: al massimo 50 parole (il pilota sta guidando)

// Gergo che Whisper deve riconoscere, per lingua
const STT_JARGON = {
  it: 'Radio F1, ingegnere di pista. Box, undercut, gomme, soft, medie, dure, intermedie, batteria, overtake, safety car, curva, distacco, passo, compagno di squadra, qualifica.',
  en: 'F1 team radio, race engineer. Box, undercut, tyres, soft, medium, hard, intermediate, battery, overtake, safety car, turn, gap, pace, teammate, qualifying.',
};

// Frasi che Whisper si inventa sul silenzio o sul rumore (non sono domande del pilota)
const STT_HALLUCINATIONS = /^(grazie( a tutti| mille| per (la )?(visione|l'ascolto|aver guardato))?|ciao|buona visione|sottotitoli.*|.*amara\.org.*|a presto|alla prossima|b|e|ok|thank you( (so much|for watching))?|thanks( for watching)?|you|bye|see you( next time)?|subtitles.*)$/i;

// Lingua delle risposte: i prompt sono scritti in italiano; in inglese il modello risponde in inglese
// tenendo le chiavi JSON e i codici fissi (decisione, urgenza) come sono scritti nelle istruzioni.
// Lingua di partenza per una nuova installazione: dal sistema (LANG, poi la lingua del sistema operativo).
// Con un ambiente esplicito senza LANG (test) resta l'italiano.
export function defaultLang(env = process.env) {
  const lang = env.LANG && !/^(C|POSIX)([.@]|$)/i.test(env.LANG) ? env.LANG : null;
  if (lang) return systemLang(lang);
  return env === process.env ? systemLang(Intl.DateTimeFormat().resolvedOptions().locale) : 'it';
}

export function langDirective(lang) {
  if (lang !== 'en') return '';
  return '\n\nLANGUAGE: the driver speaks ENGLISH. Write every text for the driver or the screen (radio messages, analysis, summaries, plans, reasons, details) in natural English, British F1 team-radio style (tyres, metres, "Turn 6", "box, box"). Times on the radio said compactly ("one fourteen six" for 1:14.608). The data you receive is in Italian: translate what you use. Keep the JSON keys and the fixed codes listed in the instructions (e.g. "decisione" values such as "box" or "resta fuori", "urgenza" values "subito" / "rettilineo") EXACTLY as written in Italian.';
}

export function withLang(messages, lang) {
  const extra = langDirective(lang);
  if (!extra || !Array.isArray(messages)) return messages;
  let done = false;
  const out = messages.map((m) => (m.role === 'system' && !done ? (done = true, { ...m, content: m.content + extra }) : m));
  return done ? out : [{ role: 'system', content: extra.trim() }, ...out];
}

// Secondi di voce in un WAV 16 bit mono (finestre di 20 ms sopra −34 dB). Le domande vere hanno almeno mezzo
// secondo; le registrazioni "mute" (tasto premuto senza parlare o voce coperta dal gioco) restano a zero.
export function speechSeconds(file) {
  let b;
  try { b = fs.readFileSync(file); } catch { return null; }
  const at = b.indexOf('data');
  if (at < 0) return null;
  const off = at + 8, n = (b.length - off) >> 1, win = 320;
  let loud = 0, sum = 0, cnt = 0;
  for (let i = 0; i < n; i++) {
    const v = b.readInt16LE(off + 2 * i) / 32768;
    sum += v * v;
    if (++cnt === win) { if (Math.sqrt(sum / win) > 0.02) loud++; sum = 0; cnt = 0; }
  }
  return loud * 0.02;
}
const MIN_SPEECH_S = 0.25;

export class Engineer extends EventEmitter {
  constructor({ state, voice, speaker, coach = null, sessionCtx = null, settingsFile, modelsDir, llm = llmDefault, localStt = transcribeLocal, findLocal = findWhisper, env = process.env, claude = { chat: claudeChat, bin: env === process.env ? findClaude() : null } }) {
    super();
    this.state = state;
    this.voice = voice;
    this.speaker = speaker;
    this.coach = coach;
    this.sessionCtx = sessionCtx;
    this.archive = null; // archivio dei weekend (collegato dal server se disponibile)
    this.energy = null; // analisi energia (collegata dal server se disponibile)
    this.strategy = null; // motore di strategia (collegato dal server se disponibile)
    this.debriefer = null; // debrief di fine sessione (collegato dal server se disponibile)
    this.lastTip = null;
    this.lapsSinceTip = 2;
    this.settingsFile = settingsFile;
    this.modelsDir = modelsDir;
    this.llm = llm;
    this.claude = claude; // { chat, bin }: Claude Code sul Mac (bin null = non disponibile)
    this.localStt = localStt;
    this.findLocal = findLocal;
    this.envKey = env.GROQ_API_KEY || null;
    const saved = this.#load();
    this.config = { ...DEFAULTS, ...saved, apiKey: saved.apiKey || null, geminiKey: saved.geminiKey || null };
    // impostazioni salvate da versioni precedenti: Whisper più accurato e voce essenziale
    // lingua: quella salvata, altrimenti quella del sistema (italiano se il Mac/PC è in italiano, altrimenti inglese)
    // (installazioni già esistenti senza lingua salvata: italiano, com'erano)
    if (!this.config.lang) this.config.lang = Object.keys(saved).length ? 'it' : defaultLang(env);
    useLang(this.config.lang);
    if ((saved.configVersion || 1) < 2) {
      if (this.config.sttModel === 'whisper-large-v3-turbo') this.config.sttModel = 'whisper-large-v3';
      this.config.voiceMode = 'essenziale';
      this.config.configVersion = 2;
    }
    this.envGeminiKey = env.GEMINI_API_KEY || null;
    if (env.GEMINI_BASE_URL) this.config.geminiBase = env.GEMINI_BASE_URL;
    this.geminiError = null;
    this.geminiModels = []; // modelli disponibili per la chiave (letti da Google)
    // servizio compatibile OpenAI alternativo (es. un finto server nei test)
    if (env.LLM_BASE_URL) this.config.baseUrl = env.LLM_BASE_URL;
    // quale modello per quale compito, con le quote gratuite (conteggi salvati accanto alle impostazioni)
    this.router = new ModelRouter({
      backends: (id) => this.backend(id),
      file: settingsFile ? path.join(path.dirname(settingsFile), 'quote-modelli.json') : null,
    });
    this.speaker.voice = this.config.voice;
    this.speaker.rate = this.config.rate;
    this.speaker.lang = this.config.lang;
    this.status = 'idle';
    this.log = [];
    this.history = [];
    this.seq = 0;
    this.sessionUID = null;
    this.spoken = new Map(); // avvisi già letti: chiave → istante
    this.primed = false;
    this.lastError = null;
    this.limits = null;
    this.voices = [];

    speaker.on('start', () => this.#setStatus(this.status === 'idle' || this.status === 'speaking' ? 'speaking' : this.status));
    speaker.on('end', () => { if (!speaker.speaking && this.status === 'speaking') this.#setStatus('idle'); });
    if (coach) coach.on('playerLap', (e) => this.#onPlayerLap(e));
    if (this.geminiKey && this.llm.listModels) this.refreshGeminiModels();
    this.timer = setInterval(() => this.#tickAlerts(), 500);
    this.timer.unref?.();
  }

  // ---------------------------------------------------------------- impostazioni
  #load() {
    try { return JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')).engineer || {}; } catch { return {}; }
  }

  #save() {
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch { /* nuovo */ }
    all.engineer = this.config;
    fs.writeFileSync(this.settingsFile, JSON.stringify(all, null, 2));
  }

  get apiKey() {
    return this.envKey || this.config.apiKey;
  }

  get geminiKey() {
    return this.envGeminiKey || this.config.geminiKey;
  }

  setConfig(patch) {
    if (typeof patch.apiKey === 'string') this.config.apiKey = patch.apiKey.trim() || null;
    if (typeof patch.geminiKey === 'string') { this.config.geminiKey = patch.geminiKey.trim() || null; this.router.clearPause('gemini'); this.geminiError = null; this.refreshGeminiModels(); }
    for (const k of ['sttModel', 'chatModel', 'geminiModel', 'geminiBestModel', 'bigModel', 'voice']) if (typeof patch[k] === 'string' && patch[k].trim()) this.config[k] = patch[k].trim();
    if (Number.isFinite(patch.rate)) this.config.rate = Math.max(120, Math.min(280, patch.rate));
    if (patch.coaching === 'auto' || patch.coaching === 'off') this.config.coaching = patch.coaching;
    if (typeof patch.aiStrategy === 'boolean') this.config.aiStrategy = patch.aiStrategy;
    if (typeof patch.aiAnalysis === 'boolean') this.config.aiAnalysis = patch.aiAnalysis;
    if ((patch.lang === 'it' || patch.lang === 'en') && patch.lang !== this.config.lang) {
      this.config.lang = patch.lang;
      useLang(patch.lang);
      this.history = [];
      this.#applyLang();
      this.emit('lang', patch.lang); // il server rilegge le voci di sistema della nuova lingua
    }
    if (patch.voiceEngine === 'ai' || patch.voiceEngine === 'mac') { this.config.voiceEngine = patch.voiceEngine; this.#applyAiVoice(); }
    if (typeof patch.aiSpeaker === 'string' && /^[A-Za-z_]{2,20}$/.test(patch.aiSpeaker)) { this.config.aiSpeaker = patch.aiSpeaker; this.#applyAiVoice(); }
    if (typeof patch.claude === 'boolean') { this.config.claude = patch.claude; this.router.clearPause('claude'); }
    if (['sonnet', 'opus', 'haiku'].includes(patch.claudeModel)) this.config.claudeModel = patch.claudeModel;
    if (patch.voiceMode === 'essenziale' || patch.voiceMode === 'completo') { this.config.voiceMode = patch.voiceMode; this.primed = false; if (patch.voiceMode === 'essenziale') this.speaker.dropAlerts(); }
    if (typeof patch.speakAlerts === 'boolean') {
      this.config.speakAlerts = patch.speakAlerts;
      this.primed = false; // all'attivazione non rilegge gli avvisi già attivi
      if (!patch.speakAlerts) this.speaker.dropAlerts();
    }
    this.speaker.voice = this.config.voice;
    this.speaker.rate = this.config.rate;
    this.#save();
    this.#emit();
  }

  snapshot() {
    const { apiKey, geminiKey, ...cfg } = this.config;
    return {
      status: this.status,
      keyConfigured: !!this.apiKey,
      keyFromEnv: !!this.envKey,
      geminiConfigured: !!this.geminiKey,
      geminiFromEnv: !!this.envGeminiKey,
      geminiPausedUntil: this.router.pausedUntil('gemini-lite'),
      geminiError: this.router.lastError('gemini-lite') || this.geminiError,
      models: this.router.snapshot(),
      claudeAvailable: !!this.claude?.bin,
      aiVoice: this.aiVoice ? { installed: this.aiVoice.installed, ready: this.aiVoice.ready, speaker: this.aiVoice.speaker } : null,
      geminiModels: this.geminiModels,
      config: cfg,
      voices: this.voices,
      localStt: this.findLocal(this.modelsDir),
      log: this.log.slice(-20),
      lastError: this.lastError,
      limits: this.limits,
    };
  }

  #emit() {
    this.emit('change', this.snapshot());
  }

  #setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.#emit();
  }

  // ---------------------------------------------------------------- dati
  #data() {
    const s = this.state;
    if (s.sessionUID !== this.sessionUID) {
      this.sessionUID = s.sessionUID;
      this.history = []; // nuova sessione: la conversazione riparte
      this.spoken.clear();
      this.lastTip = null;
      this.lapsSinceTip = 2;
      this.primed = false;
    }
    return { p: s.latest, histories: s.histories, header: s.header, events: s.events };
  }

  // Il testo che il modello riceve con ogni domanda (visibile anche dalla dashboard)
  // extended = true: riassunto completo (tutte le curve, tutti i giri) per Gemini, che accetta molti più dati
  // Con il riassunto compatto (Groq, pochi token al minuto) entrano solo le sezioni utili alla domanda.
  briefing(question = '', { extended = false, forStrategist = false } = {}) {
    const d = this.#data();
    const me = D.playerIdx(d);
    const cat = classifyQuestion(question);
    const want = (...cats) => extended || cat === 'generale' || cats.includes(cat);
    const parts = [sessionGoal(this.#kind(d)), buildBriefing(d)];
    if (extended) parts.push(allLapsText(d, me));
    const safe = (fn) => { try { const t = fn(); if (t) parts.push(t); } catch { /* sezione non disponibile */ } };
    if (this.strategy && want('strategia', 'gomme', 'meteo', 'classifica')) safe(() => this.strategy.briefing(me));
    // decisioni già prese dallo stratega AI: le risposte devono restare coerenti
    const ai = this.strategist?.history || [];
    // analisi dell'ultimo giro e memoria dell'ingegnere: le risposte restano coerenti con quello che ha già detto
    const la = !forStrategist ? this.lapAnalyst?.snapshot() : null;
    if (la?.last) {
      const top = (la.last.analisi || []).slice(0, 8).map((x) => `${x.tema}: ${x.testo}`).join('\n');
      parts.push(`ANALISI DEL GIRO ${la.last.lap} (fatta da te):\n${la.last.sintesi}\n${top}${la.memory.plan ? `\nPiano: ${la.memory.plan}` : ''}${la.memory.instructions.length ? `\nIstruzioni aperte: ${la.memory.instructions.map((i) => `curva ${i.corner} ${i.metric}: ${i.text}`).join('; ')}` : ''}`);
    }
    if (!forStrategist && ai.length) parts.push(`DECISIONI DI STRATEGIA GIÀ PRESE (stratega AI):\n${ai.slice(-3).map((h) => `- giro ${h.lap ?? '?'}: ${h.decisione}${h.piano ? `, piano: ${h.piano}` : ''}. ${h.motivazione}`).join('\n')}`);
    if (this.coach && want('guida')) safe(() => coachBriefing(this.coach, me, question, { all: extended }));
    if (this.energy?.briefing && want('energia', 'strategia')) safe(() => this.energy.briefing(me, question));
    if (this.debriefer?.notesBriefing && want('guida', 'energia')) safe(() => this.debriefer.notesBriefing(this.#trackId(d)));
    safe(() => this.#weekendText(me));
    return parts.join('\n\n');
  }

  #trackId(d) {
    return this.sessionCtx?.current?.trackId ?? D.sessionOf(d)?.trackId;
  }

  // Suggerimento per Whisper: solo gergo. I cognomi dei piloti nel suggerimento lo facevano "inventare"
  // (audio poco chiaro → "PILOTO.", "LAWSON", "WOLKENBERG"): meglio un suggerimento corto e neutro.
  sttPrompt() {
    return STT_JARGON[this.config.lang] || STT_JARGON.it;
  }

  #kind(d = this.#data()) {
    return this.sessionCtx?.current?.kind ?? (D.isRace(d) ? 'gara' : 'prove');
  }

  // Riassunto delle sessioni precedenti dello stesso weekend (dall'archivio)
  #weekendText(me) {
    const cur = this.sessionCtx?.current;
    if (!this.archive?.weekendContext || !cur) return '';
    let ctx;
    try { ctx = this.archive.weekendContext(cur.weekendKey, me); } catch { return ''; }
    const others = (ctx?.sessions || []).filter((s) => s.sessionUID !== cur.sessionUID);
    if (!others.length) return '';
    const fmt = (ms) => (ms ? `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}` : 'n.d.');
    return `WEEKEND (sessioni precedenti):\n${others.map((s) => {
      const worst = (s.worstCorners || []).slice(0, 3).map((c) => `${c.label ?? c.n} +${Number(c.deltaS).toFixed(2)} s`).join(', ');
      return `- ${s.kind}: miglior giro ${fmt(s.bestLapMs)}${s.avgLapMs ? `, media ${fmt(Math.round(s.avgLapMs))}` : ''}${worst ? `; curve peggiori ${worst}` : ''}`;
    }).join('\n')}`;
  }

  // ---------------------------------------------------------------- domande
  // Clip audio dal push-to-talk
  async handleClip(file) {
    const id = ++this.seq;
    this.speaker.stop();
    const t0 = Date.now();
    // niente voce nella registrazione: inutile mandarla a Whisper (inventerebbe "Grazie.")
    const speech = speechSeconds(file);
    if (speech != null && speech < MIN_SPEECH_S) {
      this.#setStatus('idle');
      this.#record({ question: t('(nessuna voce nella registrazione)'), answer: t('Non ti ho sentito, ripeti.'), source: 'voce', timings: { total: 0 } });
      this.speaker.say(t('Non ti ho sentito, ripeti.'), { priority: PRIORITY.answer });
      return;
    }
    this.#setStatus('transcribing');
    let text, sttBy;
    try {
      ({ text, sttBy } = await this.#transcribe(file));
    } catch (err) {
      if (id !== this.seq) return;
      return this.#fail(id, { source: 'voce', question: null, err, t0 });
    }
    if (id !== this.seq) return; // nel frattempo è arrivata un'altra domanda
    const sttMs = Date.now() - t0;
    const clean = String(text || '').trim().replace(/[.!?,\s]+$/g, '');
    if (!clean || clean.replace(/[^\p{L}\p{N}]/gu, '').length < 2 || STT_HALLUCINATIONS.test(clean)) {
      this.#setStatus('idle');
      this.#record({ question: clean ? t('(non compreso: "{text}")', { text: clean }) : t('(non compreso)'), answer: t('Non ho capito, ripeti.'), source: 'voce', sttBy, timings: { stt: sttMs } });
      this.speaker.say(t('Non ho capito, ripeti.'));
      return;
    }
    return this.ask(text, { source: 'voce', sttBy, sttMs, t0, id });
  }

  async #transcribe(file) {
    const local = this.findLocal(this.modelsDir);
    try {
      const r = await this.llm.transcribe({ baseUrl: this.config.baseUrl, apiKey: this.apiKey, model: this.config.sttModel, file, language: this.config.lang, prompt: this.sttPrompt() });
      if (r.limits) this.limits = { ...this.limits, stt: r.limits };
      return { text: r.text, sttBy: 'groq' };
    } catch (err) {
      const recoverable = ['nokey', 'rate', 'network', 'timeout', 'server'].includes(err.kind);
      if (!recoverable || !local.ready) throw err;
      const r = await this.localStt({ modelsDir: this.modelsDir, file, language: this.config.lang, prompt: this.sttPrompt() });
      return { text: r.text, sttBy: 'locale' };
    }
  }

  // Domanda in testo (dalla trascrizione o scritta nella dashboard)
  async ask(question, meta = {}) {
    const id = meta.id ?? ++this.seq;
    if (meta.id == null) this.speaker.stop();
    const t0 = meta.t0 ?? Date.now();
    this.#setStatus('thinking');
    const tLlm = Date.now();
    const providers = this.router.plan('question', { priority: 1 });
    const category = classifyQuestion(question);
    let answer, detail, by, lastErr;
    for (const p of providers) {
      const messages = [
        { role: 'system', content: SYSTEM_PROMPT + langDirective(this.config.lang) },
        ...this.history,
        { role: 'user', content: `DATI AGGIORNATI:\n${this.briefing(question, { extended: p.extended })}\n\nDOMANDA DEL PILOTA: ${question}` },
      ];
      try {
        const r = await this.llm.chat({
          baseUrl: p.baseUrl, apiKey: p.apiKey, model: p.model, messages, reasoningEffort: p.effort,
          maxTokens: p.by === 'gemini' ? 4096 : 900, timeoutMs: p.by === 'gemini' ? 25000 : 20000,
        });
        ({ radio: answer, detail } = parseAnswer(r.text));
        if (!answer) throw Object.assign(new Error('Risposta vuota'), { kind: 'server' });
        by = p.by;
        this.router.record(p.id, { ok: true });
        if (r.limits) this.limits = { ...this.limits, chat: r.limits };
        break;
      } catch (err) {
        lastErr = err;
        this.router.record(p.id, { ok: false, err });
        if (id !== this.seq) return;
      }
    }
    if (id !== this.seq) return;
    if (answer == null) return this.#fail(id, { source: meta.source || 'testo', question, err: lastErr || Object.assign(new Error('Nessun modello disponibile'), { kind: 'nokey' }), t0 });
    const llmMs = Date.now() - tLlm;
    this.history.push({ role: 'user', content: question }, { role: 'assistant', content: JSON.stringify({ radio: answer, dettaglio: detail || '' }) });
    this.history = this.history.slice(-MAX_TURNS * 2);
    this.lastError = null;
    this.#record({ question, answer, detail, category, by, fallback: by !== 'gemini' && !!this.geminiKey, source: meta.source || 'testo', sttBy: meta.sttBy, timings: { stt: meta.sttMs, llm: llmMs, total: Date.now() - t0 } });
    this.#setStatus('speaking');
    this.speaker.say(answer, { priority: PRIORITY.answer });
    if (!this.speaker.speaking) this.#setStatus('idle');
    return answer;
  }

  // Modello per id del router (null se non configurato). extended: riceve il riassunto completo
  backend(id) {
    const c = this.config;
    if (id === 'claude') return c.claude && this.claude?.bin ? { by: 'claude', model: c.claudeModel, extended: true } : null;
    if (id === 'gemini-lite') return this.geminiKey ? { by: 'gemini', baseUrl: c.geminiBase, apiKey: this.geminiKey, model: c.geminiModel, extended: true } : null;
    if (id === 'gemini-best') return this.geminiKey && c.geminiBestModel ? { by: 'gemini', baseUrl: c.geminiBase, apiKey: this.geminiKey, model: c.geminiBestModel, extended: true } : null;
    if (id === 'groq-big') return this.apiKey ? { by: 'groq', baseUrl: c.baseUrl, apiKey: this.apiKey, model: c.bigModel, extended: false } : null;
    if (id === 'groq-fast') return this.apiKey ? { by: 'groq', baseUrl: c.baseUrl, apiKey: this.apiKey, model: c.chatModel, extended: false } : null;
    return null;
  }

  // Chiamata al modello per i lavori che non sono domande del pilota (analisi del giro, decisioni, debrief).
  // task: 'analysis' | 'decision' | 'second' | 'arbiter' | 'debrief' (vedi model-router.js)
  // messages può essere una funzione (backend) → messaggi, per dare a ogni modello il riassunto adatto.
  async complete(messages, { task = null, long = false, priority = null, json = false, exclude = [] } = {}) {
    const t = task || (long ? 'debrief' : 'decision');
    const pr = priority ?? (t === 'analysis' ? 1 : 2);
    return this.router.run(t, async (b) => {
      const msgs = withLang(typeof messages === 'function' ? messages(b) : messages, this.config.lang);
      if (b.by === 'claude') return this.claude.chat({ bin: this.claude.bin, model: b.model, messages: msgs, timeoutMs: t === 'debrief' ? 240000 : t === 'decision' ? 45000 : 150000 }); // decisioni: se Claude tarda, decide la riserva
      const r = await this.llm.chat({
        baseUrl: b.baseUrl, apiKey: b.apiKey, model: b.model, messages: msgs, reasoningEffort: b.effort, json, temperature: 0.4,
        maxTokens: b.by === 'gemini' ? 8192 : 4096, timeoutMs: b.by === 'gemini' ? 60000 : 45000,
      });
      return { text: r.text };
    }, { priority: pr, exclude });
  }

  // Legge i modelli Gemini disponibili per la chiave. Se il modello scelto non c'è (es. riservato ai piani a
  // pagamento), passa da solo a un Flash-Lite, che funziona con i limiti gratuiti.
  async refreshGeminiModels() {
    if (!this.geminiKey) { this.geminiModels = []; return; }
    let ids;
    try {
      ids = await this.llm.listModels({ baseUrl: this.config.geminiBase, apiKey: this.geminiKey });
    } catch (err) {
      if (err.kind === 'auth') this.geminiError = { kind: 'auth', message: t('Chiave Gemini non valida'), at: Date.now() };
      this.#emit();
      return;
    }
    // solo modelli di testo (niente immagini, voce, embedding)
    this.geminiModels = ids.filter((id) => /^gemini-/.test(id) && !/image|tts|embedding|omni|customtools|audio|live/i.test(id));
    if (!this.geminiModels.includes(this.config.geminiModel)) {
      const free = ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-flash-lite-latest', 'gemini-2.5-flash-lite'];
      const pick = free.find((m) => this.geminiModels.includes(m));
      if (pick) { this.config.geminiModel = pick; this.#save(); }
    }
    // il miglior Flash (non Lite) per arbitro e debrief: poche richieste gratuite al giorno
    const best = pickBestFlash(this.geminiModels);
    if (best && best !== this.config.geminiBestModel && !this.geminiModels.includes(this.config.geminiBestModel)) { this.config.geminiBestModel = best; this.#save(); }
    this.#emit();
  }

  #fail(id, { source, question, err, t0 }) {
    const spoken = t({
      nokey: 'Radio non configurata: inserisci la chiave Gemini o Groq nel pannello Radio.',
      auth: 'La chiave Groq non è valida.',
      rate: 'Radio: limite gratuito raggiunto, riprova tra poco.',
      network: 'Radio disturbata: nessuna connessione a internet.',
      timeout: 'Radio disturbata: nessuna risposta, riprova.',
      server: 'Radio disturbata: servizio non disponibile, riprova.',
    }[err.kind] || 'Radio: errore, riprova.');
    // la trascrizione della voce usa solo Groq (o Whisper locale): Gemini non basta
    const msg = err.kind === 'nokey' && !question ? t('Radio non configurata: per la voce inserisci la chiave Groq nel pannello Radio.') : spoken;
    this.lastError = { kind: err.kind || 'error', message: err.message, retryAfter: err.retryAfter || null, at: Date.now() };
    this.#record({ question: question || '(audio)', answer: null, error: err.message, source, timings: { total: Date.now() - t0 } });
    this.#setStatus('error');
    this.speaker.say(msg, { priority: PRIORITY.answer });
    setTimeout(() => { if (this.seq === id && this.status === 'error') this.#setStatus(this.speaker.speaking ? 'speaking' : 'idle'); }, 4000).unref?.();
  }

  #record(entry) {
    this.log.push({ id: this.log.length ? this.log.at(-1).id + 1 : 1, at: Date.now(), ...entry });
    if (this.log.length > MAX_LOG) this.log.shift();
    this.#emit();
  }

  stop() {
    this.seq++;
    this.speaker.stop();
    this.#setStatus('idle');
  }

  // Quando inizia una registrazione: zitto e niente avvisi
  onRecordingStart() {
    this.seq++;
    this.speaker.stop();
    if (this.status !== 'idle') this.#setStatus('idle');
  }

  // ---------------------------------------------------------------- chiamate di strategia
  // Il motore di strategia segnala da solo i momenti decisivi (box, undercut, meteo): li legge a voce.
  // Il motore calcola, lo stratega AI decide (vedi strategist.js)
  useStrategy(strategy) {
    this.strategy = strategy;
    this.strategist = new Strategist({ engineer: this, strategy, sessionCtx: this.sessionCtx });
    strategy.ai = this.strategist;
    return this.strategist;
  }

  // Voci di sistema installate per la lingua dell'ingegnere. Se la voce scelta non è di questa lingua passa alla
  // migliore disponibile; sul Mac, se c'è una voce di qualità (Premium o Migliorata, scaricabile gratis da
  // Impostazioni di Sistema) e l'ingegnere usa ancora una voce compatta (robotica), passa da solo alla migliore.
  setVoices(list) {
    const before = this.voices.join('|');
    this.voices = list;
    const best = bestVoice(list);
    const foreign = list.length && !list.includes(this.config.voice);
    if (foreign || (best && voiceQuality(this.config.voice) === 0)) { // mai sostituire una voce di qualità scelta dal pilota
      const pick = best || list[0];
      if (pick === this.config.voice) { if (list.join('|') !== before) this.#emit(); return; }
      this.config.voice = pick;
      this.speaker.voice = pick;
      this.#save();
      console.log(`[voce] uso la voce ${pick}`);
    }
    if (list.join('|') !== before) this.#emit();
  }

  // Lingua della voce: voce di sistema e voce AI
  #applyLang() {
    this.speaker.lang = this.config.lang;
    if (this.aiVoice) this.aiVoice.lang = this.config.lang;
  }

  // Voce AI locale (Qwen3-TTS): accesa all'avvio se installata e scelta nelle impostazioni
  useAiVoice(ai) {
    this.aiVoice = ai;
    if (!ai) return;
    ai.on('ready', () => this.#emit());
    ai.on('down', () => this.#emit());
    this.#applyAiVoice();
  }

  #applyAiVoice() {
    const ai = this.aiVoice;
    if (!ai) return;
    ai.speaker = this.config.aiSpeaker;
    ai.lang = this.config.lang;
    this.speaker.useAi = this.config.voiceEngine === 'ai';
    if (this.config.voiceEngine === 'ai' && ai.installed) ai.start();
    else if (this.config.voiceEngine !== 'ai') ai.shutdown();
  }

  // Voce per i messaggi dell'analisi del giro (consegnati sul rettilineo dall'analista)
  speak(text, { urgent = false, key = null } = {}) {
    if (!text || this.voice?.state.recording || this.status === 'transcribing') return false;
    this.speaker.say(capWords(text, RADIO_MAX_WORDS), { priority: urgent ? PRIORITY.alert : PRIORITY.tip, key });
    return true;
  }

  // Messaggio che non nasce da una domanda (strategia, debrief…): registro e, se serve, a voce.
  // urgent: priorità degli avvisi; isAlert: rispetta l'interruttore "Avvisi a voce"
  announce(entry, { speak = false, urgent = false, key = null, isAlert = false } = {}) {
    this.#record(entry);
    if (!speak || !entry.answer) return;
    if (this.config.voiceMode !== 'completo' && !urgent) return; // essenziale: a voce solo le cose urgenti
    if (isAlert && this.config.speakAlerts === false) return;
    if (this.voice?.state.recording || this.status === 'transcribing') return;
    this.speaker.say(capWords(entry.answer, RADIO_MAX_WORDS), { priority: urgent ? PRIORITY.alert : PRIORITY.tip, key });
  }

  useDebriefer(debriefer) {
    this.debriefer = debriefer;
    // debrief pronto a fine sessione: la prima frase a voce, il resto nello Storico
    debriefer.on('debrief', (d) => {
      const first = String(d.content?.sintesi || '').split(/(?<=[.!?])\s/)[0];
      if (!first) return;
      this.#record({ question: t('Debrief di fine sessione'), answer: first, detail: d.content.sintesi, category: 'debrief', source: 'debrief' });
      if (d.status === 'ok' && this.config.voiceMode === 'completo') this.speaker.say(`${t('Debrief pronto nello storico.')} ${capWords(first, 30)}`, { priority: PRIORITY.tip, key: 'debrief' });
    });
  }

  // ---------------------------------------------------------------- consigli sull'energia
  useEnergy(energy) {
    this.energy = energy;
    energy.on('lapEnergy', (e) => this.#onEnergyLap(e));
  }

  // Un consiglio sull'energia a fine giro. In prova/qualifica non si sovrappone al consiglio di guida dello stesso giro;
  // in gara vale anche in lotta (attacco e difesa sono proprio i momenti in cui serve).
  #onEnergyLap(e) {
    if (this.config.voiceMode !== 'completo') return;
    if (this.config.coaching === 'off' || !e?.summary || e.summary.pit) return;
    if (this.lapAnalyst?.active()) return; // l'analisi del giro AI copre anche l'energia
    const d = this.#data();
    if (e.car !== D.playerIdx(d)) return;
    if (D.sessionOf(d)?.safetyCarStatus) return;
    if (this.voice?.state.recording || this.status === 'transcribing' || this.status === 'thinking') return;
    if (this.#kind(d) !== 'gara' && this.lastCoachTipLap === e.lap) return;
    const tip = this.energy.tip(e.car);
    if (!tip) return;
    this.#record({ question: t('Giro {lap}: energia', { lap: e.lap }), answer: tip.text, source: 'energy' });
    this.speaker.say(tip.text, { priority: PRIORITY.tip, key: 'energy-tip' });
  }

  // ---------------------------------------------------------------- consigli di guida
  // In prova/qualifica: a ogni giro. In gara: ogni 3 giri, mai sotto safety car o in lotta.
  #onPlayerLap({ pit, flying, analysis }) {
    if (this.config.voiceMode !== 'completo') return;
    if (this.config.coaching === 'off' || !analysis || pit) return;
    if (this.lapAnalyst?.active()) return; // consigli di guida dall'analisi del giro AI
    const d = this.#data();
    const sess = D.sessionOf(d);
    const me = D.playerIdx(d);
    const kind = this.#kind(d);
    // in qualifica contano solo i giri lanciati (niente consigli dopo giri di uscita o di rientro)
    if (kind === 'qualifica' && !flying) return;
    if (kind === 'gara') {
      this.lapsSinceTip++;
      if (this.lapsSinceTip < 3) return;
      if (sess?.safetyCarStatus) return;
      const l = D.lapOf(d, me);
      const behind = D.activeCars(d).find((i) => D.lapOf(d, i).carPosition === l.carPosition + 1);
      const gapAhead = l.carPosition > 1 ? l.deltaToCarInFrontInMS : Infinity;
      const gapBehind = behind != null ? D.lapOf(d, behind).deltaToCarInFrontInMS : Infinity;
      if ((gapAhead > 0 && gapAhead < 1000) || (gapBehind > 0 && gapBehind < 1000)) return;
    }
    if (this.voice?.state.recording || this.status === 'transcribing' || this.status === 'thinking') return;
    const tip = this.coach.tip(analysis, this.lastTip);
    if (!tip) return;
    this.lastTip = tip.delta != null ? { corner: tip.corner, delta: tip.delta } : null;
    this.lapsSinceTip = 0;
    this.lastCoachTipLap = analysis.lap;
    this.#record({ question: t('Giro {lap}: consiglio di guida', { lap: analysis.lap }), answer: tip.text, source: 'coach' });
    this.speaker.say(tip.text, { priority: PRIORITY.tip, key: 'coach-tip' });
  }

  // ---------------------------------------------------------------- avvisi a voce
  #tickAlerts() {
    if (!this.config.speakAlerts) return;
    const essential = this.config.voiceMode !== 'completo'; // essenziale: a voce solo gli avvisi critici
    const d = this.#data();
    if (!D.lapOf(d, D.playerIdx(d))) return;
    const alerts = computeAlerts(d, D.playerIdx(d)).filter((a) => a.radio && (essential ? a.level === 'crit' : a.level !== 'info'));
    const now = Date.now();
    const active = new Set(alerts.map((a) => a.key));
    for (const [k, at] of this.spoken) if (!active.has(k) && now - at > 30000) this.spoken.delete(k);
    if (!this.primed) {
      for (const a of alerts) this.spoken.set(a.key, now); // non rilegge quelli già attivi all'avvio
      this.primed = true;
      return;
    }
    if (this.voice?.state.recording || this.status === 'transcribing' || this.status === 'thinking' || this.speaker.speaking) return;
    const next = alerts.find((a) => !this.spoken.has(a.key));
    if (!next) return;
    this.spoken.set(next.key, now);
    this.speaker.say(next.radio, { priority: PRIORITY.alert, key: next.key });
  }

  shutdown() {
    clearInterval(this.timer);
    this.speaker.stop();
  }
}

// Tutti i miei giri della sessione (solo nel riassunto completo per Gemini)
function allLapsText(d, me) {
  const laps = d.histories?.[me]?.lapHistoryData?.filter((l) => l.lapTimeInMS > 0) || [];
  if (!laps.length) return 'TUTTI I MIEI GIRI: nessun giro completato.';
  const t = (ms) => (ms > 0 ? `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}` : 'n.d.');
  const s = (ms) => (ms > 0 ? (ms / 1000).toFixed(3) : 'n.d.');
  return `TUTTI I MIEI GIRI (tempo, settori, validità):\n${laps.map((l, k) => `G${k + 1} ${t(l.lapTimeInMS)} (${s(l.sector1TimeInMS)}/${s(l.sector2TimeInMS)}/${s(l.sector3TimeInMS)})${l.lapValidBitFlags & 1 ? '' : ' non valido'}`).join('\n')}`;
}

// Obiettivo della sessione, all'inizio del briefing per il modello
export function sessionGoal(kind) {
  const goals = {
    prove: 'prove libere: imparare la pista, trovare il passo, provare gomme ed energia e raccogliere dati utili per qualifica e gara',
    qualifica: 'qualifica: un solo giro perfetto; nel giro di lancio scaldare le gomme e caricare la batteria, nel giro veloce usare tutta l\'energia',
    gara: 'gara: passo costante, gestione di gomme, carburante ed energia, attacco e difesa nei momenti giusti',
    timetrial: 'time trial: giro perfetto contro il proprio record e il fantasma',
  };
  return `SESSIONE IN CORSO: ${goals[kind] || 'sessione libera'}.`;
}

// Argomento della domanda, per scegliere le sezioni del riassunto
const TOPICS = [
  ['strategia', /\b(box|pit|sost[ae]|ferm[oa]|undercut|overcut|strategi|finestra|stint|quando (mi )?fermo|rientr|piano)/i],
  ['meteo', /\b(pioggia|piov|meteo|bagnat|asciutt|intermedi|full wet|nuvol)/i],
  ['energia', /\b(energi|batteri|ers|overtake|recuper|deploy|harvest|carica|scarica|mguk|mgu-k|boost)/i],
  ['gomme', /\b(gomm|pneumatic|usura|degrad|temperatur|pression|graining|blister|mescol|soft|medi[ae]|dur[ae])/i],
  ['guida', /\b(curv|frena|frenat|stacca|traiettori|apice|cordol|gas|trazion|sterz|perd[oi]|guadagn|migliora|dove|come faccio|marcia|uscita|ingresso|chicane|tornant|settore)/i],
  ['classifica', /\b(posizion|classific|distacc|gap|davanti|dietro|chi (c'è|è)|leader|attacc|difend|passo d)/i],
];

export function classifyQuestion(q = '') {
  for (const [cat, re] of TOPICS) if (re.test(q)) return cat;
  return 'generale';
}

// La risposta del modello: JSON {"radio", "dettaglio"}; se non è JSON (modello che ignora il formato) uso il testo
export function parseAnswer(text) {
  const raw = String(text ?? '').trim();
  let obj = null;
  const m = raw.match(/\{[\s\S]*\}/);
  if (m) { try { obj = JSON.parse(m[0]); } catch { obj = null; } }
  if (obj && typeof obj.radio === 'string') {
    const detail = typeof obj.dettaglio === 'string' ? obj.dettaglio.trim() : typeof obj.detail === 'string' ? obj.detail.trim() : '';
    return { radio: capWords(cleanForSpeech(obj.radio)), detail: detail || null };
  }
  // testo libero (o JSON troncato): tolgo eventuali resti di JSON
  const inJson = raw.match(/"radio"\s*:\s*"((?:[^"\\]|\\.)*)/);
  const plain = inJson ? inJson[1].replace(/\\n/g, ' ').replace(/\\"/g, '"') : raw.replace(/^```\w*|```$/g, '');
  return { radio: capWords(cleanForSpeech(plain)), detail: null };
}

// Taglia una risposta troppo lunga alla fine di una frase (o al limite di parole)
export function capWords(text, max = RADIO_MAX_WORDS) {
  const words = String(text).split(/\s+/).filter(Boolean);
  if (words.length <= max) return words.join(' ');
  const cut = words.slice(0, max).join(' ');
  const end = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  return end > cut.length * 0.5 ? cut.slice(0, end + 1) : `${cut.replace(/[,;:]$/, '')}.`;
}

// Toglie formattazioni che la sintesi vocale leggerebbe male
export function cleanForSpeech(text) {
  return String(text)
    .replace(/[*_#`>]+/g, '')
    .replace(/^\s*[-•]\s+/gm, '')
    .replace(/\s*\n+\s*/g, ' ')
    .trim();
}

// Qualità di una voce di macOS: 2 = Premium, 1 = Migliorata (Enhanced), 0 = compatta
export function voiceQuality(name = '') {
  return /premium/i.test(name) ? 2 : /enhanced|migliorat|ottimizzat/i.test(name) ? 1 : 0;
}

export function bestVoice(list = []) {
  const best = [...list].sort((a, b) => voiceQuality(b) - voiceQuality(a))[0];
  return best && voiceQuality(best) > 0 ? best : null;
}
