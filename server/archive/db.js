// Database SQLite dell'archivio (modulo integrato node:sqlite, nessuna dipendenza).
// Lo schema ha una versione: ogni migrazione porta da una versione alla successiva.

import fs from 'node:fs';
import path from 'node:path';

// node:sqlite stampa un avviso "sperimentale" al primo caricamento: lo zittisco solo per questo modulo
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...args) {
  const type = typeof args[0] === 'string' ? args[0] : args[0]?.type;
  if (type === 'ExperimentalWarning' && /sqlite/i.test(String(warning?.message ?? warning))) return;
  return emitWarning.call(this, warning, ...args);
};
let sqlite;
try {
  sqlite = await import('node:sqlite');
} finally {
  process.emitWarning = emitWarning;
}
export const { DatabaseSync } = sqlite;

const MIGRATIONS = [
  // v1: weekend, sessioni, piloti, giri con tracce compresse, curve, eventi, radio, classifica, libreria circuiti
  `
  CREATE TABLE weekends (
    key TEXT PRIMARY KEY,
    track_id INTEGER, track_length INTEGER, link_id INTEGER,
    started_at INTEGER, ended_at INTEGER
  );
  CREATE INDEX weekends_started ON weekends(started_at);

  CREATE TABLE sessions (
    id INTEGER PRIMARY KEY,
    uid TEXT NOT NULL UNIQUE,
    weekend_key TEXT NOT NULL REFERENCES weekends(key),
    session_type INTEGER, kind TEXT, track_id INTEGER, track_length INTEGER, total_laps INTEGER,
    weather INTEGER, formula INTEGER, game_mode INTEGER, network_game INTEGER, packet_format INTEGER,
    player_car INTEGER, session_link INTEGER, season_link INTEGER,
    started_at INTEGER, ended_at INTEGER, end_reason TEXT,
    meta TEXT
  );
  CREATE INDEX sessions_weekend ON sessions(weekend_key, started_at);
  CREATE INDEX sessions_track ON sessions(track_id, track_length);

  CREATE TABLE drivers (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    car INTEGER NOT NULL,
    name TEXT, driver_id INTEGER, team_id INTEGER, race_number INTEGER, nationality INTEGER,
    ai INTEGER, network_id INTEGER, platform INTEGER,
    stints TEXT,
    PRIMARY KEY (session_id, car)
  ) WITHOUT ROWID;

  CREATE TABLE laps (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    car INTEGER NOT NULL,
    lap INTEGER NOT NULL,
    time_ms INTEGER,
    trace_valid INTEGER,         -- validità vista dal tracciatore (giro mai invalidato)
    hist_flags INTEGER,          -- lapValidBitFlags della Session History (bit 0 giro, 1-3 settori)
    valid INTEGER GENERATED ALWAYS AS (
      CASE WHEN trace_valid IS NULL AND hist_flags IS NULL THEN NULL
           ELSE (COALESCE(trace_valid, 1) AND COALESCE(hist_flags & 1, 1)) END) VIRTUAL,
    pit INTEGER,
    s1_ms INTEGER, s2_ms INTEGER, s3_ms INTEGER,
    compound INTEGER, actual_compound INTEGER, tyre_age INTEGER,
    end_compound INTEGER, end_tyre_age INTEGER,
    fuel_start REAL, fuel_end REAL, ers_start REAL, ers_end REAL,
    deployed_j REAL, harvested_j REAL, harvest_limit_j REAL,
    track_len INTEGER,
    extras TEXT,
    recorded_at INTEGER,
    UNIQUE (session_id, car, lap)
  );

  CREATE TABLE traces (
    lap_id INTEGER PRIMARY KEY REFERENCES laps(id) ON DELETE CASCADE,
    codec INTEGER NOT NULL,
    n INTEGER NOT NULL,
    data BLOB NOT NULL
  );

  CREATE TABLE corners (
    session_id INTEGER PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE,
    list TEXT NOT NULL,
    updated_at INTEGER
  );

  CREATE TABLE corner_runs (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    n INTEGER NOT NULL,
    car INTEGER NOT NULL,
    lap INTEGER NOT NULL,
    time_ms REAL,
    valid INTEGER, pit INTEGER,
    metrics TEXT,
    PRIMARY KEY (session_id, n, car, lap)
  ) WITHOUT ROWID;
  CREATE INDEX corner_runs_car ON corner_runs(session_id, car, n);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    t REAL, frame INTEGER, code TEXT, details TEXT
  );
  CREATE INDEX events_session ON events(session_id, t);

  CREATE TABLE engineer_log (
    id INTEGER PRIMARY KEY,
    session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
    weekend_key TEXT,
    at INTEGER, question TEXT, answer TEXT, error TEXT, source TEXT, timings TEXT
  );
  CREATE INDEX engineer_log_session ON engineer_log(session_id, at);

  CREATE TABLE final_classification (
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    car INTEGER NOT NULL,
    source TEXT,                 -- 'gioco' (pacchetto 8) o 'live' (ultima situazione a fine sessione)
    position INTEGER, num_laps INTEGER, grid_position INTEGER, points INTEGER, num_pit_stops INTEGER,
    result_status INTEGER, result_reason INTEGER, best_lap_ms INTEGER, total_race_time REAL,
    penalties_time INTEGER, num_penalties INTEGER, tyre_stints TEXT,
    PRIMARY KEY (session_id, car)
  ) WITHOUT ROWID;

  CREATE TABLE tracks (
    track_id INTEGER NOT NULL,
    track_length INTEGER NOT NULL,
    corners TEXT, outline TEXT,
    best_lap_ms INTEGER, best_lap_id INTEGER,
    updated_at INTEGER,
    PRIMARY KEY (track_id, track_length)
  ) WITHOUT ROWID;
  `,
  // v2: debrief di fine sessione, note sul pilota che si accumulano tra le sessioni, dettaglio delle risposte radio
  `
  ALTER TABLE engineer_log ADD COLUMN detail TEXT;
  ALTER TABLE engineer_log ADD COLUMN category TEXT;

  CREATE TABLE debriefs (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    weekend_key TEXT, track_id INTEGER, kind TEXT,
    created_at INTEGER, status TEXT,   -- 'ok' (dal modello) | 'locale' (calcolato dall'app) | 'errore'
    model TEXT, content TEXT, error TEXT
  );
  CREATE UNIQUE INDEX debriefs_session ON debriefs(session_id);

  CREATE TABLE driver_notes (
    id INTEGER PRIMARY KEY,
    track_id INTEGER,                  -- NULL: vale su ogni pista (stile di guida)
    topic TEXT, corner_n INTEGER, note TEXT,
    source_session_id INTEGER REFERENCES sessions(id) ON DELETE SET NULL,
    created_at INTEGER, updated_at INTEGER, hits INTEGER NOT NULL DEFAULT 1, active INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX driver_notes_track ON driver_notes(track_id, active);
  `,
  // v3: analisi dell'ingegnere per ogni giro e decisioni con il loro esito misurato nel gioco
  `
  CREATE TABLE lap_analyses (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    lap INTEGER NOT NULL, kind TEXT, at INTEGER, model TEXT, ms INTEGER,
    verified INTEGER, repaired INTEGER,
    dossier TEXT,      -- fatti e domande (JSON)
    analysis TEXT,     -- risposta del modello normalizzata (JSON)
    memory TEXT,       -- memoria dell'ingegnere dopo il giro (JSON)
    UNIQUE (session_id, lap)
  );

  CREATE TABLE decisions (
    id INTEGER PRIMARY KEY,
    session_id INTEGER REFERENCES sessions(id) ON DELETE CASCADE,
    lap INTEGER, at INTEGER,
    type TEXT,          -- 'strategia' | 'istruzione' | 'degrado' | 'rientro'
    source TEXT,        -- chi ha deciso o previsto (gemini, groq, arbitro, motore…)
    predicted TEXT,     -- previsione o decisione (JSON)
    outcome TEXT,       -- esito misurato nei giri dopo (JSON)
    ok INTEGER,         -- 1 previsione giusta / istruzione riuscita, 0 no, NULL non ancora misurato
    error REAL          -- errore numerico della previsione (stessa unità della previsione)
  );
  CREATE INDEX decisions_session ON decisions(session_id, lap);
  CREATE INDEX decisions_type ON decisions(type, ok);
  `,
];

export const SCHEMA_VERSION = MIGRATIONS.length;

function currentVersion(db) {
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL, applied_at INTEGER NOT NULL)');
  return db.prepare('SELECT MAX(version) AS v FROM schema_version').get().v ?? 0;
}

function migrate(db) {
  let v = currentVersion(db);
  if (v > SCHEMA_VERSION) throw new Error(`Archivio creato da una versione più recente (schema ${v} > ${SCHEMA_VERSION})`);
  const mark = db.prepare('INSERT INTO schema_version (version, applied_at) VALUES (?, ?)');
  while (v < SCHEMA_VERSION) {
    db.exec('BEGIN');
    try {
      db.exec(MIGRATIONS[v]);
      mark.run(++v, Date.now());
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
}

// Apre (o crea) l'archivio. file = percorso del .db oppure ':memory:'
export function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 2000;');
  migrate(db);
  return db;
}

// Cache delle query preparate (una per testo SQL)
const cache = new WeakMap();
export function stmt(db, sql) {
  let m = cache.get(db);
  if (!m) cache.set(db, (m = new Map()));
  let s = m.get(sql);
  if (!s) m.set(sql, (s = db.prepare(sql)));
  return s;
}
