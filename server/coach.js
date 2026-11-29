// Coach di guida: per ogni curva confronta il pilota con chi la fa meglio nella sessione
// (frenata, velocità, gas, sterzo, traiettoria) e trasforma le differenze in consigli.
// Tiene anche il report di sessione: curve ordinate per tempo perso, costanza, dettagli per i grafici.

import { EventEmitter } from 'node:events';
import { detectCorners, cornerMetrics, compareCorner, lineOffsets, spokenGap, selfFindings } from './corners.js';
import * as D from '../public/js/shared/derive.js';
import { surname } from '../public/js/format.js';
import { labelCorners, spokenCorner } from './tracks.js';
import { t } from '../public/js/shared/i18n.js';

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
// la curva chiesta a voce ("curva 5") corrisponde all'etichetta ufficiale se c'è, altrimenti al numero dell'app
const labelHas = (c, num) => String(c.label ?? c.n).split(/[-/]/).some((x) => parseInt(x, 10) === num);

const SEG_BEFORE = 160; // metri di traccia salvati prima e dopo ogni curva (per i grafici)
const SEG_AFTER = 60;

function segment(pts, c) {
  return pts.filter((p) => p.d >= c.entry - SEG_BEFORE && p.d <= c.exit + SEG_AFTER);
}

function thin(pts, max = 400) {
  if (pts.length <= max) return pts;
  const step = pts.length / max;
  return Array.from({ length: max }, (_, i) => pts[Math.floor(i * step)]);
}

const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
const std = (a) => { const m = mean(a); return Math.sqrt(mean(a.map((x) => (x - m) ** 2))); };

export class Coach extends EventEmitter {
  constructor({ state, tracer }) {
    super();
    this.state = state;
    this.trackCache = new Map(); // curve per circuito: restano valide tra prove, qualifica e gara
    this.#reset(null);
    tracer.on('lap', (lap) => this.#onLap(lap));
  }

  #reset(sessionUID) {
    this.sessionUID = sessionUID;
    this.corners = null;
    this.refInfo = null;
    this.best = []; // per curva: il migliore della sessione { time, car, lap, metrics, seg }
    this.carBest = {}; // per vettura, per curva: { time, lap, metrics, seg }
    this.carTimes = {}; // per vettura, per curva: tempi dei giri validi (per media e costanza)
    this.last = {}; // per vettura: ultimo giro misurato senza soste ai box { lap, time, valid, pit, metrics, pts }
    this.pending = {};
    this.sawFlying = {};
  }

  #data() {
    const s = this.state;
    return { p: s.latest, histories: s.histories, header: s.header };
  }

  name(car) {
    return surname(D.driverName(this.#data(), car));
  }

  player() {
    return D.playerIdx(this.#data());
  }

  #onLap(lap) {
    if (this.state.sessionUID !== this.sessionUID) this.#reset(this.state.sessionUID);
    if (!this.corners) {
      const key = `${this.state.latest[1]?.trackId ?? 'x'}:${lap.trackLen}`;
      const cached = this.trackCache.get(key);
      if (cached) {
        this.corners = cached.corners;
        this.refInfo = cached.refInfo;
      } else if (lap.valid && !lap.pit) {
        const cs = detectCorners(lap.pts, lap.trackLen);
        if (cs.length >= 3) {
          const s = this.state.latest[1];
          for (const c of cs) c.sector = !s ? null : c.apex < s.sector2LapDistanceStart ? 1 : c.apex < s.sector3LapDistanceStart ? 2 : 3;
          // numerazione e nomi ufficiali delle curve (data/tracks.json), se il circuito è noto
          this.corners = labelCorners(cs, this.state.latest[1]?.trackId, lap.trackLen);
          this.refInfo = { car: lap.car, lap: lap.lap, trackLen: lap.trackLen };
          this.trackCache.set(key, { corners: this.corners, refInfo: this.refInfo });
        }
      }
      if (!this.corners) {
        this.pending[lap.car] = lap;
        return;
      }
      const queued = Object.values(this.pending);
      this.pending = {};
      for (const q of queued) this.#process(q, false);
    }
    this.#process(lap, true);
  }

  #process(lap, notify) {
    const metrics = this.corners.map((c) => cornerMetrics(lap.pts, c));
    // i giri con ingresso/uscita box falsano le curve: per l'analisi tengo l'ultimo giro senza soste
    // in prova/qualifica il gioco distingue i giri lanciati: dopo il primo, i giri di lancio non contano per l'analisi
    if (lap.flying) (this.sawFlying ||= {})[lap.car] = true;
    const counts = !lap.pit && (lap.flying || !this.sawFlying?.[lap.car]);
    if (counts) this.last[lap.car] = { lap: lap.lap, time: lap.time, valid: lap.valid, pit: lap.pit, metrics, pts: lap.pts };
    if (lap.valid && !lap.pit) {
      const mine = (this.carBest[lap.car] ||= []);
      const times = (this.carTimes[lap.car] ||= this.corners.map(() => []));
      metrics.forEach((m, k) => {
        if (!m) return;
        times[k].push(m.time);
        const c = this.corners[k];
        if (!this.best[k] || m.time < this.best[k].time) this.best[k] = { time: m.time, car: lap.car, lap: lap.lap, metrics: m, seg: segment(lap.pts, c) };
        if (!mine[k] || m.time < mine[k].time) mine[k] = { time: m.time, lap: lap.lap, metrics: m, seg: segment(lap.pts, c) };
      });
    }
    // per l'archivio: misure di ogni curva di ogni giro, di ogni vettura
    this.emit('lapAnalysed', { car: lap.car, lap: lap.lap, sessionUID: lap.sessionUID ?? this.sessionUID, valid: lap.valid, pit: lap.pit, corners: this.corners, metrics });
    if (!notify) return;
    if (lap.car === this.player()) this.emit('playerLap', { lap: lap.lap, valid: lap.valid, pit: lap.pit, flying: lap.flying, analysis: this.analysis(lap.car) });
    this.emit('update');
  }

  // Confronto di una curva: le mie misure contro il migliore della sessione
  #compare(car, k, mineMetrics, minePts) {
    const c = this.corners[k];
    const ref = this.best[k];
    if (!mineMetrics || !ref) return { ref: null, delta: null, fastest: false, line: null, findings: selfFindings(mineMetrics).map(({ key, text, short }) => ({ key, text, short })) };
    const fastest = ref.car === car;
    const line = fastest ? null : lineOffsets(minePts, ref.seg, c, ref.metrics);
    const delta = (mineMetrics.time - ref.time) / 1000;
    const relevant = !fastest && delta >= 0.03; // sotto i 3 centesimi le differenze sono rumore
    return {
      ref: { car: ref.car, name: this.name(ref.car), lap: ref.lap, time: ref.time, metrics: ref.metrics },
      delta,
      fastest,
      line,
      findings: (relevant ? compareCorner(mineMetrics, ref.metrics, line) : selfFindings(mineMetrics)).map(({ key, text, short }) => ({ key, text, short })),
    };
  }

  // Analisi dell'ultimo giro di una vettura, curva per curva
  analysis(car) {
    const L = this.last[car];
    if (!this.corners || !L) return null;
    const rows = this.corners.map((c, k) => {
      const mine = L.metrics[k];
      return { n: c.n, label: c.label ?? String(c.n), name: c.name ?? null, entry: c.entry, apex: c.apex, exit: c.exit, sector: c.sector, dir: c.dir, mine, ...this.#compare(car, k, mine, L.pts) };
    });
    const measured = rows.filter((r) => r.delta != null);
    const lost = measured.reduce((a, r) => a + Math.max(0, r.delta), 0);
    const worst = [...measured].filter((r) => r.delta >= 0.03 && !r.fastest).sort((a, b) => b.delta - a.delta).slice(0, 3).map((r) => r.n);
    return { car, lap: L.lap, lapTime: L.time, valid: L.valid, pit: L.pit, rows, lost, worst };
  }

  // Report di sessione: per ogni curva il tuo migliore, la media, la costanza e il distacco dal più veloce
  report(car) {
    if (!this.corners) return null;
    const last = this.analysis(car);
    const times = this.carTimes[car] || [];
    const rows = this.corners.map((c, k) => {
      const ref = this.best[k];
      const mine = this.carBest[car]?.[k];
      const t = times[k] || [];
      const lastRow = last?.rows[k];
      return {
        n: c.n, label: c.label ?? String(c.n), name: c.name ?? null, sector: c.sector, dir: c.dir, apex: c.apex,
        sessionBest: ref ? { time: ref.time, car: ref.car, name: this.name(ref.car) } : null,
        myBest: mine?.time ?? null,
        myAvg: t.length ? mean(t) : null,
        spread: t.length >= 2 ? std(t) : null,
        laps: t.length,
        bestDelta: mine && ref ? (mine.time - ref.time) / 1000 : null,
        lastDelta: lastRow?.delta ?? null,
        fastest: !!ref && ref.car === car,
        findings: lastRow?.findings ?? [],
      };
    });
    const potential = rows.reduce((a, r) => a + Math.max(0, r.bestDelta ?? 0), 0);
    return { car, name: this.name(car), laps: Math.max(0, ...rows.map((r) => r.laps)), potential, rows };
  }

  // Dettaglio di una curva per i grafici: tratto mio (ultimo giro o mio migliore) e del più veloce
  cornerDetail(car, n, which = 'last') {
    const k = this.corners?.findIndex((c) => c.n === n);
    if (k == null || k < 0) return null;
    const c = this.corners[k];
    let minePts = null, mineMetrics = null, lap = null;
    if (which === 'best' && this.carBest[car]?.[k]) {
      const b = this.carBest[car][k];
      minePts = b.seg; mineMetrics = b.metrics; lap = b.lap;
    } else if (this.last[car]) {
      minePts = segment(this.last[car].pts, c); mineMetrics = this.last[car].metrics[k]; lap = this.last[car].lap;
    }
    const cmp = this.#compare(car, k, mineMetrics, minePts);
    const ref = this.best[k];
    return {
      corner: c, which, lap,
      mine: minePts ? { name: this.name(car), metrics: mineMetrics, pts: thin(minePts) } : null,
      ref: ref ? { ...cmp.ref, pts: thin(ref.seg) } : null,
      delta: cmp.delta, fastest: cmp.fastest, line: cmp.line, findings: cmp.findings,
    };
  }

  // Consiglio breve da dire alla radio (null se non c'è niente di utile)
  tip(analysis, previous = null) {
    if (!analysis) return null;
    const parts = [];
    if (previous) {
      const r = analysis.rows.find((x) => x.n === previous.corner);
      if (r?.delta != null && previous.delta - r.delta >= 0.05) parts.push(t('{c} meglio.', { c: cap(spokenCorner(r)) }));
    }
    const useful = analysis.rows.filter((r) => r.delta != null && r.delta >= 0.08 && r.findings.length).sort((a, b) => b.delta - a.delta);
    const target = useful.find((r) => r.n !== previous?.corner) || useful[0];
    if (target) parts.push(t('{c}, {gap}: {tip}.', { c: cap(spokenCorner(target)), gap: spokenGap(target.delta), tip: target.findings[0].text }));
    if (!parts.length) return null;
    return { text: parts.join(' '), corner: target?.n ?? previous?.corner, delta: target?.delta ?? null };
  }

  snapshot(car) {
    const c = car ?? this.player();
    const a = this.analysis(c);
    // nella panoramica non servono le misure del riferimento: si chiedono col dettaglio della curva
    const light = a && { ...a, rows: a.rows.map(({ ref, ...r }) => ({ ...r, ref: ref && { car: ref.car, name: ref.name, time: ref.time } })) };
    return {
      corners: this.corners,
      reference: this.refInfo ? { ...this.refInfo, name: this.name(this.refInfo.car) } : null,
      car: c,
      analysis: light,
      report: this.report(c),
    };
  }
}

// Sezione del briefing per l'LLM: dove perdo tempo e perché
// all = true: dettaglio di tutte le curve (per i modelli che accettano molti dati, come Gemini)
export function coachBriefing(coach, car, question = '', { all = false } = {}) {
  if (!coach?.corners) return 'ANALISI GUIDA: non ancora disponibile (serve almeno un giro pulito per riconoscere le curve).';
  const a = coach.analysis(car);
  if (!a) return `ANALISI GUIDA: ${coach.corners.length} curve riconosciute; serve un tuo giro completo per il confronto.`;
  const m1 = (v) => (v != null ? `${Math.round(v)} m` : 'n.d.');
  const fmt = (r) => {
    const m = r.mine, f = r.ref.metrics;
    const bits = [
      `frenata a ${m1(m.brakeD)} (lui ${m1(f.brakeD)})`, `freno max ${m.brakePeak}% (${f.brakePeak}%)`,
      `minima ${m.minV} km/h (${f.minV})`, `gas pieno a ${m1(m.throttleD)} (${m1(f.throttleD)})`,
      `uscita ${m.exitV} km/h (${f.exitV})`, `marcia ${m.minGear ?? '?'}ª (${f.minGear ?? '?'}ª)`,
      `freno mentre sterzi ${(m.trailMs / 1000).toFixed(1)} s (${(f.trailMs / 1000).toFixed(1)} s)`,
      `correzioni sterzo ${m.corrections ?? '?'} (${f.corrections ?? '?'})`,
      `cordoli entrata/uscita ${(m.kerbInMs ?? 0) / 1000}/${(m.kerbOutMs ?? 0) / 1000} s (${(f.kerbInMs ?? 0) / 1000}/${(f.kerbOutMs ?? 0) / 1000} s)`,
      ...(m.lockMs != null ? [`bloccaggi ${(m.lockMs / 1000).toFixed(2)} s${m.lockWheel ? ` (${m.lockWheel})` : ''}`, `pattinamento in uscita ${(m.spinMs / 1000).toFixed(2)} s`] : []),
      ...(m.offMs ? [`fuori pista ${(m.offMs / 1000).toFixed(2)} s ${m.offPhase ?? ''}`] : []),
    ];
    if (r.line) bits.push(`traiettoria rispetto a lui (+ = più interno): inserimento ${r.line.in ?? '?'} m, corda ${r.line.apex ?? '?'} m, uscita ${r.line.out ?? '?'} m`);
    return `Curva ${r.label}${r.name ? ` ${r.name}` : ''}${r.dir ? `, a ${r.dir}` : ''} (${Math.round(r.apex)} m, settore ${r.sector ?? '?'}): ${r.fastest ? 'sei il più veloce' : `perdi ${r.delta.toFixed(2)} s su ${r.ref.name}`}; ${bits.join(', ')}.${r.findings.length ? ` Diagnosi: ${r.findings.map((x) => x.short).join('; ')}.` : ''}`;
  };
  const lines = [`ANALISI GUIDA (tuo giro ${a.lap}${a.valid ? '' : ', non valido'} contro il più veloce in ogni curva della sessione; curve con la numerazione ufficiale del circuito quando disponibile):`];
  lines.push(`Tempo perso nelle curve: ${a.lost.toFixed(2)} s. Per curva: ${a.rows.filter((r) => r.delta != null).map((r) => `${r.label} ${r.fastest ? 'migliore' : `${r.delta >= 0 ? '+' : ''}${r.delta.toFixed(2)}`}`).join(', ')}.`);
  const rep = coach.report(car);
  if (rep?.laps >= 2) {
    const top = [...rep.rows].filter((r) => r.bestDelta != null && !r.fastest).sort((x, y) => y.bestDelta - x.bestDelta).slice(0, 4);
    lines.push(`REPORT SESSIONE (${rep.laps} giri validi): potenziale nelle curve ${rep.potential.toFixed(2)} s; curve peggiori col tuo miglior passaggio: ${top.map((r) => `${r.label} +${r.bestDelta.toFixed(2)} s (costanza ±${r.spread != null ? (r.spread / 1000).toFixed(2) : '?'} s)`).join(', ')}.`);
  }
  const asked = [...String(question).matchAll(/curv[ae]\s*(\d+)/gi)].map((x) => Number(x[1]));
  const lower = String(question).toLowerCase();
  for (const r of a.rows) {
    const wanted = all || a.worst.includes(r.n) || asked.some((num) => labelHas(r, num)) || (r.name && r.name.split(' / ').some((nm) => lower.includes(nm.toLowerCase())));
    if (wanted && r.mine && r.ref) lines.push(fmt(r));
  }
  return lines.join('\n');
}
