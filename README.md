# Traceboard — PingCode 产品需求到交付的团队计划检查

> 内网部署 · 团队计划检查 · 只读聚合 PingCode 产品管理与项目 · 前后端与离线依赖全部随包交付

Traceboard 把 PingCode 产品管理中的原始工单、产品需求，与研发项目里的特性、交付项目的用户故事和任务连成一条可核对的链路：

**产品管理工单 → 产品需求（Ship idea）→ 研发项目特性 → 交付项目用户故事 → 任务**

它不做另一套“个人工作台”，也不复述 PingCode 已有的工时统计和完成率；它只帮助团队回答两个问题：**季度规划时，任务项有没有问题、拆分是否满足整体交付？Sprint 规划时，承诺项的排期与成员负荷是否合理？**

![Traceboard 团队计划（Jira Timeline 风格）](docs/screenshots/28-real-team-plan.png)

## 为什么需要它

- PingCode 已经提供了工时、覆盖率等统计；但跨模块的“工单 → 产品需求 → 特性 → 用户故事 → 任务”链路仍然分散在产品管理与多个研发项目里。
- PingCode 原生关联可以把**产品需求挂到项目特性**；但**特性 → 交付项目用户故事**受同项目父子关系限制，需要 Traceboard 维护一小层本地交付关联。
- 规划会上常见的问题是：子项日期超出父项、负责人空缺、预估没登记、产品需求没有特性、特性没有故事、故事没有任务。Traceboard 把这些变成可筛选、可导出、可逐项解释的检查结果。

## 核心能力

| 能力 | 说明 |
| --- | --- |
| 团队计划 · Plan 团队视图（默认） | **逐条排期**：每个产品需求下，RND 特性、用户故事、任务各占一条横条；**每条左侧显示负责人头像（成员个人色）**，其后编号与名称超出条宽按省略号截断；行末箭头就地展开负责人、排期、问题与追溯信息；顶部成员 chip 只看/屏蔽；仅展示子项全在季度内且零错误的需求，失败显示一行原因并可跳转定位追溯分支 |
| 团队计划 · 个人视图 / Sprint | Plan 个人视图保留成员泳道 × 周时间轴（成员聚焦写入 URL、搜索、只看问题项、展开/收起）；Sprint 按天展示迭代承诺；只读，不写 PingCode |
| 产品管理接入 | 从 PingCode 产品管理读取产品、工单、产品需求及原生关联；工单→产品需求、产品需求↔特性均使用真实关联 |
| 产品需求 → 特性 | 产品需求作为追溯根节点；通过 PingCode 原生「产品需求 ↔ 工作项」关联挂接研发项目特性 |
| 特性 → 用户故事 | Traceboard 本地维护「研发项目特性 → 交付项目用户故事」交付关联，只写本地 SQLite |
| 用户故事 → 任务 | 读取 PingCode 原生父子关系，支持多层任务 |
| 季度规划 · 整体交付检查 | 按季度纳入完整追溯链；基础任务检查外，**特性 ↔ 故事、故事 ↔ 任务自动汇总直属子项预估**（不设产品目标工时）。子项超出父项=错误；缺预估=无法核算；低于可配置阈值=提醒；特性/故事行内展示“拆分闭环” |
| Sprint 规划 · 排期与负荷 | 只纳入**归属当前 Sprint 的承诺项**，产品需求/特性仅作为追溯上下文；任务完全在 Sprint 窗口外=错误、完成晚于 Sprint 结束=提醒；按叶子任务预估汇总成员负荷（接近满载/超载阈值可配） |
| 规划标准可配置 | 数据源设置中可调每日可用工时、每周工作天数、接近满载/超载阈值、拆分预估低于父项的提醒阈值；仅本地判断标准，不写回 PingCode |
| 多人共用的刷新任务 | 所有登录用户共享同一工作区缓存；刷新是**单任务槽**：重复触发合并到当前任务，不排队第二个同步。任务运行期间旧缓存照常可读，顶部全局进度条显示百分比、阶段与发起人；完成后所有打开的前端收到“数据已刷新”提示并自动重载当前页面数据（不丢筛选）。失败时旧缓存不变并给出错误提示 |
| 规划白板 · P0（Excalidraw） | 新增 `/whiteboard`：自托管、懒加载的 Excalidraw 白板；从 PingCode 看板缓存生成**工作项卡片**（需求/特性/故事/任务，带编号、标题、负责人、排期与角色色）；卡片组可自由拖动/缩放，点击卡片或用侧栏工作项名称查看详情；一键添加「待办 / 进行中 / 评审中 / 已完成」四列 Scrum 模板；场景保存到本服务 SQLite（约 1.1 秒自动保存，`base_version` 乐观并发冲突提示）。**P0 是共享保存，不是实时协作**；不写回 PingCode |
| 基础检查 | 时间合法性、负责人、预估工时、追溯缺口；错误行整行红色、提醒行整行暖红，行内标签与详情抽屉逐条解释 |
| 检查筛选 | 时间冲突、负责人缺失、预估工时缺失、拆分闭环（季度）、追溯缺口；**问题负责人条**与问题行内负责人可一键查看某人的问题项；“只看问题项”可与负责人/项目/关键字筛选叠加；支持工单号、工作项编号、标题、负责人搜索 |
| 交付关联维护 | 手动选择特性/用户故事；确定性“智能候选”扫描故事文本中明确出现的特性编号，人工确认才写入 |
| CSV 导出 | 导出当前周期检查结果，含来源工单、关联方式、逐条问题明细（UTF-8 BOM） |
| 团队化布局 | 顶部导航 + 以追溯链为主体的检查表；无 KPI 统计卡片；390px 移动端无横向溢出 |
| 离线运行 | 前端产物、图标、Python wheels、npm 缓存均在包内；验收断言零外部请求 |

### 已确认的规划口径（2026-12-27）

- **季度规划**不统计产品目标工时；自动按特性汇总直属故事预估、按故事汇总直属任务预估，检查拆分后是否满足父项交付承诺。
- **Sprint 规划**只看归属该 Sprint 的承诺项：任务排期窗口、成员负荷；跨人开发依赖本轮**未实现**。
- **仅只读查询**，不写回 PingCode；认证继续使用**个人令牌**；团队服务凭据/记住此设备不在本轮。
- **团队计划 Plan**新增默认「团队视图」：展示前提为产品需求下所有特性/故事/任务均在所选季度内且没有错误；提醒不阻止展示，不满足的产品需求显示原因并可跳转追溯检查对应分支；现有成员泳道保留为「个人视图」。Sprint 仍为成员泳道。
- 「追溯检查」继续承担季度整体交付与 Sprint 排期/负荷检查；「团队计划」仍是独立入口，默认首页尚未切换。

### 界面预览

| 追溯检查 · 季度整体交付（真实 RND / Acme 交付平台 数据） | 产品需求详情：来源工单与产品需求 |
| --- | --- |
| ![季度整体交付检查](docs/screenshots/21-real-board-q1.png) | ![产品需求详情](docs/screenshots/22-real-idea-inspector.png) |

| Sprint 承诺排期与成员负荷（真实 2027-01 迭代） | 规划检查标准（数据源设置） |
| --- | --- |
| ![Sprint 排期与成员负荷](docs/screenshots/24-real-board-sprint.png) | ![规划检查标准](docs/screenshots/26-real-settings.png) |

| 问题行整行红色 + 按问题负责人快筛 | 按检查类型筛选（红色错误 / 暖红提醒） |
| --- | --- |
| ![问题负责人快筛](docs/screenshots/27-real-owner-filter.png) | ![时间冲突筛选](docs/screenshots/10-schedule-filter.png) |

| 交付关联 | 数据源与映射 |
| --- | --- |
| ![交付关联](docs/screenshots/04-links.png) | ![数据源与映射](docs/screenshots/26-real-settings.png) |

### 团队计划 · Plan 团队视图（默认）+ 个人视图

独立入口 **「团队计划」**（`/team`），未切换默认首页，也未改认证。Plan 现分为「团队视图（默认）｜个人视图」；Sprint 保留成员泳道。

- **团队视图逐条铺开父子排期**：每个产品需求先占一条绿色派生跨度条，其下 RND 特性、用户故事、任务**各占一条横条**，长度按各自排期跨度绘制；层深用颜色与条高区分（需求绿 / 特性青 / 故事蓝 / 任务个人色）。
- **需求跨度由 RND 特性派生**：开始 = 该需求所属 RND 特性最早开始日；完成 = 最晚完成日；没有日期的特性不参与派生并标注“未排期”，不回退使用 Ship 产品需求的旧计划日期。
- **条内显示负责人头像 + 编号与名称**：每条横条最左是圆形负责人头像（`initials` + 成员个人色；任务条因整条已是个人色，头像改用白底 + 个人色文字方便辨认），之后依次是编号与名称，超出条宽自动省略；完整信息看悬停标题与右侧展开面板。成员个人色还用于头像、成员 chip、任务条；有提醒的条带暖色描边，需求行汇总“N 个提醒”。
- **行末箭头就地展开详细信息**：每条行末的箭头展开该工作项的内嵌面板（类型、负责人、排期与天数、状态、预估工时、Sprint、所属父项、错误与提醒全文），并可一键打开详情抽屉或在 PingCode 打开；需求行末的箭头收起/展开该需求下的全部条目。
- **时间轴按展示需求实际跨度展开**：除季度窗口外向前/后延伸到合格需求的最早开始/最晚完成（例如 `ACME-5` 从 2026-12-14 开始，在 2027 Q1 视图也能看全其跨度）。
- **顶部成员筛选**：每个成员 chip 带个人色；“点姓名”只看 TA，“点眼睛”屏蔽/恢复该成员（可组合）；筛选按成员隐藏对应的条行，并在需求行标注“成员筛选已隐藏 N 行”；需求条与派生跨度不变；“全部显示”重置。
- **展示门槛（已确认）**：只有当该产品需求下全部特性/故事/任务都落在所选季度内且**没有错误**时才在团队视图展示；**提醒不阻止展示**。不满足时不展开该需求，而是压缩为一行门槛原因（错误类别/数量、季度外子项清单、未关联 RND 特性、另有提醒数），并提供「去追溯检查」按钮；跳转到 `/board?view=quarter&period=...&focus=<需求id>` 并滚动高亮对应分支。
- **真实 2027 Q1**：`ACME-2`、`ACME-5` 满足条件，各成一个需求组：1 条需求条 + 2 条特性条 + 4 条故事条 + 8 条任务条；每条都带负责人头像（共 30 个），派生跨度分别为 2027-02-01→03-26、2026-12-14→2027-02-26；`ACME-1`、`ACME-3`、`ACME-4`、`ACME-6` 暂不展示并给出一行原因，例如 `ACME-1` 存在 4 个错误并有 1 个子项 `DLV-26` 在季度外。
- **个人视图**：保留原 Jira Timeline 风格成员泳道时间轴（Plan 按周、成员聚焦写入 `?person=`、搜索、“只看问题项”、展开/收起）。
- **Sprint**：成员泳道按天展示当前迭代承诺项；本轮仍保持原逻辑（依赖检查未实现）。
- **只读**：不向 PingCode 写入、不创建测试数据；当前真实 PAT 会话已退出，真实数据以缓存副本只读复验并截图，重新用 PAT 登录后可在 `/team` 查看真实工作区。

| 需求排期总览（真实 2027 Q1，默认） | 暂不展示原因与跳转入口 | 跳转定位到追溯检查分支 |
| --- | --- | --- |
| ![团队视图](docs/screenshots/28-real-team-plan.png) | ![展示门槛原因](docs/screenshots/31-real-team-gate.png) | ![追溯定位](docs/screenshots/32-real-team-trace-focus.png) |

| 个人视图（成员泳道，聚焦苏晴） | Sprint（真实 2027-01 迭代） |
| --- | --- |
| ![个人视图](docs/screenshots/29-real-team-personal.png) | ![团队 Sprint](docs/screenshots/30-real-team-sprint.png) |

## 快速体验

前置：Python 3.11。生产/离线部署**不需要 Node.js**，因为 `frontend/dist` 已构建好。

### 方式 A：Windows 原生（已预置离线 wheels）

```powershell
cd scrum-view
powershell -ExecutionPolicy Bypass -File scripts/setup-offline.ps1
powershell -ExecutionPolicy Bypass -File scripts/run.ps1
```

打开 <http://localhost:18080>。登录页点击 **“进入演示工作区”**。演示工作区每次进入都会重置样例：1 个产品管理产品、8 张工单、4 条产品需求、3 个研发/交付项目、12 条本地交付关联；共 50 个计划节点（4 产品需求、7 特性、12 故事、27 任务），包含全部支持的异常类型。Windows 脚本默认端口 `18080`（`-Port` 可改）；端口被占用时会提示占用进程。

### 方式 B：Linux 原生

```bash
cd scrum-view
bash scripts/setup-offline.sh
APP_SECRET_KEY="$(python3 -c 'import secrets; print(secrets.token_urlsafe(48))')" \
  ALLOW_DEMO=false bash scripts/run.sh
```

需要 Python 3.11（`python3.11`）；URL 为 <http://localhost:8000>。

### 方式 C：Docker 镜像

```bash
docker build -t traceboard:1.0.0 .
docker save traceboard:1.0.0 -o traceboard-1.0.0.tar
# 内网主机
docker load -i traceboard-1.0.0.tar
cp .env.example .env
docker run -d --name traceboard --env-file .env -p 8080:8000 -v traceboard-data:/data traceboard:1.0.0
```

完整说明见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 接入真实 PingCode

1. 在 PingCode 创建 **个人访问令牌（PAT）**。本版本会读取产品管理（`ship`）以及项目（`pjm`）数据，令牌需有相应读取权限。
2. 登录页填写令牌；私有部署可展开 **API 根地址** 填写管理员提供的地址。公有云默认 `https://open.pingcode.com`。
3. 首次登录进入 **数据源与设置**：
   - 选择产品管理中的**产品**：产品需求与来源工单从该产品同步；
   - 选择承载特性的**研发项目**（例如 RND 项目），确认「特性」工作项类型；
   - 勾选一个或多个**交付项目**，确认每个项目「用户故事 / 任务」类型；
   - 点击 **保存并同步**。产品需求与特性的关联直接来自 PingCode 原生关联；交付故事与任务也会一起同步。
4. 在 **交付关联** 中建立/确认「特性 → 用户故事」本地交付关联，之后回到「计划检查」即可看到完整链路。

> 令牌只以 `Authorization: Bearer ...` 由后端发往 PingCode；Traceboard 将其与会话数据加密存储于服务端 SQLite，不写入 localStorage、URL 或日志。

## 校验口径（摘要）

完整规则与边界见 [docs/RULES.md](docs/RULES.md)。

| 分类 | 级别 | 规则 |
| --- | --- | --- |
| 时间 | 错误 | 开始/完成日期缺失；完成早于开始；子项开始早于父项；子项完成晚于父项（产品需求↔特性、特性↔故事、故事↔任务均适用） |
| 负责人 | 错误 | 产品需求、特性、用户故事、任务任一未填写负责人 |
| 预估工时 | 错误 | 工作项 `properties.estimated_workload` 缺失、非数字或 ≤ 0；产品需求没有预估值字段，不参与此检查 |
| 追溯 | 提醒 | 产品需求未关联特性；特性未关联产品需求；特性无关联故事；故事未关联特性；故事未拆解任务 |

- 日期按 `PLAN_TIMEZONE`（默认 `Asia/Shanghai`）自然日比较；同一天视为合法。
- 产品需求日期取 PingCode 产品需求的计划时间 `plan_at.from / to`。
- 工单是来源上下文，不作为可排期工作项参与日期/负责人/预估检查。
- 检查筛选上的数字是当前周期的问题筛选数量，不是 KPI；看板不展示总工时、覆盖率或完整度百分比。
- 有问题的行整行着色（错误强红、提醒暖红），便于在长表中快速定位；问题负责人条和问题行内负责人可一键只看某人的问题项。

## 架构与安全

```text
浏览器（Vite + React 18，静态文件）
        │ 同源 HTTP，HttpOnly 会话 Cookie + CSRF Header
        ▼
FastAPI（Python 3.11）
  ├── PAT 登录 → /v2/myself 校验 → Fernet 加密会话
  ├── httpx 异步客户端 → PingCode Open API v2（分页、429 重试、错误映射）
  ├── SQLite 本地缓存：会话 / 目录 / 产品工单与需求 / 关系 / 项目工作项 / 本地交付关联
  └── 纯函数规划引擎：周期范围 → 追溯树 → 规则检查 → 问题与筛选分面
```

- **运行时只读 PingCode**：应用只发送 `GET` 请求；验收脚本为了构造真实样例会调用写入 API，仅由用户明确授权的 QA 脚本执行。
- 不写回 PingCode；跨项目交付关联与映射只保存在本服务 SQLite。
- 所有状态修改（保存配置、同步、新增/删除关联）都需 CSRF Header。
- 响应带 CSP、`X-Content-Type-Options`、`X-Frame-Options: DENY` 等安全头。
- 一个 API 根地址对应一个工作区；建议单企业独立部署（单租户）。

更详细设计见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 与 [docs/API.md](docs/API.md)。

## 环境变量

复制 [.env.example](.env.example) 为 `.env` 后修改。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `APP_SECRET_KEY` | 自动生成并写入数据目录 | **生产必须显式设置**；用于加密 PAT 会话 |
| `ALLOW_DEMO` | `true`（代码默认）/ `false`（示例 env） | 是否开放演示工作区；生产建议 `false` |
| `PINGCODE_API_BASE_URL` | `https://open.pingcode.com` | 登录页默认 API 根地址；私有部署改成自己的 |
| `COOKIE_SECURE` | `false` | 通过 HTTPS 提供服务时设为 `true` |
| `PLAN_TIMEZONE` | `Asia/Shanghai` | 自然日归属时区（IANA 名称） |
| `SESSION_TTL_HOURS` | `12` | 服务端会话有效期（小时） |
| `SCRUM_VIEW_DATA_DIR` | `<项目>/data` | SQLite 与自动生成的会话密钥目录 |
| `SCRUM_VIEW_FRONTEND_DIST` | `<项目>/frontend/dist` | 已构建的静态前端目录 |
| `CATALOG_CACHE_SECONDS` | `300` | 项目/类型/产品目录缓存秒数 |
| `PINGCODE_TIMEOUT_SECONDS` / `PINGCODE_MAX_RETRIES` | `30` / `4` | 上游超时与重试次数 |

## 离线依赖

全部直接依赖与完整清单见 [docs/DEPENDENCIES.md](docs/DEPENDENCIES.md)。

- Python 运行时锁：`backend/requirements.lock`（22 个包）；开发锁：`backend/requirements-dev.lock`（27 个包）。
- 离线 wheelhouse：`vendor/wheels-win`（Windows amd64 / CPython 3.11）与 `vendor/wheels-linux`（manylinux x86_64 / CPython 3.11）。
- 预置 npm 缓存：源码树中 `vendor/npm-cache`；发布 zip 中 `vendor/npm-cache.tar.gz`（避免 Windows 自带解压工具遇到长路径问题）。重装前端：`tar -xzf vendor/npm-cache.tar.gz -C vendor` 后 `cd frontend && npm ci --offline --cache ../vendor/npm-cache`。
- 预构建前端：`frontend/dist`（生产无需 Node.js）。
- 交付目录上一级提供离线发布包 `traceboard-1.0.0-offline.zip`（及 `.sha256`），解压后可按 Windows 脚本离线安装/启动。

## 测试与验收

```powershell
# 后端测试
cd backend
.venv\Scripts\python.exe -m pytest -q

# 前端类型检查与生产构建
cd ..\frontend
npm run typecheck
npm run build

# 真实浏览器验收（临时后端 + 模拟 PingCode Open API；不触碰真实环境）
cd ..
node tests/run_e2e.mjs
```

本机验收结果（2026-12-28）：**56 个后端测试通过；15 个浏览器验收步骤通过（20 张截图）；多人刷新队列双浏览器检查通过；规划白板 P0 浏览器检查通过**。浏览器步骤覆盖：季度整体交付检查（拆分闭环类别、特性/故事汇总行、问题行红色/负责人快筛）、Sprint 承诺排期（成员负荷、窗口检查、追溯上下文）、**团队计划 Plan 团队视图（展示门槛卡/原因、逐条排期总览、条内负责人头像、团队视图与个人视图切换）/ 个人视图成员聚焦 / Sprint 成员泳道**、产品需求与来源工单、检查筛选/负责人筛选/全文搜索（含工单号）、工作项与产品需求抽屉、CSV 导出、交付关联智能候选/手动新建/移除、设置保存并重同步（含规划标准 7.5h / 85% / 110% / 90% 保存后 Sprint 容量变 75h）、登出；**真实 PAT 登录 → 首次配置 → 分页同步 → 空关联候选 → 采用/移除**；390px 移动端无横向溢出；无外部请求、无 console 错误、无失败请求。

**多人刷新验证**（`qa/refresh_queue_check.py` → `qa/refresh_queue_check.mjs`）：mock 上游加 800ms 延迟后，A/B 两个独立浏览器会话同看真实 mock 工作区看板；A 点「刷新数据」后 B 在 1.2s 轮询内看到同一任务进度（截图 33），B 的旧看板数据与搜索词仍保留；期间 B 再次 `POST /api/sync/jobs` 返回 `reused: true` 且同一个 job id；完成后 A/B 各自自动请求 `/api/board` 且 `synced_at` 前进、搜索词 `NOVA` 保留，B 弹出“数据已刷新…所有页面已更新”toast（截图 34）。详见 `docs/ACCEPTANCE.md` 第 11 节。

### 真实 PingCode 环境验收（2026-12-26）

通过当前登录会话中的真实 PAT 直接连接 `https://open.pingcode.com`，使用用户创建的 **Acme 研发平台**（`RND`）与 **Acme 交付平台**（`DLV`）项目，并创建产品管理产品 **Acme 客户服务云**（`ACME`）作为需求来源。真实数据完全按「工单 → 产品需求 → 研发项目特性 → 交付项目用户故事 → 任务」组织，覆盖完整团队：

- **产品管理**：14 张工单（其中 11 张已转产品需求），6 条产品需求（`ACME-1`…`ACME-6`），4 家客户（星河零售、远山制造、青禾电商、云帆物流）。
- **Acme 研发平台**（`RND`）：12 个特性（`RND-1`…`RND-12`）；其中 `RND-12 开放平台 Webhook 事件订阅` 故意未关联产品需求，用于验证追溯提醒。
- **Acme 交付平台**（`DLV`）：25 个用户故事（`DLV-1`…`DLV-25`）、48 个任务（`DLV-26`…`DLV-73`）；`DLV-25 帮助中心改版视觉走查` 故意未关联特性。
- **交付关联**：24 条本地「RND 特性 → DLV 用户故事」关联；产品管理与项目之间使用 PingCode 原生关联。
- **团队**：林知夏（产品负责人）、周予安（研发负责人）、陈墨（前端）、苏晴（后端）、何川（测试）、唐可（设计）分布在产品需求、特性、故事、任务上；不再由单一用户承担。
- **周期**：2026 Q4（当前季度，默认）显示 3 条进行中的产品需求、47 个节点；2027 Q1 显示全部 6 条产品需求 + 2 个待补链分支、91 个节点；Sprint `2027-01-04 ~ 2027-01-15` 只显示 25 个承诺项 + 8 个追溯上下文节点（33 个节点，对齐 1 个交付项目）。

真实检查结果（2027 Q1）：**8 个错误、11 个提醒**。原有基础检查：

- `DLV-4 邮件渠道工单导入与去重` 完成日 2027-03-05 晚于父特性 `RND-2 网页在线会话与邮件渠道统一接入` 的 2027-02-26（时间错误）；
- `DLV-34 同一发件人重复邮件合并` 未登记预估工时（预估错误）；
- `DLV-50 升级通知与主管工作台联动验证` 未填写负责人（负责人错误）；
- `DLV-5 客服工作台无障碍适配` 未拆解任务、`RND-12` 未关联产品需求、`DLV-25` 未关联特性（提醒）。

本轮新增的季度整体交付检查还发现 **5 个拆分超估错误、8 个拆分不足提醒**，例如：`DLV-2` 故事预估 18h、任务合计 20h（超出 2h）；特性 `RND-2` 40h / 故事合计 44h、`RND-7` 36h / 40h、`RND-10` 24h / 28h、`RND-11` 28h / 32h；`RND-1` 36h / 34h（94.4%，低于 95% 提醒阈值）、`DLV-3`、`DLV-16` 等 18h / 20h 为提醒；`DLV-4` 因任务 `DLV-34` 缺预估显示“无法核算”。

真实 Sprint 检查（`Sprint 2027-01`）：25 个承诺项（8 故事 + 17 任务），任务窗口检查发现 **3 个错误、9 个提醒**：`DLV-26`、`DLV-46`、`DLV-58` 完全在 Sprint 窗口外；`DLV-30`、`DLV-32`、`DLV-43`、`DLV-44`、`DLV-45`、`DLV-56`、`DLV-57`、`DLV-59`、`DLV-60` 完成日晚于 Sprint 结束日。按叶子任务汇总的成员负荷：苏晴 78h / 80h（97.5%，接近满载）、陈墨 54h / 80h（67.5%）、周予安 8h / 80h（10%）；默认标准为 10 个工作日 × 8h，可在设置中调整。

真实环境浏览器只读验证覆盖 2026 Q4 / 2027 Q1 季度整体交付、Sprint 承诺排期与成员负荷、**团队计划 Plan 团队视图（2 个需求分组：2 条需求条 / 4 条特性条 / 8 条故事条 / 16 条任务条；每条带负责人头像，共 30 个；4 个提醒标记；4 条门槛原因；派生跨度、个人色、只看/屏蔽、悬停标题与点击详情、行末箭头内嵌详情、跳转定位）/ 个人视图成员泳道 / Sprint 成员泳道**、产品需求详情、任务问题详情、交付关联、设置页（规划标准）、CSV 导出、问题行红色渲染与问题负责人快筛，全部通过，零外部请求、零 console 错误。注：用户把当前登录会话切换为演示后，本轮真实复验使用真实缓存副本的临时只读 QA 会话完成（不调用上游、不改动实时数据）；此前真实 PAT 登录、同步和关联写入均已实际验证。

![2027 Q1 真实数据季度整体交付检查](docs/screenshots/21-real-board-q1.png)

验收脚本：`qa/seed_real_env.py`（构建真实数据）、`qa/configure_real_workspace.py`（配置并同步真实工作区）、`qa/run_real_ui_check.py`（真实 PAT 会话只读验证）、`qa/real_cache_ui_check.py`（真实缓存副本只读验证）与 `qa/real_ui_check.mjs`；证据见 [docs/ACCEPTANCE.md](docs/ACCEPTANCE.md)、`qa/real-board-q1.csv`。团队计划已用真实缓存副本生成 `28-real-team-plan.png`（团队视图）、`29-real-team-personal.png`（个人视图）、`30-real-team-sprint.png`（Sprint）、`31-real-team-gate.png`（门槛原因）、`32-real-team-trace-focus.png`（追溯定位）五张截图。

> 说明：第一轮创建后被替换的两个 scratch 项目无法通过 PingCode Open API 删除，已清空并改名为 **Traceboard 旧验收项目（可删除）**（`TBOLDPLAN`）与 **Traceboard 旧验收交付（可删除）**（`TBOLDDEL`），可在 PingCode 界面手动删除。当前工作区只选择 `RND` 与 `DLV`。

### 多人查看时的刷新任务队列（2026-12-28）

- 任一登录用户点「刷新数据」（团队计划 / 追溯检查）或设置页「立即同步」都会创建一个共享刷新任务；如果已有任务在运行，重复请求直接合并，**不会生成第二个任务**。`POST /api/sync` 保留为同步等待同一单任务的兼容接口。
- 任务运行期间，后端只做远程读取与内存整理，**不删除/覆盖用户正在看的旧缓存**；全部远程数据取回后，工作项、产品需求/工单/关系与同步元数据在一次 SQLite 事务中原子发布。失败则事务不提交、旧缓存原样保留。
- 所有登录中的页面通过轻量轮询 `GET /api/sync/status`（约 1.2 秒；标签页隐藏时暂停，重新可见/聚焦时立即检查）看到同一进度：顶部进度条显示百分比、阶段（如“正在同步产品需求、来源工单与关联”）和发起人。进度在全部页面可见，不仅发起者可见。
- 任务成功完成后，所有打开的页面都会收到全局 toast「数据已刷新…所有页面已更新」，当前页自动重新读取数据（看板/团队计划/关联页），**保留搜索、筛选、展开等本地状态**；不会做整页强制 reload。任务失败时所有页面收到错误提示，不自动刷新旧数据。
- 这是**单进程内任务槽**：当前部署脚本只启动一个 Uvicorn worker；如果改成多 worker/多实例，需要把任务状态与通知改为共享存储（Redis/DB + 队列），否则不同 worker 看到的状态会不一致。
- 按用户确认，**暂不加角色权限**：任何已登录用户仍可触发刷新和保存配置；本刷新机制解决刷新并发与全员感知，不等同于数据权限隔离。

![B 页面查看同一刷新任务进度（A 发起）](docs/screenshots/33-refresh-progress.png)

![刷新完成后所有页面收到提示并自动更新](docs/screenshots/34-refresh-completed.png)

### 规划白板 P0（Excalidraw · 2026-12-28）

顶部导航新增「规划白板」`/whiteboard`。它只负责把现有的 PingCode 看板缓存**摆成一张可协作编辑的 Scrum 规划图**，不会改 PingCode 里的任何内容。

- **自托管 Excalidraw 0.18.1**（MIT）：通过 `@excalidraw/excalidraw` React 组件嵌入；路由懒加载，不影响 `/board`、`/team` 首屏。
- **字体自托管**：`node_modules/@excalidraw/excalidraw/dist/prod/fonts` 的 234 个字体文件复制到 `frontend/public/excalidraw-assets/fonts`，随 `frontend/dist` 由同一后端托管；`public/excalidraw-asset-path.js` 在 `<head>` 中先于主模块加载（CSP `script-src 'self'` 禁止内联脚本），设置 `window.EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/"`，并把 Excalidraw 的 esm.sh 字体回退 URL 重写为同一本地路径。**浏览器验收确认零外部请求、零外部字体加载**。
- **PingCode 卡片内容（按角色展开）**：左侧栏读取当前季度看板缓存（可切换季度、按角色/搜索筛选）；点「添加卡片」生成 Excalidraw 原生元素组，尺寸随内容增长。**需求卡片**除负责人/排期外，直接列出所有关联特性行（`特性key 标题 · 特性负责人 · 预估工时`）和「特性 N 项 · 特性预估合计 Xh（缺预估标注）」；**用户故事卡片**直接列出所有子任务行（`任务key 标题 · 负责人 · 预估工时`），并显示「工时：故事 Xh · 子任务合计 Yh（缺预估数）」；特性/任务卡片也显示各自预估工时。卡片是添加时的看板缓存快照，不随 PingCode 变化自动改写；不写回 PingCode。
- **点击跳转 PingCode**：真实/模拟数据带有效 `html_url` 的工作项，卡片背景元素写入 Excalidraw `link`，卡片组 `customData.traceboard = { kind:"pingcode-workitem", itemId,key,title,role,htmlUrl }`；**在卡片上短按单击（位移 ≤6px、≤800ms，非拖动）会在新标签打开对应 PingCode 工作项**。拖动仍只移动卡片；工具栏/空白处点击不会触发。选中卡片后左栏提供「**在 PingCode 打开 ↗**」链接和「查看工作项详情」；侧栏工作项名称也打开现有 `NodeInspector`。演示数据不含有效绝对 PingCode URL，因此演示卡片不显示/触发外部跳转。
- **查看详情**：添加卡片后自动选中，左侧出现「已选卡片」面板；点击卡片也可选中（同时短按会打开 PingCode，如上）；`NodeInspector` 里也可打开 PingCode。
- **Scrum 模板**：一键添加「待办 / 进行中 / 评审中 / 已完成」四列背景板，列在卡片下层；卡片默认放入可视区域，用户可自由拖入列中（列位置只是白板本地状态，不映射 PingCode 状态）。
- **持久化与并发**：白板场景（Excalidraw elements/appState/files）保存到本服务 SQLite `whiteboards` 表，每个工作区一张共享白板；编辑约 1.1 秒防抖自动保存，也可手动保存；`base_version` 乐观并发。若其他用户已先保存，本页暂停自动保存并显示冲突条，可「加载最新版本（放弃本地更改）」或显式「用我的内容覆盖最新版本」；不静默覆盖。
- **P0 明确边界**：这是**共享保存**，不是 Miro 那种实时同时编辑；没有 Excalidraw room、Socket.IO、光标/在线成员、操作广播；其他用户需点「重新加载」或刷新页面才能看到新版本。没有多白板列表，每工作区只有一张；没有写回 PingCode 状态的卡片拖拽；没有权限隔离（所有已登录用户可编辑），与当前工作区权限模型一致。

![规划白板 P0：PingCode 工作项卡片 + Scrum 四列模板](docs/screenshots/35-whiteboard.png)

![规划白板冲突：其他用户已保存时提示，不静默覆盖](docs/screenshots/36-whiteboard-conflict.png)

## 目录结构

```text
scrum-view/
├─ backend/
│  ├─ app/                   FastAPI 应用（config/db/security/pingcode/planning/demo_data/main）
│  ├─ tests/                 pytest 单元/接口测试 + mock PingCode 服务
│  ├─ requirements*.txt/.lock
│  └─ .venv/                 本机运行环境（不随发布包交付）
├─ frontend/
│  ├─ src/                   React + TypeScript 源码（团队计划检查布局）
│  ├─ public/                本地 favicon
│  ├─ dist/                  已构建的前端（生产直接使用）
│  ├─ package.json / package-lock.json
│  └─ node_modules/          本机开发依赖
├─ vendor/                   离线 wheels、npm 缓存及其 tar.gz 归档
├─ scripts/                  离线安装、运行、开发、发布脚本
├─ deploy/                   Nginx 与 systemd 示例
├─ docs/                     架构、规则、API、部署、依赖、验收、截图
├─ tests/run_e2e.mjs         浏览器验收脚本（模拟上游）
├─ qa/                       真实验收脚本、环境清单、报告与导出样例
├─ Dockerfile / Dockerfile.offline / docker-compose.yml
├─ .env.example
└─ README.md
```

## 明确的边界与设计决定

- **运行时只读 PingCode**：Traceboard 应用只读；真实样例由 QA 脚本在用户授权下创建/修改，不在日常使用中写回。
- **产品需求来自产品管理（Ship）**：根节点是所选产品的产品需求，工单是来源上下文；不再把父项目的「史诗/需求」工作项当作产品需求。后端保留旧模式兼容字段，但当前界面只走产品管理流程。
- **只在本地维护特性 → 用户故事**：工单↔产品需求、产品需求↔特性使用 PingCode 原生关联；跨项目交付关联只存本服务 SQLite，可失效提示与手动清理。
- **两个规划场景**：季度与 Sprint 共用同一套检查引擎；Sprint 按迭代起止日期对齐。
- **不做后台定时同步**：首次配置、保存设置、手动“刷新数据”时同步；看板读本地缓存，避免触发 API 限流。多人同时点刷新会合并成同一任务（单任务槽），不是多次同步。
- **规划白板 P0 不是实时协作**：`/whiteboard` 提供 Excalidraw 画布 + PingCode 卡片 + 共享持久化 + 版本冲突保护；真正的实时多人编辑（room/光标/增量同步）留待 P1；也不写回 PingCode。
- **智能候选不是 AI**：只识别故事标题/描述中完整出现的特性编号，必须人工确认才落库。
- **单体单租户**：一个 Traceboard 实例对应一个 `PINGCODE_API_BASE_URL`。
- **不内置账号体系/RBAC**：访问控制依赖部署网络与 PingCode 令牌权限；公司 SSO 可在反向代理层扩展。

## 文档索引

- [架构与数据流](docs/ARCHITECTURE.md)
- [校验规则与边界](docs/RULES.md)
- [服务端 API 与 PingCode 接口清单](docs/API.md)
- [离线与容器部署](docs/DEPLOYMENT.md)
- [依赖清单](docs/DEPENDENCIES.md)
- [测试与验收证据](docs/ACCEPTANCE.md)
