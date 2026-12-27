from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

ExamScopeKind = Literal['chapter', 'whole_bank', 'mixed']
DrawMode = Literal['fixed', 'per_attempt', 'non_repeating']
ExamMode = Literal['practice', 'exam']
ExamStatus = Literal['draft', 'published']
AccessMode = Literal['login_required', 'name_required', 'anonymous']


class ChapterAllocationRule(BaseModel):
    chapter_id: UUID
    count: int | None = None
    percentage: float | None = None


class ResolvedChapterAllocation(BaseModel):
    chapter_id: UUID
    count: int
    percentage: float | None = None


class ExamSettings(BaseModel):
    access_mode: AccessMode = 'login_required'
    mode: ExamMode = 'practice'
    show_score: bool = True
    show_correct_answers: bool = True
    show_explanation: bool = True
    max_attempts: int | None = Field(default=None, ge=1)
    duration_minutes: int | None = Field(default=None, ge=1)
    shuffle_questions: bool = False
    shuffle_choices: bool = False
    repeat_wrong_in_round: bool = False


class ExamValidationIssue(BaseModel):
    code: str
    message: str
    source_number: str | None = None
    chapter_id: UUID | None = None
    question_id: UUID | None = None
    available: int | None = None
    required: int | None = None


class ExamValidationWarning(BaseModel):
    code: str
    message: str
    source_number: str | None = None
    question_id: UUID
    reason: str


class ExamValidationReport(BaseModel):
    valid: bool
    blocking_issues: list[ExamValidationIssue]
    warnings: list[ExamValidationWarning]
    resolved_allocations: list[ResolvedChapterAllocation]


class ExamSummary(BaseModel):
    id: UUID
    bank_id: UUID
    title: str
    status: ExamStatus
    scope_kind: ExamScopeKind
    draw_mode: DrawMode
    mode: ExamMode
    published_version: int | None
    revision: int
    attempt_count: int
    has_active_attempt: bool = False


class ExamDetail(ExamSummary):
    access_mode: AccessMode = 'login_required'
    scope_chapter_id: UUID | None
    total_questions: int | None
    allocations: list[ChapterAllocationRule]
    settings: ExamSettings
    latest_validation: ExamValidationReport | None = None


class CreateExamRequest(BaseModel):
    title: str | None = None
    scope_kind: ExamScopeKind
    scope_chapter_id: UUID | None = None
    total_questions: int | None = Field(default=None, ge=1)
    allocations: list[ChapterAllocationRule] = Field(default_factory=list)
    draw_mode: DrawMode = 'fixed'
    settings: ExamSettings = Field(default_factory=ExamSettings)


class UpdateExamRequest(BaseModel):
    revision: int = Field(ge=1)
    title: str | None = None
    scope_kind: ExamScopeKind | None = None
    scope_chapter_id: UUID | None = None
    total_questions: int | None = Field(default=None, ge=1)
    allocations: list[ChapterAllocationRule] | None = None
    draw_mode: DrawMode | None = None
    settings: ExamSettings | None = None


class PublishExamRequest(BaseModel):
    revision: int = Field(ge=1)
