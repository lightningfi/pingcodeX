import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  Database,
  FolderKanban,
  Info,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Server,
  ShieldCheck,
  Sparkles,
  UserRound,
  Workflow,
} from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { useRefreshSync } from "../components/RefreshSync";
import { useToast } from "../components/Toast";
import type {
  AuthSession,
  CatalogProduct,
  CatalogProject,
  CatalogResponse,
  ChildProjectConfig,
  DeliveryMode,
  WorkitemType,
  WorkspaceSettings,
} from "../types";
import {
  avatarTone,
  cn,
  formatEpoch,
  formatSyncTime,
  initials,
} from "../utils";

interface SettingsPageProps {
  session: AuthSession;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
}

type ChildConfigMap = Record<string, { storyIds: string[]; taskIds: string[] }>;

function autoFeatureTypes(types: WorkitemType[]): string[] {
  return types.filter((type) => /特性|feature/i.test(type.name)).map((type) => type.id);
}

function autoStoryTypes(types: WorkitemType[]): string[] {
  return types
    .filter((type) => /用户故事|故事|user\s*story|^story$/i.test(type.name))
    .map((type) => type.id);
}

function autoTaskTypes(types: WorkitemType[]): string[] {
  return types
    .filter((type) => !/子任务|sub.?task/i.test(type.name))
    .filter((type) => /任务|task/i.test(type.name))
    .map((type) => type.id);
}

function templateLabel(value: string): string {
  if (value === "scrum") return "Scrum";
  if (value === "kanban") return "Kanban";
  if (value === "waterfall") return "瀑布";
  if (value === "hybrid") return "混合";
  return value || "项目";
}

function pickInitialProduct(
  products: CatalogProduct[],
  parent: CatalogProject | null,
): string {
  const available = products.filter((product) => !product.is_archived && !product.is_deleted);
  if (available.length === 0) return "";
  if (!parent) return available[0].id;
  const parentToken = (parent.identifier || parent.name.split(/\s+/)[0] || "").toUpperCase();
  const matched = available.find((product) => {
    const productToken = product.identifier.toUpperCase();
    return (
      (parentToken && productToken && (productToken.startsWith(parentToken) || parentToken.startsWith(productToken))) ||
      (productToken && parent.name.toUpperCase().includes(productToken)) ||
      (parentToken && product.name.toUpperCase().includes(parentToken))
    );
  });
  return (matched ?? available[0]).id;
}

function TypeChip({
  type,
  selected,
  onClick,
}: {
  type: WorkitemType;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={selected}
      className={cn("type-chip", selected && "is-selected")}
      onClick={onClick}
      title={type.group ? `PingCode 类型分组：${type.group}` : type.name}
    >
      <span className="type-chip-check">{selected ? <Check size={12} aria-hidden="true" /> : null}</span>
      {type.name}
    </button>
  );
}

function RoleTypeCard({
  role,
  title,
  description,
  types,
  selectedIds,
  onToggle,
}: {
  role: "feature" | "story" | "task";
  title: string;
  description: string;
  types: WorkitemType[];
  selectedIds: string[];
  onToggle: (typeId: string) => void;
}) {
  return (
    <div className={`role-type-card role-type-${role}`}>
      <div className="role-type-head">
        <span className={`role-tag role-${role} is-strong`}>
          {role === "feature" ? "特性" : role === "story" ? "故事" : "任务"}
        </span>
        <div>
          <strong>{title}</strong>
          <small>{description}</small>
        </div>
      </div>
      {types.length > 0 ? (
        <div className="type-chip-row">
          {types.map((type) => (
            <TypeChip
              key={type.id}
              type={type}
              selected={selectedIds.includes(type.id)}
              onClick={() => onToggle(type.id)}
            />
          ))}
        </div>
      ) : (
        <p className="type-empty-hint">这个项目没有可选的工作项类型，请刷新目录或确认账号权限。</p>
      )}
      {types.length > 0 && selectedIds.length === 0 ? (
        <span className="inline-field-error">至少选择一种类型</span>
      ) : null}
    </div>
  );
}

export function SettingsPage({
  session,
  onSessionRefresh,
  onSessionExpired,
}: SettingsPageProps) {
  const navigate = useNavigate();
  const { notify } = useToast();
  const {
    active: refreshJob,
    starting: refreshStarting,
    startRefresh,
    startRefreshAndWait,
  } = useRefreshSync();
  const [catalog, setCatalog] = useState<CatalogResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [catalogRefreshing, setCatalogRefreshing] = useState(false);
  const [catalogError, setCatalogError] = useState<ApiError | null>(null);
  const [stage, setStage] = useState<"idle" | "saving" | "syncing">("idle");
  const [formError, setFormError] = useState<string | null>(null);
  const [productId, setProductId] = useState("");
  const [parentId, setParentId] = useState("");
  const [featureIds, setFeatureIds] = useState<string[]>([]);
  const [childIds, setChildIds] = useState<string[]>([]);
  const [childConfigs, setChildConfigs] = useState<ChildConfigMap>({});
  const [childSearch, setChildSearch] = useState("");
  const formInitialized = useRef(false);
  const [savedOnce, setSavedOnce] = useState(false);
  const [capacityNearPercent, setCapacityNearPercent] = useState("90");
  const [capacityOverPercent, setCapacityOverPercent] = useState("100");
  const [estimateUnderPercent, setEstimateUnderPercent] = useState("95");
  const [deliveryMode, setDeliveryMode] = useState<DeliveryMode>("relation");
  const [credentialOpen, setCredentialOpen] = useState(false);
  const [credentialToken, setCredentialToken] = useState("");
  const [credentialExpires, setCredentialExpires] = useState("");
  const [credentialSaving, setCredentialSaving] = useState(false);
  const [credentialError, setCredentialError] = useState<string | null>(null);
  const [credentialSuccess, setCredentialSuccess] = useState<string | null>(null);

  const applyCatalog = useCallback((response: CatalogResponse, overwriteForm = false) => {
    setCatalog(response);
    if (formInitialized.current && !overwriteForm) return;
    formInitialized.current = true;
    const projects = response.projects;
    const products = response.products;
    const settings = response.settings;
    if (settings) {
      const parent = projects.find((project) => project.id === settings.parent_project_id);
      const parentTypeIds = new Set(parent?.types.map((type) => type.id) ?? []);
      const savedProduct = products.find((product) => product.id === settings.product_id);
      setProductId(savedProduct?.id ?? pickInitialProduct(products, parent ?? null));
      setParentId(settings.parent_project_id);
      setFeatureIds(settings.feature_type_ids.filter((id) => parentTypeIds.has(id)));
      const validChildren = settings.child_projects.filter((child) =>
        projects.some((project) => project.id === child.project_id),
      );
      const nextConfigs: ChildConfigMap = {};
      for (const child of validChildren) {
        const project = projects.find((item) => item.id === child.project_id);
        const typeIds = new Set(project?.types.map((type) => type.id) ?? []);
        nextConfigs[child.project_id] = {
          storyIds: child.story_type_ids.filter((id) => typeIds.has(id)),
          taskIds: child.task_type_ids.filter((id) => typeIds.has(id)),
        };
      }
      setChildConfigs(nextConfigs);
      setChildIds(validChildren.map((child) => child.project_id));
      setDeliveryMode(settings.delivery_mode ?? "relation");
      setCapacityNearPercent(String(settings.capacity_near_percent ?? 90));
      setCapacityOverPercent(String(settings.capacity_over_percent ?? 100));
      setEstimateUnderPercent(String(settings.estimate_under_percent ?? 95));
      return;
    }

    // First-run suggestion: pick the product and R&D project that carry features;
    // delivery projects stay unchecked until the admin confirms.
    const parentCandidates = projects.filter(
      (project) => autoFeatureTypes(project.types).length > 0,
    );
    const namedParent = parentCandidates.find((project) =>
      /产品研发|产品规划|研发项目|研发中心|规划|product|plan/i.test(project.name),
    );
    const suggestedParent =
      parentCandidates.length === 1 ? parentCandidates[0] : namedParent ?? null;
    setProductId(pickInitialProduct(products, suggestedParent));
    setParentId(suggestedParent?.id ?? "");
    setFeatureIds(suggestedParent ? autoFeatureTypes(suggestedParent.types) : []);
    setChildIds([]);
    setChildConfigs({});
    setDeliveryMode("relation");
  }, []);

  const loadCatalog = useCallback(
    async (refresh = false, overwriteForm = false) => {
      if (refresh) setCatalogRefreshing(true);
      else setLoading(true);
      setCatalogError(null);
      try {
        const response = await api.catalog(refresh);
        applyCatalog(response, overwriteForm);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return;
        }
        const apiError =
          err instanceof ApiError
            ? err
            : new ApiError(0, "UNKNOWN", errorMessage(err, "项目目录加载失败。"));
        if (catalog) {
          notify(apiError.message, "error");
        } else {
          setCatalogError(apiError);
        }
      } finally {
        setLoading(false);
        setCatalogRefreshing(false);
      }
    },
    [applyCatalog, catalog, notify, onSessionExpired],
  );

  useEffect(() => {
    void loadCatalog(false);
    // Only run once on mount; refreshes are explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setCredentialOpen(false);
    setCredentialToken("");
    setCredentialError(null);
    setCredentialSuccess(null);
  }, [session.active_team?.id]);

  const projects = catalog?.projects ?? [];
  const products = catalog?.products ?? [];
  const parentProject = projects.find((project) => project.id === parentId) ?? null;
  const selectedProduct = products.find((product) => product.id === productId) ?? null;

  const childrenCandidates = useMemo(() => {
    const needle = childSearch.trim().toLowerCase();
    return projects
      .filter((project) => project.id !== parentId)
      .filter((project) => {
        if (!needle) return true;
        return `${project.name} ${project.identifier}`.toLowerCase().includes(needle);
      })
      .slice()
      .sort((left, right) => {
        const leftSelected = childIds.includes(left.id) ? 0 : 1;
        const rightSelected = childIds.includes(right.id) ? 0 : 1;
        if (leftSelected !== rightSelected) return leftSelected - rightSelected;
        const leftReady =
          autoStoryTypes(left.types).length > 0 && autoTaskTypes(left.types).length > 0 ? 0 : 1;
        const rightReady =
          autoStoryTypes(right.types).length > 0 && autoTaskTypes(right.types).length > 0 ? 0 : 1;
        if (leftReady !== rightReady) return leftReady - rightReady;
        return left.name.localeCompare(right.name, "zh-CN");
      });
  }, [childIds, childSearch, parentId, projects]);

  const handleParentChange = (value: string) => {
    setParentId(value);
    setFormError(null);
    const project = projects.find((item) => item.id === value);
    setFeatureIds(project ? autoFeatureTypes(project.types) : []);
    if (!productId && project) {
      setProductId(pickInitialProduct(products, project));
    }
    setChildIds((current) => current.filter((id) => id !== value));
    setChildConfigs((current) => {
      if (!(value in current)) return current;
      const next = { ...current };
      delete next[value];
      return next;
    });
  };

  const handleProductChange = (value: string) => {
    setProductId(value);
    setFormError(null);
  };

  const toggleChild = (project: CatalogProject) => {
    setFormError(null);
    setChildIds((current) => {
      if (current.includes(project.id)) {
        return current.filter((id) => id !== project.id);
      }
      return [...current, project.id];
    });
    setChildConfigs((current) => {
      if (current[project.id]) return current;
      return {
        ...current,
        [project.id]: {
          storyIds: autoStoryTypes(project.types),
          taskIds: autoTaskTypes(project.types),
        },
      };
    });
  };

  const toggleChildType = (
    projectId: string,
    field: "storyIds" | "taskIds",
    typeId: string,
  ) => {
    setFormError(null);
    setChildConfigs((current) => {
      const config = current[projectId] ?? { storyIds: [], taskIds: [] };
      const values = config[field];
      return {
        ...current,
        [projectId]: {
          ...config,
          [field]: values.includes(typeId)
            ? values.filter((id) => id !== typeId)
            : [...values, typeId],
        },
      };
    });
  };

  const payload = useMemo<WorkspaceSettings>(() => {
    const childProjects: ChildProjectConfig[] = childIds.map((id) => ({
      project_id: id,
      story_type_ids: childConfigs[id]?.storyIds ?? [],
      task_type_ids: childConfigs[id]?.taskIds ?? [],
    }));
    return {
      product_id: productId || null,
      parent_project_id: parentId,
      requirement_type_ids: [],
      feature_type_ids: featureIds,
      child_projects: childProjects,
      delivery_mode: deliveryMode,
      capacity_near_percent: Number(capacityNearPercent),
      capacity_over_percent: Number(capacityOverPercent),
      estimate_under_percent: Number(estimateUnderPercent),
    };
  }, [
    capacityNearPercent,
    capacityOverPercent,
    childConfigs,
    childIds,
    deliveryMode,
    estimateUnderPercent,
    featureIds,
    parentId,
    productId,
  ]);

  const validateForm = (): string | null => {
    if (products.length === 0) return "当前账号下没有可用的产品管理产品，请先在产品管理中创建产品。";
    if (!productId) return "请选择产品管理中的产品，作为产品需求的来源。";
    if (!parentId) return "请先选择承载特性的研发项目。";
    if (featureIds.length === 0) return "请为研发项目选择至少一种「特性」类型。";
    if (childIds.length === 0) return "请至少选择一个交付项目，用于挂载用户故事与任务。";
    for (const id of childIds) {
      const project = projects.find((item) => item.id === id);
      const config = childConfigs[id];
      if (!config || config.storyIds.length === 0) {
        return `请为交付项目「${project?.name ?? id}」选择至少一种「用户故事」类型。`;
      }
      if (config.taskIds.length === 0) {
        return `请为交付项目「${project?.name ?? id}」选择至少一种「任务」类型。`;
      }
      if (config.storyIds.some((typeId) => config.taskIds.includes(typeId))) {
        return `交付项目「${project?.name ?? id}」的同一种类型不能同时作为用户故事和任务。`;
      }
    }
    const near = Number(capacityNearPercent);
    const over = Number(capacityOverPercent);
    if (!Number.isInteger(near) || near < 1 || near > 200) {
      return "接近满载提醒阈值应为 1–200 的整数百分比。";
    }
    if (!Number.isInteger(over) || over < 1 || over > 200) {
      return "超载阈值应为 1–200 的整数百分比。";
    }
    if (near > over) return "接近满载阈值不能高于超载阈值。";
    const under = Number(estimateUnderPercent);
    if (!Number.isInteger(under) || under < 1 || under > 100) {
      return "子项预估低于父项提醒阈值应为 1–100 的整数百分比。";
    }
    return null;
  };

  const saveAndSync = async () => {
    if (stage !== "idle") return;
    const validation = validateForm();
    if (validation) {
      setFormError(validation);
      return;
    }
    setFormError(null);
    setStage("saving");
    let saved = false;
    try {
      await api.saveSettings(payload);
      saved = true;
      setSavedOnce(true);
      await onSessionRefresh();
      setStage("syncing");
      const job = await startRefreshAndWait();
      if (!job) {
        setFormError(
          "配置已保存，刷新任务仍在进行中。可在右侧「数据缓存」查看进度，完成后所有页面会自动更新。",
        );
        return;
      }
      if (job.status === "succeeded") {
        navigate("/team");
      } else {
        await onSessionRefresh();
        setFormError(
          `配置已保存，但首次同步失败：${job.error?.message || "请稍后重试。"} 可在右侧「数据缓存」中点击「立即同步」。`,
        );
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      if (saved) {
        await onSessionRefresh();
        setFormError(
          `配置已保存，但首次同步失败：${errorMessage(err, "请稍后重试。")} 可在右侧「数据缓存」中点击「立即同步」。`,
        );
      } else {
        setFormError(errorMessage(err, "保存配置失败，请稍后重试。"));
      }
    } finally {
      setStage("idle");
    }
  };

  const manualSync = async () => {
    await startRefresh();
  };

  const updateTeamCredential = async () => {
    const team = session.active_team;
    if (credentialSaving || !team) return;
    const token = credentialToken.trim();
    if (token.length < 8) {
      setCredentialError("请输入有效的 PingCode 个人访问令牌。");
      return;
    }
    setCredentialSaving(true);
    setCredentialError(null);
    setCredentialSuccess(null);
    let saved = false;
    try {
      await api.updateTeamCredential(team.id, token, credentialExpires);
      saved = true;
      await api.switchTeam(team.id);
      await onSessionRefresh();
      setCredentialToken("");
      setCredentialExpires("");
      setCredentialSuccess(
        "当前团队的令牌已更新并通过目录读取验证，且已绑定到当前团队；之后也可用它登录进入该团队。其他团队不受影响。",
      );
      notify(`团队「${team.name}」的令牌已更新`, "success");
      await loadCatalog(true, true);
    } catch (err) {
      setCredentialError(
        saved
          ? `令牌已保存，但当前会话刷新失败：${errorMessage(err, "请刷新页面后重试。")}`
          : errorMessage(err, "更新团队令牌失败，请稍后重试。"),
      );
    } finally {
      setCredentialSaving(false);
    }
  };

  if (loading) {
    return (
      <div data-testid="settings-page">
        <SettingsHead
          refreshing={catalogRefreshing}
          onRefresh={() => void loadCatalog(true)}
          disabled
          teamName={session.active_team?.name}
          teamBaseUrl={session.active_team?.base_url}
          onSwitchTeam={() => navigate("/teams")}
        />
        <div className="settings-layout">
          <div className="settings-main">
            <div className="skeleton-block skeleton-settings-block" />
            <div className="skeleton-block skeleton-settings-block is-tall" />
          </div>
          <div className="settings-aside">
            <div className="skeleton-block skeleton-settings-aside" />
            <div className="skeleton-block skeleton-settings-aside" />
          </div>
        </div>
      </div>
    );
  }

  const credentialForm = !session.demo && session.can_manage ? (
    <div className="team-credential-form" data-testid="team-credential-form">
      {session.active_team &&
      ((session.active_team.token_permissions?.length ?? 0) > 0 ||
        session.active_team.token_checked_at) ? (
        <div className="team-token-meta" data-testid="team-token-meta">
          <span>
            令牌有效期：{session.active_team.token_expires_at || "未记录"}
          </span>
          <span>
            已确认权限：
            {session.active_team.token_permissions?.length
              ? session.active_team.token_permissions.join("、")
              : "待校验"}
          </span>
          {session.active_team.token_checked_at ? (
            <span>
              最近校验：
              {new Date(session.active_team.token_checked_at * 1000).toLocaleString("zh-CN")}
            </span>
          ) : null}
        </div>
      ) : null}
      <label htmlFor="team-credential-token">新的个人访问令牌</label>
      <input
        id="team-credential-token"
        data-testid="team-credential-input"
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        value={credentialToken}
        onChange={(event) => {
          setCredentialToken(event.target.value);
          setCredentialError(null);
          setCredentialSuccess(null);
        }}
        placeholder="仅用于当前团队，保存后不回显"
        disabled={credentialSaving}
      />
      <label htmlFor="team-credential-expires-input">令牌有效期（选填）</label>
      <input
        id="team-credential-expires-input"
        data-testid="team-credential-expires-input"
        type="date"
        value={credentialExpires}
        onChange={(event) => setCredentialExpires(event.target.value)}
        disabled={credentialSaving}
      />
      <p>
        只替换当前团队的数据读取令牌，并立即验证目录读取权限、记录该令牌确认过的权限与有效期；
        个人身份由当前会话确认，不会改变其他团队。PingCode 创建令牌时会显示有效期，建议一并记录。
      </p>
      {credentialError ? (
        <span
          className="team-credential-feedback is-error"
          role="alert"
          data-testid="team-credential-error"
        >
          {credentialError}
        </span>
      ) : null}
      {credentialSuccess ? (
        <span
          className="team-credential-feedback is-success"
          role="status"
          data-testid="team-credential-success"
        >
          {credentialSuccess}
        </span>
      ) : null}
      <button
        type="button"
        className="btn btn-secondary btn-block btn-small"
        onClick={() => void updateTeamCredential()}
        disabled={credentialSaving || credentialToken.trim().length < 8}
        data-testid="team-credential-submit"
      >
        {credentialSaving ? (
          <Loader2 size={14} className="spin" aria-hidden="true" />
        ) : (
          <ShieldCheck size={14} aria-hidden="true" />
        )}
        {credentialSaving ? "验证团队令牌中…" : "验证并更新令牌"}
      </button>
    </div>
  ) : null;

  if (catalogError) {
    return (
      <div data-testid="settings-page">
        <SettingsHead
          refreshing={catalogRefreshing}
          onRefresh={() => void loadCatalog(true)}
          disabled={catalogRefreshing}
          teamName={session.active_team?.name}
          teamBaseUrl={session.active_team?.base_url}
          onSwitchTeam={() => navigate("/teams")}
        />
        <div className={session.can_manage && !session.demo ? "settings-layout" : undefined}>
          <div className="settings-main">
            <div className="state-card error-state" role="alert">
              <span className="state-icon">
                <CircleAlert size={26} aria-hidden="true" />
              </span>
              <span className="eyebrow">CATALOG UNAVAILABLE</span>
              <h2>无法读取 PingCode 项目目录</h2>
              <p>{catalogError.message}</p>
              <div className="state-actions">
                <button type="button" className="btn btn-primary" onClick={() => void loadCatalog(false)}>
                  重试
                </button>
                <button type="button" className="btn btn-secondary" onClick={() => navigate("/team")}>
                  返回团队计划
                </button>
              </div>
            </div>
          </div>
          {credentialForm ? (
            <aside className="settings-aside">
              <section className="aside-card connection-card">
                <div className="aside-card-head">
                  <h3>更新本团队令牌</h3>
                </div>
                <p className="field-help">
                  如果当前团队绑定的令牌已过期或缺少上述权限，可在这里为「{session.active_team?.name || "当前团队"}」单独换一个有效令牌，其他团队不受影响。
                </p>
                {credentialForm}
              </section>
            </aside>
          ) : null}
        </div>
      </div>
    );
  }

  const workspace = session.workspace;
  const hasSavedSettings = workspace.has_settings;
  const isFirstSetup = !hasSavedSettings && !savedOnce;
  const syncBusy = refreshStarting || Boolean(refreshJob);
  const busy = stage !== "idle" || syncBusy;
  const stageLabel =
    stage === "saving" ? "正在保存配置…" : stage === "syncing" ? "正在同步 PingCode 数据…" : "保存并同步";
  const selectedChildProjects = childIds
    .map((id) => projects.find((project) => project.id === id))
    .filter((project): project is CatalogProject => Boolean(project));

  return (
    <div data-testid="settings-page">
      <SettingsHead
        refreshing={catalogRefreshing}
        onRefresh={() => void loadCatalog(true)}
        disabled={catalogRefreshing || busy}
        teamName={session.active_team?.name}
        teamBaseUrl={session.active_team?.base_url}
        onSwitchTeam={() => navigate("/teams")}
      />

      {isFirstSetup ? (
        <div className="onboarding-callout">
          <span className="onboarding-icon">
            <Sparkles size={19} aria-hidden="true" />
          </span>
          <div>
            <strong>首次配置：定义团队的任务管理关系</strong>
            <p>
              令牌已验证并安全保存。选择产品管理中的产品作为需求来源，再指定承载特性的研发项目和交付故事、任务的项目，确认对应的工作项类型。保存后会自动执行第一次同步，完成后其他成员即可免登录进入各自视图。
            </p>
          </div>
          <span className="onboarding-steps">1 选产品与项目 <ArrowRight size={12} /> 2 配类型角色 <ArrowRight size={12} /> 3 保存并同步</span>
        </div>
      ) : null}

      {projects.length === 0 ? (
        <div className="state-card empty-state">
          <span className="state-icon">
            <FolderKanban size={26} aria-hidden="true" />
          </span>
          <span className="eyebrow">NO PROJECTS</span>
          <h2>这个账号下没有可访问的项目</h2>
          <p>请确认个人访问令牌已授予项目和读取工作项的权限，然后刷新目录。</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={() => void loadCatalog(true)}>
              <RefreshCw size={16} aria-hidden="true" />
              刷新项目目录
            </button>
          </div>
        </div>
      ) : (
        <div className="settings-layout">
          <div className="settings-main">
            <section className="settings-card">
              <div className="settings-card-head">
                <span className="settings-step">01</span>
                <div>
                  <h2>产品与需求来源</h2>
                  <p>产品管理中的工单评审后转为产品需求；产品需求是追溯链的根节点，并通过 PingCode 原生关联挂接到研发项目特性。</p>
                </div>
              </div>
              <div className="form-field">
                <label htmlFor="ship-product">产品</label>
                <div className="select-field">
                  <Database size={17} aria-hidden="true" />
                  <select
                    id="ship-product"
                    data-testid="product-select"
                    value={productId}
                    onChange={(event) => handleProductChange(event.target.value)}
                    disabled={products.length === 0}
                  >
                    <option value="">请选择产品…</option>
                    {products.map((product) => (
                      <option key={product.id} value={product.id}>
                        {product.name}
                        {product.identifier ? `（${product.identifier}）` : ""}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" className="select-chevron" />
                </div>
                <p className="field-help">
                  产品需求与来源工单会从所选产品同步。这里不需要再配置「产品需求」工作项类型。
                </p>
              </div>
              {products.length === 0 ? (
                <div className="settings-inline-empty">
                  <Info size={16} aria-hidden="true" />
                  当前账号下没有可访问的产品管理产品，请先在产品管理中创建产品，然后刷新目录。
                </div>
              ) : selectedProduct ? (
                <div className="product-summary">
                  <strong>
                    {selectedProduct.name}
                    {selectedProduct.identifier ? <span>{selectedProduct.identifier}</span> : null}
                  </strong>
                  {selectedProduct.description ? <p>{selectedProduct.description}</p> : null}
                </div>
              ) : null}
            </section>

            <section className="settings-card">
              <div className="settings-card-head">
                <span className="settings-step">02</span>
                <div>
                  <h2>研发项目与特性</h2>
                  <p>选择承载特性的研发项目（如 RND 项目）。产品需求通过 PingCode 原生关联挂接到这里的特性，特性再按所选交付关系来源连接交付故事。</p>
                </div>
              </div>
              <div className="form-field">
                <label htmlFor="parent-project">研发项目</label>
                <div className="select-field">
                  <FolderKanban size={17} aria-hidden="true" />
                  <select
                    id="parent-project"
                    data-testid="parent-project-select"
                    value={parentId}
                    onChange={(event) => handleParentChange(event.target.value)}
                  >
                    <option value="">请选择研发项目…</option>
                    {projects.map((project) => (
                      <option key={project.id} value={project.id}>
                        {project.name}
                        {project.identifier ? `（${project.identifier}）` : ""} · {templateLabel(project.template_type)}
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={15} aria-hidden="true" className="select-chevron" />
                </div>
                <p className="field-help">
                  通常选择 RND 或负责产品研发的项目；它承载特性，不作为交付项目。
                </p>
              </div>
              {parentProject ? (
                <div className="parent-role-grid single-role">
                  <RoleTypeCard
                    role="feature"
                    title="特性类型"
                    description="由研发项目承载；通过 PingCode 关联挂接产品需求，按团队交付关系来源挂接用户故事。"
                    types={parentProject.types}
                    selectedIds={featureIds}
                    onToggle={(typeId) => {
                      setFormError(null);
                      setFeatureIds((current) =>
                        current.includes(typeId)
                          ? current.filter((id) => id !== typeId)
                          : [...current, typeId],
                      );
                    }}
                  />
                </div>
              ) : (
                <div className="settings-inline-empty">
                  <Info size={16} aria-hidden="true" />
                  选择研发项目后，这里会显示它的工作项类型，供你映射特性。
                </div>
              )}
            </section>

            <section className="settings-card">
              <div className="settings-card-head">
                <span className="settings-step">03</span>
                <div>
                  <h2>交付项目与执行层类型</h2>
                  <p>勾选实际承接交付的项目，并为每个项目指定「用户故事」与「任务」对应的工作项类型。</p>
                </div>
                <span className="settings-count-badge">已选 {childIds.length} 个</span>
              </div>
              <div className="child-search-row">
                <div className="search-box settings-search">
                  <Search size={16} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="搜索项目名称或编号…"
                    aria-label="搜索交付项目"
                    value={childSearch}
                    onChange={(event) => setChildSearch(event.target.value)}
                  />
                </div>
                <span className="child-search-hint">未勾选的项目不会同步，也不会出现在看板里。</span>
              </div>
              {childrenCandidates.length === 0 ? (
                <div className="settings-inline-empty">
                  <Search size={16} aria-hidden="true" />
                  {childSearch.trim() ? "没有匹配的项目，试试其他关键字。" : "请先在上方选择父项目。"}
                </div>
              ) : (
                <div className="child-project-list">
                  {childrenCandidates.map((project) => {
                    const selected = childIds.includes(project.id);
                    const config = childConfigs[project.id] ?? { storyIds: [], taskIds: [] };
                    const readyAuto =
                      autoStoryTypes(project.types).length > 0 && autoTaskTypes(project.types).length > 0;
                    return (
                      <article
                        key={project.id}
                        className={cn("child-project-card", selected && "is-selected")}
                        data-testid={`child-project-${project.id}`}
                      >
                        <div className="child-project-head">
                          <button
                            type="button"
                            role="checkbox"
                            aria-checked={selected}
                            aria-label={`${selected ? "取消选择" : "选择"}交付项目 ${project.name}`}
                            className={cn("child-check", selected && "is-checked")}
                            onClick={() => toggleChild(project)}
                            data-testid={`child-toggle-${project.id}`}
                          >
                            {selected ? <Check size={14} aria-hidden="true" /> : null}
                          </button>
                          <button type="button" className="child-project-info" onClick={() => toggleChild(project)}>
                            <span className="child-project-title">
                              <strong>{project.name}</strong>
                              {project.identifier ? <span className="project-code">{project.identifier}</span> : null}
                              <span className="template-pill">{templateLabel(project.template_type)}</span>
                              {readyAuto ? (
                                <span className="auto-match-pill">
                                  <Sparkles size={11} aria-hidden="true" />
                                  可自动匹配类型
                                </span>
                              ) : (
                                <span className="manual-match-pill">需手动选择类型</span>
                              )}
                            </span>
                            <small>
                              {project.types.length > 0
                                ? `可用类型：${project.types.map((type) => type.name).join("、")}`
                                : "没有可用的工作项类型"}
                            </small>
                          </button>
                          {selected ? (
                            <span className="child-selected-badge">
                              <Check size={12} aria-hidden="true" />
                              已纳入
                            </span>
                          ) : null}
                        </div>
                        {selected ? (
                          <div className="child-role-config">
                            <RoleTypeCard
                              role="story"
                              title="用户故事类型"
                              description="按团队交付关系来源挂接到研发项目特性的交付项。"
                              types={project.types}
                              selectedIds={config.storyIds}
                              onToggle={(typeId) => toggleChildType(project.id, "storyIds", typeId)}
                            />
                            <RoleTypeCard
                              role="task"
                              title="任务类型"
                              description="故事下的执行任务，可多层嵌套。"
                              types={project.types}
                              selectedIds={config.taskIds}
                              onToggle={(typeId) => toggleChildType(project.id, "taskIds", typeId)}
                            />
                          </div>
                        ) : null}
                      </article>
                    );
                  })}
                </div>
              )}
            </section>

            <section
              className="settings-card"
              id="delivery-relations"
              data-testid="delivery-mode-card"
            >
              <div className="settings-card-head">
                <span className="settings-step">04</span>
                <div>
                  <h2>交付关系来源</h2>
                  <p>
                    决定研发项目的特性如何连接交付项目的用户故事。该选择按团队保存，切换后保存并同步即可生效。
                  </p>
                </div>
              </div>
              <div
                className="delivery-mode-grid"
                role="radiogroup"
                aria-label="特性到交付用户故事的关系来源"
              >
                <button
                  type="button"
                  role="radio"
                  aria-checked={deliveryMode === "relation"}
                  className={cn(
                    "delivery-mode-option",
                    deliveryMode === "relation" && "is-selected",
                  )}
                  onClick={() => {
                    setDeliveryMode("relation");
                    setFormError(null);
                  }}
                  data-testid="delivery-mode-relation"
                >
                  <span className="delivery-mode-radio" aria-hidden="true">
                    {deliveryMode === "relation" ? <Check size={12} /> : null}
                  </span>
                  <span className="delivery-mode-copy">
                    <strong>
                      RND 特性关联
                      <span className="delivery-mode-tag">默认</span>
                    </strong>
                    <small>
                      读取特性在 PingCode 中建立的标准「关联」工作项，自动作为交付故事展开，无需逐条本地维护。
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={deliveryMode === "parent"}
                  className={cn(
                    "delivery-mode-option",
                    deliveryMode === "parent" && "is-selected",
                  )}
                  onClick={() => {
                    setDeliveryMode("parent");
                    setFormError(null);
                  }}
                  data-testid="delivery-mode-parent"
                >
                  <span className="delivery-mode-radio" aria-hidden="true">
                    {deliveryMode === "parent" ? <Check size={12} /> : null}
                  </span>
                  <span className="delivery-mode-copy">
                    <strong>子工作项（父子关系）</strong>
                    <small>
                      把交付项目的用户故事配置为研发项目特性的子工作项，读取 PingCode 的父子关系。
                    </small>
                  </span>
                </button>
                <button
                  type="button"
                  role="radio"
                  aria-checked={deliveryMode === "local"}
                  className={cn(
                    "delivery-mode-option",
                    deliveryMode === "local" && "is-selected",
                  )}
                  onClick={() => {
                    setDeliveryMode("local");
                    setFormError(null);
                  }}
                  data-testid="delivery-mode-local"
                >
                  <span className="delivery-mode-radio" aria-hidden="true">
                    {deliveryMode === "local" ? <Check size={12} /> : null}
                  </span>
                  <span className="delivery-mode-copy">
                    <strong>本地手工关联（兼容）</strong>
                    <small>
                      使用当前团队手工维护的「特性 → 用户故事」关联，适合无法修改 PingCode 关系的团队或旧数据。
                    </small>
                  </span>
                </button>
              </div>
              {deliveryMode === "local" ? (
                <div className="delivery-mode-note">
                  <span>本地手工关联不会写入 PingCode，只影响当前团队。</span>
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => navigate("/links")}
                    data-testid="manage-local-links-button"
                  >
                    管理本地交付关联
                  </button>
                </div>
              ) : (
                <div className="delivery-mode-note">
                  <span>
                    {deliveryMode === "relation"
                      ? "只读取 PingCode 关系类型为「关联」的工作项；工作项下方的故事 → 任务仍按父子关系展开。"
                      : "父子关系来自 PingCode 的父工作项字段；工作项下方的故事 → 任务仍按父子关系展开。"}
                  </span>
                </div>
              )}
            </section>

            <section className="settings-card" data-testid="planning-standards-card">
              <div className="settings-card-head">
                <span className="settings-step">05</span>
                <div>
                  <h2>规划检查标准</h2>
                  <p>本地判断标准，只影响 Traceboard 的检查和提醒，不会写回 PingCode。</p>
                </div>
              </div>
              <p className="field-help auto-capacity-note" data-testid="auto-capacity-note">
                工作日与工时由交付项目迭代的开始/结束日期自动计算：周一至周五计工作日，每个工作日按 8
                小时计；暂不扣除法定节假日和请假。无需手工填写每日工时或每周工作天数。
              </p>
              <div className="planning-standards-grid">
                <label className="standard-field" htmlFor="capacity-near-percent">
                  <span>接近满载提醒阈值</span>
                  <div className="standard-input-wrap">
                    <input
                      id="capacity-near-percent"
                      data-testid="capacity-near-input"
                      type="number"
                      min={1}
                      max={200}
                      step={1}
                      value={capacityNearPercent}
                      onChange={(event) => setCapacityNearPercent(event.target.value)}
                    />
                    <small>%</small>
                  </div>
                  <p>成员任务工时达到 Sprint 可用工时的该比例时，显示暖色提醒。</p>
                </label>
                <label className="standard-field" htmlFor="capacity-over-percent">
                  <span>超载阈值</span>
                  <div className="standard-input-wrap">
                    <input
                      id="capacity-over-percent"
                      data-testid="capacity-over-input"
                      type="number"
                      min={1}
                      max={200}
                      step={1}
                      value={capacityOverPercent}
                      onChange={(event) => setCapacityOverPercent(event.target.value)}
                    />
                    <small>%</small>
                  </div>
                  <p>超过该比例时标为超载；不能低于接近满载阈值。</p>
                </label>
                <label className="standard-field" htmlFor="estimate-under-percent">
                  <span>子项预估低于父项提醒阈值</span>
                  <div className="standard-input-wrap">
                    <input
                      id="estimate-under-percent"
                      data-testid="estimate-under-input"
                      type="number"
                      min={1}
                      max={100}
                      step={1}
                      value={estimateUnderPercent}
                      onChange={(event) => setEstimateUnderPercent(event.target.value)}
                    />
                    <small>%</small>
                  </div>
                  <p>季度规划中，直属子项预估合计低于父项预估的该比例时提醒；超出父项始终标为错误。</p>
                </label>
              </div>
              <p className="field-help standards-help">
                Sprint 负荷只统计归属当前 Sprint 的叶子任务预估；故事预估只用于季度规划中的拆分闭环核对，避免重复计算。
              </p>
            </section>
          </div>

          <aside className="settings-aside">
            <section className="aside-card connection-card">
              <div className="aside-card-head">
                <h3>连接信息</h3>
                {session.demo ? <span className="demo-badge">DEMO</span> : <span className="live-badge">已连接</span>}
              </div>
              <div className="connection-user">
                <span className={`avatar ${avatarTone(session.user.id || session.user.name)}`}>
                  {initials(session.user.name)}
                </span>
                <div>
                  <strong>{session.user.name}</strong>
                  <small>{session.user.email || (session.demo ? "演示工作区" : session.user.username || "PingCode 用户")}</small>
                </div>
              </div>
              <div className="connection-row">
                <span>
                  <Server size={14} aria-hidden="true" />
                  API 根地址
                </span>
                <code title={session.base_url}>{session.demo ? "内置演示数据" : session.base_url}</code>
              </div>
              <div className="connection-row">
                <span>
                  <KeyRound size={14} aria-hidden="true" />
                  鉴权方式
                </span>
                <strong>个人访问令牌（服务端加密）</strong>
              </div>
              <div className="connection-row">
                <span>
                  <Database size={14} aria-hidden="true" />
                  项目目录刷新于
                </span>
                <strong>{formatEpoch(catalog?.fetched_at ?? workspace.catalog_synced_at)}</strong>
              </div>
              {!session.demo && session.can_manage ? (
                <div className="team-credential">
                  <button
                    type="button"
                    className="team-credential-toggle"
                    aria-expanded={credentialOpen}
                    onClick={() => {
                      setCredentialOpen((current) => !current);
                      setCredentialError(null);
                      setCredentialSuccess(null);
                    }}
                    data-testid="team-credential-toggle"
                  >
                    <KeyRound size={14} aria-hidden="true" />
                    <span>{credentialOpen ? "收起令牌更新" : "更新本团队令牌"}</span>
                    <ChevronDown
                      size={14}
                      aria-hidden="true"
                      className={cn("team-credential-chevron", credentialOpen && "is-open")}
                    />
                  </button>
                  {credentialOpen ? credentialForm : null}
                </div>
              ) : null}
              {session.demo ? (
                <p className="aside-note">演示工作区每次进入都会重置示例数据，方便反复体验。</p>
              ) : null}
            </section>

            <section className="aside-card cache-card">
              <div className="aside-card-head">
                <h3>数据缓存</h3>
              </div>
              <div className="cache-status">
                <div className="cache-row">
                  <span>最近同步</span>
                  <strong>{formatSyncTime(workspace.synced_at)}</strong>
                </div>
                <div className="cache-row">
                  <span>数据范围</span>
                  <strong>产品需求与来源工单 · 所选项目工作项</strong>
                </div>
              </div>
              {hasSavedSettings ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-block"
                  onClick={() => void manualSync()}
                  disabled={busy}
                >
                  <RefreshCw size={15} className={syncBusy ? "spin" : undefined} aria-hidden="true" />
                  {refreshJob ? `同步中 ${refreshJob.progress}%` : refreshStarting ? "提交中…" : "立即同步"}
                </button>
              ) : (
                <p className="aside-note">保存配置后会自动首次同步。</p>
              )}
              <p className="aside-note">同步只读取 PingCode，不会创建、修改或删除任何远端数据。</p>
            </section>

            <section className="aside-card tips-card">
              <div className="aside-card-head">
                <h3>配置提示</h3>
              </div>
              <ul className="tips-list">
                <li>
                  <Workflow size={15} aria-hidden="true" />
                  看板按「工单 → 产品需求 → 特性 → 用户故事 → 任务」组织。
                </li>
                <li>
                  <ShieldCheck size={15} aria-hidden="true" />
                  产品需求 ↔ 特性来自 PingCode 原生关联；特性 → 用户故事按团队数据源选择的交付关系来源读取。
                </li>
                <li>
                  <UserRound size={15} aria-hidden="true" />
                  研发项目不能再选为交付项目；它只承载特性。
                </li>
              </ul>
            </section>
          </aside>
        </div>
      )}

      {projects.length > 0 ? (
        <div className="settings-save-bar">
          <div className="settings-save-summary">
            {formError ? (
              <div className="save-error" role="alert" data-testid="settings-error">
                <CircleAlert size={17} aria-hidden="true" />
                <span>{formError}</span>
              </div>
            ) : (
              <div className="save-summary">
                <span className="save-summary-icon">
                  <Check size={16} aria-hidden="true" />
                </span>
                <div>
                  <strong>
                    {selectedProduct ? selectedProduct.name : "尚未选择产品"} ·{" "}
                    {parentProject ? parentProject.name : "尚未选择研发项目"} ·{" "}
                    {selectedChildProjects.length} 个交付项目
                  </strong>
                  <small>
                    保存后将按当前配置同步产品需求、来源工单及所选项目的工作项；切换交付关系来源不会删除已有本地关联。
                  </small>
                </div>
              </div>
            )}
          </div>
          <div className="settings-save-actions">
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => navigate("/team")}
              disabled={busy}
            >
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary save-settings-button"
              onClick={() => void saveAndSync()}
              disabled={busy}
              data-testid="save-settings-button"
            >
              {busy ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Save size={16} aria-hidden="true" />}
              {stageLabel}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function SettingsHead({
  refreshing,
  onRefresh,
  disabled,
  teamName,
  teamBaseUrl,
  onSwitchTeam,
}: {
  refreshing: boolean;
  onRefresh: () => void;
  disabled: boolean;
  teamName?: string;
  teamBaseUrl?: string;
  onSwitchTeam: () => void;
}) {
  return (
    <>
      <div className="page-head plan-head">
        <div>
          <div className="plan-crumbs">
            <span>数据源</span>
            <span>/</span>
            <strong>连接与映射</strong>
          </div>
          <h1>数据源与设置</h1>
          <p>连接产品管理中的产品，指定承载特性的研发项目与交付故事、任务的项目。</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="btn btn-quiet"
            onClick={onRefresh}
            disabled={disabled}
            data-testid="refresh-catalog-button"
          >
            <RefreshCw size={16} className={refreshing ? "spin" : undefined} aria-hidden="true" />
            {refreshing ? "刷新中…" : "刷新目录"}
          </button>
        </div>
      </div>
      {teamName ? (
        <div className="team-settings-context" data-testid="settings-team-context">
          <span className="team-settings-context-icon">
            <Workflow size={18} aria-hidden="true" />
          </span>
          <div className="team-settings-context-copy">
            <span className="eyebrow">CURRENT TEAM · 当前团队配置</span>
            <strong data-testid="settings-team-name">正在配置团队：{teamName}</strong>
            <p>
              这里的令牌、产品、研发/交付项目、工作项类型、规划标准和交付关系来源只属于这个团队，
              不会与其他团队共用。
            </p>
            {teamBaseUrl ? (
              <small>
                <Server size={12} aria-hidden="true" />
                PingCode API 根地址：{teamBaseUrl}
              </small>
            ) : null}
          </div>
          <button
            type="button"
            className="btn btn-quiet btn-small"
            onClick={onSwitchTeam}
            data-testid="settings-switch-team"
          >
            切换团队
          </button>
        </div>
      ) : null}
    </>
  );
}
