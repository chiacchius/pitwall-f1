#!/usr/bin/env node
// Avvio semplice di Pit Wall (npm start, o i file start.command / start.bat / start.sh):
//   1. controlla la versione di Node;
//   2. la prima volta scarica la numerazione ufficiale delle curve (data/tracks.json, facoltativa);
//   3. avvia il server e apre la dashboard nel browser (--no-open per non aprirla).
// Le altre opzioni passano al server: node start.js --help

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { nodeOk } from './server/platform.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

if (!nodeOk()) {
  console.error(`\n  Pit Wall needs Node.js 22.13 or newer (you have ${process.versions.node}).`);
  console.error('  Serve Node.js 22.13 o più recente: https://nodejs.org (versione LTS).\n');
  process.exit(1);
}

// Curve con numeri e nomi ufficiali: generate dai dati pubblici di MultiViewer. Senza rete l'app usa la sua numerazione.
const tracks = path.join(ROOT, 'data', 'tracks.json');
if (!fs.existsSync(tracks) && !process.argv.includes('--help')) {
  console.log('  First start: downloading official corner names… / Primo avvio: scarico i nomi ufficiali delle curve…');
  const tmp = path.join(os.tmpdir(), `pitwall-tracks-${process.pid}.json`);
  const r = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'build-tracks.js'), '--out', tmp], { stdio: ['ignore', 'ignore', 'ignore'], timeout: 120000 });
  try {
    const n = Object.keys(JSON.parse(fs.readFileSync(tmp, 'utf8')).tracks || {}).length;
    if (r.status === 0 && n >= 20) {
      fs.mkdirSync(path.dirname(tracks), { recursive: true });
      fs.copyFileSync(tmp, tracks);
      console.log(`  ✓ ${n} circuits / circuiti`);
    } else throw new Error('incomplete');
  } catch {
    console.log('  (offline or unavailable: generic corner numbers for now / non disponibile: per ora numerazione generica)');
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

if (!process.argv.includes('--no-open') && !process.argv.includes('--open')) process.argv.push('--open');
await import('./server/index.js');
