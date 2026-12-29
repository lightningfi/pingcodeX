"""Exercise the self-hosted Excalidraw whiteboard P0 in a throwaway real PAT workspace.

    backend/.venv/Scripts/python.exe -X utf8 qa/whiteboard_check.py

Starts the mock PingCode API and a temporary backend; the browser test signs in
as a real PAT workspace so work-item html_url values support PingCode popup
checks. No live data or session is touched.
"""
from __future__ import annotations

import os
import shutil
import socket
import subprocess
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
SANDBOX = ROOT / "qa" / ".whiteboard-check"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def main() -> int:
    shutil.rmtree(SANDBOX, ignore_errors=True)
    data_dir = SANDBOX / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    pw_tmp = SANDBOX / "pw-tmp"
    pw_tmp.mkdir(parents=True, exist_ok=True)
    port = free_port()
    mock_port = free_port()
    base = f"http://127.0.0.1:{port}"
    mock_base = f"http://127.0.0.1:{mock_port}"
    log_path = SANDBOX / "backend.log"
    mock_log_path = SANDBOX / "mock.log"
    log_file = open(log_path, "w", encoding="utf-8")
    mock_log_file = open(mock_log_path, "w", encoding="utf-8")
    mock = subprocess.Popen(
        [sys.executable, str(BACKEND / "tests" / "mock_pingcode.py"), str(mock_port)],
        cwd=str(BACKEND),
        stdout=mock_log_file,
        stderr=subprocess.STDOUT,
        env={**os.environ, "PYTHONIOENCODING": "utf-8"},
    )
    backend = subprocess.Popen(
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
            "warning",
        ],
        cwd=str(BACKEND),
        env={
            **os.environ,
            "SCRUM_VIEW_DATA_DIR": str(data_dir),
            "SCRUM_VIEW_FRONTEND_DIST": str(ROOT / "frontend" / "dist"),
            "APP_SECRET_KEY": "whiteboard-check-secret",
            "PINGCODE_API_BASE_URL": mock_base,
            "ALLOW_DEMO": "true",
            "COOKIE_SECURE": "false",
            "PLAN_TIMEZONE": "Asia/Shanghai",
        },
        stdout=log_file,
        stderr=subprocess.STDOUT,
    )
    try:
        deadline = time.time() + 25
        while time.time() < deadline:
            try:
                if httpx.get(f"{mock_base}/health", timeout=1.5).status_code == 200:
                    break
            except Exception:
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("temporary mock PingCode did not become ready")
        deadline = time.time() + 25
        while time.time() < deadline:
            try:
                if httpx.get(f"{base}/api/health", timeout=1.5).status_code == 200:
                    break
            except Exception:
                pass
            time.sleep(0.2)
        else:
            raise RuntimeError("temporary whiteboard backend did not become ready")
        result = subprocess.run(
            ["node", "qa/whiteboard_check.mjs"],
            cwd=str(ROOT),
            env={
                **os.environ,
                "TB_BASE": base,
                "TB_MOCK": mock_base,
                "TEMP": str(pw_tmp),
                "TMP": str(pw_tmp),
            },
        )
        if result.returncode != 0:
            print("--- temporary backend log tail ---")
            print(log_path.read_text(encoding="utf-8", errors="replace")[-4000:])
            print("--- temporary mock log tail ---")
            print(mock_log_path.read_text(encoding="utf-8", errors="replace")[-2000:])
        return result.returncode
    finally:
        for process in (backend, mock):
            # On Windows the venv python.exe is a launcher that spawns a child
            # interpreter; terminating only the launcher leaks the uvicorn child.
            if os.name == "nt":
                subprocess.run(
                    ["taskkill", "/pid", str(process.pid), "/T", "/F"],
                    stdout=subprocess.DEVNULL,
                    stderr=subprocess.DEVNULL,
                    check=False,
                )
            else:
                process.terminate()
                try:
                    process.wait(timeout=8)
                except subprocess.TimeoutExpired:
                    process.kill()
        log_file.close()
        mock_log_file.close()
        shutil.rmtree(SANDBOX, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
