from datetime import datetime
from typing import Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.exams.schemas import ExamMode
from app.imports.schemas import TextRun, QuestionImageRef

AttemptState = Literal['in_progress', 'submitted', 'expired_submitted']


class StartAttemptRequest(BaseModel):
    restart_after_round: int | None = Field(default=None, ge=1, strict=True)


class NonRepeatingProgress(BaseModel):
    round_number: int
    pool_total: int
    seen_count: int
    remaining_count: int
    next_attempt_count: int
    has_active_attempt: bool
    can_start_new_round: bool
    repeat_wrong_in_round: bool = False


class AttemptChoiceView(BaseModel):
    images: list[QuestionImageRef] = Field(default_factory=list)
    id: UUID
    label: str
    content: list[TextRun]


class AttemptItemView(BaseModel):
    stem_images: list[QuestionImageRef] = Field(default_factory=list)
    id: UUID
    order: int
    stem: list[TextRun]
    choices: list[AttemptChoiceView]
    selected_choice_id: UUID | None
    shuffle_locked: bool
    checked: bool
    is_correct: bool | None = None
    correct_choice_id: UUID | None = None
    explanation: list[TextRun] | None = None


class AttemptSummary(BaseModel):
    draw_round: int | None = None
    id: UUID
    exam_id: UUID
    exam_version_id: UUID
    state: AttemptState
    is_creator_attempt: bool
    taker_display_name: str | None = None
    user_id: UUID | None = None
    started_at: datetime
    expires_at: datetime | None
    submitted_at: datetime | None
    total_questions: int
    show_score: bool
    score: float | None
    correct_count: int | None


class AttemptSessionView(BaseModel):
    draw_round: int | None = None
    id: UUID
    exam_id: UUID
    exam_version_id: UUID
    exam_title: str
    mode: ExamMode
    state: AttemptState
    resumed: bool
    started_at: datetime
    expires_at: datetime | None
    server_now: datetime
    submitted_at: datetime | None
    show_score: bool
    show_correct_answers: bool
    show_explanation: bool
    items: list[AttemptItemView]


class AttemptResultView(BaseModel):
    draw_round: int | None = None
    id: UUID
    exam_id: UUID
    exam_title: str
    mode: ExamMode
    state: AttemptState
    started_at: datetime
    submitted_at: datetime | None
    duration_seconds: int
    total_questions: int
    show_score: bool
    score: float | None
    correct_count: int | None
    wrong_count: int | None
    unanswered_count: int | None
    can_retry_wrong: bool = False
    retry_wrong_count: int = 0
    items: list[AttemptItemView]


class SaveAnswerRequest(BaseModel):
    selected_choice_id: UUID | None = None
