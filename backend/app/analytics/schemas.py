from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field

from app.attempts.schemas import AttemptState
from app.imports.schemas import QuestionImageRef, TextRun


class ChoiceDistributionItem(BaseModel):
    choice_id: UUID
    label: str
    content_preview: str
    content: list[TextRun] = Field(default_factory=list)
    images: list[QuestionImageRef] = Field(default_factory=list)
    is_correct: bool
    selected_count: int


class QuestionAnalyticsItem(BaseModel):
    question_id: UUID
    chapter_id: UUID | None
    chapter_title: str
    source_number: str | None
    stem_preview: str
    stem: list[TextRun] = Field(default_factory=list)
    stem_images: list[QuestionImageRef] = Field(default_factory=list)
    seen_count: int
    correct_count: int
    wrong_count: int
    unanswered_count: int
    correct_rate: float
    choice_distribution: list[ChoiceDistributionItem]


class ChapterAnalyticsItem(BaseModel):
    chapter_id: UUID | None
    chapter_title: str
    seen_count: int
    correct_count: int
    wrong_count: int
    unanswered_count: int
    correct_rate: float


class AttemptAnalyticsRow(BaseModel):
    id: UUID
    state: AttemptState
    is_creator_attempt: bool
    taker_label: str
    score: float | None
    correct_count: int | None
    wrong_count: int | None
    unanswered_count: int | None
    total_questions: int
    duration_seconds: int
    started_at: datetime
    submitted_at: datetime | None


class ExamAnalyticsResponse(BaseModel):
    exam_id: UUID
    exam_title: str
    include_creator: bool
    total_attempts: int
    completed_attempts: int
    in_progress_attempts: int
    average_score: float | None
    highest_score: float | None
    lowest_score: float | None
    average_duration_seconds: int | None
    attempts: list[AttemptAnalyticsRow]
    chapter_stats: list[ChapterAnalyticsItem]
    question_stats: list[QuestionAnalyticsItem]
