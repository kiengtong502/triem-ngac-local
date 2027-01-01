from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field, field_validator, model_validator

from app.imports.schemas import ChapterDraft, QuestionDraft, SourceDocumentSummary, SourceRef, TextRun, QuestionImageRef


class ErrorResponse(BaseModel):
    code: str
    message: str
    details: Any = None


class BankSummary(BaseModel):
    id: UUID
    title: str
    revision: int
    question_count: int
    issue_count: int
    created_at: datetime


class BankDetail(BankSummary):
    chapters: list[ChapterDraft]
    sources: list[SourceDocumentSummary] = Field(default_factory=list)


class CreateBank(BaseModel):
    title: str


class UpdateBank(CreateBank):
    revision: int = Field(ge=1)


class Position(BaseModel):
    before_id: UUID | None = None
    after_id: UUID | None = None

    @model_validator(mode='after')
    def one_anchor(self):
        if self.before_id is not None and self.after_id is not None:
            raise ValueError('Chỉ chọn chèn trước hoặc sau một mục.')
        return self


class CreateChapter(Position):
    bank_revision: int = Field(ge=1)
    title: str


class UpdateChapter(CreateChapter):
    order: int


class CreateQuestion(Position):
    bank_revision: int = Field(ge=1)
    question: QuestionDraft


class MoveRequest(BaseModel):
    bank_revision: int = Field(ge=1)
    direction: Literal['up', 'down']


class UpdateQuestion(BaseModel):
    revision: int = Field(ge=1)
    question: QuestionDraft


class QuestionPage(BaseModel):
    items: list[QuestionDraft]
    total: int


class QuestionPosition(BaseModel):
    index: int
    total: int
    previous_id: UUID | None = None
    next_id: UUID | None = None


class RestructureRequest(BaseModel):
    bank_revision: int = Field(ge=1)
    question_ids: list[UUID]
    source_block_ids: list[str]
    replacements: list[QuestionDraft]


class RestructureResult(BaseModel):
    revision: int
    question_ids: list[UUID]


class CleanIssue(BaseModel):
    code: str
    message: str


class CleanChoice(BaseModel):
    images: list[QuestionImageRef] = Field(default_factory=list)

    @field_validator('images', mode='before')
    @classmethod
    def old_null_images(cls, value):
        return value or []

    id: UUID
    content: list[TextRun]


class CleanQuestion(BaseModel):
    stem_images: list[QuestionImageRef] = Field(default_factory=list)
    id: UUID
    stem: list[TextRun]
    choices: list[CleanChoice]
    issues: list[CleanIssue]


class SourcePageLinks(BaseModel):
    page_to_answer: dict[str, SourceRef] = Field(default_factory=dict)
    answer_pages: list[str] = Field(default_factory=list)
