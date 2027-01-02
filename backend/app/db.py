from __future__ import annotations

import json
import sqlite3
import threading
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator


class Database:
    """Small SQLite repository. One connection per operation, serialised by a lock."""

    def __init__(self, path: str | Path) -> None:
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._lock = threading.RLock()
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.path), timeout=30)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA busy_timeout = 30000")
        conn.execute("PRAGMA foreign_keys = ON")
        try:
            yield conn
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL")
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS sessions (
                    token_hash TEXT PRIMARY KEY,
                    sealed TEXT NOT NULL,
                    expires_at REAL NOT NULL,
                    created_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS workspaces (
                    workspace_key TEXT PRIMARY KEY,
                    settings_json TEXT,
                    synced_at REAL,
                    synced_projects INTEGER NOT NULL DEFAULT 0,
                    synced_items INTEGER NOT NULL DEFAULT 0,
                    catalog_synced_at REAL,
                    updated_at REAL NOT NULL DEFAULT 0
                );
                CREATE TABLE IF NOT EXISTS shared_workspace (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    workspace_key TEXT NOT NULL,
                    base_url TEXT NOT NULL,
                    sealed_token TEXT NOT NULL,
                    configured_by_id TEXT NOT NULL DEFAULT '',
                    configured_by_name TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS boards (
                    id TEXT PRIMARY KEY,
                    workspace_key TEXT NOT NULL,
                    name TEXT NOT NULL,
                    normalized_name TEXT NOT NULL,
                    description TEXT NOT NULL DEFAULT '',
                    project_ids_json TEXT NOT NULL DEFAULT '[]',
                    created_by_id TEXT NOT NULL DEFAULT '',
                    created_by_name TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    UNIQUE (workspace_key, normalized_name)
                );
                CREATE TABLE IF NOT EXISTS teams (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    normalized_name TEXT NOT NULL UNIQUE,
                    description TEXT NOT NULL DEFAULT '',
                    workspace_key TEXT NOT NULL UNIQUE,
                    base_url TEXT NOT NULL,
                    sealed_token TEXT NOT NULL,
                    configured_by_id TEXT NOT NULL DEFAULT '',
                    configured_by_name TEXT NOT NULL DEFAULT '',
                    created_by_id TEXT NOT NULL DEFAULT '',
                    created_by_name TEXT NOT NULL DEFAULT '',
                    logo_mime TEXT NOT NULL DEFAULT '',
                    logo_blob BLOB,
                    logo_updated_at REAL NOT NULL DEFAULT 0,
                    token_expires_at TEXT NOT NULL DEFAULT '',
                    token_permissions TEXT NOT NULL DEFAULT '',
                    token_checked_at REAL NOT NULL DEFAULT 0,
                    source_token_id TEXT NOT NULL DEFAULT '',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS projects (
                    workspace_key TEXT NOT NULL,
                    project_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    types_json TEXT NOT NULL DEFAULT '[]',
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, project_id)
                );
                CREATE TABLE IF NOT EXISTS workitems (
                    workspace_key TEXT NOT NULL,
                    project_id TEXT NOT NULL,
                    workitem_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    updated_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, workitem_id)
                );
                CREATE INDEX IF NOT EXISTS idx_workitems_project
                    ON workitems(workspace_key, project_id);
                CREATE TABLE IF NOT EXISTS links (
                    workspace_key TEXT NOT NULL,
                    feature_id TEXT NOT NULL,
                    story_id TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    created_by_id TEXT NOT NULL DEFAULT '',
                    created_by_name TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (workspace_key, feature_id, story_id)
                );
                CREATE TABLE IF NOT EXISTS ship_products (
                    workspace_key TEXT NOT NULL,
                    product_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, product_id)
                );
                CREATE TABLE IF NOT EXISTS ship_tickets (
                    workspace_key TEXT NOT NULL,
                    product_id TEXT NOT NULL,
                    ticket_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, ticket_id)
                );
                CREATE TABLE IF NOT EXISTS ship_ideas (
                    workspace_key TEXT NOT NULL,
                    product_id TEXT NOT NULL,
                    idea_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, idea_id)
                );
                CREATE TABLE IF NOT EXISTS ship_relations (
                    workspace_key TEXT NOT NULL,
                    product_id TEXT NOT NULL,
                    relation_id TEXT NOT NULL,
                    principal_type TEXT NOT NULL,
                    principal_id TEXT NOT NULL,
                    target_type TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, relation_id)
                );
                CREATE INDEX IF NOT EXISTS idx_ship_tickets_product
                    ON ship_tickets(workspace_key, product_id);
                CREATE INDEX IF NOT EXISTS idx_ship_ideas_product
                    ON ship_ideas(workspace_key, product_id);
                CREATE INDEX IF NOT EXISTS idx_ship_relations_product
                    ON ship_relations(workspace_key, product_id);
                CREATE TABLE IF NOT EXISTS workitem_relations (
                    workspace_key TEXT NOT NULL,
                    relation_id TEXT NOT NULL,
                    source_id TEXT NOT NULL,
                    target_id TEXT NOT NULL,
                    relation_type TEXT NOT NULL DEFAULT 'relate',
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY (workspace_key, relation_id)
                );
                CREATE INDEX IF NOT EXISTS idx_workitem_relations_source
                    ON workitem_relations(workspace_key, source_id);
                CREATE TABLE IF NOT EXISTS sprints (
                    workspace_key TEXT NOT NULL,
                    project_id TEXT NOT NULL,
                    sprint_id TEXT NOT NULL,
                    payload TEXT NOT NULL,
                    fetched_at REAL NOT NULL,
                    PRIMARY KEY(workspace_key, project_id, sprint_id)
                );
                CREATE INDEX IF NOT EXISTS idx_sprints_project
                    ON sprints(workspace_key, project_id);
                CREATE TABLE IF NOT EXISTS whiteboards (
                    workspace_key TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    scene_json TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    updated_at REAL NOT NULL,
                    updated_by_id TEXT NOT NULL DEFAULT '',
                    updated_by_name TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS member_leaves (
                    workspace_key TEXT NOT NULL,
                    period_id TEXT NOT NULL,
                    person_id TEXT NOT NULL,
                    person_name TEXT NOT NULL DEFAULT '',
                    hours REAL NOT NULL DEFAULT 0,
                    updated_at REAL NOT NULL,
                    updated_by_id TEXT NOT NULL DEFAULT '',
                    updated_by_name TEXT NOT NULL DEFAULT '',
                    PRIMARY KEY (workspace_key, period_id, person_id)
                );
                CREATE TABLE IF NOT EXISTS whiteboard_docs (
                    id TEXT PRIMARY KEY,
                    workspace_key TEXT NOT NULL,
                    kind TEXT NOT NULL DEFAULT 'team',
                    quarter TEXT NOT NULL DEFAULT '',
                    owner_id TEXT NOT NULL DEFAULT '',
                    owner_name TEXT NOT NULL DEFAULT '',
                    shared INTEGER NOT NULL DEFAULT 0,
                    title TEXT NOT NULL,
                    scene_json TEXT NOT NULL,
                    version INTEGER NOT NULL DEFAULT 1,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    updated_by_id TEXT NOT NULL DEFAULT '',
                    updated_by_name TEXT NOT NULL DEFAULT '',
                    locked_by_id TEXT NOT NULL DEFAULT '',
                    locked_by_name TEXT NOT NULL DEFAULT '',
                    locked_at REAL NOT NULL DEFAULT 0
                );
                CREATE INDEX IF NOT EXISTS idx_whiteboard_docs_ws
                    ON whiteboard_docs(workspace_key, kind, quarter);
                CREATE TABLE IF NOT EXISTS team_periods (
                    workspace_key TEXT PRIMARY KEY,
                    quarter_period TEXT NOT NULL DEFAULT '',
                    sprint_period TEXT NOT NULL DEFAULT '',
                    updated_at REAL NOT NULL DEFAULT 0,
                    updated_by_id TEXT NOT NULL DEFAULT '',
                    updated_by_name TEXT NOT NULL DEFAULT ''
                );
                CREATE TABLE IF NOT EXISTS users (
                    id TEXT PRIMARY KEY,
                    username TEXT NOT NULL,
                    username_norm TEXT NOT NULL UNIQUE,
                    display_name TEXT NOT NULL DEFAULT '',
                    email TEXT NOT NULL DEFAULT '',
                    source TEXT NOT NULL DEFAULT 'local',
                    external_id TEXT NOT NULL DEFAULT '',
                    password_hash TEXT NOT NULL DEFAULT '',
                    is_platform_admin INTEGER NOT NULL DEFAULT 0,
                    role TEXT NOT NULL DEFAULT 'member',
                    team_id TEXT NOT NULL DEFAULT '',
                    status TEXT NOT NULL DEFAULT 'active',
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL,
                    last_login_at REAL
                );
                CREATE INDEX IF NOT EXISTS idx_users_source_external
                    ON users(source, external_id);
                CREATE TABLE IF NOT EXISTS user_tokens (
                    id TEXT PRIMARY KEY,
                    user_id TEXT NOT NULL,
                    base_url TEXT NOT NULL DEFAULT '',
                    token_sealed TEXT NOT NULL,
                    expires_at TEXT NOT NULL DEFAULT '',
                    permissions TEXT NOT NULL DEFAULT '',
                    checked_at REAL NOT NULL DEFAULT 0,
                    is_active INTEGER NOT NULL DEFAULT 0,
                    created_at REAL NOT NULL,
                    updated_at REAL NOT NULL
                );
                CREATE INDEX IF NOT EXISTS idx_user_tokens_user
                    ON user_tokens(user_id);
                CREATE TABLE IF NOT EXISTS team_members (
                    team_id TEXT NOT NULL,
                    user_id TEXT NOT NULL,
                    role TEXT NOT NULL DEFAULT 'member',
                    created_at REAL NOT NULL,
                    PRIMARY KEY (team_id, user_id)
                );
                """
            )
            # Migration: teams gained an immutable owner (creator) distinct from
            # configured_by_* (which is overwritten when the team token changes).
            team_columns = {row["name"] for row in conn.execute("PRAGMA table_info(teams)")}
            if "created_by_id" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN created_by_id TEXT NOT NULL DEFAULT ''"
                )
            if "created_by_name" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN created_by_name TEXT NOT NULL DEFAULT ''"
                )
            if "logo_mime" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN logo_mime TEXT NOT NULL DEFAULT ''"
                )
            if "logo_blob" not in team_columns:
                conn.execute("ALTER TABLE teams ADD COLUMN logo_blob BLOB")
            if "logo_updated_at" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN logo_updated_at REAL NOT NULL DEFAULT 0"
                )
            if "token_expires_at" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN token_expires_at TEXT NOT NULL DEFAULT ''"
                )
            if "token_permissions" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN token_permissions TEXT NOT NULL DEFAULT ''"
                )
            if "token_checked_at" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN token_checked_at REAL NOT NULL DEFAULT 0"
                )
            if "source_token_id" not in team_columns:
                conn.execute(
                    "ALTER TABLE teams ADD COLUMN source_token_id TEXT NOT NULL DEFAULT ''"
                )
            user_columns = {
                row[1] for row in conn.execute("PRAGMA table_info(users)").fetchall()
            }
            if "role" not in user_columns:
                conn.execute("ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'member'")
            if "team_id" not in user_columns:
                conn.execute("ALTER TABLE users ADD COLUMN team_id TEXT NOT NULL DEFAULT ''")
            conn.execute(
                "UPDATE users SET role = 'scrum_master' WHERE is_platform_admin = 1"
            )
            doc_columns = {
                row[1]
                for row in conn.execute("PRAGMA table_info(whiteboard_docs)").fetchall()
            }
            if "locked_by_id" not in doc_columns:
                conn.execute("ALTER TABLE whiteboard_docs ADD COLUMN locked_by_id TEXT NOT NULL DEFAULT ''")
            if "locked_by_name" not in doc_columns:
                conn.execute("ALTER TABLE whiteboard_docs ADD COLUMN locked_by_name TEXT NOT NULL DEFAULT ''")
            if "locked_at" not in doc_columns:
                conn.execute("ALTER TABLE whiteboard_docs ADD COLUMN locked_at REAL NOT NULL DEFAULT 0")
            # Migration (roles): historical team owners become scrum masters.
            conn.execute(
                "UPDATE users SET role = 'scrum_master', updated_at = ? WHERE id IN ("
                "SELECT DISTINCT user_id FROM team_members WHERE role IN ('owner', 'admin'))",
                (time.time(),),
            )
            conn.execute(
                "UPDATE teams SET created_by_id = configured_by_id, "
                "created_by_name = configured_by_name "
                "WHERE (created_by_id IS NULL OR created_by_id = '') AND configured_by_id != ''"
            )
            # Migration (users): every team's historical creator becomes a
            # pingcode-sourced user with an owner membership row.
            for team_row in conn.execute(
                "SELECT id, created_by_id, created_by_name, created_at FROM teams "
                "WHERE created_by_id IS NOT NULL AND created_by_id != ''"
            ).fetchall():
                has_owner = conn.execute(
                    "SELECT 1 FROM team_members WHERE team_id = ? AND role = 'owner' LIMIT 1",
                    (team_row["id"],),
                ).fetchone()
                if has_owner:
                    continue
                external = str(team_row["created_by_id"])
                existing_user = conn.execute(
                    "SELECT id FROM users WHERE source = 'pingcode' AND external_id = ?",
                    (external,),
                ).fetchone()
                if existing_user is not None:
                    user_id = existing_user["id"]
                else:
                    user_id = "u-" + uuid.uuid4().hex[:12]
                    base_username = str(team_row["created_by_name"] or "pingcode-user").strip()[:48] or "pingcode-user"
                    username = base_username
                    suffix = 1
                    while conn.execute(
                        "SELECT 1 FROM users WHERE username_norm = ?", (username.lower(),)
                    ).fetchone():
                        suffix += 1
                        username = f"{base_username}-{suffix}"
                    created_at = float(team_row["created_at"] or time.time())
                    conn.execute(
                        "INSERT INTO users(id, username, username_norm, display_name, email, "
                        "source, external_id, password_hash, is_platform_admin, status, "
                        "created_at, updated_at) VALUES (?, ?, ?, ?, '', 'pingcode', ?, '', 0, 'active', ?, ?)",
                        (
                            user_id,
                            username,
                            username.lower(),
                            str(team_row["created_by_name"] or username),
                            external,
                            created_at,
                            created_at,
                        ),
                    )
                conn.execute(
                    "INSERT OR IGNORE INTO team_members(team_id, user_id, role, created_at) "
                    "VALUES (?, ?, 'owner', ?)",
                    (team_row["id"], user_id, float(team_row["created_at"] or time.time())),
                )
            # Migration (R10): pre-quarter single shared whiteboards become legacy
            # team docs with quarter=''; the first team-quarter access adopts them.
            conn.execute(
                """
                INSERT INTO whiteboard_docs(
                    id, workspace_key, kind, quarter, owner_id, owner_name, shared,
                    title, scene_json, version, created_at, updated_at,
                    updated_by_id, updated_by_name
                )
                SELECT
                    'team-legacy-' || substr(hex(randomblob(6)), 1, 12), w.workspace_key, 'team', '',
                    '', '', 0, w.title, w.scene_json, w.version, w.updated_at, w.updated_at,
                    w.updated_by_id, w.updated_by_name
                FROM whiteboards w
                WHERE NOT EXISTS (
                    SELECT 1 FROM whiteboard_docs d
                    WHERE d.workspace_key = w.workspace_key AND d.kind = 'team'
                )
                """
            )

    # ------------------------------------------------------------------ sessions
    def create_session(
        self, token_hash: str, sealed: str, expires_at: float, now: float | None = None
    ) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO sessions(token_hash, sealed, expires_at, created_at) "
                "VALUES (?, ?, ?, ?)",
                (token_hash, sealed, expires_at, now),
            )

    def get_session(self, token_hash: str, now: float | None = None) -> dict[str, Any] | None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT token_hash, sealed, expires_at, created_at FROM sessions "
                "WHERE token_hash = ? AND expires_at > ?",
                (token_hash, now),
            ).fetchone()
        return dict(row) if row else None

    def delete_session(self, token_hash: str) -> None:
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM sessions WHERE token_hash = ?", (token_hash,))

    def purge_expired_sessions(self, now: float | None = None) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))

    # ---------------------------------------------------------------- workspaces
    def ensure_workspace(self, workspace_key: str, now: float | None = None) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT OR IGNORE INTO workspaces(workspace_key, updated_at) VALUES (?, ?)",
                (workspace_key, now),
            )

    def get_workspace(self, workspace_key: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM workspaces WHERE workspace_key = ?", (workspace_key,)
            ).fetchone()
        if not row:
            return None
        return self._workspace_row(row)

    @staticmethod
    def _workspace_row(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        raw = data.pop("settings_json", None)
        data["settings"] = json.loads(raw) if raw else None
        return data

    def workspace_meta(self, workspace_key: str) -> dict[str, Any]:
        row = self.get_workspace(workspace_key) or {}
        return {
            "has_settings": bool(row.get("settings")),
            "synced_at": row.get("synced_at"),
            "synced_projects": row.get("synced_projects") or 0,
            "synced_items": row.get("synced_items") or 0,
            "catalog_synced_at": row.get("catalog_synced_at"),
        }

    def save_settings(self, workspace_key: str, settings: dict[str, Any]) -> None:
        now = time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE workspaces SET settings_json = ?, synced_at = NULL, "
                "synced_projects = 0, synced_items = 0, updated_at = ? "
                "WHERE workspace_key = ?",
                (json.dumps(settings, ensure_ascii=False), now, workspace_key),
            )

    def get_settings(self, workspace_key: str) -> dict[str, Any] | None:
        row = self.get_workspace(workspace_key)
        return row.get("settings") if row else None

    # ------------------------------------------------------------ shared workspace
    def get_shared_workspace(self) -> dict[str, Any] | None:
        """Return the single deployment-wide team workspace, if configured."""

        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM shared_workspace WHERE id = 1").fetchone()
        return dict(row) if row else None

    def save_shared_workspace(
        self,
        workspace_key: str,
        base_url: str,
        sealed_token: str,
        configured_by_id: str,
        configured_by_name: str,
        now: float | None = None,
    ) -> None:
        """Create or update the single shared team workspace record."""

        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            existing = conn.execute(
                "SELECT created_at FROM shared_workspace WHERE id = 1"
            ).fetchone()
            created_at = existing["created_at"] if existing else now
            conn.execute(
                "INSERT INTO shared_workspace("
                "id, workspace_key, base_url, sealed_token, configured_by_id, "
                "configured_by_name, created_at, updated_at"
                ") VALUES (1, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(id) DO UPDATE SET "
                "workspace_key = excluded.workspace_key, "
                "base_url = excluded.base_url, "
                "sealed_token = excluded.sealed_token, "
                "configured_by_id = excluded.configured_by_id, "
                "configured_by_name = excluded.configured_by_name, "
                "created_at = excluded.created_at, "
                "updated_at = excluded.updated_at",
                (
                    workspace_key,
                    base_url,
                    sealed_token,
                    configured_by_id,
                    configured_by_name,
                    created_at,
                    now,
                ),
            )

    # ------------------------------------------------------------------ boards
    @staticmethod
    def _board_row(row: sqlite3.Row) -> dict[str, Any]:
        data = dict(row)
        raw = data.pop("project_ids_json", "[]")
        try:
            project_ids = json.loads(raw) if raw else []
        except (TypeError, json.JSONDecodeError):
            project_ids = []
        data["project_ids"] = [str(item) for item in project_ids if isinstance(item, str)]
        return data

    def list_boards(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM boards WHERE workspace_key = ? "
                "ORDER BY updated_at DESC, created_at DESC, name",
                (workspace_key,),
            ).fetchall()
        return [self._board_row(row) for row in rows]

    def get_board(self, workspace_key: str, board_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM boards WHERE workspace_key = ? AND id = ?",
                (workspace_key, board_id),
            ).fetchone()
        return self._board_row(row) if row else None

    def create_board(
        self,
        workspace_key: str,
        board_id: str,
        name: str,
        normalized_name: str,
        description: str,
        project_ids: list[str],
        created_by_id: str,
        created_by_name: str,
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO boards("
                "id, workspace_key, name, normalized_name, description, project_ids_json, "
                "created_by_id, created_by_name, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    board_id,
                    workspace_key,
                    name,
                    normalized_name,
                    description,
                    json.dumps(project_ids, ensure_ascii=False),
                    created_by_id,
                    created_by_name,
                    now,
                    now,
                ),
            )

    def update_board(
        self,
        workspace_key: str,
        board_id: str,
        name: str,
        normalized_name: str,
        description: str,
        project_ids: list[str],
        now: float | None = None,
    ) -> bool:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE boards SET name = ?, normalized_name = ?, description = ?, "
                "project_ids_json = ?, updated_at = ? "
                "WHERE workspace_key = ? AND id = ?",
                (
                    name,
                    normalized_name,
                    description,
                    json.dumps(project_ids, ensure_ascii=False),
                    now,
                    workspace_key,
                    board_id,
                ),
            )
        return cursor.rowcount > 0

    def delete_board(self, workspace_key: str, board_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "DELETE FROM boards WHERE workspace_key = ? AND id = ?",
                (workspace_key, board_id),
            )
        return cursor.rowcount > 0

    # ------------------------------------------------------------------- users
    def get_user(self, user_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM users WHERE id = ?", (user_id,)).fetchone()
        return dict(row) if row else None

    def get_user_by_username(self, username: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE username_norm = ?", ((username or "").strip().lower(),)
            ).fetchone()
        return dict(row) if row else None

    def get_user_by_source_external(
        self, source: str, external_id: str
    ) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE source = ? AND external_id = ?",
                (source, str(external_id)),
            ).fetchone()
        return dict(row) if row else None

    def list_users(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM users ORDER BY created_at ASC, username ASC"
            ).fetchall()
        return [dict(row) for row in rows]

    def _unique_username(self, conn: sqlite3.Connection, desired: str, suffix: str = "") -> str:
        base = (desired or "user").strip()[:48] or "user"
        candidate = base
        index = 1
        while conn.execute(
            "SELECT 1 FROM users WHERE username_norm = ?", (candidate.lower(),)
        ).fetchone():
            index += 1
            candidate = f"{base}-{suffix or 'u'}{index}"
        return candidate

    def create_local_user(
        self,
        username: str,
        password_hash: str,
        display_name: str = "",
        is_platform_admin: bool = False,
        role: str = "scrum_master",
        now: float | None = None,
    ) -> dict[str, Any]:
        now = now if now is not None else time.time()
        user_id = "u-" + uuid.uuid4().hex[:12]
        with self._lock, self._connect() as conn:
            normalized = (username or "").strip()
            if not normalized:
                raise ValueError("username required")
            conn.execute(
                "INSERT INTO users(id, username, username_norm, display_name, email, source, "
                "external_id, password_hash, is_platform_admin, role, status, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, '', 'local', ?, ?, ?, ?, 'active', ?, ?)",
                (
                    user_id,
                    normalized,
                    normalized.lower(),
                    display_name or normalized,
                    normalized,
                    password_hash,
                    int(bool(is_platform_admin)),
                    role,
                    now,
                    now,
                ),
            )
        row = self.get_user(user_id)
        assert row is not None
        return row

    def update_local_user_password(
        self, user_id: str, password_hash: str, now: float | None = None
    ) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?",
                (password_hash, now, user_id),
            )

    def update_user_profile(
        self,
        user_id: str,
        display_name: str,
        email: str,
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE users SET display_name = ?, email = ?, updated_at = ? WHERE id = ?",
                (display_name or "", email or "", now, user_id),
            )

    def touch_user_login(self, user_id: str, now: float | None = None) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE users SET last_login_at = ?, updated_at = ? WHERE id = ?",
                (now, now, user_id),
            )

    def upsert_external_user(
        self,
        source: str,
        external_id: str,
        username: str,
        display_name: str = "",
        email: str = "",
        is_platform_admin: bool = False,
        role: str = "member",
        now: float | None = None,
    ) -> dict[str, Any]:
        """Find-or-create a user for an external identity (PingCode / LDAP)."""

        now = now if now is not None else time.time()
        external = str(external_id or "").strip()
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM users WHERE source = ? AND external_id = ?",
                (source, external),
            ).fetchone()
            if row is not None:
                user_id = row["id"]
                conn.execute(
                    "UPDATE users SET display_name = ?, email = ?, updated_at = ? "
                    "WHERE id = ? AND (display_name != ? OR email != ?)",
                    (
                        display_name or row["display_name"],
                        email or row["email"],
                        now,
                        user_id,
                        display_name or row["display_name"],
                        email or row["email"],
                    ),
                )
            else:
                user_id = "u-" + uuid.uuid4().hex[:12]
                chosen = self._unique_username(conn, username or external or source, suffix=source)
                conn.execute(
                    "INSERT INTO users(id, username, username_norm, display_name, email, source, "
                    "external_id, password_hash, is_platform_admin, role, status, created_at, updated_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, 'active', ?, ?)",
                    (
                        user_id,
                        chosen,
                        chosen.lower(),
                        display_name or username or external,
                        email or "",
                        source,
                        external,
                        int(bool(is_platform_admin)),
                        role,
                        now,
                        now,
                    ),
                )
        saved = self.get_user(user_id)
        assert saved is not None
        return saved

    # ------------------------------------------------------------- user tokens
    def list_user_tokens(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT id, user_id, base_url, expires_at, permissions, checked_at, "
                "is_active, created_at, updated_at FROM user_tokens "
                "WHERE user_id = ? ORDER BY is_active DESC, created_at DESC",
                (user_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def get_user_token(self, token_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM user_tokens WHERE id = ?", (token_id,)
            ).fetchone()
        return dict(row) if row else None

    def get_active_user_token(self, user_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM user_tokens WHERE user_id = ? AND is_active = 1 "
                "ORDER BY created_at DESC LIMIT 1",
                (user_id,),
            ).fetchone()
        return dict(row) if row else None

    def create_user_token(
        self,
        user_id: str,
        base_url: str,
        token_sealed: str,
        expires_at: str = "",
        permissions: list[str] | None = None,
        checked_at: float = 0.0,
        now: float | None = None,
    ) -> dict[str, Any]:
        """Insert a new token and make it the single active one for the user."""

        now = now if now is not None else time.time()
        token_id = "ut-" + uuid.uuid4().hex[:12]
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE user_tokens SET is_active = 0, updated_at = ? WHERE user_id = ?",
                (now, user_id),
            )
            conn.execute(
                "INSERT INTO user_tokens(id, user_id, base_url, token_sealed, expires_at, "
                "permissions, checked_at, is_active, created_at, updated_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
                (
                    token_id,
                    user_id,
                    base_url,
                    token_sealed,
                    (expires_at or "").strip(),
                    json.dumps(list(permissions or []), ensure_ascii=False),
                    float(checked_at),
                    now,
                    now,
                ),
            )
        row = self.get_user_token(token_id)
        assert row is not None
        return row

    def delete_user_token(self, user_id: str, token_id: str) -> bool:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT is_active FROM user_tokens WHERE id = ? AND user_id = ?",
                (token_id, user_id),
            ).fetchone()
            if row is None or row["is_active"]:
                return False
            conn.execute("DELETE FROM user_tokens WHERE id = ?", (token_id,))
        return True

    def update_team_source_token(self, team_id: str, token_id: str, now: float | None = None) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE teams SET source_token_id = ?, updated_at = ? WHERE id = ?",
                (token_id, now, team_id),
            )

    def list_teams_for_source_tokens(self, token_ids: list[str]) -> list[dict[str, Any]]:
        if not token_ids:
            return []
        placeholders = ",".join("?" for _ in token_ids)
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT * FROM teams WHERE source_token_id IN ({placeholders})",
                list(token_ids),
            ).fetchall()
        return [dict(row) for row in rows]

    def update_user_role_status(
        self,
        user_id: str,
        role: str | None = None,
        status: str | None = None,
        now: float | None = None,
    ) -> dict[str, Any] | None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            if role is not None:
                conn.execute(
                    "UPDATE users SET role = ?, updated_at = ? WHERE id = ?",
                    (role, now, user_id),
                )
            if status is not None:
                conn.execute(
                    "UPDATE users SET status = ?, updated_at = ? WHERE id = ?",
                    (status, now, user_id),
                )
        return self.get_user(user_id)

    # ------------------------------------------------------------ team members
    def get_team_member_role(self, team_id: str, user_id: str) -> str | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT role FROM team_members WHERE team_id = ? AND user_id = ?",
                (team_id, user_id),
            ).fetchone()
        return str(row["role"]) if row else None

    def add_team_member(
        self,
        team_id: str,
        user_id: str,
        role: str = "member",
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO team_members(team_id, user_id, role, created_at) "
                "VALUES (?, ?, ?, ?) "
                "ON CONFLICT(team_id, user_id) DO UPDATE SET role = excluded.role",
                (team_id, user_id, role, now),
            )

    def ensure_team_owner(self, team_id: str, user_id: str, now: float | None = None) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            existing = conn.execute(
                "SELECT role FROM team_members WHERE team_id = ? AND user_id = ?",
                (team_id, user_id),
            ).fetchone()
            if existing is None:
                conn.execute(
                    "INSERT INTO team_members(team_id, user_id, role, created_at) VALUES (?, ?, 'owner', ?)",
                    (team_id, user_id, now),
                )

    def list_team_members(self, team_id: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT m.team_id, m.user_id, m.role, m.created_at, u.username, u.display_name, "
                "u.email, u.source FROM team_members m JOIN users u ON u.id = m.user_id "
                "WHERE m.team_id = ? ORDER BY m.created_at ASC",
                (team_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def list_user_teams(self, user_id: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id "
                "WHERE m.user_id = ? AND m.role IN ('owner', 'admin') "
                "ORDER BY t.created_at ASC, t.name ASC",
                (user_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    # ------------------------------------------------------------------- teams
    def set_user_team(self, user_id: str, team_id: str) -> dict[str, Any] | None:
        now = time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE users SET team_id = ?, updated_at = ? WHERE id = ?",
                (team_id, now, user_id),
            )
        return self.get_user(user_id)

    def list_teams_created_by(self, user_id: str) -> list[dict[str, Any]]:
        """Teams this user owns (used to isolate Scrum Master views)."""

        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT t.* FROM teams t JOIN team_members m ON m.team_id = t.id "
                "WHERE m.user_id = ? AND m.role IN ('owner', 'admin') "
                "ORDER BY t.created_at ASC, t.name ASC",
                (user_id,),
            ).fetchall()
        return [dict(row) for row in rows]

    def list_teams(self) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT * FROM teams ORDER BY created_at ASC, name ASC"
            ).fetchall()
        return [dict(row) for row in rows]

    def get_team(self, team_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM teams WHERE id = ?", (team_id,)).fetchone()
        return dict(row) if row else None

    def get_team_by_workspace(self, workspace_key: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM teams WHERE workspace_key = ?", (workspace_key,)
            ).fetchone()
        return dict(row) if row else None

    def get_team_by_normalized_name(self, normalized_name: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM teams WHERE normalized_name = ?", (normalized_name,)
            ).fetchone()
        return dict(row) if row else None

    def create_team(
        self,
        team_id: str,
        name: str,
        normalized_name: str,
        description: str,
        workspace_key: str,
        base_url: str,
        sealed_token: str,
        configured_by_id: str,
        configured_by_name: str,
        source_token_id: str = "",
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO teams("
                "id, name, normalized_name, description, workspace_key, base_url, "
                "sealed_token, configured_by_id, configured_by_name, created_by_id, "
                "created_by_name, source_token_id, created_at, updated_at"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (
                    team_id,
                    name,
                    normalized_name,
                    description,
                    workspace_key,
                    base_url,
                    sealed_token,
                    configured_by_id,
                    configured_by_name,
                    configured_by_id,
                    configured_by_name,
                    source_token_id,
                    now,
                    now,
                ),
            )

    def update_team(
        self,
        team_id: str,
        name: str,
        normalized_name: str,
        description: str,
        now: float | None = None,
    ) -> bool:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE teams SET name = ?, normalized_name = ?, description = ?, updated_at = ? "
                "WHERE id = ?",
                (name, normalized_name, description, now, team_id),
            )
        return cursor.rowcount > 0

    def update_team_sealed_token(
        self,
        team_id: str,
        sealed_token: str,
        now: float | None = None,
    ) -> bool:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE teams SET sealed_token = ?, updated_at = ? WHERE id = ?",
                (sealed_token, now, team_id),
            )
        return cursor.rowcount > 0

    def update_team_credentials(
        self,
        team_id: str,
        sealed_token: str,
        configured_by_id: str,
        configured_by_name: str,
        now: float | None = None,
    ) -> bool:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE teams SET sealed_token = ?, configured_by_id = ?, "
                "configured_by_name = ?, updated_at = ? WHERE id = ?",
                (sealed_token, configured_by_id, configured_by_name, now, team_id),
            )
        return cursor.rowcount > 0

    def save_team_token_meta(
        self,
        team_id: str,
        expires_at: str,
        permissions: list[str],
        checked_at: float | None = None,
        now: float | None = None,
    ) -> None:
        """Record a team token's expiry date and the read permissions it confirmed."""

        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            conn.execute(
                "UPDATE teams SET token_expires_at = ?, token_permissions = ?, "
                "token_checked_at = ?, updated_at = ? WHERE id = ?",
                (
                    (expires_at or "").strip(),
                    json.dumps(list(permissions), ensure_ascii=False),
                    float(checked_at if checked_at is not None else now),
                    now,
                    team_id,
                ),
            )

    def delete_team(self, team_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cursor = conn.execute("DELETE FROM teams WHERE id = ?", (team_id,))
        return cursor.rowcount > 0

    def set_team_logo(
        self,
        team_id: str,
        mime: str,
        blob: bytes,
        now: float | None = None,
    ) -> bool:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE teams SET logo_mime = ?, logo_blob = ?, logo_updated_at = ?, "
                "updated_at = ? WHERE id = ?",
                (mime, sqlite3.Binary(blob), now, now, team_id),
            )
        return cursor.rowcount > 0

    def clear_team_logo(self, team_id: str, now: float | None = None) -> bool:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            cursor = conn.execute(
                "UPDATE teams SET logo_mime = '', logo_blob = NULL, logo_updated_at = ?, "
                "updated_at = ? WHERE id = ?",
                (now, now, team_id),
            )
        return cursor.rowcount > 0

    def get_team_logo(self, team_id: str) -> tuple[str, bytes] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT logo_mime, logo_blob FROM teams WHERE id = ?", (team_id,)
            ).fetchone()
        if not row or not row["logo_mime"] or row["logo_blob"] is None:
            return None
        return str(row["logo_mime"]), bytes(row["logo_blob"])

    # ------------------------------------------------------------------- catalog
    def save_catalog(
        self, workspace_key: str, projects: list[dict[str, Any]], now: float | None = None
    ) -> None:
        """Replace the project/type catalog while keeping cached work items."""

        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        ids = [p["id"] for p in projects]
        with self._lock, self._connect() as conn:
            if ids:
                placeholders = ",".join("?" for _ in ids)
                conn.execute(
                    f"DELETE FROM projects WHERE workspace_key = ? AND project_id NOT IN ({placeholders})",
                    [workspace_key, *ids],
                )
            else:
                conn.execute("DELETE FROM projects WHERE workspace_key = ?", (workspace_key,))
            for project in projects:
                payload = {k: v for k, v in project.items() if k != "types"}
                types = project.get("types", [])
                conn.execute(
                    "INSERT INTO projects(workspace_key, project_id, payload, types_json, fetched_at) "
                    "VALUES (?, ?, ?, ?, ?) ON CONFLICT(workspace_key, project_id) DO UPDATE SET "
                    "payload = excluded.payload, types_json = excluded.types_json, "
                    "fetched_at = excluded.fetched_at",
                    (
                        workspace_key,
                        project["id"],
                        json.dumps(payload, ensure_ascii=False),
                        json.dumps(types, ensure_ascii=False),
                        now,
                    ),
                )
            conn.execute(
                "UPDATE workspaces SET catalog_synced_at = ?, updated_at = ? WHERE workspace_key = ?",
                (now, now, workspace_key),
            )

    def get_catalog(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT payload, types_json, fetched_at FROM projects "
                "WHERE workspace_key = ? ORDER BY project_id",
                (workspace_key,),
            ).fetchall()
        projects: list[dict[str, Any]] = []
        for row in rows:
            item = json.loads(row["payload"])
            item["types"] = json.loads(row["types_json"] or "[]")
            item["_fetched_at"] = row["fetched_at"]
            projects.append(item)
        return projects

    # ------------------------------------------------------------------ workitems
    def commit_refresh_snapshot(
        self,
        workspace_key: str,
        project_ids: list[str],
        items: list[dict[str, Any]],
        product_id: str | None,
        ship_tickets: list[dict[str, Any]],
        ship_ideas: list[dict[str, Any]],
        ship_relations: list[dict[str, Any]],
        now: float | None = None,
        workitem_relations: list[dict[str, Any]] | None = None,
        sprints: list[dict[str, Any]] | None = None,
    ) -> None:
        """Publish a complete refresh in one SQLite transaction.

        Readers keep seeing the previous rows until COMMIT; a failure anywhere
        in this method rolls back every table, including the sync metadata.
        """

        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            if project_ids:
                placeholders = ",".join("?" for _ in project_ids)
                conn.execute(
                    f"DELETE FROM workitems WHERE workspace_key = ? AND project_id IN ({placeholders})",
                    [workspace_key, *project_ids],
                )
            else:
                conn.execute("DELETE FROM workitems WHERE workspace_key = ?", (workspace_key,))
            conn.executemany(
                "INSERT INTO workitems(workspace_key, project_id, workitem_id, payload, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        workspace_key,
                        str(item.get("project", {}).get("id") or item.get("project_id") or ""),
                        str(item["id"]),
                        json.dumps(item, ensure_ascii=False),
                        now,
                    )
                    for item in items
                ],
            )
            if product_id:
                for table in ("ship_tickets", "ship_ideas", "ship_relations"):
                    conn.execute(f"DELETE FROM {table} WHERE workspace_key = ?", (workspace_key,))
                conn.executemany(
                    "INSERT INTO ship_tickets(workspace_key, product_id, ticket_id, payload, fetched_at) "
                    "VALUES (?, ?, ?, ?, ?)",
                    [
                        (
                            workspace_key,
                            product_id,
                            str(ticket["id"]),
                            json.dumps(ticket, ensure_ascii=False),
                            now,
                        )
                        for ticket in ship_tickets
                        if isinstance(ticket, dict) and ticket.get("id")
                    ],
                )
                conn.executemany(
                    "INSERT INTO ship_ideas(workspace_key, product_id, idea_id, payload, fetched_at) "
                    "VALUES (?, ?, ?, ?, ?)",
                    [
                        (
                            workspace_key,
                            product_id,
                            str(idea["id"]),
                            json.dumps(idea, ensure_ascii=False),
                            now,
                        )
                        for idea in ship_ideas
                        if isinstance(idea, dict) and idea.get("id")
                    ],
                )
                conn.executemany(
                    "INSERT OR REPLACE INTO ship_relations(workspace_key, product_id, relation_id, "
                    "principal_type, principal_id, target_type, target_id, payload, fetched_at) "
                    "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    [
                        (
                            workspace_key,
                            product_id,
                            str(relation.get("relation_id") or relation.get("id") or ""),
                            str(relation.get("principal_type") or ""),
                            str(relation.get("principal_id") or ""),
                            str(relation.get("target_type") or ""),
                            str(relation.get("target_id") or ""),
                            json.dumps(relation.get("payload", relation), ensure_ascii=False),
                            now,
                        )
                        for relation in ship_relations
                        if relation.get("relation_id") or relation.get("id")
                    ],
                )
            if workitem_relations is not None:
                conn.execute(
                    "DELETE FROM workitem_relations WHERE workspace_key = ?",
                    (workspace_key,),
                )
                relation_rows: list[tuple[Any, ...]] = []
                for relation in workitem_relations:
                    source_id = str(
                        relation.get("source_id")
                        or relation.get("feature_id")
                        or relation.get("principal_id")
                        or ""
                    )
                    target_id = str(
                        relation.get("target_id")
                        or relation.get("story_id")
                        or ""
                    )
                    relation_type = str(relation.get("relation_type") or "relate")
                    relation_id = str(
                        relation.get("relation_id")
                        or relation.get("id")
                        or f"{source_id}:{target_id}:{relation_type}"
                    )
                    if source_id and target_id:
                        relation_rows.append(
                            (
                                workspace_key,
                                relation_id,
                                source_id,
                                target_id,
                                relation_type,
                                now,
                            )
                        )
                if relation_rows:
                    conn.executemany(
                        "INSERT OR REPLACE INTO workitem_relations("
                        "workspace_key, relation_id, source_id, target_id, relation_type, fetched_at"
                        ") VALUES (?, ?, ?, ?, ?, ?)",
                        relation_rows,
                    )
            if sprints is not None:
                conn.execute(
                    "DELETE FROM sprints WHERE workspace_key = ?",
                    (workspace_key,),
                )
                sprint_rows: list[tuple[Any, ...]] = []
                for row in sprints:
                    if not isinstance(row, dict):
                        continue
                    payload = (
                        row.get("payload")
                        if isinstance(row.get("payload"), dict)
                        else row
                    )
                    project_id = str(
                        row.get("project_id")
                        or (payload.get("project") or {}).get("id")
                        or ""
                    )
                    sprint_id = str(row.get("sprint_id") or payload.get("id") or "")
                    if project_id and sprint_id:
                        sprint_rows.append(
                            (
                                workspace_key,
                                project_id,
                                sprint_id,
                                json.dumps(payload, ensure_ascii=False),
                                now,
                            )
                        )
                if sprint_rows:
                    conn.executemany(
                        "INSERT OR REPLACE INTO sprints("
                        "workspace_key, project_id, sprint_id, payload, fetched_at"
                        ") VALUES (?, ?, ?, ?, ?)",
                        sprint_rows,
                    )
            conn.execute(
                "UPDATE workspaces SET synced_at = ?, synced_projects = ?, "
                "synced_items = ?, updated_at = ? WHERE workspace_key = ?",
                (now, len(project_ids), len(items), now, workspace_key),
            )

    def replace_workitems(
        self,
        workspace_key: str,
        project_ids: list[str],
        items: list[dict[str, Any]],
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            if project_ids:
                placeholders = ",".join("?" for _ in project_ids)
                conn.execute(
                    f"DELETE FROM workitems WHERE workspace_key = ? AND project_id IN ({placeholders})",
                    [workspace_key, *project_ids],
                )
            else:
                conn.execute("DELETE FROM workitems WHERE workspace_key = ?", (workspace_key,))
            conn.executemany(
                "INSERT INTO workitems(workspace_key, project_id, workitem_id, payload, updated_at) "
                "VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        workspace_key,
                        str(item.get("project", {}).get("id") or item.get("project_id") or ""),
                        str(item["id"]),
                        json.dumps(item, ensure_ascii=False),
                        now,
                    )
                    for item in items
                ],
            )
            conn.execute(
                "UPDATE workspaces SET synced_at = ?, synced_projects = ?, "
                "synced_items = ?, updated_at = ? WHERE workspace_key = ?",
                (now, len(project_ids), len(items), now, workspace_key),
            )

    def list_workitems(
        self, workspace_key: str, project_ids: list[str] | None = None
    ) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            if project_ids is None:
                rows = conn.execute(
                    "SELECT payload FROM workitems WHERE workspace_key = ? ORDER BY workitem_id",
                    (workspace_key,),
                ).fetchall()
            elif not project_ids:
                return []
            else:
                placeholders = ",".join("?" for _ in project_ids)
                rows = conn.execute(
                    f"SELECT payload FROM workitems WHERE workspace_key = ? "
                    f"AND project_id IN ({placeholders}) ORDER BY workitem_id",
                    [workspace_key, *project_ids],
                ).fetchall()
        return [json.loads(row["payload"]) for row in rows]

    def get_workitem(self, workspace_key: str, workitem_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT payload FROM workitems WHERE workspace_key = ? AND workitem_id = ?",
                (workspace_key, workitem_id),
            ).fetchone()
        return json.loads(row["payload"]) if row else None

    # ---------------------------------------------------------------------- links
    def list_links(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT feature_id, story_id, created_at, created_by_id, created_by_name "
                "FROM links WHERE workspace_key = ? ORDER BY created_at DESC, feature_id, story_id",
                (workspace_key,),
            ).fetchall()
        return [dict(row) for row in rows]

    def add_link(
        self,
        workspace_key: str,
        feature_id: str,
        story_id: str,
        created_by_id: str,
        created_by_name: str,
        created_at: str,
    ) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "INSERT OR IGNORE INTO links(workspace_key, feature_id, story_id, created_at, "
                "created_by_id, created_by_name) VALUES (?, ?, ?, ?, ?, ?)",
                (
                    workspace_key,
                    feature_id,
                    story_id,
                    created_at,
                    created_by_id,
                    created_by_name,
                ),
            )
            return cur.rowcount > 0

    def remove_link(self, workspace_key: str, feature_id: str, story_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cur = conn.execute(
                "DELETE FROM links WHERE workspace_key = ? AND feature_id = ? AND story_id = ?",
                (workspace_key, feature_id, story_id),
            )
            return cur.rowcount > 0

    # ------------------------------------------------------ workitem relations
    def replace_workitem_relations(
        self,
        workspace_key: str,
        relations: list[dict[str, Any]],
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            conn.execute(
                "DELETE FROM workitem_relations WHERE workspace_key = ?",
                (workspace_key,),
            )
            rows: list[tuple[Any, ...]] = []
            for relation in relations:
                source_id = str(
                    relation.get("source_id")
                    or relation.get("feature_id")
                    or relation.get("principal_id")
                    or ""
                )
                target_id = str(
                    relation.get("target_id") or relation.get("story_id") or ""
                )
                relation_type = str(relation.get("relation_type") or "relate")
                relation_id = str(
                    relation.get("relation_id")
                    or relation.get("id")
                    or f"{source_id}:{target_id}:{relation_type}"
                )
                if source_id and target_id:
                    rows.append(
                        (
                            workspace_key,
                            relation_id,
                            source_id,
                            target_id,
                            relation_type,
                            now,
                        )
                    )
            if rows:
                conn.executemany(
                    "INSERT OR REPLACE INTO workitem_relations("
                    "workspace_key, relation_id, source_id, target_id, relation_type, fetched_at"
                    ") VALUES (?, ?, ?, ?, ?, ?)",
                    rows,
                )

    def list_workitem_relations(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT relation_id, source_id, target_id, relation_type, fetched_at "
                "FROM workitem_relations WHERE workspace_key = ? "
                "ORDER BY source_id, target_id, relation_id",
                (workspace_key,),
            ).fetchall()
        return [dict(row) for row in rows]

    def replace_sprints(
        self,
        workspace_key: str,
        sprints: list[dict[str, Any]],
        now: float | None = None,
    ) -> None:
        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM sprints WHERE workspace_key = ?", (workspace_key,))
            rows: list[tuple[Any, ...]] = []
            for row in sprints:
                if not isinstance(row, dict):
                    continue
                payload = (
                    row.get("payload") if isinstance(row.get("payload"), dict) else row
                )
                project_id = str(
                    row.get("project_id")
                    or (payload.get("project") or {}).get("id")
                    or ""
                )
                sprint_id = str(row.get("sprint_id") or payload.get("id") or "")
                if project_id and sprint_id:
                    rows.append(
                        (
                            workspace_key,
                            project_id,
                            sprint_id,
                            json.dumps(payload, ensure_ascii=False),
                            now,
                        )
                    )
            if rows:
                conn.executemany(
                    "INSERT OR REPLACE INTO sprints("
                    "workspace_key, project_id, sprint_id, payload, fetched_at"
                    ") VALUES (?, ?, ?, ?, ?)",
                    rows,
                )

    def list_sprints(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT project_id, sprint_id, payload, fetched_at FROM sprints "
                "WHERE workspace_key = ? ORDER BY project_id, sprint_id",
                (workspace_key,),
            ).fetchall()
        return [
            {
                "project_id": row["project_id"],
                "sprint_id": row["sprint_id"],
                "payload": json.loads(row["payload"]),
                "fetched_at": row["fetched_at"],
            }
            for row in rows
        ]

    def migrate_delivery_modes(self) -> None:
        """Preserve legacy local links while new teams use native relations."""

        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT workspace_key, settings_json FROM workspaces "
                "WHERE settings_json IS NOT NULL"
            ).fetchall()
            for row in rows:
                try:
                    settings = json.loads(row["settings_json"])
                except (TypeError, json.JSONDecodeError):
                    continue
                if not isinstance(settings, dict) or "delivery_mode" in settings:
                    continue
                has_links = (
                    conn.execute(
                        "SELECT 1 FROM links WHERE workspace_key = ? LIMIT 1",
                        (row["workspace_key"],),
                    ).fetchone()
                    is not None
                )
                settings["delivery_mode"] = "local" if has_links else "relation"
                conn.execute(
                    "UPDATE workspaces SET settings_json = ? WHERE workspace_key = ?",
                    (
                        json.dumps(settings, ensure_ascii=False),
                        row["workspace_key"],
                    ),
                )

    # -------------------------------------------------------------- Ship cache
    def save_ship_products(
        self, workspace_key: str, products: list[dict[str, Any]], now: float | None = None
    ) -> None:
        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            conn.execute("DELETE FROM ship_products WHERE workspace_key = ?", (workspace_key,))
            conn.executemany(
                "INSERT INTO ship_products(workspace_key, product_id, payload, fetched_at) "
                "VALUES (?, ?, ?, ?)",
                [
                    (
                        workspace_key,
                        str(product["id"]),
                        json.dumps(
                            {k: v for k, v in product.items() if not k.startswith("_")},
                            ensure_ascii=False,
                        ),
                        now,
                    )
                    for product in products
                    if isinstance(product, dict) and product.get("id")
                ],
            )

    def get_ship_products(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT payload FROM ship_products WHERE workspace_key = ? ORDER BY product_id",
                (workspace_key,),
            ).fetchall()
        return [json.loads(row["payload"]) for row in rows]

    def replace_ship_data(
        self,
        workspace_key: str,
        product_id: str,
        tickets: list[dict[str, Any]],
        ideas: list[dict[str, Any]],
        relations: list[dict[str, Any]],
        now: float | None = None,
    ) -> None:
        """Replace the cached Ship tickets/ideas/relations for a workspace.

        Only one product is active per workspace. Relations are normalised into
        principal/target columns so the board does not depend on PingCode's
        nested relation response shape.
        """

        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            for table in ("ship_tickets", "ship_ideas", "ship_relations"):
                conn.execute(f"DELETE FROM {table} WHERE workspace_key = ?", (workspace_key,))
            conn.executemany(
                "INSERT INTO ship_tickets(workspace_key, product_id, ticket_id, payload, fetched_at) "
                "VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        workspace_key,
                        product_id,
                        str(ticket["id"]),
                        json.dumps(ticket, ensure_ascii=False),
                        now,
                    )
                    for ticket in tickets
                    if isinstance(ticket, dict) and ticket.get("id")
                ],
            )
            conn.executemany(
                "INSERT INTO ship_ideas(workspace_key, product_id, idea_id, payload, fetched_at) "
                "VALUES (?, ?, ?, ?, ?)",
                [
                    (
                        workspace_key,
                        product_id,
                        str(idea["id"]),
                        json.dumps(idea, ensure_ascii=False),
                        now,
                    )
                    for idea in ideas
                    if isinstance(idea, dict) and idea.get("id")
                ],
            )
            conn.executemany(
                "INSERT OR REPLACE INTO ship_relations(workspace_key, product_id, relation_id, "
                "principal_type, principal_id, target_type, target_id, payload, fetched_at) "
                "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                [
                    (
                        workspace_key,
                        product_id,
                        str(relation.get("relation_id") or relation.get("id") or ""),
                        str(relation.get("principal_type") or ""),
                        str(relation.get("principal_id") or ""),
                        str(relation.get("target_type") or ""),
                        str(relation.get("target_id") or ""),
                        json.dumps(
                            relation.get("payload", relation), ensure_ascii=False
                        ),
                        now,
                    )
                    for relation in relations
                    if relation.get("relation_id") or relation.get("id")
                ],
            )

    def get_ship_data(self, workspace_key: str, product_id: str) -> dict[str, list[dict[str, Any]]]:
        with self._lock, self._connect() as conn:
            tickets = conn.execute(
                "SELECT payload FROM ship_tickets WHERE workspace_key = ? AND product_id = ? "
                "ORDER BY ticket_id",
                (workspace_key, product_id),
            ).fetchall()
            ideas = conn.execute(
                "SELECT payload FROM ship_ideas WHERE workspace_key = ? AND product_id = ? "
                "ORDER BY idea_id",
                (workspace_key, product_id),
            ).fetchall()
            relations = conn.execute(
                "SELECT relation_id, principal_type, principal_id, target_type, target_id, payload "
                "FROM ship_relations WHERE workspace_key = ? AND product_id = ? ORDER BY relation_id",
                (workspace_key, product_id),
            ).fetchall()
        return {
            "tickets": [json.loads(row["payload"]) for row in tickets],
            "ideas": [json.loads(row["payload"]) for row in ideas],
            "relations": [
                {
                    "relation_id": row["relation_id"],
                    "principal_type": row["principal_type"],
                    "principal_id": row["principal_id"],
                    "target_type": row["target_type"],
                    "target_id": row["target_id"],
                    "payload": json.loads(row["payload"]),
                }
                for row in relations
            ],
        }

    # --------------------------------------------------------------- whiteboard
    @staticmethod
    def _whiteboard_public(row: sqlite3.Row | None) -> dict[str, Any] | None:
        if row is None:
            return None
        try:
            scene = json.loads(row["scene_json"])
        except (TypeError, json.JSONDecodeError):
            scene = {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}}
        return {
            "title": row["title"],
            "scene": scene,
            "version": int(row["version"]),
            "updated_at": row["updated_at"],
            "updated_by_id": row["updated_by_id"],
            "updated_by_name": row["updated_by_name"],
        }

    def get_whiteboard(self, workspace_key: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM whiteboards WHERE workspace_key = ?",
                (workspace_key,),
            ).fetchone()
        return self._whiteboard_public(row)

    def save_whiteboard(
        self,
        workspace_key: str,
        title: str,
        scene: dict[str, Any],
        base_version: int,
        updated_by_id: str,
        updated_by_name: str,
        now: float | None = None,
    ) -> dict[str, Any] | None:
        """Compare-and-swap one shared board; None means a version conflict."""
        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT version FROM whiteboards WHERE workspace_key = ?",
                (workspace_key,),
            ).fetchone()
            current_version = int(row["version"]) if row else 0
            if int(base_version) != current_version:
                return None
            new_version = current_version + 1
            conn.execute(
                "INSERT INTO whiteboards(workspace_key, title, scene_json, version, updated_at, "
                "updated_by_id, updated_by_name) VALUES (?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(workspace_key) DO UPDATE SET title = excluded.title, "
                "scene_json = excluded.scene_json, version = excluded.version, "
                "updated_at = excluded.updated_at, updated_by_id = excluded.updated_by_id, "
                "updated_by_name = excluded.updated_by_name",
                (
                    workspace_key,
                    title,
                    json.dumps(scene, ensure_ascii=False, separators=(",", ":")),
                    new_version,
                    now,
                    updated_by_id,
                    updated_by_name,
                ),
            )
            saved = conn.execute(
                "SELECT * FROM whiteboards WHERE workspace_key = ?",
                (workspace_key,),
            ).fetchone()
        return self._whiteboard_public(saved)

    # ------------------------------------------------- whiteboard documents (R10)
    _WB_META_COLS = (
        "id, workspace_key, kind, quarter, owner_id, owner_name, shared, "
        "title, version, created_at, updated_at, updated_by_id, updated_by_name, "
        "locked_by_id, locked_by_name, locked_at"
    )

    @staticmethod
    def _whiteboard_doc_meta(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": row["id"],
            "kind": row["kind"],
            "quarter": row["quarter"],
            "owner_id": row["owner_id"],
            "owner_name": row["owner_name"],
            "shared": bool(row["shared"]),
            "title": row["title"],
            "version": int(row["version"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
            "updated_by_id": row["updated_by_id"],
            "updated_by_name": row["updated_by_name"],
            "locked_by_id": row["locked_by_id"],
            "locked_by_name": row["locked_by_name"],
            "locked_at": float(row["locked_at"] or 0),
        }

    @classmethod
    def _whiteboard_doc_full(cls, row: sqlite3.Row) -> dict[str, Any]:
        data = cls._whiteboard_doc_meta(row)
        try:
            scene = json.loads(row["scene_json"])
        except (TypeError, json.JSONDecodeError):
            scene = {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}}
        data["workspace_key"] = row["workspace_key"]
        data["scene"] = scene
        return data

    def list_whiteboard_docs(self, workspace_key: str) -> list[dict[str, Any]]:
        with self._lock, self._connect() as conn:
            rows = conn.execute(
                f"SELECT {self._WB_META_COLS} FROM whiteboard_docs "
                "WHERE workspace_key = ? ORDER BY updated_at DESC",
                (workspace_key,),
            ).fetchall()
        return [self._whiteboard_doc_meta(row) for row in rows]

    def get_whiteboard_doc(self, doc_id: str) -> dict[str, Any] | None:
        with self._lock, self._connect() as conn:
            row = conn.execute("SELECT * FROM whiteboard_docs WHERE id = ?", (doc_id,)).fetchone()
        return self._whiteboard_doc_full(row) if row else None

    def find_team_whiteboard(self, workspace_key: str, quarter: str) -> dict[str, Any] | None:
        """Team shared board for one quarter; adopts a legacy unassigned board once."""

        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM whiteboard_docs "
                "WHERE workspace_key = ? AND kind = 'team' AND quarter = ?",
                (workspace_key, quarter),
            ).fetchone()
            if row is not None:
                return self._whiteboard_doc_full(row)
            legacy = conn.execute(
                "SELECT * FROM whiteboard_docs "
                "WHERE workspace_key = ? AND kind = 'team' AND quarter = '' "
                "ORDER BY created_at ASC",
                (workspace_key,),
            ).fetchone()
            if legacy is None:
                return None
            conn.execute(
                "UPDATE whiteboard_docs SET quarter = ?, updated_at = ? WHERE id = ?",
                (quarter, time.time(), legacy["id"]),
            )
            row = conn.execute(
                "SELECT * FROM whiteboard_docs WHERE id = ?", (legacy["id"],)
            ).fetchone()
            return self._whiteboard_doc_full(row) if row else None

    def create_whiteboard_doc(
        self,
        doc_id: str,
        workspace_key: str,
        kind: str,
        quarter: str,
        owner_id: str,
        owner_name: str,
        shared: bool,
        title: str,
        scene: dict[str, Any],
        updated_by_id: str,
        updated_by_name: str,
        now: float | None = None,
    ) -> dict[str, Any]:
        now = now if now is not None else time.time()
        scene_json = json.dumps(scene, ensure_ascii=False, separators=(",", ":"))
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO whiteboard_docs("
                "id, workspace_key, kind, quarter, owner_id, owner_name, shared, title, "
                "scene_json, version, created_at, updated_at, updated_by_id, updated_by_name"
                ") VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)",
                (
                    doc_id,
                    workspace_key,
                    kind,
                    quarter,
                    owner_id,
                    owner_name,
                    1 if shared else 0,
                    title,
                    scene_json,
                    now,
                    now,
                    updated_by_id,
                    updated_by_name,
                ),
            )
            row = conn.execute(
                "SELECT * FROM whiteboard_docs WHERE id = ?", (doc_id,)
            ).fetchone()
        return self._whiteboard_doc_full(row)

    def save_whiteboard_doc(
        self,
        doc_id: str,
        title: str,
        scene: dict[str, Any],
        base_version: int,
        updated_by_id: str,
        updated_by_name: str,
        now: float | None = None,
    ) -> dict[str, Any] | None:
        now = now if now is not None else time.time()
        scene_json = json.dumps(scene, ensure_ascii=False, separators=(",", ":"))
        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT version FROM whiteboard_docs WHERE id = ?", (doc_id,)
            ).fetchone()
            if row is None:
                return None
            current_version = int(row["version"])
            if int(base_version) != current_version:
                return None
            conn.execute(
                "UPDATE whiteboard_docs SET title = ?, scene_json = ?, version = ?, "
                "updated_at = ?, updated_by_id = ?, updated_by_name = ? WHERE id = ?",
                (
                    title,
                    scene_json,
                    current_version + 1,
                    now,
                    updated_by_id,
                    updated_by_name,
                    doc_id,
                ),
            )
            saved = conn.execute(
                "SELECT * FROM whiteboard_docs WHERE id = ?", (doc_id,)
            ).fetchone()
        return self._whiteboard_doc_full(saved)

    def update_whiteboard_doc_meta(
        self,
        doc_id: str,
        title: str | None = None,
        shared: bool | None = None,
        now: float | None = None,
    ) -> dict[str, Any] | None:
        now = now if now is not None else time.time()
        sets: list[str] = []
        params: list[Any] = []
        if title is not None:
            sets.append("title = ?")
            params.append(title)
        if shared is not None:
            sets.append("shared = ?")
            params.append(1 if shared else 0)
        with self._lock, self._connect() as conn:
            if sets:
                sets.append("updated_at = ?")
                params.append(now)
                params.append(doc_id)
                conn.execute(
                    f"UPDATE whiteboard_docs SET {', '.join(sets)} WHERE id = ?", params
                )
            row = conn.execute(
                "SELECT * FROM whiteboard_docs WHERE id = ?", (doc_id,)
            ).fetchone()
        return self._whiteboard_doc_full(row) if row else None

    def set_whiteboard_lock(
        self,
        doc_id: str,
        locked: bool,
        user_id: str = "",
        user_name: str = "",
        now: float | None = None,
    ) -> dict[str, Any] | None:
        now = now if now is not None else time.time()
        with self._lock, self._connect() as conn:
            if locked:
                conn.execute(
                    "UPDATE whiteboard_docs SET locked_by_id = ?, locked_by_name = ?, "
                    "locked_at = ?, updated_at = ? WHERE id = ?",
                    (user_id, user_name, now, now, doc_id),
                )
            else:
                conn.execute(
                    "UPDATE whiteboard_docs SET locked_by_id = '', locked_by_name = '', "
                    "locked_at = 0, updated_at = ? WHERE id = ?",
                    (now, doc_id),
                )
        return self.get_whiteboard_doc(doc_id)

    def delete_whiteboard_doc(self, doc_id: str) -> bool:
        with self._lock, self._connect() as conn:
            cursor = conn.execute("DELETE FROM whiteboard_docs WHERE id = ?", (doc_id,))
        return cursor.rowcount > 0

    # ------------------------------------------------------------- member leaves
    def list_member_leaves(self, workspace_key: str) -> dict[str, dict[str, float]]:
        """Per-sprint leave hours: ``{period_id: {person_id: hours}}``."""

        with self._lock, self._connect() as conn:
            rows = conn.execute(
                "SELECT period_id, person_id, hours FROM member_leaves WHERE workspace_key = ?",
                (workspace_key,),
            ).fetchall()
        leaves: dict[str, dict[str, float]] = {}
        for row in rows:
            period_key = str(row["period_id"])
            leaves.setdefault(period_key, {})[str(row["person_id"])] = float(row["hours"])
        return leaves

    def set_member_leave(
        self,
        workspace_key: str,
        period_id: str,
        person_id: str,
        person_name: str,
        hours: float,
        updated_by_id: str = "",
        updated_by_name: str = "",
        now: float | None = None,
    ) -> float:
        """Upsert one person's leave hours for one sprint window."""

        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO member_leaves("
                "workspace_key, period_id, person_id, person_name, hours, updated_at, "
                "updated_by_id, updated_by_name) VALUES (?, ?, ?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(workspace_key, period_id, person_id) DO UPDATE SET "
                "person_name = excluded.person_name, hours = excluded.hours, "
                "updated_at = excluded.updated_at, updated_by_id = excluded.updated_by_id, "
                "updated_by_name = excluded.updated_by_name",
                (
                    workspace_key,
                    period_id,
                    person_id,
                    person_name,
                    float(hours),
                    now,
                    updated_by_id,
                    updated_by_name,
                ),
            )
        return float(hours)

    # -------------------------------------------------------------- team periods
    def get_team_periods(self, workspace_key: str) -> dict[str, str]:
        """Team-wide current quarter / sprint chosen by the owning Scrum Master."""

        with self._lock, self._connect() as conn:
            row = conn.execute(
                "SELECT quarter_period, sprint_period FROM team_periods WHERE workspace_key = ?",
                (workspace_key,),
            ).fetchone()
        if not row:
            return {"quarter": "", "sprint": ""}
        return {
            "quarter": str(row["quarter_period"] or ""),
            "sprint": str(row["sprint_period"] or ""),
        }

    def set_team_period(
        self,
        workspace_key: str,
        kind: str,
        period_id: str,
        updated_by_id: str = "",
        updated_by_name: str = "",
        now: float | None = None,
    ) -> dict[str, str]:
        now = now if now is not None else time.time()
        self.ensure_workspace(workspace_key, now)
        current = self.get_team_periods(workspace_key)
        current[kind] = period_id or ""
        with self._lock, self._connect() as conn:
            conn.execute(
                "INSERT INTO team_periods(workspace_key, quarter_period, sprint_period, "
                "updated_at, updated_by_id, updated_by_name) VALUES (?, ?, ?, ?, ?, ?) "
                "ON CONFLICT(workspace_key) DO UPDATE SET "
                "quarter_period = excluded.quarter_period, sprint_period = excluded.sprint_period, "
                "updated_at = excluded.updated_at, updated_by_id = excluded.updated_by_id, "
                "updated_by_name = excluded.updated_by_name",
                (
                    workspace_key,
                    current.get("quarter", ""),
                    current.get("sprint", ""),
                    now,
                    updated_by_id,
                    updated_by_name,
                ),
            )
        return current

    # ------------------------------------------------------------------ demo reset
    def reset_workspace(self, workspace_key: str) -> None:
        with self._lock, self._connect() as conn:
            for table in (
                "links",
                "workitems",
                "projects",
                "workspaces",
                "ship_products",
                "ship_tickets",
                "ship_ideas",
                "ship_relations",
                "workitem_relations",
                "sprints",
                "whiteboards",
                "whiteboard_docs",
                "member_leaves",
                "team_periods",
            ):
                conn.execute(f"DELETE FROM {table} WHERE workspace_key = ?", (workspace_key,))
