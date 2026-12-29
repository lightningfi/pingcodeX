"""Single-slot refresh jobs shared by everyone using a workspace.

There is at most one running refresh job per workspace. Repeated trigger
requests join that job instead of queuing another one. The manager is
in-process: it matches the single-worker deployment used by this app.
"""
from __future__ import annotations

import asyncio
import secrets
import time
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable

from .errors import AppError


Runner = Callable[["SyncJob"], Awaitable[dict[str, Any]]]


def _error_payload(exc: BaseException) -> dict[str, Any]:
    if isinstance(exc, AppError):
        return {"status": exc.status_code, "code": exc.code, "message": exc.message}
    return {
        "status": 500,
        "code": "REFRESH_FAILED",
        "message": "刷新数据失败，原缓存保持不变，请稍后重试。",
    }


@dataclass
class SyncJob:
    id: str
    workspace_key: str
    started_by: str
    status: str = "running"
    phase: str = "任务已创建"
    progress: int = 0
    started_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    finished_at: float | None = None
    result: dict[str, Any] | None = None
    error: dict[str, Any] | None = None
    done: asyncio.Event = field(default_factory=asyncio.Event, repr=False)
    task: asyncio.Task[Any] | None = field(default=None, repr=False)

    def report(self, phase: str, progress: int) -> None:
        if self.status != "running":
            return
        self.phase = phase
        self.progress = max(0, min(100, int(progress)))
        self.updated_at = time.time()

    def public(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "status": self.status,
            "phase": self.phase,
            "progress": self.progress,
            "started_at": self.started_at,
            "updated_at": self.updated_at,
            "finished_at": self.finished_at,
            "started_by": self.started_by,
            "result": self.result,
            "error": self.error,
        }


class RefreshJobManager:
    def __init__(self) -> None:
        self._active: dict[str, SyncJob] = {}
        self._last: dict[str, SyncJob] = {}
        self._start_locks: dict[str, asyncio.Lock] = {}

    def _lock(self, workspace_key: str) -> asyncio.Lock:
        lock = self._start_locks.get(workspace_key)
        if lock is None:
            lock = asyncio.Lock()
            self._start_locks[workspace_key] = lock
        return lock

    async def trigger(
        self,
        workspace_key: str,
        started_by: str,
        runner: Runner,
    ) -> tuple[SyncJob, bool]:
        """Start a job or join the active one. Returns (job, reused)."""
        async with self._lock(workspace_key):
            current = self._active.get(workspace_key)
            if current is not None:
                return current, True
            job = SyncJob(
                id=secrets.token_hex(8),
                workspace_key=workspace_key,
                started_by=started_by,
                phase="正在准备刷新任务",
                progress=1,
            )
            self._active[workspace_key] = job
            job.task = asyncio.create_task(self._run(job, runner))
            return job, False

    async def _run(self, job: SyncJob, runner: Runner) -> None:
        try:
            result = await runner(job)
            if not isinstance(result, dict):
                raise RuntimeError("refresh runner returned no result")
            job.result = result
            job.status = "succeeded"
            job.phase = "同步完成"
            job.progress = 100
            job.updated_at = time.time()
        except asyncio.CancelledError:
            job.status = "failed"
            job.phase = "刷新已中断"
            job.error = {
                "status": 503,
                "code": "REFRESH_CANCELLED",
                "message": "刷新任务被服务端中断，原缓存保持不变，请重新刷新。",
            }
            raise
        except Exception as exc:  # noqa: BLE001 - converted into a safe job error
            job.status = "failed"
            job.phase = "同步失败"
            job.error = _error_payload(exc)
            job.updated_at = time.time()
        finally:
            job.finished_at = time.time()
            job.updated_at = job.finished_at
            if self._active.get(job.workspace_key) is job:
                self._active.pop(job.workspace_key, None)
            self._last[job.workspace_key] = job
            job.done.set()

    @staticmethod
    async def wait(job: SyncJob) -> None:
        await job.done.wait()

    def status(self, workspace_key: str) -> dict[str, Any]:
        active = self._active.get(workspace_key)
        last = self._last.get(workspace_key)
        return {
            "active": active.public() if active is not None else None,
            "last": last.public() if last is not None else None,
        }
