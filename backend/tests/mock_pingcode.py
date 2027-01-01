"""A tiny local PingCode Open API v2 fake used by the browser acceptance test.

It is intentionally not part of the production package. Run with:

    python tests/mock_pingcode.py 8791
"""

from __future__ import annotations

import asyncio
import os
import sys
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

from fastapi import FastAPI, Header, Query
from fastapi.responses import JSONResponse

BACKEND_ROOT = Path(__file__).resolve().parents[1]
if str(BACKEND_ROOT) not in sys.path:
    sys.path.insert(0, str(BACKEND_ROOT))

from app.demo_data import build_demo  # noqa: E402

TOKEN = "pc-test-token"
EXTRA_TOKENS = {
    item.strip()
    for item in os.environ.get("MOCK_PINGCODE_EXTRA_TOKENS", "").split(",")
    if item.strip()
}
DATA = build_demo(datetime.now(ZoneInfo("Asia/Shanghai")).date())
app = FastAPI(title="Mock PingCode Open API v2")
_TEST_DELAY_MS = int(os.environ.get("MOCK_PINGCODE_DELAY_MS", "0"))


@app.middleware("http")
async def _test_delay(request, call_next):
    # Test-only: lets the browser acceptance harness hold a refresh job open
    # long enough to observe the shared progress strip and queue coalescing.
    if _TEST_DELAY_MS > 0 and request.url.path.startswith("/v2/"):
        await asyncio.sleep(_TEST_DELAY_MS / 1000)
    return await call_next(request)


@app.post("/__test/delay")
def set_test_delay(ms: int = Query(ge=0, le=5000)) -> dict[str, int]:
    global _TEST_DELAY_MS
    _TEST_DELAY_MS = ms
    return {"delay_ms": _TEST_DELAY_MS}


def _authorized(authorization: str | None) -> bool:
    if not authorization or not authorization.startswith("Bearer "):
        return False
    return authorization.removeprefix("Bearer ") in {TOKEN, *EXTRA_TOKENS}


def _unauthorized() -> JSONResponse:
    return JSONResponse(status_code=401, content={"code": "401", "message": "unauthorized"})


def _paged(items: list[dict[str, Any]], page_index: int, page_size: int, cap: int) -> dict[str, Any]:
    # Deliberately return smaller pages than requested so real pagination is
    # exercised by the browser flow, not just by unit tests.
    effective = max(1, min(page_size, cap))
    start = page_index * effective
    return {
        "page_size": effective,
        "page_index": page_index,
        "total": len(items),
        "values": items[start : start + effective],
    }


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "mock-pingcode"}


@app.get("/v2/myself")
def myself(authorization: str | None = Header(default=None)) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    return {
        "id": "mock-user-1",
        "name": "qa.tester",
        "display_name": "内网测试用户",
        "email": "qa.tester@corp.local",
        "timezone": "Asia/Shanghai",
    }


@app.get("/v2/pjm/projects")
def projects(
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    values = [
        {key: value for key, value in project.items() if key != "types"}
        for project in DATA["projects"]
    ]
    return _paged(values, page_index, page_size, cap=2)


@app.get("/v2/pjm/workitem/workitem_types")
def workitem_types(
    project_id: str,
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    project = next((p for p in DATA["projects"] if p["id"] == project_id), None)
    if project is None:
        return JSONResponse(status_code=404, content={"code": "404", "message": "project not found"})
    return _paged(project["types"], page_index, page_size, cap=2)


@app.get("/v2/pjm/workitems")
def workitems(
    project_id: str,
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    values = [
        {
            **item,
            "html_url": item.get("html_url")
            or f"https://open.pingcode.com/pjm/workitems/{item['id']}",
        }
        for item in DATA["workitems"]
        if item["project"]["id"] == project_id
    ]
    return _paged(values, page_index, page_size, cap=17)


@app.get("/v2/pjm/sprints")
def project_sprints(
    project_id: str,
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    seen: set[str] = set()
    values: list[dict[str, Any]] = []
    for item in DATA["workitems"]:
        if item["project"]["id"] != project_id:
            continue
        sprint = item.get("sprint")
        if not isinstance(sprint, dict) or not sprint.get("id"):
            continue
        sprint_id = str(sprint["id"])
        if sprint_id in seen:
            continue
        seen.add(sprint_id)
        values.append({**sprint, "project": item["project"]})
    return _paged(values, page_index, page_size, cap=2)


@app.get("/v2/ship/products")
def ship_products(
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    return _paged(DATA["ship_products"], page_index, page_size, cap=1)


@app.get("/v2/ship/tickets")
def ship_tickets(
    product_id: str,
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    values = [item for item in DATA["ship_tickets"] if item["product"]["id"] == product_id]
    return _paged(values, page_index, page_size, cap=3)


@app.get("/v2/ship/ideas")
def ship_ideas(
    product_id: str,
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    values = [
        {
            **item,
            "html_url": item.get("html_url")
            or f"https://open.pingcode.com/ship/ideas/{item['id']}",
        }
        for item in DATA["ship_ideas"]
        if item["product"]["id"] == product_id
    ]
    return _paged(values, page_index, page_size, cap=2)


@app.get("/v2/relations")
def relations(
    principal_type: str,
    principal_id: str,
    target_type: str,
    authorization: str | None = Header(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    expected = (principal_type, principal_id, target_type)
    rows: list[dict[str, Any]] = []
    for relation in DATA["ship_relations"]:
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
            other_id = forward[3]
        elif expected == reverse[:3]:
            other_id = reverse[3]
        else:
            continue
        rows.append(
            {
                "id": relation["relation_id"],
                "principal_type": principal_type,
                "principal": {"id": principal_id},
                "target_type": target_type,
                "target": {"id": other_id},
            }
        )
    return _paged(rows, page_index, page_size, cap=2)


@app.get("/v1/project/work_items/{workitem_id}/relations")
def workitem_relations(
    workitem_id: str,
    authorization: str | None = Header(default=None),
    relation_type: str | None = Query(default=None),
    page_index: int = Query(default=0, ge=0),
    page_size: int = Query(default=30, ge=1, le=100),
) -> Any:
    if not _authorized(authorization):
        return _unauthorized()
    if relation_type not in {None, "relate"}:
        return _paged([], page_index, page_size, cap=2)
    rows = [
        {
            "id": f"mock-rel-{feature_id}-{story_id}",
            "relation_type": "relate",
            "target_work_item": {"id": story_id},
        }
        for feature_id, story_id in DATA["links"]
        if feature_id == workitem_id
    ]
    return _paged(rows, page_index, page_size, cap=2)


if __name__ == "__main__":
    import uvicorn

    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8791
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="warning")
