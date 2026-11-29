// Motore di strategia: modello di degrado delle gomme per mescola, perdita al pit misurata, tendenza dei distacchi,
// undercut/overcut, piano di soste ottimale con finestra, posizione al rientro, carburante, pioggia e qualifica.
// Tutto viene dai dati del gioco: giri di tutte le vetture (LapTracer), Lap Data, Session, Tyre Sets.
//
// Eventi:
//   'call'   { key, level: 'crit'|'warn'|'info', title, radio, detail, lap }   momento decisivo da dire a voce
//   'update' snapshot del mio pilota (al massimo una volta al giro, e alle chiamate)

import { EventEmitter } from 'node:events';
import * as D from '../public/js/shared/derive.js';
import { compound, isRaceSession, isQualiSession } from '../public/js/shared/constants.js';
import { surname } from '../public/js/format.js';
import { t } from '../public/js/shared/i18n.js';

const tr = t;

// Cognome leggibile (il gioco li manda spesso in maiuscolo)
const nice = (n) => (n === n.toUpperCase() ? n.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()) : n);
const surnameOf = (d, i) => nice(surname(D.driverName(d, i)));

export const FUEL_S_PER_KG = 0.03; // ogni kg di benzina costa ~3 centesimi al giro
export const DEFAULT_PIT_LOSS_S = 22;
const SC_PIT_FACTOR = 0.5; // sotto safety car / VSC la sosta costa circa metà
const WARMUP_S = 0.8; // giro di uscita: gomme fredde
const CLIFF_S = 0.25; // oltre la vita utile: ogni giro in più costa 0,25 s in più del precedente
const SLICKS = new Set([16, 17, 18]);
const WETS = new Set([7, 8]);
// Valori di partenza quando non ci sono ancora dati (s/giro di degrado, s di differenza dalla media, giri di vita)
const PRIOR = {
  16: { deg: 0.085, offset: -0.45, life: 15 },
  17: { deg: 0.055, offset: 0, life: 24 },
  18: { deg: 0.035, offset: 0.45, life: 34 },
  7: { deg: 0.05, offset: 4, life: 30 },
  8: { deg: 0.04, offset: 7, life: 40 },
};
const prior = (c) => PRIOR[c] || PRIOR[17];
const cname = (c) => compound(c).name.toLowerCase().replace('medium', 'medie').replace('soft', 'soft').replace('hard', 'dure');
// mescola detta alla radio, nella lingua dell'interfaccia
const cnameT = (c) => t(cname(c));
// fonte del dato del modello gomme, nella lingua dell'interfaccia ("altre vetture (3)")
const fromT = (f) => {
  const m = /^altre vetture \((\d+)\)$/.exec(f ?? '');
  return m ? t('altre vetture ({n})', { n: m[1] }) : f && t(f);
};
const r1 = (v) => Math.round(v * 10) / 10;
const r2 = (v) => Math.round(v * 100) / 100;
const r3 = (v) => Math.round(v * 1000) / 1000;
const median = (a) => {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

// Regressione con intercetta diversa per ogni stint (stessa pendenza): degrado al netto del passo della vettura
export function pooledSlope(groups) {
  let num = 0, den = 0, n = 0;
  for (const g of groups) {
    if (g.length < 3) continue;
    const mx = g.reduce((s, p) => s + p.x, 0) / g.length;
    const my = g.reduce((s, p) => s + p.y, 0) / g.length;
    for (const p of g) { num += (p.x - mx) * (p.y - my); den += (p.x - mx) ** 2; n++; }
  }
  return den > 0 ? { slope: num / den, n } : { slope: null, n: 0 };
}

// Pendenza semplice (per la tendenza dei distacchi)
export function slope(ys) {
  const n = ys.length;
  if (n < 2) return null;
  const mx = (n - 1) / 2, my = ys.reduce((a, b) => a + b, 0) / n;
  let num = 0, den = 0;
  ys.forEach((y, x) => { num += (x - mx) * (y - my); den += (x - mx) ** 2; });
  return num / den;
}

// Tempo di uno stint in forma chiusa: n giri con la mescola che parte da età a0
export function stintTime({ base, deg, life }, a0, n) {
  if (n <= 0) return 0;
  let t = n * base + deg * (a0 * n + (n * (n - 1)) / 2);
  const firstOver = Math.max(a0, life); // primo giro oltre la vita utile
  const m = a0 + n - firstOver; // giri oltre la vita utile
  if (m > 0) t += CLIFF_S * (m * (m + 1)) / 2;
  return t;
}

// Piano di soste ottimale. models: { [compound]: { base, deg, life } } (base = s/giro a gomma nuova, al netto benzina)
// cur: { compound, age }, laps: giri ancora da fare compreso quello in corso,
// need2: serve ancora una mescola diversa (regola delle due mescole da asciutto)
export function planStops({ models, cur, laps, pitLoss, available, need2, maxStops = 2 }) {
  const comps = available.filter((c) => models[c]);
  const plans = [];
  const curM = models[cur.compound];
  if (!curM || laps <= 0) return { best: null, plans: [] };
  const ok = (seq) => !need2 || seq.some((c) => c !== cur.compound && SLICKS.has(c));
  if (ok([])) plans.push({ stops: [], total: stintTime(curM, cur.age, laps) });
  // 1 sosta: alla fine del giro k (0 = questo giro), poi n2 giri
  for (let k = 0; k < laps - 1; k++) {
    const t1 = stintTime(curM, cur.age, k + 1);
    for (const c2 of comps) {
      if (!ok([c2])) continue;
      const t = t1 + pitLoss + WARMUP_S + stintTime(models[c2], 0, laps - k - 1);
      plans.push({ stops: [{ k, compound: c2 }], total: t });
    }
  }
  if (maxStops >= 2 && laps >= 6) {
    for (let k1 = 0; k1 < laps - 2; k1++) {
      const t1 = stintTime(curM, cur.age, k1 + 1);
      for (let k2 = k1 + 2; k2 < laps - 1; k2++) {
        for (const c2 of comps) {
          const t2 = stintTime(models[c2], 0, k2 - k1);
          for (const c3 of comps) {
            if (!ok([c2, c3])) continue;
            const t = t1 + t2 + stintTime(models[c3], 0, laps - k2 - 1) + 2 * (pitLoss + WARMUP_S);
            plans.push({ stops: [{ k: k1, compound: c2 }, { k: k2, compound: c3 }], total: t });
          }
        }
      }
    }
  }
  plans.sort((a, b) => a.total - b.total);
  const best = plans[0] || null;
  // migliore per numero di soste (per confrontare 1 contro 2 soste)
  const byStops = {};
  for (const p of plans) if (!byStops[p.stops.length]) byStops[p.stops.length] = p;
  // finestra: soste singole con la stessa mescola del piano migliore entro 1 s dal tempo migliore
  let window = null;
  if (best?.stops.length) {
    const c = best.stops[0].compound, n = best.stops.length;
    const near = plans.filter((p) => p.stops.length === n && p.stops[0].compound === c && p.total <= best.total + 1.0).map((p) => p.stops[0].k);
    window = { from: Math.min(...near), to: Math.max(...near), compound: c };
  }
  return { best, byStops, window };
}

export class StrategyEngine extends EventEmitter {
  constructor({ state, tracer, sessionCtx = null }) {
    super();
    this.state = state;
    this.sessionCtx = sessionCtx;
    this.#reset(null);
    tracer.on('lap', (lap) => this.#onLap(lap));
  }

  #reset(uid) {
    this.sessionUID = uid;
    this.cars = {}; // car → { laps: [...] }
    this.gapLog = []; // a ogni mio giro: distacchi da chi è davanti e dietro
    this.scLaps = {}; // car → Set dei giri con safety car / VSC
    this.lastSC = 0;
    this.pitSeen = {}; // car → pitStatus precedente (per riconoscere le soste degli avversari)
    this.called = new Map(); // chiave → giro (o istante) dell'ultima chiamata
    this.calls = [];
    this.cache = null;
    this.quali = { lastTraffic: -1 };
  }

  player() {
    return D.playerIdx(this.#data());
  }

  #data() {
    const s = this.state;
    return { p: s.latest, histories: s.histories, header: s.header, events: s.events, tyreSets: s.tyreSets };
  }

  #car(i) {
    return (this.cars[i] ??= { laps: [] });
  }

  // ---------------------------------------------------------------- ingresso dati
  // Da chiamare per ogni pacchetto, dopo state.ingest
  onPacket(pkt) {
    const uid = pkt.header.sessionUID;
    if (uid === '0') return;
    if (uid !== this.sessionUID) this.#reset(uid);
    if (pkt.id === 1) this.#onSession(pkt.data);
    else if (pkt.id === 2) this.#onLapData(pkt.data.lapData);
  }

  #onSession(sess) {
    const sc = sess.safetyCarStatus === 1 || sess.safetyCarStatus === 2;
    const laps = this.state.latest[2]?.lapData;
    if (sc && laps) {
      laps.forEach((l, i) => { if (l.resultStatus >= 2) (this.scLaps[i] ??= new Set()).add(l.currentLapNum); });
    }
    // safety car appena entrata: momento ideale per la sosta?
    if (sc && !this.lastSC) this.#onSafetyCar(sess.safetyCarStatus);
    this.lastSC = sc ? sess.safetyCarStatus : 0;
    const now = Date.now();
    if (now - (this.lastSlowTick || 0) > 1000) {
      this.lastSlowTick = now;
      this.#tickQuali(sess);
    }
  }

  #onLapData(laps) {
    const me = this.player();
    laps.forEach((l, i) => {
      const was = this.pitSeen[i] ?? 0;
      this.pitSeen[i] = l.pitStatus;
      if (l.pitStatus && !was && i !== me && l.resultStatus === 2) this.#onRivalPit(i, l);
    });
  }

  #onLap(e) {
    if (e.sessionUID !== this.sessionUID || !(e.time > 0)) return;
    const c = this.#car(e.car);
    const sc = this.scLaps[e.car]?.has(e.lap) || false;
    c.laps.push({
      lap: e.lap, t: e.time / 1000, valid: e.valid, pit: e.pit, sc, flying: e.flying,
      compound: e.start?.compound ?? e.end?.compound ?? null, age: e.start?.tyreAge ?? null,
      fuel: e.start?.fuel ?? null, fuelUsed: e.start && e.end ? e.start.fuel - e.end.fuel : null,
      at: this.state.latest[1]?.sessionDuration ? this.state.latest[1].sessionDuration - this.state.latest[1].sessionTimeLeft : null,
    });
    this.cache = null;
    if (e.car === this.player()) {
      this.#logGaps(e.lap);
      this.#raceCalls(e.lap);
      this.emit('update', this.snapshot());
    }
  }

  // ---------------------------------------------------------------- modello delle gomme
  // Giri utili per il modello: niente box, safety car, primo giro, giri anomali (traffico, errori)
  cleanLaps(car) {
    const laps = this.cars[car]?.laps || [];
    const base = laps.filter((l) => !l.pit && !l.sc && l.lap > 1 && l.compound != null && l.age != null);
    const med = median(base.map((l) => l.t));
    if (!med) return [];
    return base.filter((l) => l.t < med * 1.04 && l.t > med * 0.95);
  }

  // Tempo al netto della benzina (come se il serbatoio fosse vuoto)
  #tc(l) {
    return l.t - (l.fuel != null ? l.fuel * FUEL_S_PER_KG : 0);
  }

  // Stint di una vettura: giri puliti consecutivi con la stessa mescola
  #stints(car) {
    const out = [];
    let cur = null;
    for (const l of this.cleanLaps(car)) {
      if (!cur || cur.compound !== l.compound || l.age < cur.lastAge) { cur = { compound: l.compound, laps: [] }; out.push(cur); }
      cur.laps.push(l);
      cur.lastAge = l.age;
    }
    return out;
  }

  // Degrado per mescola: prima i miei giri, poi quelli di tutti, poi i valori di partenza
  models(me = this.player()) {
    if (this.cache?.me === me) return this.cache.models;
    const all = {}, mine = {};
    for (const car of Object.keys(this.cars).map(Number)) {
      for (const s of this.#stints(car)) {
        const pts = s.laps.map((l) => ({ x: l.age, y: this.#tc(l) }));
        (all[s.compound] ??= []).push(pts);
        if (car === me) (mine[s.compound] ??= []).push(pts);
      }
    }
    const sets = this.state.tyreSets?.[me]?.tyreSetData || [];
    const lifeOf = (c) => {
      const lives = sets.filter((s) => s.visualTyreCompound === c && !s.fitted && s.usableLife > 0).map((s) => s.usableLife);
      return lives.length ? Math.max(...lives) : prior(c).life;
    };
    // le tre mescole da asciutto ci sono sempre (con i valori di partenza finché mancano i dati)
    const comps = new Set([...SLICKS, ...Object.keys(all).map(Number), ...sets.filter((s) => s.available).map((s) => s.visualTyreCompound)]);
    const myCur = D.statusOf(this.#data(), me)?.visualTyreCompound;
    if (myCur != null) comps.add(myCur);
    const out = {};
    for (const c of comps) {
      const own = pooledSlope(mine[c] || []);
      const pool = pooledSlope(all[c] || []);
      let deg = prior(c).deg, src = 'stima';
      if (own.n >= 5 && own.slope != null) { deg = own.slope; src = 'miei giri'; }
      else if (pool.n >= 6 && pool.slope != null) { deg = pool.slope; src = 'tutti'; }
      deg = Math.max(0, Math.min(0.6, deg));
      out[c] = { compound: c, deg: r3(deg), degFrom: src, life: lifeOf(c), laps: own.n, lapsAll: pool.n };
    }
    // passo a gomma nuova (base): dai miei giri; per le mescole che non ho usato, differenza misurata sugli altri
    const myBase = this.#baseOf(me, out);
    // nessun mio giro pulito ancora (inizio gara): passo mediano del gruppo per ogni mescola
    if (!Object.keys(myBase).length) {
      const field = {};
      for (const car of Object.keys(this.cars).map(Number)) {
        for (const [c, b] of Object.entries(this.#baseOf(car, out))) (field[c] ??= []).push(b);
      }
      for (const [c, v] of Object.entries(field)) {
        myBase[c] = median(v);
        out[c].fieldBase = true;
      }
    }
    const ref = Object.keys(myBase).map(Number)[0];
    for (const c of Object.keys(out).map(Number)) {
      if (myBase[c] != null) { out[c].base = r3(myBase[c]); out[c].baseFrom = out[c].fieldBase ? 'passo del gruppo' : 'miei giri'; delete out[c].fieldBase; continue; }
      if (ref == null) continue;
      const off = this.#compoundOffset(c, ref, out, sets);
      out[c].base = r3(myBase[ref] + off.s);
      out[c].baseFrom = off.from;
    }
    this.cache = { me, models: out };
    return out;
  }

  #baseOf(car, models) {
    const sums = {};
    for (const s of this.#stints(car)) {
      const m = models[s.compound];
      if (!m) continue;
      for (const l of s.laps) (sums[s.compound] ??= []).push(this.#tc(l) - m.deg * l.age);
    }
    const out = {};
    for (const [c, v] of Object.entries(sums)) out[c] = median(v);
    return out;
  }

  // Differenza di passo tra la mescola c e quella di riferimento: dalle vetture che hanno usato entrambe,
  // poi dai tempi stimati dal gioco per i treni di gomme, poi dai valori di partenza
  #compoundOffset(c, ref, models, sets) {
    const diffs = [];
    for (const car of Object.keys(this.cars).map(Number)) {
      const b = this.#baseOf(car, models);
      if (b[c] != null && b[ref] != null) diffs.push(b[c] - b[ref]);
    }
    if (diffs.length >= 2) return { s: median(diffs), from: `altre vetture (${diffs.length})` };
    const newSet = (cc) => {
      const v = sets.filter((s) => s.visualTyreCompound === cc && !s.fitted && s.available).map((s) => s.lapDeltaTime);
      return v.length ? Math.min(...v) / 1000 : null;
    };
    const a = newSet(c), b = newSet(ref);
    if (a != null && b != null) return { s: a - b, from: 'stima del gioco' };
    return { s: prior(c).offset - prior(ref).offset, from: 'stima' };
  }

  // ---------------------------------------------------------------- perdita al pit
  // (giro di ingresso + giro di uscita) − 2 × passo della vettura in quel momento, per tutte le soste viste
  pitLoss() {
    const losses = [];
    for (const car of Object.keys(this.cars).map(Number)) {
      const laps = this.cars[car].laps;
      const clean = this.cleanLaps(car);
      for (let k = 0; k + 1 < laps.length; k++) {
        const a = laps[k], b = laps[k + 1];
        if (!a.pit || !b.pit || b.lap !== a.lap + 1 || a.sc || b.sc) continue;
        if (k > 0 && laps[k - 1].pit && laps[k - 1].lap === a.lap - 1) continue; // già contata
        const near = clean.filter((l) => Math.abs(l.lap - a.lap) <= 6).map((l) => l.t);
        const ref = median(near);
        if (!ref) continue;
        const loss = a.t + b.t - 2 * ref;
        if (loss > 8 && loss < 60) losses.push(loss);
      }
    }
    const m = median(losses);
    return m ? { s: r1(m), n: losses.length, from: 'misurata' } : { s: DEFAULT_PIT_LOSS_S, n: 0, from: 'stima' };
  }

  // ---------------------------------------------------------------- distacchi
  #neighbours(d, me) {
    const cars = D.activeCars(d);
    const k = cars.indexOf(me);
    return { cars, ahead: k > 0 ? cars[k - 1] : null, behind: k >= 0 && k < cars.length - 1 ? cars[k + 1] : null };
  }

  #logGaps(lap) {
    const d = this.#data();
    const me = this.player();
    const l = D.lapOf(d, me);
    if (!l || !D.isRace(d)) return;
    const { ahead, behind } = this.#neighbours(d, me);
    const sc = !!D.sessionOf(d)?.safetyCarStatus;
    this.gapLog.push({
      lap, sc,
      ahead: ahead != null ? { car: ahead, gap: l.deltaToCarInFrontInMS / 1000, pit: !!D.lapOf(d, ahead).pitStatus } : null,
      behind: behind != null ? { car: behind, gap: D.lapOf(d, behind).deltaToCarInFrontInMS / 1000, pit: !!D.lapOf(d, behind).pitStatus } : null,
    });
    if (this.gapLog.length > 80) this.gapLog.shift();
  }

  // Tendenza del distacco con la stessa vettura negli ultimi giri (s/giro, >0 = il distacco cresce)
  trend(side) {
    const out = [];
    for (let k = this.gapLog.length - 1; k >= 0 && out.length < 5; k--) {
      const g = this.gapLog[k];
      const x = g[side];
      if (!x || g.sc || x.pit) break;
      if (out.length && x.car !== out[0].car) break;
      out.unshift(x);
    }
    if (out.length < 3) return null;
    const s = slope(out.map((x) => x.gap));
    return { car: out[0].car, perLap: r2(s), laps: out.length };
  }

  // ---------------------------------------------------------------- analisi di gara
  analysis(me = this.player()) {
    const d = this.#data();
    const sess = D.sessionOf(d);
    const l = D.lapOf(d, me);
    const st = D.statusOf(d, me);
    if (!sess || !l || !st) return null;
    const race = isRaceSession(sess.sessionType);
    const models = this.models(me);
    const pit = this.pitLoss();
    const cur = { compound: st.visualTyreCompound, age: st.tyresAgeLaps };
    const lapsLeft = race && sess.totalLaps ? Math.max(0, sess.totalLaps - l.currentLapNum + 1) : 0;
    const out = { race, lap: l.currentLapNum, lapsLeft, cur, models, pitLoss: pit, fuel: this.#fuel(me, st, lapsLeft) };
    // gomma attuale: giri rimasti prima della fine della vita utile o del 70% di usura
    const m = models[cur.compound];
    const wear = D.damageOf(d, me)?.tyresWear;
    const maxWear = wear ? Math.max(...wear) : null;
    const wearRate = maxWear != null && cur.age > 0 ? maxWear / cur.age : null;
    out.tyre = {
      compound: cur.compound, age: cur.age, wear: maxWear != null ? Math.round(maxWear) : null, life: m?.life ?? null,
      lapsToLife: m ? m.life - cur.age : null,
      lapsTo70: wearRate > 0 ? Math.max(0, Math.floor((70 - maxWear) / wearRate)) : null,
      deg: m?.deg ?? null,
    };
    if (!race) {
      out.longRuns = this.longRuns(me);
      return out;
    }
    // ---- piano di soste
    const h = d.histories?.[me];
    const used = new Set((h?.tyreStintsHistoryData || []).slice(0, h?.numTyreStints || 0).map((s) => s.tyreVisualCompound));
    used.add(cur.compound);
    const dryUsed = [...used].filter((c) => SLICKS.has(c));
    const wetRace = WETS.has(cur.compound) || (sess.weather >= 3);
    const need2 = !wetRace && dryUsed.length < 2;
    const sets = d.tyreSets?.[me]?.tyreSetData || [];
    const available = [...new Set(sets.filter((s) => s.available && !s.fitted && (wetRace ? true : SLICKS.has(s.visualTyreCompound))).map((s) => s.visualTyreCompound))];
    const avail = available.length ? available : wetRace ? [cur.compound] : [16, 17, 18];
    const scFactor = sess.safetyCarStatus === 1 || sess.safetyCarStatus === 2 ? SC_PIT_FACTOR : 1;
    if (lapsLeft > 0 && m?.base != null) {
      const plan = planStops({ models, cur, laps: lapsLeft, pitLoss: pit.s * scFactor, available: avail, need2 });
      const toLap = (k) => l.currentLapNum + k;
      const fmt = (p) => p && { stops: p.stops.map((s) => ({ lap: toLap(s.k), compound: s.compound })), total: r1(p.total) };
      out.plan = {
        best: fmt(plan.best),
        oneStop: fmt(plan.byStops?.[1]), twoStop: fmt(plan.byStops?.[2]), noStop: fmt(plan.byStops?.[0]),
        window: plan.window ? { from: toLap(plan.window.from), to: toLap(plan.window.to), compound: plan.window.compound } : null,
        need2, gameWindow: sess.pitStopWindowIdealLap ? { ideal: sess.pitStopWindowIdealLap, latest: sess.pitStopWindowLatestLap, rejoin: sess.pitStopRejoinPosition } : null,
      };
    }
    // ---- dove rientro se mi fermo adesso
    out.rejoin = out.lapsLeft > 1 ? this.rejoin(me, pit.s * scFactor) : null;
    // ---- distacchi, undercut e overcut
    const { ahead, behind } = this.#neighbours(d, me);
    const next = out.plan?.best?.stops[0]?.compound ?? avail[0];
    const freshLap = (c) => (models[c]?.base ?? m?.base ?? 0);
    const myNextLap = m?.base != null ? m.base + m.deg * (cur.age + 1) : null;
    const rival = (i, side) => {
      if (i == null) return null;
      const rl = D.lapOf(d, i), rs = D.statusOf(d, i);
      const gap = side === 'ahead' ? l.deltaToCarInFrontInMS / 1000 : rl.deltaToCarInFrontInMS / 1000;
      const tr = this.trend(side);
      const info = { car: i, name: surnameOf(d, i), gap: r1(gap), compound: rs?.visualTyreCompound ?? null, age: rs?.tyresAgeLaps ?? null, stops: rl.numPitStops, inPit: !!rl.pitStatus };
      if (tr && tr.car === i) {
        info.trend = tr.perLap; // s/giro: >0 il distacco cresce
        const closing = -tr.perLap;
        if (closing > 0.05 && gap > 1) info.lapsTo1s = Math.ceil((gap - 1) / closing);
      }
      // fresh-tyre gain: un giro di gomme nuove contro le sue usate (o le mie usate contro le sue nuove)
      const rm = models[rs?.visualTyreCompound];
      const theirNext = rm?.base != null ? rm.base + rm.deg * ((rs?.tyresAgeLaps ?? 0) + 1) : null;
      if (side === 'ahead' && theirNext != null && m?.base != null && lapsLeft > 3) {
        info.undercutGain = r1(theirNext - (freshLap(next) + WARMUP_S));
        info.undercutWorks = info.undercutGain > gap + 0.3;
      }
      if (side === 'behind' && myNextLap != null && lapsLeft > 3) {
        info.undercutGain = r1(myNextLap - (freshLap(next) + WARMUP_S));
        info.undercutThreat = info.undercutGain > gap - 0.3 && !info.inPit;
      }
      return info;
    };
    out.ahead = rival(ahead, 'ahead');
    out.behind = rival(behind, 'behind');
    out.weather = this.#weather(sess, me);
    return out;
  }

  // Posizione al rientro se mi fermo adesso (distacchi dal leader + perdita al pit)
  rejoin(me, loss) {
    const d = this.#data();
    const cars = D.activeCars(d);
    const l = D.lapOf(d, me);
    if (!l || cars.length < 2) return null;
    const lead = (i) => D.lapOf(d, i).deltaToRaceLeaderInMS / 1000;
    const after = lead(me) + loss;
    const others = cars.filter((i) => i !== me && D.lapOf(d, i).resultStatus === 2).map((i) => ({ i, g: lead(i) }));
    const before = others.filter((o) => o.g < after).sort((a, b) => b.g - a.g);
    const behind = others.filter((o) => o.g >= after).sort((a, b) => a.g - b.g);
    const name = (i) => surnameOf(d, i);
    return {
      position: before.length + 1, loss: r1(loss),
      ahead: before[0] ? { car: before[0].i, name: name(before[0].i), gap: r1(after - before[0].g) } : null,
      behind: behind[0] ? { car: behind[0].i, name: name(behind[0].i), gap: r1(behind[0].g - after) } : null,
    };
  }

  #fuel(me, st, lapsLeft) {
    const used = (this.cars[me]?.laps || []).filter((l) => !l.pit && !l.sc && l.fuelUsed > 0.3).map((l) => l.fuelUsed);
    const perLap = median(used.slice(-6));
    const restricted = st.fuelCapacity === 0 && st.fuelInTank === 0;
    if (restricted) return null;
    const out = { kg: r1(st.fuelInTank), marginLaps: r1(st.fuelRemainingLaps), perLap: perLap ? r2(perLap) : null };
    if (perLap && lapsLeft > 0 && st.fuelRemainingLaps < 0) out.saveKgPerLap = r2((-st.fuelRemainingLaps * perLap) / lapsLeft);
    if (perLap && lapsLeft > 0) out.targetPerLap = r2(st.fuelInTank / lapsLeft);
    return out;
  }

  // Pioggia: quando arriva (in giri) e se conviene cambiare gomme
  #weather(sess, me) {
    const d = this.#data();
    const st = D.statusOf(d, me);
    const fc = (sess.weatherForecastSamples || []).filter((f) => f.sessionType === sess.sessionType);
    const lapS = median(this.cleanLaps(me).map((l) => l.t)) || 90;
    const rain = fc.find((f) => f.timeOffset > 0 && f.weather >= 3 && f.rainPercentage >= 50);
    const dry = fc.find((f) => f.timeOffset > 0 && f.weather <= 2 && f.rainPercentage < 30);
    const wetNow = sess.weather >= 3;
    const onSlicks = SLICKS.has(st?.visualTyreCompound);
    const out = { now: sess.weather, rainPct: sess.rainPercentage ?? null };
    if (rain && !wetNow) out.rainIn = { min: rain.timeOffset, laps: Math.max(1, Math.round((rain.timeOffset * 60) / lapS)), pct: rain.rainPercentage, heavy: rain.weather >= 4 };
    if (wetNow && dry) out.dryIn = { min: dry.timeOffset, laps: Math.max(1, Math.round((dry.timeOffset * 60) / lapS)) };
    if (wetNow && onSlicks) out.advice = sess.weather >= 4 ? 'box per le full wet' : 'box per le intermedie';
    else if (!wetNow && st && WETS.has(st.visualTyreCompound) && !out.rainIn) out.advice = 'pista asciutta: valuta le slick';
    return out;
  }

  // Prove libere: passo e degrado di ogni mio stint lungo (≥ 4 giri puliti), confrontati con gli altri
  longRuns(me = this.player()) {
    const runs = (car) => this.#stints(car).filter((s) => s.laps.length >= 4).map((s) => {
      const pts = s.laps.map((l) => this.#tc(l));
      const sl = slope(pts);
      return { compound: s.compound, laps: s.laps.length, avg: r3(s.laps.reduce((a, l) => a + l.t, 0) / s.laps.length), avgFuelCorr: r3(pts.reduce((a, b) => a + b, 0) / pts.length), deg: sl != null ? r3(sl) : null };
    });
    const mine = runs(me);
    const d = this.#data();
    const others = [];
    for (const car of Object.keys(this.cars).map(Number)) {
      if (car === me) continue;
      for (const r of runs(car)) others.push({ ...r, car, name: surnameOf(d, car) });
    }
    return { mine, best: Object.values(others.reduce((acc, r) => {
      if (!acc[r.compound] || r.avgFuelCorr < acc[r.compound].avgFuelCorr) acc[r.compound] = r;
      return acc;
    }, {})) };
  }

  // ---------------------------------------------------------------- qualifica
  qualiStatus(me = this.player()) {
    const d = this.#data();
    const sess = D.sessionOf(d);
    if (!sess || !isQualiSession(sess.sessionType)) return null;
    const cars = D.activeCars(d);
    const n = cars.length;
    const st = sess.sessionType;
    // eliminazione: Q2 → si passa fino al 10°, Q1 → metà delle restanti (P15 con 20 vetture, P16 con 22)
    const cutoff = st === 5 || st === 10 ? 10 + Math.ceil((n - 10) / 2) : st === 6 || st === 11 ? 10 : null;
    const ranked = cars.map((i) => ({ i, best: D.bestLap(d, i) })).filter((x) => x.best > 0).sort((a, b) => a.best - b.best);
    const myBest = D.bestLap(d, me);
    const myRank = ranked.findIndex((x) => x.i === me) + 1;
    const out = { cutoff, timeLeft: sess.sessionTimeLeft, position: myRank || null, best: myBest || null };
    if (cutoff && ranked.length >= cutoff) {
      const ref = myRank && myRank <= cutoff ? ranked[cutoff] : ranked[cutoff - 1]; // primo eliminato / ultimo qualificato
      if (ref && myBest) out.margin = r3((ref.best - myBest) / 1000); // >0 = sono dentro con margine
      if (ref) out.refName = surnameOf(d, ref.i);
    }
    // tempo per un altro tentativo: giro di uscita + giro lanciato (dai miei giri)
    const laps = this.cars[me]?.laps || [];
    const flying = median(laps.filter((x) => x.flying && !x.pit).map((x) => x.t)) || median(laps.map((x) => x.t)) || 90;
    const outLap = flying * 1.3;
    out.runNeedS = Math.round(outLap + flying);
    out.evolution = this.trackEvolution();
    return out;
  }

  // Miglioramento della pista: di quanto scendono i giri lanciati delle stesse vetture nel tempo (s ogni 10 minuti)
  trackEvolution() {
    const groups = [];
    for (const car of Object.keys(this.cars).map(Number)) {
      const fl = this.cars[car].laps.filter((l) => l.flying && l.valid && !l.pit && l.at != null);
      const med = median(fl.map((l) => l.t));
      const g = fl.filter((l) => l.t < med * 1.02).map((l) => ({ x: l.at / 600, y: this.#tc(l) }));
      if (g.length >= 3) groups.push(g);
    }
    const r = pooledSlope(groups);
    return r.n >= 6 && r.slope != null ? { per10min: r2(r.slope), laps: r.n } : null;
  }

  // Traffico nel giro di lancio e ultimo tentativo
  #tickQuali(sess) {
    if (!isQualiSession(sess.sessionType)) return;
    const d = this.#data();
    const me = this.player();
    const l = D.lapOf(d, me);
    if (!l) return;
    const len = sess.trackLength || 5000;
    // ultimo tentativo: sono ai box e resta appena il tempo per un giro
    const q = this.qualiStatus(me);
    if (q && l.driverStatus === 0 && sess.sessionTimeLeft > 0) {
      if (sess.sessionTimeLeft <= q.runNeedS + 45 && sess.sessionTimeLeft >= q.runNeedS) {
        const out = q.margin != null && q.margin < 0;
        this.#call('quali-last', 'crit', t('Ultimo tentativo'), out ? t('Esci adesso: c\'è tempo per un solo giro. Sei fuori di {m}.', { m: Math.abs(q.margin).toFixed(1) }) : t('Esci adesso: c\'è tempo per un solo giro.'), t('{s} s rimasti, servono ~{n} s', { s: sess.sessionTimeLeft, n: q.runNeedS }), 'session');
      }
    }
    // traffico: nel giro di uscita, auto lente (giro di rientro o di uscita) poco davanti sul mio prossimo giro
    if (l.driverStatus === 3 && l.lapDistance > len * 0.6 && this.quali.lastTraffic !== l.currentLapNum) {
      const v = Math.max(40, (D.telOf(d, me)?.speed || 200) / 3.6);
      const slow = [];
      for (const i of D.activeCars(d)) {
        if (i === me) continue;
        const o = D.lapOf(d, i);
        if (o.driverStatus !== 2 && o.driverStatus !== 3) continue;
        let gapM = o.lapDistance - l.lapDistance;
        if (gapM < 0) gapM += len;
        if (gapM > 0 && gapM < len * 0.5) slow.push({ i, s: (gapM / v) });
      }
      slow.sort((a, b) => a.s - b.s);
      if (slow.length && slow[0].s < 12) {
        this.quali.lastTraffic = l.currentLapNum;
        const who = surnameOf(d, slow[0].i);
        this.#call(`traffic-${l.currentLapNum}`, 'warn', t('Traffico nel giro di lancio'), t('Traffico: {who} in giro lento {s} secondi davanti. Crea spazio prima dell\'ultima curva.', { who, s: Math.round(slow[0].s) }), t('{n} vetture lente davanti', { n: slow.length }), 'session');
      }
    }
  }

  // ---------------------------------------------------------------- chiamate in gara
  #raceCalls(lap) {
    const a = this.analysis();
    if (!a?.race || a.lapsLeft <= 1) return;
    const d = this.#data();
    if (D.sessionOf(d)?.safetyCarStatus) return; // sotto SC decide #onSafetyCar
    const best = a.plan?.best;
    const stop = best?.stops[0];
    const stopsDone = D.lapOf(d, this.player())?.numPitStops ?? 0;
    // finestra aperta e box
    if (stop && a.plan.window && lap + 1 >= a.plan.window.from && lap + 1 <= a.plan.window.to) {
      const reason = !a.rejoin ? '' : a.rejoin.ahead ? t(' Rientri P{p} dietro {n}.', { p: a.rejoin.position, n: a.rejoin.ahead.name }) : t(' Rientri P{p}.', { p: a.rejoin.position });
      const c = cnameT(stop.compound);
      if (stop.lap === lap + 1) {
        this.#call(`box-${stopsDone}`, 'crit', t('Box questo giro: {c}', { c }), t('Box questo giro, montiamo le {c}.', { c }) + reason, this.#planDetail(a), 'once');
      } else {
        this.#call(`window-${stopsDone}`, 'warn', t('Finestra pit aperta (giri {a}-{b})', { a: a.plan.window.from, b: a.plan.window.to }), t('Finestra aperta: box ideale al giro {l} per le {c}.', { l: stop.lap, c }) + reason, this.#planDetail(a), 'once');
      }
    }
    // undercut
    const b = a.behind;
    if (b?.undercutThreat && stop && stop.lap - lap <= 5) {
      this.#call('undercut-threat', 'warn', t('Rischio undercut da {n}', { n: b.name }), t('{n} a {g}: se si ferma ora ti passa con l\'undercut. Pronti a coprire, box al prossimo giro se entra.', { n: b.name, g: b.gap.toFixed(1) }), t('Guadagno stimato con gomme nuove {s} s in un giro', { s: b.undercutGain }), 3);
    }
    const f = a.ahead;
    if (f?.undercutWorks && stop && stop.lap - lap <= 4 && !f.inPit) {
      this.#call('undercut-opp', 'info', t('Undercut possibile su {n}', { n: f.name }), t('Undercut su {n}: con le gomme nuove guadagni {s} in un giro, lui è a {g}. Box questo giro?', { n: f.name, s: f.undercutGain.toFixed(1), g: f.gap.toFixed(1) }), '', 4);
    }
    // distacchi: chi mi raggiunge, chi raggiungo
    if (b?.lapsTo1s != null && b.lapsTo1s <= 4 && b.trend <= -0.2) {
      this.#call('caught', 'warn', t('{n} recupera {s} s/giro', { n: b.name, s: Math.abs(b.trend).toFixed(1) }), t('{n} recupera {t} al giro: tra {l} giri è in zona overtake. Tieni la batteria per difenderti.', { n: b.name, t: this.#tenths(-b.trend), l: b.lapsTo1s }), '', 5);
    }
    if (f?.lapsTo1s != null && f.lapsTo1s <= Math.min(5, a.lapsLeft - 1) && f.trend <= -0.2) {
      this.#call('catching', 'info', t('Recuperi {s} s/giro su {n}', { n: f.name, s: Math.abs(f.trend).toFixed(1) }), t('Recuperi {t} al giro su {n}: tra {l} giri sei a un secondo. Prepara la batteria per l\'attacco.', { n: f.name, t: this.#tenths(-f.trend), l: f.lapsTo1s }), '', 5);
    }
    // pioggia in arrivo: quando cambiare
    const w = a.weather;
    if (w?.rainIn && w.rainIn.laps <= 4 && SLICKS.has(a.cur.compound)) {
      this.#call('rain-plan', 'warn', t('Pioggia tra ~{l} giri', { l: w.rainIn.laps }), t('Pioggia tra circa {l} giri al {p} per cento. Restiamo fuori finché la pista regge, poi box per le {c}.', { l: w.rainIn.laps, p: w.rainIn.pct, c: t(w.rainIn.heavy ? 'full wet' : 'intermedie') }), '', 4);
    }
    if (w?.advice) { const adv = t(w.advice); this.#call('weather-box', 'crit', adv, t('{a}, questo giro.', { a: `${adv[0].toUpperCase()}${adv.slice(1)}` }), '', 2); }
  }

  #tenths(s) {
    const t = Math.round(s * 10);
    return t === 1 ? tr('un decimo') : tr('{n} decimi', { n: t });
  }

  #planDetail(a) {
    const fmt = (p) => (p ? `${p.stops.map((s) => t('G{l} {c}', { l: s.lap, c: compound(s.compound).short })).join(', ') || t('nessuna sosta')} (${p.total.toFixed(1)} s)` : null);
    const parts = [t('Piano: {p}', { p: fmt(a.plan.best) })];
    if (a.plan.oneStop && a.plan.twoStop) parts.push(t('1 sosta vs 2 soste: {s} s', { s: (a.plan.twoStop.total - a.plan.oneStop.total).toFixed(1) }));
    parts.push(t('perdita al pit {s} s ({f})', { s: a.pitLoss.s, f: t(a.pitLoss.from) }));
    return parts.join('; ');
  }

  // Safety car o VSC: momento decisivo da valutare (fermarsi o restare fuori). Il messaggio descrive la situazione
  // senza dare per scontata la sosta: con gomme appena montate di solito si resta fuori.
  #onSafetyCar(type) {
    const a = this.analysis();
    if (!a?.race || a.lapsLeft <= 2) return;
    const what = type === 1 ? 'Safety car' : 'Virtual safety car';
    const loss = r1(a.pitLoss.s * SC_PIT_FACTOR);
    const fresh = a.tyre.age <= 3; // gomme montate da 3 giri o meno
    const stop = a.plan?.best?.stops[0];
    const stopSoon = !!stop && (stop.lap - a.lap <= 8 || (a.plan.window && a.lap >= a.plan.window.from - 2));
    if (fresh) {
      this.#call(`sc-${this.calls.length}`, 'crit', t('{w}: gomme appena montate', { w: what }), t('{w}. Gomme nuove da {n} giri: restiamo fuori, tieni il delta.', { w: what, n: a.tyre.age }),
        t('Gomme {c} da {n} giri; una sosta ora costerebbe circa {s} s. {plan}', { c: cnameT(a.tyre.compound), n: a.tyre.age, s: Math.round(loss), plan: this.#planDetail(a) }), 'once');
    } else if (stopSoon) {
      this.#call(`sc-box-${this.calls.length}`, 'crit', t('{w}: sosta a prezzo ridotto', { w: what }), t('{w}: box, box. La sosta costa solo {s} secondi, montiamo le {c}.', { w: what, s: Math.round(loss), c: cnameT(stop.compound) }), this.#planDetail(a), 'once');
    }
  }

  // Avversario vicino ai box: cosa fare
  #onRivalPit(i, rl) {
    const d = this.#data();
    const me = this.player();
    if (!D.isRace(d)) return;
    const { ahead, behind } = this.#neighbours(d, me);
    if (i !== ahead && i !== behind) return;
    const l = D.lapOf(d, me);
    const gap = i === ahead ? l.deltaToCarInFrontInMS / 1000 : rl.deltaToCarInFrontInMS / 1000;
    if (gap > 6) return;
    const a = this.analysis(me);
    if (!a || a.lapsLeft <= 2) return;
    const name = surnameOf(d, i);
    const stop = a.plan?.best?.stops[0];
    const myStopsLeft = a.plan?.best?.stops.length ?? 0;
    let advice;
    if (i === behind && myStopsLeft && stop && stop.lap - a.lap <= 6) advice = 'copriamo: box al prossimo giro';
    else if (i === ahead && myStopsLeft) advice = a.tyre.deg != null && a.tyre.deg < 0.05 ? 'resta fuori e spingi: overcut' : 'spingi forte nel suo giro di uscita';
    else advice = 'resta concentrato sul passo';
    advice = t(advice);
    this.#call(`rival-pit-${i}-${rl.numPitStops}`, 'info', t('{n} ai box', { n: name }), t('{n} ai box. {a}.', { n: name, a: `${advice[0].toUpperCase()}${advice.slice(1)}` }), t('Distacco prima della sosta {s} s', { s: gap.toFixed(1) }), 'once');
  }

  // cooldown: numero di giri, 'once' (una volta per sessione), 'session' (una volta finché la chiave non cambia, 60 s)
  #call(key, level, title, radio, detail, cooldown) {
    const lap = D.lapOf(this.#data(), this.player())?.currentLapNum ?? 0;
    const prev = this.called.get(key);
    if (prev != null) {
      if (cooldown === 'once') return;
      if (cooldown === 'session' && Date.now() - prev.at < 60000) return;
      if (typeof cooldown === 'number' && lap - prev.lap < cooldown) return;
    }
    this.called.set(key, { lap, at: Date.now() });
    const c = { key: key.replace(/-\d+$/, ''), level, title, radio, detail: detail || null, lap, at: Date.now() };
    this.calls.push(c);
    if (this.calls.length > 30) this.calls.shift();
    this.emit('call', c);
  }

  // ---------------------------------------------------------------- uscite
  snapshot(me = this.player()) {
    const a = this.analysis(me);
    const d = this.#data();
    const kind = this.sessionCtx?.current?.kind ?? (D.isRace(d) ? 'gara' : 'prove');
    // etichette visibili nella lingua dell'interfaccia (pitLoss.from resta un codice: la UI lo confronta)
    const compact = (m) => Object.fromEntries(Object.entries(m || {}).map(([c, v]) => [c, { ...v, name: t(compound(Number(c)).name), degFrom: fromT(v.degFrom), ...(v.baseFrom ? { baseFrom: fromT(v.baseFrom) } : {}) }]));
    const weather = a?.weather?.advice ? { ...a.weather, advice: t(a.weather.advice) } : a?.weather;
    return {
      kind, car: me,
      analysis: a ? { ...a, models: compact(a.models), weather } : null,
      quali: this.qualiStatus(me),
      gaps: this.gapLog.slice(-20).map((g) => ({ lap: g.lap, ahead: g.ahead?.gap ?? null, behind: g.behind?.gap ?? null })),
      pace: (this.cars[me]?.laps || []).slice(-40).map((l) => ({ lap: l.lap, t: r3(l.t), compound: l.compound, pit: l.pit, sc: l.sc, valid: l.valid })),
      calls: this.calls.slice(-8),
      ai: this.ai?.snapshot() ?? null, // decisioni dello stratega AI
    };
  }

  // Sezione STRATEGIA del riassunto per il modello
  briefing(me = this.player()) {
    const a = this.analysis(me);
    if (!a) return '';
    const L = ['STRATEGIA (calcolata dall\'app sui dati del gioco):'];
    const wet = (a.weather?.now ?? 0) >= 3 || WETS.has(a.cur.compound) || a.weather?.rainIn;
    const models = Object.values(a.models).filter((m) => (m.base != null || m.laps) && (wet || !WETS.has(m.compound))).map((m) => `${compound(m.compound).name}: degrado ${m.deg.toFixed(3)} s/giro (${m.degFrom}), vita ~${m.life} giri${m.base != null ? `, passo a gomma nuova ${m.base.toFixed(2)} s al netto benzina (${m.baseFrom})` : ''}`);
    if (models.length) L.push(`Modello gomme: ${models.join('; ')}.`);
    const t = a.tyre;
    // soste fatte e ultima sosta: con gomme appena montate una nuova sosta di solito non conviene
    const stops = D.lapOf(this.#data(), me)?.numPitStops ?? 0;
    const stints = (this.#data().histories?.[me]?.tyreStintsHistoryData || []).slice(0, this.#data().histories?.[me]?.numTyreStints || 0);
    const lastStop = stops > 0 ? stints.at(-2)?.endLap : null;
    L.push(`Soste fatte: ${stops}${lastStop ? `, l'ultima al giro ${lastStop} (${Math.max(0, a.lap - lastStop - 1)} giri fa)` : ''}.`);
    L.push(`Gomma attuale: ${compound(t.compound).name} da ${t.age} giri${t.wear != null ? `, usura max ${t.wear}%` : ''}${t.lapsToLife != null ? `, ${t.lapsToLife} giri alla fine della vita utile` : ''}${t.lapsTo70 != null ? `, ${t.lapsTo70} giri al 70% di usura` : ''}.`);
    if (a.fuel) L.push(`Carburante: ${a.fuel.kg} kg, margine ${a.fuel.marginLaps} giri${a.fuel.perLap ? `, consumo ${a.fuel.perLap} kg/giro` : ''}${a.fuel.saveKgPerLap ? `, da risparmiare ${a.fuel.saveKgPerLap} kg/giro` : ''}.`);
    if (a.race) {
      L.push(`Perdita al pit: ${a.pitLoss.s} s (${a.pitLoss.from}${a.pitLoss.n ? `, ${a.pitLoss.n} soste` : ''}). Giri rimanenti: ${a.lapsLeft}.`);
      const fmt = (p) => (p ? `${p.stops.map((s) => `box giro ${s.lap} → ${compound(s.compound).name}`).join(', ') || 'nessuna sosta'} (tempo totale stimato ${p.total.toFixed(1)} s)` : 'n.d.');
      if (a.plan) {
        L.push(`Piano migliore: ${fmt(a.plan.best)}.${a.plan.window ? ` Finestra utile (entro 1 s): giri ${a.plan.window.from}-${a.plan.window.to}.` : ''}${a.plan.need2 ? ' Obbligo di usare un\'altra mescola da asciutto.' : ''}`);
        if (a.plan.oneStop && a.plan.twoStop) L.push(`Confronto: 1 sosta ${fmt(a.plan.oneStop)}; 2 soste ${fmt(a.plan.twoStop)}.`);
        if (a.plan.gameWindow) L.push(`Finestra indicata dal gioco: ideale giro ${a.plan.gameWindow.ideal}, ultimo ${a.plan.gameWindow.latest}, rientro P${a.plan.gameWindow.rejoin}.`);
      }
      if (a.rejoin) L.push(`Se mi fermo adesso rientro P${a.rejoin.position}${a.rejoin.ahead ? `, ${a.rejoin.ahead.gap} s dietro ${a.rejoin.ahead.name}` : ''}${a.rejoin.behind ? `, ${a.rejoin.behind.gap} s davanti a ${a.rejoin.behind.name}` : ''}.`);
      const rv = (x, side) => {
        if (!x) return null;
        const bits = [`${side} ${x.name} a ${x.gap} s`, `${x.compound != null ? compound(x.compound).name : '?'} da ${x.age ?? '?'} giri`, `${x.stops} soste`];
        if (x.trend != null) bits.push(`distacco ${x.trend > 0 ? '+' : ''}${x.trend} s/giro`);
        if (x.lapsTo1s != null) bits.push(`a 1 s tra ${x.lapsTo1s} giri`);
        if (x.undercutGain != null) bits.push(`vantaggio gomme nuove ${x.undercutGain} s/giro${x.undercutWorks ? ' (undercut possibile)' : ''}${x.undercutThreat ? ' (MINACCIA undercut)' : ''}`);
        return bits.join(', ');
      };
      const s = [rv(a.ahead, 'Davanti'), rv(a.behind, 'Dietro')].filter(Boolean);
      if (s.length) L.push(`${s.join('. ')}.`);
    } else if (a.longRuns?.mine.length) {
      L.push(`Long run: ${a.longRuns.mine.map((r) => `${compound(r.compound).name} ${r.laps} giri, media ${r.avg.toFixed(3)} s, degrado ${r.deg ?? 'n.d.'} s/giro`).join('; ')}.`);
      if (a.longRuns.best.length) L.push(`Migliori long run altrui (al netto benzina): ${a.longRuns.best.map((r) => `${compound(r.compound).name} ${r.name} ${r.avgFuelCorr.toFixed(3)} s`).join('; ')}.`);
    }
    const w = a.weather;
    if (w?.rainIn) L.push(`Pioggia prevista tra ${w.rainIn.min} minuti (~${w.rainIn.laps} giri), ${w.rainIn.pct}%.`);
    if (w?.dryIn) L.push(`Pista asciutta prevista tra ${w.dryIn.min} minuti (~${w.dryIn.laps} giri).`);
    if (w?.advice) L.push(`Consiglio meteo: ${w.advice}.`);
    const q = this.qualiStatus(me);
    if (q) {
      L.push(`Qualifica: P${q.position ?? 'n.d.'}${q.cutoff ? `, passa fino al P${q.cutoff}` : ''}${q.margin != null ? `, margine ${q.margin > 0 ? '+' : ''}${q.margin} s su ${q.refName}` : ''}; tempo rimasto ${Math.floor(q.timeLeft / 60)}:${String(q.timeLeft % 60).padStart(2, '0')}, un tentativo richiede ~${q.runNeedS} s.${q.evolution ? ` Pista che migliora di ${-q.evolution.per10min} s ogni 10 minuti.` : ''}`);
    }
    const recent = this.calls.slice(-3).map((c) => `giro ${c.lap}: ${c.title}`);
    if (recent.length) L.push(`Ultime chiamate: ${recent.join('; ')}.`);
    return L.join('\n');
  }
}
