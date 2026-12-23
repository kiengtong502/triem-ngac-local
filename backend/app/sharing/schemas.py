from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, Field

from app.exams.schemas import AccessMode, ExamMode
from app.attempts.schemas import AttemptState, NonRepeatingProgress, StartAttemptRequest


class ShareLinkView(BaseModel):
    id: UUID
    exam_id: UUID
    token: str
    is_active: bool
    access_mode: AccessMode
    created_at: datetime
    revoked_at: datetime | None


class CreateShareLinkRequest(BaseModel):
    rotate: bool = False


class ToggleShareLinkRequest(BaseModel):
    is_active: bool


class SharedExamInfo(BaseModel):
    draw_progress: NonRepeatingProgress | None = None
    token: str
    exam_title: str
    mode: ExamMode
    access_mode: AccessMode
    duration_minutes: int | None
    max_attempts: int | None
    total_questions: int
    show_score: bool
    show_correct_answers: bool
    show_explanation: bool
    is_authenticated: bool
    current_user_name: str | None
    has_active_attempt: bool
    used_attempts: int


class StartSharedAttemptRequest(StartAttemptRequest):
    taker_display_name: str | None = Field(default=None, max_length=200)


class MyAttemptSummary(BaseModel):
    draw_round: int | None = None
    id: UUID
    exam_id: UUID
    exam_title: str
    share_token: str | None
    mode: ExamMode
    state: AttemptState
    started_at: datetime
    submitted_at: datetime | None
    show_score: bool
    score: float | None
    total_questions: int
