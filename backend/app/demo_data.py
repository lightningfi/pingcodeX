from __future__ import annotations

import calendar
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

from .db import Database

DEMO_WORKSPACE = "demo"
DEMO_TZ = ZoneInfo("Asia/Shanghai")


def quarter_bounds(day: date) -> tuple[date, date]:
    quarter = (day.month - 1) // 3 + 1
    start_month = 3 * quarter - 2
    last_month = start_month + 2
    start = date(day.year, start_month, 1)
    end = date(day.year, last_month, calendar.monthrange(day.year, last_month)[1])
    return start, end


def _epoch(day: date, end_of_day: bool = False) -> int:
    moment = time(18, 0) if end_of_day else time(0, 0)
    return int(datetime.combine(day, moment, tzinfo=DEMO_TZ).timestamp())


def _ref(day: date | None) -> dict[str, Any] | None:
    if day is None:
        return None
    return {"date": _epoch(day), "with_time": 0}


def build_demo(today: date | None = None) -> dict[str, Any]:
    """Build a realistic, deterministic demo dataset around today's quarter.

    The data deliberately contains every supported exception type: date
    containment violations, missing dates, missing owners/estimates, a due date
    before the start date, every traceability gap, and a shared story.
    """

    today = today or datetime.now(DEMO_TZ).date()
    q_start, q_end = quarter_bounds(today)
    q_number = (today.month - 1) // 3 + 1
    next_quarter_start = q_end + timedelta(days=1)

    def d(n: int) -> date:
        return q_start + timedelta(days=n)

    def e(n: int) -> date:
        return q_end - timedelta(days=n)

    # Two cross-project sprint cycles. Grouping in the planner is by dates, so
    # every project below intentionally uses the same cycle boundaries.
    active_start = max(q_start, today - timedelta(days=9))
    active_end = active_start + timedelta(days=13)
    previous_start = active_start - timedelta(days=14)
    previous_end = previous_start + timedelta(days=13)
    cycles = {
        "active": {
            "start": active_start,
            "end": active_end,
            "name": "Sprint 13 · 版本收口",
        },
        "previous": {
            "start": previous_start,
            "end": previous_end,
            "name": "Sprint 12 · 交付冲刺",
        },
    }

    people = {
        "lin": {"id": "demo-user-lin", "name": "linzhixia", "display_name": "林知夏"},
        "zhou": {"id": "demo-user-zhou", "name": "zhouyuan", "display_name": "周予安"},
        "chen": {"id": "demo-user-chen", "name": "chenmo", "display_name": "陈墨"},
        "su": {"id": "demo-user-su", "name": "suqing", "display_name": "苏晴"},
        "he": {"id": "demo-user-he", "name": "hechuan", "display_name": "何川"},
        "tang": {"id": "demo-user-tang", "name": "tangke", "display_name": "唐可"},
    }

    project_specs: dict[str, dict[str, Any]] = {
        "nova": {
            "id": "demo-proj-nova",
            "name": "Nova 产品研发",
            "identifier": "NOVA",
            "color": "#1F6F5C",
            "template_type": "scrum",
            "types": {
                "feature": {
                    "id": "demo-type-nova-feature",
                    "name": "特性",
                    "group": "requirement",
                },
            },
        },
        "orbit": {
            "id": "demo-proj-orbit",
            "name": "Orbit 客户端",
            "identifier": "ORBIT",
            "color": "#3F6FA6",
            "template_type": "scrum",
            "types": {
                "story": {
                    "id": "demo-type-orbit-story",
                    "name": "用户故事",
                    "group": "requirement",
                },
                "task": {
                    "id": "demo-type-orbit-task",
                    "name": "任务",
                    "group": "task",
                },
            },
        },
        "atlas": {
            "id": "demo-proj-atlas",
            "name": "Atlas 服务端",
            "identifier": "ATLAS",
            "color": "#A4643C",
            "template_type": "scrum",
            "types": {
                "story": {
                    "id": "demo-type-atlas-story",
                    "name": "用户故事",
                    "group": "requirement",
                },
                "task": {
                    "id": "demo-type-atlas-task",
                    "name": "任务",
                    "group": "task",
                },
            },
        },
    }

    def project_ref(key: str) -> dict[str, Any]:
        spec = project_specs[key]
        return {
            "id": spec["id"],
            "name": spec["name"],
            "identifier": spec["identifier"],
            "template_type": spec["template_type"],
            "is_archived": 0,
            "is_deleted": 0,
        }

    def sprint_ref(project_key: str, cycle_key: str) -> dict[str, Any]:
        cycle = cycles[cycle_key]
        spec = project_specs[project_key]
        return {
            "id": f"demo-sprint-{project_key}-{cycle_key}",
            "name": cycle["name"],
            "start": _ref(cycle["start"]),
            "due": _ref(cycle["end"]),
            "status": "in_progress" if cycle_key == "active" else "completed",
        }

    def choose_cycle(project_key: str, start: date | None, due: date | None) -> dict[str, Any] | None:
        if start is None and due is None:
            return None
        interval_start = start or due
        interval_end = due or start
        assert interval_start is not None and interval_end is not None
        if interval_start <= interval_end:
            for key in ("active", "previous"):
                cycle = cycles[key]
                if interval_start <= cycle["end"] and interval_end >= cycle["start"]:
                    return sprint_ref(project_key, key)
        return None

    state_styles = {
        "pending": ("待处理", "#8D968F"),
        "in_progress": ("进行中", "#3267A8"),
        "done": ("已完成", "#2B7A62"),
    }

    workitems: list[dict[str, Any]] = []
    numeric_by_project: dict[str, int] = {}

    def wid(project_key: str, number: int) -> str:
        return f"demo-wi-{project_key}-{number}"

    def add(
        project_key: str,
        type_key: str,
        number: int,
        title: str,
        *,
        start: date | None,
        due: date | None,
        assignee: str | None,
        estimate: float | None,
        parent: tuple[str, int] | None = None,
        description: str = "",
        state_type: str = "in_progress",
        points: float | None = None,
        sprint: str | None = "auto",
    ) -> None:
        spec = project_specs[project_key]
        type_ref = dict(spec["types"][type_key])
        state_name, state_color = state_styles[state_type]
        owner = dict(people[assignee]) if assignee else None
        sprint_value: dict[str, Any] | None
        if sprint == "auto":
            sprint_value = choose_cycle(project_key, start, due)
        elif sprint in cycles:
            sprint_value = sprint_ref(project_key, sprint)
        else:
            sprint_value = None
        now_ts = int(datetime.now(timezone.utc).timestamp())
        workitems.append(
            {
                "id": wid(project_key, number),
                "url": f"/v2/pjm/workitems/{wid(project_key, number)}",
                "short_id": f"demo{number}",
                "html_url": None,
                "project": project_ref(project_key),
                "identifier": number,
                "whole_identifier": f"{spec['identifier']}-{number}",
                "title": title,
                "type": type_ref,
                "start": _ref(start),
                "due": _ref(due),
                "parent_id": wid(*parent) if parent else None,
                "assignee": owner,
                "sprint": sprint_value,
                "state": {
                    "id": f"demo-state-{state_type}",
                    "name": state_name,
                    "type": state_type,
                    "color": state_color,
                },
                "priority": None,
                "description": f"<p>{description}</p>" if description else "",
                "completed_at": _epoch(due, end_of_day=True) if state_type == "done" and due else None,
                "properties": {
                    "estimated_workload": estimate,
                    "remaining_workload": estimate,
                    "story_points": points,
                },
                "tags": [],
                "participants": [],
                "created_at": now_ts,
                "updated_at": now_ts,
                "is_archived": 0,
                "is_deleted": 0,
                "_demo": True,
            }
        )
        numeric_by_project[project_key] = max(
            numeric_by_project.get(project_key, 0), number
        )

    # ---------------------------------------------------------------------- features
    add("nova", "feature", 201, "接入 OIDC 企业身份源", start=d(2), due=e(10),
        assignee="zhou", estimate=16,
        description="支持企业通过 OIDC 完成单点登录，覆盖租户发现、回调与会话审计。")
    add("nova", "feature", 202, "角色权限矩阵", start=d(15), due=e(8),
        assignee="zhou", estimate=20,
        description="以角色与权限点矩阵管理精细化授权，支持角色配置和策略计算。")
    add("nova", "feature", 203, "审批流可视化配置", start=d(30), due=e(12),
        assignee="lin", estimate=12,
        description="配置化审批流，让业务可以自行调整审批节点。")
    add("nova", "feature", 204, "工单自动分类", start=d(18), due=e(20),
        assignee="zhou", estimate=18,
        description="根据规则对进入队列的工单自动打标与分类。")
    add("nova", "feature", 205, "知识条目相似度召回", start=d(35), due=e(5),
        assignee="zhou", estimate=16,
        description="为工单处理提供相关知识条目与摘要推荐。")
    add("nova", "feature", 206, "核心接口链路追踪", start=None, due=None,
        assignee="zhou", estimate=10,
        description="尚未排期的核心链路追踪特性。")
    add("nova", "feature", 207, "移动端离线草稿", start=d(25), due=e(20),
        assignee="chen", estimate=8, parent=None,
        description="支持移动端在弱网环境下保存离线草稿；尚未归入任何产品需求。")

    # -------------------------------------------------------------- Orbit user stories
    add("orbit", "story", 301, "登录页支持企业 SSO 入口", start=d(5), due=e(20),
        assignee="chen", estimate=8, points=5,
        description="根据邮箱域名识别企业租户，在登录页展示 SSO 入口。")
    add("orbit", "story", 304, "个人安全设置展示 SSO 绑定", start=d(65), due=e(8),
        assignee="tang", estimate=5, points=3,
        description="个人安全设置中的 SSO 绑定状态展示，当前尚未拆解任务。")
    add("orbit", "story", 306, "角色管理界面", start=d(16), due=e(15),
        assignee="chen", estimate=8, points=5,
        description="提供角色列表、权限点勾选和保存交互。")
    add("orbit", "story", 308, "分类结果人工纠偏", start=d(22), due=e(25),
        assignee="chen", estimate=6, points=3,
        description="座席可以纠正自动分类结果，并将反馈上报服务端。")
    add("orbit", "story", 311, "帮助中心改版视觉走查", start=active_start + timedelta(days=2),
        due=active_start + timedelta(days=8), assignee="tang", estimate=None, points=3,
        description="帮助中心改版后的视觉走查与交接，当前没有关联到任何特性。")
    add("orbit", "story", 313, "离线草稿本地缓存", start=d(26), due=e(22),
        assignee="chen", estimate=5, points=3,
        description="在移动端 WebView 中保存工单离线草稿。")

    # -------------------------------------------------------------- Atlas user stories
    add("atlas", "story", 302, "OIDC 回调与会话签发", start=d(4), due=e(18),
        assignee="su", estimate=12, points=8,
        description="接入 OIDC Provider，完成回调校验、令牌交换与服务端会话签发。")
    add("atlas", "story", 305, "权限策略模型与接口", start=d(8), due=e(30),
        assignee="su", estimate=12, points=8,
        description="建立角色、权限点与资源范围的数据模型和策略计算接口。")
    add("atlas", "story", 307, "分类规则引擎", start=d(25), due=e(12),
        assignee="su", estimate=10, points=5,
        description="实现工单分类规则 DSL 的解析与推理服务。")
    add("atlas", "story", 309, "向量索引构建与增量更新", start=d(30), due=e(15),
        assignee="su", estimate=12, points=8,
        description="建设知识条目的向量索引及增量更新链路。")
    add("atlas", "story", 312, "知识摘要生成服务", start=d(40), due=e(10),
        assignee=None, estimate=8, points=5,
        description="为召回的知识条目生成简明摘要；与特性 NOVA-203 的审批配置存在复用关系，可结合评估。")
    add("atlas", "story", 320, "审计日志统一查询接口", start=d(70), due=e(12),
        assignee="su", estimate=6, points=3,
        description="统一的审计日志查询接口，同时服务于 SSO 会话审计与权限变更审计。")

    # ------------------------------------------------------------------- Orbit tasks
    add("orbit", "task", 401, "实现 SSO 按钮与租户发现", start=d(6), due=e(28),
        assignee="chen", estimate=4, parent=("orbit", 301))
    add("orbit", "task", 402, "补充 SSO 登录错误态", start=d(10), due=e(24),
        assignee=None, estimate=2, parent=("orbit", 301))
    add("orbit", "task", 403, "登录页端到端测试", start=d(12), due=e(22),
        assignee="he", estimate=None, parent=("orbit", 301))
    add("orbit", "task", 406, "角色列表与权限勾选", start=d(18), due=e(25),
        assignee="chen", estimate=5, parent=("orbit", 306))
    add("orbit", "task", 407, "保存角色权限交互", start=d(20), due=d(18),
        assignee="chen", estimate=3, parent=("orbit", 306))
    add("orbit", "task", 408, "工单分类反馈入口", start=d(24), due=e(30),
        assignee="chen", estimate=4, parent=("orbit", 308))
    add("orbit", "task", 409, "纠偏埋点与上报", start=d(26), due=e(28),
        assignee="chen", estimate=2, parent=("orbit", 308))
    add("orbit", "task", 416, "草稿 IndexedDB 封装", start=d(27), due=e(28),
        assignee="chen", estimate=3, parent=("orbit", 313))
    add("orbit", "task", 417, "离线恢复与冲突提示", start=d(30), due=e(24),
        assignee="chen", estimate=2, parent=("orbit", 313))
    add("orbit", "task", 418, "视觉走查清单与验收", start=active_start + timedelta(days=3),
        due=active_start + timedelta(days=7), assignee="tang", estimate=2,
        parent=("orbit", 311), state_type="done")

    # ------------------------------------------------------------------- Atlas tasks
    add("atlas", "task", 401, "接入 OIDC Provider 元数据", start=d(5), due=e(25),
        assignee="su", estimate=6, parent=("atlas", 302))
    add("atlas", "task", 402, "实现回调校验与令牌交换", start=d(8), due=e(22),
        assignee="su", estimate=4, parent=("atlas", 302))
    add("atlas", "task", 403, "会话审计日志", start=d(14), due=e(19),
        assignee="su", estimate=2, parent=("atlas", 302))
    add("atlas", "task", 404, "权限点数据模型", start=d(10), due=e(36),
        assignee="su", estimate=4, parent=("atlas", 305))
    add("atlas", "task", 405, "策略计算接口", start=d(14), due=e(32),
        assignee="su", estimate=5, parent=("atlas", 305))
    add("atlas", "task", 406, "接口契约测试", start=d(16), due=e(30),
        assignee=None, estimate=3, parent=("atlas", 305))
    add("atlas", "task", 407, "规则 DSL 解析", start=d(26), due=e(25),
        assignee="su", estimate=4, parent=("atlas", 307))
    add("atlas", "task", 408, "分类推理服务", start=d(28), due=e(20),
        assignee="su", estimate=4, parent=("atlas", 307))
    add("atlas", "task", 409, "规则回归用例", start=d(30), due=e(18),
        assignee="he", estimate=2, parent=("atlas", 307))
    add("atlas", "task", 410, "向量化任务队列", start=d(32), due=e(28),
        assignee="su", estimate=5, parent=("atlas", 309))
    add("atlas", "task", 411, "索引检索接口", start=d(34), due=e(25),
        assignee="su", estimate=5, parent=("atlas", 309))
    add("atlas", "task", 412, "召回质量评测脚本", start=d(36), due=e(21),
        assignee="he", estimate=2, parent=("atlas", 309))
    add("atlas", "task", 413, "摘要 Prompt 模板", start=d(40), due=e(28),
        assignee="su", estimate=3, parent=("atlas", 312))
    add("atlas", "task", 414, "摘要接口联调", start=d(42), due=e(20),
        assignee=None, estimate=2, parent=("atlas", 312))
    add("atlas", "task", 415, "摘要质量抽检", start=d(44), due=e(12),
        assignee="he", estimate=3, parent=("atlas", 312))
    add("atlas", "task", 420, "审计日志分页查询", start=d(72), due=e(14),
        assignee="su", estimate=3, parent=("atlas", 320))
    add("atlas", "task", 421, "审计日志导出与脱敏", start=d(75), due=e(12),
        assignee="he", estimate=2, parent=("atlas", 320))

    # --------------------------------------------------------------------- catalog
    projects: list[dict[str, Any]] = []
    for key in ("nova", "orbit", "atlas"):
        spec = project_specs[key]
        projects.append(
            {
                "id": spec["id"],
                "name": spec["name"],
                "identifier": spec["identifier"],
                "color": spec["color"],
                "template_type": spec["template_type"],
                "is_archived": 0,
                "is_deleted": 0,
                "types": [dict(value) for value in spec["types"].values()],
            }
        )

    # ------------------------------------------------ Ship product: tickets -> ideas
    product_ref = {
        "id": "demo-product-nova",
        "name": "Nova 客户服务云",
        "identifier": "NOVA",
        "is_archived": 0,
        "is_deleted": 0,
    }
    ship_products = [
        {
            "id": "demo-product-nova",
            "name": "Nova 客户服务云",
            "identifier": "NOVA",
            "description": "Nova 客户服务云的产品管理空间：客户工单评审后转为产品需求，再进入研发项目交付。",
            "color": "#1F6F5C",
            "is_archived": 0,
            "is_deleted": 0,
        }
    ]
    idea_specs = [
        ("demo-idea-101", "NOVA-101", "企业级单点登录与权限精细化", d(0), e(5), "lin", "已计划", "in_progress", "P1",
         "企业客户对统一身份认证与精细化授权有明确诉求，是 Q4 的核心产品主题。"),
        ("demo-idea-102", "NOVA-102", "智能工单分流与知识推荐", d(31), e(0), "lin", "已计划", "in_progress", "P1",
         "通过自动分类与知识召回，降低一线工单处理成本。"),
        ("demo-idea-103", "NOVA-103", "Q4 稳定性与可观测性专项", d(0), e(10), "zhou", "进行中", "in_progress", "P0",
         "围绕核心链路稳定性与可观测性开展专项治理。"),
        ("demo-idea-104", "NOVA-104", "客户反馈门户体验升级", d(20), e(20), "lin", "待排期", "pending", "P2",
         "升级客户反馈入口，目前尚未拆解特性。"),
    ]
    ship_ideas: list[dict[str, Any]] = []
    for idea_id, key, title, start, due, owner, state_name, state_type, priority, description in idea_specs:
        ship_ideas.append(
            {
                "id": idea_id,
                "whole_identifier": key,
                "short_id": idea_id,
                "title": title,
                "product": dict(product_ref),
                "assignee": dict(people[owner]),
                "state": {"id": f"demo-idea-state-{state_type}", "name": state_name, "type": state_type},
                "priority": {"id": f"demo-priority-{priority}", "name": priority},
                "plan_at": {
                    "from": _ref(start),
                    "to": _ref(due),
                    "granularity": "day",
                },
                "description": f"<p>{description}</p>",
                "html_url": None,
                "properties": {},
                "is_archived": 0,
                "is_deleted": 0,
                "_demo": True,
            }
        )

    ticket_specs = [
        (1, "希望企业邮箱账号可以直接单点登录", "星河零售 · 客服中心", "星河零售", "客户门户", "已转需求", "completed", "P1", "lin", "demo-idea-101"),
        (2, "角色权限需要细到单个菜单按钮", "远山制造 · 实施团队", "远山制造", "实施反馈", "已转需求", "completed", "P1", "tang", "demo-idea-101"),
        (3, "工单分类不准，希望自动识别问题类型", "青禾电商 · 客服运营", "青禾电商", "客户成功", "已转需求", "completed", "P1", "lin", "demo-idea-102"),
        (4, "客服处理工单时找不到相关知识", "星河零售 · 客服中心", "星河零售", "客户门户", "已转需求", "completed", "P2", "tang", "demo-idea-102"),
        (5, "核心接口偶发超时，希望有链路追踪", "远山制造 · 运维团队", "远山制造", "技术支持", "已转需求", "completed", "P0", "zhou", "demo-idea-103"),
        (6, "客户反馈入口太深，希望改为悬浮入口", "青禾电商 · 客户体验", "青禾电商", "客户门户", "已转需求", "completed", "P2", "lin", "demo-idea-104"),
        (7, "希望支持导出历史会话记录", "星河零售 · 质检团队", "星河零售", "客户门户", "待处理", "pending", "P3", "tang", None),
        (8, "移动端工单列表加载较慢", "远山制造 · 一线坐席", "远山制造", "客户门户", "待处理", "pending", "P2", "lin", None),
    ]
    ship_tickets: list[dict[str, Any]] = []
    ship_relations: list[dict[str, Any]] = []
    for number, title, submitter_name, company_name, channel_name, state_name, state_type, priority, owner, idea_id in ticket_specs:
        ticket = {
            "id": f"demo-ticket-{number}",
            "whole_identifier": f"NOVA-T{100 + number}",
            "short_id": f"demo-ticket-{number}",
            "title": title,
            "product": dict(product_ref),
            "assignee": dict(people[owner]),
            "submitter": {"id": f"demo-submitter-{number}", "name": submitter_name, "display_name": submitter_name},
            "company": {"id": f"demo-company-{number}", "name": company_name},
            "channel": {"id": f"demo-channel-{number}", "name": channel_name},
            "state": {"id": f"demo-ticket-state-{state_type}", "name": state_name, "type": state_type},
            "priority": {"id": f"demo-priority-{priority}", "name": priority},
            "description": f"<p>{submitter_name} 反馈：{title}。</p>",
            "html_url": None,
            "_demo": True,
        }
        ship_tickets.append(ticket)
        if idea_id:
            ship_relations.append(
                {
                    "relation_id": f"demo-rel-ticket-{number}-idea",
                    "principal_type": "ticket",
                    "principal_id": ticket["id"],
                    "target_type": "idea",
                    "target_id": idea_id,
                }
            )

    for idea_id, feature_ids in {
        "demo-idea-101": ["demo-wi-nova-201", "demo-wi-nova-202", "demo-wi-nova-203"],
        "demo-idea-102": ["demo-wi-nova-204", "demo-wi-nova-205"],
        "demo-idea-103": ["demo-wi-nova-206"],
    }.items():
        for feature_id in feature_ids:
            ship_relations.append(
                {
                    "relation_id": f"demo-rel-{idea_id}-{feature_id}",
                    "principal_type": "idea",
                    "principal_id": idea_id,
                    "target_type": "workitem",
                    "target_id": feature_id,
                }
            )

    settings = {
        "product_id": "demo-product-nova",
        "parent_project_id": "demo-proj-nova",
        "requirement_type_ids": [],
        "feature_type_ids": ["demo-type-nova-feature"],
        "delivery_mode": "local",
        "child_projects": [
            {
                "project_id": "demo-proj-orbit",
                "story_type_ids": ["demo-type-orbit-story"],
                "task_type_ids": ["demo-type-orbit-task"],
            },
            {
                "project_id": "demo-proj-atlas",
                "story_type_ids": ["demo-type-atlas-story"],
                "task_type_ids": ["demo-type-atlas-task"],
            },
        ],
    }

    links = [
        ("demo-wi-nova-201", "demo-wi-orbit-301"),
        ("demo-wi-nova-201", "demo-wi-atlas-302"),
        ("demo-wi-nova-201", "demo-wi-orbit-304"),
        ("demo-wi-nova-201", "demo-wi-atlas-320"),
        ("demo-wi-nova-202", "demo-wi-atlas-305"),
        ("demo-wi-nova-202", "demo-wi-orbit-306"),
        ("demo-wi-nova-202", "demo-wi-atlas-320"),
        ("demo-wi-nova-204", "demo-wi-atlas-307"),
        ("demo-wi-nova-204", "demo-wi-orbit-308"),
        ("demo-wi-nova-205", "demo-wi-atlas-309"),
        ("demo-wi-nova-205", "demo-wi-atlas-312"),
        ("demo-wi-nova-207", "demo-wi-orbit-313"),
    ]

    return {
        "today": today.isoformat(),
        "quarter": {"year": today.year, "quarter": q_number, "start": q_start.isoformat(), "end": q_end.isoformat()},
        "next_quarter_start": next_quarter_start.isoformat(),
        "cycles": {
            key: {
                **value,
                "start": value["start"].isoformat(),
                "end": value["end"].isoformat(),
            }
            for key, value in cycles.items()
        },
        "projects": projects,
        "ship_products": ship_products,
        "ship_ideas": ship_ideas,
        "ship_tickets": ship_tickets,
        "ship_relations": ship_relations,
        "workitems": workitems,
        "settings": settings,
        "links": links,
        "people": people,
    }


def seed_demo(
    db: Database,
    workspace_key: str = DEMO_WORKSPACE,
    today: date | None = None,
    now: float | None = None,
) -> dict[str, Any]:
    """Reset a workspace and load the demo dataset into the local cache."""

    import time

    now = now if now is not None else time.time()
    payload = build_demo(today)
    db.reset_workspace(workspace_key)
    db.save_catalog(workspace_key, payload["projects"], now)
    db.save_ship_products(workspace_key, payload["ship_products"], now)
    db.replace_ship_data(
        workspace_key,
        payload["settings"]["product_id"],
        payload["ship_tickets"],
        payload["ship_ideas"],
        payload["ship_relations"],
        now,
    )
    db.save_settings(workspace_key, payload["settings"])
    project_ids = [project["id"] for project in payload["projects"]]
    db.replace_workitems(workspace_key, project_ids, payload["workitems"], now)
    project_sprints: dict[tuple[str, str], dict[str, Any]] = {}
    for item in payload["workitems"]:
        sprint = item.get("sprint")
        project = item.get("project")
        if (
            isinstance(sprint, dict)
            and sprint.get("id")
            and isinstance(project, dict)
            and project.get("id")
        ):
            project_id = str(project["id"])
            sprint_id = str(sprint["id"])
            project_sprints[(project_id, sprint_id)] = {
                "project_id": project_id,
                "sprint_id": sprint_id,
                "payload": sprint,
            }
    db.replace_sprints(workspace_key, list(project_sprints.values()), now)
    created_at = datetime.fromtimestamp(now, tz=timezone.utc).isoformat(timespec="seconds")
    for feature_id, story_id in payload["links"]:
        db.add_link(
            workspace_key,
            feature_id,
            story_id,
            "demo",
            "演示工作区",
            created_at,
        )
    return payload


def demo_user() -> dict[str, Any]:
    return {
        "id": "demo-user-lin",
        "name": "linzhixia",
        "display_name": "林知夏",
        "email": "lin.zhixia@example.internal",
        "timezone": "Asia/Shanghai",
    }
