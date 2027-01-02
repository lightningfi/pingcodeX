from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator


class SessionCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    token: str = Field(min_length=8, max_length=4096)
    base_url: str | None = Field(default=None, max_length=500)


class ChildProjectConfig(BaseModel):
    project_id: str = Field(min_length=1, max_length=128)
    story_type_ids: list[str] = Field(min_length=1)
    task_type_ids: list[str] = Field(min_length=1)

    @field_validator("story_type_ids", "task_type_ids")
    @classmethod
    def _clean_ids(cls, value: list[str]) -> list[str]:
        cleaned = list(dict.fromkeys(item.strip() for item in value if item.strip()))
        if not cleaned:
            raise ValueError("类型列表不能为空")
        return cleaned

    @model_validator(mode="after")
    def _disjoint_roles(self) -> "ChildProjectConfig":
        if set(self.story_type_ids) & set(self.task_type_ids):
            raise ValueError("同一类型不能同时作为用户故事和任务")
        return self


class WorkspaceSettings(BaseModel):
    # Product-management product (PingCode Ship). When present, requirements are
    # Ship ideas linked to project features through native relations.
    product_id: str | None = Field(default=None, max_length=128)
    parent_project_id: str = Field(min_length=1, max_length=128)
    # Legacy mode only: requirement work items living in the parent project.
    requirement_type_ids: list[str] = Field(default_factory=list)
    feature_type_ids: list[str] = Field(min_length=1)
    child_projects: list[ChildProjectConfig] = Field(min_length=1)
    # How a feature is connected to delivery-project stories:
    # relation = PingCode work-item "relate" relation, parent = child work item,
    # local = Traceboard's legacy manually maintained links.
    delivery_mode: Literal["relation", "parent", "local"] = "relation"
    # Planning-check standards (local Traceboard assumptions; never written
    # back to PingCode). Sprint load counts leaf tasks only.
    capacity_near_percent: int = Field(default=90, ge=1, le=200)
    capacity_over_percent: int = Field(default=100, ge=1, le=200)
    estimate_under_percent: int = Field(default=95, ge=1, le=100)

    @field_validator("product_id")
    @classmethod
    def _empty_product_is_none(cls, value: str | None) -> str | None:
        if value is None:
            return None
        cleaned = value.strip()
        return cleaned or None

    @field_validator("requirement_type_ids")
    @classmethod
    def _clean_legacy_ids(cls, value: list[str]) -> list[str]:
        return list(dict.fromkeys(item.strip() for item in value if item.strip()))

    @field_validator("feature_type_ids")
    @classmethod
    def _clean_feature_ids(cls, value: list[str]) -> list[str]:
        cleaned = list(dict.fromkeys(item.strip() for item in value if item.strip()))
        if not cleaned:
            raise ValueError("类型列表不能为空")
        return cleaned

    @field_validator("child_projects")
    @classmethod
    def _unique_children(cls, value: list[ChildProjectConfig]) -> list[ChildProjectConfig]:
        ids = [item.project_id for item in value]
        if len(ids) != len(set(ids)):
            raise ValueError("交付项目不能重复")
        return value

    @model_validator(mode="after")
    def _disjoint_parent_roles(self) -> "WorkspaceSettings":
        if not self.product_id and not self.requirement_type_ids:
            raise ValueError("请选择产品管理中的产品；旧模式则必须配置父项目的需求类型")
        if set(self.requirement_type_ids) & set(self.feature_type_ids):
            raise ValueError("同一类型不能同时作为产品需求和特性")
        if self.parent_project_id in {item.project_id for item in self.child_projects}:
            raise ValueError("父项目不能同时作为交付项目")
        if self.capacity_near_percent > self.capacity_over_percent:
            raise ValueError("接近满载阈值不能高于超载阈值")
        return self


class LinkCreate(BaseModel):
    feature_id: str = Field(min_length=1, max_length=128)
    story_id: str = Field(min_length=1, max_length=128)


def normalise_team_key(value: str) -> str:
    """Case/space/hyphen-insensitive key used to resolve /board/<name>."""

    return re.sub(r"[\s_-]+", "", value.strip().casefold())


class TeamCreate(BaseModel):
    """A team owns its own configuration, cache, links and whiteboard."""

    model_config = ConfigDict(str_strip_whitespace=True)

    name: str = Field(min_length=1, max_length=60)
    description: str = Field(default="", max_length=200)
    # Optional PingCode PAT bound at creation. Required for account (LDAP /
    # local-admin) sessions, which hold no team data token of their own.
    token: str = Field(default="", max_length=4096)
    # Free-form expiry date shown in the PingCode token UI ("YYYY-MM-DD");
    # the Open API does not expose token expiry, so the operator records it.
    token_expires_at: str = Field(default="", max_length=32)

    @field_validator("name")
    @classmethod
    def _safe_name(cls, value: str) -> str:
        cleaned = re.sub(r"\s+", " ", value).strip()
        if not cleaned:
            raise ValueError("团队名称不能为空")
        if re.search(r"[/\\?#\x00-\x1f]", cleaned):
            raise ValueError("团队名称不能包含 / \\ ? # 等路径字符")
        if not normalise_team_key(cleaned):
            raise ValueError("团队名称不能只包含空白或符号")
        return cleaned

    @field_validator("description")
    @classmethod
    def _clean_description(cls, value: str) -> str:
        return re.sub(r"\s+", " ", value).strip()

class TeamSwitch(BaseModel):
    team_id: str = Field(min_length=1, max_length=128)


class TeamCredentialUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    token: str = Field(min_length=8, max_length=4096)
    token_expires_at: str = Field(default="", max_length=32)


class WhiteboardSave(BaseModel):
    """Shared Excalidraw scene snapshot (team quarter board, or a doc by id)."""

    model_config = ConfigDict(str_strip_whitespace=True)

    title: str = Field(default="Scrum 规划白板", min_length=1, max_length=80)
    scene: dict[str, Any]
    base_version: int = Field(default=0, ge=0)
    quarter: str | None = Field(default=None, max_length=16)

    @field_validator("title")
    @classmethod
    def _non_empty_title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("白板标题不能为空")
        return value.strip()


class WhiteboardCreate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    title: str = Field(default="我的规划白板", min_length=1, max_length=80)


class WhiteboardMetaUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    title: str | None = Field(default=None, max_length=80)
    shared: bool | None = None


class TeamLogoUpdate(BaseModel):
    """Team logo as a base64 data URL (PNG / JPEG / WebP / SVG); empty clears it."""

    model_config = ConfigDict(str_strip_whitespace=True)

    logo: str | None = Field(default=None, max_length=1_600_000)


class CurrentPeriodUpdate(BaseModel):
    """Team-wide current quarter / sprint set by the owning Scrum Master."""

    model_config = ConfigDict(str_strip_whitespace=True)

    kind: Literal["quarter", "sprint"]
    period_id: str | None = Field(default=None, max_length=64)


class SprintLeaveUpdate(BaseModel):
    """Per-person leave hours for one Sprint planning window."""

    model_config = ConfigDict(str_strip_whitespace=True)

    period_id: str = Field(min_length=1, max_length=64)
    person_id: str = Field(min_length=1, max_length=128)
    person_name: str = Field(default="", max_length=200)
    hours: float = Field(ge=0, le=2000)


BoardView = Literal["quarter", "sprint"]

class AuthLogin(BaseModel):
    """Local emergency-admin or LDAP/AD account login."""

    model_config = ConfigDict(str_strip_whitespace=True)

    username: str = Field(min_length=1, max_length=128)
    password: str = Field(min_length=1, max_length=512)

class RegisterRequest(BaseModel):
    """Open self-registration with an explicit role choice."""

    model_config = ConfigDict(str_strip_whitespace=True)

    username: str = Field(min_length=2, max_length=64)
    password: str = Field(min_length=8, max_length=512)
    display_name: str = Field(default="", max_length=64)
    role: Literal["member", "scrum_master"] = "member"

    @field_validator("username")
    @classmethod
    def _safe_username(cls, value: str) -> str:
        cleaned = re.sub(r"\s+", "", value)
        if not re.fullmatch(r"[\w\u4e00-\u9fff.@-]+", cleaned):
            raise ValueError("用户名仅支持字母、数字、中文、点、下划线、连字符与 @")
        return cleaned


class TokenBind(BaseModel):
    """Bind a new PingCode PAT to the operator's personal token vault."""

    model_config = ConfigDict(str_strip_whitespace=True)

    token: str = Field(min_length=8, max_length=4096)
    token_expires_at: str = Field(default="", max_length=32)


class PasswordChange(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    old_password: str = Field(min_length=1, max_length=512)
    new_password: str = Field(min_length=8, max_length=512)


class ProfileUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    display_name: str = Field(min_length=1, max_length=64)


class AdminUserUpdate(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True)

    role: Literal["member", "scrum_master"] | None = None
    status: Literal["active", "disabled"] | None = None


class WhiteboardLockUpdate(BaseModel):
    locked: bool


class MemberTeamSelect(BaseModel):
    """A regular member binds to exactly one team (single-team membership)."""

    model_config = ConfigDict(str_strip_whitespace=True)

    team_id: str = Field(min_length=1, max_length=64)
