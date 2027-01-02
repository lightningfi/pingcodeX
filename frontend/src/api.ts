import type {
  AuthSession,
  BoardResponse,
  CatalogResponse,
  LinksResponse,
  LinkSuggestionsResponse,
  SearchResponse,
  SessionInfo,
  SetupConnectResponse,
  SyncJobStartResponse,
  SyncResponse,
  SyncStatusResponse,
  TeamPayload,
  TeamPeriodsState,
  TeamSummary,
  ViewKind,
  WhiteboardBoard,
  WhiteboardListResponse,
  WorkspaceSettings,
  AdminUserRecord,
  MyToken,
  TeamOption,
} from "./types";

export class ApiError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

let csrfToken = "";
let teamContext = "";

export function setCsrfToken(value: string): void {
  csrfToken = value || "";
}

export function setTeamRequestContext(value: string | null): void {
  teamContext = value || "";
  try {
    if (teamContext) window.sessionStorage.setItem("traceboard.teamKey", teamContext);
    else window.sessionStorage.removeItem("traceboard.teamKey");
  } catch {
    // sessionStorage may be unavailable; the in-memory value still works.
  }
}

export function readStoredTeamKey(): string {
  try {
    return window.sessionStorage.getItem("traceboard.teamKey") || "";
  } catch {
    return "";
  }
}

export function getTeamRequestContext(): string {
  return teamContext;
}

function errorFromPayload(status: number, payload: unknown): ApiError {
  const error = (payload as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
  return new ApiError(
    status,
    error?.code || `HTTP_${status}`,
    error?.message || "请求失败，请稍后重试。",
    error?.details,
  );
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const method = (init.method || "GET").toUpperCase();
  const headers = new Headers(init.headers || {});
  headers.set("Accept", "application/json");
  if (init.body) headers.set("Content-Type", "application/json");
  if (method !== "GET" && method !== "HEAD" && csrfToken) {
    headers.set("X-CSRF-Token", csrfToken);
  }
  if (teamContext) headers.set("X-Team-Key", teamContext);
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      ...init,
      method,
      headers,
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "无法连接后端服务，请确认服务已启动或网络可用。");
  }
  let payload: unknown = null;
  try {
    payload = await response.json();
  } catch {
    payload = null;
  }
  if (!response.ok) throw errorFromPayload(response.status, payload);
  return payload as T;
}

async function requestBlob(path: string): Promise<{ blob: Blob; filename: string | null }> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      headers: {
        Accept: "text/csv",
        ...(teamContext ? { "X-Team-Key": teamContext } : {}),
      },
      credentials: "same-origin",
    });
  } catch {
    throw new ApiError(0, "NETWORK_ERROR", "无法连接后端服务，请确认服务已启动或网络可用。");
  }
  if (!response.ok) {
    let payload: unknown = null;
    try {
      payload = await response.json();
    } catch {
      payload = null;
    }
    throw errorFromPayload(response.status, payload);
  }
  const disposition = response.headers.get("content-disposition") || "";
  const match = disposition.match(/filename="?([^";]+)"?/i);
  return { blob: await response.blob(), filename: match?.[1] || null };
}

export const api = {
  session: () => request<SessionInfo>("/session"),
  login: (token: string, baseUrl?: string) =>
    request<AuthSession>("/session", {
      method: "POST",
      body: JSON.stringify({ token, base_url: baseUrl || null }),
    }),
  accountLogin: (username: string, password: string) =>
    request<AuthSession>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ username, password }),
    }),
  register: (payload: {
    username: string;
    password: string;
    display_name?: string;
    role: "member" | "scrum_master";
  }) =>
    request<AuthSession>("/auth/register", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  listMyTokens: () => request<{ tokens: MyToken[] }>("/my/tokens"),
  probeMyToken: (token: string) =>
    request<{
      ok: boolean;
      permissions: string[];
      checks: { key: string; label: string; ok: boolean; detail: string }[];
      identity: { id: string; name: string; display_name: string; email: string };
      expires_at: string;
      expires_note: string;
      checked_at: number;
    }>("/my/tokens/probe", {
      method: "POST",
      body: JSON.stringify({ token }),
    }),
  bindMyToken: (token: string, expiresAt?: string) =>
    request<{
      token: MyToken;
      synced_teams: number;
      permission_checks: { key: string; label: string; ok: boolean; detail: string }[];
      identity: { id: string; name: string; display_name: string; email: string };
      expires_note: string;
    }>("/my/tokens", {
      method: "POST",
      body: JSON.stringify({ token, token_expires_at: expiresAt || "" }),
    }),
  deleteMyToken: (tokenId: string) =>
    request<{ ok: boolean }>(`/my/tokens/${encodeURIComponent(tokenId)}`, {
      method: "DELETE",
    }),
  updateMyProfile: (displayName: string) =>
    request<{ user: { id: string; name: string; username: string; email: string | null } }>(
      "/my/profile",
      { method: "PUT", body: JSON.stringify({ display_name: displayName }) },
    ),
  changeMyPassword: (oldPassword: string, newPassword: string) =>
    request<{ ok: boolean }>("/my/password", {
      method: "PUT",
      body: JSON.stringify({ old_password: oldPassword, new_password: newPassword }),
    }),
  adminListUsers: () => request<{ users: AdminUserRecord[] }>("/admin/users"),
  adminUpdateUser: (userId: string, payload: { role?: string; status?: string }) =>
    request<{ user: AdminUserRecord }>(`/admin/users/${encodeURIComponent(userId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  adminResetPassword: (userId: string) =>
    request<{ username: string; password: string }>(
      `/admin/users/${encodeURIComponent(userId)}/password-reset`,
      { method: "POST" },
    ),
  adminTakeoverTeam: (teamId: string) =>
    request<{ team: TeamSummary }>(`/admin/teams/${encodeURIComponent(teamId)}/takeover`, {
      method: "POST",
    }),
  lockWhiteboard: (docId: string, locked: boolean) =>
    request<{ board: WhiteboardBoard }>(`/whiteboards/${encodeURIComponent(docId)}/lock`, {
      method: "POST",
      body: JSON.stringify({ locked }),
    }),
  setupConnect: (token: string, baseUrl?: string) =>
    request<SetupConnectResponse>("/setup/connect", {
      method: "POST",
      body: JSON.stringify({ token, base_url: baseUrl || null }),
    }),
  teams: () => request<{ teams: TeamSummary[] }>("/teams"),
  listTeamOptions: () => request<{ teams: TeamOption[] }>("/team-options"),
  resolveTeam: (key: string) =>
    request<{ team: TeamSummary }>(`/teams/resolve?key=${encodeURIComponent(key)}`),
  createTeam: (payload: TeamPayload) =>
    request<AuthSession>("/teams", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  updateTeam: (teamId: string, payload: TeamPayload) =>
    request<{ team: TeamSummary }>(`/teams/${encodeURIComponent(teamId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  updateTeamCredential: (teamId: string, token: string, expiresAt?: string) =>
    request<{ team: TeamSummary }>(`/teams/${encodeURIComponent(teamId)}/credential`, {
      method: "PUT",
      body: JSON.stringify({ token, token_expires_at: expiresAt || "" }),
    }),
  deleteTeam: (teamId: string) =>
    request<{ ok: boolean }>(`/teams/${encodeURIComponent(teamId)}`, {
      method: "DELETE",
    }),
  selectMyTeam: (teamId: string) =>
    request<AuthSession>("/my/team", {
      method: "POST",
      body: JSON.stringify({ team_id: teamId }),
    }),
  switchTeam: (teamId: string) =>
    request<AuthSession>("/session/team", {
      method: "POST",
      body: JSON.stringify({ team_id: teamId }),
    }),
  demoLogin: () => request<AuthSession>("/session/demo", { method: "POST" }),
  logout: () => request<{ ok: boolean }>("/session", { method: "DELETE" }),
  catalog: (refresh = false) =>
    request<CatalogResponse>(`/catalog${refresh ? "?refresh=true" : ""}`),
  saveSettings: (settings: WorkspaceSettings) =>
    request<{ settings: WorkspaceSettings; workspace: AuthSession["workspace"] }>("/settings", {
      method: "PUT",
      body: JSON.stringify(settings),
    }),
  sync: () => request<SyncResponse>("/sync", { method: "POST" }),
  startSyncJob: () => request<SyncJobStartResponse>("/sync/jobs", { method: "POST" }),
  syncStatus: () => request<SyncStatusResponse>("/sync/status"),
  whiteboard: (quarter?: string | null) =>
    request<{ board: WhiteboardBoard | null }>(
      quarter ? `/whiteboard?quarter=${encodeURIComponent(quarter)}` : "/whiteboard",
    ),
  saveWhiteboard: (payload: {
    title: string;
    scene: Record<string, unknown>;
    base_version: number;
    quarter?: string | null;
  }) =>
    request<{ board: WhiteboardBoard }>("/whiteboard", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  whiteboardList: () => request<WhiteboardListResponse>("/whiteboards"),
  whiteboardDoc: (docId: string) =>
    request<{ board: WhiteboardBoard }>(`/whiteboards/${encodeURIComponent(docId)}`),
  saveWhiteboardDoc: (
    docId: string,
    payload: { title: string; scene: Record<string, unknown>; base_version: number },
  ) =>
    request<{ board: WhiteboardBoard }>(`/whiteboards/${encodeURIComponent(docId)}`, {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  createWhiteboard: (payload: { title: string }) =>
    request<{ board: WhiteboardBoard }>("/whiteboards", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  patchWhiteboardDoc: (docId: string, payload: { title?: string; shared?: boolean }) =>
    request<{ board: WhiteboardBoard }>(`/whiteboards/${encodeURIComponent(docId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    }),
  deleteWhiteboardDoc: (docId: string) =>
    request<{ ok: boolean }>(`/whiteboards/${encodeURIComponent(docId)}`, {
      method: "DELETE",
    }),
  board: (view: ViewKind, periodId?: string | null) => {
    const params = new URLSearchParams({ view });
    if (periodId) params.set("period", periodId);
    return request<BoardResponse>(`/board?${params.toString()}`);
  },
  saveSprintLeave: (payload: {
    period_id: string;
    person_id: string;
    person_name: string;
    hours: number;
  }) =>
    request<{
      ok: boolean;
      leave: { period_id: string; person_id: string; person_name: string; hours: number };
    }>("/sprint/leaves", {
      method: "PUT",
      body: JSON.stringify(payload),
    }),
  exportCsv: (view: ViewKind, periodId?: string | null) => {
    const params = new URLSearchParams({ view });
    if (periodId) params.set("period", periodId);
    return requestBlob(`/board/export.csv?${params.toString()}`);
  },
  setTeamPeriod: (kind: "quarter" | "sprint", periodId: string | null) =>
    request<{ team_periods: TeamPeriodsState }>("/team/periods", {
      method: "PUT",
      body: JSON.stringify({ kind, period_id: periodId }),
    }),
  setTeamLogo: (teamId: string, logo: string | null) =>
    request<{ team: TeamSummary }>(`/teams/${encodeURIComponent(teamId)}/logo`, {
      method: "PUT",
      body: JSON.stringify({ logo }),
    }),
  links: () => request<LinksResponse>("/links"),
  linkSuggestions: () => request<LinkSuggestionsResponse>("/link-suggestions"),
  addLink: (featureId: string, storyId: string) =>
    request<{ ok: boolean; link: unknown }>("/links", {
      method: "POST",
      body: JSON.stringify({ feature_id: featureId, story_id: storyId }),
    }),
  deleteLink: (featureId: string, storyId: string) =>
    request<{ ok: boolean }>(
      `/links/${encodeURIComponent(featureId)}/${encodeURIComponent(storyId)}`,
      { method: "DELETE" },
    ),
  searchWorkitems: (role: "feature" | "story" | "requirement" | "task" | "any", q: string, limit = 30) => {
    const params = new URLSearchParams({ role, q, limit: String(limit) });
    return request<SearchResponse>(`/workitems/search?${params.toString()}`);
  },
};

export function errorMessage(error: unknown, fallback = "操作失败，请稍后重试。"): string {
  if (error instanceof Error && error.message) return error.message;
  return fallback;
}
