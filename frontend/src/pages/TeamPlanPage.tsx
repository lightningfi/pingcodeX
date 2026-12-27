import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CalendarDays,
  CalendarRange,
  ChevronDown,
  CircleAlert,
  FilterX,
  Inbox,
  Link2,
  RefreshCw,
  Repeat2,
  Rows3,
  Search,
  UserRoundSearch,
  X,
} from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { NodeInspector } from "../components/NodeInspector";
import { useToast } from "../components/Toast";
import type {
  AuthSession,
  BoardResponse,
  Issue,
  PlanNode,
  ViewKind,
} from "../types";
import {
  avatarTone,
  cn,
  formatRange,
  formatSyncTime,
  initials,
  isPeriodActive,
  ROLE_SHORT,
  shortCycleDate,
} from "../utils";

interface TeamPlanPageProps {
  session: AuthSession;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
}

const DAY_MS = 86_400_000;
const WEEKDAYS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];

interface TimelineRecord {
  node: PlanNode;
  idea: PlanNode | null;
  feature: PlanNode | null;
}

interface TimelineLane {
  id: string;
  name: string;
  items: TimelineRecord[];
}

interface TimelineColumn {
  key: string;
  label: string;
  title: string;
}

function parseDay(value: string | null | undefined): number | null {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function dayDiff(later: number, earlier: number): number {
  return Math.round((later - earlier) / DAY_MS);
}

function fmtDay(ms: number): string {
  const date = new Date(ms);
  return `${date.getUTCMonth() + 1}/${date.getUTCDate()}`;
}

function mondayOf(ms: number): number {
  const weekday = (new Date(ms).getUTCDay() + 6) % 7;
  return ms - weekday * DAY_MS;
}

function flattenWorkitems(board: BoardResponse): TimelineRecord[] {
  const records: TimelineRecord[] = [];
  const visit = (node: PlanNode, idea: PlanNode | null, feature: PlanNode | null) => {
    if (node.role !== "requirement") {
      records.push({ node, idea, feature });
    }
    const nextIdea = node.role === "requirement" ? node : idea;
    const nextFeature = node.role === "feature" ? node : feature;
    for (const child of node.children) visit(child, nextIdea, nextFeature);
  };
  for (const node of [
    ...board.requirements,
    ...board.orphan_features,
    ...board.unlinked_stories,
  ]) {
    visit(node, null, null);
  }
  return records;
}

function overlapsWindow(node: PlanNode, startMs: number, endMs: number): boolean {
  const start = parseDay(node.start);
  const due = parseDay(node.due);
  if (start === null || due === null) return false;
  return Math.min(start, due) <= endMs && Math.max(start, due) >= startMs;
}

function inSprint(node: PlanNode, sprintIds: Set<string>): boolean {
  const sprintId = node.sprint?.id;
  return Boolean(sprintId && sprintIds.has(sprintId));
}

function planRecords(board: BoardResponse): TimelineRecord[] {
  const start = parseDay(board.scope.start);
  const end = parseDay(board.scope.end);
  if (start === null || end === null) return [];
  return flattenWorkitems(board).filter((record) => overlapsWindow(record.node, start, end));
}

function sprintRecords(board: BoardResponse): TimelineRecord[] {
  const sprintIds = new Set(board.scope.sprint_ids);
  if (sprintIds.size === 0) return [];
  return flattenWorkitems(board).filter((record) => inSprint(record.node, sprintIds));
}

function nextQuarterId(board: BoardResponse): string | null {
  const today = parseDay(board.today);
  if (today === null) return null;
  const upcoming = board.periods.quarters
    .filter((quarter) => {
      const start = parseDay(quarter.start);
      return start !== null && start > today && start - today <= 130 * DAY_MS;
    })
    .sort((left, right) => left.start.localeCompare(right.start));
  return upcoming[0]?.id ?? null;
}

function buildColumns(view: ViewKind, startMs: number, endMs: number): TimelineColumn[] {
  const columns: TimelineColumn[] = [];
  if (view === "sprint") {
    for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
      const weekday = WEEKDAYS[new Date(ms).getUTCDay()];
      columns.push({
        key: new Date(ms).toISOString().slice(0, 10),
        label: fmtDay(ms),
        title: `${fmtDay(ms)} ${weekday}`,
      });
    }
    return columns;
  }
  for (let cursor = mondayOf(startMs); cursor <= endMs; cursor += 7 * DAY_MS) {
    const visibleStart = Math.max(cursor, startMs);
    const visibleEnd = Math.min(cursor + 6 * DAY_MS, endMs);
    columns.push({
      key: new Date(visibleStart).toISOString().slice(0, 10),
      label: fmtDay(visibleStart),
      title: `${fmtDay(visibleStart)} – ${fmtDay(visibleEnd)}`,
    });
  }
  return columns;
}

function importance(node: PlanNode): 0 | 1 | 2 {
  if (node.issues.some((issue) => issue.severity === "error")) return 2;
  if (node.issues.some((issue) => issue.severity === "warning")) return 1;
  return 0;
}

function issueSummary(issues: Issue[]): string {
  if (issues.length === 0) return "";
  const first = issues.find((issue) => issue.severity === "error") ?? issues[0];
  return issues.length > 1 ? `${first.title} · +${issues.length - 1}` : first.title;
}

function recordMatches(
  record: TimelineRecord,
  tokens: string[],
  personFilter: string,
  onlyIssues: boolean,
): boolean {
  const node = record.node;
  if (personFilter === "unassigned") {
    if (node.assignee) return false;
  } else if (personFilter !== "all" && node.assignee?.id !== personFilter) {
    return false;
  }
  if (onlyIssues && node.issues.length === 0) return false;
  if (tokens.length > 0) {
    const haystack = [
      node.key,
      node.title,
      node.project.name,
      node.project.identifier,
      node.assignee?.name ?? "",
      node.type_name,
      record.idea?.key ?? "",
      record.idea?.title ?? "",
      record.feature?.key ?? "",
      record.feature?.title ?? "",
    ]
      .join(" ")
      .toLowerCase();
    if (!tokens.every((token) => haystack.includes(token))) return false;
  }
  return true;
}

function sortRecords(records: TimelineRecord[]): TimelineRecord[] {
  return records.slice().sort((left, right) => {
    const leftStart = parseDay(left.node.start) ?? Number.MAX_SAFE_INTEGER;
    const rightStart = parseDay(right.node.start) ?? Number.MAX_SAFE_INTEGER;
    if (leftStart !== rightStart) return leftStart - rightStart;
    return left.node.key.localeCompare(right.node.key, "zh-CN");
  });
}

function writeUrl(view: ViewKind, period: string, person: string): void {
  const url = new URL(window.location.href);
  url.pathname = "/team";
  url.searchParams.set("view", view);
  if (period) url.searchParams.set("period", period);
  else url.searchParams.delete("period");
  if (person && person !== "all") url.searchParams.set("person", person);
  else url.searchParams.delete("person");
  window.history.replaceState(null, "", url);
}

export function TeamPlanPage({
  onSessionRefresh,
  onSessionExpired,
}: TeamPlanPageProps) {
  const navigate = useNavigate();
  const { notify } = useToast();
  const initial = useMemo(() => new URLSearchParams(window.location.search), []);
  const [view, setView] = useState<ViewKind>(initial.get("view") === "sprint" ? "sprint" : "quarter");
  const [period, setPeriod] = useState(initial.get("period") || "");
  const [person, setPerson] = useState(initial.get("person") || "all");
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [searchText, setSearchText] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [collapsedLanes, setCollapsedLanes] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<PlanNode | null>(null);
  const requestSeq = useRef(0);
  const personRef = useRef(person);
  personRef.current = person;

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      let response: BoardResponse;
      if (view === "quarter" && !period) {
        // Default ("Plan") should be the richer planning quarter: for the real
        // RND workspace that is 2027 Q1, while the shorter demo stays on its
        // active 2026 Q4. Compare current and next quarter by scheduled bars.
        const current = await api.board("quarter");
        let chosen = current;
        const nextId = nextQuarterId(current);
        if (nextId) {
          try {
            const next = await api.board("quarter", nextId);
            if (planRecords(next).length > planRecords(current).length) chosen = next;
          } catch {
            // Keep the current quarter when the next one cannot be loaded.
          }
        }
        response = chosen;
      } else {
        response = await api.board(view, period || undefined);
      }
      if (seq !== requestSeq.current) return;
      setBoard(response);
      writeUrl(view, response.scope.period_id || "", personRef.current);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      setBoard(null);
      setLoadError(
        err instanceof ApiError
          ? err
          : new ApiError(0, "UNKNOWN", errorMessage(err, "团队计划加载失败。")),
      );
    } finally {
      if (seq === requestSeq.current) setLoading(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onSessionExpired, period, view]);

  useEffect(() => {
    void load();
  }, [load, reloadNonce]);

  const ready = Boolean(board) && !loading;

  const records = useMemo(() => {
    if (!board) return [];
    const base = flattenWorkitems(board);
    const startMs = parseDay(board.scope.start);
    const endMs = parseDay(board.scope.end);
    const sprintIds = new Set(board.scope.sprint_ids);
    return sortRecords(
      base.filter((record) => {
        if (view === "quarter") {
          if (startMs === null || endMs === null) return false;
          if (parseDay(record.node.start) === null || parseDay(record.node.due) === null) {
            return false;
          }
          return overlapsWindow(record.node, startMs, endMs);
        }
        return inSprint(record.node, sprintIds);
      }),
    );
  }, [board, view]);

  const undated = useMemo(() => {
    if (!board || view !== "quarter") return [];
    return sortRecords(
      flattenWorkitems(board).filter(
        (record) => parseDay(record.node.start) === null || parseDay(record.node.due) === null,
      ),
    );
  }, [board, view]);

  const searchTokens = useMemo(
    () => searchText.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [searchText],
  );

  const visibleRecords = useMemo(
    () => records.filter((record) => recordMatches(record, searchTokens, person, onlyIssues)),
    [onlyIssues, person, records, searchTokens],
  );
  const visibleUndated = useMemo(
    () => undated.filter((record) => recordMatches(record, searchTokens, person, onlyIssues)),
    [onlyIssues, person, searchTokens, undated],
  );

  const lanes = useMemo<TimelineLane[]>(() => {
    if (!board) return [];
    const grouped = new Map<string, { id: string; name: string; items: TimelineRecord[] }>();
    for (const record of visibleRecords) {
      const owner = record.node.assignee;
      const id = owner?.id || "unassigned";
      const name = owner?.name || "未分配";
      const existing = grouped.get(id);
      if (existing) existing.items.push(record);
      else grouped.set(id, { id, name, items: [record] });
    }
    const order = board.people.map((entry) => entry.id);
    const sorted = [...grouped.values()].sort((left, right) => {
      const leftIndex = order.indexOf(left.id);
      const rightIndex = order.indexOf(right.id);
      if (left.id === "unassigned") return 1;
      if (right.id === "unassigned") return -1;
      if (leftIndex >= 0 && rightIndex >= 0) return leftIndex - rightIndex;
      if (leftIndex >= 0) return -1;
      if (rightIndex >= 0) return 1;
      return left.name.localeCompare(right.name, "zh-CN");
    });
    return sorted;
  }, [board, visibleRecords]);

  const unscheduledLane = useMemo<TimelineLane | null>(() => {
    if (visibleUndated.length === 0) return null;
    return { id: "__unscheduled__", name: "未排期", items: visibleUndated };
  }, [visibleUndated]);

  const windowStart = parseDay(board?.scope.start);
  const windowEnd = parseDay(board?.scope.end);
  const columns = useMemo(() => {
    if (windowStart === null || windowEnd === null) return [];
    return buildColumns(view, windowStart, windowEnd);
  }, [view, windowEnd, windowStart]);

  const hasFilters = person !== "all" || searchText.trim() !== "" || onlyIssues;
  const axisLabel = view === "quarter" ? "季度时间轴（按周）" : "Sprint 时间轴（按天）";
  const activeCycle = board?.periods.sprints.find((cycle) => cycle.id === board.scope.period_id);
  const isCurrent = board ? isPeriodActive(view, board.scope.period_id, board.periods) : false;

  const changeView = (nextView: ViewKind) => {
    if (nextView === view) return;
    setView(nextView);
    setPeriod("");
    setSearchText("");
    setOnlyIssues(false);
    setCollapsedLanes(new Set());
    setSelectedNode(null);
    writeUrl(nextView, "", person);
  };

  const changePeriod = (value: string) => {
    setPeriod(value);
    setSearchText("");
    setOnlyIssues(false);
    setCollapsedLanes(new Set());
    writeUrl(view, value, person);
  };

  const changePerson = (value: string) => {
    setPerson(value);
    setCollapsedLanes(new Set());
    writeUrl(view, board?.scope.period_id || period, value);
  };

  const clearFilters = () => {
    setPerson("all");
    setSearchText("");
    setOnlyIssues(false);
    setCollapsedLanes(new Set());
    writeUrl(view, board?.scope.period_id || period, "all");
  };

  const toggleLane = (laneId: string) => {
    setCollapsedLanes((current) => {
      const next = new Set(current);
      if (next.has(laneId)) next.delete(laneId);
      else next.add(laneId);
      return next;
    });
  };

  const expandAll = () => setCollapsedLanes(new Set());
  const collapseAll = () => {
    setCollapsedLanes(new Set(lanes.map((lane) => lane.id)));
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await api.sync();
      await onSessionRefresh();
      await load();
      notify(
        result.demo
          ? "演示数据已刷新"
          : `已同步 ${result.ideas} 条产品需求、${result.items} 个工作项`,
        "success",
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) onSessionExpired(err.message);
      else notify(errorMessage(err, "同步失败，请稍后重试。"), "error");
    } finally {
      setSyncing(false);
    }
  };

  const handleManageLinks = (node: PlanNode) => {
    setSelectedNode(null);
    const param = node.role === "feature" ? "feature" : "story";
    navigate(`/links?${param}=${encodeURIComponent(node.id)}`);
  };

  const periodOptions =
    board && view === "quarter"
      ? board.periods.quarters.map((entry) => ({ id: entry.id, label: entry.label }))
      : (board?.periods.sprints ?? []).map((entry) => ({
          id: entry.id,
          label: `${entry.label} · ${shortCycleDate(entry.start, entry.end)}${
            entry.status === "active" ? " · 进行中" : entry.status === "upcoming" ? " · 未开始" : ""
          }`,
        }));

  const renderTimelineRow = (record: TimelineRecord, laneId: string) => {
    const { node } = record;
    const level = importance(node);
    const startMs = parseDay(node.start);
    const dueMs = parseDay(node.due);
    let geometry: { left: number; width: number } | null = null;
    if (windowStart !== null && windowEnd !== null && startMs !== null && dueMs !== null) {
      const totalDays = dayDiff(windowEnd, windowStart) + 1;
      const visibleStart = Math.max(Math.min(startMs, dueMs), windowStart);
      const visibleEnd = Math.min(Math.max(startMs, dueMs), windowEnd);
      if (visibleStart <= visibleEnd) {
        geometry = {
          left: (dayDiff(visibleStart, windowStart) / totalDays) * 100,
          width: ((dayDiff(visibleEnd, visibleStart) + 1) / totalDays) * 100,
        };
      }
    }
    const contextParts = [
      node.project.identifier,
      record.idea?.key,
      record.feature && record.feature.id !== node.id ? record.feature.key : null,
    ].filter(Boolean);
    const showBarLabel = geometry !== null && geometry.width >= 7;
    return (
      <div
        key={`${laneId}-${node.id}`}
        className={cn(
          "timeline-row",
          "team-item",
          level === 2 && "row-has-error",
          level === 1 && "row-has-warning",
        )}
        data-testid={`team-item-${node.id}`}
        data-role={node.role}
        role="button"
        tabIndex={0}
        title={`${node.key} ${node.title}${node.issues.length ? ` · ${issueSummary(node.issues)}` : ""}`}
        onClick={() => setSelectedNode(node)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setSelectedNode(node);
          }
        }}
      >
        <div className="timeline-info">
          <span className={`role-tag role-${node.role}`}>{ROLE_SHORT[node.role]}</span>
          <div className="team-item-copy">
            <div className="team-item-title-line">
              <span className="work-key">{node.key}</span>
              <span className="team-item-title">{node.title}</span>
            </div>
            <div className="team-item-meta">
              <span className="team-item-project">{node.project.identifier}</span>
              {contextParts.length > 1 ? <span>{contextParts.slice(1).join(" · ")}</span> : null}
              {node.issues.length > 0 ? (
                <span className="team-item-issue">
                  <CircleAlert size={11} aria-hidden="true" />
                  {issueSummary(node.issues)}
                </span>
              ) : (
                <span>{formatRange(node.start, node.due)}</span>
              )}
            </div>
          </div>
        </div>
        <div
          className="timeline-track"
          style={{ "--team-cols": Math.max(columns.length, 1) } as React.CSSProperties}
        >
          {geometry ? (
            <span
              className={cn(
                "timeline-bar",
                "team-bar",
                `bar-${node.role}`,
                level === 2 && "bar-has-error",
                level === 1 && "bar-has-warning",
              )}
              data-testid={`team-bar-${node.id}`}
              style={{ left: `${geometry.left}%`, width: `${geometry.width}%` }}
            >
              {showBarLabel ? <span>{node.key}</span> : null}
            </span>
          ) : (
            <span className="timeline-offrange">
              {startMs === null || dueMs === null ? "未排期" : "日期不在窗口内"}
            </span>
          )}
        </div>
      </div>
    );
  };

  const renderLane = (lane: TimelineLane, unscheduled = false) => {
    const collapsed = collapsedLanes.has(lane.id);
    const issueCount = new Set(
      lane.items.filter((item) => item.node.issues.length > 0).map((item) => item.node.id),
    ).size;
    return (
      <section
        key={lane.id}
        className={cn("timeline-lane", "team-lane", unscheduled && "is-unscheduled")}
        data-testid={`team-lane-${lane.id}`}
        aria-label={`${lane.name} 的排期`}
      >
        <div className="timeline-lane-head">
          <button
            type="button"
            className={cn("team-lane-toggle", collapsed && "is-collapsed")}
            aria-label={collapsed ? `展开 ${lane.name}` : `收起 ${lane.name}`}
            aria-expanded={!collapsed}
            data-testid={`team-lane-toggle-${lane.id}`}
            onClick={() => toggleLane(lane.id)}
          >
            <ChevronDown size={16} aria-hidden="true" />
          </button>
          {unscheduled ? (
            <span className="team-lane-avatar team-lane-unscheduled">
              <Inbox size={14} aria-hidden="true" />
            </span>
          ) : (
            <span className={cn("avatar avatar-small", avatarTone(lane.id || lane.name))}>
              {initials(lane.name)}
            </span>
          )}
          {unscheduled ? (
            <strong>{lane.name}</strong>
          ) : (
            <button
              type="button"
              className="team-lane-name"
              data-testid={`team-lane-focus-${lane.id}`}
              title={person === lane.id ? "取消只看此成员" : `只看 ${lane.name}`}
              onClick={() => changePerson(person === lane.id ? "all" : lane.id)}
            >
              {lane.name}
            </button>
          )}
          <span className="team-lane-count">{lane.items.length} 项</span>
          {issueCount > 0 ? (
            <span className="team-lane-issues">
              <CircleAlert size={12} aria-hidden="true" />
              {issueCount} 问题
            </span>
          ) : null}
          {unscheduled ? <span className="team-lane-note">缺少日期，待补充排期</span> : null}
        </div>
        {!collapsed
          ? lane.items.map((record) => renderTimelineRow(record, lane.id))
          : null}
      </section>
    );
  };

  if (loading && !ready) {
    return (
      <div data-testid="team-page" className="team-page">
        <div className="page-head plan-head">
          <div>
            <div className="plan-crumbs"><span>规划中心</span><span>/</span><strong>团队计划</strong></div>
            <h1>团队计划</h1>
            <p>按团队成员查看季度与 Sprint 的时间安排。</p>
          </div>
        </div>
        <div className="board-skeleton" aria-label="正在加载团队计划" aria-busy="true">
          <div className="skeleton-block skeleton-scope" />
          <div className="skeleton-block skeleton-filter" />
          <div className="skeleton-block skeleton-card"><span /><span /><span /></div>
          <div className="skeleton-block skeleton-card"><span /><span /><span /></div>
        </div>
      </div>
    );
  }

  if (loadError || !board) {
    return (
      <div data-testid="team-page" className="team-page">
        <div className="state-card error-state" role="alert">
          <span className="state-icon"><CircleAlert size={26} aria-hidden="true" /></span>
          <h2>团队计划加载失败</h2>
          <p>{loadError?.message || "暂时无法读取团队计划。"}</p>
          <div className="state-actions">
            {loadError?.code === "SETTINGS_REQUIRED" ? (
              <button type="button" className="btn btn-primary" onClick={() => navigate("/settings")}>前往数据源设置</button>
            ) : loadError?.code === "SYNC_REQUIRED" ? (
              <button type="button" className="btn btn-primary" onClick={() => void handleSync()} disabled={syncing}>立即同步数据</button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setReloadNonce((value) => value + 1)}>重新加载</button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => navigate("/board")}>打开追溯检查</button>
          </div>
        </div>
      </div>
    );
  }

  const totalLanes = lanes.length;
  const anyContent = visibleRecords.length > 0 || visibleUndated.length > 0;
  const selectedLabel =
    person === "all"
      ? null
      : person === "unassigned"
        ? "未分配"
        : board.people.find((entry) => entry.id === person)?.name || "所选成员";

  return (
    <div data-testid="team-page" className="team-page">
      <div className="page-head plan-head">
        <div>
          <div className="plan-crumbs">
            <span>规划中心</span>
            <span>/</span>
            <strong>团队计划</strong>
          </div>
          <h1>团队计划</h1>
          <p>像 Jira Timeline 一样按成员查看团队在季度与 Sprint 的时间安排；点击工作项查看问题与追溯关系。</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => navigate("/board")}
            data-testid="team-open-check"
          >
            <Rows3 size={16} aria-hidden="true" />
            打开追溯检查
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            onClick={() => void handleSync()}
            disabled={syncing}
            data-testid="team-sync-button"
          >
            <RefreshCw size={16} className={syncing ? "spin" : undefined} aria-hidden="true" />
            {syncing ? "同步中…" : "刷新数据"}
          </button>
        </div>
      </div>

      <div className="board-toolbar card team-toolbar">
        <div className="scope-bar toolbar-main">
          <div className="view-switch" role="group" aria-label="团队计划视图">
            <button
              type="button"
              className={cn(view === "quarter" && "is-active")}
              aria-pressed={view === "quarter"}
              data-testid="team-view-plan"
              onClick={() => changeView("quarter")}
            >
              <CalendarRange size={16} aria-hidden="true" />
              Plan
            </button>
            <button
              type="button"
              className={cn(view === "sprint" && "is-active")}
              aria-pressed={view === "sprint"}
              data-testid="team-view-sprint"
              onClick={() => changeView("sprint")}
            >
              <Repeat2 size={16} aria-hidden="true" />
              Sprint
            </button>
          </div>
          <div className="period-picker">
            <CalendarDays size={17} aria-hidden="true" />
            <label htmlFor="team-period-select" className="sr-only">选择团队计划周期</label>
            <select
              id="team-period-select"
              data-testid="team-period-select"
              value={board.scope.period_id || ""}
              onChange={(event) => changePeriod(event.target.value)}
              disabled={!board.scope.period_id}
            >
              {!board.scope.period_id ? <option value="">尚无可用周期</option> : null}
              {periodOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
            <ChevronDown size={15} aria-hidden="true" className="select-chevron" />
          </div>
          {board.scope.start && board.scope.end ? (
            <div className="scope-meta">
              <span className="scope-date">{formatRange(board.scope.start, board.scope.end)}</span>
              {view === "sprint" && activeCycle ? (
                <span className="scope-align">
                  <Link2 size={13} aria-hidden="true" />
                  对齐 {activeCycle.project_count} 个项目的迭代
                </span>
              ) : null}
              <span className={cn("scope-current-badge", isCurrent && "is-current")}>
                {view === "sprint"
                  ? isCurrent ? "进行中" : activeCycle?.status === "upcoming" ? "未开始" : "非当前周期"
                  : isCurrent ? "本季度" : "非当前周期"}
              </span>
            </div>
          ) : null}
          <span className="scope-sync">
            <span className="sync-dot" />
            {formatSyncTime(board.synced_at)}
          </span>
        </div>

        <div className="team-filter-bar">
          <div className="filter-select team-person-select">
            <UserRoundSearch size={16} aria-hidden="true" />
            <label htmlFor="team-person-filter" className="sr-only">聚焦团队成员</label>
            <select
              id="team-person-filter"
              data-testid="team-person-filter"
              value={person}
              onChange={(event) => changePerson(event.target.value)}
            >
              <option value="all">全部成员</option>
              {board.people.map((entry) => (
                <option key={entry.id} value={entry.id}>{entry.name}</option>
              ))}
              <option value="unassigned">未分配</option>
            </select>
            <ChevronDown size={14} aria-hidden="true" className="select-chevron" />
          </div>
          <div className="search-box team-search">
            <Search size={16} aria-hidden="true" />
            <input
              type="search"
              data-testid="team-search"
              placeholder="搜索编号、标题、负责人、需求…"
              aria-label="搜索团队计划"
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
            />
            {searchText ? (
              <button type="button" aria-label="清空搜索" onClick={() => setSearchText("")}>
                <X size={15} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          <button
            type="button"
            className={cn("issues-only-toggle", onlyIssues && "is-active")}
            aria-pressed={onlyIssues}
            data-testid="team-only-issues"
            title="只显示存在检查问题的工作项"
            onClick={() => {
              setOnlyIssues((value) => !value);
              setCollapsedLanes(new Set());
            }}
          >
            <CircleAlert size={14} aria-hidden="true" />
            只看问题项
          </button>
          {hasFilters ? (
            <button type="button" className="clear-filters-btn" onClick={clearFilters} data-testid="team-clear-filters">
              <FilterX size={15} aria-hidden="true" />
              清除筛选
            </button>
          ) : null}
          <div className="filter-spacer" />
          <button type="button" className="text-btn" onClick={expandAll}>
            展开全部
          </button>
          <button type="button" className="text-btn" onClick={collapseAll}>
            收起全部
          </button>
        </div>
      </div>

      {hasFilters ? (
        <div className="filter-result-line team-filter-line" role="status" data-testid="team-filter-line">
          <span>
            {selectedLabel ? `聚焦：${selectedLabel} · ` : ""}
            {onlyIssues ? "仅问题项 · " : ""}
            显示 {visibleRecords.length + visibleUndated.length} 项
          </span>
          <button type="button" onClick={clearFilters}>清除筛选</button>
        </div>
      ) : null}

      <div className="team-section-heading">
        <div>
          <h2>{view === "quarter" ? "成员时间安排" : "Sprint 成员承诺"}</h2>
          <p>
            {view === "quarter"
              ? "按开始/截止日期绘制条带；只显示日期与所选季度相交的工作项。点击成员姓名可只看 TA。"
              : "只显示归属当前 Sprint 的工作项；沿成员查看本迭代承担的特性、故事与任务。"}
          </p>
        </div>
        <div className="team-legend" aria-label="图例">
          <span><i className="legend-dot bar-feature" />特性</span>
          <span><i className="legend-dot bar-story" />用户故事</span>
          <span><i className="legend-dot bar-task" />任务</span>
          <span><i className="legend-dot legend-error" />错误</span>
          <span><i className="legend-dot legend-warning" />提醒</span>
        </div>
      </div>

      {!anyContent ? (
        <div className="state-card empty-state team-empty" data-testid="team-empty">
          <span className="state-icon"><Inbox size={26} aria-hidden="true" /></span>
          <h2>{hasFilters ? "没有符合筛选条件的团队成员工作项" : "这个周期还没有可展示的团队排期"}</h2>
          <p>
            {hasFilters
              ? "试试清除负责人或搜索条件；计划条只显示当前周期内按日期相交的工作项。"
              : "可以切换其他季度或 Sprint，或在追溯检查中查看完整追溯分支。"}
          </p>
          <div className="state-actions">
            {hasFilters ? (
              <button type="button" className="btn btn-primary" onClick={clearFilters}>清除筛选</button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => changeView(view === "quarter" ? "sprint" : "quarter")}>
                {view === "quarter" ? "查看 Sprint" : "查看 Plan"}
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => navigate("/board")}>打开追溯检查</button>
          </div>
        </div>
      ) : (
        <>
          <div className="team-timeline-scroll" data-testid="team-timeline">
            <div className="team-timeline">
              <div className="timeline-head">
                <div className="timeline-head-label">
                  <span>{view === "quarter" ? "成员 / 季度计划" : "成员 / Sprint 计划"}</span>
                  <small>{axisLabel} · {totalLanes} 条泳道</small>
                </div>
                <div
                  className="timeline-axis"
                  style={{ "--team-cols": Math.max(columns.length, 1) } as React.CSSProperties}
                >
                  {columns.map((column) => (
                    <span key={column.key} title={column.title}>{column.label}</span>
                  ))}
                </div>
              </div>
              {lanes.map((lane) => renderLane(lane))}
              {unscheduledLane ? renderLane(unscheduledLane, true) : null}
            </div>
          </div>
          <div className="team-footnote">
            <span><CalendarDays size={14} aria-hidden="true" />日期按 {board.timezone} 自然日绘制条带</span>
            <span><Link2 size={14} aria-hidden="true" />工作项来自 RND / DLV 与产品管理关联；本页只读，不写回 PingCode</span>
            <span>点击成员姓名可只看 TA；个人视图会写入地址栏，方便收藏或分享</span>
          </div>
        </>
      )}

      <NodeInspector
        node={selectedNode}
        onClose={() => setSelectedNode(null)}
        onManageLinks={handleManageLinks}
      />
    </div>
  );
}
