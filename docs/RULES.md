# 校验规则、纳入范围与数据口径

本文档是 Traceboard 规划引擎的行为契约，与 `backend/app/planning.py`、`backend/tests/test_planning.py` 保持一致。

## 1. 数据模型与角色

Traceboard 不复刻一套工作项模型，而是读取 PingCode 的产品管理数据与项目工作项，再为它们赋予追溯角色：

| 角色 | 来源 | 说明 |
| --- | --- | --- |
| 工单（来源上下文） | PingCode 产品管理 `tickets` | 客户/内部反馈；经产品评审后转为产品需求。作为来源信息展示和搜索，不参与日期、负责人、预估检查 |
| 产品需求 `requirement` | PingCode 产品管理 `ideas` | 追溯根节点；日期取 `plan_at.from / plan_at.to`，负责人取 `assignee`；没有预估值字段 |
| 特性 `feature` | 研发项目（如 RND）工作项类型映射 | 由研发项目承载；通过 PingCode 原生产品需求关联挂到产品需求 |
| 用户故事 `story` | 交付项目（如 Acme 交付平台）工作项类型映射 | 按团队数据源的交付关系来源挂到特性：PingCode 标准「关联」（默认）、子工作项父子关系或本地手工兼容关联 |
| 任务 `task` | 交付项目工作项类型映射 | 沿 PingCode 原生父子关系挂在故事下，可多层嵌套 |
| 其他 `other` | 已配置项目内未映射的类型 | 若作为已纳入节点的原生子项出现，仍展示并参与检查，但不作为追溯锚点 |

配置上，一个工作区选择一个**产品**（需求来源）、一个承载特性的**研发项目**、一个或多个**交付项目**，以及 `delivery_mode`（特性如何连接交付故事）。研发项目不能同时是交付项目；同一类型不能同时承担两个角色。

### 追溯边

1. **工单 → 产品需求**：PingCode 原生 `ticket ↔ idea` 关联（来源工单展示在产品需求标题下）。
2. **产品需求 → 特性**：PingCode 原生 `idea ↔ workitem` 关联；由产品管理侧维护，Traceboard 只读取。
3. **特性 → 用户故事**：由团队设置 `delivery_mode` 决定：
   - `relation`（默认）：PingCode 工作项标准「关联」（`GET /v1/project/work_items/{id}/relations?relation_type=relate`），只保留指向当前交付项目「用户故事」的 `relate` 目标；
   - `parent`：PingCode `parent_id` 跨项目父子关系，要求特性是父项、交付项目的工作项被配置为「用户故事」；
   - `local`（兼容）：Traceboard 本地手工关联（`links` 表），只写入本服务 SQLite。
4. **父子工作项**：PingCode 原生 `parent_id`；同一交付项目内用于故事下的任务及多层嵌套任务，`delivery_mode=parent` 时也用于跨项目的特性 → 故事。

只有当前 `delivery_mode` 选中的关系来源参与追溯树；其他来源不混用。无论使用哪种来源，都要求特性与故事都在当前缓存中且角色分别为 `feature` / `story`。本地关联页会把指向缺失工作项、角色错误或已不在缓存中的记录标记为“已失效”，计算中忽略且**不会自动删除**。

同一用户故事可以被多个特性关联（多对多），会在各特性分支下重复展示；其日期约束需要分别对每个关联特性满足。问题计数按唯一问题 ID 去重，不按出现次数重复计数。

## 2. 周期纳入范围

### 2.1 季度视图

- 季度窗口为自然季度首日至末日（含边界）。
- 未显式指定季度时的默认值：真实团队若当前季度结束日距今天不超过 30 天，默认下一季度，否则当前季度（如 2026-12-01 至 2026-12-31 默认 2027-Q1）；演示工作区保持当前季度。用户可手动覆盖。
- 产品需求（`plan_at`）或任一工作项自身的日期区间与季度窗口相交，即视为“本周期内”。
- 只要**根产品需求或它的任一后代**在本周期内，整条追溯链都会纳入该季度看板。后代包括：原生子项、产品需求关联的特性、本地关联的故事及其全部原生子树。
- 因祖先位于已纳入的链上而进入视图、但自身日期不与周期相交的节点会被标记为「周期外」。这能保留上下文并暴露“父项在本季度、子项跑出季度”等边界。
- 没有任何后代或自身与季度相交的根产品需求不会出现在该季度。

### 2.2 Sprint 视图

- 迭代窗口来自同步缓存的项目迭代列表 `sprints`（`GET /v2/pjm/sprints`，按项目保存）；工作项自身的 `sprint` 引用仍用于判断 Sprint 承诺项。
- 多个项目中的迭代按**起止自然日完全相同**聚合为一个 Sprint 窗口；窗口记录合并后的全部 `sprint_ids`。
- 周期 ID 形如 `sprint:YYYY-MM-DD:YYYY-MM-DD`。
- 默认窗口选择顺序：今天落在起止内的 active 窗口 → 最早的 upcoming 窗口 → 最近的 closed 窗口；手动选择的窗口按相同规则计算。
- **只把工作项自身 `sprint.id` 属于该窗口 `sprint_ids` 的项视为 Sprint 承诺项**；仅日期相交不再算作 Sprint 承诺。
- 树结构只保留通向承诺项的路径：产品需求、特性、非承诺故事等祖先可保留为**追溯上下文**（`context_only=true`、`in_cycle=false`），但不对它们执行问题检查、也不计入成员负荷。
- 非承诺的兄弟分支被裁掉，不进入 Sprint 看板；季度视图的完整追溯链逻辑不变。
- 若所选项目没有任何带完整起止日期的迭代窗口，Sprint 视图显示空状态并提供返回季度视图的入口。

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
- 容量 = 所选迭代窗口内的工作日数 × 8h；工作日按周一至周五计。工作日与容量均由迭代开始/结束日期自动计算，不再允许手工填写每日工时或每周工作天数；不含法定节假日与请假。
- 成员状态：`over`（工时比例 > `capacity_over_percent`%）、`near`（≥ `capacity_near_percent`%）、`ok`、`no_tasks`（有承诺但无叶子任务）。缺预估的任务只计入 `missing_estimate_tasks`，不进入工时分母。
- 自动标准：每日 8h、每周 5 个工作日；仅接近满载 90%、超载 100%、拆分低于父项提醒 95% 作为可配置阈值。保存设置沿用现有流程（保存会清空同步标记，需重新同步后进入看板）。

### 3.6 迭代设置（季度与 Sprint 视图）

仅检查交付项目中角色为「用户故事」或「任务」的工作项；项目没有任何迭代窗口时跳过检查。

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `SPRINT_NOT_ASSIGNED` | 错误 | 故事/任务未设置迭代，但项目存在可匹配的期望迭代 |
| `SPRINT_ASSIGNMENT_MISMATCH` | 错误 | 当前迭代与期望迭代不一致：故事按计划日期与实际迭代的重叠判断，任务应跟随父故事的期望迭代 |
| `SPRINT_EXPECTED_NOT_FOUND` | 错误 | 计划日期未落在交付项目的任何迭代窗口内，无法确定期望迭代 |

- 故事有已分配迭代且与计划日期重叠时，视为合理；否则期望迭代取与计划日期重叠天数最多的项目迭代。
- 任务优先期望与父故事一致；父故事无可确定迭代时回退到任务自身的日期匹配。
- 每条问题文案必须包含「期望迭代」：所属项目和迭代名、起止日期、工作日数与自动容量；无匹配窗口时明确说明计划日期不在任何迭代窗口内。

## 4. 追溯完整性（提醒，黄色）

| 规则码 | 级别 | 触发条件 |
| --- | --- | --- |
| `REQUIREMENT_NO_FEATURE` | 提醒 | 产品需求没有关联任何特性（原生 `idea ↔ workitem` 关联） |
| `FEATURE_NO_REQUIREMENT` | 提醒 | 特性自身及原生父链都没有关联到任何产品需求；该分支列入“未关联产品需求的特性” |
| `FEATURE_NO_STORY` | 提醒 | 特性在当前交付关系来源下没有合法的用户故事 |
| `STORY_UNLINKED` | 提醒 | 用户故事在当前交付关系来源下没有来自任何合法特性的挂接；列入“待关联特性的用户故事” |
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
- `category`：`schedule | assignee | estimate | traceability | delivery | iteration`。`delivery` 只用于季度拆分闭环问题，`iteration` 用于故事/任务的迭代设置问题；Sprint 任务日期窗口问题仍归入 `schedule`。
- 排序：错误先于提醒 → 类别顺序（时间 → 负责人 → 工时 → 追溯 → 拆分闭环 → 迭代设置）→ 规则码 → 问题 ID。

`GET /api/board` 的 `summary` 仍为机器客户端提供去重汇总，便于脚本与旧版 API 使用：

- `total_items` / `by_role`：纳入周期的去重节点数（含产品需求）与角色拆分。
- `issue_counts`：问题实例数（含 `delivery`、`iteration`）；`affected_items`：受影响去重节点数（含 `delivery`、`iteration`）。
- `assignee` / `estimate` / `schedule` / `traceability`：负责人、预估、时间、追溯完整度等汇总；`estimate` 的分母只含项目工作项，不含产品需求。
- **以上汇总数字不在计划检查界面展示为 KPI 卡片**；界面只保留检查筛选计数、问题标签与追溯表。

## 6. 演示数据中的已知异常（用于验收）

演示工作区以 2026-12-26 为“今天”的样例快照：

- 计划节点 50 个：4 条产品需求（Ship idea，`NOVA-101`…`NOVA-104`）、7 个特性、12 个故事、27 个任务；另有 8 张工单（6 张已转产品需求）与 12 条本地交付关联（演示团队使用 `local` 兼容模式）。
- 28 个错误、9 个提醒（在原有 17 个错误/9 个提醒基础上，新增 11 个 `iteration` 错误：5 个任务迭代与期望不一致、2 个未设置迭代、4 个计划日期未落在任何迭代窗口内）。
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

## 7. 团队计划 · Plan 团队视图（默认）口径

2026-12-27 与用户确认并实现；该视图属于「团队计划」`/team` 的 Plan，不改变追溯检查的规则。

- **入口**：Plan 下切换 `团队视图（默认）｜个人视图`；现有成员泳道时间轴保留为个人视图；Sprint 仍为成员泳道。
- **逐条排期总览**：每个产品需求先占一条绿色派生跨度条；其下 RND 特性、用户故事、任务**各占一条横条**，按各自排期跨度绘制。**每条最左侧显示负责人头像**（圆形 `initials`，背景为成员个人色；任务条已用个人色填充，头像改为白底 + 个人色文字；未分配为灰色“？”），头像后依次是「编号 + 名称」。层深用颜色与条高区分，不缩进条的位置（位置由日期决定）。父子内容默认全部直接可见；不因缺故事/缺日期隐藏（不满足门槛的需求整组进入下方门槛列表）。日期只有单边或缺失时不画跨度条，改为左侧一行「头像 编号 名称 未排期」。
- **派生跨度**：产品需求开始 = 所属 RND 特性中最早开始日 `min(feature.start)`；完成 = 最晚完成日 `max(feature.due)`。只取 RND 特性自身日期；未填日期的特性不参与派生并显示未排期；全部特性无日期时需求显示未排期，不回退使用 Ship 产品需求的 `plan_at`。
- **时间轴**：按展示需求的实际跨度展开，可能早于或晚于所选季度的首尾（真实 2027 Q1 视图的轴从 2026-12-14 开始；只要需求满足门槛，其完整派生跨度不被季度边界裁掉）；季度内判定仍用 `in_cycle`。
- **角色色与个人色**：产品需求条绿色、特性条青色、故事条蓝色、任务条用成员个人色；成员个人色按成员 ID 稳定分配，用于头像、左侧色条与成员 chip；未分配用中性灰。**有提醒的条加暖色描边，不覆盖角色/个人色**；需求行显示“N 个提醒”汇总 chip。
- **条内文字按条宽截断**：头像之后显示编号与名称，文字超出条宽用省略号；条窄到放不下名称时优先保留编号，头像始终位于条的最左侧。悬停任意条显示负责人、日期与具体问题文案（title）；**点击条打开原有详情抽屉**；**点行末箭头就地展开内嵌详情面板**（类型、负责人、排期与天数、状态、预估工时、Sprint、所属父项、错误与提醒全文，并可打开抽屉或在 PingCode 打开）。
- **成员快速筛选（顶部 chip）**：
  - 点姓名/头像 = 只看该成员（再点取消）；
  - 点眼睛 = 屏蔽/恢复该成员（可多人组合）；
  - “全部显示”清除全部成员筛选；
  - 筛选只影响特性/故事/任务：隐藏不匹配成员的条行，并在需求行标注「成员筛选已隐藏 N 行」；需求组若没有任何可见子行则不绘制；需求条与派生跨度始终按全部 RND 特性计算，不随筛选变化；
  - 成员 chip 只包含可展示分支内有工作项的成员（需求根自身不计入成员 chip）；未分配如有则单列。
- **展示门槛（硬条件）**：该产品需求下**所有子项（特性、故事、任务）都在所选季度内**（`in_cycle=true`，即日期与季度相交，不要求完全落在季度首尾之内）且**没有任何错误级问题**，才在团队视图展示该需求。**提醒（warning）不阻止展示**。
  - 无法展示时不再绘制需求行；显示紧凑的一行「暂不展示的产品需求」卡片及原因摘要：存在错误（按标题计数）、季度外子项（列前三个 key 及总数）、未关联任何 RND 特性、另有提醒数（不阻止展示）；悬停卡片可看完整原因与派生跨度。
  - 卡片提供「去追溯检查」→ `/board?view=quarter&period=<当前季度>&focus=<需求id>`，自动滚动并高亮对应追溯分支；用户可在追溯检查调整数据后返回团队视图。
  - 门槛只针对产品需求根；未关联产品需求的 RND 特性、待关联故事不进入团队视图（仍在追溯检查/个人视图中展示）。
- 演示工作区 2026 Q4 当前没有满足门槛的产品需求（4 条全部显示门槛原因）；真实 2027 Q1 有 `ACME-2`、`ACME-5` 满足门槛，各成一个需求组：1 条需求条 + 2 条特性条 + 4 条故事条 + 8 条任务条，每条带负责人头像（合计 30 个）；提醒条 4 条；`ACME-1`、`ACME-3`、`ACME-4`、`ACME-6` 显示一行门槛原因。

## 8. 多人共用时的刷新任务队列（2026-12-28）

本节只描述数据刷新，不改变认证与权限：当前仍然是每个浏览器各自用 PingCode 个人 PAT 登录；同一 API 根地址下的登录用户共享一份工作区缓存。

- **单任务槽**：每个工作区同一时间只允许一个 `running` 刷新任务；没有第二排队位。任务进行中任何再次触发（无论哪个用户）都返回同一个 job id（`POST /api/sync/jobs` 返回 `reused:true`），不会再访问 PingCode。
- **触发入口**：`/team` 与 `/board` 的「刷新数据」、`SYNC_REQUIRED` 错误态的「立即同步数据」、设置页「立即同步」、设置页「保存并同步」都通过同一任务槽；`POST /api/sync` 作为外部脚本的同步等待兼容接口，仍使用同一任务槽。
- **刷新中不影响旧缓存**：远程读取全部在内存完成；读取期间数据库保持旧快照，看板/团队页可继续读取旧数据。全部成功后才在一个 SQLite 事务中发布工作项、产品需求/工单/关系与同步元数据，并释放任务槽。
- **进度可见**：任务对象包含 `status / phase / progress / started_by / started_at / updated_at / finished_at / result / error`；`GET /api/sync/status` 返回 `{active,last}`。所有已打开页面通过自适应可见标签页轮询（任务运行中约 1.5 秒、空闲约 5 秒）显示顶部全局进度条（百分比、阶段、发起人），隐藏标签页暂停、重新可见或聚焦时立即检查。
- **全员刷新**：任一任务成功完成后，所有页面依据 `last.id` 去重，弹出全局消息「数据已刷新…所有页面已更新」，当前页静默重新读取数据（`/board`、`/team`、`/links`）并保留搜索、筛选、展开等本地状态；不强制整页 reload。`/settings` 通过 session 刷新同步时间/同步标记。
- **失败**：任务 `failed` 时释放任务槽，记录安全 `error = {status, code, message}`；不提交旧缓存的新版本，所有页面收到错误提示但不刷新旧数据。页面上一次失败后允许再次触发。
- **边界**：任务槽与最近任务状态在单进程内存中，当前部署固定单 Uvicorn worker；多 worker/多实例部署需要共享队列与状态存储。按用户确认暂不加角色校验，任何已登录用户都可触发刷新和保存配置。

## 9. 规划白板 P0（Excalidraw · 2026-12-28）

- **定位**：`/whiteboard` 是 Miro 风格 Scrum 规划白板的第一阶段：可自由画/排/拖的 Excalidraw 画布 + PingCode 工作项卡片 + 共享保存；不是追溯检查/团队视图的替代，也不修改后两者规则。
- **工作项卡片**：从当前季度看板缓存生成（可在左栏切换季度、筛选角色、搜索）；每张卡片是动态高度、原生 Excalidraw 元素组；`customData.traceboard.kind="pingcode-workitem"` 绑定 `itemId/key/role/title/htmlUrl`。**需求卡**必须直接显示全部直接特性的 `key + 标题 + 特性负责人 + 预估工时`，并给出特性数量与「特性预估合计 Xh」（缺失预估标注数量）；**用户故事卡**必须直接显示全部子任务（含嵌套递归）的 `key + 标题 + 负责人 + 预估工时`，并同时显示「故事预估 Xh/未填 · 子任务合计 Yh（缺预估数）」；特性/任务卡显示自身预估。负责人/预估缺失时明确显示「未分配/未填」。工作项内容与负责人/预估来自**添加卡片时的缓存快照**，后续数据刷新不会自动改写已添加卡片（可重新添加；同一 item 已存在时禁止重复添加）；**不写回 PingCode**，也不改变任何工时/状态数据。
- **PingCode 状态**：卡片拖到「待办/进行中/评审中/已完成」列只改变白板场景；不映射、不同步、不回写 PingCode 工作项状态；Scrum 四列只是本地模板背景。
- **点击跳转 PingCode**：仅有有效 `http(s)://` `html_url` 的卡片可跳转（真实 PingCode 数据有；演示工作项无有效绝对 URL，不生成假链接）。短按单击画布卡片（左键、目标为画布交互层、位移≤6px、≤800ms）在新标签打开该工作项的 PingCode `html_url`；拖动超过阈值只移动卡片，不跳转；点工具栏/属性面板/空白不触发。背景元素设置 Excalidraw `link`，左栏选中卡片面板显示「在 PingCode 打开 ↗」；点击侧栏工作项名称/详情按钮打开本地 `NodeInspector`（抽屉也有官方链接）。跳转只打开浏览器标签，不改变白板或 PingCode。
- **保存与并发**：每个工作区一张共享白板，保存 Excalidraw 场景 JSON 到本地 SQLite `whiteboards` 表；编辑后约 1.1 秒自动保存，也可手动「立即保存」；`base_version` 乐观锁，保存前其他用户已写入则本页进入冲突态并暂停自动保存；必须显式选择「加载最新版本（放弃本地更改）」或「用我的内容覆盖最新版本」，不静默覆盖。冲突加载会丢弃本地未保存更改；未保存离开时浏览器弹出 beforeunload 提醒。
- **P0 边界**：共享保存，**不是实时协作**；没有房间、WebSocket/Socket.IO、多人光标、在线成员、操作广播或自动合并；别人的新保存要手动「重新加载」/刷新页面才看到。每工作区仅一张白板；没有多白板列表、权限隔离、历史版本浏览或 PingCode 写回。
- **资源与安全**：Excalidraw 0.18.1（MIT）前端依赖，路由懒加载；字体等 234 个静态文件自托管在 `/excalidraw-assets/fonts`；`/excalidraw-asset-path.js` 在 head 先于主模块执行，绕开 CSP 内联限制并把 Excalidraw 的 esm.sh 字体回退改写为本地 URL（页面零外部请求）；场景只存本服务 SQLite，沿用当前个人 PAT 会话；上限 15000 元素 / 约 16MB scene。

## 10. 2027-01-02 夜间迭代变更（实现口径）

- **成员工时汇总（`quarter_load` / `sprint_load`）**：只按负责人汇总**叶子任务**（`role=task`）的已登记预估；缺预估单独计数。`sprint_load` 仅统计 Sprint 承诺项，`quarter_load` 仅统计季度内 `in_cycle=true` 的节点。每名成员：`task_hours`、`leave_hours`、`base_capacity_hours`（工作日×8h）、`capacity_hours`（= base − 个人请假，下限 0）、`ratio_percent`、`status`（`over`/`near`/`ok`/`no_tasks`）；阈值沿用 `capacity_near_percent` / `capacity_over_percent`；未分配单独成组、不可设请假。
- **Sprint 请假工时**：`member_leaves(workspace_key, period_id, person_id, hours)`，`PUT /api/sprint/leaves` 仅团队创建者可用，`hours` 0–2000；季度请假 = 与该季度有交集的 Sprint 窗口的请假累计。
- **团队归属与权限**：`teams.created_by_id/name` 不可变（迁移前回填自 `configured_by_id`）；团队级写操作（配置、令牌、同步/刷新、白板旧接口、本地关联、改删团队、请假）校验 `TEAM_OWNER_REQUIRED`；新建团队 / 团队列表 / 切换对任意登录 SM 开放；`session.can_manage` 与 `/api/teams` 每项 `can_manage` 按当前工作区/团队创建者计算。
- **团队当前周期**：`team_periods(workspace_key, quarter_period, sprint_period)`，`PUT /api/team/periods` 仅创建者可设/清；`GET /api/board` 对非创建者强制使用设定的季度（季度视图）或迭代（Sprint 视图），忽略请求中的 `period`；未设置时按自动规则；响应的 `team_periods` 字段给出 `{quarter, sprint, locked}`。
- **团队 Logo**：`teams.logo_mime/logo_blob/logo_updated_at`；`GET /api/teams/{id}/logo` 返回图片、`PUT /api/teams/{id}/logo` 仅创建者可上传（PNG/JPEG/WebP/SVG，≤512KB，校验魔数）或清除；`team_public` 增加 `has_logo`、`logo_updated_at`。
- **白板多板模型**：`whiteboard_docs(id, workspace_key, kind[team|personal], quarter, owner_id, owner_name, shared, title, scene_json, version, ...)`。团队白板按季度隔离（`team:<quarter>` 语义）；个人白板默认私有、可 `shared=1` 共享给团队成员；匿名团队视图只能访问团队白板。旧 `whiteboards` 行迁移为 `quarter=''` 的 team 文档，首次按季度访问时自动归入该季度。默认打开团队当前季度（`team_periods.quarter` 或自动规则）。
- **白板权限**：`PUT /api/whiteboard`（团队季度白板）对所有团队成员（含匿名团队视图）开放，创建/更新走 `base_version` CAS；`PUT /api/whiteboards/{id}` 对团队白板与共享个人白板开放、私有个人白板仅创建者；`PATCH`/`DELETE /api/whiteboards/{id}` 仅个人白板创建者。Cookie 会话仍需 CSRF，匿名团队视图免 CSRF（以 `X-Team-Key` 或 `?team=` 解析团队）。
- **白板实时协作**：`WS /api/ws/whiteboard?kind=team&quarter=...&client=...`（或 `kind=personal&doc_id=...`；匿名附 `team=<team_id>`）。房间键 `team:<workspace>:<quarter>` / `doc:<id>`；消息：`presence{clients:[{id,name,color}]}`、`elements{elements,from}`（转发给同房间其他人，不回发发送者）、`saved{version,title,updated_at,updated_by_name}`（任一保存成功后广播，客户端同步版本）。前端本地变更 180ms 节流广播；收到远端元素时通过 `updateScene` 应用并跳过本地自动保存；`saved` 之外的持久化仍走 REST，`409 WHITEBOARD_VERSION_CONFLICT` 保留为断线兜底。
- **卡片点击与版式**：整卡单击只选中；只有当点击位置落在带 `customData.traceboardLink.url` 的元素内才打开链接——包括卡片底部「在 PingCode 打开 <编号> ↗」胶囊、左上角编号徽章、以及每个子任务/特性行（整行透明热区，文字为链接蓝并带 `↗` 与编号下划线）；链接元素携带 `{url, itemId, key, title}`，鼠标悬停时显示提示（在 PingCode 打开 <编号> + 标题），靠近视口边缘自动翻转。同一工作项可重复添加（每张为独立元素组）。卡片元素：编号徽章、角色名、标题、分隔线、负责人头像块、排期行、圆点指标/子项行、Link 胶囊；保留「负责人：」「特性 N 项 · 特性预估合计」「工时：故事 … · 子任务合计」文案。旧版本生成的已保存卡片（`customData.traceboard.cardRev` 缺失）在加载时会按当前缓存数据就地重建以补上编号/子项链接。
- **白板导出**：前端 `exportToBlob` 导出整张 PNG；`serializeAsJSON` 导出 `.excalidraw` 文件；不改动服务端数据。

## 11. 2027-01-02 令牌配置与权限报错口径

- **接口 → 所需权限映射**（`pingcode.py: _PERMISSION_HINTS`，401/403 的 `details.required_permission` 与提示文案均使用）：`/v2/myself` → 个人身份读取（access_token / 账号信息读取）；`/v2/pjm/projects` → 项目读取；`/v2/pjm/workitem/workitem_types` → 工作项类型读取；`/v2/pjm/workitems` → 工作项读取；`/v2/pjm/sprints` → 迭代读取；`/v2/ship/products` → 产品管理读取；`/v2/ship/tickets` → 产品管理 · 工单读取；`/v2/ship/ideas` → 产品管理 · 需求读取；`/v2/relations` → 产品管理 · 需求关联读取；`/v1/project/work_items/{id}/relations` → 工作项关联读取。
- **401 vs 403**：401 `PINGCODE_UNAUTHORIZED` 表示令牌无效/过期（如上游 code `100026` `'access_token'无效`）或缺少当前接口权限，文案同时给出上游 code/原因与当前接口所需权限；403 `PINGCODE_FORBIDDEN` 明确写出「当前令牌缺少『{required_permission}』权限」、接口路径与上游返回；两者 `details` 均含 `upstream_status/upstream_code/upstream_message/endpoint/required_permission`。
- **切换团队与失效团队令牌**：`POST /api/session/team` 默认仍使用目标团队自己的已存凭据（保持多团队令牌隔离）；仅当当前登录用户是目标团队创建者、会话与团队 `base_url` 相同，且探测目标团队已存令牌的 `/v2/pjm/projects` 或 `/v2/ship/products` 返回 401/403（令牌已失效/失权）时，才回退使用当前会话令牌并把该有效令牌写回团队凭据（与遗留共享工作区同步）。探测遇非鉴权错误（如网络/限流）不改用会话令牌。
- **配置页目录加载失败可恢复**：`SettingsPage` 在 `CATALOG_UNAVAILABLE` 状态仍向团队创建者展示「更新本团队令牌」表单，可直接替换失效令牌并重载目录，不再被困在错误页。

## 12. 用户、账号登录与 LDAP/AD（实现口径）

- **表结构**：`users(id, username, username_norm UNIQUE, display_name, email, source[local|ldap|pingcode], external_id, password_hash, is_platform_admin, status, created_at, updated_at, last_login_at)`；`team_members(team_id, user_id, role[owner|admin|member], created_at)` 主键 `(team_id,user_id)`。启动迁移把每个历史团队的 `created_by_id` 建成/复用 `source=pingcode` 用户并补 `owner` 成员行（username 冲突自动加后缀）。
- **会话**：所有登录会话携带 `user_id` 与 `auth_kind`（`pingcode` 为令牌登录、`user` 为账号登录）。PingCode 令牌登录仍把 `user` 保持为 PingCode 用户信息（前端/测试兼容），同时 upsert `source=pingcode` 用户并用 `user_id` 关联；账号登录的 `user` 为本地用户公开信息。`session_public` 增加 `login_methods{local_admin,ldap,pingcode}` 与 `auth_kind`。
- **管理权限**：`can_manage_team(team, session)`：演示会话/平台管理员（`users.is_platform_admin=1`）恒真；团队 `team_members` 角色为 `owner`/`admin` 为真；`pingcode` 来源用户 `external_id == teams.created_by_id` 为真；旧的未迁移会话回退到「`session.user.id == teams.created_by_id`」。`can_manage_workspace` 对 `pc:` 遗留工作区沿用 `can_manage_shared`，对无活动团队的账号会话取平台管理员标记。成员/只读用户可访问 `/teams` 但只能创建自己的团队并查看可进入的团队。
- **本地应急管理员**：启动时 `ensure_local_admin` 以 `TRACEBOARD_ADMIN_USERNAME`（默认 `admin`）查找 `source=local, external_id=用户名`；不存在则创建平台管理员，密码取 `TRACEBOARD_ADMIN_PASSWORD`，未设置时生成随机密码写入 `<data_dir>/admin-initial-password.txt`；已存在且显式设置了环境变量密码且哈希不匹配时更新密码。密码使用 scrypt（n=16384,r=8,p=1）哈希。
- **账号登录接口**：`POST /api/auth/login {username,password}`。先按 `source=local` 精确匹配本地账号（命中后不回落 LDAP）；未命中且配置了 LDAP 则调用 `ldap_auth.authenticate`：有 `LDAP_BIND_DN` 时先服务账号绑定 → 搜索用户条目（默认过滤 `(|(sAMAccountName={username})(userPrincipalName={username}))`，`{username}` 做 filter 转义）→ 用户 DN 二次绑定校验密码；否则用 `LDAP_USER_DN_TEMPLATE` 直连绑定。检查 AD `userAccountControl` 禁用位（0x2）与可选 `LDAP_REQUIRED_GROUP_DN`（`memberOf`）。LDAP 用户按 `(source='ldap', external_id)` upsert，`external_id` 取 `LDAP_EXTERNAL_ID_ATTR`（字节值转 hex）或用户 DN。服务/连接不可用返回 `503 LDAP_UNAVAILABLE`；凭证/禁用/不在组返回 `401 INVALID_CREDENTIALS`。
- **账号会话与团队令牌隔离**：`POST /api/session/team` 对账号会话保留团队自己已存的令牌；不执行「失效令牌回退当前会话令牌」自愈（该自愈仅用于 `auth_kind != 'user'` 的 PingCode 令牌登录），避免把 A 团队令牌写进 B 团队。`POST /api/teams` 由账号会话创建时团队初始令牌为空（不继承会话中其他团队令牌），创建者写入 `team_members owner`；保存数据源前通过 `PUT /api/teams/{id}/credential` 绑定该团队 PAT。`PUT /api/teams/{id}/credential` 对账号会话同样要求团队 owner/平台管理员，并做完整的目录读取校验。
- **匿名访问不变**：未登录访客仍通过共享工作区令牌（遗留共享工作区/默认团队）只读看板，白板按 `X-Team-Key`/团队视图允许匿名协作编辑；匿名与登录账号共享同一 `viewer_session` 合并逻辑（`viewer_session` 合并 cookie 的 `user_id` 与 `auth_kind`）。
- **离线依赖**：新增 `ldap3==2.9.1`（纯 Python wheel）及 `pyasn1==0.6.2`，已加入 `requirements*.txt/lock`、`vendor/wheels-{win,linux}` 与 `vendor/SHA256SUMS.txt`。

## 13. 团队令牌必填、令牌元数据与白板可见性（2027-01-02 实现口径）

- **账号创建团队必须绑定令牌**：`POST /api/teams` 对 `auth_kind=user` 的会话（本地管理员 / LDAP 账号）要求 `token` 字段，缺失返回 `422 TEAM_TOKEN_REQUIRED`；PingCode 令牌登录会话可省略（沿用登录令牌）。显式提供的令牌在**创建团队前**先走 `fetch_catalog` 校验（项目/类型/产品读取），失败则不建团队。
- **令牌元数据记录**：teams 表新增 `token_expires_at`（TEXT，操作员录入的有效期，PingCode Open API 不提供令牌自省端点）、`token_permissions`（JSON 数组）、`token_checked_at`。权限来自 `probe_token_permissions`：对 `/v2/myself`（个人身份读取）、`/v2/pjm/projects`（项目读取）、首个项目的 `/v2/pjm/workitems`（工作项读取）与 `/v2/pjm/sprints`（迭代读取）、`/v2/ship/products`（产品管理读取）、首个产品的 `tickets`/`ideas`（工单/需求读取）与首个需求的 `/v2/relations`（需求关联读取）做单页探测，探测成功即记入已确认权限列表（`check_read` 新增 params 参数）。`PUT /api/teams/{id}/credential` 同样校验并记录；`team_public` 仅对 `can_manage` 的查看者输出 `token_expires_at/token_permissions/token_checked_at`，匿名与普通成员不可见。
- **白板仅登录用户可用**：`viewer_session` 解析出的匿名团队视图（`_shared_viewer`）在 `whiteboard_view_session` / `whiteboard_editor_session` 处返回 `401 WHITEBOARD_LOGIN_REQUIRED`；`GET/PUT /api/whiteboard`、`GET /api/whiteboards`、`GET/PUT /api/whiteboards/{id}` 全部要求 cookie 会话。`WS /api/ws/whiteboard` 的 `ws_session_payload` 移除 `?team=` 与遗留共享工作区兜底，仅 cookie 会话可加入房间（否则 4401）。分享用户只能看**团队计划**（新增 `/team/<团队名>` 共享只读路由，匿名经 `resolveTeam` 固定 X-Team-Key 上下文后渲染 TeamPlanPage readOnly）与**追溯检查**（`/board/<团队名>`），前端 SharedViewerRoutes / AppShell 只读导航移除白板入口；团队卡片分享按钮提供「复制追溯链接」「复制计划链接」两个匿名只读链接。

## 14. 注册、双角色、个人令牌库与白板锁定（2027-01-02 实现口径）

- **角色模型**：`users.role ∈ {member, scrum_master}`；`is_platform_admin` 仅作为应急账号标记（不再是界面角色）。迁移：历史团队 owner/admin 成员与应急账号 → `scrum_master`，其余（LDAP 首登）→ `member`。`session_public` 输出 `role` 与 `is_platform_admin`。
- **开放自助注册**：`POST /api/auth/register {username,password,display_name?,role}`，用户名全局唯一（`409 USERNAME_TAKEN`），密码 scrypt 存储；同 IP 限速（注册 5 次/5 分钟、登录 10 次/5 分钟，`429 RATE_LIMITED`）。注册即自动登录；SM 注册后引导去「账号与令牌」绑令牌。
- **登录收敛**：`POST /api/auth/login` 先按 `source=local` 匹配，其次按用户名匹配任意带本地密码哈希的账号（兼容迁移的旧 PingCode owner），最后回落 LDAP。PingCode PAT 登录端点保留但**前端入口下线**（首页为「登录」+「注册」两个入口）。
- **个人令牌库**：`user_tokens(id,user_id,base_url,token_sealed,expires_at,permissions,checked_at,is_active,…)`。`POST /api/my/tokens` 绑定即校验（目录读取 + 8 类权限探测），**新令牌自动成为唯一生效令牌**（旧记录转为历史），并**同步更新所有 `source_token_id` 指向该用户令牌的团队**（替换团队加密凭据、刷新令牌元数据与引用）；响应含 `synced_teams`。历史（非生效）令牌可删除，生效令牌删除返回 `409 TOKEN_DELETE_FORBIDDEN`。
- **建团队**：仅 SM / 应急账号（成员 `403 TEAM_CREATE_FORBIDDEN`）。令牌来源优先级：表单手动粘贴（可选覆盖，创建前校验）> 用户生效令牌（自动，记录 `teams.source_token_id`）> 旧 PingCode 会话令牌（兼容）；均无则 `422 TEAM_TOKEN_REQUIRED`。
- **白板实时房间解析（修复）**：`ws_session_payload` 以 `?team=<团队id或名>` / `kind=personal&doc_id` 决定房间工作区——成员账号（cookie 无活动团队）与 SM 跨团队深链都能加入正确房间；匿名仍拒绝（4401）。此前仅认 cookie 工作区，导致成员被 4401 断开、只能手动刷新。
- **白板锁定**：`whiteboard_docs.locked_by_id/locked_by_name/locked_at`。`POST /api/whiteboards/{id}/lock {locked}`：团队板仅团队创建者（can_manage）、个人板仅 owner；CSRF 必需。锁定后**所有人**（含锁定者）编辑/改名/删除均返回 `423 WHITEBOARD_LOCKED`，仅锁定人可解锁；WS 房间广播 `{type:"lock",locked,locked_by_name}`，前端切换只读视图（viewModeEnabled + 遮罩）。
- **账号自助与应急兜底**：`PUT /api/my/profile`（显示名）、`PUT /api/my/password`（旧密码校验）。应急账号专属：`GET /api/admin/users`、`PUT /api/admin/users/{id}`（role/status）、`POST /api/admin/users/{id}/password-reset`（返回一次性新密码）、`POST /api/admin/teams/{id}/takeover`（应急账号成为团队 owner 并升级为 SM），非管理员 `403 ADMIN_REQUIRED`。
- **成员视图**：成员登录后导航仅「团队入口 + 账号设置」；团队页展示全部团队的只读入口卡（团队计划 `/team/<名>`、追溯检查 `/board/<名>`、规划白板 `/whiteboard/<名>`），无创建/编辑/删除/分享按钮。`viewer_session` 对任何带 cookie 的请求合并用户身份（成员在团队上下文中可协作白板）；匿名仍为 `_shared_viewer`。
- **旧账号迁移**：启动时 `migrate_legacy_pingcode_owners`：拥有团队的 `source=pingcode` 用户若无本地密码，生成随机密码写入 `<data_dir>/legacy-account-passwords.txt`（同应急管理员机制）；未拥有团队的旧 PingCode 用户不迁移。

## 15. 实时协作根因修复（websockets 依赖）+ 鼠标指针 + 通用启动入口（2027-01-02 实现口径）

- **根因（关键）**：`uvicorn==0.58.0` 未附带 WebSocket 协议实现，`requirements.txt` / `requirements.lock` 从未声明 `websockets` 或 `wsproto`，导致 uvicorn 对所有 `WebSocket /api/ws/whiteboard` 升级请求返回 **404（`Unsupported upgrade request`）**；单测走 Starlette ASGI 不经 uvicorn 协议升级，因此一直全绿，但真实浏览器 WS 完全连不上，只能靠 REST 自动保存 + 手动刷新。修复：`requirements.txt` 与 `requirements.lock` 增加 `websockets==16.0`，`vendor/wheels-win` 与 `vendor/wheels-linux` 各补离线 wheel 并更新 `SHA256SUMS.txt`；`Dockerfile` / `Dockerfile.offline` 装 lock 即自动具备 WS 能力。
- **鼠标指针协作**：`WS /api/ws/whiteboard` 新增 `pointer` 消息转发（`{type:"pointer", pointer:{x,y,tool}, button}` → 广播 `{...,from,name,color}`）；前端 `onPointerUpdate` 节流（45ms）发送，接收端维护 `collaborators` Map 并经 `Excalidraw.updateScene({collaborators})` 渲染他人光标与姓名；`presence` 变更清理离线光标；元素接收的 `remoteApplyingRef` 保护窗口延长至 120ms 以避免异步 `onChange` 把远程场景回环广播；元素广播节流 180→60ms；顶栏显示实时同步/重连状态。
- **团队名称品牌**：`/team/:projectKey`、`/board/:projectKey`、`/whiteboard/:projectKey` 三个团队深链路由统一 `setBrandOverrideTeam(response.team)`，顶栏显示当前团队名；`AppShell` logo 点击改为回到当前深链团队的计划页或团队入口 `/teams`，不再跳全局 `/team` traceboard 视图。
- **通用启动入口**：根路径 `/`（及 `/enter`、`/login`、`/register`）直接进入统一的「登录 / 注册」页（页签切换，注册可选 Scrum Master / 成员），已登录访问则进 `/teams`；移除 `RoleEntryPage` 角色选择页、`SetupPage` 旧令牌向导、demo 登录入口与顶栏「切换角色 / SM 登录」按钮；团队深链路由豁免 `mustChooseTeam` / `mustConfigure` / `memberLockedPath` 门控，成员可经 `/whiteboard/:projectKey` 进入白板协作（此前被重定向回 `/teams`）。

## 16. 令牌自动探测（免手工有效期）+ 阿里云风格登录页（2027-01-02 实现口径）

- **令牌自动探测**：`POST /api/my/tokens/probe {token}` 粘贴令牌即自动校验目录读取 + 8 类权限探测（`probe_token_permissions`）+ 读取 `/v2/myself` 归属身份，返回 `permissions`、`checks`、`identity`、`checked_at`、`expires_note`，不落库；`POST /api/my/tokens` 绑定同样返回 `identity` 与 `expires_note`。前端 `AccountPage` 在粘贴令牌后 450ms 防抖自动探测并展示「检测通过 / 归属身份 / 已确认权限 / 有效期说明」，探测通过前禁用绑定按钮。
- **免手工有效期**：PingCode Open API 无令牌自省端点（实测 12 个候选路径全 404，官方文档确认 PAT 有效期仅创建时展示一次），无法自动读取精确到期日。故移除所有手工有效期日期框（`AccountPage` / `SettingsPage` / `TeamsPage`），改为自动校验权限与归属身份 + 记录 `checked_at`，有效期栏说明「由 PingCode 管理（接口不提供查询）」。后端 `token_expires_at` 字段保留兼容但不再要求填写。
- **登录页布局重构（参考阿里云登录页）**：根路径统一登录入口改为 `.auth-layout`——顶部白色导航条（品牌 + 环境标签）+ 左侧白色登录卡片（下划线页签「密码登录 / 注册账号」、图标输入框、主色登录按钮、「前往注册 / 忘记密码」链接、「其他方式」分割线与说明）+ 右侧深绿渐变品牌宣传区（标语、特性卡、协作示意插画）；窄屏（≤980px）隐藏宣传区。保留全部既有 data-testid 与登录/注册逻辑。

## 17. 角色导航、SM 隔离与匿名只读白板（2027-01-02 实现口径）

- **SM 隔离**：`users.team_id`（member 所属团队）+ 迁移；`GET /api/teams` 对 SM 仅返回 `can_manage_team` 为真的团队（应急账号看全部），`POST /api/session/team` 拒绝切换到非自己创建的团队（`403 TEAM_SWITCH_FORBIDDEN`）；`is_regular_member` 仅认 `auth_kind=="user" && role=="member"` 且非平台管理员，避免误伤旧 PAT 兼容会话；`create_team` 会话透传 `role`/`is_platform_admin`。
- **成员单选团队**：`POST /api/my/team {team_id}`（仅 member）写入 `users.team_id` 并重建会话；`GET /api/team-options` 提供全部团队公开摘要供选择；`session_public` 增 `member_team_id`/`needs_team_selection`；member 无所属团队时前端强制进入 `/select-team`，禁止切换团队、创建团队与管理页。
- **匿名只读白板**：`whiteboard_view_session` 允许 `_shared_viewer` 读取团队白板，`whiteboard_editor_session` 拒绝匿名写（`401 WHITEBOARD_LOGIN_REQUIRED`）；`WS /api/ws/whiteboard` 允许匿名经 `?team=` 加入房间接收广播，但忽略其 `elements`/`pointer` 发送；个人白板对匿名仍私有（`personal_doc_visible` 拒绝）。
- **导航与入口**：顶部品牌处改为团队选择器（SM 可切换/创建团队、进入数据源令牌；member/匿名仅展示团队名）；导航按角色收紧——SM「团队计划/追溯检查/规划白板/配置数据源 + 登出」，member 与匿名「团队计划/追溯检查/规划白板」，匿名无登录/注册/登出展示；移除顶部「账号设置」「团队入口」常驻项，账号密码重置仅由登录页「忘记密码」展开指引。匿名团队分享深链（`/team|/board|/whiteboard/<团队名>`）不再依赖共享工作区配置即可打开。

## 18. 未配置数据源的团队对非 owner 封闭（2027-01-02 实现口径）

- **封闭规则**：`has_settings` 为假（尚未保存任务管理关系配置）的团队，仅其创建者 Scrum Master（`can_manage_team` 为真）与平台应急账号可访问；其他用户（普通成员、其他 SM、匿名分享链接访客）一律拒绝。owner 仍需能进入 `/settings` 完成数据源配置，故 `GET /api/catalog`、`PUT /api/settings`、`POST /api/sync` 保持对 owner 开放。
- **后端门控**：新增 `team_has_settings` 与 `ensure_team_configured_for_viewer(team, payload)`，违规返回 `403 TEAM_NOT_CONFIGURED`（"该团队尚未完成数据源配置，暂不可访问，请联系创建该团队的 Scrum Master 完成配置。"）。覆盖入口：`viewer_session`（团队深链 `team_ref` 分支与 cookie 活动团队分支，影响 `/api/board`、`/api/links`、`/api/link-suggestions`、`/api/board/export.csv`、`/api/sync/status`、`whiteboard_view_session` 全部白板端点）、`GET /api/teams/resolve`、`GET /api/catalog`、`GET /api/team-options`（仅返回已配置团队）、`POST /api/my/team`（拒绝绑定未配置团队）、`WS /api/ws/whiteboard`（`ws_session_payload` 拒绝并关闭 4401）。`can_manage_team` 对 `_shared_viewer` 返回假，故匿名始终被拦截。
- **前端表现**：`TeamPlanPage` / `BoardPage` 对 `TEAM_NOT_CONFIGURED`（以及非 owner 的 `SETTINGS_REQUIRED`）显示「团队暂不可访问」+ 后端说明，**不展示**「前往数据源设置」与「打开追溯检查」管理入口；owner 仍见「前往数据源设置」。`App.tsx` 团队深链解析失败时按 `TEAM_NOT_CONFIGURED` 展示「团队暂不可访问」而非「未找到该团队」。`SelectTeamPage` 空态文案改为「还没有已完成数据源配置的团队」。
- **开放时机**：owner 保存数据源配置（`has_settings` 变真）后，`team-options` 立即可见、`select_my_team` 与匿名 `resolve`/白板/WS 自动恢复；若尚未同步，访问数据页得到 `409 SYNC_REQUIRED`（属正常待同步态，非封闭）。

## 19. 团队切换不降级 + 规划卡片设计口径（2027-01-02 实现口径）

- **切换团队保留身份**：`POST /api/session/team` 的会话载荷由 `team_session_payload(team)` 重建（团队令牌、工作区、can_manage 都按目标团队重算），但身份字段必须重新回填 `role` 与 `is_platform_admin`，否则 `session_public` 会退回 `role="member"`，Scrum Master 只要切一次团队（或随后打开 `/team?view=quarter&period=...` 深链）就会被当成普通成员，顶栏丢掉「配置数据源」、页面按成员权限只读。修复后：SM 在自己创建的团队之间切换，`role` 恒为 `scrum_master`、`can_manage` 恒为真。
- **白板卡片结构（cardRev 5）**：统一为 6 段——密钥 chip（可点开工作项）+ 角色标签 / 标题（15px，最多两行）/ 分隔线 / 负责人（实心头像 + 姓名）/ 日期 / 浅色底板内的行列表（首行为汇总，其余为子项：key 用主题色、其余用正文色）/ 底部整行 ghost 按钮「在 PingCode 打开 KEY ↗」。卡片背景不再设置 Excalidraw 的 `link` 属性（那会在卡片外右上角画一个游离的外链角标），链接只保留在 chip、行 hit area 与底部按钮上。
- **卡片版本升级与残留清理**：`cardRev` 不匹配的历史卡片会在加载时原地重建；重建前按组记录每张卡片包围盒，并清扫「带 `traceboardLink` 但无卡片 meta、且中心落在同工作项卡片内」的孤儿元素（旧版本遗留的悬浮 pill）。新建卡片的按钮/行元素必须写入完整 `traceboard` meta，否则下一轮清扫会把它误判为孤儿。
- **轮询频率**：`/api/sync/status` 自适应轮询——有任务运行或刚提交时 1.5 秒，空闲时 5 秒；隐藏标签页暂停，聚焦/可见时立即补一次。避免空闲页面常驻 1.2 秒高频请求。
