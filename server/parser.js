// Parsing dei datagrammi UDP → oggetti JS normalizzati (uguali per formato 2025 e 2026).

import { decode, decodeStruct } from './codec.js';
import { HEADER, SCHEMAS, EXPECTED_SIZES, EVENT_DETAILS } from './schema.js';
import { PACKET_NAMES } from '../public/js/shared/constants.js';

export class ParseError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.code = code;
    Object.assign(this, extra);
  }
}

const N_DIR = 32767.0;

export function parsePacket(buf) {
  if (buf.length < HEADER.size) throw new ParseError('short', `Datagramma troppo corto (${buf.length} byte)`);
  const header = decode(buf, HEADER);
  const fmt = header.packetFormat;
  const schema = SCHEMAS[fmt];
  if (!schema) {
    throw new ParseError('format', `Formato UDP ${fmt} non supportato: imposta "Formato UDP" su 2026 o 2025 nelle impostazioni telemetria del gioco`, { header });
  }
  const id = header.packetId;
  const body = schema.packets[id];
  if (!body) throw new ParseError('unknown', `Pacchetto ${id} sconosciuto per il formato ${fmt}`, { header });

  const expected = EXPECTED_SIZES[fmt][id];
  if (buf.length < expected) {
    throw new ParseError('size', `Pacchetto ${PACKET_NAMES[id]} lungo ${buf.length} byte, attesi ${expected}`, { header });
  }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const data = decodeStruct(view, HEADER.size, body);
  normalize(id, data, fmt, schema.numCars, buf);
  return { header, id, name: PACKET_NAMES[id], format: fmt, numCars: schema.numCars, data, oversized: buf.length > expected };
}

function normalize(id, d, fmt, numCars) {
  switch (id) {
    case 0:
      for (const m of d.carMotionData) {
        if (fmt === 2026) {
          m.gForceLateral /= 1000; m.gForceLongitudinal /= 1000; m.gForceVertical /= 1000;
        }
        m.worldForwardDirX /= N_DIR; m.worldForwardDirY /= N_DIR; m.worldForwardDirZ /= N_DIR;
        m.worldRightDirX /= N_DIR; m.worldRightDirY /= N_DIR; m.worldRightDirZ /= N_DIR;
      }
      break;
    case 1:
      d.marshalZones = d.marshalZones.slice(0, d.numMarshalZones);
      d.weatherForecastSamples = d.weatherForecastSamples.slice(0, d.numWeatherForecastSamples);
      d.weekendStructure = d.weekendStructure.slice(0, d.numSessionsInWeekend);
      if (fmt === 2026) {
        d.activeAeroZonesFull = d.activeAeroZonesFull.slice(0, d.numActiveAeroZonesFull);
        d.activeAeroZonesPartial = d.activeAeroZonesPartial.slice(0, d.numActiveAeroZonesPartial);
        d.drsZones = d.drsZones.slice(0, d.numDRSZones);
      } else {
        d.activeAeroZonesFull = []; d.activeAeroZonesPartial = []; d.drsZones = [];
      }
      break;
    case 2:
      for (const l of d.lapData) {
        l.sector1TimeInMS = l.sector1TimeMinutesPart * 60000 + l.sector1TimeMSPart;
        l.sector2TimeInMS = l.sector2TimeMinutesPart * 60000 + l.sector2TimeMSPart;
        l.deltaToCarInFrontInMS = l.deltaToCarInFrontMinutesPart * 60000 + l.deltaToCarInFrontMSPart;
        l.deltaToRaceLeaderInMS = l.deltaToRaceLeaderMinutesPart * 60000 + l.deltaToRaceLeaderMSPart;
      }
      break;
    case 3: {
      const code = String.fromCharCode(...d.eventStringCode);
      d.code = code;
      const key = code === 'COLL' ? `COLL${fmt}` : code === 'PMDI' ? 'PMEN' : code;
      const s = EVENT_DETAILS[key];
      const raw = Uint8Array.from(d.eventDetails);
      d.details = s ? decodeStruct(new DataView(raw.buffer), 0, s) : {};
      delete d.eventStringCode;
      delete d.eventDetails;
      break;
    }
    case 4:
      d.participants = d.participants.map((p) => ({ ...p, liveryColours: p.liveryColours.slice(0, p.numColours) }));
      break;
    case 11:
      for (const lap of d.lapHistoryData) {
        lap.sector1TimeInMS = lap.sector1TimeMinutesPart * 60000 + lap.sector1TimeMSPart;
        lap.sector2TimeInMS = lap.sector2TimeMinutesPart * 60000 + lap.sector2TimeMSPart;
        lap.sector3TimeInMS = lap.sector3TimeMinutesPart * 60000 + lap.sector3TimeMSPart;
      }
      d.lapHistoryData = d.lapHistoryData.slice(0, d.numLaps);
      d.tyreStintsHistoryData = d.tyreStintsHistoryData.slice(0, d.numTyreStints);
      break;
    case 15: {
      const flat = d.positionForVehicleIdx;
      const laps = [];
      for (let lap = 0; lap < d.numLaps; lap++) laps.push(flat.slice(lap * numCars, (lap + 1) * numCars));
      d.positionForVehicleIdx = laps;
      break;
    }
    case 16:
      break;
    default:
      break;
  }
}
