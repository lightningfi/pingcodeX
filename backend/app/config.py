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
    # Local emergency administrator (username/password login, no LDAP needed).
    admin_username: str = "admin"
    admin_password: str | None = None
    # LDAP / Active Directory account login (LDAP v3 over LDAPS or StartTLS).
    ldap_url: str = ""
    ldap_base_dn: str = ""
    ldap_bind_dn: str = ""
    ldap_bind_password: str = ""
    ldap_user_filter: str = "(|(sAMAccountName={username})(userPrincipalName={username}))"
    ldap_user_dn_template: str = ""
    ldap_attr_username: str = "sAMAccountName"
    ldap_attr_display_name: str = "displayName"
    ldap_attr_email: str = "mail"
    ldap_attr_external_id: str = ""
    ldap_required_group_dn: str = ""
    ldap_tls_verify: bool = True
    ldap_tls_ca_cert: str = ""
    ldap_start_tls: bool = False
    ldap_connect_timeout: float = 6.0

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
            admin_username=(os.environ.get("TRACEBOARD_ADMIN_USERNAME") or "admin").strip() or "admin",
            admin_password=(os.environ.get("TRACEBOARD_ADMIN_PASSWORD") or "").strip() or None,
            ldap_url=(os.environ.get("LDAP_SERVER_URL") or "").strip(),
            ldap_base_dn=(os.environ.get("LDAP_BASE_DN") or "").strip(),
            ldap_bind_dn=(os.environ.get("LDAP_BIND_DN") or "").strip(),
            ldap_bind_password=os.environ.get("LDAP_BIND_PASSWORD") or "",
            ldap_user_filter=(
                os.environ.get("LDAP_USER_FILTER") or "(|(sAMAccountName={username})(userPrincipalName={username}))"
            ).strip(),
            ldap_user_dn_template=(os.environ.get("LDAP_USER_DN_TEMPLATE") or "").strip(),
            ldap_attr_username=(os.environ.get("LDAP_USERNAME_ATTR") or "sAMAccountName").strip(),
            ldap_attr_display_name=(os.environ.get("LDAP_DISPLAY_NAME_ATTR") or "displayName").strip(),
            ldap_attr_email=(os.environ.get("LDAP_EMAIL_ATTR") or "mail").strip(),
            ldap_attr_external_id=(os.environ.get("LDAP_EXTERNAL_ID_ATTR") or "").strip(),
            ldap_required_group_dn=(os.environ.get("LDAP_REQUIRED_GROUP_DN") or "").strip(),
            ldap_tls_verify=_env_bool("LDAP_TLS_VERIFY", True),
            ldap_tls_ca_cert=(os.environ.get("LDAP_CA_CERT") or "").strip(),
            ldap_start_tls=_env_bool("LDAP_START_TLS", False),
            ldap_connect_timeout=float(os.environ.get("LDAP_CONNECT_TIMEOUT_SECONDS", "6")),
        )
