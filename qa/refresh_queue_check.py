"""Run the multi-client refresh queue check against a throwaway local stack.

Starts the mock PingCode API and a backend using a temporary data directory so
no live workspace, cached real data, or live session is touched.

    backend/.venv/Scripts/python.exe -X utf8 qa/refresh_queue_check.py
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
SANDBOX = ROOT / "qa" / ".refresh-queue-check"


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def wait_ready(url: str, timeout: float = 25.0) -> None:
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            if httpx.get(url, timeout=1.5).status_code == 200:
                return
        except Exception:
            pass
        time.sleep(0.2)
    raise RuntimeError(f"local service did not become ready: {url}")


def main() -> int:
    shutil.rmtree(SANDBOX, ignore_errors=True)
    data_dir = SANDBOX / "data"
    data_dir.mkdir(parents=True, exist_ok=True)
    pw_tmp = SANDBOX / "pw-tmp"
    pw_tmp.mkdir(parents=True, exist_ok=True)
    mock_port = free_port()
    backend_port = free_port()
    base = f"http://127.0.0.1:{backend_port}"
    mock_base = f"http://127.0.0.1:{mock_port}"
    mock_log = open(SANDBOX / "mock.log", "w", encoding="utf-8")
    backend_log = open(SANDBOX / "backend.log", "w", encoding="utf-8")

    mock = subprocess.Popen(
        [sys.executable, str(BACKEND / "tests" / "mock_pingcode.py"), str(mock_port)],
        cwd=str(BACKEND),
        stdout=mock_log,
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
            str(backend_port),
            "--log-level",
            "warning",
        ],
        cwd=str(BACKEND),
        env={
            **os.environ,
            "SCRUM_VIEW_DATA_DIR": str(data_dir),
            "SCRUM_VIEW_FRONTEND_DIST": str(ROOT / "frontend" / "dist"),
            "APP_SECRET_KEY": "refresh-queue-check-secret",
            "PINGCODE_API_BASE_URL": mock_base,
            "ALLOW_DEMO": "true",
            "COOKIE_SECURE": "false",
            "PLAN_TIMEZONE": "Asia/Shanghai",
        },
        stdout=backend_log,
        stderr=subprocess.STDOUT,
    )
    try:
        wait_ready(f"{mock_base}/health")
        wait_ready(f"{base}/api/health")
        result = subprocess.run(
            ["node", "qa/refresh_queue_check.mjs"],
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
            print("--- backend log tail ---")
            print((SANDBOX / "backend.log").read_text(encoding="utf-8", errors="replace")[-4000:])
            print("--- mock log tail ---")
            print((SANDBOX / "mock.log").read_text(encoding="utf-8", errors="replace")[-2000:])
        return result.returncode
    finally:
        for process in (backend, mock):
            if os.name == "nt":
                # venv python.exe is a launcher; kill the uvicorn/mock child
                # interpreter too so the sandbox log files are released.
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
        mock_log.close()
        backend_log.close()
        shutil.rmtree(SANDBOX, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
