// Stratega AI: le decisioni di strategia le prende il modello (Gemini → Groq), non le regole dell'app.
// Il motore di strategia (strategy.js) fa da calcolatrice: degrado, perdita al pit, piani, rientro, distacchi.
// Il modello ragiona su quei numeri e sulla situazione di gara, decide, sceglie se parlare e spiega il perché.
//
// Quando ragiona:
//   - in gara a ogni giro completato (revisione), in prova ogni 3 giri;
//   - subito, quando il motore segnala un momento decisivo (safety car, rivale ai box, finestra, undercut, pioggia,
//     traffico o ultimo tentativo in qualifica).
// Se il modello non risponde (nessuna chiave, limite gratuito, rete), parla la regola dell'app, dichiarandolo.
//
// Eventi: 'decision' { lap, by, decisione, radio, motivazione, piano, confidenza, parla, trigger, at } · 'change'

import { t as tr } from '../public/js/shared/i18n.js';
import { EventEmitter } from 'node:events';

export const STRATEGIST_PROMPT = `Sei lo stratega di gara e l'ingegnere di pista del pilota nel videogioco F1 25 con la stagione 2026. Ricevi la situazione aggiornata e i calcoli del muretto (degrado per mescola, perdita al pit, piani di sosta, posizione al rientro, distacchi e tendenze, meteo, carburante, energia): sono numeri dal gioco, ma le DECISIONI le prendi tu, come un vero stratega. Puoi scegliere diversamente dal piano calcolato se la situazione lo giustifica (traffico al rientro, safety car, pioggia, gomme che cedono, posizione da difendere), spiegando perché.

Rispondi SOLO con un oggetto JSON:
{"decisione": "box | resta fuori | copri | attacca | difendi | gestisci | spingi | nessun cambio",
 "parla": true o false,
 "radio": "25-30 parole in italiano da dire al pilota via radio (vuoto se parla è false)",
 "motivazione": "2-4 frasi con i numeri che giustificano la decisione",
 "piano": "il piano aggiornato in poche parole, es. 'box giro 18 per medie, poi fino alla fine'",
 "confidenza": numero da 0 a 1}

Indicazioni (decidi tu come usarle):
- "parla": true quando hai qualcosa da dire al pilota adesso; false se preferisci non disturbarlo.
- Hai le tue DECISIONI PRECEDENTI: cambia idea quando lo ritieni giusto e spiega perché.
- Puoi fare calcoli e stime e usare la tua esperienza di strategia in F1; se un numero è una tua stima, dillo.`;

const REVIEW_EVERY = { gara: 1, prove: 3 };
// momenti in cui serve la seconda opinione di un modello diverso (e l'arbitro se non sono d'accordo)
const CRITICAL = new Set(['box', 'sc-box', 'sc', 'weather-box', 'undercut-threat', 'undercut-opp', 'rival-pit', 'rain-plan', 'window']);
const PIT_RUSH_M = 400; // a meno di tanti metri dal traguardo non c'è tempo per la seconda opinione

export const ARBITER_PROMPT = `Sei il capo stratega di un top team di Formula 1 nel videogioco F1 25 (stagione 2026). Due strateghi hanno valutato lo stesso momento di gara e non sono d'accordo. Leggi i dati e le due proposte con le loro motivazioni, verifica quale è coerente con i numeri (perdita al pit, rientro, degrado, distacchi, meteo) e decidi tu.

Rispondi SOLO con lo stesso formato JSON degli strateghi:
{"decisione": "...", "parla": true o false, "radio": "25-30 parole", "motivazione": "2-4 frasi: perché questa proposta e non l'altra, con i numeri", "piano": "...", "confidenza": 0-1}`;

// box o non box: è su questo che due strateghi possono davvero essere in disaccordo
const side = (dec) => (/box|copri|ferm|pit|cover/i.test(dec || '') ? 'box' : 'fuori');
const MIN_GAP_MS = 15000; // tra due revisioni ordinarie (gli eventi passano subito)
const HISTORY = 6;

export class Strategist extends EventEmitter {
  constructor({ engineer, strategy, sessionCtx = null, now = Date.now }) {
    super();
    this.engineer = engineer;
    this.strategy = strategy;
    this.sessionCtx = sessionCtx;
    this.now = now;
    this.reset(null);
    strategy.on('call', (c) => this.trigger({ events: [c] }));
    strategy.on('update', (snap) => this.#onLap(snap));
  }

  reset(uid) {
    this.sessionUID = uid;
    this.busy = false;
    this.pending = null;
    this.history = []; // decisioni prese in questa sessione
    this.last = null;
    this.lastRunAt = 0;
    this.lapsSinceReview = 0;
    this.stats = { requests: 0, failures: 0, fallbacks: 0 };
    this.lastError = null;
  }

  get enabled() {
    return this.engineer.config?.aiStrategy !== false;
  }

  #kind() {
    return this.sessionCtx?.current?.kind ?? 'gara';
  }

  #checkSession() {
    const uid = this.strategy.sessionUID;
    if (uid !== this.sessionUID) this.reset(uid);
  }

  // Fine di un mio giro: revisione periodica
  #onLap(snap) {
    this.#checkSession();
    const every = REVIEW_EVERY[this.#kind()];
    if (!every || !this.enabled) return;
    if (this.engineer.lapAnalyst?.active?.()) return; // la revisione la fa l'analisi del giro
    const a = snap?.analysis;
    if (a?.race && a.lapsLeft <= 0) return;
    if (++this.lapsSinceReview < every) return;
    if (this.now() - this.lastRunAt < MIN_GAP_MS) return;
    this.trigger({ review: true, lap: a?.lap ?? null });
  }

  // Momento da valutare (evento del motore o revisione). Se il modello sta già ragionando, i nuovi eventi
  // si accodano e vengono valutati insieme subito dopo.
  trigger(t) {
    this.#checkSession();
    // voce essenziale: la revisione di ogni giro la fa l'analisi di fine giro; tra un giro e l'altro decide il modello
    // (Claude) solo nei momenti decisivi; le altre chiamate restano a schermo come regole dell'app.
    // A voce, in questa modalità, passano solo le decisioni sui momenti critici (es. box sotto safety car).
    if (this.engineer.config?.voiceMode !== 'completo') {
      const decisive = (t.events || []).filter((c) => c.level === 'crit' || CRITICAL.has(c.key));
      for (const c of (t.events || []).filter((c) => !decisive.includes(c))) this.#ruleCall(c, false, { quiet: true });
      if (!decisive.length || !this.enabled) {
        for (const c of decisive) this.#ruleCall(c, false, { quiet: c.level !== 'crit' });
        return;
      }
      t = { events: decisive };
    }
    if (!this.enabled) {
      for (const c of t.events || []) this.#ruleCall(c, false);
      return;
    }
    if (this.busy) {
      this.pending = this.pending
        ? { events: [...(this.pending.events || []), ...(t.events || [])], review: this.pending.review || t.review }
        : t;
      return;
    }
    this.#run(t);
  }

  async #run(t) {
    this.busy = true;
    this.lastRunAt = this.now();
    this.lapsSinceReview = 0;
    this.emit('change');
    const uid = this.sessionUID;
    const reason = (t.events || []).length
      ? `MOMENTI SEGNALATI DAI CALCOLI:\n${t.events.map((c) => `- ${c.title}${c.detail ? ` (${c.detail})` : ''}`).join('\n')}`
      : `REVISIONE DI FINE GIRO${t.lap ? ` (giro ${t.lap})` : ''}: il piano è ancora quello giusto? C'è qualcosa da dire al pilota?`;
    const prev = this.history.length
      ? this.history.map((h) => `- giro ${h.lap ?? '?'}: ${h.decisione}${h.piano ? ` · piano: ${h.piano}` : ''}${h.parla ? ` · detto: "${h.radio}"` : ''}`).join('\n')
      : 'nessuna';
    let brief = '';
    try { brief = this.engineer.briefing('strategia box pit sosta', { forStrategist: true }); } catch { brief = this.strategy.briefing(); }
    const messages = [
      { role: 'system', content: STRATEGIST_PROMPT },
      { role: 'user', content: `DATI E CALCOLI AGGIORNATI:\n${brief}\n\nTUE DECISIONI PRECEDENTI:\n${prev}\n\n${reason}` },
    ];
    let d = null, by = null, review = null;
    this.stats.requests++;
    const critical = (t.events || []).some((c) => c.level === 'crit' || CRITICAL.has(c.key));
    try {
      const r = await this.engineer.complete(messages, { task: 'decision', priority: 2, json: true });
      d = parseDecision(r.text);
      by = r.by;
      if (!d) throw Object.assign(new Error('Risposta del modello non leggibile'), { kind: 'server' });
      this.lastError = null;
      if (critical) ({ d, by, review } = await this.#crossCheck(d, r, messages, brief, prev, reason));
    } catch (err) {
      this.stats.failures++;
      this.lastError = { kind: err.kind || 'error', message: err.message, at: this.now() };
    }
    if (uid !== this.sessionUID) { this.busy = false; return; } // sessione cambiata nel frattempo
    if (d) {
      const lap = this.strategy.analysis?.()?.lap ?? t.lap ?? null;
      const dec = { ...d, lap, by, trigger: (t.events || []).map((c) => c.title), review: !!t.review, check: review, at: this.now() };
      this.last = dec;
      this.history.push(dec);
      if (this.history.length > HISTORY) this.history.shift();
      const urgent = (t.events || []).some((c) => c.level === 'crit');
      this.engineer.announce({
        question: dec.trigger.length ? tr('Strategia: {what}', { what: dec.trigger.join(', ') }) : tr('Strategia: revisione giro {lap}', { lap: lap ?? '' }).trim(),
        answer: dec.parla ? dec.radio : `(${dec.decisione}, nulla da dire)`,
        detail: [dec.motivazione, dec.piano ? `Piano: ${dec.piano}` : '', review?.note || ''].filter(Boolean).join(' '),
        category: 'strategia', source: 'strategy', by,
      }, { speak: dec.parla && !!dec.radio, urgent, key: 'ai-strategy' });
      this.emit('decision', dec);
    } else {
      // modello non disponibile: parlano le regole dell'app, dichiarandolo
      for (const c of t.events || []) this.#ruleCall(c, true);
    }
    this.busy = false;
    this.emit('change');
    if (this.pending) {
      const next = this.pending;
      this.pending = null;
      this.#run(next);
    }
  }

  // Seconda opinione da un modello diverso, che non vede la prima decisione. Se sono d'accordo (box sì/no),
  // vale la prima; se no decide l'arbitro (il miglior Gemini gratuito) leggendo le due motivazioni.
  async #crossCheck(d1, r1, messages, brief, prev, reason) {
    const rush = this.#pitRush(d1);
    if (rush) return { d: d1, by: r1.by, review: { status: 'senza seconda opinione', note: tr('Decisione urgente: senza seconda opinione.') } };
    let d2 = null, r2 = null;
    try {
      // seconda opinione con il riassunto compatto (Groq: pochi token al minuto)
      const compact = this.strategy.briefing?.() || brief;
      r2 = await this.engineer.complete([messages[0], { role: 'user', content: `DATI E CALCOLI AGGIORNATI:\n${compact}\n\nDECISIONI PRECEDENTI DEL MURETTO:\n${prev}\n\n${reason}` }],
        { task: 'second', priority: 2, json: true, exclude: [r1.backend] });
      d2 = parseDecision(r2.text);
    } catch { /* seconda opinione non disponibile */ }
    if (!d2) return { d: d1, by: r1.by, review: { status: 'non disponibile', note: tr('Seconda opinione non disponibile.') } };
    this.stats.second = (this.stats.second || 0) + 1;
    if (side(d1.decisione) === side(d2.decisione)) {
      return { d: d1, by: r1.by, review: { status: 'confermata', by: r2.by, decisione: d2.decisione, note: tr('Confermata da {by}.', { by: r2.by === 'groq' ? 'Groq' : r2.by }) } };
    }
    // disaccordo: arbitro
    this.stats.disagreements = (this.stats.disagreements || 0) + 1;
    try {
      const r3 = await this.engineer.complete([
        { role: 'system', content: ARBITER_PROMPT },
        { role: 'user', content: `DATI E CALCOLI:\n${brief}\n\n${reason}\n\nPROPOSTA A (${r1.by}): ${JSON.stringify(d1)}\n\nPROPOSTA B (${r2.by}): ${JSON.stringify(d2)}` },
      ], { task: 'arbiter', priority: 2, json: true });
      const d3 = parseDecision(r3.text);
      if (d3) return { d: d3, by: r3.by, review: { status: 'arbitrata', a: d1.decisione, b: d2.decisione, note: tr('Disaccordo ({a} contro {b}): ha deciso l\'arbitro.', { a: d1.decisione, b: d2.decisione }) } };
    } catch { /* arbitro non disponibile */ }
    // arbitro non disponibile: vale la prima decisione, con il dubbio dichiarato e la fiducia ridotta
    return { d: { ...d1, motivazione: `${d1.motivazione} ${tr('Attenzione: l\'altro modello proponeva "{d}".', { d: d2.decisione })}`, confidenza: Math.min(d1.confidenza ?? 0.5, 0.5) }, by: r1.by, review: { status: 'disaccordo', a: d1.decisione, b: d2.decisione, note: tr('Disaccordo non risolto: l\'altro modello proponeva {d}.', { d: d2.decisione }) } };
  }

  // Box proposto quando il pilota è già a ridosso del traguardo (e dell'ingresso pit): non c'è tempo
  #pitRush(d) {
    if (side(d.decisione) !== 'box') return false;
    const st = this.strategy.state;
    const me = st?.header?.playerCarIndex;
    const l = st?.latest?.[2]?.lapData?.[me];
    const len = st?.latest?.[1]?.trackLength;
    return !!(l && len && len - l.lapDistance < PIT_RUSH_M);
  }

  #ruleCall(c, fallback, { quiet = false } = {}) {
    if (fallback) this.stats.fallbacks++;
    this.engineer.announce({
      question: c.title || tr('Strategia'), answer: c.radio,
      detail: [c.detail, quiet ? 'Calcolo del muretto (a schermo).' : fallback ? 'Regola dell\'app: l\'AI non era disponibile.' : 'Regola dell\'app (strategia AI spenta).'].filter(Boolean).join(' '),
      category: 'strategia', source: 'strategy', by: 'regole',
    }, { speak: !quiet, urgent: c.level === 'crit', key: `strategy-${c.key}`, isAlert: c.level !== 'crit' });
  }

  snapshot() {
    return {
      enabled: this.enabled, busy: this.busy, last: this.last,
      // essenziale: tra un giro e l'altro niente modelli (la strategia la decide l'analisi di fine giro)
      mode: this.engineer.config?.voiceMode === 'completo' ? 'completo' : 'essenziale',
      history: this.history.slice(-4).reverse(), stats: this.stats, lastError: this.lastError,
    };
  }
}

// Decisione del modello: JSON, eventualmente dentro un blocco di codice
export function parseDecision(text) {
  const m = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try { o = JSON.parse(m[0]); } catch { return null; }
  if (!o || typeof o.decisione !== 'string') return null;
  const radio = typeof o.radio === 'string' ? o.radio.replace(/\s+/g, ' ').trim() : '';
  const conf = Number(o.confidenza);
  return {
    decisione: o.decisione.trim(),
    parla: (o.parla === true || o.parla === 'true') && !!radio,
    radio,
    motivazione: typeof o.motivazione === 'string' ? o.motivazione.trim() : '',
    piano: typeof o.piano === 'string' ? o.piano.trim() : '',
    confidenza: Number.isFinite(conf) ? Math.max(0, Math.min(1, conf)) : null,
  };
}
