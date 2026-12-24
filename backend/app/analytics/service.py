from datetime import datetime, timezone
import re
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.attempts.models import Attempt, AttemptItem
from app.attempts.service import finalize_if_expired
from app.auth.models import User
from app.db import acquire_write_lock
from app.exams.models import Exam, ExamVersion
from app.imports.schemas import QuestionImageRef, TextRun
from app.library.models import Chapter, Question
from app.library.service import require
from .schemas import (AttemptAnalyticsRow, ChapterAnalyticsItem, ChoiceDistributionItem,
                      ExamAnalyticsResponse, QuestionAnalyticsItem)

_INLINE_IMAGE_TOKEN_RE = re.compile(r'\[\[img:([A-Za-z0-9_-]+)(?:\|\d+)?\]\]')
_MATH_FORMULA_ALT = 'Công thức toán học'


def _preview(runs: list, images: list | None = None) -> str:
    alt_by_id: dict[str, str] = {}
    for img in images or []:
        if isinstance(img, dict) and img.get('asset_id'):
            alt_by_id[str(img['asset_id'])] = str(img.get('alt') or '').strip()

    def _replace_token(match: re.Match[str]) -> str:
        alt = alt_by_id.get(match.group(1), '')
        return '[biểu thức]' if (not alt or alt == _MATH_FORMULA_ALT) else '[ảnh]'

    raw = ''.join(run['text'] for run in (runs or []) if isinstance(run, dict) and 'text' in run)
    cleaned = _INLINE_IMAGE_TOKEN_RE.sub(_replace_token, raw)
    cleaned = re.sub(r'[ \t]{2,}', ' ', cleaned).strip()
    return cleaned[:200]


def get_exam_analytics(session: Session, exam_id: UUID, include_creator: bool = True) -> ExamAnalyticsResponse:
    exam = require(session, Exam, exam_id)
    now = datetime.now(timezone.utc)
    # Use start/resume's lock order and a refreshed state before grading or reading items.
    acquire_write_lock(session)
    attempts = list(session.scalars(select(Attempt).where(Attempt.exam_id == exam_id)
        .order_by(Attempt.started_at, Attempt.id).with_for_update().execution_options(populate_existing=True)))
    for attempt in attempts:
        if attempt.state == 'in_progress':
            finalize_if_expired(session, attempt, now)
    attempts = [a for a in attempts if include_creator or not a.is_creator_attempt]
    completed = [a for a in attempts if a.state != 'in_progress']
    users = {user.id: user.display_name for user in session.scalars(
        select(User).where(User.id.in_([a.user_id for a in attempts if a.user_id is not None])))}
    rows = [AttemptAnalyticsRow(
        id=a.id, state=a.state, is_creator_attempt=a.is_creator_attempt,
        taker_label=a.taker_display_name or users.get(a.user_id, 'Khách ẩn danh'),
        score=a.score, correct_count=a.correct_count, wrong_count=a.wrong_count,
        unanswered_count=a.unanswered_count, total_questions=a.total_questions,
        duration_seconds=max(0, int(((a.submitted_at or now) - a.started_at).total_seconds())),
        started_at=a.started_at, submitted_at=a.submitted_at) for a in reversed(attempts)]
    completed_rows = [a for a in rows if a.state != 'in_progress']
    scores = [a.score for a in completed_rows if a.score is not None]
    versions = {v.id: {UUID(q['question_id']): q for q in v.question_pool_snapshot}
                for v in session.scalars(select(ExamVersion).where(
                    ExamVersion.id.in_([a.exam_version_id for a in completed])))}
    titles = dict(session.execute(select(Chapter.id, Chapter.title).where(Chapter.bank_id == exam.bank_id)).all())
    numbers = dict(session.execute(select(Question.id, Question.source_number).where(Question.bank_id == exam.bank_id)).all())
    items = {}
    for item in session.scalars(select(AttemptItem).where(AttemptItem.attempt_id.in_([a.id for a in completed]))
                               .order_by(AttemptItem.order, AttemptItem.id).execution_options(populate_existing=True)):
        items.setdefault(item.attempt_id, []).append(item)
    questions = {}
    for attempt in completed:
        for item in items.get(attempt.id, []):
            snapshot = versions[attempt.exam_version_id].get(item.question_id, {})
            chapter_id = UUID(snapshot['chapter_id']) if snapshot.get('chapter_id') else None
            if item.question_id not in questions:
                stem_runs = [TextRun.model_validate(r) for r in (item.stem or [])]
                stem_imgs = [QuestionImageRef.model_validate(r) for r in (item.stem_images or [])]
                questions[item.question_id] = QuestionAnalyticsItem(
                    question_id=item.question_id, chapter_id=chapter_id,
                    chapter_title=titles.get(chapter_id, 'Không có chương'),
                    source_number=numbers.get(item.question_id),
                    stem_preview=_preview(item.stem, item.stem_images),
                    stem=stem_runs,
                    stem_images=stem_imgs,
                    seen_count=0, correct_count=0, wrong_count=0, unanswered_count=0,
                    correct_rate=0.0, choice_distribution=[])
            question = questions[item.question_id]
            question.seen_count += 1
            if item.selected_choice_id is None:
                question.unanswered_count += 1
            elif item.is_correct:
                question.correct_count += 1
            else:
                question.wrong_count += 1
            # Canonical snapshot order supplies labels; displayed labels vary on every shuffle.
            for index, choice in enumerate(item.choices):
                choice_id = UUID(choice['id'])
                distribution = next((c for c in question.choice_distribution if c.choice_id == choice_id), None)
                if distribution is None:
                    raw_content = choice.get('content') or []
                    raw_images = choice.get('images') or []
                    distribution = ChoiceDistributionItem(
                        choice_id=choice_id, label=chr(65 + index),
                        content_preview=_preview(raw_content, raw_images),
                        content=[TextRun.model_validate(r) for r in raw_content],
                        images=[QuestionImageRef.model_validate(r) for r in raw_images],
                        is_correct=choice_id == item.correct_choice_id, selected_count=0)
                    question.choice_distribution.append(distribution)
                if item.selected_choice_id == choice_id:
                    distribution.selected_count += 1
    chapters = {}
    for question in questions.values():
        question.correct_rate = question.correct_count / question.seen_count
        if question.chapter_id not in chapters:
            chapters[question.chapter_id] = ChapterAnalyticsItem(
                chapter_id=question.chapter_id, chapter_title=question.chapter_title,
                seen_count=0, correct_count=0, wrong_count=0, unanswered_count=0, correct_rate=0.0)
        chapter = chapters[question.chapter_id]
        chapter.seen_count += question.seen_count
        chapter.correct_count += question.correct_count
        chapter.wrong_count += question.wrong_count
        chapter.unanswered_count += question.unanswered_count
    for chapter in chapters.values():
        chapter.correct_rate = chapter.correct_count / chapter.seen_count
    return ExamAnalyticsResponse(
        exam_id=exam.id, exam_title=exam.title, include_creator=include_creator,
        total_attempts=len(attempts), completed_attempts=len(completed),
        in_progress_attempts=len(attempts) - len(completed),
        average_score=round(sum(scores) / len(scores), 2) if scores else None,
        highest_score=max(scores) if scores else None, lowest_score=min(scores) if scores else None,
        average_duration_seconds=round(sum(a.duration_seconds for a in completed_rows) / len(completed_rows))
            if completed_rows else None,
        attempts=rows, chapter_stats=list(chapters.values()), question_stats=list(questions.values()))
