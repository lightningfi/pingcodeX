import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  KeyRound,
  Loader2,
  LockKeyhole,
  Server,
  ShieldCheck,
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
}

/**
 * Account login for management: LDAP/AD domain accounts plus a local
 * emergency administrator. Team members still open shared board links
 * anonymously and do not need an account.
 */
export function AccountLoginPage({
  session,
  notice,
  onAuthenticated,
}: AccountLoginPageProps) {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const methods = session.login_methods;
  const ldapEnabled = Boolean(methods?.ldap);

  const submit = async (event: FormEvent) => {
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

  return (
    <div className="login-page role-entry-page" data-testid="account-login-page">
      <section className="login-hero">
        <div className="login-hero-top">
          <Brand light />
          <span className="hero-env-chip">
            <LockKeyhole size={13} aria-hidden="true" />
            {ldapEnabled ? "LDAP / AD 账号 · 账号密码登录" : "账号密码登录"}
          </span>
        </div>
        <div className="login-hero-copy">
          <div className="hero-kicker">
            <span />
            ACCOUNT LOGIN · TEAM MANAGEMENT
          </div>
          <h1>
            用企业账号登录，
            <br />
            管理团队与<span>数据源。</span>
          </h1>
          <p>
            {ldapEnabled
              ? "使用公司 LDAP / AD 域账号登录后，可创建团队、配置每个团队的 PingCode 数据源令牌、项目映射与白板；本地应急管理员用于 LDAP 不可用时的兜底登录。"
              : "使用本地应急管理员账号登录后，可创建团队、配置每个团队的 PingCode 数据源令牌、项目映射与白板；在环境变量中配置 LDAP/AD 后即可启用域账号登录。"}
          </p>
        </div>
        <TraceIllustration />
        <div className="login-hero-bottom">
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <ShieldCheck size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>登录仅用于管理</strong>
              <small>团队成员仍可直接打开分享的团队计划与追溯检查链接，无需登录；规划白板仅登录用户可用</small>
            </span>
          </div>
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <Server size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>数据令牌按团队隔离</strong>
              <small>账号只代表操作者本人；每个团队的 PingCode 令牌仍单独加密保存</small>
            </span>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card role-entry-card">
          <span className="eyebrow">ACCOUNT LOGIN</span>
          <h2>账号登录</h2>
          <p className="login-lead">
            {ldapEnabled
              ? "请输入 LDAP / AD 域账号；也支持本地应急管理员。管理员账号默认为 admin，初始密码在数据目录的 admin-initial-password.txt，或在 TRACEBOARD_ADMIN_PASSWORD 中设置。"
              : "请输入本地应急管理员账号。未检测到 LDAP 配置（LDAP_SERVER_URL / LDAP_BASE_DN 为空），域账号登录暂未启用。"}
          </p>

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

          <form className="auth-form" onSubmit={(event) => void submit(event)}>
            <div className="form-field">
              <label htmlFor="account-username">用户名 / 域账号</label>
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
                placeholder={ldapEnabled ? "例如 wang 或 wang@corp.local" : "admin"}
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
                placeholder="账号密码（仅用于本次登录校验）"
                disabled={submitting}
              />
            </div>
          <div className="auth-links">
            <Link to="/register" className="auth-link" data-testid="goto-register">
              还没有账号？注册（可选 Scrum Master / 成员）
            </Link>
            <span className="auth-link is-muted">
              忘记密码：由系统应急账号在「账号与令牌 → 用户管理」重置
            </span>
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
              {submitting ? "正在验证账号…" : "登录"}
              {!submitting ? <ArrowRight size={15} aria-hidden="true" /> : null}
            </button>
          </form>

          <div className="role-demo-row" style={{ justifyContent: "space-between" }}>
            <Link to="/enter" className="btn btn-quiet btn-small">
              <ArrowLeft size={14} aria-hidden="true" />
              返回入口
            </Link>
            <Link to="/setup?reauth=1" className="btn btn-quiet btn-small">
              <KeyRound size={14} aria-hidden="true" />
              使用 PingCode 令牌登录
            </Link>
          </div>
        </div>
        <footer className="login-panel-foot">
          Traceboard 1.0 · 账号登录仅用于管理 · 团队成员匿名访问团队链接
        </footer>
      </section>
    </div>
  );
}
