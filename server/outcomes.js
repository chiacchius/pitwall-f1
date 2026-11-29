// Esiti delle previsioni, misurati sui dati del gioco nei giri successivi: il "ground truth" dell'ingegnere.
//   degrado     tempo sul giro previsto dal modello delle gomme contro quello reale (giro dopo giro)
//   rientro     posizione prevista al rientro dai box contro quella reale all'uscita della pit lane
//   istruzione  (da lap-analyst.js) tempo in curva prima e dopo un'istruzione di guida
//   strategia   (da strategist.js) decisione presa, con la seconda opinione; esito: sosta fatta o no nei 2 giri dopo
// Evento 'outcome' { type, sessionUID, lap, source, predicted, outcome, ok, error } · stats per la pagina Dati

import { EventEmitter } from 'node:events';
import * as D from '../public/js/shared/derive.js';
import { FUEL_S_PER_KG } from './strategy.js';

const DEG_OK_S = 0.3; // previsione del tempo sul giro "giusta" se entro 3 decimi
const REJOIN_OK = 1; // posizione al rientro "giusta" se entro una posizione

export class OutcomeTracker extends EventEmitter {
  constructor({ state, strategy, lapAnalyst = null, strategist = null, now = Date.now }) {
    super();
    this.state = state;
    this.strategy = strategy;
    this.now = now;
    this.#reset(null);
    strategy.on('update', () => this.#onPlayerLap());
    lapAnalyst?.on('outcome', (o) => this.#emit(o));
    strategist?.on('decision', (d) => this.#onDecision(d));
  }

  #reset(uid) {
    this.sessionUID = uid;
    this.prediction = null; // tempo previsto per il prossimo giro
    this.pit = null; // sosta in corso: { lap, predicted }
    this.pitSeen = 0;
    this.decisions = []; // decisioni di box in attesa di esito
    this.stats = {};
  }

  #data() {
    const s = this.state;
    return { p: s.latest, histories: s.histories, header: s.header };
  }

  onPacket(pkt) {
    const uid = pkt.header.sessionUID;
    if (uid === '0') return;
    if (uid !== this.sessionUID) this.#reset(uid);
    if (pkt.id === 2) this.#pitWatch();
  }

  // ---------------------------------------------------------------- degrado
  #onPlayerLap() {
    const me = D.playerIdx(this.#data());
    const laps = this.strategy.cars?.[me]?.laps || [];
    const last = laps.at(-1);
    // esito della previsione fatta alla fine del giro precedente
    if (this.prediction && last && last.lap === this.prediction.lap) {
      const p = this.prediction;
      this.prediction = null;
      if (!last.pit && !last.sc && last.valid !== false) {
        const err = last.t - p.t;
        this.#emit({ type: 'degrado', lap: last.lap, source: p.source, predicted: { t: round3(p.t), compound: p.compound, age: p.age, deg: p.deg }, outcome: { t: round3(last.t) }, ok: Math.abs(err) <= DEG_OK_S, error: round3(err) });
      }
    }
    // previsione per il prossimo giro: passo a gomma nuova + degrado × età + benzina
    const a = this.strategy.analysis?.(me);
    const m = a?.models?.[a.cur?.compound];
    const st = D.statusOf(this.#data(), me);
    if (!a?.race || !m || m.base == null || !st || !last) return;
    const age = st.tyresAgeLaps;
    const fuel = st.fuelInTank ?? 0;
    this.prediction = { lap: last.lap + 1, t: m.base + m.deg * age + fuel * FUEL_S_PER_KG, compound: a.cur.compound, age, deg: m.deg, source: `modello gomme (${m.degFrom})` };
  }

  // ---------------------------------------------------------------- rientro dai box
  #pitWatch() {
    const d = this.#data();
    const me = D.playerIdx(d);
    const l = D.lapOf(d, me);
    if (!l) return;
    const was = this.pitSeen;
    this.pitSeen = l.pitStatus;
    if (l.pitStatus && !was && D.isRace(d)) {
      // ingresso in pit lane: la previsione è quella del motore con i distacchi di adesso
      const a = this.strategy.analysis?.(me);
      const rj = this.strategy.rejoin?.(me, a?.pitLoss?.s ?? 22);
      this.pit = rj ? { lap: l.currentLapNum, predicted: { position: rj.position, loss: rj.loss, ahead: rj.ahead?.name ?? null } } : null;
    }
    if (!l.pitStatus && was && this.pit) {
      const p = this.pit;
      this.pit = null;
      const err = l.carPosition - p.predicted.position;
      this.#emit({ type: 'rientro', lap: p.lap, source: 'motore di strategia', predicted: p.predicted, outcome: { position: l.carPosition }, ok: Math.abs(err) <= REJOIN_OK, error: err });
      // decisioni di box in attesa: la sosta c'è stata
      this.#settleDecisions(l.currentLapNum, true);
    }
    if (this.decisions.length && l.currentLapNum > this.decisions[0].lap + 2) this.#settleDecisions(l.currentLapNum, false);
  }

  // ---------------------------------------------------------------- decisioni dello stratega
  #onDecision(dec) {
    const box = /box|copri|ferm/i.test(dec.decisione || '');
    const rec = {
      type: 'strategia', lap: dec.lap, source: dec.by + (dec.check?.status ? ` (${dec.check.status})` : ''),
      predicted: { decisione: dec.decisione, piano: dec.piano, confidenza: dec.confidenza, check: dec.check ?? null, trigger: dec.trigger },
    };
    if (box) this.decisions.push({ ...rec, lap: dec.lap ?? 0 });
    else this.#emit({ ...rec, outcome: null, ok: null, error: null });
  }

  // "box" deciso: la sosta è stata fatta entro 2 giri? (seguita dal pilota, non un giudizio sulla bontà)
  #settleDecisions(lapNow, pitted) {
    for (const d of this.decisions.splice(0)) this.#emit({ ...d, outcome: { pitted, lap: lapNow }, ok: null, error: null });
  }

  #emit(o) {
    const out = { sessionUID: this.sessionUID, at: this.now(), ...o };
    if (out.ok != null) {
      const s = (this.stats[out.type] ??= { n: 0, ok: 0, absErr: 0 });
      s.n++;
      if (out.ok) s.ok++;
      if (Number.isFinite(out.error)) s.absErr += Math.abs(out.error);
    }
    this.emit('outcome', out);
  }

  snapshot() {
    return Object.fromEntries(Object.entries(this.stats).map(([k, s]) => [k, { n: s.n, okPct: s.n ? Math.round((s.ok / s.n) * 100) : null, meanAbsError: s.n ? round3(s.absErr / s.n) : null }]));
  }
}

const round3 = (v) => Math.round(v * 1000) / 1000;
