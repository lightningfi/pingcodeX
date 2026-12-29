import { useState, type ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import {
  BookOpen,
  CalendarRange,
  LayoutDashboard,
  ListTree,
  LogOut,
  Settings2,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { Brand } from "./Brand";
import { RefreshProgressStrip } from "./RefreshSync";
import { SidePanel } from "./SidePanel";
import type { AuthSession } from "../types";
import { avatarTone, cn, initials } from "../utils";

interface AppShellProps {
  session: AuthSession;
  onLogout: () => Promise<void>;
  children: ReactNode;
}

const NAV_ITEMS = [
  { to: "/team", label: "团队计划", icon: CalendarRange },
  { to: "/board", label: "追溯检查", icon: ListTree },
  { to: "/whiteboard", label: "规划白板", icon: LayoutDashboard },
  { to: "/links", label: "交付关联", icon: Workflow },
  { to: "/settings", label: "数据源", icon: Settings2 },
];

function RulesContent() {
  return (
    <div className="rules-content">
      <section>
        <h3>追溯链如何组织</h3>
        <p>
          产品管理中的<strong>工单</strong>评审后转为<strong>产品需求</strong>，产品需求通过 PingCode
          原生关联挂接到研发项目的<strong>特性</strong>；特性再通过 Traceboard 的本地交付关联挂接到交付项目的
          <strong>用户故事</strong>，故事沿 PingCode 原生父子关系展开<strong>任务</strong>。
        </p>
        <p className="rule-note">
          工单与产品需求、产品需求与特性之间的关系直接读取 PingCode 原生关联；只有跨项目的「特性 →
          用户故事」保存在本工具中。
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

export function AppShell({ session, onLogout, children }: AppShellProps) {
  const location = useLocation();
  const [rulesOpen, setRulesOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);
  const workspaceLabel = session.demo
    ? "演示数据"
    : session.base_url.replace(/^https?:\/\//, "");

  const handleLogout = async () => {
    if (loggingOut) return;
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
          <NavLink to="/board" className="topbar-brand" aria-label="Traceboard 计划检查">
            <Brand compact />
          </NavLink>
          <nav className="topnav" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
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
            <button
              type="button"
              className="topbar-help"
              data-testid="open-rules"
              onClick={() => setRulesOpen(true)}
            >
              <BookOpen size={15} aria-hidden="true" />
              校验口径
            </button>
            <div className="topbar-user">
              <span className={`avatar avatar-small ${avatarTone(session.user.id || session.user.name)}`}>
                {initials(session.user.name)}
              </span>
              <div className="topbar-user-copy">
                <strong>{session.user.name}</strong>
                <small>{workspaceLabel}</small>
              </div>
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
            </div>
          </div>
        </div>
      </header>

      <RefreshProgressStrip />

      <main className="app-content page-wrap" data-route={location.pathname}>
        {children}
      </main>

      <footer className="app-footer">
        <ShieldCheck size={13} aria-hidden="true" />
        只读访问 PingCode · 跨项目交付关联仅保存在本地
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
