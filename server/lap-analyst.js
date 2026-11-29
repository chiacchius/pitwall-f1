// Analista del giro: a ogni giro del pilota raccoglie tutti i dati (dossier del giro più il quadro della sessione)
// e lascia al modello (Gemini Flash-Lite con ragionamento alto, Groq di riserva) piena libertà di analisi:
// cosa guardare, quali calcoli fare, cosa concludere e cosa dire al pilota. L'app aggiorna la memoria
// (piano, istruzioni, ipotesi), consegna i messaggi radio sui rettilinei e misura nei giri dopo l'effetto delle istruzioni.
//
// Eventi: 'report' (analisi del giro completata) · 'change' (stato)

import { t } from '../public/js/shared/i18n.js';
import { EventEmitter } from 'node:events';
import * as D from '../public/js/shared/derive.js';
import { buildDossier, METRICS } from './lap-dossier.js';
import { trackZones } from './energy.js';
import { capWords } from './engineer.js';

export const ANALYST_PROMPT = `Sei l'ingegnere di pista di un top team di Formula 1, al muretto durante una sessione del videogioco F1 25 con la stagione 2026 (aerodinamica attiva, overtake mode, limite di recupero ERS per giro). Il pilota ha appena completato un giro. Ricevi tutti i DATI del giro e della sessione (dal gioco), la tua MEMORIA dei giri precedenti e alcuni SPUNTI.

Hai piena libertà: decidi tu cosa analizzare, quali confronti e calcoli fare, quali conclusioni trarre e cosa dire al pilota, usando anche la tua conoscenza di guida, assetto e strategia in F1. Gli spunti sono domande che un ingegnere di solito si fa: usali, ignorali o vai oltre come ritieni meglio. Ragiona come il miglior ingegnere di pista del mondo.

Rispondi con un oggetto JSON (serve all'app per mostrare, ricordare e dire le cose):
{
 "sintesi": "una frase sul giro",
 "analisi": [{"tema": "titolo che scegli tu", "testo": "la tua analisi, lunga quanto serve"}],
 "radio": [{"testo": "cosa dire al pilota", "urgenza": "subito | rettilineo"}],
 "strategia": {"decisione": "...", "piano": "..."} oppure null,
 "memoria": {
   "piano": "il tuo piano aggiornato",
   "istruzioni": [{"curva": "4", "metrica": "frenata | minima | gas | marcia | uscita", "testo": "istruzione data al pilota"}],
   "chiudi": ["4:frenata"],
   "ipotesi": ["cosa vuoi verificare nei prossimi giri"]
 }
}

Note sul formato (non sul contenuto):
- "radio": il pilota vuole sentirti solo a fine giro: metti UN messaggio (al massimo 50 parole) con la cosa più importante, oppure nessuno se non c'è niente da dire. Viene letto sul rettilineo dopo il traguardo ("subito" lo legge immediatamente). Il resto mettilo in "analisi", che il pilota legge a schermo.
- "istruzioni": se dai un'istruzione di guida su una curva, indicala qui con una delle metriche: l'app misura nei giri dopo se ha funzionato e te lo riporta. In "chiudi" metti "curva:metrica" delle istruzioni che consideri concluse.`;

const RADIO_MAX_WORDS = 50; // il pilota sta guidando: ogni messaggio radio al massimo 50 parole
const MIN_STRAIGHT_LEFT = 200; // metri di rettilineo che devono restare per parlare
const MAX_INSTRUCTIONS = 3;
const MAX_REPORTS = 40;

export class LapAnalyst extends EventEmitter {
  constructor({ engineer, state, tracer, coach = null, energy = null, strategy = null, sessionCtx = null, now = Date.now }) {
    super();
    this.engineer = engineer;
    this.state = state;
    this.coach = coach;
    this.energy = energy;
    this.strategy = strategy;
    this.sessionCtx = sessionCtx;
    this.now = now;
    this.#reset(null);
    tracer.on('lap', (lap) => {
      // dopo coach, energia e strategia (registrati prima, ma per sicurezza aspetto il giro di eventi)
      if (lap.car === this.player() && lap.sessionUID === this.state.sessionUID) setImmediate(() => this.#onLap(lap));
    });
  }

  #reset(uid) {
    this.sessionUID = uid;
    this.memory = { plan: '', instructions: [], hypotheses: [], laps: [], said: [], cornerHistory: {} };
    this.reports = [];
    this.queue = []; // messaggi in attesa del rettilineo
    this.busy = false;
    this.pending = null;
    this.spokenThisLap = { lap: null, n: 0 };
    this.lastStraight = null;
    this.balance = this.#newBalance();
    this.zones = null;
    this.stats = { analyses: 0, failures: 0, repaired: 0, stripped: 0 };
  }

  player() {
    return D.playerIdx(this.#data());
  }

  #data() {
    const s = this.state;
    return { p: s.latest, histories: s.histories, header: s.header, events: s.events, tyreSets: s.tyreSets };
  }

  #kind() {
    return this.sessionCtx?.current?.kind ?? (D.isRace(this.#data()) ? 'gara' : 'prove');
  }

  // Analisi AI attiva: interruttore acceso e almeno un modello configurato
  active() {
    return this.engineer.config?.aiAnalysis !== false && this.engineer.router.plan('analysis', { priority: 2 }).length > 0;
  }

  // ---------------------------------------------------------------- pacchetti: bilanciamento e voce
  onPacket(pkt) {
    if (pkt.header.sessionUID === '0') return;
    if (pkt.header.sessionUID !== this.sessionUID) this.#reset(pkt.header.sessionUID);
    if (pkt.id === 13) this.#sampleBalance(pkt.data);
    else if (pkt.id === 2) this.#deliver();
  }

  #newBalance() {
    return { lap: null, front: 0, rear: 0, n: 0, corners: {} };
  }

  // Angolo di deriva medio delle ruote anteriori e posteriori in curva (Motion Ex, solo il mio pilota)
  #sampleBalance(mx) {
    const me = this.player();
    const l = D.lapOf(this.#data(), me), t = D.telOf(this.#data(), me);
    if (!l || !t || !mx?.wheelSlipAngle || t.speed < 80 || Math.abs(t.steer) < 0.08) return;
    const b = this.balance;
    if (b.lap !== l.currentLapNum) Object.assign(b, { ...this.#newBalance(), lap: l.currentLapNum });
    const deg = (v) => Math.abs(v) * 57.2958;
    const sa = mx.wheelSlipAngle; // RL, RR, FL, FR
    const f = (deg(sa[2]) + deg(sa[3])) / 2, r = (deg(sa[0]) + deg(sa[1])) / 2;
    if (!Number.isFinite(f) || !Number.isFinite(r) || f > 30 || r > 30) return;
    b.front += f; b.rear += r; b.n++;
    const c = this.coach?.corners?.find((x) => l.lapDistance >= x.entry && l.lapDistance <= x.exit);
    if (c) {
      const k = c.label ?? String(c.n);
      const cc = (b.corners[k] ??= { front: 0, rear: 0, n: 0 });
      cc.front += f; cc.rear += r; cc.n++;
    }
  }

  #balanceFor(lapNum) {
    const b = this.balance;
    if (b.lap !== lapNum || b.n < 20) return null;
    return {
      samples: b.n, front: b.front / b.n, rear: b.rear / b.n,
      corners: Object.entries(b.corners).filter(([, c]) => c.n >= 5).map(([label, c]) => ({ label, diff: c.front / c.n - c.rear / c.n })),
    };
  }

  // Consegna dei messaggi in attesa: sul primo rettilineo lungo, senza frenare, uno per rettilineo
  #deliver() {
    if (!this.queue.length) return;
    const d = this.#data();
    const me = this.player();
    const l = D.lapOf(d, me), t = D.telOf(d, me);
    if (!l || !t) return;
    // messaggi vecchi (più di un giro e mezzo) non servono più
    this.queue = this.queue.filter((m) => l.currentLapNum <= m.lap + 2);
    if (!this.queue.length) return;
    const len = D.sessionOf(d)?.trackLength;
    if (!this.zones && this.coach?.corners && len) this.zones = trackZones(this.coach.corners, len);
    const st = this.zones?.straights || [];
    const here = st.find((s) => s.ranges.some(([a, b]) => l.lapDistance >= a && l.lapDistance <= b));
    if (!here) return;
    const key = `${l.currentLapNum}:${here.label}`;
    if (key === this.lastStraight) return;
    const left = here.ranges.reduce((best, [a, b]) => (l.lapDistance >= a && l.lapDistance <= b ? b - l.lapDistance : best), 0);
    const leftMain = here.main && left < MIN_STRAIGHT_LEFT ? left + (here.ranges[1]?.[1] ?? 0) : left;
    if (leftMain < MIN_STRAIGHT_LEFT || t.brake > 0.1 || t.speed < 140) return;
    if (this.engineer.voice?.state.recording || this.engineer.status === 'thinking' || this.engineer.status === 'transcribing') return;
    this.lastStraight = key;
    const m = this.queue.shift();
    this.#say(m, l.currentLapNum);
  }

  #say(m, lapNow) {
    this.memory.said.push({ lap: m.lap, text: m.text });
    if (this.memory.said.length > 8) this.memory.said.shift();
    this.engineer.speak?.(m.text, { urgent: m.urgent, key: `analysis-${m.lap}-${m.k}` });
    this.emit('change');
  }

  // ---------------------------------------------------------------- analisi del giro
  #onLap(lap) {
    if (!(lap.time > 0)) return;
    const kind = this.#kind();
    if (kind === 'timetrial' || kind === 'altro') return;
    if (kind === 'qualifica' && !lap.flying) return; // giri di lancio e di rientro: niente da analizzare
    if (kind === 'prove' && lap.pit) return;
    if (!this.active()) return;
    if (this.busy) { this.pending = lap; return; } // la prossima analisi parte appena finisce questa
    this.#analyse(lap, kind).catch((err) => { this.busy = false; console.warn(`[analisi] ${err.message}`); });
  }

  async #analyse(lap, kind) {
    this.busy = true;
    this.emit('change');
    const uid = this.sessionUID;
    const t0 = this.now();
    const d = this.#data();
    const car = this.player();
    const notes = this.engineer.debriefer?.notesBriefing?.(this.sessionCtx?.current?.trackId) || '';
    const dossier = buildDossier({
      d, car, lap, kind, coach: this.coach, energy: this.energy, strategy: this.strategy,
      memory: { ...this.memory, notes }, balance: this.#balanceFor(lap.lap),
    });
    this.#rememberCorners(lap.lap);
    // tutti i dati a disposizione: dossier del giro e quadro completo della sessione (classifica, gomme, eventi…)
    // (Gemini riceve il quadro completo; Groq, con pochi token al minuto, quello compatto)
    const user = (b) => `${dossier.text}\n\nQUADRO DELLA SESSIONE:\n${safe(() => this.engineer.briefing('', { extended: !!b?.extended, forStrategist: true }))}`;
    let an = null, by = null;
    try {
      const messages = (b) => [{ role: 'system', content: ANALYST_PROMPT }, { role: 'user', content: user(b) }];
      const r = await this.engineer.complete(messages, { task: 'analysis', priority: kind === 'prove' ? 0 : 1, json: true });
      by = r.by;
      an = parseAnalysis(r.text);
      if (!an) throw Object.assign(new Error('Risposta del modello non leggibile'), { kind: 'server' });
    } catch (err) {
      this.stats.failures++;
      if (uid === this.sessionUID) this.#fallback(lap, kind, err);
      this.busy = false;
      this.emit('change');
      this.#next();
      return;
    }
    if (uid !== this.sessionUID) { this.busy = false; return; }
    this.stats.analyses++;
    const report = {
      lap: lap.lap, kind, at: this.now(), ms: this.now() - t0, by,
      sintesi: an.sintesi, analisi: an.analisi, radio: an.radio, strategia: an.strategia,
      questions: dossier.questions.map(([id, text]) => ({ id, text })), facts: dossier.facts,
    };
    this.#applyMemory(an, lap.lap);
    this.reports.push(report);
    if (this.reports.length > MAX_REPORTS) this.reports.shift();
    // decisione di strategia: lo stratega degli eventi deve restare coerente
    if (an.strategia?.decisione && this.engineer.strategist) {
      const h = this.engineer.strategist.history;
      const why = an.analisi.find((x) => /strateg/i.test(x.tema))?.testo || '';
      h.push({ lap: lap.lap, decisione: an.strategia.decisione, piano: an.strategia.piano || '', motivazione: why.slice(0, 400), parla: false, radio: '', by });
      if (h.length > 6) h.shift();
    }
    this.engineer.announce?.({
      question: t('Analisi giro {lap}', { lap: lap.lap }), answer: an.sintesi,
      detail: an.analisi.slice(0, 3).map((x) => `${x.tema}: ${x.testo}`).join(' '),
      category: 'analisi', source: 'analysis', by,
    }, { speak: false });
    this.#queueRadio(an, lap.lap);
    this.busy = false;
    this.emit('report', report);
    this.emit('change');
    this.#next();
  }

  #next() {
    if (this.pending) {
      const p = this.pending;
      this.pending = null;
      this.#onLap(p);
    }
  }

  // Curve del giro nella memoria (per dire se un errore si ripete)
  #rememberCorners(lapNum) {
    const a = this.coach?.analysis?.(this.player());
    if (!a || a.lap !== lapNum) return;
    for (const r of a.rows) {
      if (r.delta == null) continue;
      const h = (this.memory.cornerHistory[r.label] ??= []);
      h.push({ lap: lapNum, delta: r.delta, time: r.mine?.time ?? null });
      if (h.length > 8) h.shift();
    }
  }

  #applyMemory(an, lapNum) {
    const m = an.memoria || {};
    const mem = this.memory;
    if (m.piano) mem.plan = String(m.piano).slice(0, 200);
    if (Array.isArray(m.ipotesi)) mem.hypotheses = m.ipotesi.map(String).slice(0, 3);
    // istruzioni chiuse (dal modello) o scadute: esito misurato sul tempo in curva prima e dopo
    const close = new Set((m.chiudi || []).map((x) => String(x).toLowerCase().replace(/\s/g, '')));
    const keep = [];
    for (const i of mem.instructions) {
      if (close.has(`${i.corner}:${i.metric}`) || lapNum - i.lapGiven > 5) this.#instructionOutcome(i, lapNum);
      else keep.push(i);
    }
    mem.instructions = keep;
    // nuove istruzioni: con il valore di partenza misurato in questo giro
    const a = this.coach?.analysis?.(this.player());
    for (const ins of Array.isArray(m.istruzioni) ? m.istruzioni : []) {
      // il modello a volte scrive più metriche o parole in più: prendo la prima riconosciuta
      const metric = String(ins.metrica || '').toLowerCase().split(/[^a-zà-ù]+/).find((w) => METRICS[w]) || '';
      const corner = String(ins.curva ?? '').trim();
      if (!METRICS[metric] || !corner) continue;
      const row = a?.lap === lapNum ? a.rows.find((r) => r.label === corner) : null;
      if (!row) continue; // curva sconosciuta: istruzione non misurabile
      // stessa istruzione ripetuta: aggiorno il testo ma tengo il "prima" originale, per misurarne l'effetto
      const same = mem.instructions.find((i) => i.corner === corner && i.metric === metric);
      if (same) { same.text = String(ins.testo || same.text).slice(0, 160); continue; }
      mem.instructions.push({ corner, metric, text: String(ins.testo || '').slice(0, 160), lapGiven: lapNum, before: row.mine?.[METRICS[metric].key] ?? null, beforeTime: row.mine?.time ?? null });
    }
    if (mem.instructions.length > MAX_INSTRUCTIONS) mem.instructions = mem.instructions.slice(-MAX_INSTRUCTIONS);
    if (an.sintesi) { mem.laps.push({ lap: lapNum, summary: String(an.sintesi).slice(0, 220) }); if (mem.laps.length > 10) mem.laps.shift(); }
  }

  // Esito di un'istruzione: media del tempo in curva nei giri dopo, contro il giro in cui è stata data
  #instructionOutcome(ins, lapNum) {
    const after = (this.memory.cornerHistory[ins.corner] || []).filter((x) => x.lap > ins.lapGiven && x.lap <= lapNum && x.time != null);
    if (!after.length || ins.beforeTime == null) return;
    const avg = after.reduce((a, x) => a + x.time, 0) / after.length;
    const gain = (ins.beforeTime - avg) / 1000; // s guadagnati in curva (positivo = meglio)
    this.emit('outcome', {
      type: 'istruzione', lap: ins.lapGiven, source: 'analisi',
      predicted: { corner: ins.corner, metric: ins.metric, text: ins.text, beforeTime: ins.beforeTime, before: ins.before },
      outcome: { laps: after.length, avgTime: Math.round(avg), gainS: Math.round(gain * 1000) / 1000 },
      ok: gain >= 0.02, error: Math.round(gain * 1000) / 1000,
    });
  }

  #queueRadio(an, lapNum) {
    let msgs = (an.radio || []).filter((m) => m.testo);
    // voce essenziale: un solo messaggio a fine giro (quello urgente se c'è, altrimenti il primo)
    if (this.engineer.config?.voiceMode !== 'completo') msgs = [msgs.find((m) => m.urgenza === 'subito') || msgs[0]].filter(Boolean);
    // i messaggi non ancora detti del giro prima vengono sostituiti dai nuovi
    this.queue = this.queue.filter((m) => m.urgent);
    msgs.forEach((m, k) => {
      const item = { lap: lapNum, k, text: capWords(m.testo, RADIO_MAX_WORDS), urgent: m.urgenza === 'subito' };
      if (item.urgent) this.#say(item, lapNum);
      else this.queue.push(item);
    });
  }

  // Nessun modello disponibile: consigli delle regole dell'app (coach ed energia), dichiarandolo
  #fallback(lap, kind, err) {
    this.lastError = { kind: err.kind || 'error', message: err.message, at: this.now() };
    const a = this.coach?.analysis?.(this.player());
    const tip = a && a.lap === lap.lap ? this.coach.tip(a, null) : null;
    const et = this.energy?.tip?.(this.player());
    const text = tip?.text || et?.text;
    if (!text) return;
    this.engineer.announce?.({ question: t('Giro {lap}: regole dell\'app (AI non disponibile)', { lap: lap.lap }), answer: text, category: 'analisi', source: 'coach', by: 'regole' }, { speak: false });
    this.queue.push({ lap: lap.lap, k: 0, text, urgent: false });
  }

  snapshot() {
    return {
      active: this.active(), busy: this.busy, stats: this.stats, lastError: this.lastError ?? null,
      memory: { plan: this.memory.plan, instructions: this.memory.instructions, hypotheses: this.memory.hypotheses },
      queue: this.queue.map((m) => ({ lap: m.lap, text: m.text })),
      last: this.reports.at(-1) ?? null,
      laps: this.reports.map((r) => ({ lap: r.lap, sintesi: r.sintesi, by: r.by })),
    };
  }

  report(lapNum) {
    return this.reports.find((r) => r.lap === lapNum) ?? null;
  }
}

const safe = (fn) => { try { return fn(); } catch { return ''; } };

// Risposta del modello → analisi normalizzata (null se illeggibile). Il contenuto resta quello del modello;
// accetto anche forme diverse (analisi come testo o come oggetto, "risposte" al posto di "analisi").
export function parseAnalysis(text) {
  const m = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try { o = JSON.parse(m[0]); } catch { return null; }
  if (!o || typeof o !== 'object') return null;
  const str = (v) => (typeof v === 'string' ? v.trim() : v == null ? '' : JSON.stringify(v));
  let analisi = o.analisi ?? o.risposte ?? [];
  if (typeof analisi === 'string') analisi = [{ tema: 'Analisi', testo: analisi }];
  else if (!Array.isArray(analisi) && typeof analisi === 'object') analisi = Object.entries(analisi).map(([k, v]) => ({ tema: k, testo: str(v) }));
  analisi = analisi.filter(Boolean).map((x) => (typeof x === 'string' ? { tema: '', testo: x } : { tema: str(x.tema ?? x.titolo ?? x.id ?? ''), testo: str(x.testo ?? x.risposta ?? x.text ?? '') }))
    .filter((x) => x.testo);
  const radio = (Array.isArray(o.radio) ? o.radio : o.radio ? [o.radio] : [])
    .map((r) => (typeof r === 'string' ? { testo: r } : r))
    .filter((r) => r && typeof r.testo === 'string' && r.testo.trim())
    .map((r) => ({ testo: r.testo.replace(/\s+/g, ' ').trim(), urgenza: r.urgenza === 'subito' ? 'subito' : 'rettilineo' }));
  if (!analisi.length && !radio.length && !o.sintesi) return null;
  return {
    sintesi: str(o.sintesi),
    analisi,
    radio,
    strategia: o.strategia && typeof o.strategia === 'object' && o.strategia.decisione ? { decisione: str(o.strategia.decisione), piano: str(o.strategia.piano) } : null,
    memoria: o.memoria && typeof o.memoria === 'object' ? o.memoria : {},
  };
}
