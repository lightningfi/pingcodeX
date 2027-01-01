import type { IssueCategory, PlanNode, Role, ViewKind } from "./types";

export function cn(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(" ");
}

export const ROLE_LABEL: Record<Role, string> = {
  requirement: "产品需求",
  feature: "特性",
  story: "用户故事",
  task: "任务",
  other: "其他",
};

export const ROLE_SHORT: Record<Role, string> = {
  requirement: "需求",
  feature: "特性",
  story: "故事",
  task: "任务",
  other: "其他",
};

export const CATEGORY_LABEL: Record<IssueCategory, string> = {
  schedule: "时间合法性",
  assignee: "负责人",
  estimate: "预估工时",
  traceability: "追溯完整度",
  delivery: "交付闭环",
  iteration: "迭代设置",
};

export const CATEGORY_SINGLE_LABEL: Record<IssueCategory, string> = {
  schedule: "排期问题",
  assignee: "负责人缺失",
  estimate: "工时未登记",
  traceability: "追溯断点",
  delivery: "拆分不闭环",
  iteration: "迭代设置不合理",
};

export const VIEW_LABEL: Record<ViewKind, string> = {
  quarter: "季度规划",
  sprint: "Sprint 规划",
};

export const SEVERITY_LABEL: Record<string, string> = {
  error: "错误",
  warning: "提醒",
  info: "提示",
};

function parseDate(value: string): Date {
  const [year, month, day] = value.split("-").map(Number);
  return new Date(year, (month || 1) - 1, day || 1);
}

export function formatShortDate(value: string | null | undefined): string {
  if (!value) return "—";
  const date = parseDate(value);
  return `${String(date.getMonth() + 1).padStart(2, "0")}/${String(date.getDate()).padStart(2, "0")}`;
}

export function formatLongDate(value: string | null | undefined): string {
  if (!value) return "未填写";
  const date = parseDate(value);
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

export function formatIsoDate(value: string | null | undefined): string {
  if (!value) return "未填写";
  return value;
}

export function formatRange(start: string | null | undefined, due: string | null | undefined): string {
  if (!start && !due) return "未排期";
  if (start && due) {
    const s = parseDate(start);
    const e = parseDate(due);
    if (s.getFullYear() === e.getFullYear()) {
      return `${s.getFullYear()}.${String(s.getMonth() + 1).padStart(2, "0")}.${String(s.getDate()).padStart(2, "0")} – ${String(e.getMonth() + 1).padStart(2, "0")}.${String(e.getDate()).padStart(2, "0")}`;
    }
    return `${start.replace(/-/g, ".")} – ${due.replace(/-/g, ".")}`;
  }
  return start ? `自 ${formatLongDate(start)}` : `截至 ${formatLongDate(due)}`;
}

export function formatHours(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function formatPercent(rate: number): string {
  return `${Math.round(rate * 100)}%`;
}

export function formatSyncTime(epoch: number | null | undefined): string {
  if (!epoch) return "尚未同步";
  const date = new Date(epoch * 1000);
  const diffSeconds = Math.max(0, Math.floor((Date.now() - date.getTime()) / 1000));
  if (diffSeconds < 45) return "刚刚同步";
  if (diffSeconds < 3600) return `${Math.max(1, Math.floor(diffSeconds / 60))} 分钟前同步`;
  const today = new Date();
  const sameDay =
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate();
  const time = date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  if (sameDay) return `今天 ${time} 同步`;
  return `${date.getMonth() + 1}月${date.getDate()}日 ${time} 同步`;
}

export function formatEpoch(epoch: number | null | undefined): string {
  if (!epoch) return "—";
  return new Date(epoch * 1000).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatCreatedAt(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function shortCycleDate(start: string, end: string): string {
  return `${formatShortDate(start)} – ${formatShortDate(end)}`;
}

export function initials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return "?";
  if (/[\u4e00-\u9fff]/.test(trimmed)) return trimmed.slice(0, 1);
  const parts = trimmed.split(/\s+/);
  if (parts.length > 1) return (parts[0][0] + parts[1][0]).toUpperCase();
  return trimmed.slice(0, 2).toUpperCase();
}

function hashString(value: string): number {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash * 31 + value.charCodeAt(i)) >>> 0;
  }
  return hash;
}

export function avatarTone(id: string): string {
  return `tone-${hashString(id) % 6}`;
}

export function projectTone(id: string): string {
  return `ptone-${hashString(id) % 5}`;
}

export function errorCount(node: PlanNode): number {
  return node.issues.filter((issue) => issue.severity === "error").length;
}

export function warningCount(node: PlanNode): number {
  return node.issues.filter((issue) => issue.severity === "warning").length;
}

export function uniqueIssues(nodes: PlanNode[]): PlanNode["issues"] {
  const seen = new Set<string>();
  const all: PlanNode["issues"] = [];
  const visit = (node: PlanNode) => {
    for (const issue of node.issues) {
      if (!seen.has(issue.id)) {
        seen.add(issue.id);
        all.push(issue);
      }
    }
    for (const child of node.children) visit(child);
  };
  for (const node of nodes) visit(node);
  return all;
}

export function compactNumber(value: number): string {
  return new Intl.NumberFormat("zh-CN").format(value);
}

export function viewDefaultPeriod(view: ViewKind, periods: { quarters: { id: string }[]; sprints: { id: string; status: string }[] }): string | null {
  if (view === "quarter") {
    const today = new Date();
    const currentId = `${today.getFullYear()}-Q${Math.floor(today.getMonth() / 3) + 1}`;
    if (periods.quarters.some((period) => period.id === currentId)) return currentId;
    return periods.quarters[0]?.id ?? null;
  }
  const active = periods.sprints.find((period) => period.status === "active");
  const upcoming = periods.sprints.find((period) => period.status === "upcoming");
  return active?.id ?? upcoming?.id ?? periods.sprints[0]?.id ?? null;
}

export function isPeriodActive(view: ViewKind, periodId: string | null, periods: { sprints: { id: string; status: string }[] }): boolean {
  if (view === "quarter") {
    const today = new Date();
    return periodId === `${today.getFullYear()}-Q${Math.floor(today.getMonth() / 3) + 1}`;
  }
  return periods.sprints.some((period) => period.id === periodId && period.status === "active");
}

export function nextQuarterIdFromDay(day: string | null | undefined): string | null {
  const match = /^(\d{4})-(\d{2})/.exec(day || "");
  if (!match) return null;
  const year = Number(match[1]);
  const quarter = Math.floor((Number(match[2]) - 1) / 3) + 1;
  return quarter === 4 ? `${year + 1}-Q1` : `${year}-Q${quarter + 1}`;
}

export function shareOrigin(lanAddresses?: string[] | null): string {
  const { protocol, hostname, port } = window.location;
  const isLoopback =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]";
  if (!isLoopback) return window.location.origin;
  const lan = (lanAddresses || []).find((item) => Boolean(item) && !String(item).startsWith("127."));
  if (!lan) return window.location.origin;
  const suffix = port ? `:${port}` : "";
  return `${protocol}//${lan}${suffix}`;
}
