#!/usr/bin/env node
// Simula la pressione di un tasto sul volante/controller della PS5 inviando eventi UDP "BUTN",
// gli stessi che invia F1 25. Utile per provare il push-to-talk senza console.
//
//   node tools/button.js                 tiene premuto "UDP Action 1" per 2 secondi
//   node tools/button.js --action 3 --hold 4 --port 20777 --host 127.0.0.1

import dgram from 'node:dgram';
import { encode, encodeStruct } from '../server/codec.js';
import { HEADER, SCHEMAS, EVENT_DETAILS } from '../server/schema.js';

const args = process.argv.slice(2);
const opt = (name, def) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : def; };
const HOST = opt('host', '127.0.0.1');
const PORT = Number(opt('port', 20777));
const ACTION = Number(opt('action', 1));
const HOLD = Number(opt('hold', 2));
const bit = 0x00100000 * 2 ** (ACTION - 1);

const sock = dgram.createSocket('udp4');

function butn(status) {
  const body = SCHEMAS[2026].packets[3];
  const buf = new Uint8Array(HEADER.size + body.size);
  const view = new DataView(buf.buffer);
  encodeStruct(view, 0, HEADER, { packetFormat: 2026, gameYear: 25, gameMajorVersion: 1, gameMinorVersion: 20, packetVersion: 1, packetId: 3, sessionUID: '0', playerCarIndex: 0, secondaryPlayerCarIndex: 255 });
  const det = new Uint8Array(12);
  det.set(encode(EVENT_DETAILS.BUTN, { buttonStatus: status >>> 0 }));
  encodeStruct(view, HEADER.size, body, { eventStringCode: [...'BUTN'].map((c) => c.charCodeAt(0)), eventDetails: [...det] });
  return new Promise((r) => sock.send(buf, PORT, HOST, r));
}

console.log(`Premo "UDP Action ${ACTION}" per ${HOLD} s → ${HOST}:${PORT}`);
await butn(bit);
await new Promise((r) => setTimeout(r, HOLD * 1000));
await butn(0);
console.log('Rilasciato.');
sock.close();
