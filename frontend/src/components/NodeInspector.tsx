import {
  ArrowUpRight,
  CalendarDays,
  CheckCircle2,
  Clock3,
  ExternalLink,
  Link2,
  ListTree,
  Ticket,
} from "lucide-react";
import type { ReactNode } from "react";
import type { PlanNode, TicketRef } from "../types";
import {
  avatarTone,
  CATEGORY_LABEL,
  cn,
  formatHours,
  formatLongDate,
  initials,
  ROLE_LABEL,
  SEVERITY_LABEL,
} from "../utils";
import { SidePanel } from "./SidePanel";

interface NodeInspectorProps {
  node: PlanNode | null;
  onClose: () => void;
  onManageLinks?: (node: PlanNode) => void;
}

function InfoItem({
  label,
  children,
  wide = false,
}: {
  label: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={cn("inspector-info-item", wide && "is-wide")}>
      <span>{label}</span>
      <strong>{children}</strong>
    </div>
  );
}

function SourceTicketRow({ ticket }: { ticket: TicketRef }) {
  return (
    <div className="inspector-ticket">
      <span className="inspector-ticket-icon">
        <Ticket size={15} aria-hidden="true" />
      </span>
      <div className="inspector-ticket-main">
        <div className="inspector-ticket-title">
          <span className="work-key">{ticket.key}</span>
          {ticket.html_url ? (
            <a href={ticket.html_url} target="_blank" rel="noopener noreferrer">
              {ticket.title}
              <ExternalLink size={12} aria-hidden="true" />
            </a>
          ) : (
            <strong>{ticket.title}</strong>
          )}
        </div>
        <div className="inspector-ticket-meta">
          {ticket.state?.name ? <span>{ticket.state.name}</span> : null}
          {ticket.priority ? <span className="ticket-priority">{ticket.priority}</span> : null}
          {ticket.company ? <span>{ticket.company}</span> : null}
        </div>
      </div>
    </div>
  );
}

export function NodeInspector({ node, onClose, onManageLinks }: NodeInspectorProps) {
  const errors = node?.issues.filter((issue) => issue.severity === "error") ?? [];
  const warnings = node?.issues.filter((issue) => issue.severity === "warning") ?? [];
  const isIdea = node?.source_kind === "ship_idea";

  return (
    <SidePanel
      open={Boolean(node)}
      onClose={onClose}
      title={isIdea ? "产品需求详情" : "工作项详情"}
      eyebrow={node ? `${ROLE_LABEL[node.role]} · ${node.key}` : "WORK ITEM"}
      testId="node-inspector"
      footer={
        node ? (
          <div className="inspector-footer">
            {node.html_url ? (
              <a
                className="btn btn-secondary"
                href={node.html_url}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink size={16} aria-hidden="true" />
                在 PingCode 打开
              </a>
            ) : null}
            {onManageLinks && (node.role === "feature" || node.role === "story") ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onManageLinks(node)}
              >
                <Link2 size={16} aria-hidden="true" />
                {node.role === "feature" ? "管理关联故事" : "管理故事关联"}
              </button>
            ) : null}
            <button type="button" className="btn btn-primary" onClick={onClose}>
              关闭
            </button>
          </div>
        ) : null
      }
    >
      {node ? (
        <div className="inspector-content">
          <div className="inspector-title-block">
            <div className="inspector-badges">
              <span className={`role-tag role-${node.role} is-strong`}>
                {ROLE_LABEL[node.role]}
              </span>
              {node.type_name !== ROLE_LABEL[node.role] ? (
                <span className="inspector-type">{node.type_name}</span>
              ) : null}
              {node.link_kind === "portfolio" ? (
                <span className="link-kind-pill link-kind-local">
                  <Link2 size={11} aria-hidden="true" />
                  交付关联
                </span>
              ) : null}
              {node.link_kind === "idea" ? (
                <span className="link-kind-pill link-kind-idea">
                  <Link2 size={11} aria-hidden="true" />
                  需求关联
                </span>
              ) : null}
              {!node.in_cycle ? <span className="outside-pill">周期外</span> : null}
            </div>
            <h3>{node.title}</h3>
            <div className="inspector-subline">
              <span className="work-key">{node.key}</span>
              <span className="project-pill">
                <span className="project-dot" />
                {node.project.name}
              </span>
              {node.state?.name ? (
                <span className={`state-pill state-${node.state.type || "unknown"}`}>
                  <span className="state-dot" />
                  {node.state.name}
                </span>
              ) : null}
            </div>
          </div>

          {node.tickets.length > 0 ? (
            <section className="inspector-section inspector-tickets">
              <div className="inspector-section-head">
                <h4>来源工单</h4>
                <span className="inspector-section-count">{node.tickets.length} 条</span>
              </div>
              <div className="inspector-ticket-list">
                {node.tickets.map((ticket) => (
                  <SourceTicketRow key={ticket.id} ticket={ticket} />
                ))}
              </div>
            </section>
          ) : null}

          <div className="inspector-info-grid">
            <InfoItem label="负责人">
              {node.assignee ? (
                <span className="meta-person">
                  <span
                    className={`avatar avatar-xs ${avatarTone(
                      node.assignee.id || node.assignee.name,
                    )}`}
                  >
                    {initials(node.assignee.name)}
                  </span>
                  {node.assignee.name}
                </span>
              ) : (
                <span className="missing-text">未填写负责人</span>
              )}
            </InfoItem>
            <InfoItem label="类型">{node.type_name}</InfoItem>
            <InfoItem label="开始日期">
              <span className={!node.start ? "missing-text" : undefined}>
                {formatLongDate(node.start)}
              </span>
            </InfoItem>
            <InfoItem label="完成日期">
              <span className={!node.due ? "missing-text" : undefined}>
                {formatLongDate(node.due)}
              </span>
            </InfoItem>
            <InfoItem label="预估工时">
              {node.estimate_applicable === false ? (
                <span className="muted-dash">产品需求不适用</span>
              ) : node.estimate_registered ? (
                `${formatHours(node.estimate_hours)} 小时`
              ) : (
                <span className="missing-text">未登记 / 无效</span>
              )}
            </InfoItem>
            {isIdea ? (
              <InfoItem label="需求来源">产品管理 · 产品需求</InfoItem>
            ) : null}
            {!isIdea ? <InfoItem label="故事点">{node.story_points ?? "—"}</InfoItem> : null}
            {!isIdea ? (
              <InfoItem label="所属迭代" wide>
                {node.sprint?.name || "未加入迭代"}
              </InfoItem>
            ) : null}
            <InfoItem label={isIdea ? "所属产品" : "PingCode 项目"} wide>
              {node.project.name}
              {node.project.identifier ? `（${node.project.identifier}）` : ""}
            </InfoItem>
          </div>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <h4>检查结果</h4>
              <span
                className={cn(
                  "issue-total-pill",
                  errors.length ? "has-error" : warnings.length ? "has-warning" : "is-ok",
                )}
              >
                {errors.length ? <span>{errors.length} 错误</span> : null}
                {warnings.length ? <span>{warnings.length} 提醒</span> : null}
                {!errors.length && !warnings.length ? (
                  <>
                    <CheckCircle2 size={14} aria-hidden="true" />
                    通过
                  </>
                ) : null}
              </span>
            </div>
            {node.issues.length === 0 ? (
              <div className="inspector-ok-box">
                <CheckCircle2 size={20} aria-hidden="true" />
                <div>
                  <strong>{isIdea ? "当前产品需求通过全部检查" : "当前工作项通过全部检查"}</strong>
                  <p>
                    {isIdea
                      ? "日期、负责人与需求拆解均已就绪，没有发现追溯断点。"
                      : "日期、负责人与预估工时均已就绪，且没有发现追溯断点。"}
                  </p>
                </div>
              </div>
            ) : (
              <div className="inspector-issue-list">
                {[...errors, ...warnings].map((issue) => (
                  <div
                    key={issue.id}
                    className={cn("inspector-issue", `issue-${issue.severity}`)}
                  >
                    <div className="inspector-issue-icon">
                      {issue.severity === "error" ? (
                        <CalendarDays size={16} aria-hidden="true" />
                      ) : (
                        <Clock3 size={16} aria-hidden="true" />
                      )}
                    </div>
                    <div>
                      <div className="inspector-issue-title">
                        <strong>{issue.title}</strong>
                        <span>
                          {SEVERITY_LABEL[issue.severity]} · {CATEGORY_LABEL[issue.category]}
                        </span>
                      </div>
                      <p>{issue.message}</p>
                      <code>{issue.rule}</code>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="inspector-section">
            <div className="inspector-section-head">
              <h4>追溯关系</h4>
            </div>
            <div className="inspector-relation-box">
              <span className="inspector-relation-icon">
                <ListTree size={18} aria-hidden="true" />
              </span>
              <div>
                <strong>
                  {node.role === "requirement" && `已关联 ${node.children.length} 个特性`}
                  {node.role === "feature" &&
                    `${node.children.length} 个已关联的用户故事`}
                  {node.role === "story" && `${node.children.length} 个直属任务`}
                  {node.role === "task" && `${node.children.length} 个子任务`}
                  {node.role === "other" && `${node.children.length} 个直属子项`}
                </strong>
                <p>
                  {node.role === "requirement" && isIdea
                    ? "产品需求来自 PingCode 产品管理，由来源工单转化而来；下方特性通过 PingCode 原生「产品需求 ↔ 工作项」关联挂接。"
                    : node.link_kind === "portfolio"
                      ? "该用户故事通过 Traceboard 本地交付关联挂载到当前特性，不会写入 PingCode 的父子关系。"
                      : node.link_kind === "idea"
                        ? "该特性通过 PingCode 原生「产品需求 ↔ 工作项」关联挂接到当前产品需求，可在 PingCode 维护。"
                        : node.link_kind === "native"
                          ? "与父项之间是 PingCode 原生父子关系。"
                          : "位于当前追溯分支的根节点。"}
                </p>
              </div>
            </div>
          </section>

          <div className="inspector-source-note">
            <ArrowUpRight size={15} aria-hidden="true" />
            本页面为只读检查视图，修改工作项请前往 PingCode 完成。
          </div>
        </div>
      ) : null}
    </SidePanel>
  );
}
