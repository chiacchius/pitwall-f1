// Voce AI (Qwen3-TTS, locale con MLX): avvia e sorveglia tools/tts/server.py, che resta acceso con il modello
// caricato. Lo Speaker la usa quando è pronta; altrimenti (o se si ferma) parla la voce di sistema.
// Funziona solo sui Mac con Apple Silicon (MLX): altrove resta non installata.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { AI_VOICE_SUPPORTED } from './platform.js';

export class AiVoice extends EventEmitter {
  constructor({ root, port = 18777, speaker = 'Aiden', instruct = null, model = null, python = null, script = null, log = console } = {}) {
    super();
    this.python = python || path.join(root, 'models/tts/.venv/bin/python');
    this.script = script || path.join(root, 'tools/tts/server.py');
    this.port = port;
    this.speaker = speaker;
    this.lang = 'it'; // lingua delle frasi (la imposta l'ingegnere)
    this.instruct = instruct;
    this.model = model;
    this.log = log;
    this.proc = null;
    this.ready = false;
    this.failures = 0;
    this.stopped = false;
  }

  get installed() {
    return AI_VOICE_SUPPORTED && fs.existsSync(this.python) && fs.existsSync(this.script);
  }

  get url() {
    return `http://127.0.0.1:${this.port}`;
  }

  start() {
    if (this.proc || !this.installed) return;
    this.stopped = false;
    const args = [this.script, '--port', String(this.port), '--speaker', this.speaker];
    if (this.instruct) args.push('--instruct', this.instruct);
    if (this.model) args.push('--model', this.model);
    const proc = spawn(this.python, args, { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TOKENIZERS_PARALLELISM: 'false' } });
    this.proc = proc;
    this.log.log?.('[voce AI] avvio di Qwen3-TTS (il primo avvio scarica il modello)…');
    let buf = '';
    proc.stdout.on('data', (d) => {
      buf += d;
      if (!this.ready && /PRONTO/.test(buf)) {
        this.ready = true;
        this.failures = 0;
        this.log.log?.('[voce AI] pronta');
        this.emit('ready');
      }
    });
    proc.stderr.on('data', () => {}); // avvisi delle librerie: non servono
    proc.on('exit', (code) => {
      this.proc = null;
      const was = this.ready;
      this.ready = false;
      if (was) this.emit('down');
      if (this.stopped) return;
      // si è fermata: riprovo con attesa crescente (al massimo 5 volte), intanto parla la voce del Mac
      this.failures++;
      if (this.failures <= 5) setTimeout(() => this.start(), Math.min(60000, 2000 * 2 ** this.failures)).unref?.();
      else this.log.warn?.(`[voce AI] non disponibile (uscita ${code}): uso la voce del Mac`);
    });
  }

  shutdown() {
    this.stopped = true;
    this.ready = false;
    if (this.proc) this.proc.kill('SIGTERM');
  }

  // Dice una frase; si risolve a fine frase con { interrupted }. Lancia un errore se la voce AI non risponde.
  async say(text) {
    if (!this.ready) throw new Error('voce AI non pronta');
    const r = await fetch(`${this.url}/say`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, speaker: this.speaker, language: this.lang === 'en' ? 'English' : 'Italian' }), signal: AbortSignal.timeout(180000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || `voce AI: errore ${r.status}`);
    return { interrupted: !!j.interrupted, seconds: j.seconds };
  }

  stop() {
    if (!this.ready) return;
    fetch(`${this.url}/stop`, { method: 'POST', signal: AbortSignal.timeout(2000) }).catch(() => {});
  }
}
