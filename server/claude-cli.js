// Claude tramite Claude Code in modalità senza interfaccia (`claude -p`): usa l'abbonamento Claude dell'utente,
// senza chiave API. Ogni richiesta avvia il programma da una cartella vuota, senza strumenti, impostazioni,
// plugin o MCP: il modello riceve solo il prompt di sistema e i dati dell'app.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LlmError } from './llm.js';
import { which, PLATFORM } from './platform.js';

// Dove si trova il programma `claude` (null se non installato)
export function findClaude() {
  const home = os.homedir();
  const candidates = PLATFORM === 'win32'
    ? [path.join(home, '.local', 'bin', 'claude.exe'), path.join(process.env.APPDATA || '', 'npm', 'claude.cmd')]
    : [path.join(home, '.local/bin/claude'), '/opt/homebrew/bin/claude', '/usr/local/bin/claude'];
  return which('claude', candidates);
}

// Windows: il lanciatore npm (claude.cmd) non si avvia senza shell; si avvia direttamente lo script con Node
function launcher(bin) {
  if (!/\.cmd$/i.test(bin)) return [bin, []];
  const cli = path.join(path.dirname(bin), 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js');
  return fs.existsSync(cli) ? [process.execPath, [cli]] : [bin, []];
}

let workDir = null;
const emptyDir = () => (workDir && fs.existsSync(workDir) ? workDir : (workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pitwall-claude-'))));

// Messaggi in stile OpenAI → prompt di sistema + testo unico (le eventuali battute precedenti come conversazione)
export function toPrompt(messages) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const rest = messages.filter((m) => m.role !== 'system');
  if (rest.length === 1) return { system, prompt: rest[0].content };
  const who = { user: 'PILOTA / APP', assistant: 'TU (INGEGNERE)' };
  return { system, prompt: rest.map((m) => `[${who[m.role] || m.role}]\n${m.content}`).join('\n\n') };
}

// Stessa forma di llm.chat: { text }. Errori come LlmError (rate = limite dell'abbonamento raggiunto).
export function claudeChat({ bin, model = 'sonnet', messages, timeoutMs = 150000 }) {
  if (!bin) return Promise.reject(new LlmError('nokey', 'Claude Code non installato'));
  const { system, prompt } = toPrompt(messages);
  const args = ['-p', '--model', model, '--output-format', 'json', '--tools', '', '--setting-sources', '', '--strict-mcp-config', '--no-session-persistence'];
  if (system) args.push('--system-prompt', system);
  return new Promise((resolve, reject) => {
    let out = '', err = '', done = false;
    const [cmd, pre] = launcher(bin);
    const child = spawn(cmd, [...pre, ...args], { cwd: emptyDir(), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const finish = (fn) => { if (!done) { done = true; clearTimeout(timer); fn(); } };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish(() => reject(new LlmError('timeout', `Claude: nessuna risposta entro ${Math.round(timeoutMs / 1000)} s`)));
    }, timeoutMs);
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => finish(() => reject(new LlmError('network', `Claude Code non avviabile: ${e.message}`))));
    child.on('close', (code) => finish(() => {
      let j = null;
      try { j = JSON.parse(out); } catch { /* non JSON */ }
      const text = String(j?.result ?? '').trim();
      if (j && !j.is_error && text) return resolve({ text, usage: j.usage || null });
      const msg = text || err.trim() || `uscita ${code}`;
      // limite dell'abbonamento (finestra di 5 ore) o accesso scaduto
      if (/limit|usage|rate|quota/i.test(msg)) return reject(new LlmError('rate', `Claude: limite dell'abbonamento raggiunto (${msg.slice(0, 120)})`));
      if (/log ?in|auth|credential|token/i.test(msg)) return reject(new LlmError('auth', `Claude Code: accesso non valido (${msg.slice(0, 120)})`));
      reject(new LlmError('server', `Claude: ${msg.slice(0, 160)}`));
    }));
    child.stdin.end(prompt);
  });
}
