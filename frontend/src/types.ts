export type Role = "requirement" | "feature" | "story" | "task" | "other";
export type IssueCategory =
  | "schedule"
  | "assignee"
  | "estimate"
  | "traceability"
  | "delivery"
  | "iteration";
export type IssueSeverity = "error" | "warning" | "info";
export type ViewKind = "quarter" | "sprint";

export interface PersonRef {
  id: string;
  name: string;
}

export interface ProjectRef {
  id: string;
  name: string;
  identifier: string;
}

export interface WorkitemState {
  name: string;
  type: string;
}

export interface SprintRef {
  id: string;
  name: string;
}

export interface TicketRef {
  id: string;
  key: string;
  title: string;
  state: { name: string; type: string } | null;
  priority: string | null;
  submitter: string | null;
  company: string | null;
  html_url: string | null;
}

export interface Issue {
  id: string;
  rule: string;
  category: IssueCategory;
  severity: IssueSeverity;
  workitem_id: string;
  related_workitem_id: string | null;
  title: string;
  message: string;
}

export interface DeliveryRollup {
  child_role: "story" | "task";
  child_count: number;
  estimated_child_count: number;
  missing_estimate_count: number;
  child_estimate_hours: number;
  parent_estimate_hours: number | null;
  delta_hours: number | null;
  ratio_percent: number | null;
  under_threshold_percent: number;
  status: "ok" | "over" | "under" | "incomplete" | "unknown";
}

export interface PlanNode {
  id: string;
  key: string;
  short_id?: string | null;
  title: string;
  type_name: string;
  role: Role;
  project: ProjectRef;
  assignee: PersonRef | null;
  start: string | null;
  due: string | null;
  estimate_hours: number | null;
  estimate_registered: boolean;
  estimate_applicable: boolean;
  story_points: number | null;
  state: WorkitemState | null;
  sprint: SprintRef | null;
  html_url: string | null;
  in_cycle: boolean;
  context_only?: boolean;
  rollup?: DeliveryRollup | null;
  link_kind: "native" | "portfolio" | "idea" | null;
  source_kind: "ship_idea" | "workitem";
  tickets: TicketRef[];
  issues: Issue[];
  children: PlanNode[];
}

export interface WorkitemSummary {
  id: string;
  key: string;
  title: string;
  role: Role;
  type_name: string;
  project: ProjectRef;
  assignee: PersonRef | null;
  start: string | null;
  due: string | null;
  estimate_hours: number | null;
  state: WorkitemState | null;
  html_url: string | null;
}

export interface QuarterPeriod {
  id: string;
  label: string;
  start: string;
  end: string;
}

export interface SprintPeriod {
  id: string;
  label: string;
  names: string[];
  start: string;
  end: string;
  sprint_ids: string[];
  project_ids: string[];
  project_count: number;
  status: "active" | "upcoming" | "closed";
}

export interface Periods {
  quarters: QuarterPeriod[];
  sprints: SprintPeriod[];
}

export interface BoardScope {
  kind: ViewKind;
  period_id: string | null;
  label: string;
  start: string | null;
  end: string | null;
  timezone: string;
  sprint_ids: string[];
}

export interface RoleCounts {
  requirement: number;
  feature: number;
  story: number;
  task: number;
  other: number;
}

export interface BoardSummary {
  total_items: number;
  by_role: RoleCounts;
  issue_counts: {
    schedule: number;
    assignee: number;
    estimate: number;
    traceability: number;
    delivery: number;
    iteration: number;
    error: number;
    warning: number;
  };
  affected_items: {
    schedule: number;
    assignee: number;
    estimate: number;
    traceability: number;
    delivery: number;
    iteration: number;
  };
  assignee: { assigned: number; missing: number; rate: number };
  estimate: {
    registered: number;
    missing: number;
    invalid: number;
    rate: number;
    total_hours: number;
  };
  schedule: { checked: number; affected: number; rate: number };
  traceability: {
    score: number;
    requirements: number;
    requirements_with_feature: number;
    requirements_without_feature: number;
    features: number;
    features_linked: number;
    features_without_story: number;
    features_without_requirement: number;
    stories: number;
    stories_with_task: number;
    stories_unlinked: number;
  };
}

export interface PeopleFacet {
  id: string;
  name: string;
  count: number;
}

export interface ProjectFacet extends ProjectRef {
  role: "parent" | "child";
  count: number;
}

export interface SprintLoadPerson {
  id: string;
  name: string;
  item_count: number;
  story_count: number;
  task_count: number;
  task_hours: number;
  missing_estimate_tasks: number;
  leave_hours: number;
  base_capacity_hours: number;
  capacity_hours: number;
  ratio: number;
  ratio_percent: number;
  status: "over" | "near" | "ok" | "no_tasks";
}

export interface PlanningStandards {
  capacity_hours_per_day: number;
  capacity_workdays_per_week: number;
  capacity_source: "iteration";
  capacity_near_percent: number;
  capacity_over_percent: number;
  estimate_under_percent: number;
}

export interface SprintLoadSummary {
  standards: PlanningStandards;
  workdays: number;
  capacity_hours: number;
  item_count: number;
  task_count: number;
  estimated_task_count: number;
  missing_estimate_task_count: number;
  people: SprintLoadPerson[];
}

export type DeliveryMode = "relation" | "parent" | "local";

export interface TeamPeriodsState {
  quarter: string | null;
  sprint: string | null;
  locked: boolean;
}

export interface BoardResponse {
  scope: BoardScope;
  delivery_mode: DeliveryMode;
  generated_at: string;
  synced_at: number | null;
  timezone: string;
  today: string;
  requirements: PlanNode[];
  orphan_features: PlanNode[];
  unlinked_stories: PlanNode[];
  summary: BoardSummary;
  issues: Issue[];
  people: PeopleFacet[];
  projects: ProjectFacet[];
  periods: Periods;
  sprint_load?: SprintLoadSummary | null;
  quarter_load?: SprintLoadSummary | null;
  team_periods?: TeamPeriodsState;
}

export interface SharedWorkspaceInfo {
  available: boolean;
  configured: boolean;
  has_settings: boolean;
  synced_at: number | null;
  synced_items: number;
  base_url: string | null;
  configured_by_name: string;
  configured_at: number | null;
}

export interface PermissionCheck {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

/** The demo login replaces this response shape atomically. */
export interface LoginMethods {
  local_admin: boolean;
  ldap: boolean;
  pingcode: boolean;
}

export interface SessionBase {
  allow_demo: boolean;
  shared: SharedWorkspaceInfo;
  lan_addresses?: string[];
  login_methods?: LoginMethods;
  auth_kind?: string;
  role?: string;
  is_platform_admin?: boolean;
  member_team_id?: string;
  needs_team_selection?: boolean;
}

export interface MyToken {
  id: string;
  base_url: string;
  expires_at: string;
  permissions: string[];
  checked_at: number;
  is_active: boolean;
  created_at: number;
}

export interface AdminUserRecord {
  id: string;
  username: string;
  display_name: string;
  email: string;
  source: string;
  role: string;
  status: string;
  is_platform_admin: boolean;
  created_at: number;
  last_login_at: number | null;
}

export interface AnonymousSession extends SessionBase {
  authenticated: false;
  default_base_url: string;
}

export interface WorkspaceMeta {
  has_settings: boolean;
  synced_at: number | null;
  synced_projects: number;
  synced_items: number;
  catalog_synced_at: number | null;
}

export interface AppUser {
  id: string;
  name: string;
  username?: string;
  email?: string | null;
}

export interface AuthSession extends SessionBase {
  authenticated: true;
  user: AppUser;
  demo: boolean;
  base_url: string;
  csrf_token: string;
  workspace: WorkspaceMeta;
  timezone: string;
  can_manage: boolean;
  active_team: TeamSummary | null;
}

export type SessionInfo = AnonymousSession | AuthSession;

export interface SetupConnectResponse extends AuthSession {
  permission_checks: PermissionCheck[];
}

export interface TeamProjectRef extends ProjectRef {
  role: string;
}

export interface TeamOption {
  id: string;
  name: string;
  description: string;
  has_logo: boolean;
  logo_updated_at: number;
}

export interface TeamSummary {
  id: string;
  name: string;
  description: string;
  base_url: string;
  configured: boolean;
  has_settings: boolean;
  synced_at: number | null;
  synced_items: number;
  projects: TeamProjectRef[];
  created_by_name: string;
  can_manage: boolean;
  has_logo: boolean;
  logo_updated_at: number;
  created_at: number;
  updated_at: number;
  /** Management-only token metadata (recorded at bind/update time). */
  token_expires_at?: string;
  token_permissions?: string[];
  token_checked_at?: number;
}

export interface TeamPayload {
  name: string;
  description: string;
  token?: string;
  token_expires_at?: string;
}

export interface WorkitemType {
  id: string;
  name: string;
  group: string;
}

export interface CatalogProject extends ProjectRef {
  color: string;
  template_type: string;
  is_archived: number;
  is_deleted: number;
  types: WorkitemType[];
}

export interface ChildProjectConfig {
  project_id: string;
  story_type_ids: string[];
  task_type_ids: string[];
}

export interface WorkspaceSettings {
  product_id: string | null;
  parent_project_id: string;
  requirement_type_ids: string[];
  feature_type_ids: string[];
  child_projects: ChildProjectConfig[];
  delivery_mode: DeliveryMode;
  capacity_near_percent: number;
  capacity_over_percent: number;
  estimate_under_percent: number;
}

export interface CatalogProduct {
  id: string;
  name: string;
  identifier: string;
  description: string;
  color: string;
  is_archived: number;
  is_deleted: number;
}

export interface CatalogResponse {
  projects: CatalogProject[];
  products: CatalogProduct[];
  settings: WorkspaceSettings | null;
  source: "cache" | "remote" | "demo";
  fetched_at: number | null;
}

export interface LinkRow {
  feature_id: string;
  story_id: string;
  feature: WorkitemSummary | null;
  story: WorkitemSummary | null;
  valid: boolean;
  reason: string | null;
  created_at: string | null;
  created_by_name: string;
}

export interface LinksResponse {
  links: LinkRow[];
  count: number;
  valid_count: number;
  invalid_count: number;
}

export interface LinkSuggestion {
  feature: WorkitemSummary;
  story: WorkitemSummary;
  evidence: string;
  matched_key: string;
  field: "title" | "description";
}

export interface LinkSuggestionsResponse {
  suggestions: LinkSuggestion[];
  count: number;
}

export interface SearchResponse {
  items: WorkitemSummary[];
  total: number;
}

export interface SyncResponse {
  synced_at: number;
  projects: number;
  items: number;
  ideas: number;
  tickets: number;
  duration_ms: number;
  demo: boolean;
}

export interface SyncJob {
  id: string;
  status: "running" | "succeeded" | "failed";
  phase: string;
  progress: number;
  started_at: number;
  updated_at: number;
  finished_at: number | null;
  started_by: string;
  result: SyncResponse | null;
  error: { status: number; code: string; message: string } | null;
}

export interface SyncStatusResponse {
  active: SyncJob | null;
  last: SyncJob | null;
}

export interface SyncJobStartResponse {
  job: SyncJob;
  reused: boolean;
}

export interface WhiteboardBoard {
  title: string;
  scene: Record<string, unknown>;
  version: number;
  updated_at: number;
  updated_by_id: string;
  updated_by_name: string;
  id?: string;
  kind?: "team" | "personal";
  quarter?: string;
  owner_id?: string;
  owner_name?: string;
  shared?: boolean;
  is_owner?: boolean;
  created_at?: number;
  locked_by_id?: string;
  locked_by_name?: string;
  locked_at?: number;
}

export interface WhiteboardDocMeta {
  id: string;
  kind: "team" | "personal";
  quarter: string;
  owner_id: string;
  owner_name: string;
  shared: boolean;
  title: string;
  version: number;
  created_at: number;
  updated_at: number;
  updated_by_id: string;
  updated_by_name: string;
}

export interface WhiteboardListResponse {
  current_quarter: string;
  team_boards: WhiteboardDocMeta[];
  my_boards: WhiteboardDocMeta[];
  shared_boards: WhiteboardDocMeta[];
}
