#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PYTHON_BIN="${PYTHON_BIN:-python3.11}"
VENV="$ROOT/backend/.venv"
PY="$VENV/bin/python"

if [[ ! -x "$PY" ]]; then
  echo "Creating virtual environment at backend/.venv ..."
  "$PYTHON_BIN" -m venv "$VENV"
fi

echo "Installing runtime dependencies from vendor/wheels-linux (no network required) ..."
"$PY" -m pip install --disable-pip-version-check --no-index \
  --find-links "$ROOT/vendor/wheels-linux" \
  -r "$ROOT/backend/requirements.lock"
"$PY" -m pip check

echo "Runtime environment is ready. Start with: bash scripts/run.sh"
