"""Configure the live Traceboard workspace for the RND acceptance dataset.

Uses a short-lived local API session created from the user's existing PAT
session (decrypted in memory only). Configures product + projects + type
mapping, syncs real PingCode data, then writes the local feature->story links.

    backend/.venv/Scripts/python.exe -X utf8 qa/configure_real_workspace.py
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.db import Database  # noqa: E402
from app.security import TokenCipher  # noqa: E402

BASE = "http://127.0.0.1:18080"
STATE_PATH = ROOT / "qa" / "real_env_projects.json"


def load_session() -> dict:
    db = Database(ROOT / "data" / "traceboard.sqlite3")
    cipher = TokenCipher(ROOT / "data", None)
    with db._connect() as conn:
        row = conn.execute("SELECT sealed FROM sessions ORDER BY created_at DESC LIMIT 1").fetchone()
    if not row:
        raise SystemExit("No Traceboard session found. Log into the web UI first.")
    return json.loads(cipher.decrypt(row["sealed"]))


def main() -> None:
    token_session = load_session()
    state = json.loads(STATE_PATH.read_text(encoding="utf-8"))
    with httpx.Client(base_url=BASE, timeout=90, follow_redirects=True) as client:
        login = client.post(
            "/api/session",
            json={"token": token_session["token"], "base_url": token_session["base_url"]},
        )
        login.raise_for_status()
        session = login.json()
        headers = {"X-CSRF-Token": session["csrf_token"]}

        catalog = client.get("/api/catalog", params={"refresh": "true"})
        catalog.raise_for_status()
        body = catalog.json()
        projects = {project["name"]: project for project in body["projects"]}
        products = {product["identifier"]: product for product in body["products"]}
        del projects  # names are only used for a quick sanity check below

        sts = next(project for project in body["projects"] if project["id"] == state["projects"]["RND"]["id"])
        delivery = next(project for project in body["projects"] if project["id"] == state["projects"]["DELIVERY"]["id"])
        product = next(product for product in body["products"] if product["id"] == state["product"]["id"])
        sts_types = {item["name"]: item["id"] for item in sts["types"]}
        delivery_types = {item["name"]: item["id"] for item in delivery["types"]}
        settings = {
            "product_id": product["id"],
            "parent_project_id": sts["id"],
            "requirement_type_ids": [],
            "feature_type_ids": [sts_types["特性"]],
            "child_projects": [
                {
                    "project_id": delivery["id"],
                    "story_type_ids": [delivery_types["用户故事"]],
                    "task_type_ids": [delivery_types["任务"]],
                }
            ],
        }
        saved = client.put("/api/settings", json=settings, headers=headers)
        if saved.status_code >= 400:
            raise RuntimeError(f"save settings failed: {saved.status_code} {saved.text[:700]}")
        print("settings saved", product["name"], sts["name"], delivery["name"])

        synced = client.post("/api/sync", headers=headers)
        if synced.status_code >= 400:
            raise RuntimeError(f"sync failed: {synced.status_code} {synced.text[:1000]}")
        sync_body = synced.json()
        print("sync:", {key: sync_body.get(key) for key in ("projects", "items", "ideas", "tickets")})

        # Remove all previous local links (they referenced the replaced dataset).
        existing = client.get("/api/links")
        existing.raise_for_status()
        for row in existing.json()["links"]:
            removed = client.delete(
                f"/api/links/{row['feature_id']}/{row['story_id']}", headers=headers
            )
            print("removed old link", row["feature_id"][-6:], row["story_id"][-6:], removed.status_code)

        for link in state["links"]:
            feature_id = state["features"][link["feature"]]["id"]
            story_id = state["stories"][link["story"]]["id"]
            response = client.post(
                "/api/links",
                json={"feature_id": feature_id, "story_id": story_id},
                headers=headers,
            )
            if response.status_code >= 400:
                raise RuntimeError(f"link {link} failed: {response.status_code} {response.text[:500]}")
        links_after = client.get("/api/links").json()
        print("local links:", links_after["count"], "valid:", links_after["valid_count"])

        for label, params in [
            ("2026-Q4", {"view": "quarter", "period": "2026-Q4"}),
            ("2027-Q1", {"view": "quarter", "period": "2027-Q1"}),
            ("sprint", {"view": "sprint"}),
        ]:
            response = client.get("/api/board", params=params)
            if response.status_code >= 400:
                raise RuntimeError(f"board {label} failed: {response.status_code} {response.text[:700]}")
            board = response.json()
            summary = board["summary"]
            print(
                label,
                "scope", board["scope"]["period_id"],
                "items", summary["total_items"],
                "issues", summary["issue_counts"],
                "groups", len(board["requirements"]) + len(board["orphan_features"]) + len(board["unlinked_stories"]),
                "orphans", [n["key"] for n in board["orphan_features"]],
                "unlinked", len(board["unlinked_stories"]),
            )
            if label == "2026-Q4":
                print("  2026-Q4 roots:", [(n["key"], n["title"], len(n["tickets"]), len(n["children"])) for n in board["requirements"]])
            if label == "2027-Q1":
                print("  2027-Q1 roots:", [(n["key"], n["title"], len(n["tickets"]), len(n["children"])) for n in board["requirements"]])

        # Only the short-lived API session is logged out; the user's browser session remains.
        logout = client.delete("/api/session", headers=headers)
        print("temp session logout", logout.status_code)


if __name__ == "__main__":
    main()
