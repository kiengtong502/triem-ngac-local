import random
from copy import deepcopy
from datetime import datetime, timezone
from uuid import UUID

from fastapi import HTTPException
from sqlalchemy import func, or_, select
from sqlalchemy.orm import Session

from app.db import acquire_write_lock
from app.library.models import Bank, Chapter
from app.attempts.models import Attempt
from app.library.preview import build_clean_preview
from app.library.service import check_revision, fail, lock_bank, question_draft, require
from .allocation import detect_shuffle_lock, resolve_chapter_allocations
from .models import Exam, ExamVersion
from .schemas import CreateExamRequest, ExamDetail, ExamSettings, ExamSummary, ExamValidationReport, UpdateExamRequest
from .validation import scope_questions, validate_exam_scope


def require_owned_exam(session: Session, exam_id: UUID, user_id: UUID) -> Exam:
    exam = require(session, Exam, exam_id)
    if exam.owner_id != user_id:
        fail(404, 'not_found', 'Resource not found')
    return exam


def _active_creator_attempt_filters(owner_id: UUID, now: datetime):
    return (
        Attempt.is_creator_attempt.is_(True),
        (Attempt.user_id == owner_id) | Attempt.user_id.is_(None),
        Attempt.taker_browser_id.is_(None),
        Attempt.state == 'in_progress',
        or_(Attempt.expires_at.is_(None), Attempt.expires_at > now),
    )


def get_exam(session: Session, exam_id: UUID, user_id: UUID | None = None) -> ExamDetail:
    exam = require(session, Exam, exam_id)
    owner_id = user_id or exam.owner_id
    now = datetime.now(timezone.utc)
    has_active_attempt = (
        session.scalar(
            select(Attempt.id)
            .where(Attempt.exam_id == exam.id, *_active_creator_attempt_filters(owner_id, now))
            .limit(1)
        )
        is not None
    )
    return ExamDetail(id=exam.id, bank_id=exam.bank_id, access_mode=exam.access_mode, title=exam.title, status=exam.status,
                      scope_kind=exam.scope_kind, draw_mode=exam.draw_mode,
                      mode=ExamSettings.model_validate(exam.settings).mode, published_version=exam.published_version,
                      revision=exam.revision, attempt_count=session.scalar(select(func.count()).select_from(Attempt)
                          .where(Attempt.exam_id == exam.id)), has_active_attempt=has_active_attempt,
                      scope_chapter_id=exam.scope_chapter_id,
                      total_questions=exam.total_questions, allocations=exam.allocations, settings=exam.settings,
                      latest_validation=validate_exam_scope(session, exam))


def list_exams(session: Session, bank_id: UUID, user_id: UUID | None = None) -> list[ExamSummary]:
    bank = require(session, Bank, bank_id)
    owner_id = user_id or bank.owner_id
    now = datetime.now(timezone.utc)
    counts = (select(Attempt.exam_id, func.count().label('count')).group_by(Attempt.exam_id).subquery())
    rows = list(
        session.execute(
            select(Exam, func.coalesce(counts.c.count, 0))
            .outerjoin(counts, counts.c.exam_id == Exam.id)
            .where(Exam.bank_id == bank_id)
            .order_by(Exam.created_at, Exam.id)
        )
    )
    exam_ids = [exam.id for exam, _ in rows]
    active_exam_ids = (
        set(
            session.scalars(
                select(Attempt.exam_id)
                .where(Attempt.exam_id.in_(exam_ids), *_active_creator_attempt_filters(owner_id, now))
                .distinct()
            )
        )
        if exam_ids
        else set()
    )
    return [ExamSummary(id=exam.id, bank_id=exam.bank_id, title=exam.title, status=exam.status,
                        scope_kind=exam.scope_kind, draw_mode=exam.draw_mode,
                        mode=ExamSettings.model_validate(exam.settings).mode, published_version=exam.published_version,
                        revision=exam.revision, attempt_count=count,
                        has_active_attempt=exam.id in active_exam_ids) for exam, count in rows]


def _validate_config(session: Session, bank_id: UUID, payload: CreateExamRequest):
    if payload.scope_kind != 'chapter':
        payload.scope_chapter_id = None
    if payload.scope_kind != 'mixed':
        payload.total_questions = None
        payload.allocations = []
    ids = [rule.chapter_id for rule in payload.allocations]
    if payload.scope_kind == 'chapter':
        if payload.scope_chapter_id is None:
            fail(422, 'invalid_chapter', 'Đề theo chương cần chọn một chương.')
        ids.append(payload.scope_chapter_id)
    chapters = set(session.scalars(select(Chapter.id).where(Chapter.bank_id == bank_id)))
    if any(identifier not in chapters for identifier in ids):
        fail(422, 'invalid_chapter', 'Chương không thuộc bộ câu hỏi.')
    if payload.scope_kind == 'mixed' and payload.total_questions is not None and payload.allocations:
        resolve_chapter_allocations(payload.total_questions, payload.allocations)


def _title(session: Session, bank: Bank, payload: CreateExamRequest) -> str:
    if payload.title and payload.title.strip():
        return payload.title.strip()
    if payload.scope_kind == 'chapter':
        return require(session, Chapter, payload.scope_chapter_id).title
    if payload.scope_kind == 'mixed':
        return f'Đề trộn - {bank.title}'
    return bank.title


def create_exam(session: Session, bank_id: UUID, payload: CreateExamRequest) -> ExamDetail:
    bank = lock_bank(session, bank_id)
    _validate_config(session, bank_id, payload)
    data = payload.model_dump(mode='json', exclude={'title', 'scope_chapter_id'})
    exam = Exam(bank_id=bank_id, owner_id=bank.owner_id, access_mode=payload.settings.access_mode,
                title=_title(session, bank, payload), scope_chapter_id=payload.scope_chapter_id, **data)
    session.add(exam)
    session.flush()
    return get_exam(session, exam.id)


def _lock_exam(session: Session, exam_id: UUID) -> Exam:
    acquire_write_lock(session)
    exam = session.scalar(select(Exam).where(Exam.id == exam_id).with_for_update()
                          .execution_options(populate_existing=True))
    if exam is None:
        fail(404, 'not_found', 'Exam not found')
    return exam


def update_exam(session: Session, exam_id: UUID, payload: UpdateExamRequest) -> ExamDetail:
    exam = _lock_exam(session, exam_id)
    check_revision(exam.revision, payload.revision)
    changes = payload.model_dump(exclude_unset=True, exclude={'revision'})
    if any(changes.get(key, 'present') is None for key in ('scope_kind', 'draw_mode', 'allocations', 'settings')):
        fail(422, 'invalid_exam', 'Cấu hình đề không được để trống.')
    current = {key: getattr(exam, key) for key in CreateExamRequest.model_fields}
    config = CreateExamRequest.model_validate(current | changes)
    _validate_config(session, exam.bank_id, config)
    if 'title' in changes:
        changes['title'] = _title(session, require(session, Bank, exam.bank_id), config)
    for key in changes.keys() | {'scope_chapter_id', 'total_questions', 'allocations'}:
        value = getattr(config, key)
        if key == 'title':
            value = changes[key]
        elif key in ('settings', 'allocations'):
            value = config.model_dump(mode='json')[key]
        setattr(exam, key, value)
    exam.revision += 1
    exam.access_mode = config.settings.access_mode
    session.flush()
    return get_exam(session, exam.id)


def delete_exam(session: Session, exam_id: UUID) -> None:
    session.delete(_lock_exam(session, exam_id))
    session.flush()


def validate_exam(session: Session, exam_id: UUID) -> ExamValidationReport:
    return validate_exam_scope(session, require(session, Exam, exam_id))


def publish_exam(session: Session, exam_id: UUID, expected_revision: int) -> ExamDetail:
    # All library writes lock the bank first; use the same order for a consistent snapshot.
    bank_id = require(session, Exam, exam_id).bank_id
    lock_bank(session, bank_id)
    exam = _lock_exam(session, exam_id)
    check_revision(exam.revision, expected_revision)
    report = validate_exam_scope(session, exam)
    if not report.valid:
        raise HTTPException(status_code=422, detail={'code': 'exam_validation_failed',
                            'message': 'Đề còn lỗi cần sửa trước khi công bố.',
                            'details': report.model_dump(mode='json', include={'blocking_issues', 'warnings'})})
    pool = []
    for row in scope_questions(session, exam, report.resolved_allocations):
        question = question_draft(row)
        clean = build_clean_preview(question).model_dump(mode='json')
        reason = detect_shuffle_lock(question)
        pool.append({'question_id': str(row.id), 'chapter_id': str(row.chapter_id), 'order': row.order,
                     'clean_stem': clean['stem'], 'clean_stem_images': clean['stem_images'], 'clean_choices': clean['choices'],
                     'correct_choice_id': str(question.correct_choice_id),
                     'explanation': [r.model_dump(mode='json') for r in question.explanation],
                     'shuffle_locked': reason is not None, 'shuffle_lock_reason': reason})
    selection = {'resolved_allocations': [r.model_dump(mode='json') for r in report.resolved_allocations]}
    if exam.draw_mode == 'fixed':
        if exam.scope_kind == 'mixed':
            fixed = []
            for rule in report.resolved_allocations:
                fixed.extend(random.sample([q['question_id'] for q in pool if q['chapter_id'] == str(rule.chapter_id)], rule.count))
        else:
            fixed = [q['question_id'] for q in pool]
        selection['fixed_question_ids'] = fixed
    version = ExamVersion(exam_id=exam.id, version_number=(exam.published_version or 0) + 1,
                          title=exam.title, scope_kind=exam.scope_kind, draw_mode=exam.draw_mode,
                          settings=deepcopy(exam.settings), selection_rules=selection, question_pool_snapshot=pool)
    session.add(version)
    exam.status = 'published'
    exam.published_version = version.version_number
    exam.revision += 1
    session.flush()
    return get_exam(session, exam.id)
