"""Run the read-only browser check against the live Traceboard/PingCode workspace.

The PAT is decrypted from the local Traceboard session into a child-process
environment variable only; it is never printed or written to a file.

    backend/.venv/Scripts/python.exe qa/run_real_ui_check.py
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.db import Database  # noqa: E402
from app.security import TokenCipher  # noqa: E402


def main() -> int:
    data_dir = ROOT / "data"
    db = Database(data_dir / "traceboard.sqlite3")
    cipher = TokenCipher(data_dir, None)
    with db._connect() as conn:
        row = conn.execute(
            "SELECT sealed FROM sessions ORDER BY created_at DESC LIMIT 1"
        ).fetchone()
    if not row:
        raise SystemExit("No active Traceboard session found. Log in via the web UI first.")
    session = json.loads(cipher.decrypt(row["sealed"]))

    temp = ROOT / "qa" / ".pw-tmp"
    shutil.rmtree(temp, ignore_errors=True)
    temp.mkdir(parents=True, exist_ok=True)
    env = {
        **os.environ,
        "TB_TOKEN": session["token"],
        "TB_BASE": os.environ.get("TB_BASE", "http://127.0.0.1:18080"),
        "PYTHONIOENCODING": "utf-8",
        "TEMP": str(temp),
        "TMP": str(temp),
    }
    try:
        result = subprocess.run(["node", "qa/real_ui_check.mjs"], cwd=ROOT, env=env)
        return result.returncode
    finally:
        shutil.rmtree(temp, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
