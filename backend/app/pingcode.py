from __future__ import annotations

import asyncio
import time
from typing import Any
from urllib.parse import quote

import httpx

from .errors import UpstreamError
from .security import normalize_base_url


class PingCodeClient:
    """Async PingCode Open API v2 client using a personal access token.

    The token is only placed in the Authorization header. It is never included in
    error messages, logs, URLs, or returned payloads.
    """

    def __init__(
        self,
        base_url: str,
        token: str,
        *,
        timeout: float = 30.0,
        max_retries: int = 4,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self.api_base = normalize_base_url(base_url)
        self._token = token.strip()
        if not self._token:
            raise UpstreamError(401, "PINGCODE_UNAUTHORIZED", "请填写 PingCode 个人访问令牌。")
        self.max_retries = max(0, max_retries)
        self._client = httpx.AsyncClient(
            timeout=httpx.Timeout(timeout, connect=min(timeout, 10.0)),
            headers={
                "Authorization": f"Bearer {self._token}",
                "Accept": "application/json",
                "User-Agent": "Traceboard/1.0 (PingCode Open API v2 client)",
            },
            transport=transport,
            follow_redirects=False,
        )

    async def __aenter__(self) -> "PingCodeClient":
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.close()

    async def close(self) -> None:
        await self._client.aclose()

    @staticmethod
    def _retry_after(response: httpx.Response, attempt: int) -> float:
        raw = (
            response.headers.get("x-ratelimit-retry-after")
            or response.headers.get("x-pc-retry-after")
            or response.headers.get("retry-after")
        )
        if raw is not None:
            try:
                return max(0.05, min(float(raw), 60.0))
            except ValueError:
                pass
        return max(0.05, min(0.5 * (2**attempt), 8.0))

    async def _request(
        self,
        method: str,
        path: str,
        *,
        params: dict[str, Any] | None = None,
        json_body: Any | None = None,
    ) -> Any:
        url = f"{self.api_base}{path}"
        last_network_error: Exception | None = None
        for attempt in range(self.max_retries + 1):
            try:
                response = await self._client.request(
                    method, url, params=params, json=json_body
                )
            except httpx.TimeoutException as exc:
                last_network_error = exc
                if attempt < self.max_retries:
                    await asyncio.sleep(min(0.4 * (2**attempt), 4.0))
                    continue
                raise UpstreamError(
                    504,
                    "PINGCODE_TIMEOUT",
                    "连接 PingCode 超时，请检查 API 根地址、网络或稍后重试。",
                ) from exc
            except httpx.HTTPError as exc:
                last_network_error = exc
                if attempt < self.max_retries:
                    await asyncio.sleep(min(0.4 * (2**attempt), 4.0))
                    continue
                raise UpstreamError(
                    502,
                    "PINGCODE_UNREACHABLE",
                    "无法连接 PingCode，请检查 API 根地址、网络与证书配置。",
                ) from exc

            if response.status_code == 429:
                if attempt < self.max_retries:
                    await asyncio.sleep(self._retry_after(response, attempt))
                    continue
                raise UpstreamError(
                    429,
                    "PINGCODE_RATE_LIMITED",
                    "PingCode 请求频率超限，重试后仍未成功，请稍后再同步。",
                )

            if response.status_code in {502, 503, 504} and attempt < self.max_retries:
                await asyncio.sleep(min(0.4 * (2**attempt), 4.0))
                continue

            if response.status_code == 401:
                raise UpstreamError(
                    401,
                    "PINGCODE_UNAUTHORIZED",
                    "PingCode 个人访问令牌无效、已过期，或未授予所需授权范围。",
                )

            if response.status_code == 403:
                raise UpstreamError(
                    403,
                    "PINGCODE_FORBIDDEN",
                    "PingCode 拒绝访问（403），当前账号无权访问该项目或接口。",
                )

            try:
                payload = response.json()
            except ValueError:
                payload = None

            if response.status_code >= 400:
                message = ""
                upstream_code = ""
                if isinstance(payload, dict):
                    message = str(payload.get("message") or payload.get("msg") or "")
                    upstream_code = str(payload.get("code") or "")
                message = message[:300] if message else "请求失败"
                raise UpstreamError(
                    502,
                    "PINGCODE_API_ERROR",
                    f"PingCode 接口返回错误（{response.status_code}）：{message}",
                    {"upstream_status": response.status_code, "upstream_code": upstream_code},
                )

            if payload is None:
                raise UpstreamError(
                    502, "PINGCODE_BAD_RESPONSE", "PingCode 返回了无法解析的响应。"
                )
            return payload

        # Defensive fallback; the loop above always returns or raises.
        raise UpstreamError(
            502, "PINGCODE_UNREACHABLE", "无法连接 PingCode。"
        ) from last_network_error

    async def get_all(
        self,
        path: str,
        params: dict[str, Any] | None = None,
        *,
        page_size: int = 100,
        max_pages: int = 1000,
    ) -> list[dict[str, Any]]:
        """Read every page of a PingCode paginated endpoint."""

        results: list[dict[str, Any]] = []
        for page_index in range(max_pages):
            query = dict(params or {})
            query["page_size"] = page_size
            query["page_index"] = page_index
            payload = await self._request("GET", path, params=query)
            if not isinstance(payload, dict) or not isinstance(payload.get("values"), list):
                raise UpstreamError(
                    502,
                    "PINGCODE_BAD_RESPONSE",
                    "PingCode 分页响应格式不符合预期（缺少 values）。",
                )
            values = payload["values"]
            results.extend(item for item in values if isinstance(item, dict))
            try:
                total = int(payload.get("total", len(results)))
            except (TypeError, ValueError):
                total = len(results)
            if not values or len(results) >= total:
                return results
        raise UpstreamError(
            502,
            "PINGCODE_PAGINATION_LIMIT",
            "PingCode 分页数量异常，已停止同步以免产生不完整视图。",
        )

    async def myself(self) -> dict[str, Any]:
        payload = await self._request("GET", "/v2/myself")
        if not isinstance(payload, dict) or not payload.get("id"):
            raise UpstreamError(502, "PINGCODE_BAD_RESPONSE", "PingCode 用户信息响应格式异常。")
        return payload

    async def list_projects(self) -> list[dict[str, Any]]:
        return await self.get_all("/v2/pjm/projects")

    async def list_workitem_types(self, project_id: str) -> list[dict[str, Any]]:
        return await self.get_all(
            "/v2/pjm/workitem/workitem_types",
            {"project_id": project_id},
        )

    async def list_workitems(self, project_id: str) -> list[dict[str, Any]]:
        return await self.get_all("/v2/pjm/workitems", {"project_id": project_id})

    async def list_workitem_relations(self, workitem_id: str) -> list[dict[str, Any]]:
        """Read only PingCode's standard "关联" (relate) work-item relations."""

        return await self.get_all(
            f"/v1/project/work_items/{quote(workitem_id, safe='')}/relations",
            {"relation_type": "relate"},
        )

    async def list_sprints(self, project_id: str) -> list[dict[str, Any]]:
        return await self.get_all("/v2/pjm/sprints", {"project_id": project_id})
