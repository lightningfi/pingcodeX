import { useEffect, useState, type FormEvent } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  LockKeyhole,
  Server,
  ShieldCheck,
} from "lucide-react";
import { api, errorMessage, setCsrfToken } from "../api";
import { Brand } from "../components/Brand";
import type {
  AnonymousSession,
  AuthSession,
  PermissionCheck,
} from "../types";
import { TraceIllustration } from "./LoginPage";

interface SetupPageProps {
  session: AnonymousSession;
  notice?: string | null;
  onAuthenticated: (session: AuthSession) => void;
}

const REQUIRED_PERMISSIONS = [
  {
    key: "identity",
    label: "个人身份读取",
    detail: "识别登录账号；更新已有团队令牌时不需要，由当前 Scrum Master 会话确认",
    pendingDetail: "提交令牌后立即验证",
  },
  {
    key: "projects",
    label: "项目与工作项类型读取",
    detail: "读取研发项目、交付项目及各自的工作项类型",
    pendingDetail: "提交令牌后立即验证",
  },
  {
    key: "products",
    label: "产品管理读取",
    detail: "读取产品、产品需求以及工单来源上下文",
    pendingDetail: "提交令牌后立即验证",
  },
  {
    key: "delivery",
    label: "工作项、工单、关联与迭代读取",
    detail: "同步故事、任务、迭代、产品需求关联与交付链路",
    pendingDetail: "保存团队关系后的首轮同步继续验证",
  },
];

export function SetupPage({ session, notice, onAuthenticated }: SetupPageProps) {
  const navigate = useNavigate();
  const [token, setToken] = useState("");
  const [showToken, setShowToken] = useState(false);
  const [baseUrl, setBaseUrl] = useState(session.default_base_url || "");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [readySession, setReadySession] = useState<AuthSession | null>(null);
  const [checks, setChecks] = useState<PermissionCheck[]>([]);

  useEffect(() => {
    if (!session.default_base_url) return;
    setBaseUrl((current) => current || session.default_base_url);
  }, [session.default_base_url]);

  const shared = session.shared;
  const alreadyInitialized = shared.has_settings || shared.configured;
  const checkByKey = new Map(checks.map((check) => [check.key, check]));

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting) return;
    setError(null);
    setReadySession(null);
    if (!token.trim()) {
      setError("请先填写 PingCode 个人访问令牌。");
      return;
    }
    setSubmitting(true);
    try {
      let authenticated: AuthSession;
      if (alreadyInitialized) {
        // A configured shared workspace is locked to the SM who initialized it.
        // Log in first so the setup request carries the required cookie + CSRF.
        authenticated = await api.login(token.trim(), baseUrl.trim() || undefined);
        setCsrfToken(authenticated.csrf_token);
        const connected = await api.setupConnect(token.trim(), baseUrl.trim() || undefined);
        setCsrfToken(connected.csrf_token);
        setChecks(connected.permission_checks);
        setReadySession(connected);
      } else {
        const connected = await api.setupConnect(token.trim(), baseUrl.trim() || undefined);
        setCsrfToken(connected.csrf_token);
        setChecks(connected.permission_checks);
        setReadySession(connected);
      }
    } catch (err) {
      setError(errorMessage(err, "令牌验证失败，请检查令牌权限与 API 根地址。"));
    } finally {
      setSubmitting(false);
    }
  };

  const continueToSettings = () => {
    if (!readySession) return;
    onAuthenticated(readySession);
    navigate(alreadyInitialized ? "/teams" : "/settings");
  };

  return (
    <div className="login-page setup-page" data-testid="setup-page">
      <section className="login-hero">
        <div className="login-hero-top">
          <Brand light />
          <span className="hero-env-chip">
            <LockKeyhole size={13} aria-hidden="true" />
            SCRUM MASTER 首次配置
          </span>
        </div>
        <div className="login-hero-copy">
          <div className="hero-kicker">
            <span />
            STEP 1 · TOKEN &amp; PERMISSIONS
          </div>
          <h1>
            先连上数据，
            <br />
            再定义<span>团队关系。</span>
          </h1>
          <p>
            首次配置由 Scrum Master 完成。个人访问令牌仅加密保存在本服务，
            不会返回给其他访客；权限验证通过后，再配置产品、研发项目、交付项目和工作项类型。
          </p>
        </div>
        <TraceIllustration />
        <div className="login-hero-bottom">
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <ShieldCheck size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>只读权限即可</strong>
              <small>Traceboard 不写回 PingCode，不会修改原始工作项</small>
            </span>
          </div>
          <div className="hero-proof">
            <span className="hero-proof-icon">
              <KeyRound size={17} aria-hidden="true" />
            </span>
            <span>
              <strong>配置一次，团队共用</strong>
              <small>共享令牌由服务端加密保存，其他人直接进入对应视图</small>
            </span>
          </div>
        </div>
      </section>

      <section className="login-panel">
        <div className="login-card setup-card">
          <button type="button" className="btn btn-quiet btn-small setup-back" onClick={() => navigate("/enter")}>
            <ArrowLeft size={15} aria-hidden="true" />
            返回角色入口
          </button>
          <span className="eyebrow">
            {alreadyInitialized ? "SCRUM MASTER SIGN IN" : "FIRST-TIME SETUP"}
          </span>
          <h2>{alreadyInitialized ? "登录 Scrum Master" : "连接个人令牌"}</h2>
          <p className="login-lead">
            {alreadyInitialized
              ? "团队工作区已经初始化。只有首次配置的 Scrum Master 可以更新令牌、团队关系和交付关系来源。"
              : "先验证 PingCode 个人访问令牌及所需只读权限，再进入团队任务管理关系配置。"}
          </p>

          {session.shared.available && !session.shared.has_settings ? (
            <div className="login-notice" role="status">
              <KeyRound size={16} aria-hidden="true" />
              <span>已收到首次配置的令牌，但团队任务关系尚未保存。请重新验证令牌后继续完成配置。</span>
            </div>
          ) : null}
          {notice || error ? (
            <div className={error ? "form-error" : "login-notice"} role="alert" data-testid="setup-error">
              {error || notice}
            </div>
          ) : null}

          <form onSubmit={submit} noValidate>
            <label htmlFor="setup-pat-input">个人访问令牌（PAT）</label>
            <div className="token-field">
              <KeyRound size={18} aria-hidden="true" />
              <input
                id="setup-pat-input"
                data-testid="setup-token-input"
                type={showToken ? "text" : "password"}
                value={token}
                onChange={(event) => setToken(event.target.value)}
                placeholder="粘贴 PingCode PAT…"
                autoComplete="off"
                spellCheck={false}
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
            <p className="field-hint">
              在 PingCode「个人设置 → 个人访问令牌」创建。建议使用专用服务账号的只读令牌，便于团队稳定共享。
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
                <label htmlFor="setup-base-url-input">PingCode API 根地址</label>
                <input
                  id="setup-base-url-input"
                  data-testid="setup-api-root-input"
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

            <div className="permission-panel" data-testid="permission-checklist">
              <div className="permission-panel-head">
                <strong>令牌需要的只读权限</strong>
                <span>{checks.length > 0 ? "已连接" : "提交后自动验证"}</span>
              </div>
              <ul className="permission-list">
                {REQUIRED_PERMISSIONS.map((item) => {
                  const verified = checkByKey.get(item.key);
                  const pendingSync = item.key === "delivery" && checks.length > 0;
                  return (
                    <li
                      key={item.key}
                      className={`permission-item ${verified ? "is-ok" : pendingSync ? "is-pending" : ""}`}
                    >
                      {verified ? (
                        <CheckCircle2 size={17} aria-hidden="true" />
                      ) : (
                        <span className="permission-dot" aria-hidden="true" />
                      )}
                      <div>
                        <strong>{item.label}</strong>
                        <small>
                          {verified
                            ? `${verified.detail} · 已验证`
                            : pendingSync
                              ? item.pendingDetail
                              : item.detail}
                        </small>
                      </div>
                    </li>
                  );
                })}
              </ul>
              <p className="permission-note">
                上述为能力说明而非 PingCode scope 名称；若令牌可见范围不足，验证或首轮同步会给出明确错误。
              </p>
            </div>

            <button
              type="submit"
              className="btn btn-primary btn-block login-submit"
              data-testid="setup-submit"
              disabled={submitting || Boolean(readySession)}
            >
              {submitting ? (
                <>
                  <Loader2 size={18} className="spin" aria-hidden="true" />
                  正在验证令牌与权限…
                </>
              ) : (
                <>
                  {alreadyInitialized ? "登录并验证令牌" : "验证令牌并继续"}
                  <ArrowRight size={18} aria-hidden="true" />
                </>
              )}
            </button>
          </form>

          {readySession ? (
            <div className="setup-verified" role="status" data-testid="setup-verified">
              <CheckCircle2 size={20} aria-hidden="true" />
              <div>
                <strong>令牌与基础读取权限已验证</strong>
                <p>
                  已连接 <strong>{readySession.user.name}</strong>，可继续配置产品、研发项目、交付项目与工作项类型。
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  data-testid="setup-continue"
                  onClick={continueToSettings}
                >
                  继续配置团队任务管理关系
                  <ArrowRight size={17} aria-hidden="true" />
                </button>
              </div>
            </div>
          ) : null}

          <div className="login-footnote">
            <LockKeyhole size={14} aria-hidden="true" />
            令牌不写入浏览器存储；共享配置保存在服务端 SQLite，受 APP_SECRET_KEY 加密保护。
          </div>
        </div>
        <footer className="login-panel-foot">Traceboard 1.0 · 首次配置由 Scrum Master 完成</footer>
      </section>
    </div>
  );
}
