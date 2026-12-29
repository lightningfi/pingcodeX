from __future__ import annotations

import asyncio

from app.errors import AppError
from app.refresh_jobs import RefreshJobManager


def test_single_slot_coalesces_triggers_and_reports_progress():
    async def scenario():
        manager = RefreshJobManager()
        running = asyncio.Event()
        release = asyncio.Event()
        calls: list[str] = []

        async def runner(job):
            calls.append(job.id)
            job.report("正在同步项目工作项（1/3）", 35)
            running.set()
            await release.wait()
            return {"items": 46, "demo": False}

        first, reused = await manager.trigger("workspace", "林知夏", runner)
        second, reused_again = await manager.trigger("workspace", "周予安", runner)
        assert first is second
        assert reused is False
        assert reused_again is True

        await running.wait()
        assert calls == [first.id]
        active = manager.status("workspace")["active"]
        assert active["status"] == "running"
        assert active["phase"] == "正在同步项目工作项（1/3）"
        assert active["progress"] == 35
        assert active["started_by"] == "林知夏"
        assert manager.status("other") == {"active": None, "last": None}

        release.set()
        await RefreshJobManager.wait(first)
        status = manager.status("workspace")
        assert status["active"] is None
        assert status["last"]["id"] == first.id
        assert status["last"]["status"] == "succeeded"
        assert status["last"]["progress"] == 100
        assert status["last"]["result"] == {"items": 46, "demo": False}

        async def quick(job):
            return {"items": 1}

        third, reused_third = await manager.trigger("workspace", "周予安", quick)
        assert third.id != first.id
        assert reused_third is False
        await RefreshJobManager.wait(third)
        assert manager.status("workspace")["last"]["id"] == third.id

    asyncio.run(scenario())


def test_failed_job_keeps_safe_error_and_releases_slot():
    async def scenario():
        manager = RefreshJobManager()

        async def failing(job):
            job.report("正在同步", 20)
            raise AppError(409, "SETTINGS_REQUIRED", "请先完成工作区配置。")

        job, _ = await manager.trigger("workspace", "陈墨", failing)
        await RefreshJobManager.wait(job)
        status = manager.status("workspace")
        assert status["active"] is None
        assert status["last"]["status"] == "failed"
        assert status["last"]["phase"] == "同步失败"
        assert status["last"]["error"] == {
            "status": 409,
            "code": "SETTINGS_REQUIRED",
            "message": "请先完成工作区配置。",
        }

        async def succeeds(job):
            return {"items": 2}

        next_job, reused = await manager.trigger("workspace", "陈墨", succeeds)
        assert reused is False
        assert next_job.id != job.id
        await RefreshJobManager.wait(next_job)
        assert manager.status("workspace")["last"]["id"] == next_job.id

    asyncio.run(scenario())
