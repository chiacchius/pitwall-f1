// Test del push-to-talk con un tono generato da ffmpeg al posto del microfono.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Voice, DEFAULT_BUTTON } from '../server/voice.js';

const hasFfmpeg = (() => { try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeVoice(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-voce-'));
  const v = new Voice({ dir, settingsFile: path.join(dir, 'settings.json'), testInput: true });
  t.after(() => { v.shutdown(); fs.rmSync(dir, { recursive: true, force: true }); });
  return { v, dir };
}

// processi ffmpeg figli di questo processo che generano il tono di prova
function captureProcesses() {
  try {
    return execFileSync('pgrep', ['-P', String(process.pid), '-f', 'sine=frequency'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length;
  } catch { return 0; }
}

test('richieste di accensione simultanee avviano un solo ffmpeg', { skip: !hasFfmpeg || process.platform === 'win32' }, async (t) => {
  const { v } = makeVoice(t);
  await Promise.all([v.arm(), v.arm(), v.arm(), v.startRecording('tasto'), v.arm()]);
  await sleep(300);
  assert.equal(captureProcesses(), 1);
  v.stopRecording();
  v.shutdown();
});

test('spegni/riaccendi non lascia processi orfani', { skip: !hasFfmpeg || process.platform === 'win32' }, async (t) => {
  const { v } = makeVoice(t);
  for (let i = 0; i < 3; i++) {
    await v.arm();
    v.disarm();
  }
  await v.arm();
  await sleep(800);
  assert.equal(captureProcesses(), 1);
  assert.equal(v.state.armed, true);
  assert.equal(v.state.error, null);
  v.shutdown();
  await sleep(500);
  assert.equal(captureProcesses(), 0);
});

test('tieni premuto: la durata della clip segue il tasto (più 0,5 s di pre-ascolto)', { skip: !hasFfmpeg || process.platform === 'win32' }, async (t) => {
  const { v, dir } = makeVoice(t);
  await v.arm();
  await sleep(800); // riempie il pre-ascolto
  const clips = [];
  v.on('clip', (c) => clips.push(c));
  v.onButtons(DEFAULT_BUTTON);
  await sleep(1500);
  v.onButtons(0);
  assert.equal(clips.length, 1);
  assert.ok(clips[0].seconds >= 1.8 && clips[0].seconds <= 2.3, `durata ${clips[0].seconds}`);
  const size = fs.statSync(path.join(dir, clips[0].name)).size;
  assert.ok(Math.abs((size - 44) / 32000 - clips[0].seconds) < 0.1);
  // seconda pressione: deve funzionare uguale
  v.onButtons(DEFAULT_BUTTON);
  await sleep(1000);
  v.onButtons(0);
  assert.equal(clips.length, 2);
  v.shutdown();
});

test('apprendimento del tasto e modalità "premi e ripremi"', { skip: !hasFfmpeg || process.platform === 'win32' }, async (t) => {
  const { v } = makeVoice(t);
  await v.arm();
  const clips = [];
  v.on('clip', (c) => clips.push(c));
  const action3 = 0x00400000;
  v.learn();
  v.onButtons(action3);
  v.onButtons(0);
  assert.equal(v.config.button, action3);
  assert.equal(v.state.recording, false, 'la pressione di apprendimento non registra');
  v.setConfig({ mode: 'toggle' });
  v.onButtons(action3); v.onButtons(0);
  assert.equal(v.state.recording, true);
  await sleep(800);
  v.onButtons(DEFAULT_BUTTON); v.onButtons(0); // il vecchio tasto non conta più
  assert.equal(v.state.recording, true);
  v.onButtons(action3); v.onButtons(0);
  assert.equal(v.state.recording, false);
  assert.equal(clips.length, 1);
  v.shutdown();
});

test('un tocco accidentale non salva nulla', { skip: !hasFfmpeg || process.platform === 'win32' }, async (t) => {
  const { v } = makeVoice(t);
  await v.arm();
  const clips = [];
  v.on('clip', (c) => clips.push(c));
  v.ptt(true);
  await sleep(100);
  v.ptt(false);
  assert.equal(clips.length, 0);
  v.shutdown();
});
