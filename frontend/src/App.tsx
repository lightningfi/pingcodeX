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
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import { RefreshCw } from "lucide-react";
import { api, setCsrfToken } from "./api";
import { AppShell } from "./components/AppShell";
import { RefreshSyncProvider, useRefreshSync } from "./components/RefreshSync";
import { BrandGlyph } from "./components/Brand";
import { BoardPage } from "./pages/BoardPage";
import { LinksPage } from "./pages/LinksPage";
import { LoginPage } from "./pages/LoginPage";
import { SettingsPage } from "./pages/SettingsPage";
import { TeamPlanPage } from "./pages/TeamPlanPage";
import type { AnonymousSession, AuthSession, SessionInfo } from "./types";

const WhiteboardPage = lazy(() => import("./pages/WhiteboardPage"));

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
      <small>正在检查会话…</small>
    </div>
  );
}

function WorkspaceRoutes({
  session,
  onSessionRefresh,
  onSessionExpired,
}: {
  session: AuthSession;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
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
          />
        }
      />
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
      <Route path="*" element={<Navigate to="/board" replace />} />
    </Routes>
  );
}

function AuthenticatedApp({
  session,
  onLogout,
  onSessionRefresh,
  onSessionExpired,
}: {
  session: AuthSession;
  onLogout: () => Promise<void>;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
}) {
  const location = useLocation();
  const workspaceKey = session.demo ? "demo" : `pc:${session.base_url}`;
  const mustConfigure = !session.workspace.has_settings && location.pathname !== "/settings";
  return (
    <RefreshSyncProvider
      workspaceKey={workspaceKey}
      onSessionRefresh={onSessionRefresh}
      onSessionExpired={onSessionExpired}
    >
      <AppShell session={session} onLogout={onLogout}>
        {mustConfigure ? (
          <Navigate to="/settings" replace />
        ) : (
          <WorkspaceRoutes
            session={session}
            onSessionRefresh={onSessionRefresh}
            onSessionExpired={onSessionExpired}
          />
        )}
      </AppShell>
    </RefreshSyncProvider>
  );
}

export default function App() {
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
          });
          setNotice("无法读取登录会话，请确认后端服务已启动。");
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleAuthenticated = useCallback((next: AuthSession) => {
    setNotice(null);
    setSession(next);
  }, []);

  const refreshSession = useCallback(async () => {
    const next = await api.session();
    if (next.authenticated) {
      setCsrfToken(next.csrf_token);
      setSession(next);
    }
  }, []);

  const handleSessionExpired = useCallback((message: string) => {
    setCsrfToken("");
    setSession((current) => {
      const anonymous: AnonymousSession = {
        authenticated: false,
        allow_demo: current?.allow_demo ?? true,
        default_base_url:
          current?.authenticated && !current.demo
            ? current.base_url
            : current && !current.authenticated
              ? current.default_base_url
              : "https://open.pingcode.com",
      };
      return anonymous;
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
      setSession((current) => {
        if (current && current.authenticated) {
          return {
            authenticated: false,
            allow_demo: current.allow_demo,
            default_base_url: current.demo ? "https://open.pingcode.com" : current.base_url,
          };
        }
        return current;
      });
    }
  }, []);

  if (!session) return <BootScreen />;

  if (!session.authenticated) {
    const anonymous: AnonymousSession = session;
    return (
      <LoginPage
        session={anonymous}
        onAuthenticated={handleAuthenticated}
        notice={notice}
      />
    );
  }

  return (
    <AuthenticatedApp
      session={session}
      onLogout={handleLogout}
      onSessionRefresh={refreshSession}
      onSessionExpired={handleSessionExpired}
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
