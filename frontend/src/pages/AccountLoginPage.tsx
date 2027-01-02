import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  CalendarCheck2,
  Loader2,
  LockKeyhole,
  ShieldCheck,
  UsersRound,
  UserRound,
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
}: AccountLoginPageProps) {
  const navigate = useNavigate();
  const [mode, setMode] = useState<"login" | "register">(initialMode);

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
      navigate("/teams", { replace: true });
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
      navigate(next.role === "scrum_master" ? "/account" : "/teams", { replace: true });
    } catch (err) {
      setError(errorMessage(err, "注册失败，请稍后重试。"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="login-page role-entry-page" data-testid="account-login-page">
      <section className="login-hero">
        <div className="login-hero-top">
          <Brand light />
          <span className="hero-env-chip">
            <LockKeyhole size={13} aria-hidden="true" />
            {ldapEnabled ? "账号密码 · 企业域账号" : "账号密码登录"}
          </span>
        </div>
        <div className="login-hero-copy">
          <div className="hero-kicker">
            <span />
            TEAM PLANNING · SHARED WORKSPACE
          </div>
          <h1>
            让团队对齐计划，
            <br />
            在同一块<span>协作画布</span>上推进。
          </h1>
          <p>
            登录后可创建或加入团队、协作编辑规划白板、查看团队计划与追溯检查。
            只查看分享内容的成员无需注册，直接打开团队分享链接即可。
          </p>
        </div>
        <TraceIllustration />
        <div className="login-hero-bottom">
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <ShieldCheck size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>两种角色，按需选择</strong>
              <small>Scrum Master 管理团队与数据源；成员协作编辑白板、只读查看计划与追溯</small>
            </span>
          </div>
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <UsersRound size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>实时多人协作</strong>
              <small>团队成员共享白板，改动与鼠标指针即时同步，无需手动刷新</small>
            </span>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card role-entry-card">
          <div className="auth-tabs" role="tablist" aria-label="登录或注册">
            <button
              type="button"
              role="tab"
              aria-selected={mode === "login"}
              className={`auth-tab ${mode === "login" ? "is-active" : ""}`}
              data-testid="auth-tab-login"
              onClick={() => switchMode("login")}
            >
              登录
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === "register"}
              className={`auth-tab ${mode === "register" ? "is-active" : ""}`}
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
              <span className="eyebrow">SIGN IN</span>
              <h2>欢迎回来</h2>
              <p className="login-lead">
                {ldapEnabled
                  ? "输入用户名与密码；支持企业域账号与本地账号。"
                  : "输入已注册账号的用户名与密码。"}
              </p>
              <div className="form-field">
                <label htmlFor="account-username">用户名</label>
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
                  placeholder="用户名或企业域账号"
                  disabled={submitting}
                />
              </div>
              <div className="form-field">
                <label htmlFor="account-password">密码</label>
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
                className="btn btn-primary btn-block"
                disabled={submitting}
                data-testid="account-login-submit"
              >
                {submitting ? (
                  <Loader2 size={16} className="spin" aria-hidden="true" />
                ) : (
                  <UserRound size={16} aria-hidden="true" />
                )}
                {submitting ? "正在验证…" : "登录"}
                {!submitting ? <ArrowRight size={15} aria-hidden="true" /> : null}
              </button>
              <div className="auth-links">
                <button
                  type="button"
                  className="auth-link auth-link-btn"
                  data-testid="goto-register"
                  onClick={() => switchMode("register")}
                >
                  还没有账号？立即注册（可选 Scrum Master / 成员）
                </button>
              </div>
            </form>
          ) : (
            <form className="auth-form" onSubmit={(event) => void submitRegister(event)}>
              <span className="eyebrow">CREATE ACCOUNT</span>
              <h2>注册账号</h2>
              <p className="login-lead">选择角色，填写账号信息后即可开始使用。</p>
              <div className="form-field">
                <label htmlFor="register-username">用户名</label>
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
                  placeholder="字母 / 数字 / 中文 / 点 / 下划线 / 连字符"
                  disabled={submitting}
                />
              </div>
              <div className="form-field">
                <label htmlFor="register-display-name">显示名（可选）</label>
                <input
                  id="register-display-name"
                  data-testid="register-display-name"
                  type="text"
                  value={regDisplayName}
                  maxLength={64}
                  onChange={(event) => setRegDisplayName(event.target.value)}
                  placeholder="界面中展示的名称，例如 张三"
                  disabled={submitting}
                />
              </div>
              <div className="form-field">
                <label htmlFor="register-password">密码（至少 8 位）</label>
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
                  disabled={submitting}
                />
              </div>
              <div className="form-field">
                <label htmlFor="register-confirm">确认密码</label>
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
                    <CalendarCheck2 size={20} aria-hidden="true" />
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
                    <UsersRound size={20} aria-hidden="true" />
                    <strong>团队成员</strong>
                    <span>查看团队计划与追溯检查；协作编辑规划白板</span>
                  </button>
                </div>
              </div>
              <button
                type="submit"
                className="btn btn-primary btn-block"
                data-testid="register-submit"
                disabled={submitting}
              >
                {submitting ? <Loader2 size={16} className="spin" aria-hidden="true" /> : null}
                {submitting ? "正在注册…" : "注册并登录"}
              </button>
              <div className="auth-links">
                <button
                  type="button"
                  className="auth-link auth-link-btn"
                  data-testid="goto-login"
                  onClick={() => switchMode("login")}
                >
                  已有账号？去登录
                </button>
              </div>
            </form>
          )}
        </div>
        <footer className="login-panel-foot">
          {ldapEnabled
            ? "支持企业域账号登录 · 团队成员可通过分享链接免登录查看"
            : "自助注册与登录 · 团队成员可通过分享链接免登录查看"}
        </footer>
      </section>
    </div>
  );
}
