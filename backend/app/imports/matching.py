import re
import unicodedata
from uuid import UUID

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from app.imports.models import AnswerEntry, ImportJob, MergeOperation
from app.imports.parser import choice_label
from app.imports.schemas import MergePreview, MergeRow, TextRun
from app.library.models import Chapter, Choice, Question
from app.library.service import fail, lock_bank, require_in_bank


def normalized(value: str) -> str:
    return ' '.join(''.join(c for c in unicodedata.normalize('NFD', value.casefold().replace('đ', 'd'))
                           if not unicodedata.combining(c)).split())


def source_number(value: str | None) -> str:
    value = normalized(value or '')
    match = re.fullmatch(r'(?:(?:cau|question)\s*)?(\d+)\s*[.:]?', value)
    return str(int(match[1])) if match else value


def chapter_matches(hint: str, title: str) -> bool:
    hint, title = normalized(hint), normalized(title)
    if hint == title:
        return True
    pattern = r'^(chuong|chapter|phan|part)\s+(nhap mon|mo dau|\d+|[ivxlcdm]+)\b'
    h, t = re.match(pattern, hint), re.match(pattern, title)
    groups = {'chuong': 'chapter', 'chapter': 'chapter', 'phan': 'part', 'part': 'part'}
    return bool(h and t and groups[h[1]] == groups[t[1]] and h[2] == t[2])


_IMG_TOKEN_RE = re.compile(r'\[\[img:[^\]]+\]\]')


def question_preview_text(stem: list | None, max_len: int = 120) -> str | None:
    raw = ''.join(
        (run.get('text', '') if isinstance(run, dict) else getattr(run, 'text', ''))
        for run in (stem or [])
    )
    cleaned = ' '.join(_IMG_TOKEN_RE.sub(' ', raw).split())
    if not cleaned:
        return None
    if len(cleaned) <= max_len:
        return cleaned
    return f'{cleaned[:max_len - 1].rstrip()}…'


def resolve_choice(session: Session, question_id: UUID, label: str | None) -> tuple[UUID | None, str | None]:
    if label is None:
        return None, None
    label = label.strip().upper()
    if not label:
        return None, None
    choices = session.scalars(select(Choice).where(Choice.question_id == question_id).order_by(Choice.order, Choice.id)).all()
    explicit = []
    for choice in choices:
        text = ''.join(run['text'] for run in choice.content)
        key = choice_label(text)
        if key:
            explicit.append((key, choice.id))
    keys = {key for key, cid in explicit}
    if len(explicit) == len(choices) and len(keys) != len(explicit):
        return None, label
    if len(keys) == len(explicit) and (len(explicit) == len(choices) or
                                     (len(keys) >= 2 and keys == {chr(ord('A') + i) for i in range(len(keys))})):
        matches = [(key, cid) for key, cid in explicit if key == label]
        return (matches[0][1], matches[0][0]) if len(matches) == 1 else (None, label)
    if len(label) == 1 and 'A' <= label <= 'Z' and ord(label) - ord('A') < len(choices):
        idx = ord(label) - ord('A')
        return choices[idx].id, chr(ord('A') + idx)
    return None, label


def choice_for_label(session: Session, question_id: UUID, label: str | None) -> UUID | None:
    return resolve_choice(session, question_id, label)[0]


def text_runs(runs: list) -> list:
    return [TextRun.model_validate(run).model_dump(mode='json') for run in runs]


def build_merge_preview(session: Session, bank_id: UUID, import_id: UUID,
                        scope_chapter_id: UUID | None = None) -> MergePreview:
    bank = lock_bank(session, bank_id)
    job = require_in_bank(session, ImportJob, import_id, bank_id)
    if job.state in ('queued', 'running'):
        fail(409, 'import_in_progress', 'Import must finish before matching answers')
    chapters = {c.id: c for c in session.scalars(select(Chapter).where(Chapter.bank_id == bank_id))}
    if scope_chapter_id is not None and scope_chapter_id not in chapters:
        fail(404, 'not_found', 'Resource not found')
    questions = session.scalars(select(Question).where(Question.bank_id == bank_id).order_by(Question.id)).all()
    by_number = {}
    for question in questions:
        number = source_number(question.source_number)
        if number and (scope_chapter_id is None or question.chapter_id == scope_chapter_id):
            by_number.setdefault(number, []).append(question)
    entries = session.scalars(select(AnswerEntry).where(AnswerEntry.bank_id == bank_id,
                              or_(AnswerEntry.document_id == job.document_id, AnswerEntry.import_job_id == job.id))
                              .order_by(AnswerEntry.id)).all()
    rows = []
    for entry in entries:
        candidates = [q for q in by_number.get(source_number(entry.source_number), [])
                      if scope_chapter_id is not None or not entry.chapter_hint
                      or chapter_matches(entry.chapter_hint, chapters[q.chapter_id].title)]
        proposed = None
        proposed_label = entry.choice_label.strip().upper() if entry.choice_label and entry.choice_label.strip() else None
        preview_text = None
        conflicts = []
        status = 'unmatched' if not candidates else 'ambiguous'
        if len(candidates) == 1:
            q = candidates[0]
            status = 'matched'
            preview_text = question_preview_text(q.stem)
            proposed, resolved_label = resolve_choice(session, q.id, entry.choice_label)
            if resolved_label is not None:
                proposed_label = resolved_label
            if entry.choice_label is not None and proposed is None:
                conflicts.append('invalid_choice_label')
            if proposed is not None and q.correct_choice_id is not None and q.correct_choice_id != proposed:
                conflicts.append('existing_answer')
            if entry.explanation and q.explanation and text_runs(entry.explanation) != text_runs(q.explanation):
                conflicts.append('existing_explanation')
            if entry.choice_label is None and not entry.explanation:
                conflicts.append('empty_entry')
            if conflicts:
                status = 'conflict'
        rows.append(MergeRow(entry_id=entry.id, status=status, candidate_question_ids=[q.id for q in candidates],
                             proposed_choice_id=proposed, explanation=entry.explanation, conflicts=conflicts,
                             source_number=source_number(entry.source_number) or None,
                             proposed_answer_label=proposed_label, question_preview=preview_text))
    operation = MergeOperation(bank_id=bank_id, import_job_id=import_id, scope_chapter_id=scope_chapter_id,
                               state='preview', preview_bank_revision=bank.revision,
                               preview_rows=[r.model_dump(mode='json') for r in rows])
    session.add(operation)
    session.flush()
    return MergePreview(id=operation.id, bank_revision=bank.revision, rows=rows)
