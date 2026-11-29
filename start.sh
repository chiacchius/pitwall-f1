#!/bin/sh
# Linux: avvia Pit Wall (./start.sh)
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js not found / non trovato: https://nodejs.org (LTS) or your package manager"
  exit 1
fi
exec node start.js "$@"
