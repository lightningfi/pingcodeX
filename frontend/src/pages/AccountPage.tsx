import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, KeyRound, Loader2, ShieldCheck, UsersRound } from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { useToast } from "../components/Toast";
import type { AdminUserRecord, AuthSession, MyToken } from "../types";

interface AccountPageProps {
  session: AuthSession;
  onSessionExpired: (message: string) => void;
  onSessionRefresh: () => Promise<void>;
}

function formatCheckedAt(seconds: number | null | undefined): string {
  if (!seconds) return "—";
  return new Date(seconds * 1000).toLocaleString("zh-CN");
}

function expiryTone(expiresAt: string): "none" | "soon" | "ok" {
  if (!expiresAt) return "none";
  const target = new Date(`${expiresAt}T23:59:59`).getTime();
  if (Number.isNaN(target)) return "none";
  const days = (target - Date.now()) / 86_400_000;
  if (days < 0) return "soon";
  if (days <= 14) return "soon";
  return "ok";
}

/**
 * 「账号与令牌」page: personal PingCode token vault (bind once, sync
 * everywhere), profile/password settings, and — for the emergency platform
 * account — user management.
 */
export function AccountPage({
  session,
  onSessionExpired,
  onSessionRefresh,
}: AccountPageProps) {
  const { notify } = useToast();
  const [tokens, setTokens] = useState<MyToken[]>([]);
  const [tokenLoading, setTokenLoading] = useState(true);
  const [bindToken, setBindToken] = useState("");
  const [binding, setBinding] = useState(false);
  const [bindError, setBindError] = useState<string | null>(null);
  const [bindSuccess, setBindSuccess] = useState<string | null>(null);
  const [probe, setProbe] = useState<{
    token: string;
    permissions: string[];
    identity: { id: string; name: string; display_name: string; email: string };
    expires_note: string;
    checked_at: number;
  } | null>(null);
  const [probing, setProbing] = useState(false);

  const [displayName, setDisplayName] = useState(session.user?.name ?? "");
  const [savingProfile, setSavingProfile] = useState(false);
  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [accountError, setAccountError] = useState<string | null>(null);
  const [accountSuccess, setAccountSuccess] = useState<string | null>(null);

  const [adminUsers, setAdminUsers] = useState<AdminUserRecord[] | null>(null);
  const [adminBusy, setAdminBusy] = useState<string | null>(null);
  const [resetCredential, setResetCredential] = useState<{
    username: string;
    password: string;
  } | null>(null);

  const loadTokens = useCallback(async () => {
    setTokenLoading(true);
    try {
      const response = await api.listMyTokens();
      setTokens(response.tokens);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "读取令牌列表失败。"), "error");
    } finally {
      setTokenLoading(false);
    }
  }, [notify, onSessionExpired]);

  useEffect(() => {
    void loadTokens();
    if (session.is_platform_admin) {
      api
        .adminListUsers()
        .then((response) => setAdminUsers(response.users))
        .catch(() => setAdminUsers(null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const activeToken = tokens.find((item) => item.is_active) ?? null;

  // Auto-check a pasted token: verify permissions + owner identity from
  // PingCode. No manual expiry input is needed (Open API has no introspection).
  useEffect(() => {
    const token = bindToken.trim();
    if (token.length < 8) {
      setProbe(null);
      return;
    }
    let active = true;
    const timer = window.setTimeout(() => {
      setProbing(true);
      api
        .probeMyToken(token)
        .then((response) => {
          if (!active) return;
          setProbe({
            token,
            permissions: response.permissions,
            identity: response.identity,
            expires_note: response.expires_note,
            checked_at: response.checked_at,
          });
          setBindError(null);
        })
        .catch((err) => {
          if (!active) return;
          setProbe(null);
          setBindError(errorMessage(err, "令牌校验失败，请确认令牌有效且具备项目/产品读取权限。"));
        })
        .finally(() => {
          if (active) setProbing(false);
        });
    }, 450);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [bindToken]);

  const submitBind = async () => {
    if (binding) return;
    setBindError(null);
    setBindSuccess(null);
    const token = bindToken.trim();
    if (token.length < 8) {
      setBindError("请输入有效的 PingCode 个人访问令牌。");
      return;
    }
    setBinding(true);
    try {
      const response = await api.bindMyToken(token);
      setBindToken("");
      setProbe(null);
      const owner = response.identity.display_name || response.identity.name;
      setBindSuccess(
        `令牌已绑定并生效（${response.token.permissions.length} 项权限确认` +
          (owner ? `，归属 ${owner}` : "") +
          "）" +
          (response.synced_teams > 0
            ? `；已同步更新 ${response.synced_teams} 个引用它的团队。`
            : "。"),
      );
      notify("PingCode 令牌已绑定生效", "success");
      await loadTokens();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      setBindError(errorMessage(err, "绑定令牌失败，请稍后重试。"));
    } finally {
      setBinding(false);
    }
  };

  const submitProfile = async () => {
    if (savingProfile) return;
    setAccountError(null);
    setAccountSuccess(null);
    const name = displayName.trim();
    if (!name) {
      setAccountError("显示名不能为空。");
      return;
    }
    setSavingProfile(true);
    try {
      await api.updateMyProfile(name);
      await onSessionRefresh();
      setAccountSuccess("显示名已更新。");
    } catch (err) {
      setAccountError(errorMessage(err, "更新显示名失败。"));
    } finally {
      setSavingProfile(false);
    }
  };

  const submitPassword = async () => {
    if (passwordBusy) return;
    setAccountError(null);
    setAccountSuccess(null);
    if (newPassword.length < 8) {
      setAccountError("新密码至少 8 位。");
      return;
    }
    setPasswordBusy(true);
    try {
      await api.changeMyPassword(oldPassword, newPassword);
      setOldPassword("");
      setNewPassword("");
      setAccountSuccess("密码已更新，下次登录使用新密码。");
    } catch (err) {
      setAccountError(errorMessage(err, "修改密码失败。"));
    } finally {
      setPasswordBusy(false);
    }
  };

  const removeToken = async (tokenId: string) => {
    try {
      await api.deleteMyToken(tokenId);
      await loadTokens();
    } catch (err) {
      notify(errorMessage(err, "删除令牌失败。"), "error");
    }
  };

  const setUserRole = async (userId: string, role: string) => {
    setAdminBusy(userId);
    try {
      const response = await api.adminUpdateUser(userId, { role });
      setAdminUsers((prev) =>
        (prev ?? []).map((item) => (item.id === userId ? response.user : item)),
      );
      notify("用户角色已更新。", "success");
    } catch (err) {
      notify(errorMessage(err, "更新用户角色失败。"), "error");
    } finally {
      setAdminBusy(null);
    }
  };

  const toggleUserStatus = async (user: AdminUserRecord) => {
    setAdminBusy(user.id);
    try {
      const next = user.status === "active" ? "disabled" : "active";
      const response = await api.adminUpdateUser(user.id, { status: next });
      setAdminUsers((prev) =>
        (prev ?? []).map((item) => (item.id === user.id ? response.user : item)),
      );
      notify(next === "disabled" ? "账号已停用。" : "账号已启用。", "success");
    } catch (err) {
      notify(errorMessage(err, "更新账号状态失败。"), "error");
    } finally {
      setAdminBusy(null);
    }
  };

  const resetUserPassword = async (user: AdminUserRecord) => {
    setAdminBusy(user.id);
    try {
      const response = await api.adminResetPassword(user.id);
      setResetCredential(response);
    } catch (err) {
      notify(errorMessage(err, "重置密码失败。"), "error");
    } finally {
      setAdminBusy(null);
    }
  };

  return (
    <div data-testid="account-page" className="boards-page">
      <div className="page-head plan-head">
        <div>
          <div className="plan-crumbs">
            <span>账号</span>
            <span>/</span>
            <strong>账号与令牌</strong>
          </div>
          <h1>账号与令牌</h1>
          <p>
            {session.role === "scrum_master"
              ? "绑定 PingCode 个人访问令牌（一次绑定全网生效）；管理自己的登录密码与显示名。"
              : "管理自己的登录密码与显示名；查看团队请使用团队入口。"}
          </p>
        </div>
      </div>

      <div className="boards-layout account-layout">
        {session.role === "scrum_master" ? (
          <section className="settings-card" data-testid="token-vault-card">
            <div className="board-form-head">
              <div>
                <span className="eyebrow">PINGCODE TOKENS</span>
                <h2>我的令牌</h2>
              </div>
            </div>
            <p className="field-help">
              粘贴令牌后自动校验权限与归属身份（PingCode Open API 不提供有效期查询，无需手工填写）。只有最新绑定的一张生效；更新令牌会同步更新所有引用它的团队。
            </p>
            <div className="team-credential-form">
              <label htmlFor="my-token-input">新的 PingCode 个人访问令牌</label>
              <input
                id="my-token-input"
                data-testid="my-token-input"
                type="password"
                autoComplete="new-password"
                spellCheck={false}
                value={bindToken}
                onChange={(event) => {
                  setBindToken(event.target.value);
                  setBindError(null);
                  setBindSuccess(null);
                }}
                placeholder="粘贴 pcpat_… 令牌，保存后不回显"
                disabled={binding}
              />
              {probing ? (
                <span className="team-credential-feedback" role="status" data-testid="my-token-probing">
                  <Loader2 size={13} className="spin" aria-hidden="true" /> 正在自动检测令牌权限与归属…
                </span>
              ) : null}
              {probe && probe.token === bindToken.trim() ? (
                <div className="token-probe-result" data-testid="my-token-probe-result">
                  <div className="token-probe-head">
                    <CheckCircle2 size={15} aria-hidden="true" />
                    <strong>检测通过 · 令牌当前有效</strong>
                  </div>
                  <div className="token-probe-row">
                    <span>归属身份</span>
                    <strong>
                      {probe.identity.display_name || probe.identity.name || "未知"}
                      {probe.identity.email ? `（${probe.identity.email}）` : ""}
                    </strong>
                  </div>
                  <div className="token-probe-row">
                    <span>已确认权限</span>
                    <span className="my-token-perms">
                      {probe.permissions.length > 0
                        ? probe.permissions.map((label) => (
                            <span key={label} className="board-project-chip">{label}</span>
                          ))
                        : "未确认到读取权限"}
                    </span>
                  </div>
                  <div className="token-probe-row">
                    <span>有效期</span>
                    <span>{probe.expires_note}</span>
                  </div>
                </div>
              ) : null}
              {bindError ? (
                <span className="team-credential-feedback is-error" role="alert" data-testid="my-token-error">
                  {bindError}
                </span>
              ) : null}
              {bindSuccess ? (
                <span className="team-credential-feedback is-success" role="status" data-testid="my-token-success">
                  {bindSuccess}
                </span>
              ) : null}
              <button
                type="button"
                className="btn btn-secondary btn-block btn-small"
                onClick={() => void submitBind()}
                disabled={binding || probing || !probe || probe.token !== bindToken.trim()}
                data-testid="my-token-submit"
              >
                {binding ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <ShieldCheck size={14} aria-hidden="true" />}
                {binding ? "验证并绑定中…" : "验证并设为生效令牌"}
              </button>
            </div>

            <div className="my-token-list" data-testid="my-token-list">
              {tokenLoading ? (
                <p className="field-help">读取中…</p>
              ) : tokens.length === 0 ? (
                <p className="field-help">
                  还没有绑定令牌。绑定后即可创建团队（建团队自动使用生效令牌）。
                </p>
              ) : (
                tokens.map((token) => (
                  <article
                    key={token.id}
                    className={`my-token-card ${token.is_active ? "is-active" : ""}`}
                    data-testid={`my-token-${token.id}`}
                  >
                    <div className="my-token-head">
                      <strong>
                        {token.is_active ? "生效中" : "历史记录"}
                      </strong>
                      <span
                        className={`my-token-expiry is-${expiryTone(token.expires_at)}`}
                        data-testid={`my-token-expiry-${token.id}`}
                      >
                        {token.expires_at
                          ? `有效期：${token.expires_at}`
                          : "自动校验 · 有效期由 PingCode 管理"}
                        {expiryTone(token.expires_at) === "soon" ? "（临近或已过期，建议更换）" : ""}
                      </span>
                    </div>
                    <div className="my-token-perms">
                      {token.permissions.length > 0 ? (
                        token.permissions.map((label) => (
                          <span key={label} className="board-project-chip">
                            {label}
                          </span>
                        ))
                      ) : (
                        <span className="field-help">未记录权限（旧令牌）</span>
                      )}
                    </div>
                    <div className="my-token-foot">
                      <span>最近校验：{formatCheckedAt(token.checked_at)}</span>
                      {!token.is_active ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-small"
                          onClick={() => void removeToken(token.id)}
                        >
                          删除记录
                        </button>
                      ) : null}
                    </div>
                  </article>
                ))
              )}
            </div>
          </section>
        ) : null}

        <section className="settings-card" data-testid="account-settings-card">
          <div className="board-form-head">
            <div>
              <span className="eyebrow">ACCOUNT</span>
              <h2>账号设置</h2>
            </div>
          </div>
          <div className="team-credential-form">
            <label htmlFor="my-display-name">显示名</label>
            <input
              id="my-display-name"
              data-testid="my-display-name"
              type="text"
              value={displayName}
              maxLength={64}
              onChange={(event) => setDisplayName(event.target.value)}
              disabled={savingProfile}
            />
            <label htmlFor="my-old-password">当前密码</label>
            <input
              id="my-old-password"
              data-testid="my-old-password"
              type="password"
              autoComplete="current-password"
              value={oldPassword}
              onChange={(event) => setOldPassword(event.target.value)}
              disabled={passwordBusy}
            />
            <label htmlFor="my-new-password">新密码（至少 8 位）</label>
            <input
              id="my-new-password"
              data-testid="my-new-password"
              type="password"
              autoComplete="new-password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              disabled={passwordBusy}
            />
            {accountError ? (
              <span className="team-credential-feedback is-error" role="alert">
                {accountError}
              </span>
            ) : null}
            {accountSuccess ? (
              <span className="team-credential-feedback is-success" role="status">
                {accountSuccess}
              </span>
            ) : null}
            <div className="account-actions">
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => void submitProfile()}
                disabled={savingProfile}
              >
                保存显示名
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-small"
                onClick={() => void submitPassword()}
                disabled={passwordBusy || !oldPassword || newPassword.length < 8}
                data-testid="my-password-submit"
              >
                <KeyRound size={14} aria-hidden="true" />
                修改密码
              </button>
            </div>
          </div>
        </section>

        {adminUsers ? (
          <section className="settings-card" data-testid="admin-users-card">
            <div className="board-form-head">
              <div>
                <span className="eyebrow">SYSTEM</span>
                <h2>用户管理（应急账号）</h2>
              </div>
            </div>
            <p className="field-help">
              重置密码、停用账号、调整角色；还可接管任意团队（团队卡片上的「接管」按钮）。
            </p>
            {resetCredential ? (
              <div className="team-credential-feedback is-success" role="status" data-testid="reset-credential">
                已重置 {resetCredential.username} 的密码（仅显示一次）：
                <code>{resetCredential.password}</code>
              </div>
            ) : null}
            <div className="admin-user-list">
              {adminUsers.map((user) => (
                <article key={user.id} className="admin-user-row" data-testid={`admin-user-${user.username}`}>
                  <div>
                    <strong>{user.display_name}</strong>
                    <span className="field-help">
                      {user.username} · {user.source}
                      {user.is_platform_admin ? " · 应急账号" : ""} ·{" "}
                      {user.last_login_at
                        ? `最近登录 ${formatCheckedAt(user.last_login_at)}`
                        : "从未登录"}
                    </span>
                  </div>
                  <div className="admin-user-actions">
                    <select
                      value={user.role}
                      onChange={(event) => void setUserRole(user.id, event.target.value)}
                      disabled={adminBusy === user.id || Boolean(user.is_platform_admin)}
                      aria-label="用户角色"
                    >
                      <option value="member">成员</option>
                      <option value="scrum_master">Scrum Master</option>
                    </select>
                    <button
                      type="button"
                      className="btn btn-quiet btn-small"
                      onClick={() => void toggleUserStatus(user)}
                      disabled={adminBusy === user.id || Boolean(user.is_platform_admin)}
                    >
                      {user.status === "active" ? "停用" : "启用"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-quiet btn-small"
                      onClick={() => void resetUserPassword(user)}
                      disabled={adminBusy === user.id}
                    >
                      重置密码
                    </button>
                  </div>
                </article>
              ))}
            </div>
            <p className="field-help">
              <UsersRound size={12} aria-hidden="true" /> 接管团队：在「团队」页对不可管理的团队使用「接管」。
            </p>
          </section>
        ) : null}
      </div>
    </div>
  );
}
