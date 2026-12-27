# API 参考（Traceboard 后端 + 使用的 PingCode Open API）
## 1. Traceboard 服务端 API

基础路径 `/api`，请求/响应均为 UTF-8 JSON（CSV 导出除外），遵循同源 Cookie 会话。

### 1.1 通用约定

**错误响应**（所有错误均为此结构）：

```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "请求参数不合法，请检查后重试。",
    "details": []
  }
}
```

- 不返回堆栈；不把 PAT 写进错误内容。请求校验失败时的 `details` 只包含 `loc/msg/type`，不包含原始 `input`（其中可能是令牌）。
- 需要登录的接口在缺少/过期会话时返回 `401 SESSION_REQUIRED` 或 `401 SESSION_INVALID`。
- 非 `GET/HEAD/OPTIONS` 的鉴权请求必须带请求头 `X-CSRF-Token`；否则返回 `403 CSRF_INVALID`。
- 除登录/健康检查外，所有接口均需有效会话 Cookie。
- 登录及一些耗时操作可能触发同步；反向代理的读取超时建议 ≥ 180 秒。

### 1.2 接口清单

| 方法与路径 | 鉴权 | 用途 |
| --- | --- | --- |
| `GET /api/health` | 否 | 健康检查；返回 `{status, version, service}` |
| `GET /api/session` | 否（有 Cookie 则读取） | 返回当前会话/工作区状态；未登录返回 `authenticated:false, allow_demo, default_base_url` |
| `POST /api/session` | 否 | 使用 PAT 登录 |
| `POST /api/session/demo` | 否 | 重置并进入演示工作区 |
| `DELETE /api/session` | 是 + CSRF | 退出并删除服务端会话 |
| `GET /api/catalog?refresh=false` | 是 | 项目目录 + 各项目工作项类型 + 当前角色映射 |
| `PUT /api/settings` | 是 + CSRF | 保存父子项目、类型角色映射与规划检查标准；清空同步标记 |
| `POST /api/sync` | 是 + CSRF | 同步配置涉及的全部项目工作项（真实或演示工作区） |
| `GET /api/board?view=quarter|sprint&period=...` | 是 | 生成当前周期计划看板 |
| `GET /api/board/export.csv?view=...&period=...` | 是 | 导出当前看板为 CSV（UTF-8 BOM） |
| `GET /api/links` | 是 | 本地跨项目关联列表（带有效性标注） |
| `POST /api/links` | 是 + CSRF | 新增特性 → 用户故事关联 |
| `DELETE /api/links/{feature_id}/{story_id}` | 是 + CSRF | 删除本地关联（不修改 PingCode） |
| `GET /api/link-suggestions` | 是 | 扫描故事标题/描述中明确出现的特性编号，返回候选 |
| `GET /api/workitems/search?role=feature|story|requirement|task|any&q=&limit=30` | 是 | 在本地缓存中搜索，供关联选择器/定位使用 |
| `GET /api/openapi.json` | 否 | OpenAPI 模式（FastAPI 自带页面已关闭，避免 CDN） |

所有路由与响应字段以 `backend/app/main.py`、`backend/app/planning.py` 为准；完整机器可读模式在运行后访问 `/api/openapi.json`。

### 1.3 登录与会话

#### `POST /api/session`

```json
{ "token": "PingCode 个人访问令牌", "base_url": "https://open.pingcode.com" }
```

- `base_url` 可省略，使用服务端 `PINGCODE_API_BASE_URL`。
- 只允许 `http/https`，不接受 URL 中的用户名/密码、查询串、锚点；会规范化主机大小写、默认端口、尾部 `/`、尾部 `/v2`。
- 先调用 `GET {base_url}/v2/myself` 验证；成功返回 `AuthSession` 并设置 Cookie。失败映射见 §1.8。

成功响应（同时设置 `Set-Cookie: traceboard_session=...; HttpOnly; SameSite=lax; Path=/; Max-Age=...`）：

```json
{
  "authenticated": true,
  "user": { "id": "u...", "name": "显示名", "username": "login", "email": "..." },
  "demo": false,
  "base_url": "https://open.pingcode.com",
  "csrf_token": "随机值",
  "workspace": {
    "has_settings": false,
    "synced_at": null,
    "synced_projects": 0,
    "synced_items": 0,
    "catalog_synced_at": null
  },
  "allow_demo": true,
  "timezone": "Asia/Shanghai"
}
```

#### `POST /api/session/demo`

- 当 `ALLOW_DEMO=false` 时返回 `404 DEMO_DISABLED`。
- 每次调用都会重置 `demo` 工作区的产品、项目、工作项、配置与关联，并按当前日期生成演示数据（1 个产品、8 张工单、4 条产品需求、3 个项目、46 个工作项、12 条本地关联；计划节点共 50 个）。
- 返回同 `AuthSession`，`demo:true`，`user` 为演示用户。

#### `DELETE /api/session`

- 需登录与 CSRF；删除数据库会话记录并清 Cookie；返回 `{ "ok": true }`。
- 会话删除后，旧 CSRF token / Cookie 立即不可用。

### 1.4 目录与设置

#### `GET /api/catalog`

```json
{
  "projects": [
    {
      "id": "project-id",
      "name": "Nova 产品研发",
      "identifier": "NOVA",
      "color": "#1F6F5C",
      "template_type": "scrum",
      "is_archived": 0,
      "is_deleted": 0,
      "types": [
        { "id": "type-id", "name": "产品需求", "group": "requirement" }
      ]
    }
  ],
  "products": [
    {
      "id": "product-id",
      "name": "Nova 客户服务云",
      "identifier": "NOVA",
      "description": "……",
      "color": "#1F6F5C",
      "is_archived": 0,
      "is_deleted": 0
    }
  ],
  "settings": null,
  "source": "remote",
  "fetched_at": 1798288515.2
}
```

- 真实工作区：目录缓存不超过 `CATALOG_CACHE_SECONDS` 时 `source:"cache"`；否则/`refresh=true` 时重新读取远程，`source:"remote"`。
- 演示工作区：`source:"demo"`。
- 项目目录、工作项类型与产品管理中的产品列表均从 PingCode 读取；`settings` 为已保存配置或 `null`。`products` 只包含当前令牌可见的产品。

#### `PUT /api/settings`

请求体（WorkspaceSettings）：

```json
{
  "product_id": "产品管理产品 id",
  "parent_project_id": "父项目 id",
  "requirement_type_ids": [],
  "feature_type_ids": ["type-id-feature"],
  "child_projects": [
    {
      "project_id": "子项目 id",
      "story_type_ids": ["type-id-story"],
      "task_type_ids": ["type-id-task"]
    }
  ],
  "capacity_hours_per_day": 8,
  "capacity_workdays_per_week": 5,
  "capacity_near_percent": 90,
  "capacity_over_percent": 100,
  "estimate_under_percent": 95
}
```

校验：

- 必须提供 `product_id`（当前界面模式）或非空的 `requirement_type_ids`（旧模式兼容）；产品需求类型为空时使用 Ship 产品需求。类型列表去重；父子项目类型集合不能有交集；每个子项目故事/任务类型集合不能有交集。
- 父项目不能同时出现在 `child_projects`；子项目不可重复；至少一个交付项目。
- 所选产品必须存在于产品目录缓存；所有项目/类型 ID 必须存在于当前目录缓存；否则 `400 INVALID_SETTINGS`。
- 规划标准默认 `8 / 5 / 90 / 100 / 95`；`capacity_hours_per_day` 1–24、`capacity_workdays_per_week` 1–7、`capacity_near_percent`/`capacity_over_percent` 1–200、`estimate_under_percent` 1–100，且 `near <= over`；否则 `422 VALIDATION_ERROR`。
- Pydantic 结构错误返回 `422 VALIDATION_ERROR`。

成功：`{ "settings": {...}, "workspace": { "has_settings": true, "synced_at": null, ... } }`。保存后需要调用 `POST /api/sync`。

### 1.5 同步

#### `POST /api/sync`

- 读取已保存的配置；若没有配置返回 `409 SETTINGS_REQUIRED`。
- 演示工作区：直接把当前演示缓存重新标记为已同步（不重新生成样例、不丢关联）。
- 真实工作区：并发度 3 拉取父项目 + 各交付项目的全部工作项；若配置了产品，再拉取该产品的工单、产品需求，并对每条产品需求查询 `ticket` 与 `workitem` 两个方向的 `/v2/relations`。所有远程读取成功后才写入缓存；任一项失败（网络、401、403、429 重试耗尽等）返回相应错误，旧缓存与旧同步标记保持不变。
- 成功响应：

```json
{
  "synced_at": 1798288515.75,
  "projects": 3,
  "items": 46,
  "ideas": 4,
  "tickets": 8,
  "duration_ms": 812,
  "demo": false
}
```

- `items` 为项目工作项数（演示模式 46）；`ideas` 与 `tickets` 为所选产品管理数据的数量（演示模式 4 与 8）；旧模式（无 `product_id`）为 0。

### 1.6 计划看板

#### `GET /api/board`

查询参数：

| 参数 | 值 | 说明 |
| --- | --- | --- |
| `view` | `quarter`（默认）\|`sprint` | 规划场景 |
| `period` | 季度：`YYYY-Q1..Q4`；Sprint：`sprint:YYYY-MM-DD:YYYY-MM-DD` | 省略时选默认：当前季度 / active → upcoming → closed 的 Sprint 窗口 |

- 未配置：`409 SETTINGS_REQUIRED`；已保存配置但尚未成功同步：`409 SYNC_REQUIRED`。
- 参数非法：`400 INVALID_VIEW` / `INVALID_PERIOD`；Sprint 周期已不在缓存：`400 PERIOD_NOT_FOUND`。
- 响应顶层：

| 字段 | 说明 |
| --- | --- |
| `scope` | `{kind, period_id, label, start, end, timezone, sprint_ids}`；没有可用 Sprint 时 `start/end/period_id` 为 `null`、label 为“尚未同步到迭代” |
| `generated_at` / `synced_at` / `timezone` / `today` | 生成时间（UTC ISO）、缓存同步时间（epoch）、时区、规划当天 |
| `requirements` | 根产品需求树数组（`PlanNode`）；季度含周期命中的完整追溯链，Sprint 只含通向承诺项的上下文路径 |
| `orphan_features` | 未关联产品需求的特性根树 |
| `unlinked_stories` | 待关联特性的故事根树（自身子树与周期相交） |
| `summary` | 机器可读去重汇总（见下；**界面不展示为 KPI**） |
| `issues` | 去重后的扁平问题列表 |
| `people` | `[{id, name, count}]`，按负责人计数（不包含未分配） |
| `projects` | `[{id, name, identifier, role: parent|child, count}]` |
| `periods` | `{quarters: [...], sprints: [...]}`，供周期选择器使用 |
| `sprint_load` | 仅 `view=sprint` 时有值：`{standards, workdays, capacity_hours, item_count, task_count, estimated_task_count, missing_estimate_task_count, people[]}`；`people[]` 为 `{id,name,item_count,story_count,task_count,task_hours,missing_estimate_tasks,capacity_hours,ratio,ratio_percent,status}`，`status ∈ over|near|ok|no_tasks` |

`PlanNode` 字段：

```json
{
  "id": "workitem id",
  "key": "NOVA-101",
  "short_id": "demo101",
  "title": "企业级单点登录与权限精细化",
  "type_name": "产品需求",
  "role": "requirement",
  "project": { "id": "...", "name": "Nova 客户服务云", "identifier": "NOVA" },
  "source_kind": "ship_idea",
  "tickets": [
    {
      "id": "ticket-id",
      "key": "NOVA-T101",
      "title": "希望企业邮箱账号可以直接单点登录",
      "state": { "name": "已转需求", "type": "completed" },
      "priority": "P1",
      "submitter": "星河零售 · 客服中心",
      "company": "星河零售",
      "html_url": null
    }
  ],
  "assignee": { "id": "...", "name": "林知夏" },
  "start": "2026-10-01",
  "due": "2026-12-26",
  "estimate_hours": null,
  "estimate_registered": false,
  "estimate_applicable": false,
  "story_points": null,
  "state": { "name": "进行中", "type": "in_progress" },
  "sprint": { "id": "...", "name": "Sprint 13 · 版本收口" },
  "html_url": null,
  "in_cycle": true,
  "link_kind": null,
  "issues": [],
  "children": []
}
```

- `role`: `requirement | feature | story | task | other`
- `source_kind`: `ship_idea`（产品管理的产品需求根）/ `workitem`（项目工作项）
- `tickets`: 仅产品需求根有值，为关联的来源工单摘要（工单↔产品需求来自 PingCode 原生关联）
- `link_kind`: `null`（根）/ `native`（PingCode 原生父子）/ `portfolio`（本地交付关联）/ `idea`（PingCode 原生产品需求→特性关联）
- `in_cycle`: 季度=日期与窗口相交；Sprint=自身 `sprint.id` 属于窗口（承诺项）；祖先/上下文节点在 Sprint 中为 `false`
- `context_only`: Sprint 视图中仅为追溯上下文（不属于承诺项）时为 `true`；这些节点不检查、不参与负荷
- `rollup`: 季度中特性/故事节点为 `{child_role,child_count,estimated_child_count,missing_estimate_count,child_estimate_hours,parent_estimate_hours,delta_hours,ratio_percent,under_threshold_percent,status}`；Sprint 中为 `null`；`status ∈ ok|over|under|incomplete|unknown`
- `estimate_hours`: 有效（>0 数字）时为数字；缺失/无效为 `null`
- `estimate_applicable`: 产品需求为 `false`（不参与预估检查）；项目工作项为 `true`
- `start` / `due`: 已按 `PLAN_TIMEZONE` 转成 `YYYY-MM-DD`；缺失为 `null`
- `issues`: 该出现位置相关的问题（该工作项全局问题 + 与当前父节点的边级问题）；共享故事在不同特性下问题可能不同

`summary`：

```json
{
  "total_items": 50,
  "by_role": { "requirement": 4, "feature": 7, "story": 12, "task": 27, "other": 0 },
  "issue_counts": { "schedule": 8, "assignee": 4, "estimate": 2, "traceability": 6, "delivery": 6, "error": 17, "warning": 9 },
  "affected_items": { "schedule": 7, "assignee": 4, "estimate": 2, "traceability": 6, "delivery": 6 },
  "assignee": { "assigned": 46, "missing": 4, "rate": 0.92 },
  "estimate": { "registered": 44, "missing": 2, "invalid": 0, "rate": 0.9565, "total_hours": 278.0 },
  "schedule": { "checked": 50, "affected": 7, "rate": 0.86 },
  "traceability": {
    "score": 83,
    "requirements": 4,
    "requirements_with_feature": 3,
    "requirements_without_feature": 1,
    "features": 7,
    "features_linked": 5,
    "features_without_story": 2,
    "features_without_requirement": 1,
    "stories": 12,
    "stories_with_task": 11,
    "stories_unlinked": 1
  }
}
```

计数口径见 [RULES.md](RULES.md)。`issue_counts` 是问题实例数，`affected_items` 是受影响去重节点数。`estimate` 的分母只含项目工作项（不含产品需求）；`total_items` 与 `by_role` 含产品需求根。这些字段服务脚本与兼容调用方，当前界面不展示 KPI 卡片。

`Issue`：

```json
{
  "id": "CHILD_DUE_AFTER_PARENT:demo-wi-orbit-304:demo-wi-nova-201",
  "rule": "CHILD_DUE_AFTER_PARENT",
  "category": "schedule",
  "severity": "error",
  "workitem_id": "demo-wi-orbit-304",
  "related_workitem_id": "demo-wi-nova-201",
  "title": "子项晚于父项完成",
  "message": "ORBIT-304「个人安全设置展示 SSO 绑定」完成于 2026-12-23，晚于关联特性 NOVA-201「接入 OIDC 企业身份源」 的完成日期 2026-12-21。"
}
```

`Issue.category` 现为 `schedule | assignee | estimate | traceability | delivery`：Sprint 任务窗口问题归入 `schedule`；季度拆分超估/低于阈值归入 `delivery`。拆分闭环的无法核算只体现在节点 `rollup.status`（`incomplete`/`unknown`），不额外重复生成 Issue。`summary.total_items` 在 Sprint 中为展示节点数（承诺项 + 追溯上下文），承诺项数量看 `sprint_load.item_count`。

`SprintPeriod`（`periods.sprints[]`）：

```json
{
  "id": "sprint:2026-12-17:2026-12-30",
  "label": "Sprint 13 · 版本收口",
  "names": ["Sprint 13 · 版本收口"],
  "start": "2026-12-17",
  "end": "2026-12-30",
  "sprint_ids": ["demo-sprint-atlas-active", "demo-sprint-nova-active", "demo-sprint-orbit-active"],
  "project_ids": ["demo-proj-atlas", "demo-proj-nova", "demo-proj-orbit"],
  "project_count": 3,
  "status": "active"
}
```

`QuarterPeriod`：`{id, label, start, end}`。周期列表包含当前季度前后各两个季度，以及缓存工作项/迭代覆盖到的季度，按开始时间倒序。

#### `GET /api/board/export.csv`

- 参数同 `GET /api/board`。
- 返回 `text/csv; charset=utf-8`，UTF-8 BOM (`EF BB BF`)，`Content-Disposition: attachment; filename="traceboard-<period>.csv"`。
- 列：计划周期、层级路径、层级深度、工作项编号、标题、层级角色、PingCode类型、所属项目、负责人、开始日期、完成日期、预估工时(h)、预估已登记、工作项状态、迭代、关联方式、错误数、提醒数、问题明细、来源工单。
- 关联方式：根节点为“根节点”；产品需求→特性为“产品需求关联”；特性→故事为“本地跨项目关联”；其余为“PingCode 父子关系”；来源工单列为关联该产品需求的工单编号与标题。
- 产品需求的预估列显示“不适用”；演示中 `issue_counts` 等汇总见上文，当前界面不展示 KPI。
- 每个展示分支按出现次数展开（共享故事在不同路径下各占一行，问题明细对应当前路径）；分析时以“工作项编号 + 负责人”等字段需注意重复。
- 未填写负责人/日期在导出中为“未填写”；未登记预估为“未登记”。

### 1.7 跨项目关联、候选与搜索

#### `GET /api/links`

```json
{
  "links": [
    {
      "feature_id": "...",
      "story_id": "...",
      "feature": { "id": "...", "key": "NOVA-201", "title": "...", "role": "feature", "project": {...}, "assignee": {...}, "start": "...", "due": "...", "estimate_hours": 16, "state": {...}, "html_url": null },
      "story": { "role": "story", "...": "..." },
      "valid": true,
      "reason": null,
      "created_at": "2026-12-26T12:00:00+00:00",
      "created_by_name": "林知夏"
    }
  ],
  "count": 12,
  "valid_count": 12,
  "invalid_count": 0
}
```

- `valid=false` 时 `reason` 说明（源/目标已不在缓存，或角色已不是特性/故事）。
- 排序：主键先按特性编号、再按故事编号。

#### `POST /api/links`

```json
{ "feature_id": "...", "story_id": "..." }
```

- 两端都必须存在于当前缓存；源必须是角色为 `feature` 的父项目工作项，目标必须是角色为 `story` 的交付项目工作项。
- `404 WORKITEM_NOT_FOUND`、`422 INVALID_LINK`、`409 LINK_EXISTS`。
- 成功 `{ "ok": true, "link": { ...link row... } }`。

#### `DELETE /api/links/{feature_id}/{story_id}`

- 成功 `{ "ok": true }`；不存在 `404 LINK_NOT_FOUND`。
- 不调用 PingCode、不影响工作项缓存。

#### `GET /api/link-suggestions`

- 只考虑角色为特性/故事的缓存工作项；特性 `whole_identifier` 作为编号词元，在故事的标题与去掉 HTML 标签的描述中查找完整匹配（大小写不敏感，前后不能紧邻字母数字下划线）。
- 已存在合法关联的配对不返回；同一配对只返回一次（首次命中）。
- 响应：`{ "suggestions": [ { "feature": WorkitemSummary, "story": WorkitemSummary, "evidence": "…上下文片段…", "matched_key": "NOVA-203", "field": "title"|"description" } ], "count": n }`，最多 100 条。
- 这里没有 AI / 模糊猜测；采用与否由用户点击决定。

#### `GET /api/workitems/search`

查询参数：`role` ∈ `feature|story|requirement|task|any`（默认 `feature`）、`q`、`limit` 1..200（默认 30）。

- 只在已同步缓存且属于工作区配置角色的工作项中匹配；`other` 不返回。
- `q` 匹配编号、标题、项目名称/编号、负责人姓名、工作项 ID、类型名（不区分大小写）；精确编号/ID 优先，其次编号前缀，再按编号排序。
- 响应：`{ "items": [WorkitemSummary...], "total": n }`（`items` 已截断到 `limit`，`total` 为匹配总数）。
- 无效 `role` → `400 INVALID_ROLE`。

### 1.8 错误码

| HTTP | code | 场景 |
| --- | --- | --- |
| 400 | `INVALID_API_ROOT` | 登录 API 根地址非法 |
| 400 | `INVALID_VIEW` / `INVALID_PERIOD` / `PERIOD_NOT_FOUND` | 看板查询参数不合法 |
| 400 | `INVALID_ROLE` | 搜索 role 不合法 |
| 400 | `INVALID_SETTINGS` | 设置引用了不存在的项目/类型 |
| 401 | `SESSION_REQUIRED` / `SESSION_INVALID` | 无会话/会话过期或无效 |
| 401 | `PINGCODE_UNAUTHORIZED` | PingCode 令牌无效、过期或 scope 不足 |
| 403 | `CSRF_INVALID` | 缺少或不匹配 X-CSRF-Token |
| 403 | `PINGCODE_FORBIDDEN` | 当前 PingCode 账号无权访问 |
| 404 | `DEMO_DISABLED` | 演示工作区被服务端关闭 |
| 404 | `WORKITEM_NOT_FOUND` / `LINK_NOT_FOUND` / `NOT_FOUND` | 资源不存在 |
| 409 | `SETTINGS_REQUIRED` / `SYNC_REQUIRED` / `CATALOG_REQUIRED` | 工作区状态不满足操作前置条件 |
| 409 | `INVALID_SETTINGS` | 已保存配置无法解析或失效（需重新保存） |
| 409 | `LINK_EXISTS` | 重复关联 |
| 422 | `VALIDATION_ERROR` / `INVALID_LINK` | 请求体结构/业务校验失败 |
| 429 | `PINGCODE_RATE_LIMITED` | 上游 429 且重试耗尽 |
| 502 | `PINGCODE_API_ERROR` / `PINGCODE_BAD_RESPONSE` / `PINGCODE_UNREACHABLE` / `PINGCODE_PAGINATION_LIMIT` | 上游业务错误或不可达 |
| 504 | `PINGCODE_TIMEOUT` | 连接 PingCode 超时 |
| 500 | `INVALID_TIMEZONE` / `INTERNAL_ERROR` | 服务配置/内部错误（不泄露堆栈） |
| 503 | `FRONTEND_NOT_BUILT` | 静态前端目录缺少 index.html |

## 2. 使用的 PingCode Open API
参考文档：[PingCode Open API](https://open.pingcode.com/)（REST API V2；本文档实现对照其 2026-12 在线文档的接口与示例核对）。Traceboard 运行时只使用以下只读接口；`qa/seed_real_env.py` 为构建真实验收样例会使用同文档中的产品/项目/工单/需求/关联写入接口，仅限已授权测试环境：

| 方法与路径 | 用途 | 关键参数 / 响应 |
| --- | --- | --- |
| `GET /v2/myself` | 校验 PAT 并获取当前用户 | 响应含 `id, name, display_name, email, timezone` 等 |
| `GET /v2/pjm/projects` | 项目目录 | 分页 `page_size/page_index`；响应 `total, values[]`，含 `id,identifier,name,color,template_type` |
| `GET /v2/pjm/workitem/workitem_types?project_id=...` | 某项目可用的工作项类型 | 分页；值含 `id,name,group` |
| `GET /v2/pjm/workitems?project_id=...` | 某项目的活跃工作项全量结构 | 分页；默认不含已删除/已归档项 |
| `GET /v2/ship/products` | 产品目录 | 分页；值含 `id,name,identifier,description,color,is_archived,is_deleted` |
| `GET /v2/ship/tickets?product_id=...` | 产品下的工单 | 分页；值含 `id,whole_identifier,title,state,priority,submitter,company,channel,...` |
| `GET /v2/ship/ideas?product_id=...` | 产品下的产品需求 | 分页；值含 `id,whole_identifier,title,assignee,state,priority,plan_at,product,...` |
| `GET /v2/relations?principal_type=idea&principal_id=...&target_type=ticket\|workitem` | 产品需求的原生关联（来源工单、关联工作项） | 分页、双向返回；值含 `principal_type/principal/target_type/target`；Traceboard 归一化为 `principal_type, principal_id, target_type, target_id` |

### 2.1 鉴权

PingCode 个人访问令牌（Personal Access Token）在 HTTP 请求头中：

```http
Authorization: Bearer {access_token}
```

服务端以令牌归属用户的身份与权限执行请求，仅可访问该用户权限范围内、且令牌 scopes 覆盖的资源。Traceboard 不请求、不保存 client secret，也不刷新令牌；令牌失效请重新生成 PAT 并在 Traceboard 重新登录。

### 2.2 分页

- 文档约定：`page_size` 默认 30、最大 100；`page_index` 从 0 开始；响应 `{page_size, page_index, total, values}`。
- Traceboard 固定 `page_size=100`，从 `page_index=0` 递增，直到读取数量达到 `total` 或 `values` 为空；最大 1000 页保护。
- 每类分页接口的 `total` / 空页处理见 `PingCodeClient.get_all` 与测试 `test_get_all_paginates_until_total`。

### 2.3 限流（按 PingCode 文档）

- 公有云：企业 RPM 限流 + 企业+Method+Route 的 RPS 突发限流；响应头 `X-RateLimit-Team-*`、`X-RateLimit-Burst-*`；429 时附 `X-RateLimit-Retry-After`、`X-RateLimit-Reason`。
- 私有部署：默认每人每分钟 200 次（管理员可配）；429 附 `X-PC-Retry-After`。
- Traceboard 遇到 429 优先读取 `X-RateLimit-Retry-After` → `X-PC-Retry-After` → `Retry-After`，等待后重试；没有则指数退避。并发项目拉取限制为 3，目录类型拉取限制为 4，产品需求原生关联查询并发限制为 5（每条需求 2 次）。

### 2.4 工作项字段映射

| PingCode 工作项字段（示例） | Traceboard 用途 |
| --- | --- |
| `id`, `short_id`, `whole_identifier`, `html_url` | 唯一键、问题 ID、展示编号、`在 PingCode 打开` 外链（仅接受 http/https） |
| `project.{id,name,identifier}` | 判断父/子项目、项目分面与角色解析 |
| `type.{id,name,group}` | 按工作区映射解析为需求/特性/故事/任务/其他 |
| `title` | 展示 |
| `parent_id` | 构建同一项目内的原生父子树 |
| `start.{date,with_time}`, `due.{date,with_time}` | 10 位 Unix 秒转自然日；缺失/倒挂/包含关系检查、周期范围 |
| `assignee.{id,display_name,name}` | 负责人展示与缺失检查 |
| `properties.estimated_workload` | 预估工时（>0 有效）；判断未登记/无效并汇总 |
| `properties.story_points` | 详情抽屉展示（不参与校验） |
| `state.{name,type}` | 状态胶囊与详情 |
| `sprint.{id,name,start,due,status}` | 归属迭代、Sprint 窗口聚合与 `own_in_cycle` 判断 |
| `description` | 智能候选去除 HTML 标签后扫描特性编号（不进入看板响应） |
| 产品需求 `plan_at.{from,to}` | 转为自然日作为产品需求根的开始/完成日期；`granularity` 当前不参与计算 |
| 产品需求 `assignee.{id,display_name,name}` | 产品需求负责人展示与缺失检查 |
| 产品需求 `product.{id,name,identifier}` | 产品需求节点的所属产品；`source_kind:"ship_idea"` |
| 产品需求 `tickets`（由关联查询合成） | 来源工单摘要：`id,key,title,state,priority,submitter,company,html_url` |
| 工单 `state / priority / submitter / company` | 来源工单展示；不参与日期/负责人/预估硬检查 |

未在业务校验中使用的字段（如 releases、tags、participants、priority、properties 的其他自定义项）会被缓存在 SQLite 原始 payload 中，但不会暴露到看板 `PlanNode`（仅 `story_points` 被摘要）。

### 2.5 本地缓存与远端变化

- `GET /api/board`、`/api/links`、`/api/link-suggestions`、`/api/workitems/search` 不触发远端请求；它们只使用最近一次成功同步的缓存。
- 项目或工作项在 PingCode 中修改后，在 Traceboard 点击“刷新数据”/“立即同步”或重新登录（目录缓存过期）后生效。
- 产品管理中的工单、产品需求及其原生关联在“立即同步/刷新数据”时读取；产品目录在刷新目录时读取。产品需求转特性、工单转需求的关联变更同样需要重新同步后生效。
- 角色映射、项目目录和失效关联的手工维护边界见 [RULES.md](RULES.md) 与 [ARCHITECTURE.md](ARCHITECTURE.md)。
