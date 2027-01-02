import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  Copy,
  Download,
  Filter,
  FilterX,
  Inbox,
  LayoutGrid,
  Link2,
  ListTree,
  LockKeyhole,
  RefreshCw,
  Repeat2,
  Search,
  Target,
  UserRoundX,
  UserRoundSearch,
  X,
} from "lucide-react";
import { ApiError, api, errorMessage, setTeamRequestContext } from "../api";
import { BranchCard } from "../components/BranchCard";
import { NodeInspector } from "../components/NodeInspector";
import { useRefreshSync } from "../components/RefreshSync";
import { useToast } from "../components/Toast";
import { setBrandOverrideTeam } from "../teamBrand";
import type {
  BoardResponse,
  DeliveryMode,
  IssueCategory,
  PlanNode,
  SessionInfo,
  SprintLoadPerson,
  TeamSummary,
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
  nextQuarterIdFromDay,
  shareOrigin,
  shortCycleDate,
} from "../utils";

interface BoardPageProps {
  session: SessionInfo;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  dataRevision?: number;
  readOnly?: boolean;
}

type CategoryFilter = "all" | IssueCategory;

function deliveryModeSourceLabel(mode: DeliveryMode): string {
  if (mode === "relation") return "PingCode 标准「关联」工作项";
  if (mode === "parent") return "PingCode 子工作项（父子关系）";
  return "本地手工关联";
}

function deliveryChainHint(mode: DeliveryMode): string {
  if (mode === "relation") {
    return "需要先建立「产品需求 ↔ 特性」的 PingCode 原生关联，以及特性 → 用户故事的标准「关联」工作项。";
  }
  if (mode === "parent") {
    return "需要先建立「产品需求 ↔ 特性」的 PingCode 原生关联，并把交付项目的用户故事配置为 RND 特性的子工作项。";
  }
  return "需要先建立「产品需求 ↔ 特性」的 PingCode 原生关联，以及「特性 → 用户故事」的本地手工关联。";
}

function manageDeliveryPath(mode: DeliveryMode): string {
  return mode === "local" ? "/links" : "/settings#delivery-relations";
}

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

function normaliseProjectKey(value: string): string {
  return value.trim().toLowerCase().replace(/[\s_-]+/g, "");
}

function boardDirectPath(name: string): string {
  return `/board/${encodeURIComponent(name)}`;
}

function countTreeNodes(nodes: PlanNode[]): number {
  return nodes.reduce((total, node) => total + 1 + countTreeNodes(node.children), 0);
}

function PageHead({
  syncing,
  exporting,
  canExport,
  canRefresh,
  onSync,
  onExport,
}: {
  syncing: boolean;
  exporting: boolean;
  canExport: boolean;
  canRefresh: boolean;
  onSync: () => void;
  onExport: () => void;
}) {
  return (
    <div className="page-head plan-head board-head-compact">
      <div className="board-head-title">
        <h1 title="规划中心 / 追溯检查 — 季度规划检查任务问题与拆分闭环；Sprint 规划只看当前迭代承诺项的排期与成员负荷。">
          追溯检查
        </h1>
        <span className="board-head-sub">
          季度看拆分闭环与追溯 · Sprint 看承诺项窗口与成员负荷
        </span>
      </div>
      <div className="page-actions">
        {canRefresh ? (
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
        ) : null}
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

export function BoardPage({
  session,
  onSessionRefresh,
  onSessionExpired,
  dataRevision = 0,
  readOnly = false,
}: BoardPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const { projectKey: projectKeyParam } = useParams<{ projectKey?: string }>();
  const routeProjectKey = projectKeyParam?.trim() || null;
  const { notify } = useToast();
  const { active: refreshJob, starting: refreshStarting, startRefresh, canRefresh } =
    useRefreshSync();
  const syncing = Boolean(refreshJob) || refreshStarting;
  const view: ViewKind = searchParams.get("view") === "sprint" ? "sprint" : "quarter";
  const periodParam = searchParams.get("period");
  const focusParam = searchParams.get("focus");

  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [leaveDrafts, setLeaveDrafts] = useState<Record<string, string>>({});
  const [savingLeave, setSavingLeave] = useState<string | null>(null);
  const [savingTeamPeriod, setSavingTeamPeriod] = useState(false);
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
  const [teamInfo, setTeamInfo] = useState<TeamSummary | null>(null);
  const [teamChecked, setTeamChecked] = useState(!routeProjectKey);

  const scopedProject = useMemo(() => {
    if (!board || !routeProjectKey || teamInfo) return null;
    const needle = normaliseProjectKey(routeProjectKey);
    return (
      board.projects.find((project) => normaliseProjectKey(project.identifier) === needle) ??
      board.projects.find((project) => normaliseProjectKey(project.name) === needle) ??
      null
    );
  }, [board, routeProjectKey, teamInfo]);
  const scopedProjectMissing = Boolean(
    routeProjectKey && board && teamChecked && !teamInfo && !scopedProject,
  );
  const projectScopeIds = useMemo(() => {
    if (routeProjectKey) return teamInfo || !scopedProject ? [] : [scopedProject.id];
    if (projectFilter !== "all") return [projectFilter];
    return [];
  }, [projectFilter, routeProjectKey, scopedProject, teamInfo]);
  const projectScopeKey = projectScopeIds.join("|");

  const requestSeq = useRef(0);
  const scopeKeyRef = useRef("");
  const dataRevisionRef = useRef(dataRevision);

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
      if (routeProjectKey && !teamChecked) return;
      const seq = ++requestSeq.current;
      if (!silent) setLoading(true);
      setLoadError(null);
      try {
        const response = await api.board(view, periodParam || undefined);
        if (seq !== requestSeq.current) return;
        const key = `${response.scope.kind}:${response.scope.period_id ?? "none"}:${routeProjectKey ?? "all"}`;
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
    [view, periodParam, onSessionExpired, resetViewFilters, routeProjectKey, teamChecked],
  );

  useEffect(() => {
    void fetchBoard(false);
  }, [fetchBoard, reloadNonce]);

  useEffect(() => {
    setLeaveDrafts({});
  }, [view, board?.scope.period_id]);

  const commitLeave = async (person: SprintLoadPerson, raw: string) => {
    const clearDraft = () =>
      setLeaveDrafts((prev) => {
        const next = { ...prev };
        delete next[person.id];
        return next;
      });
    const boardPeriod = board?.scope.period_id;
    if (!boardPeriod || view !== "sprint") {
      clearDraft();
      return;
    }
    const trimmed = raw.trim();
    const value = Number(trimmed);
    if (trimmed === "" || !Number.isFinite(value) || value < 0) {
      clearDraft();
      return;
    }
    const next = Math.round(value * 100) / 100;
    if (Math.abs(next - (person.leave_hours ?? 0)) < 1e-9) {
      clearDraft();
      return;
    }
    setSavingLeave(person.id);
    try {
      await api.saveSprintLeave({
        period_id: boardPeriod,
        person_id: person.id,
        person_name: person.name,
        hours: next,
      });
      clearDraft();
      await fetchBoard(true);
    } catch (err) {
      notify(errorMessage(err, "保存请假工时失败。"), "error");
    } finally {
      setSavingLeave(null);
    }
  };

  useEffect(() => {
    if (dataRevisionRef.current === dataRevision) return;
    dataRevisionRef.current = dataRevision;
    void fetchBoard(true);
  }, [dataRevision, fetchBoard]);

  useEffect(() => {
    if (!routeProjectKey) {
      setTeamInfo(null);
      setTeamChecked(true);
      setTeamRequestContext(null);
      setBrandOverrideTeam(null);
      return;
    }
    let active = true;
    setTeamInfo(null);
    setTeamChecked(false);
    setTeamRequestContext(null);
    api
      .resolveTeam(routeProjectKey)
      .then((response) => {
        if (!active) return;
        setTeamInfo(response.team);
        setTeamRequestContext(response.team.id);
        setBrandOverrideTeam(response.team);
        setTeamChecked(true);
      })
      .catch((err) => {
        if (!active) return;
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
        }
        // Fall back to legacy project-name/identifier resolution.
        setTeamInfo(null);
        setTeamRequestContext(null);
        setBrandOverrideTeam(null);
        setTeamChecked(true);
      });
    return () => {
      active = false;
      setTeamRequestContext(null);
      setBrandOverrideTeam(null);
    };
  }, [onSessionExpired, routeProjectKey]);

  const ready =
    Boolean(board) &&
    !loading &&
    teamChecked &&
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

  const handleToggleTeamPeriod = async () => {
    const boardPeriod = board?.scope.period_id;
    if (!boardPeriod || savingTeamPeriod) return;
    const currentValue =
      view === "quarter" ? board?.team_periods?.quarter : board?.team_periods?.sprint;
    const next = currentValue === boardPeriod ? null : boardPeriod;
    const unit = view === "quarter" ? "季度" : "迭代";
    setSavingTeamPeriod(true);
    try {
      await api.setTeamPeriod(view, next);
      notify(
        next
          ? `已设为团队当前${unit}：其他成员只会看到该周期`
          : `已取消团队当前${unit}，恢复默认规则`,
        "success",
      );
      await fetchBoard(true);
    } catch (err) {
      notify(errorMessage(err, "设置团队当前周期失败。"), "error");
    } finally {
      setSavingTeamPeriod(false);
    }
  };

  const handleSync = async () => {
    if (!canRefresh) return;
    await startRefresh();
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

  const handleCopyDirectLink = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      notify("已复制 Developer 直达链接", "success");
    } catch {
      notify("复制失败，请手动复制地址栏中的链接", "error");
    }
  };

  const hasLocalFilters =
    searchText.trim() !== "" ||
    personFilter !== "all" ||
    projectFilter !== "all" ||
    categoryFilter !== "all" ||
    onlyIssues;
  const hasFilters = routeProjectKey !== null || hasLocalFilters;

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
      if (projectScopeIds.length > 0 && !projectScopeIds.includes(node.project.id)) {
        return false;
      }
      if (onlyIssues && node.issues.length === 0) return false;
      if (categoryFilter !== "all" && !node.issues.some((issue) => issue.category === categoryFilter)) {
        return false;
      }
      return true;
    },
    [categoryFilter, onlyIssues, personFilter, projectScopeKey, searchTokens],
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

  const requirementNodes = useMemo(
    () => (board ? collectNodes(board.requirements) : []),
    [board],
  );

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
    for (const node of requirementNodes) {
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
  }, [board, categoryFilter, requirementNodes]);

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
    if (board?.delivery_mode !== "local") {
      navigate("/settings#delivery-relations");
      return;
    }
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
          canRefresh={canRefresh}
          onSync={handleSync}
          onExport={handleExport}
        />
        {loadError ? (
          <div className="state-card error-state" role="alert">
            <span className="state-icon">
              <CircleAlert size={26} aria-hidden="true" />
            </span>
            <span className="eyebrow">COULD NOT LOAD</span>
            <h2>
              {(loadError.code === "TEAM_NOT_CONFIGURED" ||
                (loadError.code === "SETTINGS_REQUIRED" && readOnly))
                ? "团队暂不可访问"
                : "计划看板加载失败"}
            </h2>
            <p>{loadError.message}</p>
            <div className="state-actions">
              {loadError.code === "SETTINGS_REQUIRED" && !readOnly ? (
                <button type="button" className="btn btn-primary" onClick={() => navigate("/settings")}>
                  前往数据源设置
                </button>
              ) : loadError.code === "SYNC_REQUIRED" && canRefresh ? (
                <button type="button" className="btn btn-primary" onClick={handleSync} disabled={syncing}>
                  <RefreshCw size={16} aria-hidden="true" />
                  立即同步数据
                </button>
              ) : loadError.code === "TEAM_NOT_CONFIGURED" || (loadError.code === "SETTINGS_REQUIRED" && readOnly) ? null : (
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
  if (scopedProjectMissing) {
    const projectOptions = currentBoard.projects.filter((project) => project.identifier || project.name);
    return (
      <div data-testid="board-page">
        <PageHead
          syncing={syncing}
          exporting={exporting}
          canExport={false}
          canRefresh={canRefresh}
          onSync={handleSync}
          onExport={handleExport}
        />
        <div className="state-card error-state board-project-missing" role="alert" data-testid="board-project-missing">
          <span className="state-icon">
            <CircleAlert size={26} aria-hidden="true" />
          </span>
          <span className="eyebrow">TEAM OR PROJECT NOT FOUND</span>
          <h2>没有找到团队或项目「{routeProjectKey}」</h2>
          <p>
            直达地址优先匹配 Scrum Master 创建的团队名称；未匹配时回退到项目名称、编号或去掉空格后的名称。
            匹配不区分大小写。请确认团队已创建并完成配置，或项目已同步并检查地址拼写。
          </p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate("/board")}>
              查看全部追溯树
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => navigate("/")}>
              返回角色入口
            </button>
          </div>
          {projectOptions.length > 0 ? (
            <div className="board-project-options">
              <span>当前可用项目：</span>
              {projectOptions.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className="btn btn-quiet btn-small"
                  onClick={() => navigate(`/board/${encodeURIComponent(project.identifier || project.name)}`)}
                >
                  {project.name}
                  {project.identifier ? ` · ${project.identifier}` : ""}
                </button>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    );
  }

  const displayIssueCounts: Record<IssueCategory, number> = {
    schedule: 0,
    assignee: 0,
    estimate: 0,
    traceability: 0,
    delivery: 0,
    iteration: 0,
  };
  const displayPeopleCounts = new Map<string, { id: string; name: string; count: number }>();
  const displayProjectCounts = new Map<string, number>();
  for (const node of requirementNodes) {
    for (const issue of node.issues) displayIssueCounts[issue.category] += 1;
    const personKey = node.assignee?.id || "unassigned";
    const currentPerson = displayPeopleCounts.get(personKey);
    if (currentPerson) currentPerson.count += 1;
    else {
      displayPeopleCounts.set(personKey, {
        id: personKey,
        name: node.assignee?.name || "未分配",
        count: 1,
      });
    }
    displayProjectCounts.set(node.project.id, (displayProjectCounts.get(node.project.id) ?? 0) + 1);
  }
  const displayPeople = [...displayPeopleCounts.values()].sort((left, right) =>
    left.name.localeCompare(right.name, "zh-CN"),
  );
  const displayProjects = currentBoard.projects
    .filter((project) => displayProjectCounts.has(project.id))
    .map((project) => ({ ...project, count: displayProjectCounts.get(project.id) ?? project.count }));
  const scope = currentBoard.scope;
  const activeTeam = teamInfo;
  const targetProject = activeTeam
    ? null
    : routeProjectKey
      ? scopedProject
      : projectFilter !== "all"
        ? currentBoard.projects.find((project) => project.id === projectFilter) ?? null
        : null;
  const deliveryProjects = activeTeam
    ? activeTeam.projects.filter((project) => project.role === "交付项目")
    : targetProject?.role === "child"
      ? [targetProject]
      : [];
  const parentProject =
    activeTeam?.projects.find((project) => project.role === "研发项目") ??
    currentBoard.projects.find((project) => project.role === "parent") ??
    null;
  const deliveryLabel = deliveryProjects.map((project) => project.identifier || project.name).join("/");
  const scopeDisplayName = activeTeam?.name ?? targetProject?.name ?? "";
  const compactTargetName = targetProject?.name.replace(/\s+/g, "") || "";
  const directProjectSlug = targetProject
    ? /^[A-Za-z0-9._-]+$/.test(compactTargetName)
      ? compactTargetName
      : targetProject.identifier || compactTargetName
    : "";
  const directPath = activeTeam
    ? boardDirectPath(activeTeam.name)
    : directProjectSlug
      ? `/board/${encodeURIComponent(directProjectSlug)}`
      : null;
  const directDisplayPath = activeTeam ? `/board/${activeTeam.name}` : directPath;
  const directLink = directPath ? `${shareOrigin(session.lan_addresses)}${directPath}` : null;
  const activeCycle = currentBoard.periods.sprints.find((cycle) => cycle.id === scope.period_id);
  const isCurrentPeriod = isPeriodActive(view, scope.period_id, currentBoard.periods);
  const teamPeriods = currentBoard.team_periods ?? null;
  const periodLocked = Boolean(teamPeriods?.locked);
  const teamPeriodValue = teamPeriods
    ? view === "quarter"
      ? teamPeriods.quarter
      : teamPeriods.sprint
    : null;
  const teamPeriodIsSet = Boolean(teamPeriodValue && scope.period_id === teamPeriodValue);
  const totalIssues = Object.values(displayIssueCounts).reduce((total, count) => total + count, 0);
  const workspaceHasRequirementRoots = currentBoard.requirements.length > 0;
  const hasAnyContent = currentBoard.requirements.length > 0;
  const filterHasContent = filtered.requirements.length > 0;
  const checkTabs: { key: IssueCategory; label: string }[] = [
    { key: "schedule", label: "时间冲突" },
    { key: "assignee", label: "负责人缺失" },
    { key: "estimate", label: "预估工时缺失" },
    ...(view === "quarter" ? [{ key: "delivery" as const, label: "拆分闭环" }] : []),
    { key: "iteration", label: "迭代设置" },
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

  const visibleUniqueCount = hasFilters
    ? countTreeNodes(filtered.requirements)
    : countTreeNodes(currentBoard.requirements);
  const directExcludedParts: string[] = [];
  if (filtered.orphanFeatures.length > 0) {
    directExcludedParts.push(`${filtered.orphanFeatures.length} 条未关联产品需求的特性`);
  }
  if (filtered.unlinkedStories.length > 0) {
    directExcludedParts.push(`${filtered.unlinkedStories.length} 条未接入特性的用户故事`);
  }
  const directExcludedSummary = directExcludedParts.join("、");

  return (
    <div data-testid="board-page" className="board-page-compact">
      <PageHead
        syncing={syncing}
        exporting={exporting}
        canExport
        canRefresh={canRefresh}
        onSync={handleSync}
        onExport={handleExport}
      />

      <div className="trace-scope-bar" data-testid="board-scope-bar">
        <div className="trace-hierarchy" data-testid="trace-hierarchy">
          <span className="trace-hierarchy-title">追溯树</span>
          <span className="trace-level trace-level-requirement">产品需求</span>
          <ChevronRight size={14} aria-hidden="true" />
          <span className="trace-level trace-level-feature">
            {parentProject?.identifier ? `${parentProject.identifier} ` : ""}特性
          </span>
          <ChevronRight size={14} aria-hidden="true" />
          <span className="trace-level trace-level-story">
            {deliveryLabel ? `${deliveryLabel} ` : ""}用户故事
          </span>
          <ChevronRight size={14} aria-hidden="true" />
          <span className="trace-level trace-level-task">工作项</span>
        </div>
        {directLink && directDisplayPath ? (
          <div className="board-direct-link" data-testid="board-direct-link">
            <span>团队成员直达{activeTeam ? ` · ${activeTeam.name}` : ""}</span>
            <code>{directDisplayPath}</code>
            <button
              type="button"
              className="btn btn-quiet btn-small"
              data-testid="copy-direct-link"
              onClick={() => void handleCopyDirectLink(directLink)}
            >
              <Copy size={14} aria-hidden="true" />
              复制链接
            </button>
          </div>
        ) : (
          <span className="trace-scope-hint">从产品需求根节点向下展开；选择项目后可生成 Developer 直达链接</span>
        )}
      </div>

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
        <div
          className="period-picker"
          title="默认规则：季度结束前 30 天内选中下一季度，否则选中当前季度；可手动切换"
        >
          <CalendarDays size={17} aria-hidden="true" />
          <label htmlFor="period-select" className="sr-only">
            选择计划周期
          </label>
          <select
            id="period-select"
            data-testid="period-select"
            value={scope.period_id || ""}
            onChange={(event) => handlePeriodChange(event.target.value)}
            disabled={!scope.period_id || periodLocked}
            title={
              periodLocked
                ? "当前季度 / 迭代由 Scrum Master 设定，成员只能查看该周期"
                : "默认规则：季度结束前 30 天内选中下一季度，否则选中当前季度；可手动切换"
            }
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
        {periodLocked ? (
          <span
            className="period-lock-note"
            data-testid="period-lock-note"
            title="当前季度 / 迭代由 Scrum Master 设定，成员只能查看该周期"
          >
            <LockKeyhole size={12} aria-hidden="true" />
            团队当前周期
          </span>
        ) : scope.period_id ? (
          <button
            type="button"
            className="btn btn-quiet btn-small"
            data-testid="set-team-period"
            disabled={savingTeamPeriod}
            title={
              teamPeriodIsSet
                ? "取消后，其他成员恢复按默认规则查看周期"
                : "设为团队当前周期后，其他成员只会看到该季度 / 迭代"
            }
            onClick={() => void handleToggleTeamPeriod()}
          >
            {teamPeriodIsSet ? "取消团队当前周期" : "设为团队当前周期"}
          </button>
        ) : null}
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
              {isCurrentPeriod
                ? view === "sprint"
                  ? "进行中"
                  : "本季度"
                : view === "quarter" && scope.period_id === nextQuarterIdFromDay(currentBoard.today)
                  ? "下一季度"
                  : "非当前周期"}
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
                  <span className="check-count">{displayIssueCounts[tab.key]}</span>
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

      {(() => {
        const load = view === "quarter" ? currentBoard?.quarter_load : currentBoard?.sprint_load;
        if (!currentBoard || !load) return null;
        const isSprint = view === "sprint";
        return (
          <section
            className="sprint-load-panel card"
            data-testid={isSprint ? "sprint-load-panel" : "quarter-load-panel"}
            aria-label={isSprint ? "Sprint 成员工时汇总" : "季度成员工时汇总"}
          >
            <div className="sprint-load-head">
              <div>
                <h2>{isSprint ? "成员工时汇总 · 本 Sprint" : "成员工时汇总 · 本季度"}</h2>
                <p>
                  {isSprint ? "只看本 Sprint 的叶子任务预估；" : "只统计季度内（与季度相交）的叶子任务预估；"}
                  按{isSprint ? "迭代" : "季度"}起止日期自动计算{" "}
                  {load.workdays} 个工作日 ×{" "}
                  {load.standards.capacity_hours_per_day}h ={" "}
                  {formatHours(load.capacity_hours)}h / 人
                  {isSprint ? "（个人请假工时从容量中扣除）" : "（个人请假工时按季度内各 Sprint 累计扣除）"}
                  {load.missing_estimate_task_count > 0
                    ? `，另有 ${load.missing_estimate_task_count} 个任务缺预估未计入`
                    : ""}
                  。
                </p>
              </div>
              {!readOnly && isSprint ? (
                <button type="button" className="btn btn-quiet btn-small" onClick={() => navigate("/settings")}>
                  调整标准
                </button>
              ) : null}
            </div>
            {load.people.length > 0 ? (
              <div className="sprint-load-list">
                {load.people.map((person) => {
                  const statusLabel =
                    person.status === "over"
                      ? "超出容量"
                      : person.status === "near"
                        ? "接近满载"
                        : person.status === "no_tasks"
                          ? "暂无叶子任务"
                          : "正常";
                  const editable = isSprint && !readOnly && person.id !== "unassigned";
                  const draft = leaveDrafts[person.id];
                  const leaveInputValue =
                    draft !== undefined ? draft : String(person.leave_hours ?? 0);
                  return (
                    <article
                      key={person.id}
                      className={cn("sprint-load-card", `load-${person.status}`)}
                      data-testid={`${isSprint ? "sprint" : "quarter"}-load-${person.id}`}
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
                          任务 {person.task_count}
                          {isSprint ? ` · 故事 ${person.story_count}` : ""}
                        </span>
                        {person.leave_hours > 0 ? (
                          <span className="load-leave">请假 {formatHours(person.leave_hours)}h</span>
                        ) : null}
                        {person.missing_estimate_tasks > 0 ? (
                          <span className="load-missing">{person.missing_estimate_tasks} 个任务未估</span>
                        ) : null}
                      </div>
                      {editable ? (
                        <label className="sprint-leave-field">
                          <span>请假工时</span>
                          <input
                            type="number"
                            min={0}
                            step={0.5}
                            inputMode="decimal"
                            data-testid={`leave-input-${person.id}`}
                            value={leaveInputValue}
                            disabled={savingLeave === person.id}
                            onChange={(event) =>
                              setLeaveDrafts((prev) => ({ ...prev, [person.id]: event.target.value }))
                            }
                            onBlur={(event) => void commitLeave(person, event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") (event.target as HTMLInputElement).blur();
                            }}
                          />
                          <span>h</span>
                        </label>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            ) : (
              <div className="sprint-load-empty">
                {isSprint ? "这个 Sprint 还没有归属的成员任务。" : "这个季度还没有成员任务。"}
              </div>
            )}
          </section>
        );
      })()}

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
                {displayPeople.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name} · {person.count}
                  </option>
                ))}
              </select>
              <ChevronDown size={14} aria-hidden="true" className="select-chevron" />
            </div>
            {activeTeam ? (
              <div
                className="filter-select board-scope-pill"
                data-testid="board-scope-pill"
                title={`团队配置项目：${activeTeam.projects.map((project) => project.name).join("、") || "尚未配置"}`}
              >
                <LayoutGrid size={16} aria-hidden="true" />
                <span>团队 · {activeTeam.name}</span>
              </div>
            ) : (
              <div className="filter-select">
                <ListTree size={16} aria-hidden="true" />
                <label htmlFor="project-filter" className="sr-only">
                  按项目筛选
                </label>
                <select
                  id="project-filter"
                  data-testid="project-filter"
                  value={routeProjectKey ? scopedProject?.id ?? "" : projectFilter}
                  onChange={(event) => setProjectFilter(event.target.value)}
                  disabled={Boolean(routeProjectKey)}
                >
                  <option value="all">全部项目</option>
                  {displayProjects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name} · {project.count}
                    </option>
                  ))}
                </select>
                <ChevronDown size={14} aria-hidden="true" className="select-chevron" />
              </div>
            )}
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
            {hasLocalFilters ? (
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
          {hasLocalFilters ? (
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
          <h2>{scope.start ? "这个周期还没有产品需求追溯树" : "还没有可用的 Sprint 窗口"}</h2>
          {scope.start ? (
            <p>
              追溯检查只从产品需求根节点开始展示。
              {directExcludedSummary
                ? `另有 ${directExcludedSummary} 未接入产品需求链，未在本页展开。`
                : "当前周期内没有与产品需求追溯链相交的工作项。"}
              可以尝试切换其他周期，或者刷新数据获取 PingCode 的最新排期。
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
            ) : canRefresh ? (
              <button type="button" className="btn btn-primary" onClick={handleSync} disabled={syncing}>
                <RefreshCw size={16} aria-hidden="true" />
                刷新数据
              </button>
            ) : null}
            {!readOnly ? (
              <button type="button" className="btn btn-secondary" onClick={() => navigate("/settings")}>
                检查数据源设置
              </button>
            ) : null}
          </div>
        </div>
      ) : routeProjectKey && filtered.requirements.length === 0 ? (
        <div className="state-card empty-state" data-testid="board-scoped-empty">
          <span className="state-icon">
            <ListTree size={26} aria-hidden="true" />
          </span>
          <span className="eyebrow">NO REQUIREMENT ROOT</span>
          <h2>{scopeDisplayName || "当前范围"} 在当前周期还没有产品需求追溯树</h2>
          <p>
            {workspaceHasRequirementRoots
              ? deliveryChainHint(currentBoard.delivery_mode)
              : "当前工作区没有可用的产品需求根节点：请 Scrum Master 在数据源中确认选择了包含产品需求的产品并重新保存、同步，同时检查产品需求与特性的 PingCode 原生关联。"}
            当前项目内还有 {filtered.unlinkedStories.length} 条未接入产品需求的故事，可在完整追溯检查中处理。
          </p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={() => navigate("/board")}>
              查看全部追溯树
            </button>
            {readOnly ? (
              <button type="button" className="btn btn-secondary" onClick={() => navigate("/")}>
                Scrum Master 登录
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => navigate(manageDeliveryPath(currentBoard.delivery_mode))}
              >
                {currentBoard.delivery_mode === "local" ? "管理本地交付关联" : "调整交付关系来源"}
              </button>
            )}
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

          {directExcludedSummary ? (
            <div className="board-scope-note" role="note" data-testid="board-omitted-note">
              <CircleAlert size={15} aria-hidden="true" />
              <span>
                追溯检查只展示从产品需求根节点出发的树。另有 {directExcludedSummary}
                未接入产品需求链，未在本页展开；请补齐 PingCode 的产品需求 ↔ 特性原生关联，以及特性 → 用户故事的
                {deliveryModeSourceLabel(currentBoard.delivery_mode)}。
              </span>
              {!readOnly ? (
                <button
                  type="button"
                  className="btn btn-quiet btn-small"
                  onClick={() => navigate(manageDeliveryPath(currentBoard.delivery_mode))}
                >
                  {currentBoard.delivery_mode === "local" ? "管理本地交付关联" : "调整交付关系来源"}
                </button>
              ) : null}
            </div>
          ) : null}
          <div className="board-footnote">
            <span>
              <CalendarDays size={14} aria-hidden="true" />
              日期按 {currentBoard.timezone} 自然日比较
            </span>
            <span>
              <Link2 size={14} aria-hidden="true" />
              特性 → 用户故事来自{deliveryModeSourceLabel(currentBoard.delivery_mode)}；产品需求 ↔
              特性、工单 ↔ 产品需求来自 PingCode 原生关联
            </span>
          </div>
        </>
      )}

        <NodeInspector
          node={selectedNode}
          onClose={() => setSelectedNode(null)}
          onManageLinks={readOnly ? undefined : handleManageLinks}
        />
    </div>
  );
}
