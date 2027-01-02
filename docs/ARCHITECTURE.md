# 架构与实现说明

## 1. 总览

Traceboard 是一个单进程 FastAPI 应用，生产环境同时提供：

1. `/api/*`：JSON API（会话、目录、配置、同步、看板、关联、搜索、CSV 导出）；
2. `/api/openapi.json`：OpenAPI 模式（FastAPI 自带的 Swagger/Redoc 页面已关闭，避免引用外部 CDN）；
3. 其余路径：已构建的 React 单页应用（`frontend/dist`）。

```text
 ┌────────────────────────── 浏览器（内网） ──────────────────────────┐
 │  React 18 + React Router + Vite 构建产物                            │
 │  · 仅 Scrum Master 登录入口 + SM 首次配置；成员直达 /board/团队      │
 │  · /teams 团队选择、配置、创建；团队即独立数据作用域                │
  │  · 计划检查（季度 / Sprint、检查筛选、追溯表、详情抽屉、CSV）       │
  │  · 交付关联（特性→故事已建立 / 智能候选 / 选择器）                  │
  │  · 数据源与设置（产品、研发项目与交付项目映射）                    │
 └───────────────────────────┬────────────────────────────────────────┘
                             │ 匿名访客：同源只读 API；SM：HttpOnly Cookie + X-CSRF-Token
 ┌───────────────────────────▼────────────────────────────────────────┐
 │ FastAPI (uvicorn, 单 worker)                                        │
 │  ├─ 首次配置与共享工作区：加密保存 SM PAT；匿名只读视图              │
 │  ├─ 会话与 CSRF 校验；安全响应头 / CSP                             │
  │  ├─ PingCodeClient (httpx.AsyncClient)                             │
  │  │    · 运行时 GET only · 分页 page_size=100 · 429/5xx 重试          │
 │  ├─ planning.build_board（纯函数，无 I/O，可单测）                 │
 │  └─ SQLite (WAL, 同步短事务)                                        │
 └───────────────┬─────────────────────────────┬──────────────────────┘
                 │ HTTPS (Bearer PAT)          │ 本地文件
        ┌────────▼────────┐          ┌─────────▼──────────┐
        │ PingCode Open   │          │ data/traceboard    │
        │ API v2          │          │ .sqlite3 + secret  │
        └─────────────────┘          └────────────────────┘
```

## 2. 为什么选择本地缓存 + 手动同步

- 产品管理接口以 `product_id` 过滤，工作项列表接口以 `project_id` 过滤；跨模块追溯需要拉取产品需求/工单、研发项目与全部交付项目并自行建立索引。
- 计划会现场反复筛选/切换视图需要毫秒级响应；每次重新拉取数百条工作项既慢又消耗限流配额。
- PingCode 对公有云有企业 RPM 和按路由 RPS 限流，私有部署默认也有每人每分钟上限。因此 Traceboard 采用：
  - `/api/catalog`：读取项目、各项目可用工作项类型与产品管理中的产品列表，存入 SQLite 目录缓存（默认 5 分钟；`refresh=true` 强制刷新）。
  - `/api/sync/jobs`：读取已配置产品下的工单与产品需求、每条需求的工单/工作项原生关联，以及研发项目与交付项目的全部工作项。`RefreshJobManager` 为每个工作区维护**单任务槽**（活动任务 + 最近结束任务，`asyncio.Lock` 保护创建）；任务进行中再次触发返回同一 job（`reused:true`），不排队第二个任务。`GET /api/sync/status` 暴露 `active/last` 进度；旧接口 `POST /api/sync` 保留为同步等待同一个任务的兼容入口。
  - 所有远程读取都在内存中完成，读取期间**不写数据库**，旧缓存继续可读；读取成功后 `db.commit_refresh_snapshot` 在**一个 SQLite 事务**里同时替换工作项、产品需求/工单/关系与 `synced_at`。任一步失败（网络、401、403、429 重试耗尽、本地异常）整个事务不提交，旧缓存与旧同步标记保持不变。
  - 看板只读缓存，不直连 PingCode。项目列表、角色映射或工作项在同步后变化时点击“刷新数据”；任一用户创建的刷新任务完成后，所有打开的前端都会收到完成事件并重新读取当前页数据。
  - 页面明确显示上次同步时间；不会伪装成实时数据。

## 3. 后端模块

| 模块 | 职责 |
| --- | --- |
| `app/config.py` | 从环境变量读取运行配置；所有开发默认值安全地指向本地目录 |
| `app/errors.py` | `AppError` / `UpstreamError`，统一可安全外传的错误结构 |
| `app/security.py` | 令牌加密（Fernet）、SHA-256 会话摘要、随机密钥、URL 规范化、工作区键 |
| `app/models.py` | Pydantic 请求/配置模型及交叉校验（角色不重叠、父项目不可同时为交付项目等） |
| `app/db.py` | SQLite 表结构、会话、团队（独立令牌/workspace_key/配置）、目录、产品/工单/需求/原生关系缓存、工作项缓存、本地关联 CRUD |
| `app/pingcode.py` | `PingCodeClient`：Bearer PAT、分页、限流/瞬时错误重试、上游错误映射 |
| `app/planning.py` | 周期构造、Ship 产品需求根、追溯树展开、范围纳入、全部检查、去重汇总/CSV 展平辅助 |
| `app/demo_data.py` | 围绕当前季度确定性生成的样例数据（产品+工单+需求、3 项目、50 计划节点、12 关联）与可复现异常 |
| `app/main.py` | FastAPI 应用工厂、全部路由、Cookie/CSRF、依赖、静态 SPA 回退 |

`create_app(settings)` 是可注入的工厂；测试使用临时数据目录、固定 `today_override`，不会触碰生产数据库。模块级 `app = create_app()` 供 `uvicorn app.main:app` 使用。

## 4. SQLite 数据模型

数据库默认在 `SCRUM_VIEW_DATA_DIR/traceboard.sqlite3`。

```sql
sessions(
  token_hash TEXT PRIMARY KEY,      -- SHA-256(raw cookie value)，不存 cookie 明文
  sealed TEXT NOT NULL,             -- Fernet(JSON{session payload})，内含 PAT
  expires_at REAL NOT NULL,
  created_at REAL NOT NULL
)

workspaces(
  workspace_key TEXT PRIMARY KEY,   -- 真实工作区: "pc:" + 规范化 API 根地址；演示: "demo"
  settings_json TEXT,               -- 产品、研发项目、类型映射、交付项目、交付关系来源 delivery_mode（旧模式可含 requirement_type_ids）
  synced_at REAL,                   -- 最近成功同步时间
  synced_projects INTEGER,
  synced_items INTEGER,
  catalog_synced_at REAL,
  updated_at REAL
)

projects(
  workspace_key TEXT, project_id TEXT,
  payload TEXT,                     -- 项目元数据 JSON
  types_json TEXT,                  -- 工作项类型列表 JSON
  fetched_at REAL,
  PRIMARY KEY(workspace_key, project_id)
)

workitems(
  workspace_key TEXT, project_id TEXT, workitem_id TEXT,
  payload TEXT,                     -- PingCode 工作项全量对象 JSON
  updated_at REAL,
  PRIMARY KEY(workspace_key, workitem_id)
)

ship_products(
  workspace_key TEXT, product_id TEXT,
  payload TEXT, fetched_at REAL,
  PRIMARY KEY(workspace_key, product_id)
)

ship_tickets(
  workspace_key TEXT, product_id TEXT, ticket_id TEXT,
  payload TEXT, fetched_at REAL,
  PRIMARY KEY(workspace_key, ticket_id)
)

ship_ideas(
  workspace_key TEXT, product_id TEXT, idea_id TEXT,
  payload TEXT, fetched_at REAL,
  PRIMARY KEY(workspace_key, idea_id)
)

ship_relations(
  workspace_key TEXT, product_id TEXT, relation_id TEXT,
  principal_type TEXT, principal_id TEXT,
  target_type TEXT, target_id TEXT,
  payload TEXT, fetched_at REAL,
  PRIMARY KEY(workspace_key, relation_id)
)

workitem_relations(
  workspace_key TEXT, relation_id TEXT,
  source_id TEXT, target_id TEXT,   -- 特性 → 交付项目故事；标准「关联」归一化
  relation_type TEXT DEFAULT 'relate',
  fetched_at REAL,
  PRIMARY KEY(workspace_key, relation_id)
)

sprints(
  workspace_key TEXT, project_id TEXT, sprint_id TEXT,
  payload TEXT,                     -- PingCode 迭代对象（名称、start/due、status）
  fetched_at REAL,
  PRIMARY KEY(workspace_key, project_id, sprint_id)
)

links(
  workspace_key TEXT, feature_id TEXT, story_id TEXT,
  created_at TEXT, created_by_id TEXT, created_by_name TEXT,
  PRIMARY KEY(workspace_key, feature_id, story_id)
)
```

- SQLite 使用 WAL 与 `busy_timeout=30000`；每个操作打开短连接，进程内用 `RLock` 串行化写入。生产按单 worker 运行，避免多进程写竞争；`RefreshJobManager` 的单任务槽和进度/完成通知保存在进程内存中，同样依赖单 worker（多 worker 需改为共享队列/状态存储）。
- 保存工作区配置（`PUT /api/settings`）会把 `synced_at` 置空，强制在进入看板前执行一次同步，避免新旧配置与旧缓存混用。
- 产品目录（`ship_products`）随 `/api/catalog` 缓存；工单、产品需求与归一化后的原生关联（`ship_tickets` / `ship_ideas` / `ship_relations`）在刷新任务成功结束时随工作项一起由 `commit_refresh_snapshot` 原子替换，只有当前所选产品的数据会缓存。
- 刷新任务运行中或失败时不会覆盖上一次成功缓存；失败返回/记录安全错误，任务槽释放后可再次触发。
- 关联记录保留 `created_by_name` 用于展示；`created_by_id` 当前仅存储不展示。
- 删除工作项缓存不会级联删除关联；关联端点会标注失效，用户可手动清理。这样可避免一次暂时性的权限/分页问题导致人工维护的映射丢失。

## 5. 会话与请求安全

### 登录与首次配置

1. `POST /api/session` 接收 PAT 与可选 API 根地址（JSON body）。
2. 后端用该地址和令牌调用 `GET /v2/myself` 验证；不把令牌写入 URL 或日志。
3. 成功后生成随机 cookie 值（`traceboard_session`），数据库只存其 SHA-256。payload（PAT、根地址、工作区键、用户、CSRF token）整体用 Fernet 加密后存 `sessions.sealed`。
4. Cookie 设置：`HttpOnly`、`SameSite=Lax`、`Path=/`、`Max-Age=SESSION_TTL_HOURS`；`COOKIE_SECURE=true` 时加 `Secure`。
5. 浏览器只接收 CSRF token、用户显示信息和工作区元数据；**从不接收 PAT**。
6. `POST /api/setup/connect` 是首次配置入口：在普通登录验证之外，再验证项目/工作项类型/产品目录读取，把同一加密 payload 保存到 `shared_workspace.sealed_token` 并生成默认团队（`teams` 表，含独立 `workspace_key`、加密令牌与配置）。之后 `POST /api/teams` 会为每个新团队复制当前 SM 令牌并分配 `team:<id>` 的独立 workspace_key；所有目录、设置、缓存、交付关联、白板与刷新任务都以该 key 隔离。
7. `PUT /api/teams/{team_id}/credential` 可单独替换某个团队的 PAT：使用该团队的 `base_url` 与提交的新令牌验证身份，再验证并刷新它自己的项目/产品目录。事务语义是“先验证、后替换”，所以错误令牌不会覆盖旧令牌；成功后只更新目标 `teams.sealed_token` 与该团队目录缓存。仍为默认团队的旧共享键会同步其 `shared_workspace` 镜像，其他团队凭据不受影响。
8. 团队数据令牌可以缺少 PingCode 的身份读取 scope：更新凭据时只验证数据目录，Scrum Master 身份沿用当前已登录会话，并把新令牌绑定到目标团队。之后普通登录若 `/v2/myself` 返回 403，`login` 会在当前 `base_url` 下查找已绑定该令牌的团队；找到后使用团队中由旧会话保存的所有者身份创建该团队会话。未绑定的数据令牌不获得任何身份，返回明确的 `PINGCODE_IDENTITY_FORBIDDEN`。首次配置仍要求 `/v2/myself` 可读，避免匿名数据令牌抢占平台所有者身份。

### 每次请求

- `current_session` 依赖解析 cookie → 哈希查库 → 检查过期 → 解密 payload。
- `viewer_session` 依赖优先解析 `X-Team-Key`（或 `team` 查询参数）指向的团队并读取该团队令牌；未指定团队时使用有效 Cookie 会话；最后回退到共享工作区令牌，用于只读视图接口。未初始化共享工作区时返回 `401 SESSION_REQUIRED`。
- `manage_session` 依赖在 `current_session` 之后再校验：若存在共享工作区，只有首次配置的 PingCode 用户可写；其他登录用户返回 `403 SCRUM_MASTER_REQUIRED`。
- 所有非 `GET/HEAD/OPTIONS` 的需鉴权请求必须带 `X-CSRF-Token`，与 payload 中 CSRF token 使用常量时间比较。
- 会话失效返回统一 `401`（`SESSION_REQUIRED` / `SESSION_INVALID`）；前端回到角色入口或共享只读视图并保留提示。
- 上游令牌失效映射为 `401 PINGCODE_UNAUTHORIZED`；由于会话中的 PAT 已不可用，前端同样要求重新登录。
- `APP_SECRET_KEY` 未设置时，在数据目录生成 `.session_secret`（尽力设置 0600）并持久化；生产应显式设置环境变量并保护数据目录。
- 会话密钥轮换/重置后，旧会话自动失效，需要重新输入 PAT。

### 响应头

所有响应统一附加：

- `Content-Security-Policy`: `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`
- `X-Content-Type-Options: nosniff`
- `X-Frame-Options: DENY`
- `Referrer-Policy: no-referrer`
- `Permissions-Policy: camera=(), microphone=(), geolocation=()`
- `/api/*` 响应另外加 `Cache-Control: no-store`

前端所有图标来自打包进 JS 的 `lucide-react`；字体用系统字体栈；无外部图片/字体/脚本。SVG 标志与登录页示意图为内联。

## 6. PingCode 客户端

- 请求库：`httpx.AsyncClient`，每次登录 / 目录 / 同步创建并在结束后关闭。
- 基地址规范化：去尾部斜杠；若以 `/v2` 结尾则去掉，客户端自己追加 `/v2/...`；保留私有部署可能存在的路径前缀。
- 仅发送 `Authorization: Bearer <PAT>`、`Accept: application/json` 与普通 User-Agent。
- `get_all(path, params)` 使用 `page_size=100`、`page_index=0,1,...`，读到 `total` 或空页为止；分页最大 1000 页保护，异常结构返回 `PINGCODE_BAD_RESPONSE`。
- 重试：
  - HTTP 429：优先读 `X-RateLimit-Retry-After`（公有云）、`X-PC-Retry-After`（私有部署）、`Retry-After`，等待后重试，最长 60 秒/次，次数由 `PINGCODE_MAX_RETRIES` 控制。
  - 502/503/504 与网络超时：指数退避重试。
  - 401/403：不重试，映射为明确错误码。
- 错误信息不回显 Authorization header 或 PAT；上游业务错误消息截断至 300 字符并附状态码。
- 本版本读取的端点：`/v2/myself`、`/v2/pjm/projects`、`/v2/pjm/workitem/workitem_types`、`/v2/pjm/workitems`、`/v2/pjm/sprints`、`/v2/ship/products`、`/v2/ship/tickets`、`/v2/ship/ideas`、`/v2/relations`（按产品需求 ID 查询 `ticket` 与 `workitem` 两类目标，共 2 次/需求；PingCode 会双向返回同一关联）、`/v1/project/work_items/{id}/relations?relation_type=relate`（当团队 `delivery_mode=relation` 时按特性读取）。工单 ↔ 产品需求、产品需求 ↔ 特性从 `/v2/relations` 归一化为 `principal/target` 记录；特性 → 交付故事的 `relate` 目标归一化到 `workitem_relations`；每个已配置项目的迭代窗口写入 `sprints`。

## 7. 规划引擎（`build_board`）

输入：缓存工作项列表、项目迭代窗口、缓存的产品需求/工单/原生关系（所选产品）、工作项标准关联缓存、本地兼容关联列表、`WorkspaceSettings`（含 `delivery_mode`）、`view`、`period`、时区、当天日期。为兼容旧测试，后端仍接受 `product_id=null` 且父项目工作项充当需求根的模式；界面和演示数据只走 Ship 产品需求模式。

步骤：

1. **构建周期目录**：从全部工作项日期与产品需求 `plan_at` 构造可选季度；从工作项内的迭代引用按起止日聚合 Sprint 窗口并判断 active/upcoming/closed。
2. **解析范围**：季度未显式传 `period` 时使用准备规则 — 当前季度结束日距今天不超过 30 天则默认下一季度（如 2026-12 默认 2027-Q1），否则当前季度；演示会话固定当前季度。Sprint 默认 active → 最近 upcoming → 最近 closed。非法周期/找不到周期分别报 `400 INVALID_PERIOD` / `PERIOD_NOT_FOUND`。
3. **合成产品需求根**：每条 Ship 产品需求转换为与工作项同形的节点（`source_kind:"ship_idea"`，`type_name:"产品需求"`，日期取 `plan_at`）；挂上关联工单的摘要信息 `tickets`。
4. **索引工作项**：按 ID 去重；建立原生子项列表、日期缓存、祖先链缓存、原生后代集合。
5. **角色与原生关联**：使用配置中的研发项目特性类型、交付项目故事/任务类型标记角色；将原生 `idea → workitem` 关系解析为产品需求→特性边（`link_kind:"idea"`）。特性→故事边（`link_kind:"portfolio"`）按 `delivery_mode` 选取：`relation` 使用同步缓存的工作项 `relate` 目标，`parent` 使用跨项目 `parent_id`（特性是父项、故事是子项），`local` 使用 `/api/links` 本地兼容关系；三种都只保留两端存在且角色正确的记录。
6. **构建完整树**：以产品需求为根，追加其原生关联特性；特性追加所选交付关系来源的故事及其原生子树（同一故事可在多个特性下重复）；再沿原生 `parent_id` 展开任务。递归带路径集合防环。
7. **周期纳入**：季度对每个根树按日期相交判断后保留完整树；Sprint 只把 `sprint.id ∈ scope.sprint_ids` 的工作项当作承诺项，并保留通向它们的祖先路径，裁掉非承诺兄弟分支；上下文祖先标记 `context_only=true`、`in_cycle=false`，不参与检查与负荷。
8. **收集节点/边**：从保留树去重得到 `included_ids`、`edge_pairs`、`portfolio_edges`、`idea_feature_edges`；`check_ids` = 季度全部纳入节点 / Sprint 承诺项集合。`children_by_parent` 供拆分闭环使用。
9. **注册问题**：基础工作项/边/追溯问题只对 `check_ids`；`iteration` 类别检查 `check_ids` 中的故事/任务：故事是否未设置迭代或与计划日期所匹配的窗口不一致，任务是否未跟随父故事的期望迭代，以及计划日期没有覆盖它的迭代窗口。问题文案输出期望迭代、所属项目、窗口日期、工作日数与容量。季度再按 `feature→story`、`story→task` 汇总直属子项预估生成 `delivery` 问题与 `rollup`；Sprint 对承诺任务检查窗口（完全在外=错误、晚于结束=提醒）并计算 `sprint_load`（叶子任务、容量与成员状态）。问题带唯一 ID，同一问题只进入扁平列表一次。
10. **渲染树**：每个节点带全局问题 + 该出现位置的边级问题、`context_only`、`rollup`；共享故事在不同特性下携带不同的边级问题。
11. **汇总与分面**：角色计数、接口汇总（含 `delivery`/`iteration`）、人员/项目计数、周期选项；Sprint 附 `sprint_load`（含标准、工作日、容量、成员负荷）。`project` 分面不把产品管理产品当作项目。

输出是完整 JSON（`GET /api/board`），结构见 `docs/API.md`。

### 性能与限制

- 同步阶段全量拉取已配置项目工作项；单个项目数千级工作项通常可接受，但前端树一次性渲染所有行，未做虚拟滚动；万级以上建议后续按周期在服务端细分或增加虚拟列表。
- 关联候选扫描为确定性正则，复杂度与故事文本量线性相关，结果上限 100 条。
- 规划函数是纯 CPU 计算，在同步端点的线程池中执行（普通 `def` 路由），不阻塞异步事件循环。

## 8. 前端结构

| 文件/目录 | 说明 |
| --- | --- |
| `src/App.tsx` | 初始会话恢复、仅 SM 角色入口、团队成员直达路由、SM 会话/活动团队与退出状态、未配置团队强制进入设置页、无活动团队强制进入 `/teams`、错误边界 |
| `src/api.ts` | 同源 fetch 封装、错误标准化、CSRF Header、Blob 导出 |
| `src/types.ts` | 与后端 JSON 对齐的 TypeScript 类型 |
| `src/pages/RoleEntryPage.tsx` | 首页只保留 Scrum Master 入口与团队成员直达说明；Scrum Master 登录后进入团队选择，不提供成员团队选择 |
| `src/pages/SetupPage.tsx` | Scrum Master 首次配置：PAT、API 根地址、只读权限清单与验证结果；说明个人身份权限仅用于识别登录账号，已有团队令牌更新由当前 SM 会话确认 |
| `src/pages/TeamsPage.tsx` | Scrum Master 团队选择/管理：创建多个团队、显示各团队配置摘要与同步状态、进入团队、配置数据源、编辑/删除、复制 `/board/<团队名称>` 成员直达链接 |
| `src/pages/LoginPage.tsx` | 品牌 Hero 与内联追溯示意图（供角色入口和首次配置页复用）；保留旧 PAT 表单组件 |
| `src/pages/BoardPage.tsx` | 追溯检查页：产品需求根树逐层展开到 RND 特性 → 用户故事 → 任务/工作项；季度整体交付 / Sprint 承诺排期、检查筛选（含 `delivery`）、问题负责人快筛与“只看问题项”、Sprint 成员负荷面板、搜索/负责人/项目筛选、树裁剪、周期 URL 同步、CSV、刷新、状态；**团队成员直达** `/board/:teamKey` 先解析团队并用 `X-Team-Key` 读取该团队独立数据，未匹配团队时回退项目编号/名称；显示团队层级条与可复制链接；**无 KPI 卡片** |
| `src/pages/TeamPlanPage.tsx` | `/team` 团队计划：**Plan 默认团队视图**（产品需求→全部 RND 特性→故事→任务默认铺开；需求跨度由 RND 特性最早开始/最晚完成派生；角色色+个人色；顶部成员只看/屏蔽；展示门槛=子项全在季度内且零错误，提醒保留；失败原因卡+跳转 `focus` 追溯分支）；默认周期由 `/api/board` 规则给出（不再在客户端比较当前/下一季度条数），可在周期选择器手动切换；Plan 个人视图与 Sprint 保留成员泳道时间轴 |
| `src/pages/LinksPage.tsx` | 本地手工交付关联（兼容）：已建立关联、智能候选、采用/移除、选择器入口；仅 `delivery_mode=local` 时参与追溯树，入口在数据源设置中 |
| `src/pages/SettingsPage.tsx` | 首次配置/修改：顶部显示当前团队与 API 根地址、切换团队；右侧连接卡可单独验证并更新本团队数据令牌（只要求数据读取权限，提交后重新切换当前团队以刷新会话令牌并绑定该令牌）；选择产品 → 研发项目（特性）→ 交付项目（故事/任务）→ 交付关系来源（04：`relation`/`parent`/`local`）；自动建议、保存并同步；05 规划检查标准（只配置接近满载/超载阈值、拆分预估提醒阈值；工作日与工时显示为按迭代窗口自动计算，不再有每日工时/周工作天数输入） |
| `src/components/AppShell.tsx` | 顶部导航（团队计划（预览）/ 团队 / 追溯检查 / 规划白板 / 数据源）、用户与工作区信息、校验口径面板、移动端换行导航；不再提供独立「交付关联」顶层入口 |
| `src/components/BranchCard.tsx` | 产品需求（含来源工单）/孤儿特性/待关联故事组卡 + 树形表格行；问题行整行红色/暖红着色、行内负责人一键问题筛选、Sprint 上下文标签、特性/故事拆分闭环行 |
| `src/components/NodeInspector.tsx` | 右侧详情：产品需求来源工单、字段、问题解释与追溯关系 |
| `src/components/LinkPicker.tsx` | 双列搜索选择特性与故事 |
| `src/components/SidePanel.tsx` | 无障碍模态侧栏（Esc 关闭、焦点归还、背景滚动锁） |
| `src/styles.css` | 全部设计令牌、响应式断点、组件样式；无外部资源 |

设计选择：

- **筛选在客户端完成**：周期数据已完整加载；筛选只裁剪已返回的树，不重复请求后端，交互即时。
- **检查筛选替代 KPI**：工具栏中的检查筛选（时间/负责人/预估/拆分闭环/追溯，Sprint 无拆分闭环）只用于定位问题；界面不复述 PingCode 已有统计。Sprint 负荷面板是排期检查，不是 PingCode KPI 的复述。
- **规划口径分离**：季度按日期窗口纳入完整追溯链，检查基础问题、迭代设置与拆分闭环（直接子项预估汇总，不设产品目标工时）；Sprint 只纳入承诺项，检查任务窗口与成员负荷。设置只保存在 `WorkspaceSettings` 的阈值（默认 90%、100%、95%）；工作日和容量固定按迭代窗口内的周一至周五 × 8h 自动计算。默认季度由后端准备规则选中，范围包括用户故事/任务和父故事迭代一致性的 `iteration` 检查。
- **问题行整行着色 + 问题负责人快筛**：`PlanNode.issues` 中有 error 的行用强红底、仅 warning 的行用暖红底；有问题的根分组标题同样着色。`BoardPage` 从当前检查类别的受影响节点集合按负责人去重计数，生成“问题负责人”条；点击负责人条或问题行内的负责人按钮会设置负责人筛选并打开“只看问题项”，`predicate` 同时要求节点有 issue；`issues-only-toggle` 可单独关闭问题项限制。
- **团队计划原有成员泳道视图（现为 Plan 个人视图 + Sprint）**：`TeamPlanPage` 复用 `/api/board` 缓存响应，在客户端把工作项展平并按负责人分组。Plan 个人视图：季度按周分列，显示日期与季度相交的工作项（开始/截止日绘制条带）；默认周期由后端按“季度末前 30 天选下一季度”的规则决定（真实团队 2026-12 为 2027 Q1；demo 保持 2026 Q4），可用周期选择器覆盖。Sprint 视图：只取 `sprint.id` 属于该窗口的工作项，按天分列；承诺但日期在窗口外的条目显式显示“日期不在窗口内”。成员聚焦、搜索、“只看问题项”和列出泳道状态为客户端状态，`?view=&period=&person=` 写入地址栏便于分享；不触发新的后端写操作。
- **团队计划 Plan 团队视图（逐条排期总览，2026-12-28）**：仅客户端从季度 board 计算，不改后端规则。`analyzeTeamRoot` 对每条产品需求汇总子项：错误数、季度外子项、RND 特性数、`min(feature.start)`、`max(feature.due)`；`eligible = 无错误 && 无季度外子项 && 至少有特性`（提醒不阻止）。成员色由稳定的成员 ID 哈希 + 无冲突调色板生成；成员筛选状态为 `focusMember` + `hiddenMembers`。`TeamQuarterOverview` 每个需求先渲染一条绿色派生跨度条，再按树序把特性 / 故事 / 任务各渲染成一条独立横条（`barGeometryForItem` 取 start–due 跨度，只有单边日期时退化为最小宽度时间点）。条内渲染「负责人头像 + 编号 + 名称」：新增 `TeamBarAvatar` 子组件，取 `assignee.initials` 与个人色（任务条因整条已是个人色，头像用白底 + 个人色字；未分配灰色“？”），头像同时带负责人 title 与 `team-bar-avatar-<key>` testid；其后文字由 flex + `text-overflow: ellipsis` 按条宽截断。行末 44px 展开列由 `expandedRows` 控制，展开时渲染 `TeamBarDetail` 内嵌面板；需求行末的同一位箭头由 `collapsedGroups` 控制收起整组。时间轴覆盖展示需求的实际跨度（可超出所选季度首尾，如真实 2027 Q1 从 2026-12-14 开始）。成员筛选直接过滤条行（不匹配成员的行不渲染），并在需求行显示被隐藏行数；需求条与派生跨度不变。所有 `.team-bar*` 规则都限定在 `.team-bars-timeline` 容器内，避免与个人视图沿用的 `.team-bar` 标记类冲突。门槛卡压缩为一行原因摘要，跳转 `/board?...&focus=<id>`；`BoardPage` 读取 `focus` 后滚动并添加 `branch-focus-target` 高亮。现有成员泳道为 `planMode=personal` 分支，原 URL/筛选行为不变。
- **折叠状态独立于筛选**：筛选时自动展开匹配路径，清除筛选后恢复用户原来的展开/折叠状态（“展开全部/收起全部”会更新状态）。
- **URL 可分享**：`?view=quarter&period=2026-Q4` 或 `?view=sprint&period=sprint:...`；首次默认周期在响应后通过 `history.replaceState` 写回。
- **无状态管理库**：页面级 `useState/useEffect` + `api` 封装足够，减少离线依赖。
- **共享刷新任务前端（2026-12-28）**：`RefreshSyncProvider` 挂在已认证路由外层，统一轮询 `GET /api/sync/status`（自适应：任务运行中约 1.5s、空闲约 5s；隐藏标签页暂停，聚焦/可见时立即检查），以 `last.id` 去重，首次加载只建立基线。任一任务成功完成后，provider 调用全局 toast、刷新 session，并递增 `dataRevision`；`BoardPage` / `TeamPlanPage` / `LinksPage` 在 revision 变化时静默重读各自数据，保留搜索/筛选/展开等本地状态（不做整页 reload）。`RefreshProgressStrip` 在 `AppShell` 顶部固定显示当前任务的百分比、阶段与发起人；所有页面（包括未发起者）看到同一进度。发起按钮走 `startRefresh()`，SettingsPage 的「保存并同步」走 `startRefreshAndWait()` 以便成功后再跳转；失败时只提示错误、不重载旧数据。
- **规划白板 P0（Excalidraw，2026-12-28）**：新路由 `/whiteboard` 通过 `React.lazy` 懒加载 `WhiteboardPage`，避免 Excalidraw/KaTeX/Mermaid 依赖进入原主包首屏（主 JS 约 331.75 kB gzip 102.54 kB，CSS 约 120.48 kB；白板相关 chunk 与 234 个字体在访问路由时加载）。后端 `whiteboards` 表（每工作区一行：`title/scene_json/version/updated_at/updated_by_*`）和 `GET/PUT /api/whiteboard`：`db.save_whiteboard` 在同一个 `RLock` + SQLite 事务中比较 `base_version`、插入/更新并返回新版本，冲突返回 `None` → `409 WHITEBOARD_VERSION_CONFLICT`；`scene.elements` ≤15000、scene ≤16MB。前端用 `convertToExcalidrawElements` 把看板缓存里的 `PlanNode` 组装成动态高度的原生元素组（背景矩形 + 角色色条 + 编号/角色/标题/负责人/排期 Text；需求卡追加所有直接特性的 `key 标题 · 负责人 · 预估` 行和特性预估合计；故事卡追加递归子任务的同样行、故事预估与子任务合计；特性/任务卡显示预估），`groupIds` 成组，`customData.traceboard` 保存 `{kind:"pingcode-workitem",itemId,key,title,role,htmlUrl}`；背景元素写入 Excalidraw `link=html_url`。**卡片短按**由画布壳层 pointerdown/up 判定（左键、目标为交互 canvas、位移≤6px、≤800ms），读取 `api.getAppState().selectedElementIds` 找到卡片组后用 `window.open(htmlUrl, "_blank", "noopener,noreferrer")` 新标签打开 PingCode；拖动超过阈值不触发，工具栏/属性面板/空白不触发；选中卡片左栏同时提供「在 PingCode 打开 ↗」与「查看工作项详情」（打开现有 `NodeInspector`）。场景自动保存约 1.1s 防抖，标题编辑也纳入保存；`onChange` 只在 `getSceneVersion` 变化时调度，第一次挂载事件作为基线；新增卡片时以 `appState.selectedElementIds` 选中；Scrum 四列模板插入元素数组**前部**作为背景并 `scrollToContent(fitToContent)`；冲突条提供「加载最新（放弃本地）」或显式「覆盖最新版本」。E2E 安全边界：`/whiteboard` 不调用任何远端；Excalidraw 字体用 `window.EXCALIDRAW_ASSET_PATH` 自托管；由于 CSP 禁止内联脚本，`frontend/public/excalidraw-asset-path.js` 作为外部自托管脚本在主模块前加载（设置路径并把 esm.sh 的 FontFace/fetch 回退重写到 `/excalidraw-assets/`）。**P0 是共享保存而非实时协作**（无 room/Socket.IO/光标/广播），也没有写回状态。

## 9. 测试策略

- **纯函数测试**（`tests/test_planning.py`，17 个）：角色、包含关系、共享故事去重、周期纳入闭包、全部追溯缺口、Sprint 分组、演示快照，**季度拆分闭环/阈值**、**Sprint 承诺范围/任务窗口/自动容量**，以及季度准备默认规则和用户故事/任务的迭代设置检查。使用手工最小数据，避免依赖演示样例掩盖逻辑错误。
- **客户端测试**（`tests/test_pingcode_client.py`）：使用 `httpx.MockTransport` 验证 Bearer、路径前缀、分页、429、401/403、错误结构和网络异常，不需要真实令牌。
- **API 测试**（`tests/test_api.py`，24 个）：会话、Cookie、CSRF、目录、设置校验（含自动容量阈值往返、旧手工容量字段被忽略）、同步状态机、刷新作业端点（进度/重用）、关联 CRUD、智能候选、搜索、CSV、退出；并用进程内 `FakePingCodeClient` 走通真实 PAT 登录→目录→设置→同步→关联全流程、迭代窗口同步和默认季度选择。
- **刷新作业单元测试**（`tests/test_refresh_jobs.py`，2 个）：用可控 runner 验证单任务槽合并、进度/发起人、成功结果、失败安全错误与任务槽释放。
- **白板 API 测试**（`tests/test_whiteboard.py`，3 个）：未登录/CSRF 拒绝、空白板、首次保存 v1、共享读取、v2 更新、旧 `base_version` 冲突且不覆盖、非法 scene/空标题 422。**团队与共享工作区测试**（`tests/test_api.py`）：首次配置保存加密令牌与权限校验、保存关系并同步、退出后匿名读取各视图接口、匿名写操作被拒绝、已初始化后需 SM 登录才能更新令牌、非首次配置的登录用户可读但写操作返回 403；SM 创建多个团队、新团队独立空配置/缓存/交付关联、团队内配置并同步、切换活动团队后读回各自数据、名称规范化唯一、编辑/删除团队、匿名用 `X-Team-Key` 读取指定团队、团队列表匿名拒绝；两个团队保存不同交付项目范围与不同本地关联，替换其中一个团队的 PAT 后只对该团队生效，错误 PAT 不覆盖旧凭据，更新接口拒绝匿名与非 Scrum Master；只有项目/产品数据权限的令牌可被当前 SM 绑定并随后登录该团队，未绑定时返回明确的个人身份权限错误；`delivery_mode=relation` 同步并存储 PingCode 标准关联，`parent` 读取跨项目父子关系，旧配置缺字段时按是否存在本地关联自动迁移；迭代接口同步存储到 `sprints`，真实团队默认在准备窗口内选下一季度，季度看板能给出未设置/期望不一致/无匹配窗口三类迭代问题及期望迭代。全套后端共 **67 passed**。
- **浏览器验收**（`tests/run_e2e.mjs`）：独立端口启动真实后端 + `mock_pingcode.py`（返回小分页以实际走分页逻辑），使用 Edge/Chromium 对生产构建做真实交互；检查 console/page error、失败请求与外部请求并保存截图/JSON 报告。模拟上游包含 Ship 产品、工单、产品需求与原生关系端点。
- **浏览器与真实缓存验证（2026-12-28）**：E2E 15/15 覆盖季度拆分闭环、Sprint 承诺范围/成员负荷、标准设置保存后的容量变化、**团队计划 Plan 团队视图门槛卡与个人视图切换**；真实缓存检查覆盖季度交付闭环（Q1 计数 1/1/1/13/3）、Sprint 承诺范围/负荷、**Plan 逐条排期总览（2 个需求组：2 需求条 / 4 特性条 / 8 故事条 / 16 任务条；每条带负责人头像，共 30 个；4 个提醒条；4 条门槛原因；派生跨度；4 个成员 chip；只看/屏蔽；悬停 title、点击详情与行末箭头内嵌详情；跳转定位 `focus` 分支）** 与个人视图（84 项/6 泳道）；截图 28–32 为团队计划证据，不写真实 PingCode。
- **多人刷新队列验证**（`qa/refresh_queue_check.py` + `.mjs`）：独立临时数据目录启动 mock PingCode（800ms 延迟）+ 后端，两个独立浏览器上下文各登录同一 workspace。A 点刷新后 B 看到同一进度条，旧看板与搜索词保留；B 的 `POST /api/sync/jobs` 返回 `reused:true` 同 job id；完成后 A/B 自动请求新 board（`synced_at` 前进）且搜索词仍在，B 收到完成 toast；证据截图 33（进度）、34（完成）。另有 `tests/test_refresh_jobs.py` 与接口测试覆盖合并/失败/任务槽释放。
- **规划白板浏览器验证**（`qa/whiteboard_check.py` + `.mjs`）：启动临时 mock PingCode 与临时后端，浏览器配置真实 PAT 风格的 mock 工作区（mock 给工作项和产品需求注入绝对 `html_url`），Edge 打开 `/whiteboard`；断言 Excalidraw 挂载、侧栏 50 个工作项；添加 `NOVA-101` 后生成 10 个同组元素并自动保存，卡文本含「特性 3 项 · 特性预估合计 48h」及 3 条 `特性key/负责人/预估` 行；添加故事 `ATLAS-302` 后文本含「工时：故事 12h · 子任务合计 12h」及 3 条 `任务key/负责人/预估` 行；断言背景元素 `link` 与 `customData.htmlUrl` 等于 API 的 `html_url`，左栏 anchor href 一致；按 scene/appState 计算卡片屏幕坐标，真实鼠标短按卡片，拦截 `https://open.pingcode.com/**` 为本地 stub 后断言新标签页 URL 以该 `html_url` 开头（随后关闭）；自动选中后详情按钮打开 `NodeInspector`；模板自动保存四列；外部 PUT 模拟另一用户保存后，本页再次编辑触发 409 冲突条并成功加载最新版本、保留本页新卡被丢弃的正确状态；硬刷新后 `NOVA-101`/`ATLAS-302` 仍标记“已在白板”；页面零外部请求（Excalidraw 字体回退被本地 bootstrap 重写），自托管字体探针 200；截图 35（需求/故事展开卡片 + 四列）、36（冲突条 + 左栏 PingCode 打开按钮）。
- **真实环境验收**（`qa/seed_real_env.py`、`qa/configure_real_workspace.py`、`qa/run_real_ui_check.py`、`qa/real_cache_ui_check.py`）：在用户授权的真实 PingCode 租户中，用 Ship 产品「Acme 客户服务云」承载工单→产品需求，用用户创建的 **Acme 研发平台**（RND）承载特性、**Acme 交付平台**（DLV）承载用户故事与任务；创建 6 人团队、11 条工单→需求关联、11 条需求→特性关联与 24 条本地交付关联，然后用 Edge 对真实季度整体交付、Sprint 承诺排期/负荷、详情、关联页、设置与 CSV 导出做只读核对。真实数据故意保留基础问题与本次发现的拆分/排期问题，便于验证检查能力；最新轮使用真实缓存副本，因个人 PAT 会话已退出。
- 自动化单元测试与 `tests/run_e2e.mjs` 不使用真实公司数据；演示数据全部为虚构。真实环境验收只使用用户授权的测试产品与项目；第一轮 scratch 项目已清空并标记“可删除”，详见 ACCEPTANCE。

详细运行方式与最近结果见 [ACCEPTANCE.md](ACCEPTANCE.md)。
