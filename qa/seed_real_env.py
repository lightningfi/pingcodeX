"""Build the realistic RND acceptance dataset in the real PingCode workspace.

The dataset models an enterprise customer-service SaaS team:
    Ship ticket -> Ship idea (产品需求) -> RND project feature
                -> delivery-project user story -> task

It writes to the real tenant using the PAT from the locally logged-in Traceboard
session (decrypted into memory only; never printed or persisted). Running it
again reuses items by title and updates relations, so it is mostly idempotent.

Run from scrum-view:
    backend/.venv/Scripts/python.exe -X utf8 qa/seed_real_env.py
"""
from __future__ import annotations

import json
import sys
from datetime import datetime
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import httpx

ROOT = Path(__file__).resolve().parents[1]
BACKEND = ROOT / "backend"
if str(BACKEND) not in sys.path:
    sys.path.insert(0, str(BACKEND))

from app.db import Database  # noqa: E402
from app.security import TokenCipher  # noqa: E402

TZ = ZoneInfo("Asia/Shanghai")
STATE_PATH = ROOT / "qa" / "real_env_projects.json"
ITEMS_PATH = ROOT / "qa" / "real_env_items.json"
TEAM_PATH = ROOT / "qa" / "real_team.json"

# The user-created projects in the real tenant: Acme 研发平台 (identifier RND)
# carries features; Acme 交付平台 (identifier DLV) is the delivery project.
RND_PROJECT_ID = "93a6006fb1641a226e3504c2"
DELIVERY_PROJECT_ID = "0a1f07c680edb3b5e667ed78"
# Our earlier scratch projects (created in the first pass). They cannot be deleted
# through the Open API, so we empty and rename them as clearly removable test data.
LEGACY_PROJECTS = {
    "3ffa8b7a9a846a96a13f8860": ("TBOLDPLAN", "Traceboard 旧验收项目（可删除）"),
    "0efd50fb9147e894a2855eaa": ("TBOLDDEL", "Traceboard 旧验收交付（可删除）"),
}
DELIVERY_SPRINT_NAME = "Sprint 2027-01 · 全渠道与权限上线"
MEMBER_ROLE_ID = "cacf61122d5954233512515b"  # 普通成员


def ref(year: int, month: int, day: int) -> dict[str, int]:
    return {"date": int(datetime(year, month, day, tzinfo=TZ).timestamp()), "with_time": 0}


def ref_end(year: int, month: int, day: int) -> dict[str, int]:
    return {
        "date": int(datetime(year, month, day, 23, 59, 59, tzinfo=TZ).timestamp()),
        "with_time": 0,
    }


def load_session() -> dict[str, Any]:
    db = Database(ROOT / "data" / "traceboard.sqlite3")
    cipher = TokenCipher(ROOT / "data", None)
    with db._connect() as conn:
        row = conn.execute("SELECT sealed FROM sessions ORDER BY created_at DESC LIMIT 1").fetchone()
    if not row:
        raise SystemExit("No Traceboard session found. Log into the web UI first.")
    return json.loads(cipher.decrypt(row["sealed"]))


TEAM = json.loads(TEAM_PATH.read_text(encoding="utf-8"))

# ---------------------------------------------------------------- Ship product
PRODUCT_NAME = "Acme 客户服务云"
PRODUCT_IDENTIFIER = "ACME"
PRODUCT_DESCRIPTION = (
    "面向企业客户服务与工单协同的 SaaS 产品。客户工单经产品评审后转为产品需求，"
    "产品需求再关联到 RND 研发项目的特性，由交付团队完成用户故事与任务。"
)

IDEA_SPECS = [
    {
        "key": "I1",
        "title": "企业微信与网页全渠道会话接入",
        "old_title": "企业微信扫码登录与技能组工作台",
        "owner": "linzhixia",
        "state": "进行中",
        "priority": "P0",
        "start": (2026, 12, 14),
        "due": (2027, 2, 26),
        "description": "客户希望从企业微信、官网在线窗口与邮件统一进入客服工作台。本期聚焦企业微信扫码登录、技能组工作台路由以及网页/邮件渠道的会话接入。",
    },
    {
        "key": "I2",
        "title": "智能客服工作台：知识推荐与会话摘要",
        "owner": "linzhixia",
        "state": "已计划",
        "priority": "P1",
        "start": (2027, 2, 1),
        "due": (2027, 3, 26),
        "description": "客服在高峰期难以快速检索知识，且需要在多套系统重复填写工单摘要。建设知识语义检索推荐、会话摘要生成及敏感信息脱敏能力。",
    },
    {
        "key": "I3",
        "title": "工单智能分派与 SLA 预警",
        "owner": "linzhixia",
        "state": "进行中",
        "priority": "P1",
        "start": (2026, 12, 21),
        "due": (2027, 3, 19),
        "description": "工单目前依靠人工分派，容易出现技能组错配和 SLA 超时。建设规则化分派引擎、按技能组与负载路由，并对响应、解决时限进行计时与升级预警。",
    },
    {
        "key": "I4",
        "title": "客服排班与技能组容量管理",
        "owner": "linzhixia",
        "state": "已计划",
        "priority": "P2",
        "start": (2027, 2, 8),
        "due": (2027, 3, 26),
        "description": "基于历史话务量和预测模型优化周排班，提供容量缺口看板与可发布的排班表，降低高峰期排队时长。",
    },
    {
        "key": "I5",
        "title": "统一身份认证与坐席权限精细化",
        "owner": "zhouyuan",
        "state": "进行中",
        "priority": "P0",
        "start": (2026, 12, 14),
        "due": (2027, 2, 26),
        "description": "企业客户要求通过 OIDC 单点登录并同步组织架构；同时技能组之间需要数据隔离，角色权限要细化到菜单与操作级别。",
    },
    {
        "key": "I6",
        "title": "客户满意度回访与质检抽样",
        "owner": "linzhixia",
        "state": "待排期",
        "priority": "P2",
        "start": (2027, 2, 15),
        "due": (2027, 3, 26),
        "description": "补齐服务闭环：会话结束后自动发起满意度问卷，按风险和比例规则生成质检抽样任务，支持主管复核与结果留档。",
    },
]

CUSTOMERS = ["星河零售", "远山制造", "青禾电商", "云帆物流"]

TICKET_SPECS = [
    # key, title, idea key (None = not converted yet), type, priority, customer, state
    ("T1", "希望支持企业微信扫码登录客服工作台", "I1", "需求", "P0", "星河零售", "已计划"),
    ("T2", "官网在线会话希望支持发送图片和附件", "I1", "需求", "P2", "青禾电商", "已计划"),
    ("T3", "客服处理工单时找不到相关知识", "I2", "需求", "P1", "星河零售", "已计划"),
    ("T4", "希望自动生成会话摘要，减少重复填写工单", "I2", "需求", "P2", "远山制造", "已计划"),
    ("T5", "工单分派不均，希望按技能组自动流转", "I3", "需求", "P1", "远山制造", "已计划"),
    ("T6", "希望 SLA 即将超时前自动提醒主管", "I3", "需求", "P1", "青禾电商", "已计划"),
    ("T7", "希望根据历史话务量生成客服排班表", "I4", "需求", "P2", "星河零售", "已计划"),
    ("T8", "希望企业 SSO 登录并自动同步组织架构", "I5", "需求", "P0", "远山制造", "已计划"),
    ("T9", "不同技能组只能看自己队列，权限需要隔离", "I5", "需求", "P1", "青禾电商", "已计划"),
    ("T10", "希望会话结束后自动发送满意度回访", "I6", "需求", "P2", "星河零售", "已计划"),
    ("T11", "质检抽样偏少，且缺少复核记录", "I6", "需求", "P2", "青禾电商", "已计划"),
    ("T12", "希望支持导出历史会话录音", None, "需求", "P3", "星河零售", "待处理"),
    ("T13", "移动端工单列表加载较慢", None, "缺陷", "P2", "远山制造", "待处理"),
    ("T14", "希望开放 Webhook 事件订阅，便于对接内部系统", None, "需求", "P2", "云帆物流", "待处理"),
]

# --------------------------------------------------------------- work item specs
# key, title, owner (None = deliberately unassigned), estimate (None = deliberately missing), points, start, due, sprint
FEATURES = [
    ("F1", "企业微信扫码登录与技能组工作台", "zhouyuan", 36, None, (2026, 12, 14), (2027, 1, 29), False),
    ("F2", "网页在线会话与邮件渠道统一接入", "chenmo", 40, None, (2026, 12, 21), (2027, 2, 26), False),
    ("F3", "知识库语义检索与坐席侧推荐", "suqing", 48, None, (2027, 2, 1), (2027, 3, 19), False),
    ("F4", "会话摘要与工单小结自动生成", "zhouyuan", 36, None, (2027, 2, 15), (2027, 3, 26), False),
    ("F5", "工单分派规则引擎与技能组路由", "zhouyuan", 44, None, (2026, 12, 21), (2027, 2, 26), False),
    ("F6", "SLA 计时、超时预警与升级", "suqing", 32, None, (2027, 2, 8), (2027, 3, 19), False),
    ("F7", "技能组排班表与容量预测", "chenmo", 36, None, (2027, 2, 8), (2027, 3, 26), False),
    ("F8", "企业 SSO 与组织架构同步", "suqing", 40, None, (2026, 12, 14), (2027, 2, 12), False),
    ("F9", "坐席角色、技能与数据权限配置", "chenmo", 32, None, (2026, 12, 21), (2027, 2, 26), False),
    ("F10", "满意度回访问卷与触达任务", "chenmo", 24, None, (2027, 2, 15), (2027, 3, 19), False),
    ("F11", "质检抽样规则与复核工作台", "hechuan", 28, None, (2027, 2, 15), (2027, 3, 26), False),
    # Deliberately not linked to any product requirement -> shows a trace gap.
    ("F12", "开放平台 Webhook 事件订阅", "zhouyuan", 20, None, (2027, 2, 1), (2027, 3, 19), False),
]

# key, title, owner, estimate, points, start, due, sprint
STORIES = [
    ("S1", "企业微信扫码登录入口与回调处理", "chenmo", 16, 8, (2026, 12, 14), (2027, 1, 15), True),
    ("S2", "技能组工作台路由与会话列表", "chenmo", 18, 8, (2026, 12, 21), (2027, 1, 29), True),
    ("S3", "网页会话窗口与消息收发", "chenmo", 20, 8, (2026, 12, 21), (2027, 2, 12), True),
    # Deliberately ends after its feature (2027-02-26) to exercise date containment.
    ("S4", "邮件渠道工单导入与去重", "suqing", 16, 5, (2027, 1, 11), (2027, 3, 5), False),
    # Deliberately has no tasks -> trace warning.
    ("S5", "客服工作台无障碍适配", "tangke", 8, 3, (2027, 2, 1), (2027, 2, 26), False),
    ("S6", "知识库文档向量化与检索服务", "suqing", 24, 8, (2027, 2, 1), (2027, 3, 5), False),
    ("S7", "坐席侧知识推荐面板", "chenmo", 16, 5, (2027, 2, 8), (2027, 3, 19), False),
    ("S8", "会话摘要生成与编辑确认", "zhouyuan", 20, 8, (2027, 2, 15), (2027, 3, 26), False),
    ("S9", "摘要质量评测与敏感信息脱敏", "hechuan", 12, 5, (2027, 3, 1), (2027, 3, 26), False),
    ("S10", "分派规则配置与优先级匹配", "suqing", 20, 8, (2026, 12, 21), (2027, 2, 12), True),
    ("S11", "按技能组与负载的自动路由", "zhouyuan", 16, 5, (2027, 1, 11), (2027, 2, 26), True),
    ("S12", "SLA 计时器与响应/解决时限", "suqing", 20, 8, (2027, 2, 8), (2027, 3, 12), False),
    ("S13", "超时预警与升级通知", "hechuan", 12, 5, (2027, 2, 22), (2027, 3, 19), False),
    ("S14", "话务量预测与容量缺口看板", "chenmo", 24, 8, (2027, 2, 8), (2027, 3, 19), False),
    ("S15", "周排班表编辑与发布", "chenmo", 16, 5, (2027, 2, 22), (2027, 3, 26), False),
    ("S16", "OIDC 单点登录与账号绑定", "suqing", 20, 8, (2026, 12, 14), (2027, 1, 22), True),
    ("S17", "组织架构与客服技能组同步", "suqing", 16, 5, (2027, 1, 4), (2027, 2, 12), True),
    ("S18", "角色权限矩阵配置界面", "chenmo", 16, 5, (2026, 12, 21), (2027, 2, 5), True),
    ("S19", "技能组数据范围隔离", "suqing", 16, 8, (2027, 1, 18), (2027, 2, 26), False),
    ("S20", "满意度问卷配置与发送", "chenmo", 16, 5, (2027, 2, 15), (2027, 3, 12), False),
    ("S21", "回访链接与结果回收", "suqing", 12, 3, (2027, 2, 22), (2027, 3, 19), False),
    ("S22", "质检抽样规则与任务生成", "suqing", 16, 5, (2027, 2, 15), (2027, 3, 19), False),
    ("S23", "质检复核工作台与评分记录", "hechuan", 16, 8, (2027, 2, 22), (2027, 3, 26), False),
    ("S24", "Webhook 订阅配置与签名校验", "suqing", 16, 5, (2027, 2, 1), (2027, 3, 19), False),
    # Deliberately not linked to any feature -> unlinked story section.
    ("S25", "帮助中心改版视觉走查", "tangke", 6, 3, (2027, 1, 18), (2027, 1, 29), False),
]

# key, title, owner, estimate, start, due, parent story
TASKS = [
    ("T1a", "实现扫码登录页与二维码状态轮询", "chenmo", 8, (2026, 12, 14), (2026, 12, 31), "S1"),
    ("T1b", "接入企业微信 OAuth 回调并换取用户信息", "suqing", 8, (2026, 12, 21), (2027, 1, 8), "S1"),
    ("T2a", "工作台会话列表与筛选栏开发", "chenmo", 8, (2026, 12, 21), (2027, 1, 8), "S2"),
    ("T2b", "按技能组加载待处理会话队列", "suqing", 8, (2026, 12, 28), (2027, 1, 15), "S2"),
    ("T2c", "登录异常提示与重试引导", "chenmo", 4, (2027, 1, 11), (2027, 1, 22), "S2"),
    ("T3a", "在线会话窗口组件与消息流", "chenmo", 10, (2026, 12, 21), (2027, 1, 15), "S3"),
    ("T3b", "消息幂等与断线重连处理", "suqing", 8, (2027, 1, 4), (2027, 1, 29), "S3"),
    ("T4a", "解析邮件附件并创建会话", "suqing", 8, (2027, 1, 11), (2027, 2, 5), "S4"),
    # Deliberately missing estimated_workload to exercise the estimate check.
    ("T4b", "同一发件人重复邮件合并", "suqing", None, (2027, 2, 1), (2027, 2, 26), "S4"),
    ("T6a", "知识文档分块与向量索引任务", "suqing", 12, (2027, 2, 1), (2027, 2, 26), "S6"),
    ("T6b", "相似知识检索 API 与相关性排序", "suqing", 12, (2027, 2, 15), (2027, 3, 5), "S6"),
    ("T7a", "会话侧边栏知识推荐卡片", "chenmo", 8, (2027, 2, 8), (2027, 3, 5), "S7"),
    ("T7b", "推荐结果反馈与采纳埋点", "chenmo", 8, (2027, 2, 22), (2027, 3, 12), "S7"),
    ("T8a", "会话摘要模型调用与结构化输出", "zhouyuan", 12, (2027, 2, 15), (2027, 3, 12), "S8"),
    ("T8b", "摘要预览、编辑与一键写入工单", "chenmo", 8, (2027, 2, 22), (2027, 3, 19), "S8"),
    ("T9a", "整理摘要评测集并执行人工复核", "hechuan", 8, (2027, 3, 1), (2027, 3, 19), "S9"),
    ("T9b", "手机号与证件号脱敏规则配置", "suqing", 4, (2027, 3, 8), (2027, 3, 26), "S9"),
    ("T10a", "规则模型与优先级计算实现", "suqing", 12, (2026, 12, 21), (2027, 1, 22), "S10"),
    ("T10b", "分派规则管理接口开发", "suqing", 8, (2027, 1, 4), (2027, 2, 5), "S10"),
    ("T11a", "技能组路由与坐席容量权重", "zhouyuan", 8, (2027, 1, 11), (2027, 2, 12), "S11"),
    ("T11b", "分派结果审计与手工改派入口", "chenmo", 8, (2027, 1, 25), (2027, 2, 19), "S11"),
    ("T12a", "SLA 规则与工作日历配置", "suqing", 12, (2027, 2, 8), (2027, 3, 5), "S12"),
    ("T12b", "SLA 计时与暂停/恢复逻辑", "suqing", 8, (2027, 2, 15), (2027, 3, 12), "S12"),
    ("T13a", "预警任务调度与通知模板", "suqing", 8, (2027, 2, 22), (2027, 3, 12), "S13"),
    # Deliberately unassigned to exercise the owner check.
    ("T13b", "升级通知与主管工作台联动验证", None, 4, (2027, 3, 1), (2027, 3, 19), "S13"),
    ("T14a", "历史话务量聚合与预测接口", "suqing", 12, (2027, 2, 8), (2027, 3, 5), "S14"),
    ("T14b", "容量缺口图与人员配置建议", "chenmo", 12, (2027, 2, 22), (2027, 3, 19), "S14"),
    ("T15a", "排班表拖拽编辑与冲突校验", "chenmo", 8, (2027, 2, 22), (2027, 3, 12), "S15"),
    ("T15b", "排班发布与员工通知", "suqing", 8, (2027, 3, 1), (2027, 3, 26), "S15"),
    ("T16a", "接入 OIDC 授权码流程", "suqing", 10, (2026, 12, 14), (2027, 1, 8), "S16"),
    ("T16b", "SSO 首次登录账号绑定与异常提示", "chenmo", 8, (2026, 12, 28), (2027, 1, 22), "S16"),
    ("T17a", "同步企业部门与员工目录", "suqing", 8, (2027, 1, 4), (2027, 1, 29), "S17"),
    ("T17b", "技能组与员工关系导入", "suqing", 8, (2027, 1, 18), (2027, 2, 12), "S17"),
    ("T18a", "角色列表与权限点勾选交互", "chenmo", 8, (2026, 12, 21), (2027, 1, 22), "S18"),
    ("T18b", "权限变更审计日志写入", "suqing", 8, (2027, 1, 11), (2027, 2, 5), "S18"),
    ("T19a", "会话与工单查询数据范围拦截", "suqing", 8, (2027, 1, 18), (2027, 2, 12), "S19"),
    ("T19b", "越权访问提示与权限校验测试", "hechuan", 8, (2027, 2, 1), (2027, 2, 26), "S19"),
    ("T20a", "问卷模板配置与素材上传", "chenmo", 8, (2027, 2, 15), (2027, 3, 5), "S20"),
    ("T20b", "会话结束触发回访任务", "suqing", 8, (2027, 2, 22), (2027, 3, 12), "S20"),
    ("T21a", "短信/邮件回访链接生成", "suqing", 6, (2027, 2, 22), (2027, 3, 12), "S21"),
    ("T21b", "满意度结果回写与统计接口", "suqing", 6, (2027, 3, 1), (2027, 3, 19), "S21"),
    ("T22a", "抽样比例与风险标签规则", "suqing", 8, (2027, 2, 15), (2027, 3, 5), "S22"),
    ("T22b", "每日质检任务生成与分配", "suqing", 8, (2027, 2, 22), (2027, 3, 19), "S22"),
    ("T23a", "质检任务列表与评分表单", "chenmo", 8, (2027, 2, 22), (2027, 3, 19), "S23"),
    ("T23b", "复核记录留档与导出", "hechuan", 8, (2027, 3, 1), (2027, 3, 26), "S23"),
    ("T24a", "订阅配置与事件过滤接口", "suqing", 8, (2027, 2, 1), (2027, 3, 5), "S24"),
    ("T24b", "Webhook 签名与重试机制", "suqing", 8, (2027, 2, 15), (2027, 3, 19), "S24"),
    ("T25a", "输出帮助中心视觉走查报告", "tangke", 6, (2027, 1, 18), (2027, 1, 29), "S25"),
]

FEATURE_STORIES = {
    "F1": ["S1", "S2"],
    "F2": ["S3", "S4", "S5"],
    "F3": ["S6", "S7"],
    "F4": ["S8", "S9"],
    "F5": ["S10", "S11"],
    "F6": ["S12", "S13"],
    "F7": ["S14", "S15"],
    "F8": ["S16", "S17"],
    "F9": ["S18", "S19"],
    "F10": ["S20", "S21"],
    "F11": ["S22", "S23"],
    "F12": ["S24"],
}
IDEA_FEATURES = {
    "I1": ["F1", "F2"],
    "I2": ["F3", "F4"],
    "I3": ["F5", "F6"],
    "I4": ["F7"],
    "I5": ["F8", "F9"],
    "I6": ["F10", "F11"],
}


def page_values(client: httpx.Client, path: str, params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
    values: list[dict[str, Any]] = []
    page = 0
    while True:
        response = client.get(path, params={**(params or {}), "page_size": 100, "page_index": page})
        response.raise_for_status()
        data = response.json()
        values.extend(data.get("values", []))
        if len(values) >= int(data.get("total", len(values))) or not data.get("values"):
            return values
        page += 1


def main() -> None:
    session = load_session()
    base = session["base_url"].rstrip("/")
    headers = {
        "Authorization": f"Bearer {session['token']}",
        "Accept": "application/json",
        "Content-Type": "application/json",
    }
    state: dict[str, Any] = {
        "projects": {},
        "product": {},
        "sprints": {},
        "team": TEAM,
        "tickets": {},
        "ideas": {},
        "features": {},
        "stories": {},
        "tasks": {},
        "links": [],
        "idea_links": [],
        "ticket_links": [],
    }

    with httpx.Client(base_url=base, headers=headers, timeout=60) as client:
        # ------------------------------------------------------ 1. product & team
        products = page_values(client, "/v2/ship/products")
        product = next((item for item in products if item.get("identifier") == PRODUCT_IDENTIFIER), None)
        if not product:
            response = client.post(
                "/v2/ship/products",
                json={
                    "scope_type": "organization",
                    "visibility": "private",
                    "name": PRODUCT_NAME,
                    "identifier": PRODUCT_IDENTIFIER,
                    "description": PRODUCT_DESCRIPTION,
                    "members": [
                        {"id": session["user"]["id"], "type": "user"},
                        {"id": TEAM["linzhixia"]["id"], "type": "user"},
                        {"id": TEAM["zhouyuan"]["id"], "type": "user"},
                    ],
                },
            )
            response.raise_for_status()
            product = response.json()
        product_id = product["id"]
        state["product"] = {"id": product_id, "identifier": PRODUCT_IDENTIFIER, "name": product.get("name") or PRODUCT_NAME}
        print(f"product {PRODUCT_IDENTIFIER} {product_id}")

        ticket_types = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/ticket/ticket_types", {"product_id": product_id})}
        ticket_priorities = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/ticket/ticket_priorities", {"product_id": product_id})}
        ticket_channels = page_values(client, "/v2/ship/ticket/ticket_channels", {"product_id": product_id})
        ticket_states = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/ticket/ticket_states", {"product_id": product_id})}
        ticket_solutions = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/ticket/ticket_solutions", {"product_id": product_id})}
        idea_states = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/idea/idea_states", {"product_id": product_id})}
        idea_priorities = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/idea/idea_priorities", {"product_id": product_id})}
        channel_id = ticket_channels[0]["id"] if ticket_channels else None
        channel_name = ticket_channels[0]["name"] if ticket_channels else ""

        # ---------------------------------------------------- 2. project structure
        desired_projects = {
            "RND": {
                "id": RND_PROJECT_ID,
                "name": "Acme 研发平台",
                "identifier": "RND",
                "description": "",
            },
            "DELIVERY": {
                "id": DELIVERY_PROJECT_ID,
                "name": "Acme 交付平台",
                "identifier": "DLV",
                "description": "",
            },
        }
        all_projects = page_values(client, "/v2/pjm/projects")
        for key, spec in desired_projects.items():
            current = next((item for item in all_projects if item["id"] == spec["id"]), None)
            if not current:
                raise RuntimeError(f"Project {spec['id']} not found in the tenant")
            if current.get("name") != spec["name"] or current.get("identifier") != spec["identifier"]:
                response = client.patch(
                    f"/v2/pjm/projects/{spec['id']}",
                    json={"name": spec["name"], "identifier": spec["identifier"], "description": spec["description"]},
                )
                print("rename project", key, response.status_code)
                if response.status_code >= 400:
                    raise RuntimeError(response.text[:700])
            state["projects"][key] = dict(spec)

        # Add the whole team to both projects as regular members.
        for key, spec in desired_projects.items():
            members = page_values(client, f"/v2/pjm/projects/{spec['id']}/members")
            member_ids = {member.get("id") for member in members}
            for person_key, person in TEAM.items():
                if person["id"] in member_ids:
                    continue
                response = client.post(
                    f"/v2/pjm/projects/{spec['id']}/members",
                    json={"member": {"id": person["id"], "type": "user"}, "role_id": MEMBER_ROLE_ID},
                )
                print("add member", key, person["display_name"], response.status_code)
                if response.status_code >= 400:
                    print("  WARN", response.text[:300])

        # Only the delivery project commits stories/tasks to the sprint window.
        dv_sprints = page_values(client, "/v2/pjm/sprints", {"project_id": DELIVERY_PROJECT_ID})
        delivery_sprint = next(
            (sprint for sprint in dv_sprints if sprint.get("name") == DELIVERY_SPRINT_NAME), None
        )
        if delivery_sprint is None:
            response = client.post(
                "/v2/pjm/sprints",
                json={
                    "project_id": DELIVERY_PROJECT_ID,
                    "name": DELIVERY_SPRINT_NAME,
                    "assignee_id": TEAM["zhouyuan"]["id"],
                    "start": ref(2027, 1, 4),
                    "due": ref(2027, 1, 15),
                    "status": "pending",
                },
            )
            print("create sprint", response.status_code)
            if response.status_code >= 400:
                raise RuntimeError(response.text[:600])
            delivery_sprint = response.json()
        delivery_sprint_id = delivery_sprint["id"]
        state["sprints"]["DELIVERY"] = {
            "id": delivery_sprint_id,
            "name": delivery_sprint.get("name") or DELIVERY_SPRINT_NAME,
            "start": delivery_sprint.get("start"),
            "due": delivery_sprint.get("due"),
        }

        workitem_types: dict[str, dict[str, str]] = {}
        for key, spec in desired_projects.items():
            types = page_values(client, "/v2/pjm/workitem/workitem_types", {"project_id": spec["id"]})
            workitem_types[key] = {item["name"]: item["id"] for item in types}
        state["projects"]["RND"]["feature_type_id"] = workitem_types["RND"]["特性"]
        state["projects"]["DELIVERY"]["story_type_id"] = workitem_types["DELIVERY"]["用户故事"]
        state["projects"]["DELIVERY"]["task_type_id"] = workitem_types["DELIVERY"]["任务"]

        # ------------------------------------------------------------- 3. customers
        customers = {item["name"]: item["id"] for item in page_values(client, "/v2/ship/customers", {"product_id": product_id})}
        for name in CUSTOMERS:
            if name in customers:
                continue
            response = client.post(
                "/v2/ship/customers",
                json={"product_id": product_id, "name": name, "assignee_id": TEAM["linzhixia"]["id"]},
            )
            print("create customer", name, response.status_code)
            if response.status_code >= 400:
                raise RuntimeError(response.text[:600])
            customers[name] = response.json()["id"]
        customer_by_name = customers

        # ----------------------------------------------------------------- 4. ideas
        existing_ideas = page_values(client, "/v2/ship/ideas", {"product_id": product_id})
        for spec in IDEA_SPECS:
            idea = next((item for item in existing_ideas if item["title"] == spec["title"]), None)
            if idea is None and spec.get("old_title"):
                idea = next((item for item in existing_ideas if item["title"] == spec["old_title"]), None)
            if idea is None:
                response = client.post(
                    "/v2/ship/ideas",
                    json={
                        "product_id": product_id,
                        "title": spec["title"],
                        "assignee_id": TEAM[spec["owner"]]["id"],
                        "priority_id": idea_priorities[spec["priority"]],
                        "description": f"<p>{spec['description']}</p>",
                    },
                )
                if response.status_code >= 400:
                    raise RuntimeError(f"create idea {spec['key']} failed: {response.text[:500]}")
                idea = response.json()
                print("create idea", spec["key"], idea["whole_identifier"], spec["title"])
            response = client.patch(
                f"/v2/ship/ideas/{idea['id']}",
                json={
                    "title": spec["title"],
                    "description": f"<p>{spec['description']}</p>",
                    "assignee_id": TEAM[spec["owner"]]["id"],
                    "priority_id": idea_priorities[spec["priority"]],
                    "state_id": idea_states[spec["state"]],
                    "rate": 35 if spec["state"] == "进行中" else 0,
                    "plan_at": {
                        "from": ref(*spec["start"]),
                        "to": ref_end(*spec["due"]),
                        "granularity": "day",
                    },
                },
            )
            if response.status_code >= 400:
                raise RuntimeError(f"patch idea {spec['key']} failed: {response.text[:500]}")
            idea = response.json()
            state["ideas"][spec["key"]] = {
                "id": idea["id"],
                "key": idea.get("whole_identifier"),
                "title": idea.get("title"),
                "owner": TEAM[spec["owner"]]["display_name"],
                "plan_from": ref(*spec["start"]),
                "plan_to": ref_end(*spec["due"]),
            }

        # ---------------------------------------------------------------- 5. tickets
        existing_tickets = page_values(client, "/v2/ship/tickets", {"product_id": product_id})
        for key, title, idea_key, type_name, priority, customer, state_name in TICKET_SPECS:
            ticket = next((item for item in existing_tickets if item["title"] == title), None)
            body = {
                "product_id": product_id,
                "title": title,
                "type_id": ticket_types[type_name],
                "description": (
                    f"<p>{customer} 通过客户门户反馈：{title}。</p>"
                    + ("<p>该诉求已由产品负责人评审，并转为产品管理中的产品需求。</p>" if idea_key else "")
                ),
                "priority_id": ticket_priorities[priority],
                "assignee_id": TEAM["linzhixia"]["id"],
                "company_id": customer_by_name[customer],
            }
            if channel_id:
                body["channel_id"] = channel_id
            if ticket is None:
                response = client.post("/v2/ship/tickets", json=body)
                if response.status_code >= 400:
                    raise RuntimeError(f"create ticket {key} failed: {response.text[:500]}")
                ticket = response.json()
                print("create ticket", key, ticket.get("whole_identifier"), title)
            patch_body = {
                "title": title,
                "description": body["description"],
                "type_id": ticket_types[type_name],
                "priority_id": ticket_priorities[priority],
                "assignee_id": TEAM["linzhixia"]["id"],
                "company_id": customer_by_name[customer],
                "state_id": ticket_states[state_name],
            }
            if idea_key:
                patch_body["solution_id"] = ticket_solutions.get("进入需求池")
            response = client.patch(f"/v2/ship/tickets/{ticket['id']}", json=patch_body)
            if response.status_code >= 400:
                raise RuntimeError(f"patch ticket {key} failed: {response.text[:500]}")
            ticket = response.json()
            state["tickets"][key] = {
                "id": ticket["id"],
                "key": ticket.get("whole_identifier"),
                "title": title,
                "idea_key": idea_key,
                "state": state_name,
                "priority": priority,
                "customer": customer,
                "channel": channel_name,
                "submitter": ticket.get("submitter"),
            }

        # --------------------------------------------------------- 6. workitems
        project_ids = {"RND": RND_PROJECT_ID, "DELIVERY": DELIVERY_PROJECT_ID}
        existing_by_project: dict[str, dict[str, dict[str, Any]]] = {}
        for project_key, project_id in project_ids.items():
            existing_by_project[project_key] = {
                item["title"]: item for item in page_values(client, "/v2/pjm/workitems", {"project_id": project_id})
            }

        desired_titles = {
            "RND": {row[1] for row in FEATURES},
            "DELIVERY": {row[1] for row in STORIES} | {row[1] for row in TASKS},
        }
        # Delete outdated acceptance workitems only (our own two test projects).
        for project_key, project_id in project_ids.items():
            for title, item in list(existing_by_project[project_key].items()):
                if title not in desired_titles[project_key]:
                    response = client.delete(f"/v2/pjm/workitems/{item['id']}")
                    print("delete old", project_key, item.get("whole_identifier"), title, response.status_code)
                    if response.status_code >= 400:
                        print("  WARN", response.text[:200])

        del existing_by_project  # refresh below after deletions

        def refresh_project(project_key: str) -> dict[str, dict[str, Any]]:
            return {
                item["title"]: item
                for item in page_values(client, "/v2/pjm/workitems", {"project_id": project_ids[project_key]})
            }

        items_by_title: dict[str, dict[str, dict[str, Any]]] = {
            "RND": refresh_project("RND"),
            "DELIVERY": refresh_project("DELIVERY"),
        }

        def ensure_workitem(
            project_key: str,
            type_name: str,
            title: str,
            owner: str | None,
            estimate: float | None,
            points: int | None,
            start: tuple[int, int, int],
            due: tuple[int, int, int],
            parent_id: str | None,
            sprint_id: str | None,
        ) -> dict[str, Any]:
            project_id = project_ids[project_key]
            properties: dict[str, Any] = {}
            if estimate is not None:
                properties["estimated_workload"] = estimate
            if points is not None:
                properties["story_points"] = points
            desired: dict[str, Any] = {
                "title": title,
                "start": ref(*start),
                "due": ref(*due),
                "properties": properties,
            }
            if owner:
                desired["assignee_id"] = TEAM[owner]["id"]
            if parent_id:
                desired["parent_id"] = parent_id
            if sprint_id:
                desired["sprint_id"] = sprint_id
            existing = items_by_title[project_key].get(title)
            if existing is not None:
                if existing.get("type", {}).get("id") != workitem_types[project_key][type_name]:
                    return existing  # keep existing type; all new titles are absent on first run
                response = client.patch(f"/v2/pjm/workitems/{existing['id']}", json=desired)
                if response.status_code >= 400:
                    raise RuntimeError(f"patch workitem {title} failed: {response.text[:600]}")
                return response.json()
            body = {
                "project_id": project_id,
                "type_id": workitem_types[project_key][type_name],
                "title": title,
                "description": {"RND": "RND 产品研发规划工作项：由产品需求拆解或承接交付。", "DELIVERY": "RND 交付团队执行工作项，按用户故事拆解为可交付任务。"}[project_key],
                **desired,
            }
            response = client.post("/v2/pjm/workitems", json=body)
            if response.status_code >= 400:
                raise RuntimeError(f"create workitem {title} failed: {response.text[:600]}")
            return response.json()

        for key, title, owner, estimate, points, start, due, _sprint in FEATURES:
            item = ensure_workitem("RND", "特性", title, owner, estimate, points, start, due, None, None)
            state["features"][key] = {"id": item["id"], "key": item.get("whole_identifier"), "title": title, "owner": TEAM[owner]["display_name"]}
            print("feature", key, item.get("whole_identifier"), title)

        for key, title, owner, estimate, points, start, due, sprint_flag in STORIES:
            sprint_id = delivery_sprint_id if sprint_flag else None
            item = ensure_workitem("DELIVERY", "用户故事", title, owner, estimate, points, start, due, None, sprint_id)
            state["stories"][key] = {
                "id": item["id"],
                "key": item.get("whole_identifier"),
                "title": title,
                "owner": TEAM[owner]["display_name"],
                "sprint": bool(sprint_flag),
            }
            print("story  ", key, item.get("whole_identifier"), title)

        sprint_stories = {key for key, *_rest, sprint_flag in STORIES if sprint_flag}
        for key, title, owner, estimate, start, due, parent_key in TASKS:
            parent_id = state["stories"][parent_key]["id"]
            sprint_id = delivery_sprint_id if parent_key in sprint_stories else None
            item = ensure_workitem("DELIVERY", "任务", title, owner, estimate, None, start, due, parent_id, sprint_id)
            state["tasks"][key] = {
                "id": item["id"],
                "key": item.get("whole_identifier"),
                "title": title,
                "owner": TEAM[owner]["display_name"] if owner else None,
                "parent": parent_key,
                "sprint": bool(sprint_id),
            }
            print("task   ", key, item.get("whole_identifier"), title)

        # ----------------------------------------------------- 7. native relations
        existing_relations: set[tuple[str, str, str, str]] = set()
        for idea in state["ideas"].values():
            for target_type in ("ticket", "workitem"):
                response = client.get(
                    "/v2/relations",
                    params={
                        "principal_type": "idea",
                        "principal_id": idea["id"],
                        "target_type": target_type,
                        "page_size": 100,
                        "page_index": 0,
                    },
                )
                if response.status_code != 200:
                    continue
                for relation in response.json().get("values", []):
                    principal = relation.get("principal") or {}
                    target = relation.get("target") or {}
                    existing_relations.add(
                        (
                            str(relation.get("principal_type") or ""),
                            str(principal.get("id") or ""),
                            str(relation.get("target_type") or ""),
                            str(target.get("id") or ""),
                        )
                    )

        def add_relation(principal_type: str, principal_id: str, target_type: str, target_id: str) -> None:
            forward = (principal_type, principal_id, target_type, target_id)
            reverse = (target_type, target_id, principal_type, principal_id)
            if forward in existing_relations or reverse in existing_relations:
                return
            response = client.post(
                "/v2/relations",
                json={
                    "principal_type": principal_type,
                    "principal_id": principal_id,
                    "target_type": target_type,
                    "target_id": target_id,
                },
            )
            if response.status_code >= 400:
                raise RuntimeError(f"create relation {forward} failed: {response.text[:400]}")
            existing_relations.add(forward)
            print("relation", principal_type, principal_id[-5:], "->", target_type, target_id[-5:])

        for ticket_key, ticket in state["tickets"].items():
            idea_key = ticket.get("idea_key")
            if idea_key:
                add_relation("ticket", ticket["id"], "idea", state["ideas"][idea_key]["id"])
                state["ticket_links"].append({"ticket": ticket_key, "idea": idea_key})
        for idea_key, feature_keys in IDEA_FEATURES.items():
            for feature_key in feature_keys:
                add_relation("idea", state["ideas"][idea_key]["id"], "workitem", state["features"][feature_key]["id"])
                state["idea_links"].append({"idea": idea_key, "feature": feature_key})

        for feature_key, story_keys in FEATURE_STORIES.items():
            for story_key in story_keys:
                state["links"].append({"feature": feature_key, "story": story_key})

        # The first-pass scratch projects cannot be deleted through the Open API.
        # Empty them and give them an explicitly removable name/identifier.
        for legacy_id, (identifier, name) in LEGACY_PROJECTS.items():
            legacy_items = page_values(client, "/v2/pjm/workitems", {"project_id": legacy_id})
            removed = 0
            for item in legacy_items:
                response = client.delete(f"/v2/pjm/workitems/{item['id']}")
                if response.status_code == 200:
                    removed += 1
            print("legacy cleanup", legacy_id[-6:], "removed", removed, "of", len(legacy_items))
            project = client.get(f"/v2/pjm/projects/{legacy_id}").json()
            if project.get("name") != name or project.get("identifier") != identifier:
                response = client.patch(
                    f"/v2/pjm/projects/{legacy_id}",
                    json={"name": name, "identifier": identifier},
                )
                print("rename legacy project", legacy_id[-6:], response.status_code)
                if response.status_code >= 400:
                    print("  WARN", response.text[:300])

    # Persist the state. No token is stored anywhere in these files.
    STATE_PATH.write_text(json.dumps(state, ensure_ascii=False, indent=2), encoding="utf-8")
    ITEMS_PATH.write_text(
        json.dumps(
            {
                "summary": {
                    "product": state["product"],
                    "projects": state["projects"],
                    "requirements": len(state["ideas"]),
                    "features": len(state["features"]),
                    "stories": len(state["stories"]),
                    "tasks": len(state["tasks"]),
                    "tickets": len(state["tickets"]),
                    "converted_tickets": len(state["ticket_links"]),
                    "idea_feature_links": len(state["idea_links"]),
                    "local_feature_story_links": len(state["links"]),
                },
                "ideas": state["ideas"],
                "features": state["features"],
                "stories": state["stories"],
                "tasks": state["tasks"],
                "tickets": state["tickets"],
            },
            ensure_ascii=False,
            indent=2,
        ),
        encoding="utf-8",
    )
    print("\nSaved", STATE_PATH)
    print(
        "counts:",
        len(state["ideas"]),
        "ideas,",
        len(state["features"]),
        "features,",
        len(state["stories"]),
        "stories,",
        len(state["tasks"]),
        "tasks,",
        len(state["tickets"]),
        "tickets,",
        len(state["links"]),
        "local links",
    )


if __name__ == "__main__":
    main()
