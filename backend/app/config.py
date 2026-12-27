from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


def _env_bool(name: str, default: bool) -> bool:
    value = os.environ.get(name)
    if value is None:
        return default
    return value.strip().lower() in {"1", "true", "yes", "on"}


def _env_int(name: str, default: int) -> int:
    value = os.environ.get(name)
    if value is None or not value.strip():
        return default
    try:
        return int(value)
    except ValueError:
        return default


@dataclass(frozen=True)
class Settings:
    """Runtime configuration. Everything has a safe local-development default."""

    project_root: Path
    data_dir: Path
    frontend_dist: Path
    pingcode_base_url: str = "https://open.pingcode.com"
    allow_demo: bool = True
    cookie_secure: bool = False
    session_ttl_hours: int = 12
    app_secret: str | None = None
    plan_timezone: str = "Asia/Shanghai"
    pingcode_timeout_seconds: float = 30.0
    pingcode_max_retries: int = 4
    catalog_cache_seconds: int = 300

    @classmethod
    def from_env(cls) -> "Settings":
        root = Path(__file__).resolve().parents[2]
        data_dir = Path(os.environ.get("SCRUM_VIEW_DATA_DIR", str(root / "data")))
        dist_dir = Path(
            os.environ.get("SCRUM_VIEW_FRONTEND_DIST", str(root / "frontend" / "dist"))
        )
        return cls(
            project_root=root,
            data_dir=data_dir,
            frontend_dist=dist_dir,
            pingcode_base_url=os.environ.get(
                "PINGCODE_API_BASE_URL", "https://open.pingcode.com"
            ).strip(),
            allow_demo=_env_bool("ALLOW_DEMO", True),
            cookie_secure=_env_bool("COOKIE_SECURE", False),
            session_ttl_hours=_env_int("SESSION_TTL_HOURS", 12),
            app_secret=os.environ.get("APP_SECRET_KEY") or None,
            plan_timezone=os.environ.get("PLAN_TIMEZONE", "Asia/Shanghai").strip(),
            pingcode_timeout_seconds=float(
                os.environ.get("PINGCODE_TIMEOUT_SECONDS", "30")
            ),
            pingcode_max_retries=_env_int("PINGCODE_MAX_RETRIES", 4),
            catalog_cache_seconds=_env_int("CATALOG_CACHE_SECONDS", 300),
        )
