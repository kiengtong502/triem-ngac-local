from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, Float, ForeignKey, Index, Integer, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class Attempt(Base):
    __tablename__ = 'attempts'
    __table_args__ = (
        CheckConstraint("state IN ('in_progress', 'submitted', 'expired_submitted')", name='attempt_state'),
        CheckConstraint('draw_round IS NULL OR draw_round >= 1', name='attempt_draw_round'),
        Index('ix_attempts_version_user_round', 'exam_version_id', 'user_id', 'draw_round'),
        Index('ix_attempts_version_browser_round', 'exam_version_id', 'taker_browser_id', 'draw_round'),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    user_id: Mapped[UUID | None] = mapped_column(ForeignKey('users.id'), index=True)
    taker_display_name: Mapped[str | None] = mapped_column(Text)
    taker_browser_id: Mapped[UUID | None] = mapped_column(index=True)
    share_link_id: Mapped[UUID | None] = mapped_column(ForeignKey('exam_share_links.id', ondelete='SET NULL'), index=True)
    exam_id: Mapped[UUID] = mapped_column(ForeignKey('exams.id', ondelete='CASCADE'), index=True)
    exam_version_id: Mapped[UUID] = mapped_column(ForeignKey('exam_versions.id', ondelete='CASCADE'), index=True)
    state: Mapped[str] = mapped_column(Text, default='in_progress', index=True)
    is_creator_attempt: Mapped[bool] = mapped_column(Boolean, default=True, server_default='true')
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    expires_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    score: Mapped[float | None] = mapped_column(Float)
    correct_count: Mapped[int | None] = mapped_column(Integer)
    wrong_count: Mapped[int | None] = mapped_column(Integer)
    unanswered_count: Mapped[int | None] = mapped_column(Integer)
    total_questions: Mapped[int] = mapped_column(Integer)
    draw_round: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class AttemptItem(Base):
    __tablename__ = 'attempt_items'
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    attempt_id: Mapped[UUID] = mapped_column(ForeignKey('attempts.id', ondelete='CASCADE'), index=True)
    question_id: Mapped[UUID] = mapped_column()
    order: Mapped[int] = mapped_column(Integer)
    stem_images: Mapped[list] = mapped_column(JSONB, default=list, server_default='[]')
    stem: Mapped[list] = mapped_column(JSONB)
    choices: Mapped[list] = mapped_column(JSONB)
    displayed_choice_ids: Mapped[list] = mapped_column(JSONB)
    correct_choice_id: Mapped[UUID] = mapped_column()
    explanation: Mapped[list] = mapped_column(JSONB)
    shuffle_locked: Mapped[bool] = mapped_column(Boolean, default=False)
    selected_choice_id: Mapped[UUID | None] = mapped_column()
    checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_correct: Mapped[bool | None] = mapped_column(Boolean)
