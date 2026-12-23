from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import CheckConstraint, DateTime, ForeignKey, Integer, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class Exam(Base):
    __tablename__ = 'exams'
    __table_args__ = (
        CheckConstraint("status IN ('draft', 'published')", name='exam_status'),
        CheckConstraint("scope_kind IN ('chapter', 'whole_bank', 'mixed')", name='exam_scope_kind'),
        CheckConstraint("draw_mode IN ('fixed', 'per_attempt', 'non_repeating')", name='exam_draw_mode'),
        CheckConstraint("access_mode IN ('login_required', 'name_required', 'anonymous')", name='exam_access_mode'),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey('users.id'), index=True)
    access_mode: Mapped[str] = mapped_column(Text, default='login_required', server_default='login_required')
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    title: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text, default='draft', server_default='draft')
    scope_kind: Mapped[str] = mapped_column(Text)
    scope_chapter_id: Mapped[UUID | None] = mapped_column(ForeignKey('chapters.id', ondelete='SET NULL'))
    draw_mode: Mapped[str] = mapped_column(Text)
    total_questions: Mapped[int | None] = mapped_column(Integer)
    allocations: Mapped[list] = mapped_column(JSONB, default=list, server_default='[]')
    settings: Mapped[dict] = mapped_column(JSONB)
    published_version: Mapped[int | None] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default='1')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class ExamVersion(Base):
    __tablename__ = 'exam_versions'
    __table_args__ = (UniqueConstraint('exam_id', 'version_number', name='uq_exam_version'),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    exam_id: Mapped[UUID] = mapped_column(ForeignKey('exams.id', ondelete='CASCADE'), index=True)
    version_number: Mapped[int] = mapped_column(Integer)
    title: Mapped[str] = mapped_column(Text)
    scope_kind: Mapped[str] = mapped_column(Text)
    draw_mode: Mapped[str] = mapped_column(Text)
    settings: Mapped[dict] = mapped_column(JSONB)
    selection_rules: Mapped[dict] = mapped_column(JSONB)
    question_pool_snapshot: Mapped[list] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
