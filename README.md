# Pit Wall

**A race-engineer pit wall for F1 25.** Pit Wall receives the game's UDP telemetry and turns it into a live dashboard in your browser, plus an AI race engineer that analyses every lap, makes strategy calls and talks to you on the radio.

*[Leggi in italiano](README.it.md)*

![Pit Wall dashboard during a race](docs/dashboard.png)

- Works with the **2026 Season Pack** UDP format (active aero, overtake mode, 2026 energy rules) and the **2025** format.
- Runs on **macOS, Windows and Linux**. No npm dependencies: you only need Node.js.
- Interface and engineer in **English or Italian** (selector at the top of the dashboard).
- Free: the AI parts use free tiers (Gemini, Groq) or your existing Claude subscription. Everything else runs locally.

> Pit Wall is a fan project. It is not affiliated with, endorsed by or connected to Electronic Arts, Codemasters, Formula 1, the FIA or Formula One Management. F1 and related marks belong to their owners.

## Quick start

1. Install **Node.js 22.13 or newer** (the LTS from [nodejs.org](https://nodejs.org)).
2. Download Pit Wall: **Code → Download ZIP** on GitHub (then unzip), or `git clone`.
3. Start it:
   - **macOS:** double-click `start.command` (the first time: right-click → Open).
   - **Windows:** double-click `start.bat`. Allow Node.js on **private networks** when the firewall asks.
   - **Linux:** `./start.sh`
   - or, from a terminal in the folder: `npm start`
4. The dashboard opens in your browser at **http://localhost:8080**. The terminal also prints this computer's IP address.
5. In F1 25: **Options → Settings → Telemetry Settings**:

| Setting | Value |
|---|---|
| UDP Telemetry | On |
| UDP Broadcast Mode | Off |
| UDP IP Address | the IP printed by Pit Wall (`127.0.0.1` if the game runs on the same PC) |
| UDP Port | 20777 |
| UDP Send Rate | 20 or 30 Hz (60 Hz for the most precise corner analysis) |
| UDP Format | **2026** (with the 2026 Season Pack) or 2025 |

The console and the computer must be on the same network. Go on track: the dashboard fills in by itself.

For the AI engineer, create **your own** free keys and paste them into the app: see [Your own API keys](#your-own-api-keys).

No console at hand? `npm run demo` starts Pit Wall with a race simulator.

## What you need for each feature

Everything in the dashboard works with Node.js alone. The AI engineer and the voice need a few optional extras:

| Feature | What it needs | How |
|---|---|---|
| Dashboard, strategy maths, corner coach, energy, history, spoken rule-based alerts | nothing | — |
| Engineer answers to your questions | **your own** free **Gemini** and/or **Groq** key (see [Your own API keys](#your-own-api-keys)) | [aistudio.google.com/apikey](https://aistudio.google.com/apikey) · [console.groq.com/keys](https://console.groq.com/keys) |
| Lap-by-lap analysis, decisive strategy calls, end-of-session debrief | **Claude Code** signed in to your Claude subscription (best), otherwise Gemini/Groq | [claude.com/claude-code](https://claude.com/claude-code) — the app finds the `claude` command by itself |
| Push-to-talk with a wheel/controller button | **ffmpeg** and your Groq key (speech-to-text) | macOS `brew install ffmpeg` · Windows `winget install Gyan.FFmpeg` · Linux `sudo apt install ffmpeg` |
| Offline speech-to-text (fallback) | whisper.cpp + model (~575 MB) | `npm run setup-whisper` |
| Engineer voice | the system voice | macOS `say`, Windows speech voices, Linux `speech-dispatcher`/`espeak-ng` (`sudo apt install speech-dispatcher espeak-ng`) |
| Natural AI voice (optional) | Mac with Apple Silicon, Python 3 | `npm run setup-voice` (Qwen3-TTS, ~1.5 GB download, runs locally) |

Tips for a better system voice: on macOS download a **Premium** or **Enhanced** voice (System Settings → Accessibility → Spoken Content → System voice → Manage Voices); on Windows add a voice in Settings → Time & language → Speech. Pit Wall picks the best installed voice for your language.

## Your own API keys

**Pit Wall does not include any API key.** Every user creates their own free keys and pastes them into their own copy of the app. Keys are personal: never share them and never publish your `settings.json`.

Without keys you still get the full dashboard, strategy maths, corner coach, energy analysis, history and the spoken rule-based alerts. The keys only enable the AI engineer:

| Key | What it enables | Cost | Where to get it |
|---|---|---|---|
| **Gemini** (Google) | answers to your questions; analysis, strategy and debrief as fallback | free tier | [aistudio.google.com/apikey](https://aistudio.google.com/apikey), sign in with a Google account → *Create API key* |
| **Groq** | speech-to-text for voice questions; fallback for everything else | free tier | [console.groq.com/keys](https://console.groq.com/keys), create an account → *Create API Key* |
| **Claude Code** (optional) | best lap analysis, strategy calls and debrief | uses **your own** Claude subscription, no API key | install [Claude Code](https://claude.com/claude-code) and sign in once with `claude` in a terminal |

**Where to paste them:** in the dashboard open the **Radio** panel → **Engineer: key, model and voice**, paste the key in *Gemini key* or *Groq key* and press **Save**. Alternatively start Pit Wall with the environment variables `GEMINI_API_KEY` and `GROQ_API_KEY`.

**Where they are stored:** only in `settings.json` inside your Pit Wall folder. They are never sent to the browser or anywhere else except the provider they belong to, and `settings.json` is excluded from git.

**Limits:** free tiers have per-account daily and per-minute limits (each user has their own). Pit Wall tracks your usage and switches model when one is exhausted; you see the counts in Radio → settings. The limits are set by Google and Groq and can change.

## What you get

**Live dashboard**
- **Timing tower:** positions, interval/gap, last and best laps with purple/green, live sectors, tyre and age, stops, battery, and car status (pit, aero/DRS, overtake, penalties, DNF). Click a row to follow that driver.
- **Car:** speed, gear, rev lights, pedals and steering, live delta to your reference, battery and energy used/recovered against the 2026 limit, fuel margin, active aero, overtake mode, G-forces.
- **Track map** drawn while cars lap, with aero zones, yellow sectors and every car; corner numbers coloured by time lost.
- **Tyres and damage:** surface/inner temperatures, pressures, wear, blistering, brakes, wings, floor, diffuser, power unit wear.
- **Tabs:** lap trace against your best or the session best, laps with sectors, positions chart, pace, tyre sets, setup, results, energy, corner analysis, lap analysis, diagnostics.
- **Race control and weather:** penalties, fastest laps, safety car, collisions, retirements; forecast with rain probability.
- Resizable, collapsible panels; the layout is saved in the browser. Press `?` for keyboard shortcuts.

**The AI race engineer**
- **Every lap** the engineer receives the lap computed from game data (where you lose time corner by corner and why: braking point, minimum speed, throttle, gear, line; sectors, consistency, tyres, balance, energy, track limits; in races also rivals' pace, degradation, pit plan, rejoin position, undercut, fuel and weather) and analyses it freely, like a real F1 engineer. It keeps a memory of its plan and instructions, and the app measures in the following laps whether an instruction worked.
- **Radio:** by default it speaks once per lap (on the first straight, never while you brake), when you ask something and for serious things (heavy damage, tyres gone, fuel short, penalties, safety car, critical strategy calls). Everything else stays on screen; **Voice alerts** turns on the full radio.
- **Strategy:** the app computes tyre degradation per compound (fuel-corrected), pit loss measured on real stops, 0/1/2-stop plans with the two-compound rule, rejoin position, undercut/overcut threats, gap trends, rain timing, fuel, qualifying cut-off and practice long runs. Decisions (box, stay out, cover, attack…) are taken by the AI at decisive moments, with an independent second opinion from a different model and an arbiter if they disagree. It knows when you've just fitted fresh tyres.
- **Questions by voice:** hold a wheel button (map **UDP Action 1** in the game controls) or the space bar, ask "when do I box?", "where am I losing time?", "who's behind?", release.
- **Debrief** at the end of each session, plus driver notes the engineer remembers in the following sessions.

**Corner-by-corner coach:** every car's lap is recorded; each corner of yours is compared with the fastest driver through it (braking, minimum speed, throttle, steering corrections, line in metres) and turned into concrete advice: "brake 40 metres later", "you're 3 metres wide at the apex".

**History:** a local SQLite archive grouped by race weekend: sessions compared, progress corner by corner from practice to race, debriefs, lap-vs-lap comparison with charts and racing lines, CSV/JSON export, backups, delete buttons everywhere. Saving a session in the game and resuming it later continues the same session in the history.

## Which model does what

| Task | Model |
|---|---|
| End-of-lap analysis | Claude Sonnet via Claude Code, then Gemini, then Groq |
| Your questions | Gemini Flash-Lite, then Groq |
| Decisive strategy moments | Claude decides, Groq gives an independent second opinion, the best free Gemini Flash arbitrates |
| End-of-session debrief | Claude, then Gemini |
| If no model answers | the app's own rules, always labelled as such |

A quota manager counts requests per model and per day and keeps a reserve for races. Free limits are set by the providers and can change: check yours in AI Studio and in the Groq console. Claude requests count towards your Claude subscription's usage limits.

## Privacy

- Telemetry, history (`pitwall.db`), settings and API keys (`settings.json`) stay on your computer. Keys are never sent to the browser.
- When the AI engineer is on, a text summary of your session is sent to the model you use (Google Gemini, Groq, or Anthropic through Claude Code). For voice questions, the audio clip goes to Groq for transcription (or stays local with whisper.cpp). On Gemini's free tier Google may use requests to improve its services.
- Corner names come from MultiViewer's public (unofficial) circuit API: on first start Pit Wall downloads them into `data/tracks.json`. Without internet it uses its own corner numbering.

## Options

```
npm start -- --udp 20777 --http 8080      # ports
npm start -- --no-open                     # don't open the browser
npm start -- --record                      # also record raw packets in recordings/
npm start -- --replay recordings/x.f1rec --speed 2 --loop
npm start -- --forward 127.0.0.1:20778     # forward packets to another telemetry app
npm run sim -- --format 2025 --laps 20 --speed 3
npm test
```

## Troubleshooting

- **Nothing arrives:** check the IP and port in the game, that broadcast mode is off and that both devices are on the same network. On Windows allow Node.js on private networks (Windows Defender Firewall → Allow an app). On macOS answer *Allow* when asked about incoming connections. The **Diagnostics** tab shows the packets received.
- **The microphone records silence:** give microphone permission to the app you start Pit Wall from (macOS: System Settings → Privacy & Security → Microphone; Windows: Settings → Privacy & security → Microphone → Let desktop apps access your microphone).
- **The engineer doesn't answer:** open **Radio → settings**: it shows which models are configured, their quotas and the last error.
- **Port already in use:** `npm start -- --http 8081` (or `--udp`).

## Development

Plain Node.js ESM on the server, HTML/CSS/JS without a build step in `public/`. Translations are dictionaries from the Italian source strings in `public/locales/<lang>/*.json` — adding a language means adding a folder. See [CONTRIBUTING.md](CONTRIBUTING.md).

The tests (`npm test`) include telemetry not generated by this project: `tests/fixtures/esterne/` holds an F1 25 session produced by the independent simulator of [arcticlore/f1-25-telemetry](https://github.com/arcticlore/f1-25-telemetry) (MIT).

## How it was made

Pit Wall was developed with the help of AI (Claude Code, by Anthropic), used as a programming assistant: design, code, tests and documentation were written together with it and reviewed and tested on track.

## License

[MIT](LICENSE).
