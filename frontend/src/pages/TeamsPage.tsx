import { useCallback, useEffect, useState, type FormEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  CircleAlert,
  Copy,
  ExternalLink,
  LayoutGrid,
  Link2,
  Loader2,
  Pencil,
  Plus,
  Save,
  Settings2,
  Trash2,
  X,
} from "lucide-react";
import { ApiError, api, errorMessage, setCsrfToken } from "../api";
import { TeamLogo } from "../components/TeamLogo";
import { useToast } from "../components/Toast";
import type {
  AuthSession,
  MyToken,
  TeamPayload,
  TeamSummary,
} from "../types";
import { shareOrigin } from "../utils";

interface TeamsPageProps {
  session: AuthSession;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  onAuthenticated: (session: AuthSession) => void;
}

function boardPath(name: string): string {
  return `/board/${encodeURIComponent(name)}`;
}

function formatUpdatedAt(seconds: number): string {
  return new Date(seconds * 1000).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function TeamsPage({
  session,
  onSessionRefresh,
  onSessionExpired,
  onAuthenticated,
}: TeamsPageProps) {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { notify } = useToast();
  const [teams, setTeams] = useState<TeamSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [teamToken, setTeamToken] = useState("");
  const [myTokens, setMyTokens] = useState<MyToken[] | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [busyTeamId, setBusyTeamId] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const editingTeam = editingId ? teams.find((team) => team.id === editingId) ?? null : null;

  const applyTeamUpdate = useCallback((updated: TeamSummary) => {
    setTeams((prev) => prev.map((team) => (team.id === updated.id ? updated : team)));
  }, []);

  const uploadLogoFile = async (file: File) => {
    if (!editingId) return;
    if (!/^image\/(png|jpeg|webp|svg\+xml)$/.test(file.type)) {
      setFormError("Logo 仅支持 PNG / JPG / WebP / SVG。");
      return;
    }
    if (file.size > 512 * 1024) {
      setFormError("Logo 文件不能超过 512 KB。");
      return;
    }
    setLogoBusy(true);
    setFormError(null);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result || ""));
        reader.onerror = () => reject(new Error("读取图片失败"));
        reader.readAsDataURL(file);
      });
      const response = await api.setTeamLogo(editingId, dataUrl);
      applyTeamUpdate(response.team);
      await onSessionRefresh();
      notify("团队 Logo 已更新", "success");
    } catch (err) {
      setFormError(errorMessage(err, "上传 Logo 失败。"));
    } finally {
      setLogoBusy(false);
    }
  };

  const clearLogo = async () => {
    if (!editingId) return;
    setLogoBusy(true);
    setFormError(null);
    try {
      const response = await api.setTeamLogo(editingId, null);
      applyTeamUpdate(response.team);
      await onSessionRefresh();
      notify("已恢复默认团队 Logo", "success");
    } catch (err) {
      setFormError(errorMessage(err, "恢复默认 Logo 失败。"));
    } finally {
      setLogoBusy(false);
    }
  };

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await api.teams();
      setTeams(response.teams);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      setLoadError(errorMessage(err, "读取团队列表失败，请稍后重试。"));
    } finally {
      setLoading(false);
    }
  }, [onSessionExpired]);

  useEffect(() => {
    void load();
    if (searchParams.get("create") === "1") {
      openCreate();
      setSearchParams({}, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const resetForm = () => {
    setEditingId(null);
    setName("");
    setTeamToken("");
    setDescription("");
    setFormError(null);
  };

  const openCreate = () => {
    resetForm();
    setFormOpen(true);
    if (session.role === "scrum_master") {
      api
        .listMyTokens()
        .then((response) => setMyTokens(response.tokens))
        .catch(() => setMyTokens(null));
    }
  };

  const isMember = session.role === "member";
  const activeToken = (myTokens ?? []).find((item) => item.is_active) ?? null;

  const openEdit = (team: TeamSummary) => {
    setEditingId(team.id);
    setName(team.name);
    setDescription(team.description);
    setFormError(null);
    setFormOpen(true);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const acceptSession = (next: AuthSession) => {
    setCsrfToken(next.csrf_token);
    onAuthenticated(next);
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving) return;
    setFormError(null);
    if (!name.trim()) {
      setFormError("请填写团队名称。");
      return;
    }
    const payload: TeamPayload = {
      name: name.trim(),
      description: description.trim(),
    };
    if (!editingId) {
      // Token resolution happens server-side: the SM's active vault token is
      // used automatically; pasting here is only a manual override.
      if (teamToken.trim()) {
        payload.token = teamToken.trim();
      }
    }
    setSaving(true);
    try {
      if (editingId) {
        await api.updateTeam(editingId, payload);
        await load();
        if (session.active_team?.id === editingId) {
          await onSessionRefresh();
        }
        notify(`团队「${payload.name}」已更新`, "success");
        setFormOpen(false);
        resetForm();
      } else {
        const next = await api.createTeam(payload);
        acceptSession(next);
        notify(`团队「${payload.name}」已创建，请继续配置团队数据源`, "success");
        navigate("/settings");
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      setFormError(errorMessage(err, "保存团队失败，请稍后重试。"));
    } finally {
      setSaving(false);
    }
  };

  const enterTeam = async (team: TeamSummary, configure = false) => {
    if (busyTeamId) return;
    setBusyTeamId(team.id);
    try {
      const next = await api.switchTeam(team.id);
      acceptSession(next);
      navigate(configure || !team.configured ? "/settings" : "/team");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "切换团队失败。"), "error");
    } finally {
      setBusyTeamId(null);
    }
  };

  const remove = async (team: TeamSummary) => {
    if (busyTeamId) return;
    if (!window.confirm(`确定删除团队「${team.name}」吗？该团队的配置、缓存、交付关系来源与本地关联、白板将无法再访问；PingCode 数据不会受影响。`)) {
      return;
    }
    setBusyTeamId(team.id);
    try {
      await api.deleteTeam(team.id);
      if (session.active_team?.id === team.id) {
        await onSessionRefresh();
      }
      await load();
      if (editingId === team.id) {
        setFormOpen(false);
        resetForm();
      }
      notify(`团队「${team.name}」已删除`, "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "删除团队失败。"), "error");
    } finally {
      setBusyTeamId(null);
    }
  };

  const takeoverTeam = async (team: TeamSummary) => {
    if (busyTeamId) return;
    setBusyTeamId(team.id);
    try {
      const response = await api.adminTakeoverTeam(team.id);
      await load();
      notify(`已接管团队「${response.team.name}」，现在可以管理它的数据源与令牌。`, "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "接管团队失败。"), "error");
    } finally {
      setBusyTeamId(null);
    }
  };

  const copyShareLink = async (teamName: string, kind: "board" | "plan") => {
    const path =
      kind === "board"
        ? boardPath(teamName)
        : `/team/${encodeURIComponent(teamName)}`;
    const label = kind === "board" ? "追溯检查" : "团队计划";
    const url = `${shareOrigin(session.lan_addresses)}${path}`;
    try {
      await navigator.clipboard.writeText(url);
      notify(`已复制团队「${teamName}」的${label}分享链接`, "success");
    } catch {
      notify("复制失败，请手动复制地址栏中的链接", "error");
    }
  };

  return (
    <div data-testid="teams-page" className="boards-page teams-page">
      <div className="page-head plan-head">
        <div>
          <div className="plan-crumbs">
            <span>Scrum Master</span>
            <span>/</span>
            <strong>团队</strong>
          </div>
          <h1>团队</h1>
          <p>
            {isMember
              ? "从下面的团队入口进入团队计划、追溯检查或规划白板；也可直接使用分享链接，无需登录。"
              : "团队是配置与数据的作用域：每个团队独立维护产品/项目关系、交付关系来源、缓存和白板；成员从团队入口只读使用。"}
          </p>
        </div>
        <div className="page-actions">
          {isMember ? null : (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="create-team-button"
              onClick={openCreate}
            >
              <Plus size={16} aria-hidden="true" />
              新建团队
            </button>
          )}
        </div>
      </div>

      {loading ? (
        <div className="state-card boards-loading" aria-busy="true">
          <Loader2 size={22} className="spin" aria-hidden="true" />
          正在读取团队…
        </div>
      ) : loadError ? (
        <div className="state-card error-state" role="alert">
          <CircleAlert size={26} aria-hidden="true" />
          <h2>团队列表加载失败</h2>
          <p>{loadError}</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={() => void load()}>
              重试
            </button>
          </div>
        </div>
      ) : (
        <div className="boards-layout">
          {formOpen ? (
            <form className="settings-card board-form-card" onSubmit={submit} data-testid="team-form">
              <div className="board-form-head">
                <div>
                  <span className="eyebrow">{editingId ? "EDIT TEAM" : "NEW TEAM"}</span>
                  <h2>{editingId ? "编辑团队" : "创建团队"}</h2>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="关闭团队表单"
                  onClick={() => {
                    setFormOpen(false);
                    resetForm();
                  }}
                >
                  <X size={17} aria-hidden="true" />
                </button>
              </div>
              <div className="form-field">
                <label htmlFor="team-name-input">团队名称</label>
                <input
                  id="team-name-input"
                  data-testid="team-name-input"
                  type="text"
                  value={name}
                  maxLength={60}
                  onChange={(event) => setName(event.target.value)}
                  placeholder="例如 Acme 交付平台、支付团队"
                  autoComplete="off"
                />
                <p className="field-help">
                  成员直达地址：<code>/board/{name.trim() || "团队名称"}</code>。匹配时不区分大小写，并忽略空格、连字符与下划线；不能包含 / \ ? #。
                </p>
              </div>
              <div className="form-field">
                <label htmlFor="team-description-input">说明（可选）</label>
                <input
                  id="team-description-input"
                  data-testid="team-description-input"
                  type="text"
                  value={description}
                  maxLength={200}
                  onChange={(event) => setDescription(event.target.value)}
                  placeholder="这个团队负责什么范围"
                  autoComplete="off"
                />
              </div>
              {!editingId && session.role !== "member" ? (
                <>
                  <div className="form-field" data-testid="active-token-summary">
                    <label>数据源令牌</label>
                    {activeToken ? (
                      <div className="team-token-meta is-inline">
                        <span>使用「我的令牌」中生效的令牌（{activeToken.expires_at ? `有效期：${activeToken.expires_at}` : "自动校验权限"}）</span>
                        <span>
                          已确认权限：
                          {activeToken.permissions.length > 0
                            ? activeToken.permissions.join("、")
                            : "待校验"}
                        </span>
                      </div>
                    ) : (
                      <p className="field-help team-token-warning">
                        尚未绑定生效令牌：请先到「账号与令牌」绑定 PingCode 令牌，或在下方手动粘贴。
                      </p>
                    )}
                  </div>
                  <details className="form-field">
                    <summary>手动粘贴令牌（可选，默认使用生效令牌）</summary>
                    <input
                      id="team-token-input"
                      data-testid="team-token-input"
                      type="password"
                      value={teamToken}
                      onChange={(event) => {
                        setTeamToken(event.target.value);
                        setFormError(null);
                      }}
                      placeholder="粘贴 pcpat_… 令牌，仅本次创建使用"
                      autoComplete="new-password"
                      spellCheck={false}
                    />
                  </details>
                </>
              ) : null}
              {editingId ? (
                <div className="form-field team-logo-field">
                  <span className="team-logo-field-label">团队 Logo</span>
                  <div className="team-logo-editor">
                    <TeamLogo team={editingTeam} size={48} />
                    <div className="team-logo-editor-actions">
                      <label className="btn btn-secondary btn-small team-logo-upload">
                        {logoBusy ? "处理中…" : editingTeam?.has_logo ? "更换 Logo" : "上传 Logo"}
                        <input
                          type="file"
                          accept="image/png,image/jpeg,image/webp,image/svg+xml"
                          hidden
                          disabled={logoBusy}
                          data-testid="team-logo-input"
                          onChange={(event) => {
                            const file = event.target.files?.[0];
                            event.target.value = "";
                            if (file) void uploadLogoFile(file);
                          }}
                        />
                      </label>
                      {editingTeam?.has_logo ? (
                        <button
                          type="button"
                          className="btn btn-quiet btn-small"
                          disabled={logoBusy}
                          data-testid="team-logo-clear"
                          onClick={() => void clearLogo()}
                        >
                          恢复默认
                        </button>
                      ) : null}
                      <span className="field-help">
                        进入团队后顶部显示此 Logo；未上传时按团队名自动生成。PNG / JPG / WebP / SVG，≤ 512 KB，建议 256×256 方形。
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}
              <p className="field-help">
                创建后会自动进入该团队的「数据源与设置」，再配置个人令牌、产品、研发项目、交付项目与工作项类型。
                此处的名称、令牌、缓存、交付关系来源与本地关联、白板都不与其他团队共享。
              </p>
              {formError ? (
                <div className="form-error" role="alert" data-testid="team-form-error">
                  {formError}
                </div>
              ) : null}
              <div className="board-form-actions">
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => {
                    setFormOpen(false);
                    resetForm();
                  }}
                  disabled={saving}
                >
                  取消
                </button>
                <button
                  type="submit"
                  className="btn btn-primary"
                  data-testid="team-save-button"
                  disabled={saving}
                >
                  {saving ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}
                  {saving ? "正在保存…" : editingId ? "保存修改" : "创建并配置团队"}
                </button>
              </div>
            </form>
          ) : null}

          <div className="boards-list-head">
            <div>
              <h2>团队列表</h2>
              <span className="section-count">{teams.length} 个</span>
            </div>
            <p>
              Scrum Master 选择团队进入工作台或配置；团队成员直接使用 <code>/board/团队名称</code> 只读访问。
            </p>
          </div>

          {teams.length === 0 ? (
            <div className="state-card empty-state" data-testid="teams-empty">
              <span className="state-icon">
                <LayoutGrid size={26} aria-hidden="true" />
              </span>
              <span className="eyebrow">NO TEAMS YET</span>
              <h2>还没有团队</h2>
              <p>创建第一个团队，配置它自己的数据源、交付关系与看板。</p>
              <div className="state-actions">
                {isMember ? null : (
                  <button type="button" className="btn btn-primary" onClick={openCreate}>
                    <Plus size={16} aria-hidden="true" />
                    创建第一个团队
                  </button>
                )}
              </div>
            </div>
          ) : (
            <div className="boards-grid" data-testid="teams-list">
              {teams.map((team) => {
                const active = session.active_team?.id === team.id;
                const busy = busyTeamId === team.id;
                return (
                  <article
                    key={team.id}
                    className={`board-card ${active ? "is-active-team" : ""}`}
                    data-testid={`team-card-${team.id}`}
                  >
                    <div className="board-card-top">
                      <TeamLogo team={team} size={34} className="board-card-logo" />
                      <div>
                        <h3>
                          {team.name}
                          {active ? <span className="team-active-badge">当前团队</span> : null}
                        </h3>
                        <p>{team.description || "未填写团队说明"}</p>
                      </div>
                    </div>
                    <div className="board-card-projects">
                      {team.projects.length > 0 ? (
                        team.projects.map((project) => (
                          <span key={project.id} className="board-project-chip">
                            {project.name}
                            {project.identifier ? <em>{project.identifier}</em> : null}
                          </span>
                        ))
                      ) : (
                        <span className="team-unconfigured">尚未配置产品与项目关系</span>
                      )}
                    </div>
                    <div className="board-card-link">
                      <Link2 size={14} aria-hidden="true" />
                      <code>/board/{team.name}</code>
                      {isMember ? null : (
                        <>
                          <button
                            type="button"
                            className="btn btn-quiet btn-small"
                            onClick={() => void copyShareLink(team.name, "board")}
                            data-testid={`copy-team-${team.id}`}
                            title="复制追溯检查分享链接（无需登录，只读）"
                          >
                            <Copy size={14} aria-hidden="true" />
                            复制追溯链接
                          </button>
                          <button
                            type="button"
                            className="btn btn-quiet btn-small"
                            onClick={() => void copyShareLink(team.name, "plan")}
                            data-testid={`copy-plan-link-${team.id}`}
                            title="复制团队计划分享链接（无需登录，只读）"
                          >
                            <Copy size={14} aria-hidden="true" />
                            复制计划链接
                          </button>
                        </>
                      )}
                    </div>
                    {team.can_manage ? (
                      <div className="team-token-meta" data-testid={`team-token-meta-${team.id}`}>
                        <span>
                          令牌有效期：
                          {team.token_expires_at || "由 PingCode 管理（接口不提供查询）"}
                        </span>
                        <span>
                          已确认权限：
                          {team.token_permissions && team.token_permissions.length > 0
                            ? team.token_permissions.join("、")
                            : "待校验"}
                        </span>
                        {team.token_checked_at ? (
                          <span>最近校验：{formatUpdatedAt(team.token_checked_at)}</span>
                        ) : null}
                      </div>
                    ) : null}
                    <div className="board-card-meta">
                      <span>
                        {team.configured
                          ? `已配置 · ${team.synced_items} 个工作项`
                          : team.has_settings
                            ? "关系已保存，尚未完成同步"
                            : "待配置数据源"}
                        {" · "}
                        更新于 {formatUpdatedAt(team.updated_at)}
                      </span>
                    </div>
                    <div className="board-card-actions">
                      {isMember ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-primary btn-small"
                            onClick={() => navigate(`/team/${encodeURIComponent(team.name)}`)}
                            data-testid={`member-plan-${team.id}`}
                          >
                            团队计划
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-small"
                            onClick={() => navigate(`/board/${encodeURIComponent(team.name)}`)}
                            data-testid={`member-board-${team.id}`}
                          >
                            追溯检查
                          </button>
                          <button
                            type="button"
                            className="btn btn-quiet btn-small"
                            onClick={() => navigate(`/whiteboard/${encodeURIComponent(team.name)}`)}
                            data-testid={`member-whiteboard-${team.id}`}
                          >
                            规划白板
                          </button>
                        </>
                      ) : (
                      <button
                        type="button"
                        className="btn btn-primary btn-small"
                        onClick={() => void enterTeam(team)}
                        disabled={busy}
                        data-testid={`enter-team-${team.id}`}
                      >
                        {busy ? <Loader2 size={14} className="spin" aria-hidden="true" /> : <ExternalLink size={14} aria-hidden="true" />}
                        {team.configured ? "进入团队" : "开始配置"}
                      </button>
                      )}
                      {team.can_manage ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-secondary btn-small"
                            onClick={() => void enterTeam(team, true)}
                            disabled={busy}
                            data-testid={`configure-team-${team.id}`}
                          >
                            <Settings2 size={14} aria-hidden="true" />
                            配置数据源
                          </button>
                          <button
                            type="button"
                            className="btn btn-quiet btn-small"
                            onClick={() => openEdit(team)}
                            data-testid={`edit-team-${team.id}`}
                          >
                            <Pencil size={14} aria-hidden="true" />
                            编辑
                          </button>
                          <button
                            type="button"
                            className="btn btn-quiet btn-small board-delete-button"
                            onClick={() => void remove(team)}
                            disabled={busy}
                            data-testid={`delete-team-${team.id}`}
                          >
                            <Trash2 size={14} aria-hidden="true" />
                            删除
                          </button>
                        </>
                      ) : session.is_platform_admin ? (
                          <button
                            type="button"
                            className="btn btn-secondary btn-small"
                            onClick={() => void takeoverTeam(team)}
                            disabled={busy}
                            data-testid={`takeover-team-${team.id}`}
                            title="应急账号接管该团队的管理权"
                          >
                            接管
                          </button>
                        ) : (
                          <span
                            className="team-readonly-note"
                            data-testid={`team-readonly-${team.id}`}
                            title="只有创建该团队的 Scrum Master 可以配置或修改此团队"
                          >
                            仅创建者可修改
                          </span>
                        )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
