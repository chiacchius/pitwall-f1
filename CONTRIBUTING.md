# Contributing

Thanks for helping! Issues and pull requests are welcome in English or Italian.

## Setup

- Node.js 22.13 or newer. No `npm install` needed: the project has no dependencies.
- `npm run demo` starts the app with a race simulator, so you can work without the game.
- `npm test` runs the whole suite one file at a time (about 8 minutes: several tests drive a simulated race in real time). `npm run test:fast` runs the files in parallel; on a busy machine the real-time simulator tests can then fail by timing.

## Ground rules

- **No runtime dependencies.** Server code uses only Node built-ins; the dashboard is plain HTML/CSS/JS without a build step.
- **Numbers come from the game.** The app computes every value from the UDP packets; the language models reason on those values and never invent telemetry.
- **Free by default.** Features must keep working on free tiers (or without any AI at all).
- **Cross-platform.** Anything OS-specific (microphone, voice, program paths) goes in `server/platform.js`.
- Code comments are in Italian; English comments are fine in new code.

## Translations

User-visible strings are written in Italian in the code and wrapped in `t()`:

```js
import { t, tn } from './shared/i18n.js';
t('Giro {n}', { n: 3 });            // "Lap 3" in English
tn(n, '{n} giro', '{n} giri');      // simple plurals
```

Dictionaries live in `public/locales/<lang>/*.json` ("Italian source string" → translation), listed in that folder's `index.json`. Static HTML is translated automatically by matching its text. To add a language, add a folder and the language to `LANGS` in `public/js/shared/i18n.js`.

Prompts sent to the language models stay in Italian; `langDirective()` in `server/engineer.js` asks the model to answer in the driver's language.

## Pull requests

- Keep changes focused and add or update tests in `tests/`.
- Run `npm test` before opening the PR. CI runs it on macOS, Windows and Linux.
- Never commit `settings.json`, `pitwall.db`, recordings or API keys (they are in `.gitignore`).
