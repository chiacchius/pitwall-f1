// Test: dimensioni dei pacchetti conformi alla specifica e codifica/decodifica reversibile.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEADER, SCHEMAS, EXPECTED_SIZES, EVENT_DETAILS, validateSchemas } from '../server/schema.js';
import { encode, encodeStruct } from '../server/codec.js';
import { parsePacket, ParseError } from '../server/parser.js';

function build(format, id, body) {
  const s = SCHEMAS[format].packets[id];
  const buf = new Uint8Array(HEADER.size + s.size);
  const view = new DataView(buf.buffer);
  encodeStruct(view, 0, HEADER, { packetFormat: format, gameYear: 25, gameMajorVersion: 1, gameMinorVersion: 20, packetVersion: 1, packetId: id, sessionUID: '1234567890123', sessionTime: 12.5, frameIdentifier: 99, overallFrameIdentifier: 99, playerCarIndex: 3, secondaryPlayerCarIndex: 255 });
  encodeStruct(view, HEADER.size, s, body);
  return Buffer.from(buf);
}

test('le dimensioni coincidono con la specifica EA (2025 e 2026)', () => {
  assert.deepEqual(validateSchemas(), []);
  assert.equal(HEADER.size, 29);
  assert.equal(Object.keys(EXPECTED_SIZES[2026]).length, 17);
});

test('header e telemetria 2026: 24 vetture, temperatura motore uint8', () => {
  const cars = Array.from({ length: 24 }, (_, i) => ({ speed: 100 + i, throttle: 0.5, gear: 4, engineRPM: 11000, engineTemperature: 108, tyresPressure: [21, 21, 23, 23], brakesTemperature: [500, 510, 600, 610] }));
  const p = parsePacket(build(2026, 6, { carTelemetryData: cars, suggestedGear: -1 }));
  assert.equal(p.header.sessionUID, '1234567890123');
  assert.equal(p.header.playerCarIndex, 3);
  assert.equal(p.data.carTelemetryData.length, 24);
  assert.equal(p.data.carTelemetryData[23].speed, 123);
  assert.equal(p.data.carTelemetryData[0].engineTemperature, 108);
  assert.deepEqual(p.data.carTelemetryData[5].brakesTemperature, [500, 510, 600, 610]);
  assert.equal(p.data.suggestedGear, -1);
});

test('forze G quantizzate nel 2026 vengono riportate in g', () => {
  const cars = Array.from({ length: 24 }, () => ({ gForceLateral: 3456, gForceLongitudinal: -1200, gForceVertical: 1000, worldForwardDirX: 32767 }));
  const p = parsePacket(build(2026, 0, { carMotionData: cars }));
  assert.equal(p.data.carMotionData[0].gForceLateral, 3.456);
  assert.equal(p.data.carMotionData[0].gForceLongitudinal, -1.2);
  assert.equal(p.data.carMotionData[0].worldForwardDirX, 1);
});

test('ID squadra a 16 bit nei partecipanti 2026', () => {
  const parts = Array.from({ length: 24 }, (_, i) => ({ teamId: 485, driverId: 161, name: `Pilota ${i}` }));
  const p = parsePacket(build(2026, 4, { numActiveCars: 22, participants: parts }));
  assert.equal(p.data.participants[7].teamId, 485);
  assert.equal(p.data.participants[7].name, 'Pilota 7');
});

test('lap data: tempi in minuti+ms ricomposti', () => {
  const laps = Array.from({ length: 24 }, () => ({ sector1TimeMinutesPart: 1, sector1TimeMSPart: 2345, deltaToRaceLeaderMinutesPart: 0, deltaToRaceLeaderMSPart: 4567, resultStatus: 2 }));
  const p = parsePacket(build(2026, 2, { lapData: laps }));
  assert.equal(p.data.lapData[0].sector1TimeInMS, 62345);
  assert.equal(p.data.lapData[0].deltaToRaceLeaderInMS, 4567);
});

test('evento collisione 2026 con gravità', () => {
  const det = new Uint8Array(12);
  det.set(encode(EVENT_DETAILS.COLL2026, { vehicle1Idx: 4, vehicle2Idx: 9, severity: 2 }));
  const p = parsePacket(build(2026, 3, { eventStringCode: [...'COLL'].map((c) => c.charCodeAt(0)), eventDetails: [...det] }));
  assert.equal(p.data.code, 'COLL');
  assert.deepEqual(p.data.details, { vehicle1Idx: 4, vehicle2Idx: 9, severity: 2 });
});

test('sessione 2026: zone di aerodinamica attiva', () => {
  const p = parsePacket(build(2026, 1, { trackLength: 5000, numActiveAeroZonesFull: 2, activeAeroZonesFull: [{ zoneStart: 0.1, zoneEnd: 0.2 }, { zoneStart: 0.5, zoneEnd: 0.6 }], startReactionTime: 0.25 }));
  assert.equal(p.data.activeAeroZonesFull.length, 2);
  assert.ok(Math.abs(p.data.activeAeroZonesFull[1].zoneEnd - 0.6) < 1e-6);
  assert.ok(Math.abs(p.data.startReactionTime - 0.25) < 1e-6);
});

test('formato 2025: 22 vetture e forze G in float', () => {
  const cars = Array.from({ length: 22 }, () => ({ gForceLateral: 2.5 }));
  const p = parsePacket(build(2025, 0, { carMotionData: cars }));
  assert.equal(p.data.carMotionData.length, 22);
  assert.equal(p.data.carMotionData[0].gForceLateral, 2.5);
});

test('formato non supportato o pacchetto troncato producono errori chiari', () => {
  const buf = build(2026, 6, {});
  buf.writeUInt16LE(2023, 0);
  assert.throws(() => parsePacket(buf), (e) => e instanceof ParseError && e.code === 'format');
  const short = build(2026, 6, {}).subarray(0, 500);
  assert.throws(() => parsePacket(short), (e) => e instanceof ParseError && e.code === 'size');
});
