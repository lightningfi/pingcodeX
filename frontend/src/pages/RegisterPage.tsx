import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { ArrowLeft, CalendarCheck2, Loader2, UsersRound } from "lucide-react";
import { api, errorMessage, setCsrfToken } from "../api";
import { Brand } from "../components/Brand";
import { TraceIllustration } from "./LoginPage";
import type { AuthSession } from "../types";

interface RegisterPageProps {
  onAuthenticated: (session: AuthSession) => void;
}

/**
 * Open self-registration: pick a role (Scrum Master / member), set a local
 * password, and start using the platform right away.
 */
export function RegisterPage({ onAuthenticated }: RegisterPageProps) {
  const navigate = useNavigate();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<"member" | "scrum_master">("scrum_master");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    const name = username.trim();
    if (name.length < 2) {
      setError("用户名至少 2 个字符（字母、数字、中文、点、下划线、连字符、@）。");
      return;
    }
    if (password.length < 8) {
      setError("密码至少 8 位。");
      return;
    }
    if (password !== confirm) {
      setError("两次输入的密码不一致。");
      return;
    }
    setSubmitting(true);
    try {
      const next = await api.register({
        username: name,
        password,
        display_name: displayName.trim(),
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
    <div className="login-page" data-testid="register-page">
      <div className="login-card">
        <div className="login-brand">
          <Brand />
          <p className="login-tagline">自助注册 · 选择你的角色后立即生效</p>
        </div>
        <form className="auth-form" onSubmit={submit}>
          <div className="form-field">
            <label htmlFor="register-username">用户名</label>
            <input
              id="register-username"
              data-testid="register-username"
              type="text"
              value={username}
              maxLength={64}
              autoComplete="username"
              onChange={(event) => setUsername(event.target.value)}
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
              value={displayName}
              maxLength={64}
              onChange={(event) => setDisplayName(event.target.value)}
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
              value={password}
              autoComplete="new-password"
              onChange={(event) => setPassword(event.target.value)}
              disabled={submitting}
            />
          </div>
          <div className="form-field">
            <label htmlFor="register-confirm">确认密码</label>
            <input
              id="register-confirm"
              data-testid="register-confirm"
              type="password"
              value={confirm}
              autoComplete="new-password"
              onChange={(event) => setConfirm(event.target.value)}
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
                <span>创建并管理团队、绑定 PingCode 令牌、配置映射与白板</span>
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
                <span>查看分享的团队计划与追溯检查；协作编辑规划白板</span>
              </button>
            </div>
            <p className="field-help">
              只查看团队计划、追溯检查与规划白板无需注册，直接用分享链接；注册成员账号可协作编辑规划白板。
            </p>
          </div>
          {error ? (
            <div className="form-error" role="alert" data-testid="register-error">
              {error}
            </div>
          ) : null}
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
            <Link to="/login" className="auth-link">
              <ArrowLeft size={14} aria-hidden="true" />
              已有账号？去登录
            </Link>
          </div>
        </form>
        <div className="login-illustration" aria-hidden="true">
          <TraceIllustration />
        </div>
      </div>
    </div>
  );
}
