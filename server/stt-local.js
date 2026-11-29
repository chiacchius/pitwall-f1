// Trascrizione in locale con whisper.cpp (whisper-cli), usata se Groq non è raggiungibile.
// Installazione: npm run setup-whisper (brew install whisper-cpp + download del modello).

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { which } from './platform.js';

export const DEFAULT_MODEL_FILE = 'ggml-large-v3-turbo-q5_0.bin';

const CANDIDATES = ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'];

let cachedBin;
export function findWhisper(modelsDir) {
  // Mac (Homebrew) nei percorsi soliti, altrimenti nel PATH (Windows: whisper-cli.exe; build vecchie: main)
  if (cachedBin === undefined) cachedBin = which('whisper-cli', CANDIDATES) || null;
  const bin = cachedBin;
  let model = null;
  try {
    const files = fs.readdirSync(modelsDir).filter((f) => /^ggml-.*\.bin$/.test(f));
    model = files.includes(DEFAULT_MODEL_FILE) ? DEFAULT_MODEL_FILE : files[0] || null;
  } catch { /* cartella assente */ }
  return { bin, model: model ? path.join(modelsDir, model) : null, ready: !!(bin && model) };
}

export function transcribeLocal({ modelsDir, file, language = 'it', prompt = '', timeoutMs = 30000 }) {
  const w = findWhisper(modelsDir);
  if (!w.bin) return Promise.reject(new Error('whisper-cli non installato (npm run setup-whisper)'));
  if (!w.model) return Promise.reject(new Error(`modello Whisper mancante in ${modelsDir} (npm run setup-whisper)`));
  const args = ['-m', w.model, '-f', file, '-l', language, '-nt', '-np', '-t', '6'];
  if (prompt) args.push('--prompt', prompt);
  return new Promise((resolve, reject) => {
    execFile(w.bin, args, { timeout: timeoutMs, maxBuffer: 1 << 20, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(`whisper-cli: ${String(stderr || err.message).trim().split('\n').pop()}`));
      const text = String(stdout).replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim();
      resolve({ text });
    });
  });
}
