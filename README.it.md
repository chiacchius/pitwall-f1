# Pit Wall: telemetria F1 25 / 2026 Season Pack

*[Read in English](README.md)*

![La dashboard di Pit Wall durante una gara](docs/dashboard.png)

Riceve la telemetria UDP che F1 25 invia dalla console (PS5, Xbox) o dal PC e la mostra in una dashboard da ingegnere di pista, nel browser, con un ingegnere AI che analizza ogni giro, decide la strategia e ti parla via radio.

Supporta il formato UDP **2026** (F1 25 con il 2026 Season Pack: 24 vetture, aerodinamica attiva, overtake mode, nuovo pacchetto Car Telemetry 2) e il formato **2025**. Le strutture seguono la specifica ufficiale EA *"Data Output from F1 25: 2026 Season Pack" v1.2*; le dimensioni di tutti i pacchetti sono verificate dai test.

Funziona su **macOS, Windows e Linux**, in **italiano o inglese** (selettore in alto nella dashboard: vale anche per la voce e le risposte dell'ingegnere). Non ha dipendenze: serve solo **Node.js 22.13 o più recente**.

> Progetto amatoriale, non affiliato né approvato da Electronic Arts, Codemasters, Formula 1, FIA o Formula One Management. F1 e i marchi collegati appartengono ai rispettivi proprietari.

## Avvio

1. Installa **Node.js 22.13 o più recente** (la versione LTS da [nodejs.org](https://nodejs.org)).
2. Scarica Pit Wall: su GitHub **Code → Download ZIP** (poi estrai), oppure `git clone`.
3. Avvialo:
   - **macOS:** doppio clic su `start.command` (la prima volta: clic destro → Apri);
   - **Windows:** doppio clic su `start.bat`; quando il firewall lo chiede, consenti a Node.js le **reti private**;
   - **Linux:** `./start.sh`;
   - oppure, da un terminale nella cartella: `npm start`.
4. La dashboard si apre da sola su **http://localhost:8080**. Il terminale mostra anche l'indirizzo da usare da tablet o da un altro computer della stessa rete (es. `http://192.168.1.20:8080`).

Per l'ingegnere AI crea le **tue** chiavi gratuite e inseriscile nell'app: vedi [Le tue chiavi API](#le-tue-chiavi-api). Al primo avvio l'app scarica i nomi ufficiali delle curve (vedi *Curve con numerazione ufficiale*). Per provare senza console, `npm run demo` avvia il ricevitore insieme a un simulatore di gara.

## Configurare il gioco

In F1 25: **Opzioni → Impostazioni → Impostazioni telemetria**

| Impostazione | Valore |
|---|---|
| Telemetria UDP | Sì |
| Modalità broadcast UDP | No |
| Indirizzo IP UDP | l'IP del computer (lo stampa `npm start`; `127.0.0.1` se il gioco gira sullo stesso PC) |
| Porta UDP | 20777 |
| Frequenza invio UDP | 20 o 30 Hz (60 Hz per l'analisi delle curve più precisa) |
| Formato UDP | **2026** (consigliato con il 2026 Season Pack) oppure 2025 |
| La tua telemetria | Pubblica, se vuoi che altri vedano i tuoi dati online |

La console e il computer devono essere sulla stessa rete. Al primo avvio macOS può chiedere se consentire a `node` di accettare connessioni in entrata: rispondi **Consenti**; su Windows consenti Node.js sulle reti private. Altrimenti i pacchetti UDP vengono bloccati.

## Cosa serve per ogni funzione

La dashboard funziona con il solo Node.js. Ingegnere AI e voce usano alcune aggiunte facoltative:

| Funzione | Cosa serve | Come |
|---|---|---|
| Dashboard, calcoli di strategia, coach delle curve, energia, Storico, avvisi a voce delle regole | niente | — |
| Risposte alle tue domande | la **tua** chiave gratuita **Gemini** e/o **Groq** (vedi [Le tue chiavi API](#le-tue-chiavi-api)) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) · [console.groq.com/keys](https://console.groq.com/keys) |
| Analisi di ogni giro, decisioni di strategia, debrief | **Claude Code** collegato al tuo abbonamento Claude (consigliato), altrimenti Gemini/Groq | [claude.com/claude-code](https://claude.com/claude-code): l'app trova da sola il comando `claude` |
| Push-to-talk con un tasto del volante | **ffmpeg** e la tua chiave Groq (trascrizione) | macOS `brew install ffmpeg` · Windows `winget install Gyan.FFmpeg` · Linux `sudo apt install ffmpeg` |
| Trascrizione senza internet (riserva) | whisper.cpp e il modello (~575 MB) | `npm run setup-whisper` |
| Voce dell'ingegnere | la voce di sistema | macOS `say`, voci di Windows, Linux `speech-dispatcher`/`espeak-ng` (`sudo apt install speech-dispatcher espeak-ng`) |
| Voce AI naturale (facoltativa) | Mac con Apple Silicon, Python 3 | `npm run setup-voce` (Qwen3-TTS, ~1,5 GB, in locale) |

## Le tue chiavi API

**Pit Wall non contiene nessuna chiave API.** Ognuno crea le sue chiavi gratuite e le inserisce nella propria copia dell'app. Le chiavi sono personali: non condividerle e non pubblicare mai il tuo `settings.json`.

Senza chiavi funzionano comunque dashboard, calcoli di strategia, coach delle curve, energia, Storico e avvisi a voce delle regole. Le chiavi servono solo per l'ingegnere AI:

| Chiave | A cosa serve | Costo | Dove si crea |
|---|---|---|---|
| **Gemini** (Google) | risposte alle tue domande; riserva per analisi, strategia e debrief | gratuita (piano free) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey), accedi con un account Google → *Create API key* |
| **Groq** | trascrizione delle domande a voce; riserva per tutto il resto | gratuita (piano free) | [console.groq.com/keys](https://console.groq.com/keys), crea un account → *Create API Key* |
| **Claude Code** (facoltativo) | analisi del giro, decisioni di strategia e debrief migliori | usa **il tuo** abbonamento Claude, senza chiave API | installa [Claude Code](https://claude.com/claude-code) e accedi una volta con `claude` nel terminale |

**Dove inserirle:** nella dashboard apri il pannello **Radio** → **Ingegnere: chiave, modello e voce**, incolla la chiave in *Chiave Gemini* o *Chiave Groq* e premi **Salva**. In alternativa avvia Pit Wall con le variabili d'ambiente `GEMINI_API_KEY` e `GROQ_API_KEY`.

**Dove restano:** solo in `settings.json`, nella cartella di Pit Wall sul tuo computer. Non vengono mai inviate al browser né altrove, se non al servizio a cui appartengono, e `settings.json` è escluso da git.

**Limiti:** i piani gratuiti hanno limiti al giorno e al minuto per account (ognuno ha i suoi). Pit Wall conta le richieste e passa a un altro modello quando uno è esaurito; i conteggi sono in Radio → impostazioni. I limiti li decidono Google e Groq e possono cambiare.

## Privacy

- Telemetria, Storico (`pitwall.db`), impostazioni e chiavi API (`settings.json`) restano sul tuo computer. Le chiavi non vengono mai inviate al browser.
- Con l'ingegnere AI attivo, un riassunto testuale della sessione va al modello che usi (Google Gemini, Groq, oppure Anthropic tramite Claude Code). Per le domande a voce l'audio va a Groq per la trascrizione (o resta sul computer con whisper.cpp). Sul piano gratuito di Gemini, Google può usare le richieste per migliorare i suoi servizi.

## Cosa mostra

- **Classifica**: posizioni, intervallo o distacco dal leader (in qualifica il distacco dal best), ultimo giro e miglior giro con i colori viola e verde, settori del giro in corso, gomma ed età, soste, batteria ERS, e lo stato della vettura (PIT, AERO/DRS, OT, penalità, DNF). Clicca una riga per seguire quel pilota.
- **Vettura seguita**: velocità, marcia, luci del limitatore, gas, freno e sterzo, delta in tempo reale rispetto al riferimento scelto, energia (batteria, energia usata e recuperata nel giro rispetto al limite 2026), carburante e margine in giri, aerodinamica attiva e overtake mode, forze G.
- **Telemetria sul giro**: velocità, gas/freno, marcia e delta lungo il giro, confrontati con il tuo best, il best della sessione o l'ultimo giro. Passa il mouse sul grafico per leggere i valori.
- **Giri, Posizioni, Set gomme, Assetto, Risultati**: cronologia dei giri con i settori, grafico delle posizioni giro per giro, set di gomme disponibili, assetto e aiuti, classifica finale.
- **Tracciato**: la mappa si disegna da sola mentre le vetture girano, con le zone di aerodinamica attiva/DRS, i settori in bandiera gialla e tutte le vetture. Con *Ruota* e *Specchia* puoi orientarla.
- **Gomme e danni**: temperatura di superficie e interna, pressione, usura, blistering, temperatura dei freni, danni alle ali, al fondo e al diffusore, usura della power unit.
- **Ingegnere**: avvisi automatici su gomme surriscaldate o usurate, carburante corto, danni, batteria scarica, penalità, finestra di pit stop, pioggia in arrivo, vetture vicine davanti e dietro, safety car e bandiere. Con **Radio** attivo gli avvisi importanti vengono letti ad alta voce in italiano.
- **Direzione gara**: penalità, giri veloci, safety car, contatti, ritiri e sorpassi (questi ultimi solo per il pilota seguito, a meno di attivare *Tutti gli eventi*).
- **Strategia**: la decisione prima di tutto ("Box giro 18 → medie", "Nessuna sosta", in qualifica "Dentro di 0,2 s sul P16"), con la barra della finestra utile, la posizione al rientro se entri adesso, i rivali davanti e dietro con la tendenza del distacco e il rischio di undercut, la vita della gomma, il carburante e le ultime chiamate. Vedi *Motore di strategia* qui sotto.
- **Passo** (scheda): tempo sul giro giro per giro con il colore della mescola, box e safety car, e i distacchi da chi è davanti e dietro con la zona di 1 s.
- **Meteo**: previsione con probabilità di pioggia.
- **Diagnostica**: pacchetti ricevuti per tipo, frequenza, dimensioni ed errori. È utile se qualcosa non arriva.

## Personalizzare lo schermo

- **Ridimensionare**: trascina i bordi tra i pannelli (orizzontali e verticali). Doppio clic su un bordo rende uguali i due pannelli vicini; dalla tastiera, seleziona il bordo con Tab e usa le frecce.
- **Ridurre**: il pulsante `–` sul titolo di un pannello lo riduce alla sola barra del titolo (o a una striscia verticale se è affiancato ad altri). Lo riapri con lo stesso pulsante o cliccando la striscia.
- **Ingrandire**: il pulsante con le quattro frecce (oppure doppio clic sul titolo) porta il pannello a tutto schermo; Esc lo rimette al suo posto.
- La disposizione viene salvata nel browser e resta uguale alla prossima apertura. **Ripristina layout** torna a quella iniziale.
- Su schermi stretti (tablet in verticale, telefono) i pannelli si impilano uno sotto l'altro e il trascinamento è disattivato.

## L'ingegnere: analisi di ogni giro

A ogni giro l'ingegnere riceve tutti i dati e li analizza come un ingegnere di F1, con **piena libertà**: sceglie lui cosa guardare, quali confronti e calcoli fare, cosa concludere e cosa dirti, usando anche la sua conoscenza di guida, assetto e strategia.

Cosa riceve:
- **Dati del giro**, calcolati dall'app sui dati del gioco: le curve dove perdi tempo con frenata, velocità minima, gas, marcia, traiettoria ed errori rispetto al più veloce; settori; costanza; gomme e bilanciamento (sottosterzo o sovrasterzo dagli angoli di deriva); energia; limiti della pista; in gara passo dei vicini, degrado, piano di soste, rientro, undercut, carburante e meteo; in qualifica margine sul taglio, tempo e gomme rimaste; in prova i long run.
- **Quadro della sessione**: classifica, gomme di tutti, eventi.
- **La sua memoria**: piano, istruzioni date, ipotesi, cosa ha già detto via radio.
- **Spunti**: le domande che un ingegnere si fa dopo un giro. Può usarli, ignorarli o andare oltre.

Cosa restituisce: una sintesi, l'analisi per temi (scelti da lui), i messaggi radio (quanti lo decide lui, ognuno al massimo 50 parole), l'eventuale decisione di strategia e la memoria aggiornata. L'app legge i messaggi sul primo rettilineo utile, quando non stai frenando; quelli urgenti subito. Se dà un'istruzione su una curva, l'app misura nei giri dopo se ha funzionato (tempo in curva prima e dopo) e glielo riporta. Misura anche le previsioni del tempo sul giro e della posizione al rientro dai box. Tutto è nella scheda **Analisi** e nello **Storico**.

Anche le risposte alle tue domande e il debrief di fine sessione sono liberi: il modello può ragionare, calcolare e stimare (dicendo quando un numero è una stima). Ogni messaggio a voce è di al massimo 50 parole (il modello lo sa; se le supera, l'app taglia alla fine della frase).

### Cosa dice a voce

Di serie (**Fine giro, risposte e cose gravi**) l'ingegnere parla:
- dopo ogni giro, con la cosa più importante, sul rettilineo dopo il traguardo;
- quando gli fai una domanda;
- per le cose gravi: danni seri, motore, gomme finite, carburante che non basta, penalità da scontare, safety car, contromano, chiamate di strategia critiche come il box sotto safety car.

Il resto resta a schermo. Il pulsante **Avvisi a voce** in alto (o Radio → impostazioni → *Cosa dice a voce* → *Tutto*) riattiva anche avvisi minori, consigli e chiamate di strategia. Tra un giro e l'altro i modelli vengono interrogati solo nei momenti decisivi (Claude); le altre chiamate del muretto restano a schermo.

**Voce AI:** l'ingegnere parla con **Qwen3-TTS** (Alibaba, licenza Apache 2.0), che gira sul Mac con MLX: gratis, senza internet dopo il primo download (circa 1,5 GB), con la voce che parte dopo circa 0,3 s. Installazione: `npm run setup-voce`. La voce si sceglie in Radio → impostazioni → *Voce AI* (Aiden di serie). Se la voce AI non è installata o si ferma, parla la voce di sistema scelta come riserva (per esempio Luca Migliorato su macOS). Su Windows e Linux, e sui Mac Intel, parla sempre la voce di sistema. Occupa circa 4 GB di memoria mentre l'app è aperta.

**Domande a voce più affidabili:**
- Se nella registrazione non c'è voce (tasto premuto senza parlare, voce coperta dal gioco), l'ingegnere dice "Non ti ho sentito, ripeti" senza mandarla a Whisper. Su silenzio, Whisper si inventa frasi come "Grazie.".
- La trascrizione usa il modello Whisper più accurato (`whisper-large-v3`), con un suggerimento corto. Prima i cognomi dei piloti nel suggerimento portavano Whisper a inventarli.
- Se una parola viene trascritta male ("Wolkenberg"), l'ingegnere risponde alla domanda più probabile; se la domanda non ha senso, chiede di ripetere.

### Chi fa cosa (limiti gratuiti)

| Compito | Modello |
|---|---|
| Analisi di fine giro | **Claude Sonnet** tramite Claude Code (il tuo abbonamento Claude, senza chiave API; circa 20-25 s), con Gemini e Groq di riserva |
| Domande a voce | Gemini Flash-Lite con ragionamento (più rapido), poi Groq |
| Momenti decisivi (box, safety car, pioggia, undercut, rivale ai box, finestra) | **Claude Sonnet** decide (circa 10 s; se tarda oltre 45 s decide Gemini), **Groq gpt-oss-120b** dà una seconda opinione indipendente; se non sono d'accordo decide l'**arbitro**, il miglior Gemini Flash gratuito |
| Debrief di fine sessione | Claude Sonnet, poi Gemini Flash |
| Riserve | Groq; se nessun modello risponde, le regole dell'app, sempre dichiarate |

**Claude:** serve Claude Code installato e collegato al tuo account (`claude` nel terminale). L'app lo avvia da sola in modalità senza interfaccia (`claude -p`, modello Sonnet), senza strumenti, impostazioni o accesso ai file. Le richieste contano sui limiti del tuo abbonamento, gli stessi di Claude Code: se li raggiungi, l'analisi passa a Gemini per mezz'ora. Si spegne in Radio → impostazioni.

Un gestore delle quote conta le richieste per modello e per giorno, tiene una riserva per gara, decisioni e debrief, e mette in pausa un modello dopo un limite. I limiti gratuiti non sono garantiti e possono cambiare: quelli veri del tuo account li vedi in AI Studio e su console.groq.com. Le richieste usate oggi sono in Radio → impostazioni.

**Affidabilità:** la pagina **Dati** dello Storico mostra quante previsioni erano giuste e quante decisioni critiche sono state confermate o arbitrate. Da lì scarichi anche tutte le analisi con gli esiti (JSONL).

**Valutazione:** `node tools/eval-engineer.js --sim gara --laps 8` riproduce una sessione attraverso tutto l'ingegnere e misura le analisi, i messaggi e gli esiti; conta anche, solo come informazione, i numeri citati che non compaiono nei dati (stime del modello o errori). Di default usa un modello finto, senza richieste online. Con `--file <registrazione> --reale --data .` usa le tue chiavi e consuma le richieste gratuite.

## Motore di strategia

Calcolato dall'app sui dati del gioco, giro dopo giro, per tutte le vetture:
- **Degrado per mescola**: regressione sui giri puliti (niente box, safety car, primo giro, giri anomali), con il tempo corretto per la benzina (0,03 s/kg). Usa i tuoi giri se ce ne sono abbastanza, altrimenti quelli di tutti, altrimenti una stima di partenza. La vita utile viene dai set di gomme del gioco.
- **Perdita al pit**: misurata sulle soste vere (giro di ingresso + giro di uscita rispetto al passo), 22 s finché non ce ne sono.
- **Piano di soste**: prova tutte le combinazioni a 0, 1 e 2 soste con le mescole che hai ancora, rispettando l'obbligo delle due mescole da asciutto, e indica il giro migliore e la finestra entro 1 s.
- **Rientro, undercut e overcut**: dove rientri se entri adesso; quanto vale un giro di gomme nuove contro quelle usate di chi ti sta vicino.
- **Distacchi**: tendenza in s/giro e tra quanti giri chi ti segue entra in zona overtake.
- **Pioggia**: tra quanti giri arriva e quando cambiare gomme. **Carburante**: consumo per giro e quanto risparmiare.
- **Qualifica**: posizione di taglio (Q1/Q2), margine, tempo per un altro tentativo, traffico nel giro di lancio, miglioramento della pista.
- **Prove**: long run per mescola (passo medio e degrado) confrontati con i migliori degli altri.

Questi sono **calcoli**, non decisioni. Le decisioni le prende lo **stratega AI** (Gemini, con Groq di riserva):
- la revisione di ogni giro la fa l'analisi del giro (vedi sopra); se l'analisi è spenta, lo stratega rivede la strategia a ogni giro in gara e ogni 3 in prova;
- ragiona subito, con seconda opinione e arbitro, nei momenti che i calcoli segnalano: finestra aperta, safety car (la sosta costa circa metà), rischio di undercut, un rivale ai box, chi ti raggiunge, pioggia in arrivo, traffico o ultimo tentativo in qualifica;
- riceve la situazione di gara, i calcoli del muretto e le sue decisioni precedenti (per restare coerente);
- decide (box, resta fuori, copri, attacca, difendi…), sceglie se parlarti e spiega il perché con i numeri;
- può discostarsi dal piano calcolato quando la situazione lo giustifica.

Se non ha nulla di nuovo da dire, resta zitto. La decisione e la motivazione compaiono in cima al pannello Strategia e nel pannello Radio. Le tue domande ("quando mi fermo?") ricevono anche le decisioni già prese, così le risposte restano coerenti.

Se il modello non risponde (chiave mancante, limite gratuito, rete), per quel momento parla la regola dell'app, indicata come "regole dell'app". Lo stratega si spegne in Radio → impostazioni → *Strategia decisa dall'AI*. Una gara di 50 giri richiede circa 50-60 chiamate al modello.

Tutto è visibile anche in `http://localhost:8080/api/strategy`.

## Debrief di fine sessione

Quando la sessione finisce, l'ingegnere raccoglie tutto (giri, curve, energia, strategia, conversazioni, sessioni precedenti del weekend) e scrive un debrief: sintesi, cosa è andato bene, cosa migliorare curva per curva con il tempo guadagnabile, piano per la sessione successiva. Te ne dice la prima frase a voce e lo trovi nello **Storico**, nella pagina della sessione. Puoi rigenerarlo con **Rigenera**. Senza modello disponibile l'app ne calcola uno essenziale.

Dal debrief nascono le **note sul pilota**: abitudini ricorrenti per pista ("frena presto alla curva 3") o di stile, che l'ingegnere ricorda nelle sessioni successive e che puoi cancellare dalla pagina **Dati** dello Storico.

## Ingegnere vocale

Premi il tasto sul volante, fai una domanda ("come stanno le gomme?", "chi ho dietro?", "quando mi fermo?"), rilascia: l'ingegnere risponde a voce dagli altoparlanti del computer usando i dati della sessione in corso.

Come funziona:
1. **Trascrizione**: Whisper su Groq. Se Groq non risponde, è al limite o manca la chiave, passa a Whisper in locale, se installato.
2. **Risposta**: Gemini (o Groq di riserva, vedi sotto) riceve la domanda insieme a un riassunto della gara (classifica e distacchi, le tue gomme, il carburante, l'energia, i danni, i giri, il meteo, gli eventi e gli avvisi) e ricorda le ultime battute della conversazione. Per vedere esattamente cosa riceve, apri `http://localhost:8080/api/engineer/briefing`.
   Il modello risponde in due parti: la frase da radio (al massimo 50 parole, letta a voce) e un dettaglio con i numeri, che compare sotto la risposta nel pannello Radio. Il riassunto viene scelto in base alla domanda (strategia, guida, energia, gomme, meteo, classifica) per stare nei limiti gratuiti di Groq; Gemini riceve sempre tutto.
3. **Voce**: la voce AI se installata, altrimenti la sintesi vocale del sistema (macOS `say`, le voci di Windows, `spd-say`/`espeak-ng` su Linux) nella lingua scelta. Se premi il tasto mentre parla, si zittisce e ti ascolta.
   Su macOS, per una voce molto più naturale scarica gratis una voce **Premium** o **Migliorata** (Impostazioni di Sistema → Accessibilità → Contenuti letti → Voce di sistema → Gestisci voci): l'app la riconosce entro un minuto e la usa al posto delle voci compatte, senza riavviare. Su Windows le voci si aggiungono da Impostazioni → Data/ora e lingua → Voce.

L'ingegnere legge anche a voce, senza usare il modello, gli avvisi importanti: gomme, danni, carburante, bandiere, safety car, vetture vicine. Li accendi e spegni con **Avvisi a voce** in alto.

### Gemini prima scelta, Groq di riserva

- **Gemini:** risponde per primo e riceve il riassunto **completo**: tutte le curve, tutti i tuoi giri, energia e sessioni precedenti del weekend.
- **Groq:** se Gemini è al limite gratuito, non risponde o dà errore, la stessa domanda va a Groq con il riassunto compatto. Gemini viene poi saltato finché non torna disponibile (in genere 10 minuti, oppure il tempo indicato da Google). Accanto a ogni risposta vedi chi ha risposto.
- **Voce:** la trascrizione usa sempre Groq (o Whisper locale), perché Gemini non offre un servizio di trascrizione compatibile.
- **Chiave Gemini:** è gratuita, la crei su [aistudio.google.com/apikey](https://aistudio.google.com/apikey) e la incolli nelle impostazioni dell'ingegnere, oppure usi la variabile `GEMINI_API_KEY`.
- **Limiti:** sono visibili solo in AI Studio. Il modello Flash-Lite concede più richieste al giorno.
- **Dati:** sul piano gratuito Google usa domande e risposte per migliorare i suoi servizi.

Nessuno dei due modelli "impara" dai tuoi dati: ogni domanda riparte da zero. I numeri li calcola sempre l'app, e il modello li riceve nel riassunto (`/api/engineer/briefing`) per scegliere cosa dirti e come.

### Configurazione
1. Crea una chiave gratuita su [console.groq.com/keys](https://console.groq.com/keys) e incollala nel pannello **Radio** → *Ingegnere: chiave, modello e voce*. In alternativa avvia il server con la variabile `GROQ_API_KEY`. La chiave resta in `settings.json` sul computer e non viene mai inviata alla dashboard.
2. Facoltativo, ma consigliato: `npm run setup-whisper` scarica il modello (~575 MB) e, su Mac, installa whisper.cpp con Homebrew (su Windows e Linux indica dove scaricarlo) per trascrivere anche senza internet.
3. Puoi anche scrivere le domande nel campo del pannello Radio.

Il piano gratuito di Groq ha dei limiti: sui modelli gpt-oss circa 8.000 token al minuto, cioè qualche domanda al minuto, e circa 1.000 richieste al giorno. Quando li superi, l'ingegnere te lo dice. I valori esatti del tuo account sono su [console.groq.com/settings/limits](https://console.groq.com/settings/limits).

Privacy: l'audio delle domande va a Groq, il riassunto della gara al modello che risponde. Con la trascrizione locale l'audio resta sul computer.


## Coach di guida curva per curva

L'app registra il giro di **tutte** le vetture (velocità, gas, freno, marcia, sterzo e posizione) e:
1. **riconosce le curve** dal primo giro pulito: i punti dove si rallenta, numerati in ordine dal traguardo. Possono non coincidere con la numerazione ufficiale del circuito;
2. per ogni curva misura come la affronti e la confronta con **il pilota più veloce in quella curva** nella sessione:
   - **frenata:** punto di inizio, pressione massima, frenata mentre sterzi;
   - **velocità e gas:** velocità minima, punto in cui torni a gas pieno, velocità in uscita, marcia, tratti senza pedali;
   - **sterzo:** correzioni e controsterzo;
   - **traiettoria:** di quanti metri sei più largo o più stretto in inserimento, alla corda e in uscita, calcolata dalle posizioni in pista;
3. trasforma le differenze in consigli: "frena 40 metri più tardi", "alla corda sei 3 metri più largo", "riapri il gas 200 metri prima"…

Dove lo vedi e lo senti:
- **Scheda Curve:** report di sessione con le curve ordinate per tempo perso (ultimo giro, tuo miglior passaggio, costanza, chi è il più veloce, cosa cambiare). Selezionando una curva vedi la tua traiettoria sovrapposta a quella del più veloce, i grafici di velocità, pedali e sterzo, tutte le misure a confronto e il pulsante **Chiedi all'ingegnere come migliorarla**.
- **Mappa:** i numeri delle curve sono colorati in base al tempo perso (rosso oltre un decimo); cliccandoli apri l'analisi.
- **A voce:** in prove e qualifica un consiglio a fine giro sulla curva dove perdi di più; in gara ogni 3 giri, mai sotto safety car o con qualcuno entro un secondo. Se migliori, te lo dice.
- **Domande:** puoi chiedere "dove perdo tempo?" o "come faccio la curva 5?".

I giri con soste ai box non vengono usati per l'analisi. Per misure più precise imposta nel gioco la frequenza di invio UDP a **60 Hz**.

## Prove, qualifica e gara: consigli diversi

L'app riconosce il tipo di sessione e il weekend a cui appartiene: il gioco invia lo stesso identificativo per prove, qualifica e gara.

| Sessione | Consigli di guida | Energia |
|---|---|---|
| **Prove** | a ogni giro, sulla curva dove perdi di più | confronto tra i giri: cosa ripetere in qualifica e in gara |
| **Qualifica** | solo dopo i giri lanciati | batteria piena a inizio giro lanciato (preparata nel giro di lancio), tutta usata entro il traguardo, niente batteria a secco prima di un rettilineo |
| **Gara** | ogni 3 giri, mai in lotta o sotto safety car | batteria stabile giro dopo giro (avviso se si scaricherà), riserva quando qualcuno è dietro entro un secondo, overtake mode usato quando sei in zona |

L'ingegnere conosce l'obiettivo della sessione e, grazie all'archivio, anche le sessioni precedenti del weekend: per esempio ti ricorda che in prova perdevi alla Variante della Roggia.

## Energia (scheda Energia)

Per ogni giro: batteria a inizio e fine giro, energia usata e recuperata rispetto al limite di recupero 2026, dove la batteria si è svuotata, quanta energia hai usato sui rettilinei, in uscita e dentro le curve (sprecata), uso dell'overtake mode e dell'aerodinamica attiva. Il grafico mostra la carica lungo il giro, ultimo giro contro il migliore.

## Curve con numerazione ufficiale

Il file `data/tracks.json` contiene numeri, nomi e posizioni ufficiali delle curve di 27 circuiti, presi dall'API pubblica (non ufficiale) di MultiViewer, la stessa fonte usata dalla libreria FastF1. Non è incluso nel repository: `npm start` lo scarica al primo avvio. Senza internet l'app usa la sua numerazione. Madrid mancherà finché non viene pubblicata. Le curve riconosciute in pista vengono abbinate a quelle ufficiali in base alla distanza dal traguardo: "Variante della Roggia", "curve 4 e 5". Per aggiornare i dati: `node tools/build-tracks.js`.

## Archivio dei weekend e Storico

Tutto viene salvato in un database SQLite locale (`pitwall.db`, integrato in Node), raggruppato per weekend.
- **Durante la sessione:** l'app usa i dati di tutte le vetture per i confronti dal vivo.
- **A fine sessione:** nel database restano solo i tuoi giri (telemetria completa, curve, energia, conversazioni con l'ingegnere). Degli altri restano la classifica e il miglior passaggio in ogni curva, usato come riferimento.

Il pulsante **Storico** apre la pagina dei weekend salvati: sessioni a confronto, progressi curva per curva da prove a gara, energia per tipo di sessione, giri con settori, debrief, e confronto giro su giro con grafici e traiettorie.

Da ogni sessione puoi scaricare i giri in **CSV** o tutta la sessione in **JSON**; da ogni giro, la telemetria punto per punto in CSV.

**Sessioni salvate e riprese:** se salvi una sessione a metà e la riprendi più tardi, anche dopo aver chiuso l'app, i giri continuano nella stessa sessione dello Storico e l'ingegnere riprende con la sua memoria e il suo piano. Il gioco, quando riprendi da un salvataggio, cambia identificativo alla sessione ma tiene uguale il suo "identificativo di collegamento": l'app riconosce così la ripresa. Se invece ricominci la sessione da capo, è un tentativo nuovo e viene salvato a parte.

**Eliminare dallo Storico:** ogni weekend (nella sua scheda o nella sua pagina), ogni sessione, ogni giro (la ✕ a fine riga, o nella pagina del giro) e ogni debrief ha il suo pulsante **Elimina**, con una conferma. Eliminando un giro spariscono anche la sua telemetria, i passaggi in curva e l'analisi dell'ingegnere di quel giro.

La pagina **Dati** dello Storico mostra lo spazio occupato e permette di: creare una copia di sicurezza (in `backups/`), compattare l'archivio, importare le registrazioni `.f1rec`, cancellare le note sul pilota, eliminare weekend o singole sessioni, e **svuotare tutto lo storico** (serve scrivere ELIMINA per conferma; restano solo i tracciati dei circuiti).

## Parlare con un tasto del volante (push-to-talk)

Un tasto del volante o del controller accende il microfono del computer. La domanda registrata va all'ingegnere (vedi sopra) e l'ultima registrazione si può riascoltare dal pannello **Radio** → *Tasto, modalità e microfono*.

1. Nel gioco assegna **UDP Action 1** a un tasto che in gara non usi (impostazioni dei comandi di volante/controller). Serve la Telemetria UDP attiva.
2. Nel pannello **Radio** premi **Accendi microfono**. La prima volta macOS chiede il permesso per il microfono all'app da cui hai avviato il server (Terminale, iTerm o VS Code): rispondi Consenti. Se l'hai negato, riattivalo in Impostazioni di Sistema → Privacy e sicurezza → Microfono e riavvia il server. Su Windows controlla Impostazioni → Privacy e sicurezza → Microfono → *Consenti alle app desktop di accedere al microfono*.
3. In gara tieni premuto il tasto, parla, rilascia. In alto compare **Ti ascolto** mentre registra.

Da **Tasto, modalità e microfono** puoi:
- scegliere un altro tasto con **Cambia** (poi premi il tasto sul volante);
- passare a "premi per iniziare e finire";
- scegliere un altro microfono (es. USB o iPhone; su Linux le sorgenti PulseAudio/PipeWire).

Dalla dashboard puoi parlare anche tenendo premuta la barra spaziatrice o il pulsante a schermo.

Note:
- Serve **ffmpeg** (macOS `brew install ffmpeg`, Windows `winget install Gyan.FFmpeg`, Linux `sudo apt install ffmpeg`).
- Il microfono resta acceso solo mentre il pannello Radio lo indica (su macOS lo conferma il pallino arancione) e tiene in memoria mezzo secondo di audio, così la prima parola non si perde.
- Le registrazioni finiscono in `recordings/voce/`; vengono tenute solo le ultime 20.
- Per provare senza PS5 e senza microfono: `npm start -- --mic-test` (al posto del microfono usa un tono) e `node tools/button.js --hold 3` (simula il tasto).

## Registrare e rivedere una sessione

- Il pulsante **Registra** (oppure `npm start -- --record`) salva i pacchetti grezzi in `recordings/`.
- Per rivederla: `npm start -- --replay recordings/sessione-….f1rec` (opzioni `--speed 2`, `--loop`). Il replay non scrive nell'archivio, così non duplica i dati; aggiungi `--archive` se vuoi salvarla.
- Catture di altri tool F1 25 nel formato `<u16 lunghezza><datagramma>`: `node tools/convert-capture.js cattura.bin uscita.f1rec`, poi `--replay uscita.f1rec`.
- Per metterla nell'archivio senza riguardarla: `npm run import -- recordings/sessione-….f1rec` (oppure dalla pagina **Dati** dello Storico). Le sessioni già presenti vengono saltate.

## Scorciatoie da tastiera

Premi `?` nella dashboard per l'elenco: `Spazio` per parlare, `/` per scrivere una domanda, `1`…`0` per le schede, `M` per tornare al tuo pilota, `S` per zittire l'ingegnere, `Esc` per chiudere un pannello ingrandito.

## Opzioni

```
npm start -- --udp 20777 --http 8080 --rate 20
             --no-open                   # non aprire il browser
             --forward 127.0.0.1:20778   # inoltra i pacchetti a un'altra app di telemetria
npm run sim -- --format 2025 --laps 20 --speed 3
npm test                                  # verifica le strutture dei pacchetti
```

`--rate` regola quante volte al secondo il browser viene aggiornato (predefinito 20).

I test usano anche telemetria **non generata da noi**: `tests/fixtures/esterne/` contiene una sessione F1 25 (formato 2025, tutti i 16 tipi di pacchetto) prodotta dal simulatore indipendente del progetto [arcticlore/f1-25-telemetry](https://github.com/arcticlore/f1-25-telemetry) (licenza MIT). Nessun progetto pubblica catture del gioco vero; quando ne registri una con **Registra**, puoi aggiungerla allo stesso modo.

## Struttura

```
server/schema.js    strutture dei pacchetti 2026 e 2025
server/codec.js     lettura/scrittura binaria little endian
server/parser.js    decodifica e normalizzazione dei pacchetti
server/state.js     stato della sessione e aggiornamenti verso il browser
server/recorder.js  registrazione e replay
server/index.js     ricevitore UDP + server web (Server-Sent Events)
server/engineer.js  ingegnere: trascrizione, modello (Gemini → Groq), voce, avvisi e chiamate
server/strategy.js  calcoli di strategia (degrado, soste, undercut, meteo, qualifica)
server/strategist.js stratega AI sui momenti decisivi, con seconda opinione e arbitro
server/lap-dossier.js · lap-analyst.js  analisi di ogni giro: dati, spunti, memoria, voce sul rettilineo
server/verify.js    confronto tra i numeri citati e i dati (solo per lo strumento di valutazione)
server/model-router.js  quale modello per quale compito, quote gratuite e riserve
server/claude-cli.js   Claude Sonnet tramite Claude Code (abbonamento, senza chiave API)
server/ai-voice.js · tools/tts/server.py  voce AI Qwen3-TTS sul Mac (MLX), con la voce di sistema come riserva
server/platform.js  differenze tra macOS, Windows e Linux (microfono, voce, programmi)
public/locales/     traduzioni (dizionari dalle frasi italiane; per una nuova lingua basta una cartella)
start.js            avvio semplice (controllo di Node, curve ufficiali, apertura del browser)
server/outcomes.js  esiti delle previsioni misurati nel gioco
tools/eval-engineer.js  valutazione dell'ingegnere su una sessione intera
server/debrief.js   debrief di fine sessione e note sul pilota
server/coach.js     analisi curva per curva · server/energy.js  energia ERS
server/archive/     archivio SQLite, API dello Storico, gestione ed esportazione
tools/import-recording.js  importa una registrazione nell'archivio
public/             dashboard (HTML/CSS/JS senza build)
tools/simulator.js  simulatore di gara che invia pacchetti reali
```

## Note

- Licenza [MIT](LICENSE). Per contribuire: [CONTRIBUTING.md](CONTRIBUTING.md).
- Pit Wall è stato sviluppato con l'aiuto dell'intelligenza artificiale (Claude Code, di Anthropic), usata come assistente di programmazione: progetto, codice, test e documentazione sono stati scritti insieme a lei, poi verificati e provati in pista.
- Nelle partite online, per gli altri giocatori con *La tua telemetria* su Riservata il gioco azzera carburante, ERS e danni: la dashboard mostra `–`.
- Il valore "margine carburante" è quello del display del volante: positivo significa carburante in avanzo a fine gara.
- Le soglie degli avvisi (es. gomme sopra 115 °C, usura oltre 60/75%) si possono cambiare in `public/js/alerts.js`.
