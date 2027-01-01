import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  ArrowRight,
  CheckCircle2,
  CircleAlert,
  Loader2,
  Link2,
  Link2Off,
  Plus,
  Quote,
  RefreshCw,
  Search,
  Sparkles,
  Trash2,
  TriangleAlert,
  Workflow,
  X,
} from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { LinkPicker } from "../components/LinkPicker";
import { useToast } from "../components/Toast";
import type {
  AuthSession,
  LinkRow,
  LinksResponse,
  LinkSuggestion,
  LinkSuggestionsResponse,
  WorkitemSummary,
} from "../types";
import {
  avatarTone,
  cn,
  formatCreatedAt,
  formatShortDate,
  initials,
  projectTone,
  ROLE_SHORT,
} from "../utils";

interface LinksPageProps {
  session: AuthSession;
  onSessionExpired: (message: string) => void;
  dataRevision?: number;
}

function WorkitemMini({
  item,
  fallbackRole,
}: {
  item: WorkitemSummary | null;
  fallbackRole: "feature" | "story";
}) {
  if (!item) {
    return (
      <div className="link-workitem is-missing">
        <span className="missing-inline">
          <CircleAlert size={14} aria-hidden="true" />
          工作项已不可用
        </span>
      </div>
    );
  }
  return (
    <div className="link-workitem">
      <div className="link-workitem-top">
        <span className={`role-tag role-${item.role === "other" ? fallbackRole : item.role}`}>
          {item.role === "other" ? (fallbackRole === "feature" ? "非特性" : "非故事") : ROLE_SHORT[item.role]}
        </span>
        <span className="work-key">{item.key}</span>
        <span className={`project-pill project-pill-compact project-${projectTone(item.project.id)}`}>
          <span className="project-dot" />
          {item.project.name}
        </span>
      </div>
      <strong title={item.title}>{item.title}</strong>
      <div className="link-workitem-meta">
        <span>
          {item.assignee ? (
            <>
              <span className={`avatar avatar-xxs ${avatarTone(item.assignee.id || item.assignee.name)}`}>
                {initials(item.assignee.name)}
              </span>
              {item.assignee.name}
            </>
          ) : (
            "未分配"
          )}
        </span>
        <span>
          {formatShortDate(item.start)} – {formatShortDate(item.due)}
        </span>
      </div>
    </div>
  );
}

function LinkCard({ link }: { link: LinkRow }) {
  return (
    <div className="link-card-flow" aria-hidden="true">
      <span className="link-flow-line" />
      <span className="link-flow-icon">
        <ArrowRight size={16} />
      </span>
      <span className="link-flow-line" />
      <small>本地关联</small>
    </div>
  );
}

function SuggestionCard({
  suggestion,
  onAdopt,
  adopting,
}: {
  suggestion: LinkSuggestion;
  onAdopt: () => void;
  adopting: boolean;
}) {
  return (
    <article className="suggestion-card" data-testid={`suggestion-${suggestion.feature.id}-${suggestion.story.id}`}>
      <div className="suggestion-pair">
        <div className="suggestion-side">
          <span className="suggestion-side-label">研发项目 · 特性</span>
          <WorkitemMini item={suggestion.feature} fallbackRole="feature" />
        </div>
        <div className="suggestion-arrow">
          <ArrowRight size={19} aria-hidden="true" />
        </div>
        <div className="suggestion-side">
          <span className="suggestion-side-label">交付项目 · 用户故事</span>
          <WorkitemMini item={suggestion.story} fallbackRole="story" />
        </div>
      </div>
      <div className="suggestion-evidence">
        <span className="evidence-icon">
          <Quote size={16} aria-hidden="true" />
        </span>
        <div>
          <span className="evidence-label">
            {suggestion.field === "title" ? "在故事标题中" : "在故事描述中"}发现特性编号{" "}
            <code>{suggestion.matched_key}</code>
          </span>
          <p>{suggestion.evidence}</p>
        </div>
        <button
          type="button"
          className="btn btn-primary btn-small"
          onClick={onAdopt}
          disabled={adopting}
          data-testid={`adopt-${suggestion.feature.id}-${suggestion.story.id}`}
        >
          {adopting ? <Loader2 size={15} className="spin" aria-hidden="true" /> : <Link2 size={15} aria-hidden="true" />}
          {adopting ? "正在关联…" : "采用关联"}
        </button>
      </div>
    </article>
  );
}

export function LinksPage({ session, onSessionExpired, dataRevision = 0 }: LinksPageProps) {
  const navigate = useNavigate();
  const { notify } = useToast();
  const [searchParams, setSearchParams] = useSearchParams();
  const [linksData, setLinksData] = useState<LinksResponse | null>(null);
  const [suggestionsData, setSuggestionsData] = useState<LinkSuggestionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<ApiError | null>(null);
  const [tab, setTab] = useState<"links" | "suggestions">("links");
  const [search, setSearch] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [initialFeatureId, setInitialFeatureId] = useState<string | null>(null);
  const [initialStoryId, setInitialStoryId] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [deletingKey, setDeletingKey] = useState<string | null>(null);
  const [adoptingKey, setAdoptingKey] = useState<string | null>(null);
  const dataRevisionRef = useRef(dataRevision);

  const load = useCallback(
    async (silent = false) => {
      if (silent) setRefreshing(true);
      else setLoading(true);
      setLoadError(null);
      try {
        const [links, suggestions] = await Promise.all([
          api.links(),
          api.linkSuggestions(),
        ]);
        setLinksData(links);
        setSuggestionsData(suggestions);
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return;
        }
        setLoadError(
          err instanceof ApiError
            ? err
            : new ApiError(0, "UNKNOWN", errorMessage(err, "加载跨项目关联失败。")),
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [onSessionExpired],
  );

  useEffect(() => {
    void load(false);
  }, [load]);

  useEffect(() => {
    if (dataRevisionRef.current === dataRevision) return;
    dataRevisionRef.current = dataRevision;
    void load(true);
  }, [dataRevision, load]);

  useEffect(() => {
    const queryFeature = searchParams.get("feature");
    const queryStory = searchParams.get("story");
    if (!queryFeature && !queryStory) return;
    setInitialFeatureId(queryFeature);
    setInitialStoryId(queryStory);
    setPickerOpen(true);
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  const links = linksData?.links ?? [];
  const suggestions = suggestionsData?.suggestions ?? [];

  const filteredLinks = useMemo(() => {
    const needle = search.trim().toLowerCase();
    if (!needle) return links;
    return links.filter((link) => {
      const haystack = [
        link.feature?.key,
        link.feature?.title,
        link.feature?.project.name,
        link.feature?.assignee?.name,
        link.story?.key,
        link.story?.title,
        link.story?.project.name,
        link.story?.assignee?.name,
        link.feature_id,
        link.story_id,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      return haystack.includes(needle);
    });
  }, [links, search]);

  const openPicker = () => {
    setInitialFeatureId(null);
    setInitialStoryId(null);
    setPickerOpen(true);
  };

  const handleCreated = async () => {
    await load(true);
  };

  const removeLink = async (link: LinkRow) => {
    const key = `${link.feature_id}|${link.story_id}`;
    setDeletingKey(key);
    try {
      await api.deleteLink(link.feature_id, link.story_id);
      setPendingDelete(null);
      await load(true);
      notify("已移除本地跨项目关联，PingCode 工作项未受影响", "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
      } else {
        notify(errorMessage(err, "移除关联失败。"), "error");
        await load(true);
      }
    } finally {
      setDeletingKey(null);
    }
  };

  const adoptSuggestion = async (suggestion: LinkSuggestion) => {
    const key = `${suggestion.feature.id}|${suggestion.story.id}`;
    setAdoptingKey(key);
    try {
      await api.addLink(suggestion.feature.id, suggestion.story.id);
      notify(`已采用候选：${suggestion.feature.key} → ${suggestion.story.key}`, "success");
      await load(true);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
      } else if (err instanceof ApiError && err.code === "LINK_EXISTS") {
        notify("该关联已经存在，已为你刷新列表", "info");
        await load(true);
      } else {
        notify(errorMessage(err, "采用候选关联失败。"), "error");
      }
    } finally {
      setAdoptingKey(null);
    }
  };

  if (loading) {
    return (
      <div data-testid="links-page">
        <LinksHead
          refreshing={refreshing}
          onRefresh={() => load(true)}
          onNew={openPicker}
        />
        <div className="links-loading" aria-busy="true">
          <div className="skeleton-block skeleton-link-banner" />
          <div className="skeleton-block skeleton-filter" />
          <div className="skeleton-block skeleton-link-card" />
          <div className="skeleton-block skeleton-link-card" />
          <div className="skeleton-block skeleton-link-card" />
        </div>
      </div>
    );
  }

  if (loadError) {
    return (
      <div data-testid="links-page">
        <LinksHead
          refreshing={refreshing}
          onRefresh={() => load(true)}
          onNew={openPicker}
        />
        <div className="state-card error-state" role="alert">
          <span className="state-icon">
            <CircleAlert size={26} aria-hidden="true" />
          </span>
          <span className="eyebrow">COULD NOT LOAD</span>
          <h2>跨项目关联加载失败</h2>
          <p>{loadError.message}</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={() => load(false)}>
              重新加载
            </button>
            {loadError.code === "SETTINGS_REQUIRED" || loadError.code === "SYNC_REQUIRED" ? (
              <button type="button" className="btn btn-secondary" onClick={() => navigate("/settings")}>
                前往数据源设置
              </button>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="links-page">
      <LinksHead
        refreshing={refreshing}
        onRefresh={() => load(true)}
        onNew={openPicker}
      />

      <div className="link-explainer">
        <span className="link-explainer-icon">
          <Workflow size={21} aria-hidden="true" />
        </span>
        <div>
          <strong>本地手工关联什么时候使用？</strong>
          <p>
            这里仅作为兼容方式：当无法在 PingCode 中维护「关联」或子工作项关系时，可在本地手工连接「研发项目特性 → 交付项目用户故事」。
            只有团队数据源的「交付关系来源」选择「本地手工关联」时，这些关系才参与追溯树；原始工作项不会被修改。
          </p>
        </div>
        <span className="local-badge">
          <Link2 size={13} aria-hidden="true" />
          只写本地 SQLite
        </span>
      </div>

      <div className="link-tabs" role="tablist" aria-label="关联视图">
        <button
          type="button"
          role="tab"
          aria-selected={tab === "links"}
          className={cn(tab === "links" && "is-active")}
          onClick={() => setTab("links")}
          data-testid="links-tab-links"
        >
          <Link2 size={16} aria-hidden="true" />
          已建立关联
          <span className="tab-count">{linksData?.count ?? 0}</span>
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === "suggestions"}
          className={cn(tab === "suggestions" && "is-active")}
          onClick={() => setTab("suggestions")}
          data-testid="links-tab-suggestions"
        >
          <Sparkles size={16} aria-hidden="true" />
          智能候选
          <span className={cn("tab-count", suggestions.length > 0 && "is-highlight")}>
            {suggestions.length}
          </span>
        </button>
      </div>

      {tab === "links" ? (
        <section className="links-panel" aria-label="已建立的跨项目关联">
          {links.length > 0 ? (
            <>
              <div className="links-toolbar">
                <div className="search-box">
                  <Search size={17} aria-hidden="true" />
                  <input
                    type="search"
                    placeholder="搜索特性、故事、编号或项目…"
                    aria-label="搜索已建立关联"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                    data-testid="links-search"
                  />
                  {search ? (
                    <button type="button" aria-label="清空关联搜索" onClick={() => setSearch("")}>
                      <X size={15} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
                <span className="links-count-line">
                  显示 {filteredLinks.length} / {links.length} 条
                  {linksData && linksData.invalid_count > 0 ? (
                    <span className="invalid-count">
                      <TriangleAlert size={14} aria-hidden="true" />
                      {linksData.invalid_count} 条已失效
                    </span>
                  ) : null}
                </span>
              </div>
              {filteredLinks.length === 0 ? (
                <div className="inline-empty">
                  <Search size={18} aria-hidden="true" />
                  没有符合搜索条件的关联。
                  <button type="button" className="text-btn" onClick={() => setSearch("")}>
                    清除搜索
                  </button>
                </div>
              ) : (
                <div className="links-list">
                  <div className="links-list-head" aria-hidden="true">
                    <span>研发项目 · 特性</span>
                    <span />
                    <span>交付项目 · 用户故事</span>
                    <span>建立信息 / 操作</span>
                  </div>
                  {filteredLinks.map((link) => {
                    const key = `${link.feature_id}|${link.story_id}`;
                    const deleting = deletingKey === key;
                    return (
                      <article
                        key={key}
                        className={cn("link-row", !link.valid && "is-invalid")}
                        data-testid={`link-row-${link.feature_id}-${link.story_id}`}
                        data-valid={link.valid}
                      >
                        <WorkitemMini item={link.feature} fallbackRole="feature" />
                        <LinkCard link={link} />
                        <WorkitemMini item={link.story} fallbackRole="story" />
                        <div className="link-row-actions">
                          {link.valid ? (
                            <span className="link-created">
                              <strong>{link.created_by_name || "本地用户"}</strong>
                              <small>{formatCreatedAt(link.created_at)}</small>
                            </span>
                          ) : (
                            <span className="link-invalid-reason" title={link.reason || undefined}>
                              <TriangleAlert size={14} aria-hidden="true" />
                              {link.reason || "关联已失效"}
                            </span>
                          )}
                          <button
                            type="button"
                            className={cn("remove-link-btn", pendingDelete === key && "is-confirming")}
                            onClick={() => {
                              if (pendingDelete === key) void removeLink(link);
                              else setPendingDelete(key);
                            }}
                            disabled={deleting}
                            data-testid={`remove-link-${link.feature_id}-${link.story_id}`}
                          >
                            {deleting ? (
                              <Loader2 size={14} className="spin" aria-hidden="true" />
                            ) : pendingDelete === key ? (
                              <Link2Off size={14} aria-hidden="true" />
                            ) : (
                              <Trash2 size={14} aria-hidden="true" />
                            )}
                            {deleting ? "移除中…" : pendingDelete === key ? "确认移除" : "移除"}
                          </button>
                        </div>
                      </article>
                    );
                  })}
                </div>
              )}
            </>
          ) : (
            <div className="state-card empty-state links-empty-state" data-testid="links-empty">
              <span className="state-icon">
                <Link2 size={26} aria-hidden="true" />
              </span>
              <span className="eyebrow">BUILD THE TRACE CHAIN</span>
              <h2>还没有本地跨项目关联</h2>
              <p>
                从一个研发项目特性开始，连接到交付它的用户故事。建立第一条关联后，计划看板就能展示跨项目的完整追溯链。
              </p>
              <div className="state-actions">
                <button type="button" className="btn btn-primary" onClick={openPicker}>
                  <Plus size={16} aria-hidden="true" />
                  创建第一条关联
                </button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <section className="links-panel" aria-label="智能候选关联">
          <div className="suggestion-note">
            <span className="suggestion-note-icon">
              <Sparkles size={17} aria-hidden="true" />
            </span>
            <p>
              <strong>确定性、可解释的候选。</strong>{" "}
              系统扫描交付故事的标题与描述：如果完整出现了某个研发项目特性的工作项编号（例如 <code>NOVA-203</code>），
              就把它列为候选。不会猜测、不会调用外部 AI，确认后才写入本地关联。
            </p>
          </div>
          {suggestions.length > 0 ? (
            <div className="suggestions-list">
              {suggestions.map((suggestion) => {
                const key = `${suggestion.feature.id}|${suggestion.story.id}`;
                return (
                  <SuggestionCard
                    key={key}
                    suggestion={suggestion}
                    adopting={adoptingKey === key}
                    onAdopt={() => void adoptSuggestion(suggestion)}
                  />
                );
              })}
            </div>
          ) : (
            <div className="state-card empty-state suggestion-empty-state" data-testid="suggestions-empty">
              <span className="state-icon state-icon-success">
                <CheckCircle2 size={26} aria-hidden="true" />
              </span>
              <span className="eyebrow">ALL CLEAR</span>
              <h2>没有新的候选关联</h2>
              <p>
                当前所有在故事文本中明确提到编号的特性关联都已建立。你也可以手动选择特性与故事来创建关联。
              </p>
              <div className="state-actions">
                <button type="button" className="btn btn-primary" onClick={openPicker}>
                  <Plus size={16} aria-hidden="true" />
                  手动新建关联
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      <div className="links-footnote">
        <span>
          <Link2 size={14} aria-hidden="true" />
          关联只保存在 Traceboard 服务端 SQLite
        </span>
        <span>
          <RefreshCw size={14} aria-hidden="true" />
          同步 PingCode 后，失效的缓存引用会被标记但不会自动删除
        </span>
        {!session.demo ? <span>当前修改将记录为 {session.user.name}</span> : null}
      </div>

      <LinkPicker
        open={pickerOpen}
        onClose={() => setPickerOpen(false)}
        onCreated={handleCreated}
        initialFeatureId={initialFeatureId}
        initialStoryId={initialStoryId}
      />
    </div>
  );
}

function LinksHead({
  refreshing,
  onRefresh,
  onNew,
}: {
  refreshing: boolean;
  onRefresh: () => void;
  onNew: () => void;
}) {
  const navigate = useNavigate();
  return (
    <div className="page-head plan-head">
      <div>
        <div className="plan-crumbs">
          <span>数据源</span>
          <span>/</span>
          <strong>本地交付关联</strong>
        </div>
        <h1>本地交付关联</h1>
        <p>
          手工维护当前团队的「特性 → 用户故事」关系。仅当团队数据源的交付关系来源选择「本地手工关联」时参与追溯树。
        </p>
      </div>
      <div className="page-actions">
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => navigate("/settings#delivery-relations")}
        >
          返回数据源
        </button>
        <button type="button" className="btn btn-quiet" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw size={16} className={refreshing ? "spin" : undefined} aria-hidden="true" />
          {refreshing ? "刷新中…" : "刷新"}
        </button>
        <button type="button" className="btn btn-primary" onClick={onNew} data-testid="new-link-button">
          <Plus size={17} aria-hidden="true" />
          新建关联
        </button>
      </div>
    </div>
  );
}
