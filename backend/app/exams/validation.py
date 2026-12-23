from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.library.models import Chapter, Question
from app.library.preview import build_clean_preview
from app.library.service import load_questions, question_draft
from .allocation import detect_shuffle_lock, resolve_chapter_allocations
from .models import Exam
from .schemas import ChapterAllocationRule, ExamValidationIssue, ExamValidationReport, ExamValidationWarning


QUESTION_ISSUE_MESSAGES = {
    'empty_stem': 'Câu hỏi chưa có nội dung.',
    'insufficient_choices': 'Câu hỏi cần ít nhất hai lựa chọn.',
    'empty_choice': 'Câu hỏi có lựa chọn chưa có nội dung.',
    'missing_answer': 'Câu hỏi chưa có đáp án đúng.',
    'invalid_answer': 'Đáp án đúng không thuộc các lựa chọn của câu hỏi.',
    'unresolved_issue': 'Câu hỏi còn lỗi cần xử lý.',
    'unconfirmed_format_review': 'Câu hỏi còn định dạng cần xác nhận.',
}


def scope_questions(session: Session, exam: Exam, resolved=None):
    query = select(Question).join(Chapter, Question.chapter_id == Chapter.id).where(Question.bank_id == exam.bank_id)
    if exam.scope_kind == 'chapter':
        query = query.where(Question.chapter_id == exam.scope_chapter_id)
    elif exam.scope_kind == 'mixed':
        if resolved is None:
            resolved = resolve_chapter_allocations(exam.total_questions or 0,
                                                   [ChapterAllocationRule.model_validate(r) for r in exam.allocations])
        query = query.where(Question.chapter_id.in_([r.chapter_id for r in resolved if r.count > 0]))
    return load_questions(session, query.order_by(Chapter.order, Chapter.id, Question.order, Question.id)).all()


def validate_exam_scope(session: Session, exam: Exam) -> ExamValidationReport:
    issues, warnings, resolved = [], [], []
    chapters = set(session.scalars(select(Chapter.id).where(Chapter.bank_id == exam.bank_id)))
    if exam.scope_kind == 'chapter' and exam.scope_chapter_id not in chapters:
        issues.append(ExamValidationIssue(code='invalid_chapter', message='Chương không thuộc bộ câu hỏi.', chapter_id=exam.scope_chapter_id))
    if exam.scope_kind == 'mixed':
        try:
            resolved = resolve_chapter_allocations(exam.total_questions or 0,
                                                   [ChapterAllocationRule.model_validate(r) for r in exam.allocations])
        except HTTPException as error:
            issues.append(ExamValidationIssue(code='invalid_allocation', message=error.detail['message']))
        for rule in resolved:
            if rule.chapter_id not in chapters:
                issues.append(ExamValidationIssue(code='invalid_chapter', message='Chương không thuộc bộ câu hỏi.', chapter_id=rule.chapter_id))
    rows = scope_questions(session, exam, resolved)
    from app.library.image_assets import validate_image_refs
    validate_image_refs(session, exam.bank_id, [question_draft(row) for row in rows])
    valid_counts = {}
    for row in rows:
        question = question_draft(row)
        codes = []
        if not ''.join(r.text for r in question.stem).strip() and not question.stem_images:
            codes.append('empty_stem')
        if len(question.choices) < 2:
            codes.append('insufficient_choices')
        if any(not ''.join(r.text for r in c.content).strip() and not c.images for c in question.choices):
            codes.append('empty_choice')
        if question.correct_choice_id is None:
            codes.append('missing_answer')
        elif question.correct_choice_id not in {c.id for c in question.choices}:
            codes.append('invalid_answer')
        if question.issues:
            codes.append('unresolved_issue')
        if any(i.code == 'format_review' for i in build_clean_preview(question).issues):
            codes.append('unconfirmed_format_review')
        issues.extend(ExamValidationIssue(code=code, message=QUESTION_ISSUE_MESSAGES[code],
                                          source_number=question.source_number,
                                          chapter_id=question.chapter_id, question_id=question.id) for code in codes)
        if not codes:
            valid_counts[question.chapter_id] = valid_counts.get(question.chapter_id, 0) + 1
        reason = detect_shuffle_lock(question)
        if reason:
            warnings.append(ExamValidationWarning(code='choice_shuffle_locked', message='Giữ thứ tự lựa chọn của câu hỏi.',
                                                  source_number=question.source_number, question_id=question.id, reason=reason))
    if exam.scope_kind == 'mixed':
        for rule in resolved:
            available = valid_counts.get(rule.chapter_id, 0)
            if available < rule.count:
                issues.append(ExamValidationIssue(code='insufficient_chapter_questions', message='Chương không đủ câu hợp lệ.',
                                                  chapter_id=rule.chapter_id, available=available, required=rule.count))
    elif not rows:
        issues.append(ExamValidationIssue(code='empty_scope', message='Phạm vi đề chưa có câu hỏi.'))
    return ExamValidationReport(valid=not issues, blocking_issues=issues, warnings=warnings, resolved_allocations=resolved)
