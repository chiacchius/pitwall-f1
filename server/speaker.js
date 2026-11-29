// Voce dell'ingegnere dagli altoparlanti: voce AI (Qwen3-TTS, vedi ai-voice.js) quando è pronta,
// altrimenti la sintesi vocale del sistema (macOS `say`, Windows System.Speech, Linux spd-say/espeak-ng: platform.js).
// Coda con priorità: le risposte passano davanti agli avvisi; stop() zittisce subito.

import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { systemTts } from './platform.js';

export const PRIORITY = { answer: 0, alert: 1, tip: 2 };

export class Speaker extends EventEmitter {
  constructor({ voice = null, rate = 195, command = null, ai = null, lang = 'it', tts = systemTts() } = {}) {
    super();
    this.lang = lang; // lingua della voce di sistema quando non è scelta una voce precisa
    this.tts = tts;
    this.ai = ai; // voce AI (AiVoice) o null
    this.useAi = true; // interruttore dalle impostazioni
    this.voice = voice;
    this.rate = rate;
    this.command = command; // programma alternativo con gli argomenti di `say` (test, --mute)
    this.queue = [];
    this.proc = null;
    this.current = null;
  }

  get speaking() {
    return !!this.proc;
  }

  // Motore in uso adesso: 'ai' se la voce AI è pronta e accesa, altrimenti 'mac' (= voce di sistema)
  get engine() {
    return this.useAi && this.ai?.ready ? 'ai' : 'mac';
  }

  // Voci di sistema installate per una lingua
  static listVoices(lang = 'it', tts = systemTts()) {
    return tts.list(lang);
  }

  // Avvia la voce di sistema per una frase: un processo con 'close' a fine lettura
  #spawnSystem(text) {
    if (this.command) return spawn(this.command, ['-v', this.voice || '', '-r', String(this.rate), text], { stdio: 'ignore' });
    const { cmd, args, env, stdin } = this.tts.spawnArgs({ voice: this.voice, rate: this.rate, lang: this.lang, text });
    const proc = spawn(cmd, args, { stdio: [stdin ? 'pipe' : 'ignore', 'ignore', 'ignore'], env, windowsHide: true });
    if (stdin) { proc.stdin.on('error', () => {}); proc.stdin.end(text); }
    return proc;
  }

  say(text, { priority = PRIORITY.answer, key = null } = {}) {
    const t = String(text || '').trim();
    if (!t) return;
    if (key && (this.current?.key === key || this.queue.some((q) => q.key === key))) return;
    const item = { text: t, priority, key };
    // inserimento stabile per priorità
    const at = this.queue.findIndex((q) => q.priority > priority);
    if (at < 0) this.queue.push(item); else this.queue.splice(at, 0, item);
    // una risposta interrompe un avviso in corso
    if (this.current && priority < this.current.priority) this.#kill();
    this.#next();
  }

  stop() {
    this.queue = [];
    this.#kill();
  }

  // elimina dalla coda gli avvisi e i consigli non ancora letti
  dropAlerts() {
    this.queue = this.queue.filter((q) => q.priority === PRIORITY.answer);
  }

  #kill() {
    if (this.proc) {
      this.proc.interrupted = true;
      this.proc.kill('SIGKILL');
    }
  }

  // Frase con la voce AI: lo stesso ciclo di vita di un processo `say` (proc finto con kill → stop della voce AI)
  #speakAi(item) {
    const proc = new EventEmitter();
    proc.kill = () => { this.ai.stop(); };
    this.ai.say(item.text)
      .then((r) => { if (r.interrupted) proc.interrupted = true; proc.emit('close'); })
      .catch((err) => {
        // voce AI caduta: questa frase la dice la voce del Mac
        this.emit('error', err);
        if (proc.interrupted) return proc.emit('close');
        const say = this.#spawnSystem(item.text);
        proc.kill = () => say.kill('SIGKILL');
        say.on('close', () => proc.emit('close'));
        say.on('error', () => proc.emit('close'));
      });
    return proc;
  }

  #next() {
    if (this.proc || !this.queue.length) return;
    const item = this.queue.shift();
    this.current = item;
    const proc = this.engine === 'ai' ? this.#speakAi(item) : this.#spawnSystem(item.text);
    this.proc = proc;
    this.emit('start', item);
    const done = () => {
      if (this.proc !== proc) return;
      this.proc = null;
      this.current = null;
      this.emit('end', { ...item, interrupted: !!proc.interrupted });
      this.#next();
    };
    proc.on('close', done);
    proc.on('error', (err) => { this.emit('error', err); done(); });
  }
}
