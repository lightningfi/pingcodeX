from __future__ import annotations

import math
import re
from collections import Counter, defaultdict
from datetime import date, datetime, time, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from .errors import AppError
from .models import WorkspaceSettings

QUARTER_RE = re.compile(r"^(\d{4})-Q([1-4])$")
ROLE_ORDER = {"requirement": 0, "feature": 1, "story": 2, "task": 3, "other": 4}
CATEGORY_ORDER = {
    "schedule": 0,
    "assignee": 1,
    "estimate": 2,
    "traceability": 3,
    "delivery": 4,
    "iteration": 5,
}
SEVERITY_ORDER = {"error": 0, "warning": 1, "info": 2}
AUTO_CAPACITY_HOURS_PER_DAY = 8.0
AUTO_CAPACITY_WORKDAYS = 5
PLAN_PREPARATION_LEAD_DAYS = 30


def quarter_bounds(day: date) -> tuple[date, date]:
    q_index = (day.month - 1) // 3
    start_month = q_index * 3 + 1
    next_month = start_month + 3
    if next_month > 12:
        next_start = date(day.year + 1, 1, 1)
    else:
        next_start = date(day.year, next_month, 1)
    return date(day.year, start_month, 1), next_start - timedelta(days=1)


def quarter_id(day: date) -> str:
    return f"{day.year}-Q{(day.month - 1) // 3 + 1}"


def preferred_quarter_id(today: date) -> str:
    """Default to the next quarter during its preparation window."""

    _, quarter_end = quarter_bounds(today)
    if (quarter_end - today).days <= PLAN_PREPARATION_LEAD_DAYS:
        return quarter_id(quarter_end + timedelta(days=1))
    return quarter_id(today)


def _workday_count(start: date, end: date) -> int:
    if end < start:
        return 0
    return sum(
        1
        for offset in range((end - start).days + 1)
        if (start + timedelta(days=offset)).weekday() < AUTO_CAPACITY_WORKDAYS
    )


def _quarter_bounds_by_index(index: int) -> tuple[int, int, date, date]:
    year, zero_quarter = divmod(index, 4)
    start = date(year, zero_quarter * 3 + 1, 1)
    end = quarter_bounds(start)[1]
    return year, zero_quarter + 1, start, end


def _quarter_period(year: int, quarter: int, start: date, end: date) -> dict[str, Any]:
    return {
        "id": f"{year}-Q{quarter}",
        "label": f"{year} Q{quarter}",
        "start": start.isoformat(),
        "end": end.isoformat(),
    }


def _date_from_ref(ref: Any, tz: ZoneInfo) -> date | None:
    if not isinstance(ref, dict):
        return None
    raw = ref.get("date")
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        return None
    if not math.isfinite(raw) or raw <= 0 or raw > 10_000_000_000:
        return None
    try:
        return datetime.fromtimestamp(raw, tz=tz).date()
    except (OverflowError, OSError, ValueError):
        return None


def _parse_iso_date(value: str | None) -> date | None:
    if not value:
        return None
    try:
        return date.fromisoformat(value)
    except ValueError:
        return None


def _assignee_of(item: dict[str, Any]) -> dict[str, Any] | None:
    raw = item.get("assignee")
    if not isinstance(raw, dict):
        return None
    name = raw.get("display_name") or raw.get("name") or raw.get("id")
    if not name:
        return None
    return {"id": str(raw.get("id") or name), "name": str(name)}


def _project_of(item: dict[str, Any]) -> dict[str, Any]:
    raw = item.get("project") if isinstance(item.get("project"), dict) else {}
    return {
        "id": str(raw.get("id") or item.get("project_id") or ""),
        "name": str(raw.get("name") or raw.get("identifier") or "未命名项目"),
        "identifier": str(raw.get("identifier") or ""),
    }


def _label(item: dict[str, Any]) -> str:
    key = item.get("whole_identifier") or item.get("short_id") or item.get("id") or "工作项"
    return f"{key}「{str(item.get('title') or '未命名工作项')}」"


def _safe_float(value: Any) -> float | None:
    if isinstance(value, bool) or value is None:
        return None
    if isinstance(value, str) and not value.strip():
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _estimate_state(item: dict[str, Any]) -> tuple[str, float | None, Any]:
    props = item.get("properties") if isinstance(item.get("properties"), dict) else {}
    raw = props.get("estimated_workload")
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return "missing", None, raw
    value = _safe_float(raw)
    if value is None or value <= 0:
        return "invalid", None, raw
    return "ok", value, raw


def _fmt_hours(value: Any) -> str:
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value)[:40]


def _fmt_date(value: date | None) -> str:
    return value.isoformat() if value else "未填写"


def resolve_role(settings: WorkspaceSettings, item: dict[str, Any]) -> str:
    """Resolve a work item's role in the configured trace chain."""

    project_raw = item.get("project") if isinstance(item.get("project"), dict) else {}
    project_id = str(project_raw.get("id") or item.get("project_id") or "")
    type_id = str((item.get("type") or {}).get("id") or "")
    if project_id == settings.parent_project_id:
        if type_id in set(settings.requirement_type_ids):
            return "requirement"
        if type_id in set(settings.feature_type_ids):
            return "feature"
    for child in settings.child_projects:
        if project_id == child.project_id:
            if type_id in set(child.story_type_ids):
                return "story"
            if type_id in set(child.task_type_ids):
                return "task"
            return "other"
    return "other"


def summarize_item(
    item: dict[str, Any], role: str, timezone_name: str = "Asia/Shanghai"
) -> dict[str, Any]:
    """A compact work item shape used by relation and picker endpoints."""

    tz = ZoneInfo(timezone_name)
    start = _date_from_ref(item.get("start"), tz)
    due = _date_from_ref(item.get("due"), tz)
    state_raw = item.get("state") if isinstance(item.get("state"), dict) else {}
    estimate_status, estimate_value, _ = _estimate_state(item)
    raw_url = item.get("html_url")
    return {
        "id": str(item.get("id") or ""),
        "key": str(item.get("whole_identifier") or item.get("short_id") or item.get("id") or ""),
        "title": str(item.get("title") or "未命名工作项"),
        "role": role,
        "type_name": str((item.get("type") or {}).get("name") or "未分类"),
        "project": _project_of(item),
        "assignee": _assignee_of(item),
        "start": start.isoformat() if start else None,
        "due": due.isoformat() if due else None,
        "estimate_hours": estimate_value if estimate_status == "ok" else None,
        "state": (
            {"name": str(state_raw.get("name") or ""), "type": str(state_raw.get("type") or "")}
            if state_raw
            else None
        ),
        "html_url": raw_url
        if isinstance(raw_url, str) and raw_url.startswith(("http://", "https://"))
        else None,
    }


def _sort_issues(issues: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return sorted(
        issues,
        key=lambda issue: (
            SEVERITY_ORDER.get(issue["severity"], 9),
            CATEGORY_ORDER.get(issue["category"], 9),
            issue["rule"],
            issue["id"],
        ),
    )


def _build_periods(
    items: list[dict[str, Any]],
    tz: ZoneInfo,
    today: date,
    project_sprints: list[dict[str, Any]] | None = None,
) -> dict[str, list[dict[str, Any]]]:
    """Build quarter options and cross-project sprint cycles (grouped by dates)."""

    quarter_map: dict[str, tuple[date, date]] = {}
    base_index = today.year * 4 + (today.month - 1) // 3
    for index in range(base_index - 2, base_index + 3):
        year, q_num, start, end = _quarter_bounds_by_index(index)
        quarter_map[f"{year}-Q{q_num}"] = (start, end)

    for item in items:
        for key in ("start", "due"):
            value = _date_from_ref(item.get(key), tz)
            if value:
                quarter_map[quarter_id(value)] = quarter_bounds(value)
        sprint = item.get("sprint") if isinstance(item.get("sprint"), dict) else {}
        for key in ("start", "due"):
            value = _date_from_ref(sprint.get(key), tz)
            if value:
                quarter_map[quarter_id(value)] = quarter_bounds(value)

    for row in project_sprints or []:
        if not isinstance(row, dict):
            continue
        sprint = row.get("payload") if isinstance(row.get("payload"), dict) else row
        for key in ("start", "due"):
            value = _date_from_ref(sprint.get(key), tz)
            if value:
                quarter_map[quarter_id(value)] = quarter_bounds(value)

    quarters: list[dict[str, Any]] = []
    for period_key, (start, end) in quarter_map.items():
        year_text, q_text = period_key.split("-Q")
        quarters.append(_quarter_period(int(year_text), int(q_text), start, end))
    quarters.sort(key=lambda period: period["start"], reverse=True)

    groups: dict[tuple[str, str], dict[str, Any]] = {}
    for item in items:
        sprint = item.get("sprint")
        if not isinstance(sprint, dict) or not sprint.get("id"):
            continue
        start = _date_from_ref(sprint.get("start"), tz)
        due = _date_from_ref(sprint.get("due"), tz)
        if not start or not due or due < start:
            continue
        key = (start.isoformat(), due.isoformat())
        group = groups.setdefault(
            key,
            {
                "names": Counter(),
                "sprint_ids": set(),
                "project_ids": set(),
                "statuses": set(),
            },
        )
        group["names"][str(sprint.get("name") or "未命名迭代")] += 1
        group["sprint_ids"].add(str(sprint["id"]))
        group["project_ids"].add(_project_of(item)["id"])
        if sprint.get("status"):
            group["statuses"].add(str(sprint["status"]))
    for row in project_sprints or []:
        if not isinstance(row, dict):
            continue
        sprint = row.get("payload") if isinstance(row.get("payload"), dict) else row
        if not isinstance(sprint, dict) or not sprint.get("id"):
            continue
        start = _date_from_ref(sprint.get("start"), tz)
        due = _date_from_ref(sprint.get("due"), tz)
        if not start or not due or due < start:
            continue
        key = (start.isoformat(), due.isoformat())
        group = groups.setdefault(
            key,
            {
                "names": Counter(),
                "sprint_ids": set(),
                "project_ids": set(),
                "statuses": set(),
            },
        )
        group["names"][str(sprint.get("name") or "未命名迭代")] += 1
        group["sprint_ids"].add(str(sprint["id"]))
        project_id = str(
            row.get("project_id")
            or (sprint.get("project") or {}).get("id")
            or ""
        )
        if project_id:
            group["project_ids"].add(project_id)
        if sprint.get("status"):
            group["statuses"].add(str(sprint["status"]))

    sprints: list[dict[str, Any]] = []
    for (start_text, due_text), group in groups.items():
        start = date.fromisoformat(start_text)
        due = date.fromisoformat(due_text)
        names_sorted = [name for name, _ in group["names"].most_common()]
        if len(names_sorted) == 1:
            label = names_sorted[0]
        else:
            label = f"{names_sorted[0]} 等 {len(names_sorted)} 个迭代"
        if today < start:
            status = "upcoming"
        elif today > due:
            status = "closed"
        else:
            status = "active"
        sprints.append(
            {
                "id": f"sprint:{start_text}:{due_text}",
                "label": label,
                "names": names_sorted,
                "start": start_text,
                "end": due_text,
                "sprint_ids": sorted(group["sprint_ids"]),
                "project_ids": sorted(group["project_ids"]),
                "project_count": len(group["project_ids"]),
                "status": status,
            }
        )
    status_order = {"active": 0, "upcoming": 1, "closed": 2}
    sprints.sort(
        key=lambda cycle: (
            status_order[cycle["status"]],
            cycle["start"] if cycle["status"] != "closed" else "",
        ),
        reverse=False,
    )
    # For closed cycles, show the most recent one first; Python's stable sort lets
    # us reverse only that group after the primary status ordering.
    closed = [c for c in sprints if c["status"] == "closed"]
    closed.sort(key=lambda cycle: cycle["start"], reverse=True)
    sprints = [c for c in sprints if c["status"] != "closed"] + closed
    return {"quarters": quarters, "sprints": sprints}


def _empty_summary() -> dict[str, Any]:
    return {
        "total_items": 0,
        "by_role": {"requirement": 0, "feature": 0, "story": 0, "task": 0, "other": 0},
        "issue_counts": {
            "schedule": 0,
            "assignee": 0,
            "estimate": 0,
            "traceability": 0,
            "delivery": 0,
            "iteration": 0,
            "error": 0,
            "warning": 0,
        },
        "affected_items": {
            "schedule": 0,
            "assignee": 0,
            "estimate": 0,
            "traceability": 0,
            "delivery": 0,
            "iteration": 0,
        },
        "assignee": {"assigned": 0, "missing": 0, "rate": 1.0},
        "estimate": {
            "registered": 0,
            "missing": 0,
            "invalid": 0,
            "rate": 1.0,
            "total_hours": 0,
        },
        "schedule": {"checked": 0, "affected": 0, "rate": 1.0},
        "traceability": {
            "score": 100,
            "requirements": 0,
            "requirements_with_feature": 0,
            "requirements_without_feature": 0,
            "features": 0,
            "features_linked": 0,
            "features_without_story": 0,
            "features_without_requirement": 0,
            "stories": 0,
            "stories_with_task": 0,
            "stories_unlinked": 0,
        },
    }


def build_board(
    items: list[dict[str, Any]],
    links: list[dict[str, Any]],
    settings: dict[str, Any] | WorkspaceSettings,
    view: str,
    period: str | None = None,
    *,
    timezone_name: str = "Asia/Shanghai",
    today: date | None = None,
    synced_at: float | None = None,
    ship_ideas: list[dict[str, Any]] | None = None,
    ship_tickets: list[dict[str, Any]] | None = None,
    ship_relations: list[dict[str, Any]] | None = None,
    workitem_relations: list[dict[str, Any]] | None = None,
    project_sprints: list[dict[str, Any]] | None = None,
    prefer_planned_quarter: bool = True,
    member_leaves: dict[str, dict[str, float]] | None = None,
) -> dict[str, Any]:
    """Build the plan board for a quarter or a cross-project sprint window.

    New-style workspaces use Ship ideas (产品需求) as roots:
        Ship ticket -> Ship idea -> project feature -> child-project story -> task
    Ticket/idea and idea/work-item links come from PingCode native relations.
    Legacy workspaces without ``product_id`` keep requirement work items in the
    parent project as roots (existing unit tests and older configurations).
    """

    try:
        tz = ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError as exc:
        raise AppError(500, "INVALID_TIMEZONE", f"无效的时区配置：{timezone_name}") from exc
    if view not in {"quarter", "sprint"}:
        raise AppError(400, "INVALID_VIEW", "视图类型只能是 quarter 或 sprint。")
    current_day = today or datetime.now(tz).date()
    cfg = settings if isinstance(settings, WorkspaceSettings) else WorkspaceSettings.model_validate(settings)
    ship_ideas = [idea for idea in (ship_ideas or []) if isinstance(idea, dict) and idea.get("id")]
    ship_tickets = [ticket for ticket in (ship_tickets or []) if isinstance(ticket, dict) and ticket.get("id")]
    ship_relations = [rel for rel in (ship_relations or []) if isinstance(rel, dict)]
    ticket_by_id = {str(ticket["id"]): ticket for ticket in ship_tickets}
    tickets_for_idea: dict[str, list[dict[str, Any]]] = defaultdict(list)
    raw_idea_feature_pairs: list[tuple[str, str]] = []
    for relation in ship_relations:
        principal_type = relation.get("principal_type")
        target_type = relation.get("target_type")
        principal_id = str(relation.get("principal_id") or "")
        target_id = str(relation.get("target_id") or "")
        if not principal_id or not target_id:
            continue
        pair = {principal_type, target_type}
        if pair == {"ticket", "idea"}:
            idea_id = principal_id if principal_type == "idea" else target_id
            ticket_id = target_id if principal_type == "idea" else principal_id
            ticket = ticket_by_id.get(ticket_id)
            if ticket is not None:
                tickets_for_idea[idea_id].append(ticket)
        elif pair == {"idea", "workitem"}:
            idea_id = principal_id if principal_type == "idea" else target_id
            workitem_id = target_id if principal_type == "idea" else principal_id
            raw_idea_feature_pairs.append((idea_id, workitem_id))

    def ticket_ref(ticket: dict[str, Any]) -> dict[str, Any]:
        state = ticket.get("state") if isinstance(ticket.get("state"), dict) else {}
        priority = ticket.get("priority") if isinstance(ticket.get("priority"), dict) else {}
        submitter = ticket.get("submitter") if isinstance(ticket.get("submitter"), dict) else {}
        company = ticket.get("company") if isinstance(ticket.get("company"), dict) else {}
        raw_url = ticket.get("html_url")
        return {
            "id": str(ticket.get("id") or ""),
            "key": str(ticket.get("whole_identifier") or ticket.get("short_id") or ticket.get("id") or ""),
            "title": str(ticket.get("title") or "未命名工单"),
            "state": {"name": str(state.get("name") or ""), "type": str(state.get("type") or "")}
            if state
            else None,
            "priority": str(priority.get("name") or "") or None,
            "submitter": str(submitter.get("display_name") or submitter.get("name") or "") or None,
            "company": str(company.get("name") or "") or None,
            "html_url": raw_url
            if isinstance(raw_url, str) and raw_url.startswith(("http://", "https://"))
            else None,
        }

    idea_synthetics: list[dict[str, Any]] = []
    idea_ids: set[str] = set()
    if cfg.product_id:
        for idea in ship_ideas:
            idea_id = str(idea["id"])
            if idea_id in idea_ids:
                continue
            plan_at = idea.get("plan_at") if isinstance(idea.get("plan_at"), dict) else {}
            product_ref = idea.get("product") if isinstance(idea.get("product"), dict) else {}
            linked_tickets = sorted(
                {str(ticket["id"]): ticket for ticket in tickets_for_idea.get(idea_id, [])}.values(),
                key=lambda ticket: str(ticket.get("whole_identifier") or ticket.get("id")),
            )
            idea_synthetics.append(
                {
                    "id": idea_id,
                    "whole_identifier": idea.get("whole_identifier") or idea.get("short_id") or idea_id,
                    "short_id": idea.get("short_id"),
                    "title": idea.get("title") or "未命名产品需求",
                    "project": {
                        "id": product_ref.get("id") or cfg.product_id,
                        "name": product_ref.get("name") or "产品管理",
                        "identifier": product_ref.get("identifier") or "",
                    },
                    "type": {"id": "__ship_idea__", "name": "产品需求", "group": "requirement"},
                    "start": plan_at.get("from"),
                    "due": plan_at.get("to"),
                    "parent_id": None,
                    "assignee": idea.get("assignee"),
                    "properties": idea.get("properties") if isinstance(idea.get("properties"), dict) else {},
                    "state": idea.get("state") if isinstance(idea.get("state"), dict) else None,
                    "sprint": None,
                    "description": idea.get("description") or "",
                    "html_url": idea.get("html_url"),
                    "_source_kind": "ship_idea",
                    "_tickets": [ticket_ref(ticket) for ticket in linked_tickets],
                }
            )
            idea_ids.add(idea_id)

    periods = _build_periods(
        [*items, *idea_synthetics],
        tz,
        current_day,
        project_sprints=project_sprints,
    )

    # ---------------------------------------------------------- resolve scope
    scope: dict[str, Any] = {
        "kind": view,
        "period_id": None,
        "label": "",
        "start": None,
        "end": None,
        "timezone": timezone_name,
        "sprint_ids": [],
    }
    start_day: date | None = None
    end_day: date | None = None
    if view == "quarter":
        if period:
            match = QUARTER_RE.fullmatch(period)
            if not match:
                raise AppError(400, "INVALID_PERIOD", "季度格式应为 YYYY-Q1 到 YYYY-Q4。")
            year, q_num = int(match.group(1)), int(match.group(2))
            start_month = (q_num - 1) * 3 + 1
            start_day = date(year, start_month, 1)
            end_day = quarter_bounds(start_day)[1]
            scope.update(
                period_id=period,
                label=f"{year} Q{q_num}",
                start=start_day.isoformat(),
                end=end_day.isoformat(),
            )
        else:
            period_id = (
                preferred_quarter_id(current_day)
                if prefer_planned_quarter
                else quarter_id(current_day)
            )
            candidate = next((p for p in periods["quarters"] if p["id"] == period_id), None)
            if candidate is None:
                match = QUARTER_RE.fullmatch(period_id)
                assert match is not None
                year, q_num = int(match.group(1)), int(match.group(2))
                start_day = date(year, (q_num - 1) * 3 + 1, 1)
                end_day = quarter_bounds(start_day)[1]
                candidate = _quarter_period(
                    year, q_num, start_day, end_day
                )
            scope.update(
                period_id=candidate["id"],
                label=candidate["label"],
                start=candidate["start"],
                end=candidate["end"],
            )
            start_day = date.fromisoformat(candidate["start"])
            end_day = date.fromisoformat(candidate["end"])
    else:
        cycles = periods["sprints"]
        chosen: dict[str, Any] | None = None
        if period:
            chosen = next((cycle for cycle in cycles if cycle["id"] == period), None)
            if chosen is None:
                raise AppError(
                    400,
                    "PERIOD_NOT_FOUND",
                    "所选 Sprint 窗口不在缓存中，请刷新数据或重新选择周期。",
                )
        elif cycles:
            chosen = next((c for c in cycles if c["status"] == "active"), None)
            if chosen is None:
                chosen = next((c for c in cycles if c["status"] == "upcoming"), None)
            if chosen is None:
                chosen = cycles[0]
        if chosen:
            scope.update(
                period_id=chosen["id"],
                label=chosen["label"],
                start=chosen["start"],
                end=chosen["end"],
                sprint_ids=chosen["sprint_ids"],
            )
            start_day = date.fromisoformat(chosen["start"])
            end_day = date.fromisoformat(chosen["end"])
        else:
            scope["label"] = "尚未同步到迭代"

    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    periods_out = periods
    if start_day is None or end_day is None:
        return {
            "scope": scope,
            "delivery_mode": cfg.delivery_mode,
            "generated_at": generated_at,
            "synced_at": synced_at,
            "timezone": timezone_name,
            "today": current_day.isoformat(),
            "requirements": [],
            "orphan_features": [],
            "unlinked_stories": [],
            "summary": _empty_summary(),
            "issues": [],
            "people": [],
            "projects": [],
            "periods": periods_out,
            "sprint_load": None,
            "quarter_load": None,
        }

    # -------------------------------------------------------------- indexing
    by_id: dict[str, dict[str, Any]] = {}
    for item in items:
        item_id = item.get("id")
        if isinstance(item_id, str) and item_id and item_id not in by_id:
            by_id[item_id] = item
    for item in idea_synthetics:
        if item["id"] not in by_id:
            by_id[item["id"]] = item
    project_by_id = {item_id: _project_of(item) for item_id, item in by_id.items()}
    project_catalog = {project["id"]: project for project in project_by_id.values()}

    # Sprint planning only counts actual Sprint commitments (work items whose
    # own sprint id is in the aligned window). Ancestors are kept later as
    # trace context, but are not commitments and are not checked/counted as
    # sprint work. Quarter planning keeps its existing quarter + trace closure.
    sprint_member_ids: set[str] = set()
    if view == "sprint":
        for item_id, item in by_id.items():
            if item_id in idea_ids:
                continue
            sprint_raw = item.get("sprint")
            if (
                isinstance(sprint_raw, dict)
                and str(sprint_raw.get("id") or "") in scope["sprint_ids"]
            ):
                sprint_member_ids.add(item_id)

    role_cache: dict[str, str] = {}

    def role_of(item_id: str) -> str:
        if item_id in role_cache:
            return role_cache[item_id]
        role = "requirement" if item_id in idea_ids else resolve_role(cfg, by_id[item_id])
        role_cache[item_id] = role
        return role

    native_children: dict[str, list[str]] = defaultdict(list)
    for item_id, item in by_id.items():
        parent_id = item.get("parent_id")
        if not parent_id or parent_id not in by_id or parent_id == item_id:
            continue
        if project_by_id[parent_id]["id"] != project_by_id[item_id]["id"]:
            continue
        native_children[str(parent_id)].append(item_id)

    date_cache: dict[str, tuple[date | None, date | None]] = {
        item_id: (
            _date_from_ref(item.get("start"), tz),
            _date_from_ref(item.get("due"), tz),
        )
        for item_id, item in by_id.items()
    }

    project_sprint_windows: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for row in project_sprints or []:
        if not isinstance(row, dict):
            continue
        payload = row.get("payload") if isinstance(row.get("payload"), dict) else row
        sprint_id = str(row.get("sprint_id") or payload.get("id") or "")
        project_id = str(
            row.get("project_id")
            or (payload.get("project") or {}).get("id")
            or ""
        )
        start = _date_from_ref(payload.get("start"), tz)
        due = _date_from_ref(payload.get("due"), tz)
        if not sprint_id or not project_id or not start or not due or due < start:
            continue
        workdays = _workday_count(start, due)
        project_sprint_windows[project_id].append(
            {
                "id": sprint_id,
                "project_id": project_id,
                "name": str(payload.get("name") or "未命名迭代"),
                "start": start,
                "due": due,
                "workdays": workdays,
                "capacity_hours": round(workdays * AUTO_CAPACITY_HOURS_PER_DAY, 2),
            }
        )
    for project_id in project_sprint_windows:
        project_sprint_windows[project_id].sort(
            key=lambda item: (item["start"], item["due"], item["name"], item["id"])
        )

    def sort_item_ids(ids: list[str]) -> list[str]:
        def key(item_id: str) -> tuple[Any, ...]:
            start, due = date_cache[item_id]
            item = by_id[item_id]
            return (
                ROLE_ORDER.get(role_of(item_id), 9),
                start or date.max,
                due or date.max,
                str(item.get("whole_identifier") or item.get("short_id") or item_id),
            )

        return sorted(set(ids), key=key)

    for parent_id in list(native_children):
        native_children[parent_id] = sort_item_ids(native_children[parent_id])

    def ancestor_chain(item_id: str) -> list[str]:
        chain: list[str] = []
        seen = {item_id}
        current = item_id
        for _ in range(200):
            parent_id = by_id[current].get("parent_id")
            if not parent_id or parent_id not in by_id or parent_id in seen:
                break
            chain.append(str(parent_id))
            seen.add(parent_id)
            current = str(parent_id)
        return chain

    ancestor_cache = {item_id: ancestor_chain(item_id) for item_id in by_id}

    def native_descendants(item_id: str) -> set[str]:
        seen: set[str] = set()
        stack = list(native_children.get(item_id, []))
        while stack:
            current = stack.pop()
            if current in seen:
                continue
            seen.add(current)
            stack.extend(native_children.get(current, []))
        return seen

    descendant_cache = {item_id: native_descendants(item_id) for item_id in by_id}

    # ----------------------------------------------------- delivery feature edges
    # The configured mode decides how features connect to delivery stories:
    # PingCode work-item "relate", cross-project parent/child work items, or
    # the legacy manually maintained local links.
    links_by_feature: dict[str, list[str]] = defaultdict(list)
    valid_link_pairs: set[tuple[str, str]] = set()
    if cfg.delivery_mode == "local":
        for link in links:
            feature_id = link.get("feature_id")
            story_id = link.get("story_id")
            if not isinstance(feature_id, str) or not isinstance(story_id, str):
                continue
            if feature_id not in by_id or story_id not in by_id:
                continue
            if role_of(feature_id) != "feature" or role_of(story_id) != "story":
                continue
            valid_link_pairs.add((feature_id, story_id))
    elif cfg.delivery_mode == "parent":
        for story_id, item in by_id.items():
            if role_of(story_id) != "story":
                continue
            feature_id = str(item.get("parent_id") or "")
            if (
                feature_id
                and feature_id in by_id
                and role_of(feature_id) == "feature"
            ):
                valid_link_pairs.add((feature_id, story_id))
    else:
        for relation in workitem_relations or []:
            if not isinstance(relation, dict):
                continue
            if str(relation.get("relation_type") or "relate") != "relate":
                continue
            feature_id = str(
                relation.get("source_id")
                or relation.get("feature_id")
                or relation.get("principal_id")
                or ""
            )
            story_id = str(
                relation.get("target_id") or relation.get("story_id") or ""
            )
            if feature_id not in by_id or story_id not in by_id:
                continue
            if role_of(feature_id) != "feature" or role_of(story_id) != "story":
                continue
            valid_link_pairs.add((feature_id, story_id))
    for feature_id, story_id in valid_link_pairs:
        links_by_feature[feature_id].append(story_id)
    for feature_id in list(links_by_feature):
        links_by_feature[feature_id] = sort_item_ids(links_by_feature[feature_id])
    incoming_story_ids = {story_id for _, story_id in valid_link_pairs}

    # Native PingCode relation: Ship product idea -> project feature.
    idea_links_by_idea: dict[str, list[str]] = defaultdict(list)
    idea_feature_edges: set[tuple[str, str]] = set()
    for idea_id, feature_id in raw_idea_feature_pairs:
        if idea_id not in idea_ids or feature_id not in by_id:
            continue
        if role_of(feature_id) != "feature":
            continue
        if (idea_id, feature_id) not in idea_feature_edges:
            idea_feature_edges.add((idea_id, feature_id))
            idea_links_by_idea[idea_id].append(feature_id)
    for idea_id in list(idea_links_by_idea):
        idea_links_by_idea[idea_id] = sort_item_ids(idea_links_by_idea[idea_id])
    idea_linked_features = {feature_id for _, feature_id in idea_feature_edges}

    # ----------------------------------------------------------- full branches
    def build_tree(item_id: str, path: frozenset[str]) -> dict[str, Any]:
        children: list[dict[str, Any]] = []
        if item_id not in path:
            next_path = path | {item_id}
            for child_id in native_children.get(item_id, []):
                children.append(build_tree(child_id, next_path))
            if item_id in idea_ids:
                for feature_id in idea_links_by_idea.get(item_id, []):
                    children.append(build_tree(feature_id, next_path))
            if role_of(item_id) == "feature":
                for story_id in links_by_feature.get(item_id, []):
                    children.append(build_tree(story_id, next_path))
        return {"id": item_id, "children": children}

    def collect_ids(tree: dict[str, Any], bucket: set[str]) -> None:
        bucket.add(tree["id"])
        for child in tree["children"]:
            collect_ids(child, bucket)

    def own_in_cycle(item_id: str) -> bool:
        if view == "sprint":
            return item_id in sprint_member_ids
        start, due = date_cache[item_id]
        if start is None and due is None:
            return False
        effective_start = start or due
        effective_due = due or start
        assert effective_start is not None and effective_due is not None
        return effective_start <= end_day and effective_due >= start_day

    def tree_in_cycle(tree: dict[str, Any]) -> bool:
        ids: set[str] = set()
        collect_ids(tree, ids)
        return any(own_in_cycle(item_id) for item_id in ids)

    requirement_ids = [item_id for item_id in by_id if role_of(item_id) == "requirement"]
    feature_ids = [item_id for item_id in by_id if role_of(item_id) == "feature"]
    story_ids = [item_id for item_id in by_id if role_of(item_id) == "story"]

    def requirement_features(requirement_id: str) -> set[str]:
        """Features that belong to a requirement (legacy native or Ship relation)."""

        found = {
            descendant
            for descendant in descendant_cache.get(requirement_id, set())
            if role_of(descendant) == "feature"
        }
        found.update(idea_links_by_idea.get(requirement_id, []))
        return found

    def feature_has_requirement(feature_id: str) -> bool:
        """True when a feature is anchored to an idea or legacy parent requirement."""

        chain = [feature_id, *ancestor_cache.get(feature_id, [])]
        if any(node in idea_linked_features for node in chain):
            return True
        return any(role_of(ancestor) == "requirement" for ancestor in ancestor_cache.get(feature_id, []))

    root_requirement_ids: list[str] = []
    if cfg.product_id:
        root_requirement_ids = list(idea_ids)
    else:
        for item_id in requirement_ids:
            if not any(role_of(ancestor) == "requirement" for ancestor in ancestor_cache[item_id]):
                root_requirement_ids.append(item_id)
    root_requirement_ids = sorted(
        root_requirement_ids,
        key=lambda item_id: str(by_id[item_id].get("whole_identifier") or item_id),
    )
    orphan_feature_ids = [
        item_id
        for item_id in feature_ids
        if not feature_has_requirement(item_id)
    ]
    orphan_feature_ids = sorted(
        orphan_feature_ids,
        key=lambda item_id: str(by_id[item_id].get("whole_identifier") or item_id),
    )
    unlinked_story_ids = [item_id for item_id in story_ids if item_id not in incoming_story_ids]
    unlinked_story_ids = sorted(
        unlinked_story_ids,
        key=lambda item_id: str(by_id[item_id].get("whole_identifier") or item_id),
    )

    requirement_trees = [
        tree
        for tree in (build_tree(item_id, frozenset()) for item_id in root_requirement_ids)
        if tree_in_cycle(tree)
    ]
    orphan_trees = [
        tree
        for tree in (build_tree(item_id, frozenset()) for item_id in orphan_feature_ids)
        if tree_in_cycle(tree)
    ]
    unlinked_trees = [
        tree
        for tree in (build_tree(item_id, frozenset()) for item_id in unlinked_story_ids)
        if tree_in_cycle(tree)
    ]
    selected_trees = requirement_trees + orphan_trees + unlinked_trees

    if view == "sprint":
        # Keep the path from product requirements down to every committed item,
        # but drop non-committed sibling branches. The kept ancestors are
        # rendered as context only (no issues, not part of the load).
        def prune_to_committed(tree: dict[str, Any]) -> dict[str, Any] | None:
            kept_children = [
                kept
                for kept in (prune_to_committed(child) for child in tree["children"])
                if kept is not None
            ]
            if tree["id"] in sprint_member_ids or kept_children:
                return {"id": tree["id"], "children": kept_children}
            return None

        requirement_trees = [
            pruned
            for pruned in (prune_to_committed(tree) for tree in requirement_trees)
            if pruned is not None
        ]
        orphan_trees = [
            pruned
            for pruned in (prune_to_committed(tree) for tree in orphan_trees)
            if pruned is not None
        ]
        unlinked_trees = [
            pruned
            for pruned in (prune_to_committed(tree) for tree in unlinked_trees)
            if pruned is not None
        ]
        selected_trees = requirement_trees + orphan_trees + unlinked_trees

    included_ids: set[str] = set()
    for tree in selected_trees:
        collect_ids(tree, included_ids)
    # Item-level checks only apply to the actual commitment set. Ancestors kept
    # for context still render, but they are not Sprint commitments.
    check_ids = included_ids if view == "quarter" else included_ids & sprint_member_ids

    # Collect every occurrence edge (shared stories produce one edge per feature).
    edge_pairs: set[tuple[str, str]] = set()
    portfolio_edges: set[tuple[str, str]] = set()

    def collect_edges(tree: dict[str, Any]) -> None:
        parent_id = tree["id"]
        for child in tree["children"]:
            child_id = child["id"]
            pair = (parent_id, child_id)
            edge_pairs.add(pair)
            if (parent_id, child_id) in valid_link_pairs:
                portfolio_edges.add(pair)
            collect_edges(child)

    for tree in selected_trees:
        collect_edges(tree)

    children_by_parent: dict[str, set[str]] = defaultdict(set)
    for parent_id, child_id in edge_pairs:
        children_by_parent[parent_id].add(child_id)

    # ---------------------------------------------------------- issue checks
    item_issues: dict[str, list[dict[str, Any]]] = defaultdict(list)
    edge_issues: dict[tuple[str, str], list[dict[str, Any]]] = defaultdict(list)
    all_issues: dict[str, dict[str, Any]] = {}

    def register_item_issue(
        item_id: str,
        rule: str,
        category: str,
        severity: str,
        title: str,
        message: str,
    ) -> None:
        issue = {
            "id": f"{rule}:{item_id}",
            "rule": rule,
            "category": category,
            "severity": severity,
            "workitem_id": item_id,
            "related_workitem_id": None,
            "title": title,
            "message": message,
        }
        if issue["id"] not in all_issues:
            all_issues[issue["id"]] = issue
            item_issues[item_id].append(issue)

    def register_edge_issue(
        parent_id: str,
        child_id: str,
        rule: str,
        title: str,
        message: str,
    ) -> None:
        issue = {
            "id": f"{rule}:{child_id}:{parent_id}",
            "rule": rule,
            "category": "schedule",
            "severity": "error",
            "workitem_id": child_id,
            "related_workitem_id": parent_id,
            "title": title,
            "message": message,
        }
        if issue["id"] not in all_issues:
            all_issues[issue["id"]] = issue
            edge_issues[(parent_id, child_id)].append(issue)

    hours_state: dict[str, tuple[str, float | None, Any]] = {
        item_id: (
            ("not_applicable", None, None)
            if item_id in idea_ids
            else _estimate_state(by_id[item_id])
        )
        for item_id in included_ids
    }

    for item_id in sorted(check_ids):
        item = by_id[item_id]
        start, due = date_cache[item_id]
        if start is None:
            register_item_issue(
                item_id,
                "MISSING_START",
                "schedule",
                "error",
                "缺少开始日期",
                f"{_label(item)}尚未填写开始日期。",
            )
        if due is None:
            register_item_issue(
                item_id,
                "MISSING_DUE",
                "schedule",
                "error",
                "缺少完成日期",
                f"{_label(item)}尚未填写完成日期。",
            )
        if start is not None and due is not None and due < start:
            register_item_issue(
                item_id,
                "DUE_BEFORE_START",
                "schedule",
                "error",
                "完成早于开始",
                f"{_label(item)}的完成日期 {due.isoformat()} 早于开始日期 {start.isoformat()}。",
            )
        if _assignee_of(item) is None:
            register_item_issue(
                item_id,
                "ASSIGNEE_MISSING",
                "assignee",
                "error",
                "未填写负责人",
                f"{_label(item)}尚未填写负责人。",
            )
        estimate_status, _, estimate_raw = hours_state[item_id]
        if estimate_status == "missing":
            register_item_issue(
                item_id,
                "ESTIMATE_MISSING",
                "estimate",
                "error",
                "未登记预估工时",
                f"{_label(item)}尚未登记预估工时。",
            )
        elif estimate_status == "invalid":
            register_item_issue(
                item_id,
                "ESTIMATE_INVALID",
                "estimate",
                "error",
                "预估工时无效",
                f"{_label(item)}的预估工时「{_fmt_hours(estimate_raw)}」无效，应填写大于 0 的数字。",
            )

    # Parent/child date containment is checked for both native and portfolio edges.
    for parent_id, child_id in sorted(edge_pairs):
        if child_id not in check_ids:
            continue
        parent = by_id[parent_id]
        child = by_id[child_id]
        parent_start, parent_due = date_cache[parent_id]
        child_start, child_due = date_cache[child_id]
        if (parent_id, child_id) in portfolio_edges:
            relation_label = "关联特性"
        elif (parent_id, child_id) in idea_feature_edges:
            relation_label = "产品需求"
        else:
            relation_label = "父项"
        if child_start is not None and parent_start is not None and child_start < parent_start:
            register_edge_issue(
                parent_id,
                child_id,
                "CHILD_START_BEFORE_PARENT",
                "子项早于父项开始",
                f"{_label(child)}开始于 {child_start.isoformat()}，早于{relation_label} {_label(parent)} 的开始日期 {parent_start.isoformat()}。",
            )
        if child_due is not None and parent_due is not None and child_due > parent_due:
            register_edge_issue(
                parent_id,
                child_id,
                "CHILD_DUE_AFTER_PARENT",
                "子项晚于父项完成",
                f"{_label(child)}完成于 {child_due.isoformat()}，晚于{relation_label} {_label(parent)} 的完成日期 {parent_due.isoformat()}。",
            )

    # Traceability gaps (warnings, they do not replace the three hard checks).
    for item_id in sorted(check_ids):
        item = by_id[item_id]
        role = role_of(item_id)
        descendants = descendant_cache.get(item_id, set())
        if role == "requirement":
            if not requirement_features(item_id):
                register_item_issue(
                    item_id,
                    "REQUIREMENT_NO_FEATURE",
                    "traceability",
                    "warning",
                    "需求未关联特性",
                    f"{_label(item)}尚未关联任何项目特性。",
                )
        elif role == "feature":
            if not feature_has_requirement(item_id):
                register_item_issue(
                    item_id,
                    "FEATURE_NO_REQUIREMENT",
                    "traceability",
                    "warning",
                    "特性未关联产品需求",
                    f"{_label(item)}没有挂接到任何产品需求。",
                )
            if not any(story_id in included_ids for story_id in links_by_feature.get(item_id, [])):
                register_item_issue(
                    item_id,
                    "FEATURE_NO_STORY",
                    "traceability",
                    "warning",
                    "特性未关联故事",
                    f"{_label(item)}尚未关联任何交付项目的用户故事。",
                )
        elif role == "story":
            if item_id not in incoming_story_ids:
                register_item_issue(
                    item_id,
                    "STORY_UNLINKED",
                    "traceability",
                    "warning",
                    "故事未关联特性",
                    f"{_label(item)}尚未被任何父项目特性关联。",
                )
            if not any(role_of(desc) == "task" for desc in descendants):
                register_item_issue(
                    item_id,
                    "STORY_NO_TASK",
                    "traceability",
                    "warning",
                    "故事未拆解任务",
                    f"{_label(item)}下没有任务，交付拆解尚不完整。",
                )

    # ------------------------------------------ iteration assignment checks
    def current_sprint(item_id: str) -> tuple[str | None, str | None]:
        sprint = by_id[item_id].get("sprint")
        if isinstance(sprint, dict) and sprint.get("id"):
            return (
                str(sprint["id"]),
                str(sprint.get("name") or "未命名迭代"),
            )
        return None, None

    def overlap_days(
        start: date | None,
        due: date | None,
        window: dict[str, Any],
    ) -> int:
        if start is None or due is None or due < start:
            return 0
        left = max(start, window["start"])
        right = min(due, window["due"])
        return max(0, (right - left).days + 1)

    def date_expected_sprint(item_id: str) -> dict[str, Any] | None:
        start, due = date_cache[item_id]
        project_id = project_by_id[item_id]["id"]
        windows = project_sprint_windows.get(project_id, [])
        if not start or not due or due < start or not windows:
            return None
        overlaps = [
            (overlap_days(start, due, window), window)
            for window in windows
            if overlap_days(start, due, window) > 0
        ]
        if not overlaps:
            return None
        overlaps.sort(
            key=lambda pair: (-pair[0], pair[1]["start"], pair[1]["name"])
        )
        return overlaps[0][1]

    def story_expected_sprint(item_id: str) -> dict[str, Any] | None:
        start, due = date_cache[item_id]
        project_id = project_by_id[item_id]["id"]
        windows = project_sprint_windows.get(project_id, [])
        if not start or not due or due < start or not windows:
            return None
        assigned_id, _ = current_sprint(item_id)
        if assigned_id:
            assigned = next(
                (window for window in windows if window["id"] == assigned_id),
                None,
            )
            if assigned is not None and overlap_days(start, due, assigned) > 0:
                return assigned
        return date_expected_sprint(item_id)

    story_expected = {
        story_id: story_expected_sprint(story_id) for story_id in story_ids
    }

    def task_expected_sprint(item_id: str) -> dict[str, Any] | None:
        for ancestor_id in ancestor_cache.get(item_id, []):
            if role_of(ancestor_id) != "story":
                continue
            expected = story_expected.get(ancestor_id)
            if expected is not None:
                return expected
            break
        return date_expected_sprint(item_id)

    def sprint_expected_text(window: dict[str, Any]) -> str:
        project = project_catalog.get(window["project_id"], {})
        project_name = str(
            project.get("name")
            or project.get("identifier")
            or window["project_id"]
        )
        return (
            f"{project_name} / {window['name']}"
            f"（{window['start'].isoformat()} 至 {window['due'].isoformat()}，"
            f"{window['workdays']} 个工作日 / {window['capacity_hours']:g}h）"
        )

    delivery_project_ids = {child.project_id for child in cfg.child_projects}
    for item_id in sorted(check_ids):
        role = role_of(item_id)
        if role not in {"story", "task"}:
            continue
        project_id = project_by_id[item_id]["id"]
        if project_id not in delivery_project_ids:
            continue
        windows = project_sprint_windows.get(project_id, [])
        if not windows:
            continue
        item = by_id[item_id]
        start, due = date_cache[item_id]
        expected = (
            story_expected.get(item_id)
            if role == "story"
            else task_expected_sprint(item_id)
        )
        assigned_id, assigned_name = current_sprint(item_id)
        if expected is None:
            if start and due and due >= start:
                register_item_issue(
                    item_id,
                    "SPRINT_EXPECTED_NOT_FOUND",
                    "iteration",
                    "error",
                    "没有匹配的迭代",
                    f"{_label(item)}的计划日期未落在交付项目"
                    f"「{project_by_id[item_id]['name']}」的任何迭代窗口内，"
                    "无法确定期望迭代。",
                )
            continue
        expected_text = sprint_expected_text(expected)
        if assigned_id is None:
            register_item_issue(
                item_id,
                "SPRINT_NOT_ASSIGNED",
                "iteration",
                "error",
                "未设置迭代",
                f"{_label(item)}未设置迭代；期望迭代：{expected_text}。",
            )
        elif assigned_id != expected["id"]:
            register_item_issue(
                item_id,
                "SPRINT_ASSIGNMENT_MISMATCH",
                "iteration",
                "error",
                "迭代设置不合理",
                f"{_label(item)}当前迭代为「{assigned_name}」，"
                f"期望迭代：{expected_text}。",
            )

    # ----------------------------------------- quarter: delivery rollup checks
    # No product-level target hours: roll up direct children by feature/story.
    delivery_rollup: dict[str, dict[str, Any]] = {}
    if view == "quarter":
        rollup_child_role = {"feature": "story", "story": "task"}
        rollup_child_label = {"story": "用户故事", "task": "任务"}
        for parent_id in sorted(check_ids):
            expected_child_role = rollup_child_role.get(role_of(parent_id))
            if not expected_child_role:
                continue
            child_ids = sorted(
                (
                    child_id
                    for child_id in children_by_parent.get(parent_id, set())
                    if role_of(child_id) == expected_child_role
                ),
                key=lambda child_id: str(
                    by_id[child_id].get("whole_identifier") or by_id[child_id].get("short_id") or child_id
                ),
            )
            if not child_ids:
                continue
            parent_state, parent_hours, _ = hours_state[parent_id]
            known_child_hours = [
                float(hours_state[child_id][1])
                for child_id in child_ids
                if hours_state[child_id][0] == "ok" and hours_state[child_id][1] is not None
            ]
            missing_child_count = len(child_ids) - len(known_child_hours)
            child_sum = round(sum(known_child_hours), 2)
            parent_ok = parent_state == "ok" and parent_hours is not None
            ratio_percent = (
                round(child_sum / parent_hours * 100, 1)
                if parent_ok and parent_hours and parent_hours > 0
                else None
            )
            status = "ok"
            if not parent_ok:
                status = "unknown"
            elif missing_child_count > 0:
                status = "incomplete"
            elif parent_hours is not None and child_sum > parent_hours + 0.005:
                status = "over"
            elif (
                parent_hours is not None
                and parent_hours > 0
                and child_sum < parent_hours * (cfg.estimate_under_percent / 100.0) - 0.005
            ):
                status = "under"
            delta_hours = (
                round(child_sum - parent_hours, 2)
                if parent_ok and parent_hours is not None
                else None
            )
            delivery_rollup[parent_id] = {
                "child_role": expected_child_role,
                "child_count": len(child_ids),
                "estimated_child_count": len(known_child_hours),
                "missing_estimate_count": missing_child_count,
                "child_estimate_hours": child_sum,
                "parent_estimate_hours": parent_hours if parent_ok else None,
                "delta_hours": delta_hours,
                "ratio_percent": ratio_percent,
                "under_threshold_percent": cfg.estimate_under_percent,
                "status": status,
            }
            parent = by_id[parent_id]
            child_label = rollup_child_label[expected_child_role]
            if status == "over" and parent_hours is not None and delta_hours is not None:
                register_item_issue(
                    parent_id,
                    "CHILD_ESTIMATE_OVER",
                    "delivery",
                    "error",
                    "拆分预估超出父项",
                    f"{_label(parent)}预估 {_fmt_hours(parent_hours)}h，直属{child_label}预估合计 "
                    f"{_fmt_hours(child_sum)}h，超出 {_fmt_hours(delta_hours)}h（{ratio_percent}%），"
                    "拆分后可能突破父项交付承诺。",
                )
            elif status == "under" and parent_hours is not None and delta_hours is not None:
                register_item_issue(
                    parent_id,
                    "CHILD_ESTIMATE_UNDER",
                    "delivery",
                    "warning",
                    "拆分预估低于父项",
                    f"{_label(parent)}预估 {_fmt_hours(parent_hours)}h，直属{child_label}预估合计 "
                    f"{_fmt_hours(child_sum)}h，低于父项 {_fmt_hours(abs(delta_hours))}h"
                    f"（{ratio_percent}%），请确认是否漏拆任务或预估偏乐观。",
                )

    # ------------------------------------------- sprint: task window checks
    if view == "sprint" and start_day is not None and end_day is not None:
        for item_id in sorted(check_ids):
            if role_of(item_id) != "task":
                continue
            start, due = date_cache[item_id]
            if start is None or due is None or due < start:
                continue
            item = by_id[item_id]
            if due < start_day or start > end_day:
                register_item_issue(
                    item_id,
                    "SPRINT_TASK_OUTSIDE_WINDOW",
                    "schedule",
                    "error",
                    "排期在 Sprint 窗口外",
                    f"{_label(item)}排期 {start.isoformat()} ～ {due.isoformat()}，完全落在当前 Sprint"
                    f"（{start_day.isoformat()} ～ {end_day.isoformat()}）窗口外。",
                )
            elif due > end_day:
                register_item_issue(
                    item_id,
                    "SPRINT_TASK_DUE_AFTER_WINDOW",
                    "schedule",
                    "warning",
                    "完成晚于 Sprint 结束",
                    f"{_label(item)}排期到 {due.isoformat()}，晚于当前 Sprint 结束日 {end_day.isoformat()}。",
                )

    sorted_issues = _sort_issues(list(all_issues.values()))

    # -------------------------------------------------------------- render tree
    def render_node(
        tree: dict[str, Any], parent_id: str | None = None, link_kind: str | None = None
    ) -> dict[str, Any]:
        item_id = tree["id"]
        item = by_id[item_id]
        start, due = date_cache[item_id]
        assignee = _assignee_of(item)
        estimate_status, estimate_value, _ = hours_state[item_id]
        state_raw = item.get("state") if isinstance(item.get("state"), dict) else {}
        sprint_raw = item.get("sprint") if isinstance(item.get("sprint"), dict) else {}
        raw_url = item.get("html_url")
        html_url = raw_url if isinstance(raw_url, str) and raw_url.startswith(("http://", "https://")) else None
        node_issues = list(item_issues.get(item_id, []))
        if parent_id:
            node_issues.extend(edge_issues.get((parent_id, item_id), []))
        node_issues = _sort_issues(node_issues)
        children = []
        for child_tree in tree["children"]:
            pair = (item_id, child_tree["id"])
            children.append(
                render_node(
                    child_tree,
                    parent_id=item_id,
                    link_kind=(
                        "portfolio"
                        if pair in portfolio_edges
                        else "idea"
                        if pair in idea_feature_edges
                        else "native"
                    ),
                )
            )
        props = item.get("properties") if isinstance(item.get("properties"), dict) else {}
        points = _safe_float(props.get("story_points"))
        return {
            "id": item_id,
            "key": str(item.get("whole_identifier") or item.get("short_id") or item_id),
            "short_id": item.get("short_id"),
            "title": str(item.get("title") or "未命名工作项"),
            "type_name": str((item.get("type") or {}).get("name") or "未分类"),
            "role": role_of(item_id),
            "project": project_by_id[item_id],
            "assignee": assignee,
            "start": start.isoformat() if start else None,
            "due": due.isoformat() if due else None,
            "estimate_hours": estimate_value,
            "estimate_registered": estimate_status == "ok",
            "estimate_applicable": estimate_status != "not_applicable",
            "story_points": points,
            "state": (
                {"name": str(state_raw.get("name") or ""), "type": str(state_raw.get("type") or "")}
                if state_raw
                else None
            ),
            "sprint": (
                {"id": str(sprint_raw.get("id") or ""), "name": str(sprint_raw.get("name") or "")}
                if sprint_raw
                else None
            ),
            "html_url": html_url,
            "in_cycle": own_in_cycle(item_id),
            "context_only": view == "sprint" and item_id not in sprint_member_ids,
            "rollup": delivery_rollup.get(item_id) if view == "quarter" else None,
            "link_kind": link_kind,
            "source_kind": str(item.get("_source_kind") or "workitem"),
            "tickets": list(item.get("_tickets") or []),
            "issues": node_issues,
            "children": children,
        }

    requirements_out = [render_node(tree) for tree in requirement_trees]
    orphan_out = [render_node(tree) for tree in orphan_trees]
    unlinked_out = [render_node(tree) for tree in unlinked_trees]

    # ---------------------------------------------------------------- summary
    role_counts = Counter(role_of(item_id) for item_id in included_ids)
    role_counts_full = {role: role_counts.get(role, 0) for role in ROLE_ORDER}
    category_counts = Counter(issue["category"] for issue in sorted_issues)
    severity_counts = Counter(issue["severity"] for issue in sorted_issues)
    affected: dict[str, set[str]] = defaultdict(set)
    for issue in sorted_issues:
        affected[issue["category"]].add(issue["workitem_id"])

    total_items = len(included_ids)
    assigned_count = sum(1 for item_id in included_ids if _assignee_of(by_id[item_id]) is not None)
    missing_assignee_count = total_items - assigned_count
    hours_ok = [hours_state[i] for i in included_ids if hours_state[i][0] == "ok"]
    missing_estimate_count = sum(1 for state in hours_state.values() if state[0] == "missing")
    invalid_estimate_count = sum(1 for state in hours_state.values() if state[0] == "invalid")
    estimate_checked_count = sum(
        1 for state in hours_state.values() if state[0] != "not_applicable"
    )
    registered_count = len(hours_ok)
    total_hours = round(sum(state[1] or 0 for state in hours_ok), 2)

    def rate(numerator: int, denominator: int) -> float:
        return round(numerator / denominator, 4) if denominator else 1.0

    req_set = {item_id for item_id in included_ids if role_of(item_id) == "requirement"}
    feat_set = {item_id for item_id in included_ids if role_of(item_id) == "feature"}
    story_set = {item_id for item_id in included_ids if role_of(item_id) == "story"}
    reqs_with_feature = {
        rid
        for rid in req_set
        if requirement_features(rid)
    }
    features_linked = {
        fid for fid in feat_set if any(sid in included_ids for sid in links_by_feature.get(fid, []))
    }
    stories_with_task = {
        sid
        for sid in story_set
        if any(role_of(desc) == "task" for desc in descendant_cache.get(sid, set()))
    }
    features_without_requirement = {
        fid
        for fid in feat_set
        if not feature_has_requirement(fid)
    }
    stories_unlinked = story_set - incoming_story_ids
    milestones_total = len(req_set) + len(feat_set) + len(story_set)
    milestones_done = len(reqs_with_feature) + len(features_linked) + len(stories_with_task)
    trace_score = (
        int(round(100 * milestones_done / milestones_total)) if milestones_total else 100
    )

    schedule_category_count = category_counts.get("schedule", 0)
    schedule_affected = len(affected.get("schedule", set()))
    summary = {
        "total_items": total_items,
        "by_role": role_counts_full,
        "issue_counts": {
            "schedule": schedule_category_count,
            "assignee": category_counts.get("assignee", 0),
            "estimate": category_counts.get("estimate", 0),
            "traceability": category_counts.get("traceability", 0),
            "delivery": category_counts.get("delivery", 0),
            "iteration": category_counts.get("iteration", 0),
            "error": severity_counts.get("error", 0),
            "warning": severity_counts.get("warning", 0),
        },
        "affected_items": {
            "schedule": schedule_affected,
            "assignee": len(affected.get("assignee", set())),
            "estimate": len(affected.get("estimate", set())),
            "traceability": len(affected.get("traceability", set())),
            "delivery": len(affected.get("delivery", set())),
            "iteration": len(affected.get("iteration", set())),
        },
        "assignee": {
            "assigned": assigned_count,
            "missing": missing_assignee_count,
            "rate": rate(assigned_count, total_items),
        },
        "estimate": {
            "registered": registered_count,
            "missing": missing_estimate_count,
            "invalid": invalid_estimate_count,
            "rate": rate(registered_count, estimate_checked_count),
            "total_hours": total_hours,
        },
        "schedule": {
            "checked": total_items,
            "affected": schedule_affected,
            "rate": rate(total_items - schedule_affected, total_items),
        },
        "traceability": {
            "score": trace_score,
            "requirements": len(req_set),
            "requirements_with_feature": len(reqs_with_feature),
            "requirements_without_feature": len(req_set - reqs_with_feature),
            "features": len(feat_set),
            "features_linked": len(features_linked),
            "features_without_story": len(feat_set - features_linked),
            "features_without_requirement": len(features_without_requirement),
            "stories": len(story_set),
            "stories_with_task": len(stories_with_task),
            "stories_unlinked": len(stories_unlinked),
        },
    }

    people_counter: Counter[tuple[str, str]] = Counter()
    project_counter: Counter[str] = Counter()
    for item_id in included_ids:
        assignee = _assignee_of(by_id[item_id])
        if assignee:
            people_counter[(assignee["id"], assignee["name"])] += 1
        if by_id[item_id].get("_source_kind") != "ship_idea":
            project_counter[project_by_id[item_id]["id"]] += 1
    people = [
        {"id": person_id, "name": name, "count": count}
        for (person_id, name), count in people_counter.items()
    ]
    people.sort(key=lambda person: person["name"])
    project_rows = []
    for project_id, count in project_counter.items():
        project = project_catalog[project_id]
        project_rows.append(
            {
                **project,
                "role": "parent" if project_id == cfg.parent_project_id else "child",
                "count": count,
            }
        )
    project_rows.sort(key=lambda project: (project["role"] != "parent", project["name"]))

    # ---------------------------------------- workload: per-person task hours
    # Capacity uses leaf tasks only (story estimates are summary rollups and
    # would double count). Weekdays: Mon..Fri. Per-person leave hours (edited
    # in Sprint planning) are deducted from that person's capacity.
    standards = {
        "capacity_hours_per_day": AUTO_CAPACITY_HOURS_PER_DAY,
        "capacity_workdays_per_week": AUTO_CAPACITY_WORKDAYS,
        "capacity_source": "iteration",
        "capacity_near_percent": cfg.capacity_near_percent,
        "capacity_over_percent": cfg.capacity_over_percent,
        "estimate_under_percent": cfg.estimate_under_percent,
    }
    near_ratio = cfg.capacity_near_percent / 100.0
    over_ratio = cfg.capacity_over_percent / 100.0
    all_leaves: dict[str, dict[str, float]] = member_leaves or {}

    def entry_for(
        person_id: str, person_name: str, entries: dict[str, dict[str, Any]]
    ) -> dict[str, Any]:
        entry = entries.get(person_id)
        if entry is None:
            entry = {
                "id": person_id,
                "name": person_name,
                "item_count": 0,
                "story_count": 0,
                "task_count": 0,
                "task_hours": 0.0,
                "missing_estimate_tasks": 0,
            }
            entries[person_id] = entry
        return entry

    def build_people_load(
        entries: dict[str, dict[str, Any]],
        base_capacity: float,
        leaves: dict[str, float],
    ) -> list[dict[str, Any]]:
        people_load: list[dict[str, Any]] = []
        for entry in entries.values():
            task_hours = round(float(entry["task_hours"]), 2)
            raw_leave = leaves.get(entry["id"], 0.0)
            leave_hours = round(max(float(raw_leave or 0.0), 0.0), 2)
            personal_capacity = round(max(base_capacity - leave_hours, 0.0), 2)
            if personal_capacity > 0:
                ratio = task_hours / personal_capacity
            else:
                ratio = 0.0 if task_hours <= 0 else 1.0
            if task_hours > 0 and (personal_capacity <= 0 or ratio > over_ratio + 1e-9):
                status = "over"
            elif task_hours > 0 and ratio >= near_ratio - 1e-9:
                status = "near"
            elif entry["task_count"] == 0:
                status = "no_tasks"
            else:
                status = "ok"
            people_load.append(
                {
                    "id": entry["id"],
                    "name": entry["name"],
                    "item_count": entry["item_count"],
                    "story_count": entry["story_count"],
                    "task_count": entry["task_count"],
                    "task_hours": task_hours,
                    "missing_estimate_tasks": entry["missing_estimate_tasks"],
                    "leave_hours": leave_hours,
                    "base_capacity_hours": round(base_capacity, 2),
                    "capacity_hours": personal_capacity,
                    "ratio": round(ratio, 4),
                    "ratio_percent": round(ratio * 100, 1),
                    "status": status,
                }
            )
        status_rank = {"over": 0, "near": 1, "ok": 2, "no_tasks": 3}
        people_load.sort(
            key=lambda person: (status_rank[person["status"]], -person["task_hours"], person["name"])
        )
        return people_load

    sprint_load: dict[str, Any] | None = None
    if view == "sprint" and start_day is not None and end_day is not None:
        workday_count = _workday_count(start_day, end_day)
        capacity_hours = round(workday_count * AUTO_CAPACITY_HOURS_PER_DAY, 2)
        member_loads: dict[str, dict[str, Any]] = {}
        for item_id in sorted(check_ids):
            item = by_id[item_id]
            assignee = _assignee_of(item)
            person_id = str(assignee["id"]) if assignee else "unassigned"
            person_name = str(assignee["name"]) if assignee else "未分配"
            entry = entry_for(person_id, person_name, member_loads)
            entry["item_count"] += 1
            role = role_of(item_id)
            if role == "story":
                entry["story_count"] += 1
            elif role == "task":
                entry["task_count"] += 1
                estimate_state, estimate_hours, _ = hours_state[item_id]
                if estimate_state == "ok" and estimate_hours is not None:
                    entry["task_hours"] += estimate_hours
                else:
                    entry["missing_estimate_tasks"] += 1
        sprint_leaves = all_leaves.get(str(scope.get("period_id") or ""), {})
        sprint_load = {
            "standards": standards,
            "workdays": workday_count,
            "capacity_hours": capacity_hours,
            "item_count": len(check_ids),
            "task_count": sum(1 for item_id in check_ids if role_of(item_id) == "task"),
            "estimated_task_count": sum(
                1
                for item_id in check_ids
                if role_of(item_id) == "task" and hours_state[item_id][0] == "ok"
            ),
            "missing_estimate_task_count": sum(
                1
                for item_id in check_ids
                if role_of(item_id) == "task" and hours_state[item_id][0] != "ok"
            ),
            "people": build_people_load(member_loads, capacity_hours, sprint_leaves),
        }

    quarter_load: dict[str, Any] | None = None
    if view == "quarter" and start_day is not None and end_day is not None:
        workday_count = _workday_count(start_day, end_day)
        capacity_hours = round(workday_count * AUTO_CAPACITY_HOURS_PER_DAY, 2)
        quarter_leaves: dict[str, float] = {}
        for sprint_cycle in periods.get("sprints", []):
            if not isinstance(sprint_cycle, dict) or not sprint_cycle.get("id"):
                continue
            try:
                s_start = date.fromisoformat(str(sprint_cycle.get("start")))
                s_end = date.fromisoformat(str(sprint_cycle.get("end")))
            except (TypeError, ValueError):
                continue
            if s_end < start_day or s_start > end_day:
                continue
            for person_key, leave_value in (all_leaves.get(str(sprint_cycle["id"]), {}) or {}).items():
                quarter_leaves[str(person_key)] = quarter_leaves.get(
                    str(person_key), 0.0
                ) + float(leave_value or 0.0)
        member_loads = {}
        quarter_task_ids: list[str] = []
        for item_id in sorted(included_ids):
            if role_of(item_id) != "task" or not own_in_cycle(item_id):
                continue
            quarter_task_ids.append(item_id)
            item = by_id[item_id]
            assignee = _assignee_of(item)
            person_id = str(assignee["id"]) if assignee else "unassigned"
            person_name = str(assignee["name"]) if assignee else "未分配"
            entry = entry_for(person_id, person_name, member_loads)
            entry["item_count"] += 1
            entry["task_count"] += 1
            estimate_state, estimate_hours, _ = hours_state[item_id]
            if estimate_state == "ok" and estimate_hours is not None:
                entry["task_hours"] += estimate_hours
            else:
                entry["missing_estimate_tasks"] += 1
        for person_key in quarter_leaves:
            if person_key and person_key not in member_loads:
                known = next((person for person in people if person["id"] == person_key), None)
                entry_for(
                    person_key,
                    str(known["name"]) if known else person_key,
                    member_loads,
                )
        quarter_load = {
            "standards": standards,
            "workdays": workday_count,
            "capacity_hours": capacity_hours,
            "item_count": len(quarter_task_ids),
            "task_count": len(quarter_task_ids),
            "estimated_task_count": sum(
                1 for item_id in quarter_task_ids if hours_state[item_id][0] == "ok"
            ),
            "missing_estimate_task_count": sum(
                1 for item_id in quarter_task_ids if hours_state[item_id][0] != "ok"
            ),
            "people": build_people_load(member_loads, capacity_hours, quarter_leaves),
        }

    return {
  "scope": scope,
  "delivery_mode": cfg.delivery_mode,
  "generated_at": generated_at,
        "synced_at": synced_at,
        "timezone": timezone_name,
        "today": current_day.isoformat(),
        "requirements": requirements_out,
        "orphan_features": orphan_out,
        "unlinked_stories": unlinked_out,
        "summary": summary,
        "issues": sorted_issues,
        "people": people,
        "projects": project_rows,
        "periods": periods_out,
        "sprint_load": sprint_load,
        "quarter_load": quarter_load,
    }


def flatten_nodes(
    requirements: list[dict[str, Any]],
    orphans: list[dict[str, Any]],
    unlinked: list[dict[str, Any]],
) -> list[tuple[dict[str, Any], int, str | None, dict[str, Any] | None]]:
    """Return (node, depth, link_kind, parent) rows in display order."""

    rows: list[tuple[dict[str, Any], int, str | None, dict[str, Any] | None]] = []

    def visit(node: dict[str, Any], depth: int, parent: dict[str, Any] | None) -> None:
        rows.append((node, depth, node.get("link_kind"), parent))
        for child in node.get("children", []):
            visit(child, depth + 1, node)

    for node in requirements:
        visit(node, 0, None)
    for node in orphans:
        visit(node, 0, None)
    for node in unlinked:
        visit(node, 0, None)
    return rows
