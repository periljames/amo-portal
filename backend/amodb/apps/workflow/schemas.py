from typing import Literal
from pydantic import BaseModel, Field, ConfigDict, model_validator


class ApprovalStage(BaseModel):
    model_config = ConfigDict(extra="forbid")
    key: str = Field(min_length=1, max_length=64, pattern=r"^[a-z][a-z0-9_]*$")
    label: str = Field(min_length=1, max_length=120)
    capability: str = Field(min_length=1, max_length=120)
    routing: Literal["LINE_MANAGER", "FUNCTIONAL_MANAGER", "POSITION", "REVIEWER_POOL"]
    position_id: str | None = Field(default=None, max_length=36)
    reviewer_user_ids: list[str] = Field(default_factory=list, max_length=20)
    quorum: int = Field(default=1, ge=1, le=20)
    independent: bool = True
    due_days: int = Field(default=7, ge=1, le=365)

    @model_validator(mode="after")
    def valid_route(self):
        if self.routing == "POSITION" and not self.position_id:
            raise ValueError("Position routing requires a designated position")
        if self.routing == "REVIEWER_POOL" and len(set(self.reviewer_user_ids)) < self.quorum:
            raise ValueError("Reviewer pool cannot satisfy its quorum")
        if self.routing != "REVIEWER_POOL" and self.quorum != 1:
            raise ValueError("Multiple reviewers require an explicit reviewer pool")
        return self


class ApprovalPolicyDefinition(BaseModel):
    model_config = ConfigDict(extra="forbid")
    stages: list[ApprovalStage] = Field(min_length=1, max_length=12)

    @model_validator(mode="after")
    def unique_stages(self):
        if len({stage.key for stage in self.stages}) != len(self.stages):
            raise ValueError("Stage keys must be unique")
        return self


class ApprovalDecisionBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["APPROVE", "RETURN", "REJECT"]
    reason: str = Field(min_length=3, max_length=4000)
    revision: str = Field(min_length=1, max_length=128)
