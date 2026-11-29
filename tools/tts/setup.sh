#!/bin/sh
# Installa la voce AI dell'ingegnere (Qwen3-TTS con MLX, gratis, sul Mac con Apple Silicon).
# Crea un ambiente Python in models/tts/.venv; il modello (~1,5 GB) si scarica al primo avvio dell'app.
set -e
cd "$(dirname "$0")/../.."
if [ "$(uname -s)" != "Darwin" ] || [ "$(uname -m)" != "arm64" ]; then
  echo "The AI voice (Qwen3-TTS with MLX) needs a Mac with Apple Silicon: the app uses the system voice instead."
  echo "La voce AI (Qwen3-TTS con MLX) richiede un Mac con Apple Silicon: l'app usa la voce di sistema."
  exit 0
fi
PY=$(command -v python3.12 || command -v python3.13 || command -v python3)
"$PY" -m venv models/tts/.venv
models/tts/.venv/bin/pip install --upgrade pip
models/tts/.venv/bin/pip install mlx-audio soundfile sounddevice
echo "Voce AI installata. Avvia l'app con npm start: la prima volta scarica il modello."
