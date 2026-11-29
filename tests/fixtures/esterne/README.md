# Telemetria esterna per i test

Pacchetti UDP F1 25 prodotti da un simulatore **scritto da altri**, indipendente dal nostro: verificano che il
parser e la catena di analisi funzionino anche con dati che non abbiamo generato noi.

## arcticlore-session_short.bin

- Fonte: <https://github.com/arcticlore/f1-25-telemetry>, file `tests/fixtures/session_short.bin`
- Commit: `d6576dc67f8cfc52a6049d7ea1f1e69b7e23f94b` (12 ottobre 2026)
- SHA-256: `ff86a4f3459b871705b04d7f77d491ce81c62c6843c5926b5d58c6d71beb1685`
- Licenza: MIT (vedi `LICENSE-arcticlore`)
- Generato dal loro `tools/simulate.py`, che scrive i pacchetti con `struct.pack` direttamente dalle tabelle della
  specifica EA, senza usare il loro parser.
- Contenuto: gara (tipo sessione 15) a Silverstone (id 7), 22 vetture, 2 giri su un tracciato sintetico di 400 m,
  formato pacchetti 2025, tutti i 16 tipi di pacchetto. 2556 datagrammi.
- Formato del file: sequenza di record `<u16 lunghezza little endian><datagramma>`, senza tempi.

Non è una registrazione del gioco vero: nessun progetto pubblica catture reali di F1 25.
Alcune scelte del loro simulatore non seguono la specifica (es. `sector` = 3 a fine giro, classifica finale ordinata per
posizione invece che per indice vettura): i test controllano che l'app non si rompa con questi valori.

Per vederla nella dashboard:

```
node tools/convert-capture.js tests/fixtures/esterne/arcticlore-session_short.bin /tmp/arcticlore.f1rec
npm start -- --replay /tmp/arcticlore.f1rec --loop
```
