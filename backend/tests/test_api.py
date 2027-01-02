from __future__ import annotations

import csv
import io
import time
from datetime import date

import pytest
from fastapi.testclient import TestClient

import app.main as main_module
from app.demo_data import build_demo
from app.db import Database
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

    # Paths that simulate a token lacking a specific read scope.
    denied_paths: set[str] = set()

    def __init__(self, base_url, token, **kwargs):
        if token != self.valid_token:
            raise UpstreamError(
                401,
                "PINGCODE_UNAUTHORIZED",
                "PingCode 个人访问令牌无效、已过期，或未授予所需授权范围。",
            )
        self.base_url = base_url

    async def check_read(self, path, params=None):
        if path in type(self).denied_paths:
            raise UpstreamError(
                403,
                "PINGCODE_FORBIDDEN",
                f"PingCode 拒绝访问（HTTP 403）：当前令牌缺少「{path}」权限。",
            )
        return None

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

    async def list_workitem_relations(self, workitem_id):
        return []

    async def list_sprints(self, project_id):
        return []

    async def get_all(self, path, params=None, **_kwargs):
        if path == "/v2/pjm/projects":
            return [
                {key: value for key, value in project.items() if key != "types"}
                for project in self.payload["projects"]
            ]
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


def configure_team_settings(client, headers):
    """Save the data-source mapping so a team is open to members and share links."""

    response = client.put(
        "/api/settings",
        json=FakePingCodeClient.payload["settings"],
        headers=headers,
    )
    assert response.status_code == 200, response.text
    return response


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
    assert board["summary"]["issue_counts"]["error"] == 28
    assert board["summary"]["issue_counts"]["warning"] == 9
    assert board["summary"]["issue_counts"]["delivery"] == 6
    assert board["summary"]["issue_counts"]["iteration"] == 11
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


def test_sprint_leave_hours_deduct_personal_capacity_and_roll_up_to_quarter(fixed_demo, client):
    headers = fixed_demo["headers"]
    quarter_before = client.get("/api/board?view=quarter&period=2026-Q4").json()
    q_load = quarter_before["quarter_load"]
    assert q_load is not None
    assert q_load["capacity_hours"] == round(q_load["workdays"] * 8.0, 2)
    assert q_load["workdays"] > 50
    assert all(person["leave_hours"] == 0 for person in q_load["people"])

    sprint = client.get("/api/board?view=sprint").json()
    period_id = sprint["scope"]["period_id"]
    load = sprint["sprint_load"]
    target = next(
        person
        for person in load["people"]
        if person["id"] != "unassigned" and person["task_hours"] > 0
    )
    base_capacity = target["base_capacity_hours"]
    assert base_capacity == load["capacity_hours"]
    assert target["capacity_hours"] == base_capacity

    updated = client.put(
        "/api/sprint/leaves",
        json={
            "period_id": period_id,
            "person_id": target["id"],
            "person_name": target["name"],
            "hours": 8,
        },
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["leave"]["hours"] == 8.0

    sprint_after = client.get("/api/board?view=sprint").json()["sprint_load"]
    after = {person["id"]: person for person in sprint_after["people"]}[target["id"]]
    assert after["leave_hours"] == 8.0
    assert after["capacity_hours"] == round(base_capacity - 8.0, 2)
    assert after["ratio_percent"] == round(
        after["task_hours"] / after["capacity_hours"] * 100, 1
    )

    quarter_after = client.get("/api/board?view=quarter&period=2026-Q4").json()["quarter_load"]
    q_person = {person["id"]: person for person in quarter_after["people"]}[target["id"]]
    assert q_person["leave_hours"] == 8.0
    assert q_person["capacity_hours"] == round(quarter_after["capacity_hours"] - 8.0, 2)

    restored = client.put(
        "/api/sprint/leaves",
        json={
            "period_id": period_id,
            "person_id": target["id"],
            "person_name": target["name"],
            "hours": 0,
        },
        headers=headers,
    )
    assert restored.status_code == 200
    restored_load = client.get("/api/board?view=sprint").json()["sprint_load"]
    restored_person = {person["id"]: person for person in restored_load["people"]}[target["id"]]
    assert restored_person["leave_hours"] == 0.0
    assert restored_person["capacity_hours"] == base_capacity

    bad_period = client.put(
        "/api/sprint/leaves",
        json={"period_id": "2026-Q4", "person_id": target["id"], "person_name": "", "hours": 1},
        headers=headers,
    )
    assert bad_period.status_code == 422
    assert bad_period.json()["error"]["code"] == "INVALID_PERIOD"
    bad_target = client.put(
        "/api/sprint/leaves",
        json={"period_id": period_id, "person_id": "unassigned", "person_name": "未分配", "hours": 1},
        headers=headers,
    )
    assert bad_target.status_code == 422
    assert bad_target.json()["error"]["code"] == "INVALID_LEAVE_TARGET"
    negative = client.put(
        "/api/sprint/leaves",
        json={"period_id": period_id, "person_id": target["id"], "person_name": "", "hours": -1},
        headers=headers,
    )
    assert negative.status_code == 422

    assert client.delete("/api/session", headers=headers).status_code == 200
    anonymous = client.put(
        "/api/sprint/leaves",
        json={"period_id": period_id, "person_id": target["id"], "person_name": "", "hours": 1},
    )
    assert anonymous.status_code == 401


def test_planning_standards_roundtrip_and_validation(fixed_demo, client):
    headers = fixed_demo["headers"]
    catalog = client.get("/api/catalog")
    assert catalog.status_code == 200, catalog.text
    settings = catalog.json()["settings"]
    assert "capacity_hours_per_day" not in settings
    assert "capacity_workdays_per_week" not in settings
    assert settings["capacity_near_percent"] == 90
    assert settings["capacity_over_percent"] == 100
    assert settings["estimate_under_percent"] == 95

    payload = {
        **settings,
        "capacity_near_percent": 85,
        "capacity_over_percent": 110,
        "estimate_under_percent": 90,
    }
    saved = client.put("/api/settings", json=payload, headers=headers)
    assert saved.status_code == 200, saved.text
    assert saved.json()["settings"]["capacity_near_percent"] == 85

    synced = client.post("/api/sync", headers=headers)
    assert synced.status_code == 200, synced.text
    sprint = client.get("/api/board?view=sprint").json()
    assert sprint["sprint_load"]["standards"] == {
        "capacity_hours_per_day": 8.0,
        "capacity_workdays_per_week": 5,
        "capacity_source": "iteration",
        "capacity_near_percent": 85,
        "capacity_over_percent": 110,
        "estimate_under_percent": 90,
    }
    assert sprint["sprint_load"]["capacity_hours"] == 80.0
    assert sprint["sprint_load"]["workdays"] == 10

    bad = {**payload, "capacity_near_percent": 120, "capacity_over_percent": 110}
    rejected = client.put("/api/settings", json=bad, headers=headers)
    assert rejected.status_code == 422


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
    assert board_after_links.json()["summary"]["issue_counts"]["iteration"] == 0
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


def test_shared_workspace_setup_unlocks_anonymous_read_only_views(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)

    before = client.get("/api/session").json()
    assert before["authenticated"] is False
    assert before["shared"]["available"] is False
    assert client.get("/api/board").status_code == 401

    # First-run Scrum Master setup validates the PAT and persists it encrypted.
    response = client.post(
        "/api/setup/connect",
        json={
            "token": FakePingCodeClient.valid_token,
            "base_url": "https://pingcode.corp.test",
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    headers = {"X-CSRF-Token": body["csrf_token"]}
    assert body["authenticated"] is True
    assert body["can_manage"] is True
    assert "pc-test-token" not in response.text
    assert body["shared"]["available"] is True
    assert body["shared"]["configured"] is False
    assert body["shared"]["has_settings"] is False
    assert body["shared"]["configured_by_name"] == "测试用户"
    assert [check["key"] for check in body["permission_checks"]] == [
        "identity",
        "projects",
        "products",
    ]
    assert all(check["ok"] for check in body["permission_checks"])

    db = client.app.state.db
    shared = db.get_shared_workspace()
    assert shared is not None
    assert "pc-test-token" not in shared["sealed_token"]

    settings = FakePingCodeClient.payload["settings"]
    saved = client.put("/api/settings", json=settings, headers=headers)
    assert saved.status_code == 200, saved.text
    synced = client.post("/api/sync", headers=headers)
    assert synced.status_code == 200, synced.text
    for feature_id, story_id in FakePingCodeClient.payload["links"]:
        created = client.post(
            "/api/links",
            json={"feature_id": feature_id, "story_id": story_id},
            headers=headers,
        )
        assert created.status_code == 200, created.text

    # The session is only needed for management. Views keep working anonymously.
    assert client.delete("/api/session", headers=headers).status_code == 200
    after = client.get("/api/session").json()
    assert after["authenticated"] is False
    assert after["shared"]["configured"] is True
    assert after["shared"]["has_settings"] is True
    assert after["shared"]["synced_items"] == 46
    assert after["shared"]["configured_by_name"] == "测试用户"

    for path in (
        "/api/board?view=quarter&period=2026-Q4",
        "/api/board/export.csv?view=quarter&period=2026-Q4",
        "/api/links",
        "/api/link-suggestions",
        "/api/workitems/search?role=task&q=NOVA",
        "/api/sync/status",
    ):
        response = client.get(path)
        assert response.status_code == 200, (path, response.text)
    assert client.get("/api/board?view=quarter&period=2026-Q4").json()["summary"]["total_items"] == 50

    # Anonymous visitors can view, but must not mutate team configuration/data.
    assert client.put("/api/settings", json=settings).status_code == 401
    assert client.post("/api/sync/jobs").status_code == 401
    assert client.post("/api/sync").status_code == 401
    whiteboard = {
        "title": "团队共享白板",
        "scene": {"elements": [], "appState": {}},
        "base_version": 0,
    }
    # Anonymous viewers can read the planning whiteboard (read-only), but cannot edit.
    denied_board = client.put("/api/whiteboard", json=whiteboard)
    assert denied_board.status_code == 401
    assert denied_board.json()["error"]["code"] == "WHITEBOARD_LOGIN_REQUIRED"
    assert client.get("/api/whiteboard").status_code == 200
    feature_id, story_id = FakePingCodeClient.payload["links"][0]
    assert (
        client.post(
            "/api/links",
            json={"feature_id": feature_id, "story_id": story_id},
        ).status_code
        == 401
    )
    assert (
        client.delete(f"/api/links/{feature_id}/{story_id}").status_code == 401
    )

    # Once initialized, replacing the shared PAT requires the SM to log in first.
    locked = client.post(
        "/api/setup/connect",
        json={
            "token": FakePingCodeClient.valid_token,
            "base_url": "https://pingcode.corp.test",
        },
    )
    assert locked.status_code == 409
    assert locked.json()["error"]["code"] == "SETUP_LOCKED"

    team_id = body["active_team"]["id"]
    anonymous_credential = client.put(
        f"/api/teams/{team_id}/credential",
        json={"token": FakePingCodeClient.valid_token},
    )
    assert anonymous_credential.status_code == 401
    assert anonymous_credential.json()["error"]["code"] == "SESSION_REQUIRED"

    logged_in = client.post(
        "/api/session",
        json={
            "token": FakePingCodeClient.valid_token,
            "base_url": "https://pingcode.corp.test",
        },
    )
    assert logged_in.status_code == 200, logged_in.text
    authenticated = logged_in.json()
    assert authenticated["can_manage"] is True
    updated = client.post(
        "/api/setup/connect",
        json={
            "token": FakePingCodeClient.valid_token,
            "base_url": "https://pingcode.corp.test",
        },
        headers={"X-CSRF-Token": authenticated["csrf_token"]},
    )
    assert updated.status_code == 200, updated.text


def test_shared_workspace_non_owner_is_read_only(client, monkeypatch):
    class OtherUserPingCodeClient(FakePingCodeClient):
        async def myself(self):
            return {
                "id": "pc-user-2",
                "name": "另一位成员",
                "email": "other@corp.local",
                "timezone": "Asia/Shanghai",
            }

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    owner_headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    settings = FakePingCodeClient.payload["settings"]
    assert client.put("/api/settings", json=settings, headers=owner_headers).status_code == 200
    assert client.post("/api/sync", headers=owner_headers).status_code == 200
    assert client.delete("/api/session", headers=owner_headers).status_code == 200

    monkeypatch.setattr(main_module, "PingCodeClient", OtherUserPingCodeClient)
    login = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert login.status_code == 200, login.text
    body = login.json()
    assert body["user"]["id"] == "pc-user-2"
    assert body["can_manage"] is False
    other_headers = {"X-CSRF-Token": body["csrf_token"]}

    # The workspace is readable, but only its owning SM can manage it.
    assert client.get("/api/board").status_code == 200
    denied = client.put("/api/settings", json=settings, headers=other_headers)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "TEAM_OWNER_REQUIRED"
    denied_credential = client.put(
        f"/api/teams/{team_id}/credential",
        json={"token": FakePingCodeClient.valid_token},
        headers=other_headers,
    )
    assert denied_credential.status_code == 403
    assert denied_credential.json()["error"]["code"] == "TEAM_OWNER_REQUIRED"
    assert client.post("/api/sync/jobs", headers=other_headers).status_code == 403
    assert client.post("/api/sync", headers=other_headers).status_code == 403
    # Any team member may edit the shared planning whiteboard (R9a/C25).
    shared_whiteboard = client.put(
        "/api/whiteboard",
        json={"title": "x", "scene": {"elements": []}, "base_version": 0},
        headers=other_headers,
    )
    assert shared_whiteboard.status_code == 200, shared_whiteboard.text
    relogin = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
        headers=other_headers,
    )
    assert relogin.status_code == 403
    assert relogin.json()["error"]["code"] == "SCRUM_MASTER_REQUIRED"


def test_each_scrum_master_owns_only_the_team_they_created(client, monkeypatch):
    class OtherUserPingCodeClient(FakePingCodeClient):
        async def myself(self):
            return {
                "id": "pc-user-2",
                "name": "第二位 Scrum Master",
                "email": "second-sm@corp.local",
                "timezone": "Asia/Shanghai",
            }

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    owner_team = setup.json()["active_team"]
    owner_headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    settings = FakePingCodeClient.payload["settings"]
    assert client.put("/api/settings", json=settings, headers=owner_headers).status_code == 200
    assert client.post("/api/sync", headers=owner_headers).status_code == 200
    assert client.delete("/api/session", headers=owner_headers).status_code == 200

    # A second Scrum Master logs in with their own PingCode identity.
    monkeypatch.setattr(main_module, "PingCodeClient", OtherUserPingCodeClient)
    login = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert login.status_code == 200, login.text
    body = login.json()
    assert body["user"]["id"] == "pc-user-2"
    assert body["can_manage"] is False
    other_headers = {"X-CSRF-Token": body["csrf_token"]}

    # Scrum Masters see only teams they created; the other SM's team is hidden.
    listed = {team["id"]: team for team in client.get("/api/teams").json()["teams"]}
    assert owner_team["id"] not in listed

    # The second SM creates a team of their own and becomes its owner.
    created = client.post(
        "/api/teams",
        json={"name": "Second SM Team", "description": "第二位 SM 自己的团队"},
        headers=other_headers,
    )
    assert created.status_code == 200, created.text
    created_body = created.json()
    assert created_body["can_manage"] is True
    own_team = created_body["active_team"]
    assert own_team["can_manage"] is True
    assert own_team["id"] != owner_team["id"]
    own_headers = {"X-CSRF-Token": created_body["csrf_token"]}

    listed_after = {team["id"]: team for team in client.get("/api/teams").json()["teams"]}
    assert listed_after[own_team["id"]]["can_manage"] is True
    assert owner_team["id"] not in listed_after

    # Owners can configure and sync their own team.
    assert client.get("/api/catalog").status_code == 200
    assert client.put("/api/settings", json=settings, headers=own_headers).status_code == 200
    assert client.post("/api/sync", headers=own_headers).status_code == 200

    # But cannot rename, delete or re-credential a team created by someone else.
    denied_update = client.put(
        f"/api/teams/{owner_team['id']}",
        json={"name": "被改名", "description": ""},
        headers=own_headers,
    )
    assert denied_update.status_code == 403
    assert denied_update.json()["error"]["code"] == "TEAM_OWNER_REQUIRED"
    denied_delete = client.delete(f"/api/teams/{owner_team['id']}", headers=own_headers)
    assert denied_delete.status_code == 403
    denied_credential = client.put(
        f"/api/teams/{owner_team['id']}/credential",
        json={"token": FakePingCodeClient.valid_token},
        headers=own_headers,
    )
    assert denied_credential.status_code == 403
    assert denied_credential.json()["error"]["code"] == "TEAM_OWNER_REQUIRED"

    # Scrum Masters cannot switch into another SM's team (strict isolation).
    switched = client.post(
        "/api/session/team",
        json={"team_id": owner_team["id"]},
        headers=own_headers,
    )
    assert switched.status_code == 403
    assert switched.json()["error"]["code"] == "TEAM_SWITCH_FORBIDDEN"


def test_team_current_period_locks_other_users_to_the_pinned_quarter_and_sprint(
    client, monkeypatch
):
    class OtherUserPingCodeClient(FakePingCodeClient):
        async def myself(self):
            return {
                "id": "pc-user-2",
                "name": "另一位成员",
                "email": "other@corp.local",
                "timezone": "Asia/Shanghai",
            }

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    owner_headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    settings = FakePingCodeClient.payload["settings"]
    assert client.put("/api/settings", json=settings, headers=owner_headers).status_code == 200
    assert client.post("/api/sync", headers=owner_headers).status_code == 200

    quarter_board = client.get("/api/board?view=quarter").json()
    assert quarter_board["team_periods"] == {"quarter": None, "sprint": None, "locked": False}
    quarter_id = quarter_board["scope"]["period_id"]
    sprint_id = client.get("/api/board?view=sprint").json()["scope"]["period_id"]

    pinned_quarter = client.put(
        "/api/team/periods",
        json={"kind": "quarter", "period_id": quarter_id},
        headers=owner_headers,
    )
    assert pinned_quarter.status_code == 200, pinned_quarter.text
    assert pinned_quarter.json()["team_periods"]["quarter"] == quarter_id
    pinned_sprint = client.put(
        "/api/team/periods",
        json={"kind": "sprint", "period_id": sprint_id},
        headers=owner_headers,
    )
    assert pinned_sprint.status_code == 200, pinned_sprint.text
    assert pinned_sprint.json()["team_periods"]["sprint"] == sprint_id

    bad_quarter = client.put(
        "/api/team/periods",
        json={"kind": "quarter", "period_id": "2026-Q9"},
        headers=owner_headers,
    )
    assert bad_quarter.status_code == 422
    bad_sprint = client.put(
        "/api/team/periods",
        json={"kind": "sprint", "period_id": "sprint:2026-12-30:2026-12-17"},
        headers=owner_headers,
    )
    assert bad_sprint.status_code == 422

    # The owner is never locked and can still inspect another quarter.
    owner_other = client.get("/api/board?view=quarter&period=2026-Q1").json()
    assert owner_other["team_periods"]["locked"] is False
    assert owner_other["scope"]["period_id"] == "2026-Q1"
    assert client.delete("/api/session", headers=owner_headers).status_code == 200

    monkeypatch.setattr(main_module, "PingCodeClient", OtherUserPingCodeClient)
    login = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert login.status_code == 200, login.text
    other_headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    assert login.json()["can_manage"] is False
    team_id = login.json()["active_team"]["id"]

    locked_quarter = client.get("/api/board?view=quarter").json()
    assert locked_quarter["team_periods"] == {
        "quarter": quarter_id,
        "sprint": sprint_id,
        "locked": True,
    }
    assert locked_quarter["scope"]["period_id"] == quarter_id
    forced_quarter = client.get("/api/board?view=quarter&period=2026-Q1").json()
    assert forced_quarter["scope"]["period_id"] == quarter_id
    assert client.get("/api/board?view=sprint").json()["scope"]["period_id"] == sprint_id
    forced_sprint = client.get(
        "/api/board?view=sprint&period=sprint:2020-01-01:2020-01-10"
    ).json()
    assert forced_sprint["scope"]["period_id"] == sprint_id

    denied = client.put(
        "/api/team/periods",
        json={"kind": "quarter", "period_id": "2026-Q1"},
        headers=other_headers,
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "TEAM_OWNER_REQUIRED"

    # Anonymous member view through the direct team header is locked too.
    assert client.delete("/api/session", headers=other_headers).status_code == 200
    anonymous = client.get(
        "/api/board?view=quarter&period=2026-Q1",
        headers={"X-Team-Key": team_id},
    )
    assert anonymous.status_code == 200, anonymous.text
    assert anonymous.json()["team_periods"]["locked"] is True
    assert anonymous.json()["scope"]["period_id"] == quarter_id


def test_scrum_master_creates_teams_with_isolated_team_data(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    setup_body = setup.json()
    first_team = setup_body["active_team"]
    assert first_team is not None
    owner_headers = {"X-CSRF-Token": setup_body["csrf_token"]}
    first_team_id = first_team["id"]

    settings = FakePingCodeClient.payload["settings"]
    assert client.put("/api/settings", json=settings, headers=owner_headers).status_code == 200
    assert client.post("/api/sync", headers=owner_headers).status_code == 200
    feature_id, story_id = FakePingCodeClient.payload["links"][0]
    created_link = client.post(
        "/api/links",
        json={"feature_id": feature_id, "story_id": story_id},
        headers=owner_headers,
    )
    assert created_link.status_code == 200, created_link.text
    assert client.get("/api/links").json()["count"] == 1

    created = client.post(
        "/api/teams",
        json={"name": "DebugTeam", "description": "独立团队数据源"},
        headers=owner_headers,
    )
    assert created.status_code == 200, created.text
    created_body = created.json()
    second_team = created_body["active_team"]
    assert second_team is not None
    assert second_team["id"] != first_team_id
    assert second_team["name"] == "DebugTeam"
    assert created_body["workspace"]["has_settings"] is False
    second_headers = {"X-CSRF-Token": created_body["csrf_token"]}

    # A new team starts with its own empty settings/cache/link scope.
    assert client.get("/api/board").status_code == 409
    assert client.get("/api/links").status_code == 409
    assert client.get("/api/catalog").status_code == 200
    assert (
        client.put("/api/settings", json=settings, headers=second_headers).status_code
        == 200
    )
    assert client.post("/api/sync", headers=second_headers).status_code == 200
    assert client.get("/api/links").json()["count"] == 0
    assert (
        client.get("/api/board?view=quarter&period=2026-Q4")
        .json()["summary"]["total_items"]
        > 0
    )

    teams = client.get("/api/teams").json()["teams"]
    assert {team["name"] for team in teams} == {first_team["name"], "DebugTeam"}
    assert all(team["configured"] for team in teams)
    assert len([project for project in next(t for t in teams if t["id"] == second_team["id"])["projects"]]) == 3

    duplicate = client.post(
        "/api/teams",
        json={"name": "debug team", "description": ""},
        headers=second_headers,
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "TEAM_NAME_EXISTS"
    invalid_name = client.post(
        "/api/teams",
        json={"name": "bad/name", "description": ""},
        headers=second_headers,
    )
    assert invalid_name.status_code == 422

    # Switching teams changes the session workspace and its data scope.
    switched = client.post(
        "/api/session/team",
        json={"team_id": first_team_id},
        headers=second_headers,
    )
    assert switched.status_code == 200, switched.text
    first_active = switched.json()["active_team"]
    assert first_active["id"] == first_team_id
    first_headers = {"X-CSRF-Token": switched.json()["csrf_token"]}
    assert client.get("/api/links").json()["count"] == 1

    updated = client.put(
        f"/api/teams/{second_team['id']}",
        json={"name": "DebugTeam 改名", "description": "更新后的团队说明"},
        headers=first_headers,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["team"]["name"] == "DebugTeam 改名"
    assert updated.json()["team"]["description"] == "更新后的团队说明"

    # Team list remains SM-only; public resolution and read views use the team header.
    assert client.delete("/api/session", headers=first_headers).status_code == 200
    assert client.get("/api/teams").status_code == 401
    resolved = client.get("/api/teams/resolve", params={"key": "debugteam 改名"})
    assert resolved.status_code == 200, resolved.text
    assert resolved.json()["team"]["id"] == second_team["id"]
    assert resolved.json()["team"]["configured"] is True
    first_links = client.get("/api/links", headers={"X-Team-Key": first_team_id})
    second_links = client.get("/api/links", headers={"X-Team-Key": second_team["id"]})
    assert first_links.status_code == 200 and first_links.json()["count"] == 1
    assert second_links.status_code == 200 and second_links.json()["count"] == 0
    # Legacy anonymous calls without a team header keep resolving the first team.
    assert client.get("/api/links").json()["count"] == 1

    login = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert login.status_code == 200, login.text
    assert login.json()["active_team"]["id"] == first_team_id
    headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    assert client.delete(f"/api/teams/{second_team['id']}", headers=headers).status_code == 200
    remaining = client.get("/api/teams").json()["teams"]
    assert [team["id"] for team in remaining] == [first_team_id]
    assert client.get("/api/teams/resolve", params={"key": "DebugTeam 改名"}).status_code == 404


def test_team_data_sources_and_credentials_are_independent(client, monkeypatch):
    """Each team keeps its own PAT, project mapping and local delivery links."""

    class MultiTokenPingCodeClient(FakePingCodeClient):
        valid_tokens = {FakePingCodeClient.valid_token, "pc-team-b-token"}
        used_tokens: list[str] = []

        def __init__(self, base_url, token, **_kwargs):
            if token not in self.valid_tokens:
                raise UpstreamError(
                    401,
                    "PINGCODE_UNAUTHORIZED",
                    "PingCode 个人访问令牌无效、已过期，或未授予所需授权范围。",
                )
            self.base_url = base_url
            self.token = token
            type(self).used_tokens.append(token)

    MultiTokenPingCodeClient.used_tokens.clear()
    monkeypatch.setattr(main_module, "PingCodeClient", MultiTokenPingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    setup_body = setup.json()
    team_a = setup_body["active_team"]
    headers_a = {"X-CSRF-Token": setup_body["csrf_token"]}
    settings = FakePingCodeClient.payload["settings"]
    old_link = FakePingCodeClient.payload["links"][0]
    new_link = FakePingCodeClient.payload["links"][2]

    # Team A uses both delivery projects and its own feature -> story link.
    assert client.put("/api/settings", json=settings, headers=headers_a).status_code == 200
    assert client.post("/api/sync", headers=headers_a).status_code == 200
    assert (
        client.post(
            "/api/links",
            json={"feature_id": old_link[0], "story_id": old_link[1]},
            headers=headers_a,
        ).status_code
        == 200
    )

    created = client.post(
        "/api/teams",
        json={"name": "Orbit 独立数据源", "description": "只关联 Orbit 交付项目"},
        headers=headers_a,
    )
    assert created.status_code == 200, created.text
    created_body = created.json()
    team_b = created_body["active_team"]
    headers_b = {"X-CSRF-Token": created_body["csrf_token"]}
    assert client.get("/api/catalog").status_code == 200
    settings_b = {
        **settings,
        "child_projects": [
            child
            for child in settings["child_projects"]
            if child["project_id"] == "demo-proj-orbit"
        ],
    }
    assert len(settings_b["child_projects"]) == 1
    assert client.put("/api/settings", json=settings_b, headers=headers_b).status_code == 200
    assert client.post("/api/sync", headers=headers_b).status_code == 200
    assert client.get("/api/links").json()["count"] == 0
    assert (
        client.post(
            "/api/links",
            json={"feature_id": new_link[0], "story_id": new_link[1]},
            headers=headers_b,
        ).status_code
        == 200
    )
    links_b = client.get("/api/links").json()["links"]
    assert {(row["feature_id"], row["story_id"]) for row in links_b} == {tuple(new_link)}

    # A wrong PAT is rejected and the existing team credential remains usable.
    wrong = client.put(
        f"/api/teams/{team_b['id']}/credential",
        json={"token": "pc-wrong-token"},
        headers=headers_b,
    )
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "PINGCODE_UNAUTHORIZED"
    assert "pc-wrong-token" not in wrong.text
    refreshed_b = client.get("/api/catalog?refresh=true")
    assert refreshed_b.status_code == 200, refreshed_b.text
    assert MultiTokenPingCodeClient.used_tokens[-1] == FakePingCodeClient.valid_token

    # Only team B gets the replacement token, including its refreshed catalog.
    updated = client.put(
        f"/api/teams/{team_b['id']}/credential",
        json={"token": "pc-team-b-token"},
        headers=headers_b,
    )
    assert updated.status_code == 200, updated.text
    assert updated.json()["team"]["id"] == team_b["id"]
    assert updated.json()["team"]["base_url"] == base_url
    assert "pc-team-b-token" not in updated.text
    switched_b = client.post(
        "/api/session/team",
        json={"team_id": team_b["id"]},
        headers=headers_b,
    )
    assert switched_b.status_code == 200, switched_b.text
    headers_b = {"X-CSRF-Token": switched_b.json()["csrf_token"]}
    refreshed_b = client.get("/api/catalog?refresh=true")
    assert refreshed_b.status_code == 200, refreshed_b.text
    assert MultiTokenPingCodeClient.used_tokens[-1] == "pc-team-b-token"

    # Team A still uses its original PAT, project mapping and local link.
    switched_a = client.post(
        "/api/session/team",
        json={"team_id": team_a["id"]},
        headers=headers_b,
    )
    assert switched_a.status_code == 200, switched_a.text
    headers_a = {"X-CSRF-Token": switched_a.json()["csrf_token"]}
    refreshed_a = client.get("/api/catalog?refresh=true")
    assert refreshed_a.status_code == 200, refreshed_a.text
    assert MultiTokenPingCodeClient.used_tokens[-1] == FakePingCodeClient.valid_token
    assert len(refreshed_a.json()["settings"]["child_projects"]) == 2
    links_a = client.get("/api/links").json()["links"]
    assert {(row["feature_id"], row["story_id"]) for row in links_a} == {tuple(old_link)}

    # Switching back to team B retains both its new token and its narrower scope.
    switched_b = client.post(
        "/api/session/team",
        json={"team_id": team_b["id"]},
        headers=headers_a,
    )
    assert switched_b.status_code == 200, switched_b.text
    headers_b = {"X-CSRF-Token": switched_b.json()["csrf_token"]}
    catalog_b = client.get("/api/catalog?refresh=true")
    assert catalog_b.status_code == 200, catalog_b.text
    assert [child["project_id"] for child in catalog_b.json()["settings"]["child_projects"]] == [
        "demo-proj-orbit"
    ]
    links_b = client.get("/api/links").json()["links"]
    assert {(row["feature_id"], row["story_id"]) for row in links_b} == {tuple(new_link)}


def test_data_only_token_can_be_bound_and_then_log_in_to_its_team(client, monkeypatch):
    """A PAT without PingCode identity scope works after explicit SM binding."""

    data_token = "pc-data-only-team-token"
    unbound_token = "pc-unbound-data-token"

    class DataOnlyTokenClient(FakePingCodeClient):
        accepted_tokens = {FakePingCodeClient.valid_token, data_token, unbound_token}

        def __init__(self, base_url, token, **_kwargs):
            if token not in self.accepted_tokens:
                raise UpstreamError(401, "PINGCODE_UNAUTHORIZED", "令牌无效。")
            self.base_url = base_url
            self.token = token

        async def myself(self):
            if self.token in {data_token, unbound_token}:
                raise UpstreamError(
                    403,
                    "PINGCODE_FORBIDDEN",
                    "PingCode 拒绝访问（403），当前账号无权访问该项目或接口。",
                )
            return await super().myself()

    monkeypatch.setattr(main_module, "PingCodeClient", DataOnlyTokenClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    setup_body = setup.json()
    owner_id = setup_body["user"]["id"]
    team_id = setup_body["active_team"]["id"]
    owner_headers = {"X-CSRF-Token": setup_body["csrf_token"]}
    assert (
        client.put(
            "/api/settings",
            json=FakePingCodeClient.payload["settings"],
            headers=owner_headers,
        ).status_code
        == 200
    )

    # Binding only needs the PAT's project/product read permissions. The
    # platform SM is established by the existing authenticated session.
    bound = client.put(
        f"/api/teams/{team_id}/credential",
        json={"token": data_token},
        headers=owner_headers,
    )
    assert bound.status_code == 200, bound.text
    assert bound.json()["team"]["id"] == team_id
    assert data_token not in bound.text

    # Legacy reauthentication with a logged-in owner preserves that identity too.
    reauth = client.post(
        "/api/setup/connect",
        json={"token": data_token, "base_url": base_url},
        headers=owner_headers,
    )
    assert reauth.status_code == 200, reauth.text
    assert reauth.json()["user"]["id"] == owner_id
    assert data_token not in reauth.text
    reauth_headers = {"X-CSRF-Token": reauth.json()["csrf_token"]}
    assert client.delete("/api/session", headers=reauth_headers).status_code == 200

    # Once bound server-side, the data-only PAT can log in to that team as its
    # owner without calling /v2/myself.
    login = client.post(
        "/api/session",
        json={"token": data_token, "base_url": base_url},
    )
    assert login.status_code == 200, login.text
    login_body = login.json()
    assert login_body["active_team"]["id"] == team_id
    assert login_body["user"]["id"] == owner_id
    assert login_body["can_manage"] is True
    assert data_token not in login.text
    login_headers = {"X-CSRF-Token": login_body["csrf_token"]}
    assert client.get("/api/teams").status_code == 200
    assert client.get("/api/catalog?refresh=true").status_code == 200
    assert client.delete("/api/session", headers=login_headers).status_code == 200

    # An unbound data-only PAT cannot establish an owner identity and receives
    # an actionable error instead of a generic 403.
    rejected = client.post(
        "/api/session",
        json={"token": unbound_token, "base_url": base_url},
    )
    assert rejected.status_code == 403
    assert rejected.json()["error"]["code"] == "PINGCODE_IDENTITY_FORBIDDEN"
    message = rejected.json()["error"]["message"]
    assert "access_token" in message
    assert "个人身份读取" in message
    assert "绑定" in message
    assert unbound_token not in rejected.text
    assert client.get("/api/session").json()["authenticated"] is False


def test_relation_delivery_mode_syncs_native_feature_story_relations(client, monkeypatch):
    class RelationPingCodeClient(FakePingCodeClient):
        async def list_workitem_relations(self, workitem_id):
            if workitem_id == "demo-wi-nova-201":
                return [
                    {
                        "id": "demo-workitem-rel-1",
                        "relation_type": "relate",
                        "target_work_item": {"id": "demo-wi-orbit-301"},
                    }
                ]
            return []

    monkeypatch.setattr(main_module, "PingCodeClient", RelationPingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    setup_body = setup.json()
    headers = {"X-CSRF-Token": setup_body["csrf_token"]}
    team_id = setup_body["active_team"]["id"]
    settings = {
        **FakePingCodeClient.payload["settings"],
        "delivery_mode": "relation",
    }
    for child in settings["child_projects"]:
        child["story_type_ids"] = list(child["story_type_ids"])
        child["task_type_ids"] = list(child["task_type_ids"])
    assert client.put("/api/settings", json=settings, headers=headers).status_code == 200
    assert client.post("/api/sync", headers=headers).status_code == 200
    assert client.get("/api/links").json()["count"] == 0

    db = client.app.state.db
    team = db.get_team(team_id)
    assert team is not None
    stored = db.list_workitem_relations(team["workspace_key"])
    assert [
        (row["source_id"], row["target_id"], row["relation_type"]) for row in stored
    ] == [("demo-wi-nova-201", "demo-wi-orbit-301", "relate")]

    board_response = client.get("/api/board?view=quarter&period=2026-Q4")
    assert board_response.status_code == 200, board_response.text
    board = board_response.json()
    assert board["delivery_mode"] == "relation"

    def walk(nodes):
        for node in nodes:
            yield node
            yield from walk(node.get("children", []))

    nodes = list(walk(board["requirements"]))
    feature = next(node for node in nodes if node["key"] == "NOVA-201")
    assert any(child["key"] == "ORBIT-301" for child in feature["children"])


def test_syncs_project_sprints_and_uses_them_for_iteration_checks(client, monkeypatch):
    class SprintPingCodeClient(FakePingCodeClient):
        async def list_sprints(self, project_id):
            sprints: dict[str, dict] = {}
            for item in self.payload["workitems"]:
                if item["project"]["id"] != project_id:
                    continue
                sprint = item.get("sprint")
                if isinstance(sprint, dict) and sprint.get("id"):
                    sprints[str(sprint["id"])] = sprint
            return list(sprints.values())

    monkeypatch.setattr(main_module, "PingCodeClient", SprintPingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    setup_body = setup.json()
    headers = {"X-CSRF-Token": setup_body["csrf_token"]}
    team_id = setup_body["active_team"]["id"]
    settings = FakePingCodeClient.payload["settings"]
    assert client.put("/api/settings", json=settings, headers=headers).status_code == 200
    assert client.post("/api/sync", headers=headers).status_code == 200
    for feature_id, story_id in FakePingCodeClient.payload["links"]:
        assert (
            client.post(
                "/api/links",
                json={"feature_id": feature_id, "story_id": story_id},
                headers=headers,
            ).status_code
            == 200
        )

    db = client.app.state.db
    team = db.get_team(team_id)
    assert team is not None
    assert len(db.list_sprints(team["workspace_key"])) >= 2

    # On 2026-12-26 the real planning default is 2027 Q1 (preparation window).
    default_board = client.get("/api/board")
    assert default_board.status_code == 200, default_board.text
    assert default_board.json()["scope"]["period_id"] == "2027-Q1"

    board = client.get("/api/board?view=quarter&period=2026-Q4").json()
    assert board["summary"]["issue_counts"]["iteration"] == 11
    assert board["summary"]["issue_counts"]["error"] == 28
    iteration_issues = [
        issue for issue in board["issues"] if issue["category"] == "iteration"
    ]
    assert {issue["rule"] for issue in iteration_issues} == {
        "SPRINT_ASSIGNMENT_MISMATCH",
        "SPRINT_NOT_ASSIGNED",
        "SPRINT_EXPECTED_NOT_FOUND",
    }
    assert all("期望迭代" in issue["message"] for issue in iteration_issues)


def test_delivery_mode_migration_preserves_existing_local_links(tmp_path):
    db = Database(tmp_path / "traceboard.sqlite3")
    db.ensure_workspace("pc:legacy")
    db.save_settings("pc:legacy", {"parent_project_id": "p"})
    assert db.add_link(
        "pc:legacy",
        "feature-1",
        "story-1",
        "owner",
        "Owner",
        "2026-01-01T00:00:00+00:00",
    )
    db.ensure_workspace("pc:fresh")
    db.save_settings("pc:fresh", {"parent_project_id": "p"})

    db.migrate_delivery_modes()

    legacy = db.get_settings("pc:legacy")
    fresh = db.get_settings("pc:fresh")
    assert legacy is not None and legacy["delivery_mode"] == "local"
    assert fresh is not None and fresh["delivery_mode"] == "relation"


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


def test_session_exposes_lan_addresses_for_share_links(client):
    anonymous = client.get("/api/session")
    assert anonymous.status_code == 200
    assert isinstance(anonymous.json().get("lan_addresses"), list)
    demo = client.post("/api/session/demo")
    assert demo.status_code == 200
    addresses = demo.json().get("lan_addresses")
    assert isinstance(addresses, list)
    assert all(isinstance(item, str) and not item.startswith("127.") for item in addresses)


def test_team_logo_upload_clear_and_permissions(client, monkeypatch):
    class OtherUserPingCodeClient(FakePingCodeClient):
        async def myself(self):
            return {
                "id": "pc-user-2",
                "name": "另一位成员",
                "email": "other@corp.local",
                "timezone": "Asia/Shanghai",
            }

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    assert setup.json()["active_team"]["has_logo"] is False
    assert client.get(f"/api/teams/{team_id}/logo").status_code == 404

    png = (
        "data:image/png;base64,"
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=="
    )
    uploaded = client.put(f"/api/teams/{team_id}/logo", json={"logo": png}, headers=headers)
    assert uploaded.status_code == 200, uploaded.text
    assert uploaded.json()["team"]["has_logo"] is True
    assert uploaded.json()["team"]["logo_updated_at"] > 0

    logo = client.get(f"/api/teams/{team_id}/logo")
    assert logo.status_code == 200
    assert logo.headers["content-type"].startswith("image/png")
    assert logo.content.startswith(b"\x89PNG")

    bad = client.put(
        f"/api/teams/{team_id}/logo",
        json={"logo": "data:image/png;base64,bm90YXBuZw=="},
        headers=headers,
    )
    assert bad.status_code == 422
    assert bad.json()["error"]["code"] == "INVALID_TEAM_LOGO"
    bad_type = client.put(
        f"/api/teams/{team_id}/logo",
        json={"logo": "data:text/plain;base64,aGk="},
        headers=headers,
    )
    assert bad_type.status_code == 422

    assert client.delete("/api/session", headers=headers).status_code == 200
    anonymous = client.put(f"/api/teams/{team_id}/logo", json={"logo": png})
    assert anonymous.status_code == 401

    monkeypatch.setattr(main_module, "PingCodeClient", OtherUserPingCodeClient)
    login = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    other_headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    denied = client.put(f"/api/teams/{team_id}/logo", json={"logo": png}, headers=other_headers)
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "TEAM_OWNER_REQUIRED"

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    relogin = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    owner_headers = {"X-CSRF-Token": relogin.json()["csrf_token"]}
    cleared = client.put(
        f"/api/teams/{team_id}/logo", json={"logo": None}, headers=owner_headers
    )
    assert cleared.status_code == 200, cleared.text
    assert cleared.json()["team"]["has_logo"] is False
    assert client.get(f"/api/teams/{team_id}/logo").status_code == 404
def test_anonymous_team_viewer_can_read_and_edit_team_whiteboard(
    client, monkeypatch
):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    def scene(marker: str) -> dict:
        return {
            "type": "excalidraw",
            "version": 2,
            "elements": [
                {
                    "id": marker,
                    "type": "rectangle",
                    "x": 10,
                    "y": 20,
                    "width": 280,
                    "height": 120,
                    "customData": {"traceboard": {"kind": "pingcode-workitem", "key": "NOVA-201"}},
                }
            ],
            "appState": {"viewBackgroundColor": "#ffffff"},
            "files": {},
        }

    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    configure_team_settings(client, headers)
    saved = client.put(
        "/api/whiteboard",
        json={"title": "团队白板", "scene": scene("owner-card"), "base_version": 0},
        headers=headers,
    )
    assert saved.status_code == 200, saved.text
    assert client.delete("/api/session", headers=headers).status_code == 200

    # Anonymous shared viewers can read the team whiteboard, but not edit it.
    anon_headers = {"X-Team-Key": team_id}
    fetched = client.get("/api/whiteboard", headers=anon_headers)
    assert fetched.status_code == 200, fetched.text
    assert fetched.json()["board"]["scene"]["elements"][0]["id"] == "owner-card"
    edited = client.put(
        "/api/whiteboard",
        headers=anon_headers,
        json={"title": "团队白板", "scene": scene("member-card"), "base_version": 1},
    )
    assert edited.status_code == 401
    assert edited.json()["error"]["code"] == "WHITEBOARD_LOGIN_REQUIRED"
    listed = client.get("/api/whiteboards", headers=anon_headers)
    assert listed.status_code == 200
    # The owner's saved scene is untouched by the denied writes: re-login and read.
    relogin = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert relogin.status_code == 200, relogin.text
    owner_read = client.get("/api/whiteboard")
    assert owner_read.status_code == 200, owner_read.text
    assert owner_read.json()["board"]["scene"]["elements"][0]["id"] == "owner-card"
    # Anonymous shared views still work for team links (resolve + board of a
    # configured team; this team has no settings yet, hence only resolve).
    assert client.get(f"/api/teams/resolve?key={team_id}").status_code == 200


def test_whiteboard_boards_by_quarter_and_personal_boards(client, monkeypatch):
    class OtherUserPingCodeClient(FakePingCodeClient):
        async def myself(self):
            return {
                "id": "pc-user-2",
                "name": "另一位成员",
                "email": "other@corp.local",
                "timezone": "Asia/Shanghai",
            }

    def scene(marker: str) -> dict:
        return {
            "type": "excalidraw",
            "version": 2,
            "elements": [
                {"id": marker, "type": "rectangle", "x": 0, "y": 0, "width": 100, "height": 50}
            ],
            "appState": {},
            "files": {},
        }

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    team_id = setup.json()["active_team"]["id"]
    configure_team_settings(client, headers)

    # No board yet; the default quarter follows the board default rule (2027-Q1).
    listing = client.get("/api/whiteboards").json()
    assert listing["current_quarter"] == "2027-Q1"
    assert client.get("/api/whiteboard").json() == {"board": None}

    q4 = client.put(
        "/api/whiteboard",
        json={"title": "Q4 白板", "scene": scene("q4-card"), "base_version": 0, "quarter": "2026-Q4"},
        headers=headers,
    )
    assert q4.status_code == 200, q4.text
    assert q4.json()["board"]["quarter"] == "2026-Q4"
    q1 = client.put(
        "/api/whiteboard",
        json={"title": "Q1 白板", "scene": scene("q1-card"), "base_version": 0, "quarter": "2027-Q1"},
        headers=headers,
    )
    assert q1.status_code == 200, q1.text
    assert q1.json()["board"]["version"] == 1
    assert client.get("/api/whiteboard").json()["board"]["title"] == "Q1 白板"
    assert client.get("/api/whiteboard?quarter=2026-Q4").json()["board"]["title"] == "Q4 白板"
    q1_updated = client.put(
        "/api/whiteboard",
        json={"title": "Q1 白板", "scene": scene("q1-card-2"), "base_version": 1, "quarter": "2027-Q1"},
        headers=headers,
    )
    assert q1_updated.status_code == 200 and q1_updated.json()["board"]["version"] == 2
    listing = client.get("/api/whiteboards").json()
    assert {board["quarter"] for board in listing["team_boards"]} == {"2026-Q4", "2027-Q1"}
    assert listing["my_boards"] == []

    # Pinning the team current quarter changes the default board.
    assert (
        client.put(
            "/api/team/periods",
            json={"kind": "quarter", "period_id": "2026-Q4"},
            headers=headers,
        ).status_code
        == 200
    )
    assert client.get("/api/whiteboards").json()["current_quarter"] == "2026-Q4"
    assert client.get("/api/whiteboard").json()["board"]["title"] == "Q4 白板"

    # Personal boards: create / save (CAS) / rename / share.
    created = client.post("/api/whiteboards", json={"title": "我的草稿"}, headers=headers)
    assert created.status_code == 200, created.text
    mine = created.json()["board"]
    assert mine["kind"] == "personal" and mine["is_owner"] is True and mine["shared"] is False
    doc_id = mine["id"]
    saved = client.put(
        f"/api/whiteboards/{doc_id}",
        json={"title": "我的草稿 2", "scene": scene("p-1"), "base_version": 1},
        headers=headers,
    )
    assert saved.status_code == 200, saved.text
    assert saved.json()["board"]["version"] == 2
    assert saved.json()["board"]["title"] == "我的草稿 2"
    stale = client.put(
        f"/api/whiteboards/{doc_id}",
        json={"title": "x", "scene": scene("p-2"), "base_version": 1},
        headers=headers,
    )
    assert stale.status_code == 409
    assert client.get("/api/whiteboards").json()["my_boards"][0]["id"] == doc_id
    renamed = client.patch(
        f"/api/whiteboards/{doc_id}",
        json={"title": "重命名白板", "shared": True},
        headers=headers,
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["board"]["title"] == "重命名白板"
    assert renamed.json()["board"]["shared"] is True

    # Another logged-in user sees it under shared boards but cannot patch/delete it.
    assert client.delete("/api/session", headers=headers).status_code == 200
    monkeypatch.setattr(main_module, "PingCodeClient", OtherUserPingCodeClient)
    login = client.post(
        "/api/session",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert login.status_code == 200, login.text
    other_headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    other_listing = client.get("/api/whiteboards").json()
    assert other_listing["my_boards"] == []
    assert [board["id"] for board in other_listing["shared_boards"]] == [doc_id]
    assert client.get(f"/api/whiteboards/{doc_id}").status_code == 200
    assert client.patch(f"/api/whiteboards/{doc_id}", json={"title": "hack"}, headers=other_headers).status_code == 403
    assert client.delete(f"/api/whiteboards/{doc_id}", headers=other_headers).status_code == 403

    # Anonymous viewers can read team whiteboards; personal boards stay private.
    assert client.delete("/api/session", headers=other_headers).status_code == 200
    anonymous = client.get(f"/api/whiteboards/{doc_id}", headers={"X-Team-Key": team_id})
    assert anonymous.status_code == 403
    assert client.get("/api/whiteboard", headers={"X-Team-Key": team_id}).status_code == 200
    denied = client.patch(
        f"/api/whiteboards/{doc_id}",
        json={"title": "hack"},
        headers={"X-Team-Key": team_id},
    )
    assert denied.status_code == 401


def test_whiteboard_realtime_ws_presence_and_element_relay(app, client, monkeypatch):
    from starlette.testclient import TestClient as StarletteTestClient

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    team_id = setup.json()["active_team"]["id"]
    configure_team_settings(client, headers)

    with client.websocket_connect("/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=c1") as ws1:
        first = ws1.receive_json()
        assert first["type"] == "presence"
        assert [member["id"] for member in first["clients"]] == ["c1"]

        with client.websocket_connect(
            "/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=c2"
        ) as ws2:
            pres2 = ws2.receive_json()
            assert {member["id"] for member in pres2["clients"]} == {"c1", "c2"}
            pres1 = ws1.receive_json()
            assert {member["id"] for member in pres1["clients"]} == {"c1", "c2"}

            ws1.send_json(
                {"type": "elements", "elements": [{"id": "el-1", "type": "rectangle"}]}
            )
            relayed = ws2.receive_json()
            assert relayed["type"] == "elements"
            assert relayed["from"] == "c1"
            assert relayed["elements"][0]["id"] == "el-1"

            saved = client.put(
                "/api/whiteboard",
                json={
                    "title": "实时白板",
                    "scene": {
                        "type": "excalidraw",
                        "version": 2,
                        "elements": [],
                        "appState": {},
                        "files": {},
                    },
                    "base_version": 0,
                    "quarter": "2026-Q4",
                },
                headers=headers,
            )
            assert saved.status_code == 200, saved.text
            event2 = ws2.receive_json()
            assert event2["type"] == "saved" and event2["version"] == 1
            event1 = ws1.receive_json()
            assert event1["type"] == "saved" and event1["version"] == 1

        after = ws1.receive_json()
        assert after["type"] == "presence"
        assert [member["id"] for member in after["clients"]] == ["c1"]

    # Anonymous team viewers may join a team room read-only (receive presence
    # and live scenes), but their own sends are ignored.
    with StarletteTestClient(app) as anonymous_client:
        with anonymous_client.websocket_connect(
            f"/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=a1&team={team_id}"
        ) as ws:
            presence = ws.receive_json()
            assert presence["type"] == "presence"
            assert any(item["name"].startswith("访客") for item in presence["clients"])
            ws.send_json({"type": "elements", "elements": [{"id": "anon-card"}]})


def test_owner_switching_to_team_with_expired_credential_falls_back_and_heals(client, monkeypatch):
    class StaleAwarePingCodeClient(FakePingCodeClient):
        active_valid = {FakePingCodeClient.valid_token, "pc-stale-team-token"}

        def __init__(self, base_url, token, **_kwargs):
            if token not in type(self).active_valid:
                raise UpstreamError(
                    401,
                    "PINGCODE_UNAUTHORIZED",
                    "PingCode 个人访问令牌无效、已过期，或未授予所需授权范围。",
                )
            self.base_url = base_url
            self.token = token

    monkeypatch.setattr(main_module, "PingCodeClient", StaleAwarePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    created = client.post(
        "/api/teams", json={"name": "过期令牌团队", "description": ""}, headers=headers
    )
    assert created.status_code == 200, created.text
    team_id = created.json()["active_team"]["id"]
    headers = {"X-CSRF-Token": created.json()["csrf_token"]}
    bound = client.put(
        f"/api/teams/{team_id}/credential",
        json={"token": "pc-stale-team-token"},
        headers=headers,
    )
    assert bound.status_code == 200, bound.text

    # The team's stored PAT later expires / is revoked on PingCode.
    StaleAwarePingCodeClient.active_valid = {FakePingCodeClient.valid_token}

    # Logging in again with a valid PAT and switching to that team must not
    # trap the owner in a 401 loop: it falls back to the session PAT and
    # writes it back as the team's credential.
    switched = client.post("/api/session/team", json={"team_id": team_id}, headers=headers)
    assert switched.status_code == 200, switched.text
    new_headers = {"X-CSRF-Token": switched.json()["csrf_token"]}
    catalog = client.get("/api/catalog?refresh=true")
    assert catalog.status_code == 200, catalog.text

    db = client.app.state.db
    team = db.get_team(team_id)
    cipher = client.app.state.cipher
    import json as _json

    stored = _json.loads(cipher.decrypt(team["sealed_token"]))
    assert stored["token"] == FakePingCodeClient.valid_token

    # Anonymous viewers hit the configuration gate (not a token error) while
    # the team has no configured data source.
    assert client.delete("/api/session", headers=new_headers).status_code == 200
    anonymous = client.get("/api/board", headers={"X-Team-Key": team_id})
    assert anonymous.status_code == 403
    assert anonymous.json()["error"]["code"] == "TEAM_NOT_CONFIGURED"


def test_local_admin_account_login_and_team_data_source_setup(client, monkeypatch):
    settings = client.app.state.settings
    password_file = settings.data_dir / "admin-initial-password.txt"
    assert password_file.exists()
    stored = dict(
        line.split("=", 1) for line in password_file.read_text(encoding="utf-8").splitlines() if "=" in line
    )
    assert stored["username"] == "admin"

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    anonymous = client.get("/api/session").json()
    assert anonymous["login_methods"] == {"local_admin": True, "ldap": False, "pingcode": True}

    bad = client.post("/api/auth/login", json={"username": "admin", "password": "wrong-password"})
    assert bad.status_code == 401
    assert bad.json()["error"]["code"] == "INVALID_CREDENTIALS"

    login = client.post(
        "/api/auth/login", json={"username": "admin", "password": stored["password"]}
    )
    assert login.status_code == 200, login.text
    body = login.json()
    assert body["auth_kind"] == "user"
    assert body["user"]["name"] == "本地管理员"
    assert body["active_team"] is None
    headers = {"X-CSRF-Token": body["csrf_token"]}

    # Account-created teams MUST bind a PingCode token at creation time.
    missing = client.post(
        "/api/teams", json={"name": "无令牌团队", "description": ""}, headers=headers
    )
    assert missing.status_code == 422
    assert missing.json()["error"]["code"] == "TEAM_TOKEN_REQUIRED"

    created = client.post(
        "/api/teams",
        json={
            "name": "账号登录团队",
            "description": "",
            "token": FakePingCodeClient.valid_token,
            "token_expires_at": "2027-12-31",
        },
        headers=headers,
    )
    assert created.status_code == 200, created.text
    team = created.json()["active_team"]
    assert team["can_manage"] is True
    assert team["token_expires_at"] == "2027-12-31"
    assert "项目读取" in team["token_permissions"]
    assert "产品管理读取" in team["token_permissions"]
    assert team["token_checked_at"] > 0
    headers = {"X-CSRF-Token": created.json()["csrf_token"]}

    # The bound token is validated immediately: catalog loading works.
    catalog = client.get("/api/catalog?refresh=true")
    assert catalog.status_code == 200, catalog.text
    assert len(catalog.json()["projects"]) == 3
    saved = client.put(
        "/api/settings", json=FakePingCodeClient.payload["settings"], headers=headers
    )
    assert saved.status_code == 200, saved.text
    synced = client.post("/api/sync", headers=headers)
    assert synced.status_code == 200, synced.text
    assert synced.json()["items"] == 46


def test_ldap_account_login_provisions_user_and_reports_unavailable(client, monkeypatch):
    from app.ldap_auth import LdapIdentity, LdapUnavailable

    monkeypatch.setattr(main_module.ldap_auth, "ldap_configured", lambda _settings: True)

    calls: list[tuple[str, str]] = []

    def fake_authenticate(_settings, username, password):
        calls.append((username, password))
        if username == "boom":
            raise LdapUnavailable("无法连接 LDAP 服务器")
        if username == "zhangsan" and password == "domain-pass":
            return LdapIdentity(
                external_id="guid-zhangsan",
                username="zhangsan",
                display_name="张三",
                email="zhangsan@corp.local",
            )
        return None

    monkeypatch.setattr(main_module.ldap_auth, "authenticate", fake_authenticate)

    wrong = client.post("/api/auth/login", json={"username": "zhangsan", "password": "nope"})
    assert wrong.status_code == 401
    assert wrong.json()["error"]["code"] == "INVALID_CREDENTIALS"

    down = client.post("/api/auth/login", json={"username": "boom", "password": "anything"})
    assert down.status_code == 503
    assert down.json()["error"]["code"] == "LDAP_UNAVAILABLE"

    login = client.post(
        "/api/auth/login", json={"username": "zhangsan", "password": "domain-pass"}
    )
    assert login.status_code == 200, login.text
    body = login.json()
    user_id = body["user"]["id"]
    assert body["user"]["name"] == "张三"
    assert body["user"]["email"] == "zhangsan@corp.local"
    assert body["auth_kind"] == "user"
    assert body["login_methods"]["ldap"] is True
    headers = {"X-CSRF-Token": body["csrf_token"]}

    # LDAP users are auto-provisioned once and reuse the same local record.
    assert client.delete("/api/session", headers=headers).status_code == 200
    again = client.post(
        "/api/auth/login", json={"username": "zhangsan", "password": "domain-pass"}
    )
    assert again.status_code == 200
    assert again.json()["user"]["id"] == user_id
    db = client.app.state.db
    ldap_users = [u for u in db.list_users() if u["source"] == "ldap"]
    assert len(ldap_users) == 1
    assert ldap_users[0]["external_id"] == "guid-zhangsan"


def test_ldap_user_can_create_own_team_but_cannot_manage_others(client, monkeypatch):
    db = client.app.state.db
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)

    owner = db.create_local_user(
        "alice", main_module.hash_password("alice-pass"), display_name="Alice"
    )
    other = db.create_local_user(
        "bob", main_module.hash_password("bob-pass"), display_name="Bob"
    )
    assert owner["is_platform_admin"] == 0 and other["is_platform_admin"] == 0

    login = client.post("/api/auth/login", json={"username": "alice", "password": "alice-pass"})
    assert login.status_code == 200, login.text
    alice_headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    created = client.post(
        "/api/teams",
        json={"name": "Alice 团队", "description": "", "token": FakePingCodeClient.valid_token},
        headers=alice_headers,
    )
    assert created.status_code == 200, created.text
    alice_team = created.json()["active_team"]
    alice_headers = {"X-CSRF-Token": created.json()["csrf_token"]}
    assert client.delete("/api/session", headers=alice_headers).status_code == 200

    # Bob creates another team and binds a token to it.
    login = client.post("/api/auth/login", json={"username": "bob", "password": "bob-pass"})
    bob_headers = {"X-CSRF-Token": login.json()["csrf_token"]}
    created_bob = client.post(
        "/api/teams",
        json={"name": "Bob 团队", "description": "", "token": FakePingCodeClient.valid_token},
        headers=bob_headers,
    )
    bob_team = created_bob.json()["active_team"]
    bob_headers = {"X-CSRF-Token": created_bob.json()["csrf_token"]}
    assert (
        client.put(
            f"/api/teams/{bob_team['id']}/credential",
            json={"token": FakePingCodeClient.valid_token},
            headers=bob_headers,
        ).status_code
        == 200
    )

    # Alice switching to Bob's team gets a read-only session, cannot write.
    switched = client.post(
        "/api/session/team", json={"team_id": bob_team["id"]}, headers=bob_headers
    )
    # Bob's own switch first (sanity)
    assert switched.status_code == 200
    bob_headers = {"X-CSRF-Token": switched.json()["csrf_token"]}
    assert client.delete("/api/session", headers=bob_headers).status_code == 200

    alice_login = client.post(
        "/api/auth/login", json={"username": "alice", "password": "alice-pass"}
    )
    alice_headers = {"X-CSRF-Token": alice_login.json()["csrf_token"]}
    assert alice_login.json()["active_team"]["id"] == alice_team["id"]
    teams = {t["id"]: t for t in client.get("/api/teams").json()["teams"]}
    assert teams[alice_team["id"]]["can_manage"] is True
    assert bob_team["id"] not in teams

    # Scrum Masters cannot switch into another SM's team (strict isolation).
    switched = client.post(
        "/api/session/team", json={"team_id": bob_team["id"]}, headers=alice_headers
    )
    assert switched.status_code == 403
    assert switched.json()["error"]["code"] == "TEAM_SWITCH_FORBIDDEN"


def test_team_token_meta_recorded_and_hidden_from_shared_viewers(client, monkeypatch):
    class PartialTokenClient(FakePingCodeClient):
        denied_paths = {"/v2/ship/ideas", "/v2/relations"}

    monkeypatch.setattr(main_module, "PingCodeClient", PartialTokenClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}

    # Replacing the team credential records expiry + confirmed permissions.
    updated = client.put(
        f"/api/teams/{team_id}/credential",
        json={
            "token": FakePingCodeClient.valid_token,
            "token_expires_at": "2027-06-30",
        },
        headers=headers,
    )
    assert updated.status_code == 200, updated.text
    team = updated.json()["team"]
    assert team["token_expires_at"] == "2027-06-30"
    assert team["token_checked_at"] > 0
    perms = team["token_permissions"]
    assert "项目读取" in perms
    assert "迭代读取" in perms
    # The scopes the token lacks are simply absent from the confirmed list.
    assert "产品管理 · 需求读取" not in perms
    assert "产品管理 · 需求关联读取" not in perms

    # Shared viewers / anonymous requests never receive token metadata.
    configure_team_settings(client, headers)
    assert client.delete("/api/session", headers=headers).status_code == 200
    resolved = client.get(f"/api/teams/resolve?key={team_id}")
    assert resolved.status_code == 200, resolved.text
    public = resolved.json()["team"]
    assert "token_permissions" not in public
    assert "token_expires_at" not in public
    assert "token_checked_at" not in public


def test_registration_roles_and_member_restrictions(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"

    sm = client.post(
        "/api/auth/register",
        json={
            "username": "sm-wang",
            "password": "password-123",
            "display_name": "王SM",
            "role": "scrum_master",
        },
    )
    assert sm.status_code == 200, sm.text
    body = sm.json()
    assert body["role"] == "scrum_master"
    assert body["auth_kind"] == "user"
    sm_headers = {"X-CSRF-Token": body["csrf_token"]}

    duplicate = client.post(
        "/api/auth/register",
        json={"username": "sm-wang", "password": "password-456", "role": "member"},
    )
    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "USERNAME_TAKEN"

    # SM binds a vault token, then creates a team without pasting it again.
    bound = client.post(
        "/api/my/tokens",
        json={"token": FakePingCodeClient.valid_token, "token_expires_at": "2027-12-31"},
        headers=sm_headers,
    )
    assert bound.status_code == 200, bound.text
    assert bound.json()["token"]["is_active"] is True
    assert "项目读取" in bound.json()["token"]["permissions"]

    created = client.post(
        "/api/teams", json={"name": "注册流程团队", "description": ""}, headers=sm_headers
    )
    assert created.status_code == 200, created.text
    team = created.json()["active_team"]
    assert team["token_expires_at"] == "2027-12-31"
    sm_headers = {"X-CSRF-Token": created.json()["csrf_token"]}
    assert client.get("/api/catalog?refresh=true").status_code == 200
    configure_team_settings(client, sm_headers)

    # Member registration: cannot create teams, but can edit team whiteboards.
    member = client.post(
        "/api/auth/register",
        json={"username": "member-li", "password": "password-123", "role": "member"},
    )
    assert member.status_code == 200, member.text
    assert member.json()["role"] == "member"
    member_headers = {"X-CSRF-Token": member.json()["csrf_token"]}

    denied = client.post(
        "/api/teams", json={"name": "成员团队", "description": ""}, headers=member_headers
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "TEAM_CREATE_FORBIDDEN"

    # Member opens the team via team context and collaborates on the whiteboard.
    resolved = client.get(f"/api/teams/resolve?key={team['name']}")
    assert resolved.status_code == 200
    team_headers = {**member_headers, "X-Team-Key": team["id"]}
    saved = client.put(
        "/api/whiteboard",
        json={
            "title": "成员协作",
            "scene": {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}},
            "base_version": 0,
            "quarter": "2026-Q4",
        },
        headers=team_headers,
    )
    assert saved.status_code == 200, saved.text


def test_token_vault_binding_syncs_all_referencing_teams(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    login = client.post(
        "/api/auth/register",
        json={"username": "vault-sm", "password": "password-123", "role": "scrum_master"},
    )
    headers = {"X-CSRF-Token": login.json()["csrf_token"]}

    first = client.post(
        "/api/my/tokens",
        json={"token": FakePingCodeClient.valid_token, "token_expires_at": "2027-01-31"},
        headers=headers,
    )
    assert first.status_code == 200, first.text
    old_token_id = first.json()["token"]["id"]

    created = client.post(
        "/api/teams", json={"name": "同步团队A", "description": ""}, headers=headers
    )
    assert created.status_code == 200, created.text
    team_a = created.json()["active_team"]
    headers = {"X-CSRF-Token": created.json()["csrf_token"]}
    created_b = client.post(
        "/api/teams", json={"name": "同步团队B", "description": ""}, headers=headers
    )
    assert created_b.status_code == 200, created_b.text
    team_b = created_b.json()["active_team"]
    headers = {"X-CSRF-Token": created_b.json()["csrf_token"]}

    listing = client.get("/api/my/tokens").json()["tokens"]
    assert len(listing) == 1 and listing[0]["is_active"] is True

    # Binding a NEW token makes it the only active one and syncs both teams.
    second = client.post(
        "/api/my/tokens",
        json={"token": FakePingCodeClient.valid_token, "token_expires_at": "2028-06-30"},
        headers=headers,
    )
    assert second.status_code == 200, second.text
    assert second.json()["synced_teams"] == 2

    listing = client.get("/api/my/tokens").json()["tokens"]
    assert len(listing) == 2
    active = [item for item in listing if item["is_active"]]
    assert len(active) == 1 and active[0]["expires_at"] == "2028-06-30"

    for team in (team_a, team_b):
        row = client.app.state.db.get_team(team["id"])
        assert row["token_expires_at"] == "2028-06-30"
        assert row["source_token_id"] == active[0]["id"]

    # Historical (inactive) tokens can be deleted; the active one cannot.
    assert (
        client.delete(f"/api/my/tokens/{old_token_id}", headers=headers).status_code
        == 200
    )
    active_id = active[0]["id"]
    assert (
        client.delete(f"/api/my/tokens/{active_id}", headers=headers).status_code == 409
    )


def test_whiteboard_lock_freezes_everyone_until_unlock(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    sm_headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    configure_team_settings(client, sm_headers)

    scene = {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}}
    saved = client.put(
        "/api/whiteboard",
        json={"title": "评审白板", "scene": scene, "base_version": 0, "quarter": "2026-Q4"},
        headers=sm_headers,
    )
    assert saved.status_code == 200, saved.text
    board_id = saved.json()["board"]["id"]

    from fastapi.testclient import TestClient as _TC

    member_client = _TC(client.app)
    member = member_client.post(
        "/api/auth/register",
        json={"username": "lock-member", "password": "password-123", "role": "member"},
    )
    assert member.status_code == 200, member.text
    member_headers = {
        "X-CSRF-Token": member.json()["csrf_token"],
        "X-Team-Key": team_id,
    }

    # Only the team SM can lock the team board.
    denied = member_client.post(
        f"/api/whiteboards/{board_id}/lock", json={"locked": True}, headers=member_headers
    )
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "WHITEBOARD_FORBIDDEN"

    locked = client.post(
        f"/api/whiteboards/{board_id}/lock", json={"locked": True}, headers=sm_headers
    )
    assert locked.status_code == 200, locked.text
    assert locked.json()["board"]["locked_by_id"]
    assert locked.json()["board"]["locked_at"] > 0

    # Everyone is frozen, including the SM who locked it.
    blocked = client.put(
        "/api/whiteboard",
        json={"title": "评审白板", "scene": scene, "base_version": 1, "quarter": "2026-Q4"},
        headers=sm_headers,
    )
    assert blocked.status_code == 423, blocked.text
    assert blocked.json()["error"]["code"] == "WHITEBOARD_LOCKED"
    blocked_member = member_client.put(
        "/api/whiteboard",
        json={"title": "评审白板", "scene": scene, "base_version": 1, "quarter": "2026-Q4"},
        headers=member_headers,
    )
    assert blocked_member.status_code == 423, blocked_member.text
    assert blocked_member.json()["error"]["code"] == "WHITEBOARD_LOCKED"

    # Members cannot unlock; the SM can, and editing resumes.
    unlock_denied = member_client.post(
        f"/api/whiteboards/{board_id}/lock", json={"locked": False}, headers=member_headers
    )
    assert unlock_denied.status_code == 403
    unlocked = client.post(
        f"/api/whiteboards/{board_id}/lock", json={"locked": False}, headers=sm_headers
    )
    assert unlocked.status_code == 200
    assert unlocked.json()["board"]["locked_by_id"] == ""
    resumed = client.put(
        "/api/whiteboard",
        json={"title": "评审白板", "scene": scene, "base_version": 1, "quarter": "2026-Q4"},
        headers=sm_headers,
    )
    assert resumed.status_code == 200

    # Personal boards: owner lock/unlock, others denied.
    created = client.post("/api/whiteboards", json={"title": "个人板"}, headers=sm_headers)
    personal_id = created.json()["board"]["id"]
    other_lock = member_client.post(
        f"/api/whiteboards/{personal_id}/lock", json={"locked": True}, headers=member_headers
    )
    assert other_lock.status_code == 403
    self_lock = client.post(
        f"/api/whiteboards/{personal_id}/lock", json={"locked": True}, headers=sm_headers
    )
    assert self_lock.status_code == 200
    blocked = client.patch(
        f"/api/whiteboards/{personal_id}",
        json={"title": "改名"},
        headers=sm_headers,
    )
    assert blocked.status_code == 423


def test_account_settings_and_admin_fallback(client, monkeypatch):
    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"

    from fastapi.testclient import TestClient as _TC

    admin_client = _TC(client.app)
    admin = admin_client.post(
        "/api/auth/login", json={"username": "admin", "password": "verify-admin-pass"}
    )
    if admin.status_code != 200:
        settings = client.app.state.settings
        stored = dict(
            line.split("=", 1)
            for line in (settings.data_dir / "admin-initial-password.txt")
            .read_text(encoding="utf-8")
            .splitlines()
            if "=" in line
        )
        admin = admin_client.post(
            "/api/auth/login", json={"username": "admin", "password": stored["password"]}
        )
    assert admin.status_code == 200, admin.text
    admin_headers = {"X-CSRF-Token": admin.json()["csrf_token"]}

    sm = client.post(
        "/api/auth/register",
        json={"username": "settings-sm", "password": "password-123", "role": "scrum_master"},
    )
    sm_headers = {"X-CSRF-Token": sm.json()["csrf_token"]}
    sm_user_id = sm.json()["user"]["id"]

    # Profile + password change on /api/my.
    renamed = client.put(
        "/api/my/profile", json={"display_name": "新名字"}, headers=sm_headers
    )
    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["user"]["name"] == "新名字"

    wrong = client.put(
        "/api/my/password",
        json={"old_password": "nope", "new_password": "password-456"},
        headers=sm_headers,
    )
    assert wrong.status_code == 401
    changed = client.put(
        "/api/my/password",
        json={"old_password": "password-123", "new_password": "password-456"},
        headers=sm_headers,
    )
    assert changed.status_code == 200, changed.text
    assert client.delete("/api/session", headers=sm_headers).status_code == 200
    relogin = client.post(
        "/api/auth/login", json={"username": "settings-sm", "password": "password-456"}
    )
    assert relogin.status_code == 200

    # Non-admins cannot touch admin endpoints.
    forbidden = client.get("/api/admin/users", headers=sm_headers)
    assert forbidden.status_code == 403
    assert forbidden.json()["error"]["code"] == "ADMIN_REQUIRED"

    users = admin_client.get("/api/admin/users", headers=admin_headers).json()["users"]
    assert any(item["username"] == "settings-sm" for item in users)

    promoted = admin_client.put(
        f"/api/admin/users/{sm_user_id}",
        json={"role": "member"},
        headers=admin_headers,
    )
    assert promoted.status_code == 200
    assert promoted.json()["user"]["role"] == "member"
    admin_client.put(
        f"/api/admin/users/{sm_user_id}", json={"role": "scrum_master"}, headers=admin_headers
    )

    reset = admin_client.post(
        f"/api/admin/users/{sm_user_id}/password-reset", headers=admin_headers
    )
    assert reset.status_code == 200, reset.text
    fresh_login = client.post(
        "/api/auth/login",
        json={"username": "settings-sm", "password": reset.json()["password"]},
    )
    assert fresh_login.status_code == 200

    # Emergency takeover: admin becomes a manager of any team.
    sm_headers = {"X-CSRF-Token": fresh_login.json()["csrf_token"]}
    created = client.post(
        "/api/teams",
        json={"name": "待接管团队", "description": "", "token": FakePingCodeClient.valid_token},
        headers=sm_headers,
    )
    assert created.status_code == 200, created.text
    team_id = created.json()["active_team"]["id"]
    takeover = admin_client.post(f"/api/admin/teams/{team_id}/takeover", headers=admin_headers)
    assert takeover.status_code == 200, takeover.text
    assert takeover.json()["team"]["can_manage"] is True
    teams = {t["id"]: t for t in admin_client.get("/api/teams", headers=admin_headers).json()["teams"]}
    assert teams[team_id]["can_manage"] is True


def test_ws_realtime_allows_member_and_cross_team_sessions(app, client, monkeypatch):
    """Members (no active team cookie) and SM deep links join the right room."""

    from starlette.testclient import TestClient as StarletteTestClient

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    sm_headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    configure_team_settings(client, sm_headers)
    saved = client.put(
        "/api/whiteboard",
        json={
            "title": "实时板",
            "scene": {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}},
            "base_version": 0,
            "quarter": "2026-Q4",
        },
        headers=sm_headers,
    )
    assert saved.status_code == 200, saved.text

    # Member account: cookie workspace is empty, joins via ?team=<id>.
    member_client = StarletteTestClient(app)
    member = member_client.post(
        "/api/auth/register",
        json={"username": "ws-member", "password": "password-123", "role": "member"},
    )
    assert member.status_code == 200, member.text

    # SM deep link into the same team from ANOTHER team's cookie would also use
    # ?team=; here a second member client plays the counterpart.
    member2_client = StarletteTestClient(app)
    member2 = member2_client.post(
        "/api/auth/register",
        json={"username": "ws-member2", "password": "password-123", "role": "member"},
    )
    assert member2.status_code == 200, member2.text

    with client.websocket_connect(
        "/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=sm1"
    ) as ws_sm, member_client.websocket_connect(
        f"/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=m1&team={team_id}"
    ) as ws_m1, member2_client.websocket_connect(
        f"/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=m2&team={team_id}"
    ) as ws_m2:
        # Each join broadcasts one presence frame to everyone (including the
        # joiner). Wait until every socket has seen the "3 members" frame that
        # the last join produced.
        for sock in (ws_sm, ws_m1, ws_m2):
            for _ in range(6):
                frame = sock.receive_json()
                assert frame["type"] == "presence", frame
                if len(frame["clients"]) == 3:
                    break
            else:
                raise AssertionError("presence frame with 3 members not seen")

        ws_sm.send_json(
            {
                "type": "elements",
                "elements": [{"id": "relay-card", "type": "rectangle", "x": 1, "y": 2}],
            }
        )
        got1 = ws_m1.receive_json()
        got2 = ws_m2.receive_json()
        assert got1["type"] == "elements" and got1["from"] == "sm1"
        assert got1["elements"][0]["id"] == "relay-card"
        assert got2["type"] == "elements" and got2["from"] == "sm1"
        assert got2["elements"][0]["id"] == "relay-card"


def test_ws_relays_pointer_and_elements_between_sessions(client, monkeypatch):
    """Live cursors and element snapshots reach peers in the same room."""

    from starlette.testclient import TestClient as StarletteTestClient

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": base_url},
    )
    assert setup.status_code == 200, setup.text
    team_id = setup.json()["active_team"]["id"]
    sm_headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    configure_team_settings(client, sm_headers)
    assert client.put(
        "/api/whiteboard",
        json={
            "title": "光标板",
            "scene": {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}},
            "base_version": 0,
            "quarter": "2026-Q4",
        },
        headers=sm_headers,
    ).status_code == 200

    member_client = StarletteTestClient(client.app)
    member = member_client.post(
        "/api/auth/register",
        json={"username": "pointer-member", "password": "password-123", "role": "member"},
    )
    assert member.status_code == 200, member.text

    with client.websocket_connect(
        "/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=sm1"
    ) as ws_sm, member_client.websocket_connect(
        f"/api/ws/whiteboard?kind=team&quarter=2026-Q4&client=pm1&team={team_id}"
    ) as ws_peer:
        for sock in (ws_sm, ws_peer):
            for _ in range(4):
                frame = sock.receive_json()
                assert frame["type"] == "presence"
                if len(frame["clients"]) == 2:
                    break

        ws_sm.send_json(
            {
                "type": "pointer",
                "pointer": {"x": 120.5, "y": 88.25, "tool": "pointer"},
                "button": "down",
            }
        )
        cursor = ws_peer.receive_json()
        assert cursor["type"] == "pointer"
        assert cursor["from"] == "sm1"
        assert cursor["pointer"]["x"] == 120.5
        assert cursor["pointer"]["y"] == 88.25
        assert cursor["button"] == "down"
        assert cursor["name"]

        ws_sm.send_json({"type": "pointer", "pointer": {"x": "bad", "y": "bad"}})
        ws_sm.send_json(
            {"type": "elements", "elements": [{"id": "live-card", "type": "rectangle"}]}
        )
        scene = ws_peer.receive_json()
        assert scene["type"] == "elements"
        assert scene["elements"][0]["id"] == "live-card"


def test_token_probe_auto_detects_permissions_and_identity(client, monkeypatch):
    """Pasting a token auto-checks permissions + owner identity, no manual expiry."""

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    login = client.post(
        "/api/auth/register",
        json={"username": "probe-sm", "password": "password-123", "role": "scrum_master"},
    )
    assert login.status_code == 200, login.text
    headers = {"X-CSRF-Token": login.json()["csrf_token"]}

    # Too-short token is rejected.
    short = client.post("/api/my/tokens/probe", json={"token": "abc"}, headers=headers)
    assert short.status_code == 422

    # Auto-probe returns confirmed permissions, owner identity, and expiry note.
    probed = client.post(
        "/api/my/tokens/probe",
        json={"token": FakePingCodeClient.valid_token},
        headers=headers,
    )
    assert probed.status_code == 200, probed.text
    body = probed.json()
    assert body["ok"] is True
    assert "项目读取" in body["permissions"]
    assert "产品管理读取" in body["permissions"]
    assert body["identity"]["name"] == "tester"
    assert body["checked_at"] > 0
    assert "PingCode" in body["expires_note"]
    assert body["expires_at"] == ""

    # Probing does NOT create a stored token.
    assert client.get("/api/my/tokens").json()["tokens"] == []

    # Invalid token fails the probe cleanly.
    bad = client.post(
        "/api/my/tokens/probe", json={"token": "wrong-token-123"}, headers=headers
    )
    assert bad.status_code in (401, 502, 403)

    # Binding works without any expires field and returns identity + note.
    bound = client.post(
        "/api/my/tokens",
        json={"token": FakePingCodeClient.valid_token},
        headers=headers,
    )
    assert bound.status_code == 200, bound.text
    assert bound.json()["identity"]["name"] == "tester"
    assert "PingCode" in bound.json()["expires_note"]


def test_member_selects_single_team_and_has_isolated_context(client, monkeypatch):
    """A registered member must pick one team, sees only it, and edits whiteboards."""

    from starlette.testclient import TestClient as StarletteTestClient

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"

    # Two SMs each create their own team.
    sm1 = client.post(
        "/api/auth/register",
        json={"username": "iso-sm1", "password": "password-123", "role": "scrum_master"},
    )
    assert sm1.status_code == 200, sm1.text
    h1 = {"X-CSRF-Token": sm1.json()["csrf_token"]}
    client.post("/api/my/tokens", json={"token": FakePingCodeClient.valid_token}, headers=h1)
    created_t1 = client.post(
        "/api/teams", json={"name": "SM1 团队", "description": ""}, headers=h1
    )
    assert created_t1.status_code == 200, created_t1.text
    t1 = created_t1.json()["active_team"]
    h1 = {"X-CSRF-Token": created_t1.json()["csrf_token"]}
    assert client.get("/api/catalog?refresh=true").status_code == 200
    configure_team_settings(client, h1)
    h1 = {"X-CSRF-Token": client.post("/api/session", json={"token": FakePingCodeClient.valid_token, "base_url": base_url}).json()["csrf_token"]}

    sm2_client = StarletteTestClient(client.app)
    sm2 = sm2_client.post(
        "/api/auth/register",
        json={"username": "iso-sm2", "password": "password-123", "role": "scrum_master"},
    )
    h2 = {"X-CSRF-Token": sm2.json()["csrf_token"]}
    sm2_client.post("/api/my/tokens", json={"token": FakePingCodeClient.valid_token}, headers=h2)
    t2 = sm2_client.post(
        "/api/teams", json={"name": "SM2 团队", "description": ""}, headers=h2
    ).json()["active_team"]

    # SM isolation: each sees only their own team, cannot switch into the other's.
    c1 = StarletteTestClient(client.app)
    l1 = c1.post("/api/auth/login", json={"username": "iso-sm1", "password": "password-123"})
    h1 = {"X-CSRF-Token": l1.json()["csrf_token"]}
    own1 = {t["id"] for t in c1.get("/api/teams", headers=h1).json()["teams"]}
    assert own1 == {t1["id"]}
    assert t2["id"] not in own1
    denied_switch = c1.post("/api/session/team", json={"team_id": t2["id"]}, headers=h1)
    assert denied_switch.status_code == 403
    assert denied_switch.json()["error"]["code"] == "TEAM_SWITCH_FORBIDDEN"

    # Member registers -> must choose a team before entering workspace.
    mem_client = StarletteTestClient(client.app)
    reg = mem_client.post(
        "/api/auth/register",
        json={"username": "iso-member", "password": "password-123", "role": "member"},
    )
    assert reg.status_code == 200, reg.text
    assert reg.json()["needs_team_selection"] is True
    assert reg.json()["member_team_id"] == ""
    mh = {"X-CSRF-Token": reg.json()["csrf_token"]}
    assert mem_client.get("/api/teams", headers=mh).json()["teams"] == []

    # Member cannot switch teams arbitrarily.
    forbid = mem_client.post("/api/session/team", json={"team_id": t1["id"]}, headers=mh)
    assert forbid.status_code == 403
    assert forbid.json()["error"]["code"] == "TEAM_SWITCH_FORBIDDEN"

    # Member picks team1.
    picked = mem_client.post("/api/my/team", json={"team_id": t1["id"]}, headers=mh)
    assert picked.status_code == 200, picked.text
    assert picked.json()["needs_team_selection"] is False
    assert picked.json()["active_team"]["id"] == t1["id"]
    mh = {"X-CSRF-Token": picked.json()["csrf_token"]}

    # Member now sees only team1, and can edit its whiteboard.
    assert {t["id"] for t in mem_client.get("/api/teams", headers=mh).json()["teams"]} == {t1["id"]}
    scene = {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}}
    saved = mem_client.put(
        "/api/whiteboard",
        json={"title": "成员协作", "scene": scene, "base_version": 0, "quarter": "2027-Q1"},
        headers=mh,
    )
    assert saved.status_code == 200, saved.text
    # Cannot re-bind another team (single-team) via switch, and cannot create teams.
    assert mem_client.post("/api/session/team", json={"team_id": t2["id"]}, headers=mh).status_code == 403
    assert mem_client.post(
        "/api/teams", json={"name": "成员建的团队", "description": ""}, headers=mh
    ).status_code == 403


def test_unconfigured_team_is_private_to_owner_and_opens_after_setup(client, monkeypatch):
    """An unconfigured team is accessible only to its owning SM; others are blocked.

    Once the owner saves the data-source mapping, members can join and anonymous
    share links / realtime rooms become readable again.
    """

    from starlette.testclient import TestClient as StarletteTestClient

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"

    sm = client.post(
        "/api/auth/register",
        json={"username": "cfg-sm", "password": "password-123", "role": "scrum_master"},
    )
    assert sm.status_code == 200, sm.text
    sm_headers = {"X-CSRF-Token": sm.json()["csrf_token"]}
    assert client.post(
        "/api/my/tokens",
        json={"token": FakePingCodeClient.valid_token},
        headers=sm_headers,
    ).status_code == 200
    created = client.post(
        "/api/teams", json={"name": "待配置团队", "description": ""}, headers=sm_headers
    )
    assert created.status_code == 200, created.text
    team = created.json()["active_team"]
    assert team["has_settings"] is False
    sm_headers = {"X-CSRF-Token": created.json()["csrf_token"]}
    team_id = team["id"]

    # Owner can still reach the catalog and settings to configure the data source.
    assert client.get("/api/catalog?refresh=true").status_code == 200
    assert client.get(f"/api/teams/resolve?key={team_id}").status_code == 200
    assert client.get("/api/board").status_code == 409  # SETTINGS_REQUIRED for owner

    # Anonymous visitors cannot resolve, read the board/whiteboard, or join the
    # realtime room while the data source is unconfigured.
    anon = StarletteTestClient(client.app)
    assert anon.get(f"/api/teams/resolve?key={team_id}").status_code == 403
    board = anon.get("/api/board", headers={"X-Team-Key": team_id})
    assert board.status_code == 403
    assert board.json()["error"]["code"] == "TEAM_NOT_CONFIGURED"
    wb = anon.get("/api/whiteboard", headers={"X-Team-Key": team_id})
    assert wb.status_code == 403
    assert wb.json()["error"]["code"] == "TEAM_NOT_CONFIGURED"
    with pytest.raises(Exception):
        with anon.websocket_connect(
            f"/api/ws/whiteboard?kind=team&quarter=2027-Q1&client=anon&team={team_id}"
        ):
            pass

    # Members cannot see the unconfigured team in options nor bind to it.
    mem = StarletteTestClient(client.app)
    reg = mem.post(
        "/api/auth/register",
        json={"username": "cfg-member", "password": "password-123", "role": "member"},
    )
    assert reg.status_code == 200, reg.text
    mh = {"X-CSRF-Token": reg.json()["csrf_token"]}
    options = mem.get("/api/team-options", headers=mh).json()["teams"]
    assert all(option["id"] != team_id for option in options)
    rejected = mem.post("/api/my/team", json={"team_id": team_id}, headers=mh)
    assert rejected.status_code == 403
    assert rejected.json()["error"]["code"] == "TEAM_NOT_CONFIGURED"
    denied = mem.get("/api/board", headers={**mh, "X-Team-Key": team_id})
    assert denied.status_code == 403
    assert denied.json()["error"]["code"] == "TEAM_NOT_CONFIGURED"

    # A second SM cannot switch into this team either.
    other = StarletteTestClient(client.app)
    other_sm = other.post(
        "/api/auth/register",
        json={"username": "cfg-sm2", "password": "password-123", "role": "scrum_master"},
    )
    oh = {"X-CSRF-Token": other_sm.json()["csrf_token"]}
    assert other.post("/api/session/team", json={"team_id": team_id}, headers=oh).status_code == 403

    # Owner saves the data-source mapping -> team becomes open to everyone.
    configure_team_settings(client, sm_headers)
    assert anon.get(f"/api/teams/resolve?key={team_id}").status_code == 200
    assert anon.get("/api/board", headers={"X-Team-Key": team_id}).status_code == 409
    assert anon.get("/api/board", headers={"X-Team-Key": team_id}).json()["error"]["code"] == "SYNC_REQUIRED"
    options = mem.get("/api/team-options", headers=mh).json()["teams"]
    assert any(option["id"] == team_id for option in options)
    picked = mem.post("/api/my/team", json={"team_id": team_id}, headers=mh)
    assert picked.status_code == 200, picked.text
    with anon.websocket_connect(
        f"/api/ws/whiteboard?kind=team&quarter=2027-Q1&client=anon2&team={team_id}"
    ) as ws:
        assert ws.receive_json()["type"] == "presence"


def test_scrum_master_keeps_role_and_manage_after_switching_teams(client, monkeypatch):
    """Switching between own teams must not downgrade an SM to a regular member."""

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    base_url = "https://pingcode.corp.test"
    sm = client.post(
        "/api/auth/register",
        json={"username": "switch-sm", "password": "password-123", "role": "scrum_master"},
    )
    assert sm.status_code == 200, sm.text
    h = {"X-CSRF-Token": sm.json()["csrf_token"]}
    assert client.post(
        "/api/my/tokens", json={"token": FakePingCodeClient.valid_token}, headers=h
    ).status_code == 200
    c1 = client.post("/api/teams", json={"name": "切换团队一"}, headers=h)
    assert c1.status_code == 200, c1.text
    t1 = c1.json()["active_team"]
    h = {"X-CSRF-Token": c1.json()["csrf_token"]}
    assert client.get("/api/catalog?refresh=true").status_code == 200
    configure_team_settings(client, h)
    assert client.post("/api/sync", headers=h).status_code == 200
    c2 = client.post("/api/teams", json={"name": "切换团队二"}, headers=h)
    assert c2.status_code == 200, c2.text
    t2 = c2.json()["active_team"]
    h = {"X-CSRF-Token": c2.json()["csrf_token"]}
    assert t1["id"] != t2["id"]

    # Switch back to team one and open /team?view=quarter&period=... equivalent.
    switched = client.post("/api/session/team", json={"team_id": t1["id"]}, headers=h)
    assert switched.status_code == 200, switched.text
    body = switched.json()
    assert body["role"] == "scrum_master"
    assert body["can_manage"] is True
    assert body["active_team"]["id"] == t1["id"]
    h = {"X-CSRF-Token": body["csrf_token"]}
    sess = client.get("/api/session").json()
    assert sess["role"] == "scrum_master"
    assert sess["can_manage"] is True
    board = client.get("/api/board?view=quarter&period=2027-Q1").json()
    assert board["team_periods"]["locked"] is False


def test_anonymous_realtime_and_cache_headers_for_shared_workspace(client, monkeypatch):
    """Anonymous viewers of the legacy shared workspace must get live rooms.

    The global /team, /board and /whiteboard views connect to the socket without
    a team key; they used to be rejected (403), so a shared whiteboard never
    received updates. The SPA shell must also stay revalidated so a rebuilt
    bundle can never leave a client on a cached index.html pointing at a bundle
    that no longer exists (blank page that a refresh cannot fix).
    """

    from starlette.testclient import TestClient as StarletteTestClient

    monkeypatch.setattr(main_module, "PingCodeClient", FakePingCodeClient)
    setup = client.post(
        "/api/setup/connect",
        json={"token": FakePingCodeClient.valid_token, "base_url": "https://pingcode.corp.test"},
    )
    assert setup.status_code == 200, setup.text
    headers = {"X-CSRF-Token": setup.json()["csrf_token"]}
    assert client.put("/api/settings", json=FakePingCodeClient.payload["settings"], headers=headers).status_code == 200
    assert client.post("/api/sync", headers=headers).status_code == 200
    assert client.delete("/api/session", headers=headers).status_code == 200

    with StarletteTestClient(client.app) as anonymous_client:
        with anonymous_client.websocket_connect(
            "/api/ws/whiteboard?kind=team&quarter=2027-Q1&client=a1"
        ) as ws:
            presence = ws.receive_json()
            assert presence["type"] == "presence"
            me = next(item for item in presence["clients"] if item["id"] == "a1")
            assert me["name"].startswith("访客")
            # Anonymous writes are ignored: no error frame, no broadcast.
            ws.send_json({"type": "elements", "elements": [{"id": "anon-draw"}]})

        # SPA shell is never cached; hashed assets stay immutable.
        dist = client.app.state.settings.frontend_dist
        dist.mkdir(parents=True, exist_ok=True)
        (dist / "index.html").write_text("<!doctype html><div id=\"root\"></div>", encoding="utf-8")
        shell = anonymous_client.get("/settings")
        assert shell.status_code == 200
        assert "no-cache" in shell.headers.get("cache-control", "")
