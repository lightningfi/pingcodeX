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
  exportToBlob,
  getSceneVersion,
  getVisibleSceneBounds,
  serializeAsJSON,
  viewportCoordsToSceneCoords,
} from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import type {
  Collaborator,
  ExcalidrawImperativeAPI,
  ExcalidrawInitialDataState,
} from "@excalidraw/excalidraw/types";
import type { ExcalidrawElement } from "@excalidraw/excalidraw/element/types";
import {
  AlertTriangle,
  Check,
  Columns3,
  Download,
  Loader2,
  Pencil,
  Plus,
  Lock,
  LockOpen,
  RefreshCw,
  Save,
  Search,
  Share2,
  Trash2,
} from "lucide-react";
import {
  ApiError,
  api,
  errorMessage,
  getTeamRequestContext,
} from "../api";
import { NodeInspector } from "../components/NodeInspector";
import { useToast } from "../components/Toast";
import type {
  BoardResponse,
  PlanNode,
  Role,
  WhiteboardBoard,
  WhiteboardListResponse,
  SessionInfo,
} from "../types";
import {
  ROLE_SHORT,
  cn,
  formatHours,
  formatRange,
  initials,
} from "../utils";

interface WhiteboardPageProps {
  session: SessionInfo;
  onSessionExpired: (message: string) => void;
  dataRevision?: number;
  /** Anonymous share-link viewers can see the board but cannot edit. */
  readOnly?: boolean;
  /** Team context passed by a deep-link route (team name or id). */
  routeTeamKey?: string;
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
const CARD_COLORS: Record<string, { stroke: string; bg: string; soft: string }> = {
  // Palette aligned with the app design tokens (--brand / --blue / --violet / --muted).
  requirement: { stroke: "#1f6f5c", bg: "#fffdf8", soft: "#e3f0eb" },
  feature: { stroke: "#3f7d70", bg: "#fffdf8", soft: "#eaf3ef" },
  story: { stroke: "#35699d", bg: "#fffdf8", soft: "#e8f0f9" },
  task: { stroke: "#6c5aa1", bg: "#fffdf8", soft: "#efecf8" },
  other: { stroke: "#6d7b74", bg: "#fffdf8", soft: "#f2eee4" },
};
const CARD_INK = "#172821";
const CARD_INK_SOFT = "#34473f";
const CARD_MUTED = "#6d7b74";
const CARD_LINE = "#e8e2d6";
const CARD_DIVIDER = "#ede8dc";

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

interface LinkTargetInfo {
  url: string;
  key: string;
  title: string;
}

function readLinkInfo(element: { customData?: unknown }): LinkTargetInfo | null {
  const custom = element.customData as { traceboardLink?: unknown } | undefined;
  const data = custom?.traceboardLink;
  if (!data || typeof data !== "object") return null;
  const record = data as Record<string, unknown>;
  const url = record.url;
  if (typeof url !== "string" || !/^https?:\/\//i.test(url)) return null;
  return {
    url,
    key: typeof record.key === "string" ? record.key : "",
    title: typeof record.title === "string" ? record.title : "",
  };
}

function readLinkTarget(element: { customData?: unknown }): string | null {
  return readLinkInfo(element)?.url ?? null;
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

function cardMetaFor(item: PlanNode): Record<string, unknown> {
  return {
    kind: CARD_KIND,
    itemId: item.id,
    key: item.key,
    title: item.title,
    role: item.role,
    htmlUrl: item.html_url || null,
    cardRev: 5,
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
  const linkDataFor = (node: PlanNode): Record<string, unknown> | null => {
    const url = node.html_url && /^https?:\/\//i.test(node.html_url) ? node.html_url : null;
    if (!url) return null;
    return {
      traceboardLink: {
        url,
        itemId: node.id,
        key: node.key,
        title: node.title || "",
      },
    };
  };
  const itemLinkData = linkDataFor(item);
  const linkPropsFor = (node: PlanNode): Record<string, unknown> => {
    const link = linkDataFor(node);
    return link ? { customData: { ...meta, ...link } } : {};
  };
  const owner = item.assignee?.name || "未分配";
  const ownerInitials = item.assignee ? initials(item.assignee.name || "?") : "?";
  const dateText = item.start || item.due ? formatRange(item.start, item.due) : "未排期";
  const roleLabel = ROLE_SHORT[item.role] || "工作项";
  const W = CARD_WIDTH;
  const PAD = 18;
  const innerWidth = W - PAD * 2;
  const extra: Record<string, unknown>[] = [];
  const shared = {
    strokeStyle: "solid",
    fillStyle: "solid",
    roughness: 0,
    opacity: 100,
    customData: meta,
  };
  const pushRect = (
    prefix: string,
    rx: number,
    ry: number,
    width: number,
    height: number,
    backgroundColor: string,
    strokeColor: string,
    extraProps: Record<string, unknown> = {},
  ) => {
    extra.push({
      type: "rectangle",
      id: newId(prefix),
      x: rx,
      y: ry,
      width: Math.max(width, 1),
      height: Math.max(height, 1),
      strokeColor,
      backgroundColor,
      strokeWidth: 1,
      roundness: { type: 3 },
      groupIds: [groupId],
      ...shared,
      ...extraProps,
    });
  };
  const pushText = (
    prefix: string,
    tx: number,
    ty: number,
    text: string,
    fontSize: number,
    color: string,
    extraProps: Record<string, unknown> = {},
  ) => {
    extra.push({
      type: "text",
      id: newId(prefix),
      x: tx,
      y: ty,
      text,
      fontSize,
      fontFamily: FONT_FAMILY.Helvetica,
      strokeColor: color,
      textAlign: "left",
      verticalAlign: "top",
      groupIds: [groupId],
      ...shared,
      ...extraProps,
    });
  };

  let cursor = y + 18;

  // Header: key chip + role label, matching the soft-chip language used elsewhere.
  const badgeWidth = Math.min(160, Math.max(52, Math.ceil(textUnits(item.key) * 6.6) + 18));
  const badgeLinkProps = itemLinkData ? { customData: { ...meta, ...itemLinkData } } : {};
  pushRect("tbcard-badge", x + PAD, cursor, badgeWidth, 20, palette.soft, palette.stroke, {
    ...badgeLinkProps,
    strokeWidth: 1,
  });
  pushText("tbcard-key", x + PAD + 9, cursor + 4.5, item.key, 10.5, palette.stroke, badgeLinkProps);
  pushText("tbcard-role", x + PAD + badgeWidth + 9, cursor + 4.5, roleLabel, 10.5, CARD_MUTED);
  cursor += 32;

  // Title: two lines max, sized so the longest CJK title still fits the width.
  const titleSize = 15;
  const titleText = normalizeTitle(item.title, Math.floor(innerWidth / titleSize) - 1, 2);
  const titleLines = Math.max(1, titleText.split("\n").length);
  pushText("tbcard-title", x + PAD, cursor, titleText, titleSize, CARD_INK);
  cursor += titleLines * 20 + 13;

  // Divider + meta block (owner, schedule) keeps the same left edge as the title.
  pushRect("tbcard-div", x + PAD, cursor, innerWidth, 1, CARD_DIVIDER, CARD_DIVIDER, {
    strokeWidth: 0,
    roundness: null,
  });
  cursor += 13;

  pushRect("tbcard-avatar", x + PAD, cursor, 24, 24, palette.stroke, palette.stroke);
  pushText("tbcard-avatar-initials", x + PAD + 6, cursor + 6, ownerInitials, 10, "#ffffff");
  pushText("tbcard-owner", x + PAD + 32, cursor + 4.5, owner, 12, CARD_INK_SOFT);
  cursor += 24 + 8;
  pushText("tbcard-schedule", x + PAD, cursor, dateText, 11.5, CARD_MUTED);
  cursor += 17 + 14;


  // Body: one soft panel with aligned rows (summary line first, then children).
  // Rows share a single type scale and left edge so cards of any shape line up.
  type CardRow = { label: string; node?: PlanNode };
  const rows: CardRow[] = [];
  const rowLabel = (node: PlanNode, availUnits: number) => {
    const details = `${node.assignee?.name || "未分配"} · ${estimateText(node.estimate_hours)}`;
    const separator = " · ";
    const title = truncateUnits(
      node.title || "（无标题）",
      Math.max(4, availUnits - textUnits(details) - textUnits(separator)),
    );
    return `${title}${separator}${details}`;
  };

  if (item.role === "requirement") {
    const features = item.children.filter((child) => child.role === "feature");
    if (features.length === 0) {
      rows.push({ label: "关联特性：无" });
    } else {
      const featureEstimates = features
        .map((feature) => feature.estimate_hours)
        .filter((hours): hours is number => hasEstimate(hours));
      const missing = features.length - featureEstimates.length;
      const total = featureEstimates.reduce((sum, hours) => sum + hours, 0);
      rows.push({
        label: `特性 ${features.length} 项 · 预估合计 ${formatHours(total)}h${missing > 0 ? `（${missing} 项未填）` : ""}`,
      });
      for (const feature of features) rows.push({ label: "", node: feature });
    }
  } else if (item.role === "story") {
    const tasks = collectDescendantTasks(item);
    const taskEstimates = tasks
      .map((task) => task.estimate_hours)
      .filter((hours): hours is number => hasEstimate(hours));
    const missing = tasks.length - taskEstimates.length;
    const taskSum = taskEstimates.reduce((sum, hours) => sum + hours, 0);
    rows.push({
      label: `故事工时 ${estimateText(item.estimate_hours)} · 子任务合计 ${tasks.length > 0 ? `${formatHours(taskSum)}h` : "—"}${missing > 0 ? `（${missing} 项未填）` : ""}`,
    });
    if (tasks.length === 0) {
      rows.push({ label: "子任务：无" });
    } else {
      for (const task of tasks) rows.push({ label: "", node: task });
    }
  } else {
    rows.push({ label: `预估工时 ${estimateText(item.estimate_hours)}` });
    if (item.role === "feature") {
      const stories = item.children.filter((child) => child.role === "story");
      rows.push({ label: `关联故事 ${stories.length} 项` });
    }
  }

  const ROW_H = 19;
  const PANEL_PAD_X = 12;
  const PANEL_PAD_Y = 10;
  if (rows.length > 0) {
    const panelH = PANEL_PAD_Y * 2 + rows.length * ROW_H;
    pushRect("tbcard-panel", x + PAD, cursor, innerWidth, panelH, palette.soft, palette.soft, {
      strokeWidth: 0,
    });
    let rowY = cursor + PANEL_PAD_Y;
    for (const row of rows) {
      if (row.node) {
        const linkProps = linkPropsFor(row.node);
        const keyWidth = textUnits(row.node.key) * 10.5 + 9;
        const availUnits = (innerWidth - PANEL_PAD_X * 2 - keyWidth) / 10.5;
        pushText("tbcard-row-key", x + PAD + PANEL_PAD_X, rowY, row.node.key, 10.5, palette.stroke, linkProps);
        pushText(
          "tbcard-row",
          x + PAD + PANEL_PAD_X + keyWidth,
          rowY,
          rowLabel(row.node, availUnits),
          10.5,
          CARD_INK_SOFT,
          linkProps,
        );
        // Whole row is the click target; no per-row arrow glyph to keep it calm.
        extra.push({
          type: "rectangle",
          id: newId("tbcard-row-link"),
          x: x + PAD + PANEL_PAD_X - 4,
          y: rowY - 3,
          width: innerWidth - PANEL_PAD_X * 2 + 8,
          height: ROW_H - 2,
          strokeColor: "transparent",
          backgroundColor: "transparent",
          strokeWidth: 0,
          roundness: null,
          groupIds: [groupId],
          ...shared,
          ...linkProps,
        });
      } else {
        pushText("tbcard-row", x + PAD + PANEL_PAD_X, rowY, row.label, 10.5, CARD_MUTED);
      }
      rowY += ROW_H;
    }
    cursor += panelH + 14;
  }

  // Footer: full-width ghost button, the only place that opens PingCode from the
  // card body (the key chip stays clickable too).
  if (htmlUrl) {
    const footerH = 30;
    const linkData =
      itemLinkData ?? { traceboardLink: { url: htmlUrl, itemId: item.id, key: item.key, title: item.title || "" } };
    extra.push({
      type: "rectangle",
      id: newId("tbcard-link"),
      x: x + PAD,
      y: cursor,
      width: innerWidth,
      height: footerH,
      strokeColor: palette.stroke,
      backgroundColor: "#ffffff",
      strokeWidth: 1,
      roundness: { type: 3 },
      groupIds: [groupId],
      strokeStyle: "solid",
      fillStyle: "solid",
      roughness: 0,
      opacity: 100,
      customData: { ...meta, ...linkData },
    });
    extra.push({
      type: "text",
      id: newId("tbcard-link-text"),
      x: x + PAD + 12,
      y: cursor + 8,
      text: `在 PingCode 打开 ${item.key}  ↗`,
      fontSize: 11,
      fontFamily: FONT_FAMILY.Helvetica,
      strokeColor: palette.stroke,
      textAlign: "left",
      verticalAlign: "top",
      groupIds: [groupId],
      strokeStyle: "solid",
      fillStyle: "solid",
      roughness: 0,
      opacity: 100,
      customData: { ...meta, ...linkData },
    });
    cursor += footerH;
  }
  cursor += 18;
  const height = Math.ceil(cursor - y);

  const skeleton = [
    {
      type: "rectangle",
      id: newId("tbcard-bg"),
      x,
      y,
      width: W,
      height,
      strokeColor: CARD_LINE,
      backgroundColor: palette.bg,
      strokeWidth: 1.25,
      roundness: { type: 3 },
      groupIds: [groupId],
      ...shared,
    },
    // Inset left accent rail (no roundness so it never bulges past the card's corner).
    {
      type: "rectangle",
      id: newId("tbcard-accent"),
      x: x + 1,
      y: y + 14,
      width: 4,
      height: Math.max(height - 28, 1),
      strokeColor: palette.stroke,
      backgroundColor: palette.stroke,
      strokeWidth: 0,
      roundness: null,
      groupIds: [groupId],
      ...shared,
    },
    ...extra,
  ];
  return convertToExcalidrawElements(skeleton as Parameters<typeof convertToExcalidrawElements>[0], {
    regenerateIds: false,
  });
}

function buildScrumColumnElements(x: number, y: number): ExcalidrawElement[] {
  const columns = [
    { name: "待办", sub: "To do", stroke: "#6d7b74", bg: "#f5f2ea", title: "#34473f" },
    { name: "进行中", sub: "In progress", stroke: "#35699d", bg: "#eef3f9", title: "#35699d" },
    { name: "评审中", sub: "Review", stroke: "#b17616", bg: "#fbf4e4", title: "#8e5c0a" },
    { name: "已完成", sub: "Done", stroke: "#1f6f5c", bg: "#eaf3ef", title: "#1f6f5c" },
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
        strokeColor: column.title,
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
        strokeColor: "#8b9791",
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

function safeFileName(value: string): string {
  return (value || "traceboard-whiteboard").replace(/[\\/:*?"<>|]+/g, "-").trim().slice(0, 60) || "traceboard-whiteboard";
}

function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 2000);
}

interface ActiveDoc {
  kind: "team" | "personal";
  id: string | null;
  quarter: string | null;
  title: string;
}

const COLLABORATOR_PALETTE: { background: string; stroke: string }[] = [
  { background: "#e8f5ee", stroke: "#2f7560" },
  { background: "#fdeee4", stroke: "#c06b34" },
  { background: "#e8effb", stroke: "#3860ad" },
  { background: "#f6eafb", stroke: "#8a4ba8" },
  { background: "#fdf3d9", stroke: "#a67c1e" },
  { background: "#fbe8ec", stroke: "#b54a64" },
];

export default function WhiteboardPage({
  session,
  onSessionExpired,
  dataRevision = 0,
  readOnly = false,
  routeTeamKey = "",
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
  const [boardList, setBoardList] = useState<WhiteboardListResponse | null>(null);
  const [activeDoc, setActiveDoc] = useState<ActiveDoc | null>(null);
  const activeDocRef = useRef<ActiveDoc | null>(null);
  activeDocRef.current = activeDoc;
  const [teamQuarter, setTeamQuarter] = useState("");
  const [boardBusy, setBoardBusy] = useState(false);
  const [exporting, setExporting] = useState<"png" | "scene" | null>(null);
  const [docLock, setDocLock] = useState<{ locked: boolean; by: string; canUnlock: boolean }>({
    locked: false,
    by: "",
    canUnlock: false,
  });
  const [clientId] = useState(() => Math.random().toString(36).slice(2, 10));
  const [onlineMembers, setOnlineMembers] = useState<
    { id: string; name: string; color: number }[]
  >([]);
  const [wsStatus, setWsStatus] = useState<"connecting" | "connected" | "reconnecting">(
    "connecting",
  );
  const collaboratorsRef = useRef<Map<string, Collaborator>>(new Map());
  const pointerSendRef = useRef(0);
  const wsRef = useRef<WebSocket | null>(null);
  const wsSendTimerRef = useRef<number | null>(null);
  const remoteApplyingTimerRef = useRef<number | null>(null);
  const remoteApplyingRef = useRef(false);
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


  // Realtime collaboration (R9e): relay element snapshots + presence in a room.
  useEffect(() => {
    if (!activeDoc) return;
    const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
    const params = new URLSearchParams({ client: clientId });
    if (activeDoc.kind === "personal" && activeDoc.id) {
      params.set("kind", "personal");
      params.set("doc_id", activeDoc.id);
    } else {
      params.set("kind", "team");
      if (activeDoc.quarter) params.set("quarter", activeDoc.quarter);
    }
    const teamKey =
      routeTeamKey || getTeamRequestContext() || ("active_team" in session && session.active_team ? session.active_team.id : "");
    if (teamKey) params.set("team", teamKey);
    let stopped = false;
    let retryTimer: number | null = null;
    const connect = () => {
      if (stopped) return;
      let socket: WebSocket;
      try {
        socket = new WebSocket(
          `${proto}//${window.location.host}/api/ws/whiteboard?${params.toString()}`,
        );
      } catch {
        return;
      }
      wsRef.current = socket;
      socket.onopen = () => {
        setWsStatus("connected");
      };
      socket.onmessage = (event) => {
        let data: unknown;
        try {
          data = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (!data || typeof data !== "object") return;
        const message = data as Record<string, unknown>;
        if (message.type === "presence" && Array.isArray(message.clients)) {
          const clients = message.clients as { id: string; name: string; color: number }[];
          setOnlineMembers(clients);
          // Drop cursors of collaborators who left the room.
          const activeIds = new Set(clients.map((item) => item.id));
          let removed = false;
          for (const id of collaboratorsRef.current.keys()) {
            if (!activeIds.has(id)) {
              collaboratorsRef.current.delete(id);
              removed = true;
            }
          }
          if (removed) {
            apiRef.current?.updateScene({
              collaborators: new Map(collaboratorsRef.current) as never,
            });
          }
          return;
        }
        if (message.type === "pointer" && typeof message.from === "string" && message.pointer) {
          const pointer = message.pointer as { x: number; y: number; tool: "pointer" | "laser" };
          if (typeof pointer.x !== "number" || typeof pointer.y !== "number") return;
          const tone = COLLABORATOR_PALETTE[(Number(message.color) || 0) % COLLABORATOR_PALETTE.length];
          collaboratorsRef.current.set(message.from, {
            pointer: { x: pointer.x, y: pointer.y, tool: pointer.tool === "laser" ? "laser" : "pointer" },
            button: message.button === "down" ? "down" : "up",
            username: typeof message.name === "string" ? message.name : "协作者",
            color: tone,
          });
          apiRef.current?.updateScene({
            collaborators: new Map(collaboratorsRef.current) as never,
          });
          return;
        }
        if (message.type === "elements" && Array.isArray(message.elements)) {
          const instance = apiRef.current;
          if (!instance) return;
          remoteApplyingRef.current = true;
          if (remoteApplyingTimerRef.current) window.clearTimeout(remoteApplyingTimerRef.current);
          try {
            instance.updateScene({ elements: message.elements as ExcalidrawElement[] });
          } catch {
            remoteApplyingRef.current = false;
          }
          // Keep the guard active across Excalidraw's async onChange so a
          // remote scene is never echoed back as a local edit/save.
          remoteApplyingTimerRef.current = window.setTimeout(() => {
            remoteApplyingRef.current = false;
            remoteApplyingTimerRef.current = null;
          }, 120);
          return;
        }
        if (message.type === "lock") {
          const locked = Boolean(message.locked);
          const by = typeof message.locked_by_name === "string" ? message.locked_by_name : "";
          setDocLock((prev) => ({ ...prev, locked, by }));
          notify(
            locked ? `白板已被「${by || "其他用户"}」锁定，进入只读模式。` : "白板已解锁，恢复编辑。",
            locked ? "info" : "success",
          );
          return;
        }
        if (message.type === "saved" && typeof message.version === "number") {
          const nextVersion = Number(message.version);
          if (nextVersion > versionRef.current) versionRef.current = nextVersion;
          setMeta((prev) => ({
            version: Math.max(prev.version, nextVersion),
            updated_at:
              typeof message.updated_at === "number" ? message.updated_at : prev.updated_at,
            updated_by_name:
              typeof message.updated_by_name === "string"
                ? message.updated_by_name
                : prev.updated_by_name,
          }));
          if (!dirtyRef.current) setSaveState("saved");
        }
      };
      socket.onclose = () => {
        if (wsRef.current === socket) wsRef.current = null;
        setWsStatus("reconnecting");
        collaboratorsRef.current.clear();
        apiRef.current?.updateScene({ collaborators: new Map() });
        if (!stopped) retryTimer = window.setTimeout(connect, 1500);
      };
      socket.onerror = () => {
        try {
          socket.close();
        } catch {
          // ignore
        }
      };
    };
    connect();
    return () => {
      stopped = true;
      if (retryTimer) window.clearTimeout(retryTimer);
      if (wsSendTimerRef.current) {
        window.clearTimeout(wsSendTimerRef.current);
        wsSendTimerRef.current = null;
      }
      const socket = wsRef.current;
      wsRef.current = null;
      try {
        socket?.close();
      } catch {
        // ignore
      }
      setOnlineMembers([]);
      setWsStatus("connecting");
      collaboratorsRef.current.clear();
      if (remoteApplyingTimerRef.current) {
        window.clearTimeout(remoteApplyingTimerRef.current);
        remoteApplyingTimerRef.current = null;
      }
    };
  }, [activeDoc, clientId, routeTeamKey]);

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
  const [hoverLink, setHoverLink] = useState<LinkTargetInfo | null>(null);
  const hoverLinkKeyRef = useRef("");
  const linkTipRef = useRef<HTMLDivElement | null>(null);
  const pointerPosRef = useRef({ x: 0, y: 0 });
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

  // Rebuild cards saved by older builds (cardRev < 5) in place so they gain
  // the unified design-system styling and clean link affordances.
  const cardUpgradeKeyRef = useRef(-1);
  useEffect(() => {
    if (!editorReady || !sourceBoard) return;
    if (cardUpgradeKeyRef.current === editorKey) return;
    const instance = apiRef.current;
    if (!instance) return;
    cardUpgradeKeyRef.current = editorKey;
    const current = instance.getSceneElements();
    const groups = new Map<string, number[]>();
    current.forEach((element, index) => {
      if (!readCardMeta(element)) return;
      const groupId = element.groupIds?.[0] || element.id;
      const list = groups.get(groupId);
      if (list) list.push(index);
      else groups.set(groupId, [index]);
    });
    if (groups.size === 0) return;
    const replaced = new Map<number, ExcalidrawElement[]>();
    const skipped = new Set<number>();
    // Bounding boxes of every card, used to sweep up orphan link fragments left
    // behind by older card builds (they carried traceboardLink but no card meta,
    // so the group scan above cannot see them and they used to linger as stray
    // pills floating on top of the new layout).
    const cardBoxes: Array<{ itemId: string; x1: number; y1: number; x2: number; y2: number }> = [];
    let changed = false;
    for (const indices of groups.values()) {
      const first = current[indices[0]];
      const groupElements = indices.map((index) => current[index]);
      const minX = Math.min(...groupElements.map((element) => Number(element.x || 0)));
      const minY = Math.min(...groupElements.map((element) => Number(element.y || 0)));
      const maxX = Math.max(
        ...groupElements.map((element) => Number(element.x || 0) + Number(element.width || 0)),
      );
      const maxY = Math.max(
        ...groupElements.map((element) => Number(element.y || 0) + Number(element.height || 0)),
      );
      const meta = readCardMeta(first);
      if (meta) cardBoxes.push({ itemId: meta.itemId, x1: minX - 8, y1: minY - 8, x2: maxX + 8, y2: maxY + 8 });
      const data = readTraceboardData(first);
      if (data && data.cardRev === 5) continue;
      const item = meta ? workItemsByIdRef.current.get(meta.itemId) : null;
      if (!item) continue;
      replaced.set(indices[0], buildCardElements(item, minX, minY));
      indices.slice(1).forEach((index) => skipped.add(index));
      changed = true;
    }
    // Sweep orphan fragments that sit inside a card of the same work item but are
    // not part of that card's group.
    if (cardBoxes.length > 0) {
      current.forEach((element, index) => {
        if (skipped.has(index) || replaced.has(index)) return;
        if (readTraceboardData(element)) return; // owns card/column meta -> keep
        const custom = element.customData as { traceboardLink?: { itemId?: string } } | undefined;
        const itemId = custom?.traceboardLink?.itemId;
        if (!itemId) return;
        const cx = Number(element.x || 0) + Number(element.width || 0) / 2;
        const cy = Number(element.y || 0) + Number(element.height || 0) / 2;
        const inside = cardBoxes.some(
          (box) => box.itemId === itemId && cx >= box.x1 && cx <= box.x2 && cy >= box.y1 && cy <= box.y2,
        );
        if (inside) {
          skipped.add(index);
          changed = true;
        }
      });
    }
    if (!changed) return;
    const next: ExcalidrawElement[] = [];
    current.forEach((element, index) => {
      const rebuilt = replaced.get(index);
      if (rebuilt) next.push(...rebuilt);
      else if (!skipped.has(index)) next.push(element);
    });
    remoteApplyingRef.current = true;
    try {
      instance.updateScene({ elements: next });
    } catch {
      remoteApplyingRef.current = false;
      return;
    }
    window.setTimeout(() => {
      remoteApplyingRef.current = false;
    }, 0);
  }, [editorReady, editorKey, sourceBoard]);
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
    setDocLock({
      locked: Boolean(board?.locked_by_id),
      by: board?.locked_by_name || "",
      canUnlock: Boolean(
        board &&
          (board.kind === "personal" ? board.is_owner : Boolean(session.authenticated && session.can_manage)),
      ),
    });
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session]);


  const fetchActiveBoard = useCallback(async (): Promise<WhiteboardBoard | null> => {
    const current = activeDocRef.current;
    if (current?.kind === "personal" && current.id) {
      return (await api.whiteboardDoc(current.id)).board;
    }
    return (await api.whiteboard(current?.quarter ?? null)).board;
  }, []);

  const refreshBoardList = useCallback(async (): Promise<WhiteboardListResponse> => {
    const list = await api.whiteboardList();
    setBoardList(list);
    return list;
  }, []);

  const openTeamBoard = useCallback(
    async (quarter: string) => {
      setBoardBusy(true);
      try {
        const response = await api.whiteboard(quarter);
        const board = response.board;
        applyBoardToEditor(board);
        setTeamQuarter(quarter);
        setActiveDoc({ kind: "team", id: board?.id ?? null, quarter, title: board?.title || "" });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return;
        }
        notify(errorMessage(err, "读取团队白板失败，请稍后重试。"), "error");
      } finally {
        setBoardBusy(false);
      }
    },
    [applyBoardToEditor, notify, onSessionExpired],
  );

  const openPersonalBoard = useCallback(
    async (docId: string, preloaded?: WhiteboardBoard | null) => {
      setBoardBusy(true);
      try {
        const board = preloaded ?? (await api.whiteboardDoc(docId)).board;
        applyBoardToEditor(board);
        setActiveDoc({
          kind: "personal",
          id: board.id ?? docId,
          quarter: null,
          title: board.title || "",
        });
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return;
        }
        notify(errorMessage(err, "读取个人白板失败，请稍后重试。"), "error");
      } finally {
        setBoardBusy(false);
      }
    },
    [applyBoardToEditor, notify, onSessionExpired],
  );

  const loadWhiteboard = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const list = await api.whiteboardList();
      setBoardList(list);
      const response = await api.whiteboard(list.current_quarter);
      const board = response.board;
      applyBoardToEditor(board);
      setTeamQuarter(list.current_quarter);
      setActiveDoc({
        kind: "team",
        id: board?.id ?? null,
        quarter: list.current_quarter,
        title: board?.title || "",
      });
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
        const currentDoc = activeDocRef.current;
        const saveTitle = titleRef.current.trim() || "Scrum 规划白板";
        const response =
          currentDoc?.kind === "personal" && currentDoc.id
            ? await api.saveWhiteboardDoc(currentDoc.id, {
                title: saveTitle,
                scene,
                base_version: baseVersion,
              })
            : await api.saveWhiteboard({
                title: saveTitle,
                scene,
                base_version: baseVersion,
                quarter: currentDoc?.quarter ?? undefined,
              });
        if (generation !== loadGenerationRef.current) return false;
        if (response.board?.id && currentDoc && currentDoc.id === null) {
          setActiveDoc({ ...currentDoc, id: response.board.id });
          void refreshBoardList().catch(() => undefined);
        }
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
        if (err instanceof ApiError && err.status === 423) {
          setDocLock((prev) => ({ ...prev, locked: true, by: prev.by || "团队负责人" }));
          setSaveState("idle");
          notify(err.message, "error");
          return false;
        }
        if (err instanceof ApiError && err.code === "WHITEBOARD_VERSION_CONFLICT") {
          let latest: WhiteboardBoard | null = null;
          try {
            latest = await fetchActiveBoard();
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
    [fetchActiveBoard, notify, onSessionExpired, refreshBoardList, scheduleSave],
  );

  const persistRef = useRef(persist);
  persistRef.current = persist;

  const broadcastElements = useCallback((elements: readonly ExcalidrawElement[]) => {
    if (readOnly) return;
    const socket = wsRef.current;
    if (!socket || socket.readyState !== WebSocket.OPEN) return;
    if (wsSendTimerRef.current) window.clearTimeout(wsSendTimerRef.current);
    const snapshot = elements as unknown[];
    wsSendTimerRef.current = window.setTimeout(() => {
      wsSendTimerRef.current = null;
      const active = wsRef.current;
      if (active && active.readyState === WebSocket.OPEN) {
        try {
          active.send(JSON.stringify({ type: "elements", elements: snapshot }));
        } catch {
          // ignore transient send errors
        }
      }
    }, 60);
  }, [readOnly]);

  const broadcastPointer = useCallback(
    (payload: {
      pointer: { x: number; y: number; tool: "pointer" | "laser" };
      button: "down" | "up";
    }) => {
      if (readOnly) return;
      const socket = wsRef.current;
      if (!socket || socket.readyState !== WebSocket.OPEN) return;
      const now = Date.now();
      if (now - pointerSendRef.current < 45) return;
      pointerSendRef.current = now;
      try {
        socket.send(JSON.stringify({ type: "pointer", ...payload }));
      } catch {
        // ignore transient send errors
      }
    },
    [readOnly],
  );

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

      if (remoteApplyingRef.current) {
        lastSavedSceneVersionRef.current = sceneVersion;
        return;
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
        broadcastElements(elements);
      }
    },
    [broadcastElements, scheduleSave],
  );

  const reloadFromServer = useCallback(async () => {
    try {
      const board = await fetchActiveBoard();
      applyBoardToEditor(board);
      notify("已重新加载白板最新版本。", "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "重新加载白板失败，请稍后重试。"), "error");
    }
  }, [applyBoardToEditor, fetchActiveBoard, notify, onSessionExpired]);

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

  const handleSelectQuarter = (quarter: string) => {
    if (!quarter) return;
    if (activeDoc?.kind === "team" && quarter === teamQuarter) return;
    if ((dirtyRef.current || savingRef.current || conflictRef.current) &&
        !window.confirm("切换白板会丢弃尚未保存的更改，确定继续吗？")) {
      return;
    }
    void openTeamBoard(quarter);
  };

  const handleCreatePersonal = async () => {
    setBoardBusy(true);
    try {
      const response = await api.createWhiteboard({ title: "我的规划白板" });
      await refreshBoardList();
      await openPersonalBoard(String(response.board.id || ""), response.board);
      notify("已创建个人白板。", "success");
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "创建个人白板失败。"), "error");
    } finally {
      setBoardBusy(false);
    }
  };

  const handleRenamePersonal = async (doc: { id: string; title: string }) => {
    const next = window.prompt("白板名称", doc.title);
    if (next === null) return;
    const nextTitle = next.trim();
    if (!nextTitle) return;
    try {
      const response = await api.patchWhiteboardDoc(doc.id, { title: nextTitle });
      await refreshBoardList();
      if (activeDoc?.kind === "personal" && activeDoc.id === doc.id) {
        setTitle(response.board.title);
        titleRef.current = response.board.title;
      }
    } catch (err) {
      notify(errorMessage(err, "重命名失败。"), "error");
    }
  };

  const handleToggleSharePersonal = async (doc: { id: string; shared: boolean }) => {
    try {
      await api.patchWhiteboardDoc(doc.id, { shared: !doc.shared });
      await refreshBoardList();
      notify(doc.shared ? "已取消共享该白板。" : "已将该白板共享给团队成员。", "success");
    } catch (err) {
      notify(errorMessage(err, "修改共享设置失败。"), "error");
    }
  };

  const handleDeletePersonal = async (doc: { id: string; title: string }) => {
    if (!window.confirm(`确定删除个人白板「${doc.title}」吗？删除后无法恢复。`)) return;
    setBoardBusy(true);
    try {
      await api.deleteWhiteboardDoc(doc.id);
      const list = await refreshBoardList();
      if (activeDoc?.kind === "personal" && activeDoc.id === doc.id) {
        await openTeamBoard(teamQuarter || list.current_quarter);
      }
      notify("已删除个人白板。", "success");
    } catch (err) {
      notify(errorMessage(err, "删除个人白板失败。"), "error");
    } finally {
      setBoardBusy(false);
    }
  };

  const handleExportPng = async () => {
    const instance = apiRef.current;
    if (!instance || exporting) return;
    setExporting("png");
    try {
      const blob = await exportToBlob({
        elements: instance.getSceneElements(),
        appState: instance.getAppState(),
        files: instance.getFiles(),
        exportPadding: 24,
      });
      downloadBlob(blob, `${safeFileName(titleRef.current)}.png`);
      notify("已导出白板 PNG。", "success");
    } catch (err) {
      notify(errorMessage(err, "导出 PNG 失败。"), "error");
    } finally {
      setExporting(null);
    }
  };

  const handleExportScene = () => {
    const instance = apiRef.current;
    if (!instance) return;
    try {
      const content = serializeAsJSON(
        instance.getSceneElements(),
        instance.getAppState(),
        instance.getFiles(),
        "local",
      );
      downloadBlob(
        new Blob([content], { type: "application/json" }),
        `${safeFileName(titleRef.current)}.excalidraw`,
      );
      notify("已导出 .excalidraw 场景文件。", "success");
    } catch (err) {
      notify(errorMessage(err, "导出场景失败。"), "error");
    }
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

  // Only the "在 PingCode 打开" link area inside a card opens PingCode. A plain
  // click on the card only selects it (Excalidraw default), dragging still moves it.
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
    const point = viewportCoordsToSceneCoords(
      { clientX: event.clientX, clientY: event.clientY },
      appState,
    );
    if (!point) return;
    const elements = instance.getSceneElements();
    for (let index = elements.length - 1; index >= 0; index -= 1) {
      const element = elements[index];
      const url = readLinkTarget(element);
      if (!url) continue;
      const width = Number(element.width || 0);
      const height = Number(element.height || 0);
      if (
        point.x >= element.x &&
        point.x <= element.x + width &&
        point.y >= element.y &&
        point.y <= element.y + height
      ) {
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }
    }
  };

  const positionLinkTip = (pointerX: number, pointerY: number) => {
    const tip = linkTipRef.current;
    if (!tip) return;
    const gap = 14;
    const width = tip.offsetWidth || 240;
    const height = tip.offsetHeight || 44;
    const left = Math.min(Math.max(8, pointerX + gap), Math.max(8, window.innerWidth - width - 8));
    const top =
      pointerY + gap + height > window.innerHeight - 8
        ? Math.max(8, pointerY - height - gap)
        : pointerY + gap;
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  };

  useEffect(() => {
    if (hoverLink) positionLinkTip(pointerPosRef.current.x, pointerPosRef.current.y);
  }, [hoverLink]);

  const clearHoverLink = () => {
    if (!hoverLinkKeyRef.current) return;
    hoverLinkKeyRef.current = "";
    setHoverLink(null);
  };

  const handleCanvasPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    pointerPosRef.current = { x: event.clientX, y: event.clientY };
    if (event.buttons !== 0) {
      clearHoverLink();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (
      !target ||
      target.tagName !== "CANVAS" ||
      !target.classList.contains("interactive")
    ) {
      clearHoverLink();
      return;
    }
    const instance = apiRef.current;
    if (!instance) return;
    const point = viewportCoordsToSceneCoords(
      { clientX: event.clientX, clientY: event.clientY },
      instance.getAppState(),
    );
    let info: LinkTargetInfo | null = null;
    if (point) {
      const elements = instance.getSceneElements();
      for (let index = elements.length - 1; index >= 0; index -= 1) {
        const element = elements[index];
        const link = readLinkInfo(element);
        if (!link) continue;
        const width = Number(element.width || 0);
        const height = Number(element.height || 0);
        if (
          point.x >= element.x &&
          point.x <= element.x + width &&
          point.y >= element.y &&
          point.y <= element.y + height
        ) {
          info = link;
          break;
        }
      }
    }
    const nextKey = info ? `${info.url}|${info.key}|${info.title}` : "";
    if (nextKey !== hoverLinkKeyRef.current) {
      hoverLinkKeyRef.current = nextKey;
      setHoverLink(info);
    }
    if (info) positionLinkTip(event.clientX, event.clientY);
  };

  const handleAddCard = (item: PlanNode) => {
    const instance = apiRef.current;
    if (!instance) return;
    const current = instance.getSceneElements();
    // The same work item may be placed many times; each instance is its own group.
    const cardCount = new Set(
      current
        .filter((element) => Boolean(readCardMeta(element)))
        .map((element) => element.groupIds?.[0] ?? element.id),
    ).size;
    const [boundsX, boundsY] = getVisibleSceneBounds(instance.getAppState());
    const x = boundsX + 44 + (cardCount % 2) * 356;
    const y = boundsY + 64 + (Math.floor(cardCount / 2) % 4) * 300;
    const newElements = buildCardElements(item, x, y);
    instance.updateScene({
      elements: [...current, ...newElements],
      appState: {
        selectedElementIds: Object.fromEntries(
          newElements.map((element) => [element.id, true]),
        ) as { [id: string]: true },
      },
    });
    notify(
      `已添加 ${item.key} 卡片（可重复添加）；单击选中，点卡片内 Link 区或子任务链接跳转。`,
      "success",
    );
  };

  const handleLockToggle = async () => {
    const currentDoc = activeDocRef.current;
    if (!currentDoc?.id) return;
    const nextLocked = !docLock.locked;
    try {
      const response = await api.lockWhiteboard(currentDoc.id, nextLocked);
      setDocLock({
        locked: Boolean(response.board.locked_by_id),
        by: response.board.locked_by_name || "",
        canUnlock: true,
      });
      notify(
        nextLocked
          ? "白板已锁定：所有人变为只读，仅你可解锁。"
          : "白板已解锁，恢复全员编辑。",
        "success",
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
        return;
      }
      notify(errorMessage(err, "锁定操作失败。"), "error");
    }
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

  const quarterOptions = (() => {
    const options = (sourceBoard?.periods.quarters ?? []).map((quarter) => ({
      id: quarter.id,
      label: quarter.label,
    }));
    const seen = new Set(options.map((option) => option.id));
    const extras: string[] = [];
    if (boardList?.current_quarter) extras.push(boardList.current_quarter);
    for (const board of boardList?.team_boards ?? []) {
      if (board.quarter) extras.push(board.quarter);
    }
    for (const id of extras) {
      if (!seen.has(id)) {
        options.push({ id, label: id });
        seen.add(id);
      }
    }
    return options;
  })();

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
            Excalidraw 自托管白板 · 团队按季度共享白板（全员可见可编辑、多人在线实时同步）+ 个人白板 ·
            从 PingCode 看板缓存生成工作项卡片 · 保存到本服务 SQLite，支持导出 PNG / .excalidraw · 不会写回 PingCode。
          </p>
        </div>
        <div className="page-actions whiteboard-actions">
          <button
            type="button"
            className="btn btn-quiet"
            data-testid="whiteboard-export-png"
            onClick={() => void handleExportPng()}
            disabled={exporting === "png"}
          >
            <Download size={16} aria-hidden="true" />
            {exporting === "png" ? "导出中…" : "导出 PNG"}
          </button>
          <button
            type="button"
            className="btn btn-quiet"
            data-testid="whiteboard-export-scene"
            onClick={handleExportScene}
          >
            <Download size={16} aria-hidden="true" />
            导出场景
          </button>
          {readOnly ? null : (
          <button
            type="button"
            className="btn btn-quiet"
            data-testid="whiteboard-template-button"
            onClick={handleAddTemplate}
          >
            <Columns3 size={16} aria-hidden="true" />
            添加 Scrum 列
          </button>
          )}
          {!readOnly && activeDoc &&
          (activeDoc.kind === "team" ? Boolean(session.authenticated && session.can_manage) : docLock.canUnlock) ? (
            <button
              type="button"
              className="btn btn-quiet"
              data-testid={docLock.locked ? "whiteboard-unlock-button" : "whiteboard-lock-button"}
              onClick={() => void handleLockToggle()}
            >
              {docLock.locked ? <LockOpen size={16} aria-hidden="true" /> : <Lock size={16} aria-hidden="true" />}
              {docLock.locked ? "解锁白板" : "锁定白板"}
            </button>
          ) : null}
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
          {readOnly ? null : (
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
          )}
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

      <div className="whiteboard-board-bar card" data-testid="whiteboard-board-bar">
        <div className="wb-board-group">
          <span className="wb-board-label">团队白板</span>
          <select
            className="wb-quarter-select"
            data-testid="whiteboard-quarter-select"
            value={activeDoc?.kind === "team" ? teamQuarter : ""}
            disabled={boardBusy}
            aria-label="选择团队白板的季度"
            onChange={(event) => handleSelectQuarter(event.target.value)}
          >
            {activeDoc?.kind !== "team" ? <option value="">— 个人白板 —</option> : null}
            {quarterOptions.map((option) => (
              <option key={option.id} value={option.id}>{option.label}</option>
            ))}
          </select>
          <span className="wb-board-hint">
            {activeDoc?.kind === "team"
              ? `团队共享白板 · ${teamQuarter}${teamQuarter === boardList?.current_quarter ? " · 当前季度" : ""}`
              : "正在查看个人白板"}
          </span>
          <span
            className={cn("wb-conn", `is-${wsStatus}`)}
            data-testid="whiteboard-connection-status"
            title={wsStatus === "connected" ? "实时协作已连接" : "正在连接实时协作，稍后自动重连"}
          >
            <span className="wb-conn-dot" />
            {wsStatus === "connected" ? "实时同步" : "重连中"}
          </span>
          {onlineMembers.length > 0 ? (
            <span
              className="wb-online"
              data-testid="whiteboard-online-members"
              title="当前在线成员（多人实时同步，含鼠标指针）"
            >
              {onlineMembers.map((member) => (
                <span
                  key={member.id}
                  className={cn("wb-online-chip", `wb-online-tone-${member.color % 6}`)}
                >
                  {member.name}
                </span>
              ))}
            </span>
          ) : null}
        </div>
        <div className="wb-board-group wb-board-group-personal">
          <span className="wb-board-label">我的白板</span>
          {(boardList?.my_boards ?? []).map((doc) => (
            <span
              key={doc.id}
              className={cn(
                "wb-board-chip",
                activeDoc?.kind === "personal" && activeDoc.id === doc.id && "is-active",
              )}
            >
              <button
                type="button"
                className="wb-board-chip-name"
                data-testid={`whiteboard-open-doc-${doc.id}`}
                disabled={boardBusy}
                title={doc.title}
                onClick={() => void openPersonalBoard(doc.id)}
              >
                {doc.title}
              </button>
              <button
                type="button"
                className="wb-chip-icon"
                data-testid={`whiteboard-rename-${doc.id}`}
                title="重命名"
                aria-label="重命名白板"
                onClick={() => void handleRenamePersonal(doc)}
              >
                <Pencil size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className={cn("wb-chip-icon", doc.shared && "is-on")}
                data-testid={`whiteboard-share-${doc.id}`}
                title={doc.shared ? "取消共享" : "共享给团队成员"}
                aria-label="切换共享"
                onClick={() => void handleToggleSharePersonal(doc)}
              >
                <Share2 size={12} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="wb-chip-icon wb-chip-danger"
                data-testid={`whiteboard-delete-${doc.id}`}
                title="删除白板"
                aria-label="删除白板"
                onClick={() => void handleDeletePersonal(doc)}
              >
                <Trash2 size={12} aria-hidden="true" />
              </button>
            </span>
          ))}
          {(boardList?.shared_boards ?? []).map((doc) => (
            <span
              key={doc.id}
              className={cn(
                "wb-board-chip",
                activeDoc?.kind === "personal" && activeDoc.id === doc.id && "is-active",
              )}
            >
              <button
                type="button"
                className="wb-board-chip-name"
                data-testid={`whiteboard-open-doc-${doc.id}`}
                disabled={boardBusy}
                title={`${doc.title} · 共享自 ${doc.owner_name || "成员"}`}
                onClick={() => void openPersonalBoard(doc.id)}
              >
                {doc.title}（{doc.owner_name || "共享"}）
              </button>
            </span>
          ))}
          {session.authenticated && !readOnly ? (
            <button
              type="button"
              className="btn btn-quiet btn-small"
              data-testid="whiteboard-create-personal"
              disabled={boardBusy}
              onClick={() => void handleCreatePersonal()}
            >
              <Plus size={14} aria-hidden="true" />
              新建个人白板
            </button>
          ) : null}
        </div>
      </div>

      <div className="whiteboard-workspace">
        <aside className="whiteboard-sidebar card" data-testid="whiteboard-sidebar">
          <div className="whiteboard-sidebar-head">
            <div>
              <h2>PingCode 工作项</h2>
              <p>点「添加卡片」放入白板（同一工作项可重复添加）；单击画布卡片选中，点卡片内「编号 / Link 区 / 子任务行」跳转到对应 PingCode 页面（悬停有提示），拖动可移动。卡片快照来自看板缓存，不会写回 PingCode。</p>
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
                      className={cn("btn btn-small whiteboard-add-button", hasCard ? "btn-quiet" : "btn-secondary")}
                      data-testid={`whiteboard-add-${item.key}`}
                      disabled={!editorReady}
                      onClick={() => handleAddCard(item)}
                    >
                      {hasCard ? <Check size={14} aria-hidden="true" /> : null}
                      {hasCard ? "＋ 再添加一张" : "＋ 添加卡片"}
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
              多人实时同步 · 自动保存
            </span>
          </div>
          <div
            className={cn("whiteboard-canvas-shell", hoverLink && "is-link-hover")}
            data-testid="whiteboard-canvas"
            onPointerDown={handleCanvasPointerDown}
            onPointerMove={handleCanvasPointerMove}
            onPointerUp={handleCanvasPointerUp}
            onPointerLeave={clearHoverLink}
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
                onPointerUpdate={broadcastPointer}
                isCollaborating={wsStatus === "connected"}
                viewModeEnabled={docLock.locked || readOnly}
                theme="light"
                name={title || "Scrum 规划白板"}
                langCode="zh-CN"
              />
            ) : null}
            {docLock.locked ? (
              <div className="whiteboard-lock-overlay" data-testid="whiteboard-lock-overlay">
                <Lock size={22} aria-hidden="true" />
                <strong>白板已锁定 · 全员只读</strong>
                <span>由 {docLock.by || "团队负责人"} 锁定</span>
                {docLock.canUnlock ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-small"
                    onClick={() => void handleLockToggle()}
                  >
                    <LockOpen size={14} aria-hidden="true" />
                    解锁
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </section>
      </div>

      {hoverLink ? (
        <div
          ref={linkTipRef}
          className="wb-link-tip"
          role="tooltip"
          data-testid="whiteboard-link-tip"
        >
          <strong>在 PingCode 打开 {hoverLink.key || "该工作项"}</strong>
          <span>{hoverLink.title || "点击在新标签页打开"}</span>
        </div>
      ) : null}

      <NodeInspector node={inspectorNode} onClose={() => setInspectorNode(null)} />
    </div>
  );
}
