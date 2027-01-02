from __future__ import annotations

import asyncio
import base64
import csv
import hmac
import html as html_lib
import io
import json
import logging
import re
import socket
import time
import uuid
from collections import defaultdict
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any, Callable
from zoneinfo import ZoneInfo

from fastapi import Depends, FastAPI, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import ValidationError
from starlette.exceptions import HTTPException as StarletteHTTPException

from . import __version__
from .config import Settings
from .db import Database
from .demo_data import DEMO_WORKSPACE, demo_user, seed_demo
from .errors import AppError, UpstreamError
from .models import (
    AdminUserUpdate,
    AuthLogin,
    CurrentPeriodUpdate,
    LinkCreate,

    MemberTeamSelect,
    PasswordChange,
    ProfileUpdate,
    RegisterRequest,
    SessionCreate,
    SprintLeaveUpdate,
    TeamCreate,
    TeamCredentialUpdate,
    TeamLogoUpdate,
    TeamSwitch,
    TokenBind,
    WhiteboardCreate,
    WhiteboardLockUpdate,
    WhiteboardMetaUpdate,
    WhiteboardSave,
    WorkspaceSettings,
    normalise_team_key,
)
from .pingcode import PingCodeClient
from . import ldap_auth
from .planning import (
    build_board,
    preferred_quarter_id,
    quarter_id,
    resolve_role,
    summarize_item,
)
from .refresh_jobs import RefreshJobManager, SyncJob
from .security import (
    TokenCipher,
    hash_password,
    hash_secret,
    verify_password,
    new_secret,
    normalize_base_url,
    workspace_key_for,
)

logger = logging.getLogger("traceboard")
COOKIE_NAME = "traceboard_session"


def _error_body(code: str, message: str, details: Any = None) -> dict[str, Any]:
    error: dict[str, Any] = {"code": code, "message": message}
    if details is not None:
        error["details"] = details
    return {"error": error}


def _public_user(raw: dict[str, Any]) -> dict[str, Any]:
    display = raw.get("display_name") or raw.get("name") or raw.get("email") or "PingCode 用户"
    return {
        "id": str(raw.get("id") or ""),
        "name": str(display),
        "username": str(raw.get("name") or ""),
        "email": raw.get("email") if isinstance(raw.get("email"), str) else None,
    }


def _project_public(project: dict[str, Any]) -> dict[str, Any]:
    return {key: value for key, value in project.items() if not key.startswith("_")}


def _strip_html(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    without_tags = re.sub(r"<[^>]+>", " ", raw)
    return re.sub(r"\s+", " ", html_lib.unescape(without_tags)).strip()


def _normalise_relation(raw: dict[str, Any]) -> dict[str, Any] | None:
    """Flatten a PingCode relation response into a direction-neutral row."""

    principal_type = raw.get("principal_type")
    target_type = raw.get("target_type")
    principal = raw.get("principal") if isinstance(raw.get("principal"), dict) else {}
    target = raw.get("target") if isinstance(raw.get("target"), dict) else {}
    principal_id = str(principal.get("id") or raw.get("principal_id") or "")
    target_id = str(target.get("id") or raw.get("target_id") or "")
    if not principal_type or not target_type or not principal_id or not target_id:
        return None
    relation_id = str(
        raw.get("id")
        or raw.get("relation_id")
        or f"{principal_type}:{principal_id}:{target_type}:{target_id}"
    )
    return {
        "relation_id": relation_id,
        "principal_type": str(principal_type),
        "principal_id": principal_id,
        "target_type": str(target_type),
        "target_id": target_id,
        "payload": raw,
    }


class WhiteboardHub:
    """In-process WebSocket rooms for the shared planning whiteboard (R9e).

    Rooms are keyed by team+quarter (``team:<ws>:<quarter>``) or by personal
    document id (``doc:<id>``). Only element snapshots and presence are relayed;
    persistence still goes through the versioned REST save.
    """

    def __init__(self) -> None:
        self.rooms: dict[str, list[dict[str, Any]]] = {}

    async def join(
        self, room: str, client: dict[str, Any], websocket: Any
    ) -> list[dict[str, Any]]:
        members = self.rooms.setdefault(room, [])
        members.append({"client": client, "ws": websocket})
        return [member["client"] for member in members]

    async def leave(self, room: str, client_id: str) -> list[dict[str, Any]]:
        members = [m for m in self.rooms.get(room, []) if m["client"]["id"] != client_id]
        if members:
            self.rooms[room] = members
        else:
            self.rooms.pop(room, None)
        return [member["client"] for member in members]

    async def broadcast(
        self, room: str, message: dict[str, Any], exclude: str | None = None
    ) -> None:
        for member in list(self.rooms.get(room, [])):
            if exclude and member["client"]["id"] == exclude:
                continue
            try:
                await member["ws"].send_json(message)
            except Exception:  # noqa: BLE001 - a dying socket must not break others
                continue


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    db = Database(settings.data_dir / "traceboard.sqlite3")
    db.migrate_delivery_modes()
    cipher = TokenCipher(settings.data_dir, settings.app_secret)
    session_ttl_seconds = max(1, settings.session_ttl_hours) * 3600

    app = FastAPI(
        title="Traceboard API",
        description="Scrum 计划看板：PingCode 跨项目需求追溯与排期校验。",
        version=__version__,
        docs_url=None,
        redoc_url=None,
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings
    app.state.db = db
    app.state.cipher = cipher
    app.state.refresh_jobs = RefreshJobManager()
    app.state.whiteboard_hub = WhiteboardHub()

    @app.middleware("http")
    async def security_headers(request: Request, call_next):
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "no-referrer")
        response.headers.setdefault(
            "Permissions-Policy", "camera=(), microphone=(), geolocation=()"
        )
        response.headers.setdefault(
            "Content-Security-Policy",
            "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; "
            "img-src 'self' data:; font-src 'self' data:; connect-src 'self'; "
            "object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
        )
        if request.url.path.startswith("/api/"):
            response.headers.setdefault("Cache-Control", "no-store")
        elif request.url.path.startswith("/assets/"):
            # Vite emits content-hashed filenames, so these never change in place.
            response.headers.setdefault("Cache-Control", "public, max-age=31536000, immutable")
        elif response.headers.get("content-type", "").startswith("text/html"):
            # The SPA shell points at hashed bundles. Without this, a browser may
            # reuse a cached index.html after a rebuild, request a bundle that no
            # longer exists and render a blank page that a plain refresh cannot fix.
            response.headers["Cache-Control"] = "no-cache, no-store, must-revalidate"
            response.headers["Pragma"] = "no-cache"
        return response

    # -------------------------------------------------------------- error mapping
    @app.exception_handler(AppError)
    async def handle_app_error(request: Request, exc: AppError) -> JSONResponse:
        return JSONResponse(
            status_code=exc.status_code,
            content=_error_body(exc.code, exc.message, exc.details),
        )

    @app.exception_handler(RequestValidationError)
    async def handle_request_validation(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        # Deliberately do not include exc.errors()["input"]: it can contain a PAT.
        safe_errors = [
            {"loc": list(error.get("loc", [])), "msg": error.get("msg", "参数不合法"), "type": error.get("type", "value_error")}
            for error in exc.errors()
        ]
        return JSONResponse(
            status_code=422,
            content=_error_body("VALIDATION_ERROR", "请求参数不合法，请检查后重试。", safe_errors),
        )

    @app.exception_handler(StarletteHTTPException)
    async def handle_http_error(request: Request, exc: StarletteHTTPException) -> JSONResponse:
        if exc.status_code == 404:
            return JSONResponse(status_code=404, content=_error_body("NOT_FOUND", "请求的资源不存在。"))
        return JSONResponse(
            status_code=exc.status_code,
            content=_error_body("HTTP_ERROR", str(exc.detail or "请求失败。")),
        )

    @app.exception_handler(Exception)
    async def handle_unexpected(request: Request, exc: Exception) -> JSONResponse:
        logger.exception("Unhandled error on %s %s", request.method, request.url.path)
        return JSONResponse(
            status_code=500,
            content=_error_body("INTERNAL_ERROR", "服务器内部错误，请稍后重试或查看服务端日志。"),
        )

    # ------------------------------------------------------------------ sessions
    def read_session(request: Request) -> tuple[str, dict[str, Any]]:
        raw = request.cookies.get(COOKIE_NAME)
        if not raw:
            raise AppError(401, "SESSION_REQUIRED", "请先使用 PingCode 个人访问令牌登录。")
        token_hash = hash_secret(raw)
        record = db.get_session(token_hash)
        if not record:
            raise AppError(401, "SESSION_REQUIRED", "会话已过期，请重新登录。")
        try:
            payload = json.loads(cipher.decrypt(record["sealed"]))
        except (AppError, json.JSONDecodeError, TypeError) as exc:
            db.delete_session(token_hash)
            raise AppError(401, "SESSION_INVALID", "会话已失效，请重新登录。") from exc
        if not isinstance(payload, dict):
            db.delete_session(token_hash)
            raise AppError(401, "SESSION_INVALID", "会话数据无效，请重新登录。")
        return token_hash, payload

    def optional_cookie_session(request: Request) -> dict[str, Any] | None:
        """Return a valid cookie session, or None for anonymous/invalid cookies."""

        raw = request.cookies.get(COOKIE_NAME)
        if not raw:
            return None
        token_hash = hash_secret(raw)
        record = db.get_session(token_hash)
        if not record:
            return None
        try:
            payload = json.loads(cipher.decrypt(record["sealed"]))
        except (AppError, json.JSONDecodeError, TypeError):
            db.delete_session(token_hash)
            return None
        if not isinstance(payload, dict):
            db.delete_session(token_hash)
            return None
        return payload

    def current_session(request: Request) -> dict[str, Any]:
        _, payload = read_session(request)
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            supplied = request.headers.get("x-csrf-token", "")
            expected = str(payload.get("csrf") or "")
            if not expected or not hmac.compare_digest(supplied, expected):
                raise AppError(403, "CSRF_INVALID", "请求校验失败，请刷新页面后重试。")
        return payload

    def default_base_url() -> str:
        try:
            return normalize_base_url(settings.pingcode_base_url)
        except AppError:
            return settings.pingcode_base_url

    def lan_addresses() -> list[str]:
        """Best-effort list of this host's LAN IPv4 addresses (for share links)."""

        found: list[str] = []

        def add(value: Any) -> None:
            text = str(value or "").strip()
            if text and not text.startswith(("127.", "0.0.0.0", "169.254.", "::")) and text not in found:
                found.append(text)

        try:
            for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
                add(info[4][0])
        except OSError:
            pass
        for target in ("10.255.255.255", "192.168.1.1", "8.8.8.8"):
            try:
                probe = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
                try:
                    probe.connect((target, 9))
                    add(probe.getsockname()[0])
                finally:
                    probe.close()
                if found:
                    break
            except OSError:
                continue
        return found

    def shared_workspace_info() -> dict[str, Any]:
        shared = db.get_shared_workspace()
        if not shared:
            return {
                "available": False,
                "configured": False,
                "has_settings": False,
                "synced_at": None,
                "synced_items": 0,
                "base_url": None,
                "configured_by_name": "",
                "configured_at": None,
            }
        meta = db.workspace_meta(shared["workspace_key"])
        return {
            "available": True,
            "configured": bool(meta.get("has_settings") and meta.get("synced_at")),
            "has_settings": bool(meta.get("has_settings")),
            "synced_at": meta.get("synced_at"),
            "synced_items": meta.get("synced_items") or 0,
            "base_url": shared.get("base_url"),
            "configured_by_name": shared.get("configured_by_name") or "",
            "configured_at": shared.get("updated_at"),
        }

    def can_manage_shared(payload: dict[str, Any]) -> bool:
        if payload.get("demo"):
            return True
        shared = db.get_shared_workspace()
        if not shared or not shared.get("configured_by_id"):
            return True
        user = payload.get("user") if isinstance(payload.get("user"), dict) else {}
        return str(user.get("id") or "") == str(shared.get("configured_by_id") or "")

    def team_owner_id(team: dict[str, Any]) -> str:
        """Immutable creator of a team; falls back to configured_by_id for old rows."""

        return str(team.get("created_by_id") or team.get("configured_by_id") or "")

    def public_user(user_row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": str(user_row.get("id") or ""),
            "name": str(user_row.get("display_name") or user_row.get("username") or "用户"),
            "username": str(user_row.get("username") or ""),
            "email": user_row.get("email") or None,
        }

    def ensure_pingcode_user(user: dict[str, Any]) -> dict[str, Any] | None:
        external = str(user.get("id") or "").strip()
        if not external:
            return None
        return db.upsert_external_user(
            "pingcode",
            external,
            str(user.get("username") or external),
            str(user.get("name") or ""),
            str(user.get("email") or ""),
        )

    def can_manage_team(team: dict[str, Any] | None, payload: dict[str, Any]) -> bool:
        if payload.get("demo"):
            return True
        if payload.get("_shared_viewer"):
            return False
        user_id = str(payload.get("user_id") or "")
        if user_id:
            user_row = db.get_user(user_id)
            if user_row is not None:
                if int(user_row.get("is_platform_admin") or 0):
                    return True
                if team is not None:
                    role = db.get_team_member_role(team["id"], user_id)
                    if role in ("owner", "admin"):
                        return True
                    owner = team_owner_id(team)
                    if (
                        user_row.get("source") == "pingcode"
                        and str(user_row.get("external_id") or "")
                        and owner == str(user_row.get("external_id"))
                        and bool(owner)
                    ):
                        return True
                return False
        # Legacy sessions created before the users table fall back to comparing
        # the embedded PingCode user id with the team creator.
        if team is None:
            return can_manage_shared(payload)
        owner = team_owner_id(team)
        if not owner:
            return True
        user = payload.get("user") if isinstance(payload.get("user"), dict) else {}
        return str(user.get("id") or "") == owner

    def can_manage_workspace(payload: dict[str, Any]) -> bool:
        if payload.get("demo"):
            return True
        if payload.get("_shared_viewer"):
            return False
        workspace_key = str(payload.get("workspace_key") or "")
        team = db.get_team_by_workspace(workspace_key) if workspace_key else None
        if team is None:
            if workspace_key.startswith("pc:"):
                return can_manage_shared(payload)
            if str(payload.get("user_id") or ""):
                user_row = db.get_user(str(payload["user_id"]))
                return bool(user_row and int(user_row.get("is_platform_admin") or 0))
            return False
        return can_manage_team(team, payload)

    def ensure_team_owner(session: dict[str, Any], team: dict[str, Any]) -> None:
        if not can_manage_team(team, session):
            raise AppError(
                403,
                "TEAM_OWNER_REQUIRED",
                "只有创建该团队的 Scrum Master 可以修改该团队。",
            )

    def team_has_settings(team: dict[str, Any]) -> bool:
        return bool(db.workspace_meta(team["workspace_key"]).get("has_settings"))

    def ensure_team_configured_for_viewer(
        team: dict[str, Any] | None, payload: dict[str, Any]
    ) -> None:
        """A team with no configured data source is private to its owning SM.

        Members, anonymous share-link viewers, and other Scrum Masters may not
        reach any team data until the creator has configured the data source.
        The owning SM (and platform admin) keep access so they can finish
        configuration via /settings.
        """

        if team is None or team_has_settings(team):
            return
        if can_manage_team(team, payload):
            return
        raise AppError(
            403,
            "TEAM_NOT_CONFIGURED",
            "该团队尚未完成数据源配置，暂不可访问，请联系创建该团队的 Scrum Master 完成配置。",
        )

    def team_public(
        team: dict[str, Any], viewer: dict[str, Any] | None = None
    ) -> dict[str, Any]:
        meta = db.workspace_meta(team["workspace_key"])
        projects: list[dict[str, Any]] = []
        raw_settings = db.get_settings(team["workspace_key"])
        if raw_settings:
            try:
                cfg = WorkspaceSettings.model_validate(raw_settings)
            except ValidationError:
                cfg = None
            if cfg is not None:
                catalog = {
                    str(project["id"]): project
                    for project in db.get_catalog(team["workspace_key"])
                }
                for project_id, role in [
                    (cfg.parent_project_id, "研发项目"),
                    *[(child.project_id, "交付项目") for child in cfg.child_projects],
                ]:
                    project = catalog.get(project_id) or {}
                    projects.append(
                        {
                            "id": project_id,
                            "name": str(project.get("name") or project_id),
                            "identifier": str(project.get("identifier") or ""),
                            "role": role,
                        }
                    )
        can_manage = can_manage_team(team, viewer) if viewer is not None else False
        result = {
            "id": team["id"],
            "name": team["name"],
            "description": team["description"],
            "base_url": team["base_url"],
            "configured": bool(meta.get("has_settings") and meta.get("synced_at")),
            "has_settings": bool(meta.get("has_settings")),
            "synced_at": meta.get("synced_at"),
            "synced_items": meta.get("synced_items") or 0,
            "projects": projects,
            "created_by_name": team.get("created_by_name") or team["configured_by_name"],
            "can_manage": can_manage,
            "has_logo": bool(team.get("logo_mime")),
            "logo_updated_at": float(team.get("logo_updated_at") or 0),
            "created_at": team["created_at"],
            "updated_at": team["updated_at"],
        }
        if can_manage:
            # Token metadata (recorded expiry + confirmed read permissions) is
            # management-only information; shared viewers never receive it.
            try:
                permissions = json.loads(team.get("token_permissions") or "[]")
            except (TypeError, ValueError):
                permissions = []
            if not isinstance(permissions, list):
                permissions = []
            result["token_expires_at"] = str(team.get("token_expires_at") or "")
            result["token_permissions"] = [str(item) for item in permissions]
            result["token_checked_at"] = float(team.get("token_checked_at") or 0)
        return result

    def team_session_payload(team: dict[str, Any]) -> dict[str, Any]:
        try:
            payload = json.loads(cipher.decrypt(team["sealed_token"]))
        except (AppError, json.JSONDecodeError, TypeError) as exc:
            raise AppError(
                401,
                "TEAM_TOKEN_INVALID",
                "团队凭据已不可用，请 Scrum Master 重新登录并更新令牌。",
            ) from exc
        if not isinstance(payload, dict):
            raise AppError(
                401,
                "TEAM_TOKEN_INVALID",
                "团队凭据无效，请 Scrum Master 重新完成团队配置。",
            )
        payload["workspace_key"] = team["workspace_key"]
        payload["base_url"] = team["base_url"]
        payload["active_team_id"] = team["id"]
        return payload

    def find_team_by_token(token: str, base_url: str) -> dict[str, Any] | None:
        """Find a team whose encrypted credential was explicitly bound to this PAT."""

        for candidate in db.list_teams():
            if candidate.get("base_url") != base_url:
                continue
            try:
                payload = json.loads(cipher.decrypt(candidate["sealed_token"]))
            except (AppError, json.JSONDecodeError, TypeError):
                continue
            stored_token = str(payload.get("token") or "") if isinstance(payload, dict) else ""
            if stored_token and hmac.compare_digest(stored_token, token):
                return candidate
        return None

    def team_owner_user(team: dict[str, Any], payload: dict[str, Any]) -> dict[str, Any]:
        stored = payload.get("user") if isinstance(payload.get("user"), dict) else {}
        if stored.get("id"):
            return stored
        return {
            "id": str(team.get("created_by_id") or team.get("configured_by_id") or ""),
            "name": str(
                team.get("created_by_name") or team.get("configured_by_name") or "PingCode 用户"
            ),
            "username": "",
            "email": None,
        }

    def ensure_legacy_team() -> dict[str, Any] | None:
        """Expose a pre-team shared workspace as a regular team exactly once."""

        shared = db.get_shared_workspace()
        if not shared:
            return None
        existing = db.get_team_by_workspace(shared["workspace_key"])
        if existing:
            return existing
        base_name = "默认团队"
        name = base_name
        suffix = 2
        while db.get_team_by_normalized_name(normalise_team_key(name)):
            name = f"{base_name} {suffix}"
            suffix += 1
        team_id = uuid.uuid4().hex[:12]
        db.create_team(
            team_id,
            name,
            normalise_team_key(name),
            "由既有共享工作区自动迁移",
            shared["workspace_key"],
            shared["base_url"],
            shared["sealed_token"],
            str(shared.get("configured_by_id") or ""),
            str(shared.get("configured_by_name") or ""),
        )
        return db.get_team(team_id)

    def find_team_reference(value: str) -> dict[str, Any] | None:
        reference = value.strip()
        if not reference:
            return None
        return db.get_team(reference) or db.get_team_by_normalized_name(
            normalise_team_key(reference)
        )

    def active_team_public(payload: dict[str, Any]) -> dict[str, Any] | None:
        team_id = payload.get("active_team_id")
        if not team_id:
            return None
        team = db.get_team(str(team_id))
        return team_public(team, payload) if team else None

    def login_methods() -> dict[str, bool]:
        return {
            "local_admin": True,
            "ldap": ldap_auth.ldap_configured(settings),
            "pingcode": True,
        }

    def unauth_payload() -> dict[str, Any]:
        return {
            "authenticated": False,
            "allow_demo": settings.allow_demo,
            "default_base_url": default_base_url(),
            "lan_addresses": lan_addresses(),
            "shared": shared_workspace_info(),
            "login_methods": login_methods(),
        }

    def member_team_id(payload: dict[str, Any]) -> str:
        """The single team a regular member belongs to (empty if not yet chosen)."""

        user_id = str(payload.get("user_id") or "")
        if not user_id:
            return ""
        user_row = db.get_user(user_id)
        if user_row is None:
            return ""
        return str(user_row.get("team_id") or "")

    def is_regular_member(payload: dict[str, Any]) -> bool:
        """True only for real registered member accounts.

        Legacy PingCode PAT sessions (auth_kind="pingcode") carry no role field
        and are Scrum Master compatibility entries, not regular members.
        """

        if str(payload.get("auth_kind") or "pingcode") != "user":
            return False
        if int(payload.get("is_platform_admin") or 0):
            return False
        return str(payload.get("role") or "") == "member"

    def needs_team_selection(payload: dict[str, Any]) -> bool:
        """Regular members must choose one team before entering the workspace."""

        return is_regular_member(payload) and not member_team_id(payload)

    def session_public(payload: dict[str, Any]) -> dict[str, Any]:
        return {
            "authenticated": True,
            "user": payload["user"],
            "demo": bool(payload.get("demo")),
            "base_url": payload.get("base_url"),
            "csrf_token": payload["csrf"],
            "workspace": db.workspace_meta(payload["workspace_key"]),
            "allow_demo": settings.allow_demo,
            "timezone": settings.plan_timezone,
            "lan_addresses": lan_addresses(),
            "shared": shared_workspace_info(),
            "login_methods": login_methods(),
            "auth_kind": payload.get("auth_kind") or "pingcode",
            "role": payload.get("role") or "member",
            "is_platform_admin": bool(payload.get("is_platform_admin")),
            "can_manage": can_manage_workspace(payload),
            "active_team": active_team_public(payload),
            "member_team_id": member_team_id(payload),
            "needs_team_selection": needs_team_selection(payload),
        }

    def set_session_cookie(response: Response, raw_token: str) -> None:
        response.set_cookie(
            key=COOKIE_NAME,
            value=raw_token,
            max_age=session_ttl_seconds,
            httponly=True,
            secure=settings.cookie_secure,
            samesite="lax",
            path="/",
        )

    def clear_session_cookie(response: Response) -> None:
        response.delete_cookie(key=COOKIE_NAME, path="/")

    def create_session_response(
        payload: dict[str, Any], extra: dict[str, Any] | None = None
    ) -> JSONResponse:
        raw_value = new_secret(36)
        payload = {
            **payload,
            "csrf": new_secret(24),
            "created_at": time.time(),
        }
        sealed = cipher.encrypt(json.dumps(payload, ensure_ascii=False))
        db.create_session(
            hash_secret(raw_value), sealed, time.time() + session_ttl_seconds
        )
        response = JSONResponse({**session_public(payload), **(extra or {})})
        set_session_cookie(response, raw_value)
        return response

    def shared_session() -> dict[str, Any]:
        """Load the server-managed team workspace used by anonymous viewers."""

        shared = db.get_shared_workspace()
        if not shared:
            raise AppError(
                401,
                "SESSION_REQUIRED",
                "请先由 Scrum Master 完成首次配置，再访问团队视图。",
            )
        try:
            payload = json.loads(cipher.decrypt(shared["sealed_token"]))
        except (AppError, json.JSONDecodeError, TypeError) as exc:
            raise AppError(
                401,
                "SHARED_TOKEN_INVALID",
                "共享工作区的个人令牌已不可用，请 Scrum Master 重新登录并更新令牌。",
            ) from exc
        if not isinstance(payload, dict) or not payload.get("workspace_key"):
            raise AppError(
                401,
                "SHARED_TOKEN_INVALID",
                "共享工作区配置无效，请 Scrum Master 重新完成首次配置。",
            )
        payload = {**payload, "_shared_viewer": True}
        return payload

    def viewer_session(request: Request) -> dict[str, Any]:
        """Resolve a direct team-board request, then a cookie session, then legacy shared data."""

        team_ref = (
            request.headers.get("x-team-key")
            or request.query_params.get("team")
            or ""
        ).strip()
        if team_ref:
            team = find_team_reference(team_ref)
            if not team:
                raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
            payload = team_session_payload(team)
            cookie = optional_cookie_session(request)
            if cookie is not None:
                # Any logged-in session keeps its identity inside the team
                # context (members collaborate on whiteboards; managers keep
                # their write rights). Truly anonymous requests stay viewers.
                merged = {
                    **payload,
                    "user": cookie.get("user", payload.get("user")),
                    "csrf": cookie.get("csrf", payload.get("csrf")),
                    "demo": bool(cookie.get("demo")),
                }
                if cookie.get("user_id"):
                    merged["user_id"] = cookie["user_id"]
                    merged["auth_kind"] = cookie.get("auth_kind") or "user"
                    merged["role"] = cookie.get("role") or "member"
                ensure_team_configured_for_viewer(team, merged)
                return merged
            payload["_shared_viewer"] = True
            ensure_team_configured_for_viewer(team, payload)
            return payload
        payload = optional_cookie_session(request)
        if payload is not None:
            active = db.get_team(str(payload.get("active_team_id") or ""))
            if active is not None:
                ensure_team_configured_for_viewer(active, payload)
            return payload
        return shared_session()

    def workspace_owner_session(
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        """Team-level writes require the Scrum Master who created that team."""

        if not can_manage_workspace(session):
            raise AppError(
                403,
                "TEAM_OWNER_REQUIRED",
                "只有创建该团队的 Scrum Master 可以修改该团队的配置、令牌与数据。",
            )
        return session

    def whiteboard_view_session(
        session: dict[str, Any] = Depends(viewer_session),
    ) -> dict[str, Any]:
        """Planning whiteboards are visible to logged-in users and anonymous viewers.

        Anonymous shared-link visitors get a read-only view; writes are blocked
        by ``whiteboard_editor_session`` and realtime sends are blocked in the
        WebSocket loop.
        """

        return session

    def whiteboard_editor_session(
        request: Request, session: dict[str, Any] = Depends(whiteboard_view_session)
    ) -> dict[str, Any]:
        """Only logged-in users may edit whiteboards (CSRF-protected)."""

        if session.get("_shared_viewer"):
            raise AppError(
                401,
                "WHITEBOARD_LOGIN_REQUIRED",
                "匿名分享链接为只读，无法编辑规划白板；请登录后再协作编辑。",
            )
        supplied = request.headers.get("x-csrf-token", "")
        expected = str(session.get("csrf") or "")
        if not expected or not hmac.compare_digest(supplied, expected):
            raise AppError(403, "CSRF_INVALID", "请求校验失败，请刷新页面后重试。")
        return session

    def ensure_local_admin() -> None:
        """Bootstrap the local emergency administrator account."""

        username = (settings.admin_username or "admin").strip() or "admin"
        password = settings.admin_password
        existing = db.get_user_by_source_external("local", username)
        if existing is None:
            generated = not password
            if generated:
                password = new_secret(9)
            db.create_local_user(
                username,
                hash_password(password or ""),
                display_name="本地管理员",
                is_platform_admin=True,
            )
            if generated:
                password_file = settings.data_dir / "admin-initial-password.txt"
                try:
                    password_file.write_text(
                        f"username={username}\npassword={password}\n", encoding="utf-8"
                    )
                    logger.warning(
                        "Created local emergency admin %s; initial password written to %s",
                        username,
                        password_file,
                    )
                except OSError:
                    logger.warning("Created local emergency admin %s (set TRACEBOARD_ADMIN_PASSWORD to reset)", username)
        elif password and not verify_password(password, str(existing.get("password_hash") or "")):
            db.update_local_user_password(existing["id"], hash_password(password))

    def build_user_session_payload(
        user_row: dict[str, Any], team_id: str | None = None
    ) -> dict[str, Any]:
        user_public = public_user(user_row)
        team = db.get_team(team_id) if team_id else None
        role = str(user_row.get("role") or "member")
        if team is None:
            if role == "member" and str(user_row.get("team_id") or ""):
                team = db.get_team(str(user_row["team_id"]))
            else:
                teams = db.list_user_teams(user_row["id"])
                team = teams[0] if teams else None
        platform_admin = bool(int(user_row.get("is_platform_admin") or 0))
        if team is not None:
            payload = team_session_payload(team)
            payload["user"] = user_public
            payload["user_id"] = user_row["id"]
            payload["auth_kind"] = "user"
            payload["role"] = role
            payload["is_platform_admin"] = platform_admin
            payload["demo"] = False
            return payload
        return {
            "user_id": user_row["id"],
            "auth_kind": "user",
            "role": role,
            "is_platform_admin": platform_admin,
            "user": user_public,
            "token": "",
            "base_url": default_base_url(),
            "workspace_key": "",
            "demo": False,
        }

    rate_limit_bucket: dict[str, list[float]] = {}

    def rate_limit(key: str, limit: int, window: float) -> None:
        now = time.time()
        hits = [ts for ts in rate_limit_bucket.get(key, []) if now - ts < window]
        if len(hits) >= limit:
            raise AppError(429, "RATE_LIMITED", "尝试过于频繁，请稍后再试。")
        hits.append(now)
        rate_limit_bucket[key] = hits

    def migrate_legacy_pingcode_owners() -> None:
        """Old PAT-login accounts that own teams get local passwords (file bootstrap)."""

        generated: list[str] = []
        for user_row in db.list_users():
            if user_row.get("source") != "pingcode":
                continue
            if user_row.get("password_hash"):
                continue
            if not db.list_user_teams(user_row["id"]):
                continue
            password = new_secret(12)
            db.update_local_user_password(user_row["id"], hash_password(password))
            generated.append(f"username={user_row['username']}	password={password}")
        if generated:
            try:
                target = settings.data_dir / "legacy-account-passwords.txt"
                with target.open("a", encoding="utf-8") as fh:
                    fh.write("\n".join(generated) + "\n")
                logger.warning(
                    "Migrated %d legacy PingCode-owner accounts; credentials written to %s",
                    len(generated),
                    target,
                )
            except OSError:
                logger.warning(
                    "Migrated %d legacy PingCode-owner accounts (credential file write failed)",
                    len(generated),
                )

    ensure_legacy_team()
    ensure_local_admin()
    migrate_legacy_pingcode_owners()

    def new_client(payload: dict[str, Any]) -> PingCodeClient:
        return PingCodeClient(
            payload["base_url"],
            payload["token"],
            timeout=settings.pingcode_timeout_seconds,
            max_retries=settings.pingcode_max_retries,
        )

    # ----------------------------------------------------------------------- auth
    @app.get("/api/health")
    def health() -> dict[str, Any]:
        return {"status": "ok", "version": __version__, "service": "traceboard"}

    @app.get("/api/session")
    def get_session(request: Request) -> JSONResponse:
        raw = request.cookies.get(COOKIE_NAME)
        if not raw:
            return JSONResponse(unauth_payload())
        record = db.get_session(hash_secret(raw))
        if not record:
            response = JSONResponse(unauth_payload())
            clear_session_cookie(response)
            return response
        try:
            payload = json.loads(cipher.decrypt(record["sealed"]))
        except (AppError, json.JSONDecodeError, TypeError):
            db.delete_session(hash_secret(raw))
            response = JSONResponse(unauth_payload())
            clear_session_cookie(response)
            return response
        return JSONResponse(session_public(payload))

    @app.post("/api/session")
    async def login(body: SessionCreate) -> JSONResponse:
        token = body.token.strip()
        base_url = normalize_base_url(body.base_url or settings.pingcode_base_url)
        try:
            async with PingCodeClient(
                base_url,
                token,
                timeout=settings.pingcode_timeout_seconds,
                max_retries=settings.pingcode_max_retries,
            ) as client:
                myself = await client.myself()
            user = _public_user(myself)
            pc_user = ensure_pingcode_user(user)
        except UpstreamError as exc:
            if exc.status_code != 403:
                raise
            # A team may explicitly bind a data-only PAT that can read projects
            # and products but lacks the separate PingCode identity scope. The
            # binding was authorized by an existing Scrum Master and is stored
            # server-side, so it can safely identify the team and its owner.
            ensure_legacy_team()
            bound_team = find_team_by_token(token, base_url)
            if bound_team is None:
                raise UpstreamError(
                    403,
                    "PINGCODE_IDENTITY_FORBIDDEN",
                    "当前令牌未授予 PingCode 个人身份读取（access_token）权限，无法识别登录账号。"
                    "请在创建令牌时勾选个人/账号信息读取权限；或先使用可登录的 Scrum Master 令牌登录，"
                    "在数据源设置中把它绑定为某个团队的令牌，绑定后即可用该令牌登录对应团队。",
                ) from exc
            payload = team_session_payload(bound_team)
            payload["token"] = token
            payload["base_url"] = base_url
            payload["demo"] = False
            payload["user"] = team_owner_user(bound_team, payload)
            owner_user = payload["user"] if isinstance(payload["user"], dict) else {}
            pc_owner = ensure_pingcode_user(owner_user)
            if pc_owner is not None:
                payload["user_id"] = pc_owner["id"]
                db.ensure_team_owner(bound_team["id"], pc_owner["id"])
            return create_session_response(payload)
        db.purge_expired_sessions()
        team = ensure_legacy_team()
        if team is not None and team.get("base_url") != base_url:
            team = None
        if team is None:
            teams = [item for item in db.list_teams() if item.get("base_url") == base_url]
            team = teams[0] if teams else None
        if team is not None:
            payload = team_session_payload(team)
            payload["token"] = token
            payload["base_url"] = base_url
            payload["demo"] = False
            payload["user"] = user
            if pc_user is not None:
                payload["user_id"] = pc_user["id"]
                payload["auth_kind"] = "pingcode"
                if team_owner_id(team) == str(user.get("id") or ""):
                    db.ensure_team_owner(team["id"], pc_user["id"])
        else:
            workspace_key = workspace_key_for(base_url)
            db.ensure_workspace(workspace_key)
            payload = {
                "token": token,
                "base_url": base_url,
                "workspace_key": workspace_key,
                "demo": False,
                "user": user,
            }
            if pc_user is not None:
                payload["user_id"] = pc_user["id"]
                payload["auth_kind"] = "pingcode"
        return create_session_response(payload)

    @app.post("/api/auth/register")
    async def register_account(body: RegisterRequest, request: Request) -> JSONResponse:
        """Open self-registration with an explicit role choice (member / SM)."""

        client_host = request.client.host if request and request.client else "unknown"
        rate_limit(f"register:{client_host}", 5, 300)
        if db.get_user_by_username(body.username) is not None:
            raise AppError(409, "USERNAME_TAKEN", "该用户名已被占用，请换一个。")
        user_row = db.create_local_user(
            body.username,
            hash_password(body.password),
            body.display_name or body.username,
            False,
            body.role,
        )
        db.touch_user_login(user_row["id"])
        db.purge_expired_sessions()
        payload = build_user_session_payload(user_row)
        return create_session_response(payload)

    @app.post("/api/auth/login")
    async def account_login(body: AuthLogin, request: Request) -> JSONResponse:
        """Login with a local account or an LDAP/AD account."""

        client_host = request.client.host if request and request.client else "unknown"
        rate_limit(f"login:{client_host}", 10, 300)
        username = body.username.strip()
        password = body.password
        local_user = db.get_user_by_source_external("local", username)
        matched = local_user
        if matched is None:
            by_name = db.get_user_by_username(username)
            if by_name is not None and (by_name.get("password_hash") or ""):
                # Migrated legacy PingCode-owner accounts carry a local password.
                matched = by_name
        if matched is not None:
            if not verify_password(password, str(matched.get("password_hash") or "")):
                raise AppError(401, "INVALID_CREDENTIALS", "用户名或密码错误。")
            user_row = matched
        else:
            if not ldap_auth.ldap_configured(settings):
                raise AppError(
                    401,
                    "INVALID_CREDENTIALS",
                    "用户名或密码错误；或尚未配置 LDAP/AD 登录。",
                )
            try:
                identity = await asyncio.to_thread(
                    ldap_auth.authenticate, settings, username, password
                )
            except ldap_auth.LdapUnavailable as exc:
                raise AppError(
                    503,
                    "LDAP_UNAVAILABLE",
                    f"LDAP/AD 登录服务暂不可用：{exc}。可稍后重试，或使用本地管理员账号登录。",
                ) from exc
            if identity is None:
                raise AppError(401, "INVALID_CREDENTIALS", "用户名或密码错误，或该账号无权登录。")
            user_row = db.upsert_external_user(
                "ldap",
                identity.external_id,
                identity.username,
                identity.display_name,
                identity.email,
            )
        if str(user_row.get("status") or "active") != "active":
            raise AppError(403, "USER_DISABLED", "该账号已停用，请联系管理员。")
        db.touch_user_login(user_row["id"])
        db.purge_expired_sessions()
        payload = build_user_session_payload(user_row)
        return create_session_response(payload)

    @app.post("/api/session/demo")
    def demo_login() -> JSONResponse:
        if not settings.allow_demo:
            raise AppError(404, "DEMO_DISABLED", "演示工作区已关闭，请使用 PingCode 个人访问令牌登录。")
        seed_demo(db, DEMO_WORKSPACE)
        db.purge_expired_sessions()
        payload = {
            "token": "",
            "base_url": "demo://local",
            "workspace_key": DEMO_WORKSPACE,
            "demo": True,
            "user": _public_user(demo_user()),
        }
        return create_session_response(payload)

    @app.post("/api/setup/connect")
    async def setup_connect(body: SessionCreate, request: Request) -> JSONResponse:
        """First-run Scrum Master setup: verify the PAT and persist it for shared views.

        The token is encrypted at rest with the same Fernet cipher as normal
        sessions. Anonymous visitors never receive it; they only gain read
        access to the workspace once the Scrum Master has saved mappings and
        completed the first sync.
        """

        token = body.token.strip()
        base_url = normalize_base_url(body.base_url or settings.pingcode_base_url)
        workspace_key = workspace_key_for(base_url)
        existing = db.get_shared_workspace()
        reauth_user: dict[str, Any] | None = None
        if existing:
            existing_meta = db.workspace_meta(existing["workspace_key"])
            if existing_meta.get("has_settings"):
                current = optional_cookie_session(request)
                if current is None:
                    raise AppError(
                        409,
                        "SETUP_LOCKED",
                        "共享工作区已初始化，请先以 Scrum Master 身份登录，再更新令牌或团队配置。",
                    )
                supplied = request.headers.get("x-csrf-token", "")
                expected = str(current.get("csrf") or "")
                if not expected or not hmac.compare_digest(supplied, expected):
                    raise AppError(403, "CSRF_INVALID", "请求校验失败，请刷新页面后重试。")
                if current.get("demo"):
                    raise AppError(
                        403,
                        "SCRUM_MASTER_REQUIRED",
                        "演示会话不能修改共享工作区的个人令牌。",
                    )
                current_user = (
                    current.get("user") if isinstance(current.get("user"), dict) else {}
                )
                owner_id = str(existing.get("configured_by_id") or "")
                if owner_id and str(current_user.get("id") or "") != owner_id:
                    raise AppError(
                        403,
                        "SCRUM_MASTER_REQUIRED",
                        "只有首次配置共享工作区的 Scrum Master 可以更新令牌。",
                    )
                if existing["workspace_key"] != workspace_key:
                    raise AppError(
                        409,
                        "SHARED_WORKSPACE_LOCKED",
                        "已初始化的团队工作区不能直接切换 PingCode API 地址。",
                    )
                # The current owner session already proves who the Scrum Master
                # is. Let the new PAT be a data-only credential, while initial
                # setup still requires /v2/myself to establish the owner.
                reauth_user = {
                    "id": str(current_user.get("id") or ""),
                    "name": str(current_user.get("name") or "PingCode 用户"),
                    "username": str(current_user.get("username") or ""),
                    "email": current_user.get("email") if isinstance(current_user.get("email"), str) else None,
                }

        user = reauth_user
        if user is None:
            async with PingCodeClient(
                base_url,
                token,
                timeout=settings.pingcode_timeout_seconds,
                max_retries=settings.pingcode_max_retries,
            ) as client:
                myself = await client.myself()
            user = _public_user(myself)
        reauth_user_id = (
            str(locals().get("current", {}).get("user_id") or "")
            if reauth_user is not None
            else ""
        )
        if reauth_user_id:
            account = db.get_user(reauth_user_id)
        else:
            account = ensure_pingcode_user(user)
        db.purge_expired_sessions()
        db.ensure_workspace(workspace_key)
        payload = {
            "token": token,
            "base_url": base_url,
            "workspace_key": workspace_key,
            "demo": False,
            "user": user,
        }
        if account is not None:
            payload["user_id"] = account["id"]
            payload["auth_kind"] = "user" if reauth_user_id else "pingcode"
        # Verify the project/product read permissions before storing the PAT as
        # the credential that will serve anonymous viewers.
        projects, products, _ = await fetch_catalog(payload)
        sealed = cipher.encrypt(json.dumps(payload, ensure_ascii=False))
        db.save_shared_workspace(
            workspace_key,
            base_url,
            sealed,
            str(user.get("id") or ""),
            str(user.get("name") or ""),
        )
        team = ensure_legacy_team()
        if team is not None:
            db.update_team_sealed_token(team["id"], sealed)
            payload["workspace_key"] = team["workspace_key"]
            payload["active_team_id"] = team["id"]
            if account is not None and team_owner_id(team) == str(user.get("id") or ""):
                db.ensure_team_owner(team["id"], account["id"])
        permission_checks = [
            {
                "key": "identity",
                "label": "个人身份读取",
                "ok": True,
                "detail": str(user.get("name") or user.get("username") or "已验证"),
            },
            {
                "key": "projects",
                "label": "项目与工作项类型读取",
                "ok": True,
                "detail": f"{len(projects)} 个项目",
            },
            {
                "key": "products",
                "label": "产品管理读取",
                "ok": True,
                "detail": f"{len(products)} 个产品",
            },
        ]
        return create_session_response(payload, {"permission_checks": permission_checks})

    async def probe_token_permissions(client: PingCodeClient) -> list[dict[str, Any]]:
        """Cheap single-page probes recording which PingCode scopes the token has.

        The Open API does not expose token introspection, so the confirmed
        permission list is derived from the same endpoints the app itself uses.
        """

        checks: list[dict[str, Any]] = []

        async def probe(
            key: str, label: str, path: str, params: dict[str, Any] | None = None
        ) -> None:
            try:
                await client.check_read(path, params)
            except UpstreamError as exc:
                checks.append({"key": key, "label": label, "ok": False, "detail": str(exc.message)[:160]})
                return
            checks.append({"key": key, "label": label, "ok": True, "detail": ""})

        async def first_id(path: str, params: dict[str, Any] | None = None) -> str:
            try:
                rows = await client.get_all(path, params, page_size=1, max_pages=1)
            except Exception:  # noqa: BLE001 - probe only; missing ids skip sub-checks
                return ""
            if rows and isinstance(rows[0], dict):
                return str(rows[0].get("id") or "")
            return ""

        await probe("identity", "个人身份读取", "/v2/myself")
        await probe("projects", "项目读取", "/v2/pjm/projects")
        project_id = await first_id("/v2/pjm/projects")
        if project_id:
            await probe("workitems", "工作项读取", "/v2/pjm/workitems", {"project_id": project_id})
            await probe("sprints", "迭代读取", "/v2/pjm/sprints", {"project_id": project_id})
        await probe("products", "产品管理读取", "/v2/ship/products")
        product_id = await first_id("/v2/ship/products")
        if product_id:
            await probe("tickets", "产品管理 · 工单读取", "/v2/ship/tickets", {"product_id": product_id})
            await probe("ideas", "产品管理 · 需求读取", "/v2/ship/ideas", {"product_id": product_id})
            idea_id = await first_id(
                "/v2/ship/ideas", {"product_id": product_id}
            )
            if idea_id:
                await probe(
                    "relations",
                    "产品管理 · 需求关联读取",
                    "/v2/relations",
                    {
                        "principal_type": "idea",
                        "principal_id": idea_id,
                        "target_type": "ticket",
                    },
                )
        return checks

    def confirmed_permission_labels(checks: list[dict[str, Any]]) -> list[str]:
        return [str(check["label"]) for check in checks if check.get("ok")]

    # ------------------------------------------------------------ my account
    def require_login_user(session: dict[str, Any]) -> dict[str, Any]:
        user_id = str(session.get("user_id") or "")
        user_row = db.get_user(user_id) if user_id else None
        if user_row is None:
            raise AppError(401, "SESSION_REQUIRED", "请先登录后操作。")
        return user_row

    def user_token_public(row: dict[str, Any]) -> dict[str, Any]:
        try:
            permissions = json.loads(row.get("permissions") or "[]")
        except (TypeError, ValueError):
            permissions = []
        if not isinstance(permissions, list):
            permissions = []
        return {
            "id": row["id"],
            "base_url": row.get("base_url") or "",
            "expires_at": row.get("expires_at") or "",
            "permissions": [str(item) for item in permissions],
            "checked_at": float(row.get("checked_at") or 0),
            "is_active": bool(row.get("is_active")),
            "created_at": float(row.get("created_at") or 0),
        }

    async def validate_token_credentials(
        base_url: str, token: str
    ) -> tuple[list[dict[str, Any]], dict[str, Any]]:
        """Validate a PingCode PAT (catalog + permission probes + owner identity).

        PingCode Open API does not expose a token-introspection endpoint, so the
        exact expiry date cannot be read programmatically; the live probes plus
        the owner identity from ``/v2/myself`` are the authoritative signals of
        whether the token is valid and what it can access.
        """

        payload = {
            "token": token,
            "base_url": base_url,
            "workspace_key": f"probe:{uuid.uuid4().hex[:8]}",
            "demo": False,
            "user": {"id": "", "name": "", "username": "", "email": None},
        }
        await fetch_catalog(payload)
        async with new_client(payload) as client:
            checks = await probe_token_permissions(client)
            identity: dict[str, Any] = {}
            try:
                me = await client.myself()
                if isinstance(me, dict):
                    identity = {
                        "id": str(me.get("id") or ""),
                        "name": str(me.get("name") or ""),
                        "display_name": str(me.get("display_name") or ""),
                        "email": str(me.get("email") or ""),
                    }
            except (AppError, UpstreamError):
                identity = {}
            return checks, identity

    EXPIRY_NOTE = (
        "PingCode Open API 不提供令牌自省，无法自动读取到期时间；"
        "系统通过实时校验权限与归属身份确认令牌当前有效，最近校验时间见下方。"
    )

    @app.get("/api/my/tokens")
    def list_my_tokens(
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        user_row = require_login_user(session)
        return {"tokens": [user_token_public(row) for row in db.list_user_tokens(user_row["id"])]}

    @app.post("/api/my/tokens/probe")
    async def probe_my_token(
        body: TokenBind,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        """Auto-check a pasted PAT: validity, confirmed permissions, owner identity.

        No manual expiry input is needed; PingCode returns neither expiry nor
        scopes via an introspection endpoint, so the app probes the endpoints it
        actually relies on and reads ``/v2/myself`` for the owner.
        """

        require_login_user(session)
        base_url = normalize_base_url(
            str(session.get("base_url") or default_base_url())
        )
        token = body.token.strip()
        if len(token) < 8:
            raise AppError(422, "TOKEN_TOO_SHORT", "请输入有效的 PingCode 个人访问令牌。")
        checks, identity = await validate_token_credentials(base_url, token)
        return {
            "ok": True,
            "permissions": confirmed_permission_labels(checks),
            "checks": checks,
            "identity": identity,
            "expires_at": "",
            "expires_note": EXPIRY_NOTE,
            "checked_at": time.time(),
        }

    @app.post("/api/my/tokens")
    async def bind_my_token(
        body: TokenBind,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        """Bind a new PAT: it becomes the single active token and syncs all teams."""

        user_row = require_login_user(session)
        base_url = normalize_base_url(
            str(session.get("base_url") or default_base_url())
        )
        token = body.token.strip()
        checks, identity = await validate_token_credentials(base_url, token)
        labels = confirmed_permission_labels(checks)
        sealed = cipher.encrypt(
            json.dumps({"token": token, "base_url": base_url}, ensure_ascii=False)
        )
        row = db.create_user_token(
            user_row["id"],
            base_url,
            sealed,
            body.token_expires_at,
            labels,
            time.time(),
        )
        # Sync every team whose credential came from this user's token vault.
        synced_teams = 0
        token_ids = [item["id"] for item in db.list_user_tokens(user_row["id"])]
        for team in db.list_teams_for_source_tokens(token_ids):
            try:
                existing = json.loads(cipher.decrypt(team["sealed_token"]))
            except (AppError, json.JSONDecodeError, TypeError):
                existing = {}
            sealed_payload = {
                **(existing if isinstance(existing, dict) else {}),
                "token": token,
                "base_url": base_url,
            }
            sealed_payload.setdefault("demo", False)
            db.update_team_sealed_token(
                team["id"], cipher.encrypt(json.dumps(sealed_payload, ensure_ascii=False))
            )
            db.save_team_token_meta(
                team["id"], body.token_expires_at, labels, checked_at=time.time()
            )
            db.update_team_source_token(team["id"], row["id"])
            synced_teams += 1
        return {
            "token": user_token_public(row),
            "synced_teams": synced_teams,
            "permission_checks": checks,
            "identity": identity,
            "expires_note": EXPIRY_NOTE,
        }

    @app.delete("/api/my/tokens/{token_id}")
    def delete_my_token(
        token_id: str,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        user_row = require_login_user(session)
        if not db.delete_user_token(user_row["id"], token_id):
            raise AppError(
                409,
                "TOKEN_DELETE_FORBIDDEN",
                "生效中的令牌不能删除；请先绑定新令牌，或将该令牌保持为历史记录。",
            )
        return {"ok": True}

    @app.put("/api/my/profile")
    def update_my_profile(
        body: ProfileUpdate,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        user_row = require_login_user(session)
        db.update_user_profile(user_row["id"], body.display_name.strip(), str(user_row.get("email") or ""))
        updated = db.get_user(user_row["id"])
        assert updated is not None
        return {"user": public_user(updated)}

    @app.put("/api/my/password")
    def change_my_password(
        body: PasswordChange,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        user_row = require_login_user(session)
        stored = str(user_row.get("password_hash") or "")
        if not stored:
            raise AppError(
                409,
                "PASSWORD_UNAVAILABLE",
                "当前账号没有本地密码（如 LDAP 账号），无法在此修改。",
            )
        if not verify_password(body.old_password, stored):
            raise AppError(401, "INVALID_CREDENTIALS", "当前密码不正确。")
        db.update_local_user_password(user_row["id"], hash_password(body.new_password))
        return {"ok": True}

    # ------------------------------------------------------- admin (fallback)
    def platform_admin_session(
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        user_row = require_login_user(session)
        if not int(user_row.get("is_platform_admin") or 0):
            raise AppError(403, "ADMIN_REQUIRED", "仅系统应急账号可执行该操作。")
        return session

    def admin_user_public(row: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": row["id"],
            "username": row["username"],
            "display_name": row.get("display_name") or row["username"],
            "email": row.get("email") or "",
            "source": row.get("source") or "",
            "role": row.get("role") or "member",
            "status": row.get("status") or "active",
            "is_platform_admin": bool(row.get("is_platform_admin")),
            "created_at": float(row.get("created_at") or 0),
            "last_login_at": row.get("last_login_at"),
        }

    @app.get("/api/admin/users")
    def admin_list_users(
        session: dict[str, Any] = Depends(platform_admin_session),
    ) -> dict[str, Any]:
        return {"users": [admin_user_public(row) for row in db.list_users()]}

    @app.put("/api/admin/users/{user_id}")
    def admin_update_user(
        user_id: str,
        body: AdminUserUpdate,
        session: dict[str, Any] = Depends(platform_admin_session),
    ) -> dict[str, Any]:
        target = db.get_user(user_id)
        if target is None:
            raise AppError(404, "USER_NOT_FOUND", "用户不存在。")
        updated = db.update_user_role_status(user_id, body.role, body.status)
        assert updated is not None
        return {"user": admin_user_public(updated)}

    @app.post("/api/admin/users/{user_id}/password-reset")
    def admin_reset_password(
        user_id: str,
        session: dict[str, Any] = Depends(platform_admin_session),
    ) -> dict[str, Any]:
        target = db.get_user(user_id)
        if target is None:
            raise AppError(404, "USER_NOT_FOUND", "用户不存在。")
        password = new_secret(12)
        db.update_local_user_password(user_id, hash_password(password))
        return {"username": target["username"], "password": password}

    @app.post("/api/admin/teams/{team_id}/takeover")
    def admin_takeover_team(
        team_id: str,
        session: dict[str, Any] = Depends(platform_admin_session),
    ) -> dict[str, Any]:
        """Emergency takeover: the platform account becomes a manager of the team."""

        team = db.get_team(team_id)
        if team is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        user_row = require_login_user(session)
        db.ensure_team_owner(team_id, user_row["id"])
        db.update_user_role_status(user_row["id"], "scrum_master")
        row = db.get_team(team_id)
        assert row is not None
        return {"team": team_public(row, session)}

    # -------------------------------------------------------------------- teams
    def ensure_team_name_available(name: str, exclude_id: str | None = None) -> str:
        normalized = normalise_team_key(name)
        existing = db.get_team_by_normalized_name(normalized)
        if existing and existing["id"] != exclude_id:
            raise AppError(
                409,
                "TEAM_NAME_EXISTS",
                f"已存在同名团队「{existing['name']}」，请换一个名称。",
            )
        return normalized

    @app.get("/api/teams")
    def list_teams(session: dict[str, Any] = Depends(current_session)) -> dict[str, Any]:
        ensure_legacy_team()
        user_id = str(session.get("user_id") or "")
        user_row = db.get_user(user_id) if user_id else None
        is_admin = bool(user_row and int(user_row.get("is_platform_admin") or 0))
        if is_admin or session.get("demo"):
            teams = db.list_teams()
        elif is_regular_member(session):
            bound = str(user_row.get("team_id") or "") if user_row else ""
            team = db.get_team(bound) if bound else None
            teams = [team] if team else []
        else:
            # Scrum Masters see only teams they created; isolation between SMs.
            teams = [team for team in db.list_teams() if can_manage_team(team, session)]
        return {"teams": [team_public(team, session) for team in teams]}

    @app.post("/api/my/team")
    def select_my_team(
        body: MemberTeamSelect, session: dict[str, Any] = Depends(current_session)
    ) -> JSONResponse:
        """A regular member binds to one team (single-team membership)."""

        user_row = require_login_user(session)
        if not is_regular_member(session):
            raise AppError(403, "MEMBER_ONLY", "只有成员角色需要选择所属团队。")
        team = db.get_team(body.team_id)
        if team is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        ensure_team_configured_for_viewer(team, session)
        db.set_user_team(user_row["id"], team["id"])
        payload = team_session_payload(team)
        payload["user"] = session.get("user")
        payload["user_id"] = user_row["id"]
        payload["auth_kind"] = "user"
        payload["role"] = "member"
        payload["demo"] = False
        return create_session_response(payload)

    @app.get("/api/team-options")
    def team_options(session: dict[str, Any] = Depends(current_session)) -> dict[str, Any]:
        """Public summary of configured teams so a member can choose which one to join."""

        ensure_legacy_team()
        return {
            "teams": [
                {
                    "id": team["id"],
                    "name": team["name"],
                    "description": team["description"],
                    "has_logo": bool(team.get("logo_mime")),
                    "logo_updated_at": float(team.get("logo_updated_at") or 0),
                }
                for team in db.list_teams()
                if team_has_settings(team)
            ]
        }

    @app.get("/api/teams/resolve")
    def resolve_team(
        request: Request, key: str = Query(min_length=1, max_length=120)
    ) -> dict[str, Any]:
        ensure_legacy_team()
        team = find_team_reference(key)
        if team is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        cookie = optional_cookie_session(request)
        payload = cookie if cookie is not None else {"_shared_viewer": True}
        ensure_team_configured_for_viewer(team, payload)
        return {"team": team_public(team)}

    @app.post("/api/session/team")
    async def switch_team(
        body: TeamSwitch, session: dict[str, Any] = Depends(current_session)
    ) -> JSONResponse:
        if session.get("demo"):
            raise AppError(409, "TEAM_SWITCH_DEMO_UNSUPPORTED", "演示工作区不参与团队切换。")
        user_id = str(session.get("user_id") or "")
        user_row = db.get_user(user_id) if user_id else None
        is_admin = bool(user_row and int(user_row.get("is_platform_admin") or 0))
        if is_regular_member(session):
            raise AppError(403, "TEAM_SWITCH_FORBIDDEN", "成员只能进入自己所属的团队，不能切换团队。")
        team = db.get_team(body.team_id)
        if team is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        if not is_admin and not session.get("demo") and not can_manage_team(team, session):
            raise AppError(403, "TEAM_SWITCH_FORBIDDEN", "只能切换到自己创建的团队。")
        payload = team_session_payload(team)
        payload["user"] = session.get("user")
        payload["demo"] = False
        account_kind = str(session.get("auth_kind") or "pingcode")
        if session.get("user_id"):
            payload["user_id"] = session.get("user_id")
            payload["auth_kind"] = account_kind
        # Rebuilding from the team's sealed credential drops the operator's
        # identity fields. Without re-propagating role/is_platform_admin,
        # session_public falls back to role="member" and a Scrum Master who
        # simply switches teams (or opens /team?view=... afterwards) is shown
        # as a regular member with the management nav and controls removed.
        if user_row is not None:
            payload["role"] = str(user_row.get("role") or "scrum_master")
            payload["is_platform_admin"] = bool(int(user_row.get("is_platform_admin") or 0))
        else:
            payload["role"] = str(session.get("role") or "scrum_master")
            payload["is_platform_admin"] = bool(session.get("is_platform_admin"))
        session_token = str(session.get("token") or "")
        # Per-team credentials stay authoritative when they still work. But if a
        # team's stored PAT is dead (expired/revoked/lost scope), an owner who
        # just logged in with a valid PAT would otherwise be locked out of the
        # data-source page (and out of the form that updates the team token).
        # Probe the stored token and fall back to the owner's session token,
        # healing the stale team credential in place.
        if (
            account_kind != "user"
            and session_token
            and session_token != str(payload.get("token") or "")
            and str(session.get("base_url") or "") == str(team.get("base_url") or "")
            and can_manage_team(team, session)
            and not await team_credential_usable(team)
        ):
            payload["token"] = session_token
            sealed_payload = {
                "token": session_token,
                "base_url": team["base_url"],
                "workspace_key": team["workspace_key"],
                "demo": False,
                "user": session.get("user") if isinstance(session.get("user"), dict) else {},
            }
            sealed = cipher.encrypt(json.dumps(sealed_payload, ensure_ascii=False))
            user = sealed_payload["user"]
            user_id = str(user.get("id") or "")
            user_name = str(user.get("name") or "")
            db.update_team_credentials(team["id"], sealed, user_id, user_name)
            shared = db.get_shared_workspace()
            if shared and shared["workspace_key"] == team["workspace_key"]:
                db.save_shared_workspace(
                    team["workspace_key"], team["base_url"], sealed, user_id, user_name
                )
        return create_session_response(payload)

    async def team_credential_usable(team: dict[str, Any]) -> bool:
        """True unless PingCode rejects the team's stored PAT with 401/403."""

        try:
            stored_payload = team_session_payload(team)
            async with new_client(stored_payload) as probe:
                check = getattr(probe, "check_read", None)
                if check is not None:
                    await check("/v2/pjm/projects")
                    await check("/v2/ship/products")
                else:
                    await probe.list_projects()
            return True
        except UpstreamError as exc:
            return exc.status_code not in (401, 403)
        except Exception:
            return True

    @app.post("/api/teams")
    async def create_team(
        body: TeamCreate, session: dict[str, Any] = Depends(current_session)
    ) -> JSONResponse:
        if session.get("demo"):
            raise AppError(409, "TEAM_CREATE_DEMO_UNSUPPORTED", "演示工作区不支持创建团队。")
        normalized = ensure_team_name_available(body.name)
        auth_kind = str(session.get("auth_kind") or "pingcode")
        user_row = (
            db.get_user(str(session.get("user_id"))) if session.get("user_id") else None
        )
        role = str(user_row.get("role") or "member") if user_row else "member"
        is_platform_admin = bool(user_row and int(user_row.get("is_platform_admin") or 0))
        if (
            auth_kind == "user"
            and role != "scrum_master"
            and not is_platform_admin
        ):
            raise AppError(
                403,
                "TEAM_CREATE_FORBIDDEN",
                "成员角色不能创建团队；如需管理团队，请注册 Scrum Master 账号。",
            )
        token = body.token.strip()
        expires = body.token_expires_at.strip()
        source_token_id = ""
        if not token and session.get("user_id"):
            # Prefer the operator's active vault token (the "bind once, use
            # everywhere" model); fall back to legacy session tokens.
            active = db.get_active_user_token(str(session["user_id"]))
            if active is not None:
                try:
                    vault = json.loads(cipher.decrypt(active["token_sealed"]))
                except (AppError, json.JSONDecodeError, TypeError):
                    vault = {}
                token = str(vault.get("token") or "")
                if token:
                    expires = str(active.get("expires_at") or "")
                    source_token_id = active["id"]
                    if str(vault.get("base_url") or ""):
                        session = {**session, "base_url": vault["base_url"]}
        if not token and auth_kind != "user":
            token = str(session.get("token") or "")
        if not token and auth_kind == "user":
            raise AppError(
                422,
                "TEAM_TOKEN_REQUIRED",
                "创建团队需要 PingCode 个人访问令牌：请先在「账号与令牌」页绑定生效令牌（绑定一次，"
                "之后建团队自动使用），或在下方直接粘贴令牌。",
            )
        team_id = uuid.uuid4().hex[:12]
        workspace_key = f"team:{team_id}"
        db.ensure_workspace(workspace_key)
        user = session.get("user") if isinstance(session.get("user"), dict) else {}
        # The token resolved above (vault active token, pasted token, or the
        # legacy PingCode session token) becomes this team's own credential.
        initial_token = token
        sealed_payload = {
            "token": initial_token,
            "base_url": str(session.get("base_url") or default_base_url()),
            "workspace_key": workspace_key,
            "demo": False,
            "user": user,
        }
        # A token pasted at creation time is validated up front so the team is
        # never created with a dead credential; the login token of a PingCode
        # session was already validated during login and only needs probing.
        permission_checks: list[dict[str, Any]] = []
        if token and source_token_id == "":
            # A pasted token is validated up front; vault tokens were already
            # validated when bound.
            await fetch_catalog(sealed_payload)
            async with new_client(sealed_payload) as client:
                permission_checks = await probe_token_permissions(client)
        elif token:
            async with new_client(sealed_payload) as client:
                permission_checks = await probe_token_permissions(client)
        sealed = cipher.encrypt(json.dumps(sealed_payload, ensure_ascii=False))
        db.create_team(
            team_id,
            body.name,
            normalized,
            body.description,
            workspace_key,
            sealed_payload["base_url"],
            sealed,
            str(user.get("id") or ""),
            str(user.get("name") or ""),
            source_token_id,
        )
        if session.get("user_id"):
            db.ensure_team_owner(team_id, str(session["user_id"]))
        if token:
            db.save_team_token_meta(
                team_id,
                expires if (token != str(session.get("token") or "")) else "",
                confirmed_permission_labels(permission_checks),
            )
        payload = {**sealed_payload, "active_team_id": team_id}
        if session.get("user_id"):
            payload["user_id"] = session.get("user_id")
            payload["auth_kind"] = auth_kind
            payload["role"] = role
            payload["is_platform_admin"] = is_platform_admin
        return create_session_response(payload)

    @app.put("/api/teams/{team_id}")
    def update_team(
        team_id: str,
        body: TeamCreate,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        existing = db.get_team(team_id)
        if existing is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        ensure_team_owner(session, existing)
        normalized = ensure_team_name_available(body.name, exclude_id=team_id)
        db.update_team(team_id, body.name, normalized, body.description)
        row = db.get_team(team_id)
        assert row is not None
        return {"team": team_public(row, session)}

    @app.put("/api/teams/{team_id}/credential")
    async def update_team_credential(
        team_id: str,
        body: TeamCredentialUpdate,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        """Replace only one team's PAT after validating its own API access."""

        if session.get("demo"):
            raise AppError(409, "TEAM_CREDENTIAL_DEMO_UNSUPPORTED", "演示工作区不支持更新团队令牌。")
        team = db.get_team(team_id)
        if team is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        ensure_team_owner(session, team)
        base_url = normalize_base_url(str(team["base_url"]))
        token = body.token.strip()
        # The operator is already authenticated and authorized as the platform
        # Scrum Master. The replacement PAT is only a data credential for this
        # team, so it needs project/product read scopes and does not need the
        # separate PingCode identity scope used by /v2/myself.
        session_user = session.get("user") if isinstance(session.get("user"), dict) else {}
        user = {
            "id": str(session_user.get("id") or ""),
            "name": str(session_user.get("name") or "PingCode 用户"),
            "username": str(session_user.get("username") or ""),
            "email": session_user.get("email") if isinstance(session_user.get("email"), str) else None,
        }
        payload = {
            "token": token,
            "base_url": base_url,
            "workspace_key": team["workspace_key"],
            "demo": False,
            "user": user,
        }
        # Validate the same catalog permissions the team needs before replacing
        # its credential. A failed request leaves the previous token untouched.
        await fetch_catalog(payload)
        async with new_client(payload) as client:
            permission_checks = await probe_token_permissions(client)
        sealed = cipher.encrypt(json.dumps(payload, ensure_ascii=False))
        user_id = str(user.get("id") or "")
        user_name = str(user.get("name") or "")
        if not db.update_team_credentials(team_id, sealed, user_id, user_name):
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        db.save_team_token_meta(
            team_id,
            body.token_expires_at,
            confirmed_permission_labels(permission_checks),
        )
        shared = db.get_shared_workspace()
        if shared and shared["workspace_key"] == team["workspace_key"]:
            # Keep the legacy shared-workspace fallback in sync with the default
            # team, without touching any other team's credential.
            db.save_shared_workspace(
                team["workspace_key"],
                base_url,
                sealed,
                user_id,
                user_name,
            )
        row = db.get_team(team_id)
        assert row is not None
        return {"team": team_public(row, session)}

    @app.delete("/api/teams/{team_id}")
    def delete_team(
        team_id: str, session: dict[str, Any] = Depends(current_session)
    ) -> dict[str, Any]:
        existing = db.get_team(team_id)
        if existing is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        ensure_team_owner(session, existing)
        if not db.delete_team(team_id):
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        return {"ok": True}

    LOGO_DATA_URL_RE = re.compile(
        r"^data:image/(png|jpeg|webp|svg\+xml);base64,([A-Za-z0-9+/=\s]+)$"
    )
    MAX_TEAM_LOGO_BYTES = 512 * 1024

    def decode_logo_data_url(value: str) -> tuple[str, bytes]:
        match = LOGO_DATA_URL_RE.fullmatch(value.strip())
        if not match:
            raise AppError(
                422,
                "INVALID_TEAM_LOGO",
                "团队 Logo 需为 PNG / JPEG / WebP / SVG 的 base64 data URL。",
            )
        subtype = match.group(1)
        try:
            blob = base64.b64decode(match.group(2), validate=False)
        except Exception as exc:  # noqa: BLE001 - binascii.Error / ValueError
            raise AppError(422, "INVALID_TEAM_LOGO", "团队 Logo 数据无法解析。") from exc
        if not blob or len(blob) > MAX_TEAM_LOGO_BYTES:
            raise AppError(422, "INVALID_TEAM_LOGO", "团队 Logo 大小需在 1B–512KB 之间。")
        looks_right = (
            (subtype == "png" and blob.startswith(b"\x89PNG\r\n\x1a\n"))
            or (subtype == "jpeg" and blob.startswith(b"\xff\xd8"))
            or (subtype == "webp" and blob[:4] == b"RIFF" and blob[8:12] == b"WEBP")
            or (subtype == "svg+xml" and b"<svg" in blob[:4000])
        )
        if not looks_right:
            raise AppError(422, "INVALID_TEAM_LOGO", "团队 Logo 文件内容与声明的类型不符。")
        return f"image/{subtype}", blob

    @app.get("/api/teams/{team_id}/logo")
    def get_team_logo(team_id: str) -> Response:
        logo = db.get_team_logo(team_id)
        if logo is None:
            raise AppError(404, "TEAM_LOGO_NOT_FOUND", "该团队尚未设置 Logo。")
        mime, blob = logo
        return Response(
            content=blob,
            media_type=mime,
            headers={"Cache-Control": "no-cache"},
        )

    @app.put("/api/teams/{team_id}/logo")
    def put_team_logo(
        team_id: str,
        body: TeamLogoUpdate,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        """Upload (or clear) the team logo. Only the team's owning SM may change it."""

        team = db.get_team(team_id)
        if team is None:
            raise AppError(404, "TEAM_NOT_FOUND", "团队不存在或已被删除。")
        ensure_team_owner(session, team)
        if body.logo is None or not body.logo.strip():
            db.clear_team_logo(team_id)
        else:
            mime, blob = decode_logo_data_url(body.logo)
            db.set_team_logo(team_id, mime, blob)
        row = db.get_team(team_id)
        assert row is not None
        return {"team": team_public(row, session)}

    @app.delete("/api/session")
    def logout(
        request: Request, session: dict[str, Any] = Depends(current_session)
    ) -> JSONResponse:
        raw = request.cookies.get(COOKIE_NAME)
        if raw:
            db.delete_session(hash_secret(raw))
        response = JSONResponse({"ok": True})
        clear_session_cookie(response)
        return response

    # -------------------------------------------------------------------- catalog
    def normalize_project(raw: dict[str, Any], types: list[dict[str, Any]]) -> dict[str, Any]:
        clean_types = [
            {
                "id": str(item.get("id") or ""),
                "name": str(item.get("name") or "未命名类型"),
                "group": str(item.get("group") or ""),
            }
            for item in types
            if isinstance(item, dict) and item.get("id")
        ]
        return {
            "id": str(raw.get("id") or ""),
            "name": str(raw.get("name") or "未命名项目"),
            "identifier": str(raw.get("identifier") or ""),
            "color": str(raw.get("color") or "#6D7F76"),
            "template_type": str(raw.get("template_type") or ""),
            "is_archived": int(raw.get("is_archived") or 0),
            "is_deleted": int(raw.get("is_deleted") or 0),
            "types": clean_types,
        }

    def normalize_ship_product(raw: dict[str, Any]) -> dict[str, Any]:
        return {
            "id": str(raw.get("id") or ""),
            "name": str(raw.get("name") or "未命名产品"),
            "identifier": str(raw.get("identifier") or ""),
            "description": str(raw.get("description") or ""),
            "color": str(raw.get("color") or "#3F6FA6"),
            "is_archived": int(raw.get("is_archived") or 0),
            "is_deleted": int(raw.get("is_deleted") or 0),
        }

    async def fetch_catalog(
        session: dict[str, Any],
    ) -> tuple[list[dict[str, Any]], list[dict[str, Any]], float]:
        client = new_client(session)
        async with client:
            raw_projects = await client.list_projects()
            raw_projects = [
                item for item in raw_projects if isinstance(item, dict) and item.get("id")
            ]
            raw_products = await client.get_all("/v2/ship/products")
            raw_products = [
                item for item in raw_products if isinstance(item, dict) and item.get("id")
            ]
            semaphore = asyncio.Semaphore(4)

            async def load_types(project_id: str) -> list[dict[str, Any]]:
                async with semaphore:
                    return await client.list_workitem_types(project_id)

            ids = [str(item["id"]) for item in raw_projects]
            results = await asyncio.gather(
                *(load_types(project_id) for project_id in ids),
                return_exceptions=True,
            )
        projects: list[dict[str, Any]] = []
        for raw, result in zip(raw_projects, results):
            if isinstance(result, BaseException):
                if isinstance(result, (AppError, UpstreamError)):
                    raise result
                raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "读取工作项类型失败。") from result
            projects.append(normalize_project(raw, result if isinstance(result, list) else []))
        products = [normalize_ship_product(item) for item in raw_products]
        now = time.time()
        db.save_catalog(session["workspace_key"], projects, now)
        db.save_ship_products(session["workspace_key"], products, now)
        return projects, products, now

    @app.get("/api/catalog")
    async def get_catalog(
        refresh: bool = False, session: dict[str, Any] = Depends(current_session)
    ) -> dict[str, Any]:
        workspace_key = session["workspace_key"]
        ensure_team_configured_for_viewer(db.get_team_by_workspace(workspace_key), session)
        db.ensure_workspace(workspace_key)
        cached = db.get_catalog(workspace_key)
        cached_products = db.get_ship_products(workspace_key)
        meta = db.workspace_meta(workspace_key)
        fetched_at = meta.get("catalog_synced_at")
        source = "cache"
        if session.get("demo"):
            source = "demo"
        else:
            cache_fresh = bool(
                fetched_at
                and time.time() - float(fetched_at) < settings.catalog_cache_seconds
            )
            if refresh or not cached or not cached_products or not cache_fresh:
                cached, cached_products, fetched_at = await fetch_catalog(session)
                source = "remote"
        projects = [_project_public(project) for project in cached]
        projects.sort(
            key=lambda project: (
                0 if project["template_type"] == "scrum" else 1,
                project["name"],
            )
        )
        saved_settings = db.get_settings(workspace_key)
        if saved_settings is not None:
            # Return newly added planning standards with their defaults even for
            # workspaces saved before those fields existed.
            try:
                saved_settings = WorkspaceSettings.model_validate(saved_settings).model_dump()
            except ValidationError:
                pass
        return {
            "projects": projects,
            "products": cached_products,
            "settings": saved_settings,
            "source": source,
            "fetched_at": fetched_at,
        }

    # ------------------------------------------------------------------- settings
    def validate_settings(
        cfg: WorkspaceSettings,
        catalog: list[dict[str, Any]],
        ship_products: list[dict[str, Any]],
    ) -> None:
        projects = {project["id"]: project for project in catalog}
        if cfg.product_id:
            if cfg.product_id not in {product["id"] for product in ship_products}:
                raise AppError(
                    400,
                    "INVALID_SETTINGS",
                    "所选产品不在当前产品管理目录中，请刷新目录后重试。",
                )
        if cfg.parent_project_id not in projects:
            raise AppError(400, "INVALID_SETTINGS", "所选父项目不在当前项目目录中，请刷新目录后重试。")
        parent = projects[cfg.parent_project_id]
        parent_types = {item["id"] for item in parent.get("types", [])}
        missing_req = [] if cfg.product_id else [
            item for item in cfg.requirement_type_ids if item not in parent_types
        ]
        missing_feat = [item for item in cfg.feature_type_ids if item not in parent_types]
        if missing_req or missing_feat:
            raise AppError(
                400,
                "INVALID_SETTINGS",
                "研发项目的特性类型映射引用了不存在的类型，请重新选择特性类型。",
            )
        for child in cfg.child_projects:
            if child.project_id not in projects:
                raise AppError(
                    400,
                    "INVALID_SETTINGS",
                    f"交付项目 {child.project_id} 不在当前项目目录中，请刷新目录后重试。",
                )
            types = {item["id"] for item in projects[child.project_id].get("types", [])}
            if any(item not in types for item in child.story_type_ids) or any(
                item not in types for item in child.task_type_ids
            ):
                raise AppError(
                    400,
                    "INVALID_SETTINGS",
                    f"交付项目「{projects[child.project_id]['name']}」的角色映射引用了不存在的类型。",
                )

    @app.put("/api/settings")
    def put_settings(
        body: WorkspaceSettings,
        session: dict[str, Any] = Depends(workspace_owner_session),
    ) -> dict[str, Any]:
        workspace_key = session["workspace_key"]
        catalog = db.get_catalog(workspace_key)
        if not catalog:
            raise AppError(409, "CATALOG_REQUIRED", "请先刷新 PingCode 项目与工作项类型目录。")
        validate_settings(body, catalog, db.get_ship_products(workspace_key))
        db.save_settings(workspace_key, body.model_dump())
        return {
            "settings": body.model_dump(),
            "workspace": db.workspace_meta(workspace_key),
        }

    # ----------------------------------------------------------------------- sync
    async def sync_workspace(
        session: dict[str, Any],
        report: Callable[[str, int], None] | None = None,
    ) -> dict[str, Any]:
        def progress(phase: str, percent: int) -> None:
            if report is not None:
                report(phase, percent)

        workspace_key = session["workspace_key"]
        progress("正在准备刷新任务", 2)
        raw_settings = db.get_settings(workspace_key)
        if not raw_settings:
            raise AppError(409, "SETTINGS_REQUIRED", "请先完成当前团队的任务管理关系配置，再同步 PingCode 数据。")
        try:
            cfg = WorkspaceSettings.model_validate(raw_settings)
        except ValidationError as exc:
            raise AppError(409, "INVALID_SETTINGS", "团队配置已失效，请前往数据源设置重新保存。") from exc
        project_ids = [cfg.parent_project_id, *[child.project_id for child in cfg.child_projects]]
        started = time.perf_counter()
        if session.get("demo"):
            cached = db.list_workitems(workspace_key, project_ids)
            now = time.time()
            ship_data = (
                db.get_ship_data(workspace_key, cfg.product_id)
                if cfg.product_id
                else {"ideas": [], "tickets": [], "relations": []}
            )
            progress("正在写入演示缓存", 60)
            db.commit_refresh_snapshot(
                workspace_key,
                project_ids,
                cached,
                cfg.product_id,
                ship_data["tickets"],
                ship_data["ideas"],
                ship_data["relations"],
                now,
                workitem_relations=[],
            )
            progress("同步完成", 100)
            return {
                "synced_at": now,
                "projects": len(project_ids),
                "items": len(cached),
                "ideas": len(ship_data["ideas"]),
                "tickets": len(ship_data["tickets"]),
                "duration_ms": int((time.perf_counter() - started) * 1000),
                "demo": True,
            }

        catalog_by_id = {project["id"]: project for project in db.get_catalog(workspace_key)}
        total_units = len(project_ids) + (1 if cfg.product_id else 0)
        completed_projects = 0
        ship_completed = not bool(cfg.product_id)

        def report_units() -> None:
            completed = completed_projects + (1 if cfg.product_id and ship_completed else 0)
            percent = 5 + int(80 * completed / max(total_units, 1))
            progress(f"正在同步 PingCode 数据（{completed}/{total_units}）", percent)

        report_units()
        client = new_client(session)
        async with client:
            semaphore = asyncio.Semaphore(3)

            async def load_project(
                project_id: str,
            ) -> tuple[str, list[dict[str, Any]], list[dict[str, Any]]]:
                async with semaphore:
                    try:
                        workitems, sprints = await asyncio.gather(
                            client.list_workitems(project_id),
                            client.list_sprints(project_id),
                        )
                        return project_id, workitems, sprints
                    finally:
                        nonlocal completed_projects
                        completed_projects += 1
                        report_units()

            async def load_ship() -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[dict[str, Any]]]:
                nonlocal ship_completed
                try:
                    assert cfg.product_id
                    progress("正在同步产品需求、来源工单与关联", 80)
                    tickets_result, ideas_result = await asyncio.gather(
                        client.get_all("/v2/ship/tickets", {"product_id": cfg.product_id}),
                        client.get_all("/v2/ship/ideas", {"product_id": cfg.product_id}),
                        return_exceptions=True,
                    )
                    for result in (tickets_result, ideas_result):
                        if isinstance(result, BaseException):
                            if isinstance(result, (AppError, UpstreamError)):
                                raise result
                            raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "读取产品管理工单/需求失败。") from result
                    tickets = tickets_result if isinstance(tickets_result, list) else []
                    ideas = ideas_result if isinstance(ideas_result, list) else []
                    relation_semaphore = asyncio.Semaphore(5)

                    async def load_idea_relations(idea_id: str) -> list[Any]:
                        async with relation_semaphore:
                            return await asyncio.gather(
                                client.get_all(
                                    "/v2/relations",
                                    {
                                        "principal_type": "idea",
                                        "principal_id": idea_id,
                                        "target_type": "ticket",
                                    },
                                ),
                                client.get_all(
                                    "/v2/relations",
                                    {
                                        "principal_type": "idea",
                                        "principal_id": idea_id,
                                        "target_type": "workitem",
                                    },
                                ),
                                return_exceptions=True,
                            )

                    relation_results = await asyncio.gather(
                        *(
                            load_idea_relations(str(idea["id"]))
                            for idea in ideas
                            if isinstance(idea, dict) and idea.get("id")
                        ),
                        return_exceptions=True,
                    )
                    relations_by_id: dict[str, dict[str, Any]] = {}
                    for result in relation_results:
                        if isinstance(result, BaseException):
                            if isinstance(result, (AppError, UpstreamError)):
                                raise result
                            raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "读取产品需求关联失败。") from result
                        for relation_result in result:
                            if isinstance(relation_result, BaseException):
                                if isinstance(relation_result, (AppError, UpstreamError)):
                                    raise relation_result
                                raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "读取产品需求关联失败。") from relation_result
                            for raw_relation in relation_result:
                                if isinstance(raw_relation, dict):
                                    normalised = _normalise_relation(raw_relation)
                                    if normalised:
                                        relations_by_id[normalised["relation_id"]] = normalised
                    return tickets, ideas, list(relations_by_id.values())
                finally:
                    ship_completed = True
                    report_units()

            tasks: list[Any] = [load_project(project_id) for project_id in project_ids]
            if cfg.product_id:
                tasks.append(load_ship())
            all_results = await asyncio.gather(
                *tasks,
                return_exceptions=True,
            )
            project_results = all_results[: len(project_ids)]
            ship_result = all_results[-1] if cfg.product_id else None

        if cfg.product_id and isinstance(ship_result, BaseException):
            if isinstance(ship_result, (AppError, UpstreamError)):
                raise ship_result
            raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "同步产品管理数据失败。") from ship_result
        ship_tickets: list[dict[str, Any]] = []
        ship_ideas: list[dict[str, Any]] = []
        ship_relations: list[dict[str, Any]] = []
        if cfg.product_id and isinstance(ship_result, tuple):
            ship_tickets, ship_ideas, ship_relations = ship_result

        progress("正在校验与整理数据", 88)
        items_by_id: dict[str, dict[str, Any]] = {}
        sprint_rows: list[dict[str, Any]] = []
        for project_id, result in zip(project_ids, project_results):
            if isinstance(result, BaseException):
                if isinstance(result, (AppError, UpstreamError)):
                    raise result
                raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "同步工作项失败。") from result
            _, loaded, project_sprints = result
            catalog_project = catalog_by_id.get(project_id, {})
            for item in loaded:
                if not isinstance(item, dict) or not item.get("id"):
                    continue
                project_value = item.get("project")
                if not isinstance(project_value, dict) or not project_value.get("id"):
                    item = {
                        **item,
                        "project": {
                            "id": project_id,
                            "name": catalog_project.get("name") or project_id,
                            "identifier": catalog_project.get("identifier") or "",
                        },
                    }
                else:
                    # Guard against a misbehaving endpoint returning another project.
                    item["project"] = {**project_value, "id": str(project_value["id"])}
                items_by_id[str(item["id"])] = item
            for sprint in project_sprints:
                if not isinstance(sprint, dict) or not sprint.get("id"):
                    continue
                sprint_rows.append(
                    {
                        "project_id": project_id,
                        "sprint_id": str(sprint["id"]),
                        "payload": sprint,
                    }
                )
        workitem_relations: list[dict[str, Any]] = []
        if cfg.delivery_mode == "relation":
            progress("正在读取特性关联", 90)
            feature_items = [
                item
                for item in items_by_id.values()
                if resolve_role(cfg, item) == "feature"
            ]
            delivery_project_ids = {child.project_id for child in cfg.child_projects}
            relation_semaphore = asyncio.Semaphore(5)
            relation_client = new_client(session)

            async def load_feature_relations(
                feature_id: str,
            ) -> tuple[str, list[dict[str, Any]]]:
                async with relation_semaphore:
                    return feature_id, await relation_client.list_workitem_relations(feature_id)

            async with relation_client:
                relation_results = await asyncio.gather(
                    *(
                        load_feature_relations(str(item["id"]))
                        for item in feature_items
                    ),
                    return_exceptions=True,
                )
            relations_by_id: dict[str, dict[str, Any]] = {}
            for result in relation_results:
                if isinstance(result, BaseException):
                    if isinstance(result, (AppError, UpstreamError)):
                        raise result
                    raise UpstreamError(
                        502, "PINGCODE_BAD_RESPONSE", "读取特性关联失败。"
                    ) from result
                feature_id, raw_relations = result
                for relation in raw_relations:
                    if not isinstance(relation, dict):
                        continue
                    target = (
                        relation.get("target_work_item")
                        if isinstance(relation.get("target_work_item"), dict)
                        else {}
                    )
                    target_id = str(
                        target.get("id")
                        or relation.get("target_work_item_id")
                        or relation.get("target_id")
                        or ""
                    )
                    target_item = items_by_id.get(target_id)
                    if target_item is None or resolve_role(cfg, target_item) != "story":
                        continue
                    target_project = (
                        target_item.get("project")
                        if isinstance(target_item.get("project"), dict)
                        else {}
                    )
                    if str(target_project.get("id") or "") not in delivery_project_ids:
                        continue
                    relation_type = str(relation.get("relation_type") or "relate")
                    relation_id = str(
                        relation.get("id")
                        or f"{feature_id}:{target_id}:{relation_type}"
                    )
                    relations_by_id[relation_id] = {
                        "relation_id": relation_id,
                        "source_id": feature_id,
                        "target_id": target_id,
                        "relation_type": relation_type,
                    }
            workitem_relations = list(relations_by_id.values())
        now = time.time()
        progress("正在写入本地缓存", 94)
        db.commit_refresh_snapshot(
            workspace_key,
            project_ids,
            list(items_by_id.values()),
            cfg.product_id,
            ship_tickets,
            ship_ideas,
            ship_relations,
            now,
            workitem_relations=workitem_relations,
            sprints=sprint_rows,
        )
        progress("同步完成", 100)
        return {
            "synced_at": now,
            "projects": len(project_ids),
            "items": len(items_by_id),
            "ideas": len(ship_ideas),
            "tickets": len(ship_tickets),
            "duration_ms": int((time.perf_counter() - started) * 1000),
            "demo": False,
        }

    async def start_refresh_job(
        session: dict[str, Any],
    ) -> tuple[SyncJob, bool]:
        workspace_key = session["workspace_key"]
        user = session.get("user") if isinstance(session.get("user"), dict) else {}
        started_by = str(user.get("name") or user.get("username") or "未知用户")

        async def runner(job: SyncJob) -> dict[str, Any]:
            # The whole load happens before the single atomic DB commit.
            return await sync_workspace(session, job.report)

        return await app.state.refresh_jobs.trigger(workspace_key, started_by, runner)

    @app.post("/api/sync/jobs")
    async def start_sync_job(
        session: dict[str, Any] = Depends(workspace_owner_session),
    ) -> dict[str, Any]:
        """Start the single refresh slot, or join the job already running."""
        job, reused = await start_refresh_job(session)
        return {"job": job.public(), "reused": reused}

    @app.get("/api/sync/status")
    async def sync_status(
        session: dict[str, Any] = Depends(viewer_session),
    ) -> dict[str, Any]:
        """Lightweight polling endpoint used by every open frontend."""
        return app.state.refresh_jobs.status(session["workspace_key"])

    @app.post("/api/sync")
    async def sync(session: dict[str, Any] = Depends(workspace_owner_session)) -> dict[str, Any]:
        """Backward-compatible blocking sync; it waits on the same single job."""
        job, _ = await start_refresh_job(session)
        await RefreshJobManager.wait(job)
        if job.status == "succeeded" and job.result is not None:
            return job.result
        error = job.error or {}
        raise AppError(
            int(error.get("status") or 502),
            str(error.get("code") or "REFRESH_FAILED"),
            str(error.get("message") or "刷新数据失败，请稍后重试。"),
        )

    # ---------------------------------------------------------------------- board
    def workspace_context(
        session: dict[str, Any],
    ) -> tuple[WorkspaceSettings, list[dict[str, Any]], dict[str, Any]]:
        workspace_key = session["workspace_key"]
        meta = db.workspace_meta(workspace_key)
        raw_settings = db.get_settings(workspace_key)
        if not raw_settings:
            raise AppError(409, "SETTINGS_REQUIRED", "请先完成当前团队的任务管理关系配置。")
        if not meta.get("synced_at"):
            raise AppError(409, "SYNC_REQUIRED", "当前团队尚未同步 PingCode 数据，请 Scrum Master 登录后完成首次同步。")
        try:
            cfg = WorkspaceSettings.model_validate(raw_settings)
        except ValidationError as exc:
            raise AppError(409, "INVALID_SETTINGS", "团队配置已失效，请重新保存。") from exc
        project_ids = [cfg.parent_project_id, *[child.project_id for child in cfg.child_projects]]
        items = db.list_workitems(workspace_key, project_ids)
        return cfg, items, meta

    def board_for_session(
        session: dict[str, Any], view: str, period: str | None
    ) -> dict[str, Any]:
        cfg, items, meta = workspace_context(session)
        workspace_key = session["workspace_key"]
        can_manage = can_manage_workspace(session)
        stored_periods = db.get_team_periods(workspace_key)
        quarter_period = stored_periods.get("quarter") or None
        sprint_period = stored_periods.get("sprint") or None
        if not can_manage:
            forced = quarter_period if view == "quarter" else sprint_period
            if forced:
                period = forced
        links = db.list_links(workspace_key)
        workitem_relations = (
            db.list_workitem_relations(workspace_key)
            if cfg.delivery_mode == "relation"
            else []
        )
        project_sprints = db.list_sprints(workspace_key)
        ship_kwargs: dict[str, Any] = {}
        if cfg.product_id:
            ship_data = db.get_ship_data(workspace_key, cfg.product_id)
            ship_kwargs = {
                "ship_ideas": ship_data["ideas"],
                "ship_tickets": ship_data["tickets"],
                "ship_relations": ship_data["relations"],
            }
        try:
            board = build_board(
                items,
                links,
                cfg,
                view,
                period,
                timezone_name=settings.plan_timezone,
                today=getattr(app.state, "today_override", None),
                synced_at=meta.get("synced_at"),
                workitem_relations=workitem_relations,
                project_sprints=project_sprints,
                prefer_planned_quarter=not bool(session.get("demo")),
                member_leaves=db.list_member_leaves(workspace_key),
                **ship_kwargs,
            )
        except ValidationError as exc:
            raise AppError(409, "INVALID_SETTINGS", "团队配置已失效，请重新保存。") from exc
        board["team_periods"] = {
            "quarter": quarter_period,
            "sprint": sprint_period,
            "locked": not can_manage,
        }
        return board

    @app.get("/api/board")
    def get_board(
        view: str = "quarter",
        period: str | None = None,
        session: dict[str, Any] = Depends(viewer_session),
    ) -> dict[str, Any]:
        return board_for_session(session, view, period)

    # ------------------------------------------------------------------ whiteboard
    def current_plan_day() -> date:
        override = getattr(app.state, "today_override", None)
        if isinstance(override, datetime):
            return override.date()
        if isinstance(override, date):
            return override
        return datetime.now(ZoneInfo(settings.plan_timezone)).date()

    def default_team_quarter(session: dict[str, Any]) -> str:
        workspace_key = str(session.get("workspace_key") or "")
        stored = db.get_team_periods(workspace_key).get("quarter")
        if stored:
            return stored
        today = current_plan_day()
        return quarter_id(today) if session.get("demo") else preferred_quarter_id(today)

    def validate_quarter(value: str | None) -> str | None:
        if value is None or value == "":
            return None
        text = str(value).strip()
        if not QUARTER_PERIOD_RE.fullmatch(text):
            raise AppError(422, "INVALID_PERIOD", "季度格式应为 YYYY-Q1 到 YYYY-Q4。")
        return text

    def session_user_id(session: dict[str, Any]) -> str:
        if session.get("_shared_viewer"):
            return ""
        user = session.get("user") if isinstance(session.get("user"), dict) else {}
        return str(user.get("id") or "")

    def session_user_name(session: dict[str, Any]) -> str:
        user = session.get("user") if isinstance(session.get("user"), dict) else {}
        return str(user.get("name") or "")

    def whiteboard_doc_public(doc: dict[str, Any], viewer_user_id: str) -> dict[str, Any]:
        return {
            "id": doc["id"],
            "kind": doc["kind"],
            "quarter": doc["quarter"],
            "owner_id": doc["owner_id"],
            "owner_name": doc["owner_name"],
            "shared": bool(doc.get("shared")),
            "title": doc["title"],
            "scene": doc["scene"],
            "version": doc["version"],
            "created_at": doc["created_at"],
            "updated_at": doc["updated_at"],
            "updated_by_id": doc["updated_by_id"],
            "updated_by_name": doc["updated_by_name"],
            "locked_by_id": doc.get("locked_by_id") or "",
            "locked_by_name": doc.get("locked_by_name") or "",
            "locked_at": float(doc.get("locked_at") or 0),
            "is_owner": bool(viewer_user_id) and doc["owner_id"] == viewer_user_id,
        }

    def personal_doc_visible(doc: dict[str, Any], user_id: str) -> bool:
        if doc["kind"] == "team":
            return True
        if not user_id:
            return False
        return doc["owner_id"] == user_id or bool(doc.get("shared"))

    def validate_whiteboard_scene(body: WhiteboardSave) -> dict[str, Any]:
        scene = body.scene
        elements = scene.get("elements")
        if not isinstance(elements, list) or len(elements) > 15_000:
            raise AppError(
                422,
                "INVALID_WHITEBOARD",
                "白板场景格式不合法或元素数量超过上限。",
            )
        size = len(
            json.dumps(scene, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        )
        if size > 16_000_000:
            raise AppError(
                413,
                "WHITEBOARD_TOO_LARGE",
                "白板内容过大（上限约 16 MB），请减少嵌入图片后重试。",
            )
        return scene

    def ensure_whiteboard_csrf(request: Request, session: dict[str, Any]) -> None:
        if session.get("_shared_viewer"):
            return
        supplied = request.headers.get("x-csrf-token", "")
        expected = str(session.get("csrf") or "")
        if not expected or not hmac.compare_digest(supplied, expected):
            raise AppError(403, "CSRF_INVALID", "请求校验失败，请刷新页面后重试。")

    def ensure_whiteboard_unlocked(doc: dict[str, Any]) -> None:
        if doc.get("locked_by_id"):
            raise AppError(
                423,
                "WHITEBOARD_LOCKED",
                f"白板已被「{doc.get('locked_by_name') or '其他用户'}」锁定，当前全员只读；请让锁定人解锁后再编辑。",
            )

    def ensure_doc_visible(doc: dict[str, Any] | None, session: dict[str, Any]) -> dict[str, Any]:
        if doc is None or doc["workspace_key"] != session["workspace_key"]:
            raise AppError(404, "WHITEBOARD_NOT_FOUND", "白板不存在或已被删除。")
        if not personal_doc_visible(doc, session_user_id(session)):
            raise AppError(403, "WHITEBOARD_FORBIDDEN", "没有访问这张白板的权限。")
        return doc

    @app.get("/api/whiteboard")
    def get_whiteboard(
        quarter: str | None = None,
        session: dict[str, Any] = Depends(whiteboard_view_session),
    ) -> dict[str, Any]:
        """Team shared whiteboard for one quarter (default: team current quarter)."""
        target = validate_quarter(quarter) or default_team_quarter(session)
        doc = db.find_team_whiteboard(session["workspace_key"], target)
        if doc is None:
            return {"board": None}
        return {"board": whiteboard_doc_public(doc, session_user_id(session))}

    @app.put("/api/whiteboard")
    async def put_whiteboard(
        body: WhiteboardSave,
        session: dict[str, Any] = Depends(whiteboard_editor_session),
    ) -> dict[str, Any]:
        """Save the team's quarter whiteboard; creates it on the first save."""
        workspace_key = session["workspace_key"]
        target = validate_quarter(body.quarter) or default_team_quarter(session)
        scene = validate_whiteboard_scene(body)
        user_id = session_user_id(session)
        user_name = session_user_name(session) or "访客"
        existing = db.find_team_whiteboard(workspace_key, target)
        if existing is not None:
            ensure_whiteboard_unlocked(existing)
        if existing is None:
            if int(body.base_version) != 0:
                raise AppError(
                    409,
                    "WHITEBOARD_VERSION_CONFLICT",
                    "白板已被其他用户更新。为避免覆盖对方修改，请先重新加载最新版本。",
                )
            doc = db.create_whiteboard_doc(
                f"team-{uuid.uuid4().hex[:12]}",
                workspace_key,
                "team",
                target,
                "",
                "",
                False,
                body.title,
                scene,
                user_id,
                user_name,
            )
            await app.state.whiteboard_hub.broadcast(
                f"team:{workspace_key}:{target}",
                {
                    "type": "saved",
                    "doc_id": doc["id"],
                    "version": doc["version"],
                    "title": doc["title"],
                    "updated_at": doc["updated_at"],
                    "updated_by_name": doc["updated_by_name"],
                },
            )
            return {"board": whiteboard_doc_public(doc, user_id)}
        saved = db.save_whiteboard_doc(
            existing["id"], body.title, scene, body.base_version, user_id, user_name
        )
        if saved is None:
            raise AppError(
                409,
                "WHITEBOARD_VERSION_CONFLICT",
                "白板已被其他用户更新。为避免覆盖对方修改，请先重新加载最新版本。",
            )
        await app.state.whiteboard_hub.broadcast(
            f"team:{workspace_key}:{target}",
            {
                "type": "saved",
                "doc_id": saved["id"],
                "version": saved["version"],
                "title": saved["title"],
                "updated_at": saved["updated_at"],
                "updated_by_name": saved["updated_by_name"],
            },
        )
        return {"board": whiteboard_doc_public(saved, user_id)}

    @app.get("/api/whiteboards")
    def list_whiteboards(
        session: dict[str, Any] = Depends(whiteboard_view_session),
    ) -> dict[str, Any]:
        workspace_key = session["workspace_key"]
        user_id = session_user_id(session)
        docs = db.list_whiteboard_docs(workspace_key)
        return {
            "current_quarter": default_team_quarter(session),
            "team_boards": [doc for doc in docs if doc["kind"] == "team" and doc["quarter"]],
            "my_boards": [
                doc
                for doc in docs
                if doc["kind"] == "personal" and user_id and doc["owner_id"] == user_id
            ],
            "shared_boards": [
                doc
                for doc in docs
                if doc["kind"] == "personal"
                and user_id
                and doc["shared"]
                and doc["owner_id"] != user_id
            ],
        }

    @app.post("/api/whiteboards")
    def create_personal_whiteboard(
        body: WhiteboardCreate,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        """Create a personal whiteboard owned by the logged-in user."""
        user_id = session_user_id(session)
        user_name = session_user_name(session) or "Scrum Master"
        empty_scene = {
            "type": "excalidraw",
            "version": 2,
            "elements": [],
            "appState": {},
            "files": {},
        }
        doc = db.create_whiteboard_doc(
            f"personal-{uuid.uuid4().hex[:12]}",
            session["workspace_key"],
            "personal",
            "",
            user_id,
            user_name,
            False,
            body.title,
            empty_scene,
            user_id,
            user_name,
        )
        return {"board": whiteboard_doc_public(doc, user_id)}

    @app.get("/api/whiteboards/{doc_id}")
    def get_whiteboard_doc(
        doc_id: str,
        session: dict[str, Any] = Depends(whiteboard_view_session),
    ) -> dict[str, Any]:
        doc = ensure_doc_visible(db.get_whiteboard_doc(doc_id), session)
        return {"board": whiteboard_doc_public(doc, session_user_id(session))}

    @app.put("/api/whiteboards/{doc_id}")
    async def put_whiteboard_doc(
        doc_id: str,
        body: WhiteboardSave,
        request: Request,
        session: dict[str, Any] = Depends(whiteboard_view_session),
    ) -> dict[str, Any]:
        doc = ensure_doc_visible(db.get_whiteboard_doc(doc_id), session)
        ensure_whiteboard_unlocked(doc)
        ensure_whiteboard_csrf(request, session)
        scene = validate_whiteboard_scene(body)
        user_id = session_user_id(session)
        saved = db.save_whiteboard_doc(
            doc["id"], body.title, scene, body.base_version, user_id, session_user_name(session) or "访客"
        )
        if saved is None:
            raise AppError(
                409,
                "WHITEBOARD_VERSION_CONFLICT",
                "白板已被其他用户更新。为避免覆盖对方修改，请先重新加载最新版本。",
            )
        await app.state.whiteboard_hub.broadcast(
            f"doc:{doc['id']}",
            {
                "type": "saved",
                "doc_id": saved["id"],
                "version": saved["version"],
                "title": saved["title"],
                "updated_at": saved["updated_at"],
                "updated_by_name": saved["updated_by_name"],
            },
        )
        return {"board": whiteboard_doc_public(saved, user_id)}

    @app.patch("/api/whiteboards/{doc_id}")
    def patch_whiteboard_doc(
        doc_id: str,
        body: WhiteboardMetaUpdate,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        doc = ensure_doc_visible(db.get_whiteboard_doc(doc_id), session)
        ensure_whiteboard_unlocked(doc)
        user_id = session_user_id(session)
        if doc["kind"] != "personal" or doc["owner_id"] != user_id:
            raise AppError(403, "WHITEBOARD_FORBIDDEN", "只有白板创建者可以修改名称或共享设置。")
        title = body.title.strip() if isinstance(body.title, str) else None
        if title is not None and not title:
            raise AppError(422, "INVALID_WHITEBOARD", "白板标题不能为空。")
        updated = db.update_whiteboard_doc_meta(doc_id, title=title, shared=body.shared)
        assert updated is not None
        return {"board": whiteboard_doc_public(updated, user_id)}

    @app.delete("/api/whiteboards/{doc_id}")
    def delete_whiteboard_doc_endpoint(
        doc_id: str,
        session: dict[str, Any] = Depends(current_session),
    ) -> dict[str, Any]:
        doc = ensure_doc_visible(db.get_whiteboard_doc(doc_id), session)
        ensure_whiteboard_unlocked(doc)
        user_id = session_user_id(session)
        if doc["kind"] != "personal" or doc["owner_id"] != user_id:
            raise AppError(403, "WHITEBOARD_FORBIDDEN", "只有白板创建者可以删除这张白板。")
        db.delete_whiteboard_doc(doc_id)
        return {"ok": True}

    @app.post("/api/whiteboards/{doc_id}/lock")
    async def lock_whiteboard_doc(
        doc_id: str,
        body: WhiteboardLockUpdate,
        request: Request,
        session: dict[str, Any] = Depends(whiteboard_view_session),
    ) -> dict[str, Any]:
        """Freeze a whiteboard for everyone (SM for team boards, owner for personal)."""

        supplied = request.headers.get("x-csrf-token", "")
        expected = str(session.get("csrf") or "")
        if not expected or not hmac.compare_digest(supplied, expected):
            raise AppError(403, "CSRF_INVALID", "请求校验失败，请刷新页面后重试。")
        doc = ensure_doc_visible(db.get_whiteboard_doc(doc_id), session)
        if doc["kind"] == "personal":
            if doc["owner_id"] != session_user_id(session):
                raise AppError(403, "WHITEBOARD_FORBIDDEN", "只有白板创建者可以锁定或解锁。")
        else:
            if not can_manage_workspace(session):
                raise AppError(403, "WHITEBOARD_FORBIDDEN", "只有团队创建者可以锁定或解锁团队白板。")
        updated = db.set_whiteboard_lock(
            doc_id,
            body.locked,
            session_user_id(session),
            session_user_name(session) or "",
        )
        assert updated is not None
        room = (
            f"doc:{updated['id']}"
            if updated["kind"] == "personal"
            else f"team:{updated['workspace_key']}:{updated['quarter']}"
        )
        await app.state.whiteboard_hub.broadcast(
            room,
            {
                "type": "lock",
                "locked": bool(updated.get("locked_by_id")),
                "locked_by_name": updated.get("locked_by_name") or "",
                "doc_id": updated["id"],
            },
        )
        return {"board": whiteboard_doc_public(updated, session_user_id(session))}

    # ------------------------------------------------- whiteboard realtime (R9e)
    def ws_session_payload(websocket: WebSocket) -> dict[str, Any] | None:
        """Resolve the realtime room context for a logged-in visitor.

        The cookie session alone may point at a different workspace than the
        board being viewed (members have no active team; SMs can deep-link into
        other teams), so the ``team`` / ``doc_id`` query params decide the
        workspace. Anonymous visitors are still rejected.
        """

        raw_cookie = websocket.cookies.get(COOKIE_NAME)
        cookie_payload: dict[str, Any] | None = None
        if raw_cookie:
            row = db.get_session(hash_secret(raw_cookie))
            if row is not None:
                try:
                    decoded = json.loads(cipher.decrypt(row["sealed"]))
                except (AppError, json.JSONDecodeError, TypeError):
                    decoded = None
                if isinstance(decoded, dict) and (
                    decoded.get("workspace_key") or decoded.get("user_id")
                ):
                    cookie_payload = decoded
        kind = (websocket.query_params.get("kind") or "team").strip()
        team_ref = (websocket.query_params.get("team") or "").strip()
        if cookie_payload is None:
            # Anonymous shared-link viewers may join a team room read-only to
            # receive live updates, but cannot send edits or cursors.
            if kind == "team":
                if team_ref:
                    team = find_team_reference(team_ref)
                    if team is None:
                        return None
                    payload = {
                        "workspace_key": team["workspace_key"],
                        "token": "",
                        "_shared_viewer": True,
                    }
                    try:
                        ensure_team_configured_for_viewer(team, payload)
                    except AppError:
                        return None
                    return payload
                # No team key: the page is showing the global shared workspace
                # (/team, /board, /whiteboard without a team name). Anonymous
                # viewers must still receive realtime updates there, read-only.
                try:
                    payload = shared_session()
                except AppError:
                    return None
                return payload
            return None
        if kind == "personal":
            doc = db.get_whiteboard_doc(websocket.query_params.get("doc_id") or "")
            if doc is None or not personal_doc_visible(doc, str(cookie_payload.get("user_id") or "")):
                return None
            return {**cookie_payload, "workspace_key": doc["workspace_key"], "token": ""}
        team_ref = (websocket.query_params.get("team") or "").strip()
        if team_ref:
            team = find_team_reference(team_ref)
            if team is None:
                return None
            payload = {
                **cookie_payload,
                "workspace_key": team["workspace_key"],
                "token": "",
            }
            try:
                ensure_team_configured_for_viewer(team, payload)
            except AppError:
                return None
            return payload
        if cookie_payload.get("workspace_key"):
            active = db.get_team(str(cookie_payload.get("active_team_id") or ""))
            if active is not None:
                try:
                    ensure_team_configured_for_viewer(active, cookie_payload)
                except AppError:
                    return None
            return cookie_payload
        return None

    @app.websocket("/api/ws/whiteboard")
    async def whiteboard_ws(websocket: WebSocket) -> None:
        session = ws_session_payload(websocket)
        if session is None:
            await websocket.close(code=4401)
            return
        kind = websocket.query_params.get("kind") or "team"
        workspace_key = str(session["workspace_key"])
        if kind == "personal":
            doc = db.get_whiteboard_doc(websocket.query_params.get("doc_id") or "")
            if (
                doc is None
                or doc["workspace_key"] != workspace_key
                or not personal_doc_visible(doc, session_user_id(session))
            ):
                await websocket.close(code=4404)
                return
            room = f"doc:{doc['id']}"
        else:
            target = validate_quarter(websocket.query_params.get("quarter")) or default_team_quarter(
                session
            )
            room = f"team:{workspace_key}:{target}"
        client_id = (
            (websocket.query_params.get("client") or "").strip()[:64]
            or uuid.uuid4().hex[:10]
        )
        if session.get("_shared_viewer"):
            name = f"访客·{client_id[:4]}"
        else:
            name = session_user_name(session) or "成员"
        client = {"id": client_id, "name": name, "color": sum(ord(ch) for ch in client_id) % 6}
        hub: WhiteboardHub = app.state.whiteboard_hub
        await websocket.accept()
        presence = await hub.join(room, client, websocket)
        await hub.broadcast(room, {"type": "presence", "clients": presence})
        try:
            while True:
                data = await websocket.receive_json()
                if not isinstance(data, dict):
                    continue
                if session.get("_shared_viewer"):
                    # Anonymous viewers are read-only: ignore their edits/cursors.
                    continue
                if data.get("type") == "elements" and isinstance(data.get("elements"), list):
                    await hub.broadcast(
                        room,
                        {"type": "elements", "elements": data["elements"], "from": client_id},
                        exclude=client_id,
                    )
                elif data.get("type") == "pointer" and isinstance(data.get("pointer"), dict):
                    # Relay live cursor/laser position so collaborators see each
                    # other's pointer without waiting for a scene save.
                    pointer = data["pointer"]
                    if isinstance(pointer.get("x"), (int, float)) and isinstance(
                        pointer.get("y"), (int, float)
                    ):
                        await hub.broadcast(
                            room,
                            {
                                "type": "pointer",
                                "from": client_id,
                                "name": name,
                                "color": client["color"],
                                "pointer": {
                                    "x": pointer["x"],
                                    "y": pointer["y"],
                                    "tool": pointer.get("tool")
                                    if pointer.get("tool") in ("pointer", "laser")
                                    else "pointer",
                                },
                                "button": data.get("button")
                                if data.get("button") in ("down", "up")
                                else "up",
                            },
                            exclude=client_id,
                        )
        except WebSocketDisconnect:
            pass
        except Exception:  # noqa: BLE001 - keep the room consistent on bad frames
            pass
        finally:
            remaining = await hub.leave(room, client_id)
            if remaining:
                await hub.broadcast(room, {"type": "presence", "clients": remaining})

    # ------------------------------------------------------------ sprint leaves
    SPRINT_PERIOD_RE = re.compile(r"^sprint:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}$")

    @app.put("/api/sprint/leaves")
    def put_sprint_leave(
        body: SprintLeaveUpdate,
        session: dict[str, Any] = Depends(workspace_owner_session),
    ) -> dict[str, Any]:
        """Record one team member's leave hours for a Sprint planning window."""

        if not SPRINT_PERIOD_RE.fullmatch(body.period_id):
            raise AppError(422, "INVALID_PERIOD", "迭代周期格式不匹配。")
        parts = body.period_id.split(":")
        try:
            start = date.fromisoformat(parts[1])
            end = date.fromisoformat(parts[2])
        except (IndexError, ValueError) as exc:
            raise AppError(422, "INVALID_PERIOD", "迭代日期无效。") from exc
        if end < start:
            raise AppError(422, "INVALID_PERIOD", "迭代结束日早于开始日。")
        if body.person_id == "unassigned":
            raise AppError(422, "INVALID_LEAVE_TARGET", "未分配项不能设置请假工时。")
        user = session.get("user") if isinstance(session.get("user"), dict) else {}
        hours = db.set_member_leave(
            session["workspace_key"],
            body.period_id,
            body.person_id,
            body.person_name,
            float(body.hours),
            str(user.get("id") or ""),
            str(user.get("name") or ""),
        )
        return {
            "ok": True,
            "leave": {
                "period_id": body.period_id,
                "person_id": body.person_id,
                "person_name": body.person_name,
                "hours": hours,
            },
        }

    # ---------------------------------------------------------- team current period
    QUARTER_PERIOD_RE = re.compile(r"^\d{4}-Q[1-4]$")

    @app.put("/api/team/periods")
    def put_team_period(
        body: CurrentPeriodUpdate,
        session: dict[str, Any] = Depends(workspace_owner_session),
    ) -> dict[str, Any]:
        """Set (or clear) the team-wide current quarter / sprint for members.

        Other users — anonymous visitors and non-owner Scrum Masters — are then
        locked to this period on the board views.
        """

        value = (body.period_id or "").strip()
        if value:
            if body.kind == "quarter":
                if not QUARTER_PERIOD_RE.fullmatch(value):
                    raise AppError(422, "INVALID_PERIOD", "季度格式应为 YYYY-Q1 到 YYYY-Q4。")
            else:
                if not SPRINT_PERIOD_RE.fullmatch(value):
                    raise AppError(422, "INVALID_PERIOD", "迭代周期格式不匹配。")
                parts = value.split(":")
                try:
                    start = date.fromisoformat(parts[1])
                    end = date.fromisoformat(parts[2])
                except (IndexError, ValueError) as exc:
                    raise AppError(422, "INVALID_PERIOD", "迭代日期无效。") from exc
                if end < start:
                    raise AppError(422, "INVALID_PERIOD", "迭代结束日早于开始日。")
        user = session.get("user") if isinstance(session.get("user"), dict) else {}
        stored = db.set_team_period(
            session["workspace_key"],
            body.kind,
            value,
            str(user.get("id") or ""),
            str(user.get("name") or ""),
        )
        return {
            "team_periods": {
                "quarter": stored.get("quarter") or None,
                "sprint": stored.get("sprint") or None,
                "locked": False,
            }
        }

    # ----------------------------------------------------------------------- links
    def link_rows(
        session: dict[str, Any],
        cfg: WorkspaceSettings,
        by_id: dict[str, dict[str, Any]],
    ) -> list[dict[str, Any]]:
        tz = settings.plan_timezone

        def summary(item: dict[str, Any] | None, role: str) -> dict[str, Any] | None:
            if item is None:
                return None
            return summarize_item(item, role, tz)

        rows: list[dict[str, Any]] = []
        for link in db.list_links(session["workspace_key"]):
            feature_id = str(link["feature_id"])
            story_id = str(link["story_id"])
            feature_item = by_id.get(feature_id)
            story_item = by_id.get(story_id)
            feature_role = resolve_role(cfg, feature_item) if feature_item else "other"
            story_role = resolve_role(cfg, story_item) if story_item else "other"
            valid = feature_role == "feature" and story_role == "story"
            reason = None
            if not valid:
                if feature_item is None:
                    reason = "特性已不在当前缓存或已失去访问权限"
                elif story_item is None:
                    reason = "用户故事已不在当前缓存或已失去访问权限"
                elif feature_role != "feature":
                    reason = "源工作项不是已配置的特性类型"
                else:
                    reason = "目标工作项不是已配置的用户故事类型"
            rows.append(
                {
                    "feature_id": feature_id,
                    "story_id": story_id,
                    "feature": summary(feature_item, feature_role),
                    "story": summary(story_item, story_role),
                    "valid": valid,
                    "reason": reason,
                    "created_at": link.get("created_at"),
                    "created_by_name": link.get("created_by_name") or "",
                }
            )
        rows.sort(
            key=lambda row: (
                (row["feature"] or {}).get("key") or row["feature_id"],
                (row["story"] or {}).get("key") or row["story_id"],
            )
        )
        return rows

    @app.get("/api/links")
    def list_links(session: dict[str, Any] = Depends(viewer_session)) -> dict[str, Any]:
        cfg, items, _ = workspace_context(session)
        by_id = {str(item["id"]): item for item in items}
        rows = link_rows(session, cfg, by_id)
        return {
            "links": rows,
            "count": len(rows),
            "valid_count": sum(1 for row in rows if row["valid"]),
            "invalid_count": sum(1 for row in rows if not row["valid"]),
        }

    @app.post("/api/links")
    def add_link(
        body: LinkCreate, session: dict[str, Any] = Depends(workspace_owner_session)
    ) -> dict[str, Any]:
        cfg, items, _ = workspace_context(session)
        by_id = {str(item["id"]): item for item in items}
        feature = by_id.get(body.feature_id)
        story = by_id.get(body.story_id)
        if feature is None or story is None:
            raise AppError(404, "WORKITEM_NOT_FOUND", "所选工作项不在当前缓存中，请先同步数据后重试。")
        if resolve_role(cfg, feature) != "feature":
            raise AppError(422, "INVALID_LINK", "关联源必须是父项目中已配置为「特性」的工作项。")
        if resolve_role(cfg, story) != "story":
            raise AppError(422, "INVALID_LINK", "关联目标必须是交付项目中已配置为「用户故事」的工作项。")
        now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
        inserted = db.add_link(
            session["workspace_key"],
            body.feature_id,
            body.story_id,
            str(session.get("user", {}).get("id") or ""),
            str(session.get("user", {}).get("name") or ""),
            now_iso,
        )
        if not inserted:
            raise AppError(409, "LINK_EXISTS", "这两个工作项之间已经存在关联。")
        row = next(
            (
                item
                for item in link_rows(session, cfg, by_id)
                if item["feature_id"] == body.feature_id and item["story_id"] == body.story_id
            ),
            None,
        )
        return {"ok": True, "link": row}

    @app.delete("/api/links/{feature_id}/{story_id}")
    def delete_link(
        feature_id: str,
        story_id: str,
        session: dict[str, Any] = Depends(workspace_owner_session),
    ) -> dict[str, Any]:
        removed = db.remove_link(session["workspace_key"], feature_id, story_id)
        if not removed:
            raise AppError(404, "LINK_NOT_FOUND", "关联不存在或已被移除。")
        return {"ok": True}

    @app.get("/api/link-suggestions")
    def link_suggestions(session: dict[str, Any] = Depends(viewer_session)) -> dict[str, Any]:
        cfg, items, _ = workspace_context(session)
        by_id = {str(item["id"]): item for item in items}
        roles = {item_id: resolve_role(cfg, item) for item_id, item in by_id.items()}
        features = sorted(
            [item for item in items if roles.get(str(item["id"])) == "feature"],
            key=lambda item: str(item.get("whole_identifier") or item.get("id")),
        )
        stories = sorted(
            [item for item in items if roles.get(str(item["id"])) == "story"],
            key=lambda item: str(item.get("whole_identifier") or item.get("id")),
        )
        token_to_features: dict[str, list[dict[str, Any]]] = defaultdict(list)
        for feature in features:
            key = str(feature.get("whole_identifier") or "").strip()
            if key:
                token_to_features[key.casefold()].append(feature)
        linked_pairs = {
            (str(link["feature_id"]), str(link["story_id"]))
            for link in db.list_links(session["workspace_key"])
            if link.get("feature_id") in by_id
            and link.get("story_id") in by_id
            and roles.get(str(link["feature_id"])) == "feature"
            and roles.get(str(link["story_id"])) == "story"
        }
        suggestions: list[dict[str, Any]] = []
        seen: set[tuple[str, str]] = set()
        if token_to_features and stories:
            keys = sorted(token_to_features, key=len, reverse=True)
            pattern = re.compile(
                r"(?<![A-Za-z0-9_])(?:" + "|".join(re.escape(key) for key in keys) + r")(?![A-Za-z0-9_])",
                re.IGNORECASE,
            )
            for story in stories:
                story_id = str(story["id"])
                field_texts = [
                    ("title", str(story.get("title") or "")),
                    ("description", _strip_html(story.get("description"))),
                ]
                for field, text in field_texts:
                    for match in pattern.finditer(text):
                        token = match.group(0).casefold()
                        for feature in token_to_features.get(token, []):
                            feature_id = str(feature["id"])
                            pair = (feature_id, story_id)
                            if pair in linked_pairs or pair in seen:
                                continue
                            seen.add(pair)
                            left = max(0, match.start() - 34)
                            right = min(len(text), match.end() + 52)
                            evidence = text[left:right].strip()
                            if left > 0:
                                evidence = "…" + evidence
                            if right < len(text):
                                evidence = evidence + "…"
                            suggestions.append(
                                {
                                    "feature": summarize_item(feature, "feature", settings.plan_timezone),
                                    "story": summarize_item(story, "story", settings.plan_timezone),
                                    "evidence": evidence,
                                    "matched_key": token_to_features[token][0].get("whole_identifier") if token in token_to_features else match.group(0),
                                    "field": field,
                                }
                            )
        suggestions.sort(
            key=lambda item: (item["feature"]["key"], item["story"]["key"])
        )
        return {"suggestions": suggestions[:100], "count": len(suggestions)}

    # -------------------------------------------------------------------- search
    @app.get("/api/workitems/search")
    def search_workitems(
        role: str = "feature",
        q: str = "",
        limit: int = Query(default=30, ge=1, le=200),
        session: dict[str, Any] = Depends(viewer_session),
    ) -> dict[str, Any]:
        allowed_roles = {"feature", "story", "requirement", "task", "any"}
        if role not in allowed_roles:
            raise AppError(400, "INVALID_ROLE", "role 参数必须是 feature、story、requirement、task 或 any。")
        cfg, items, _ = workspace_context(session)
        needle = q.strip().casefold()
        found: list[tuple[tuple[Any, ...], dict[str, Any]]] = []
        for item in items:
            item_role = resolve_role(cfg, item)
            if item_role == "other" or (role != "any" and item_role != role):
                continue
            key = str(item.get("whole_identifier") or item.get("short_id") or item.get("id") or "")
            title = str(item.get("title") or "")
            project = item.get("project") if isinstance(item.get("project"), dict) else {}
            assignee = item.get("assignee") if isinstance(item.get("assignee"), dict) else {}
            assignee_name = str(assignee.get("display_name") or assignee.get("name") or "")
            haystack = " ".join(
                [key, title, str(project.get("name") or ""), str(project.get("identifier") or ""), assignee_name, str(item.get("id") or ""), str((item.get("type") or {}).get("name") or "")]
            ).casefold()
            if needle and needle not in haystack:
                continue
            if not needle:
                score = 3
            elif needle in {key.casefold(), str(item.get("id") or "").casefold(), str(item.get("short_id") or "").casefold()}:
                score = 0
            elif key.casefold().startswith(needle):
                score = 1
            else:
                score = 2
            summary = summarize_item(item, item_role, settings.plan_timezone)
            found.append(((score, summary["key"]), summary))
        found.sort(key=lambda entry: entry[0])
        return {"items": [summary for _, summary in found[:limit]], "total": len(found)}

    # ---------------------------------------------------------------------- export
    @app.get("/api/board/export.csv")
    def export_board_csv(
        view: str = "quarter",
        period: str | None = None,
        session: dict[str, Any] = Depends(viewer_session),
    ) -> Response:
        board = board_for_session(session, view, period)
        role_names = {
            "requirement": "产品需求",
            "feature": "特性",
            "story": "用户故事",
            "task": "任务",
            "other": "其他",
        }
        severity_names = {"error": "错误", "warning": "提醒", "info": "提示"}
        buffer = io.StringIO(newline="")
        writer = csv.writer(buffer)
        writer.writerow(
            [
                "计划周期",
                "层级路径",
                "层级深度",
                "工作项编号",
                "标题",
                "层级角色",
                "PingCode类型",
                "所属项目",
                "负责人",
                "开始日期",
                "完成日期",
                "预估工时(h)",
                "预估已登记",
                "工作项状态",
                "迭代",
                "关联方式",
                "错误数",
                "提醒数",
                "问题明细",
                "来源工单",
            ]
        )

        def visit(node: dict[str, Any], path: list[str], depth: int) -> None:
            current_path = [*path, str(node["key"])]
            issues = node.get("issues", [])
            error_count = sum(1 for issue in issues if issue["severity"] == "error")
            warning_count = sum(1 for issue in issues if issue["severity"] == "warning")
            detail = "；".join(
                f"[{severity_names.get(issue['severity'], issue['severity'])}] {issue['title']}：{issue['message']}"
                for issue in issues
            )
            if depth == 0:
                relation = "根节点"
            elif node.get("link_kind") == "portfolio":
                relation = "本地跨项目关联"
            elif node.get("link_kind") == "idea":
                relation = "产品需求关联"
            else:
                relation = "PingCode 父子关系"
            sprint = (node.get("sprint") or {}).get("name") or ""
            state = (node.get("state") or {}).get("name") or ""
            estimate_applicable = bool(node.get("estimate_applicable", True))
            if not estimate_applicable:
                estimate_cell = "不适用"
                estimate_registered_cell = "不适用"
            else:
                estimate_cell = (
                    node.get("estimate_hours")
                    if node.get("estimate_hours") is not None
                    else "未登记"
                )
                estimate_registered_cell = "是" if node.get("estimate_registered") else "否"
            source_tickets = "；".join(
                f"{ticket.get('key')} {ticket.get('title')}"
                for ticket in node.get("tickets", [])
            )
            writer.writerow(
                [
                    board["scope"]["label"],
                    " > ".join(current_path),
                    depth + 1,
                    node["key"],
                    node["title"],
                    role_names.get(node["role"], node["role"]),
                    node["type_name"],
                    node["project"]["name"],
                    (node.get("assignee") or {}).get("name") or "未填写",
                    node.get("start") or "未填写",
                    node.get("due") or "未填写",
                    estimate_cell,
                    estimate_registered_cell,
                    state,
                    sprint,
                    relation,
                    error_count,
                    warning_count,
                    detail,
                    source_tickets,
                ]
            )
            for child in node.get("children", []):
                visit(child, current_path, depth + 1)

        for collection in ("requirements", "orphan_features", "unlinked_stories"):
            for root_node in board.get(collection, []):
                visit(root_node, [], 0)
        raw_name = f"traceboard-{board['scope'].get('period_id') or 'plan'}.csv"
        safe_name = re.sub(r"[^A-Za-z0-9._-]+", "-", raw_name).strip("-") or "traceboard.csv"
        if not safe_name.endswith(".csv"):
            safe_name += ".csv"
        content = ("\ufeff" + buffer.getvalue()).encode("utf-8")
        return Response(
            content=content,
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{safe_name}"'},
        )

    # ---------------------------------------------------------------- static SPA
    dist = settings.frontend_dist
    assets_dir = dist / "assets"
    if assets_dir.is_dir():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def serve_spa(full_path: str) -> Response:
        if full_path.startswith("api/") or full_path == "api":
            return JSONResponse(status_code=404, content=_error_body("NOT_FOUND", "API 路径不存在。"))
        index = dist / "index.html"
        if not index.is_file():
            return JSONResponse(
                status_code=503,
                content=_error_body(
                    "FRONTEND_NOT_BUILT",
                    "前端产物尚未构建。开发时请访问 Vite 开发服务器，部署前请运行 npm run build。",
                ),
            )
        if full_path:
            candidate = (dist / full_path).resolve()
            try:
                candidate.relative_to(dist.resolve())
            except ValueError:
                candidate = index
            if candidate.is_file():
                return FileResponse(candidate)
        return FileResponse(index)

    return app


app = create_app()
