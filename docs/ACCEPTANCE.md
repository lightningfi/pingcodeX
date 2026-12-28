# 测试与验收记录

验收日期：2026-12-26 初始验收；**2026-12-27 规划口径迭代**（Asia/Shanghai）  
环境：Windows x64；Python 3.11.0；Node 18.15.0 / npm 9.5.0；Microsoft Edge（Playwright `playwright-core` 1.49.1，headless）。

> 2026-12-27 更新：新增季度「整体交付 / 拆分闭环」与 Sprint「只查承诺项、任务窗口与成员负荷」规则，并开放规划标准配置。本页顶部结果与新增第 9 节为当前有效验收；第 2–8 节保留 2026-12-26 基线明细，其中旧问题计数与旧 Sprint 全链视图已被本轮取代。

## 1. 自动化测试结果

| 层级 | 命令 / 对象 | 结果 |
| --- | --- | --- |
| 后端测试 | `cd backend && .venv\Scripts\python.exe -m pytest -q` | **50 passed**（test_api 15、test_pingcode_client 9、test_planning 14、test_security 12） |
| 前端类型检查 | `cd frontend && npm run typecheck` | **通过（0 诊断）** |
| 前端生产构建 | `cd frontend && npm run build` | **通过**；Vite 5.4.21；JS 约 321 kB（gzip 约 99 kB），CSS 约 104 kB（gzip 约 19 kB） |
| 浏览器验收 | `node tests/run_e2e.mjs` | **15 / 15 步骤通过**；截图 20 张；无外部请求 / console 错误 / 页面错误 / 失败请求 |
| 真实环境只读验收 | `qa/real_cache_ui_check.py`（真实缓存副本；实时 PAT 会话已退出） | **通过**；Q4 / Q1 季度整体交付、Sprint 承诺排期与成员负荷、团队计划 Plan **紧凑需求排期总览**（2 需求行：2 需求条/4 特性条/8 故事点/16 任务点/4 提醒标记；4 条门槛原因；派生跨度；成员只看/屏蔽；悬停标题与点击详情；跳转定位）、个人视图、Sprint、产品需求详情 / 任务问题 / 关联 / 设置 / CSV / 问题行红色背景 / 问题负责人快筛；无外部请求、无 console 错误 |
| CSV 导出（演示） | 浏览器下载按钮 + 文件字节检查 | **通过**；UTF-8 BOM、列头含“来源工单”、样例行含来源工单/问题明细 |
| CSV 导出（真实） | 浏览器下载并保存 `qa/real-board-q1.csv` | **通过**；含真实工单 `ACME-T1`、RND/DLV 编号、团队负责人与关联方式 |
| 离线 Python 安装 | 最终发布 zip 解压至 `qa/.release-check`（179 个文件）→ `scripts/setup-offline.ps1` 全新 venv 离线安装 | **通过**；22 个运行时包从 `vendor/wheels-win` 安装，`pip check` 无损坏依赖 |
| 离线 npm 安装 | `npm ci --offline --cache ../vendor/npm-cache` | 依赖未变；上一轮已验证通过 |
| 离线发布 zip | 最终 `traceboard-1.0.0-offline.zip` 解压 → 新 venv `setup-offline.ps1` → `run.ps1 -Port 8795` → Edge 演示登录 | **通过**；看板 6 组 / 47 树行 / 检查 8/4/2/6/6 / 6 张来源工单 / 产品需求抽屉；团队计划默认团队视图显示门槛卡（`teamViewGate=true`）；切个人视图成员泳道存在（`personalTimeline=true`）；Sprint 成员负荷 `80h / 人`；零 console 错误、零外部请求；见第 10.4 节 |

机器可读报告：[qa/e2e-report.json](../qa/e2e-report.json)；真实看板导出：[qa/real-board-q1.csv](../qa/real-board-q1.csv)；演示导出样例：[qa/traceboard-export-sample.csv](../qa/traceboard-export-sample.csv)。

### 后端 47 个测试分布

- `tests/test_security.py`：URL 规范化、Fernet 加解密/篡改、自动密钥、哈希辅助。
- `tests/test_pingcode_client.py`：Bearer Header 与路径前缀、分页、429 与 Retry-After、429 重试耗尽、401/403 映射、API 错误结构、畸形分页、网络错误。
- `tests/test_planning.py`：旧模式合法追溯链、包含关系、共享故事去重、周期闭包、Sprint 跨项目聚合、非法输入、演示快照；**新增 Ship 产品需求模式**（工单↔需求↔特性↔故事↔任务、产品需求不参与预估、产品需求日期与负责人检查、无特性提醒、未关联特性进入 orphan）。
- `tests/test_api.py`：未登录保护、PAT 不泄漏、演示会话/Cookie/看板、目录（含 products）、设置校验、同步状态机、CSRF、本地关联 CRUD、候选、搜索、CSV、退出；**真实 PAT 登录→目录→设置（产品/研发项目/交付项目）→同步 Ship 产品数据与工作项→关联全链路（FakePingCodeClient）**；伪造上游含产品、工单、需求、原生关系分页。

## 2. 浏览器验收的 15 个步骤

`tests/run_e2e.mjs` 自行启动：

- 真实 FastAPI 后端：`http://127.0.0.1:8790`（临时 SQLite 数据目录；加载生产构建 `frontend/dist`）；
- 模拟 PingCode Open API v2 服务：`http://127.0.0.1:8791`（`backend/tests/mock_pingcode.py`，按小分页返回数据以实际走分页循环；包含 `/v2/ship/products|tickets|ideas` 与双向 `/v2/relations`）。

步骤：

1. **登录页完整渲染且无外部依赖**：标题、密码输入框、Hero 示意图、演示入口；截图 `00-login.png`。
2. **追溯检查页**：顶部导航（团队计划 / 追溯检查 / 交付关联 / 数据源 + 用户）、无 KPI 卡片/健康条；6 个计划组、47 个行；4 条产品需求、6 张来源工单徽标、6 个检查计数（8/4/2/6）；**问题行整行着色**（错误行 `.row-has-error` 与提醒行 `.row-has-warning` 均大于 0；1 个错误根分组标题、2 个提醒根分组标题）；出现“问题负责人”条；截图 `01-board-quarter*.png`。
3. **团队计划预览（任务1）**：点击「团队计划」→ `/team`；自动选择 2026 Q4，约 49 个 `.team-item`（48 个工作项条 + 1 个未排期项）、8 条泳道、错误/提醒行存在、周轴 ≥ 12 列；点击成员“苏晴”→1 条泳道、部分其工作项、URL `?person=demo-user-su`、显示“聚焦：苏晴”；清除后切 Sprint → 只显示当前 active 迭代承诺项、5–7 条成员泳道、14 个日列；截图 `15-team-plan.png`、`17-team-plan-personal.png`、`16-team-plan-sprint.png`。（demo 日期随当天生成，计数用区间断言；真实数据计数为确定的 84 项 / 25 项。）
4. **检查筛选、负责人筛选、问题负责人快筛与搜索**：时间冲突命中 7 项/3 组（`10-schedule-filter.png` 可见整行红色/暖红）；未分配命中 4 项/2 组；搜索 `ATLAS-320` 命中共享故事 2 次；搜索来源工单 `NOVA-T101` 命中产品需求 `NOVA-101` 且保留来源工单；**点击问题负责人“未分配”**→仅问题项、命中 4 项/2 组；关闭“只看问题项”后负责人筛选保留；**点击 `ATLAS-312` 问题行内负责人**同样命中 4 项/2 组且不打开详情；清除恢复 6 组。
5. **Sprint 规划**：自动选中含“进行中”的跨项目迭代，显示“对齐 3 个项目的迭代”；切换到历史 Sprint 12 再切回；切回季度恢复周期。
6. **详情抽屉**：打开 `ORBIT-403` 验证“未登记预估工时”/`ESTIMATE_MISSING`；打开产品需求 `NOVA-101` 验证“来源工单”、`NOVA-T101`、客户名、产品需求不适用预估、已关联 3 个特性；截图 `03-inspector.png`、`03-idea-inspector.png`。
7. **CSV 导出**：真实下载事件，文件名、BOM、列头（含“来源工单”）、`NOVA-T101`、问题明细；保存为 `qa/traceboard-export-sample.csv`。
8. **交付关联**：12 条已建立、1 条智能候选（NOVA-203 → ATLAS-312）；采用/移除；手动搜索选择新建 NOVA-207 → ORBIT-306 再移除。
9. **设置页与重新同步**：产品 `Nova 客户服务云`、研发项目 `Nova 产品研发`、2 个交付项目回填正确；保存并同步后看板 6 组。
10. **退出登录**：顶部退出按钮清除服务端会话并回登录页（无 topbar）。
11. **真实 PAT 登录（模拟上游）**：首次进入设置页，自动选中产品与研发项目；勾选 2 个交付项目；保存→首次同步（实际分页 + 产品/需求/原生关系 + 工作项）→看板 17 组（无本地关联时 4 条时间问题、22 条追溯提醒）；截图 `11-real-onboarding-settings.png`、`14-real-pat-board.png`。
12. **真实工作区关联**：空状态；0 条关联、1 条候选；采用后 1 条；移除后恢复空状态与候选。
13. **真实工作区退出登录**：回登录页。
14. **移动端 390px**：登录页 + 看板无横向页面溢出；顶部导航换行；打开“校验口径”抽屉；进入交付关联页无横向溢出；截图 `06-mobile-board.png`、`08-mobile-login.png`、`09-mobile-rules.png`。
15. **离线约束与运行错误检查**：外部请求数组为空；console errors / page errors / failed requests 均为空。

## 3. 真实 PingCode 环境验收

用户明确授权使用真实个人访问令牌（当前登录会话中加密保存，仅进程内存解密，不输出、不写盘），并在反馈后于真实租户中创建了 **Acme 研发平台**（`RND`）与 **Acme 交付平台**（`DLV`）两个项目。本轮数据全部写入这两个真实项目；第一轮 scratch 项目已清空并改名，详见第 4 节。

### 3.1 真实数据结构

- **产品管理**：产品 `Acme 客户服务云`（`ACME`，id `6834659d5aa4f1e899023fb5`）
  - 4 家客户：星河零售、远山制造、青禾电商、云帆物流。
  - 14 张工单（`ACME-T1`…`ACME-T14`），其中 11 张有对应产品需求；3 张尚未转化。
  - 6 条产品需求（`ACME-1`…`ACME-6`），计划时间 2026-12-14 至 2027-03-26；状态含进行中/已计划/待排期，负责人为林知夏或周予安。
  - 11 条工单→产品需求原生关联；11 条产品需求→特性原生关联；均通过 PingCode `/v2/relations` 创建并双向读取验证。
- **Acme 研发平台**（identifier `RND`，id `93a6006fb1641a226e3504c2`，用户创建，hybrid 模板）：12 个特性（`RND-1`…`RND-12`）。`RND-12 开放平台 Webhook 事件订阅` 故意不关联产品需求。
- **Acme 交付平台**（identifier `DLV`，id `0a1f07c680edb3b5e667ed78`，用户创建，hybrid 模板）：25 个用户故事（`DLV-1`…`DLV-25`）、48 个任务（`DLV-26`…`DLV-73`）。`DLV-25 帮助中心改版视觉走查` 故意不关联特性。
- **交付**：24 条 Traceboard 本地「RND 特性 → DLV 用户故事」交付关联；Sprint `Sprint 2027-01 · 全渠道与权限上线`（2027-01-04 至 2027-01-15）建在 Acme 交付平台。
- **团队**（6 人 + 当前管理员 wang）：林知夏（产品负责人）、周予安（研发负责人）、陈墨（前端）、苏晴（后端）、何川（测试）、唐可（设计）；6 人全部加入 RND 与 Acme 交付平台，并在需求/特性/故事/任务上分别承担负责人。行业务验收中不再出现“所有工作项都是同一个人”的情况。
- **数据明细**：`qa/real_env_projects.json`（完整 ID 与关系映射）、`qa/real_env_items.json`（分组清单）、`qa/real_team.json`（团队成员）。
- **复现脚本**：`qa/seed_real_env.py`（建真实数据）、`qa/configure_real_workspace.py`（保存设置/同步/写 24 条本地关联）、`qa/run_real_ui_check.py` + `qa/real_ui_check.mjs`（只读浏览器验收）。这些脚本会修改真实租户，只应在已授权的测试环境运行。

> 说明：PingCode Open API 未提供单独的“工单转需求”写接口；真实样例通过创建真实产品需求并建立真实原生 `ticket ↔ idea` 关联来表达这一业务关系，工单的解决方案置为“进入需求池”、状态置为“已计划”。产品/需求/工单/关联本身均为 PingCode 真实数据，关联读取为真实接口结果双向返回。

### 3.2 真实看板结果（浏览器只读验收）

- **2026 Q4（默认当前季度）**：3 条进行中的产品需求分支（`ACME-1`、`ACME-3`、`ACME-5`），47 个计划节点，6 张来源工单徽标；检查计数 时间 1 / 负责人 1 / 预估 1 / 追溯 1。
- **2027 Q1**：8 个分组（6 条产品需求 + 1 个未关联产品需求的特性 + 1 个待关联故事），91 个计划节点（6 产品需求、12 特性、25 故事、48 任务），83 个树行，11 张来源工单徽标；检查计数 时间 1 / 负责人 1 / 预估 1 / 追溯 3。
- **Sprint 2027-01-04 ~ 2027-01-15**：3 个进行中需求分支、47 个节点、44 个树行；与 1 个交付项目迭代对齐（只有 Acme 交付平台 承载 Sprint 承诺）。
- **交付关联**：24 条有效关联（`DLV-1`…`DLV-24` 通过 12 个特性挂接；`DLV-25` 未关联）。
- **设置页**：产品 `Acme 客户服务云`、研发项目 `Acme 研发平台（RND）`、交付项目 `Acme 交付平台（DLV）`、24 条有效本地关联。
- **真实缺陷样例（故意保留，用于验证检查）**：
  - 时间错误：`DLV-4 邮件渠道工单导入与去重` 完成日 2027-03-05 晚于父特性 `RND-2 网页在线会话与邮件渠道统一接入` 的 2027-02-26。
  - 负责人错误：`DLV-50 升级通知与主管工作台联动验证` 未填写负责人。
  - 预估错误：`DLV-34 同一发件人重复邮件合并` 未登记预估工时。
  - 提醒：`DLV-5 客服工作台无障碍适配` 未拆解任务（`STORY_NO_TASK`）；`RND-12` 未关联产品需求（`FEATURE_NO_REQUIREMENT`）；`DLV-25` 未关联特性（`STORY_UNLINKED`）。
- 接口交叉核对：`summary.total_items=91`、`by_role={requirement:6, feature:12, story:25, task:48}`、`issue_counts={schedule:1, assignee:1, estimate:1, traceability:3, error:3, warning:3}`、`assignee.missing=1`、`estimate.missing=1`、`traceability.score=98`；`requirements[0].source_kind=ship_idea`、`tickets[0].key=ACME-T1`、`children[0].link_kind=idea`。
- 真实浏览器检查通过，零外部请求、零 console 错误；真实导出 `qa/real-board-q1.csv` 含来源工单、RND/DLV 编号、团队成员与关联方式。
- **红色问题行与问题负责人快筛（真实数据）**：Q1 有 3 个错误行（`DLV-4`、`DLV-34`、`DLV-50`）与 1 个仅提醒行（`DLV-5`）；`RND-12` 与 `DLV-25` 的根分组标题为暖红。问题负责人条显示 苏晴 2、唐可 2、周予安 1、未分配 1；点击苏晴后只剩 `ACME-1` 的 2 个问题项所在路径（命中 2 项、3 个树行），2 个错误行均为整行红色底，截图 `27-real-owner-filter.png`；点击“只看问题项”可单独关闭问题项限制；点击 `DLV-50` 行内“未分配”同样可一键筛选（1 个分组、3 个树行、不打开详情）。
- **团队计划预览（任务1，真实数据）**：`/team?view=quarter&period=2027-Q1` 显示 84 个按日期相交的工作项条、6 条成员泳道（周予安 8、陈墨 25、苏晴 40、唐可 3、何川 7、未分配 1），3 个错误行、3 个提醒行，14 个周列；成员条数/问题数正确（苏晴 40 项 / 2 问题）。点击苏晴泳道名后只剩 1 条泳道、40 项、URL `?person=...`；清除后切 Sprint（现有 2027-01-04～15 迭代）显示 25 个承诺项（22 条时间轴条 + 3 项“日期不在窗口内”）、3 条成员泳道、14 个日列。截图 `28-real-team-plan.png`、`29-real-team-personal.png`、`30-real-team-sprint.png`。

> 本轮复验说明：用户随后在浏览器中退出了真实 PAT 会话并进入演示工作区，因此真实 PAT 登录后的最后一轮 UI 复验（红行/负责人快筛、问题行着色与团队计划 Plan/Sprint/个人聚焦）改用 `qa/real_cache_ui_check.py`：复制真实缓存 SQLite 到沙箱，插入仅用于本地只读 GET 的临时 QA 会话，启动临时后端（不访问 PingCode、不写实时数据库），然后运行同一个 `real_ui_check.mjs`。真实的 PAT 登录、同步、24 条本地关联写入与首轮真实 UI 检查已在前一步实际完成。

### 3.3 截图索引（真实环境）

| 文件 | 内容 |
| --- | --- |
| `20-real-board-q4.png` | 真实数据默认 2026 Q4：3 个进行中需求分支 |
| `21-real-board-q1.png` | 真实数据 2027 Q1：6 个需求 + 2 个待补链分支（首页） |
| `22-real-idea-inspector.png` | 真实产品需求详情：来源工单 `ACME-T1/T2`、团队负责人、产品需求不适用预估 |
| `23-real-task-checks.png` | 真实任务详情：未填写负责人、`ASSIGNEE_MISSING` |
| `24-real-board-sprint.png` | 真实 Sprint 2027-01-04 ~ 01-15 视图 |
| `25-real-links.png` | 真实环境 24 条本地交付关联 |
| `26-real-settings.png` | 真实环境设置页：产品 / Acme 研发平台 / Acme 交付平台 与类型映射 |
| `27-real-owner-filter.png` | 真实数据问题行整行红色 + 按问题负责人“苏晴”快筛（仅问题项） |
| `28-real-team-plan.png` | 团队计划预览（真实数据 2027 Q1）：6 条成员泳道 + 周时间轴 + 问题条着色 |
| `29-real-team-personal.png` | 团队计划个人聚焦：苏晴 1 条泳道、40 项、URL `?person=` |
| `30-real-team-sprint.png` | 团队计划 Sprint：2027-01 迭代、3 条成员泳道、25 个承诺项 |

## 4. 清理说明：第一轮 scratch 项目

第一轮创建的 `TBPLAN` / `TBDEL` 两个项目在设计反馈后已不再使用。PingCode Open API 未提供项目删除/归档接口，因此处理方式为：

- 删除这两个项目中的全部 85 个工作项及旧 Traceboard 本地关联（本地关联已在本轮配置时清空并重建为 RND/DLV 的 24 条）。
- 恢复 identifier 为 `TBOLDPLAN` / `TBOLDDEL`，名称改为 **Traceboard 旧验收项目（可删除）** / **Traceboard 旧验收交付（可删除）**，工作项数为 0。
- 当前工作区、导入数据、截图和 CSV 均不再引用它们。它们仍会出现在 PingCode 项目列表与 Traceboard 设置页未勾选项目列表中；可在 PingCode 界面手动删除。`DEMO 敏捷示例项目` 与其他真实项目未改动。

## 5. 截图索引（模拟/演示验收，`docs/screenshots/`）

| 文件 | 内容 |
| --- | --- |
| `00-login.png` | 桌面登录页（品牌 Hero + PAT 表单 + 演示入口） |
| `01-board-quarter.png` | 演示计划检查页首屏（1440×1000）：顶部导航、无 KPI、产品需求组与来源工单 |
| `01-board-quarter-full.png` | 演示计划检查完整长图 |
| `02-board-sprint.png` | Sprint 视图 |
| `03-inspector.png` | 工作项详情抽屉与问题解释 |
| `03-idea-inspector.png` | 产品需求详情：来源工单、日期、负责人、追溯关系 |
| `04-links.png` | 交付关联页 |
| `05-settings.png` | 数据源与设置页：产品 → 研发项目 → 交付项目 |
| `06-mobile-board.png` | 390px 移动端计划检查页 |
| `07-links-suggestions.png` | 智能候选与证据片段 |
| `08-mobile-login.png` | 390px 移动端登录页 |
| `09-mobile-rules.png` | 390px 移动端校验口径抽屉 |
| `10-schedule-filter.png` | 点击“时间冲突”检查筛选后的结果 |
| `11-real-onboarding-settings.png` | 模拟真实 PAT 首次配置向导（自动选产品/研发项目） |
| `12-real-links-empty.png` | 真实工作区尚无本地关联时的空状态 |
| `13-settings-saved-board.png` | 设置保存并同步后的看板 |
| `14-real-pat-board.png` | 首次同步后、尚无交付关联的看板（17 组，展示追溯缺口） |
| `15-team-plan.png` | 团队计划预览（demo）：Plan 成员泳道 × 周时间轴 |
| `16-team-plan-sprint.png` | 团队计划预览（demo）：Sprint 成员泳道 × 日时间轴 |
| `17-team-plan-personal.png` | 团队计划预览（demo）：聚焦苏晴，URL 带 person |

> 00–14 由 `tests/run_e2e.mjs` 产生，数据为虚构演示/模拟上游；20–26 由 `qa/real_ui_check.mjs` 产生，数据为真实 PingCode 测试产品/项目/成员。

## 6. 人工视觉复核

- **团队布局**：顶部导航（团队计划/追溯检查/交付关联/数据源 + 校验口径 + 用户/工作区）替代旧深色侧栏；无 KPI 卡片、无健康条、无“个人工作台”式概览；追溯检查页为主体产品需求分组与检查表。
- **团队计划预览（任务1）**：Jira Timeline 风格；左侧成员/工作项信息列与右侧按周/按日时间轴对齐；成员泳道带头像、名称、条数与问题数；工作项条按角色区分颜色，错误/提醒整行与条同步着色；成员姓名可点击聚焦且 URL 可分享；Sprint 中 3 个“在 Sprint 内承诺但日期在窗口外”的条目显式标出而不是隐藏。真实数据 Q1 截图（6 泳道/84 条）与 Sprint（3 泳道/25 项）排版正常，检查标签无溢出。
- **计划检查**：来源工单在需求组标题下展示工单号、标题与状态；产品需求、特性、故事、任务层级清楚；`需求关联`（PingCode 原生）与`交付关联`（本地）标签区分；检查筛选、搜索、负责人/项目筛选在同一工具栏。
- **产品需求详情**：来源工单、所属产品、负责人、时间、追溯关系清晰；预估工时显示“产品需求不适用”；检查结果与问题说明保留在抽屉中。
- **问题行与负责人快筛**：错误行整行强红背景、提醒行整行暖红背景，左侧有 3px 色条；根需求/孤儿/待关联故事标题在有根问题时同步着色；问题负责人条的头像、姓名、去重问题项数清晰，激活态有红底与描边；“只看问题项”开关、选中负责人后的筛选结果行与清除入口都可直接理解。
- **设置页**：产品 → 研发项目（特性）→ 交付项目（故事/任务）三步顺序；说明文字解释产品需求来自产品管理；原“需求类型映射”已移除。
- **真实环境**：Q4/Q1/Sprint 真实数据、团队负责人、工单与问题在真实分辨率下排版正常；页面无外部资源请求。
- **移动端**：390px 顶部导航换行、检查筛选与表格横向滚动容器均无页面级横向溢出。
- 第一轮截图（旧侧栏/KPI 布局）已删除，避免与当前交付物混淆。

## 7. 未在本机验证 / 已知边界

1. **真实公司业务范围**：已在用户授权下用真实 PAT 在真实租户创建测试产品数据，并查询用户创建的 Acme 研发平台与 Acme 交付平台 空项目；未读取/修改其业务工作项或其它已有项目。`DEMO 敏捷示例项目` 保持原样（78 个工作项）。测试样本的业务主题（客户服务云）由本轮 QA 设计，不代表贵司真实产品路线。
2. **“工单转需求”的 API 行为**：真实样例通过创建真实需求和真实原生关联来表达转换，未验证 PingCode 网页端“工单转需求”操作本身；未调用未公开接口。
3. **Docker 构建/运行**：本机 Docker CLI 不可用，未实际 `docker build`/`docker run`；提供 Dockerfile、Dockerfile.offline、docker-compose.yml。原生 Windows 安装/HTTP 运行已验证。
4. **Linux 原生/Docker 内 wheel 安装**：本机为 Windows，未在 Linux 实际 `pip install`；目标系统首次部署时运行 DEPLOYMENT 的 smoke test。
5. **公司实际 Nginx/SSO/反向代理与证书**：示例配置未在贵司网关注入；`COOKIE_SECURE=true` 需在 HTTPS 下验证。
6. **超大数据量与并发**：真实数据为 85 个工作项 + 6 条产品需求 + 14 张工单；前端未虚拟化，后端单 worker SQLite；未做万级工作项/大量产品需求的压测。同步关系查询为每条产品需求 2 次 `/v2/relations`，产品需求很多时需关注限流与耗时。
7. **多租户/多企业共用 API 根**：按规范化 API 根地址分区；公有云多企业共用 `open.pingcode.com` 时无法隔离工作区，建议单企业独立部署。
8. **产品管理其它能力**：当前只读产品、工单、产品需求与原生关联；不含计划/排期、评论、附件、客户全量管理；工单提交人受个人令牌鉴权限制（API 文档说明个人鉴权下 submitter 指定无效，真实数据提交人显示当前用户，界面不展示该字段）。
9. **旧 scratch 项目无法通过 API 删除**：见第 4 节；需要用户在 PingCode 界面删除。
10. **同步一致性**：项目工作项与产品管理数据在远程读取全部成功后分别短事务替换；若第二步本地写入失败，可能出现两者版本不同步，下次手动同步可修复；未做跨表分布式事务。
11. **当前本地登录会话**：用户已退出真实 PAT 会话并切换到演示工作区；实时数据库当前保留演示会话与真实缓存工作区（设置、85 个工作项、24 条本地关联仍在）。重新用真实 PAT 登录即可回到真实工作区；红行/负责人快筛的最后一轮真实数据显示已用真实缓存副本复验，未使用用户凭据重新登录。
12. **任务1仅作为预览入口**：`/team` 已加在顶部「团队计划」，但**默认首页、登录/设置后的落地页、认证方式、“记住此设备”均未修改**；等待用户查看效果后确认是否切换默认首页与继续计划。团队计划当前为只读查询，没有拖拽改期/改状态/写回 PingCode。

## 8. 复现验收

```powershell
# 1) 后端 47 测试
cd scrum-view\backend
.venv\Scripts\python.exe -m pytest -q

# 2) 前端类型检查与生产构建
cd ..\frontend
npm run typecheck
npm run build

# 3) 模拟上游浏览器验收（不触碰真实环境；自带临时后端 :8790 与模拟 PingCode :8791）
cd ..
node tests/run_e2e.mjs

# 4) 真实环境只读验收（需先用真实 PAT 在 18080 登录；会临时创建并登出一个本地 API 会话）
#    前置：qa/configure_real_workspace.py 已完成设置/同步/写入 24 条本地关联
backend\.venv\Scripts\python.exe -X utf8 qa\run_real_ui_check.py

# 4b) 没有可用的真实 PAT 会话时（例如当前浏览器切到了演示），用真实缓存副本做只读 UI 复验：
#     复制 data/traceboard.sqlite3 到沙箱、添加临时只读本地 QA 会话、启动临时后端；不访问 PingCode、不改实时数据
backend\.venv\Scripts\python.exe -X utf8 qa\real_cache_ui_check.py

# 5) 重建真实数据（仅限已授权测试环境；可重复执行，按标题复用工作项）
backend\.venv\Scripts\python.exe -X utf8 qa\seed_real_env.py
backend\.venv\Scripts\python.exe -X utf8 qa\configure_real_workspace.py
```

发布与离线校验的复验结果见 [DEPENDENCIES.md](DEPENDENCIES.md) 与下方发布包说明：

- 最终发布包：`../traceboard-1.0.0-offline.zip`（及 `.sha256`），由 `scripts/build-release.ps1` 生成。
- 最终发布包解压到 `qa/.release-check` 后，在新虚拟环境中执行 `scripts/setup-offline.ps1`：
  - 177 个文件解压；22 个运行时依赖从 `vendor/wheels-win` 离线安装成功；`pip check` 输出 “No broken requirements found.”。
- 以 `scripts/run.ps1 -Port 8795` 启动；用 Edge 运行 `qa/release_smoke.mjs`：演示登录进入追溯检查页，6 个计划组 / 47 个树行 / 6 张来源工单徽标；检查计数 `8 / 4 / 2 / 6`；无 KPI 卡片；打开 `NOVA-101` 产品需求详情可见来源工单；点击「团队计划」进入 `/team`，49 个条目 / 48 条时间轴条 / 8 条泳道，存在错误行；零 console 错误、零外部请求。截图见 `qa/release-smoke.png` 与 `qa/release-smoke-team.png`。
- 实测发布 zip 大小约 44.5 MB；SHA-256 记录在 `../traceboard-1.0.0-offline.zip.sha256`。

## 9. 2026-12-27 迭代验收：季度整体交付 + Sprint 排期/负荷

### 9.1 本轮确认口径

- 认证**继续使用个人令牌**；不引入团队服务凭据、不改变登录流程、“记住此设备”不在本轮。
- 季度规划**不统计产品目标工时**：自动按特性汇总直属故事预估、按故事汇总直属任务预估；不新增产品层目标。
- 规划标准**必须可配置**：每日可用工时、每周工作天数、接近满载/超载阈值、子项预估低于父项提醒阈值，均在「数据源与设置」中维护。
- 多人开发前后依赖**本轮不实现**；PingCode 套餐无项目集/资源管理能力可依赖。
- 仍为只读 PingCode 查询；团队计划仍是 `/team` 预览入口，默认首页未切换。

### 9.2 后端规则与测试

- `backend/tests/test_planning.py` 新增（14 个通过，其中本轮 +2）：
  - `test_quarter_delivery_rollup_checks_and_threshold`：特性/故事直属子项汇总、超出/低于/无法核算状态、默认 95% 阈值与 90% 阈值变化。
  - `test_sprint_commitment_scope_window_checks_and_capacity_standards`：Sprint 只含承诺项 + 上下文、非 Sprint 任务被裁剪、任务窗口规则、叶子任务负荷、8h/6h 日、5/6 天周、90/120/130% 阈值。
- `backend/tests/test_api.py` 新增 `test_planning_standards_roundtrip_and_validation`（15 个通过，其中本轮 +1）：设置回填、保存、同步后 Sprint 容量 75h（7.5h × 10 天）、非法阈值 422。
- `backend/tests/test_pingcode_client.py` 9 个、`test_security.py` 12 个保持通过。**合计 50 passed**。
- `build_board` 季度新增 `delivery` 类别与每节点 `rollup`；Sprint 视图修剪为承诺项 + 祖先上下文，上下文节点 `context_only=true` 且不参与检查/负荷；新增 `sprint_load` 返回标准、工作日、容量、成员负荷与状态；`summary.issue_counts/affected_items` 新增 `delivery`。
- 现行标准默认值：每日 8h、每周 5 个工作日（周一至周五）、接近满载 90%、超载 100%、子项低于父项提醒阈值 95%。规则：子项合计 > 父项=错误；缺预估=无法核算（不额外重复计问题）；低于阈值=提醒；Sprint 叶子任务完全在窗口外=错误，完成日晚于 Sprint 结束=提醒（提前开始不报）；只统计叶子任务，避免故事+任务重复计工时。工作日暂不含法定节假日和请假。

### 9.3 前端与设置

- 「追溯检查 → 季度规划」：标题/说明改为整体交付；检查栏新增「拆分闭环」；特性/故事行展示 `拆分闭环：故事合计 34h / 特性预估 36h · 94.4%` 及状态；保留整行红色/暖红、负责人快筛、筛选与详情抽屉。
- 「追溯检查 → Sprint 规划」：只把归属 Sprint 的故事/任务算作承诺项；产品需求/特性显示「追溯上下文」；新增成员负荷面板（成员、任务/故事数、工时/容量、比例、正常/接近满载/超载/暂无叶子任务）；Sprint 无「拆分闭环」检查页签。
- 「数据源与设置」新增 04「规划检查标准」区域（`data-testid=planning-standards-card`，输入 `capacity-hours-input` / `capacity-workdays-input` / `capacity-near-input` / `capacity-over-input` / `estimate-under-input`）；保存时前端和后端都校验范围及 `near <= over`；保存后重新同步即可生效，标准仅本地、不写 PingCode。
- 后端目录接口对旧工作区自动补全新标准默认值；旧设置无需手工迁移。

### 9.4 浏览器验收（当前有效）

- `node tests/run_e2e.mjs`：**15 / 15 通过**、20 张截图、无外部请求 / console 错误 / 失败请求。新增/更新覆盖：
  - 初始季度：检查计数 `时间冲突 8 / 负责人缺失 4 / 预估工时缺失 2 / 拆分闭环 6 / 追溯缺口 6`；`.rollup-line` ≥12，存在 over / incomplete 汇总；
  - 团队计划预览：日期滚动下用区间断言，Plan 49 项左右、8 泳道；个人聚焦苏晴；Sprint 承诺视图；
  - Sprint 规划：只显示承诺分支 + 追溯上下文；成员负荷面板显示 `8h = 80h / 人`；`check-delivery` 不存在；上下文标签存在；切换历史 Sprint 后仍显示负荷面板；回到季度后 6 组；
  - 设置：默认标准 8 / 5 / 90 / 100 / 95；改为 7.5 / 85 / 110 / 90 保存同步后，Sprint 负荷面板显示 `7.5h = 75h / 人`；
  - 真实 PAT（模拟上游）流程、CSV、本地交付关联、移动端 390px 与离线约束保持通过。
- `backend/.venv/Scripts/python.exe -X utf8 qa/real_cache_ui_check.py`：**通过**（真实缓存副本、只读；不调用上游、不改实时 DB）。当前真实数据断言：
  - 2026 Q4：3 组 / 44 个树行（47 唯一节点）/ 6 张来源工单；检查 `1 / 1 / 1 / 7 / 1`（时间/负责人/预估/拆分闭环/追溯）；`.rollup-line` ≥12；
  - 2027 Q1：8 组 / 83 个树行（91 唯一节点）/ 11 张来源工单；检查 `1 / 1 / 1 / 13 / 3`；错误 8、提醒 11（含拆分超估 5、拆分不足 8）；问题负责人条：陈墨 5、苏晴 5、周予安 4、唐可 2、何川 1、未分配 1；点击苏晴后命中 5 项（2 错误 + 3 提醒）；
  - 真实 Sprint：3 组 / 30 个树行（25 承诺项 + 8 追溯上下文）/ 25 个承诺项；检查 `时间冲突 12 / 负责人缺失 0 / 预估缺失 0 / 追溯缺口 0`，错误 3（DLV-26、DLV-46、DLV-58 完全在窗口外）与提醒 9（任务完成晚于 Sprint 结束）；成员负荷 `苏晴 78h/80h · 97.5% 接近满载`、`陈墨 54h/80h · 67.5% 正常`、`周予安 8h/80h · 10% 正常`；3 张负荷卡片；
  - 团队计划真实 Q1：84 项、6 泳道、错误行 8、提醒行 10；苏晴泳道 40 项 / 5 问题；个人聚焦 40 项；Sprint 25 项 / 22 条时间轴条 / 3 个窗口外标记 / 3 条泳道；无外部请求、无 console 错误。
  - 截图 20–30 已由本次真实缓存检查重新生成；其中 `21-real-board-q1.png`（季度整体交付）、`24-real-board-sprint.png`（Sprint 负荷与任务窗口）、`27-real-owner-filter.png`（苏晴 5 项问题筛选）为本轮关键证据。

### 9.5 本轮未做 / 边界

- 多人开发前后依赖：未建模、未读取、未校验（按确认先不实现）。
- 团队服务凭据 / 企业应用令牌 / SSO / “记住此设备”：未实现；仍为个人 PAT 会话。
- 默认首页与信息架构合并：未切换；`/team` 仍为预览入口，规划规则落在「追溯检查」的两视图。
- 产品层目标工时/预算：不设置、不比较；只在特性↔故事、故事↔任务两层自动汇总。
- Sprint 工作日按周一至周 N 计算，暂不含法定节假日/请假；Sprint 任务窗口只查任务，提前开始不报错，完成日晚于结束日为提醒，完全在窗口外为错误。
- 交付标准只在本地 SQLite 保存，不写回 PingCode。

### 9.6 本轮离线发布包

- `scripts/build-release.ps1` 重新生成 `../traceboard-1.0.0-offline.zip`（约 44.5 MB）与 `.sha256`；解压文件数 **177**。
- 全新解压到临时目录 → `scripts/setup-offline.ps1`：22 个运行时包从 `vendor/wheels-win` 离线安装成功；`pip check` 无损坏依赖。
- `scripts/run.ps1 -Port 8795` 启动新构建；`qa/release_smoke.mjs` 通过：6 个计划组 / 47 个树行 / 检查计数 `8 / 4 / 2 / 6 / 6` / 6 张来源工单 / 团队计划预览存在；切 Sprint 规划显示成员负荷 `80h / 人`、无 `delivery` 页签；零 console 错误、零外部请求。截图 `qa/release-smoke.png`、`qa/release-smoke-team.png`、`qa/release-smoke-sprint.png` 随包。
- 最终 SHA-256 以 `../traceboard-1.0.0-offline.zip.sha256` 为准。

## 10. 2026-12-27 深夜迭代：团队计划 Plan 团队视图（默认）+ 个人视图

### 10.1 用户确认口径

- 产品需求开始/完成时间：**开始 = 所属 RND 特性最早开始日；完成 = 最晚完成日**（用户确认“最晚开始”按最晚完成理解）。
- 层级与默认展开：**逐条排期总览**——每个产品需求先占一条绿色派生跨度条，其下 RND 特性、用户故事、任务各占一条独立横条（特性青 / 故事蓝 / 任务个人色），条内只显示编号与名称、超出条宽按省略号截断；父子排期默认全部直接可见，行末箭头可就地展开内嵌详情。
- 颜色：产品需求绿色、特性青色、用户故事蓝色（沿用角色色）；添加**每人稳定个人色**作为头像、左侧色条、成员 chip 与任务条；提示仍用暖红行背景，不覆盖条色。
- 顶部成员筛选：成员 chip 可“只看 TA”/“屏蔽/恢复 TA”，支持组合屏蔽与全部显示；筛选只隐藏不匹配成员的特性条/故事点/任务点（有可见后代的非匹配特性条淡化保留为上下文）；整条需求无可显示子项则不绘制；需求条与派生跨度不随筛选变化。
- 展示门槛（用户在“零错误且全在季度内”选项中确认）：产品需求下**所有特性/故事/任务**都在所选季度内（`in_cycle=true`，日期与季度相交）且**零错误**才展示；**提醒保留并显示**，不阻止展示。不满足时展示原因，并可跳转对应追溯检查分支。
- “现有团队计划作为个人视图”：Plan 下新增 `团队视图（默认）｜个人视图`；原成员泳道时间轴保留为个人视图；Sprint 仍为成员泳道。未关联产品需求的 RND 特性/待关联故事不进入团队视图（保留在追溯检查/个人视图）。

### 10.2 实现与验证

- 前端：`TeamPlanPage` 新增 `TeamQuarterOverview`（首版逐行 Tree 的 `TeamQuarterBoard` 已不再渲染）；`planMode` 默认 `team`，Plan 个人/Sprint 保留旧实现；成员色、展示门槛分析、派生跨度、门槛原因、成员只看/屏蔽状态均在前端由季度 `/api/board` 计算（**无后端规则/数据改动**）。`PlanNode` 现有字段足够，不新增 API 参数。时间轴覆盖展示需求的实际最早开始→最晚完成（真实 2027 Q1 从 2026-12-14 起），避免跨季度需求被裁掉。
- `BoardPage` 支持 `focus=<需求id>`：加载完成后滚动到 `branch-<id>` 并临时添加 `.branch-focus-target` 高亮；门槛按钮跳到 `/board?view=quarter&period=<当前季度>&focus=<id>`。
- `qa/real_ui_check.mjs` 新增真实缓存断言并通过：
  - `/team?view=quarter&period=2027-Q1` 默认团队视图为 **2 个需求行**（不再是 30 行 Tree）：2 条需求条 / 4 条特性条 / 8 个故事点 / 16 个任务点 / 4 个提醒标记（特性 RND-3、RND-4、RND-8 和故事 DLV-16）；无错误节点；
  - `ACME-2` 左信息显示 `派生 2027.02.01 – 03.26`、`ACME-5` 显示 `派生 2026.12.14 – 2027.02.26`；需求行提醒 chip 显示 2 个提醒，title 含具体“RND-3｜拆分预估低于父项”文案；特性 RND-3 与故事 DLV-16 的悬停 title 均含“拆分预估低于父项”；点击 RND-3 特性条打开 node-inspector 并显示该提醒；成员 chip 4 个（陈墨、何川、苏晴、周予安），无仅作为需求根负责人的林知夏 chip；
  - 4 张紧凑门槛行：`ACME-1` 4 个错误摘要（拆分超估 ×2、未登记预估工时、子项晚于父项完成）+ 子项 `DLV-26` 季度外 + 另有 3 个提醒；`ACME-3` 1 个错误（未填写负责人）+ 1 个提醒；`ACME-4` 1 个拆分超估错误；`ACME-6` 2 个拆分超估错误；
  - 只看苏晴 → 状态“仅看：苏晴”、出现 `.team-bars-hidden-note`、`.team-bar-task` 减少且全部 title 的负责人为苏晴、需求条仍 2 条；全部显示；屏蔽陈墨 → “已屏蔽：陈墨”并出现隐藏行提示；重置；`.team-bar-task` 使用内联个人色；
  - 门槛链接点击到 `/board?view=quarter&period=2027-Q1&focus=<ACME-1 id>`，分支 `branch-<i1.id>` 获得 `branch-focus-target`；浏览器返回后团队视图恢复 2 个需求行；
  - 切个人视图：84 项 / 6 泳道 / 错误行 8 / 提醒行 10 / 苏晴 40 项 5 问题；个人聚焦 40 项；Sprint 仍 25 项 / 22 条 / 3 个窗口外 / 3 泳道；无外部请求、无 console 错误。截图 `28-real-team-plan.png`（团队视图）、`31-real-team-gate.png`（门槛原因）、`32-real-team-trace-focus.png`（追溯定位）、`29-real-team-personal.png`（个人视图）、`30-real-team-sprint.png`（Sprint）。
- `tests/run_e2e.mjs` 15/15 通过（20 张截图）：演示 Q4 团队视图无合格需求 → `team-gate-empty` 与 4 张门槛卡；切个人视图后原成员泳道断言（≥44 项/≥42 条/≥7 泳道）、苏晴 18 项（日期滚动口径）个人聚焦、Sprint 仍通过；`15-team-plan.png` 更新为团队视图门槛状态。
- 后端 50 passed 不变；前端 `typecheck`、`build` 通过；无真实 PingCode 写入。

### 10.3 说明与边界

- 团队视图只在 `Plan`；`Sprint` 仍保留原成员泳道，依赖检查尚未实现。
- 季度内判定沿用看板 `in_cycle`（日期与季度相交）；跨越季度首尾的合法排期仍算“在季度内”，完全不相交才算季度外（如 `DLV-26` 在 2027 Q1 为季度外）。
- 派生跨度仅取 RND 特性日期；特性全部无日期则需求显示未排期；门槛仍会因缺日期错误而拦截（零错误）。
- 团队视图不展示未关联产品需求的特性/待关联故事；它们仍在追溯检查与个人视图中可查。
- 成员筛选不改门槛；不匹配成员的特性条/故事点/任务点隐藏，有可见后代的非匹配特性条淡化保留；需求条跨度始终基于全部 RND 特性。
- 紧凑总览调整（用户反馈“太长”后）：原逐行 Tree 不再出现；每行需求同时铺开需求条、所有特性条、故事/任务开始点；条/点悬停看负责人、日期、具体问题文案，点击打开抽屉；时间轴按合格需求实际跨度展开。
- “团队计划”仍是独立入口，默认首页未切换；认证未改。

### 10.4 发布包与 live 服务（团队视图）

- 重新构建 `../traceboard-1.0.0-offline.zip`（约 44.8 MB），解压文件数 **179**；SHA-256 见 `../traceboard-1.0.0-offline.zip.sha256`。
- 全新解压 → `setup-offline.ps1`（22 个 wheel 离线安装）→ `run.ps1 -Port 8795` → `qa/release_smoke.mjs` 通过：`RELEASE_SMOKE_OK demo groups=6 rows=47 checks=8/4/2/6/6 ticketChips=6 redRows+ownerBar=true teamViewGate=true personalTimeline=true sprintLoad=80h`；无 console/外部请求错误。截图 `qa/release-smoke-team.png` 为团队视图门槛状态，`qa/release-smoke.png` / `qa/release-smoke-sprint.png` 保持。
- team-view 只改前端静态产物；后端进程已重启/启动 live `18080`（读取新的 `frontend/dist`，原数据与数据库保留）；无新增 PingCode 写入。
