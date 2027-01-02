import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  CalendarCheck2,
  Loader2,
  LockKeyhole,
  ShieldCheck,
  Sparkles,
  UserRound,
  UsersRound,
} from "lucide-react";
import { api, errorMessage, setCsrfToken } from "../api";
import { Brand } from "../components/Brand";
import { TraceIllustration } from "./LoginPage";
import type { AuthSession, SessionInfo } from "../types";

interface AccountLoginPageProps {
  session: SessionInfo;
  notice?: string | null;
  onAuthenticated: (session: AuthSession) => void;
  initialMode?: "login" | "register";
  /** Where to go after a successful login (used when a protected URL showed the login page in place). */
  afterLoginPath?: string;
}

/**
 * Unified entry: sign in with an account (local or LDAP/AD when configured),
 * or register a new account with an explicit role. Team members can still open
 * shared links without signing in.
 */
export function AccountLoginPage({
  session,
  notice,
  onAuthenticated,
  initialMode = "login",
  afterLoginPath,
}: AccountLoginPageProps) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"login" | "register">(initialMode);
  const [forgotOpen, setForgotOpen] = useState(false);

  // Login fields
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");

  // Register fields
  const [regUsername, setRegUsername] = useState("");
  const [regDisplayName, setRegDisplayName] = useState("");
  const [regPassword, setRegPassword] = useState("");
  const [regConfirm, setRegConfirm] = useState("");
  const [role, setRole] = useState<"member" | "scrum_master">("scrum_master");

  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const ldapEnabled = Boolean(session.login_methods?.ldap);

  const switchMode = (next: "login" | "register") => {
    setMode(next);
    setError(null);
    setForgotOpen(false);
  };

  const submitLogin = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const name = username.trim();
    if (!name) {
      setError("请填写账号用户名。");
      return;
    }
    if (!password) {
      setError("请填写密码。");
      return;
    }
    setSubmitting(true);
    try {
      const next = await api.accountLogin(name, password);
      setCsrfToken(next.csrf_token);
      onAuthenticated(next);
      navigate(afterLoginPath || "/teams", { replace: true });
    } catch (err) {
      setError(errorMessage(err, "登录失败，请检查账号和密码。"));
    } finally {
      setSubmitting(false);
    }
  };

  const submitRegister = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const name = regUsername.trim();
    if (name.length < 2) {
      setError("用户名至少 2 个字符（字母、数字、中文、点、下划线、连字符、@）。");
      return;
    }
    if (regPassword.length < 8) {
      setError("密码至少 8 位。");
      return;
    }
    if (regPassword !== regConfirm) {
      setError("两次输入的密码不一致。");
      return;
    }
    setSubmitting(true);
    try {
      const next = await api.register({
        username: name,
        password: regPassword,
        display_name: regDisplayName.trim(),
        role,
      });
      setCsrfToken(next.csrf_token);
      onAuthenticated(next);
      navigate(
        afterLoginPath || (next.role === "scrum_master" ? "/account" : "/teams"),
        { replace: true },
      );
    } catch (err) {
      setError(errorMessage(err, "注册失败，请稍后重试。"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="auth-layout" data-testid="account-login-page">
      <header className="auth-header">
        <Brand />
        <div className="auth-header-links">
          <span className="auth-header-tag">
            <ShieldCheck size={13} aria-hidden="true" />
            {ldapEnabled ? "支持企业域账号" : "团队协作工作台"}
          </span>
        </div>
      </header>

      <main className="auth-body">
        <section className="auth-card">
          <div className="auth-card-tabs" role="tablist" aria-label="登录或注册">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`auth-card-tab ${mode === "login" ? "is-active" : ""}`}
              data-testid="auth-tab-login"
              onClick={() => switchMode("login")}
            >
              密码登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={`auth-card-tab ${mode === "register" ? "is-active" : ""}`}
              data-testid="auth-tab-register"
              onClick={() => switchMode("register")}
            >
              注册账号
            </button>
          </div>

          {notice ? (
            <div className="login-notice" role="status" data-testid="account-login-notice">
              <LockKeyhole size={16} aria-hidden="true" />
              <span>{notice}</span>
            </div>
          ) : null}

          {error ? (
            <div className="login-notice" role="alert" data-testid="account-login-error">
              <LockKeyhole size={16} aria-hidden="true" />
              <span>{error}</span>
            </div>
          ) : null}

          {mode === "login" ? (
            <form className="auth-form" onSubmit={(event) => void submitLogin(event)}>
              <h1 className="auth-card-title">登录</h1>
              <p className="auth-card-sub">
                {ldapEnabled
                  ? "输入用户名与密码；支持企业域账号与本地账号。"
                  : "输入已注册账号的用户名与密码。"}
              </p>
              <div className="auth-field">
                <UserRound size={16} className="auth-field-icon" aria-hidden="true" />
                <input
                  id="account-username"
                  data-testid="account-username"
                  type="text"
                  autoComplete="username"
                  spellCheck={false}
                  value={username}
                  onChange={(event) => {
                    setUsername(event.target.value);
                    setError(null);
                  }}
                  placeholder="用户名 / 企业域账号"
                  disabled={submitting}
                />
              </div>
              <div className="auth-field">
                <LockKeyhole size={16} className="auth-field-icon" aria-hidden="true" />
                <input
                  id="account-password"
                  data-testid="account-password"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => {
                    setPassword(event.target.value);
                    setError(null);
                  }}
                  placeholder="请输入密码"
                  disabled={submitting}
                />
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-block auth-submit"
                disabled={submitting}
                data-testid="account-login-submit"
              >
                {submitting ? (
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                ) : null}
                {submitting ? "正在验证…" : "登录"}
                {!submitting ? <ArrowRight size={15} aria-hidden="true" /> : null}
              </button>
            </form>
          ) : (
            <form className="auth-form" onSubmit={(event) => void submitRegister(event)}>
              <h1 className="auth-card-title">注册账号</h1>
              <p className="auth-card-sub">选择角色，填写账号信息后即可开始使用。</p>
              <div className="auth-field">
                <UserRound size={16} className="auth-field-icon" aria-hidden="true" />
                <input
                  id="register-username"
                  data-testid="register-username"
                  type="text"
                  value={regUsername}
                  maxLength={64}
                  autoComplete="username"
                  onChange={(event) => {
                    setRegUsername(event.target.value);
                    setError(null);
                  }}
                  placeholder="用户名（字母 / 数字 / 中文 / 点 / 下划线）"
                  disabled={submitting}
                />
              </div>
              <div className="auth-field">
                <UserRound size={16} className="auth-field-icon" aria-hidden="true" />
                <input
                  id="register-display-name"
                  data-testid="register-display-name"
                  type="text"
                  value={regDisplayName}
                  maxLength={64}
                  onChange={(event) => setRegDisplayName(event.target.value)}
                  placeholder="显示名（可选，例如 张三）"
                  disabled={submitting}
                />
              </div>
              <div className="auth-field">
                <LockKeyhole size={16} className="auth-field-icon" aria-hidden="true" />
                <input
                  id="register-password"
                  data-testid="register-password"
                  type="password"
                  value={regPassword}
                  autoComplete="new-password"
                  onChange={(event) => {
                    setRegPassword(event.target.value);
                    setError(null);
                  }}
                  placeholder="密码（至少 8 位）"
                  disabled={submitting}
                />
              </div>
              <div className="auth-field">
                <LockKeyhole size={16} className="auth-field-icon" aria-hidden="true" />
                <input
                  id="register-confirm"
                  data-testid="register-confirm"
                  type="password"
                  value={regConfirm}
                  autoComplete="new-password"
                  onChange={(event) => {
                    setRegConfirm(event.target.value);
                    setError(null);
                  }}
                  placeholder="确认密码"
                  disabled={submitting}
                />
              </div>
              <div className="form-field" role="radiogroup" aria-label="选择角色">
                <label>选择角色</label>
                <div className="register-roles">
                  <button
                    type="button"
                    className={`register-role ${role === "scrum_master" ? "is-active" : ""}`}
                    data-testid="register-role-scrum-master"
                    onClick={() => setRole("scrum_master")}
                    disabled={submitting}
                  >
                    <CalendarCheck2 size={18} aria-hidden="true" />
                    <strong>Scrum Master</strong>
                    <span>创建并管理团队、绑定数据源令牌、配置映射与白板</span>
                  </button>
                  <button
                    type="button"
                    className={`register-role ${role === "member" ? "is-active" : ""}`}
                    data-testid="register-role-member"
                    onClick={() => setRole("member")}
                    disabled={submitting}
                  >
                    <UsersRound size={18} aria-hidden="true" />
                    <strong>团队成员</strong>
                    <span>查看团队计划与追溯检查；协作编辑规划白板</span>
                  </button>
                </div>
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-block auth-submit"
                data-testid="register-submit"
                disabled={submitting}
              >
                {submitting ? <Loader2 size={16} className="spin" aria-hidden="true" /> : null}
                {submitting ? "正在注册…" : "注册并登录"}
              </button>
            </form>
          )}

          <div className="auth-card-links">
            {mode === "login" ? (
              <>
                <button
                  type="button"
                  className="auth-inline-link"
                  data-testid="goto-register"
                  onClick={() => switchMode("register")}
                >
                  前往注册
                </button>
                <span className="auth-inline-sep" />
                <button
                  type="button"
                  className="auth-inline-link"
                  data-testid="forgot-password"
                  onClick={() => setForgotOpen((value) => !value)}
                >
                  忘记密码
                </button>
              </>
            ) : (
              <button
                type="button"
                className="auth-inline-link"
                data-testid="goto-login"
                onClick={() => switchMode("login")}
              >
                已有账号？去登录
              </button>
            )}
          </div>

          {forgotOpen ? (
            <div className="auth-forgot-panel" role="status" data-testid="forgot-password-panel">
              <strong>重置密码</strong>
              <p>
                本系统不通过邮箱自助找回。请联系管理员使用系统应急账号登录，在「我的令牌与账号设置 →
                用户管理」中重置你的密码，再用新密码登录。登录后可自行修改显示名与密码。
              </p>
            </div>
          ) : null}

          <div className="auth-alt">
            <span className="auth-alt-line" />
            <span>其他方式</span>
            <span className="auth-alt-line" />
          </div>
          <div className="auth-alt-note">
            {ldapEnabled
              ? "企业 LDAP / AD 域账号可直接输入域账号密码登录；只查看团队计划、追溯检查与规划白板无需注册，打开分享链接即可。"
              : "团队成员无需注册即可通过分享链接只看：团队计划、追溯检查与规划白板；配置 LDAP / AD 后支持企业域账号登录。"}
          </div>
        </section>

        <section className="auth-promo">
          <div className="auth-promo-inner">
            <div className="auth-promo-kicker">
              <Sparkles size={13} aria-hidden="true" />
              TEAM PLANNING · SHARED WORKSPACE
            </div>
            <h2>
              让团队对齐计划，
              <br />
              在同一块<span>协作画布</span>上推进。
            </h2>
            <p>
              创建或加入团队，实时协作编辑规划白板，自动校验 PingCode 需求排期与交付关系。
              只查看内容的成员无需注册，打开分享链接即可。
            </p>
            <div className="auth-promo-features">
              <div className="auth-promo-feature">
                <span className="auth-promo-feature-icon"><UsersRound size={17} aria-hidden="true" /></span>
                <div>
                  <strong>实时多人协作</strong>
                  <small>改动与鼠标指针即时同步，无需手动刷新</small>
                </div>
              </div>
              <div className="auth-promo-feature">
                <span className="auth-promo-feature-icon"><ShieldCheck size={17} aria-hidden="true" /></span>
                <div>
                  <strong>自动校验与留档</strong>
                  <small>粘贴令牌自动探测权限与归属身份，留档最近校验时间</small>
                </div>
              </div>
            </div>
            <div className="auth-promo-illustration" aria-hidden="true">
              <TraceIllustration />
            </div>
          </div>
        </section>
      </main>

      <footer className="auth-footer">
        <span>{ldapEnabled ? "支持企业域账号登录" : "自助注册与登录"} · 团队成员可通过分享链接免登录查看</span>
      </footer>
    </div>
  );
}
