import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  ChevronDown,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  Download,
  Filter,
  FilterX,
  Inbox,
  Link2,
  ListTree,
  RefreshCw,
  Repeat2,
  Search,
  Target,
  UserRoundX,
  UserRoundSearch,
  X,
} from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { BranchCard } from "../components/BranchCard";
import { NodeInspector } from "../components/NodeInspector";
import { useToast } from "../components/Toast";
import type {
  AuthSession,
  BoardResponse,
  IssueCategory,
  PlanNode,
  ViewKind,
} from "../types";
import {
  CATEGORY_LABEL,
  avatarTone,
  cn,
  formatHours,
  formatRange,
  formatSyncTime,
  initials,
  isPeriodActive,
  shortCycleDate,
} from "../utils";

interface BoardPageProps {
  session: AuthSession;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
}

type CategoryFilter = "all" | IssueCategory;

function collectNodes(nodes: PlanNode[]): PlanNode[] {
  const result: PlanNode[] = [];
  const visit = (node: PlanNode) => {
    result.push(node);
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return result;
}

function filterTree(node: PlanNode, predicate: (node: PlanNode) => boolean): PlanNode | null {
  const children = node.children
    .map((child) => filterTree(child, predicate))
    .filter((child): child is PlanNode => child !== null);
  if (predicate(node) || children.length > 0) {
    return { ...node, children };
  }
  return null;
}

function filterCollection(nodes: PlanNode[], predicate: (node: PlanNode) => boolean): PlanNode[] {
  return nodes
    .map((node) => filterTree(node, predicate))
    .filter((node): node is PlanNode => node !== null);
}

function PageHead({
  syncing,
  exporting,
  canExport,
  onSync,
  onExport,
}: {
  syncing: boolean;
  exporting: boolean;
  canExport: boolean;
  onSync: () => void;
  onExport: () => void;
}) {
  return (
    <div className="page-head plan-head">
      <div>
        <div className="plan-crumbs">
          <span>规划中心</span>
          <span>/</span>
          <strong>追溯检查</strong>
        </div>
        <h1>追溯检查</h1>
        <p>季度规划检查任务问题与拆分闭环；Sprint 规划只看当前迭代承诺项的排期与成员负荷。</p>
      </div>
      <div className="page-actions">
        <button
          type="button"
          className="btn btn-quiet"
          onClick={onSync}
          disabled={syncing}
          data-testid="sync-button"
        >
          <RefreshCw size={16} aria-hidden="true" className={syncing ? "spin" : undefined} />
          {syncing ? "同步中…" : "刷新数据"}
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          onClick={onExport}
          disabled={exporting || !canExport}
          data-testid="export-button"
        >
          <Download size={16} aria-hidden="true" />
          {exporting ? "导出中…" : "导出 CSV"}
        </button>
      </div>
    </div>
  );
}

function BoardSkeleton() {
  return (
    <div className="board-skeleton" aria-label="正在加载计划看板" aria-busy="true">
      <div className="skeleton-block skeleton-scope" />
      <div className="skeleton-block skeleton-filter" />
      <div className="skeleton-block skeleton-filter" />
      {Array.from({ length: 2 }).map((_, index) => (
        <div key={index} className="skeleton-block skeleton-card">
          <span />
          <span />
          <span />
        </div>
      ))}
    </div>
  );
}

export function BoardPage({ session, onSessionRefresh, onSessionExpired }: BoardPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { notify } = useToast();
  const view: ViewKind = searchParams.get("view") === "sprint" ? "sprint" : "quarter";
  const periodParam = searchParams.get("period");
  const focusParam = searchParams.get("focus");

  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [searchText, setSearchText] = useState("");
  const [personFilter, setPersonFilter] = useState("all");
  const [projectFilter, setProjectFilter] = useState("all");
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [collapsedNodes, setCollapsedNodes] = useState<Set<string>>(new Set());
  const [collapsedRoots, setCollapsedRoots] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<PlanNode | null>(null);

  const requestSeq = useRef(0);
  const scopeKeyRef = useRef("");

  const resetViewFilters = useCallback(() => {
    setSearchText("");
    setPersonFilter("all");
    setProjectFilter("all");
    setCategoryFilter("all");
    setOnlyIssues(false);
    setCollapsedNodes(new Set());
    setCollapsedRoots(new Set());
    setSelectedNode(null);
  }, []);

  const fetchBoard = useCallback(
    async (silent = false) => {
      const seq = ++requestSeq.current;
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const response = await api.board(view, periodParam || undefined);
        if (seq !== requestSeq.current) return;
        const key = `${response.scope.kind}:${response.scope.period_id ?? "none"}`;
        if (scopeKeyRef.current && scopeKeyRef.current !== key) {
          resetViewFilters();
        }
        scopeKeyRef.current = key;
        setBoard(response);
        if (response.scope.period_id && periodParam !== response.scope.period_id) {
          const url = new URL(window.location.href);
          url.searchParams.set("view", view);
          url.searchParams.set("period", response.scope.period_id);
          window.history.replaceState(null, "", url);
        }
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
            : new ApiError(0, "UNKNOWN", errorMessage(err, "计划看板加载失败。")),
        );
      } finally {
        if (seq === requestSeq.current && !silent) setLoading(false);
      }
    },
    [view, periodParam, onSessionExpired, resetViewFilters],
  );

  useEffect(() => {
    void fetchBoard(false);
  }, [fetchBoard, reloadNonce]);

  const ready =
    Boolean(board) &&
    !loading &&
    board?.scope.kind === view &&
    (!periodParam || board?.scope.period_id === periodParam);

  // Gate links from the team plan open the exact requirement branch in the
  // trace-check board. The board stays fully interactive; focus only scrolls
  // and briefly highlights that branch.
  useEffect(() => {
    if (!ready || !focusParam) return;
    const target = document.querySelector(
      `[data-testid="branch-${CSS.escape(focusParam)}"]`,
    ) as HTMLElement | null;
    if (!target) return;
    const scrollTimer = window.setTimeout(() => {
      target.scrollIntoView({ behavior: "smooth", block: "center" });
      target.classList.add("branch-focus-target");
    }, 140);
    const clearTimer = window.setTimeout(() => {
      target.classList.remove("branch-focus-target");
    }, 5000);
    return () => {
      window.clearTimeout(scrollTimer);
      window.clearTimeout(clearTimer);
      target.classList.remove("branch-focus-target");
    };
  }, [focusParam, ready]);

  const handleSwitchView = (nextView: ViewKind) => {
    if (nextView === view) return;
    resetViewFilters();
    scopeKeyRef.current = "";
    const next = new URLSearchParams();
    next.set("view", nextView);
    setSearchParams(next);
  };

  const handlePeriodChange = (value: string) => {
    const next = new URLSearchParams();
    next.set("view", view);
    next.set("period", value);
    setSearchParams(next);
  };

  const handleSync = async () => {
    if (syncing) return;
    setSyncing(true);
    try {
      const result = await api.sync();
      await onSessionRefresh();
      await fetchBoard(true);
      notify(
        result.demo
          ? "演示数据已刷新"
          : result.ideas > 0
            ? `已同步 ${result.projects} 个项目、${result.ideas} 条产品需求、${result.items} 个工作项`
            : `已同步 ${result.projects} 个项目、${result.items} 个工作项`,
        "success",
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
      } else {
        notify(errorMessage(err, "同步失败，请稍后重试。"), "error");
      }
    } finally {
      setSyncing(false);
    }
  };

  const handleExport = async () => {
    if (exporting) return;
    setExporting(true);
    try {
      const { blob, filename } = await api.exportCsv(view, board?.scope.period_id || periodParam);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = filename || "traceboard-plan.csv";
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 2000);
      notify("已导出当前看板的 CSV 报告", "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
      } else {
        notify(errorMessage(err, "导出失败，请稍后重试。"), "error");
      }
    } finally {
      setExporting(false);
    }
  };

  const hasFilters =
    searchText.trim() !== "" ||
    personFilter !== "all" ||
    projectFilter !== "all" ||
    categoryFilter !== "all" ||
    onlyIssues;

  const searchTokens = useMemo(
    () => searchText.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [searchText],
  );

  const predicate = useCallback(
    (node: PlanNode) => {
      if (searchTokens.length > 0) {
        const haystack = [
          node.key,
          node.title,
          node.project.name,
          node.project.identifier,
          node.assignee?.name || "",
          node.type_name,
          ...node.tickets.map((ticket) => `${ticket.key} ${ticket.title}`),
        ]
          .join(" ")
          .toLowerCase();
        if (!searchTokens.every((token) => haystack.includes(token))) return false;
      }
      if (personFilter === "unassigned") {
        if (node.assignee) return false;
      } else if (personFilter !== "all" && node.assignee?.id !== personFilter) {
        return false;
      }
      if (projectFilter !== "all" && node.project.id !== projectFilter) return false;
      if (onlyIssues && node.issues.length === 0) return false;
      if (categoryFilter !== "all" && !node.issues.some((issue) => issue.category === categoryFilter)) {
        return false;
      }
      return true;
    },
    [categoryFilter, onlyIssues, personFilter, projectFilter, searchTokens],
  );

  const filtered = useMemo(() => {
    if (!board || !hasFilters) {
      return {
        requirements: board?.requirements ?? [],
        orphanFeatures: board?.orphan_features ?? [],
        unlinkedStories: board?.unlinked_stories ?? [],
        visibleCount: 0,
        matchedCount: 0,
      };
    }
    const requirements = filterCollection(board.requirements, predicate);
    const orphanFeatures = filterCollection(board.orphan_features, predicate);
    const unlinkedStories = filterCollection(board.unlinked_stories, predicate);
    const all = collectNodes([...requirements, ...orphanFeatures, ...unlinkedStories]);
    const original = collectNodes([
      ...board.requirements,
      ...board.orphan_features,
      ...board.unlinked_stories,
    ]);
    return {
      requirements,
      orphanFeatures,
      unlinkedStories,
      visibleCount: new Set(all.map((node) => node.id)).size,
      matchedCount: new Set(original.filter(predicate).map((node) => node.id)).size,
    };
  }, [board, hasFilters, predicate]);

  const clearAllFilters = () => {
    setSearchText("");
    setPersonFilter("all");
    setProjectFilter("all");
    setCategoryFilter("all");
    setOnlyIssues(false);
  };

  const toggleCategory = (category: CategoryFilter) => {
    setCategoryFilter((current) => (current === category ? "all" : category));
  };

  const handlePersonFilterChange = (value: string) => {
    setPersonFilter(value);
  };

  // Quick filter: show only the problematic work items owned by one person
  // (or the unassigned bucket). Clicking the active chip again clears it.
  const toggleIssueOwner = (ownerId: string) => {
    if (onlyIssues && personFilter === ownerId) {
      setOnlyIssues(false);
      setPersonFilter("all");
    } else {
      setPersonFilter(ownerId);
      setOnlyIssues(true);
    }
  };

  const issueOwners = useMemo(() => {
    if (!board) return [];
    const byId = new Map<string, PlanNode>();
    for (const node of collectNodes([
      ...board.requirements,
      ...board.orphan_features,
      ...board.unlinked_stories,
    ])) {
      byId.set(node.id, node);
    }
    const affectedIds = new Set(
      board.issues
        .filter((issue) => categoryFilter === "all" || issue.category === categoryFilter)
        .map((issue) => issue.workitem_id),
    );
    const counts = new Map<string, { id: string; name: string; count: number }>();
    let unassigned = 0;
    for (const id of affectedIds) {
      const node = byId.get(id);
      if (!node) continue;
      if (!node.assignee) {
        unassigned += 1;
        continue;
      }
      const current = counts.get(node.assignee.id);
      if (current) current.count += 1;
      else counts.set(node.assignee.id, { id: node.assignee.id, name: node.assignee.name, count: 1 });
    }
    const owners = [...counts.values()].sort(
      (left, right) => right.count - left.count || left.name.localeCompare(right.name, "zh-CN"),
    );
    if (unassigned > 0) owners.push({ id: "unassigned", name: "未分配", count: unassigned });
    return owners;
  }, [board, categoryFilter]);

  const toggleNode = (id: string) => {
    setCollapsedNodes((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleRoot = (id: string) => {
    setCollapsedRoots((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const expandAll = () => {
    setCollapsedNodes(new Set());
    setCollapsedRoots(new Set());
  };

  const collapseAll = () => {
    if (!board) return;
    const nodeIds = new Set<string>();
    const rootIds = new Set<string>();
    const visit = (node: PlanNode, isRoot: boolean) => {
      if (isRoot) rootIds.add(node.id);
      if (node.children.length > 0) {
        nodeIds.add(node.id);
        for (const child of node.children) visit(child, false);
      }
    };
    for (const root of [...board.requirements, ...board.orphan_features, ...board.unlinked_stories]) {
      visit(root, true);
    }
    setCollapsedNodes(nodeIds);
    setCollapsedRoots(rootIds);
  };

  const handleManageLinks = (node: PlanNode) => {
    setSelectedNode(null);
    const param = node.role === "feature" ? "feature" : "story";
    navigate(`/links?${param}=${encodeURIComponent(node.id)}`);
  };

  if (!ready) {
    return (
      <div data-testid="board-page">
        <PageHead
          syncing={syncing}
          exporting={exporting}
          canExport={false}
          onSync={handleSync}
          onExport={handleExport}
        />
        {loadError ? (
          <div className="state-card error-state" role="alert">
            <span className="state-icon">
              <CircleAlert size={26} aria-hidden="true" />
            </span>
            <span className="eyebrow">COULD NOT LOAD</span>
            <h2>计划看板加载失败</h2>
            <p>{loadError.message}</p>
            <div className="state-actions">
              {loadError.code === "SETTINGS_REQUIRED" ? (
                <button type="button" className="btn btn-primary" onClick={() => navigate("/settings")}>
                  前往数据源设置
                </button>
              ) : loadError.code === "SYNC_REQUIRED" ? (
                <button type="button" className="btn btn-primary" onClick={handleSync} disabled={syncing}>
                  <RefreshCw size={16} aria-hidden="true" />
                  立即同步数据
                </button>
              ) : (
                <button type="button" className="btn btn-primary" onClick={() => setReloadNonce((n) => n + 1)}>
                  重新加载
                </button>
              )}
              {loadError.code === "PERIOD_NOT_FOUND" || loadError.code === "INVALID_PERIOD" ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => setSearchParams({ view })}
                >
                  回到默认周期
                </button>
              ) : null}
            </div>
          </div>
        ) : (
          <BoardSkeleton />
        )}
      </div>
    );
  }

  const currentBoard = board as BoardResponse;
  const summary = currentBoard.summary;
  const scope = currentBoard.scope;
  const activeCycle = currentBoard.periods.sprints.find((cycle) => cycle.id === scope.period_id);
  const isCurrentPeriod = isPeriodActive(view, scope.period_id, currentBoard.periods);
  const totalIssues = summary.issue_counts.error + summary.issue_counts.warning;
  const hasAnyContent =
    currentBoard.requirements.length > 0 ||
    currentBoard.orphan_features.length > 0 ||
    currentBoard.unlinked_stories.length > 0;
  const filterHasContent =
    filtered.requirements.length > 0 ||
    filtered.orphanFeatures.length > 0 ||
    filtered.unlinkedStories.length > 0;
  const checkTabs: { key: IssueCategory; label: string }[] = [
    { key: "schedule", label: "时间冲突" },
    { key: "assignee", label: "负责人缺失" },
    { key: "estimate", label: "预估工时缺失" },
    ...(view === "quarter" ? [{ key: "delivery" as const, label: "拆分闭环" }] : []),
    { key: "traceability", label: "追溯缺口" },
  ];

  const periodOptions =
    view === "quarter"
      ? currentBoard.periods.quarters.map((period) => ({ id: period.id, label: period.label }))
      : currentBoard.periods.sprints.map((period) => ({
          id: period.id,
          label: `${period.label} · ${shortCycleDate(period.start, period.end)}${
            period.status === "active" ? " · 进行中" : period.status === "upcoming" ? " · 未开始" : ""
          }`,
        }));

  const visibleUniqueCount = hasFilters ? filtered.visibleCount : summary.total_items;

  return (
    <div data-testid="board-page">
      <PageHead
        syncing={syncing}
        exporting={exporting}
        canExport
        onSync={handleSync}
        onExport={handleExport}
      />

      <div className="board-toolbar card">
        <div className="scope-bar toolbar-main">
        <div className="view-switch" role="group" aria-label="规划视图">
          <button
            type="button"
            className={cn(view === "quarter" && "is-active")}
            aria-pressed={view === "quarter"}
            data-testid="view-quarter"
            onClick={() => handleSwitchView("quarter")}
          >
            <Target size={16} aria-hidden="true" />
            季度规划
          </button>
          <button
            type="button"
            className={cn(view === "sprint" && "is-active")}
            aria-pressed={view === "sprint"}
            data-testid="view-sprint"
            onClick={() => handleSwitchView("sprint")}
          >
            <Repeat2 size={16} aria-hidden="true" />
            Sprint 规划
          </button>
        </div>
        <div className="period-picker">
          <CalendarDays size={17} aria-hidden="true" />
          <label htmlFor="period-select" className="sr-only">
            选择计划周期
          </label>
          <select
            id="period-select"
            data-testid="period-select"
            value={scope.period_id || ""}
            onChange={(event) => handlePeriodChange(event.target.value)}
            disabled={!scope.period_id}
          >
            {!scope.period_id ? <option value="">尚无可用周期</option> : null}
            {periodOptions.map((period) => (
              <option key={period.id} value={period.id}>
                {period.label}
              </option>
            ))}
          </select>
          <ChevronDown size={15} aria-hidden="true" className="select-chevron" />
        </div>
        {scope.start && scope.end ? (
          <div className="scope-meta">
            <span className="scope-date">
              {formatRange(scope.start, scope.end)}
            </span>
            {view === "sprint" && activeCycle ? (
              <span className="scope-align">
                <Link2 size={13} aria-hidden="true" />
                对齐 {activeCycle.project_count} 个项目的迭代
              </span>
            ) : null}
            <span className={cn("scope-current-badge", isCurrentPeriod && "is-current")}>
              {isCurrentPeriod ? (view === "sprint" ? "进行中" : "本季度") : "非当前周期"}
            </span>
          </div>
        ) : null}
        <span className="scope-sync">
          <span className="sync-dot" />
          {formatSyncTime(currentBoard.synced_at)}
        </span>
        </div>
        {hasAnyContent ? (
          <div className="check-bar" data-testid="check-bar">
            <span className="check-bar-label">
              <Filter size={15} aria-hidden="true" />
              检查项
            </span>
            <div className="check-tabs" role="group" aria-label="按检查项筛选">
              <button
                type="button"
                className={cn("check-tab", categoryFilter === "all" && "is-active")}
                aria-pressed={categoryFilter === "all"}
                data-testid="check-all"
                onClick={clearAllFilters}
              >
                全部
              </button>
              {checkTabs.map((tab) => (
                <button
                  key={tab.key}
                  type="button"
                  className={cn(
                    "check-tab",
                    `check-tab-${tab.key}`,
                    categoryFilter === tab.key && "is-active",
                  )}
                  aria-pressed={categoryFilter === tab.key}
                  data-testid={`check-${tab.key}`}
                  onClick={() => toggleCategory(tab.key)}
                >
                  {tab.label}
                  <span className="check-count">{summary.issue_counts[tab.key]}</span>
                </button>
              ))}
            </div>
            <span className="check-bar-spacer" />
            {totalIssues === 0 ? (
              <span className="check-clean">当前周期未发现排期问题</span>
            ) : (
              <span className="check-hint">问题行整行着色：错误红色 / 提醒暖红</span>
            )}
          </div>
        ) : null}
        {hasAnyContent && issueOwners.length > 0 ? (
          <div className="owner-quick-bar" data-testid="issue-owner-bar">
            <span className="owner-quick-label">
              <UserRoundSearch size={15} aria-hidden="true" />
              问题负责人
            </span>
            <div className="owner-quick-list" role="group" aria-label="按问题负责人快速筛选">
              {issueOwners.map((owner) => {
                const active = onlyIssues && personFilter === owner.id;
                return (
                  <button
                    key={owner.id}
                    type="button"
                    className={cn("owner-quick-chip", active && "is-active")}
                    aria-pressed={active}
                    data-testid={`issue-owner-${owner.id}`}
                    title={
                      owner.id === "unassigned"
                        ? `只看未分配负责人的 ${owner.count} 个问题项`
                        : `只看 ${owner.name} 负责的 ${owner.count} 个问题项`
                    }
                    onClick={() => toggleIssueOwner(owner.id)}
                  >
                    {owner.id === "unassigned" ? (
                      <span className="owner-quick-unassigned">
                        <UserRoundX size={13} aria-hidden="true" />
                      </span>
                    ) : (
                      <span
                        className={`avatar avatar-xs ${avatarTone(owner.id || owner.name)}`}
                      >
                        {initials(owner.name)}
                      </span>
                    )}
                    <span>{owner.name}</span>
                    <span className="owner-quick-count">{owner.count}</span>
                  </button>
                );
              })}
            </div>
            <span className="owner-quick-hint">点击只看此人的问题项</span>
          </div>
        ) : null}
      </div>

      {view === "sprint" && currentBoard.sprint_load ? (
        <section className="sprint-load-panel card" data-testid="sprint-load-panel" aria-label="Sprint 成员负荷">
          <div className="sprint-load-head">
            <div>
              <h2>成员负荷</h2>
              <p>
                只看本 Sprint 的叶子任务预估；{currentBoard.sprint_load.workdays} 个工作日 ×{" "}
                {currentBoard.sprint_load.standards.capacity_hours_per_day}h ={" "}
                {formatHours(currentBoard.sprint_load.capacity_hours)}h / 人
                {currentBoard.sprint_load.missing_estimate_task_count > 0
                  ? `，另有 ${currentBoard.sprint_load.missing_estimate_task_count} 个任务缺预估未计入`
                  : ""}
                。
              </p>
            </div>
            <button type="button" className="btn btn-quiet btn-small" onClick={() => navigate("/settings")}>
              调整标准
            </button>
          </div>
          {currentBoard.sprint_load.people.length > 0 ? (
            <div className="sprint-load-list">
              {currentBoard.sprint_load.people.map((person) => {
                const statusLabel =
                  person.status === "over"
                    ? "超出容量"
                    : person.status === "near"
                      ? "接近满载"
                      : person.status === "no_tasks"
                        ? "暂无叶子任务"
                        : "正常";
                return (
                  <article
                    key={person.id}
                    className={cn("sprint-load-card", `load-${person.status}`)}
                    data-testid={`sprint-load-${person.id}`}
                    data-load-status={person.status}
                  >
                    <div className="sprint-load-person">
                      {person.id === "unassigned" ? (
                        <span className="owner-quick-unassigned">
                          <UserRoundX size={13} aria-hidden="true" />
                        </span>
                      ) : (
                        <span className={`avatar avatar-xs ${avatarTone(person.id || person.name)}`}>
                          {initials(person.name)}
                        </span>
                      )}
                      <strong>{person.name}</strong>
                      <span className={`load-status load-status-${person.status}`}>{statusLabel}</span>
                    </div>
                    <div className="sprint-load-bar" aria-hidden="true">
                      <span
                        className={`sprint-load-fill fill-${person.status}`}
                        style={{ width: `${Math.min(100, Math.max(0, person.ratio_percent))}%` }}
                      />
                    </div>
                    <div className="sprint-load-meta">
                      <span className="load-hours">
                        {formatHours(person.task_hours)}h / {formatHours(person.capacity_hours)}h
                      </span>
                      <span>{person.ratio_percent}%</span>
                      <span>
                        任务 {person.task_count} · 故事 {person.story_count}
                      </span>
                      {person.missing_estimate_tasks > 0 ? (
                        <span className="load-missing">{person.missing_estimate_tasks} 个任务未估</span>
                      ) : null}
                    </div>
                  </article>
                );
              })}
            </div>
          ) : (
            <div className="sprint-load-empty">这个 Sprint 还没有归属的成员任务。</div>
          )}
        </section>
      ) : null}

      {hasAnyContent ? (
        <>
          <div className="filter-bar list-toolbar">
            <div className="search-box">
              <Search size={17} aria-hidden="true" />
              <input
                type="search"
                data-testid="board-search"
                placeholder="搜索编号、标题、负责人…"
                aria-label="搜索工作项"
                value={searchText}
                onChange={(event) => setSearchText(event.target.value)}
              />
              {searchText ? (
                <button type="button" aria-label="清空搜索" onClick={() => setSearchText("")}>
                  <X size={15} aria-hidden="true" />
                </button>
              ) : null}
            </div>
            <div className="filter-select">
              <UserRoundSearch size={16} aria-hidden="true" />
              <label htmlFor="person-filter" className="sr-only">
                按负责人筛选
              </label>
              <select
                id="person-filter"
                data-testid="person-filter"
                value={personFilter}
                onChange={(event) => handlePersonFilterChange(event.target.value)}
              >
                <option value="all">全部负责人</option>
                <option value="unassigned">未分配负责人</option>
                {currentBoard.people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name} · {person.count}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden="true" className="select-chevron" />
            </div>
            <div className="filter-select">
              <ListTree size={16} aria-hidden="true" />
              <label htmlFor="project-filter" className="sr-only">
                按项目筛选
              </label>
              <select
                id="project-filter"
                data-testid="project-filter"
                value={projectFilter}
                onChange={(event) => setProjectFilter(event.target.value)}
              >
                <option value="all">全部项目</option>
                {currentBoard.projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name} · {project.count}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden="true" className="select-chevron" />
            </div>
            <button
              type="button"
              className={cn("issues-only-toggle", onlyIssues && "is-active")}
              aria-pressed={onlyIssues}
              data-testid="issues-only-toggle"
              title="只显示存在检查问题的节点，同时保留必要的追溯路径"
              onClick={() => setOnlyIssues((current) => !current)}
            >
              <CircleAlert size={14} aria-hidden="true" />
              只看问题项
            </button>
            {hasFilters ? (
              <button type="button" className="clear-filters-btn" onClick={clearAllFilters}>
                <FilterX size={15} aria-hidden="true" />
                清除筛选
              </button>
            ) : null}
            <div className="filter-spacer" />
            <button type="button" className="text-btn" onClick={expandAll}>
              <ChevronsUpDown size={15} aria-hidden="true" />
              展开全部
            </button>
            <button type="button" className="text-btn" onClick={collapseAll}>
              <ChevronsDownUp size={15} aria-hidden="true" />
              收起全部
            </button>
          </div>
          {hasFilters ? (
            <div className="filter-result-line" role="status" data-testid="filter-result-line">
              <span>
                {onlyIssues ? "仅问题项 · " : ""}
                {categoryFilter !== "all" ? `按「${CATEGORY_LABEL[categoryFilter]}」筛选 · ` : ""}
                命中 {filtered.matchedCount} 项 · 展示 {visibleUniqueCount} 个节点（含追溯路径）
              </span>
              <button type="button" onClick={clearAllFilters}>
                清除筛选
              </button>
            </div>
          ) : null}
        </>
      ) : null}

      {!hasAnyContent ? (
        <div className="state-card empty-state" data-testid="board-empty">
          <span className="state-icon">
            <Inbox size={26} aria-hidden="true" />
          </span>
          <span className="eyebrow">{scope.start ? "NOTHING PLANNED YET" : "NO SPRINT WINDOW"}</span>
          <h2>{scope.start ? "这个周期还没有排期内容" : "还没有可用的 Sprint 窗口"}</h2>
          {scope.start ? (
            <p>
              当前周期内没有与追溯链相交的工作项。可以尝试切换其他周期，或者刷新数据获取 PingCode 的最新排期。
            </p>
          ) : (
            <p>
              当工作项归属到带起止日期的 PingCode 迭代后，这里会自动出现 Sprint 规划视图。也可以先切换到季度规划。
            </p>
          )}
          <div className="state-actions">
            {view === "sprint" ? (
              <button type="button" className="btn btn-primary" onClick={() => handleSwitchView("quarter")}>
                <Target size={16} aria-hidden="true" />
                查看季度规划
              </button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={handleSync} disabled={syncing}>
                <RefreshCw size={16} aria-hidden="true" />
                刷新数据
              </button>
            )}
            <button type="button" className="btn btn-secondary" onClick={() => navigate("/settings")}>
              检查数据源设置
            </button>
          </div>
        </div>
      ) : hasFilters && !filterHasContent ? (
        <div className="state-card empty-state" data-testid="filter-empty">
          <span className="state-icon">
            <Search size={26} aria-hidden="true" />
          </span>
          <span className="eyebrow">NO MATCHES</span>
          <h2>没有符合当前筛选条件的工作项</h2>
          <p>试试缩短搜索关键字，或清除负责人、项目与问题类型筛选。</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={clearAllFilters}>
              <FilterX size={16} aria-hidden="true" />
              清除全部筛选
            </button>
          </div>
        </div>
      ) : (
        <>
          {filtered.requirements.length > 0 ? (
            <section className="plan-section" aria-label="产品需求追溯">
              <div className="section-heading">
                <div>
                  <h2>{view === "quarter" ? "季度整体交付检查" : "Sprint 承诺排期检查"}</h2>
                  <span className="section-count">{filtered.requirements.length} 条产品需求</span>
                </div>
                <p>
                  {view === "quarter"
                    ? "从产品工单到产品需求、特性、故事与任务逐层核对；特性/故事自动汇总直属子项预估，检查拆分后是否满足整体交付。"
                    : "只把归属当前 Sprint 的故事/任务算作承诺项，产品需求与特性仅作为追溯上下文；任务排期与成员负荷在这里检查。"}
                </p>
              </div>
              <div className="branch-list">
                {filtered.requirements.map((root) => (
                  <BranchCard
                    key={root.id}
                    root={root}
                    variant="requirement"
                    collapsed={hasFilters ? false : collapsedRoots.has(root.id)}
                    onToggleRoot={() => toggleRoot(root.id)}
                    collapsedNodes={collapsedNodes}
                    onToggleNode={toggleNode}
                    onSelect={setSelectedNode}
                    onFilterOwner={toggleIssueOwner}
                    forceExpanded={hasFilters}
                    isFiltering={hasFilters}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {filtered.orphanFeatures.length > 0 ? (
            <section className="plan-section orphan-section" aria-label="未关联产品需求的特性">
              <div className="section-heading section-heading-warning">
                <div>
                  <h2>未关联产品需求的特性</h2>
                  <span className="section-count">{filtered.orphanFeatures.length} 条</span>
                </div>
                <p>这些特性还没有和产品管理中的产品需求建立关联，属于追溯链断点，建议在 PingCode 补齐。</p>
              </div>
              <div className="branch-list">
                {filtered.orphanFeatures.map((root) => (
                  <BranchCard
                    key={root.id}
                    root={root}
                    variant="orphan-feature"
                    collapsed={hasFilters ? false : collapsedRoots.has(root.id)}
                    onToggleRoot={() => toggleRoot(root.id)}
                    collapsedNodes={collapsedNodes}
                    onToggleNode={toggleNode}
                    onSelect={setSelectedNode}
                    onFilterOwner={toggleIssueOwner}
                    forceExpanded={hasFilters}
                    isFiltering={hasFilters}
                  />
                ))}
              </div>
            </section>
          ) : null}

          {filtered.unlinkedStories.length > 0 ? (
            <section className="plan-section unlinked-section" aria-label="待关联特性的用户故事">
              <div className="section-heading section-heading-warning">
                <div>
                  <h2>待关联特性的用户故事</h2>
                  <span className="section-count">{filtered.unlinkedStories.length} 条</span>
                </div>
                <p>这些交付故事还没有关联到特性。前往「交付关联」把它们接入追溯链。</p>
              </div>
              <div className="branch-list">
                {filtered.unlinkedStories.map((root) => (
                  <BranchCard
                    key={root.id}
                    root={root}
                    variant="unlinked-story"
                    collapsed={hasFilters ? false : collapsedRoots.has(root.id)}
                    onToggleRoot={() => toggleRoot(root.id)}
                    collapsedNodes={collapsedNodes}
                    onToggleNode={toggleNode}
                    onSelect={setSelectedNode}
                    onFilterOwner={toggleIssueOwner}
                    forceExpanded={hasFilters}
                    isFiltering={hasFilters}
                  />
                ))}
              </div>
            </section>
          ) : null}
          <div className="board-footnote">
            <span>
              <CalendarDays size={14} aria-hidden="true" />
              日期按 {currentBoard.timezone} 自然日比较
            </span>
            <span>
              <Link2 size={14} aria-hidden="true" />
              特性 → 用户故事为本地交付关联；产品需求 ↔ 特性、工单 ↔ 产品需求来自 PingCode 原生关联
            </span>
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
