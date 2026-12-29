from __future__ import annotations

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
    # Planning-check standards (local Traceboard assumptions; never written
    # back to PingCode). Sprint load counts leaf tasks only.
    capacity_hours_per_day: float = Field(default=8.0, ge=1, le=24)
    capacity_workdays_per_week: int = Field(default=5, ge=1, le=7)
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


class WhiteboardSave(BaseModel):
    """Shared Excalidraw scene snapshot (single board per workspace, P0)."""

    model_config = ConfigDict(str_strip_whitespace=True)

    title: str = Field(default="Scrum 规划白板", min_length=1, max_length=80)
    scene: dict[str, Any]
    base_version: int = Field(default=0, ge=0)

    @field_validator("title")
    @classmethod
    def _non_empty_title(cls, value: str) -> str:
        if not value.strip():
            raise ValueError("白板标题不能为空")
        return value.strip()


BoardView = Literal["quarter", "sprint"]
