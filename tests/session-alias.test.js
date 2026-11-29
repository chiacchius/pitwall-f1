// Ripresa da un salvataggio: un sessionUID nuovo con lo stesso sessionLinkIdentifier continua la stessa sessione.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import dgram from 'node:dgram';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SessionAliaser } from '../server/session-alias.js';
import { Recorder, readRecording } from '../server/recorder.js';
import { parsePacket } from '../server/parser.js';
import { importRecording } from '../tools/import-recording.js';
import { DatabaseSync } from '../server/archive/db.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-resume-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const sessionPkt = (uid, { link = 77, weekend = 9, type = 15, t = 0 } = {}) =>
  ({ id: 1, header: { sessionUID: uid, sessionTime: t }, data: { sessionLinkIdentifier: link, weekendLinkIdentifier: weekend, sessionType: type } });
const lapPkt = (uid, t = 0) => ({ id: 2, header: { sessionUID: uid, sessionTime: t }, data: {} });

test('ripresa: nuovo sessionUID, stesso collegamento, sessione già avviata → stessa sessione', () => {
  const a = new SessionAliaser();
  const resumes = [];
  a.on('resume', (r) => resumes.push(r));
  assert.equal(a.resolve(sessionPkt('A', { t: 5 })), true);
  assert.equal(a.resolve(lapPkt('A', 6)), true);
  // il gioco riprende dal salvataggio con un sessionUID nuovo: i pacchetti prima del Session vengono scartati
  const early = lapPkt('B', 900);
  assert.equal(a.resolve(early), false);
  const s = sessionPkt('B', { t: 900 });
  assert.equal(a.resolve(s), true);
  assert.equal(s.header.sessionUID, 'A');
  const later = lapPkt('B', 901);
  assert.equal(a.resolve(later), true);
  assert.equal(later.header.sessionUID, 'A', 'tutti i pacchetti dopo continuano la sessione A');
  assert.deepEqual(resumes.map((r) => [r.from, r.to]), [['B', 'A']]);
});

test('ricominciare la sessione da capo, o una sessione di tipo diverso: sessione nuova', () => {
  const a = new SessionAliaser();
  a.resolve(sessionPkt('A', { t: 400 }));
  const restart = sessionPkt('C', { t: 1 }); // stesso collegamento ma tempo di sessione da zero
  a.resolve(restart);
  assert.equal(restart.header.sessionUID, 'C');
  // da ora l'originale è C: una ripresa successiva continua C, non A
  const resume = sessionPkt('D', { t: 300 });
  a.resolve(resume);
  assert.equal(resume.header.sessionUID, 'C');
  const quali = sessionPkt('Q', { t: 300, type: 5, link: 78 });
  a.resolve(quali);
  assert.equal(quali.header.sessionUID, 'Q');
  // il gioco non manda il collegamento: ogni sessionUID è una sessione
  const nolink = sessionPkt('N', { t: 300, link: 0 });
  a.resolve(nolink);
  assert.equal(nolink.header.sessionUID, 'N');
});

test('ripresa dopo un riavvio dell\'app: la sessione originale arriva dall\'archivio', () => {
  const asked = [];
  const a = new SessionAliaser({ lookup: (wl, sl, type) => { asked.push([wl, sl, type]); return 'SALVATA'; } });
  const s = sessionPkt('NUOVA', { t: 1200 });
  a.resolve(s);
  assert.equal(s.header.sessionUID, 'SALVATA');
  assert.deepEqual(asked, [[9, 77, 15]]);
});

// ---------------------------------------------------------------- gara simulata ripresa a metà
let rec;
before(async () => {
  const r = new Recorder(TMP);
  rec = r.start('gara.f1rec');
  const sock = dgram.createSocket('udp4');
  await new Promise((res) => sock.bind(0, '127.0.0.1', res));
  let lap = 0;
  sock.on('message', (m) => {
    r.write(m);
    try { const p = parsePacket(m); if (p.id === 2) lap = p.data.lapData[p.header.playerCarIndex]?.currentLapNum ?? lap; } catch { /* ignora */ }
  });
  const sim = spawn(process.execPath, [path.join(ROOT, 'tools/simulator.js'), '--port', String(sock.address().port), '--speed', '12', '--rate', '30', '--session', 'gara', '--laps', '8', '--seed', '11'], { stdio: 'ignore' });
  for (let i = 0; i < 240 && lap < 6; i++) await sleep(500);
  sim.kill('SIGKILL');
  sock.close();
  r.stop();
  await sleep(300);
}, { timeout: 150000 });

test('gara ripresa da salvataggio a metà: nell\'archivio una sola gara con tutti i giri', () => {
  // dalla metà in poi i pacchetti hanno un sessionUID diverso, come dopo il caricamento di un salvataggio
  const packets = readRecording(rec);
  const half = Math.floor(packets.length / 2);
  const out = [Buffer.from('F1R1')];
  packets.forEach((p, k) => {
    const buf = Buffer.from(p.buf);
    if (k >= half) buf.writeBigUInt64LE(0x1234567890abcdefn, 7); // sessionUID nell'header (byte 7-14)
    const head = Buffer.alloc(6);
    head.writeUInt32LE(p.t, 0);
    head.writeUInt16LE(buf.length, 4);
    out.push(head, buf);
  });
  const resumed = path.join(TMP, 'ripresa.f1rec');
  fs.writeFileSync(resumed, Buffer.concat(out));
  const r = importRecording(resumed, { dataDir: TMP, log: { warn() {}, log() {} } });
  assert.equal(r.sessions.length, 1, JSON.stringify(r));
  const db = new DatabaseSync(path.join(TMP, 'pitwall.db'));
  const sessions = db.prepare('SELECT id, uid FROM sessions').all();
  assert.equal(sessions.length, 1, 'una sola sessione');
  const laps = db.prepare('SELECT lap FROM laps WHERE session_id = ? AND time_ms > 0 ORDER BY lap').all(sessions[0].id).map((x) => x.lap);
  assert.ok(laps.length >= 4, `giri ${laps}`);
  assert.ok(laps.some((l) => l <= 2) && laps.some((l) => l >= 5), `giri di prima e di dopo la ripresa: ${laps}`);
  db.close();
});
