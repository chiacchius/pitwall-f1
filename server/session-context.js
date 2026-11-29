// Contesto della sessione in corso: tipo (prove/qualifica/gara), circuito e weekend di appartenenza.
// Il gioco invia weekendLinkIdentifier: uguale per prove, qualifica e gara dello stesso weekend.
//
// Eventi:
//   'start' (meta)  nuova sessione riconosciuta (primo pacchetto Session con un nuovo sessionUID)
//   'end'   (meta)  sessione terminata (evento SEND del gioco, cambio sessione o chiusura del server)

import { EventEmitter } from 'node:events';

// Categoria della sessione usata da coach, energia, ingegnere e archivio
export function sessionKind(sessionType) {
  if (sessionType >= 1 && sessionType <= 4) return 'prove';
  if (sessionType >= 5 && sessionType <= 14) return 'qualifica';
  if (sessionType >= 15 && sessionType <= 17) return 'gara';
  if (sessionType === 18) return 'timetrial';
  return 'altro';
}

export class SessionContext extends EventEmitter {
  constructor(state) {
    super();
    this.state = state;
    this.current = null; // meta della sessione in corso
  }

  onPacket(pkt) {
    if (pkt.id === 1) {
      const uid = pkt.header.sessionUID;
      if (uid === '0') return;
      if (!this.current || this.current.sessionUID !== uid) {
        if (this.current && !this.current.endedAt) this.#end('cambio sessione');
        this.current = this.#meta(pkt);
        this.emit('start', this.current);
      } else {
        // aggiorna i dati che possono cambiare (es. giri totali, meteo)
        Object.assign(this.current, { totalLaps: pkt.data.totalLaps, weather: pkt.data.weather });
      }
    } else if (pkt.id === 3 && pkt.data.code === 'SEND' && this.current && pkt.header.sessionUID === this.current.sessionUID) {
      this.#end('fine sessione');
    }
  }

  #meta(pkt) {
    const s = pkt.data;
    const wl = s.weekendLinkIdentifier >>> 0;
    const day = new Date().toISOString().slice(0, 10);
    return {
      sessionUID: pkt.header.sessionUID,
      // weekend: identificativo del gioco; se manca (0) raggruppo per circuito e giorno
      weekendKey: wl ? `w${wl}` : `t${s.trackId}-${day}`,
      weekendLinkIdentifier: wl,
      sessionLinkIdentifier: s.sessionLinkIdentifier >>> 0,
      seasonLinkIdentifier: s.seasonLinkIdentifier >>> 0,
      sessionType: s.sessionType,
      kind: sessionKind(s.sessionType),
      trackId: s.trackId,
      trackLength: s.trackLength,
      formula: s.formula,
      gameMode: s.gameMode,
      networkGame: s.networkGame,
      totalLaps: s.totalLaps,
      weather: s.weather,
      packetFormat: pkt.format,
      playerCarIndex: pkt.header.playerCarIndex,
      startedAt: Date.now(),
      endedAt: null,
    };
  }

  #end(reason) {
    if (!this.current || this.current.endedAt) return;
    this.current.endedAt = Date.now();
    this.current.endReason = reason;
    this.emit('end', this.current);
  }

  shutdown() {
    this.#end('chiusura server');
  }
}
