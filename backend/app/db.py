from __future__ import annotations

import json
import sqlite3
import threading
import time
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
                CREATE TABLE IF NOT EXISTS whiteboards (
                    workspace_key TEXT PRIMARY KEY,
                    title TEXT NOT NULL,
                    scene_json TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    updated_at REAL NOT NULL,
                    updated_by_id TEXT NOT NULL DEFAULT '',
                    updated_by_name TEXT NOT NULL DEFAULT ''
                );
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
                "whiteboards",
            ):
                conn.execute(f"DELETE FROM {table} WHERE workspace_key = ?", (workspace_key,))
