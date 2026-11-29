// Differenze tra sistemi operativi (macOS, Windows, Linux) raccolte in un posto solo:
// dove trovare i programmi, come catturare il microfono con ffmpeg, quale sintesi vocale di sistema usare.

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const PLATFORM = process.platform; // 'darwin' | 'win32' | 'linux'

// Percorso completo di un programma nel PATH (o tra i candidati), null se manca
export function which(bin, candidates = [], platform = PLATFORM) {
  for (const c of candidates) if (c && fs.existsSync(c)) return c;
  const exts = platform === 'win32' ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').map((e) => e.toLowerCase()) : [''];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const p = path.join(dir, bin + (platform === 'win32' && !bin.toLowerCase().endsWith(ext) ? ext : ''));
      try { if (fs.statSync(p).isFile()) return p; } catch { /* non c'è */ }
    }
  }
  return null;
}

// Come installare un programma che manca, nel modo tipico del sistema
export function installHint(tool, platform = PLATFORM) {
  const pkg = {
    ffmpeg: { darwin: 'brew install ffmpeg', win32: 'winget install Gyan.FFmpeg', linux: 'sudo apt install ffmpeg' },
    whisper: { darwin: 'brew install whisper-cpp', win32: 'https://github.com/ggml-org/whisper.cpp/releases', linux: 'https://github.com/ggml-org/whisper.cpp' },
    espeak: { linux: 'sudo apt install speech-dispatcher espeak-ng' },
  }[tool] || {};
  return pkg[platform] || pkg.linux || '';
}

// ---------------------------------------------------------------- microfono (ffmpeg)
// Ogni sistema ha il suo modo di leggere il microfono: AVFoundation (Mac), DirectShow (Windows), PulseAudio/ALSA (Linux)
export function micBackend(platform = PLATFORM) {
  if (platform === 'win32') {
    return {
      listArgs: ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'],
      parse: parseDshowDevices,
      input: (device) => ['-f', 'dshow', '-i', `audio=${device}`],
      systemDefault: () => Promise.resolve(null),
    };
  }
  if (platform === 'linux') {
    return {
      list: listPulseSources,
      input: (device) => (device === 'ALSA' ? ['-f', 'alsa', '-i', 'default'] : ['-f', 'pulse', '-i', device]),
      systemDefault: () => Promise.resolve('default'),
    };
  }
  return {
    listArgs: ['-hide_banner', '-f', 'avfoundation', '-list_devices', 'true', '-i', ''],
    parse: parseAvfoundationDevices,
    input: (device) => ['-f', 'avfoundation', '-i', `:${device}`],
    systemDefault: macDefaultInput,
  };
}

export function parseAvfoundationDevices(stderr) {
  const audio = String(stderr || '').split(/AVFoundation audio devices:/)[1] || '';
  return [...audio.matchAll(/\]\s\[(\d+)\]\s(.+)$/gm)].map((m) => m[2].trim());
}

// ffmpeg recenti: `"Microfono (Realtek)" (audio)`; più vecchi: sezione "DirectShow audio devices" con i nomi tra virgolette
export function parseDshowDevices(stderr) {
  const text = String(stderr || '');
  const tagged = [...text.matchAll(/"([^"]+)"\s+\(audio\)/g)].map((m) => m[1]);
  if (tagged.length) return [...new Set(tagged)];
  const section = text.split(/DirectShow audio devices/)[1] || '';
  return [...section.matchAll(/\]\s+"([^"]+)"\s*$/gm)].map((m) => m[1]);
}

// PulseAudio/PipeWire: "default" più le sorgenti vere (senza i monitor delle uscite); senza pactl, ALSA
function listPulseSources() {
  return new Promise((resolve) => {
    execFile('pactl', ['list', 'short', 'sources'], { timeout: 5000 }, (err, out) => {
      if (err) return resolve(['ALSA']);
      const names = String(out).split('\n').map((l) => l.split('\t')[1]).filter((n) => n && !/\.monitor$/.test(n));
      resolve(['default', ...names]);
    });
  });
}

function macDefaultInput() {
  return new Promise((resolve) => {
    execFile('system_profiler', ['SPAudioDataType'], { timeout: 8000 }, (err, out) => {
      if (err) return resolve(null);
      for (const block of String(out).split(/\n\s*\n/)) {
        if (/Default Input Device: Yes/.test(block)) {
          const name = (block.match(/Input Source:\s*(.+)/) || [])[1];
          if (name) return resolve(name.trim());
        }
      }
      resolve(null);
    });
  });
}

// ---------------------------------------------------------------- sintesi vocale di sistema
// macOS: `say`; Windows: System.Speech da PowerShell (testo da stdin, niente problemi di virgolette);
// Linux: speech-dispatcher (spd-say) o espeak-ng.
const LOCALE = { it: 'it-IT', en: 'en-GB' };

export function systemTts(platform = PLATFORM) {
  if (platform === 'win32') {
    const ps = 'Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; '
      + '$ok = $false; if ($env:PW_VOICE) { try { $s.SelectVoice($env:PW_VOICE); $ok = $true } catch {} } '
      + 'if (-not $ok -and $env:PW_CULTURE) { try { $s.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::NotSet, [System.Speech.Synthesis.VoiceAge]::NotSet, 0, [System.Globalization.CultureInfo]::new($env:PW_CULTURE)) } catch {} } '
      + '$s.Rate = [int]$env:PW_RATE; $s.Speak([Console]::In.ReadToEnd())';
    return {
      name: 'windows',
      spawnArgs: ({ voice, rate, lang }) => ({
        cmd: 'powershell.exe',
        args: ['-NoProfile', '-NonInteractive', '-Command', ps],
        env: { ...process.env, PW_VOICE: voice || '', PW_CULTURE: LOCALE[lang] || 'en-GB', PW_RATE: String(Math.max(-10, Math.min(10, Math.round((rate - 180) / 12)))) },
        stdin: true,
      }),
      list: listWindowsVoices,
    };
  }
  if (platform === 'linux') {
    const spd = which('spd-say');
    const espeak = which('espeak-ng') || which('espeak');
    return {
      name: spd ? 'spd-say' : espeak ? 'espeak' : null,
      spawnArgs: ({ rate, lang, text }) => (spd
        ? { cmd: spd, args: ['-w', '-l', lang, '-r', String(Math.max(-100, Math.min(100, Math.round((rate - 180) * 1.2)))), text] }
        : { cmd: espeak || 'espeak-ng', args: ['-v', lang, '-s', String(Math.round(rate * 0.9)), text] }),
      list: () => Promise.resolve([]),
    };
  }
  return {
    name: 'say',
    spawnArgs: ({ voice, rate, text }) => ({ cmd: 'say', args: [...(voice ? ['-v', voice] : []), '-r', String(rate), text] }),
    list: listMacVoices,
  };
}

// Voci di macOS per una lingua (it_IT; per l'inglese tutte le varianti en_*)
function listMacVoices(lang = 'it') {
  return new Promise((resolve) => {
    execFile('say', ['-v', '?'], (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split('\n')
        .map((line) => line.match(/^(.+?)\s+([a-z]{2}_[A-Z]{2})\s+#/))
        .filter((m) => m && m[2].startsWith(`${lang}_`))
        .map((m) => m[1].trim()));
    });
  });
}

function listWindowsVoices(lang = 'it') {
  return new Promise((resolve) => {
    const ps = 'Add-Type -AssemblyName System.Speech; (New-Object System.Speech.Synthesis.SpeechSynthesizer).GetInstalledVoices() | ForEach-Object { $_.VoiceInfo.Name + "|" + $_.VoiceInfo.Culture.Name }';
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], { timeout: 15000 }, (err, out) => {
      if (err) return resolve([]);
      resolve(String(out).split(/\r?\n/).map((l) => l.trim().split('|')).filter(([n, c]) => n && c?.startsWith(`${lang}-`)).map(([n]) => n));
    });
  });
}

// La voce AI (Qwen3-TTS con MLX) gira solo sui Mac con Apple Silicon
export const AI_VOICE_SUPPORTED = PLATFORM === 'darwin' && os.arch() === 'arm64';

// Versione di Node adatta (node:sqlite senza flag da 22.13)
export function nodeOk(v = process.versions.node) {
  const [a, b] = v.split('.').map(Number);
  return a > 22 || (a === 22 && b >= 13);
}
