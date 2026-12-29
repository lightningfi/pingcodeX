from __future__ import annotations

import csv
import io
import time
from datetime import date

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.demo_data import build_demo
from app.errors import UpstreamError

FIXED_TODAY = date(2026, 12, 26)


@pytest.fixture
def fixed_demo(client: TestClient, monkeypatch):
    original_seed = main_module.seed_demo

    def seed_fixed(db, workspace_key):
        return original_seed(db, workspace_key, FIXED_TODAY)

    monkeypatch.setattr(main_module, "seed_demo", seed_fixed)
    response = client.post("/api/session/demo")
    assert response.status_code == 200, response.text
    body = response.json()
    headers = {"X-CSRF-Token": body["csrf_token"]}
    return {"body": body, "headers": headers, "response": response}


class FakePingCodeClient:
    """In-process PingCode Open API v2 fake backed by the demo builder."""

    payload = build_demo(FIXED_TODAY)
    valid_token = "pc-test-token"

    def __init__(self, base_url, token, **kwargs):
        if token != self.valid_token:
            raise UpstreamError(
                401,
                "PINGCODE_UNAUTHORIZED",
                "PingCode 个人访问令牌无效、已过期，或未授予所需授权范围。",
            )
        self.base_url = base_url

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return None

    async def myself(self):
        return {
            "id": "pc-user-1",
            "name": "tester",
            "display_name": "测试用户",
            "email": "tester@corp.local",
            "timezone": "Asia/Shanghai",
        }

    async def list_projects(self):
        return [
            {key: value for key, value in project.items() if key != "types"}
            for project in self.payload["projects"]
        ]

    async def list_workitem_types(self, project_id):
        project = next(p for p in self.payload["projects"] if p["id"] == project_id)
        return project["types"]

    async def list_workitems(self, project_id):
        return [
            item
            for item in self.payload["workitems"]
            if item["project"]["id"] == project_id
        ]

    async def get_all(self, path, params=None, **_kwargs):
        if path == "/v2/ship/products":
            return [dict(product) for product in self.payload["ship_products"]]
        if path == "/v2/ship/tickets":
            return [
                ticket
                for ticket in self.payload["ship_tickets"]
                if ticket["product"]["id"] == params["product_id"]
            ]
        if path == "/v2/ship/ideas":
            return [
                idea
                for idea in self.payload["ship_ideas"]
                if idea["product"]["id"] == params["product_id"]
            ]
        if path == "/v2/relations":
            expected = (params["principal_type"], params["principal_id"], params["target_type"])
            rows = []
            for relation in self.payload["ship_relations"]:
                forward = (
                    relation["principal_type"],
                    relation["principal_id"],
                    relation["target_type"],
                    relation["target_id"],
                )
                reverse = (
                    relation["target_type"],
                    relation["target_id"],
                    relation["principal_type"],
                    relation["principal_id"],
                )
                if expected == forward[:3]:
                    pi, ti = forward[1], forward[3]
                elif expected == reverse[:3]:
                    pi, ti = reverse[1], reverse[3]
                else:
                    continue
                rows.append(
                    {
                        "id": relation["relation_id"],
                        "principal_type": params["principal_type"],
                        "principal": {"id": pi},
                        "target_type": params["target_type"],
                        "target": {"id": ti},
                    }
                )
            return rows
        raise AssertionError(f"Unexpected get_all path: {path}")


def test_unauthenticated_session_and_protected_endpoints(client):
    session = client.get("/api/session")
    assert session.status_code == 200
    assert session.json()["authenticated"] is False
    assert session.json()["allow_demo"] is True
    assert client.get("/api/health").json()["status"] == "ok"
    for path in (
        "/api/board",
        "/api/catalog",
        "/api/links",
        "/api/link-suggestions",
        "/api/workitems/search?role=feature",
        "/api/board/export.csv",
    ):
        response = client.get(path)
        assert response.status_code == 401, path
        assert response.json()["error"]["code"] == "SESSION_REQUIRED"
    response = client.post("/api/sync")
    assert response.status_code == 401
    response = client.put("/api/settings", json={})
    assert response.status_code == 401


def test_login_validation_does_not_echo_the_token(client):
    response = client.post("/api/session", json={"token": "abc"})
    assert response.status_code == 422
    body = response.json()
    assert body["error"]["code"] == "VALIDATION_ERROR"
    assert "abc" not in response.text
    assert all("input" not in entry and "ctx" not in entry for entry in body["error"]["details"])


def test_demo_session_cookie_and_board(fixed_demo, client):
    demo = fixed_demo
    body = demo["body"]
    assert body["authenticated"] is True
    assert body["demo"] is True
    assert body["user"]["name"] == "林知夏"
    assert body["workspace"]["has_settings"] is True
    assert body["workspace"]["synced_items"] == 46
    set_cookie = demo["response"].headers["set-cookie"].lower()
    assert "httponly" in set_cookie
    assert "samesite=lax" in set_cookie
    assert "secure" not in set_cookie

    session = client.get("/api/session").json()
    assert session["authenticated"] is True
    assert session["demo"] is True
    assert session["csrf_token"] == body["csrf_token"]
    assert session["user"]["id"] == "demo-user-lin"

    board = client.get("/api/board").json()
    assert board["scope"]["kind"] == "quarter"
    assert board["scope"]["period_id"] == "2026-Q4"
    assert board["summary"]["total_items"] == 50
    assert board["summary"]["issue_counts"]["error"] == 17
    assert board["summary"]["issue_counts"]["warning"] == 9
    assert board["summary"]["issue_counts"]["delivery"] == 6
    assert len(board["requirements"]) == 4
    assert all(node["source_kind"] == "ship_idea" for node in board["requirements"])
    assert [len(node["tickets"]) for node in board["requirements"]] == [2, 2, 1, 1]
    assert board["summary"]["estimate"]["total_hours"] == 278
    assert len(board["orphan_features"]) == 1
    assert len(board["unlinked_stories"]) == 1
    # The URL-independent default period is the current quarter from today's date.
    assert board["scope"]["label"] == "2026 Q4"

    sprint = client.get("/api/board?view=sprint").json()
    assert sprint["scope"]["kind"] == "sprint"
    assert sprint["summary"]["total_items"] == 16
    assert sprint["sprint_load"]["item_count"] == 13
    assert sprint["scope"]["period_id"] == "sprint:2026-12-17:2026-12-30"
    assert len(sprint["scope"]["sprint_ids"]) == 3

    period_board = client.get("/api/board?view=quarter&period=2026-Q4").json()
    assert period_board["scope"]["period_id"] == "2026-Q4"
    assert period_board["summary"]["total_items"] == 50


def test_planning_standards_roundtrip_and_validation(fixed_demo, client):
    headers = fixed_demo["headers"]
    catalog = client.get("/api/catalog")
    assert catalog.status_code == 200, catalog.text
    settings = catalog.json()["settings"]
    assert settings["capacity_hours_per_day"] == 8.0
    assert settings["capacity_workdays_per_week"] == 5
    assert settings["capacity_near_percent"] == 90
    assert settings["capacity_over_percent"] == 100
    assert settings["estimate_under_percent"] == 95

    payload = {
        **settings,
        "capacity_hours_per_day": 7.5,
        "capacity_workdays_per_week": 5,
        "capacity_near_percent": 85,
        "capacity_over_percent": 110,
        "estimate_under_percent": 90,
    }
    saved = client.put("/api/settings", json=payload, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["settings"]["capacity_hours_per_day"] == 7.5
    assert saved.json()["settings"]["capacity_near_percent"] == 85

    synced = client.post("/api/sync", headers=headers)
    assert synced.status_code == 200, synced.text
    sprint = client.get("/api/board?view=sprint").json()
    assert sprint["sprint_load"]["standards"] == {
        "capacity_hours_per_day": 7.5,
        "capacity_workdays_per_week": 5,
        "capacity_near_percent": 85,
        "capacity_over_percent": 110,
        "estimate_under_percent": 90,
    }
    assert sprint["sprint_load"]["capacity_hours"] == 75.0
    assert sprint["sprint_load"]["workdays"] == 10

    bad = {**payload, "capacity_near_percent": 120, "capacity_over_percent": 110}
    rejected = client.put("/api/settings", json=bad, headers=headers)
    assert rejected.status_code == 422
    bad_hours = {**payload, "capacity_hours_per_day": 0}
    assert client.put("/api/settings", json=bad_hours, headers=headers).status_code == 422


@pytest.mark.parametrize(
    ("path", "code"),
    [
        ("/api/board?view=quarter&period=2026-Q9", "INVALID_PERIOD"),
        ("/api/board?view=month", "INVALID_VIEW"),
        ("/api/board?view=sprint&period=missing", "PERIOD_NOT_FOUND"),
    ],
)
def test_board_rejects_invalid_periods(fixed_demo, client, path, code):
    response = client.get(path)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == code


def test_demo_catalog_and_validation_error_shape(fixed_demo, client):
    response = client.get("/api/catalog")
    assert response.status_code == 200
    catalog = response.json()
    assert catalog["source"] == "demo"
    assert len(catalog["projects"]) == 3
    assert {p["name"] for p in catalog["projects"]} == {
        "Nova 产品研发",
        "Orbit 客户端",
        "Atlas 服务端",
    }
    assert all(p["types"] for p in catalog["projects"])
    assert catalog["settings"]["parent_project_id"] == "demo-proj-nova"
    assert catalog["settings"]["product_id"] == "demo-product-nova"
    assert catalog["products"][0]["name"] == "Nova 客户服务云"
    # No internal cache fields are exposed to the browser.
    assert all(not any(key.startswith("_") for key in p) for p in catalog["projects"])


def test_settings_validation_and_sync_required_flow(fixed_demo, client):
    headers = fixed_demo["headers"]
    settings = client.get("/api/catalog").json()["settings"]

    invalid = {**settings, "parent_project_id": "not-a-project"}
    response = client.put("/api/settings", json=invalid, headers=headers)
    assert response.status_code == 400
    assert response.json()["error"]["code"] == "INVALID_SETTINGS"

    overlapping = {
        **settings,
        "requirement_type_ids": ["demo-type-nova-feature"],
        "feature_type_ids": ["demo-type-nova-feature"],
    }
    response = client.put("/api/settings", json=overlapping, headers=headers)
    assert response.status_code == 422
    assert response.json()["error"]["code"] == "VALIDATION_ERROR"

    response = client.put("/api/settings", json=settings, headers=headers)
    assert response.status_code == 200
    assert response.json()["workspace"]["synced_at"] is None
    assert response.json()["workspace"]["has_settings"] is True

    board = client.get("/api/board")
    assert board.status_code == 409
    assert board.json()["error"]["code"] == "SYNC_REQUIRED"

    response = client.post("/api/sync")
    assert response.status_code == 403
    assert response.json()["error"]["code"] == "CSRF_INVALID"

    synced = client.post("/api/sync", headers=headers)
    assert synced.status_code == 200
    assert synced.json()["items"] == 46
    assert synced.json()["ideas"] == 4
    assert synced.json()["tickets"] == 8
    assert synced.json()["projects"] == 3
    assert synced.json()["demo"] is True
    assert client.get("/api/board?view=quarter&period=2026-Q4").status_code == 200


def test_links_suggestions_crud_and_csrf(fixed_demo, client):
    headers = fixed_demo["headers"]
    links = client.get("/api/links").json()
    assert links["count"] == 12
    assert links["valid_count"] == 12
    assert links["invalid_count"] == 0

    suggestions = client.get("/api/link-suggestions").json()
    assert suggestions["count"] == 1
    candidate = suggestions["suggestions"][0]
    assert candidate["feature"]["key"] == "NOVA-203"
    assert candidate["story"]["key"] == "ATLAS-312"
    assert candidate["field"] == "description"
    assert "NOVA-203" in candidate["evidence"]
    assert "NOVA-203" in candidate["matched_key"]

    payload = {"feature_id": "demo-wi-nova-203", "story_id": "demo-wi-atlas-312"}
    assert client.post("/api/links", json=payload).status_code == 403
    assert client.post("/api/links", json=payload, headers=headers).status_code == 200

    duplicate = client.post("/api/links", json=payload, headers=headers)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "LINK_EXISTS"

    invalid_role = client.post(
        "/api/links",
        json={"feature_id": "demo-wi-atlas-302", "story_id": "demo-wi-orbit-301"},
        headers=headers,
    )
    assert invalid_role.status_code == 422
    assert invalid_role.json()["error"]["code"] == "INVALID_LINK"

    missing = client.post(
        "/api/links",
        json={"feature_id": "missing-feature", "story_id": "demo-wi-orbit-301"},
        headers=headers,
    )
    assert missing.status_code == 404
    assert missing.json()["error"]["code"] == "WORKITEM_NOT_FOUND"

    assert client.get("/api/links").json()["count"] == 13
    assert client.get("/api/link-suggestions").json()["count"] == 0
    board = client.get("/api/board?view=quarter&period=2026-Q4").json()
    trace = board["summary"]["traceability"]
    assert trace["features_linked"] == 6
    assert trace["features_without_story"] == 1
    assert all(
        issue["rule"] != "FEATURE_NO_STORY" or issue["workitem_id"] != "demo-wi-nova-203"
        for issue in board["issues"]
    )
    # Linking the suggestion reveals a real due-date violation against the new parent.
    assert any(
        issue["rule"] == "CHILD_DUE_AFTER_PARENT"
        and issue["workitem_id"] == "demo-wi-atlas-312"
        and issue["related_workitem_id"] == "demo-wi-nova-203"
        for issue in board["issues"]
    )

    delete_path = "/api/links/demo-wi-nova-203/demo-wi-atlas-312"
    assert client.delete(delete_path).status_code == 403
    assert client.delete(delete_path, headers=headers).status_code == 200
    assert client.get("/api/links").json()["count"] == 12
    assert client.get("/api/link-suggestions").json()["count"] == 1
    again = client.delete(delete_path, headers=headers)
    assert again.status_code == 404
    assert again.json()["error"]["code"] == "LINK_NOT_FOUND"


def test_workitem_search_roles_and_exact_identifier(fixed_demo, client):
    exact = client.get("/api/workitems/search?role=feature&q=NOVA-203").json()
    assert exact["total"] == 1
    assert exact["items"][0]["id"] == "demo-wi-nova-203"
    assert exact["items"][0]["role"] == "feature"

    story = client.get("/api/workitems/search?role=story&q=ATLAS-320").json()
    assert [entry["id"] for entry in story["items"]] == ["demo-wi-atlas-320"]
    # All story search results belong to delivery projects, never the parent project.
    stories = client.get("/api/workitems/search?role=story&q=&limit=200").json()
    assert stories["total"] == 12
    assert all(item["project"]["id"] != "demo-proj-nova" for item in stories["items"])
    assert {item["role"] for item in stories["items"]} == {"story"}

    invalid = client.get("/api/workitems/search?role=approver")
    assert invalid.status_code == 400
    assert invalid.json()["error"]["code"] == "INVALID_ROLE"


def test_board_csv_export(fixed_demo, client):
    response = client.get("/api/board/export.csv?view=quarter&period=2026-Q4")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == 'attachment; filename="traceboard-2026-Q4.csv"'
    assert response.content.startswith("\ufeff".encode("utf-8"))
    text = response.content.decode("utf-8-sig")
    rows = list(csv.reader(io.StringIO(text)))
    header = rows[0]
    assert header[:6] == ["计划周期", "层级路径", "层级深度", "工作项编号", "标题", "层级角色"]
    assert len(rows) > 51
    by_key = {row[3]: row for row in rows[1:]}
    assert by_key["NOVA-101"][1] == "NOVA-101"
    assert "未填写负责人" in by_key["ORBIT-402"][18]
    assert "子项早于父项开始：" in by_key["ATLAS-305"][18]
    assert by_key["ATLAS-305"][15] == "本地跨项目关联"


def test_logout_requires_csrf_and_invalidates_session(fixed_demo, client):
    headers = fixed_demo["headers"]
    assert client.delete("/api/session").status_code == 403
    response = client.delete("/api/session", headers=headers)
    assert response.status_code == 200
    assert response.json() == {"ok": True}
    assert client.get("/api/session").json()["authenticated"] is False
    assert client.get("/api/board").status_code == 401
    # A stale CSRF token cannot be reused after the session was deleted.
    assert client.post("/api/sync", headers=headers).status_code == 401


def test_real_pat_login_catalog_settings_and_sync_flow(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    response = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": "https://PingCode.Corp.Test/"},
    )
    assert response.status_code == 200, response.text
    body = response.json()
    headers = {"X-CSRF-Token": body["csrf_token"]}
    assert body["authenticated"] is True
    assert body["demo"] is False
    assert body["base_url"] == "https://pingcode.corp.test"
    assert body["user"]["name"] == "测试用户"
    assert body["workspace"]["has_settings"] is False
    assert "pc-test-token" not in response.text

    # First login has no workspace structure yet, so the catalog is fetched fresh.
    catalog = client.get("/api/catalog")
    assert catalog.status_code == 200, catalog.text
    catalog_body = catalog.json()
    assert catalog_body["source"] == "remote"
    assert len(catalog_body["projects"]) == 3
    assert [product["name"] for product in catalog_body["products"]] == ["Nova 客户服务云"]
    assert catalog_body["settings"] is None

    # A second call within the cache TTL does not need to call the upstream again.
    cached = client.get("/api/catalog").json()
    assert cached["source"] == "cache"
    assert len(cached["projects"]) == 3

    settings = FakePingCodeClient.payload["settings"]
    saved = client.put("/api/settings", json=settings, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["workspace"]["synced_at"] is None

    board_before_sync = client.get("/api/board")
    assert board_before_sync.status_code == 409
    assert board_before_sync.json()["error"]["code"] == "SYNC_REQUIRED"

    assert client.post("/api/sync").status_code == 403
    synced = client.post("/api/sync", headers=headers)
    assert synced.status_code == 200, synced.text
    assert synced.json()["items"] == 46
    assert synced.json()["ideas"] == 4
    assert synced.json()["tickets"] == 8
    assert synced.json()["projects"] == 3
    assert synced.json()["demo"] is False

    board = client.get("/api/board?view=quarter&period=2026-Q4")
    assert board.status_code == 200
    assert board.json()["summary"]["total_items"] == 50

    # A real workspace starts without local cross-project links. Add the demo
    # links through the API; once they exist the plan has the same shape as the
    # seeded demo workspace (including the portfolio date violations).
    assert client.get("/api/links").json()["count"] == 0
    for feature_id, story_id in FakePingCodeClient.payload["links"]:
        created = client.post(
            "/api/links",
            json={"feature_id": feature_id, "story_id": story_id},
            headers=headers,
        )
        assert created.status_code == 200, created.text
    board_after_links = client.get("/api/board?view=quarter&period=2026-Q4")
    assert board_after_links.status_code == 200
    assert board_after_links.json()["summary"]["issue_counts"]["error"] == 17
    assert board_after_links.json()["summary"]["issue_counts"]["warning"] == 9
    assert board_after_links.json()["summary"]["issue_counts"]["delivery"] == 6
    assert client.get("/api/links").json()["count"] == 12

    # Cache is stored under the normalized API root, encrypted and not token-bearing.
    db = client.app.state.db
    workspace_key = "pc:https://pingcode.corp.test"
    assert db.get_settings(workspace_key)["parent_project_id"] == "demo-proj-nova"
    assert len(db.list_workitems(workspace_key)) == 46
    ship_data = db.get_ship_data(workspace_key, FakePingCodeClient.payload["settings"]["product_id"])
    assert len(ship_data["ideas"]) == 4
    assert len(ship_data["tickets"]) == 8
    assert len(ship_data["relations"]) == 12
    raw_session = client.cookies.get("traceboard_session")
    assert raw_session and len(raw_session) > 20
    assert "pc-test-token" not in raw_session
    record = db.get_session(main_module.hash_secret(raw_session))
    assert record is not None
    assert "pc-test-token" not in record["sealed"]


def test_real_login_rejects_invalid_pat_and_does_not_create_session(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    response = client.post(
        "/api/session",
        json={"token": "definitely-wrong", "base_url": "https://pingcode.corp.test"},
    )
    assert response.status_code == 401
    body = response.json()
    assert body["error"]["code"] == "PINGCODE_UNAUTHORIZED"
    assert "definitely-wrong" not in response.text
    assert client.get("/api/session").json()["authenticated"] is False


def test_refresh_job_endpoints_report_progress_and_finish(fixed_demo, client):
    headers = fixed_demo["headers"]
    started = client.post("/api/sync/jobs", headers=headers)
    assert started.status_code == 200, started.text
    first = started.json()["job"]
    assert first["status"] in {"running", "succeeded"}
    assert first["started_by"] == "林知夏"
    assert 0 <= first["progress"] <= 100

    status: dict = {}
    deadline = time.time() + 5
    while time.time() < deadline:
        response = client.get("/api/sync/status")
        assert response.status_code == 200, response.text
        status = response.json()
        if status["active"] is None:
            break
        time.sleep(0.01)
    assert status["active"] is None, "demo refresh job did not finish"
    finished = status["last"]
    assert finished["id"] == first["id"]
    assert finished["status"] == "succeeded"
    assert finished["progress"] == 100
    assert finished["result"]["demo"] is True
    assert finished["result"]["items"] == 46

    # Once the previous job has left the single slot, a new trigger starts a
    # fresh job instead of joining the already-finished one.
    second = client.post("/api/sync/jobs", headers=headers).json()["job"]
    assert second["id"] != first["id"]
    for _ in range(500):
        if client.get("/api/sync/status").json()["active"] is None:
            break
        time.sleep(0.01)
    assert client.get("/api/sync/status").json()["last"]["id"] == second["id"]
