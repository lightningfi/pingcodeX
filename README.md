# Traceboard

> 基于 PingCode Open API 的团队计划检查与规划白板 —— 把「工单 → 产品需求 → 研发特性 → 用户故事 → 任务」连成一条可核对的链路

Traceboard 面向采用 PingCode 的 Scrum 团队。它以**只读**方式聚合 PingCode 产品管理与研发项目的数据，集中回答两个规划问题：

- **季度规划**：工作项有没有问题？拆分是否满足整体交付承诺？
- **Sprint 规划**：承诺项的排期与成员负荷是否合理？

它不复述 PingCode 已有的工时统计与完成率，也不做另一套个人工作台；只把跨模块、跨项目的追溯链和计划冲突摆到一张可筛选、可逐项解释、可导出的检查表上。

![Traceboard 追溯检查 · 季度整体交付](docs/screenshots/01-board-quarter.png)

## 业务背景

- **链路分散**：工单、产品需求在「产品管理」，特性、故事、任务分布在多个研发/交付项目，PingCode 自带的统计视图看不到端到端的交付链。
- **规划会缺证据**：子项日期超出父项、负责人空缺、预估未登记、需求未关联特性、特性没有故事、故事未拆任务、迭代未设置——目前只能靠人工逐条核对。
- **拆分是否兑现承诺**：特性、故事需要按直属子项汇总预估工时，超估、低估、缺预估都要在季度规划会前看清。
- **Sprint 承诺**：任务是否落在迭代窗口内、成员的预估工时负荷是否接近或超出容量。
- **讨论与留痕**：规划会需要一个能把工作项摆成卡片的共享白板，而不是另一套需要手工维护的数据。

## 核心功能

| 模块 | 能力 |
| --- | --- |
| 追溯检查 · 季度整体交付 | 以产品需求为根，逐层展示「产品需求 → 特性 → 用户故事 → 任务」；覆盖时间、负责人、预估工时、拆分闭环、迭代设置、追溯缺口六类检查；错误行整行红色、提醒行暖红，详情抽屉逐条解释原因；支持按检查类别、问题负责人、项目与关键字筛选，以及 CSV 导出；附「成员工时汇总」面板（只算叶子任务，季度工作日 × 8h − 个人请假 = 个人容量，沿用接近/超载阈值） |
| 追溯检查 · Sprint 规划 | 只看归属当前 Sprint 的承诺项（需求/特性仅作追溯上下文）：任务是否在迭代窗口内、完成日是否晚于 Sprint 结束、按叶子任务汇总的成员工时；Sprint 视图中可直接编辑每名成员的请假工时（仅团队创建者），个人容量 = 迭代工作日 × 8h − 请假 |
| 团队计划 · 团队视图 | 每个产品需求下，特性 / 故事 / 任务各占一条横向排期条，条内显示负责人头像与编号、名称（超宽省略），行末箭头就地展开排期、状态、预估与问题详情；支持成员只看/屏蔽；不满足展示门槛的需求压缩为一行原因并可跳转定位追溯分支 |
| 团队计划 · 个人视图 / Sprint | 成员泳道 × 周时间轴（Plan）/ 按天（Sprint），支持成员聚焦、搜索、只看问题项、展开收起 |
| 规划白板 | 自托管 Excalidraw：按季度共享的团队白板（全员可见可编辑，含匿名成员）+ 每人可建的「我的白板」（默认私有、可共享、可重命名/删除），默认进入当前季度白板；从看板缓存生成版式化工作项卡片（编号徽章、负责人头像、排期、圆点指标/子项行），同一工作项可重复添加；只有点击卡片内「在 PingCode 打开 ↗」区域才跳转，整卡单击只选中；WebSocket 多人在线实时同步 + 在线成员；SQLite 持久化（版本 CAS 乐观锁）并可导出 PNG / `.excalidraw` |
| 多团队隔离与权限 | 一个部署内可建多个团队，每个登录的 Scrum Master 可创建并管理**自己创建的团队**（配置、令牌、刷新、本地关联、请假工时仅创建者可用；其他成员只读）；每团队独立的令牌、项目、规划标准、交付关系来源、缓存、季度白板与团队 Logo（可上传，未上传按团队名生成）；创建者可设定团队**当前季度 / 当前迭代**，其他用户只能查看该周期 |
| 账号登录与用户 | 新增 `users` / `team_members` 用户体系：管理操作使用**账号登录**——支持 **LDAP / AD（LDAPS 或 StartTLS，域账号自动建用户、可选限定 AD 组）** 与**本地应急管理员**（`admin`，初始密码写入 `data/admin-initial-password.txt` 或由 `TRACEBOARD_ADMIN_PASSWORD` 指定）；每个登录用户可创建并管理自己创建的团队（**账号建团队必须绑定该团队的 PingCode 令牌**，创建时校验并留档有效期与已确认权限），平台管理员可管理全部团队；PingCode 个人访问令牌登录保留为兼容入口。**团队成员仍无需登录**，直接打开分享的团队计划（`/team/<团队名>`）与追溯检查（`/board/<团队名>`）只读链接；规划白板仅登录用户可用 |
| 角色入口 | 首页提供「账号登录（LDAP / 本地管理员）」与「Scrum Master（PingCode 令牌）」两个管理入口；团队成员直接打开团队链接；局域网内多用户可用 `http://<主机IP>:<端口>` 访问，成员链接自动给出局域网地址 |
| 数据接入 | 从 PingCode 产品管理读取产品、工单、产品需求；产品需求 ↔ 特性用原生关联；特性 → 故事按团队选择「标准关联」「子工作项父子关系」或「本地手工关联」；故事 → 任务读取原生父子关系 |
| 刷新与缓存 | 只读 PingCode + 本地 SQLite 缓存；多人共用一个刷新任务（重复触发合并为同一任务），所有打开页面共享进度条与完成提示，期间旧缓存可读、不中断 |
| 安全 | 不写回 PingCode；写操作要求登录会话（HttpOnly Cookie + CSRF Header）；管理写操作按团队成员角色（owner/admin）或平台管理员校验；匿名访客只读（规划白板可协作编辑）；个人密码仅保存 scrypt 哈希；PingCode 令牌加密存储；响应带 CSP 等安全头 |
| 离线运行 | 前端产物、图标、Excalidraw 字体、Python wheels、npm 缓存均可随包交付，生产运行不需要 Node.js 与公网 |

## 界面预览

| 团队计划 · 团队视图（展示门槛） | 团队计划 · 个人视图（成员泳道） |
| --- | --- |
| ![团队视图](docs/screenshots/15-team-plan.png) | ![个人视图](docs/screenshots/17-team-plan-personal.png) |

| Sprint 承诺排期与成员负荷 | 规划白板（Excalidraw） |
| --- | --- |
| ![Sprint 规划](docs/screenshots/02-board-sprint.png) | ![规划白板](docs/screenshots/35-whiteboard.png) |

## 技术栈

| 层 | 选型 |
| --- | --- |
| 前端 | React 18 · TypeScript 5 · Vite 5 · React Router 6 · lucide-react；规划白板使用 `@excalidraw/excalidraw` 0.18（MIT，字体自托管、路由懒加载），实时协作走 WebSocket |
| 后端 | Python 3.11 · FastAPI（HTTP + WebSocket）· Uvicorn；httpx 异步客户端访问 PingCode Open API v2（分页、429 重试、错误映射）；cryptography（Fernet 加密会话与令牌） |
| 存储 | 单文件 SQLite：会话、团队（含归属与 Logo）、目录、迭代、产品工单/需求、原生关联、工作项、本地关联、请假工时、团队当前周期、白板文档（季度/个人） |
| 部署与交付 | 前端构建产物由 FastAPI 直接托管（无独立 Node 运行时）；Windows 一键脚本（`vendor/wheels-win` 离线安装）、Linux 脚本、Docker 多阶段 / 离线镜像、Nginx + systemd 示例 |
| 测试与质量 | 后端 pytest（API、规划规则引擎、安全、刷新队列、白板）；前端 `tsc --noEmit` + Vite 构建；浏览器端到端脚本（Edge headless，模拟 PingCode 上游） |

```text
浏览器（React SPA，FastAPI 托管）
   │ 匿名访客：同源只读 API ｜ Scrum Master：HttpOnly 会话 Cookie + CSRF Header
   ▼
FastAPI（Python 3.11）
   ├─ 规划引擎：周期范围 → 追溯树 → 规则检查 → 问题与筛选分面
   ├─ 同步与刷新任务：单任务槽，一次 SQLite 事务原子发布
   └─ httpx → PingCode Open API v2（只读 GET）
```

## 快速开始

- **Windows**：双击 `start-traceboard.bat`（或执行 `powershell -ExecutionPolicy Bypass -File scripts\one-click.ps1`），默认地址 <http://localhost:18080>。
- **Linux**：`bash scripts/setup-offline.sh`，设置 `APP_SECRET_KEY` 后 `bash scripts/run.sh`（默认 <http://localhost:8000>）。
- **Docker**：`docker build -t traceboard:1.0.0 .` 后运行镜像；离线场景可使用 `Dockerfile.offline`。
- **从源码运行前端**：`cd frontend && npm ci && npm run build`（`frontend/dist` 为构建产物，不入库）。
- **首次使用**：由 Scrum Master 登录并填写 PingCode 个人访问令牌（PAT）完成配置；也可点击「进入演示工作区」查看样例数据。

部署方式、环境变量与离线包说明见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。

## 文档

- [业务需求梳理](docs/REQUIREMENTS.md)
- [架构与数据流](docs/ARCHITECTURE.md)
- [校验规则与边界](docs/RULES.md)
- [服务端 API 与 PingCode 接口清单](docs/API.md)
- [离线与容器部署](docs/DEPLOYMENT.md)
- [依赖清单](docs/DEPENDENCIES.md)
- [测试与验收证据](docs/ACCEPTANCE.md)

## 许可

[MIT](LICENSE) © 2027 lightningfi
