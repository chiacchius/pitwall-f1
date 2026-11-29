// Test della gestione dati: registrazione .f1rec → importazione nell'archivio (anche ripetuta),
// esportazione CSV/JSON, telemetria del giro, copia di sicurezza, compattazione, eliminazioni via API.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Recorder } from '../server/recorder.js';
import { parsePacket } from '../server/parser.js';
import { importRecording } from '../tools/import-recording.js';
import { Archive } from '../server/archive/recorder.js';
import { handleArchive } from '../server/archive/api.js';
import { csv } from '../server/archive/admin.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-data-'));
const REC = path.join(TMP, 'recordings');
const quiet = { warn() {}, log() {} };

let recFile, first, archive;
before(async () => {
  // registrazione di una sessione di prove simulata (il giocatore deve completare qualche giro)
  const rec = new Recorder(REC);
  recFile = rec.start('prova.f1rec');
  const sock = dgram.createSocket('udp4');
  await new Promise((r) => sock.bind(0, '127.0.0.1', r));
  let laps = 0;
  sock.on('message', (msg) => {
    rec.write(msg);
    try {
      const p = parsePacket(msg);
      if (p.id === 2) laps = p.data.lapData[p.header.playerCarIndex]?.currentLapNum ?? laps;
    } catch { /* ignora */ }
  });
  const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '12', '--rate', '30', '--session', 'prove', '--seed', '2'], { stdio: 'ignore' });
  for (let i = 0; i < 200 && laps < 5; i++) await sleep(500);
  sim.kill('SIGKILL');
  sock.close();
  rec.stop();
  await sleep(300);
  first = importRecording(recFile, { dataDir: TMP, log: quiet });
  archive = new Archive({ file: path.join(TMP, 'pitwall.db'), state: null, sessionCtx: null, tracer: null, coach: null, log: quiet });
}, { timeout: 130000 });

after(() => { archive?.close(); fs.rmSync(TMP, { recursive: true, force: true }); });

test('importazione: sessione con i miei giri e le tracce; la seconda volta viene saltata', () => {
  assert.equal(first.sessions.length, 1, JSON.stringify(first));
  const id = first.sessions[0].id;
  const laps = archive.db.prepare('SELECT COUNT(*) n FROM laps WHERE session_id = ? AND time_ms > 0').get(id).n;
  assert.ok(laps >= 3, `giri ${laps}`);
  const others = archive.db.prepare('SELECT COUNT(DISTINCT car) n FROM laps WHERE session_id = ?').get(id).n;
  assert.equal(others, 1, 'restano solo i giri del mio pilota');
  const again = importRecording(recFile, { dataDir: TMP, log: quiet });
  assert.equal(again.sessions.length, 0);
  assert.equal(again.skipped, 1);
  assert.equal(archive.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 1);
});

test('esportazione: giri in CSV e sessione in JSON, telemetria del giro in CSV', async () => {
  const id = first.sessions[0].id;
  const c = await call(`/api/archive/sessions/${id}/export?format=csv`);
  assert.equal(c.code, 200);
  assert.match(c.headers['content-disposition'], /attachment; filename=".*\.csv"/);
  const lines = c.body.trim().split('\n');
  assert.match(lines[0], /^giro,tempo_ms,valido,box/);
  assert.ok(lines.length >= 4);
  const j = await call(`/api/archive/sessions/${id}/export?format=json`);
  const doc = JSON.parse(j.body);
  assert.equal(doc.session.id, id);
  assert.ok(doc.laps.length >= 3);
  const lapId = archive.db.prepare('SELECT l.id FROM laps l JOIN traces t ON t.lap_id = l.id WHERE l.session_id = ? LIMIT 1').get(id).id;
  const t = await call(`/api/archive/laps/${lapId}/export`);
  const rows = t.body.trim().split('\n');
  assert.match(rows[0], /^d,t,v/);
  assert.ok(rows.length > 100);
  assert.equal(csv([['a,b', 'x"y', null, 3]]), '"a,b","x""y",,3\n');
});

test('elimina un giro: telemetria e passaggi in curva spariscono, nessun riferimento appeso', async () => {
  const id = first.sessions[0].id;
  const db = archive.db;
  const lap = db.prepare('SELECT l.id, l.car, l.lap FROM laps l JOIN traces t ON t.lap_id = l.id WHERE l.session_id = ? ORDER BY l.lap LIMIT 1').get(id);
  db.prepare('UPDATE tracks SET best_lap_id = ?').run(lap.id); // come se fosse il miglior giro della pista
  const before = db.prepare('SELECT COUNT(*) n FROM laps WHERE session_id = ?').get(id).n;
  const r = await call(`/api/archive/laps/${lap.id}`, 'DELETE');
  assert.equal(r.code, 200);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM laps WHERE session_id = ?').get(id).n, before - 1);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM traces WHERE lap_id = ?').get(lap.id).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM corner_runs WHERE session_id = ? AND car = ? AND lap = ?').get(id, lap.car, lap.lap).n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) n FROM tracks WHERE best_lap_id = ?').get(lap.id).n, 0);
  assert.equal((await call(`/api/archive/laps/${lap.id}`, 'DELETE')).code, 404);
  // debrief: eliminazione (qui non c'è: 404)
  assert.equal((await call(`/api/archive/sessions/${id}/debrief`, 'DELETE')).code, 404);
});

test('gestione: statistiche, copia di sicurezza, compattazione, eliminazione', async () => {
  const st = await call('/api/archive/admin');
  const s = JSON.parse(st.body);
  assert.equal(s.counts.sessions, 1);
  assert.deepEqual(s.recordings.map((r) => r.name), ['prova.f1rec']);
  const b = JSON.parse((await call('/api/archive/admin/backup', 'POST')).body);
  assert.ok(fs.existsSync(path.join(TMP, 'backups', b.file)));
  assert.ok(b.sizeBytes > 0);
  const bad = await call('/api/archive/admin/import', 'POST', { name: '../settings.json' });
  assert.equal(bad.code, 400);
  const id = first.sessions[0].id;
  assert.equal((await call(`/api/archive/sessions/${id}`, 'DELETE')).code, 200);
  assert.equal(archive.db.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0);
  assert.equal(archive.db.prepare('SELECT COUNT(*) n FROM weekends').get().n, 0, 'weekend vuoto eliminato');
  assert.equal(archive.db.prepare('SELECT COUNT(*) n FROM laps').get().n, 0, 'giri eliminati a cascata');
  const v = JSON.parse((await call('/api/archive/admin/vacuum', 'POST')).body);
  assert.ok(v.after <= v.before);
  assert.equal((await call(`/api/archive/sessions/${id}`, 'DELETE')).code, 404);
});

function call(url, method = 'GET', body = null) {
  return new Promise((resolve) => {
    const req = new (class extends EventTarget {})();
    req.method = method;
    const listeners = {};
    req.on = (ev, fn) => { listeners[ev] = fn; return req; };
    req.destroy = () => {};
    const res = {
      code: 0, headers: {}, writeHead(c, h) { this.code = c; this.headers = h; },
      end(b) { resolve({ code: this.code, headers: this.headers, body: String(b) }); },
    };
    handleArchive(req, res, new URL(url, 'http://x'), archive, { root: ROOT, dataDir: TMP, recordingsDir: REC });
    if (method === 'POST') setImmediate(() => { if (body) listeners.data?.(JSON.stringify(body)); listeners.end?.(); });
  });
}

test('svuota tutto lo storico: solo con la conferma esplicita; restano i tracciati', async () => {
  importRecording(recFile, { dataDir: TMP, force: true, log: quiet });
  archive.flush();
  const db = archive.db;
  assert.ok(db.prepare('SELECT COUNT(*) n FROM sessions').get().n >= 1);
  assert.equal((await call('/api/archive/all', 'DELETE')).code, 400, 'senza conferma non elimina nulla');
  assert.ok(db.prepare('SELECT COUNT(*) n FROM sessions').get().n >= 1);
  const r = await call('/api/archive/all?conferma=ELIMINA', 'DELETE');
  assert.equal(r.code, 200);
  for (const t of ['sessions', 'weekends', 'laps', 'traces', 'driver_notes', 'lap_analyses']) assert.equal(db.prepare(`SELECT COUNT(*) n FROM ${t}`).get().n, 0, t);
  assert.ok(db.prepare('SELECT COUNT(*) n FROM tracks').get().n >= 1, 'la libreria dei circuiti resta');
});
