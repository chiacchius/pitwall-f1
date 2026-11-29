#!/usr/bin/env node
// Avvia insieme il ricevitore e il simulatore: utile per provare la dashboard senza PS5.
//   npm run demo            (poi apri http://localhost:8080)
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extra = process.argv.slice(2);
const server = spawn(process.execPath, [path.join(root, 'server/index.js'), '--open'], { stdio: 'inherit' });
let sim;
setTimeout(() => {
  sim = spawn(process.execPath, [path.join(root, 'tools/simulator.js'), ...extra], { stdio: 'inherit' });
}, 800);
const stop = () => { sim?.kill(); server.kill(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
server.on('exit', (code) => { sim?.kill(); process.exit(code ?? 0); });
