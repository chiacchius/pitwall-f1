#!/bin/sh
# macOS: doppio clic per avviare Pit Wall (la prima volta: clic destro → Apri)
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js non trovato / not found: https://nodejs.org (LTS)"
  read -r _
  exit 1
fi
node start.js "$@"
