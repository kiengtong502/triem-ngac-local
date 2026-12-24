from datetime import datetime
from uuid import UUID, uuid4

from sqlalchemy import Boolean, ForeignKey, Index, Text, func, text, true
from sqlalchemy.orm import Mapped, mapped_column

from app.db import Base, UTCDateTime, utc_now


class ExamShareLink(Base):
    __tablename__ = 'exam_share_links'
    __table_args__ = (Index('uq_exam_share_links_current', 'exam_id', unique=True,
                            postgresql_where=text('revoked_at IS NULL'),
                            sqlite_where=text('revoked_at IS NULL')),)
    id: Mapped[UUID] = mapped_column(primary_key=True, default=uuid4)
    exam_id: Mapped[UUID] = mapped_column(ForeignKey('exams.id', ondelete='CASCADE'), index=True)
    token: Mapped[str] = mapped_column(Text, unique=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, server_default=true())
    created_at: Mapped[datetime] = mapped_column(UTCDateTime, default=utc_now, server_default=func.now())
    revoked_at: Mapped[datetime | None] = mapped_column(UTCDateTime)
