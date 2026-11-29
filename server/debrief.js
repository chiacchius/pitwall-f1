// Debrief di fine sessione: a sessione chiusa raccoglie tutto (giri, curve, energia, strategia, radio, weekend,
// note precedenti), chiede al modello un'analisi da ingegnere e la salva nell'archivio. Dal debrief nascono
// le "note sul pilota": abitudini ricorrenti per pista (o di stile) che l'ingegnere ricorda nelle sessioni dopo.
// Senza modello disponibile salva un debrief calcolato dall'app (curve, energia, strategia).

import { EventEmitter } from 'node:events';
import { stmt } from './archive/db.js';
import * as Q from './archive/queries.js';
import { coachBriefing } from './coach.js';
import { compound } from '../public/js/shared/constants.js';
import { t } from '../public/js/shared/i18n.js';

const MAX_NOTES_PER_TRACK = 12;
const MIN_LAPS = 2;
const TOPICS = new Set(['curva', 'energia', 'strategia', 'gomme', 'stile']);

const DEBRIEF_PROMPT = `Sei l'ingegnere di pista di un pilota nel videogioco F1 25 (stagione 2026). La sessione è appena finita: scrivi il debrief come un vero ingegnere di un top team, sui dati che ricevi (tutti presi dal gioco).

Rispondi SOLO con un oggetto JSON, in italiano, con questa forma:
{
  "sintesi": "3-5 frasi: com'è andata, i numeri chiave, la cosa più importante da cambiare",
  "positivi": ["2-4 cose fatte bene, con i numeri"],
  "da_migliorare": [
    {"area": "guida|energia|strategia|gomme", "curva": "etichetta della curva o null", "problema": "cosa succede, con i numeri", "azione": "UNA correzione concreta e misurabile", "guadagno_s": 0.0}
  ],
  "prossima_sessione": "piano concreto per la sessione successiva del weekend (prove → qualifica → gara), 2-4 frasi",
  "note_pilota": [
    {"argomento": "curva|energia|strategia|gomme|stile", "curva": "etichetta o null", "nota": "abitudine del pilota da ricordare nelle prossime sessioni, max 20 parole"}
  ]
}

Hai piena libertà di analisi: scegli tu cosa approfondire, quante voci mettere e come ordinarle, fai i calcoli e le stime che servono e usa la tua esperienza di F1 (se un numero è una tua stima, dillo). Il formato JSON serve solo all'app per mostrare il debrief. "note_pilota" sono le abitudini del pilota che vuoi ricordare nelle prossime sessioni.`;

export class Debriefer extends EventEmitter {
  constructor({ archive, engineer, sessionCtx, coach = null, energy = null, strategy = null, log = console, delayMs = 500 }) {
    super();
    this.archive = archive;
    this.engineer = engineer;
    this.coach = coach;
    this.energy = energy;
    this.strategy = strategy;
    this.log = log;
    this.delayMs = delayMs;
    this.running = new Set();
    sessionCtx?.on('end', (m) => this.#onEnd(m));
  }

  get db() {
    return this.archive && !this.archive.closed ? this.archive.db : null;
  }

  // La sessione è finita: i dati dal vivo vanno catturati subito (alla sessione dopo si azzerano)
  #onEnd(m) {
    if (!this.db || m.kind === 'timetrial' || m.kind === 'altro') return;
    const live = this.#liveSections(m.playerCarIndex);
    setTimeout(() => {
      this.archive.flush();
      const s = stmt(this.db, 'SELECT * FROM sessions WHERE uid = ?').get(m.sessionUID);
      if (!s) return; // sessione senza miei giri: eliminata dall'archivio
      this.run(s.id, { live }).catch((err) => this.log.warn?.(`[debrief] ${err.message}`));
    }, this.delayMs).unref?.();
  }

  #liveSections(car) {
    const out = {};
    const safe = (fn) => { try { return fn() || null; } catch { return null; } };
    if (this.coach) out.corners = safe(() => coachBriefing(this.coach, car, '', { all: true }));
    if (this.coach) out.report = safe(() => this.coach.report(car));
    if (this.energy) out.energy = safe(() => this.energy.briefing(car, ''));
    if (this.energy) out.energySummary = safe(() => this.energy.sessionSummary(car));
    if (this.strategy) out.strategy = safe(() => this.strategy.briefing(car));
    if (this.strategy) out.longRuns = safe(() => this.strategy.longRuns(car));
    out.radio = (this.engineer?.log || []).filter((e) => e.question && e.source !== 'coach').slice(-15)
      .map((e) => `${e.source === 'strategy' ? 'chiamata' : 'domanda'}: ${e.question} → ${e.answer ?? e.error ?? ''}`);
    return out;
  }

  // Genera (o rigenera) il debrief di una sessione dell'archivio
  async run(sessionId, { live = null } = {}) {
    const db = this.db;
    if (!db || this.running.has(sessionId)) return null;
    const s = Q.sessionRow(db, sessionId);
    if (!s) return null;
    const me = Q.carFor(s);
    const stats = Q.lapStats(db, s.id, me);
    if (stats.laps < MIN_LAPS) return null;
    this.running.add(sessionId);
    this.emit('status', { sessionId, status: 'running' });
    try {
      const dossier = this.dossier(s, live);
      let content = null, status = 'locale', model = null, error = null;
      if (this.engineer?.complete) {
        try {
          const r = await this.engineer.complete([
            { role: 'system', content: DEBRIEF_PROMPT },
            { role: 'user', content: dossier },
          ], { long: true });
          content = parseDebrief(r.text);
          if (content) { status = 'ok'; model = r.by; } else error = 'Risposta del modello non leggibile';
        } catch (err) {
          error = err.message;
        }
      }
      if (!content) content = this.localDebrief(s, live);
      const row = { session_id: s.id, weekend_key: s.weekend_key, track_id: s.track_id, kind: s.kind, created_at: Date.now(), status, model, content: JSON.stringify(content), error };
      stmt(db, `INSERT INTO debriefs (session_id, weekend_key, track_id, kind, created_at, status, model, content, error)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(session_id) DO UPDATE SET created_at = excluded.created_at, status = excluded.status, model = excluded.model,
          content = excluded.content, error = excluded.error`)
        .run(row.session_id, row.weekend_key, row.track_id, row.kind, row.created_at, row.status, row.model, row.content, row.error);
      if (status === 'ok') this.#saveNotes(s, content.note_pilota || []);
      const out = { sessionId: s.id, status, model, error, content, createdAt: row.created_at };
      this.emit('debrief', out);
      return out;
    } finally {
      this.running.delete(sessionId);
    }
  }

  get(sessionId) {
    const r = this.db && stmt(this.db, 'SELECT * FROM debriefs WHERE session_id = ?').get(sessionId);
    if (!r) return null;
    let content = null;
    try { content = JSON.parse(r.content); } catch { /* vuoto */ }
    return { sessionId, status: r.status, model: r.model, error: r.error, content, createdAt: r.created_at, running: this.running.has(sessionId) };
  }

  // ---------------------------------------------------------------- dossier per il modello
  dossier(s, live = null) {
    const db = this.db;
    const me = Q.carFor(s);
    const names = Q.nameMap(db, s);
    const fmt = (ms) => (ms > 0 ? `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}` : 'n.d.');
    const L = [];
    const st = Q.lapStats(db, s.id, me);
    const pos = Q.playerPosition(db, s);
    L.push(`SESSIONE: ${Q.sessionName(s.session_type)} (${s.kind}) a ${Q.trackName(s.track_id)} (${s.track_length} m). Pilota: ${names(me)}. ${st.laps} giri, ${st.validLaps} validi, migliore ${fmt(st.bestLapMs)}, media ${fmt(st.avgLapMs)}.${pos ? ` Posizione finale P${pos}.` : ''}`);
    const standings = Q.standings(db, s).slice(0, 22);
    if (standings.length) L.push(`CLASSIFICA: ${standings.map((r) => `P${r.position} ${names(r.car)}${r.bestLapMs ? ` ${fmt(r.bestLapMs)}` : ''}`).join('; ')}.`);
    const laps = stmt(db, 'SELECT * FROM laps WHERE session_id = ? AND car = ? AND time_ms > 0 ORDER BY lap').all(s.id, me);
    if (laps.length) {
      L.push(`I MIEI GIRI (giro tempo settori gomma/età benzina-kg, * = non valido, P = box):\n${laps.slice(-45).map((l) => {
        const c = l.compound != null ? compound(l.compound).short : '?';
        return `G${l.lap} ${fmt(l.time_ms)}${l.valid ? '' : '*'}${l.pit ? ' P' : ''} (${[l.s1_ms, l.s2_ms, l.s3_ms].map((x) => (x ? (x / 1000).toFixed(3) : '-')).join('/')}) ${c}/${l.tyre_age ?? '?'}${l.fuel_start != null ? ` ${Number(l.fuel_start).toFixed(1)}` : ''}`;
      }).join('\n')}`);
    }
    // curve: dall'analisi dal vivo (completa) o dall'archivio
    if (live?.corners) L.push(live.corners);
    else {
      const rep = Q.cornerReport(db, s, me, names).filter((r) => r.bestDeltaS != null).sort((a, b) => b.bestDeltaS - a.bestDeltaS);
      if (rep.length) L.push(`CURVE (mio migliore contro il migliore della sessione):\n${rep.map((r) => `${r.label}${r.name ? ` ${r.name}` : ''}: ${r.bestDeltaS > 0 ? `+${r.bestDeltaS.toFixed(3)} s su ${r.sessionBestName}` : 'il più veloce'}`).join('\n')}`);
    }
    if (live?.energy) L.push(live.energy);
    else {
      const en = Q.energyStats(db, s.id, me);
      if (en.laps) L.push(`ENERGIA (media per giro): usata ${(en.avgDeployedJ / 1e6).toFixed(2)} MJ, recuperata ${(en.avgHarvestedJ / 1e6).toFixed(2)} MJ su un limite di ${en.avgHarvestLimitJ ? (en.avgHarvestLimitJ / 1e6).toFixed(2) : 'n.d.'} MJ.`);
    }
    if (live?.strategy) L.push(live.strategy);
    if (live?.radio?.length) L.push(`RADIO DELLA SESSIONE:\n${live.radio.join('\n')}`);
    const wk = this.archive.weekendContext?.(s.weekend_key, null);
    const prev = (wk?.sessions || []).filter((x) => x.sessionId !== s.id && x.startedAt < s.started_at);
    if (prev.length) L.push(`SESSIONI PRECEDENTI DEL WEEKEND:\n${prev.map((x) => `- ${x.sessionName}: migliore ${fmt(x.bestLapMs)}${x.worstCorners?.length ? `, curve peggiori ${x.worstCorners.map((c) => `${c.label ?? c.n} +${c.deltaS.toFixed(2)}`).join(', ')}` : ''}`).join('\n')}`);
    const prevDebriefs = stmt(db, `SELECT d.content, s.kind FROM debriefs d JOIN sessions s ON s.id = d.session_id
      WHERE d.track_id = ? AND d.session_id <> ? AND d.status = 'ok' ORDER BY d.created_at DESC LIMIT 2`).all(s.track_id, s.id);
    for (const d of prevDebriefs) {
      try { L.push(`DEBRIEF PRECEDENTE (${d.kind}): ${JSON.parse(d.content).sintesi}`); } catch { /* ignora */ }
    }
    const notes = this.notes(s.track_id);
    if (notes.length) L.push(`NOTE PRECEDENTI SUL PILOTA:\n${notes.map((n) => `- ${n.topic}${n.cornerN != null ? ` curva ${n.cornerN}` : ''}: ${n.note} (vista ${n.hits} volte)`).join('\n')}`);
    return L.join('\n\n');
  }

  // ---------------------------------------------------------------- debrief senza modello
  localDebrief(s, live = null) {
    const db = this.db;
    const me = Q.carFor(s);
    const st = Q.lapStats(db, s.id, me);
    const fmt = (ms) => (ms > 0 ? `${Math.floor(ms / 60000)}:${((ms % 60000) / 1000).toFixed(3).padStart(6, '0')}` : t('n.d.'));
    const rows = live?.report?.rows?.filter((r) => r.bestDelta != null && r.bestDelta > 0.02 && !r.fastest).sort((a, b) => b.bestDelta - a.bestDelta) || [];
    const improve = rows.slice(0, 5).map((r) => ({
      area: 'guida', curva: r.label, problema: t('perdi {s} s sul migliore ({n})', { s: r.bestDelta.toFixed(2), n: r.sessionBest?.name ?? t('n.d.') }),
      azione: r.findings?.[0]?.text ?? t('confronta frenata, velocità minima e gas in uscita con il più veloce'), guadagno_s: Math.round(r.bestDelta * 100) / 100,
    }));
    if (!improve.length) {
      for (const r of Q.cornerReport(db, s, me).filter((x) => x.bestDeltaS > 0.02).sort((a, b) => b.bestDeltaS - a.bestDeltaS).slice(0, 5)) {
        improve.push({ area: 'guida', curva: r.label, problema: t('perdi {s} s su {n}', { s: r.bestDeltaS.toFixed(2), n: r.sessionBestName ?? t('il migliore') }), azione: t('rivedi la curva nello Storico: frenata, minima e gas'), guadagno_s: Math.round(r.bestDeltaS * 100) / 100 });
      }
    }
    const pot = improve.reduce((a, x) => a + x.guadagno_s, 0);
    const es = live?.energySummary;
    const positivi = [];
    if (st.bestLapMs) positivi.push(t('Miglior giro {t} su {n} giri validi.', { t: fmt(st.bestLapMs), n: st.validLaps }));
    const fast = live?.report?.rows?.filter((r) => r.fastest).map((r) => r.label) || [];
    if (fast.length) positivi.push(t('Il più veloce in curva {c}.', { c: fast.slice(0, 4).join(', ') }));
    if (es?.avg?.limitUsedPct != null) positivi.push(t('Recupero di energia al {p}% del limite.', { p: Math.round(es.avg.limitUsedPct * 100) }));
    const next = t({ prove: 'In qualifica: giro di lancio per gomme e batteria, poi un giro con tutta l\'energia.', qualifica: 'In gara: passo costante, gestisci gomme ed energia e prepara gli attacchi con la batteria piena.', gara: 'Rivedi le curve peggiori nello Storico prima del prossimo weekend.' }[s.kind] || '');
    return {
      sintesi: [
        t('{s}: {n} giri, migliore {t}.', { s: t(Q.sessionName(s.session_type)), n: st.laps, t: fmt(st.bestLapMs) }),
        ...(improve.length ? [t('Potenziale stimato {p} s al giro, soprattutto in curva {c}.', { p: pot.toFixed(2), c: improve.slice(0, 2).map((x) => x.curva).reduce((a, b) => t('{a} e {b}', { a, b })) })] : []),
        t('Debrief calcolato dall\'app senza modello.'),
      ].join(' '),
      positivi, da_migliorare: improve, prossima_sessione: next, note_pilota: [],
    };
  }

  // ---------------------------------------------------------------- note sul pilota
  #saveNotes(s, notes) {
    const db = this.db;
    const now = Date.now();
    for (const n of notes.slice(0, 8)) {
      const topic = TOPICS.has(n?.argomento) ? n.argomento : 'stile';
      const text = String(n?.nota || '').trim().slice(0, 240);
      if (!text) continue;
      const cornerN = n.curva != null && /^\d+$/.test(String(n.curva)) ? Number(n.curva) : null;
      const trackId = topic === 'stile' ? null : s.track_id;
      // stessa abitudine già annotata (stessa pista, argomento e curva): aggiorno il testo e conto le volte
      const same = stmt(db, `SELECT id FROM driver_notes WHERE active = 1 AND topic = ? AND track_id IS ? AND corner_n IS ?
        ${cornerN == null ? 'AND note = ?' : ''} LIMIT 1`).get(...(cornerN == null ? [topic, trackId, cornerN, text] : [topic, trackId, cornerN]));
      if (same) stmt(db, 'UPDATE driver_notes SET note = ?, hits = hits + 1, updated_at = ?, source_session_id = ? WHERE id = ?').run(text, now, s.id, same.id);
      else stmt(db, 'INSERT INTO driver_notes (track_id, topic, corner_n, note, source_session_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(trackId, topic, cornerN, text, s.id, now, now);
    }
    // tengo solo le più recenti/ricorrenti
    stmt(db, `UPDATE driver_notes SET active = 0 WHERE active = 1 AND track_id IS ? AND id NOT IN (
      SELECT id FROM driver_notes WHERE active = 1 AND track_id IS ? ORDER BY hits DESC, updated_at DESC LIMIT ?)`).run(s.track_id, s.track_id, MAX_NOTES_PER_TRACK);
  }

  notes(trackId) {
    if (!this.db) return [];
    return stmt(this.db, `SELECT * FROM driver_notes WHERE active = 1 AND (track_id IS ? OR track_id IS NULL)
      ORDER BY hits DESC, updated_at DESC LIMIT 12`).all(trackId ?? null)
      .map((r) => ({ id: r.id, trackId: r.track_id, topic: r.topic, cornerN: r.corner_n, note: r.note, hits: r.hits, updatedAt: r.updated_at }));
  }

  deleteNote(id) {
    return this.db ? Number(stmt(this.db, 'UPDATE driver_notes SET active = 0 WHERE id = ?').run(id).changes) > 0 : false;
  }

  // Sezione del riassunto per l'ingegnere durante la sessione
  notesBriefing(trackId) {
    const notes = this.notes(trackId);
    if (!notes.length) return '';
    return `NOTE SUL PILOTA (dalle sessioni precedenti):\n${notes.slice(0, 8).map((n) => `- ${n.topic}${n.cornerN != null ? ` curva ${n.cornerN}` : ''}: ${n.note}${n.hits > 1 ? ` (${n.hits} volte)` : ''}`).join('\n')}`;
  }
}

// Il debrief del modello: JSON, eventualmente dentro un blocco di codice
export function parseDebrief(text) {
  const m = String(text ?? '').match(/\{[\s\S]*\}/);
  if (!m) return null;
  let o;
  try { o = JSON.parse(m[0]); } catch { return null; }
  if (!o || typeof o.sintesi !== 'string') return null;
  const arr = (v) => (Array.isArray(v) ? v : []);
  return {
    sintesi: o.sintesi.trim(),
    positivi: arr(o.positivi).map(String).slice(0, 12),
    da_migliorare: arr(o.da_migliorare).filter((x) => x && (x.problema || x.azione)).slice(0, 15).map((x) => ({
      area: String(x.area || 'guida'), curva: x.curva == null || x.curva === 'null' ? null : String(x.curva),
      problema: String(x.problema || ''), azione: String(x.azione || ''), guadagno_s: Number.isFinite(Number(x.guadagno_s)) ? Number(x.guadagno_s) : null,
    })),
    prossima_sessione: typeof o.prossima_sessione === 'string' ? o.prossima_sessione : '',
    note_pilota: arr(o.note_pilota).slice(0, 8),
  };
}
