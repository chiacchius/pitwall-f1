// Test della coda vocale con un finto comando "say" che si limita ad aspettare.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { Speaker, PRIORITY } from '../server/speaker.js';

const WIN = process.platform === 'win32';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = () => { try { return execFileSync('pgrep', ['-P', String(process.pid)], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length; } catch { return 0; } };

function fakeSay(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-say-'));
  const cmd = path.join(dir, 'say');
  fs.writeFileSync(cmd, '#!/bin/sh\nsleep 0.3\n');
  fs.chmodSync(cmd, 0o755);
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return cmd;
}

test('una risposta interrompe un avviso e passa davanti agli altri', { skip: WIN && 'usa /bin/sh' }, async (t) => {
  const sp = new Speaker({ command: fakeSay(t) });
  const log = [];
  sp.on('end', (e) => log.push(`${e.text}${e.interrupted ? ' (interrotto)' : ''}`));
  sp.say('avviso A', { priority: PRIORITY.alert, key: 'a' });
  sp.say('avviso B', { priority: PRIORITY.alert, key: 'b' });
  sp.say('avviso A', { priority: PRIORITY.alert, key: 'a' }); // duplicato ignorato
  await sleep(50);
  sp.say('risposta');
  await sleep(1200);
  assert.deepEqual(log, ['avviso A (interrotto)', 'risposta', 'avviso B']);
});

test('stop() zittisce subito e non lascia processi', { skip: WIN && 'usa /bin/sh' }, async (t) => {
  const sp = new Speaker({ command: fakeSay(t) });
  sp.say('uno');
  sp.say('due');
  await sleep(50);
  assert.equal(sp.speaking, true);
  sp.stop();
  await sleep(150);
  assert.equal(sp.speaking, false);
  assert.equal(children(), 0);
});

// Finta voce AI: say() aspetta, stop() interrompe la frase in corso
function fakeAi({ fail = false } = {}) {
  const ai = { ready: true, said: [], stopped: 0, pending: null };
  ai.say = (text) => new Promise((resolve, reject) => {
    ai.said.push(text);
    if (fail) return reject(new Error('voce AI caduta'));
    const t = setTimeout(() => resolve({ interrupted: false }), 200);
    ai.pending = () => { clearTimeout(t); resolve({ interrupted: true }); };
  });
  ai.stop = () => { ai.stopped++; ai.pending?.(); };
  return ai;
}

test('voce AI pronta: le frasi passano dalla voce AI, con priorità e interruzioni come prima', { skip: WIN && 'usa /bin/sh' }, async (t) => {
  const ai = fakeAi();
  const sp = new Speaker({ command: fakeSay(t), ai });
  const log = [];
  sp.on('end', (e) => log.push(`${e.text}${e.interrupted ? ' (interrotto)' : ''}`));
  assert.equal(sp.engine, 'ai');
  sp.say('avviso', { priority: PRIORITY.alert, key: 'a' });
  await sleep(50);
  sp.say('risposta');
  await sleep(600);
  assert.deepEqual(ai.said, ['avviso', 'risposta']);
  assert.deepEqual(log, ['avviso (interrotto)', 'risposta']);
  assert.equal(ai.stopped, 1);
  // spenta dalle impostazioni o non pronta: voce del Mac
  sp.useAi = false;
  assert.equal(sp.engine, 'mac');
  sp.useAi = true;
  ai.ready = false;
  assert.equal(sp.engine, 'mac');
});

test('voce AI che non risponde: la frase la dice la voce del Mac', { skip: WIN && 'usa /bin/sh' }, async (t) => {
  const ai = fakeAi({ fail: true });
  const sp = new Speaker({ command: fakeSay(t), ai });
  const ends = [];
  sp.on('error', () => {});
  sp.on('end', (e) => ends.push(e.text));
  sp.say('box questo giro');
  for (let i = 0; i < 60 && !ends.length; i++) await sleep(50); // il primo avvio di un processo può essere lento
  assert.deepEqual(ai.said, ['box questo giro']);
  assert.deepEqual(ends, ['box questo giro'], 'detta comunque (dal Mac)');
  assert.equal(sp.speaking, false);
});
