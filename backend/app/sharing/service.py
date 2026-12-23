from datetime import datetime, timezone
import secrets
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.attempts.models import Attempt
from app.attempts.service import finalize_if_expired, start_or_resume_attempt
from app.attempts.non_repeating import draw_progress
from app.auth.models import User
from app.exams.models import Exam, ExamVersion
from app.exams.service import _lock_exam
from app.exams.validation import validate_exam_scope
from app.library.service import fail
from .models import ExamShareLink
from .schemas import ShareLinkView, SharedExamInfo, MyAttemptSummary


def _owned_exam(session: Session, exam_id: UUID, owner_id: UUID) -> Exam:
    exam = _lock_exam(session, exam_id)
    if exam.owner_id != owner_id:
        fail(404, 'not_found', 'Exam not found')
    return exam


def _current_link(session: Session, exam_id: UUID) -> ExamShareLink | None:
    return session.scalar(select(ExamShareLink).where(ExamShareLink.exam_id == exam_id,
                                                      ExamShareLink.revoked_at.is_(None)))


def _link_view(link: ExamShareLink, exam: Exam) -> ShareLinkView:
    return ShareLinkView(id=link.id, exam_id=exam.id, token=link.token, is_active=link.is_active,
                         access_mode=exam.access_mode, created_at=link.created_at, revoked_at=link.revoked_at)


def get_share_link(session: Session, exam_id: UUID, owner_id: UUID) -> ShareLinkView | None:
    exam = _owned_exam(session, exam_id, owner_id)
    link = _current_link(session, exam.id)
    return _link_view(link, exam) if link else None


def get_or_create_share_link(session: Session, exam_id: UUID, owner_id: UUID, *, rotate=False) -> ShareLinkView:
    exam = _owned_exam(session, exam_id, owner_id)
    if exam.status != 'published' or exam.published_version is None or not validate_exam_scope(session, exam).valid:
        fail(409, 'exam_not_published_or_invalid', 'Publish a valid exam before sharing')
    link = _current_link(session, exam.id)
    if link and rotate:
        link.revoked_at = datetime.now(timezone.utc)
        link.is_active = False
        session.flush()
        link = None
    if link is None:
        link = ExamShareLink(exam_id=exam.id, token=secrets.token_urlsafe(32))
        session.add(link)
        session.flush()
    return _link_view(link, exam)


def toggle_share_link(session: Session, exam_id: UUID, owner_id: UUID, is_active: bool) -> ShareLinkView:
    exam = _owned_exam(session, exam_id, owner_id)
    link = _current_link(session, exam.id)
    if link is None:
        fail(404, 'not_found', 'Share link not found')
    if is_active and (exam.status != 'published' or not validate_exam_scope(session, exam).valid):
        fail(409, 'exam_not_published_or_invalid', 'Publish a valid exam before sharing')
    link.is_active = is_active
    session.flush()
    return _link_view(link, exam)


def _shared_exam(session: Session, token: str) -> tuple[ExamShareLink, Exam, ExamVersion]:
    link = session.scalar(select(ExamShareLink).where(ExamShareLink.token == token))
    if link is None:
        fail(404, 'not_found', 'Share link not found')
    # Sharing mutations and new entries serialize on the same exam row.
    exam = _lock_exam(session, link.exam_id)
    session.refresh(link)
    if link.revoked_at is not None or not link.is_active or exam.published_version is None:
        fail(404, 'not_found', 'Share link not found')
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == exam.id,
                                                     ExamVersion.version_number == exam.published_version))
    return link, exam, version


def shared_identity(exam: Exam, user: User | None, browser_id: UUID):
    identity = [Attempt.exam_id == exam.id, Attempt.is_creator_attempt.is_(False)]
    if exam.access_mode == 'login_required':
        identity.append(Attempt.user_id == user.id if user else Attempt.id.is_(None))
    else:
        identity.append(Attempt.taker_browser_id == browser_id)
    return identity


def get_shared_exam_info(session: Session, token: str, user: User | None, browser_id: UUID) -> SharedExamInfo:
    link, exam, version = _shared_exam(session, token)
    identity = shared_identity(exam, user, browser_id)
    if version.draw_mode == 'non_repeating' and exam.access_mode == 'login_required':
        identity.append(Attempt.taker_browser_id.is_(None))
    attempts = list(session.scalars(select(Attempt).where(*identity)
                                    .order_by(Attempt.started_at, Attempt.id)))
    now = datetime.now(timezone.utc)
    for attempt in attempts:
        if attempt.state == 'in_progress' and version.draw_mode != 'non_repeating':
            finalize_if_expired(session, attempt, now)
    settings = version.settings
    total = (len(version.selection_rules['fixed_question_ids']) if version.draw_mode == 'fixed'
             else sum(rule['count'] for rule in version.selection_rules['resolved_allocations'])
             if version.scope_kind == 'mixed' else len(version.question_pool_snapshot))
    limit = settings['max_attempts']
    progress = (draw_progress(session, version,
        user_id=user.id if user and exam.access_mode == 'login_required' else None,
        browser_id=browser_id if exam.access_mode != 'login_required' else None,
        limit_reached=limit is not None and len(attempts) >= limit, now=now)
        if exam.access_mode != 'login_required' or user else None)
    return SharedExamInfo(**({'draw_progress': progress} if progress is not None else {}),
        token=link.token, exam_title=version.title, mode=settings['mode'],
        access_mode=exam.access_mode, duration_minutes=settings['duration_minutes'], max_attempts=settings['max_attempts'],
        total_questions=total, show_score=settings['show_score'], show_correct_answers=settings['show_correct_answers'],
        show_explanation=settings['show_explanation'], is_authenticated=user is not None,
        current_user_name=user.display_name if user else None,
        has_active_attempt=any(a.state == 'in_progress' and (a.expires_at is None or a.expires_at > now)
                              for a in attempts), used_attempts=len(attempts))


def start_shared_attempt(session: Session, token: str, user: User | None, browser_id: UUID,
                         taker_display_name: str | None = None, *, restart_after_round: int | None = None):
    link, exam, _ = _shared_exam(session, token)
    if exam.access_mode == 'login_required' and user is None:
        fail(401, 'login_required', 'Login required for this exam')
    name = taker_display_name.strip() if taker_display_name else None
    if exam.access_mode == 'name_required' and not name:
        fail(422, 'taker_name_required', 'Enter your name')
    return start_or_resume_attempt(session, exam.id, user_id=user.id if user else None,
        browser_id=browser_id if exam.access_mode != 'login_required' else None,
        taker_display_name=(name if exam.access_mode == 'name_required' else user.display_name if user else None),
        share_link_id=link.id, restart_after_round=restart_after_round)


def list_my_attempts(session: Session, user_id: UUID) -> list[MyAttemptSummary]:
    # Match shared entry's lock order; reverse only the finished response.
    rows = session.execute(select(Attempt, ExamVersion, ExamShareLink)
        .join(ExamVersion, ExamVersion.id == Attempt.exam_version_id)
        .outerjoin(ExamShareLink, ExamShareLink.id == Attempt.share_link_id)
        .where(Attempt.user_id == user_id).order_by(Attempt.started_at, Attempt.id)).all()
    now = datetime.now(timezone.utc)
    summaries = []
    for attempt, version, link in rows:
        if attempt.state == 'in_progress':
            finalize_if_expired(session, attempt, now)
        settings = version.settings
        summaries.append(MyAttemptSummary(id=attempt.id, exam_id=attempt.exam_id, exam_title=version.title,
            draw_round=attempt.draw_round,
            share_token=link.token if link and link.is_active and link.revoked_at is None else None,
            mode=settings['mode'], state=attempt.state, started_at=attempt.started_at,
            submitted_at=attempt.submitted_at, show_score=settings['show_score'],
            score=attempt.score if settings['show_score'] and attempt.state != 'in_progress' else None,
            total_questions=attempt.total_questions))
    return list(reversed(summaries))
