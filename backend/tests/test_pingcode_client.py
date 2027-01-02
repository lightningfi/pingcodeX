from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from app.errors import UpstreamError
from app.pingcode import PingCodeClient


def run(coro):
    return asyncio.run(coro)


def test_myself_sends_bearer_token_and_keeps_base_path():
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json={"id": "u1", "name": "alice", "display_name": "Alice"})

    async def scenario():
        transport = httpx.MockTransport(handler)
        async with PingCodeClient(
            "https://pc.example.test/root/v2/", "pat-secret", transport=transport
        ) as client:
            return await client.myself()

    payload = run(scenario())
    assert payload["id"] == "u1"
    assert len(seen) == 1
    assert str(seen[0].url) == "https://pc.example.test/root/v2/myself"
    assert seen[0].headers["authorization"] == "Bearer pat-secret"
    assert seen[0].headers["accept"] == "application/json"


def test_get_all_paginates_until_total():
    seen_pages: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        page = request.url.params.get("page_index")
        seen_pages.append(str(page))
        assert request.url.params["page_size"] == "2"
        if page == "0":
            return httpx.Response(200, json={"total": 3, "values": [{"id": 1}, {"id": 2}]})
        return httpx.Response(200, json={"total": 3, "values": [{"id": 3}]})

    async def scenario():
        transport = httpx.MockTransport(handler)
        async with PingCodeClient(
            "https://pc.example.test", "pat", transport=transport
        ) as client:
            return await client.get_all("/v2/pjm/workitems", {"project_id": "p1"}, page_size=2)

    assert [item["id"] for item in run(scenario())] == [1, 2, 3]
    assert seen_pages == ["0", "1"]


def test_429_retry_uses_retry_after_header():
    attempts = {"count": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        attempts["count"] += 1
        if attempts["count"] == 1:
            return httpx.Response(
                429,
                headers={"X-PC-Retry-After": "0"},
                json={"code": "100038", "message": "too many requests"},
            )
        return httpx.Response(200, json={"id": "ok"})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", max_retries=2, transport=httpx.MockTransport(handler)
        ) as client:
            return await client.myself()

    assert run(scenario())["id"] == "ok"
    assert attempts["count"] == 2


def test_429_exhaustion_returns_clear_error():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(429, headers={"Retry-After": "0"}, json={"message": "slow down"})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", max_retries=1, transport=httpx.MockTransport(handler)
        ) as client:
            await client.myself()

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    assert exc.value.status_code == 429
    assert exc.value.code == "PINGCODE_RATE_LIMITED"


@pytest.mark.parametrize(
    ("status", "expected_code"),
    [(401, "PINGCODE_UNAUTHORIZED"), (403, "PINGCODE_FORBIDDEN")],
)
def test_auth_errors_are_mapped_without_leaking_token(status, expected_code):
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(status, json={"message": "denied"})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat-super-secret", transport=httpx.MockTransport(handler)
        ) as client:
            await client.myself()

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    assert exc.value.status_code == status
    assert exc.value.code == expected_code
    assert "pat-super-secret" not in exc.value.message


def test_api_error_message_is_safe_and_structured():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(400, json={"code": "E42", "message": "bad project_id"})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", max_retries=0, transport=httpx.MockTransport(handler)
        ) as client:
            await client.list_projects()

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    assert exc.value.code == "PINGCODE_API_ERROR"
    assert exc.value.status_code == 502
    assert "bad project_id" in exc.value.message
    assert exc.value.details == {
        "upstream_status": 400,
        "upstream_code": "E42",
        "upstream_message": "bad project_id",
        "endpoint": "/v2/pjm/projects",
        "required_permission": "项目读取",
    }


def test_permission_errors_name_the_missing_scope_and_upstream_reason():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(403, json={"code": "10003", "message": "无权限访问"})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", max_retries=0, transport=httpx.MockTransport(handler)
        ) as client:
            await client.get_all("/v2/ship/products")

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    error = exc.value
    assert error.status_code == 403
    assert error.code == "PINGCODE_FORBIDDEN"
    assert "产品管理读取" in error.message
    assert "/v2/ship/products" in error.message
    assert "10003" in error.message
    assert "无权限访问" in error.message
    assert error.details == {
        "upstream_status": 403,
        "upstream_code": "10003",
        "upstream_message": "无权限访问",
        "endpoint": "/v2/ship/products",
        "required_permission": "产品管理读取",
    }


def test_invalid_token_error_reports_upstream_code_and_required_scope():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(401, json={"code": "100026", "message": "'access_token'无效"})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", max_retries=0, transport=httpx.MockTransport(handler)
        ) as client:
            await client.myself()

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    error = exc.value
    assert error.code == "PINGCODE_UNAUTHORIZED"
    assert "个人身份读取" in error.message
    assert "100026" in error.message
    assert "'access_token'无效" in error.message
    assert error.details["required_permission"] == "个人身份读取（access_token / 账号信息读取）"
    assert error.details["upstream_code"] == "100026"


def test_malformed_paginated_payload_is_rejected():
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, json={"items": []})

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", transport=httpx.MockTransport(handler)
        ) as client:
            await client.list_projects()

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    assert exc.value.code == "PINGCODE_BAD_RESPONSE"


def test_network_error_is_mapped():
    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    async def scenario():
        async with PingCodeClient(
            "https://pc.example.test", "pat", max_retries=0, transport=httpx.MockTransport(handler)
        ) as client:
            await client.myself()

    with pytest.raises(UpstreamError) as exc:
        run(scenario())
    assert exc.value.code == "PINGCODE_UNREACHABLE"
