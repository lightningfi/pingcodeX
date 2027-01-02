import { useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Code2,
  KeyRound,
  LockKeyhole,
  Settings2,
  ShieldCheck,
  Sparkles,
  UserRound,
} from "lucide-react";
import { api, errorMessage, setCsrfToken } from "../api";
import { Brand } from "../components/Brand";
import type { AuthSession, SessionInfo } from "../types";
import { TraceIllustration } from "./LoginPage";

interface RoleEntryPageProps {
  session: SessionInfo;
  notice?: string | null;
  onAuthenticated: (session: AuthSession) => void;
  onLogout?: () => Promise<void>;
}

export function RoleEntryPage({
  session,
  notice,
  onAuthenticated,
  onLogout,
}: RoleEntryPageProps) {
  const navigate = useNavigate();
  const [error, setError] = useState<string | null>(null);
  const [demoSubmitting, setDemoSubmitting] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const shared = session.shared;
  const configured = Boolean(shared.configured);
  const sharedStatus = configured
    ? "平台已初始化，Scrum Master 可登录选择团队"
    : shared.available
      ? "首次配置进行中：令牌已连接，尚需 Scrum Master 完成团队配置并同步"
      : "尚未初始化：请由 Scrum Master 创建第一个团队";

  const enterScrumMaster = () => {
    if (session.authenticated) {
      navigate("/teams");
      return;
    }
    navigate(shared.available ? "/setup?reauth=1" : "/setup");
  };

  const enterDemo = async () => {
    if (demoSubmitting) return;
    setError(null);
    setDemoSubmitting(true);
    try {
      const authenticated = await api.demoLogin();
      setCsrfToken(authenticated.csrf_token);
      onAuthenticated(authenticated);
      navigate("/team");
    } catch (err) {
      setError(errorMessage(err, "演示工作区启动失败，请稍后重试。"));
    } finally {
      setDemoSubmitting(false);
    }
  };

  const handleLogout = async () => {
    if (loggingOut || !onLogout) return;
    setError(null);
    setLoggingOut(true);
    try {
      await onLogout();
    } finally {
      setLoggingOut(false);
    }
  };

  return (
    <div className="login-page role-entry-page" data-testid="role-entry-page">
      <section className="login-hero">
        <div className="login-hero-top">
          <Brand light />
          <span className="hero-env-chip">
            <LockKeyhole size={13} aria-hidden="true" />
            一次配置 · 团队共享
          </span>
        </div>
        <div className="login-hero-copy">
          <div className="hero-kicker">
            <span />
            PINGCODE OPEN API · SCRUM PLANNING
          </div>
          <h1>
            选择团队，
            <br />
            进入同一条<span>交付路径。</span>
          </h1>
          <p>
            Scrum Master 登录后先选择团队，再进入该团队的工作台，或配置它自己的个人令牌、任务管理关系、
            交付关系来源与成员直达看板。团队成员无需登录，直接打开团队链接即可。
          </p>
        </div>
        <TraceIllustration />
        <div className="login-hero-bottom">
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <ShieldCheck size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>令牌只存服务端</strong>
              <small>个人令牌加密保存，不会发送给浏览器访客</small>
            </span>
          </div>
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <Sparkles size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>团队为作用域</strong>
              <small>成员直达团队看板；配置与修改仍由 Scrum Master 按团队管理</small>
            </span>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card role-entry-card">
          <span className="eyebrow">SCRUM MASTER ENTRY</span>
          <h2>Scrum Master 入口</h2>
          <p className="login-lead">
            Scrum Master 登录后选择团队进入或配置；团队成员直接打开团队看板链接，无需经过本页。
          </p>

          {session.authenticated ? (
            <div className="role-session-banner" data-testid="authenticated-banner">
              <span>
                当前已登录 <strong>{session.user.name}</strong>
                {session.demo ? "（演示工作区）" : ""}
                {!session.can_manage && !session.demo ? " · 只读账号" : ""}
              </span>
              {onLogout ? (
                <button type="button" className="btn btn-quiet btn-small" onClick={() => void handleLogout()} disabled={loggingOut}>
                  {loggingOut ? "正在退出…" : "退出登录"}
                </button>
              ) : null}
            </div>
          ) : null}

          {notice || error ? (
            <div className="login-notice" role="status" data-testid="role-entry-notice">
              <LockKeyhole size={16} aria-hidden="true" />
              <span>{error || notice}</span>
            </div>
          ) : null}

          <div className={`role-shared-status ${configured ? "is-ready" : "is-pending"}`} data-testid="shared-status">
            <span className="role-shared-dot" />
            <div>
              <strong>{configured ? "平台已初始化" : shared.available ? "首次配置尚未完成" : "平台待初始化"}</strong>
              <small>{sharedStatus}</small>
              {configured && shared.configured_by_name ? (
                <small>
                  由 {shared.configured_by_name} 初始化
                  {shared.base_url ? ` · ${shared.base_url.replace(/^https?:\/\//, "")}` : ""}
                </small>
              ) : null}
            </div>
          </div>

          <div className="role-choice-list">
            <button
              type="button"
              className="role-choice role-choice-account"
              data-testid="entry-account-login"
              onClick={() => navigate(session.authenticated ? "/teams" : "/login")}
            >
              <span className="role-choice-icon">
                <UserRound size={24} aria-hidden="true" />
              </span>
              <span className="role-choice-copy">
                <span className="role-choice-head">
                  <strong>{session.authenticated ? "管理团队" : "账号登录"}</strong>
                  <em>
                    {session.authenticated
                      ? "选择团队"
                      : session.login_methods?.ldap
                        ? "LDAP / AD · 本地管理员"
                        : "本地管理员"}
                  </em>
                </span>
                <span className="role-choice-desc">
                  使用企业 LDAP / AD 域账号（或本地应急管理员）登录，管理团队、配置数据源令牌、项目映射与白板；
                  团队成员仍无需登录，直接打开团队看板链接。
                </span>
                <span className="role-choice-foot">
                  {session.authenticated ? "进入团队列表" : "使用账号登录"}
                  <ArrowRight size={15} aria-hidden="true" />
                </span>
              </span>
            </button>
            <button
              type="button"
              className="role-choice role-choice-master"
              data-testid="entry-scrum-master"
              onClick={enterScrumMaster}
            >
              <span className="role-choice-icon">
                <Settings2 size={24} aria-hidden="true" />
              </span>
              <span className="role-choice-copy">
                <span className="role-choice-head">
                  <strong>Scrum Master（PingCode 令牌）</strong>
                  <em>{configured ? (session.authenticated ? "选择团队" : "令牌登录") : "首次配置"}</em>
                </span>
                <span className="role-choice-desc">
                  使用 PingCode 个人访问令牌登录（兼容旧入口与首次初始化）：选择团队后进入工作台，
                  或配置该团队自己的个人令牌、任务关系、交付关系来源、白板和数据刷新。
                </span>
                <span className="role-choice-foot">
                  {configured
                    ? session.authenticated
                      ? "选择团队"
                      : "登录并选择团队"
                    : shared.available
                      ? "继续首次配置"
                      : "连接令牌并创建团队"}
                  <ArrowRight size={15} aria-hidden="true" />
                </span>
              </span>
            </button>
          </div>

          <div className="role-member-card" data-testid="member-direct-hint">
            <span className="role-choice-icon">
              <Code2 size={22} aria-hidden="true" />
            </span>
            <div>
              <span className="role-choice-head">
                <strong>团队成员</strong>
                <em>无需登录</em>
              </span>
              <span className="role-choice-desc">
                直接打开团队看板链接，例如 <code>/board/Acme 交付平台</code>，即可只读进入该团队的追溯树。
                团队成员不需要在这里选择团队。
              </span>
            </div>
          </div>

          {session.authenticated && session.can_manage ? (
            <div className="role-manage-hint">
              <KeyRound size={15} aria-hidden="true" />
              <span>你是平台管理者，请先选择团队，再进入工作台或配置该团队。</span>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => navigate("/teams")}>
                选择团队
              </button>
            </div>
          ) : null}

          {!session.authenticated && session.allow_demo ? (
            <div className="role-demo-row">
              <span>只是想先体验一下？</span>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => void enterDemo()} disabled={demoSubmitting}>
                <Sparkles size={15} aria-hidden="true" />
                {demoSubmitting ? "正在准备演示数据…" : "进入演示工作区"}
              </button>
            </div>
          ) : null}
        </div>
        <footer className="login-panel-foot">Traceboard 1.0 · 团队是配置与数据的作用域 · 数据仅保存在本服务</footer>
      </section>
    </div>
  );
}
