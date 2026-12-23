from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Boolean, CheckConstraint, DateTime, ForeignKey, Integer, Text, UniqueConstraint, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base


class SourceDocument(Base):
    __tablename__ = 'source_documents'
    __table_args__ = (
        UniqueConstraint('bank_id', 'sha256', 'role', name='uq_source_document_content'),
        CheckConstraint("role IN ('questions', 'answer_key')", name='ck_source_role'),
        CheckConstraint("kind IN ('pdf', 'docx', 'md', 'txt')", name='ck_source_kind'),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    filename: Mapped[str] = mapped_column(Text)
    role: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    sha256: Mapped[str] = mapped_column(Text)
    size_bytes: Mapped[int] = mapped_column(Integer)
    storage_relpath: Mapped[str] = mapped_column(Text)
    page_count: Mapped[int | None] = mapped_column(Integer)
    image_discovery: Mapped[dict] = mapped_column(JSONB, default=lambda: {'state': 'not_processed'}, server_default='{"state":"not_processed"}')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ImportImageCandidate(Base):
    __tablename__ = 'import_image_candidates'
    __table_args__ = (
        UniqueConstraint('document_id', 'extractor_version', 'source_key', name='uq_import_image_occurrence'),
        CheckConstraint("state IN ('pending', 'applied', 'ignored', 'blocked')", name='ck_import_image_state'),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    document_id: Mapped[UUID] = mapped_column(ForeignKey('source_documents.id', ondelete='CASCADE'), index=True)
    source_key: Mapped[str] = mapped_column(Text)
    source_order: Mapped[int] = mapped_column(Integer, default=0, server_default='0')
    extractor_version: Mapped[int] = mapped_column(Integer)
    asset_id: Mapped[UUID | None] = mapped_column(ForeignKey('image_assets.id', ondelete='CASCADE'))
    locator: Mapped[dict] = mapped_column(JSONB)
    suggestions: Mapped[list] = mapped_column(JSONB, default=list, server_default='[]')
    state: Mapped[str] = mapped_column(Text, default='pending', server_default='pending')
    revision: Mapped[int] = mapped_column(Integer, default=1, server_default='1')
    error_code: Mapped[str | None] = mapped_column(Text)
    applied_targets: Mapped[list] = mapped_column(JSONB, default=list, server_default='[]')
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class ImportImageOperation(Base):
    __tablename__ = 'import_image_operations'
    __table_args__ = (UniqueConstraint('bank_id', 'request_id', name='uq_import_image_request'),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    request_id: Mapped[str] = mapped_column(Text)
    payload_fingerprint: Mapped[str] = mapped_column(Text)
    result: Mapped[dict] = mapped_column(JSONB)


class SourceBlock(Base):
    __tablename__ = 'source_blocks'
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    document_id: Mapped[UUID] = mapped_column(ForeignKey('source_documents.id', ondelete='CASCADE'), index=True)
    block_id: Mapped[str] = mapped_column(Text)
    order: Mapped[int] = mapped_column(Integer)
    kind: Mapped[str] = mapped_column(Text)
    runs: Mapped[list] = mapped_column(JSONB)
    source: Mapped[dict] = mapped_column(JSONB)
    cells: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    unclassified: Mapped[bool] = mapped_column(Boolean, default=False, server_default='false')
    __table_args__ = (UniqueConstraint('document_id', 'block_id', name='uq_source_block'),)


class ImportJob(Base):
    __tablename__ = 'import_jobs'
    __table_args__ = (
        CheckConstraint("state IN ('queued', 'running', 'succeeded', 'partial', 'failed', 'interrupted')", name='ck_job_state'),
        CheckConstraint("role IN ('questions', 'answer_key')", name='ck_job_role'),
    )
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    document_id: Mapped[UUID] = mapped_column(ForeignKey('source_documents.id', ondelete='CASCADE'), index=True)
    role: Mapped[str] = mapped_column(Text)
    request_id: Mapped[str] = mapped_column(Text, unique=True)
    payload_fingerprint: Mapped[str] = mapped_column(Text)
    # Aliases retain idempotency when another request reuses the same source/job.
    request_aliases: Mapped[dict] = mapped_column(JSONB, default=dict, server_default='{}')
    # Written with each completed group; also protects edits/deletions before retry.
    checkpoint: Mapped[dict] = mapped_column(JSONB, default=dict, server_default='{}')
    state: Mapped[str] = mapped_column(Text, default='queued', server_default='queued', index=True)
    processed_units: Mapped[int] = mapped_column(Integer, default=0, server_default='0')
    total_units: Mapped[int | None] = mapped_column(Integer)
    imported_count: Mapped[int] = mapped_column(Integer, default=0, server_default='0')
    issue_count: Mapped[int] = mapped_column(Integer, default=0, server_default='0')
    error_code: Mapped[str | None] = mapped_column(Text)
    error_message: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())


class AnswerEntry(Base):
    __tablename__ = 'answer_entries'
    id: Mapped[UUID] = mapped_column(primary_key=True)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    import_job_id: Mapped[UUID] = mapped_column(ForeignKey('import_jobs.id', ondelete='CASCADE'), index=True)
    document_id: Mapped[UUID] = mapped_column(ForeignKey('source_documents.id', ondelete='CASCADE'), index=True)
    chapter_hint: Mapped[str | None] = mapped_column(Text)
    source_number: Mapped[str] = mapped_column(Text)
    choice_label: Mapped[str | None] = mapped_column(Text)
    explanation: Mapped[list] = mapped_column(JSONB)
    source_refs: Mapped[list] = mapped_column(JSONB)


class MergeOperation(Base):
    __tablename__ = 'merge_operations'
    __table_args__ = (CheckConstraint("state IN ('preview', 'applied', 'undone')", name='ck_merge_state'),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    bank_id: Mapped[UUID] = mapped_column(ForeignKey('banks.id', ondelete='CASCADE'), index=True)
    import_job_id: Mapped[UUID] = mapped_column(ForeignKey('import_jobs.id', ondelete='CASCADE'), index=True)
    scope_chapter_id: Mapped[UUID | None] = mapped_column(ForeignKey('chapters.id', ondelete='SET NULL'))
    state: Mapped[str] = mapped_column(Text)
    preview_bank_revision: Mapped[int] = mapped_column(Integer)
    preview_rows: Mapped[list] = mapped_column(JSONB)
    resolutions: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    changes: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    applied_revision: Mapped[int | None] = mapped_column(Integer)
    undone_revision: Mapped[int | None] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now(), onupdate=func.now())
