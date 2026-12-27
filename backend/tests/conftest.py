from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.config import Settings  # noqa: E402
from app.main import create_app  # noqa: E402


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    return Settings(
        project_root=BACKEND_ROOT.parent,
        data_dir=tmp_path / "data",
        frontend_dist=tmp_path / "no-frontend-dist",
        pingcode_base_url="https://open.pingcode.com",
        allow_demo=True,
        cookie_secure=False,
        session_ttl_hours=12,
        app_secret="unit-test-secret-key",
        plan_timezone="Asia/Shanghai",
        pingcode_timeout_seconds=5,
        pingcode_max_retries=2,
    )


@pytest.fixture
def app(settings: Settings):
    application = create_app(settings)
    # Deterministic calendar for period selection in API tests. Production keeps
    # using the current date in the configured plan timezone.
    application.state.today_override = date(2026, 12, 26)
    return application


@pytest.fixture
def client(app):
    with TestClient(app, raise_server_exceptions=True) as test_client:
        yield test_client


@pytest.fixture
def demo(client: TestClient) -> dict[str, object]:
    response = client.post("/api/session/demo")
    assert response.status_code == 200, response.text
    body = response.json()
    csrf = body["csrf_token"]
    return {
        "body": body,
        "csrf": csrf,
        "headers": {"X-CSRF-Token": csrf},
    }
