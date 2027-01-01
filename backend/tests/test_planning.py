from __future__ import annotations

from collections import Counter
from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest

from app.demo_data import build_demo
from app.errors import AppError
from app.planning import build_board, flatten_nodes, preferred_quarter_id

TZ = ZoneInfo("Asia/Shanghai")
Q1_START = date(2026, 1, 1)
TODAY = date(2026, 2, 15)

SETTINGS = {
    "parent_project_id": "p1",
    "requirement_type_ids": ["req"],
    "feature_type_ids": ["feat"],
    "delivery_mode": "local",
    "child_projects": [
        {
            "project_id": "c1",
            "story_type_ids": ["story"],
            "task_type_ids": ["task"],
        }
    ],
}

PROJECTS = {
    "p1": {"id": "p1", "name": "Parent", "identifier": "PAR", "template_type": "scrum"},
    "c1": {"id": "c1", "name": "Child", "identifier": "CHD", "template_type": "scrum"},
}

TYPE_NAMES = {
    "req": "产品需求",
    "feat": "特性",
    "story": "用户故事",
    "task": "任务",
}


def day(value: date) -> dict[str, int]:
    return {"date": int(datetime.combine(value, time.min, tzinfo=TZ).timestamp()), "with_time": 0}


def offset(n: int) -> date:
    return Q1_START + timedelta(days=n)


def item(
    item_id: str,
    project_key: str,
    type_id: str,
    *,
    start: date | None = None,
    due: date | None = None,
    parent: str | None = None,
    assignee: str | None = "u1",
    estimate=1,
    title: str | None = None,
    sprint: tuple[str, date, date] | None = None,
    description: str = "",
) -> dict:
    properties = {} if estimate == "omit" else {"estimated_workload": estimate, "story_points": 3}
    result = {
        "id": item_id,
        "short_id": f"short-{item_id}",
        "whole_identifier": f"KEY-{item_id.upper()}",
        "title": title or item_id,
        "project": PROJECTS[project_key],
        "type": {"id": type_id, "name": TYPE_NAMES[type_id]},
        "start": day(start) if start else None,
        "due": day(due) if due else None,
        "parent_id": parent,
        "assignee": {"id": assignee, "name": assignee, "display_name": f"User {assignee}"}
        if assignee
        else None,
        "properties": properties,
        "state": {"name": "进行中", "type": "in_progress"},
        "description": description,
        "html_url": None,
        "sprint": None,
    }
    if sprint:
        sprint_id, sprint_start, sprint_due = sprint
        result["sprint"] = {
            "id": sprint_id,
            "name": "Sprint 7",
            "start": day(sprint_start),
            "due": day(sprint_due),
            "status": "in_progress",
        }
    return result


def link(feature_id: str, story_id: str) -> dict:
    return {"feature_id": feature_id, "story_id": story_id}


def sprint_row(
    project_key: str,
    sprint_id: str,
    name: str,
    start: date,
    due: date,
) -> dict:
    return {
        "project_id": PROJECTS[project_key]["id"],
        "sprint_id": sprint_id,
        "payload": {
            "id": sprint_id,
            "name": name,
            "start": day(start),
            "due": day(due),
            "status": "pending",
        },
    }


def board(items, links=(), *, view="quarter", period="2026-Q1", today=TODAY, settings=None):
    return build_board(
        items,
        list(links),
        settings or SETTINGS,
        view,
        period,
        timezone_name="Asia/Shanghai",
        today=today,
        synced_at=123.0,
    )


def rules(result) -> Counter:
    return Counter(issue["rule"] for issue in result["issues"])


def test_preferred_quarter_uses_the_preparation_window():
    assert preferred_quarter_id(date(2026, 11, 30)) == "2026-Q4"
    assert preferred_quarter_id(date(2026, 12, 1)) == "2027-Q1"
    assert preferred_quarter_id(date(2026, 12, 26)) == "2027-Q1"
    assert preferred_quarter_id(date(2027, 1, 1)) == "2027-Q1"
    assert preferred_quarter_id(date(2027, 2, 28)) == "2027-Q1"
    assert preferred_quarter_id(date(2027, 3, 1)) == "2027-Q2"


def test_iteration_checks_name_expected_sprint_for_stories_and_tasks():
    sprint_a = (offset(10), offset(20))
    sprint_b = (offset(21), offset(31))
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(90)),
        item("f", "p1", "feat", start=offset(2), due=offset(80), parent="r"),
        item(
            "s",
            "c1",
            "story",
            start=offset(22),
            due=offset(25),
            sprint=("sp-a", *sprint_a),
        ),
        item("t2", "c1", "task", start=offset(23), due=offset(24), parent="s"),
        item(
            "t3",
            "c1",
            "task",
            start=offset(23),
            due=offset(24),
            parent="s",
            sprint=("sp-a", *sprint_a),
        ),
        item(
            "t4",
            "c1",
            "task",
            start=offset(23),
            due=offset(24),
            parent="s",
            sprint=("sp-b", *sprint_b),
        ),
    ]
    sprints = [
        sprint_row("c1", "sp-a", "Sprint A", offset(10), offset(20)),
        sprint_row("c1", "sp-b", "Sprint B", offset(21), offset(31)),
    ]
    result = build_board(
        items,
        [link("f", "s")],
        SETTINGS,
        "quarter",
        "2026-Q1",
        timezone_name="Asia/Shanghai",
        today=TODAY,
        project_sprints=sprints,
    )

    issues = {
        (issue["workitem_id"], issue["rule"]): issue
        for issue in result["issues"]
        if issue["category"] == "iteration"
    }
    assert set(issues) == {
        ("s", "SPRINT_ASSIGNMENT_MISMATCH"),
        ("t2", "SPRINT_NOT_ASSIGNED"),
        ("t3", "SPRINT_ASSIGNMENT_MISMATCH"),
    }
    for issue in issues.values():
        assert "期望迭代" in issue["message"]
        assert "Sprint B" in issue["message"]
    assert result["summary"]["issue_counts"]["iteration"] == 3
    assert result["summary"]["affected_items"]["iteration"] == 3


def test_valid_chain_has_no_findings_and_expected_structure():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(90)),
        item("f", "p1", "feat", start=offset(5), due=offset(80), parent="r"),
        item("s", "c1", "story", start=offset(10), due=offset(70)),
        item("t", "c1", "task", start=offset(15), due=offset(30), parent="s"),
    ]
    result = board(items, [link("f", "s")])
    assert result["summary"]["total_items"] == 4
    assert result["summary"]["by_role"] == {
        "requirement": 1,
        "feature": 1,
        "story": 1,
        "task": 1,
        "other": 0,
    }
    assert result["issues"] == []
    assert result["summary"]["traceability"]["score"] == 100
    assert result["summary"]["estimate"]["total_hours"] == 4

    requirement = result["requirements"][0]
    feature = requirement["children"][0]
    story = feature["children"][0]
    task = story["children"][0]
    assert feature["link_kind"] == "native"
    assert story["link_kind"] == "portfolio"
    assert task["link_kind"] == "native"
    assert story["issues"] == [] and task["issues"] == []
    assert result["scope"]["period_id"] == "2026-Q1"
    assert [person["name"] for person in result["people"]] == ["User u1"]
    assert {project["role"] for project in result["projects"]} == {"parent", "child"}


def test_parent_delivery_mode_uses_cross_project_child_workitem_relation():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(90)),
        item("f", "p1", "feat", start=offset(5), due=offset(80), parent="r"),
        item("s", "c1", "story", start=offset(10), due=offset(70), parent="f"),
        item("t", "c1", "task", start=offset(15), due=offset(30), parent="s"),
    ]
    settings = {**SETTINGS, "delivery_mode": "parent"}
    result = build_board(
        items,
        [],
        settings,
        "quarter",
        "2026-Q1",
        timezone_name="Asia/Shanghai",
        today=TODAY,
    )

    assert result["delivery_mode"] == "parent"
    feature = result["requirements"][0]["children"][0]
    assert [child["key"] for child in feature["children"]] == ["KEY-S"]
    assert feature["children"][0]["children"][0]["key"] == "KEY-T"
    assert result["summary"]["traceability"]["stories_unlinked"] == 0


def test_parent_child_containment_and_due_before_start():
    items = [
        item("r", "p1", "req", start=offset(10), due=offset(40)),
        item("f", "p1", "feat", start=offset(5), due=offset(50), parent="r", estimate=2),
        item("s", "c1", "story", start=offset(1), due=offset(60), estimate=2),
        item("t1", "c1", "task", start=offset(15), due=offset(30), parent="s"),
        item("t2", "c1", "task", start=offset(20), due=offset(18), parent="s"),
    ]
    result = board(items, [link("f", "s")])
    assert rules(result) == Counter(
        {
            "CHILD_START_BEFORE_PARENT": 2,
            "CHILD_DUE_AFTER_PARENT": 2,
            "DUE_BEFORE_START": 1,
        }
    )
    assert result["summary"]["issue_counts"]["schedule"] == 5
    assert result["summary"]["affected_items"]["schedule"] == 3
    bad = next(issue for issue in result["issues"] if issue["workitem_id"] == "t2")
    assert bad["related_workitem_id"] is None
    assert "早于开始日期" in bad["message"]

    feature_issue = next(
        issue
        for issue in result["issues"]
        if issue["rule"] == "CHILD_START_BEFORE_PARENT" and issue["workitem_id"] == "f"
    )
    assert feature_issue["related_workitem_id"] == "r"

    story = result["requirements"][0]["children"][0]["children"][0]
    assert {issue["rule"] for issue in story["issues"]} == {
        "CHILD_START_BEFORE_PARENT",
        "CHILD_DUE_AFTER_PARENT",
    }
    # The due-before-start issue belongs to t2 only, not to its siblings.
    t1 = story["children"][0]
    t2 = story["children"][1]
    assert t1["issues"] == []
    assert [issue["rule"] for issue in t2["issues"]] == ["DUE_BEFORE_START"]


def test_missing_or_invalid_owner_and_estimate_and_dates():
    items = [
        item("r", "p1", "req", start=None, due=None, assignee=None, estimate=None),
        item("f", "p1", "feat", start=offset(5), due=offset(40), parent="r", estimate=0),
    ]
    result = board(items)
    counts = rules(result)
    assert counts["MISSING_START"] == 1
    assert counts["MISSING_DUE"] == 1
    assert counts["ASSIGNEE_MISSING"] == 1
    assert counts["ESTIMATE_MISSING"] == 1
    assert counts["ESTIMATE_INVALID"] == 1
    assert counts["FEATURE_NO_STORY"] == 1
    assert result["summary"]["assignee"] == {"assigned": 1, "missing": 1, "rate": 0.5}
    assert result["summary"]["estimate"] == {
        "registered": 0,
        "missing": 1,
        "invalid": 1,
        "rate": 0.0,
        "total_hours": 0,
    }
    # A root with no dates still enters the view because its feature overlaps Q1.
    assert result["requirements"][0]["in_cycle"] is False
    assert result["requirements"][0]["children"][0]["in_cycle"] is True
    assert result["summary"]["traceability"]["score"] == 50


def test_all_traceability_gap_types_are_warnings_not_errors():
    items = [
        item("r1", "p1", "req", start=offset(1), due=offset(40)),
        item("r2", "p1", "req", start=offset(1), due=offset(40)),
        item("f2", "p1", "feat", start=offset(5), due=offset(30), parent="r2"),
        item("fo", "p1", "feat", start=offset(5), due=offset(30)),
        item("s2", "c1", "story", start=offset(5), due=offset(25)),
        item("t2", "c1", "task", start=offset(6), due=offset(20), parent="s2"),
        item("s3", "c1", "story", start=offset(5), due=offset(20)),
    ]
    result = board(items, [link("fo", "s2")])
    assert rules(result) == Counter(
        {
            "REQUIREMENT_NO_FEATURE": 1,
            "FEATURE_NO_STORY": 1,
            "FEATURE_NO_REQUIREMENT": 1,
            "STORY_UNLINKED": 1,
            "STORY_NO_TASK": 1,
        }
    )
    assert result["summary"]["issue_counts"]["error"] == 0
    assert result["summary"]["issue_counts"]["warning"] == 5
    assert result["summary"]["by_role"]["story"] == 2
    assert [node["key"] for node in result["orphan_features"]] == ["KEY-FO"]
    assert [node["key"] for node in result["unlinked_stories"]] == ["KEY-S3"]
    trace = result["summary"]["traceability"]
    assert trace["score"] == 50
    assert trace["requirements_without_feature"] == 1
    assert trace["features_without_story"] == 1
    assert trace["features_without_requirement"] == 1
    assert trace["stories_unlinked"] == 1


def test_shared_story_is_deduplicated_but_edge_issues_are_contextual():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(60)),
        item("f1", "p1", "feat", start=offset(2), due=offset(20), parent="r"),
        item("f2", "p1", "feat", start=offset(10), due=offset(40), parent="r"),
        item("s", "c1", "story", start=offset(5), due=offset(30)),
        item("t", "c1", "task", start=offset(6), due=offset(15), parent="s"),
    ]
    result = board(items, [link("f1", "s"), link("f2", "s")])
    assert result["summary"]["total_items"] == 5
    assert result["summary"]["by_role"]["story"] == 1
    assert rules(result) == Counter(
        {"CHILD_DUE_AFTER_PARENT": 1, "CHILD_START_BEFORE_PARENT": 1}
    )
    assert result["summary"]["issue_counts"]["schedule"] == 2
    assert result["summary"]["affected_items"]["schedule"] == 1
    f1, f2 = result["requirements"][0]["children"]
    assert f1["children"][0]["id"] == "s" and f2["children"][0]["id"] == "s"
    assert [issue["rule"] for issue in f1["children"][0]["issues"]] == [
        "CHILD_DUE_AFTER_PARENT"
    ]
    assert [issue["rule"] for issue in f2["children"][0]["issues"]] == [
        "CHILD_START_BEFORE_PARENT"
    ]
    assert all(issue["workitem_id"] == "s" for issue in result["issues"])


def test_quarter_view_includes_full_closure_once_a_branch_matches():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(40)),
        item("ff", "p1", "feat", start=offset(95), due=offset(110), parent="r"),
        item("sf", "c1", "story", start=offset(96), due=offset(105)),
        item("tf", "c1", "task", start=offset(97), due=offset(100), parent="sf"),
        item("r2", "p1", "req", start=offset(200), due=offset(220)),
        item("f2", "p1", "feat", start=offset(202), due=offset(210), parent="r2"),
        item("s2", "c1", "story", start=offset(203), due=offset(208)),
        item("t2", "c1", "task", start=offset(204), due=offset(207), parent="s2"),
    ]
    links = [link("ff", "sf"), link("f2", "s2")]
    q1 = board(items, links, period="2026-Q1")
    assert [node["key"] for node in q1["requirements"]] == ["KEY-R"]
    assert q1["summary"]["total_items"] == 4
    feature = q1["requirements"][0]["children"][0]
    story = feature["children"][0]
    task = story["children"][0]
    assert feature["in_cycle"] is False
    assert story["in_cycle"] is False
    assert task["in_cycle"] is False
    assert any(issue["rule"] == "CHILD_DUE_AFTER_PARENT" for issue in feature["issues"])

    q2 = board(items, links, period="2026-Q2")
    assert [node["key"] for node in q2["requirements"]] == ["KEY-R"]
    assert q2["requirements"][0]["children"][0]["in_cycle"] is True

    q3 = board(items, links, period="2026-Q3")
    assert [node["key"] for node in q3["requirements"]] == ["KEY-R2"]
    assert q3["summary"]["total_items"] == 4


def test_sprint_view_groups_sprints_by_dates_across_projects():
    sprint_start = offset(20)
    sprint_due = offset(30)
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(31)),
        item(
            "f",
            "p1",
            "feat",
            start=offset(20),
            due=offset(30),
            parent="r",
            sprint=("sprint-parent", sprint_start, sprint_due),
        ),
        item(
            "s",
            "c1",
            "story",
            start=offset(21),
            due=offset(29),
            sprint=("sprint-child", sprint_start, sprint_due),
        ),
        item(
            "t",
            "c1",
            "task",
            start=offset(22),
            due=offset(28),
            parent="s",
            sprint=("sprint-child", sprint_start, sprint_due),
        ),
        item("r2", "p1", "req", start=offset(45), due=offset(70)),
        item("f2", "p1", "feat", start=offset(46), due=offset(60), parent="r2"),
        item("s2", "c1", "story", start=offset(47), due=offset(58)),
        item("t2", "c1", "task", start=offset(48), due=offset(55), parent="s2"),
    ]
    result = board(items, [link("f", "s"), link("f2", "s2")], view="sprint", period=None, today=offset(25))
    assert result["scope"]["kind"] == "sprint"
    assert result["scope"]["period_id"] == "sprint:2026-01-21:2026-01-31"
    assert result["scope"]["sprint_ids"] == ["sprint-child", "sprint-parent"]
    assert len(result["periods"]["sprints"]) == 1
    cycle = result["periods"]["sprints"][0]
    assert cycle["status"] == "active"
    assert cycle["project_count"] == 2
    assert cycle["label"] == "Sprint 7"
    assert [node["key"] for node in result["requirements"]] == ["KEY-R"]
    assert result["summary"]["total_items"] == 4
    assert result["summary"]["issue_counts"]["error"] == 0

    with pytest.raises(AppError) as exc:
        board(items, [link("f", "s")], view="sprint", period="sprint:1999-01-01:1999-01-02")
    assert exc.value.code == "PERIOD_NOT_FOUND"


def test_due_before_start_still_matches_a_window_and_invalid_inputs_are_rejected():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(40)),
        item("f", "p1", "feat", start=offset(20), due=offset(18), parent="r"),
    ]
    result = board(items)
    assert [
        issue["rule"]
        for issue in result["issues"]
        if issue["workitem_id"] == "f" and issue["category"] == "schedule"
    ] == ["DUE_BEFORE_START"]
    with pytest.raises(AppError) as exc:
        board(items, period="2026-Q9")
    assert exc.value.code == "INVALID_PERIOD"
    with pytest.raises(AppError) as exc:
        board(items, view="month")
    assert exc.value.code == "INVALID_VIEW"
    with pytest.raises(AppError) as exc:
        build_board(items, [], SETTINGS, "quarter", "2026-Q1", timezone_name="Not/AZone")
    assert exc.value.code == "INVALID_TIMEZONE"


def test_stale_or_invalid_links_are_ignored_for_traceability():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(40)),
        item("f", "p1", "feat", start=offset(2), due=offset(30), parent="r"),
        item("s", "c1", "story", start=offset(3), due=offset(20)),
        item("t", "c1", "task", start=offset(4), due=offset(10), parent="s"),
    ]
    bad_links = [
        link("missing-feature", "s"),
        link("s", "f"),  # reversed roles
        link("f", "missing-story"),
        link("f", "t"),  # target is not a story
    ]
    result = board(items, bad_links)
    assert "FEATURE_NO_STORY" in rules(result)
    assert "STORY_UNLINKED" in rules(result)
    assert result["requirements"][0]["children"][0]["children"] == []
    assert [node["id"] for node in result["unlinked_stories"]] == ["s"]


def ship_idea(idea_id: str, *, start: date | None, due: date | None, assignee: str | None = "u2") -> dict:
    return {
        "id": f"idea-{idea_id}",
        "whole_identifier": f"PRD-{idea_id.upper()}",
        "short_id": f"idea-{idea_id}",
        "title": f"产品需求 {idea_id}",
        "product": {"id": "prod1", "name": "产品一", "identifier": "PRD"},
        "start": None,
        "due": None,
        "assignee": {"id": assignee, "name": assignee, "display_name": f"User {assignee}"}
        if assignee
        else None,
        "state": {"name": "已计划", "type": "in_progress"},
        "priority": {"name": "P1"},
        "plan_at": {
            "from": day(start) if start else None,
            "to": day(due) if due else None,
        },
        "properties": {},
        "description": "",
        "html_url": None,
    }


SHIP_SETTINGS = {
    "product_id": "prod1",
    "parent_project_id": "p1",
    "requirement_type_ids": [],
    "feature_type_ids": ["feat"],
    "delivery_mode": "local",
    "child_projects": [
        {"project_id": "c1", "story_type_ids": ["story"], "task_type_ids": ["task"]}
    ],
}


def test_ship_idea_chain_uses_tickets_and_native_relations():
    items = [
        item("f1", "p1", "feat", start=offset(2), due=offset(10), estimate=1),
        item("s1", "c1", "story", start=offset(3), due=offset(9), estimate=1),
        item("t1", "c1", "task", start=offset(4), due=offset(8), estimate=1, parent="s1"),
    ]
    ideas = [ship_idea("1", start=offset(1), due=offset(12))]
    tickets = [
        {
            "id": "ticket-1",
            "whole_identifier": "PRD-T1",
            "title": "客户希望统一登录",
            "state": {"name": "已转需求", "type": "completed"},
            "priority": {"name": "P1"},
            "submitter": {"display_name": "客户成功团队"},
            "company": {"name": "星河零售"},
            "html_url": "https://example.test/tickets/1",
        }
    ]
    relations = [
        {
            "relation_id": "r1",
            "principal_type": "ticket",
            "principal_id": "ticket-1",
            "target_type": "idea",
            "target_id": "idea-1",
        },
        {
            "relation_id": "r2",
            "principal_type": "idea",
            "principal_id": "idea-1",
            "target_type": "workitem",
            "target_id": "f1",
        },
    ]
    links = [link("f1", "s1")]
    result = build_board(
        items,
        links,
        SHIP_SETTINGS,
        "quarter",
        "2026-Q1",
        today=TODAY,
        ship_ideas=ideas,
        ship_tickets=tickets,
        ship_relations=relations,
    )
    assert result["summary"]["total_items"] == 4
    assert result["summary"]["by_role"] == {
        "requirement": 1,
        "feature": 1,
        "story": 1,
        "task": 1,
        "other": 0,
    }
    assert result["summary"]["issue_counts"]["error"] == 0
    assert result["summary"]["issue_counts"]["warning"] == 0
    # Ideas do not have an estimated-workload field; they are excluded from the
    # estimate denominator and do not generate false estimate errors.
    assert result["summary"]["estimate"]["registered"] == 3
    assert result["summary"]["estimate"]["missing"] == 0
    assert result["summary"]["estimate"]["total_hours"] == 3

    root = result["requirements"][0]
    assert root["key"] == "PRD-1"
    assert root["source_kind"] == "ship_idea"
    assert root["type_name"] == "产品需求"
    assert root["estimate_applicable"] is False
    assert root["project"]["name"] == "产品一"
    assert root["tickets"][0]["key"] == "PRD-T1"
    assert root["tickets"][0]["company"] == "星河零售"
    feature = root["children"][0]
    assert feature["key"] == "KEY-F1"
    assert feature["link_kind"] == "idea"
    assert feature["children"][0]["link_kind"] == "portfolio"
    assert feature["children"][0]["children"][0]["link_kind"] == "native"


def test_ship_idea_dates_and_assignee_are_checked():
    items = [
        item("f1", "p1", "feat", start=offset(2), due=offset(12), estimate=8),
        item("f2", "p1", "feat", start=offset(20), due=offset(25), estimate=8, assignee=None),
    ]
    ideas = [
        ship_idea("1", start=offset(5), due=offset(10)),
        ship_idea("2", start=offset(20), due=offset(25), assignee=None),
    ]
    relations = [
        {
            "relation_id": "r1",
            "principal_type": "idea",
            "principal_id": "idea-1",
            "target_type": "workitem",
            "target_id": "f1",
        }
    ]
    result = build_board(
        items,
        [],
        SHIP_SETTINGS,
        "quarter",
        "2026-Q1",
        today=TODAY,
        ship_ideas=ideas,
        ship_tickets=[],
        ship_relations=relations,
    )
    issue_rules = Counter(issue["rule"] for issue in result["issues"])
    assert issue_rules["CHILD_START_BEFORE_PARENT"] == 1
    assert issue_rules["CHILD_DUE_AFTER_PARENT"] == 1
    assert issue_rules["ASSIGNEE_MISSING"] == 2  # idea-2 and unassigned f2
    assert issue_rules["REQUIREMENT_NO_FEATURE"] == 1  # idea-2 has no feature
    assert issue_rules["ESTIMATE_MISSING"] == 0
    # f2 is not linked to any idea, so it is an orphan feature with a requirement gap.
    assert [node["key"] for node in result["orphan_features"]] == ["KEY-F2"]
    assert issue_rules["FEATURE_NO_REQUIREMENT"] == 1
    # Idea-1 carries both violating edges.
    root = result["requirements"][0]
    assert {issue["rule"] for issue in root["children"][0]["issues"]} >= {
        "CHILD_START_BEFORE_PARENT",
        "CHILD_DUE_AFTER_PARENT",
    }


def test_demo_dataset_snapshot():
    payload = build_demo(date(2026, 12, 26))
    links = [link(feature, story) for feature, story in payload["links"]]
    result = build_board(
        payload["workitems"],
        links,
        payload["settings"],
        "quarter",
        "2026-Q4",
        timezone_name="Asia/Shanghai",
        today=date(2026, 12, 26),
        synced_at=1.0,
        ship_ideas=payload["ship_ideas"],
        ship_tickets=payload["ship_tickets"],
        ship_relations=payload["ship_relations"],
    )
    summary = result["summary"]
    assert summary["total_items"] == 50
    assert summary["by_role"] == {
        "requirement": 4,
        "feature": 7,
        "story": 12,
        "task": 27,
        "other": 0,
    }
    assert summary["issue_counts"] == {
        "schedule": 8,
        "assignee": 4,
        "estimate": 2,
        "traceability": 6,
        "delivery": 6,
        "iteration": 0,
        "error": 17,
        "warning": 9,
    }
    assert summary["assignee"]["missing"] == 4
    assert summary["estimate"]["missing"] == 2
    assert summary["estimate"]["registered"] == 44
    assert summary["estimate"]["total_hours"] == 278
    assert summary["traceability"]["score"] == 83
    assert rules(result) == Counter(
        {
            "CHILD_DUE_AFTER_PARENT": 2,
            "CHILD_START_BEFORE_PARENT": 3,
            "DUE_BEFORE_START": 1,
            "MISSING_DUE": 1,
            "MISSING_START": 1,
            "ASSIGNEE_MISSING": 4,
            "ESTIMATE_MISSING": 2,
            "FEATURE_NO_REQUIREMENT": 1,
            "FEATURE_NO_STORY": 2,
            "REQUIREMENT_NO_FEATURE": 1,
            "STORY_NO_TASK": 1,
            "STORY_UNLINKED": 1,
            "CHILD_ESTIMATE_OVER": 3,
            "CHILD_ESTIMATE_UNDER": 3,
        }
    )
    assert [node["key"] for node in result["requirements"]] == [
        "NOVA-101",
        "NOVA-102",
        "NOVA-103",
        "NOVA-104",
    ]
    assert [node["key"] for node in result["orphan_features"]] == ["NOVA-207"]
    assert [node["key"] for node in result["unlinked_stories"]] == ["ORBIT-311"]
    # Roots are Ship ideas with their source tickets, not parent-project workitems.
    assert [node["source_kind"] for node in result["requirements"]] == ["ship_idea"] * 4
    assert [len(node["tickets"]) for node in result["requirements"]] == [2, 2, 1, 1]
    assert result["requirements"][0]["key"] == "NOVA-101"
    assert result["requirements"][0]["tickets"][0]["key"] == "NOVA-T101"
    assert result["requirements"][0]["estimate_applicable"] is False
    feature = result["requirements"][0]["children"][0]
    assert feature["link_kind"] == "idea"

    sprint = build_board(
        payload["workitems"],
        links,
        payload["settings"],
        "sprint",
        None,
        timezone_name="Asia/Shanghai",
        today=date(2026, 12, 26),
        synced_at=1.0,
        ship_ideas=payload["ship_ideas"],
        ship_tickets=payload["ship_tickets"],
        ship_relations=payload["ship_relations"],
    )
    assert sprint["scope"]["period_id"] == "sprint:2026-12-17:2026-12-30"
    assert sprint["summary"]["total_items"] == 16
    assert sprint["summary"]["by_role"] == {
        "requirement": 2,
        "feature": 5,
        "story": 5,
        "task": 4,
        "other": 0,
    }
    assert sprint["summary"]["issue_counts"] == {
        "schedule": 2,
        "assignee": 1,
        "estimate": 1,
        "traceability": 3,
        "delivery": 0,
        "iteration": 0,
        "error": 4,
        "warning": 3,
    }
    assert [node["key"] for node in sprint["requirements"]] == [
        "NOVA-101",
        "NOVA-102",
    ]
    assert sprint["orphan_features"] == []
    assert [node["key"] for node in sprint["unlinked_stories"]] == ["ORBIT-311"]
    assert sprint["requirements"][0]["context_only"] is True
    assert sprint["sprint_load"]["item_count"] == 13
    assert sprint["sprint_load"]["task_count"] == 4
    assert sprint["sprint_load"]["workdays"] == 10
    assert sprint["sprint_load"]["capacity_hours"] == 80.0
    assert [person["name"] for person in sprint["sprint_load"]["people"][:3]] == [
        "何川",
        "苏晴",
        "唐可",
    ]
    assert sprint["sprint_load"]["people"][0]["task_hours"] == 5.0


def test_quarter_delivery_rollup_checks_and_threshold():
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(90)),
        item("f1", "p1", "feat", start=offset(5), due=offset(50), parent="r", estimate=12),
        item("s1", "c1", "story", start=offset(6), due=offset(20), estimate=5),
        item("t1", "c1", "task", start=offset(7), due=offset(9), parent="s1", estimate=2),
        item("t2", "c1", "task", start=offset(10), due=offset(12), parent="s1", estimate=2),
        item("s2", "c1", "story", start=offset(21), due=offset(40), estimate=6),
        item("t3", "c1", "task", start=offset(22), due=offset(25), parent="s2", estimate=4),
        item("t4", "c1", "task", start=offset(26), due=offset(29), parent="s2", estimate=4),
        item("f2", "p1", "feat", start=offset(35), due=offset(80), parent="r", estimate=5),
        item("s3", "c1", "story", start=offset(36), due=offset(45), estimate=4),
        item("t5", "c1", "task", start=offset(37), due=offset(40), parent="s3", estimate=4),
        item("s4", "c1", "story", start=offset(46), due=offset(60), estimate=3),
        item("t6", "c1", "task", start=offset(47), due=offset(50), parent="s4", estimate=3),
        item("s5", "c1", "story", start=offset(61), due=offset(75), estimate=2),
        item("t7", "c1", "task", start=offset(62), due=offset(65), parent="s5", estimate="omit"),
    ]
    links = [link("f1", "s1"), link("f1", "s2"), link("f2", "s3"), link("f2", "s4"), link("f2", "s5")]
    result = board(items, links)
    counts = rules(result)
    assert counts["CHILD_ESTIMATE_UNDER"] == 2  # s1 (4/5) and f1 (11/12 at < 95%)
    assert counts["CHILD_ESTIMATE_OVER"] == 2  # s2 (8/6) and f2 (9/5)
    assert result["summary"]["issue_counts"]["delivery"] == 4
    assert result["summary"]["issue_counts"]["error"] == 3  # two over + t7 estimate missing
    assert result["summary"]["issue_counts"]["warning"] == 2

    rows = {node["id"]: node for node, _, _, _ in flatten_nodes(result["requirements"], result["orphan_features"], result["unlinked_stories"])}
    assert rows["f1"]["rollup"] == {
        "child_role": "story",
        "child_count": 2,
        "estimated_child_count": 2,
        "missing_estimate_count": 0,
        "child_estimate_hours": 11.0,
        "parent_estimate_hours": 12.0,
        "delta_hours": -1.0,
        "ratio_percent": 91.7,
        "under_threshold_percent": 95,
        "status": "under",
    }
    assert rows["f2"]["rollup"]["status"] == "over"
    assert rows["s1"]["rollup"]["status"] == "under"
    assert rows["s2"]["rollup"]["status"] == "over"
    assert rows["s3"]["rollup"]["status"] == "ok"
    assert rows["s5"]["rollup"]["status"] == "incomplete"
    assert rows["s5"]["rollup"]["missing_estimate_count"] == 1
    assert rows["f1"]["children"][0]["rollup"]["child_role"] == "task"
    delivery_issues = [issue for issue in result["issues"] if issue["category"] == "delivery"]
    assert {issue["rule"] for issue in delivery_issues} == {
        "CHILD_ESTIMATE_OVER",
        "CHILD_ESTIMATE_UNDER",
    }
    assert all(issue["workitem_id"] in {"f1", "f2", "s1", "s2"} for issue in delivery_issues)
    assert next(issue for issue in delivery_issues if issue["workitem_id"] == "s2")["severity"] == "error"
    assert next(issue for issue in delivery_issues if issue["workitem_id"] == "s1")["severity"] == "warning"

    # The under-estimate threshold is configurable; raising the threshold flags
    # more, lowering it to 90% removes f1's 91.7% warning but keeps s1 (80%).
    lenient = board(items, links, settings={**SETTINGS, "estimate_under_percent": 90})
    assert rules(lenient)["CHILD_ESTIMATE_UNDER"] == 1
    assert next(
        issue for issue in lenient["issues"] if issue["rule"] == "CHILD_ESTIMATE_UNDER"
    )["workitem_id"] == "s1"


def test_sprint_commitment_scope_window_checks_and_capacity_standards():
    sprint_window = (date(2026, 1, 10), date(2026, 1, 25))
    sprint_id = "sp7"
    items = [
        item("r", "p1", "req", start=offset(1), due=offset(90)),
        item("f", "p1", "feat", start=offset(1), due=offset(90), parent="r"),
        item("s", "c1", "story", start=offset(5), due=offset(40), sprint=(sprint_id, *sprint_window)),
        item("t1", "c1", "task", start=offset(10), due=offset(15), parent="s", estimate=40, sprint=(sprint_id, *sprint_window)),
        item("t2", "c1", "task", start=offset(16), due=offset(30), parent="s", estimate=20, sprint=(sprint_id, *sprint_window)),
        item("t3", "c1", "task", start=offset(26), due=offset(35), parent="s", estimate=20, sprint=(sprint_id, *sprint_window)),
        item("t4", "c1", "task", start=offset(6), due=offset(8), parent="s", estimate=10, sprint=(sprint_id, *sprint_window)),
        item("t6", "c1", "task", start=offset(12), due=offset(13), parent="s", assignee="u2", estimate=72, sprint=(sprint_id, *sprint_window)),
        item("t5", "c1", "task", start=offset(12), due=offset(20), parent="s", estimate=5),
    ]
    period = "sprint:2026-01-10:2026-01-25"
    result = board(items, [link("f", "s")], view="sprint", period=period)
    counts = rules(result)
    assert counts == Counter(
        {
            "SPRINT_TASK_OUTSIDE_WINDOW": 2,  # t3 after end, t4 entirely before
            "SPRINT_TASK_DUE_AFTER_WINDOW": 1,  # t2 due after end
        }
    )
    assert result["summary"]["total_items"] == 8
    assert result["summary"]["by_role"] == {
        "requirement": 1,
        "feature": 1,
        "story": 1,
        "task": 5,
        "other": 0,
    }
    assert result["summary"]["issue_counts"]["schedule"] == 3
    assert result["summary"]["issue_counts"]["delivery"] == 0
    rows = {node["id"]: node for node, _, _, _ in flatten_nodes(result["requirements"], result["orphan_features"], result["unlinked_stories"])}
    assert "t5" not in rows  # non-Sprint task is not part of the commitment board
    assert rows["r"]["context_only"] is True and rows["f"]["context_only"] is True
    assert rows["s"]["context_only"] is False and rows["s"]["in_cycle"] is True
    assert rows["t1"]["rollup"] is None
    assert rows["t1"]["issues"] == []
    assert [issue["rule"] for issue in rows["t2"]["issues"]] == ["SPRINT_TASK_DUE_AFTER_WINDOW"]
    assert [issue["rule"] for issue in rows["t3"]["issues"]] == ["SPRINT_TASK_OUTSIDE_WINDOW"]
    assert [issue["rule"] for issue in rows["t4"]["issues"]] == ["SPRINT_TASK_OUTSIDE_WINDOW"]

    load = result["sprint_load"]
    assert load["item_count"] == 6
    assert load["workdays"] == 10
    assert load["capacity_hours"] == 80.0
    people = {person["id"]: person for person in load["people"]}
    assert people["u1"]["task_hours"] == 90.0
    assert people["u1"]["ratio_percent"] == 112.5
    assert people["u1"]["status"] == "over"
    assert people["u1"]["task_count"] == 4 and people["u1"]["story_count"] == 1
    assert people["u2"]["task_hours"] == 72.0
    assert people["u2"]["ratio_percent"] == 90.0
    assert people["u2"]["status"] == "near"
    assert [person["id"] for person in load["people"]] == ["u1", "u2"]
    assert load["standards"]["capacity_hours_per_day"] == 8.0
    assert load["standards"]["capacity_workdays_per_week"] == 5
    assert load["standards"]["capacity_source"] == "iteration"
    assert load["standards"]["capacity_near_percent"] == 90
    assert load["standards"]["capacity_over_percent"] == 100

    # Legacy manual capacity fields are ignored: workdays and hours always come
    # from the iteration window (Mon-Fri, 8h/day).
    ignored_manual_values = board(
        items,
        [link("f", "s")],
        view="sprint",
        period=period,
        settings={
            **SETTINGS,
            "capacity_hours_per_day": 6,
            "capacity_workdays_per_week": 6,
        },
    )
    assert ignored_manual_values["sprint_load"]["workdays"] == 10
    assert ignored_manual_values["sprint_load"]["capacity_hours"] == 80.0
    # Raising the near/over thresholds changes their classifications.
    strict = board(
        items,
        [link("f", "s")],
        view="sprint",
        period=period,
        settings={**SETTINGS, "capacity_near_percent": 120, "capacity_over_percent": 130},
    )
    strict_people = {person["id"]: person for person in strict["sprint_load"]["people"]}
    assert strict_people["u1"]["status"] == "ok"
    assert strict_people["u2"]["status"] == "ok"
