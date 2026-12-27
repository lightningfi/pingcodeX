# 校验规则、纳入范围与数据口径

本文档是 Traceboard 规划引擎的行为契约，与 `backend/app/planning.py`、`backend/tests/test_planning.py` 保持一致。

## 1. 数据模型与角色

Traceboard 不复刻一套工作项模型，而是读取 PingCode 的产品管理数据与项目工作项，再为它们赋予追溯角色：

| 角色 | 来源 | 说明 |
| --- | --- | --- |
| 工单（来源上下文） | PingCode 产品管理 `tickets` | 客户/内部反馈；经产品评审后转为产品需求。作为来源信息展示和搜索，不参与日期、负责人、预估检查 |
| 产品需求 `requirement` | PingCode 产品管理 `ideas` | 追溯根节点；日期取 `plan_at.from / plan_at.to`，负责人取 `assignee`；没有预估值字段 |
| 特性 `feature` | 研发项目（如 RND）工作项类型映射 | 由研发项目承载；通过 PingCode 原生产品需求关联挂到产品需求 |
| 用户故事 `story` | 交付项目（如 Acme 交付平台）工作项类型映射 | 通过 Traceboard 本地交付关联挂到特性 |
| 任务 `task` | 交付项目工作项类型映射 | 沿 PingCode 原生父子关系挂在故事下，可多层嵌套 |
| 其他 `other` | 已配置项目内未映射的类型 | 若作为已纳入节点的原生子项出现，仍展示并参与检查，但不作为追溯锚点 |

配置上，一个工作区选择一个**产品**（需求来源）、一个承载特性的**研发项目**、一个或多个**交付项目**。研发项目不能同时是交付项目；同一类型不能同时承担两个角色。

### 追溯边

1. **工单 → 产品需求**：PingCode 原生 `ticket ↔ idea` 关联（来源工单展示在产品需求标题下）。
2. **产品需求 → 特性**：PingCode 原生 `idea ↔ workitem` 关联；由产品管理侧维护，Traceboard 只读取。
3. **特性 → 用户故事**：Traceboard 本地交付关联（`links` 表），只写入本服务 SQLite。
4. **父子工作项**：PingCode 原生 `parent_id`（同一项目内），包括故事下的任务及多层嵌套任务。

本地关联有效的条件：特性与故事都在当前缓存中，且角色分别为 `feature` / `story`。指向缺失工作项、角色错误或已不在缓存中的关联会在关联页标记为“已失效”，在计算中被忽略，**不会自动删除**。

同一用户故事可以被多个特性关联（多对多），会在各特性分支下重复展示；其日期约束需要分别对每个关联特性满足。问题计数按唯一问题 ID 去重，不按出现次数重复计数。

## 2. 周期纳入范围

### 2.1 季度视图

- 季度窗口为自然季度首日至末日（含边界）。
- 产品需求（`plan_at`）或任一工作项自身的日期区间与季度窗口相交，即视为“本周期内”。
- 只要**根产品需求或它的任一后代**在本周期内，整条追溯链都会纳入该季度看板。后代包括：原生子项、产品需求关联的特性、本地关联的故事及其全部原生子树。
- 因祖先位于已纳入的链上而进入视图、但自身日期不与周期相交的节点会被标记为「周期外」。这能保留上下文并暴露“父项在本季度、子项跑出季度”等边界。
- 没有任何后代或自身与季度相交的根产品需求不会出现在该季度。

### 2.2 Sprint 视图

- 迭代来自工作项引用中的 `sprint`（`id / name / start / due / status`）。
- 多个项目中的迭代按**起止自然日完全相同**聚合为一个 Sprint 窗口；窗口记录合并后的全部 `sprint_ids`。
- 周期 ID 形如 `sprint:YYYY-MM-DD:YYYY-MM-DD`。
- 默认窗口选择顺序：今天落在起止内的 active 窗口 → 最早的 upcoming 窗口 → 最近的 closed 窗口；手动选择的窗口按相同规则计算。
- **只把工作项自身 `sprint.id` 属于该窗口 `sprint_ids` 的项视为 Sprint 承诺项**；仅日期相交不再算作 Sprint 承诺。
- 树结构只保留通向承诺项的路径：产品需求、特性、非承诺故事等祖先可保留为**追溯上下文**（`context_only=true`、`in_cycle=false`），但不对它们执行问题检查、也不计入成员负荷。
- 非承诺的兄弟分支被裁掉，不进入 Sprint 看板；季度视图的完整追溯链逻辑不变。
- 若所选项目没有任何带完整起止日期的迭代引用，Sprint 视图显示空状态并提供返回季度视图的入口。

### 2.3 未纳入的独立特性与故事

- **未关联产品需求的特性**：没有产品需求关联（也没有位于已关联特性之下的特性祖先）的特性，作为单独分支展示，仍检查日期、负责人、工时，并继续展开它关联的故事。
- **待关联特性的用户故事**：没有被任何合法特性关联的用户故事。仅当其自身子树与所选周期相交时，出现在“待关联特性的用户故事”区域；它的任务仍会展示和检查。

## 3. 硬检查（错误，红色）

检查对象：季度视图为看板内全部节点；Sprint 视图仅为 Sprint 承诺项（`in_cycle=true`），保留的追溯上下文祖先不检查、不计数。新增的「拆分闭环」「Sprint 任务窗口」规则如下，基础规则保持。

### 3.1 时间合法性

所有看板内节点（产品需求、特性、故事、任务及 `other` 子项）都执行：

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `MISSING_START` | 错误 | 开始日期缺失或无法解析（产品需求取 `plan_at.from`） |
| `MISSING_DUE` | 错误 | 完成日期缺失或无法解析（产品需求取 `plan_at.to`） |
| `DUE_BEFORE_START` | 错误 | 完成日期 < 开始日期 |

所有被展示的父子边（产品需求→特性、特性→故事、原生父子边）执行：

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `CHILD_START_BEFORE_PARENT` | 错误 | 子项与父项/关联特性的开始日期都存在，且子项开始日期 < 父项开始日期 |
| `CHILD_DUE_AFTER_PARENT` | 错误 | 子项与父项/关联特性的完成日期都存在，且子项完成日期 > 父项完成日期 |

日期口径：

- PingCode 时间戳按 `PLAN_TIMEZONE`（默认 `Asia/Shanghai`）转换为**自然日**后比较；同一天视为满足约束。
- 缺少某一方日期时，包含关系无法判定，只报告缺失日期，不再重复报告包含关系。
- “子项早于父项开始”或“子项晚于父项完成”归属于子项所在行，并带 `related_workitem_id` 指向父项/关联特性；共享故事在不同特性下拥有各自的边级问题。
- 工单没有排期字段，不参与上述检查。

### 3.2 负责人

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `ASSIGNEE_MISSING` | 错误 | 节点 `assignee` 为空，或没有可用的姓名/ID |

适用于看板中出现的产品需求、特性、故事、任务及 `other` 子项。

### 3.3 预估工时

仅对**项目工作项**（特性、故事、任务、`other`）取 `properties.estimated_workload`；产品需求没有该字段，不参与检查：

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `ESTIMATE_MISSING` | 错误 | 字段不存在、`null` 或空白字符串 |
| `ESTIMATE_INVALID` | 错误 | 字段不是有限数字，或 ≤ 0 |

- 有效数值 `> 0` 视为“已登记”；单位沿用 PingCode `estimated_workload` 配置（通常为小时），Traceboard 不做换算。
- 汇总接口中的预估合计为已登记有效数值直接相加，不做父子去重；界面不显示 KPI 或总工时统计。

### 3.4 拆分闭环（仅季度规划）

不设产品目标工时/预算；自动按层级汇总**直接子项**：

- `feature` 的直属 `story` 预估合计 ↔ 特性预估；
- `story` 的直属 `task` 预估合计 ↔ 故事预估。

每个特性/故事节点返回 `rollup`：`child_role`（`story` / `task`）、`child_count`、`estimated_child_count`、`missing_estimate_count`、`child_estimate_hours`、`parent_estimate_hours`、`delta_hours`、`ratio_percent`、`under_threshold_percent`、`status`（`ok | over | under | incomplete | unknown`）。

| 规则/状态 | 级别 | 触发条件 |
| --- | --- | --- |
| `CHILD_ESTIMATE_OVER` | 错误 | 父项预估有效、所有直属子项均已估，子项合计 > 父项预估 |
| `CHILD_ESTIMATE_UNDER` | 提醒 | 子项合计 < 父项预估 × `estimate_under_percent`%（默认 95%），仍可能有漏拆/偏乐观 |
| `status=incomplete` | 无法核算（不另增 issue；缺预估子项自身已有 `ESTIMATE_MISSING`） | 至少一个直属子项缺/无效预估 |
| `status=unknown` | 无法核算 | 父项自身无有效预估 |
| `status=ok` | — | 已估子项合计介于阈值与父项预估之间 |

- 无任何直属子项的节点不生成 `rollup`；拆分完整性仍由「故事未拆解任务」「特性未关联故事」等追溯提醒负责。
- 超出/低于问题挂在**父项节点**的 `issues`，`category=delivery`，因此负责人条与红色/暖红行跟随父项负责人。
- 阈值在数据源设置中配置；超出始终按错误，低于才按阈值提醒。

### 3.5 Sprint 任务窗口与成员负荷（仅 Sprint 规划）

仅对 Sprint 承诺项中的**任务**检查窗口（故事日期不作窗口规则）：

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `SPRINT_TASK_OUTSIDE_WINDOW` | 错误 | 任务有效排期完全在 Sprint 窗口外（完成日 < Sprint 开始日 或 开始日 > Sprint 结束日） |
| `SPRINT_TASK_DUE_AFTER_WINDOW` | 提醒 | 任务开始不晚于窗口，但完成日 > Sprint 结束日 |

- 提前开始但完成不晚于结束：不报；缺日期/日期非法沿用基础规则。
- **成员负荷**只汇总承诺项中的叶子任务（`role=task`）预估，故事预估不参与，避免重复计算；返回 `sprint_load`：标准、`workdays`、`capacity_hours`、`item_count`、`task_count`、`estimated_task_count`、`missing_estimate_task_count`、`people[]`。
- 容量 = Sprint 窗口内的工作日数 × `capacity_hours_per_day`；工作日按周一至周 `capacity_workdays_per_week` 计（5=周一至周五，6=含周六，7=含周日）；不含法定节假日与请假。
- 成员状态：`over`（工时比例 > `capacity_over_percent`%）、`near`（≥ `capacity_near_percent`%）、`ok`、`no_tasks`（有承诺但无叶子任务）。缺预估的任务只计入 `missing_estimate_tasks`，不进入工时分母。
- 默认标准：每日 8h、每周 5 天、接近满载 90%、超载 100%、拆分低于父项提醒 95%。保存设置沿用现有流程（保存会清空同步标记，需重新同步后进入看板）；无需再次修改标准或重建缓存。

## 4. 追溯完整性（提醒，黄色）

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `REQUIREMENT_NO_FEATURE` | 提醒 | 产品需求没有关联任何特性（原生 `idea ↔ workitem` 关联） |
| `FEATURE_NO_REQUIREMENT` | 提醒 | 特性自身及原生父链都没有关联到任何产品需求；该分支列入“未关联产品需求的特性” |
| `FEATURE_NO_STORY` | 提醒 | 特性没有合法的本地交付关联指向用户故事 |
| `STORY_UNLINKED` | 提醒 | 用户故事没有来自任何合法特性的本地关联；列入“待关联特性的用户故事” |
| `STORY_NO_TASK` | 提醒 | 用户故事的原生后代中没有任何角色为任务的工作项 |

提醒不会覆盖错误：一个节点可以同时有错误和提醒；界面显示红色错误标签与黄色提醒标签，检查筛选上的数字是问题筛选计数，不是 KPI。

界面渲染约定：

- **问题行整行着色**：含错误的行整行红色底，仅含提醒的行整行暖红底；问题根源在父级时（如产品需求缺少特性、未关联产品需求的特性、待关联故事根节点），对应分组标题也使用红色/暖红底，而不只是小标签变色。
- **问题负责人快筛**：工具栏列出当前检查类别下“有问题的节点”的负责人及去重问题项数（含“未分配”）。点击某位负责人（或直接点击问题行负责人）会同时启用“只看问题项”，并将负责人筛选设为该人；再次点击已激活的负责人条可取消。“只看问题项”开关可单独保留负责人筛选而关闭问题项限制；“清除筛选”重置全部条件。
- 问题负责人计数按去重后的受影响节点数统计，不是问题实例数；当前检查类别变化时，负责人条与计数随之更新。

## 5. 问题模型与汇总接口

每个问题实例：

```json
{
  "id": "CHILD_DUE_AFTER_PARENT:DLV-4:RND-2",
  "rule": "CHILD_DUE_AFTER_PARENT",
  "category": "schedule",
  "severity": "error",
  "workitem_id": "workitem-id",
  "related_workitem_id": "parent-id",
  "title": "子项晚于父项完成",
  "message": "DLV-4「邮件渠道工单导入与去重」完成于 2027-03-05，晚于关联特性 RND-2「网页在线会话与邮件渠道统一接入」 的完成日期 2027-02-26。"
}
```

- 节点级问题 ID：`规则码:节点ID`；边级问题 ID：`规则码:子项ID:父项ID`。
- `category`：`schedule | assignee | estimate | traceability | delivery`。`delivery` 只用于季度拆分闭环问题；Sprint 任务窗口问题归入 `schedule`。
- 排序：错误先于提醒 → 类别顺序（时间 → 负责人 → 工时 → 追溯 → 拆分闭环）→ 规则码 → 问题 ID。

`GET /api/board` 的 `summary` 仍为机器客户端提供去重汇总，便于脚本与旧版 API 使用：

- `total_items` / `by_role`：纳入周期的去重节点数（含产品需求）与角色拆分。
- `issue_counts`：问题实例数（含 `delivery`）；`affected_items`：受影响去重节点数（含 `delivery`）。
- `assignee` / `estimate` / `schedule` / `traceability`：负责人、预估、时间、追溯完整度等汇总；`estimate` 的分母只含项目工作项，不含产品需求。
- **以上汇总数字不在计划检查界面展示为 KPI 卡片**；界面只保留检查筛选计数、问题标签与追溯表。

## 6. 演示数据中的已知异常（用于验收）

演示工作区以 2026-12-26 为“今天”的样例快照：

- 计划节点 50 个：4 条产品需求（Ship idea，`NOVA-101`…`NOVA-104`）、7 个特性、12 个故事、27 个任务；另有 8 张工单（6 张已转产品需求）与 12 条本地交付关联。
- 17 个错误、9 个提醒（在 14 个旧错误/6 个旧提醒基础上，新增 `CHILD_ESTIMATE_OVER` 3 个、`CHILD_ESTIMATE_UNDER` 3 个）。
- 示例：
  - `CHILD_DUE_AFTER_PARENT`：`ATLAS-307 → NOVA-204`、`ORBIT-304 → NOVA-201`
  - `CHILD_START_BEFORE_PARENT`：`ATLAS-305 → NOVA-202`、`ATLAS-309 → NOVA-205`、`NOVA-204 → NOVA-102`（产品需求→特性边）
  - `DUE_BEFORE_START`：`ORBIT-407`
  - `MISSING_START` / `MISSING_DUE`：`NOVA-206`
  - `ASSIGNEE_MISSING`：`ATLAS-312`、`ATLAS-406`、`ATLAS-414`、`ORBIT-402`
  - `ESTIMATE_MISSING`：`ORBIT-311`、`ORBIT-403`
  - `REQUIREMENT_NO_FEATURE`：`NOVA-104`
  - `FEATURE_NO_REQUIREMENT`：`NOVA-207`
  - `FEATURE_NO_STORY`：`NOVA-203`、`NOVA-206`
  - `STORY_NO_TASK`：`ORBIT-304`
  - `STORY_UNLINKED`：`ORBIT-311`
  - `CHILD_ESTIMATE_OVER`：3 个特性/故事拆分预估超出父项；`CHILD_ESTIMATE_UNDER`：3 个低于 95% 提醒阈值
  - 共享故事：`ATLAS-320` 同时服务 `NOVA-201` 与 `NOVA-202`；`ATLAS-312` 的描述包含编号 `NOVA-203`，因此产生一条智能候选。
  - 产品需求不参与预估检查（例如 `NOVA-101` 的 `estimate_applicable=false`）。
- 演示工单：`NOVA-T101`/`NOVA-T102` → `NOVA-101`，`NOVA-T103`/`NOVA-T104` → `NOVA-102`，`NOVA-T105` → `NOVA-103`，`NOVA-T106` → `NOVA-104`；`NOVA-T107`、`NOVA-T108` 尚未转化。

> 演示数据只用于说明和验收，不代表任何真实公司的项目结构。真实环境验收数据见 [ACCEPTANCE.md](ACCEPTANCE.md)。
