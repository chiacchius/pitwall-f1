// Scelta del modello per ogni compito e gestione delle quote gratuite.
//
// Modelli ("backend"):
//   claude       Claude Sonnet tramite Claude Code (abbonamento, senza chiave): analisi di fine giro e debrief
//   gemini-lite  Gemini Flash-Lite (molte richieste al giorno): domande, decisioni, riserva per l'analisi
//   gemini-best  il miglior Gemini Flash gratuito (poche richieste al giorno): arbitro e debrief
//   groq-big     gpt-oss-120b su Groq: seconda opinione indipendente, riserva per le analisi
//   groq-fast    gpt-oss-20b su Groq: riserva veloce per le domande
//
// Compiti → catena di modelli in ordine di preferenza (vedi CHAINS). Ogni richiesta ha una priorità:
//   0 = analisi in prova, 1 = analisi in qualifica/gara e domande, 2 = decisione critica e debrief.
// Una parte della quota giornaliera resta riservata alle priorità più alte.
// I limiti non sono garantiti da Google/Groq: valori indicativi, aggiornati con le risposte 429.

import fs from 'node:fs';

export const LIMITS = {
  // Claude via Claude Code: usa l'abbonamento (finestre di 5 ore). Valori prudenti; un limite raggiunto mette in pausa.
  claude: { rpd: 400, rpm: 6 },
  'gemini-lite': { rpd: 500, rpm: 15 },
  'gemini-best': { rpd: 20, rpm: 5 },
  'groq-big': { rpd: 1000, rpm: 30, tpm: 8000 },
  'groq-fast': { rpd: 1000, rpm: 30, tpm: 8000 },
};

// quota da lasciare libera per le priorità più alte (frazione della quota giornaliera)
const RESERVE = { 0: 0.3, 1: 0.06, 2: 0 };

export const CHAINS = {
  // analisi di fine giro e debrief: la qualità conta più della velocità → Claude Sonnet per primo
  analysis: [['claude', null], ['gemini-lite', 'high'], ['groq-big', 'medium']],
  question: [['gemini-lite', 'medium'], ['groq-big', 'low'], ['groq-fast', 'low']],
  // momenti decisivi (box, safety car, pioggia, undercut): Claude Sonnet, con Gemini e Groq di riserva
  decision: [['claude', null], ['gemini-lite', 'high'], ['groq-big', 'high']],
  second: [['groq-big', 'high'], ['gemini-best', 'high']],
  arbiter: [['gemini-best', 'high'], ['gemini-lite', 'high']],
  debrief: [['claude', null], ['gemini-best', 'high'], ['gemini-lite', 'high'], ['groq-big', 'high']],
};

// data del giorno di quota: Gemini si azzera a mezzanotte del Pacifico, Groq (e il conteggio di Claude) in UTC
const dayKey = (id, t) => {
  const tz = id.startsWith('gemini') ? 'America/Los_Angeles' : 'UTC';
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t));
};

export class ModelRouter {
  // backends: (id) → { by, baseUrl, apiKey, model, extended } | null (non configurato)
  constructor({ backends, file = null, now = Date.now, limits = LIMITS, chains = () => CHAINS }) {
    this.backends = backends;
    this.chains = chains;
    this.file = file;
    this.now = now;
    this.limits = limits;
    this.state = {}; // id → { day, used, minute: [istanti], pausedUntil, lastError, failures }
    this.#load();
  }

  #load() {
    if (!this.file) return;
    try { this.state = JSON.parse(fs.readFileSync(this.file, 'utf8')).models || {}; } catch { this.state = {}; }
    for (const s of Object.values(this.state)) s.minute = [];
  }

  #save() {
    if (!this.file) return;
    try {
      const out = {};
      for (const [id, s] of Object.entries(this.state)) out[id] = { day: s.day, used: s.used, pausedUntil: s.pausedUntil || 0 };
      fs.writeFileSync(this.file, JSON.stringify({ models: out }, null, 1));
    } catch { /* il conteggio resta in memoria */ }
  }

  #st(id) {
    const t = this.now();
    const day = dayKey(id, t);
    const s = (this.state[id] ??= { day, used: 0, minute: [], pausedUntil: 0, lastError: null, failures: 0 });
    if (s.day !== day) { s.day = day; s.used = 0; s.failures = 0; }
    s.minute = s.minute.filter((x) => t - x < 60000);
    return s;
  }

  // Si può usare il modello per questa priorità?
  available(id, priority = 1) {
    if (!this.backends(id)) return false;
    const lim = this.limits[id] || { rpd: Infinity, rpm: Infinity };
    const s = this.#st(id);
    if (s.pausedUntil > this.now()) return false;
    if (s.minute.length >= lim.rpm) return false;
    const reserve = Number.isFinite(lim.rpd) ? Math.ceil(lim.rpd * (RESERVE[priority] ?? 0)) : 0;
    return s.used < lim.rpd - reserve;
  }

  // Modelli da provare, in ordine, per un compito
  plan(task, { priority = 1, exclude = [] } = {}) {
    const all = this.chains();
    const chain = all[task] || all.question || [];
    const out = [];
    for (const [id, effort] of chain) {
      if (exclude.includes(id) || !this.available(id, priority)) continue;
      const b = this.backends(id);
      out.push({ id, effort, ...b });
    }
    return out;
  }

  // Esito di una richiesta (da chiamare sempre, anche in caso di errore)
  record(id, { ok, err = null } = {}) {
    const s = this.#st(id);
    const t = this.now();
    s.used++;
    s.minute.push(t);
    if (ok) { s.failures = 0; s.lastError = null; }
    else if (err) {
      s.failures++;
      s.lastError = { kind: err.kind || 'error', message: err.message, at: t };
      if (err.kind === 'rate') {
        // limite al minuto (pausa breve) o giornaliero (se insiste, pausa lunga)
        // Gemini di solito risponde 429 per il limite giornaliero; Claude per la finestra di 5 ore: pause più lunghe
        const base = id === 'claude' ? 30 * 60e3 : id.startsWith('gemini') ? 10 * 60e3 : 60e3;
        const pause = err.retryAfter ? err.retryAfter * 1000 : s.failures >= 3 ? 30 * 60e3 : base;
        s.pausedUntil = t + pause;
      } else if (err.kind === 'auth') s.pausedUntil = t + 60 * 60e3;
      else if (err.kind === 'nokey') s.pausedUntil = 0;
      else s.pausedUntil = t + 30e3; // errore di rete o del servizio: riprova tra poco
    }
    this.#save();
  }

  // Chiamata con la catena di riserve. fn(backend) esegue la richiesta e può lanciare un errore.
  async run(task, fn, { priority = 1, exclude = [] } = {}) {
    const plan = this.plan(task, { priority, exclude });
    let lastErr = null;
    for (const b of plan) {
      try {
        const r = await fn(b);
        this.record(b.id, { ok: true });
        return { ...r, by: b.by, backend: b.id, model: b.model };
      } catch (err) {
        this.record(b.id, { ok: false, err });
        lastErr = err;
      }
    }
    throw lastErr || Object.assign(new Error('Nessun modello disponibile (chiavi mancanti o limiti gratuiti esauriti)'), { kind: 'nokey' });
  }

  lastError(id) {
    return this.state[id]?.lastError ?? null;
  }

  clearPause(prefix) {
    for (const [id, s] of Object.entries(this.state)) if (id.startsWith(prefix)) { s.pausedUntil = 0; s.failures = 0; s.lastError = null; }
    this.#save();
  }

  pausedUntil(id) {
    const s = this.#st(id);
    return s.pausedUntil > this.now() ? s.pausedUntil : null;
  }

  snapshot() {
    const out = {};
    for (const id of Object.keys(this.limits)) {
      const b = this.backends(id);
      const s = this.#st(id);
      const lim = this.limits[id];
      out[id] = {
        configured: !!b, model: b?.model ?? null, used: s.used, limit: Number.isFinite(lim.rpd) ? lim.rpd : null,
        pausedUntil: s.pausedUntil > this.now() ? s.pausedUntil : null, lastError: s.lastError,
      };
    }
    return out;
  }
}

// Il miglior Gemini Flash (non Lite) tra quelli disponibili per la chiave: versione più alta
export function pickBestFlash(ids) {
  const ver = (id) => (id.match(/gemini-(\d+(?:\.\d+)?)/) || [])[1];
  const flash = ids.filter((id) => /^gemini-\d+(\.\d+)?-flash$/.test(id));
  flash.sort((a, b) => Number(ver(b)) - Number(ver(a)));
  return flash[0] || null;
}
