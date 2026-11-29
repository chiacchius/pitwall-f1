// Stato aggregato della sessione lato server.
// Conserva l'ultimo pacchetto di ogni tipo (così un browser che si collega riceve subito tutto)
// e accumula le modifiche da inviare ai client al prossimo "tick".

const PER_CAR_PACKETS = new Set([11, 12]); // Session History, Tyre Sets: un pacchetto per vettura
const SKIP_EVENT_LOG = new Set(['BUTN']);
const MAX_EVENTS = 400;

export class RaceState {
  constructor() {
    this.stats = {
      started: Date.now(),
      totalPackets: 0,
      bytes: 0,
      errors: 0,
      lastError: null,
      lastPacketAt: 0,
      source: null,
      format: null,
      gameVersion: null,
      byId: {},
    };
    this.reset(null);
  }

  reset(sessionUID) {
    this.sessionUID = sessionUID;
    this.header = null;
    this.latest = {};
    this.histories = {};
    this.tyreSets = {};
    this.events = [];
    this.lapPositions = [];
    this.dirty = new Set();
    this.dirtyHistories = new Set();
    this.dirtyTyreSets = new Set();
    this.newEvents = [];
    this.resetPending = true;
  }

  ingest(pkt, source) {
    const { header, id, data } = pkt;
    if (header.sessionUID !== this.sessionUID && header.sessionUID !== '0') {
      this.reset(header.sessionUID);
    }
    this.header = header;
    const s = this.stats;
    s.totalPackets++;
    s.lastPacketAt = Date.now();
    s.source = source;
    s.format = pkt.format;
    s.gameVersion = `${header.gameMajorVersion}.${String(header.gameMinorVersion).padStart(2, '0')}`;
    const st = (s.byId[id] ||= { name: pkt.name, count: 0, size: 0, recent: 0, rate: 0 });
    st.count++;
    st.recent++;

    if (id === 3) {
      if (!SKIP_EVENT_LOG.has(data.code)) {
        const ev = { t: header.sessionTime, frame: header.frameIdentifier, code: data.code, ...data.details };
        this.events.push(ev);
        if (this.events.length > MAX_EVENTS) this.events.shift();
        this.newEvents.push(ev);
      }
      return;
    }
    if (id === 11) {
      this.histories[data.carIdx] = data;
      this.dirtyHistories.add(data.carIdx);
      return;
    }
    if (id === 12) {
      this.tyreSets[data.carIdx] = data;
      this.dirtyTyreSets.add(data.carIdx);
      return;
    }
    if (id === 15) {
      data.positionForVehicleIdx.forEach((row, i) => { this.lapPositions[data.lapStart + i] = row; });
      this.latest[15] = { numLaps: this.lapPositions.length, laps: this.lapPositions };
      this.dirty.add(15);
      return;
    }
    if (PER_CAR_PACKETS.has(id)) return;
    this.latest[id] = data;
    this.dirty.add(id);
  }

  noteSize(id, size) {
    const st = this.stats.byId[id];
    if (st) st.size = size;
  }

  noteError(err, size) {
    this.stats.errors++;
    this.stats.lastError = { message: err.message, code: err.code, size, at: Date.now() };
  }

  // Chiamato una volta al secondo per calcolare i pacchetti/s
  updateRates(elapsedSec) {
    for (const st of Object.values(this.stats.byId)) {
      st.rate = st.recent / elapsedSec;
      st.recent = 0;
    }
  }

  snapshot() {
    return {
      sessionUID: this.sessionUID,
      header: this.header,
      packets: this.latest,
      histories: this.histories,
      tyreSets: this.tyreSets,
      events: this.events,
      stats: this.stats,
    };
  }

  // Restituisce le modifiche dall'ultimo tick (o null se non è cambiato nulla)
  drain() {
    if (!this.dirty.size && !this.dirtyHistories.size && !this.dirtyTyreSets.size && !this.newEvents.length && !this.resetPending) {
      return null;
    }
    const upd = { header: this.header, packets: {}, histories: {}, tyreSets: {}, events: this.newEvents };
    if (this.resetPending) upd.reset = this.sessionUID;
    for (const id of this.dirty) upd.packets[id] = this.latest[id];
    for (const i of this.dirtyHistories) upd.histories[i] = this.histories[i];
    for (const i of this.dirtyTyreSets) upd.tyreSets[i] = this.tyreSets[i];
    this.dirty.clear();
    this.dirtyHistories.clear();
    this.dirtyTyreSets.clear();
    this.newEvents = [];
    this.resetPending = false;
    return upd;
  }
}

// Serializzazione compatta: arrotonda i float a 3 decimali per ridurre il traffico verso il browser
export function compactJSON(obj) {
  return JSON.stringify(obj, (_k, v) => (typeof v === 'number' && !Number.isInteger(v) ? Math.round(v * 1000) / 1000 : v));
}
