# API 参考（Traceboard 后端 + 使用的 PingCode Open API）
## 1. Traceboard 服务端 API

基础路径 `/api`，请求/响应均为 UTF-8 JSON（CSV 导出除外）。首次配置由 Scrum Master 使用同源 Cookie 会话；配置完成后，团队只读视图可以由匿名访客访问，服务端使用加密保存的共享工作区令牌读取本地缓存。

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
- 需要 Scrum Master 登录的管理接口在缺少/过期会话时返回 `401 SESSION_REQUIRED` 或 `401 SESSION_INVALID`。
- 非 `GET/HEAD/OPTIONS` 的会话鉴权请求必须带请求头 `X-CSRF-Token`；否则返回 `403 CSRF_INVALID`。
- 只读视图接口（看板、导出、团队关联读取、搜索、白板读取、同步状态）在已初始化共享工作区时允许匿名访问；未初始化时返回 `401 SESSION_REQUIRED`。管理接口始终需要有效 Cookie。
- 登录及一些耗时操作可能触发同步；反向代理的读取超时建议 ≥ 180 秒。

### 1.2 接口清单

| 方法与路径 | 鉴权 | 用途 |
| --- | --- | --- |
| `GET /api/health` | 否 | 健康检查；返回 `{status, version, service}` |
| `GET /api/session` | 否（有 Cookie 则读取） | 返回会话与共享工作区状态；未登录返回 `authenticated:false, allow_demo, default_base_url, shared` |
| `POST /api/session` | 否 | 使用 PAT 登录 |
| `POST /api/setup/connect` | 否（首次）/ SM 会话 + CSRF（更新令牌） | 首次配置：校验 PAT 与目录读取权限，加密保存共享工作区令牌并建立 SM 会话 |
| `GET /api/teams` | SM 会话 | 列出所有团队及配置摘要（含项目、同步状态）；仅 Scrum Master 可访问 |
| `GET /api/teams/resolve?key=<名称或ID>` | 否 | 按团队名称（忽略大小写/空格/连字符/下划线）或 ID 解析团队，返回配置摘要；供 `/board/<团队名称>` 直达页使用 |
| `POST /api/teams` | SM 会话 + CSRF | 创建团队 `{name, description?}`，生成独立 `workspace_key` 并复制当前 SM 令牌为新团队凭据；返回新的 `AuthSession`（active_team 已切到新团队） |
| `POST /api/session/team` | SM 会话 + CSRF | 切换当前会话的活动团队 `{team_id}`，返回新的 `AuthSession`；后续目录/设置/同步/关联/白板都读写该团队独立数据 |
| `PUT /api/teams/{team_id}` | SM 会话 + CSRF | 修改团队名称与说明 |
| `PUT /api/teams/{team_id}/credential` | SM 会话 + CSRF | 仅替换该团队的数据令牌 `{token}`；验证项目/产品目录读取权限并刷新该团队目录缓存，保留当前 Scrum Master 的登录身份，不要求新令牌可读 `/v2/myself` |
| `DELETE /api/teams/{team_id}` | SM 会话 + CSRF | 删除团队（不影响 PingCode 与其它团队；团队自身 workspace 数据不再可访问） |
| `POST /api/session/demo` | 否 | 重置并进入演示工作区 |
| `DELETE /api/session` | 是 + CSRF | 退出并删除服务端会话 |
| `GET /api/catalog?refresh=false` | 是 | 项目目录 + 各项目工作项类型 + 当前角色映射 |
| `PUT /api/settings` | SM 会话 + CSRF | 保存父子项目、类型角色映射、交付关系来源（`delivery_mode`）与规划检查标准；清空同步标记 |
| `POST /api/sync/jobs` | SM 会话 + CSRF | 创建或加入当前工作区的唯一刷新任务；已有任务运行时返回同一个 job（`reused:true`），不创建第二个任务 |
| `GET /api/sync/status` | SM 会话或共享工作区只读 | 获取当前工作区正在运行的任务 `active` 与最近一次结束任务 `last`，供所有页面轮询进度/完成通知 |
| `POST /api/sync` | SM 会话 + CSRF | 兼容接口：触发并同步等待同一个单任务槽任务完成，成功返回同步结果（测试/脚本用） |
| `GET /api/board?view=quarter|sprint&period=...` | SM 会话或共享工作区只读 | 生成当前周期计划看板 |
| `GET /api/board/export.csv?view=...&period=...` | SM 会话或共享工作区只读 | 导出当前看板为 CSV（UTF-8 BOM） |
| `GET /api/whiteboard` | SM 会话或共享工作区只读 | 读取当前工作区共享的 Excalidraw 白板快照；未保存过返回 `{board:null}` |
| `PUT /api/whiteboard` | SM 会话 + CSRF | 保存白板场景与标题；用 `base_version` 做乐观并发，冲突返回 409；不访问 PingCode |
| `GET /api/links` | SM 会话或共享工作区只读 | 本地兼容交付关联列表（带有效性标注）；仅在 `delivery_mode=local` 时参与 `/api/board` |
| `POST /api/links` | SM 会话 + CSRF | 新增本地兼容的「特性 → 用户故事」关联 |
| `DELETE /api/links/{feature_id}/{story_id}` | SM 会话 + CSRF | 删除本地兼容关联（不修改 PingCode） |
| `GET /api/link-suggestions` | SM 会话或共享工作区只读 | 扫描故事标题/描述中明确出现的特性编号，返回本地候选 |
| `GET /api/workitems/search?role=feature|story|requirement|task|any&q=&limit=30` | SM 会话或共享工作区只读 | 在本地缓存中搜索，供关联选择器/定位使用 |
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
  "timezone": "Asia/Shanghai",
  "shared": {
    "available": true,
    "configured": false,
    "has_settings": false,
    "synced_at": null,
    "synced_items": 0,
    "base_url": "https://open.pingcode.com",
    "configured_by_name": "显示名",
    "configured_at": 1798615200.0
  },
  "can_manage": true
}
```

#### `POST /api/setup/connect`

Scrum Master 首次配置入口。请求体同 `POST /api/session`。首次调用（共享工作区尚无团队关系）会：

1. 用 PAT 调用 `/v2/myself` 验证个人身份；
2. 调用项目、工作项类型与产品目录接口验证基础读取能力；
3. 将 PAT 封装为加密载荷写入 `shared_workspace.sealed_token`，并创建正常的 HttpOnly 会话；
4. 返回 `permission_checks`（身份、项目、产品管理读取的验证结果）。

共享工作区已保存团队关系后，匿名调用返回 `409 SETUP_LOCKED`；首次配置的 Scrum Master 必须先经 `POST /api/session` 登录，再携带 `X-CSRF-Token` 调用本接口更新共享令牌。只有 `shared_workspace.configured_by_id` 对应的 PingCode 用户允许更新；其他登录用户返回 `403 SCRUM_MASTER_REQUIRED`。已初始化的工作区不能通过该接口直接切换 API 根地址。

#### `GET /api/session` / 共享工作区状态

- 匿名响应包含 `shared`：`available` 表示服务端已保存共享 PAT；`configured` 表示既已保存团队关系又完成过首轮同步；`has_settings` 表示团队关系已保存；另含 `synced_at`、`synced_items`、`base_url`、`configured_by_name`、`configured_at`。
- 已登录响应额外包含 `can_manage`：演示会话或首次配置者为 `true`。只有 `can_manage:true` 的会话可调用设置、刷新、白板保存、交付关联增删等管理接口。
- 共享 PAT 永不出现在响应中；退出登录只删除当前 Cookie 会话，不会清除共享工作区。
- 只读访客可以调用第 1.2 节标为“共享工作区只读”的接口，但这些接口之外的管理写操作返回 `401`；登录但非首次配置者返回 `403 SCRUM_MASTER_REQUIRED`。

#### 团队 `/api/teams`

```json
{
  "name": "Acme 交付平台",
  "description": "DLV 交付团队"
}
```

- 名称 1–60 字符，禁止 `/ \ ? #` 与控制字符；首尾与连续空白会被规范化。匹配键由 `models.normalise_team_key` 计算：去除首尾空白、转小写、移除空格/连字符/下划线；全局唯一，重复返回 `409 TEAM_NAME_EXISTS`。
- 团队是配置与数据的作用域：每个团队拥有独立 `teams.workspace_key`（例如 `team:<id>`）、独立 `base_url`/加密令牌、`workspaces.settings_json`、目录缓存、工作项缓存、`links` 和 `whiteboards`。创建团队不会复制其它团队的配置或缓存；首次进入新团队的「数据源与设置」时，用该团队凭据重新读取项目目录并保存关系、同步数据。
- 每个团队的数据源可单独调整：允许不同的产品、研发项目、交付项目集合，以及只属于该团队的「特性 → 用户故事」交付关联。切换团队后所有 `/api/settings`、`/api/catalog`、`/api/sync`、`/api/links` 与 `/api/board` 都只作用于当前 `workspace_key`。
- 团队令牌更新只影响目标团队：`PUT /api/teams/{team_id}/credential` 使用该团队自己的 `base_url` 与会话所属团队无关。调用成功后需要重新 `POST /api/session/team` 刷新当前会话中的活动团队凭据；错误令牌返回 `401 PINGCODE_UNAUTHORIZED` 且不覆盖旧令牌。演示会话返回 `409 TEAM_CREDENTIAL_DEMO_UNSUPPORTED`。
- 团队数据令牌与登录身份分离：更新已有团队的令牌（包括已登录 SM 调用 `POST /api/setup/connect` 重新认证）只要求项目、工作项类型、产品等数据读取权限，身份沿用当前 Scrum Master 会话。新令牌会加密绑定到目标团队；之后 `POST /api/session` 即使发现该令牌缺少身份权限（`/v2/myself` 返回 403），也会凭服务端已有绑定识别该团队及其所有者并建立该团队的 SM 会话。
- 未绑定且无法读取个人身份的令牌不能凭数据权限成为平台 Scrum Master：`POST /api/session` 返回 `403 PINGCODE_IDENTITY_FORBIDDEN`，消息会说明缺失 `access_token` / 个人身份权限以及绑定方式。
- 创建团队时，`workspace_key` 使用首次团队共享键，额外团队使用 `team:<id>`。首次配置/既有共享工作区会生成默认团队，既有 `pc:<base_url>` 数据继续归该默认团队。
- `GET /api/teams`、创建、修改、删除、切换团队仅允许平台 Scrum Master 会话；匿名返回 `401` 或 `403 SCRUM_MASTER_REQUIRED`。
- `/board/<key>` 前端先调用 `/api/teams/resolve` 匹配团队；团队成员只读视图通过 `X-Team-Key: <team_id>` 读取该团队数据。未匹配团队时回退到项目 `identifier` / `name` / 去空格名称（沿用共享/当前团队数据范围）。
- 团队列表项包含 `id`、`name`、`description`、`base_url`、`configured`、`has_settings`、`synced_at`、`synced_items` 与配置项目摘要；`active_team` 出现在每个已登录会话响应中。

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
  "delivery_mode": "relation",
  "capacity_near_percent": 90,
  "capacity_over_percent": 100,
  "estimate_under_percent": 95
}
```

校验：

- 必须提供 `product_id`（当前界面模式）或非空的 `requirement_type_ids`（旧模式兼容）；产品需求类型为空时使用 Ship 产品需求。类型列表去重；父子项目类型集合不能有交集；每个子项目故事/任务类型集合不能有交集。
- 父项目不能同时出现在 `child_projects`；子项目不可重复；至少一个交付项目。
- `delivery_mode` 取值为 `relation`（默认，读取 PingCode 工作项的 `relate`「关联」）、`parent`（读取跨项目父子关系/子工作项）或 `local`（使用 `/api/links` 本地兼容关联）。旧配置无此字段时，启动迁移会为已有本地关联的工作区补为 `local`，其他工作区补为 `relation`。
- 所选产品必须存在于产品目录缓存；所有项目/类型 ID 必须存在于当前目录缓存；否则 `400 INVALID_SETTINGS`。
- 规划标准只保存阈值：`capacity_near_percent`/`capacity_over_percent` 1–200、`estimate_under_percent` 1–100，且 `near <= over`；否则 `422 VALIDATION_ERROR`。每日工时和每周工作天数不再可配置：Sprint 容量固定按迭代窗口内周一至周五的工作日 × 8h 自动计算。
- Pydantic 结构错误返回 `422 VALIDATION_ERROR`。

成功：`{ "settings": {...}, "workspace": { "has_settings": true, "synced_at": null, ... } }`。当前界面在保存成功后自动调用 `POST /api/sync/jobs` 并等待第一个任务；外部脚本可直接使用阻塞兼容接口 `POST /api/sync`。

### 1.5 同步

**单任务槽。** 每个工作区同时最多只有一个 `running` 刷新任务；没有等待队列。任务运行期间再次调用 `POST /api/sync/jobs`（或兼容的 `POST /api/sync`）会加入同一个任务，返回相同 `job.id`，不会再调用 PingCode。任务结束后才允许创建新的任务。管理状态在服务进程内存中（当前部署为单 Uvicorn worker）。

#### `POST /api/sync/jobs`

成功：`{ "job": {...}, "reused": false }`（若已有任务运行，则 `reused:true` 且 `job` 为那个正在运行的任务）。`job` 结构：

```json
{
  "id": "b70062db0d3667fd",
  "status": "running",
  "phase": "正在同步 PingCode 数据（2/4）",
  "progress": 55,
  "started_at": 1798464335.05,
  "updated_at": 1798464335.4,
  "finished_at": null,
  "started_by": "林知夏",
  "result": null,
  "error": null
}
```

- `status`: `running` | `succeeded` | `failed`；`progress` 0–100；`phase` 为阶段文案（准备、项目工作项 n/N、产品需求/来源工单/关联、整理数据、写入缓存、完成/失败）；`started_by` 是发起会话的用户显示名。
- 任务创建后立即返回（不阻塞请求）。若没有工作区配置/同步状态令牌等，任务会在后台以 `failed` 结束并在 `error` 中给出安全错误对象 `{status, code, message}`。

#### `GET /api/sync/status`

返回 `{ "active": job|null, "last": job|null }`。`active` 是当前运行任务；`last` 是最近结束的任务（成功或失败），在进程重启后清空。前端在可见标签页自适应轮询（任务运行中约 1.5 秒一次、空闲时约 5 秒一次）；隐藏时暂停，回到页面/窗口聚焦时立即检查。

完成成功通知格式：`last.status === "succeeded"`，`last.result` 与下方同步结果同形。失败时 `last.error = {status, code, message}`，旧缓存不变。前端根据 `last.id` 去重：同一任务只提示和刷新一次。

#### `POST /api/sync`（兼容接口）

- 与 `POST /api/sync/jobs` 使用同一个任务槽；如果已有任务在运行则等待它，否则创建任务并等待完成。成功时直接返回下方同步结果（原有脚本/测试接口不变）。
- `SyncJobManager` 将任务状态从 `running` 置为 `succeeded` 后响应；失败时按 `error.status/code/message` 返回错误响应。
- **演示工作区**：任务只把当前演示缓存重新标记为已同步（不重新生成样例、不丢关联），仍然经过进度与完成任务槽。
- **真实工作区**：并发度 3 拉取父项目 + 各交付项目的全部工作项及其迭代窗口；若配置了产品，再拉取该产品的工单、产品需求，并对每条产品需求查询 `ticket` 与 `workitem` 两个方向的 `/v2/relations`。远程读取期间**不写数据库**；旧缓存、旧 `synced_at` 仍可被看板读取。全部远程读取成功后，`db.commit_refresh_snapshot` 在一个 SQLite 事务里同时替换工作项、迭代、工作项关系、产品需求/工单/关系并更新 `synced_at`。任一项失败（网络、401、403、429 重试耗尽、本地提交异常等）时整个快照不提交，旧缓存保持不变。
- 每个已配置项目同时读取 `GET /v2/pjm/sprints?project_id=...`，归一化保存到 `sprints` 缓存（项目、迭代 ID、名称、起止日期、状态）。迭代窗口用于自动计算工作日/容量、周期目录和用户故事/任务的迭代设置检查；读取迭代接口失败会使刷新任务整体失败，不混用旧迭代数据。
- 当 `delivery_mode=relation` 时，同步还会对每个已配置的「特性」查询 `GET /v1/project/work_items/{feature_id}/relations?relation_type=relate`，只保留指向当前交付项目中已配置「用户故事」类型的 target，并把归一化后的 `source_id/target_id/relation_id` 存入 `workitem_relations`。关闭该模式或改用 `parent/local` 时同步会清空该缓存；看板只读取当前模式对应的关系来源。查询特性关联失败会使整个刷新任务失败，不会混用旧快照。
- 成功结果（`result` / 兼容接口响应）：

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
- 读取缓存的接口（`GET /api/board` 等）在任务运行期间与失败后继续返回旧快照，不会因刷新任务清空缓存。

### 1.6 计划看板

#### `GET /api/board`

查询参数：

| 参数 | 值 | 说明 |
| --- | --- | --- |
| `view` | `quarter`（默认）\|`sprint` | 规划场景 |
| `period` | 季度：`YYYY-Q1..Q4`；Sprint：`sprint:YYYY-MM-DD:YYYY-MM-DD` | 省略时：季度按准备规则选当前季度或下一季度（见下）；Sprint 选 active → upcoming → closed 的窗口 |

- 未配置数据源的团队：非 owner（普通成员、其他 SM、匿名分享视图）访问返回 `403 TEAM_NOT_CONFIGURED`（含 `/api/board`、`/api/whiteboard*`、`/api/teams/resolve`、`/api/catalog`、`/api/team-options` 过滤、`/api/my/team`、`WS /api/ws/whiteboard` 4401）；仅团队创建者 SM 与平台应急账号可进入 `/settings` 完成配置。owner 访问未配置团队得 `409 SETTINGS_REQUIRED`；已保存配置但尚未成功同步：`409 SYNC_REQUIRED`。
- 参数非法：`400 INVALID_VIEW` / `INVALID_PERIOD`；Sprint 周期已不在缓存：`400 PERIOD_NOT_FOUND`。
- 季度默认规则：当前季度结束日距 `today` 不超过 30 天（含）时默认下一季度，否则当前季度；例如 2026-12-01 至 2026-12-31 默认 2027-Q1。演示工作区例外，始终按当前季度展示样例数据。显式传入 `period` 可随时覆盖。
- 响应顶层：

| 字段 | 说明 |
| --- | --- |
| `scope` | `{kind, period_id, label, start, end, timezone, sprint_ids}`；没有可用 Sprint 时 `start/end/period_id` 为 `null`、label 为“尚未同步到迭代” |
| `delivery_mode` | 当前团队生效的交付关系来源：`relation`（PingCode 标准「关联」）、`parent`（子工作项/父子关系）或 `local`（本地手工关联） |
| `generated_at` / `synced_at` / `timezone` / `today` | 生成时间（UTC ISO）、缓存同步时间（epoch）、时区、规划当天 |
| `requirements` | 根产品需求树数组（`PlanNode`）；季度含周期命中的完整追溯链，Sprint 只含通向承诺项的上下文路径 |
| `orphan_features` | 未关联产品需求的特性根树 |
| `unlinked_stories` | 待关联特性的故事根树（自身子树与周期相交） |
| `summary` | 机器可读去重汇总（见下；**界面不展示为 KPI**） |
| `issues` | 去重后的扁平问题列表 |
| `people` | `[{id, name, count}]`，按负责人计数（不包含未分配） |
| `projects` | `[{id, name, identifier, role: parent|child, count}]` |
| `periods` | `{quarters: [...], sprints: [...]}`，供周期选择器使用 |
| `sprint_load` | 仅 `view=sprint` 时有值：`{standards, workdays, capacity_hours, item_count, task_count, estimated_task_count, missing_estimate_task_count, people[]}`；`standards` 含 `capacity_hours_per_day:8`、`capacity_workdays_per_week:5`、`capacity_source:"iteration"` 与阈值；工作日数由所选迭代窗口内的周一至周五自动统计，`capacity_hours=workdays×8`；`people[]` 为 `{id,name,item_count,story_count,task_count,task_hours,missing_estimate_tasks,capacity_hours,ratio,ratio_percent,status}`，`status ∈ over|near|ok|no_tasks` |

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
- `link_kind`: `null`（根）/ `native`（PingCode 原生父子）/ `portfolio`（由团队 `delivery_mode` 选定的特性→交付故事关系）/ `idea`（PingCode 原生产品需求→特性关联）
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
  "issue_counts": { "schedule": 8, "assignee": 4, "estimate": 2, "traceability": 6, "delivery": 6, "iteration": 11, "error": 28, "warning": 9 },
  "affected_items": { "schedule": 7, "assignee": 4, "estimate": 2, "traceability": 6, "delivery": 6, "iteration": 11 },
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

`Issue.category` 现为 `schedule | assignee | estimate | traceability | delivery | iteration`：Sprint 任务日期窗口问题归入 `schedule`；季度拆分超估/低于阈值归入 `delivery`；故事/任务迭代未设置、与期望迭代不一致或没有匹配迭代窗口归入 `iteration`（规则码 `SPRINT_NOT_ASSIGNED` / `SPRINT_ASSIGNMENT_MISMATCH` / `SPRINT_EXPECTED_NOT_FOUND`，消息包含期望迭代）。拆分闭环的无法核算只体现在节点 `rollup.status`（`incomplete`/`unknown`），不额外重复生成 Issue。`summary.total_items` 在 Sprint 中为展示节点数（承诺项 + 追溯上下文），承诺项数量看 `sprint_load.item_count`。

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

### 1.6.1 规划白板（P0，Excalidraw）

**背景**：P0 只做“共享保存”，不是实时协作；每个工作区一张白板；所有已登录用户可读写；场景只保存在本服务 SQLite，不写回 PingCode。

#### `GET /api/whiteboard`

成功：`{ "board": null }`（从未保存过）或：

```json
{
  "board": {
    "title": "Scrum 规划白板",
    "scene": {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}},
    "version": 3,
    "updated_at": 1798500000.12,
    "updated_by_id": "…",
    "updated_by_name": "林知夏"
  }
}
```

- `scene` 为透明存储的 Excalidraw 场景 JSON；后端不解析元素语义，只校验 `elements` 为数组且数量 ≤15000、整段 scene 序列化后 ≤16,000,000 字节（超限返回 `413 WHITEBOARD_TOO_LARGE`）。
- 端点为 `GET`，允许共享工作区只读访客或已登录用户读取；未初始化共享工作区且未登录时 `401`。不访问 PingCode，不依赖是否已同步工作项。

#### `PUT /api/whiteboard`

请求体：

```json
{
  "title": "Scrum 规划白板",
  "scene": {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}},
  "base_version": 2
}
```

- `title`: 1–80 字符，去除首尾空白后不能为空；`scene` 需为对象且包含数组 `elements`；`base_version`: 当前客户端最近读取到的版本号（从未保存 → 0）。
- 需要首次配置的 Scrum Master 登录 + `X-CSRF-Token`；匿名访客 `401`，非首次配置者 `403 SCRUM_MASTER_REQUIRED`，无 CSRF → `403 CSRF_INVALID`。
- 版本比较和写入在同一 SQLite 事务内完成（`RLock` + `BEGIN/COMMIT`）；`base_version != 当前版本` → `409 WHITEBOARD_VERSION_CONFLICT`，响应错误不包含对方场景，客户端需先 `GET` 最新版本；不会静默覆盖。
- 成功：`{ "board": { …新版本…, "version": base_version+1, "updated_by_name": 当前会话用户名 } }`。
- 非法 scene 结构 → `422 INVALID_WHITEBOARD`；超限 → `413 WHITEBOARD_TOO_LARGE`；`title` 非法由 Pydantic 返回 `422 VALIDATION_ERROR`。
- 该接口不调用 PingCode、不更新 `synced_at`；白板数据与看板工作项缓存相互独立。前端把 PingCode 看板缓存中的工作项转成**本地 Excalidraw 元素组**（背景矩形 + 文本等）并写入 `scene`，卡片只读引用工作项 ID/key/角色，不写回 PingCode。
- 并发边界：P0 用 `version` + 保存时冲突检测代替实时协作；两个用户同时编辑同一版本时，先提交者成功，后提交者收到 409 并自行选择“加载最新/覆盖”；没有自动合并。该版本检查依赖单进程 SQLite 写入，当前部署为单 Uvicorn worker。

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
| 401 | `SHARED_TOKEN_INVALID` | 共享工作区保存的 PAT 无法解密或配置损坏，需要 Scrum Master 重新连接令牌 |
| 401 | `PINGCODE_UNAUTHORIZED` | PingCode 令牌无效、过期或 scope 不足；`message` 会写明上游 code/原因及当前接口所需权限，`details` 含 `upstream_status/upstream_code/upstream_message/endpoint/required_permission` |
| 403 | `CSRF_INVALID` | 缺少或不匹配 X-CSRF-Token |
| 403 | `SCRUM_MASTER_REQUIRED` | 已登录但不是首次配置共享工作区的 Scrum Master |
| 403 | `PINGCODE_FORBIDDEN` | 当前 PingCode 令牌缺少某接口权限或账号无权访问；`message` 会指明缺失权限（如「项目读取」「产品管理读取」「工作项类型读取」等）与接口、上游原因，`details` 同上 |
| 403 | `PINGCODE_IDENTITY_FORBIDDEN` | 未绑定的数据令牌缺少 PingCode 个人身份 / `access_token` 读取权限，无法识别登录账号 |
| 404 | `DEMO_DISABLED` | 演示工作区被服务端关闭 |
| 404 | `WORKITEM_NOT_FOUND` / `LINK_NOT_FOUND` / `TEAM_NOT_FOUND` / `NOT_FOUND` | 资源/团队不存在 |
| 409 | `SETTINGS_REQUIRED` / `SYNC_REQUIRED` / `CATALOG_REQUIRED` | 工作区状态不满足操作前置条件 |
| 409 | `INVALID_SETTINGS` | 已保存配置无法解析或失效（需重新保存） |
| 409 | `SETUP_LOCKED` | 共享工作区已保存团队关系，首次配置接口需先登录 SM 会话 |
| 409 | `SHARED_WORKSPACE_LOCKED` | 已初始化的共享工作区不能直接切换 API 根地址 |
| 409 | `TEAM_NAME_EXISTS` | 已存在规范化后同名的团队 |
| 409 | `TEAM_CREATE_DEMO_UNSUPPORTED` / `TEAM_SWITCH_DEMO_UNSUPPORTED` / `TEAM_CREDENTIAL_DEMO_UNSUPPORTED` | 演示工作区不支持团队创建、切换或令牌更新 |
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
| `GET /v2/pjm/sprints?project_id=...` | 某项目的迭代/周期窗口 | 分页；值含 `id,name,start,due,status,project`；起止日期与工作项一致为 `{date,with_time}` |
| `GET /v2/ship/products` | 产品目录 | 分页；值含 `id,name,identifier,description,color,is_archived,is_deleted` |
| `GET /v2/ship/tickets?product_id=...` | 产品下的工单 | 分页；值含 `id,whole_identifier,title,state,priority,submitter,company,channel,...` |
| `GET /v2/ship/ideas?product_id=...` | 产品下的产品需求 | 分页；值含 `id,whole_identifier,title,assignee,state,priority,plan_at,product,...` |
| `GET /v2/relations?principal_type=idea&principal_id=...&target_type=ticket\|workitem` | 产品需求的原生关联（来源工单、关联工作项） | 分页、双向返回；值含 `principal_type/principal/target_type/target`；Traceboard 归一化为 `principal_type, principal_id, target_type, target_id` |
| `GET /v1/project/work_items/{workitem_id}/relations?relation_type=relate` | 特性到交付工作项的标准「关联」 | 分页响应 `values[]`；每项含 `id, relation_type, target_work_item{id,...}`；Traceboard 只保留目标为当前团队交付项目「用户故事」的关系 |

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
- 项目或工作项在 PingCode 中修改后，在 Traceboard 点击“刷新数据”/“立即同步”后生效。任一用户触发的刷新任务完成后，所有打开的前端会收到状态轮询检测到的完成事件并自动重新读取当前页数据。
- 产品管理中的工单、产品需求及其原生关联在“立即同步/刷新数据”时读取；产品目录在刷新目录时读取。产品需求转特性、工单转需求的关联变更同样需要重新同步后生效。
- 角色映射、项目目录和失效关联的手工维护边界见 [RULES.md](RULES.md) 与 [ARCHITECTURE.md](ARCHITECTURE.md)。

### 1.6.2 2027-01-02 夜间迭代新增接口与字段

| 接口 | 说明 |
| --- | --- |
| `GET /api/board` | 响应增加 `quarter_load`（季度成员工时汇总）与 `team_periods: {quarter, sprint, locked}`；`sprint_load` 每人增加 `leave_hours`、`base_capacity_hours`，`capacity_hours` 为扣除请假后的个人容量 |
| `PUT /api/sprint/leaves` | body `{period_id, person_id, person_name, hours}`；仅团队创建者；存 `member_leaves` |
| `PUT /api/team/periods` | body `{kind: "quarter"\|"sprint", period_id: string \| null}`；仅团队创建者，设/清团队当前周期；非创建者的 `/api/board` 请求强制使用该周期 |
| `GET /api/teams/{team_id}/logo` | 返回团队 Logo 图片（`image/png` 等），未设置 404 |
| `PUT /api/teams/{team_id}/logo` | body `{logo: dataURL \| null}`；仅团队创建者；PNG/JPEG/WebP/SVG，≤512KB |
| `GET /api/whiteboards` | 白板列表：`{current_quarter, team_boards[], my_boards[], shared_boards[]}` |
| `POST /api/whiteboards` | 登录用户创建个人白板 `{title}` → `{board}` |
| `GET/PUT /api/whiteboards/{doc_id}` | 读取/保存指定白板（版本 CAS `base_version`）；`PUT` 对团队白板与共享个人白板开放，私有个人白板仅创建者 |
| `PATCH /api/whiteboards/{doc_id}` | body `{title?, shared?}`；仅个人白板创建者 |
| `DELETE /api/whiteboards/{doc_id}` | 仅个人白板创建者 |
| `WS /api/ws/whiteboard` | 实时协作：`?kind=team&quarter=YYYY-Qx&client=<id>[&team=<team_id>]` 或 `?kind=personal&doc_id=<id>&client=<id>`；消息类型 `presence` / `elements` / `saved` |

- `/api/teams` 响应每项增加 `can_manage`、`has_logo`、`logo_updated_at`；`create_team` 记录 `created_by_*` 归属。
- `/api/whiteboard` 旧接口语义保持：`GET` 返回团队当前季度白板（可用 `?quarter=` 指定）、`PUT` body 增加可选 `quarter`。

### 1.6.3 2027-01-02 令牌诊断补充

- PingCode 上游 401/403 响应的 `error.message` 现在包含：上游状态码、上游 `code`、上游原始 `message`、请求的接口路径、该接口对应的具体权限名称；`error.details` 固定包含 `upstream_status`、`upstream_code`、`upstream_message`、`endpoint`、`required_permission`。
- `POST /api/session/team`：目标团队已存令牌经探测（`/v2/pjm/projects`、`/v2/ship/products`）返回 401/403 时，团队创建者切换进入该团队会改用当前会话令牌并将该令牌写回团队凭据（与之关联的遗留共享工作区同步更新）；其他情况保持团队各自凭据。
- 团队级权限探测方法与「数据源设置页目录加载失败仍可更新本团队令牌」说明见 `RULES.md` 第 11 节。

### 1.6.4 账号登录与用户接口（2027-01-02 用户体系）

| 接口 | 说明 |
| --- | --- |
| `POST /api/auth/login` | body `{username, password}`：本地应急管理员或 LDAP/AD 域账号登录，成功返回 `AuthSession`（含 `auth_kind:"user"`、`user`、`csrf_token`、`active_team` 等）；本地密码错误或 LDAP 拒绝返回 `401 INVALID_CREDENTIALS`；LDAP 服务器/服务账号不可用返回 `503 LDAP_UNAVAILABLE`；账号停用 `403 USER_DISABLED` |
| `GET /api/session`（匿名） | 响应新增 `login_methods: {local_admin: true, ldap: <是否配置 LDAP>, pingcode: true}` |
| `GET /api/session`（已登录） | 响应新增 `login_methods` 与 `auth_kind`（`"user"` 或 `"pingcode"`） |

- 团队权限改为按 `team_members(team_id, user_id, role)` 与 `users.is_platform_admin` 判定；`teams` 中历史 `created_by_id` 会迁移为 `source=pingcode` 用户的 `owner` 成员关系；`team_public.can_manage` 对平台管理员恒为 `true`。
- 账号会话创建的团队初始数据令牌为空，需调用 `PUT /api/teams/{team_id}/credential` 绑定该团队 PingCode PAT；账号会话切换团队（`POST /api/session/team`）严格使用目标团队已存令牌，不跨团队回退/写入令牌。
- LDAP/AD 配置为服务端环境变量（`LDAP_SERVER_URL`、`LDAP_BASE_DN`、`LDAP_BIND_DN`、`LDAP_BIND_PASSWORD`、`LDAP_USER_FILTER`、`LDAP_USER_DN_TEMPLATE`、`LDAP_REQUIRED_GROUP_DN`、`LDAP_TLS_VERIFY`、`LDAP_CA_CERT`、`LDAP_START_TLS` 等），详见 `DEPLOYMENT.md`。

### 1.6.5 团队令牌必填、令牌元数据与白板可见性（2027-01-02）

- `POST /api/teams` 请求新增可选 `token` 与 `token_expires_at`；`auth_kind=user` 会话缺失 `token` 返回 `422 TEAM_TOKEN_REQUIRED`。显式令牌创建前校验（失败 401/403 不建团队），成功后记录权限探测结果。
- `PUT /api/teams/{team_id}/credential` 请求新增可选 `token_expires_at`；成功后同样记录令牌元数据。
- `team_public`（`/api/teams`、`/api/teams/resolve`、切换/创建响应中的 `active_team`）对 `can_manage` 查看者新增 `token_expires_at: string`、`token_permissions: string[]`、`token_checked_at: number`；其他查看者不含这些字段。
- 白板接口鉴权收紧：匿名团队视图访问 `GET/PUT /api/whiteboard`、`GET /api/whiteboards`、`GET/PUT /api/whiteboards/{id}` 返回 `401 WHITEBOARD_LOGIN_REQUIRED`；`WS /api/ws/whiteboard` 拒绝匿名连接（4401）。分享链接 `GET /api/teams/resolve`、`GET /api/board`（含 `/team/<团队名>` 所需的解析）行为不变。

### 1.6.6 注册、令牌库与白板锁定（2027-01-02）

| 接口 | 说明 |
| --- | --- |
| `POST /api/auth/register` | 开放注册 `{username,password,display_name?,role:"member"\|"scrum_master"}` → 自动登录；重名 `409 USERNAME_TAKEN`；限速 `429 RATE_LIMITED` |
| `GET/POST /api/my/tokens` | 个人令牌库列表 / 绑定新令牌（新令牌自动生效并同步所有引用它的团队，响应含 `synced_teams` 与权限探测结果） |
| `DELETE /api/my/tokens/{id}` | 删除历史令牌；生效令牌 `409 TOKEN_DELETE_FORBIDDEN` |
| `PUT /api/my/profile` / `PUT /api/my/password` | 修改显示名 / 修改密码（旧密码校验） |
| `POST /api/whiteboards/{doc_id}/lock` | `{locked:boolean}`；团队板仅团队创建者、个人板仅 owner；锁定后全员编辑返回 `423 WHITEBOARD_LOCKED` |
| `GET /api/admin/users`、`PUT /api/admin/users/{id}`、`POST /api/admin/users/{id}/password-reset`、`POST /api/admin/teams/{id}/takeover` | 应急账号专属（`403 ADMIN_REQUIRED`）：用户列表 / 角色·停用 / 一次性密码重置 / 团队接管 |

- `GET /api/session` 新增 `role`（`member`/`scrum_master`）与 `is_platform_admin`。
- `POST /api/teams`：成员角色 `403 TEAM_CREATE_FORBIDDEN`；未带 `token` 时自动使用操作者生效令牌（无生效令牌且非旧 PAT 会话 → `422 TEAM_TOKEN_REQUIRED`）。
- PingCode PAT 登录（`POST /api/setup/connect`、`POST /api/session`）后端保留兼容，前端入口已下线。

### 1.6.7 实时协作依赖与指针消息（2027-01-02）

- 运行依赖新增 `websockets==16.0`（uvicorn WebSocket 协议实现）；此前缺失导致 `WS /api/ws/whiteboard` 握手 404，是"必须手动刷新"的根因。离线 wheel 见 `vendor/wheels-win` 与 `vendor/wheels-linux`。
- `WS /api/ws/whiteboard` 客户端可发送 `{"type":"pointer","pointer":{"x":..,"y":..,"tool":"pointer"|"laser"},"button":"down"|"up"}`；服务端校验坐标后广播 `{"type":"pointer","from","name","color","pointer","button"}`（排除发送者）。`elements` 与 `presence` 消息格式不变。

### 1.6.8 令牌自动探测端点（2027-01-02）

- `POST /api/my/tokens/probe {token}`：自动校验令牌（目录读取 + 权限探测 + `/v2/myself` 归属身份），返回 `{ok, permissions, checks, identity:{id,name,display_name,email}, expires_at:"", expires_note, checked_at}`；不落库；令牌长度不足返回 `422 VALIDATION_ERROR`，无效令牌返回上游错误码。
- `POST /api/my/tokens` 响应新增 `identity` 与 `expires_note`；`token_expires_at` 变为可选且无需填写（PingCode 不提供到期时间查询）。

### 1.6.9 角色隔离、成员选团队与匿名只读白板（2027-01-02）

- `GET /api/teams`：SM 仅返回自己创建的团队；应急账号返回全部；member 仅返回所属团队。
- `POST /api/session/team`：member `403 TEAM_SWITCH_FORBIDDEN`；SM 切换到非自己创建的团队 `403 TEAM_SWITCH_FORBIDDEN`。
- `GET /api/team-options`（需登录）：返回全部团队的公开摘要 `{id,name,description,has_logo,logo_updated_at}`，供成员选择所属团队。
- `POST /api/my/team {team_id}`（仅 member）：绑定所属团队（单选），重建会话返回，`needs_team_selection` 变为 false。
- `GET /api/session` 增 `member_team_id`、`needs_team_selection`。
- 匿名分享链接可 `GET /api/whiteboard`、`/api/whiteboards`、`/api/whiteboards/{doc_id}`（团队白板只读）；写操作 `401 WHITEBOARD_LOGIN_REQUIRED`；WS 允许加入房间接收广播但忽略其发送。
