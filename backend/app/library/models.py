from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column, relationship

from app.db import Base


class Bank(Base):
    __tablename__ = 'banks'
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    owner_id: Mapped[UUID] = mapped_column(ForeignKey('users.id'), index=True)
    title: Mapped[str] = mapped_column(Text)
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default='1')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), nullable=False)


class Chapter(Base):
    __tablename__ = 'chapters'
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    title: Mapped[str] = mapped_column(Text)
    order: Mapped[int] = mapped_column(Integer)
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default='1')


class Question(Base):
    __tablename__ = 'questions'
    id: Mapped[UUID] = mapped_column(primary_key=True)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    chapter_id: Mapped[UUID] = mapped_column(ForeignKey('chapters.id'), index=True)
    order: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default='0')
    source_number: Mapped[str | None] = mapped_column(Text)
    stem_images: Mapped[list] = mapped_column(JSONB, default=list, server_default='[]')
    stem: Mapped[list] = mapped_column(JSONB)
    explanation: Mapped[list] = mapped_column(JSONB)
    source_refs: Mapped[list] = mapped_column(JSONB)
    answer_evidence: Mapped[list] = mapped_column(JSONB)
    issues: Mapped[list] = mapped_column(JSONB)
    choice_format_decisions: Mapped[dict] = mapped_column(JSONB, default=dict, server_default='{}')
    correct_choice_id: Mapped[UUID | None]
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default='1')
    choices: Mapped[list['Choice']] = relationship(
        order_by='Choice.order', lazy='raise', cascade='all, delete', passive_deletes=True,
    )


class Choice(Base):
    __tablename__ = 'choices'
    id: Mapped[UUID] = mapped_column(primary_key=True)
    question_id: Mapped[UUID] = mapped_column(ForeignKey('questions.id', ondelete='CASCADE'), index=True)
    order: Mapped[int] = mapped_column(Integer)
    images: Mapped[list] = mapped_column(JSONB, default=list, server_default='[]')
    content: Mapped[list] = mapped_column(JSONB)
    source_refs: Mapped[list] = mapped_column(JSONB)
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default='1')


class ImageAsset(Base):
    __tablename__ = 'image_assets'
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    storage_relpath: Mapped[str] = mapped_column(Text, unique=True)
    media_type: Mapped[str] = mapped_column(Text)
    width: Mapped[int] = mapped_column(Integer)
    height: Mapped[int] = mapped_column(Integer)
    size_bytes: Mapped[int] = mapped_column(Integer)
    sha256: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
