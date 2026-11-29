// Test del collegamento a Claude tramite Claude Code (`claude -p`), con un finto programma `claude`
// (nessuna richiesta vera all'abbonamento).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeChat, toPrompt } from '../server/claude-cli.js';
import { ModelRouter } from '../server/model-router.js';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-claude-'));
after(() => fs.rmSync(TMP, { recursive: true, force: true }));

// Finto `claude`: salva argomenti e testo ricevuto, risponde come Claude Code con --output-format json
function fakeClaude(name, { result = '{"sintesi":"ok"}', isError = false, sleepS = 0 } = {}) {
  const file = path.join(TMP, name);
  const log = `${file}.log`;
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('node:fs');
let input = '';
process.stdin.on('data', (d) => { input += d; });
process.stdin.on('end', () => {
  fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), input, cwd: process.cwd() }));
  setTimeout(() => {
    process.stdout.write(JSON.stringify({ type: 'result', is_error: ${isError}, result: ${JSON.stringify(result)} }));
  }, ${sleepS * 1000});
});
`);
  fs.chmodSync(file, 0o755);
  return { bin: file, seen: () => JSON.parse(fs.readFileSync(log, 'utf8')) };
}

test('toPrompt: prompt di sistema separato, conversazione in un solo testo', () => {
  assert.deepEqual(toPrompt([{ role: 'system', content: 'S' }, { role: 'user', content: 'U' }]), { system: 'S', prompt: 'U' });
  const p = toPrompt([{ role: 'system', content: 'S' }, { role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }]);
  assert.match(p.prompt, /\[PILOTA \/ APP\]\na[\s\S]*\[TU \(INGEGNERE\)\]\nb/);
});

test('claudeChat: Sonnet senza strumenti né impostazioni, da una cartella vuota; il testo arriva sullo stdin', { skip: process.platform === 'win32' && 'usa uno script /bin/sh' }, async () => {
  const f = fakeClaude('ok', { result: '{"sintesi":"Giro pulito."}' });
  const r = await claudeChat({ bin: f.bin, messages: [{ role: 'system', content: 'Sei un ingegnere.' }, { role: 'user', content: 'DATI DEL GIRO' }] });
  assert.equal(r.text, '{"sintesi":"Giro pulito."}');
  const s = f.seen();
  for (const a of ['-p', '--no-session-persistence', '--strict-mcp-config']) assert.ok(s.args.includes(a), a);
  assert.equal(s.args[s.args.indexOf('--model') + 1], 'sonnet');
  assert.equal(s.args[s.args.indexOf('--tools') + 1], '', 'nessuno strumento');
  assert.equal(s.args[s.args.indexOf('--setting-sources') + 1], '', 'nessuna impostazione o plugin');
  assert.equal(s.args[s.args.indexOf('--system-prompt') + 1], 'Sei un ingegnere.');
  assert.equal(s.input, 'DATI DEL GIRO');
  assert.ok(fs.readdirSync(s.cwd).length === 0, 'cartella di lavoro vuota (niente CLAUDE.md del progetto)');
});

test('claudeChat: limite dell\'abbonamento, errore generico, tempo scaduto, programma assente', { skip: process.platform === 'win32' && 'usa uno script /bin/sh' }, async () => {
  const lim = fakeClaude('lim', { result: 'Claude AI usage limit reached|1794950000', isError: true });
  await assert.rejects(claudeChat({ bin: lim.bin, messages: [{ role: 'user', content: 'x' }] }), (e) => e.kind === 'rate');
  const bad = fakeClaude('bad', { result: 'qualcosa è andato storto', isError: true });
  await assert.rejects(claudeChat({ bin: bad.bin, messages: [{ role: 'user', content: 'x' }] }), (e) => e.kind === 'server');
  const slow = fakeClaude('slow', { sleepS: 3 });
  await assert.rejects(claudeChat({ bin: slow.bin, messages: [{ role: 'user', content: 'x' }], timeoutMs: 500 }), (e) => e.kind === 'timeout');
  await assert.rejects(claudeChat({ bin: null, messages: [] }), (e) => e.kind === 'nokey');
});

test('router: analisi e debrief prima a Claude, poi Gemini e Groq; Claude in pausa dopo il limite', () => {
  let t = Date.UTC(2026, 10, 17, 18);
  const backends = { claude: { by: 'claude', model: 'sonnet' }, 'gemini-lite': { by: 'gemini' }, 'gemini-best': { by: 'gemini' }, 'groq-big': { by: 'groq' }, 'groq-fast': { by: 'groq' } };
  const r = new ModelRouter({ backends: (id) => backends[id] || null, now: () => t });
  assert.deepEqual(r.plan('analysis').map((b) => b.id), ['claude', 'gemini-lite', 'groq-big']);
  assert.equal(r.plan('debrief')[0].id, 'claude');
  assert.deepEqual(r.plan('decision').map((b) => b.id), ['claude', 'gemini-lite', 'groq-big'], 'momenti decisivi: prima Claude');
  assert.deepEqual(r.plan('second', { exclude: ['claude'] }).map((b) => b.id), ['groq-big', 'gemini-best'], 'seconda opinione da un modello diverso');
  assert.equal(r.plan('question')[0].id, 'gemini-lite', 'le domande restano su Gemini (più rapido)');
  r.record('claude', { ok: false, err: Object.assign(new Error('limite'), { kind: 'rate' }) });
  assert.equal(r.plan('analysis')[0].id, 'gemini-lite', 'Claude al limite: passa a Gemini');
  t += 31 * 60e3;
  assert.equal(r.plan('analysis')[0].id, 'claude', 'dopo la pausa torna Claude');
});
