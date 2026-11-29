// Ripresa da un salvataggio: quando si riprende una sessione salvata, il gioco manda un sessionUID nuovo ma lo stesso
// sessionLinkIdentifier ("persiste tra i salvataggi" secondo la specifica EA). Questo modulo riconosce la ripresa e
// riscrive il sessionUID dei pacchetti con quello della sessione originale: così tutta l'app (stato, giri, analisi,
// strategia, archivio) continua la stessa sessione invece di aprirne una nuova.
//
// Ripresa = stesso weekend, stesso identificativo di sessione, stesso tipo di sessione, e sessione già avviata da più
// di 30 s (ricominciare la sessione da capo riparte da zero: è un tentativo nuovo, non una ripresa).
// Finché non arriva il primo pacchetto Session di un sessionUID nuovo non si sa se è una ripresa: quei pochi pacchetti
// (al massimo mezzo secondo) vengono scartati.

import { EventEmitter } from 'node:events';

export const MIN_RESUME_S = 30;

export class SessionAliaser extends EventEmitter {
  // lookup(weekendLink, sessionLink, sessionType) → sessionUID salvato nell'archivio (o null): riprese dopo un riavvio
  constructor({ lookup = null, minResumeS = MIN_RESUME_S } = {}) {
    super();
    this.lookup = lookup;
    this.minResumeS = minResumeS;
    this.alias = new Map(); // sessionUID nuovo → sessionUID della sessione originale
    this.decided = new Set(); // sessionUID già classificati (originali o riprese)
    this.byLink = new Map(); // "weekend:sessione:tipo" → sessionUID originale
  }

  // Da chiamare per ogni pacchetto prima di tutto il resto. false = pacchetto da scartare.
  resolve(pkt) {
    const uid = pkt.header.sessionUID;
    if (!uid || uid === '0') return true;
    const a = this.alias.get(uid);
    if (a) { pkt.header.sessionUID = a; return true; }
    if (this.decided.has(uid)) return true;
    if (pkt.id !== 1) return false; // sessionUID nuovo: aspetto il pacchetto Session per decidere
    const s = pkt.data;
    const wl = s.weekendLinkIdentifier >>> 0, sl = s.sessionLinkIdentifier >>> 0;
    this.decided.add(uid);
    if (!sl) return true; // il gioco non manda l'identificativo: ogni sessionUID è una sessione
    const key = `${wl}:${sl}:${s.sessionType}`;
    let orig = this.byLink.get(key);
    if (!orig && this.lookup) { try { orig = this.lookup(wl, sl, s.sessionType) || null; } catch { orig = null; } }
    const resumed = orig && orig !== uid && (pkt.header.sessionTime ?? 0) > this.minResumeS;
    if (resumed) {
      this.alias.set(uid, orig);
      pkt.header.sessionUID = orig;
      this.emit('resume', { from: uid, to: orig, sessionTime: pkt.header.sessionTime });
      return true;
    }
    this.byLink.set(key, uid); // sessione nuova (o ricominciata da capo): è lei l'originale da ora in poi
    return true;
  }
}
