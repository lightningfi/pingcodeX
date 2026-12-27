import { useEffect, useState } from "react";
import {
  ArrowRight,
  Check,
  Link2,
  Loader2,
  Search,
  UserX,
} from "lucide-react";
import { api, errorMessage } from "../api";
import { SidePanel } from "./SidePanel";
import { useToast } from "./Toast";
import type { WorkitemSummary } from "../types";
import {
  avatarTone,
  cn,
  formatShortDate,
  initials,
  projectTone,
} from "../utils";

interface LinkPickerProps {
  open: boolean;
  onClose: () => void;
  onCreated: () => void | Promise<void>;
  initialFeatureId?: string | null;
  initialStoryId?: string | null;
}

interface PickerColumnProps {
  kind: "feature" | "story";
  query: string;
  onQueryChange: (value: string) => void;
  items: WorkitemSummary[];
  loading: boolean;
  error: string | null;
  selected: WorkitemSummary | null;
  onSelect: (item: WorkitemSummary) => void;
}

function PickerResult({
  item,
  selected,
  onClick,
}: {
  item: WorkitemSummary;
  selected: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cn("picker-result", selected && "is-selected")}
      onClick={onClick}
      aria-pressed={selected}
      data-testid={`picker-result-${item.id}`}
    >
      <div className="picker-result-top">
        <span className="work-key">{item.key}</span>
        <span className={`project-dot project-${projectTone(item.project.id)}`} />
        <span className="picker-result-project">{item.project.name}</span>
        {selected ? (
          <span className="picker-check">
            <Check size={13} aria-hidden="true" />
          </span>
        ) : null}
      </div>
      <strong>{item.title}</strong>
      <div className="picker-result-meta">
        <span>
          {item.assignee ? (
            <>
              <span className={`avatar avatar-xxs ${avatarTone(item.assignee.id || item.assignee.name)}`}>
                {initials(item.assignee.name)}
              </span>
              {item.assignee.name}
            </>
          ) : (
            <>
              <UserX size={12} aria-hidden="true" />
              未分配
            </>
          )}
        </span>
        <span>
          {formatShortDate(item.start)} – {formatShortDate(item.due)}
        </span>
      </div>
    </button>
  );
}

function PickerColumn({
  kind,
  query,
  onQueryChange,
  items,
  loading,
  error,
  selected,
  onSelect,
}: PickerColumnProps) {
  const label = kind === "feature" ? "研发项目 · 特性" : "交付项目 · 用户故事";
  return (
    <section className="picker-column" aria-label={label}>
      <div className="picker-column-head">
        <span className={`role-tag role-${kind}`}>{kind === "feature" ? "01 选择特性" : "02 选择用户故事"}</span>
        <small>{label}</small>
      </div>
      <div className="picker-search">
        <Search size={16} aria-hidden="true" />
        <input
          type="search"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={kind === "feature" ? "搜索特性编号或标题…" : "搜索故事编号或标题…"}
          aria-label={kind === "feature" ? "搜索研发项目特性" : "搜索交付项目用户故事"}
          data-testid={`picker-search-${kind}`}
        />
      </div>
      <div className="picker-results" role="listbox" aria-label={label}>
        {loading ? (
          <div className="picker-message">
            <Loader2 size={17} className="spin" aria-hidden="true" />
            正在搜索…
          </div>
        ) : error ? (
          <div className="picker-message picker-error">{error}</div>
        ) : items.length === 0 ? (
          <div className="picker-message">
            没有找到匹配的{kind === "feature" ? "特性" : "用户故事"}。
            <br />
            试试输入完整编号，或先同步 PingCode 数据。
          </div>
        ) : (
          items.map((item) => (
            <PickerResult
              key={item.id}
              item={item}
              selected={selected?.id === item.id}
              onClick={() => onSelect(item)}
            />
          ))
        )}
      </div>
    </section>
  );
}

function SelectedMini({
  item,
  placeholder,
  role,
}: {
  item: WorkitemSummary | null;
  placeholder: string;
  role: "feature" | "story";
}) {
  if (!item) {
    return (
      <div className="selected-mini is-placeholder">
        <span className={`role-tag role-${role}`}>{role === "feature" ? "特性" : "故事"}</span>
        <span>{placeholder}</span>
      </div>
    );
  }
  return (
    <div className="selected-mini">
      <span className={`role-tag role-${role}`}>{role === "feature" ? "特性" : "故事"}</span>
      <span className="work-key">{item.key}</span>
      <span className="selected-mini-title">{item.title}</span>
    </div>
  );
}

export function LinkPicker({
  open,
  onClose,
  onCreated,
  initialFeatureId,
  initialStoryId,
}: LinkPickerProps) {
  const { notify } = useToast();
  const [featureQuery, setFeatureQuery] = useState("");
  const [storyQuery, setStoryQuery] = useState("");
  const [featureItems, setFeatureItems] = useState<WorkitemSummary[]>([]);
  const [storyItems, setStoryItems] = useState<WorkitemSummary[]>([]);
  const [featureLoading, setFeatureLoading] = useState(false);
  const [storyLoading, setStoryLoading] = useState(false);
  const [featureError, setFeatureError] = useState<string | null>(null);
  const [storyError, setStoryError] = useState<string | null>(null);
  const [selectedFeature, setSelectedFeature] = useState<WorkitemSummary | null>(null);
  const [selectedStory, setSelectedStory] = useState<WorkitemSummary | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setFeatureQuery("");
    setStoryQuery("");
    setFeatureItems([]);
    setStoryItems([]);
    setFeatureError(null);
    setStoryError(null);
    setSelectedFeature(null);
    setSelectedStory(null);
    setFormError(null);
    setFeatureLoading(true);
    setStoryLoading(true);
  }, [open]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        setFeatureLoading(true);
        setFeatureError(null);
        api
          .searchWorkitems("feature", featureQuery.trim(), 40)
          .then((response) => {
            if (!cancelled) setFeatureItems(response.items);
          })
          .catch((err) => {
            if (!cancelled) setFeatureError(errorMessage(err, "搜索特性失败。"));
          })
          .finally(() => {
            if (!cancelled) setFeatureLoading(false);
          });
      },
      featureQuery.trim() ? 220 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, featureQuery]);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const timer = window.setTimeout(
      () => {
        setStoryLoading(true);
        setStoryError(null);
        api
          .searchWorkitems("story", storyQuery.trim(), 40)
          .then((response) => {
            if (!cancelled) setStoryItems(response.items);
          })
          .catch((err) => {
            if (!cancelled) setStoryError(errorMessage(err, "搜索用户故事失败。"));
          })
          .finally(() => {
            if (!cancelled) setStoryLoading(false);
          });
      },
      storyQuery.trim() ? 220 : 0,
    );
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, storyQuery]);

  useEffect(() => {
    if (!open || !initialFeatureId) return undefined;
    let cancelled = false;
    api
      .searchWorkitems("feature", initialFeatureId, 10)
      .then((response) => {
        if (cancelled) return;
        const found = response.items.find((item) => item.id === initialFeatureId);
        if (found) {
          setSelectedFeature(found);
          setFeatureQuery(found.key);
          setFeatureItems([found]);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, initialFeatureId]);

  useEffect(() => {
    if (!open || !initialStoryId) return undefined;
    let cancelled = false;
    api
      .searchWorkitems("story", initialStoryId, 10)
      .then((response) => {
        if (cancelled) return;
        const found = response.items.find((item) => item.id === initialStoryId);
        if (found) {
          setSelectedStory(found);
          setStoryQuery(found.key);
          setStoryItems([found]);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [open, initialStoryId]);

  const submit = async () => {
    if (!selectedFeature || !selectedStory) {
      setFormError("请分别选择一个特性和一个用户故事。");
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await api.addLink(selectedFeature.id, selectedStory.id);
      notify(`已建立关联：${selectedFeature.key} → ${selectedStory.key}`, "success");
      await onCreated();
      onClose();
    } catch (err) {
      setFormError(errorMessage(err, "建立关联失败，请稍后重试。"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SidePanel
      open={open}
      onClose={onClose}
      title="新建跨项目关联"
      eyebrow="LINK FEATURE TO STORY"
      width="wide"
      testId="link-picker"
      footer={
        <div className="picker-footer">
          <div className="picker-selected-pair">
            <SelectedMini item={selectedFeature} placeholder="尚未选择特性" role="feature" />
            <ArrowRight size={16} aria-hidden="true" />
            <SelectedMini item={selectedStory} placeholder="尚未选择用户故事" role="story" />
          </div>
          <div className="picker-footer-actions">
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={submitting}>
              取消
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={submit}
              disabled={submitting || !selectedFeature || !selectedStory}
              data-testid="link-picker-submit"
            >
              {submitting ? <Loader2 size={16} className="spin" aria-hidden="true" /> : <Link2 size={16} aria-hidden="true" />}
              {submitting ? "正在建立关联…" : "建立关联"}
            </button>
          </div>
        </div>
      }
    >
      <div className="picker-intro">
        <span className="picker-intro-icon">
          <Link2 size={18} aria-hidden="true" />
        </span>
        <p>
          关联只保存在 Traceboard 本地，不会修改 PingCode 的父子关系。一条特性可以关联多个交付故事，同一个故事也可以被多个特性共用。
        </p>
      </div>
      {formError ? (
        <div className="form-error picker-form-error" role="alert">
          {formError}
        </div>
      ) : null}
      <div className="picker-grid">
        <PickerColumn
          kind="feature"
          query={featureQuery}
          onQueryChange={(value) => {
            setFeatureQuery(value);
            setSelectedFeature(null);
          }}
          items={featureItems}
          loading={featureLoading}
          error={featureError}
          selected={selectedFeature}
          onSelect={setSelectedFeature}
        />
        <PickerColumn
          kind="story"
          query={storyQuery}
          onQueryChange={(value) => {
            setStoryQuery(value);
            setSelectedStory(null);
          }}
          items={storyItems}
          loading={storyLoading}
          error={storyError}
          selected={selectedStory}
          onSelect={setSelectedStory}
        />
      </div>
    </SidePanel>
  );
}
