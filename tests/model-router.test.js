// Test del gestore dei modelli: catene per compito, quote giornaliere con riserva, pause dopo i limiti, riserve.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ModelRouter, pickBestFlash } from '../server/model-router.js';

const ALL = {
  'gemini-lite': { by: 'gemini', model: 'gemini-3.5-flash-lite' },
  'gemini-best': { by: 'gemini', model: 'gemini-3.8-flash' },
  'groq-big': { by: 'groq', model: 'openai/gpt-oss-120b' },
  'groq-fast': { by: 'groq', model: 'openai/gpt-oss-20b' },
};
const limits = { 'gemini-lite': { rpd: 10, rpm: 100 }, 'gemini-best': { rpd: 2, rpm: 100 }, 'groq-big': { rpd: 10, rpm: 2 }, 'groq-fast': { rpd: 10, rpm: 100 } };
const mk = (o = {}) => {
  let t = Date.UTC(2026, 10, 17, 18, 0, 0);
  const r = new ModelRouter({ backends: (id) => (o.backends || ALL)[id] || null, now: () => t, limits, file: o.file || null });
  return { r, advance: (ms) => { t += ms; } };
};

test('catene per compito: analisi su Flash-Lite con ragionamento alto, arbitro sul miglior Flash', () => {
  const { r } = mk();
  assert.deepEqual(r.plan('analysis').map((b) => [b.id, b.effort]), [['gemini-lite', 'high'], ['groq-big', 'medium']]);
  assert.deepEqual(r.plan('arbiter').map((b) => b.id), ['gemini-best', 'gemini-lite']);
  assert.deepEqual(r.plan('second', { exclude: ['groq-big'] }).map((b) => b.id), ['gemini-best']);
  assert.equal(r.plan('question')[0].effort, 'medium');
});

test('quota giornaliera con riserva per le priorità alte, azzerata il giorno dopo', () => {
  const { r, advance } = mk();
  for (let i = 0; i < 7; i++) r.record('gemini-lite', { ok: true });
  assert.equal(r.available('gemini-lite', 0), false, 'in prova resta il 30% per qualifica e gara');
  assert.equal(r.available('gemini-lite', 1), true);
  for (let i = 0; i < 3; i++) r.record('gemini-lite', { ok: true });
  assert.equal(r.available('gemini-lite', 2), false);
  assert.equal(r.plan('analysis', { priority: 2 })[0].id, 'groq-big');
  advance(24 * 3600e3);
  assert.equal(r.available('gemini-lite', 0), true);
});

test('limite al minuto e pausa dopo un errore 429', () => {
  const { r, advance } = mk();
  r.record('groq-big', { ok: true });
  r.record('groq-big', { ok: true });
  assert.equal(r.available('groq-big'), false, '2 richieste al minuto');
  advance(61e3);
  assert.equal(r.available('groq-big'), true);
  r.record('gemini-lite', { ok: false, err: Object.assign(new Error('quota'), { kind: 'rate', retryAfter: 120 }) });
  assert.equal(r.available('gemini-lite'), false);
  assert.equal(r.snapshot()['gemini-lite'].lastError.message, 'quota');
  advance(121e3);
  assert.equal(r.available('gemini-lite'), true);
});

test('run: passa alla riserva quando il primo modello fallisce, e lo registra', async () => {
  const { r } = mk();
  const tried = [];
  const out = await r.run('analysis', async (b) => {
    tried.push(b.id);
    if (b.id === 'gemini-lite') throw Object.assign(new Error('giù'), { kind: 'server' });
    return { text: 'ok' };
  });
  assert.deepEqual(tried, ['gemini-lite', 'groq-big']);
  assert.equal(out.by, 'groq');
  assert.equal(out.backend, 'groq-big');
  await assert.rejects(r.run('analysis', async () => { throw Object.assign(new Error('x'), { kind: 'server' }); }), /x|Nessun modello/);
  // modelli non configurati: errore chiaro
  const { r: none } = mk({ backends: {} });
  await assert.rejects(none.run('question', async () => ({ text: 'x' })), (e) => e.kind === 'nokey');
});

test('conteggi salvati su file e ripresi al riavvio', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-router-')), 'quote.json');
  const { r } = mk({ file });
  r.record('gemini-best', { ok: true });
  r.record('gemini-best', { ok: true });
  const { r: again } = mk({ file });
  assert.equal(again.available('gemini-best', 2), false);
  assert.equal(again.snapshot()['gemini-best'].used, 2);
});

test('pickBestFlash: il Flash (non Lite) con la versione più alta', () => {
  assert.equal(pickBestFlash(['gemini-2.5-flash', 'gemini-3.8-flash', 'gemini-3.8-flash-lite', 'gemini-3.5-flash', 'gemini-3.1-pro']), 'gemini-3.8-flash');
  assert.equal(pickBestFlash(['gemini-3.5-flash-lite']), null);
});

