import { useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  BookOpen,
  CalendarRange,
  KeyRound,
  LayoutDashboard,
  LayoutGrid,
  ListTree,
  LogOut,
  Repeat2,
  Settings2,
  ShieldCheck,
  UserRound,
} from "lucide-react";
import { Brand } from "./Brand";
import { RefreshProgressStrip } from "./RefreshSync";
import { SidePanel } from "./SidePanel";
import { TeamLogo } from "./TeamLogo";
import type { SessionInfo } from "../types";
import { useBrandOverrideTeam } from "../teamBrand";
import { avatarTone, cn, initials } from "../utils";

export type WorkspaceRole = "scrum_master" | "developer";

interface AppShellProps {
  session: SessionInfo;
  role: WorkspaceRole;
  readOnly?: boolean;
  onLogout?: () => Promise<void>;
  children: ReactNode;
}

const SCRUM_MASTER_NAV = [
  { to: "/team", label: "团队计划", icon: CalendarRange },
  { to: "/teams", label: "团队", icon: LayoutGrid },
  { to: "/board", label: "追溯检查", icon: ListTree },
  { to: "/whiteboard", label: "规划白板", icon: LayoutDashboard },
  { to: "/settings", label: "数据源", icon: Settings2 },
  { to: "/account", label: "账号与令牌", icon: KeyRound },
];

// Members get the team entry directory plus account settings; team
// management, data sources and tokens are Scrum-Master-only.
const MEMBER_NAV = [
  { to: "/teams", label: "团队入口", icon: LayoutGrid },
  { to: "/account", label: "账号设置", icon: KeyRound },
];

// Shared viewers only get 团队计划 + 追溯检查; planning whiteboards are
// management-only (login required).
const SCRUM_MASTER_READONLY_NAV = [
  { to: "/team", label: "团队计划", icon: CalendarRange },
  { to: "/board", label: "追溯检查", icon: ListTree },
];

const DEVELOPER_NAV = [
  { to: "/developer", label: "我的计划", icon: CalendarRange },
];

function RulesContent() {
  return (
    <div className="rules-content">
      <section>
        <h3>追溯链如何组织</h3>
        <p>
          产品管理中的<strong>工单</strong>评审后转为<strong>产品需求</strong>，产品需求通过 PingCode
          原生关联挂接到研发项目的<strong>特性</strong>；特性再按团队数据源选择的交付关系来源挂接到交付项目的
          <strong>用户故事</strong>，故事沿 PingCode 原生父子关系展开<strong>任务</strong>。
        </p>
        <p className="rule-note">
          工单与产品需求、产品需求与特性之间的关系直接读取 PingCode 原生关联；「特性 → 用户故事」可在团队数据源中选择
          PingCode 标准关联、子工作项（父子关系）或本地手工关联。
        </p>
      </section>
      <section>
        <h3>三类核心检查</h3>
        <div className="rule-grid">
          <div className="rule-card">
            <span className="rule-no">01</span>
            <div>
              <strong>时间合法性</strong>
              <ul>
                <li>开始、完成日期必须填写，且完成日期不能早于开始日期。</li>
                <li>产品需求 → 特性 → 用户故事 → 任务，子项开始不早于父项开始。</li>
                <li>子项完成不晚于父项完成；日期按配置时区的自然日比较。</li>
              </ul>
            </div>
          </div>
          <div className="rule-card">
            <span className="rule-no">02</span>
            <div>
              <strong>负责人</strong>
              <p>产品需求、特性、用户故事与任务都必须填写负责人，避免规划项无人承接。</p>
            </div>
          </div>
          <div className="rule-card">
            <span className="rule-no">03</span>
            <div>
              <strong>预估工时</strong>
              <p>
                读取 PingCode 工作项属性的 <code>estimated_workload</code>。未填写、非数字或不大于 0
                都会计为问题；数值单位沿用 PingCode 配置（通常为小时）。产品需求没有预估值字段，不做检查。
              </p>
            </div>
          </div>
        </div>
      </section>
      <section>
        <h3>追溯缺口（提醒项）</h3>
        <ul className="plain-list">
          <li>产品需求尚未关联任何特性。</li>
          <li>特性没有归属产品需求，或尚未关联用户故事。</li>
          <li>用户故事没有关联特性，或没有拆解任务。</li>
        </ul>
        <p className="rule-note">
          这些缺口以黄色提醒呈现，不会覆盖红色错误；修正后对应提醒会自动消失。
        </p>
      </section>
      <section>
        <h3>数据来源与边界</h3>
        <ul className="plain-list">
          <li>同一用户故事可服务多个特性，因此会在多个分支中重复出现；检查只针对本工具的规则，不复述 PingCode 已有统计。</li>
          <li>周期外但位于已纳入追溯链中的工作项仍会展示，并标记「周期外」。</li>
          <li>本工具只读 PingCode；跨项目关联与配置只保存在本服务 SQLite 中，不会回写 PingCode。</li>
        </ul>
      </section>
    </div>
  );
}

export function AppShell({ session, role, readOnly = false, onLogout, children }: AppShellProps) {
  const location = useLocation();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const overrideTeam = useBrandOverrideTeam();
  const sessionTeam = session.authenticated ? session.active_team : null;
  const brandTeam = overrideTeam ?? sessionTeam ?? null;
  const roleLabel =
    role === "developer" ? "Developer" : readOnly ? "团队成员" : "Scrum Master";
  const isGuest = !session.authenticated;
  const sharedBaseUrl = session.shared.base_url?.replace(/^https?:\/\//, "") || "共享工作区";
  const workspaceLabel = session.authenticated
    ? session.demo
      ? "演示数据"
      : session.active_team?.name || session.base_url.replace(/^https?:\/\//, "")
    : sharedBaseUrl;
  const isMemberAccount = session.authenticated && session.role === "member" && !session.demo;
  const navItems = isMemberAccount
    ? MEMBER_NAV
    : role === "developer"
      ? DEVELOPER_NAV
      : readOnly || isGuest
        ? SCRUM_MASTER_READONLY_NAV
        : SCRUM_MASTER_NAV;
  // The logo represents the current team context: clicking it returns to that
  // team's plan (deep-link) or to the team directory, never to the global
  // /team traceboard view that drops the selected team.
  const homePath = overrideTeam
    ? `/team/${encodeURIComponent(overrideTeam.name)}`
    : role === "developer"
      ? "/developer"
      : session.authenticated && !session.demo
        ? "/teams"
        : "/team";

  const handleLogout = async () => {
    if (loggingOut || !onLogout) return;
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="app-shell top-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <NavLink
            to={homePath}
            className="topbar-brand"
            aria-label={brandTeam ? `${brandTeam.name} 团队` : "Traceboard 计划检查"}
          >
            {brandTeam ? (
              <>
                <TeamLogo team={brandTeam} size={30} />
                <span className="brand-copy">
                  <strong data-testid="brand-team-name">{brandTeam.name}</strong>
                </span>
              </>
            ) : (
              <Brand compact />
            )}
          </NavLink>
          <nav className="topnav" aria-label="主导航">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  data-testid={`nav-${item.to.slice(1)}`}
                  className={({ isActive }) => cn("topnav-item", isActive && "is-active")}
                >
                  <Icon size={16} aria-hidden="true" />
                  {item.label}
                </NavLink>
              );
            })}
          </nav>
          <div className="topbar-actions">
            <span className="topbar-role-chip" data-testid="workspace-role">
              {roleLabel}
            </span>
            <button
              type="button"
              className="topbar-help"
              data-testid="open-rules"
              onClick={() => setRulesOpen(true)}
            >
              <BookOpen size={15} aria-hidden="true" />
              校验口径
            </button>
            {isGuest ? (
              <NavLink
                to="/"
                className="topbar-help topbar-sm-login"
                data-testid="sm-login"
              >
                <UserRound size={15} aria-hidden="true" />
                登录 / 注册
              </NavLink>
            ) : null}
            <div className="topbar-user">
              {session.authenticated ? (
                <span className={`avatar avatar-small ${avatarTone(session.user.id || session.user.name)}`}>
                  {initials(session.user.name)}
                </span>
              ) : (
                <span className="avatar avatar-small role-avatar">
                  {role === "developer" ? "DV" : "SM"}
                </span>
              )}
              <div className="topbar-user-copy">
                <strong>
                  {session.authenticated ? session.user.name : readOnly ? `${roleLabel} 只读视图` : roleLabel}
                </strong>
                <small>{workspaceLabel}</small>
              </div>
              {session.authenticated && onLogout ? (
                <button
                  type="button"
                  className="icon-btn topbar-logout"
                  data-testid="logout-button"
                  aria-label="退出登录"
                  title="退出登录"
                  disabled={loggingOut}
                  onClick={handleLogout}
                >
                  <LogOut size={17} aria-hidden="true" />
                </button>
              ) : null}
            </div>
          </div>
        </div>
      </header>

      <RefreshProgressStrip />

      <main className="app-content page-wrap" data-route={location.pathname}>
        {children}
      </main>

      <footer className="app-footer">
        {role === "developer" ? (
          <>
            <Repeat2 size={13} aria-hidden="true" />
            Developer 只读计划视图 · 配置由 Scrum Master 维护
          </>
        ) : (
          <>
            <ShieldCheck size={13} aria-hidden="true" />
            只读访问 PingCode · 交付关系来源按团队独立配置
          </>
        )}
      </footer>

      <SidePanel
        open={rulesOpen}
        onClose={() => setRulesOpen(false)}
        title="校验口径说明"
        eyebrow="PLAN CHECK PLAYBOOK"
        width="wide"
        testId="rules-panel"
      >
        <RulesContent />
      </SidePanel>
    </div>
  );
}
