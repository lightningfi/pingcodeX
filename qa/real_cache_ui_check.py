"""Browser-check the real cached workspace without a live PingCode PAT session.

Useful when the user's real PAT session has been logged out/switched to the demo
workspace: this copies the local SQLite cache to a sandbox, adds a short-lived
local QA session, starts a throwaway backend and runs the same read-only UI checks
(no PingCode upstream calls, no remote writes, live data untouched).

    backend/.venv/Scripts/python.exe -X utf8 qa/real_cache_ui_check.py
"""
from __future__ import annotations

import json
import os
import secrets
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.db import Database  # noqa: E402
from app.security import TokenCipher, hash_secret  # noqa: E402

LIVE_DATA = ROOT / "data"
SANDBOX = ROOT / "qa" / ".real-cache-check"
PWR_TMP = ROOT / "qa" / ".pw-tmp"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def main() -> int:
    shutil.rmtree(SANDBOX, ignore_errors=True)
    sandbox_data = SANDBOX / "data"
    sandbox_data.mkdir(parents=True, exist_ok=True)
    # Copy the cached workspace only; no live session/token is copied or forged
    # in the live database.
    shutil.copy2(LIVE_DATA / "traceboard.sqlite3", sandbox_data / "traceboard.sqlite3")
    shutil.copy2(LIVE_DATA / ".session_secret", sandbox_data / ".session_secret")

    db = Database(sandbox_data / "traceboard.sqlite3")
    cipher = TokenCipher(sandbox_data, None)
    raw_cookie = secrets.token_urlsafe(36)
    csrf = secrets.token_urlsafe(24)
    now = time.time()
    payload = {
        "token": "",
        "base_url": "https://open.pingcode.com",
        "workspace_key": "pc:https://open.pingcode.com",
        "demo": False,
        "user": {
            "id": "bfce4dd26ef55178fcbce91cc761a288",
            "name": "wang",
            "username": "18309112808",
            "email": None,
        },
        "csrf": csrf,
        "created_at": now,
    }
    sealed = cipher.encrypt(json.dumps(payload, ensure_ascii=False))
    db.create_session(hash_secret(raw_cookie), sealed, now + 3600)
    # The sandbox session has no PAT, so keep the catalog cache fresh and avoid
    # any upstream directory refresh from the settings page.
    with db._connect() as conn:
        conn.execute(
            "UPDATE workspaces SET catalog_synced_at = ? WHERE workspace_key = ?",
            (now, "pc:https://open.pingcode.com"),
        )

    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = {
        **os.environ,
        "SCRUM_VIEW_DATA_DIR": str(sandbox_data),
        "SCRUM_VIEW_FRONTEND_DIST": str(ROOT / "frontend" / "dist"),
        "ALLOW_DEMO": "true",
        "COOKIE_SECURE": "false",
        "PLAN_TIMEZONE": "Asia/Shanghai",
    }
    log_path = SANDBOX / "server.log"
    log_file = open(log_path, "w", encoding="utf-8")
    server = subprocess.Popen(
        [
            sys.executable,
            "-m",
            "uvicorn",
            "app.main:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(port),
            "--log-level",
            "info",
        ],
        cwd=str(BACKEND),
        env=env,
        stdout=log_file,
        stderr=subprocess.STDOUT,
    )
    PWR_TMP.mkdir(parents=True, exist_ok=True)
    node_env = {
        **os.environ,
        "TB_BASE": base,
        "TB_COOKIE": raw_cookie,
        "TEMP": str(PWR_TMP),
        "TMP": str(PWR_TMP),
        "PYTHONIOENCODING": "utf-8",
    }
    try:
        deadline = time.time() + 20
        while time.time() < deadline:
            try:
                if httpx.get(f"{base}/api/health", timeout=1.5).status_code == 200:
                    break
            except Exception:
                time.sleep(0.25)
        else:
            raise RuntimeError("temporary cache-check server did not become ready")

        result = subprocess.run(
            ["node", "qa/real_ui_check.mjs"],
            cwd=str(ROOT),
            env=node_env,
        )
        if result.returncode != 0:
            print("--- temporary cache-check server log (tail) ---")
            print(log_path.read_text(encoding="utf-8", errors="replace")[-4000:])
        return result.returncode
    finally:
        server.terminate()
        try:
            server.wait(timeout=8)
        except subprocess.TimeoutExpired:
            server.kill()
        log_file.close()
        shutil.rmtree(PWR_TMP, ignore_errors=True)
        shutil.rmtree(SANDBOX, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
