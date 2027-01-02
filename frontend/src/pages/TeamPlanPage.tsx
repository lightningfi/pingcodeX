import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  CalendarDays,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  Eye,
  EyeOff,
  FilterX,
  Inbox,
  Link2,
  RefreshCw,
  Repeat2,
  Rows3,
  Search,
  UsersRound,
  UserRoundSearch,
  X,
} from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { NodeInspector } from "../components/NodeInspector";
import { useRefreshSync } from "../components/RefreshSync";
import type {
  BoardResponse,
  Issue,
  PlanNode,
  SessionInfo,
  ViewKind,
} from "../types";
import {
  avatarTone,
  cn,
  formatHours,
  formatRange,
  formatSyncTime,
  initials,
  isPeriodActive,
  nextQuarterIdFromDay,
  ROLE_SHORT,
  shortCycleDate,
} from "../utils";

interface TeamPlanPageProps {
  session: SessionInfo;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  dataRevision?: number;
  developerMode?: boolean;
  readOnly?: boolean;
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

function sprintRecords(board: BoardResponse): TimelineRecord[] {
  const sprintIds = new Set(board.scope.sprint_ids);
  if (sprintIds.size === 0) return [];
  return flattenWorkitems(board).filter((record) => inSprint(record.node, sprintIds));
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

function writeUrl(view: ViewKind, period: string, person: string, fallbackPath = "/team"): void {
  const url = new URL(window.location.href);
  // A team share deep link (/team/<团队名>, /board/<团队名>, /whiteboard/<团队名>)
  // must keep its path: rewriting it to /team would drop the team key, so a
  // refresh (or the realtime socket) would silently fall back to the global
  // shared workspace instead of the team that was shared.
  const deepLink = /^\/(team|board|whiteboard)\/[^/]+$/.test(window.location.pathname);
  url.pathname = deepLink ? window.location.pathname : fallbackPath;
  url.searchParams.set("view", view);
  if (period) url.searchParams.set("period", period);
  else url.searchParams.delete("period");
  if (person && person !== "all") url.searchParams.set("person", person);
  else url.searchParams.delete("person");
  window.history.replaceState(null, "", url);
}

// ---------------------------------------------------------------- team view --
// A product requirement is shown in the team view only when every descendant
// work item is inside the selected quarter and none of them has an error.
// Warnings are allowed (and stay visible); the old "周期外" concept uses
// in_cycle (date overlap), matching the quarter board.

const MEMBER_COLOR_PALETTE = [
  "#c46a2f",
  "#8c5ea8",
  "#b54e78",
  "#2b7f86",
  "#7b8a2a",
  "#3f6fa3",
  "#a65a42",
  "#5f7f3f",
  "#9a6c1f",
  "#6b5db0",
  "#2f8c6b",
  "#8a6a5c",
];
const UNASSIGNED_MEMBER_COLOR = "#7d8580";

function stableMemberHash(value: string): number {
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) >>> 0;
  }
  return hash;
}

function buildMemberColors(people: { id: string; name: string }[]): Map<string, string> {
  const colors = new Map<string, string>();
  const used = new Set<number>();
  for (const person of [...people].sort((left, right) => left.id.localeCompare(right.id))) {
    let colorIndex = stableMemberHash(person.id) % MEMBER_COLOR_PALETTE.length;
    while (used.has(colorIndex)) colorIndex = (colorIndex + 1) % MEMBER_COLOR_PALETTE.length;
    used.add(colorIndex);
    colors.set(person.id, MEMBER_COLOR_PALETTE[colorIndex]);
  }
  return colors;
}

function personalColor(memberId: string | null | undefined, colors: Map<string, string>): string {
  if (!memberId) return UNASSIGNED_MEMBER_COLOR;
  return (
    colors.get(memberId) ||
    MEMBER_COLOR_PALETTE[stableMemberHash(memberId) % MEMBER_COLOR_PALETTE.length]
  );
}

interface TeamRootAnalysis {
  root: PlanNode;
  eligible: boolean;
  reasons: string[];
  errorCount: number;
  warningCount: number;
  outsideCount: number;
  featureCount: number;
  derivedStart: string | null;
  derivedDue: string | null;
}

interface TeamDisplayEntry {
  node: PlanNode;
  depth: number;
  matches: boolean;
  children: TeamDisplayEntry[];
}

function collectSubtree(node: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [];
  const visit = (current: PlanNode) => {
    nodes.push(current);
    for (const child of current.children) visit(child);
  };
  visit(node);
  return nodes;
}

function summarizeErrorTitles(errors: Issue[]): string {
  const counts = new Map<string, number>();
  for (const issue of errors) counts.set(issue.title, (counts.get(issue.title) || 0) + 1);
  const ordered = [...counts.entries()].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0], "zh-CN"),
  );
  const parts = ordered
    .slice(0, 3)
    .map(([title, count]) => (count > 1 ? `${title} ×${count}` : title));
  const extra = ordered.length > 3 ? ` 等 ${ordered.length} 类` : "";
  return parts.join("、") + extra;
}

function analyzeTeamRoot(root: PlanNode): TeamRootAnalysis {
  const allNodes = collectSubtree(root);
  const descendants = allNodes.slice(1);
  const features = allNodes.filter((node) => node.role === "feature");
  const errors = descendants.flatMap((node) =>
    node.issues.filter((issue) => issue.severity === "error"),
  );
  const warnings = descendants.flatMap((node) =>
    node.issues.filter((issue) => issue.severity === "warning"),
  );
  const outside = descendants.filter((node) => !node.in_cycle);
  const datedFeatures = features.filter(
    (feature) =>
      parseDay(feature.start) !== null && parseDay(feature.due) !== null,
  );
  const starts = datedFeatures
    .map((feature) => feature.start)
    .filter((value): value is string => Boolean(value))
    .sort();
  const dues = datedFeatures
    .map((feature) => feature.due)
    .filter((value): value is string => Boolean(value))
    .sort();
  const reasons: string[] = [];
  if (features.length === 0) reasons.push("尚未关联任何 RND 特性");
  if (errors.length > 0) {
    reasons.push(`存在 ${errors.length} 个错误：${summarizeErrorTitles(errors)}`);
  }
  if (outside.length > 0) {
    const keys = outside.slice(0, 3).map((node) => node.key).join("、");
    reasons.push(
      `${outside.length} 个子项不在所选季度：${keys}${outside.length > 3 ? " 等" : ""}`,
    );
  }
  return {
    root,
    eligible: reasons.length === 0,
    reasons,
    errorCount: errors.length,
    warningCount: warnings.length,
    outsideCount: outside.length,
    featureCount: features.length,
    derivedStart: starts[0] || null,
    derivedDue: dues[dues.length - 1] || null,
  };
}

function geometryForRange(
  startValue: string | null | undefined,
  dueValue: string | null | undefined,
  windowStart: number | null,
  windowEnd: number | null,
): { left: number; width: number } | null {
  if (windowStart === null || windowEnd === null) return null;
  const startMs = parseDay(startValue);
  const dueMs = parseDay(dueValue);
  if (startMs === null || dueMs === null) return null;
  const totalDays = dayDiff(windowEnd, windowStart) + 1;
  const visibleStart = Math.max(Math.min(startMs, dueMs), windowStart);
  const visibleEnd = Math.min(Math.max(startMs, dueMs), windowEnd);
  if (visibleStart > visibleEnd) return null;
  return {
    left: (dayDiff(visibleStart, windowStart) / totalDays) * 100,
    width: ((dayDiff(visibleEnd, visibleStart) + 1) / totalDays) * 100,
  };
}

function TeamQuarterBoard({
  board,
  onOpenNode,
  onJumpToTrace,
}: {
  board: BoardResponse;
  onOpenNode: (node: PlanNode) => void;
  onJumpToTrace: (rootId: string) => void;
}) {
  const [focusMember, setFocusMember] = useState<string | null>(null);
  const [hiddenMembers, setHiddenMembers] = useState<Set<string>>(new Set());
  useEffect(() => {
    setFocusMember(null);
    setHiddenMembers(new Set());
  }, [board.scope.period_id]);

  const windowStart = parseDay(board.scope.start);
  const windowEnd = parseDay(board.scope.end);
  const columns = useMemo(
    () =>
      windowStart === null || windowEnd === null
        ? []
        : buildColumns("quarter", windowStart, windowEnd),
    [windowEnd, windowStart],
  );
  const memberColors = useMemo(() => buildMemberColors(board.people), [board.people]);
  const analyses = useMemo(
    () =>
      board.requirements
        .map(analyzeTeamRoot)
        .sort((left, right) =>
          (left.derivedStart || "9999").localeCompare(right.derivedStart || "9999") ||
          left.root.key.localeCompare(right.root.key, "zh-CN"),
        ),
    [board.requirements],
  );
  const eligible = analyses.filter((analysis) => analysis.eligible);
  const hidden = analyses.filter((analysis) => !analysis.eligible);
  const analysisByRoot = useMemo(
    () => new Map(analyses.map((analysis) => [analysis.root.id, analysis])),
    [analyses],
  );

  const memberMap = useMemo(() => {
    const members = new Map<string, string>();
    let hasUnassigned = false;
    for (const analysis of eligible) {
      for (const node of collectSubtree(analysis.root)) {
        if (node.role === "requirement") continue;
        if (node.assignee) members.set(node.assignee.id, node.assignee.name);
        else hasUnassigned = true;
      }
    }
    const ordered = [...members.entries()].sort((left, right) =>
      left[1].localeCompare(right[1], "zh-CN"),
    );
    return { ordered, hasUnassigned };
  }, [eligible]);

  const filtersActive = focusMember !== null || hiddenMembers.size > 0;
  const memberVisible = (node: PlanNode): boolean => {
    const memberId = node.assignee?.id || "unassigned";
    if (focusMember !== null) return memberId === focusMember;
    return !hiddenMembers.has(memberId);
  };
  const toggleFocus = (memberId: string) => {
    setFocusMember((current) => (current === memberId ? null : memberId));
    setHiddenMembers((current) => {
      if (!current.has(memberId)) return current;
      const next = new Set(current);
      next.delete(memberId);
      return next;
    });
  };
  const toggleHidden = (memberId: string) => {
    setHiddenMembers((current) => {
      const next = new Set(current);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
    setFocusMember((current) => (current === memberId ? null : current));
  };
  const showAllMembers = () => {
    setFocusMember(null);
    setHiddenMembers(new Set());
  };

  const filterEntry = (
    node: PlanNode,
    depth: number,
    isRequirementRoot: boolean,
  ): TeamDisplayEntry | null => {
    const matches = isRequirementRoot ? true : memberVisible(node);
    const children: TeamDisplayEntry[] = [];
    for (const child of node.children) {
      const filtered = filterEntry(child, depth + 1, false);
      if (filtered) children.push(filtered);
    }
    if (!isRequirementRoot && !matches && children.length === 0) return null;
    return { node, depth, matches, children };
  };
  const flattenEntries = (entry: TeamDisplayEntry, target: TeamDisplayEntry[]) => {
    target.push(entry);
    for (const child of entry.children) flattenEntries(child, target);
  };

  const visibleGroups: { analysis: TeamRootAnalysis; entry: TeamDisplayEntry }[] = [];
  for (const analysis of eligible) {
    const entry = filterEntry(analysis.root, 0, true);
    if (entry && (!filtersActive || entry.children.length > 0)) {
      visibleGroups.push({ analysis, entry });
    }
  }
  const visibleRows: TeamDisplayEntry[] = [];
  for (const group of visibleGroups) flattenEntries(group.entry, visibleRows);

  const focusName =
    focusMember === null
      ? ""
      : focusMember === "unassigned"
        ? "未分配"
        : memberMap.ordered.find(([id]) => id === focusMember)?.[1] || "所选成员";
  const hiddenNames = [...hiddenMembers].map((id) =>
    id === "unassigned"
      ? "未分配"
      : memberMap.ordered.find(([memberId]) => memberId === id)?.[1] || id,
  );
  const filterSummary = focusMember
    ? `仅看：${focusName}`
    : hiddenMembers.size > 0
      ? `已屏蔽：${hiddenNames.join("、")}`
      : "当前显示全部成员的工作项";

  const membersForChips: { id: string; name: string }[] = memberMap.ordered.map(([id, name]) => ({
    id,
    name,
  }));
  if (memberMap.hasUnassigned) membersForChips.push({ id: "unassigned", name: "未分配" });

  const renderRow = (entry: TeamDisplayEntry) => {
    const { node, depth, matches } = entry;
    const isRequirement = node.role === "requirement";
    const owner = node.assignee;
    const ownerColor = personalColor(owner?.id, memberColors);
    const warningIssues = node.issues.filter((issue) => issue.severity === "warning");
    const errorIssues = node.issues.filter((issue) => issue.severity === "error");
    const allIssues = [...errorIssues, ...warningIssues];
    const visibleIssues = allIssues.slice(0, 2);
    const extraIssues = allIssues.length - visibleIssues.length;
    const rootAnalysis = analysisByRoot.get(node.id);
    const displayStart = isRequirement ? rootAnalysis?.derivedStart : node.start;
    const displayDue = isRequirement ? rootAnalysis?.derivedDue : node.due;
    const geometry = matches
      ? geometryForRange(displayStart, displayDue, windowStart, windowEnd)
      : null;
    const showBarLabel = geometry !== null && geometry.width >= 7;
    const barClass = isRequirement
      ? "bar-requirement"
      : node.role === "feature"
        ? "bar-feature"
        : node.role === "story"
          ? "bar-story"
          : "bar-personal";
    const isContext = !matches;
    const primaryError = errorIssues.length > 0;
    const rollup = node.rollup || null;
    let rollupStatus = "";
    if (rollup) {
      rollupStatus =
        rollup.status === "over"
          ? rollup.delta_hours !== null
            ? `超出 ${formatHours(rollup.delta_hours)}h`
            : "超出父项"
          : rollup.status === "under"
            ? "低于阈值提醒"
            : rollup.status === "ok"
              ? "已闭环"
              : "无法核算";
    }
    return (
      <div
        key={`${node.role}-${node.id}-${depth}-${node.key}`}
        className={cn(
          "timeline-row",
          "teamplan-row",
          `teamentry-${node.role}`,
          depth === 0 && "teamentry-root",
          primaryError && "row-has-error",
          !primaryError && warningIssues.length > 0 && "row-has-warning",
          isContext && "team-filter-context",
        )}
        data-testid={`team-row-${node.key}`}
        data-role={node.role}
        data-depth={depth}
        role="button"
        tabIndex={0}
        title={`${node.key} ${node.title}${allIssues.length ? ` · ${issueSummary(allIssues)}` : ""}`}
        onClick={() => onOpenNode(node)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            onOpenNode(node);
          }
        }}
      >
        <div
          className="timeline-info teamplan-info"
          style={{ paddingLeft: 14 + depth * 18 }}
        >
          <span className="teamplan-stripe" style={{ background: ownerColor }} aria-hidden="true" />
          <span className={`role-tag role-${node.role}`}>{ROLE_SHORT[node.role]}</span>
          <div className="team-item-copy">
            <div className="team-item-title-line">
              <span className="work-key">{node.key}</span>
              <span className="team-item-title">{node.title}</span>
            </div>
            <div className="team-item-meta">
              {owner ? (
                <span className="teamplan-owner">
                  <span className="avatar avatar-xs" style={{ background: ownerColor, color: "#fff" }}>
                    {initials(owner.name)}
                  </span>
                  {owner.name}
                </span>
              ) : (
                <span className="missing-inline">
                  <UserRoundSearch size={12} aria-hidden="true" />
                  未分配
                </span>
              )}
              <span>{formatRange(displayStart, displayDue)}</span>
              {isRequirement ? (
                <span
                  className="teamplan-derived"
                  title="团队视图中产品需求的开始时间取所属 RND 特性最早开始日，完成时间取最晚完成日"
                >
                  派生：RND 最早开始 → 最晚完成
                </span>
              ) : null}
              {visibleIssues.map((issue) => (
                <span
                  key={issue.id}
                  className={cn(
                    "issue-chip",
                    "is-compact",
                    `issue-${issue.severity}`,
                    `category-${issue.category}`,
                  )}
                  title={issue.message}
                >
                  {issue.severity === "error" ? (
                    <CircleAlert size={12} aria-hidden="true" />
                  ) : (
                    <Clock3 size={12} aria-hidden="true" />
                  )}
                  <span>{issue.title}</span>
                </span>
              ))}
              {extraIssues > 0 ? <span className="more-issues">+{extraIssues}</span> : null}
            </div>
            {rollup ? (
              <div
                className={cn("rollup-line", `rollup-${rollup.status}`)}
                data-testid={`team-rollup-${node.key}`}
              >
                <span>
                  拆分闭环：{rollup.child_role === "story" ? "故事" : "任务"}合计{" "}
                  {formatHours(rollup.child_estimate_hours)}h /{" "}
                  {node.role === "feature" ? "特性" : "故事"}预估{" "}
                  {rollup.parent_estimate_hours === null
                    ? "—"
                    : `${formatHours(rollup.parent_estimate_hours)}h`}
                  {rollup.missing_estimate_count > 0
                    ? ` · ${rollup.missing_estimate_count} 项未估`
                    : ""}
                </span>
                <strong>{rollupStatus}</strong>
              </div>
            ) : null}
          </div>
        </div>
        <div
          className="timeline-track"
          style={{ "--team-cols": Math.max(columns.length, 1) } as React.CSSProperties}
        >
          {geometry ? (
            <span
              className={cn("timeline-bar", barClass)}
              data-testid={`teamplan-bar-${node.key}`}
              style={
                barClass === "bar-personal"
                  ? { left: `${geometry.left}%`, width: `${geometry.width}%`, background: ownerColor }
                  : { left: `${geometry.left}%`, width: `${geometry.width}%` }
              }
            >
              {showBarLabel ? <span>{node.key}</span> : null}
            </span>
          ) : isContext ? (
            <span className="team-context-marker">成员筛选上下文 · 不显示此条</span>
          ) : (
            <span className="timeline-offrange">未排期</span>
          )}
        </div>
      </div>
    );
  };

  return (
    <div data-testid="team-quarter-view" className="team-quarter-view">
      {eligible.length > 0 ? (
        <div className="team-members-panel card" data-testid="team-member-bar">
          <div className="team-members-head">
            <span className="team-members-title">
              <UsersRound size={15} aria-hidden="true" />
              团队成员
            </span>
            <span className="team-members-hint">
              点姓名只看 TA；点眼睛屏蔽/恢复。筛选只影响工作项条，父级保留为追溯上下文。
            </span>
            <span className="team-members-status" data-testid="team-member-filter-status">{filterSummary}</span>
          </div>
          <div className="team-member-chips" role="group" aria-label="按团队成员筛选团队视图">
            <button
              type="button"
              className={cn("team-member-all", !filtersActive && "is-active")}
              aria-pressed={!filtersActive}
              data-testid="team-member-show-all"
              onClick={showAllMembers}
            >
              全部显示
            </button>
            {membersForChips.map((member) => {
              const color = personalColor(member.id === "unassigned" ? null : member.id, memberColors);
              const hidden = hiddenMembers.has(member.id);
              const focused = focusMember === member.id;
              return (
                <span
                  key={member.id}
                  className={cn("team-member-chip", focused && "is-focused", hidden && "is-hidden")}
                  style={{ "--member-color": color } as React.CSSProperties}
                >
                  <button
                    type="button"
                    className="team-member-focus-btn"
                    aria-pressed={focused}
                    data-testid={`team-member-focus-${member.id}`}
                    title={focused ? `取消只看 ${member.name}` : `只看 ${member.name} 的工作项`}
                    onClick={() => toggleFocus(member.id)}
                  >
                    <span className="member-color-dot" style={{ background: color }} aria-hidden="true" />
                    {member.name}
                  </button>
                  <button
                    type="button"
                    className="team-member-eye"
                    aria-pressed={hidden}
                    aria-label={hidden ? `恢复显示 ${member.name} 的工作项` : `屏蔽 ${member.name} 的工作项`}
                    data-testid={`team-member-hide-${member.id}`}
                    title={hidden ? `恢复显示 ${member.name}` : `屏蔽 ${member.name}`}
                    onClick={() => toggleHidden(member.id)}
                  >
                    {hidden ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="team-section-heading team-quarter-heading">
        <div>
          <h2>团队视图 · 季度交付计划</h2>
          <p>
            展示前提：该产品需求下所有特性、故事、任务都在所选季度内，且没有错误；提醒不阻止展示。
            产品需求的跨度按所属 RND 特性最早开始 → 最晚完成派生。
          </p>
        </div>
        <div className="team-legend" aria-label="图例">
          <span><i className="legend-dot bar-requirement" />产品需求</span>
          <span><i className="legend-dot bar-feature" />特性</span>
          <span><i className="legend-dot bar-story" />用户故事</span>
          <span><i className="legend-dot bar-personal" />任务 / 个人色</span>
          <span><i className="legend-dot legend-warning" />提醒</span>
        </div>
      </div>

      {eligible.length === 0 ? (
        <div className="state-card empty-state team-empty" data-testid="team-gate-empty">
          <span className="state-icon"><Inbox size={26} aria-hidden="true" /></span>
          <h2>所选季度没有满足展示条件的产品需求</h2>
          <p>需要先让该需求下所有特性、故事、任务都在所选季度内且没有错误。下方列出暂不展示的原因，可跳转到对应追溯检查继续调整。</p>
        </div>
      ) : filtersActive && visibleGroups.length === 0 ? (
        <div className="state-card empty-state team-empty" data-testid="team-member-empty">
          <span className="state-icon"><Inbox size={26} aria-hidden="true" /></span>
          <h2>当前成员筛选下没有可展示的工作项</h2>
          <p>可以点“全部显示”恢复，或切换其他季度。</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={showAllMembers}>全部显示</button>
          </div>
        </div>
      ) : null}

      {visibleGroups.length > 0 ? (
        <>
          <div className="team-timeline-scroll" data-testid="team-view-timeline">
            <div className="team-timeline team-hierarchy">
              <div className="timeline-head">
                <div className="timeline-head-label">
                  <span>产品需求 / 特性 / 用户故事 / 任务</span>
                  <small>默认全部铺开 · {eligible.length} 条满足条件的产品需求</small>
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
              {visibleRows.map((entry) => renderRow(entry))}
            </div>
          </div>
          <div className="team-footnote">
            <span><CalendarDays size={14} aria-hidden="true" />日期按 {board.timezone} 自然日绘制条带</span>
            <span><Link2 size={14} aria-hidden="true" />产品需求跨度由 RND 特性派生；任务条使用个人色</span>
            <span>点击工作项打开详情；成员筛选仅影响工作项条，不改变需求跨度</span>
          </div>
        </>
      ) : null}

      {hidden.length > 0 ? (
        <section className="team-gate-section" data-testid="team-gate-section" aria-label="暂不展示的产品需求">
          <div className="section-heading team-gate-heading">
            <div>
              <h2>暂不展示的产品需求</h2>
              <span className="section-count">{hidden.length} 条</span>
            </div>
            <p>展示门槛：所有子项在所选季度内且没有错误。点击“去追溯检查”会定位到对应需求的追溯分支；调整后回来即可展示。</p>
          </div>
          <div className="team-gate-list">
            {hidden.map((analysis) => {
              const owner = analysis.root.assignee;
              const ownerColor = personalColor(owner?.id, memberColors);
              return (
                <article
                  key={analysis.root.id}
                  className="team-gate-card"
                  data-testid={`team-gate-${analysis.root.key}`}
                >
                  <div className="team-gate-main">
                    <div className="team-gate-title">
                      <span className="role-tag role-requirement">产品需求</span>
                      <span className="work-key">{analysis.root.key}</span>
                      <strong title={analysis.root.title}>{analysis.root.title}</strong>
                      {owner ? (
                        <span className="team-gate-owner">
                          <span
                            className="avatar avatar-xs"
                            style={{ background: ownerColor, color: "#fff" }}
                          >
                            {initials(owner.name)}
                          </span>
                          {owner.name}
                        </span>
                      ) : null}
                    </div>
                    <ul className="team-gate-reasons">
                      {analysis.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                    <div className="team-gate-meta">
                      {analysis.featureCount > 0 ? (
                        <span>
                          RND 特性 {analysis.featureCount} 个
                          {analysis.derivedStart && analysis.derivedDue
                            ? ` · 派生跨度 ${analysis.derivedStart} ～ ${analysis.derivedDue}`
                            : " · 暂无可派生日期"}
                        </span>
                      ) : null}
                      {analysis.warningCount > 0 ? (
                        <span>另有 {analysis.warningCount} 个提醒（不阻止展示）</span>
                      ) : null}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-quiet btn-small team-gate-link"
                    data-testid={`team-gate-link-${analysis.root.key}`}
                    onClick={() => onJumpToTrace(analysis.root.id)}
                  >
                    去追溯检查
                    <span aria-hidden="true">→</span>
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function teamRoleLabel(role: PlanNode["role"]): string {
  if (role === "requirement") return "产品需求";
  if (role === "feature") return "特性";
  if (role === "story") return "用户故事";
  if (role === "task") return "任务";
  return "工作项";
}

function teamNodeTooltip(node: PlanNode): string {
  const lines = [
    `${teamRoleLabel(node.role)} ${node.key} ${node.title}`,
    `负责人：${node.assignee?.name || "未分配"}`,
    `排期：${formatRange(node.start, node.due)}`,
  ];
  if (node.issues.length > 0) {
    lines.push("问题：");
    for (const issue of node.issues) {
      lines.push(
        `${issue.severity === "error" ? "错误" : "提醒"}｜${issue.title}：${issue.message}`,
      );
    }
  } else {
    lines.push("当前节点无错误/提醒");
  }
  lines.push("点击打开详情");
  return lines.join("\n");
}

function formatDaySpan(node: PlanNode): string {
  const start = parseDay(node.start);
  const due = parseDay(node.due);
  if (start === null || due === null) return "";
  return `${dayDiff(due, start) + 1} 天`;
}

function TeamBarAvatar({
  node,
  memberColors,
}: {
  node: PlanNode;
  memberColors: Map<string, string>;
}) {
  const owner = node.assignee;
  const color = personalColor(owner?.id, memberColors);
  const isPersonalBar = node.role === "task";
  return (
    <span
      className="team-bar-avatar"
      style={{
        background: isPersonalBar ? "#fffefa" : owner ? color : "#8b938c",
        color: isPersonalBar ? (owner ? color : "#6f766f") : "#fff",
      }}
      title={owner ? `负责人：${owner.name}` : "未分配负责人"}
      data-testid={`team-bar-avatar-${node.key}`}
      aria-hidden="true"
    >
      {owner ? initials(owner.name) : "?"}
    </span>
  );
}

function TeamBarDetail({
  node,
  parent,
  depth,
  memberColors,
  onOpenNode,
}: {
  node: PlanNode;
  parent: PlanNode | null;
  depth: number;
  memberColors: Map<string, string>;
  onOpenNode: (node: PlanNode) => void;
}) {
  const owner = node.assignee;
  const ownerColor = personalColor(owner?.id, memberColors);
  const span = formatDaySpan(node);
  const roleLabel = teamRoleLabel(node.role);
  const flat = collectSubtree(node).slice(1);
  const counts = {
    feature: flat.filter((child) => child.role === "feature").length,
    story: flat.filter((child) => child.role === "story").length,
    task: flat.filter((child) => child.role === "task").length,
  };
  const childrenSummary = [
    counts.feature > 0 ? `${counts.feature} 特性` : "",
    counts.story > 0 ? `${counts.story} 故事` : "",
    counts.task > 0 ? `${counts.task} 任务` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className={cn("team-bar-detail", depth >= 0 && `team-bar-detail-d${depth}`)}
      data-testid={`team-detail-${node.key}`}
    >
      <dl className="team-bar-detail-grid">
        <div>
          <dt>类型</dt>
          <dd>{roleLabel}</dd>
        </div>
        <div>
          <dt>负责人</dt>
          <dd>
            {owner ? (
              <span className="teamplan-owner">
                <span
                  className="avatar avatar-xs"
                  style={{ background: ownerColor, color: "#fff" }}
                >
                  {initials(owner.name)}
                </span>
                {owner.name}
              </span>
            ) : (
              <span className="missing-inline">未分配</span>
            )}
          </dd>
        </div>
        <div>
          <dt>排期</dt>
          <dd>
            {formatRange(node.start, node.due)}
            {span ? ` · ${span}` : ""}
          </dd>
        </div>
        <div>
          <dt>状态</dt>
          <dd>{node.state?.name || "—"}</dd>
        </div>
        <div>
          <dt>预估工时</dt>
          <dd>{formatHours(node.estimate_hours)}</dd>
        </div>
        <div>
          <dt>Sprint</dt>
          <dd>{node.sprint?.name || "—"}</dd>
        </div>
        <div>
          <dt>所属父项</dt>
          <dd>{parent ? `${parent.key} ${parent.title}` : "追溯根节点"}</dd>
        </div>
        {childrenSummary ? (
          <div>
            <dt>子项</dt>
            <dd>{childrenSummary}</dd>
          </div>
        ) : null}
      </dl>
      {node.issues.length > 0 ? (
        <ul className="team-bar-detail-issues">
          {node.issues.map((issue) => (
            <li key={issue.id} className={cn("team-detail-issue", `is-${issue.severity}`)}>
              <span className="team-detail-issue-tag">
                {issue.severity === "error" ? "错误" : issue.severity === "warning" ? "提醒" : "提示"}
              </span>
              <strong>{issue.title}</strong>
              <span className="team-detail-issue-msg">{issue.message}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="team-detail-clean">当前节点没有错误或提醒。</p>
      )}
      <div className="team-bar-detail-actions">
        <button type="button" className="btn btn-quiet btn-small" onClick={() => onOpenNode(node)}>
          打开详情抽屉
        </button>
        {node.html_url ? (
          <a
            className="btn btn-quiet btn-small"
            href={node.html_url}
            target="_blank"
            rel="noreferrer"
          >
            在 PingCode 打开
          </a>
        ) : null}
      </div>
    </div>
  );
}

function barGeometryForItem(
  node: PlanNode,
  windowStart: number | null,
  windowEnd: number | null,
): { left: number; width: number } | null {
  const direct = geometryForRange(node.start, node.due, windowStart, windowEnd);
  if (direct) return direct;
  // 只有单边日期时画一个最小宽度的时间点，避免该条在时间轴上消失。
  const single = node.start || node.due;
  const point = parseDay(single);
  if (point === null || windowStart === null || windowEnd === null) return null;
  if (point < windowStart || point > windowEnd) return null;
  const totalDays = dayDiff(windowEnd, windowStart) + 1;
  return {
    left: (dayDiff(point, windowStart) / totalDays) * 100,
    width: Math.max((1 / totalDays) * 100, 0.35),
  };
}

function TeamQuarterOverview({
  board,
  onOpenNode,
  onJumpToTrace,
}: {
  board: BoardResponse;
  onOpenNode: (node: PlanNode) => void;
  onJumpToTrace: (rootId: string) => void;
}) {
  const [focusMember, setFocusMember] = useState<string | null>(null);
  const [hiddenMembers, setHiddenMembers] = useState<Set<string>>(new Set());
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  useEffect(() => {
    setFocusMember(null);
    setHiddenMembers(new Set());
  }, [board.scope.period_id]);
  useEffect(() => {
    setExpandedRows(new Set());
    setCollapsedGroups(new Set());
  }, [board.scope.period_id]);

  const quarterStart = parseDay(board.scope.start);
  const quarterEnd = parseDay(board.scope.end);
  const memberColors = useMemo(() => buildMemberColors(board.people), [board.people]);
  const analyses = useMemo(
    () =>
      board.requirements
        .map(analyzeTeamRoot)
        .sort((left, right) =>
          (left.derivedStart || "9999").localeCompare(right.derivedStart || "9999") ||
          left.root.key.localeCompare(right.root.key, "zh-CN"),
        ),
    [board.requirements],
  );
  const eligible = analyses.filter((analysis) => analysis.eligible);
  const hidden = analyses.filter((analysis) => !analysis.eligible);
  const analysisByRoot = new Map(analyses.map((analysis) => [analysis.root.id, analysis]));

  // The axis covers the actual spans of eligible requirements. A requirement
  // that overlaps the quarter may start before its first day (e.g. SP5 starts
  // in December) and we do not clip its children at the quarter boundary.
  let scheduleStart = quarterStart;
  let scheduleEnd = quarterEnd;
  for (const analysis of eligible) {
    for (const node of collectSubtree(analysis.root)) {
      const start = parseDay(node.start);
      const due = parseDay(node.due);
      if (start !== null && scheduleStart !== null) scheduleStart = Math.min(scheduleStart, start);
      if (due !== null && scheduleEnd !== null) scheduleEnd = Math.max(scheduleEnd, due);
    }
  }
  const columns =
    scheduleStart === null || scheduleEnd === null
      ? []
      : buildColumns("quarter", scheduleStart, scheduleEnd);
  const totalDays =
    scheduleStart === null || scheduleEnd === null ? 1 : dayDiff(scheduleEnd, scheduleStart) + 1;
  const startPercent = (value: string | null | undefined): number | null => {
    const ms = parseDay(value);
    if (ms === null || scheduleStart === null) return null;
    return Math.min(100, Math.max(0, (dayDiff(ms, scheduleStart) / totalDays) * 100));
  };

  const memberMap = new Map<string, string>();
  let hasUnassigned = false;
  for (const analysis of eligible) {
    for (const node of collectSubtree(analysis.root)) {
      if (node.role === "requirement") continue;
      if (node.assignee) memberMap.set(node.assignee.id, node.assignee.name);
      else hasUnassigned = true;
    }
  }
  const orderedMembers = [...memberMap.entries()].sort((left, right) =>
    left[1].localeCompare(right[1], "zh-CN"),
  );
  const membersForChips: { id: string; name: string }[] = orderedMembers.map(([id, name]) => ({
    id,
    name,
  }));
  if (hasUnassigned) membersForChips.push({ id: "unassigned", name: "未分配" });

  const filtersActive = focusMember !== null || hiddenMembers.size > 0;
  const memberVisible = (node: PlanNode): boolean => {
    const memberId = node.assignee?.id || "unassigned";
    if (focusMember !== null) return memberId === focusMember;
    return !hiddenMembers.has(memberId);
  };
  const toggleFocus = (memberId: string) => {
    setFocusMember((current) => (current === memberId ? null : memberId));
    setHiddenMembers((current) => {
      if (!current.has(memberId)) return current;
      const next = new Set(current);
      next.delete(memberId);
      return next;
    });
  };
  const toggleHidden = (memberId: string) => {
    setHiddenMembers((current) => {
      const next = new Set(current);
      if (next.has(memberId)) next.delete(memberId);
      else next.add(memberId);
      return next;
    });
    setFocusMember((current) => (current === memberId ? null : current));
  };
  const showAllMembers = () => {
    setFocusMember(null);
    setHiddenMembers(new Set());
  };
  const focusName =
    focusMember === null
      ? ""
      : focusMember === "unassigned"
        ? "未分配"
        : memberMap.get(focusMember) || "所选成员";
  const hiddenNames = [...hiddenMembers].map((id) =>
    id === "unassigned" ? "未分配" : memberMap.get(id) || id,
  );
  const filterSummary = focusMember
    ? `仅看：${focusName}`
    : hiddenMembers.size > 0
      ? `已屏蔽：${hiddenNames.join("、")}`
      : "当前显示全部成员的工作项";

  interface TeamBarRow {
    node: PlanNode;
    depth: number;
    parent: PlanNode | null;
    visible: boolean;
  }
  interface TeamGroup {
    analysis: TeamRootAnalysis;
    rows: TeamBarRow[];
    hiddenRows: number;
    featureCount: number;
    storyCount: number;
    taskCount: number;
    warningsCount: number;
    warningsTooltip: string;
  }

  const depthOf = (role: PlanNode["role"]): number => {
    if (role === "feature") return 0;
    if (role === "story") return 1;
    if (role === "task") return 2;
    return 3;
  };

  const toggleExpanded = (nodeId: string) => {
    setExpandedRows((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };
  const toggleGroup = (rootId: string) => {
    setCollapsedGroups((current) => {
      const next = new Set(current);
      if (next.has(rootId)) next.delete(rootId);
      else next.add(rootId);
      return next;
    });
  };

  const groups: TeamGroup[] = [];
  for (const analysis of eligible) {
    const root = analysis.root;
    const rows: TeamBarRow[] = [];
    const walk = (node: PlanNode, parent: PlanNode) => {
      if (node.role === "feature" || node.role === "story" || node.role === "task") {
        rows.push({ node, depth: depthOf(node.role), parent, visible: memberVisible(node) });
      }
      for (const child of node.children) walk(child, node);
    };
    for (const child of root.children) walk(child, root);

    const allNodes = collectSubtree(root);
    const warnings = allNodes.flatMap((node) =>
      node.issues
        .filter((issue) => issue.severity === "warning")
        .map((issue) => `${node.key}｜${issue.title}：${issue.message}`),
    );
    const shown = filtersActive ? rows.filter((row) => row.visible) : rows;
    if (filtersActive && shown.length === 0) continue;
    groups.push({
      analysis,
      rows: shown,
      hiddenRows: rows.length - shown.length,
      featureCount: allNodes.filter((node) => node.role === "feature").length,
      storyCount: allNodes.filter((node) => node.role === "story").length,
      taskCount: allNodes.filter((node) => node.role === "task").length,
      warningsCount: warnings.length,
      warningsTooltip: warnings.join("\n"),
    });
  }

  return (
    <div data-testid="team-quarter-view" className="team-quarter-view">
      {eligible.length > 0 ? (
        <div className="team-members-panel card" data-testid="team-member-bar">
          <div className="team-members-head">
            <span className="team-members-title">
              <UsersRound size={15} aria-hidden="true" />
              团队成员
            </span>
            <span className="team-members-hint">
              点姓名只看 TA；点眼睛屏蔽/恢复。筛选只影响工作项条，需求跨度保持不变。
            </span>
            <span className="team-members-status" data-testid="team-member-filter-status">{filterSummary}</span>
          </div>
          <div className="team-member-chips" role="group" aria-label="按团队成员筛选团队视图">
            <button
              type="button"
              className={cn("team-member-all", !filtersActive && "is-active")}
              aria-pressed={!filtersActive}
              data-testid="team-member-show-all"
              onClick={showAllMembers}
            >
              全部显示
            </button>
            {membersForChips.map((member) => {
              const color = personalColor(member.id === "unassigned" ? null : member.id, memberColors);
              const hiddenMember = hiddenMembers.has(member.id);
              const focused = focusMember === member.id;
              return (
                <span
                  key={member.id}
                  className={cn("team-member-chip", focused && "is-focused", hiddenMember && "is-hidden")}
                  style={{ "--member-color": color } as React.CSSProperties}
                >
                  <button
                    type="button"
                    className="team-member-focus-btn"
                    aria-pressed={focused}
                    data-testid={`team-member-focus-${member.id}`}
                    title={focused ? `取消只看 ${member.name}` : `只看 ${member.name} 的工作项`}
                    onClick={() => toggleFocus(member.id)}
                  >
                    <span className="member-color-dot" style={{ background: color }} aria-hidden="true" />
                    {member.name}
                  </button>
                  <button
                    type="button"
                    className="team-member-eye"
                    aria-pressed={hiddenMember}
                    aria-label={hiddenMember ? `恢复显示 ${member.name} 的工作项` : `屏蔽 ${member.name} 的工作项`}
                    data-testid={`team-member-hide-${member.id}`}
                    title={hiddenMember ? `恢复显示 ${member.name}` : `屏蔽 ${member.name}`}
                    onClick={() => toggleHidden(member.id)}
                  >
                    {hiddenMember ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
                  </button>
                </span>
              );
            })}
          </div>
        </div>
      ) : null}

      <div className="team-section-heading team-quarter-heading">
        <div>
          <h2>团队视图 · 需求排期总览</h2>
          <p>
            逐条排期：产品需求先占一条绿色派生跨度条，其下 RND 特性（青）、用户故事（蓝）、任务（个人色）各占一条横条。
            每条左侧圆形头像＝负责人，条内显示编号与名称；展示门槛：全部子项在所选季度内且零错误（提醒保留）；
            悬停条看负责人、日期与提醒详情，点击条打开详情抽屉，点行末箭头就地展开。
          </p>
        </div>
        <div className="team-legend" aria-label="图例">
          <span><i className="legend-dot bar-requirement" />需求跨度</span>
          <span><i className="legend-dot bar-feature" />特性</span>
          <span><i className="legend-dot bar-story" />用户故事</span>
          <span><i className="legend-dot bar-personal" />任务（个人色）</span>
          <span><i className="legend-dot legend-warning-ring" />提醒标记</span>
        </div>
      </div>

      {eligible.length === 0 ? (
        <div className="state-card empty-state team-empty" data-testid="team-gate-empty">
          <span className="state-icon"><Inbox size={26} aria-hidden="true" /></span>
          <h2>所选季度没有满足展示条件的产品需求</h2>
          <p>需要先让该需求下所有特性、故事、任务都在所选季度内且没有错误。下方列出暂不展示的原因，可跳转到对应追溯检查继续调整。</p>
        </div>
      ) : filtersActive && groups.length === 0 ? (
        <div className="state-card empty-state team-empty" data-testid="team-member-empty">
          <span className="state-icon"><Inbox size={26} aria-hidden="true" /></span>
          <h2>当前成员筛选下没有可展示的工作项</h2>
          <p>可以点“全部显示”恢复，或切换其他季度。</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={showAllMembers}>全部显示</button>
          </div>
        </div>
      ) : null}

      {groups.length > 0 ? (
        <>
          <div className="team-timeline-scroll" data-testid="team-view-timeline">
            <div className="team-timeline team-hierarchy team-bars-timeline">
              <div className="team-bars-caption">
                <span>产品需求排期总览</span>
                <small>
                  {formatRange(board.scope.start, board.scope.end)} 季度 · 时间轴按展示需求实际跨度展开 · 每条显示负责人头像 + 编号与名称，超出条宽自动省略
                </small>
              </div>
              <div className="timeline-head team-bars-head">
                <div
                  className="timeline-axis"
                  style={{ "--team-cols": Math.max(columns.length, 1) } as React.CSSProperties}
                >
                  {columns.map((column) => (
                    <span key={column.key} title={column.title}>{column.label}</span>
                  ))}
                </div>
                <div className="team-bars-gutter" aria-hidden="true" />
              </div>
              {groups.map((group) => {
                const { analysis, rows, featureCount, storyCount, taskCount, warningsCount } = group;
                const root = analysis.root;
                const owner = root.assignee;
                const ownerColor = personalColor(owner?.id, memberColors);
                const groupCollapsed = collapsedGroups.has(root.id);
                const reqExpanded = expandedRows.has(root.id);
                const bandGeometry = geometryForRange(
                  analysis.derivedStart,
                  analysis.derivedDue,
                  scheduleStart,
                  scheduleEnd,
                );
                const bandTitle = [
                  `产品需求 ${root.key} ${root.title}`,
                  `负责人：${owner?.name || "未分配"}`,
                  `派生跨度：${formatRange(analysis.derivedStart, analysis.derivedDue)}（RND 特性最早开始 → 最晚完成）`,
                  `子项：${featureCount} 特性 · ${storyCount} 故事 · ${taskCount} 任务`,
                  warningsCount > 0
                    ? `共有 ${warningsCount} 个提醒（不阻止展示）：\n${group.warningsTooltip}`
                    : "子项没有提醒",
                  "点击条查看需求详情；点右侧箭头就地展开详细信息",
                ].join("\n");
                return (
                  <section
                    key={root.id}
                    className={cn("team-req-group", groupCollapsed && "is-collapsed")}
                    data-testid={`team-overview-${root.key}`}
                    data-overview-requirement={root.key}
                  >
                    <div className="team-bar-row team-bar-row-req">
                      <div
                        className="timeline-track team-bar-track"
                        style={{ "--team-cols": Math.max(columns.length, 1) } as React.CSSProperties}
                      >
                        {bandGeometry ? (
                          <button
                            type="button"
                            className="team-bar team-bar-requirement"
                            style={{ left: `${bandGeometry.left}%`, width: `${bandGeometry.width}%` }}
                            title={bandTitle}
                            data-testid={`team-req-band-${root.key}`}
                            onClick={() => onOpenNode(root)}
                          >
                            <TeamBarAvatar node={root} memberColors={memberColors} />
                            <span className="team-bar-text">
                              <span className="team-bar-key">{root.key}</span>
                              <span className="team-bar-name">{root.title}</span>
                            </span>
                          </button>
                        ) : null}
                      </div>
                      <button
                        type="button"
                        className={cn("team-bar-expand", groupCollapsed && "is-collapsed")}
                        aria-expanded={!groupCollapsed}
                        aria-label={`${groupCollapsed ? "展开" : "收起"}产品需求 ${root.key} 下的全部条目`}
                        title={groupCollapsed ? "展开该需求下的全部条目" : "收起该需求下的全部条目"}
                        data-testid={`team-group-toggle-${root.key}`}
                        onClick={() => toggleGroup(root.id)}
                      >
                        <ChevronDown size={14} aria-hidden="true" />
                      </button>
                    </div>
                    <div className="team-req-meta">
                      {owner ? (
                        <span className="teamplan-owner">
                          <span
                            className="avatar avatar-xs"
                            style={{ background: ownerColor, color: "#fff" }}
                          >
                            {initials(owner.name)}
                          </span>
                          {owner.name}
                        </span>
                      ) : (
                        <span className="missing-inline">未分配</span>
                      )}
                      <span
                        className="team-overview-derived"
                        title="开始=所属 RND 特性最早开始日；完成=最晚完成日"
                      >
                        派生 {formatRange(analysis.derivedStart, analysis.derivedDue)}
                      </span>
                      <span>{featureCount} 特性 · {storyCount} 故事 · {taskCount} 任务</span>
                      <span
                        className={cn("team-overview-warning-chip", warningsCount === 0 && "is-clean")}
                        title={
                          warningsCount > 0
                            ? `${warningsCount} 个提醒：\n${group.warningsTooltip}`
                            : "该需求当前没有提醒"
                        }
                        data-testid={`team-warning-summary-${root.key}`}
                      >
                        {warningsCount > 0 ? (
                          <>
                            <Clock3 size={11} aria-hidden="true" />
                            {warningsCount} 个提醒
                          </>
                        ) : (
                          "无提醒"
                        )}
                      </span>
                      {group.hiddenRows > 0 ? (
                        <span className="team-bars-hidden-note">
                          成员筛选已隐藏 {group.hiddenRows} 行
                        </span>
                      ) : null}
                    </div>
                    {reqExpanded ? (
                      <TeamBarDetail
                        node={root}
                        parent={null}
                        depth={-1}
                        memberColors={memberColors}
                        onOpenNode={onOpenNode}
                      />
                    ) : null}
                    {groupCollapsed ? null : (
                      <>
                        {rows.map((row) => {
                          const node = row.node;
                          const geometry = barGeometryForItem(node, scheduleStart, scheduleEnd);
                          const hasWarning = node.issues.some(
                            (issue) => issue.severity === "warning",
                          );
                          const rowExpanded = expandedRows.has(node.id);
                          const roleTestId =
                            node.role === "feature"
                              ? "team-feature"
                              : node.role === "story"
                                ? "team-story"
                                : "team-task";
                          return (
                            <Fragment key={node.id}>
                              <div
                                className={cn("team-bar-row", `team-bar-row-d${row.depth}`)}
                                data-testid={`team-row-${node.key}`}
                                data-bar-depth={row.depth}
                              >
                                <div
                                  className="timeline-track team-bar-track"
                                  style={
                                    { "--team-cols": Math.max(columns.length, 1) } as React.CSSProperties
                                  }
                                >
                                  {geometry ? (
                                    <button
                                      type="button"
                                      className={cn(
                                        "team-bar",
                                        `team-bar-${node.role}`,
                                        hasWarning && "has-warning",
                                      )}
                                      style={
                                        {
                                          left: `${geometry.left}%`,
                                          width: `${geometry.width}%`,
                                          "--bar-depth": row.depth,
                                          ...(node.role === "task"
                                            ? {
                                                background: personalColor(
                                                  node.assignee?.id,
                                                  memberColors,
                                                ),
                                              }
                                            : null),
                                        } as React.CSSProperties
                                      }
                                      title={teamNodeTooltip(node)}
                                      data-testid={`${roleTestId}-${node.key}`}
                                      onClick={() => onOpenNode(node)}
                                    >
                                      <TeamBarAvatar node={node} memberColors={memberColors} />
                                      <span className="team-bar-text">
                                        <span className="team-bar-key">{node.key}</span>
                                        <span className="team-bar-name">{node.title}</span>
                                      </span>
                                    </button>
                                  ) : (
                                    <span
                                      className="team-bar-unscheduled"
                                      title={teamNodeTooltip(node)}
                                      data-testid={`${roleTestId}-${node.key}`}
                                    >
                                      <TeamBarAvatar node={node} memberColors={memberColors} />
                                      <span className="team-bar-key">{node.key}</span>
                                      <span className="team-bar-name">{node.title}</span>
                                      <em>未排期</em>
                                    </span>
                                  )}
                                </div>
                                <button
                                  type="button"
                                  className={cn("team-bar-expand", rowExpanded && "is-open")}
                                  aria-expanded={rowExpanded}
                                  aria-label={`${rowExpanded ? "收起" : "展开"}${teamRoleLabel(node.role)} ${node.key} 的详细信息`}
                                  title={rowExpanded ? "收起详细信息" : "展开详细信息"}
                                  data-testid={`team-row-expand-${node.key}`}
                                  onClick={() => toggleExpanded(node.id)}
                                >
                                  <ChevronDown size={13} aria-hidden="true" />
                                </button>
                              </div>
                              {rowExpanded ? (
                                <TeamBarDetail
                                  node={node}
                                  parent={row.parent}
                                  depth={row.depth}
                                  memberColors={memberColors}
                                  onOpenNode={onOpenNode}
                                />
                              ) : null}
                            </Fragment>
                          );
                        })}
                      </>
                    )}
                  </section>
                );
              })}
            </div>
          </div>
          <div className="team-footnote">
            <span><CalendarDays size={14} aria-hidden="true" />每个特性 / 故事 / 任务各占一条，条长按排期跨度，时间为自然日</span>
            <span><Link2 size={14} aria-hidden="true" />每条左侧为负责人头像（个人色），后接编号与名称，超出按省略号截断</span>
            <span>点右侧箭头就地展开负责人、排期、问题与追溯信息；点条打开详情抽屉</span>
          </div>
        </>
      ) : null}

      {hidden.length > 0 ? (
        <section className="team-gate-section" data-testid="team-gate-section" aria-label="暂不展示的产品需求">
          <div className="section-heading team-gate-heading">
            <div>
              <h2>暂不展示的产品需求</h2>
              <span className="section-count">{hidden.length} 条</span>
            </div>
            <p>展示门槛：所有子项在所选季度内且没有错误。悬停查看原因摘要；点击“去追溯检查”定位对应需求分支，调整后回来即可展示。</p>
          </div>
          <div className="team-gate-list">
            {hidden.map((analysis) => {
              const owner = analysis.root.assignee;
              const ownerColor = personalColor(owner?.id, memberColors);
              const summary = [
                ...analysis.reasons,
                ...(analysis.warningCount > 0
                  ? [`另有 ${analysis.warningCount} 个提醒（不阻止展示）`]
                  : []),
              ].join("；");
              const tooltip = [
                `产品需求 ${analysis.root.key} ${analysis.root.title}`,
                `负责人：${owner?.name || "未分配"}`,
                analysis.derivedStart && analysis.derivedDue
                  ? `RND 特性派生跨度：${analysis.derivedStart} ～ ${analysis.derivedDue}`
                  : "暂无可派生日期",
                `原因：${summary}`,
                analysis.featureCount > 0 ? `RND 特性 ${analysis.featureCount} 个` : "",
                "点击“去追溯检查”定位到对应需求分支",
              ]
                .filter(Boolean)
                .join("\n");
              return (
                <article
                  key={analysis.root.id}
                  className="team-gate-card team-gate-card-compact"
                  data-testid={`team-gate-${analysis.root.key}`}
                  title={tooltip}
                >
                  <div className="team-gate-main">
                    <div className="team-gate-title">
                      <span className="role-tag role-requirement">产品需求</span>
                      <span className="work-key">{analysis.root.key}</span>
                      <strong title={analysis.root.title}>{analysis.root.title}</strong>
                      {owner ? (
                        <span className="team-gate-owner">
                          <span
                            className="avatar avatar-xs"
                            style={{ background: ownerColor, color: "#fff" }}
                          >
                            {initials(owner.name)}
                          </span>
                          {owner.name}
                        </span>
                      ) : null}
                    </div>
                    <div className="team-gate-summary">{summary}</div>
                  </div>
                  <button
                    type="button"
                    className="btn btn-quiet btn-small team-gate-link"
                    data-testid={`team-gate-link-${analysis.root.key}`}
                    onClick={() => onJumpToTrace(analysis.root.id)}
                  >
                    去追溯检查
                    <span aria-hidden="true">→</span>
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      ) : null}
    </div>
  );
}

export function TeamPlanPage({
  session,
  onSessionExpired,
  dataRevision = 0,
  developerMode = false,
  readOnly = false,
}: TeamPlanPageProps) {
  const navigate = useNavigate();
  const { active: refreshJob, starting: refreshStarting, startRefresh, canRefresh } =
    useRefreshSync();
  const syncing = Boolean(refreshJob) || refreshStarting;
  const initial = useMemo(() => new URLSearchParams(window.location.search), []);
  const [view, setView] = useState<ViewKind>(initial.get("view") === "sprint" ? "sprint" : "quarter");
  const [planMode, setPlanMode] = useState<"team" | "personal">(
    developerMode ? "personal" : "team",
  );
  const [period, setPeriod] = useState(initial.get("period") || "");
  const [person, setPerson] = useState(initial.get("person") || "all");
  const [board, setBoard] = useState<BoardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [searchText, setSearchText] = useState("");
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [collapsedLanes, setCollapsedLanes] = useState<Set<string>>(new Set());
  const [selectedNode, setSelectedNode] = useState<PlanNode | null>(null);
  const requestSeq = useRef(0);
  const personRef = useRef(person);
  personRef.current = person;
  const dataRevisionRef = useRef(dataRevision);

  const load = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setLoadError(null);
    try {
      const response = await api.board(view, period || undefined);
      if (seq !== requestSeq.current) return;
      setBoard(response);
      writeUrl(
        view,
        response.scope.period_id || "",
        personRef.current,
        developerMode ? "/developer" : "/team",
      );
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
  }, [developerMode, onSessionExpired, period, view]);

  useEffect(() => {
    void load();
  }, [load, reloadNonce]);

  useEffect(() => {
    if (dataRevisionRef.current === dataRevision) return;
    dataRevisionRef.current = dataRevision;
    void load();
  }, [dataRevision, load]);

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
  const nextQuarter =
    board && view === "quarter"
      ? board.scope.period_id === nextQuarterIdFromDay(board.today)
      : false;

  const changeView = (nextView: ViewKind) => {
    if (nextView === view) return;
    if (nextView === "quarter" && !developerMode) setPlanMode("team");
    setView(nextView);
    setPeriod("");
    setSearchText("");
    setOnlyIssues(false);
    setCollapsedLanes(new Set());
    setSelectedNode(null);
    writeUrl(nextView, "", person, developerMode ? "/developer" : "/team");
  };

  const changePeriod = (value: string) => {
    setPeriod(value);
    setSearchText("");
    setOnlyIssues(false);
    setCollapsedLanes(new Set());
    writeUrl(view, value, person, developerMode ? "/developer" : "/team");
  };

  const changePerson = (value: string) => {
    setPerson(value);
    setCollapsedLanes(new Set());
    writeUrl(view, board?.scope.period_id || period, value, developerMode ? "/developer" : "/team");
  };

  const clearFilters = () => {
    setPerson("all");
    setSearchText("");
    setOnlyIssues(false);
    setCollapsedLanes(new Set());
    writeUrl(view, board?.scope.period_id || period, "all", developerMode ? "/developer" : "/team");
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
    if (!canRefresh) return;
    await startRefresh();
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
    const canManage = session.authenticated && session.can_manage;
    const unconfigured =
      loadError?.code === "SETTINGS_REQUIRED" || loadError?.code === "TEAM_NOT_CONFIGURED";
    return (
      <div data-testid="team-page" className="team-page">
        <div className="state-card error-state" role="alert">
          <span className="state-icon"><CircleAlert size={26} aria-hidden="true" /></span>
          <h2>{unconfigured && !canManage ? "团队暂不可访问" : "团队计划加载失败"}</h2>
          <p>{loadError?.message || "暂时无法读取团队计划。"}</p>
          <div className="state-actions">
            {unconfigured && canManage ? (
              <button type="button" className="btn btn-primary" onClick={() => navigate("/settings")}>前往数据源设置</button>
            ) : unconfigured ? null : loadError?.code === "SYNC_REQUIRED" && canManage ? (
              <button type="button" className="btn btn-primary" onClick={() => void handleSync()} disabled={syncing}>立即同步数据</button>
            ) : (
              <button type="button" className="btn btn-primary" onClick={() => setReloadNonce((value) => value + 1)}>重新加载</button>
            )}
            {!unconfigured ? (
              <button type="button" className="btn btn-secondary" onClick={() => navigate("/board")}>打开追溯检查</button>
            ) : null}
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
  const teamMode = !developerMode && view === "quarter" && planMode === "team";
  const jumpToTrace = (rootId: string) => {
    const params = new URLSearchParams({ view: "quarter", focus: rootId });
    if (board.scope.period_id) params.set("period", board.scope.period_id);
    navigate(`/board?${params.toString()}`);
  };

  return (
    <div data-testid="team-page" className="team-page">
      <div className="page-head plan-head">
        <div>
          <div className="plan-crumbs">
            <span>{developerMode ? "Developer" : "规划中心"}</span>
            <span>/</span>
            <strong>{developerMode ? "我的计划" : "团队计划"}</strong>
          </div>
          <h1>{developerMode ? "我的任务与排期" : "团队计划"}</h1>
          <p>
            {developerMode
              ? "按成员查看季度与 Sprint 的任务安排、负责人和预估工时；切换成员即可聚焦自己的计划。"
              : "团队视图按产品需求查看 RND 特性、用户故事与任务的季度计划；个人视图按成员泳道查看时间安排。"}
          </p>
        </div>
        <div className="page-actions">
          {!developerMode ? (
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => navigate("/board")}
              data-testid="team-open-check"
            >
              <Rows3 size={16} aria-hidden="true" />
              打开追溯检查
            </button>
          ) : null}
          {canRefresh ? (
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
          ) : null}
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
          {!developerMode && view === "quarter" ? (
            <div className="view-switch plan-mode-switch" role="group" aria-label="Plan 视图">
              <button
                type="button"
                className={cn(planMode === "team" && "is-active")}
                aria-pressed={planMode === "team"}
                data-testid="team-plan-view-team"
                onClick={() => setPlanMode("team")}
              >
                <UsersRound size={15} aria-hidden="true" />
                团队视图
              </button>
              <button
                type="button"
                className={cn(planMode === "personal" && "is-active")}
                aria-pressed={planMode === "personal"}
                data-testid="team-plan-view-personal"
                onClick={() => setPlanMode("personal")}
              >
                <Rows3 size={15} aria-hidden="true" />
                个人视图
              </button>
            </div>
          ) : null}
          <div
            className="period-picker"
            title="默认规则：季度结束前 30 天内选中下一季度，否则选中当前季度；可手动切换"
          >
            <CalendarDays size={17} aria-hidden="true" />
            <label htmlFor="team-period-select" className="sr-only">选择团队计划周期</label>
            <select
              id="team-period-select"
              data-testid="team-period-select"
              value={board.scope.period_id || ""}
              onChange={(event) => changePeriod(event.target.value)}
              disabled={!board.scope.period_id || Boolean(board.team_periods?.locked)}
              title={
                board.team_periods?.locked
                  ? "当前季度 / 迭代由 Scrum Master 设定，成员只能查看该周期"
                  : "默认规则：季度结束前 30 天内选中下一季度，否则选中当前季度；可手动切换"
              }
            >
              {!board.scope.period_id ? <option value="">尚无可用周期</option> : null}
              {periodOptions.map((option) => (
                <option key={option.id} value={option.id}>{option.label}</option>
              ))}
            </select>
            <ChevronDown size={15} aria-hidden="true" className="select-chevron" />
          </div>
          {board.team_periods?.locked ? (
            <span
              className="period-lock-note"
              data-testid="team-period-lock-note"
              title="当前季度 / 迭代由 Scrum Master 设定，成员只能查看该周期"
            >
              团队当前周期
            </span>
          ) : null}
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
                  : isCurrent ? "本季度" : nextQuarter ? "下一季度" : "非当前周期"}
              </span>
            </div>
          ) : null}
          <span className="scope-sync">
            <span className="sync-dot" />
            {formatSyncTime(board.synced_at)}
          </span>
        </div>

        {!teamMode ? (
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
        ) : null}
      </div>

      {teamMode ? (
        <TeamQuarterOverview board={board} onOpenNode={setSelectedNode} onJumpToTrace={jumpToTrace} />
      ) : (
        <>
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
        </>
      )}

      <NodeInspector
        node={selectedNode}
        onClose={() => setSelectedNode(null)}
        onManageLinks={developerMode || readOnly ? undefined : handleManageLinks}
      />
    </div>
  );
}
