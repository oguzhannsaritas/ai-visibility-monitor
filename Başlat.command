#!/bin/zsh
set -eu
cd "${0:A:h}"
export PATH="/opt/homebrew/bin:/usr/local/bin:$PATH"
port="${PORT:-4317}"
if ! command -v npm >/dev/null; then echo "Node.js 24.14+ ve npm gerekli. README.md dosyasına bak."; read -k1; exit 1; fi
if [[ ! -d node_modules ]]; then echo "Önce bu klasörde npm ci --ignore-scripts çalıştır."; read -k1; exit 1; fi
npm run build
if curl -fsS --max-time 1 "http://127.0.0.1:$port/health" 2>/dev/null | grep -q '"mode":"local-evidence"'; then open "http://127.0.0.1:$port"; exit 0; fi
( for _ in {1..30}; do sleep 0.3; if curl -fsS --max-time 1 "http://127.0.0.1:$port/health" 2>/dev/null | grep -q '"mode":"local-evidence"'; then open "http://127.0.0.1:$port"; break; fi; done ) &
exec npm start
