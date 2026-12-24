from dataclasses import asdict
from datetime import datetime, timedelta, timezone
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.db import acquire_write_lock
from app.exams.models import Exam, ExamVersion
from app.exams.service import _lock_exam
from app.library.service import fail, require
from .models import Attempt, AttemptItem
from .schemas import AttemptChoiceView, AttemptItemView, AttemptResultView, AttemptSessionView, AttemptSummary
from .snapshot import build_attempt_items, build_retry_items
from .non_repeating import draw_progress, round_history, version_identity


def require_attempt_access(session: Session, attempt_id: UUID, user_id: UUID | None,
                           browser_id: UUID | None, *, owner_only=False) -> Attempt:
    if user_id is None and browser_id is None:
        fail(401, 'unauthenticated', 'Login or taker identity required')
    attempt = _lock_attempt(session, attempt_id)
    exam = require(session, Exam, attempt.exam_id)
    if user_id is not None and exam.owner_id == user_id:
        return attempt
    is_taker = ((user_id is not None and attempt.user_id == user_id)
                or (browser_id is not None and attempt.taker_browser_id == browser_id))
    if not is_taker:
        fail(404, 'not_found', 'Attempt not found')
    if owner_only:
        fail(403, 'owner_required', 'Only the exam owner can view creator results')
    return attempt


class FinalizedConflict(HTTPException):
    """A rejected operation whose preceding expiry finalization must be committed."""


def _lock_attempt(session: Session, attempt_id: UUID) -> Attempt:
    acquire_write_lock(session)
    attempt = session.scalar(select(Attempt).where(Attempt.id == attempt_id).with_for_update()
                             .execution_options(populate_existing=True))
    if attempt is None:
        fail(404, 'not_found', 'Attempt not found')
    return attempt


def _items(session: Session, attempt: Attempt) -> list[AttemptItem]:
    return list(session.scalars(select(AttemptItem).where(AttemptItem.attempt_id == attempt.id)
                               .order_by(AttemptItem.order, AttemptItem.id)
                               .execution_options(populate_existing=True)))


def _grade(session: Session, attempt: Attempt):
    correct = wrong = unanswered = 0
    for item in _items(session, attempt):
        item.is_correct = item.selected_choice_id == item.correct_choice_id
        if item.selected_choice_id is None:
            unanswered += 1
        elif item.is_correct:
            correct += 1
        else:
            wrong += 1
    attempt.correct_count, attempt.wrong_count, attempt.unanswered_count = correct, wrong, unanswered
    attempt.score = round(correct / attempt.total_questions * 10, 2) if attempt.total_questions else 0.0


def finalize_if_expired(session: Session, attempt: Attempt, now: datetime) -> bool:
    attempt = _lock_attempt(session, attempt.id)
    if attempt.state == 'in_progress' and attempt.expires_at is not None and now >= attempt.expires_at:
        _grade(session, attempt)
        attempt.state = 'expired_submitted'
        attempt.submitted_at = attempt.expires_at
        session.flush()
        return True
    return False


def _item_view(item: AttemptItem, attempt: Attempt, settings: dict, *, creator_view=False) -> AttemptItemView:
    checked = item.checked_at is not None
    practice_checked = settings['mode'] == 'practice' and checked
    reveal = creator_view or attempt.state != 'in_progress' or practice_checked
    answers = reveal and (creator_view or settings['show_correct_answers'])
    explanations = reveal and (creator_view or settings['show_explanation'])
    choices = {c['id']: c for c in item.choices}
    return AttemptItemView(
        id=item.id, order=item.order, stem=item.stem, stem_images=item.stem_images or [],
        choices=[AttemptChoiceView(id=key, label=chr(65 + i), content=choices[key]['content'], images=choices[key].get('images') or [])
                 for i, key in enumerate(item.displayed_choice_ids)],
        selected_choice_id=item.selected_choice_id, shuffle_locked=item.shuffle_locked, checked=checked,
        is_correct=item.is_correct if answers or practice_checked else None,
        correct_choice_id=item.correct_choice_id if answers else None,
        explanation=item.explanation if explanations and item.explanation else None)


def _session_view(session: Session, attempt: Attempt, now: datetime, *, resumed: bool) -> AttemptSessionView:
    version = require(session, ExamVersion, attempt.exam_version_id)
    settings = version.settings
    return AttemptSessionView(
        draw_round=attempt.draw_round,
        id=attempt.id, exam_id=attempt.exam_id, exam_version_id=attempt.exam_version_id,
        exam_title=version.title, mode=settings['mode'], state=attempt.state, resumed=resumed,
        started_at=attempt.started_at, expires_at=attempt.expires_at, server_now=now,
        submitted_at=attempt.submitted_at, show_score=settings['show_score'],
        show_correct_answers=settings['show_correct_answers'], show_explanation=settings['show_explanation'],
        items=[_item_view(i, attempt, settings) for i in _items(session, attempt)])


def start_or_resume_attempt(session: Session, exam_id: UUID, *, user_id: UUID | None = None,
                            browser_id: UUID | None = None, taker_display_name: str | None = None,
                            share_link_id: UUID | None = None,
                            restart_after_round: int | None = None,
                            now: datetime | None = None) -> AttemptSessionView:
    exam = _lock_exam(session, exam_id)
    is_creator_attempt = share_link_id is None
    if is_creator_attempt:
        user_id = user_id or exam.owner_id
    now = now if now is not None else datetime.now(timezone.utc)
    if exam.published_version is None:
        fail(409, 'exam_not_published', 'Exam is not published')
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == exam_id,
                                                     ExamVersion.version_number == exam.published_version))
    identity = [Attempt.exam_id == exam_id, Attempt.is_creator_attempt.is_(is_creator_attempt)]
    if is_creator_attempt:
        identity.append((Attempt.user_id == user_id) | Attempt.user_id.is_(None))
    elif browser_id is not None:
        identity.append(Attempt.taker_browser_id == browser_id)
    elif user_id is not None:
        identity.append(Attempt.user_id == user_id)
    else:
        fail(401, 'unauthenticated', 'Taker identity required')
    if version.draw_mode == 'non_repeating' and browser_id is None:
        identity.append(Attempt.taker_browser_id.is_(None))
    active = list(session.scalars(select(Attempt).where(*identity, Attempt.state == 'in_progress')
                                 .order_by(Attempt.started_at, Attempt.id)))
    resumed = None
    expired = False
    for attempt in active:
        expired = finalize_if_expired(session, attempt, now) or expired
        if attempt.state == 'in_progress' and resumed is None:
            resumed = attempt
    if resumed is not None and restart_after_round is None:
        return _session_view(session, resumed, now, resumed=True)
    used = session.scalar(select(func.count()).select_from(Attempt).where(*identity))
    limit = version.settings['max_attempts']
    def conflict(code, message, details=None):
        exception = FinalizedConflict if expired else HTTPException
        raise exception(status_code=409, detail={'code': code, 'message': message, 'details': details})

    if restart_after_round is not None:
        if version.draw_mode != 'non_repeating':
            conflict('draw_mode_not_supported', 'Đề này không sử dụng vòng ôn.')
        if resumed is not None:
            if resumed.exam_version_id == version.id and resumed.draw_round == restart_after_round + 1:
                return _session_view(session, resumed, now, resumed=True)
            conflict('draw_round_active', 'Hãy hoàn thành lượt đang làm trước khi mở vòng mới.')
    if limit is not None and used >= limit:
        conflict('attempt_limit_reached', 'Bạn đã dùng hết lượt làm bài.')
    draw_round, seen = None, set()
    if version.draw_mode == 'non_repeating':
        # Finalize other flows under the same exam lock without transferring their access.
        shared_active = session.scalars(select(Attempt).where(*version_identity(version, user_id, browser_id),
            Attempt.state == 'in_progress').order_by(Attempt.started_at, Attempt.id)).all()
        for other in shared_active:
            expired = finalize_if_expired(session, other, now) or expired
        current = draw_progress(session, version, user_id=user_id, browser_id=browser_id, now=now)
        draw_round, seen = round_history(session, version, user_id, browser_id)
        if restart_after_round is not None:
            if restart_after_round != draw_round:
                conflict('stale_draw_round', 'Vòng ôn đã thay đổi. Vui lòng tải lại tiến độ.')
            if current.has_active_attempt:
                conflict('draw_round_active', 'Hãy hoàn thành lượt đang làm trước khi mở vòng mới.')
            if current.remaining_count:
                conflict('draw_round_not_exhausted', 'Vòng ôn vẫn còn câu mới.')
            draw_round += 1
            seen = set()
        elif current.remaining_count == 0:
            conflict('question_pool_exhausted', 'Bạn đã hoàn thành toàn bộ câu hỏi.', current.model_dump())
    snapshots = (build_attempt_items(version, excluded_question_ids=seen)
                 if version.draw_mode == 'non_repeating' else build_attempt_items(version))
    minutes = version.settings['duration_minutes']
    attempt = Attempt(exam_id=exam_id, exam_version_id=version.id, user_id=user_id,
                      taker_browser_id=browser_id, taker_display_name=taker_display_name, share_link_id=share_link_id,
                      state='in_progress', is_creator_attempt=is_creator_attempt,
                      draw_round=draw_round,
                      started_at=now, expires_at=now + timedelta(minutes=minutes) if minutes else None,
                      total_questions=len(snapshots))
    session.add(attempt)
    session.flush()
    session.add_all([AttemptItem(attempt_id=attempt.id, **asdict(item)) for item in snapshots])
    session.flush()
    return _session_view(session, attempt, now, resumed=False)


def get_draw_progress(session: Session, exam_id: UUID, user_id: UUID):
    exam = require(session, Exam, exam_id)
    if exam.published_version is None:
        return None
    version = session.scalar(select(ExamVersion).where(ExamVersion.exam_id == exam_id,
        ExamVersion.version_number == exam.published_version))
    used = session.scalar(select(func.count()).select_from(Attempt).where(Attempt.exam_id == exam_id,
        Attempt.is_creator_attempt.is_(True), (Attempt.user_id == user_id) | Attempt.user_id.is_(None)))
    limit = version.settings['max_attempts']
    return draw_progress(session, version, user_id=user_id, limit_reached=limit is not None and used >= limit)


def get_attempt_session(session: Session, attempt_id: UUID, *, now: datetime | None = None) -> AttemptSessionView:
    attempt = _lock_attempt(session, attempt_id)
    now = now if now is not None else datetime.now(timezone.utc)
    finalize_if_expired(session, attempt, now)
    return _session_view(session, attempt, now, resumed=True)


def _writable_attempt(session: Session, attempt_id: UUID, now: datetime | None) -> tuple[Attempt, datetime]:
    attempt = _lock_attempt(session, attempt_id)
    now = now if now is not None else datetime.now(timezone.utc)
    finalize_if_expired(session, attempt, now)
    if attempt.state == 'expired_submitted':
        raise FinalizedConflict(status_code=409, detail={
            'code': 'attempt_expired', 'message': 'Attempt has expired', 'details': None})
    if attempt.state == 'submitted':
        fail(409, 'attempt_already_submitted', 'Attempt already submitted')
    return attempt, now


def _require_item(session: Session, attempt_id: UUID, item_id: UUID) -> AttemptItem:
    item = session.scalar(select(AttemptItem).where(AttemptItem.id == item_id, AttemptItem.attempt_id == attempt_id)
                          .execution_options(populate_existing=True))
    if item is None:
        fail(404, 'not_found', 'Attempt item not found')
    return item


def save_answer(session: Session, attempt_id: UUID, item_id: UUID, selected_choice_id: UUID | None,
                *, now: datetime | None = None) -> AttemptItemView:
    attempt, now = _writable_attempt(session, attempt_id, now)
    item = _require_item(session, attempt_id, item_id)
    if item.checked_at is not None:
        fail(409, 'item_already_checked', 'Item already checked')
    if selected_choice_id is not None and str(selected_choice_id) not in item.displayed_choice_ids:
        fail(422, 'invalid_choice', 'Choice does not belong to this item')
    item.selected_choice_id = selected_choice_id
    session.flush()
    return _item_view(item, attempt, require(session, ExamVersion, attempt.exam_version_id).settings)


def check_practice_item(session: Session, attempt_id: UUID, item_id: UUID,
                        *, now: datetime | None = None) -> AttemptItemView:
    attempt, now = _writable_attempt(session, attempt_id, now)
    settings = require(session, ExamVersion, attempt.exam_version_id).settings
    if settings['mode'] != 'practice':
        fail(409, 'check_not_allowed_in_exam_mode', 'Checking is only allowed in practice mode')
    item = _require_item(session, attempt_id, item_id)
    if item.selected_choice_id is None:
        fail(422, 'answer_required', 'Select an answer first')
    if item.checked_at is None:
        item.checked_at = now
        item.is_correct = item.selected_choice_id == item.correct_choice_id
        session.flush()
    return _item_view(item, attempt, settings)


def _is_attempt_taker(attempt: Attempt, exam: Exam, user_id: UUID | None, browser_id: UUID | None) -> bool:
    if user_id is not None and attempt.user_id == user_id:
        return True
    if browser_id is not None and attempt.taker_browser_id == browser_id:
        return True
    return attempt.is_creator_attempt and attempt.user_id is None and user_id is not None and exam.owner_id == user_id


def _attempt_identity(attempt: Attempt, version: ExamVersion):
    identity = [Attempt.exam_id == attempt.exam_id, Attempt.is_creator_attempt.is_(attempt.is_creator_attempt)]
    if attempt.is_creator_attempt:
        identity.append((Attempt.user_id == attempt.user_id) | Attempt.user_id.is_(None))
    elif attempt.taker_browser_id is not None:
        identity.append(Attempt.taker_browser_id == attempt.taker_browser_id)
    elif attempt.user_id is not None:
        identity.append(Attempt.user_id == attempt.user_id)
    else:
        identity.append(Attempt.id == attempt.id)
    if version.draw_mode == 'non_repeating' and attempt.taker_browser_id is None:
        identity.append(Attempt.taker_browser_id.is_(None))
    return identity


def _result_view(session: Session, attempt: Attempt, *, creator_view=False,
                 user_id: UUID | None = None, browser_id: UUID | None = None) -> AttemptResultView:
    version = require(session, ExamVersion, attempt.exam_version_id)
    settings = version.settings
    score = creator_view or settings['show_score']
    items = _items(session, attempt)
    if creator_view:
        caller_is_taker = False
    elif user_id is None and browser_id is None:
        caller_is_taker = True
    else:
        caller_is_taker = _is_attempt_taker(attempt, require(session, Exam, attempt.exam_id), user_id, browser_id)
    retryable = sum(1 for item in items if item.is_correct is not True)
    limit = settings.get('max_attempts')
    limit_ok = True
    if limit is not None and caller_is_taker and retryable > 0:
        used = session.scalar(select(func.count()).select_from(Attempt).where(*_attempt_identity(attempt, version)))
        limit_ok = used < limit
    can_retry_wrong = (caller_is_taker
                       and attempt.state in ('submitted', 'expired_submitted')
                       and retryable > 0
                       and bool(settings.get('show_correct_answers', True))
                       and limit_ok)
    return AttemptResultView(
        draw_round=attempt.draw_round,
        id=attempt.id, exam_id=attempt.exam_id, exam_title=version.title, mode=settings['mode'],
        state=attempt.state, started_at=attempt.started_at, submitted_at=attempt.submitted_at,
        duration_seconds=max(0, int((attempt.submitted_at - attempt.started_at).total_seconds())),
        total_questions=attempt.total_questions, show_score=score,
        score=attempt.score if score else None, correct_count=attempt.correct_count if score else None,
        wrong_count=attempt.wrong_count if score else None, unanswered_count=attempt.unanswered_count if score else None,
        can_retry_wrong=can_retry_wrong, retry_wrong_count=retryable if can_retry_wrong else 0,
        items=[_item_view(i, attempt, settings, creator_view=creator_view) for i in items])


def submit_attempt(session: Session, attempt_id: UUID, *, user_id: UUID | None = None,
                   browser_id: UUID | None = None, now: datetime | None = None) -> AttemptResultView:
    attempt = _lock_attempt(session, attempt_id)
    now = now if now is not None else datetime.now(timezone.utc)
    finalize_if_expired(session, attempt, now)
    if attempt.state == 'in_progress':
        _grade(session, attempt)
        attempt.state = 'submitted'
        attempt.submitted_at = now
        session.flush()
    return _result_view(session, attempt, user_id=user_id, browser_id=browser_id)


def get_attempt_result(session: Session, attempt_id: UUID, *, creator_view: bool = False,
                       user_id: UUID | None = None, browser_id: UUID | None = None,
                       now: datetime | None = None) -> AttemptResultView:
    attempt = _lock_attempt(session, attempt_id)
    now = now if now is not None else datetime.now(timezone.utc)
    finalize_if_expired(session, attempt, now)
    if attempt.state == 'in_progress':
        fail(409, 'attempt_not_submitted', 'Attempt is still in progress')
    return _result_view(session, attempt, creator_view=creator_view, user_id=user_id, browser_id=browser_id)


def retry_wrong_attempt(session: Session, attempt_id: UUID, *, user_id: UUID | None = None,
                        browser_id: UUID | None = None, now: datetime | None = None) -> AttemptSessionView:
    attempt = _lock_attempt(session, attempt_id)
    exam = _lock_exam(session, attempt.exam_id)
    if (user_id is not None or browser_id is not None) and not _is_attempt_taker(attempt, exam, user_id, browser_id):
        fail(403, 'retry_wrong_forbidden', 'Chỉ người làm lượt bài này mới có thể làm lại câu sai.')
    now = now if now is not None else datetime.now(timezone.utc)
    expired = finalize_if_expired(session, attempt, now)

    def reject(status_code: int, code: str, message: str):
        exc = FinalizedConflict if expired else HTTPException
        raise exc(status_code=status_code, detail={'code': code, 'message': message, 'details': None})

    if attempt.state == 'in_progress':
        fail(409, 'attempt_not_finished', 'Lượt làm bài chưa kết thúc.')
    version = require(session, ExamVersion, attempt.exam_version_id)
    if not version.settings.get('show_correct_answers', True):
        reject(403, 'retry_wrong_disabled', 'Đề thi không cho phép xem đáp án đúng nên không thể làm lại câu sai.')
    identity = _attempt_identity(attempt, version)
    active = list(session.scalars(select(Attempt).where(*identity, Attempt.state == 'in_progress')
                                 .order_by(Attempt.started_at, Attempt.id)))
    for other in active:
        expired = finalize_if_expired(session, other, now) or expired
        if other.state == 'in_progress':
            reject(409, 'active_attempt_exists', 'Bạn đang có lượt làm bài chưa hoàn thành.')
    used = session.scalar(select(func.count()).select_from(Attempt).where(*identity))
    limit = version.settings.get('max_attempts')
    if limit is not None and used >= limit:
        reject(409, 'attempt_limit_reached', 'Bạn đã dùng hết lượt làm bài.')
    wrong_ids = list(dict.fromkeys(
        item.question_id for item in _items(session, attempt) if item.is_correct is not True))
    snapshots = build_retry_items(version, wrong_ids)
    if not snapshots:
        reject(422, 'no_wrong_questions', 'Không có câu sai hoặc bỏ trống để làm lại.')
    minutes = version.settings.get('duration_minutes')
    new_attempt = Attempt(
        exam_id=attempt.exam_id,
        exam_version_id=attempt.exam_version_id,
        user_id=attempt.user_id,
        taker_browser_id=attempt.taker_browser_id,
        taker_display_name=attempt.taker_display_name,
        share_link_id=attempt.share_link_id,
        state='in_progress',
        is_creator_attempt=attempt.is_creator_attempt,
        draw_round=None,
        started_at=now,
        expires_at=now + timedelta(minutes=minutes) if minutes else None,
        total_questions=len(snapshots),
    )
    session.add(new_attempt)
    session.flush()
    session.add_all([AttemptItem(attempt_id=new_attempt.id, **asdict(item)) for item in snapshots])
    session.flush()
    return _session_view(session, new_attempt, now, resumed=False)


def list_exam_attempts(session: Session, exam_id: UUID, *, owner_id: UUID | None = None,
                       now: datetime | None = None) -> list[AttemptSummary]:
    now = now if now is not None else datetime.now(timezone.utc)
    # The outer joins preserve an owned exam with no attempts, while enforcing ownership in one query.
    # Match start/resume's lock order; reverse only the finished response.
    query = (select(Exam.id, Attempt, ExamVersion).select_from(Exam)
             .outerjoin(Attempt, Attempt.exam_id == Exam.id)
             .outerjoin(ExamVersion, Attempt.exam_version_id == ExamVersion.id)
             .where(Exam.id == exam_id).order_by(Attempt.started_at, Attempt.id))
    if owner_id is not None:
        query = query.where(Exam.owner_id == owner_id)
    rows = session.execute(query).all()
    if not rows:
        fail(404, 'not_found', 'Exam not found')
    summaries = []
    for _, attempt, version in rows:
        if attempt is None:
            continue
        if attempt.state == 'in_progress':
            finalize_if_expired(session, attempt, now)
        show_score = version.settings['show_score']
        summaries.append(AttemptSummary(
            draw_round=attempt.draw_round,
            id=attempt.id, exam_id=attempt.exam_id, exam_version_id=attempt.exam_version_id, state=attempt.state,
            is_creator_attempt=attempt.is_creator_attempt, started_at=attempt.started_at, expires_at=attempt.expires_at,
            user_id=attempt.user_id, taker_display_name=attempt.taker_display_name,
            submitted_at=attempt.submitted_at, total_questions=attempt.total_questions, show_score=show_score,
            score=attempt.score if show_score else None, correct_count=attempt.correct_count if show_score else None))
    return list(reversed(summaries))
