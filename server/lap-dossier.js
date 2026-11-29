// Dossier del giro: i dati del giro calcolati dal codice sui dati del gioco (curve, settori, gomme, energia,
// strategia, qualifica, long run), ognuno con un identificativo, più gli spunti di analisi per tipo di sessione.
// Il modello li usa come vuole: è materiale di lavoro, non un elenco obbligatorio.

import * as D from '../public/js/shared/derive.js';
import { compound, SESSION_TYPES, TRACKS } from '../public/js/shared/constants.js';
import { lapTime, surname } from '../public/js/format.js';
import { FUEL_S_PER_KG } from './strategy.js';

// ---------------------------------------------------------------- domande
export const QUESTIONS = {
  guida: [
    ['G1', 'Com\'è andato il giro rispetto al mio migliore, al giro ideale e al migliore della sessione? In quale settore sta la differenza?'],
    ['G2', 'Dove ho perso più tempo (al massimo 3 curve) e perché, con i numeri (frenata, velocità minima, gas, marcia, traiettoria, errori)?'],
    ['G3', 'L\'errore principale si ripete o è isolato?'],
    ['G4', 'Le istruzioni date nei giri precedenti hanno funzionato?'],
    ['G5', 'Dove sono meno costante tra un giro e l\'altro?'],
    ['G6', 'Gomme e bilanciamento: temperature nella finestra? Sottosterzo o sovrasterzo da correggere con la guida?'],
    ['G7', 'Energia: come l\'ho usata e recuperata? Sprechi, batteria a secco, overtake?'],
    ['G8', 'Limiti della pista, avvertimenti e penalità.'],
  ],
  gara: [
    ['S1', 'Passo rispetto a chi è davanti e dietro, e tendenza dei distacchi.'],
    ['S2', 'Degrado reale contro quello previsto: quanto durano ancora le gomme, c\'è rischio di crollo?'],
    ['S3', 'Il piano di soste è ancora il migliore? Finestra e alternative.'],
    ['S4', 'Se mi fermo adesso, dove rientro e dietro a chi? Conviene?'],
    ['S5', 'Minacce e opportunità di undercut o overcut con i vicini.'],
    ['S6', 'Carburante ed energia: margini e piano per attacco e difesa.'],
    ['S7', 'Meteo: arriva la pioggia? Quando cambiare gomme?'],
    ['S8', 'Decisione di strategia per i prossimi giri.'],
  ],
  qualifica: [
    ['Q1', 'Sono dentro al taglio? Con quale margine e su chi?'],
    ['Q2', 'Quanto tempo e quanti tentativi restano? Quando uscire?'],
    ['Q3', 'La pista sta migliorando? Conviene aspettare o uscire subito?'],
    ['Q4', 'Che gomme restano per i prossimi tentativi?'],
    ['Q5', 'Il giro di lancio ha preparato bene batteria e gomme?'],
  ],
  prove: [
    ['P1', 'Cosa provare nel prossimo run (mescola, carico di benzina, energia, curve da lavorare)?'],
    ['P2', 'Long run: passo e degrado contro i migliori?'],
    ['P3', 'Che indicazioni di assetto vengono dalle curve (sottosterzo, sovrasterzo, trazione, frenata)?'],
    ['P4', 'Cosa portare in qualifica e in gara?'],
  ],
};

// Metriche delle curve che un'istruzione può chiedere di cambiare (chiave di cornerMetrics)
export const METRICS = {
  frenata: { key: 'brakeD', unit: 'm', label: 'punto di frenata' },
  minima: { key: 'minV', unit: 'km/h', label: 'velocità minima' },
  gas: { key: 'throttleD', unit: 'm', label: 'apertura del gas' },
  marcia: { key: 'minGear', unit: '', label: 'marcia minima' },
  uscita: { key: 'exitV', unit: 'km/h', label: 'velocità in uscita' },
};

const s3 = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(3);
const s2 = (v) => (v > 0 ? '+' : v < 0 ? '−' : '') + Math.abs(v).toFixed(2);
const r0 = (v) => (v == null || !Number.isFinite(v) ? 'n.d.' : String(Math.round(v)));
const MJ = (j) => (j == null ? 'n.d.' : (j / 1e6).toFixed(2));
const pc = (f) => (f == null ? 'n.d.' : `${Math.round(f * 100)}%`);
const WHEELS = ['posteriore sinistra', 'posteriore destra', 'anteriore sinistra', 'anteriore destra'];

const nice = (n) => (n === n.toUpperCase() ? n.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (m) => m.toUpperCase()) : n);

// ---------------------------------------------------------------- costruzione
// d: dati (latest, histories, …) · lap: evento 'lap' del tracciatore · balance: deriva per curva (vedi lap-analyst)
export function buildDossier({ d, car, lap, kind, coach = null, energy = null, strategy = null, memory = null, balance = null }) {
  const facts = [];
  const add = (area, text) => { const id = `F${facts.length + 1}`; facts.push({ id, area, text }); return id; };
  const name = (i) => nice(surname(D.driverName(d, i)));
  const sess = D.sessionOf(d);
  const l = D.lapOf(d, car);
  const corners = [];

  add('sessione', `${SESSION_TYPES[sess?.sessionType] ?? 'Sessione'} a ${TRACKS[sess?.trackId] ?? 'pista sconosciuta'}, giro ${lap.lap} appena completato${l ? `, posizione P${l.carPosition}` : ''}.${lap.pit ? ' Giro con ingresso o uscita dai box.' : ''}${lap.flying ? ' Giro lanciato.' : ''}`);

  // ---- guida
  const a = coach?.analysis?.(car);
  const driving = !!a && a.lap === lap.lap && !lap.pit;
  if (lap.time > 0) {
    const best = D.bestLap(d, car);
    const bs = D.bestSectors(d, car);
    const ideal = bs.every((x) => x > 0) ? bs[0] + bs[1] + bs[2] : null;
    const sb = D.sessionBests(d);
    const parts = [`Tempo del giro ${lapTime(lap.time)}${lap.valid ? '' : ' (non valido)'}`];
    if (best) parts.push(`mio migliore ${lapTime(best)} (${s3((lap.time - best) / 1000)} s)`);
    if (ideal) parts.push(`giro ideale con i miei settori migliori ${lapTime(ideal)} (${s3((lap.time - ideal) / 1000)} s)`);
    if (sb.lap) parts.push(`migliore della sessione ${lapTime(sb.lap)} di ${name(sb.lapCar)} (${s3((lap.time - sb.lap) / 1000)} s)`);
    add('guida', `${parts.join('; ')}.`);
    const h = d.histories?.[car]?.lapHistoryData?.[lap.lap - 1];
    if (h && bs.every((x) => x > 0)) {
      const sec = [h.sector1TimeInMS, h.sector2TimeInMS, h.sector3TimeInMS];
      if (sec.every((x) => x > 0)) {
        const worst = sec.map((x, k) => ({ k, d: (x - bs[k]) / 1000 })).sort((a2, b2) => b2.d - a2.d)[0];
        add('guida', `Settori del giro: ${sec.map((x, k) => `S${k + 1} ${(x / 1000).toFixed(3)} s (${s3((x - bs[k]) / 1000)} sul mio migliore)`).join(', ')}.${worst.d > 0.05 ? ` La differenza maggiore è nel settore ${worst.k + 1}.` : ''}`);
      }
    }
  }
  if (driving) {
    for (const r of a.rows) corners.push({ label: r.label, name: r.name });
    const lost = a.rows.filter((r) => r.delta != null && r.delta >= 0.03 && !r.fastest).sort((x, y) => y.delta - x.delta).slice(0, 5);
    for (const r of lost) add('guida', cornerFact(r));
    const fast = a.rows.filter((r) => r.fastest).map((r) => r.label);
    if (fast.length) add('guida', `Sei il più veloce della sessione in curva ${fast.join(', ')}.`);
    if (a.lost > 0) add('guida', `Tempo perso in tutte le curve rispetto ai migliori passaggi della sessione: ${a.lost.toFixed(2)} s.`);
    // ricorrenza: dalla memoria delle curve degli ultimi giri
    for (const r of lost.slice(0, 3)) {
      const hist = memory?.cornerHistory?.[r.label] || [];
      const recent = hist.slice(-4);
      if (recent.length >= 2) {
        const bad = recent.filter((x) => x.delta >= 0.05).length;
        add('guida', `Curva ${r.label}: perdita di almeno 0.05 s in ${bad} degli ultimi ${recent.length} giri precedenti (${bad >= Math.ceil(recent.length / 2) ? 'errore ricorrente' : 'non ricorrente'}).`);
      }
    }
    // costanza
    const rep = coach.report?.(car);
    const spread = (rep?.rows || []).filter((r) => r.spread != null && r.laps >= 3).sort((x, y) => y.spread - x.spread).slice(0, 3);
    if (spread.length) add('guida', `Costanza (deviazione del tempo in curva tra i giri): ${spread.map((r) => `curva ${r.label} ±${(r.spread / 1000).toFixed(2)} s su ${r.laps} giri`).join(', ')}.`);
    // istruzioni aperte: prima e dopo (senza istruzioni, la risposta è certa e la scrive il codice)
    for (const ins of memory?.instructions || []) {
      const row = a.rows.find((r) => r.label === ins.corner);
      const m = METRICS[ins.metric];
      if (!row?.mine || !m) continue;
      const now = row.mine[m.key];
      const tNow = row.mine.time;
      const bits = [`Istruzione del giro ${ins.lapGiven} per la curva ${ins.corner} (${m.label}: ${ins.text})`];
      if (ins.before != null && now != null) {
        const dd = Math.round(now - ins.before);
        // per frenata e gas conta lo spostamento (più tardi = punto più avanti nel giro), non la posizione assoluta
        if (m.unit === 'm') bits.push(`${m.label} spostato di ${Math.abs(dd)} m ${dd > 0 ? 'più tardi' : dd < 0 ? 'prima' : '(invariato)'} rispetto al giro dell'istruzione`);
        else bits.push(`${m.label} da ${r0(ins.before)} a ${r0(now)} ${m.unit}`);
      }
      if (ins.beforeTime != null && tNow != null) bits.push(`tempo in curva prima ${(ins.beforeTime / 1000).toFixed(2)} s, ora ${(tNow / 1000).toFixed(2)} s (${s2((tNow - ins.beforeTime) / 1000)} s)`);
      add('guida', `${bits.join('; ')}.`);
    }
  }
  // gomme e bilanciamento
  const t = D.telOf(d, car), st = D.statusOf(d, car), dmg = D.damageOf(d, car);
  if (t && st) {
    const wet = st.visualTyreCompound === 7 || st.visualTyreCompound === 8;
    const surf = t.tyresSurfaceTemperature, inner = t.tyresInnerTemperature;
    add('gomme', `Gomme ${compound(st.visualTyreCompound).name} da ${st.tyresAgeLaps} giri. Temperatura di superficie °C: ${surf.map((v, w) => `${WHEELS[w]} ${v}`).join(', ')}; interna: ${inner.map((v, w) => `${WHEELS[w]} ${v}`).join(', ')}. Finestra indicativa in superficie ${wet ? '45-100' : '75-115'} °C.${dmg ? ` Usura: ${dmg.tyresWear.map((v, w) => `${WHEELS[w]} ${Math.round(v)}%`).join(', ')}.` : ''}`);
  }
  if (balance?.samples >= 20) {
    const tend = balance.front - balance.rear;
    const what = tend > 0.4 ? 'tendenza al sottosterzo' : tend < -0.4 ? 'tendenza al sovrasterzo' : 'macchina bilanciata';
    const worst = (balance.corners || []).filter((c) => Math.abs(c.diff) > 0.6).sort((x, y) => Math.abs(y.diff) - Math.abs(x.diff)).slice(0, 3);
    add('gomme', `Bilanciamento in curva (angolo di deriva medio, gradi): anteriore ${balance.front.toFixed(1)}, posteriore ${balance.rear.toFixed(1)}: ${what}.${worst.length ? ` Curve più sbilanciate: ${worst.map((c) => `${c.label} ${c.diff > 0 ? 'sottosterzo' : 'sovrasterzo'} (${s2(c.diff)} gradi)`).join(', ')}.` : ''}`);
  }
  // energia
  const e = energy?.lapSummary?.(car, lap.lap);
  if (e && !e.restricted) {
    add('energia', `Energia nel giro: usata ${MJ(e.deployedJ)} MJ, recuperata ${MJ(e.harvestedJ)} MJ${e.harvestLimitJ ? ` su un limite di ${MJ(e.harvestLimitJ)} MJ (${pc(e.limitUsedPct)} del limite)` : ''}; batteria ${pc(e.startPct)} a inizio giro, ${pc(e.endPct)} a fine giro. Energia usata sui rettilinei ${pc(e.straightDeployPct)}, in uscita di curva ${pc(e.exitDeployPct)}, in curva prima della corda (sprecata) ${pc(e.cornerDeployPct)}.${e.dryStraights?.length ? ` Batteria a secco su: ${e.dryStraights.map((x) => x.label).join(', ')}.` : ''}${e.overtake?.ms ? ` Overtake usato per ${Math.round(e.overtake.dist)} m.` : ''}${e.overtake?.missed ? ' Overtake disponibile ma non usato.' : ''}`);
  }
  if (l) add('guida', `Avvertimenti per i limiti della pista ${l.cornerCuttingWarnings}, avvertimenti totali ${l.totalWarnings}, penalità ${l.penalties} s${l.numUnservedDriveThroughPens ? `, drive through da scontare ${l.numUnservedDriveThroughPens}` : ''}${l.numUnservedStopGoPens ? `, stop and go da scontare ${l.numUnservedStopGoPens}` : ''}.`);

  // ---- strategia
  const sa = strategy?.analysis?.(car);
  if (sa?.race) {
    add('strategia', `Gara: ${sa.lapsLeft} giri alla fine (compreso quello in corso).`);
    const pace = (i) => {
      const laps = strategy.cleanLaps(i).slice(-3);
      return laps.length >= 2 ? laps.reduce((x, y) => x + y.t, 0) / laps.length : null;
    };
    const me = pace(car);
    const parts = [];
    if (me) parts.push(`io ${me.toFixed(3)} s`);
    for (const [side, x] of [['davanti', sa.ahead], ['dietro', sa.behind]]) {
      if (!x) continue;
      const p = pace(x.car);
      parts.push(`${x.name} (${side}, a ${x.gap.toFixed(1)} s${x.trend != null ? `, distacco ${x.trend > 0 ? '+' : ''}${x.trend.toFixed(2)} s/giro` : ''}${x.lapsTo1s != null ? `, a 1 s tra ${x.lapsTo1s} giri` : ''}) ${p ? `${p.toFixed(3)} s` : 'passo n.d.'}`);
    }
    if (parts.length) add('strategia', `Passo medio degli ultimi giri puliti: ${parts.join('; ')}.`);
    const m = sa.models?.[sa.cur.compound];
    if (m) {
      const pred = m.base != null ? m.base + m.deg * (lap.start?.tyreAge ?? sa.tyre.age) + (lap.start?.fuel != null ? lap.start.fuel * FUEL_S_PER_KG : 0) : null;
      add('strategia', `Gomma ${compound(sa.cur.compound).name} da ${sa.tyre.age} giri: degrado ${m.deg.toFixed(3)} s/giro (${m.degFrom}), vita utile ~${m.life} giri${sa.tyre.lapsToLife != null ? ` (${sa.tyre.lapsToLife} giri rimasti)` : ''}${sa.tyre.lapsTo70 != null ? `, 70% di usura tra ${sa.tyre.lapsTo70} giri` : ''}.${pred && lap.time > 0 && !lap.pit ? ` Ultimo giro ${(lap.time / 1000).toFixed(3)} s contro ${pred.toFixed(3)} s previsti dal modello (${s3(lap.time / 1000 - pred)} s).` : ''}`);
    }
    add('strategia', `Perdita al pit ${sa.pitLoss.s.toFixed(1)} s (${sa.pitLoss.from}${sa.pitLoss.n ? `, su ${sa.pitLoss.n} soste` : ''}).`);
    const plan = sa.plan;
    if (plan?.best) {
      const fmt = (p) => (p ? `${p.stops.map((x) => `box al giro ${x.lap} per ${compound(x.compound).name}`).join(', ') || 'nessuna sosta'} (tempo totale stimato ${p.total.toFixed(1)} s)` : null);
      const same = (p) => p && JSON.stringify(p.stops) === JSON.stringify(plan.best.stops);
      const alt = [['1 sosta', plan.oneStop], ['2 soste', plan.twoStop], ['nessuna sosta', plan.noStop]]
        .filter(([, p]) => p && !same(p)).map(([k, p]) => `${k}: ${fmt(p)}`);
      add('strategia', `Piano migliore calcolato: ${fmt(plan.best)}.${plan.window ? ` Finestra entro 1 s dal migliore: giri ${plan.window.from}-${plan.window.to}.` : ''}${alt.length ? ` Alternative: ${alt.join('; ')}.` : ''}${plan.need2 ? ' Obbligo di usare un\'altra mescola da asciutto.' : ''}${plan.gameWindow ? ` Finestra indicata dal gioco: giri ${plan.gameWindow.ideal}-${plan.gameWindow.latest}.` : ''}`);
    }
    if (sa.rejoin) add('strategia', `Se mi fermo adesso rientro P${sa.rejoin.position}${sa.rejoin.ahead ? `, ${sa.rejoin.ahead.gap.toFixed(1)} s dietro ${sa.rejoin.ahead.name}` : ''}${sa.rejoin.behind ? `, ${sa.rejoin.behind.gap.toFixed(1)} s davanti a ${sa.rejoin.behind.name}` : ''}.`);
    for (const [side, x] of [['Davanti', sa.ahead], ['Dietro', sa.behind]]) {
      if (!x) continue;
      add('strategia', `${side}: ${x.name}, ${x.compound != null ? compound(x.compound).name : 'gomma n.d.'} da ${x.age ?? 'n.d.'} giri, ${x.stops} soste${x.inPit ? ', ora ai box' : ''}.${x.undercutGain != null ? ` Vantaggio di un giro con gomme nuove: ${x.undercutGain.toFixed(1)} s${x.undercutWorks ? ' (undercut possibile)' : ''}${x.undercutThreat ? ' (minaccia di undercut su di me)' : ''}.` : ''}`);
    }
    if (sa.fuel) add('strategia', `Carburante ${sa.fuel.kg.toFixed(1)} kg, margine ${sa.fuel.marginLaps.toFixed(1)} giri${sa.fuel.perLap ? `, consumo ${sa.fuel.perLap.toFixed(2)} kg/giro` : ''}${sa.fuel.saveKgPerLap ? `, da risparmiare ${sa.fuel.saveKgPerLap.toFixed(2)} kg/giro` : ''}.`);
    const w = sa.weather;
    if (w?.rainIn) add('strategia', `Pioggia prevista tra ${w.rainIn.min} minuti (circa ${w.rainIn.laps} giri), probabilità ${w.rainIn.pct}%${w.rainIn.heavy ? ', forte' : ''}.`);
    if (w?.dryIn) add('strategia', `Pista asciutta prevista tra ${w.dryIn.min} minuti (circa ${w.dryIn.laps} giri).`);
    if (!w?.rainIn && !w?.dryIn) add('strategia', 'Nessun cambio di meteo previsto.');
    if (sess?.safetyCarStatus) add('strategia', `${sess.safetyCarStatus === 2 ? 'Virtual safety car' : 'Safety car'} in corso: la sosta costa circa metà.`);
  }
  const q = strategy?.qualiStatus?.(car);
  if (q) {
    add('qualifica', `Qualifica: P${q.position ?? 'n.d.'}${q.cutoff ? `, passano i primi ${q.cutoff}` : ''}${q.margin != null ? `, margine ${s3(q.margin)} s su ${q.refName}` : ''}. Tempo rimasto ${Math.floor(q.timeLeft / 60)} min ${q.timeLeft % 60} s; un tentativo (giro di uscita più giro lanciato) richiede circa ${q.runNeedS} s.${q.evolution ? ` La pista migliora di ${(-q.evolution.per10min).toFixed(2)} s ogni 10 minuti.` : ''}`);
  }
  if (kind === 'qualifica' || kind === 'prove') {
    const sets = d.tyreSets?.[car]?.tyreSetData || [];
    const left = {};
    for (const s of sets) if (s.available && !s.fitted && s.wear < 10) left[compound(s.visualTyreCompound).name] = (left[compound(s.visualTyreCompound).name] || 0) + 1;
    if (Object.keys(left).length) add(kind, `Set di gomme nuove disponibili: ${Object.entries(left).map(([k, v]) => `${k} ${v}`).join(', ')}.`);
  }
  if (kind === 'prove') {
    const lr = strategy?.longRuns?.(car);
    if (lr?.mine?.length) add('prove', `Long run: ${lr.mine.map((r) => `${compound(r.compound).name} ${r.laps} giri, media ${r.avg.toFixed(3)} s, degrado ${r.deg != null ? `${r.deg.toFixed(3)} s/giro` : 'n.d.'}`).join('; ')}.${lr.best?.length ? ` Migliori degli altri (al netto della benzina): ${lr.best.map((r) => `${compound(r.compound).name} ${r.name} ${r.avgFuelCorr.toFixed(3)} s`).join('; ')}.` : ''}`);
  }

  // ---- domande
  const questions = [];
  if (driving || lap.time > 0) questions.push(...QUESTIONS.guida.filter(([id]) => driving || ['G1', 'G6', 'G7', 'G8'].includes(id)));
  if (sa?.race) questions.push(...QUESTIONS.gara);
  if (kind === 'qualifica') questions.push(...QUESTIONS.qualifica);
  if (kind === 'prove') questions.push(...QUESTIONS.prove);

  return {
    lap: lap.lap, kind, car, driving, facts, questions, corners,
    drivers: D.activeCars(d).map((i) => name(i)),
    text: renderDossier(facts, questions, memory),
  };
}

function cornerFact(r) {
  const m = r.mine || {}, ref = r.ref?.metrics || {};
  const who = nice(r.ref.name);
  const bits = [`Curva ${r.label}${r.name ? ` (${r.name})` : ''}${r.dir ? `, a ${r.dir}` : ''}, settore ${r.sector ?? 'n.d.'}: perdi ${r.delta.toFixed(2)} s su ${who}, il più veloce in questa curva (suo giro ${r.ref.lap})`];
  if (m.brakeD != null && ref.brakeD != null) {
    const diff = Math.round(ref.brakeD - m.brakeD);
    bits.push(diff > 0 ? `freni ${diff} m prima di ${who}` : diff < 0 ? `freni ${-diff} m più tardi di ${who}` : `freni nello stesso punto di ${who}`);
  }
  if (m.minV != null && ref.minV != null) bits.push(`velocità minima ${m.minV} km/h contro ${ref.minV} km/h`);
  if (m.throttleD != null && ref.throttleD != null) {
    const diff = Math.round(m.throttleD - ref.throttleD);
    bits.push(diff > 0 ? `apri il gas ${diff} m più tardi di ${who}` : diff < 0 ? `apri il gas ${-diff} m prima di ${who}` : `apri il gas nello stesso punto di ${who}`);
  }
  if (m.minGear != null && ref.minGear != null && m.minGear !== ref.minGear) bits.push(`marcia minima ${m.minGear} contro ${ref.minGear}`);
  if (m.exitV != null && ref.exitV != null) bits.push(`velocità in uscita ${m.exitV} contro ${ref.exitV} km/h`);
  if (r.line && [r.line.in, r.line.apex, r.line.out].some((v) => v != null)) {
    bits.push(`traiettoria rispetto alla sua (metri, positivo = più largo): ingresso ${r.line.in ?? 'n.d.'}, corda ${r.line.apex ?? 'n.d.'}, uscita ${r.line.out ?? 'n.d.'}`);
  }
  if (r.findings?.length) bits.push(`diagnosi: ${r.findings.map((f) => f.short || f.text).join('; ')}`);
  return `${bits.join('; ')}.`;
}

function renderDossier(facts, questions, memory) {
  const L = ['DATI DEL GIRO (calcolati dall\'app sui dati del gioco):'];
  for (const f of facts) L.push(`${f.id} [${f.area}] ${f.text}`);
  if (memory) {
    L.push('', 'MEMORIA DELL\'INGEGNERE (giri precedenti):');
    L.push(`Piano: ${memory.plan || 'nessuno'}`);
    if (memory.instructions?.length) L.push(`Istruzioni aperte: ${memory.instructions.map((i) => `curva ${i.corner} (${i.metric}): ${i.text}, data al giro ${i.lapGiven}`).join('; ')}`);
    if (memory.hypotheses?.length) L.push(`Ipotesi da verificare: ${memory.hypotheses.join('; ')}`);
    if (memory.laps?.length) L.push(`Giri precedenti: ${memory.laps.slice(-5).map((x) => `G${x.lap}: ${x.summary}`).join(' | ')}`);
    if (memory.said?.length) L.push(`Già detto via radio: ${memory.said.slice(-4).map((x) => `G${x.lap} "${x.text}"`).join(' | ')}`);
    if (memory.notes) L.push(memory.notes);
  }
  L.push('', 'SPUNTI (domande che un ingegnere si fa dopo un giro: usale come credi):');
  for (const [id, text] of questions) L.push(`${id}. ${text}`);
  return L.join('\n');
}
