import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  Excalidraw,
  FONT_FAMILY,
  convertToExcalidrawElements,
  getSceneVersion,
  getVisibleSceneBounds,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type {
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import {
  AlertTriangle,
  Check,
  Columns3,
  Loader2,
  RefreshCw,
  Save,
  Search,
} from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import { NodeInspector } from "../components/NodeInspector";
import { useToast } from "../components/Toast";
import type {
  AuthSession,
  BoardResponse,
  PlanNode,
  Role,
  WhiteboardBoard,
} from "../types";
import {
  ROLE_SHORT,
  cn,
  formatHours,
  formatRange,
  initials,
} from "../utils";

interface WhiteboardPageProps {
  session: AuthSession;
  onSessionExpired: (message: string) => void;
  dataRevision?: number;
}

type SaveState = "idle" | "dirty" | "saving" | "saved" | "error" | "conflict";
type RoleFilter = "all" | "requirement" | "feature" | "story" | "task";

interface CardMeta {
  kind: "traceboard-workitem";
  itemId: string;
  key: string;
  title: string;
  role: Role;
  htmlUrl: string | null;
}

interface SelectedCard {
  itemId: string;
  key: string;
  title: string;
  role: Role;
  htmlUrl: string | null;
}

interface ConflictInfo {
  message: string;
  latest: WhiteboardBoard | null;
}

const CARD_KIND = "traceboard-workitem" as const;
const COLUMN_KIND = "traceboard-column" as const;
const CARD_WIDTH = 340;
const CARD_COLORS: Record<string, { stroke: string; bg: string }> = {
  requirement: { stroke: "#2f7560", bg: "#eaf4ef" },
  feature: { stroke: "#3f7d70", bg: "#edf6f3" },
  story: { stroke: "#4c77a6", bg: "#edf3fa" },
  task: { stroke: "#8067a8", bg: "#f3eff9" },
  other: { stroke: "#6c766f", bg: "#f3f4f2" },
};

let fallbackIdCounter = 0;

function newId(prefix: string): string {
  let suffix = "";
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 18);
  } else {
    fallbackIdCounter += 1;
    suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 9)}${fallbackIdCounter}`.slice(0, 18);
  }
  return `${prefix}-${suffix}`;
}

function readTraceboardData(element: { customData?: unknown }): Record<string, unknown> | null {
  const custom = element.customData as { traceboard?: unknown } | undefined;
  const data = custom?.traceboard;
  return data && typeof data === "object" ? (data as Record<string, unknown>) : null;
}

function readCardMeta(element: { customData?: unknown }): CardMeta | null {
  const data = readTraceboardData(element);
  if (!data || data.kind !== CARD_KIND) return null;
  const itemId = typeof data.itemId === "string" ? data.itemId : "";
  const key = typeof data.key === "string" ? data.key : "";
  const title = typeof data.title === "string" ? data.title : "";
  const role = typeof data.role === "string" ? (data.role as Role) : "other";
  const htmlUrl = typeof data.htmlUrl === "string" ? data.htmlUrl : null;
  if (!itemId) return null;
  return { kind: CARD_KIND, itemId, key, title, role, htmlUrl };
}

function readColumnMarker(element: { customData?: unknown }): boolean {
  const data = readTraceboardData(element);
  return Boolean(data && data.kind === COLUMN_KIND);
}

function extractCardIds(elements: readonly { customData?: unknown }[]): Set<string> {
  const ids = new Set<string>();
  for (const element of elements) {
    const meta = readCardMeta(element);
    if (meta) ids.add(meta.itemId);
  }
  return ids;
}

function collectNodes(nodes: PlanNode[], into: Map<string, PlanNode>): void {
  for (const node of nodes) {
    if (!into.has(node.id)) into.set(node.id, node);
    collectNodes(node.children, into);
  }
}

function flattenBoardItems(board: BoardResponse | null): PlanNode[] {
  if (!board) return [];
  const nodes = new Map<string, PlanNode>();
  collectNodes(board.requirements, nodes);
  collectNodes(board.orphan_features, nodes);
  collectNodes(board.unlinked_stories, nodes);
  return [...nodes.values()].sort((left, right) => {
    const order: Record<string, number> = { requirement: 0, feature: 1, story: 2, task: 3, other: 4 };
    return (order[left.role] ?? 9) - (order[right.role] ?? 9) || left.key.localeCompare(right.key, "zh-CN");
  });
}

function unitOfChar(character: string): number {
  return /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(character) ? 1 : 0.56;
}

function textUnits(value: string): number {
  let units = 0;
  for (const character of value) units += unitOfChar(character);
  return units;
}

function truncateUnits(value: string, maxUnits: number): string {
  const clean = (value || "").replace(/\s+/g, " ").trim();
  if (maxUnits <= 0) return "";
  let used = 0;
  let result = "";
  for (const character of [...clean]) {
    const unit = unitOfChar(character);
    if (used + unit > maxUnits) return `${result.replace(/\s+$/g, "")}…`;
    result += character;
    used += unit;
  }
  return result;
}

function normalizeTitle(title: string, maxUnits = 19.2, maxLines = 2): string {
  const clean = (title || "").replace(/\s+/g, " ").trim() || "（未命名工作项）";
  const chars = [...clean];
  const lines: string[] = [];
  let line = "";
  let units = 0;
  let truncated = false;
  for (const character of chars) {
    const unit = unitOfChar(character);
    if (line && units + unit > maxUnits) {
      lines.push(line);
      line = "";
      units = 0;
      if (lines.length === maxLines) {
        truncated = true;
        break;
      }
    }
    line += character;
    units += unit;
  }
  if (!truncated && line) lines.push(line);
  if (truncated && lines.length > 0) {
    const last = lines[lines.length - 1];
    lines[lines.length - 1] = `${last.slice(0, Math.max(1, last.length - 1))}…`;
  }
  return lines.join("\n");
}

function hasEstimate(hours: number | null | undefined): hours is number {
  return typeof hours === "number" && Number.isFinite(hours) && hours > 0;
}

function estimateText(hours: number | null | undefined): string {
  return hasEstimate(hours) ? `${formatHours(hours)}h` : "未填";
}

function collectDescendantTasks(node: PlanNode, into: PlanNode[] = []): PlanNode[] {
  for (const child of node.children) {
    if (child.role === "task") into.push(child);
    collectDescendantTasks(child, into);
  }
  return into;
}

function cardRowText(node: PlanNode, maxUnits: number): string {
  const details = `${node.assignee?.name || "未分配"} · ${estimateText(node.estimate_hours)}`;
  const prefix = `${node.key} `;
  const separator = " · ";
  const available = maxUnits - textUnits(prefix) - textUnits(separator) - textUnits(details);
  const title = truncateUnits(node.title || "（无标题）", Math.max(6, available));
  return `${prefix}${title}${separator}${details}`;
}

function cardMetaFor(item: PlanNode): Record<string, unknown> {
  return {
    kind: CARD_KIND,
    itemId: item.id,
    key: item.key,
    title: item.title,
    role: item.role,
    htmlUrl: item.html_url || null,
  };
}

interface CardTextLine {
  text: string;
  y: number;
  fontSize: number;
  color: string;
}

function buildCardElements(item: PlanNode, x: number, y: number): ExcalidrawElement[] {
  const palette = CARD_COLORS[item.role] ?? CARD_COLORS.other;
  const groupId = newId("tbcard-group");
  const htmlUrl = item.html_url && /^https?:\/\//i.test(item.html_url) ? item.html_url : null;
  const meta = { traceboard: cardMetaFor(item) };
  const owner = item.assignee?.name || "未分配";
  const dateText = item.start || item.due ? formatRange(item.start, item.due) : "未排期";
  const titleText = normalizeTitle(item.title, 19.2, 2);
  const lines: CardTextLine[] = [];
  lines.push({
    y: 12,
    fontSize: 12,
    color: palette.stroke,
    text: `${item.key}  ·  ${ROLE_SHORT[item.role] || "工作项"}`,
  });
  const titleY = 34;
  lines.push({ y: titleY, text: titleText, fontSize: 15, color: "#1f2b26" });
  let cursor = titleY + titleText.split("\n").length * 20 + 7;
  const pushLine = (
    text: string,
    options: { size?: number; color?: string; advance?: number } = {},
  ) => {
    const size = options.size ?? 11;
    lines.push({ y: cursor, text, fontSize: size, color: options.color ?? "#56645d" });
    cursor += options.advance ?? Math.max(15, size * 1.45);
  };
  const gap = (amount = 3) => {
    cursor += amount;
  };

  if (item.role === "requirement") {
    pushLine(`负责人：${owner}`);
    pushLine(`排期：${dateText}`);
    gap(2);
    const features = item.children.filter((child) => child.role === "feature");
    if (features.length === 0) {
      pushLine("关联特性：无", { color: "#7a6752" });
    } else {
      const featureEstimates = features
        .map((feature) => feature.estimate_hours)
        .filter((hours): hours is number => hasEstimate(hours));
      const missing = features.length - featureEstimates.length;
      const total = featureEstimates.reduce((sum, hours) => sum + hours, 0);
      pushLine(
        `特性 ${features.length} 项 · 特性预估合计 ${formatHours(total)}h${missing > 0 ? `（${missing} 项未填）` : ""}`,
        { size: 11.5, color: palette.stroke, advance: 17 },
      );
      for (const feature of features) {
        pushLine(cardRowText(feature, 26.5), { size: 11.2, color: "#2b4037", advance: 16 });
      }
    }
  } else if (item.role === "story") {
    pushLine(`负责人：${owner}`);
    pushLine(`排期：${dateText}`);
    gap(2);
    const tasks = collectDescendantTasks(item);
    const taskEstimates = tasks
      .map((task) => task.estimate_hours)
      .filter((hours): hours is number => hasEstimate(hours));
    const missing = tasks.length - taskEstimates.length;
    const taskSum = taskEstimates.reduce((sum, hours) => sum + hours, 0);
    pushLine(
      `工时：故事 ${estimateText(item.estimate_hours)} · 子任务合计 ${tasks.length > 0 ? `${formatHours(taskSum)}h` : "—"}${missing > 0 ? `（${missing} 项未填）` : ""}`,
      { size: 11.3, color: palette.stroke, advance: 17 },
    );
    if (tasks.length === 0) {
      pushLine("子任务：无", { color: "#667c73" });
    } else {
      pushLine(`子任务 ${tasks.length} 项 · 预估与负责人`, { size: 10.5, color: "#667c73", advance: 15 });
      for (const task of tasks) {
        pushLine(cardRowText(task, 27), { size: 11, color: "#2b4037", advance: 15.5 });
      }
    }
  } else {
    pushLine(`负责人：${owner}`);
    pushLine(`预估：${estimateText(item.estimate_hours)} · 排期：${dateText}`);
  }

  const height = Math.ceil(cursor + 5);
  const common = {
    groupIds: [groupId],
    strokeStyle: "solid",
    fillStyle: "solid",
    roughness: 0,
    opacity: 100,
    customData: meta,
  };
  const skeleton = [
    {
      type: "rectangle",
      id: newId("tbcard-bg"),
      x,
      y,
      width: CARD_WIDTH,
      height,
      strokeColor: palette.stroke,
      backgroundColor: palette.bg,
      strokeWidth: 1.25,
      roundness: { type: 3 },
      ...common,
      ...(htmlUrl ? { link: htmlUrl } : {}),
    },
    {
      type: "rectangle",
      id: newId("tbcard-accent"),
      x,
      y,
      width: 6,
      height,
      strokeColor: palette.stroke,
      backgroundColor: palette.stroke,
      strokeWidth: 0,
      roundness: { type: 3 },
      ...common,
    },
    ...lines.map((line, index) => ({
      type: "text",
      id: newId(`tbcard-line-${index}`),
      x: x + 18,
      y: y + line.y,
      text: line.text,
      fontSize: line.fontSize,
      fontFamily: FONT_FAMILY.Helvetica,
      strokeColor: line.color,
      textAlign: "left",
      verticalAlign: "top",
      ...common,
    })),
  ];
  return convertToExcalidrawElements(skeleton as Parameters<typeof convertToExcalidrawElements>[0], {
    regenerateIds: false,
  });
}

function buildScrumColumnElements(x: number, y: number): ExcalidrawElement[] {
  const columns = [
    { name: "待办", sub: "To do", stroke: "#8b98a4", bg: "#f7f8f9" },
    { name: "进行中", sub: "In progress", stroke: "#4c77a6", bg: "#f3f7fc" },
    { name: "评审中", sub: "Review", stroke: "#b18343", bg: "#fcf8f0" },
    { name: "已完成", sub: "Done", stroke: "#3f7d70", bg: "#f2f8f5" },
  ];
  const skeleton: unknown[] = [];
  columns.forEach((column, index) => {
    const groupId = newId("tbcolumn-group");
    const columnX = x + index * 364;
    const meta = {
      traceboard: { kind: COLUMN_KIND, name: column.name, index },
    };
    const common = {
      groupIds: [groupId],
      strokeStyle: "solid",
      fillStyle: "solid",
      roughness: 0,
      opacity: 100,
      customData: meta,
    };
    skeleton.push(
      {
        type: "rectangle",
        id: newId("tbcolumn-bg"),
        x: columnX,
        y,
        width: 340,
        height: 760,
        strokeColor: column.stroke,
        backgroundColor: column.bg,
        strokeWidth: 1,
        roundness: { type: 3 },
        ...common,
      },
      {
        type: "text",
        id: newId("tbcolumn-title"),
        x: columnX + 18,
        y: y + 16,
        text: column.name,
        fontSize: 18,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: column.stroke,
        textAlign: "left",
        verticalAlign: "top",
        ...common,
      },
      {
        type: "text",
        id: newId("tbcolumn-sub"),
        x: columnX + 18,
        y: y + 44,
        text: column.sub,
        fontSize: 11,
        fontFamily: FONT_FAMILY.Helvetica,
        strokeColor: "#7a8880",
        textAlign: "left",
        verticalAlign: "top",
        ...common,
      },
    );
  });
  return convertToExcalidrawElements(skeleton as Parameters<typeof convertToExcalidrawElements>[0], {
    regenerateIds: false,
  });
}

function initialSceneFromBoard(board: WhiteboardBoard | null): ExcalidrawInitialDataState {
  const raw = (board?.scene ?? {}) as {
    elements?: unknown;
    appState?: unknown;
    files?: unknown;
  };
  const elements = Array.isArray(raw.elements) ? raw.elements : [];
  const appState =
    raw.appState && typeof raw.appState === "object"
      ? (raw.appState as Record<string, unknown>)
      : {};
  return {
    elements: elements as ExcalidrawInitialDataState["elements"],
    appState: {
      viewBackgroundColor: "#fbfaf6",
      gridSize: 20,
      ...appState,
    } as ExcalidrawInitialDataState["appState"],
    files: (raw.files && typeof raw.files === "object"
      ? raw.files
      : {}) as ExcalidrawInitialDataState["files"],
  };
}

function clockLabel(timestamp: number | null | undefined): string {
  if (!timestamp) return "";
  return new Date(timestamp * 1000).toLocaleTimeString("zh-CN", {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function WhiteboardPage({
  onSessionExpired,
  dataRevision = 0,
}: WhiteboardPageProps) {
  const { notify } = useToast();
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [title, setTitle] = useState("Scrum 规划白板");
  const titleRef = useRef(title);
  titleRef.current = title;
  const [editorScene, setEditorScene] = useState<ExcalidrawInitialDataState | null>(null);
  const [editorKey, setEditorKey] = useState(0);
  const [editorReady, setEditorReady] = useState(false);
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [conflict, setConflict] = useState<ConflictInfo | null>(null);
  const [meta, setMeta] = useState<{
    version: number;
    updated_at: number | null;
    updated_by_name: string;
  }>({ version: 0, updated_at: null, updated_by_name: "" });

  const [sourceBoard, setSourceBoard] = useState<BoardResponse | null>(null);
  const [sourcePeriod, setSourcePeriod] = useState("");
  const [workItemLoading, setWorkItemLoading] = useState(true);
  const [workItemError, setWorkItemError] = useState<string | null>(null);
  const [searchText, setSearchText] = useState("");
  const [roleFilter, setRoleFilter] = useState<RoleFilter>("all");
  const [cardIds, setCardIds] = useState<Set<string>>(new Set());
  const [selectedCard, setSelectedCard] = useState<SelectedCard | null>(null);
  const [inspectorNode, setInspectorNode] = useState<PlanNode | null>(null);

  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const versionRef = useRef(0);
  const conflictRef = useRef<ConflictInfo | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const pendingSaveRef = useRef(false);
  const autosaveTimerRef = useRef<number | null>(null);
  const interactionReadyRef = useRef(false);
  const awaitingFirstChangeRef = useRef(false);
  const lastSeenSceneVersionRef = useRef(0);
  const lastSavedSceneVersionRef = useRef(0);
  const lastSelectionKeyRef = useRef("");
  const cardIdsKeyRef = useRef("");
  const loadGenerationRef = useRef(0);
  const canvasClickStartRef = useRef<{ x: number; y: number; time: number } | null>(null);
  const sourcePeriodRef = useRef("");
  sourcePeriodRef.current = sourcePeriod;

  const workItems = useMemo(() => flattenBoardItems(sourceBoard), [sourceBoard]);
  const workItemsById = useMemo(
    () => new Map(workItems.map((item) => [item.id, item])),
    [workItems],
  );
  const selectedWorkItem = selectedCard ? workItemsById.get(selectedCard.itemId) ?? null : null;
  const selectedPingCodeUrl = selectedWorkItem?.html_url || selectedCard?.htmlUrl || null;
  const workItemsByIdRef = useRef(workItemsById);
  workItemsByIdRef.current = workItemsById;
  const filteredWorkItems = useMemo(() => {
    const query = searchText.trim().toLowerCase();
    return workItems.filter((item) => {
      if (roleFilter !== "all" && item.role !== roleFilter) return false;
      if (!query) return true;
      return (
        item.key.toLowerCase().includes(query) ||
        item.title.toLowerCase().includes(query) ||
        (item.assignee?.name || "").toLowerCase().includes(query)
      );
    });
  }, [roleFilter, searchText, workItems]);

  const applyBoardToEditor = useCallback((board: WhiteboardBoard | null) => {
    loadGenerationRef.current += 1;
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    dirtyRef.current = false;
    savingRef.current = false;
    pendingSaveRef.current = false;
    conflictRef.current = null;
    versionRef.current = board?.version ?? 0;
    setConflict(null);
    setSaveError(null);
    const nextTitle = board?.title || "Scrum 规划白板";
    titleRef.current = nextTitle;
    setTitle(nextTitle);
    setMeta({
      version: board?.version ?? 0,
      updated_at: board?.updated_at ?? null,
      updated_by_name: board?.updated_by_name || "",
    });
    setSaveState(board ? "saved" : "idle");
    setSelectedCard(null);
    setInspectorNode(null);
    setCardIds(extractCardIds(Array.isArray((board?.scene as { elements?: unknown })?.elements)
      ? ((board?.scene as { elements: { customData?: unknown }[] }).elements)
      : []));
    lastSelectionKeyRef.current = "";
    lastSeenSceneVersionRef.current = 0;
    lastSavedSceneVersionRef.current = 0;
    interactionReadyRef.current = false;
    awaitingFirstChangeRef.current = true;
    apiRef.current = null;
    setEditorReady(false);
    setEditorScene(initialSceneFromBoard(board));
    setEditorKey((value) => value + 1);
  }, []);

  const loadWhiteboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const response = await api.whiteboard();
      applyBoardToEditor(response.board);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      setLoadError(errorMessage(err, "读取白板失败，请稍后重试。"));
    } finally {
      setLoading(false);
    }
  }, [applyBoardToEditor, onSessionExpired]);

  const loadWorkItems = useCallback(
    async (periodId?: string) => {
      setWorkItemLoading(true);
      setWorkItemError(null);
      try {
        const response = await api.board("quarter", periodId || undefined);
        setSourceBoard(response);
        setSourcePeriod(response.scope.period_id || "");
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return;
        }
        setWorkItemError(errorMessage(err, "读取工作项缓存失败，请先完成数据同步。"));
      } finally {
        setWorkItemLoading(false);
      }
    },
    [onSessionExpired],
  );

  useEffect(() => {
    void loadWhiteboard();
    void loadWorkItems();
  }, [loadWhiteboard, loadWorkItems]);

  const dataRevisionRef = useRef(dataRevision);
  useEffect(() => {
    if (dataRevisionRef.current === dataRevision) return;
    dataRevisionRef.current = dataRevision;
    void loadWorkItems(sourcePeriodRef.current || undefined);
  }, [dataRevision, loadWorkItems]);

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      if (dirtyRef.current || savingRef.current || conflictRef.current) {
        event.preventDefault();
        event.returnValue = "";
      }
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, []);

  useEffect(() => {
    if (!editorScene) return;
    // Excalidraw fires onChange on mount. If it does not for some version,
    // this fallback still enables autosave shortly after the editor is ready.
    const timer = window.setTimeout(() => {
      const instance = apiRef.current;
      if (!instance || !awaitingFirstChangeRef.current) return;
      awaitingFirstChangeRef.current = false;
      interactionReadyRef.current = true;
      const elements = instance.getSceneElements();
      lastSeenSceneVersionRef.current = getSceneVersion(elements);
      lastSavedSceneVersionRef.current = lastSeenSceneVersionRef.current;
      setCardIds(extractCardIds(elements));
    }, 700);
    return () => window.clearTimeout(timer);
  }, [editorKey, editorScene]);

  const scheduleSave = useCallback(() => {
    if (conflictRef.current) return;
    dirtyRef.current = true;
    setSaveState((current) => (current === "saving" ? current : "dirty"));
    if (autosaveTimerRef.current) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void persistRef.current();
    }, 1100);
  }, []);

  const persist = useCallback(
    async (overrideVersion?: number): Promise<boolean> => {
      const instance = apiRef.current;
      if (!instance) return false;
      if (savingRef.current) {
        pendingSaveRef.current = true;
        return false;
      }
      const activeConflict = conflictRef.current;
      if (activeConflict && overrideVersion === undefined) return false;
      const baseVersion = overrideVersion ?? versionRef.current;
      const generation = loadGenerationRef.current;
      let scene: Record<string, unknown>;
      try {
        scene = JSON.parse(
          serializeAsJSON(
            instance.getSceneElements(),
            instance.getAppState(),
            instance.getFiles(),
            "local",
          ),
        ) as Record<string, unknown>;
      } catch {
        setSaveError("无法序列化白板场景。");
        setSaveState("error");
        return false;
      }
      const roughSize = new TextEncoder().encode(JSON.stringify(scene)).length;
      if (roughSize > 15_500_000) {
        setSaveError("白板内容过大（接近 16 MB 上限），请减少嵌入图片后再保存。");
        setSaveState("error");
        return false;
      }
      if (autosaveTimerRef.current) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      savingRef.current = true;
      setSaveState("saving");
      setSaveError(null);
      try {
        const response = await api.saveWhiteboard({
          title: titleRef.current.trim() || "Scrum 规划白板",
          scene,
          base_version: baseVersion,
        });
        if (generation !== loadGenerationRef.current) return false;
        versionRef.current = response.board.version;
        setMeta({
          version: response.board.version,
          updated_at: response.board.updated_at,
          updated_by_name: response.board.updated_by_name,
        });
        setSaveState("saved");
        setSaveError(null);
        dirtyRef.current = false;
        return true;
      } catch (err) {
        if (generation !== loadGenerationRef.current) return false;
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return false;
        }
        if (err instanceof ApiError && err.code === "WHITEBOARD_VERSION_CONFLICT") {
          let latest: WhiteboardBoard | null = null;
          try {
            latest = (await api.whiteboard()).board;
          } catch {
            latest = null;
          }
          const info: ConflictInfo = { message: err.message, latest };
          conflictRef.current = info;
          setConflict(info);
          setSaveState("conflict");
          dirtyRef.current = true;
          return false;
        }
        const message = errorMessage(err, "保存白板失败，请稍后重试。");
        setSaveError(message);
        setSaveState("error");
        notify(`白板保存失败：${message}`, "error");
        return false;
      } finally {
        savingRef.current = false;
        if (pendingSaveRef.current) {
          pendingSaveRef.current = false;
          if (!conflictRef.current) scheduleSave();
        }
      }
    },
    [notify, onSessionExpired, scheduleSave],
  );

  const persistRef = useRef(persist);
  persistRef.current = persist;

  const handleExcalidrawChange = useCallback(
    (
      elements: readonly ExcalidrawElement[],
      appState: { selectedElementIds?: Record<string, boolean> },
      _files: unknown,
    ) => {
      const selected = appState.selectedElementIds || {};
      const selectionKey = Object.keys(selected)
        .filter((id) => selected[id])
        .sort()
        .join(",");
      if (selectionKey !== lastSelectionKeyRef.current) {
        lastSelectionKeyRef.current = selectionKey;
        let selectedMeta: CardMeta | null = null;
        for (const element of elements) {
          if (!selected[element.id]) continue;
          const cardMeta = readCardMeta(element);
          if (cardMeta) {
            selectedMeta = cardMeta;
            break;
          }
        }
        setSelectedCard(
          selectedMeta
            ? {
                itemId: selectedMeta.itemId,
                key: selectedMeta.key,
                title: selectedMeta.title,
                role: selectedMeta.role,
                htmlUrl: selectedMeta.htmlUrl,
              }
            : null,
        );
      }

      const sceneVersion = getSceneVersion(elements);
      if (sceneVersion !== lastSeenSceneVersionRef.current) {
        lastSeenSceneVersionRef.current = sceneVersion;
        const ids = [...extractCardIds(elements)];
        const idsKey = ids.sort().join(",");
        if (idsKey !== cardIdsKeyRef.current) {
          cardIdsKeyRef.current = idsKey;
          setCardIds(new Set(ids));
        }
      }

      if (!interactionReadyRef.current) {
        if (!awaitingFirstChangeRef.current) return;
        awaitingFirstChangeRef.current = false;
        interactionReadyRef.current = true;
        lastSavedSceneVersionRef.current = sceneVersion;
        return;
      }
      if (sceneVersion !== lastSavedSceneVersionRef.current) {
        lastSavedSceneVersionRef.current = sceneVersion;
        scheduleSave();
      }
    },
    [scheduleSave],
  );

  const reloadFromServer = useCallback(async () => {
    try {
      const response = await api.whiteboard();
      applyBoardToEditor(response.board);
      notify("已重新加载白板最新版本。", "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "重新加载白板失败，请稍后重试。"), "error");
    }
  }, [applyBoardToEditor, notify, onSessionExpired]);

  const handleManualReload = () => {
    if ((dirtyRef.current || savingRef.current || conflictRef.current) &&
        !window.confirm("重新加载会丢弃尚未保存的白板更改，确定继续吗？")) {
      return;
    }
    void reloadFromServer();
  };

  const handleSaveNow = () => {
    if (autosaveTimerRef.current) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    void persistRef.current();
  };

  const handleOverwriteConflict = () => {
    const latest = conflictRef.current?.latest;
    if (!latest) return;
    conflictRef.current = null;
    setConflict(null);
    versionRef.current = latest.version;
    dirtyRef.current = true;
    setSaveState("dirty");
    void persistRef.current(latest.version);
  };

  const handleTitleChange = (value: string) => {
    setTitle(value);
    titleRef.current = value;
    scheduleSave();
  };

  // A short click on a canvas card (not a drag, not toolbar UI) opens its
  // PingCode work item in a new tab. Dragging still moves the card.
  const handleCanvasPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      !target ||
      target.tagName !== "CANVAS" ||
      !target.classList.contains("interactive")
    ) {
      return;
    }
    canvasClickStartRef.current = {
      x: event.clientX,
      y: event.clientY,
      time: Date.now(),
    };
  };

  const handleCanvasPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = canvasClickStartRef.current;
    canvasClickStartRef.current = null;
    if (!start || event.button !== 0) return;
    const target = event.target as HTMLElement | null;
    if (
      !target ||
      target.tagName !== "CANVAS" ||
      !target.classList.contains("interactive")
    ) {
      return;
    }
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6) return;
    if (Date.now() - start.time > 800) return;
    const instance = apiRef.current;
    if (!instance) return;
    const appState = instance.getAppState();
    const selectedIds = appState.selectedElementIds || {};
    let meta: CardMeta | null = null;
    for (const element of instance.getSceneElements()) {
      if (!selectedIds[element.id]) continue;
      const candidate = readCardMeta(element);
      if (candidate) {
        meta = candidate;
        break;
      }
    }
    if (!meta) return;
    const url =
      meta.htmlUrl || workItemsByIdRef.current.get(meta.itemId)?.html_url || null;
    if (!url || !/^https?:\/\//i.test(url)) return;
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const handleAddCard = (item: PlanNode) => {
    const instance = apiRef.current;
    if (!instance) return;
    const current = instance.getSceneElements();
    if (current.some((element) => readCardMeta(element)?.itemId === item.id)) {
      notify(`${item.key} 已在白板中`, "info");
      return;
    }
    const [boundsX, boundsY] = getVisibleSceneBounds(instance.getAppState());
    const count = extractCardIds(current).size;
    const x = boundsX + 44 + (count % 2) * 356;
    const y = boundsY + 64 + (Math.floor(count / 2) % 4) * 300;
    const newElements = buildCardElements(item, x, y);
    instance.updateScene({
      elements: [...current, ...newElements],
      appState: {
        selectedElementIds: Object.fromEntries(
          newElements.map((element) => [element.id, true]),
        ) as { [id: string]: true },
      },
    });
    notify(`已添加 ${item.key} 卡片；拖动可移动，单击可在 PingCode 打开。`, "success");
  };

  const handleAddTemplate = () => {
    const instance = apiRef.current;
    if (!instance) return;
    const current = instance.getSceneElements();
    if (current.some((element) => readColumnMarker(element))) {
      notify("Scrum 列模板已经在白板中。", "info");
      return;
    }
    const [boundsX, boundsY] = getVisibleSceneBounds(instance.getAppState());
    const newElements = buildScrumColumnElements(boundsX + 30, boundsY + 46);
    // Columns are backgrounds: put them below existing cards/hand-drawn work.
    instance.updateScene({
      elements: [...newElements, ...current],
      appState: { selectedElementIds: {} },
    });
    window.setTimeout(() => {
      const active = apiRef.current;
      if (!active) return;
      active.scrollToContent(active.getSceneElements(), {
        fitToContent: true,
        animate: false,
      });
    }, 80);
    notify("已添加 Scrum 列：待办 / 进行中 / 评审中 / 已完成。", "success");
  };

  const saveLabel = (() => {
    if (saveState === "conflict") return "存在保存冲突";
    if (saveState === "saving") return "保存中…";
    if (saveState === "dirty") return "有未保存更改";
    if (saveState === "error") return "保存失败";
    if (saveState === "saved") {
      return `已保存 v${meta.version}${meta.updated_at ? ` · ${clockLabel(meta.updated_at)}` : ""}${meta.updated_by_name ? ` · ${meta.updated_by_name}` : ""}`;
    }
    return "尚未保存";
  })();

  if (loading && !editorScene) {
    return (
      <div data-testid="whiteboard-page" className="whiteboard-page">
        <div className="page-head plan-head whiteboard-head">
          <div>
            <div className="plan-crumbs"><span>规划中心</span><span>/</span><strong>规划白板</strong></div>
            <h1>规划白板</h1>
            <p>嵌入自托管的 Excalidraw 白板，用于把 PingCode 工作项摆成 Miro 风格的 Scrum 规划图。</p>
          </div>
        </div>
        <div className="state-card" data-testid="whiteboard-loading">
          <Loader2 size={22} className="spin" aria-hidden="true" />
          <p>正在读取白板…</p>
        </div>
      </div>
    );
  }

  if (loadError && !editorScene) {
    return (
      <div data-testid="whiteboard-page" className="whiteboard-page">
        <div className="page-head plan-head whiteboard-head">
          <div>
            <div className="plan-crumbs"><span>规划中心</span><span>/</span><strong>规划白板</strong></div>
            <h1>规划白板</h1>
          </div>
        </div>
        <div className="state-card error-state" role="alert" data-testid="whiteboard-error">
          <AlertTriangle size={24} aria-hidden="true" />
          <h2>白板加载失败</h2>
          <p>{loadError}</p>
          <div className="state-actions">
            <button type="button" className="btn btn-primary" onClick={() => void loadWhiteboard()}>重试</button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div data-testid="whiteboard-page" className="whiteboard-page">
      <div className="page-head plan-head whiteboard-head">
        <div>
          <div className="plan-crumbs"><span>规划中心</span><span>/</span><strong>规划白板</strong></div>
          <h1>规划白板</h1>
          <p>
            Excalidraw 自托管白板 · 从 PingCode 看板缓存生成工作项卡片 · 场景保存到本服务 SQLite ·
            P0 为共享保存（非实时协作），所有登录用户可编辑，不会写回 PingCode。
          </p>
        </div>
        <div className="page-actions whiteboard-actions">
          <button
            type="button"
            className="btn btn-quiet"
            data-testid="whiteboard-template-button"
            onClick={handleAddTemplate}
          >
            <Columns3 size={16} aria-hidden="true" />
            添加 Scrum 列
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            data-testid="whiteboard-reload-button"
            onClick={handleManualReload}
            disabled={saveState === "saving"}
          >
            <RefreshCw size={16} aria-hidden="true" />
            重新加载
          </button>
          <button
            type="button"
            className="btn btn-primary"
            data-testid="whiteboard-save-button"
            onClick={handleSaveNow}
            disabled={saveState === "saving" || saveState === "conflict"}
          >
            {saveState === "saving" ? (
              <Loader2 size={16} className="spin" aria-hidden="true" />
            ) : (
              <Save size={16} aria-hidden="true" />
            )}
            {saveState === "saving" ? "保存中…" : "立即保存"}
          </button>
        </div>
      </div>

      {conflict ? (
        <div className="whiteboard-conflict" role="alert" data-testid="whiteboard-conflict-banner">
          <AlertTriangle size={18} aria-hidden="true" />
          <div className="whiteboard-conflict-copy">
            <strong>白板已被其他用户更新，自动保存已暂停</strong>
            <p>
              {conflict.message}
              {conflict.latest
                ? ` 最新版本 v${conflict.latest.version} · ${conflict.latest.updated_by_name || "其他用户"} · ${clockLabel(conflict.latest.updated_at)}`
                : ""}
            </p>
          </div>
          <div className="whiteboard-conflict-actions">
            <button
              type="button"
              className="btn btn-secondary btn-small"
              data-testid="whiteboard-conflict-reload"
              onClick={() => void reloadFromServer()}
            >
              加载最新版本（放弃本地更改）
            </button>
            <button
              type="button"
              className="btn btn-danger btn-small"
              data-testid="whiteboard-conflict-overwrite"
              disabled={!conflict.latest}
              onClick={handleOverwriteConflict}
            >
              用我的内容覆盖最新版本
            </button>
          </div>
        </div>
      ) : null}

      {saveError && saveState === "error" ? (
        <div className="whiteboard-save-error" role="alert" data-testid="whiteboard-save-error">
          <AlertTriangle size={16} aria-hidden="true" />
          <span>{saveError}</span>
          <button type="button" className="btn btn-quiet btn-small" onClick={handleSaveNow}>重试保存</button>
        </div>
      ) : null}

      <div className="whiteboard-workspace">
        <aside className="whiteboard-sidebar card" data-testid="whiteboard-sidebar">
          <div className="whiteboard-sidebar-head">
            <div>
              <h2>PingCode 工作项</h2>
              <p>点「添加卡片」放入白板，点工作项名称查看详情；单击画布卡片可在 PingCode 打开，拖动可移动。卡片快照来自看板缓存，不会写回 PingCode。</p>
            </div>
            <div className="whiteboard-source-row">
              <label htmlFor="whiteboard-period">工作项来源</label>
              <select
                id="whiteboard-period"
                data-testid="whiteboard-period"
                value={sourcePeriod}
                disabled={!sourceBoard || workItemLoading}
                onChange={(event) => {
                  const next = event.target.value;
                  setSourcePeriod(next);
                  void loadWorkItems(next);
                }}
              >
                {sourceBoard?.periods.quarters.map((quarter) => (
                  <option key={quarter.id} value={quarter.id}>{quarter.label}</option>
                ))}
              </select>
            </div>
            <div className="whiteboard-filter-row">
              <span className="whiteboard-search-box">
                <Search size={14} aria-hidden="true" />
                <input
                  data-testid="whiteboard-search"
                  value={searchText}
                  onChange={(event) => setSearchText(event.target.value)}
                  placeholder="搜索编号、标题、负责人"
                  aria-label="搜索工作项"
                />
              </span>
            </div>
            <div className="whiteboard-role-filter" role="group" aria-label="按工作项角色筛选">
              {([
                ["all", "全部"],
                ["requirement", "需求"],
                ["feature", "特性"],
                ["story", "故事"],
                ["task", "任务"],
              ] as [RoleFilter, string][]).map(([value, label]) => (
                <button
                  key={value}
                  type="button"
                  className={cn("whiteboard-role-tab", roleFilter === value && "is-active")}
                  aria-pressed={roleFilter === value}
                  onClick={() => setRoleFilter(value)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {selectedCard ? (
            <div
              className="whiteboard-selected-card"
              data-testid="whiteboard-selected-card"
            >
              <div className="whiteboard-selected-copy">
                <span className="whiteboard-selected-eyebrow">已选卡片</span>
                <strong>{selectedCard.key} · {selectedCard.title}</strong>
              </div>
              <div className="whiteboard-selected-actions">
                <button
                  type="button"
                  className="btn btn-secondary btn-small"
                  data-testid="whiteboard-card-details"
                  disabled={!selectedWorkItem}
                  onClick={() => {
                    if (selectedWorkItem) setInspectorNode(selectedWorkItem);
                  }}
                >
                  {selectedWorkItem ? "查看工作项详情" : "当前缓存中无此工作项"}
                </button>
                {selectedPingCodeUrl ? (
                  <a
                    className="btn btn-quiet btn-small"
                    data-testid="whiteboard-open-pingcode"
                    href={selectedPingCodeUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    在 PingCode 打开 ↗
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}

          <div className="whiteboard-workitems" data-testid="whiteboard-workitems">
            {workItemLoading && workItems.length === 0 ? (
              <div className="whiteboard-list-state">
                <Loader2 size={17} className="spin" aria-hidden="true" />
                正在读取工作项…
              </div>
            ) : workItemError && !sourceBoard ? (
              <div className="whiteboard-list-state is-error">
                <AlertTriangle size={17} aria-hidden="true" />
                <span>{workItemError}</span>
                <button type="button" className="btn btn-quiet btn-small" onClick={() => void loadWorkItems(sourcePeriod || undefined)}>
                  重试
                </button>
              </div>
            ) : filteredWorkItems.length === 0 ? (
              <div className="whiteboard-list-state">
                没有符合筛选条件的工作项。
              </div>
            ) : (
              filteredWorkItems.map((item) => {
                const hasCard = cardIds.has(item.id);
                return (
                  <article
                    key={item.id}
                    className="whiteboard-workitem"
                    data-testid={`whiteboard-item-${item.key}`}
                  >
                    <div className="whiteboard-workitem-meta">
                      <span className={cn("role-tag", `role-${item.role}`)}>
                        {ROLE_SHORT[item.role] || "工作项"}
                      </span>
                      <span className="work-key">{item.key}</span>
                      <span className="whiteboard-owner">
                        {item.assignee ? (
                          <>
                            <span
                              className="avatar avatar-xs"
                              style={{ background: "var(--brand)", color: "#fff" }}
                            >
                              {initials(item.assignee.name)}
                            </span>
                            {item.assignee.name}
                          </>
                        ) : (
                          <span className="missing-inline">未分配</span>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="whiteboard-workitem-title"
                      onClick={() => setInspectorNode(item)}
                      title="查看工作项详情"
                    >
                      {item.title}
                    </button>
                    <button
                      type="button"
                      className={cn("btn btn-small whiteboard-add-button", !hasCard && "btn-secondary")}
                      data-testid={`whiteboard-add-${item.key}`}
                      disabled={hasCard || !editorReady}
                      onClick={() => handleAddCard(item)}
                    >
                      {hasCard ? <Check size={14} aria-hidden="true" /> : null}
                      {hasCard ? "已在白板" : "＋ 添加卡片"}
                    </button>
                  </article>
                );
              })
            )}
          </div>
          <div className="whiteboard-sidebar-foot">
            <span>共 {workItems.length} 个工作项</span>
            <span>当前显示 {filteredWorkItems.length} 个</span>
            {workItemError && sourceBoard ? <span className="whiteboard-inline-error">{workItemError}</span> : null}
          </div>
        </aside>

        <section className="whiteboard-canvas-panel card" aria-label="Excalidraw 规划白板">
          <div className="whiteboard-canvas-bar">
            <input
              className="whiteboard-title-input"
              data-testid="whiteboard-title-input"
              value={title}
              maxLength={80}
              aria-label="白板标题"
              onChange={(event) => handleTitleChange(event.target.value)}
            />
            <span
              className={cn(
                "whiteboard-save-state",
                `is-${saveState}`,
              )}
              data-testid="whiteboard-save-state"
              title="P0 共享保存：自动保存有约 1.1 秒延迟；版本冲突时会提示，不会静默覆盖他人修改。"
            >
              {saveState === "saving" ? <Loader2 size={13} className="spin" aria-hidden="true" /> : null}
              {saveState === "saved" ? <Check size={13} aria-hidden="true" /> : null}
              {saveLabel}
            </span>
            <span className="whiteboard-shared-note">
              共享保存 · 非实时协作
            </span>
          </div>
          <div
            className="whiteboard-canvas-shell"
            data-testid="whiteboard-canvas"
            onPointerDown={handleCanvasPointerDown}
            onPointerUp={handleCanvasPointerUp}
          >
            {editorScene ? (
              <Excalidraw
                key={editorKey}
                excalidrawAPI={(instance) => {
                  apiRef.current = instance;
                  setEditorReady(true);
                }}
                initialData={editorScene}
                onChange={handleExcalidrawChange}
                theme="light"
                name={title || "Scrum 规划白板"}
                langCode="zh-CN"
              />
            ) : null}
          </div>
        </section>
      </div>

      <NodeInspector node={inspectorNode} onClose={() => setInspectorNode(null)} />
    </div>
  );
}
