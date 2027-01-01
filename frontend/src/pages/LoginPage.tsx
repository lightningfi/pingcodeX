import { useEffect, useState, type FormEvent } from "react";
import {
  ArrowRight,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  Server,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { api, errorMessage, setCsrfToken } from "../api";
import { Brand } from "../components/Brand";
import type { AnonymousSession, AuthSession } from "../types";

interface LoginPageProps {
  session: AnonymousSession;
  onAuthenticated: (session: AuthSession) => void;
  notice?: string | null;
}

export function TraceIllustration() {
  return (
    <svg
      className="hero-illustration"
      viewBox="0 0 620 318"
      role="img"
      aria-label="从产品需求到特性、用户故事再到任务的追溯示意图"
    >
      <defs>
        <linearGradient id="nodeGlow" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor="#ffffff" stopOpacity="0.16" />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0.06" />
        </linearGradient>
      </defs>
      <g className="hero-links" fill="none" strokeLinecap="round">
        <path d="M305 62 C305 84 150 82 150 112" />
        <path d="M315 62 C315 84 470 82 470 112" />
        <path d="M150 160 C150 178 95 174 95 202" />
        <path d="M150 160 C150 178 300 174 300 202" />
        <path d="M470 160 C470 180 510 176 510 202" />
        <path d="M95 248 C95 264 80 264 80 280" />
        <path d="M300 248 C300 266 300 266 300 280" />
        <path d="M510 248 C510 264 520 264 520 280" />
      </g>
      <g className="hero-link-dots">
        <circle cx="150" cy="93" r="3.2" />
        <circle cx="470" cy="93" r="3.2" />
        <circle cx="300" cy="184" r="3.2" />
        <circle cx="300" cy="268" r="3.2" />
      </g>
      <g className="hero-node hero-node-req">
        <rect x="202" y="26" width="216" height="42" rx="12" />
        <text x="222" y="45" className="hero-node-role">
          产品需求
        </text>
        <text x="222" y="59" className="hero-node-key">
          NOVA-101 · 统一身份认证
        </text>
        <circle cx="399" cy="47" r="8" className="hero-node-ok" />
        <path d="M395.6 47l2.4 2.4 4.4-4.6" className="hero-node-check" />
      </g>
      <g className="hero-node hero-node-feature">
        <rect x="48" y="112" width="204" height="48" rx="12" />
        <text x="66" y="131" className="hero-node-role">
          特性
        </text>
        <text x="66" y="146" className="hero-node-key">
          NOVA-201 · 接入 OIDC 身份源
        </text>
        <circle cx="232" cy="136" r="8" className="hero-node-ok" />
        <path d="M228.6 136l2.4 2.4 4.4-4.6" className="hero-node-check" />
      </g>
      <g className="hero-node hero-node-feature">
        <rect x="368" y="112" width="204" height="48" rx="12" />
        <text x="386" y="131" className="hero-node-role">
          特性
        </text>
        <text x="386" y="146" className="hero-node-key">
          NOVA-202 · 角色权限矩阵
        </text>
        <circle cx="552" cy="136" r="8" className="hero-node-warn" />
        <path d="M552 131.5v5.5m0 3v.2" className="hero-node-warn-mark" />
      </g>
      <g className="hero-node hero-node-story">
        <rect x="20" y="202" width="160" height="46" rx="12" />
        <text x="36" y="220" className="hero-node-role">
          用户故事
        </text>
        <text x="36" y="235" className="hero-node-key">
          ORBIT-301 · SSO 入口
        </text>
      </g>
      <g className="hero-node hero-node-story">
        <rect x="218" y="202" width="164" height="46" rx="12" />
        <text x="234" y="220" className="hero-node-role">
          用户故事
        </text>
        <text x="234" y="235" className="hero-node-key">
          ATLAS-305 · 权限策略
        </text>
      </g>
      <g className="hero-node hero-node-story">
        <rect x="430" y="202" width="160" height="46" rx="12" />
        <text x="446" y="220" className="hero-node-role">
          用户故事
        </text>
        <text x="446" y="235" className="hero-node-key">
          ORBIT-306 · 角色管理
        </text>
      </g>
      <g className="hero-node hero-node-task">
        <rect x="24" y="280" width="112" height="30" rx="9" />
        <text x="38" y="299" className="hero-node-key">
          任务 · 4h
        </text>
      </g>
      <g className="hero-node hero-node-task">
        <rect x="244" y="280" width="112" height="30" rx="9" />
        <text x="258" y="299" className="hero-node-key">
          任务 · 6h
        </text>
      </g>
      <g className="hero-node hero-node-task hero-node-task-warn">
        <rect x="464" y="280" width="112" height="30" rx="9" />
        <text x="478" y="299" className="hero-node-key">
          任务 · 未登记
        </text>
      </g>
    </svg>
  );
}

export function LoginPage({ session, onAuthenticated, notice }: LoginPageProps) {
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [baseUrl, setBaseUrl] = useState(session.default_base_url || "");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [demoSubmitting, setDemoSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session.default_base_url) return;
    setBaseUrl((current) => current || session.default_base_url);
  }, [session.default_base_url]);

  const acceptSession = (authenticated: AuthSession) => {
    setCsrfToken(authenticated.csrf_token);
    onAuthenticated(authenticated);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    if (!token.trim()) {
      setError("请先填写 PingCode 个人访问令牌。");
      return;
    }
    setSubmitting(true);
    try {
      const authenticated = await api.login(token.trim(), baseUrl.trim() || undefined);
      acceptSession(authenticated);
    } catch (err) {
      setError(errorMessage(err, "登录失败，请检查令牌与 API 根地址。"));
    } finally {
      setSubmitting(false);
    }
  };

  const enterDemo = async () => {
    setError(null);
    setDemoSubmitting(true);
    try {
      const authenticated = await api.demoLogin();
      acceptSession(authenticated);
    } catch (err) {
      setError(errorMessage(err, "演示工作区启动失败，请稍后重试。"));
    } finally {
      setDemoSubmitting(false);
    }
  };

  return (
    <div className="login-page" data-testid="login-page">
      <section className="login-hero">
        <div className="login-hero-top">
          <Brand light />
          <span className="hero-env-chip">
            <LockKeyhole size={13} aria-hidden="true" />
            内网私有部署
          </span>
        </div>
        <div className="login-hero-copy">
          <div className="hero-kicker">
            <span />
            PINGCODE OPEN API · SCRUM PLANNING
          </div>
          <h1>
            让每一条需求，
            <br />
            都有清晰的<span>交付路径。</span>
          </h1>
          <p>
            把分散在多个项目的产品需求、特性、用户故事与任务连成一张可检查的计划图。
            在季度与 Sprint 规划会上，几分钟内发现排期冲突、责任空缺与估算遗漏。
          </p>
        </div>
        <TraceIllustration />
        <div className="login-hero-bottom">
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <ShieldCheck size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>数据不出内网</strong>
              <small>静态资源、字体与图标全部本地打包</small>
            </span>
          </div>
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <Sparkles size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>只读聚合</strong>
              <small>不改写 PingCode 原始工作项，跨项目关联保存在本服务</small>
            </span>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card">
          <span className="eyebrow">WELCOME BACK</span>
          <h2>连接你的 PingCode</h2>
          <p className="login-lead">
            使用个人访问令牌（Personal Access Token）登录。令牌只发送到本服务，并加密保存在服务端会话中。
          </p>
          {notice ? (
            <div className="login-notice" role="status">
              <LockKeyhole size={16} aria-hidden="true" />
              <span>{notice}</span>
            </div>
          ) : null}
          <form onSubmit={submit} noValidate>
            <label htmlFor="pat-input">个人访问令牌</label>
            <div className="token-field">
              <KeyRound size={18} aria-hidden="true" />
              <input
                id="pat-input"
                data-testid="token-input"
                type={showToken ? "text" : "password"}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="粘贴 PingCode PAT…"
                autoComplete="off"
                spellCheck={false}
                aria-describedby="pat-hint"
              />
              <button
                type="button"
                className="field-icon-btn"
                aria-label={showToken ? "隐藏令牌" : "显示令牌"}
                onClick={() => setShowToken((visible) => !visible)}
              >
                {showToken ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
              </button>
            </div>
            <p id="pat-hint" className="field-hint">
              在 PingCode「个人设置 → 个人访问令牌」创建，并授予项目与工作项读取范围。
            </p>

            <button
              type="button"
              className="advanced-toggle"
              aria-expanded={showAdvanced}
              onClick={() => setShowAdvanced((visible) => !visible)}
            >
              <span>
                <Server size={15} aria-hidden="true" /> API 根地址
              </span>
              <small>{baseUrl || "未设置"}</small>
              <ChevronDown size={16} aria-hidden="true" className={showAdvanced ? "rotate-180" : ""} />
            </button>
            {showAdvanced ? (
              <div className="advanced-field">
                <label htmlFor="base-url-input">PingCode API 根地址</label>
                <input
                  id="base-url-input"
                  data-testid="api-root-input"
                  type="url"
                  value={baseUrl}
                  onChange={(event) => setBaseUrl(event.target.value)}
                  placeholder="https://open.pingcode.com"
                  spellCheck={false}
                />
                <p className="field-hint">
                  公有云通常为 https://open.pingcode.com；私有部署填写管理员提供的 API 地址。
                </p>
              </div>
            ) : null}

            {error ? (
              <div className="form-error" role="alert" data-testid="login-error">
                {error}
              </div>
            ) : null}

            <button
              type="submit"
              className="btn btn-primary btn-block login-submit"
              data-testid="login-submit"
              disabled={submitting || demoSubmitting}
            >
              {submitting ? "正在验证令牌…" : "验证并进入"}
              {!submitting ? <ArrowRight size={18} aria-hidden="true" /> : null}
            </button>
          </form>

          <div className="login-divider">
            <span>或者先看看它能做什么</span>
          </div>
          {session.allow_demo ? (
            <button
              type="button"
              className="btn btn-secondary btn-block demo-button"
              data-testid="demo-login"
              onClick={enterDemo}
              disabled={submitting || demoSubmitting}
            >
              <Sparkles size={17} aria-hidden="true" />
              {demoSubmitting ? "正在准备演示数据…" : "进入演示工作区"}
              {!demoSubmitting ? <ArrowRight size={17} aria-hidden="true" /> : null}
            </button>
          ) : (
            <p className="demo-disabled">演示入口已关闭，请使用个人访问令牌登录。</p>
          )}
          <div className="login-footnote">
            <LockKeyhole size={14} aria-hidden="true" />
            令牌不写入浏览器存储，退出登录即删除服务端会话。
          </div>
        </div>
        <footer className="login-panel-foot">Traceboard 1.0 · Vite + React · FastAPI + httpx</footer>
      </section>
    </div>
  );
}
