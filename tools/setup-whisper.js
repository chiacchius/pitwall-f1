#!/usr/bin/env node
// Trascrizione locale (riserva quando Groq non è raggiungibile), su ogni sistema:
// - programma whisper-cli (whisper.cpp): su Mac con Homebrew, altrove indica come installarlo;
// - modello multilingue large-v3-turbo quantizzato (~575 MB) in models/.
//   npm run setup-whisper

import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { which, installHint, PLATFORM } from '../server/platform.js';
import { DEFAULT_MODEL_FILE } from '../server/stt-local.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const URL = `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${DEFAULT_MODEL_FILE}`;

if (!which('whisper-cli', ['/opt/homebrew/bin/whisper-cli', '/usr/local/bin/whisper-cli'])) {
  if (PLATFORM === 'darwin' && which('brew')) {
    console.log('Installing whisper-cpp with Homebrew… / Installo whisper-cpp con Homebrew…');
    spawnSync('brew', ['install', 'whisper-cpp'], { stdio: 'inherit' });
  } else {
    console.log(`whisper-cli not found / non trovato. Install it / installalo: ${installHint('whisper')}`);
    console.log('(the program must be called whisper-cli and be in the PATH / il programma deve chiamarsi whisper-cli ed essere nel PATH)');
  }
}

const dir = path.join(ROOT, 'models');
const file = path.join(dir, DEFAULT_MODEL_FILE);
fs.mkdirSync(dir, { recursive: true });
if (fs.existsSync(file)) {
  console.log(`Model already present / modello già presente: models/${DEFAULT_MODEL_FILE}`);
} else {
  console.log(`Downloading / scarico ${DEFAULT_MODEL_FILE} (~575 MB)…`);
  const res = await fetch(URL);
  if (!res.ok || !res.body) { console.error(`Download failed / download fallito: HTTP ${res.status}`); process.exit(1); }
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0, shown = -1;
  const body = Readable.fromWeb(res.body);
  body.on('data', (c) => {
    got += c.length;
    const pct = total ? Math.floor((got / total) * 100) : 0;
    if (pct !== shown && pct % 5 === 0) { shown = pct; process.stdout.write(`\r  ${pct}%`); }
  });
  await pipeline(body, fs.createWriteStream(`${file}.part`));
  fs.renameSync(`${file}.part`, file);
  console.log('\n  ✓');
}
console.log('Ready: local transcription is used when Groq does not answer. / Pronto: la trascrizione locale si usa se Groq non risponde.');
