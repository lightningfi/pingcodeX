import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { RefreshCw } from "lucide-react";
import { ApiError, api, errorMessage } from "../api";
import type { SyncJob, SyncStatusResponse } from "../types";
import { useToast } from "./Toast";

// Poll quickly only while a refresh job is actually running; when idle, check
// rarely (plus on tab focus / visibility change) so other tabs' jobs are still
// picked up without hammering /api/sync/status on every open page.
const ACTIVE_POLL_MS = 1500;
const IDLE_POLL_MS = 5_000;
const WAIT_POLL_MS = 350;
const WAIT_TIMEOUT_MS = 180_000;

interface RefreshSyncContextValue {
  active: SyncJob | null;
  last: SyncJob | null;
  starting: boolean;
  canRefresh: boolean;
  dataRevision: number;
  startRefresh: () => Promise<SyncJob | null>;
  startRefreshAndWait: () => Promise<SyncJob | null>;
}

const RefreshSyncContext = createContext<RefreshSyncContextValue | null>(null);

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

function completionMessage(job: SyncJob): string {
  const result = job.result;
  if (!result) return "数据已刷新，所有页面已更新。";
  if (result.demo) return "演示数据已刷新，所有页面已更新。";
  const parts = [`${result.projects} 个项目`];
  if (result.ideas > 0) parts.push(`${result.ideas} 条产品需求`);
  parts.push(`${result.items} 个工作项`);
  return `数据已刷新：已同步 ${parts.join("、")}。所有页面已更新。`;
}

export function RefreshSyncProvider({
  workspaceKey,
  onSessionRefresh,
  onSessionExpired,
  canRefresh = true,
  children,
}: {
  workspaceKey: string;
  onSessionRefresh: () => Promise<void>;
  onSessionExpired: (message: string) => void;
  canRefresh?: boolean;
  children: ReactNode;
}) {
  const { notify } = useToast();
  const [active, setActive] = useState<SyncJob | null>(null);
  const [last, setLast] = useState<SyncJob | null>(null);
  const [starting, setStarting] = useState(false);
  const [dataRevision, setDataRevision] = useState(0);

  const startingRef = useRef(false);
  const pollInFlightRef = useRef(false);
  const initializedRef = useRef(false);
  const seenLastIdRef = useRef<string | null>(null);
  const expectedJobIdsRef = useRef<Set<string>>(new Set());

  const applyStatus = useCallback(
    (status: SyncStatusResponse): void => {
      setActive(status.active);
      setLast(status.last);
      const lastJob = status.last;

      if (!initializedRef.current) {
        initializedRef.current = true;
        const initialIsExpected = Boolean(
          lastJob && expectedJobIdsRef.current.has(lastJob.id),
        );
        if (!initialIsExpected) {
          seenLastIdRef.current = lastJob?.id ?? null;
        }
      }

      if (!lastJob || lastJob.status === "running") {
        return;
      }
      const wasExpected = expectedJobIdsRef.current.has(lastJob.id);
      if (!wasExpected && lastJob.id === seenLastIdRef.current) return;
      seenLastIdRef.current = lastJob.id;
      expectedJobIdsRef.current.delete(lastJob.id);

      if (lastJob.status === "succeeded") {
        notify(completionMessage(lastJob), "success");
        setDataRevision((value) => value + 1);
        void onSessionRefresh().catch(() => {
          // The global completion toast and data reload should still stand if
          // the metadata-only session refresh fails transiently.
        });
      } else {
        notify(
          lastJob.error?.message || "刷新数据失败，原缓存保持不变，请稍后重试。",
          "error",
        );
      }
    },
    [notify, onSessionRefresh],
  );

  const pollStatusOnce = useCallback(async (): Promise<SyncStatusResponse | null> => {
    if (pollInFlightRef.current) return null;
    pollInFlightRef.current = true;
    try {
      const status = await api.syncStatus();
      applyStatus(status);
      return status;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
      }
      return null;
    } finally {
      pollInFlightRef.current = false;
    }
  }, [applyStatus, onSessionExpired]);

  useEffect(() => {
    initializedRef.current = false;
    seenLastIdRef.current = null;
    expectedJobIdsRef.current = new Set();
    setActive(null);
    setLast(null);
    setStarting(false);
    startingRef.current = false;

    void pollStatusOnce();
  }, [workspaceKey, pollStatusOnce]);

  // Adaptive polling: while a job is running (or being submitted) check every
  // 1.5s to follow progress; otherwise back off to 5s. Tab focus / visibility
  // changes always trigger an immediate check so cross-tab jobs are detected.
  useEffect(() => {
    const busy = Boolean(active) || starting;
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void pollStatusOnce();
    }, busy ? ACTIVE_POLL_MS : IDLE_POLL_MS);
    const checkOnReturn = () => {
      if (document.visibilityState === "visible") void pollStatusOnce();
    };
    document.addEventListener("visibilitychange", checkOnReturn);
    window.addEventListener("focus", checkOnReturn);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkOnReturn);
      window.removeEventListener("focus", checkOnReturn);
    };
  }, [active, starting, pollStatusOnce]);

  const startRefresh = useCallback(async (): Promise<SyncJob | null> => {
    if (!canRefresh) return null;
    if (startingRef.current) return null;
    startingRef.current = true;
    setStarting(true);
    try {
      const response = await api.startSyncJob();
      const job = response.job;
      expectedJobIdsRef.current.add(job.id);
      if (job.status === "running") setActive(job);
      // Cover jobs that finish before the next scheduled poll (especially the
      // instant demo workspace), and also mark the current job as ours.
      void pollStatusOnce();
      return job;
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        onSessionExpired(err.message);
      } else {
        notify(errorMessage(err, "刷新任务创建失败，请稍后重试。"), "error");
      }
      return null;
    } finally {
      startingRef.current = false;
      setStarting(false);
    }
  }, [canRefresh, notify, onSessionExpired, pollStatusOnce]);

  const startRefreshAndWait = useCallback(async (): Promise<SyncJob | null> => {
    const startedJob = await startRefresh();
    if (!startedJob) return null;
    const deadline = Date.now() + WAIT_TIMEOUT_MS;
    while (Date.now() < deadline) {
      try {
        const status = await api.syncStatus();
        applyStatus(status);
        if (!status.active && status.last?.id === startedJob.id) {
          return status.last;
        }
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          onSessionExpired(err.message);
          return null;
        }
        // Transient status failures are retried until the timeout.
      }
      await sleep(WAIT_POLL_MS);
    }
    notify("刷新任务仍在进行中，可在页面顶部查看进度。", "info");
    return null;
  }, [applyStatus, notify, onSessionExpired, startRefresh]);

  const value = useMemo<RefreshSyncContextValue>(
    () => ({
      active,
      last,
      starting,
      canRefresh,
      dataRevision,
      startRefresh,
      startRefreshAndWait,
    }),
    [active, last, starting, canRefresh, dataRevision, startRefresh, startRefreshAndWait],
  );

  return <RefreshSyncContext.Provider value={value}>{children}</RefreshSyncContext.Provider>;
}

export function useRefreshSync(): RefreshSyncContextValue {
  const value = useContext(RefreshSyncContext);
  if (!value) throw new Error("useRefreshSync must be used inside RefreshSyncProvider");
  return value;
}

export function RefreshProgressStrip() {
  const { active, starting } = useRefreshSync();
  if (!active && !starting) return null;
  const job = active;
  const progress = job?.progress ?? 0;
  return (
    <div className="refresh-progress-strip" role="status" aria-live="polite" data-testid="refresh-progress">
      <div className="refresh-progress-inner">
        <span className="refresh-progress-copy">
          <RefreshCw size={15} aria-hidden="true" className="spin" />
          <strong>
            {job ? `数据刷新中 · ${job.progress}%` : "正在提交刷新任务…"}
          </strong>
          <span className="refresh-progress-phase">
            {job ? `${job.phase}${job.started_by ? ` · 发起人：${job.started_by}` : ""}` : "同一时间只有一个刷新任务，其他页面会看到同一进度"}
          </span>
        </span>
        <span
          className="refresh-progress-track"
          role="progressbar"
          aria-label="刷新进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
        >
          <span
            className="refresh-progress-fill"
            style={{ width: `${job ? Math.max(progress, 2) : 4}%` }}
            data-testid="refresh-progress-fill"
          />
        </span>
      </div>
    </div>
  );
}
