#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PY="$ROOT/backend/.venv/bin/python"
PORT="${PORT:-8000}"
HOST="${HOST:-0.0.0.0}"

if [[ ! -x "$PY" ]]; then
  echo "backend/.venv is missing. Run: bash scripts/setup-offline.sh" >&2
  exit 1
fi
if [[ ! -f "$ROOT/frontend/dist/index.html" ]]; then
  echo "frontend/dist is missing. Use the prebuilt dist in the release." >&2
  exit 1
fi

export SCRUM_VIEW_DATA_DIR="${SCRUM_VIEW_DATA_DIR:-$ROOT/data}"
export SCRUM_VIEW_FRONTEND_DIST="${SCRUM_VIEW_FRONTEND_DIST:-$ROOT/frontend/dist}"
if [[ -z "${APP_SECRET_KEY:-}" ]]; then
  echo "WARNING: APP_SECRET_KEY is not set; an auto-generated key will be stored in the data directory." >&2
fi

if [[ "$HOST" == "0.0.0.0" || "$HOST" == "::" ]]; then
  echo "Local:  http://127.0.0.1:${PORT}/"
  if command -v hostname >/dev/null 2>&1; then
    for ip in $(hostname -I 2>/dev/null || true); do
      case "$ip" in
        127.*|169.254.*|*:*) ;;
        *) echo "LAN:    http://${ip}:${PORT}/" ;;
      esac
    done
  fi
fi

cd "$ROOT/backend"
exec "$PY" -m uvicorn app.main:app --host "$HOST" --port "$PORT" --workers 1
