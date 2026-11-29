// Push-to-talk: un tasto sul volante/controller della PS5 (evento UDP "BUTN") accende la registrazione
// dal microfono del computer. La cattura audio usa ffmpeg (AVFoundation su Mac, DirectShow su Windows,
// PulseAudio/ALSA su Linux: platform.js) e gira sul server, quindi funziona anche se la dashboard non è
// in primo piano o è aperta su un tablet.

import { spawn, execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { micBackend, installHint, PLATFORM } from './platform.js';
import { t } from '../public/js/shared/i18n.js';

const noFfmpeg = () => t('ffmpeg non è installato: installalo con "{cmd}".', { cmd: installHint('ffmpeg') });

const RATE = 16000; // Hz, mono, 16 bit: il formato che si aspettano i motori di trascrizione (Whisper)
const BYTES_PER_SEC = RATE * 2;
const PREROLL_SEC = 0.5; // audio tenuto in memoria prima della pressione, per non tagliare la prima parola
const MIN_CLIP_SEC = 0.35; // sotto questa durata è un tocco accidentale
const KEEP_CLIPS = 20;
const VIRTUAL_DEVICES = /teams|zoom|blackhole|soundflower|loopback|virtual|aggregate|webex|discord/i;

export const DEFAULT_BUTTON = 0x00100000; // "UDP Action 1"

const DEFAULTS = { button: DEFAULT_BUTTON, mode: 'hold', device: null, maxSeconds: 15, armed: false };

export class Voice extends EventEmitter {
  constructor({ dir, settingsFile, testInput = false }) {
    super();
    this.dir = dir;
    this.settingsFile = settingsFile;
    this.testInput = testInput; // genera un tono invece di usare il microfono (per i test)
    this.config = { ...DEFAULTS, ...this.#loadSettings() };
    this.proc = null;
    this.devices = [];
    this.state = { armed: false, recording: false, learning: false, level: -90, error: null, hint: null, lastClip: null, recordingFor: 0 };
    this.prevButtons = 0;
    this.preroll = [];
    this.prerollBytes = 0;
    this.chunks = [];
    this.recBytes = 0;
    this.recStarted = 0;
    this.peakSinceArm = 0;
    this.learnTimer = null;
    this.maxTimer = null;
    fs.mkdirSync(dir, { recursive: true });
    this.state.lastClip = this.#latestClip();
  }

  // ---------------------------------------------------------------- impostazioni
  #loadSettings() {
    try { return JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')).voice || {}; } catch { return {}; }
  }

  #saveSettings() {
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.settingsFile, 'utf8')); } catch { /* file nuovo */ }
    all.voice = this.config;
    fs.writeFileSync(this.settingsFile, JSON.stringify(all, null, 2));
  }

  setConfig(patch) {
    const allowed = {};
    if (patch.mode === 'hold' || patch.mode === 'toggle') allowed.mode = patch.mode;
    if (typeof patch.device === 'string' || patch.device === null) allowed.device = patch.device;
    if (Number.isInteger(patch.button) && patch.button > 0) allowed.button = patch.button;
    const deviceChanged = 'device' in allowed && allowed.device !== this.config.device;
    Object.assign(this.config, allowed);
    this.#saveSettings();
    if (deviceChanged && this.state.armed) { this.disarm(); this.arm(); }
    this.#emit();
  }

  snapshot() {
    return { ...this.state, config: this.config, devices: this.devices, test: this.testInput };
  }

  #emit() {
    this.emit('change', this.snapshot());
  }

  // ---------------------------------------------------------------- dispositivi
  listDevices() {
    if (this.testInput) {
      this.devices = ['Tono di prova'];
      return Promise.resolve(this.devices);
    }
    const mic = micBackend();
    if (mic.list) return mic.list().then((d) => (this.devices = d));
    return new Promise((resolve) => {
      execFile('ffmpeg', mic.listArgs, { windowsHide: true }, (err, _out, stderr) => {
        if (err && err.code === 'ENOENT') {
          this.state.error = noFfmpeg();
          this.devices = [];
          return resolve([]);
        }
        this.devices = mic.parse(stderr);
        resolve(this.devices);
      });
    });
  }

  async #defaultDevice() {
    const physical = this.devices.filter((d) => !VIRTUAL_DEVICES.test(d));
    // il dispositivo di ingresso predefinito del sistema, se è tra quelli trovati
    const sysDefault = await micBackend().systemDefault();
    if (sysDefault && physical.includes(sysDefault)) return sysDefault;
    return physical[0] || this.devices[0] || null;
  }

  // ---------------------------------------------------------------- cattura
  // Una sola cattura alla volta: richieste di accensione ravvicinate (clic + tasto) riusano la stessa
  arm() {
    if (this.proc) return Promise.resolve();
    if (!this.arming) this.arming = this.#arm().finally(() => { this.arming = null; });
    return this.arming;
  }

  async #arm() {
    this.state.error = null;
    this.state.hint = null;
    await this.listDevices();
    let input;
    if (this.testInput) {
      input = ['-re', '-f', 'lavfi', '-i', `sine=frequency=330:sample_rate=${RATE}`];
    } else {
      let device = this.config.device && this.devices.includes(this.config.device) ? this.config.device : await this.#defaultDevice();
      if (!device) {
        this.state.error = this.state.error || t('Nessun microfono trovato su questo computer.');
        this.#emit();
        return;
      }
      this.state.device = device;
      input = micBackend().input(device);
    }
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin', ...input, '-ac', '1', '-ar', String(RATE), '-f', 's16le', 'pipe:1'];
    const proc = spawn('ffmpeg', args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    this.proc = proc;
    this.state.armed = true;
    this.peakSinceArm = 0;
    this.armedAt = Date.now();
    let stderr = '';
    proc.stderr.on('data', (d) => { stderr += d; });
    proc.stdout.on('data', (buf) => { if (this.proc === proc) this.#onAudio(buf); });
    proc.on('error', (err) => {
      this.state.error = err.code === 'ENOENT' ? noFfmpeg() : err.message;
    });
    proc.on('close', () => {
      if (this.proc !== proc) return; // processo già sostituito o spento di proposito
      this.proc = null;
      if (this.state.recording) this.stopRecording();
      this.state.armed = false;
      if (!proc.intentional) {
        this.state.error = this.state.error || `${t('Il microfono si è fermato')}${stderr ? `: ${stderr.trim().split('\n').pop()}` : ''}`;
      }
      this.#emit();
    });
    // permesso negato dal sistema: ffmpeg registra solo silenzio assoluto
    setTimeout(() => {
      if (this.proc === proc && this.peakSinceArm === 0 && !this.testInput) {
        this.state.hint = PLATFORM === 'darwin'
          ? t('Il microfono registra solo silenzio. Probabilmente macOS non ha dato il permesso: Impostazioni di Sistema → Privacy e sicurezza → Microfono, abilita l\'app da cui avvii il server (Terminale, iTerm o VS Code), poi riavvia il server.')
          : PLATFORM === 'win32'
            ? t('Il microfono registra solo silenzio. Controlla Impostazioni → Privacy e sicurezza → Microfono ("Consenti alle app desktop di accedere al microfono") e che il microfono scelto non sia disattivato.')
            : t('Il microfono registra solo silenzio. Controlla che il microfono scelto non sia disattivato (pavucontrol o le impostazioni audio).');
        this.#emit();
      }
    }, 2500);
    this.config.armed = true;
    this.#saveSettings();
    this.#emit();
  }

  disarm() {
    if (this.state.recording) this.stopRecording();
    if (this.proc) {
      this.proc.intentional = true;
      this.proc.kill('SIGKILL');
    }
    this.proc = null;
    this.state.armed = false;
    this.state.level = -90;
    this.state.hint = null;
    this.config.armed = false;
    this.#saveSettings();
    this.#emit();
  }

  #onAudio(buf) {
    // livello (dBFS) per l'indicatore nella dashboard
    let sum = 0, peak = 0;
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const s = buf.readInt16LE(i);
      sum += s * s;
      const a = Math.abs(s);
      if (a > peak) peak = a;
    }
    const n = Math.max(1, buf.length / 2);
    const rms = Math.sqrt(sum / n) / 32768;
    const db = rms > 0 ? 20 * Math.log10(rms) : -90;
    this.state.level = Math.max(-90, Math.round(db));
    if (peak > this.peakSinceArm) {
      this.peakSinceArm = peak;
      if (this.state.hint && peak > 0) { this.state.hint = null; this.#emit(); }
    }

    if (this.state.recording) {
      this.chunks.push(buf);
      this.recBytes += buf.length;
      this.state.recordingFor = this.recBytes / BYTES_PER_SEC;
    } else {
      this.preroll.push(buf);
      this.prerollBytes += buf.length;
      while (this.prerollBytes - this.preroll[0].length > PREROLL_SEC * BYTES_PER_SEC) {
        this.prerollBytes -= this.preroll.shift().length;
      }
    }
  }

  async startRecording(source = 'manuale') {
    if (this.state.recording) return;
    if (!this.proc) await this.arm(); // si accende al volo (le prime parole potrebbero perdersi)
    if (!this.proc) return;
    this.chunks = [...this.preroll];
    this.recBytes = this.prerollBytes;
    this.preroll = [];
    this.prerollBytes = 0;
    this.recStarted = Date.now();
    this.state.recording = true;
    this.state.recordingFor = 0;
    this.state.source = source;
    clearTimeout(this.maxTimer);
    this.maxTimer = setTimeout(() => this.stopRecording(), this.config.maxSeconds * 1000);
    this.emit('start', { source });
    this.#emit();
  }

  stopRecording() {
    if (!this.state.recording) return null;
    clearTimeout(this.maxTimer);
    this.state.recording = false;
    const pcm = Buffer.concat(this.chunks);
    this.chunks = [];
    this.recBytes = 0;
    const seconds = pcm.length / BYTES_PER_SEC;
    let clip = null;
    if (seconds - PREROLL_SEC >= MIN_CLIP_SEC || (Date.now() - this.recStarted) / 1000 >= MIN_CLIP_SEC) {
      const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
      const name = `domanda-${stamp}.wav`;
      fs.writeFileSync(path.join(this.dir, name), wav(pcm));
      clip = { name, seconds: Math.round(seconds * 10) / 10, at: Date.now() };
      this.state.lastClip = clip;
      this.#prune();
      this.emit('clip', { ...clip, file: path.join(this.dir, name) });
    }
    this.#emit();
    return clip;
  }

  // ---------------------------------------------------------------- tasti dalla PS5
  onButtons(status) {
    const prev = this.prevButtons;
    this.prevButtons = status;
    const pressedNow = status & ~prev;

    if (this.state.learning) {
      if (pressedNow) {
        const bit = pressedNow & -pressedNow; // il bit più basso tra quelli appena premuti
        this.state.learning = false;
        clearTimeout(this.learnTimer);
        this.setConfig({ button: bit >>> 0 });
      }
      return;
    }

    const btn = this.config.button;
    const down = (status & btn) !== 0;
    const wasDown = (prev & btn) !== 0;
    if (down && !wasDown) {
      if (this.config.mode === 'toggle' && this.state.recording) this.stopRecording();
      else this.startRecording('tasto');
    } else if (!down && wasDown && this.config.mode === 'hold') {
      this.stopRecording();
    }
  }

  // pulsante a schermo / barra spaziatrice
  ptt(down) {
    if (down) this.startRecording('dashboard');
    else this.stopRecording();
  }

  learn(seconds = 15) {
    this.state.learning = true;
    clearTimeout(this.learnTimer);
    this.learnTimer = setTimeout(() => { this.state.learning = false; this.#emit(); }, seconds * 1000);
    this.#emit();
  }

  cancelLearn() {
    this.state.learning = false;
    clearTimeout(this.learnTimer);
    this.#emit();
  }

  // ---------------------------------------------------------------- file
  clipPath(name) {
    if (!/^domanda-[\dT-]+\.wav$/.test(name)) return null;
    const p = path.join(this.dir, name);
    return fs.existsSync(p) ? p : null;
  }

  #clips() {
    try { return fs.readdirSync(this.dir).filter((f) => /^domanda-.*\.wav$/.test(f)).sort(); } catch { return []; }
  }

  #latestClip() {
    const last = this.#clips().at(-1);
    if (!last) return null;
    const size = fs.statSync(path.join(this.dir, last)).size;
    return { name: last, seconds: Math.round(((size - 44) / BYTES_PER_SEC) * 10) / 10, at: fs.statSync(path.join(this.dir, last)).mtimeMs };
  }

  #prune() {
    const all = this.#clips();
    for (const f of all.slice(0, Math.max(0, all.length - KEEP_CLIPS))) fs.rmSync(path.join(this.dir, f), { force: true });
  }

  shutdown() {
    if (this.proc) { this.proc.intentional = true; this.proc.kill('SIGKILL'); }
  }
}

// Intestazione WAV PCM 16 bit mono
function wav(pcm) {
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(BYTES_PER_SEC, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}
