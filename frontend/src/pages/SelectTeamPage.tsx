import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Building2, Loader2 } from "lucide-react";
import { ApiError, api, errorMessage, setCsrfToken } from "../api";
import { Brand } from "../components/Brand";
import type { AuthSession, TeamOption } from "../types";

interface SelectTeamPageProps {
  session: AuthSession;
  onAuthenticated: (session: AuthSession) => void;
}

/**
 * Regular members must choose exactly one team before entering the workspace.
 * Single-team membership for now; no multi-team switching.
 */
export function SelectTeamPage({ session, onAuthenticated }: SelectTeamPageProps) {
  const navigate = useNavigate();
  const [teams, setTeams] = useState<TeamOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .listTeamOptions()
      .then((response) => setTeams(response.teams))
      .catch((err) => setError(errorMessage(err, "读取团队列表失败。")))
      .finally(() => setLoading(false));
  }, []);

  const choose = async (teamId: string) => {
    if (busyId) return;
    setBusyId(teamId);
    setError(null);
    try {
      const next = await api.selectMyTeam(teamId);
      setCsrfToken(next.csrf_token);
      onAuthenticated(next);
      navigate("/team", { replace: true });
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setError("会话已过期，请重新登录。");
      } else {
        setError(errorMessage(err, "选择团队失败，请稍后重试。"));
      }
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="select-team-page" data-testid="select-team-page">
      <div className="select-team-card">
        <div className="select-team-brand">
          <Brand />
        </div>
        <span className="eyebrow">JOIN A TEAM</span>
        <h1>选择你所在的团队</h1>
        <p>
          普通成员账号需要绑定一个团队（暂不支持同时加入多个团队）。绑定后即可查看该团队的团队计划、追溯检查，并协作编辑规划白板。
          只查看团队计划、追溯检查与规划白板无需登录，直接打开团队分享链接即可。
        </p>
        {error ? (
          <div className="form-error" role="alert" data-testid="select-team-error">
            {error}
          </div>
        ) : null}
        {loading ? (
          <div className="select-team-empty">
            <Loader2 size={16} className="spin" aria-hidden="true" /> 读取团队列表…
          </div>
        ) : teams.length === 0 ? (
          <div className="select-team-empty">
            当前还没有已完成数据源配置的团队，请联系 Scrum Master 创建并配置团队后再选择。
          </div>
        ) : (
          <div className="select-team-list">
            {teams.map((team) => (
              <button
                key={team.id}
                type="button"
                className="select-team-item"
                data-testid={`select-team-${team.id}`}
                disabled={busyId !== null}
                onClick={() => void choose(team.id)}
              >
                <span className="select-team-icon">
                  <Building2 size={18} aria-hidden="true" />
                </span>
                <span className="select-team-copy">
                  <strong>{team.name}</strong>
                  <small>{team.description || "由该团队 Scrum Master 维护"}</small>
                </span>
                {busyId === team.id ? <Loader2 size={16} className="spin" aria-hidden="true" /> : null}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
