// Analisi della gestione dell'energia (regolamento 2026: batteria ERS, limite di recupero per giro,
// overtake mode, aerodinamica attiva). Per ogni vettura e ogni giro calcola un riepilogo energetico
// e lo valuta con regole diverse per prove, qualifica e gara:
//   - qualifica: giro lanciato partito carico e finito vuoto, recupero al limite nel giro di lancio
//   - gara: bilancio neutro giro su giro, mai a secco sul rettilineo principale, difesa e attacco
//   - prove: quale schema di utilizzo ha dato il giro migliore, costanza, cosa replicare
//
// Uso: new EnergyAnalyzer({ state, tracer, coach, sessionCtx }); opzionale energy.onPacket(pkt) dopo
// tracer.onPacket per misurare disponibilità dell'overtake e distacchi lungo il giro.
// Evento 'lapEnergy' { car, lap, sessionUID, kind, summary } a ogni giro di ogni vettura.

import { EventEmitter } from 'node:events';
import { sessionKind } from './session-context.js';
import * as D from '../public/js/shared/derive.js';
import { lapTime, surname } from '../public/js/format.js';
import { t } from '../public/js/shared/i18n.js';

// Segnaposto {nome} sostituiti senza tradurre: il testo italiano resta per il briefing del modello
const fill = (s, p) => s.replace(/\{(\w+)\}/g, (m, k) => (p[k] != null ? String(p[k]) : m));
// Nome di un rettilineo nella lingua dell'interfaccia (le etichette restano in italiano nei dati)
function straightName(label) {
  if (label === 'rettilineo principale') return t('rettilineo principale');
  let m = /^rettilineo verso curva (.+)$/.exec(label);
  if (m) return t('rettilineo verso curva {c}', { c: m[1] });
  m = /^rettilineo a (\d+) m$/.exec(label);
  if (m) return t('rettilineo a {m} m', { m: m[1] });
  return t(label);
}
// Parametri per le percentuali: {al} "al 45%"/"all'85%", {il} "il 45%"/"l'85%", {pct} il numero
const pctP = (v) => ({ al: alPct(v), il: ilPct(v), pct: Math.round(v * 100) });

const DEFAULT_CAPACITY = 4e6; // J: capacità della batteria se il gioco non mostra valori più alti
const LOW = 0.08; // sotto l'8% la batteria è "a secco": il deploy si interrompe
const MIN_STRAIGHT = 250; // m: tratti più corti non contano come rettilineo
const MAX_TRACE = 400; // punti delle curve di carica inviate al browser
const REPEAT_LAPS = 3; // lo stesso consiglio non si ripete prima di 3 giri
const EMPTY_WARN_LAPS = 5; // gara: avviso se la tendenza svuota la batteria entro 5 giri
const MODES = ['nessuno', 'medium', 'hotlap', 'overtake'];

const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const std = (a) => { const m = mean(a); return a.length ? Math.sqrt(mean(a.map((x) => (x - m) ** 2))) : null; };
const r0 = (v) => (v == null ? null : Math.round(v));
const pc = (v) => (v == null ? 'n.d.' : `${Math.round(v * 100)}%`);
const mj = (j) => (j == null ? 'n.d.' : `${(j / 1e6).toFixed(2)} MJ`);
// "al 45%" / "all'85%": articolo corretto davanti al numero letto in italiano
const vowel = (n) => /^(8|11$|1$)/.test(String(n)); // otto, ottanta, undici, uno: iniziano per vocale
const alPct = (v) => { const n = Math.round(v * 100); return `${vowel(n) ? "all'" : 'al '}${n}%`; };
const ilPct = (v) => { const n = Math.round(v * 100); return `${vowel(n) ? "l'" : 'il '}${n}%`; };

function thin(arr, max = MAX_TRACE) {
  if (arr.length <= max) return arr;
  const step = (arr.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => arr[Math.round(i * step)]);
}

// Pendenza della retta dei minimi quadrati (y per unità di x)
function slope(xs, ys) {
  const mx = mean(xs), my = mean(ys);
  let num = 0, den = 0;
  xs.forEach((x, i) => { num += (x - mx) * (ys[i] - my); den += (x - mx) ** 2; });
  return den ? num / den : 0;
}

// ---------------------------------------------------------------- zone della pista
// Curve dal coach (se riconosciute) e rettilinei tra l'uscita di una curva e l'ingresso della successiva.
// Il rettilineo che attraversa il traguardo è il "rettilineo principale".
export function trackZones(corners, trackLen, pts = null) {
  if (corners?.length && trackLen) {
    const cs = [...corners].sort((a, b) => a.entry - b.entry);
    const label = (c) => c.label ?? String(c.n);
    const straights = [];
    for (let k = 0; k < cs.length - 1; k++) {
      const a = cs[k].exit, b = cs[k + 1].entry;
      if (b - a >= MIN_STRAIGHT) straights.push({ label: `rettilineo verso curva ${label(cs[k + 1])}`, ranges: [[a, b]], len: b - a, main: false });
    }
    const last = cs[cs.length - 1], first = cs[0];
    const mainLen = Math.max(0, trackLen - last.exit) + Math.max(0, first.entry);
    if (mainLen >= MIN_STRAIGHT) straights.push({ label: 'rettilineo principale', ranges: [[last.exit, trackLen + 1], [-1, first.entry]], len: mainLen, main: true });
    return { corners: cs.map((c) => ({ n: c.n, label: label(c), entry: c.entry, apex: c.apex ?? (c.entry + c.exit) / 2, exit: c.exit })), straights, fromCoach: true };
  }
  // senza curve riconosciute: rettilinei = tratti lunghi a gas pieno
  const straights = [];
  if (pts?.length) {
    let from = null;
    const close = (to) => {
      if (from != null && to - from >= MIN_STRAIGHT) straights.push({ label: `rettilineo a ${Math.round(from / 10) * 10} m`, ranges: [[from, to]], len: to - from, main: false });
      from = null;
    };
    for (const p of pts) {
      if (p.th >= 0.95 && !(p.br > 0.05)) { if (from == null) from = p.d; } else close(p.d);
    }
    close(pts[pts.length - 1].d);
    const len = trackLen || pts[pts.length - 1].d;
    const atEnd = straights.find((s) => s.ranges[0][1] >= len - 60);
    const atStart = straights.find((s) => s.ranges[0][0] <= 60);
    if (atEnd || atStart) {
      const ranges = [...(atEnd ? atEnd.ranges : []), ...(atStart && atStart !== atEnd ? atStart.ranges : [])];
      const main = { label: 'rettilineo principale', ranges, len: ranges.reduce((a, [x, y]) => a + y - x, 0), main: true };
      const rest = straights.filter((s) => s !== atEnd && s !== atStart);
      return { corners: [], straights: [...rest, main], fromCoach: false };
    }
  }
  return { corners: [], straights, fromCoach: false };
}

const inRanges = (ranges, d) => ranges.some(([a, b]) => d >= a && d < b);

function locate(zones, d) {
  const c = zones.corners.find((x) => d >= x.entry && d <= x.exit);
  if (c) return `curva ${c.label}`;
  const s = zones.straights.find((x) => inRanges(x.ranges, d));
  if (s) return s.label;
  if (zones.corners.length) {
    const next = zones.corners.find((x) => x.entry > d) || zones.corners[0];
    return `prima della curva ${next.label}`;
  }
  return `${Math.round(d)} m`;
}

// ---------------------------------------------------------------- riepilogo di un giro
// lap: evento 'lap' del LapTracer; ctx: misure raccolte da onPacket (overtake disponibile, distacchi)
export function summarizeLap(lap, { capacity = DEFAULT_CAPACITY, zones = null, ctx = null } = {}) {
  const pts = (lap.pts || []).filter((p) => p.e != null);
  const base = { lap: lap.lap, time: lap.time, valid: lap.valid, pit: lap.pit };
  const restricted = !pts.length || pts.every((p) => !p.e && !p.ed && !p.eh);
  if (restricted) return { ...base, restricted: true };
  const z = zones || trackZones(null, lap.trackLen, pts);
  const last = pts[pts.length - 1];
  const startJ = lap.start?.ers ?? pts[0].e;
  const endJ = lap.end?.ers ?? last.e;
  const deployedJ = lap.energy?.deployed ?? last.ed ?? 0;
  const harvestedJ = lap.energy?.harvested ?? last.eh ?? 0;
  const limit = lap.end?.harvestLimit > 0 ? lap.end.harvestLimit : null;

  let depStraight = 0, depExit = 0, depCorner = 0, otMs = 0, otDist = 0, aaMs = 0, totMs = 0;
  const modeMs = [0, 0, 0, 0];
  let minJ = pts[0].e, minD = pts[0].d, lowAt = null;
  const perStraight = new Map(z.straights.map((s) => [s, { dep: 0, minJ: Infinity, lowD: null }]));
  for (let i = 1; i < pts.length; i++) {
    const p = pts[i], q = pts[i - 1];
    const dt = p.t - q.t, dd = p.d - q.d;
    const okT = dt > 0 && dt < 2000;
    let dDep = (p.ed ?? 0) - (q.ed ?? 0);
    if (dDep < 0) dDep = p.ed ?? 0; // contatore ripartito
    const straight = z.straights.find((s) => inRanges(s.ranges, p.d));
    // in curva: dall'inizio frenata alla corda (spreco); in uscita: dalla corda all'uscita (accelerazione)
    const corner = z.fromCoach ? z.corners.find((c) => p.d >= c.entry && p.d <= c.exit) : null;
    // prima della corda conta come "curva" (spreco) solo con gas parziale o freno: in pieno è ancora rettilineo
    const flat = p.th >= 0.9 && !(p.br > 0.05);
    if (corner && p.d >= corner.apex) depExit += dDep;
    else if (corner && !flat) depCorner += dDep;
    else if (z.fromCoach || straight) depStraight += dDep;
    else depCorner += dDep;
    if (straight) {
      const ps = perStraight.get(straight);
      ps.dep += dDep;
      if (p.e < ps.minJ) ps.minJ = p.e;
      if (ps.lowD == null && p.e <= LOW * capacity) ps.lowD = p.d;
    }
    if (okT) {
      totMs += dt;
      if (p.ot) { otMs += dt; otDist += Math.max(0, dd); }
      if (p.aa === 1) aaMs += dt;
      if (p.em >= 0 && p.em <= 3) modeMs[p.em] += dt;
    }
    if (p.e < minJ) { minJ = p.e; minD = p.d; }
    if (!lowAt && p.e <= LOW * capacity) lowAt = { d: Math.round(p.d), where: locate(z, p.d) };
  }
  const depTot = depStraight + depExit + depCorner;
  const dry = [];
  for (const [s, ps] of perStraight) if (ps.lowD != null) dry.push({ label: s.label, d: Math.round(ps.lowD), main: s.main });
  dry.sort((a, b) => a.d - b.d);
  const straights = z.straights.map((s) => ({ label: s.label, len: Math.round(s.len), main: s.main, deployedJ: r0(perStraight.get(s).dep) }));

  return {
    ...base,
    restricted: false,
    trackLen: lap.trackLen,
    capacity,
    startJ: r0(startJ), endJ: r0(endJ), startPct: startJ / capacity, endPct: endJ / capacity,
    netJ: r0(endJ - startJ),
    deployedJ: r0(deployedJ), harvestedJ: r0(harvestedJ),
    harvestLimitJ: limit != null ? r0(limit) : null,
    limitUsedPct: limit ? harvestedJ / limit : null,
    unusedHarvestJ: limit ? r0(Math.max(0, limit - harvestedJ)) : null,
    minJ: r0(minJ), minPct: minJ / capacity, minAt: { d: Math.round(minD), where: locate(z, minD) },
    lowAt, // primo punto sotto la soglia "a secco" (null se mai)
    dryStraights: dry, // rettilinei in cui la batteria è finita
    deployStraightJ: r0(depStraight), deployExitJ: r0(depExit), deployCornerJ: r0(depCorner),
    straightDeployPct: depTot > 0 ? depStraight / depTot : null, // quota sui rettilinei
    exitDeployPct: depTot > 0 ? depExit / depTot : null, // quota in uscita di curva (corda → uscita)
    cornerDeployPct: depTot > 0 ? depCorner / depTot : null, // quota tra frenata e corda: energia sprecata
    straights,
    overtake: {
      ms: Math.round(otMs), dist: Math.round(otDist),
      availDist: ctx ? Math.round(ctx.availDist) : null,
      unusedDist: ctx ? Math.round(ctx.unusedDist) : null,
      missed: ctx ? ctx.unusedDist >= 300 && otDist < 50 : false,
    },
    modeShare: Object.fromEntries(MODES.map((m, k) => [m, totMs ? modeMs[k] / totMs : 0])),
    aeroStraightShare: totMs ? aaMs / totMs : null,
    gaps: ctx ? { closeAheadDist: Math.round(ctx.closeAheadDist), closeBehindDist: Math.round(ctx.closeBehindDist), minAheadMs: ctx.minAhead, minBehindMs: ctx.minBehind } : null,
    type: null, // 'lanciato' | 'preparazione' (assegnato dall'analizzatore)
  };
}

// Traccia di carica per il grafico (percentuale lungo il giro, colonnare)
function chargeTrace(lap, capacity) {
  const pts = thin((lap.pts || []).filter((p) => p.e != null));
  return {
    lap: lap.lap, time: lap.time,
    d: pts.map((p) => Math.round(p.d)),
    pct: pts.map((p) => Math.round((p.e / capacity) * 1000) / 10),
    ot: pts.map((p) => (p.ot ? 1 : 0)),
    aa: pts.map((p) => (p.aa === 1 ? 1 : 0)),
  };
}

// ---------------------------------------------------------------- analizzatore
export class EnergyAnalyzer extends EventEmitter {
  constructor({ state, tracer, coach = null, sessionCtx = null, capacity = DEFAULT_CAPACITY }) {
    super();
    this.state = state;
    this.coach = coach;
    this.sessionCtx = sessionCtx;
    this.baseCapacity = capacity;
    this.previous = []; // riassunti delle sessioni precedenti (per portare le prove in qualifica e gara)
    this.#reset(null);
    tracer.on('lap', (lap) => this.#onLap(lap));
  }

  #reset(sessionUID) {
    if (this.sessionUID && this.history && Object.keys(this.history).length) {
      const me = this.player();
      const sum = this.sessionSummary(me);
      if (sum) this.previous = [{ sessionUID: this.sessionUID, kind: this.kindOf, weekendKey: this.weekendKey, summary: sum }, ...this.previous].slice(0, 6);
    }
    this.sessionUID = sessionUID;
    this.kindOf = null;
    this.weekendKey = null;
    this.capacity = this.baseCapacity;
    this.history = {}; // per vettura: riepiloghi dei giri
    this.traces = {}; // per vettura: { last, best } curve di carica
    this.live = {}; // per vettura: misure del giro in corso da onPacket
    this.done = {}; // per vettura: misure dei giri appena chiusi { [lap]: ctx }
    this.said = {}; // per vettura: chiave consiglio → giro in cui è stato detto
    this.lastTip = {}; // per vettura: ultimo consiglio dato
  }

  player() {
    const s = this.state;
    return D.playerIdx({ p: s.latest, histories: s.histories, header: s.header });
  }

  // Tipo di sessione: dal SessionContext, altrimenti dal pacchetto Session
  kind() {
    const cur = this.sessionCtx?.current;
    let k = cur && (!this.sessionUID || cur.sessionUID === this.sessionUID) ? cur.kind : null;
    if (!k) k = sessionKind(this.state.latest?.[1]?.sessionType);
    return k;
  }

  // Regole da applicare: la prova a tempo segue la qualifica, il resto le prove
  #rules() {
    const k = this.kindOf || this.kind();
    return k === 'gara' ? 'gara' : k === 'qualifica' || k === 'timetrial' ? 'qualifica' : 'prove';
  }

  // ---------------------------------------------------------------- campionamento live (opzionale)
  onPacket(pkt) {
    if (pkt.id !== 2) return;
    if (pkt.header.sessionUID !== this.sessionUID && pkt.header.sessionUID !== '0') this.#reset(pkt.header.sessionUID);
    const laps = pkt.data.lapData;
    const t2 = this.state.latest[16]?.carTelemetry2Data;
    const tel = this.state.latest[6]?.carTelemetryData;
    const byPos = new Map();
    laps.forEach((l, i) => { if (l.resultStatus >= 2 && l.carPosition > 0) byPos.set(l.carPosition, i); });
    laps.forEach((l, i) => {
      if (l.resultStatus < 2 || l.lapDistance < 0) return;
      let c = this.live[i];
      if (!c || c.lap !== l.currentLapNum) {
        if (c) {
          const done = (this.done[i] ||= {});
          done[c.lap] = c;
          for (const k of Object.keys(done)) if (Number(k) < c.lap - 1) delete done[k];
        }
        c = this.live[i] = { lap: l.currentLapNum, d: l.lapDistance, availDist: 0, unusedDist: 0, closeAheadDist: 0, closeBehindDist: 0, minAhead: null, minBehind: null };
      }
      const dd = l.lapDistance - c.d;
      c.d = l.lapDistance;
      if (dd <= 0 || dd > 200) return;
      const x = t2?.[i];
      if (x?.overtakeAvailable) {
        c.availDist += dd;
        if (!x.overtakeActive && (tel?.[i]?.throttle ?? 0) > 0.9) c.unusedDist += dd;
      }
      const ahead = l.carPosition > 1 ? l.deltaToCarInFrontInMS : null;
      const bIdx = byPos.get(l.carPosition + 1);
      const behind = bIdx != null ? laps[bIdx].deltaToCarInFrontInMS : null;
      if (ahead > 0 && ahead < 1000) { c.closeAheadDist += dd; c.minAhead = Math.min(c.minAhead ?? Infinity, ahead); }
      if (behind > 0 && behind < 1000) { c.closeBehindDist += dd; c.minBehind = Math.min(c.minBehind ?? Infinity, behind); }
    });
  }

  #ctxFor(car, lap) {
    const live = this.live[car];
    if (live?.lap === lap) return live;
    return this.done[car]?.[lap] ?? null;
  }

  #zones(trackLen, pts) {
    const corners = this.coach?.corners;
    if (corners?.length) {
      if (this.zoneCache?.corners !== corners || this.zoneCache.trackLen !== trackLen) {
        this.zoneCache = { corners, trackLen, zones: trackZones(corners, trackLen) };
      }
      return this.zoneCache.zones;
    }
    return trackZones(null, trackLen, pts);
  }

  // ---------------------------------------------------------------- giro completato
  #onLap(lap) {
    const uid = lap.sessionUID ?? this.state.sessionUID;
    if (uid !== this.sessionUID) this.#reset(uid);
    if (!this.kindOf) {
      this.kindOf = this.kind();
      this.weekendKey = this.sessionCtx?.current?.weekendKey ?? null;
    }
    // capacità: 4 MJ, o di più se il gioco mostra valori superiori
    for (const p of lap.pts) if (p.e > this.capacity) this.capacity = p.e;
    if (lap.start?.ers > this.capacity) this.capacity = lap.start.ers;
    const zones = this.#zones(lap.trackLen, lap.pts);
    const summary = summarizeLap(lap, { capacity: this.capacity, zones, ctx: this.#ctxFor(lap.car, lap.lap) });
    const hist = (this.history[lap.car] ||= []);
    const i = hist.findIndex((h) => h.lap === lap.lap);
    if (i >= 0) hist[i] = summary; else hist.push(summary);
    this.#classify(hist);
    if (!summary.restricted) {
      const tr = (this.traces[lap.car] ||= {});
      tr.last = chargeTrace(lap, this.capacity);
      const best = this.#bestLap(hist);
      if (best?.lap === lap.lap) tr.best = tr.last;
    }
    this.emit('lapEnergy', { car: lap.car, lap: lap.lap, sessionUID: uid, kind: this.kindOf, summary });
  }

  #bestLap(hist) {
    let best = null;
    for (const h of hist) if (h.valid && !h.pit && !h.restricted && h.time > 0 && (!best || h.time < best.time)) best = h;
    return best;
  }

  // Giro lanciato (vicino al migliore) o di preparazione (lancio, raffreddamento, rientro)
  #classify(hist) {
    const best = this.#bestLap(hist);
    for (const h of hist) {
      if (h.restricted) continue;
      h.type = !h.pit && h.time > 0 && best && h.time <= best.time * 1.03 ? 'lanciato' : 'preparazione';
    }
  }

  // ---------------------------------------------------------------- API
  lapSummary(car = this.player(), lap = null) {
    const hist = this.history[car] || [];
    if (lap == null) return hist[hist.length - 1] ?? null;
    return hist.find((h) => h.lap === lap) ?? null;
  }

  sessionSummary(car = this.player()) {
    const hist = (this.history[car] || []).filter((h) => !h.restricted);
    if (!hist.length) return null;
    const clean = hist.filter((h) => !h.pit);
    const valid = clean.filter((h) => h.valid);
    const best = this.#bestLap(hist);
    const pick = (arr, k) => arr.map((h) => h[k]).filter((v) => v != null);
    const avg = (k, arr = clean) => mean(pick(arr, k));
    // tendenza (gara): bilancio medio e pendenza della carica a fine giro sugli ultimi giri senza soste
    const recent = clean.slice(-5);
    const netPerLapJ = recent.length ? mean(recent.map((h) => h.netJ)) : null;
    const endSlopeJ = recent.length >= 3 ? slope(recent.map((h) => h.lap), recent.map((h) => h.endJ)) : null;
    const drain = Math.min(netPerLapJ ?? 0, endSlopeJ ?? 0);
    const lastEnd = hist[hist.length - 1].endJ;
    const empty = lastEnd <= LOW * this.capacity * 1.25; // già a secco a fine giro
    const lapsToEmpty = empty ? 0 : drain < -0.02 * this.capacity && recent.length >= 2 ? Math.max(0, (lastEnd - LOW * this.capacity) / -drain) : null;
    const deps = pick(valid, 'deployedJ');
    const pushes = hist.filter((h) => h.type === 'lanciato');
    return {
      car, kind: this.kindOf || this.kind(), capacity: this.capacity,
      laps: hist.length, validLaps: valid.length,
      best: best ? { lap: best.lap, time: best.time, startPct: best.startPct, endPct: best.endPct, deployedJ: best.deployedJ, harvestedJ: best.harvestedJ, straightDeployPct: best.straightDeployPct, exitDeployPct: best.exitDeployPct, cornerDeployPct: best.cornerDeployPct, limitUsedPct: best.limitUsedPct, otMs: best.overtake.ms } : null,
      avg: {
        startPct: avg('startPct'), endPct: avg('endPct'), deployedJ: avg('deployedJ'), harvestedJ: avg('harvestedJ'),
        netJ: avg('netJ'), limitUsedPct: avg('limitUsedPct'), straightDeployPct: avg('straightDeployPct'), cornerDeployPct: avg('cornerDeployPct'),
      },
      // costanza: variazione percentuale dell'energia usata tra i giri validi
      deployCv: deps.length >= 3 ? std(deps) / mean(deps) : null,
      trend: { netPerLapJ: r0(netPerLapJ), endSlopeJ: r0(endSlopeJ), lapsToEmpty: lapsToEmpty != null ? Math.round(lapsToEmpty * 10) / 10 : null, empty },
      pushLaps: pushes.map((h) => h.lap),
      overtake: { ms: clean.reduce((a, h) => a + h.overtake.ms, 0), missedLaps: clean.filter((h) => h.overtake.missed).map((h) => h.lap) },
    };
  }

  // ---------------------------------------------------------------- consigli (regole per tipo di sessione)
  // Tutti i consigli possibili sull'ultimo giro, in ordine di importanza
  candidates(car = this.player()) {
    const hist = (this.history[car] || []).filter((h) => !h.restricted);
    const L = hist[hist.length - 1];
    if (!L) return [];
    const rules = this.#rules();
    const out = [];
    // text: italiano (anche per il briefing del modello); say: nella lingua dell'interfaccia (radio e schermo)
    const add = (key, prio, text, params = {}) => out.push({ key, prio, text: fill(text, params), say: t(text, params) });
    if (rules === 'qualifica') this.#qualiRules(hist, L, add);
    else if (rules === 'gara') this.#raceRules(car, hist, L, add);
    else this.#practiceRules(car, hist, L, add);
    return out.sort((a, b) => b.prio - a.prio);
  }

  #qualiRules(hist, L, add) {
    if (L.pit && L.type !== 'lanciato') return;
    const prev = hist.find((h) => h.lap === L.lap - 1);
    if (L.type === 'lanciato') {
      const dry = L.dryStraights.find((s) => s.d < L.trackLen - 150);
      if (dry) add(`q-dry-${dry.label}`, 9, 'Batteria a secco prima del {label}.', { label: dry.label, name: straightName(dry.label) });
      if (L.startPct < 0.75) add('q-start-low', 8, 'Partito scarico, {al}: carica di più nel lancio.', pctP(L.startPct));
      if (L.endPct > 0.2) add('q-end-unused', 7, 'Finito con energia inutilizzata, {al}: spendila tutta.', pctP(L.endPct));
      if (L.cornerDeployPct != null && L.cornerDeployPct > 0.12) add('q-corner-deploy', 5, 'Troppa energia in curva: concentrala sui rettilinei.');
      if (prev && prev.type === 'preparazione' && prev.limitUsedPct != null && prev.limitUsedPct < 0.9) add('q-prep-harvest', 6, 'Nel lancio hai recuperato {il} del limite: arriva al massimo.', pctP(prev.limitUsedPct));
    } else {
      // giro di lancio appena chiuso: il prossimo è quello buono
      if (L.limitUsedPct != null && L.limitUsedPct < 0.9) add('q-out-harvest', 6, 'Giro di lancio: recupero {al} del limite, carica di più.', pctP(L.limitUsedPct));
      else if (L.endPct < 0.85 && L.netJ > 0) add('q-out-low', 4, 'Batteria {al} al via: serve più carica.', pctP(L.endPct));
    }
  }

  #raceRules(car, hist, L, add) {
    if (L.pit) return;
    const S = this.sessionSummary(car);
    const totalLaps = this.state.latest?.[1]?.totalLaps || this.sessionCtx?.current?.totalLaps || 0;
    const remaining = totalLaps ? totalLaps - L.lap : Infinity;
    const live = this.#liveGaps(car);
    const lte = S.trend.lapsToEmpty;
    if (S.trend.empty) add('r-empty', 9, 'Batteria a secco a fine giro: recupera di più nei prossimi giri.');
    else if (lte != null && lte <= EMPTY_WARN_LAPS && remaining > lte) {
      const n = Math.max(1, Math.round(lte));
      add('r-trend', 9, n === 1 ? 'Batteria in calo: a secco tra un giro, recupera di più.' : 'Batteria in calo: a secco tra {n} giri, recupera di più.', { n });
    }
    const main = L.dryStraights.find((s) => s.main);
    if (main) add('r-dry-main', 8, 'Batteria vuota sul rettilineo principale: risparmia nell\'ultimo settore.');
    const behindClose = (live.behind != null && live.behind < 1000) || (L.gaps?.closeBehindDist ?? 0) > 500;
    if (behindClose && L.endPct < 0.3) add('r-defend', 8, 'Dietro a meno di un secondo: tieni energia per difenderti.');
    if (L.overtake.missed) add('r-ot-missed', 7, 'Overtake disponibile e non usato: attivalo sul rettilineo.');
    if (live.ahead != null && live.ahead < 1000 && live.otAvailable && !live.otActive && L.endPct > 0.2) add('r-ot-attack', 6, 'Entro il secondo e overtake disponibile: usalo sul rettilineo.');
    const other = L.dryStraights.find((s) => !s.main);
    if (other && !main) add(`r-dry-${other.label}`, 5, 'Batteria a secco sul {label}: dosala meglio.', { label: other.label, name: straightName(other.label) });
    if (L.limitUsedPct != null && L.limitUsedPct < 0.7 && (S.trend.netPerLapJ ?? 0) < 0) add('r-harvest', 4, 'Recuperi solo {il} del limite: più lift and coast.', pctP(L.limitUsedPct));
    if (L.endPct > 0.9 && L.startPct > 0.85 && (L.limitUsedPct ?? 0) > 0.6) add('r-surplus', 3, 'Batteria sempre piena: puoi usare più energia.');
  }

  #practiceRules(car, hist, L, add) {
    if (L.pit) return;
    const S = this.sessionSummary(car);
    const valid = hist.filter((h) => h.valid && !h.pit);
    const best = this.#bestLap(hist);
    if (best?.lap === L.lap && valid.length >= 2 && best.straightDeployPct != null) {
      add(`p-best-${L.lap}`, 7, 'Miglior giro: partito {al}, {st} energia sui rettilinei. Replicalo.', { ...pctP(best.startPct), st: pc(best.straightDeployPct) });
    }
    const dry = L.dryStraights.find((s) => s.d < L.trackLen - 150);
    if (dry) add(`p-dry-${dry.label}`, 6, 'Batteria a secco sul {label}: anticipa il recupero.', { label: dry.label, name: straightName(dry.label) });
    if (S.deployCv != null && S.deployCv > 0.15) add('p-consistency', 5, 'Uso energia incostante tra i giri: cerca uno schema ripetibile.');
    if (L.netJ < -0.15 * this.capacity && L.valid) add('p-race-net', 4, 'Giro con {p} di batteria netta consumata: in gara non regge.', { p: pc(-L.netJ / this.capacity) });
    if (L.limitUsedPct != null && L.limitUsedPct < 0.7) add('p-harvest', 3, 'Recuperi {il} del limite: prova più lift and coast.', pctP(L.limitUsedPct));
    if (best && best.lap !== L.lap && L.valid && L.endPct - best.endPct > 0.15) add('p-end-unused', 3, 'Chiuso {al}: nel tuo best eri {al2}.', { ...pctP(L.endPct), al2: alPct(best.endPct), pct2: Math.round(best.endPct * 100) });
  }

  // Distacchi e overtake in questo istante (dai pacchetti più recenti)
  #liveGaps(car) {
    const laps = this.state.latest?.[2]?.lapData;
    const me = laps?.[car];
    const out = { ahead: null, behind: null, otAvailable: false, otActive: false };
    if (!me) return out;
    if (me.carPosition > 1 && me.deltaToCarInFrontInMS > 0) out.ahead = me.deltaToCarInFrontInMS;
    const b = laps.find((l) => l.carPosition === me.carPosition + 1 && l.resultStatus >= 2);
    if (b && b.deltaToCarInFrontInMS > 0) out.behind = b.deltaToCarInFrontInMS;
    const t2 = this.state.latest?.[16]?.carTelemetry2Data?.[car];
    out.otAvailable = !!t2?.overtakeAvailable;
    out.otActive = !!t2?.overtakeActive;
    return out;
  }

  // Un consiglio breve per la radio (null se non serve); non ripete la stessa chiave per REPEAT_LAPS giri
  tip(car = this.player()) {
    const L = this.lapSummary(car);
    if (!L || L.restricted) return null;
    const said = (this.said[car] ||= {});
    const pick = this.candidates(car).find((c) => said[c.key] == null || L.lap - said[c.key] >= REPEAT_LAPS);
    if (!pick) return null;
    said[pick.key] = L.lap;
    const tip = { text: pick.say, key: pick.key, lap: L.lap, kind: this.#rules() };
    this.lastTip[car] = tip;
    return { text: tip.text, key: tip.key };
  }

  // ---------------------------------------------------------------- dati per la scheda "Energia"
  snapshot(car = this.player()) {
    const hist = this.history[car] || [];
    const tr = this.traces[car] || {};
    const S = this.sessionSummary(car);
    const corners = this.coach?.corners?.map((c) => ({ n: c.n, label: c.label ?? String(c.n), entry: c.entry, exit: c.exit })) ?? null;
    return {
      car, name: this.#name(car), sessionUID: this.sessionUID, kind: this.kindOf || this.kind(), capacity: this.capacity,
      tip: this.lastTip[car] ?? null,
      summary: S,
      laps: hist.map((h) => (h.restricted ? { lap: h.lap, time: h.time, valid: h.valid, pit: h.pit, restricted: true } : {
        lap: h.lap, time: h.time, valid: h.valid, pit: h.pit, type: h.type,
        startPct: h.startPct, endPct: h.endPct, startJ: h.startJ, endJ: h.endJ, netJ: h.netJ,
        deployedJ: h.deployedJ, harvestedJ: h.harvestedJ, harvestLimitJ: h.harvestLimitJ, limitUsedPct: h.limitUsedPct,
        straightDeployPct: h.straightDeployPct, exitDeployPct: h.exitDeployPct, cornerDeployPct: h.cornerDeployPct, minPct: h.minPct, lowAt: h.lowAt, otMs: h.overtake.ms, otMissed: h.overtake.missed,
        aeroStraightShare: h.aeroStraightShare, modeShare: h.modeShare,
      })),
      last: tr.last ?? null,
      best: tr.best ?? null,
      corners,
      trackLen: hist.find((h) => h.trackLen)?.trackLen ?? this.state.latest?.[1]?.trackLength ?? null,
    };
  }

  #name(car) {
    const s = this.state;
    try { return surname(D.driverName({ p: s.latest, histories: s.histories, header: s.header }, car)); } catch { return t('Vettura {n}', { n: car + 1 }); }
  }

  // ---------------------------------------------------------------- sezione del briefing per l'LLM
  briefing(car = this.player(), question = '') {
    const rules = this.#rules();
    const hist = (this.history[car] || []);
    const usable = hist.filter((h) => !h.restricted);
    const kindName = { qualifica: 'qualifica', gara: 'gara', prove: 'prove libere' }[rules];
    if (!hist.length) return `ENERGIA (${kindName}): nessun giro completo ancora.`;
    if (!usable.length) return `ENERGIA (${kindName}): dati energia non disponibili (telemetria riservata).`;
    const S = this.sessionSummary(car);
    const L = usable[usable.length - 1];
    const goal = {
      qualifica: 'Obiettivo: giro lanciato partito carico (>90%) e finito quasi vuoto (<10%), limite di recupero usato tutto nel giro di lancio, energia sui rettilinei.',
      gara: 'Obiettivo: bilancio neutro giro su giro, mai a secco sul rettilineo principale, riserva per difendersi se uno è entro 1 s dietro, overtake quando sei entro 1 s.',
      prove: 'Obiettivo: capire quale schema di energia dà il giro migliore e renderlo ripetibile per qualifica e gara.',
    }[rules];
    const lines = [`ENERGIA (${kindName}; batteria ${mj(this.capacity)}). ${goal}`];
    const lapLine = (h) => `G${h.lap}${h.pit ? ' box' : h.valid ? '' : ' non valido'}${h.type === 'lanciato' ? ' lanciato' : ''} ${lapTime(h.time)}: ${pc(h.startPct)}→${pc(h.endPct)}, usata ${mj(h.deployedJ)}, recuperata ${mj(h.harvestedJ)}${h.limitUsedPct != null ? ` (${pc(h.limitUsedPct)} del limite)` : ''}, deploy rettilinei/uscite/curva ${pc(h.straightDeployPct)}/${pc(h.exitDeployPct)}/${pc(h.cornerDeployPct)}${h.overtake.ms ? `, overtake ${(h.overtake.ms / 1000).toFixed(1)} s` : ''}${h.overtake.missed ? ', overtake NON usato' : ''}`;
    lines.push(`Ultimi giri: ${usable.slice(-4).reverse().map(lapLine).join('; ')}.`);
    const lowTxt = L.dryStraights.length ? `a secco su ${L.dryStraights.map((s) => s.label).join(', ')}` : L.lowAt ? `a secco a ${L.lowAt.where}` : 'mai a secco';
    const modes = Object.entries(L.modeShare).filter(([, v]) => v > 0.02).map(([k, v]) => `${k} ${pc(v)}`).join(', ');
    lines.push(`Ultimo giro: minimo ${pc(L.minPct)} (${L.minAt.where}), ${lowTxt}; modalità ERS ${modes || 'n.d.'}; aero rettilineo ${pc(L.aeroStraightShare)} del tempo.`);
    if (rules === 'gara') {
      const t = S.trend;
      lines.push(`Tendenza: bilancio medio ${t.netPerLapJ != null ? `${t.netPerLapJ >= 0 ? '+' : ''}${mj(t.netPerLapJ)}` : 'n.d.'} a giro${t.empty ? ', batteria GIÀ A SECCO a fine giro' : t.lapsToEmpty != null ? `, a secco tra circa ${t.lapsToEmpty.toFixed(1)} giri` : ', sostenibile'}. Overtake usato ${(S.overtake.ms / 1000).toFixed(1)} s${S.overtake.missedLaps.length ? `, non usato ai giri ${S.overtake.missedLaps.join(', ')}` : ''}.`);
      const g = this.#liveGaps(car);
      lines.push(`Ora: davanti ${g.ahead != null ? `${(g.ahead / 1000).toFixed(2)} s` : 'n.d.'}, dietro ${g.behind != null ? `${(g.behind / 1000).toFixed(2)} s` : 'n.d.'}, overtake ${g.otActive ? 'attivo' : g.otAvailable ? 'disponibile' : 'non disponibile'}.`);
    } else if (S.best) {
      const b = S.best;
      lines.push(`Miglior giro G${b.lap} ${lapTime(b.time)}: ${pc(b.startPct)}→${pc(b.endPct)}, usata ${mj(b.deployedJ)}, rettilinei ${pc(b.straightDeployPct)}, in curva ${pc(b.cornerDeployPct)}. Media giri: ${pc(S.avg.startPct)}→${pc(S.avg.endPct)}, usata ${mj(S.avg.deployedJ)}${S.deployCv != null ? `, variazione ${pc(S.deployCv)}` : ''}.`);
    }
    // dalle prove dello stesso weekend: lo schema del giro migliore
    if (rules !== 'prove') {
      const prac = this.previous.find((p) => p.kind === 'prove' && (!this.weekendKey || p.weekendKey === this.weekendKey) && p.summary?.best);
      if (prac) { const b = prac.summary.best; lines.push(`Dalle prove: miglior giro partito ${pc(b.startPct)}, finito ${pc(b.endPct)}, ${pc(b.straightDeployPct)} sui rettilinei.`); }
    }
    const issues = this.candidates(car).slice(0, 4).map((c) => c.text.replace(/\.$/, ''));
    lines.push(`Valutazione: ${issues.length ? issues.join('; ') : 'nessun problema di energia'}.`);
    if (/rettiline|curv|dove/i.test(question) && L.straights.length) {
      lines.push(`Energia per rettilineo (ultimo giro): ${L.straights.map((s) => `${s.label} ${Math.round(s.len)} m ${mj(s.deployedJ)}`).join('; ')}.`);
    }
    return lines.join('\n');
  }
}
