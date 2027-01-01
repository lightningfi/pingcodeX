import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Clock3,
  Link2,
  UserX,
} from "lucide-react";
import type { Issue, PlanNode, Role, TicketRef } from "../types";
import {
  avatarTone,
  cn,
  formatHours,
  formatRange,
  formatShortDate,
  initials,
  ROLE_SHORT,
} from "../utils";

interface BranchCardProps {
  root: PlanNode;
  variant: "requirement" | "orphan-feature" | "unlinked-story";
  collapsed: boolean;
  onToggleRoot: () => void;
  collapsedNodes: Set<string>;
  onToggleNode: (id: string) => void;
  onSelect: (node: PlanNode) => void;
  onFilterOwner?: (ownerId: string) => void;
  forceExpanded?: boolean;
  isFiltering?: boolean;
}

function IssueChip({ issue, compact = false }: { issue: Issue; compact?: boolean }) {
  return (
    <span
      className={cn(
        "issue-chip",
        `issue-${issue.severity}`,
        `category-${issue.category}`,
        compact && "is-compact",
      )}
      title={issue.message}
      data-rule={issue.rule}
    >
      {issue.severity === "error" ? (
        <CircleAlert size={compact ? 12 : 13} aria-hidden="true" />
      ) : (
        <Clock3 size={compact ? 12 : 13} aria-hidden="true" />
      )}
      <span>{issue.title}</span>
    </span>
  );
}

function TicketChip({ ticket }: { ticket: TicketRef }) {
  const inner = (
    <>
      <span className="source-ticket-key">{ticket.key}</span>
      <span className="source-ticket-title">{ticket.title}</span>
      {ticket.state?.name ? (
        <span className="source-ticket-state">{ticket.state.name}</span>
      ) : null}
    </>
  );
  const title = [
    `${ticket.key} ${ticket.title}`,
    ticket.company ? `客户：${ticket.company}` : "",
    ticket.submitter ? `提交：${ticket.submitter}` : "",
    ticket.priority ? `优先级：${ticket.priority}` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  if (ticket.html_url) {
    return (
      <a
        className="source-ticket-chip"
        href={ticket.html_url}
        target="_blank"
        rel="noreferrer"
        title={`${title}（在 PingCode 打开）`}
        onClick={(event) => event.stopPropagation()}
      >
        {inner}
      </a>
    );
  }
  return (
    <span className="source-ticket-chip" title={title}>
      {inner}
    </span>
  );
}

function RollupLine({ node }: { node: PlanNode }) {
  const rollup = node.rollup;
  if (!rollup) return null;
  const childLabel = rollup.child_role === "story" ? "故事" : "任务";
  const parentLabel = node.role === "feature" ? "特性" : "故事";
  const parentHours =
    rollup.parent_estimate_hours === null ? "—" : `${formatHours(rollup.parent_estimate_hours)}h`;
  const delta =
    rollup.delta_hours === null
      ? ""
      : rollup.delta_hours > 0
        ? `超出 ${formatHours(rollup.delta_hours)}h`
        : rollup.delta_hours < 0
          ? `低于 ${formatHours(Math.abs(rollup.delta_hours))}h`
          : "相等";
  let statusLabel = "已闭环";
  if (rollup.status === "over") statusLabel = delta || "超出父项";
  else if (rollup.status === "under") statusLabel = `${delta || "低于父项"} · 低于提醒阈值`;
  else if (rollup.status === "incomplete") statusLabel = "无法核算（有子项未估）";
  else if (rollup.status === "unknown") statusLabel = "无法核算（父项未估）";
  const missingText =
    rollup.missing_estimate_count > 0 ? ` · ${rollup.missing_estimate_count} 项未估` : "";
  const ratioText = rollup.ratio_percent === null ? "" : ` · ${rollup.ratio_percent}%`;
  return (
    <div
      className={cn("rollup-line", `rollup-${rollup.status}`)}
      data-testid={`rollup-${node.key}`}
      data-rollup-status={rollup.status}
      title={
        rollup.status === "incomplete"
          ? "直属子项中有未登记预估的项目，无法核对整体工时闭环。"
          : rollup.status === "unknown"
            ? "父项没有有效预估，无法核对整体工时闭环。"
            : `按直属${childLabel}预估合计与父项${parentLabel}预估比较；提醒阈值为父项的 ${rollup.under_threshold_percent}%。`
      }
    >
      <span>
        拆分闭环：{childLabel}合计 {formatHours(rollup.child_estimate_hours)}h / {parentLabel}预估{" "}
        {parentHours}
        {ratioText}
        {missingText}
      </span>
      <strong>{statusLabel}</strong>
    </div>
  );
}

interface TreeRowProps {
  node: PlanNode;
  depth: number;
  collapsedNodes: Set<string>;
  onToggleNode: (id: string) => void;
  onSelect: (node: PlanNode) => void;
  onFilterOwner?: (ownerId: string) => void;
  forceExpanded?: boolean;
}

function TreeRow({
  node,
  depth,
  collapsedNodes,
  onToggleNode,
  onSelect,
  onFilterOwner,
  forceExpanded,
}: TreeRowProps) {
  const hasChildren = node.children.length > 0;
  const collapsed = !forceExpanded && collapsedNodes.has(node.id);
  const visibleIssues = node.issues.slice(0, 2);
  const hiddenCount = node.issues.length - visibleIssues.length;
  const owner = node.assignee;
  const hasError = node.issues.some((issue) => issue.severity === "error");
  const hasWarning = node.issues.some((issue) => issue.severity === "warning");
  const ownerBody = owner ? (
    <span className="owner-inline">
      <span className={`avatar avatar-xs ${avatarTone(owner.id || owner.name)}`}>
        {initials(owner.name)}
      </span>
      <span title={owner.name}>{owner.name}</span>
    </span>
  ) : (
    <span className="missing-inline">
      <UserX size={14} aria-hidden="true" />
      未分配
    </span>
  );
  return (
    <div
      className={cn(
        "tree-row",
        depth === 0 && "is-top-level",
        !node.in_cycle && "is-outside-cycle",
        node.issues.length > 0 && "has-issues",
        hasError && "row-has-error",
        !hasError && hasWarning && "row-has-warning",
      )}
      role="row"
      data-testid={`node-row-${node.id}`}
      data-role={node.role}
      onClick={() => onSelect(node)}
    >
      <div className="cell-work" role="cell">
        <div className="indent-guides" style={{ width: depth * 24 }} aria-hidden="true">
          {Array.from({ length: depth }).map((_, index) => (
            <span key={index} />
          ))}
        </div>
        {hasChildren ? (
          <button
            type="button"
            className={cn("tree-toggle", collapsed && "is-collapsed")}
            aria-label={collapsed ? `展开 ${node.key}` : `收起 ${node.key}`}
            aria-expanded={!collapsed}
            data-testid={`node-toggle-${node.id}`}
            onClick={(event) => {
              event.stopPropagation();
              onToggleNode(node.id);
            }}
          >
            <ChevronDown size={15} aria-hidden="true" />
          </button>
        ) : (
          <span className="tree-leaf-mark" aria-hidden="true" />
        )}
        <span className={`role-tag role-${node.role}`}>{ROLE_SHORT[node.role]}</span>
        <div className="work-copy">
          <div className="work-title-line">
            <span className="work-key">{node.key}</span>
            <span className="work-title" title={node.title}>
              {node.title}
            </span>
            {node.link_kind === "portfolio" ? (
              <span
                className="link-kind-pill link-kind-local"
                title="由当前团队配置的交付关系来源挂载到当前特性（PingCode 关联、子工作项或本地手工关联）"
              >
                <Link2 size={11} aria-hidden="true" />
                交付关联
              </span>
            ) : null}
            {node.link_kind === "idea" ? (
              <span
                className="link-kind-pill link-kind-idea"
                title="通过 PingCode 原生的产品需求 ↔ 工作项关联挂载，可在 PingCode 维护"
              >
                <Link2 size={11} aria-hidden="true" />
                需求关联
              </span>
            ) : null}
            {!node.in_cycle ? (
              node.context_only ? (
                <span
                  className="outside-pill context-pill"
                  title="仅作为追溯上下文展示；该工作项不属于当前 Sprint 承诺"
                >
                  追溯上下文
                </span>
              ) : (
                <span
                  className="outside-pill"
                  title="该工作项本身不在所选周期内，但位于已纳入追溯链的路径中"
                >
                  周期外
                </span>
              )
            ) : null}
          </div>
          {visibleIssues.length > 0 ? (
            <div className="work-issue-line">
              {visibleIssues.map((issue) => (
                <IssueChip key={issue.id} issue={issue} compact />
              ))}
              {hiddenCount > 0 ? <span className="more-issues">+{hiddenCount}</span> : null}
            </div>
          ) : null}
          <RollupLine node={node} />
        </div>
      </div>
      <div className="cell-owner" role="cell">
        {node.issues.length > 0 && onFilterOwner ? (
          <button
            type="button"
            className="owner-quick-trigger"
            data-testid={`quick-owner-${node.id}`}
            title={owner ? `只看 ${owner.name} 负责的问题项` : "只看未分配负责人的问题项"}
            onClick={(event) => {
              event.stopPropagation();
              onFilterOwner(owner?.id || "unassigned");
            }}
          >
            {ownerBody}
          </button>
        ) : (
          ownerBody
        )}
      </div>
      <div
        className={cn("cell-date", !node.start && "is-missing")}
        role="cell"
        title={node.start || "未填写开始日期"}
      >
        {formatShortDate(node.start)}
      </div>
      <div
        className={cn("cell-date", !node.due && "is-missing")}
        role="cell"
        title={node.due || "未填写完成日期"}
      >
        {formatShortDate(node.due)}
      </div>
      <div className="cell-estimate" role="cell">
        {node.estimate_registered ? (
          <span className="estimate-value">{formatHours(node.estimate_hours)} h</span>
        ) : (
          <span className="missing-inline">未登记</span>
        )}
      </div>
      <div className="cell-state" role="cell">
        {node.state?.name ? (
          <span className={`state-pill state-${node.state.type || "unknown"}`}>
            <span className="state-dot" />
            {node.state.name}
          </span>
        ) : (
          <span className="muted-dash">—</span>
        )}
      </div>
      <div className="cell-action" role="cell">
        <button
          type="button"
          className="row-open-btn"
          aria-label={`查看 ${node.key} 详情`}
          onClick={(event) => {
            event.stopPropagation();
            onSelect(node);
          }}
        >
          <ChevronRight size={17} aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}

function TreeNodeRows({
  node,
  depth,
  collapsedNodes,
  onToggleNode,
  onSelect,
  onFilterOwner,
  forceExpanded,
}: {
  node: PlanNode;
  depth: number;
  collapsedNodes: Set<string>;
  onToggleNode: (id: string) => void;
  onSelect: (node: PlanNode) => void;
  onFilterOwner?: (ownerId: string) => void;
  forceExpanded?: boolean;
}) {
  return (
    <>
      <TreeRow
        node={node}
        depth={depth}
        collapsedNodes={collapsedNodes}
        onToggleNode={onToggleNode}
        onSelect={onSelect}
        onFilterOwner={onFilterOwner}
        forceExpanded={forceExpanded}
      />
      {node.children.length > 0 && (forceExpanded || !collapsedNodes.has(node.id))
        ? node.children.map((child) => (
            <TreeNodeRows
              key={`${node.id}-${child.id}`}
              node={child}
              depth={depth + 1}
              collapsedNodes={collapsedNodes}
              onToggleNode={onToggleNode}
              onSelect={onSelect}
              onFilterOwner={onFilterOwner}
              forceExpanded={forceExpanded}
            />
          ))
        : null}
    </>
  );
}

const VARIANT_META = {
  requirement: {
    rootRole: "requirement" as Role,
    badge: "产品需求",
    empty: "这条产品需求尚未关联特性，追溯链在需求层中断。",
    accent: "green",
  },
  "orphan-feature": {
    rootRole: "feature" as Role,
    badge: "特性",
    empty: "这条特性尚未关联任何交付项目的用户故事。",
    accent: "amber",
  },
  "unlinked-story": {
    rootRole: "story" as Role,
    badge: "用户故事",
    empty: "这个用户故事尚未挂接到任何产品特性。",
    accent: "orange",
  },
};

export function BranchCard({
  root,
  variant,
  collapsed,
  onToggleRoot,
  collapsedNodes,
  onToggleNode,
  onSelect,
  onFilterOwner,
  forceExpanded = false,
  isFiltering = false,
}: BranchCardProps) {
  const meta = VARIANT_META[variant];
  const rootIssues = root.issues.slice(0, 3);
  const rootHasError = root.issues.some((issue) => issue.severity === "error");
  const rootHasWarning = root.issues.some((issue) => issue.severity === "warning");
  const owner = root.assignee;
  const estimateLine =
    root.estimate_applicable === false
      ? null
      : root.estimate_registered
        ? `预估 ${formatHours(root.estimate_hours)} h`
        : "未登记预估工时";

  return (
    <article
      className={cn("plan-group", `plan-group-${variant}`, `accent-${meta.accent}`)}
      data-testid={`branch-${root.id}`}
      data-branch-variant={variant}
    >
      <header
        className={cn(
          "plan-group-head",
          rootHasError && "group-has-error",
          !rootHasError && rootHasWarning && "group-has-warning",
        )}
      >
        <button
          type="button"
          className={cn("branch-collapse", collapsed && "is-collapsed")}
          aria-label={collapsed ? `展开 ${root.key} 分支` : `收起 ${root.key} 分支`}
          aria-expanded={!collapsed}
          onClick={onToggleRoot}
        >
          <ChevronDown size={17} aria-hidden="true" />
        </button>
        <div className="plan-group-main">
          <div className="plan-group-eyebrow">
            <span className={`role-tag role-${meta.rootRole} is-strong`}>{meta.badge}</span>
            <span className="plan-group-key">{root.key}</span>
            {root.source_kind === "ship_idea" ? (
              <span className="source-product-name">{root.project.name}</span>
            ) : null}
            {root.state?.name ? (
              <span className={`state-pill state-${root.state.type || "unknown"}`}>
                <span className="state-dot" />
                {root.state.name}
              </span>
            ) : null}
            {!root.in_cycle ? (
              root.context_only ? (
                <span className="outside-pill context-pill" title="仅作为追溯上下文展示；该根节点不属于当前 Sprint 承诺">
                  追溯上下文
                </span>
              ) : (
                <span className="outside-pill">周期外</span>
              )
            ) : null}
          </div>
          <button type="button" className="plan-group-title" onClick={() => onSelect(root)}>
            {root.title}
          </button>
          {root.tickets.length > 0 ? (
            <div className="source-ticket-row" aria-label="来源工单">
              <span className="source-ticket-label">来源工单</span>
              {root.tickets.map((ticket) => (
                <TicketChip key={ticket.id} ticket={ticket} />
              ))}
            </div>
          ) : null}
          <div className="plan-group-meta">
            {owner ? (
              <span className="meta-person">
                <span className={`avatar avatar-xs ${avatarTone(owner.id || owner.name)}`}>
                  {initials(owner.name)}
                </span>
                {owner.name}
              </span>
            ) : (
              <span className="missing-inline">
                <UserX size={14} aria-hidden="true" />
                未填写负责人
              </span>
            )}
            <span className="meta-item">
              <CalendarDays size={14} aria-hidden="true" />
              {formatRange(root.start, root.due)}
            </span>
            {estimateLine ? (
              <span className={cn("meta-item", !root.estimate_registered && "is-warning")}>
                <Clock3 size={14} aria-hidden="true" />
                {estimateLine}
              </span>
            ) : null}
            {rootIssues.map((issue) => (
              <IssueChip key={issue.id} issue={issue} />
            ))}
            {root.issues.length > rootIssues.length ? (
              <span className="more-issues">+{root.issues.length - rootIssues.length}</span>
            ) : null}
          </div>
        </div>
        <button
          type="button"
          className="plan-group-open"
          aria-label={`查看 ${root.key} 详情`}
          onClick={() => onSelect(root)}
        >
          <ChevronRight size={18} aria-hidden="true" />
        </button>
      </header>

      {!collapsed ? (
        root.children.length > 0 ? (
          <div className="tree-table" role="table" aria-label={`${root.key} 的追溯明细`}>
            <div className="tree-table-head" role="row">
              <span role="columnheader">工作项</span>
              <span role="columnheader">负责人</span>
              <span role="columnheader">开始</span>
              <span role="columnheader">截止</span>
              <span role="columnheader">预估</span>
              <span role="columnheader">状态</span>
              <span role="columnheader" aria-label="操作" />
            </div>
            <div className="tree-table-body" role="rowgroup">
              {root.children.map((child) => (
                <TreeNodeRows
                  key={child.id}
                  node={child}
                  depth={0}
                  collapsedNodes={collapsedNodes}
                  onToggleNode={onToggleNode}
                  onSelect={onSelect}
                  onFilterOwner={onFilterOwner}
                  forceExpanded={forceExpanded}
                />
              ))}
            </div>
          </div>
        ) : (
          <div className="branch-empty">
            <CircleAlert size={16} aria-hidden="true" />
            <span>
              {isFiltering ? "当前筛选条件下，此分支没有显示更多子项。" : meta.empty}
            </span>
          </div>
        )
      ) : null}
    </article>
  );
}
