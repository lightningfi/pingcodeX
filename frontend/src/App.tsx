import {
  Component,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useState,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from "react-router-dom";
import { ApiError, api, errorMessage, setCsrfToken, setTeamRequestContext } from "./api";
import { setBrandOverrideTeam } from "./teamBrand";
import { AppShell, type WorkspaceRole } from "./components/AppShell";
import { RefreshSyncProvider, useRefreshSync } from "./components/RefreshSync";
import { BrandGlyph } from "./components/Brand";
import { BoardPage } from "./pages/BoardPage";
import { LinksPage } from "./pages/LinksPage";
import { AccountLoginPage } from "./pages/AccountLoginPage";
import { AccountPage } from "./pages/AccountPage";
import { SelectTeamPage } from "./pages/SelectTeamPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TeamPlanPage } from "./pages/TeamPlanPage";
import { TeamsPage } from "./pages/TeamsPage";
import type {
  AnonymousSession,
  AuthSession,
  SessionInfo,
  SharedWorkspaceInfo,
} from "./types";

const WhiteboardPage = lazy(() => import("./pages/WhiteboardPage"));

const EMPTY_SHARED: SharedWorkspaceInfo = {
  available: false,
  configured: false,
  has_settings: false,
  synced_at: null,
  synced_items: 0,
  base_url: null,
  configured_by_name: "",
  configured_at: null,
};

class AppErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    // A client-side rendering error should never expose tokens or stale state.
    console.error("Traceboard UI error", error.message, info.componentStack);
  }

  render(): ReactNode {
    if (this.state.failed) {
      return (
        <div className="boot-screen">
          <div className="state-card error-state">
            <span className="eyebrow">RENDER ERROR</span>
            <h2>界面遇到了一个临时问题</h2>
            <p>请刷新页面重试。如果问题持续出现，请把浏览器控制台错误反馈给系统管理员。</p>
            <div className="state-actions">
              <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
                刷新页面
              </button>
            </div>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function BootScreen() {
  return (
    <div className="boot-screen" data-testid="boot-screen" aria-busy="true">
      <span className="boot-glyph">
        <BrandGlyph size={46} />
      </span>
      <strong>Traceboard</strong>
      <small>正在读取团队工作区…</small>
    </div>
  );
}

function TeamResolveError({ code, detail }: { code: string; detail: string }) {
  const unconfigured = code === "TEAM_NOT_CONFIGURED";
  return (
    <div className="state-card error-state" role="alert">
      <span className="eyebrow">{unconfigured ? "TEAM NOT READY" : "TEAM NOT FOUND"}</span>
      <h2>{unconfigured ? "团队暂不可访问" : "未找到该团队"}</h2>
      <p>
        {detail ||
          (unconfigured
            ? "该团队尚未完成数据源配置，请联系创建该团队的 Scrum Master 完成配置后再访问。"
            : "分享链接对应的团队不存在或已被删除，请向团队负责人确认链接。")}
      </p>
    </div>
  );
}

function WorkspaceRoutes({
  session,
  onSessionRefresh,
  onSessionExpired,
  onAuthenticated,
}: {
  session: AuthSession;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  onAuthenticated: (session: AuthSession) => void;
}) {
  const { dataRevision } = useRefreshSync();
  return (
    <Routes>
      <Route
        path="/team"
        element={
          <TeamPlanPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            readOnly={!session.can_manage && !session.demo}
          />
        }
      />
      <Route
        path="/team/:projectKey"
        element={
          <SharedTeamPlanRoute
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
          />
        }
      />
      <Route
        path="/whiteboard/:projectKey"
        element={
          <WhiteboardTeamRoute
            session={session}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
          />
        }
      />
      <Route
        path="/account"
        element={
          <AccountPage
            session={session}
            onSessionExpired={onSessionExpired}
            onSessionRefresh={onSessionRefresh}
          />
        }
      />
      <Route
        path="/developer"
        element={
          <TeamPlanPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            developerMode
            readOnly
          />
        }
      />
      <Route
        path="/board"
        element={
          <BoardPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            readOnly={!session.can_manage && !session.demo}
          />
        }
      />
      <Route
        path="/board/:projectKey"
        element={
          <BoardPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            readOnly
          />
        }
      />
      <Route
        path="/teams"
        element={
          <TeamsPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            onAuthenticated={onAuthenticated}
          />
        }
      />
      <Route path="/boards" element={<Navigate to="/teams" replace />} />
      <Route
        path="/links"
        element={
          <LinksPage
            session={session}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
          />
        }
      />
      <Route
        path="/whiteboard"
        element={
          <Suspense
            fallback={
              <div className="state-card" data-testid="whiteboard-loading">
                正在加载规划白板…
              </div>
            }
          >
            <WhiteboardPage
              session={session}
              onSessionExpired={onSessionExpired}
              dataRevision={dataRevision}
            />
          </Suspense>
        }
      />
      <Route
        path="/settings"
        element={
          <SettingsPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
          />
        }
      />
      <Route
        path="/select-team"
        element={
          <SelectTeamPage session={session} onAuthenticated={onAuthenticated} />
        }
      />
      <Route path="/enter" element={<Navigate to="/team" replace />} />
      <Route path="*" element={<Navigate to="/team" replace />} />
    </Routes>
  );
}

function AuthenticatedApp({
  session,
  onLogout,
  onSessionRefresh,
  onSessionExpired,
  onAuthenticated,
}: {
  session: AuthSession;
  onLogout: () => Promise<void>;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  onAuthenticated: (session: AuthSession) => void;
}) {
  const location = useLocation();
  const workspaceKey = session.demo
    ? "demo"
    : session.active_team
      ? `team:${session.active_team.id}`
      : `pc:${session.base_url}`;
  const isMember = session.role === "member" && !session.is_platform_admin && !session.demo;
  const needsTeamSelection = isMember && session.needs_team_selection;
  const role: WorkspaceRole = location.pathname === "/developer" ? "developer" : "scrum_master";
  const canManage = session.demo || session.can_manage;
  const directBoardView = location.pathname.startsWith("/board/");
  // Members can edit planning whiteboards even though they cannot manage team data sources.
  const readOnly = role === "developer" || directBoardView;
  const teamDeepLink = /^\/(team|board|whiteboard)\/[^/]+/.test(location.pathname);
  // Onboarding paths every role may reach without an active team / settings.
  const onboardingPath =
    ["/teams", "/account", "/select-team"].includes(location.pathname) || teamDeepLink;
  const mustChooseTeam = !session.demo && !session.active_team && !onboardingPath;
  const mustConfigure =
    canManage &&
    !directBoardView &&
    !session.workspace.has_settings &&
    location.pathname !== "/settings" &&
    !onboardingPath;
  // Members: team plan + traceability + whiteboard (editable); no management pages.
  const managementPath = ["/links", "/settings", "/teams", "/account", "/developer"].includes(
    location.pathname,
  );
  // SM without a team yet must create one (via the team selector / /teams).
  const smNeedsTeam =
    !isMember && !session.demo && !session.active_team && location.pathname !== "/teams" && !onboardingPath;
  return (
    <RefreshSyncProvider
      workspaceKey={workspaceKey}
      onSessionRefresh={onSessionRefresh}
      onSessionExpired={onSessionExpired}
      canRefresh={canManage && !readOnly}
    >
      <AppShell
        session={session}
        role={role}
        readOnly={readOnly}
        onLogout={onLogout}
        onSessionRefresh={onSessionRefresh}
      >
        {needsTeamSelection && location.pathname !== "/select-team" ? (
          <Navigate to="/select-team" replace />
        ) : !needsTeamSelection && location.pathname === "/select-team" ? (
          <Navigate to="/team" replace />
        ) : isMember && managementPath && !teamDeepLink ? (
          <Navigate to="/team" replace />
        ) : smNeedsTeam ? (
          <Navigate to="/teams?create=1" replace />
        ) : mustConfigure ? (
          <Navigate to="/settings" replace />
        ) : (
          <WorkspaceRoutes
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            onAuthenticated={onAuthenticated}
          />
        )}
      </AppShell>
    </RefreshSyncProvider>
  );
}

/**
 * Shared (read-only) 团队计划 by team name: resolves the team, pins the
 * request context to it, then renders TeamPlanPage. Works for anonymous
 * members and logged-in users alike.
 */
/**
 * 规划白板 by team name: resolves the team, pins the request context, then
 * renders the (lazy) whiteboard. Logged-in members and SMs use this entry.
 */
/** Anonymous read-only whiteboard by team name: resolves the team, pins the
 * request context, and renders the whiteboard in view-only mode.
 */
function SharedReadonlyWhiteboardRoute({
  session,
  onSessionExpired,
  dataRevision,
}: {
  session: AnonymousSession;
  onSessionExpired: (message: string) => void;
  dataRevision: number;
}) {
  const { projectKey } = useParams();
  const [phase, setPhase] = useState<"loading" | "ready" | "missing">("loading");
  const [detail, setDetail] = useState("");
  const [errorCode, setErrorCode] = useState("");
  useEffect(() => {
    let active = true;
    setPhase("loading");
    setTeamRequestContext(null);
    api
      .resolveTeam(projectKey || "")
      .then((response) => {
        if (!active) return;
        setTeamRequestContext(response.team.id);
        setBrandOverrideTeam(response.team);
        setPhase("ready");
      })
      .catch((err) => {
        if (!active) return;
        setTeamRequestContext(null);
        setBrandOverrideTeam(null);
        setPhase("missing");
        setErrorCode(err instanceof ApiError ? err.code : "");
        setDetail(err instanceof ApiError ? errorMessage(err, "") : "");
      });
    return () => {
      active = false;
      setTeamRequestContext(null);
      setBrandOverrideTeam(null);
    };
  }, [projectKey]);
  if (phase === "loading") {
    return <div className="state-card">正在加载规划白板…</div>;
  }
  if (phase === "missing") {
    return <TeamResolveError code={errorCode} detail={detail} />;
  }
  return (
    <Suspense fallback={<div className="state-card">正在加载规划白板…</div>}>
      <WhiteboardPage
        session={session}
        onSessionExpired={onSessionExpired}
        dataRevision={dataRevision}
        readOnly
        routeTeamKey={projectKey || ""}
      />
    </Suspense>
  );
}

function WhiteboardTeamRoute({
  session,
  onSessionExpired,
  dataRevision,
}: {
  session: AuthSession;
  onSessionExpired: (message: string) => void;
  dataRevision: number;
}) {
  const { projectKey } = useParams();
  const [phase, setPhase] = useState<"loading" | "ready" | "missing">("loading");
  const [detail, setDetail] = useState("");
  const [errorCode, setErrorCode] = useState("");
  useEffect(() => {
    let active = true;
    setPhase("loading");
    setTeamRequestContext(null);
    api
      .resolveTeam(projectKey || "")
      .then((response) => {
        if (!active) return;
        setTeamRequestContext(response.team.id);
        setBrandOverrideTeam(response.team);
        setPhase("ready");
      })
      .catch((err) => {
        if (!active) return;
        setTeamRequestContext(null);
        setBrandOverrideTeam(null);
        setPhase("missing");
        setErrorCode(err instanceof ApiError ? err.code : "");
        setDetail(err instanceof ApiError ? errorMessage(err, "") : "");
      });
    return () => {
      active = false;
      setTeamRequestContext(null);
      setBrandOverrideTeam(null);
    };
  }, [projectKey]);
  if (phase === "loading") {
    return <div className="state-card">正在加载团队白板…</div>;
  }
  if (phase === "missing") {
    return <TeamResolveError code={errorCode} detail={detail} />;
  }
  return (
    <Suspense
      fallback={<div className="state-card">正在加载规划白板…</div>}
    >
      <WhiteboardPage
        session={session}
        onSessionExpired={onSessionExpired}
        dataRevision={dataRevision}
      />
    </Suspense>
  );
}

function SharedTeamPlanRoute({
  session,
  onSessionRefresh,
  onSessionExpired,
  dataRevision,
}: {
  session: SessionInfo;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  dataRevision: number;
}) {
  const { projectKey } = useParams();
  const [phase, setPhase] = useState<"loading" | "ready" | "missing">("loading");
  const [detail, setDetail] = useState("");
  const [errorCode, setErrorCode] = useState("");
  useEffect(() => {
    let active = true;
    setPhase("loading");
    setTeamRequestContext(null);
    api
      .resolveTeam(projectKey || "")
      .then((response) => {
        if (!active) return;
        setTeamRequestContext(response.team.id);
        setBrandOverrideTeam(response.team);
        setPhase("ready");
      })
      .catch((err) => {
        if (!active) return;
        setTeamRequestContext(null);
        setBrandOverrideTeam(null);
        setPhase("missing");
        setErrorCode(err instanceof ApiError ? err.code : "");
        setDetail(err instanceof ApiError ? errorMessage(err, "") : "");
      });
    return () => {
      active = false;
      setTeamRequestContext(null);
      setBrandOverrideTeam(null);
    };
  }, [projectKey]);
  if (phase === "loading") {
    return <div className="state-card">正在加载团队计划…</div>;
  }
  if (phase === "missing") {
    return <TeamResolveError code={errorCode} detail={detail} />;
  }
  return (
    <TeamPlanPage
      session={session}
      onSessionRefresh={onSessionRefresh}
      onSessionExpired={onSessionExpired}
      dataRevision={dataRevision}
      readOnly
    />
  );
}

function SharedViewerRoutes({
  session,
  role,
  onSessionRefresh,
  onSessionExpired,
}: {
  session: AnonymousSession;
  role: WorkspaceRole;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
}) {
  const { dataRevision } = useRefreshSync();
  if (role === "developer") {
    return (
      <Routes>
        <Route
          path="/developer"
          element={
            <TeamPlanPage
              session={session}
              onSessionRefresh={onSessionRefresh}
              onSessionExpired={onSessionExpired}
              dataRevision={dataRevision}
              developerMode
              readOnly
            />
          }
        />
        <Route path="*" element={<Navigate to="/developer" replace />} />
      </Routes>
    );
  }
  return (
    <Routes>
      <Route
        path="/team"
        element={
          <TeamPlanPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            readOnly
          />
        }
      />
      <Route
        path="/team/:projectKey"
        element={
          <SharedTeamPlanRoute
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
          />
        }
      />
      <Route
        path="/board"
        element={
          <BoardPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            readOnly
          />
        }
      />
      <Route
        path="/board/:projectKey"
        element={
          <BoardPage
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
            readOnly
          />
        }
      />
      <Route
        path="/whiteboard"
        element={
          <Suspense
            fallback={
              <div className="state-card" data-testid="whiteboard-loading">
                正在加载规划白板…
              </div>
            }
          >
            <WhiteboardPage
              session={session}
              onSessionExpired={onSessionExpired}
              dataRevision={dataRevision}
              readOnly
            />
          </Suspense>
        }
      />
      <Route
        path="/whiteboard/:projectKey"
        element={
          <SharedReadonlyWhiteboardRoute
            session={session}
            onSessionExpired={onSessionExpired}
            dataRevision={dataRevision}
          />
        }
      />
      <Route path="*" element={<Navigate to="/team" replace />} />
    </Routes>
  );
}

function SharedViewerApp({
  session,
  role,
  onSessionRefresh,
  onSessionExpired,
}: {
  session: AnonymousSession;
  role: WorkspaceRole;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
}) {
  const workspaceKey = `shared:${session.shared.base_url || "workspace"}`;
  return (
    <RefreshSyncProvider
      workspaceKey={workspaceKey}
      onSessionRefresh={onSessionRefresh}
      onSessionExpired={onSessionExpired}
      canRefresh={false}
    >
      <AppShell session={session} role={role} readOnly>
        <SharedViewerRoutes
          session={session}
          role={role}
          onSessionRefresh={onSessionRefresh}
          onSessionExpired={onSessionExpired}
        />
      </AppShell>
    </RefreshSyncProvider>
  );
}

export default function App() {
  const location = useLocation();
  const navigate = useNavigate();
  const [session, setSession] = useState<SessionInfo | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    api
      .session()
      .then((result) => {
        if (!active) return;
        if (result.authenticated) setCsrfToken(result.csrf_token);
        setSession(result);
      })
      .catch(() => {
        if (active) {
          // Do not cache an auth decision if the server is unreachable.
          setSession({
            authenticated: false,
            allow_demo: true,
            default_base_url: "https://open.pingcode.com",
            shared: EMPTY_SHARED,
          });
          setNotice("无法读取团队工作区，请确认后端服务已启动。");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAuthenticated = useCallback((next: AuthSession) => {
    setNotice(null);
    setCsrfToken(next.csrf_token);
    setSession(next);
  }, []);

  const refreshSession = useCallback(async () => {
    const next = await api.session();
    setCsrfToken(next.authenticated ? next.csrf_token : "");
    setSession(next);
  }, []);

  const handleSessionExpired = useCallback((message: string) => {
    setCsrfToken("");
    void api
      .session()
      .then((next) => {
        setCsrfToken(next.authenticated ? next.csrf_token : "");
        setSession(next);
      })
      .catch(() => {
        setSession((current) => {
          if (!current || !current.authenticated) return current;
          const anonymous: AnonymousSession = {
            authenticated: false,
            allow_demo: current.allow_demo,
            default_base_url: current.demo ? "https://open.pingcode.com" : current.base_url,
            shared: current.shared,
          };
          return anonymous;
        });
      });
    setNotice(message || "会话已过期，请重新登录。");
  }, []);

  const handleLogout = useCallback(async () => {
    try {
      await api.logout();
      setNotice(null);
    } catch (error) {
      setNotice(
        `服务端注销未完成：${error instanceof Error ? error.message : "网络错误"}。本地登录状态已清除。`,
      );
    } finally {
      setCsrfToken("");
      try {
        const next = await api.session();
        setSession(next);
      } catch {
        setSession((current) => {
          if (current && current.authenticated) {
            return {
              authenticated: false,
              allow_demo: current.allow_demo,
              default_base_url: current.demo ? "https://open.pingcode.com" : current.base_url,
              shared: current.shared,
            };
          }
          return current;
        });
      }
      navigate("/", { replace: true });
    }
  }, [navigate]);

  if (!session) return <BootScreen />;

  const isEntry =
    location.pathname === "/" ||
    location.pathname === "/enter" ||
    location.pathname === "/login" ||
    location.pathname === "/register";
  if (isEntry) {
    if (session.authenticated) return <Navigate to="/team" replace />;
    return (
      <AccountLoginPage
        session={session}
        notice={notice}
        onAuthenticated={handleAuthenticated}
        initialMode={location.pathname === "/register" ? "register" : "login"}
      />
    );
  }

  if (session.authenticated) {
    return (
      <AuthenticatedApp
        session={session}
        onLogout={handleLogout}
        onSessionRefresh={refreshSession}
        onSessionExpired={handleSessionExpired}
        onAuthenticated={handleAuthenticated}
      />
    );
  }

  const sharedReady = session.shared.configured;
  if (sharedReady && location.pathname === "/developer") {
    return (
      <SharedViewerApp
        session={session}
        role="developer"
        onSessionRefresh={refreshSession}
        onSessionExpired={handleSessionExpired}
      />
    );
  }
  // Team share deep links resolve their own team by name, so they work even
  // without a legacy shared-workspace setup. Global views (/team, /board,
  // /whiteboard without a team name) still require the shared workspace.
  const teamShareLink =
    location.pathname.startsWith("/team/") ||
    location.pathname.startsWith("/board/") ||
    location.pathname.startsWith("/whiteboard/");
  if (
    teamShareLink ||
    (sharedReady &&
      (location.pathname === "/team" ||
        location.pathname === "/board" ||
        location.pathname === "/whiteboard"))
  ) {
    return (
      <SharedViewerApp
        session={session}
        role="scrum_master"
        onSessionRefresh={refreshSession}
        onSessionExpired={handleSessionExpired}
      />
    );
  }
  // Not signed in and not on a share link: render the login form in place at
  // the requested URL instead of bouncing to "/". That way a refresh never
  // ends on a blank route and, once signed in, the user lands on the page they
  // actually asked for (e.g. /settings as Scrum Master).
  const managementRequest = ["/settings", "/links", "/teams", "/account", "/developer", "/boards"].includes(
    location.pathname,
  );
  return (
    <AccountLoginPage
      session={session}
      notice={
        notice ||
        (managementRequest
          ? "数据源配置与团队管理需要对应 Scrum Master 登录后访问；分享链接访客只能只读查看团队计划、追溯检查与规划白板。"
          : "该页面需要登录后访问，或直接打开团队分享链接只读查看。")
      }
      onAuthenticated={handleAuthenticated}
      initialMode="login"
      afterLoginPath={`${location.pathname}${location.search}`}
    />
  );
}

export function AppRoot() {
  return (
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  );
}
