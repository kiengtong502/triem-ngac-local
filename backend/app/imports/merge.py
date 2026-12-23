from uuid import UUID

from sqlalchemy.orm import Session

from app.imports.matching import choice_for_label, text_runs
from app.imports.models import AnswerEntry, ImportJob, MergeOperation
from app.imports.schemas import (MergeResolution, MergeResult, UndoFieldDiff, UndoPreview,
                                 UndoResolution)
from app.library.models import Choice, Question
from app.library.schemas import BankDetail
from app.library.service import (check_revision, fail, get_bank, get_in_bank, lock_bank, require,
                                 require_in_bank)


def normalized_resolutions(resolutions: list[MergeResolution], rows: dict) -> list[dict]:
    result = []
    seen = set()
    for resolution in resolutions:
        key = str(resolution.entry_id)
        if key in seen or key not in rows:
            fail(422, 'invalid_resolution', 'Entry IDs must be distinct and belong to the preview')
        seen.add(key)
        item = resolution.model_dump(mode='json')
        candidates = rows[key]['candidate_question_ids']
        if item['action'] == 'apply' and item['question_id'] is None and len(candidates) == 1:
            item['question_id'] = candidates[0]
        result.append(item)
    return sorted(result, key=lambda r: r['entry_id'])


def field_value(question: Question, field: str):
    value = getattr(question, field)
    return str(value) if isinstance(value, UUID) else value


def sync_missing_answer(question: Question) -> None:
    question.issues = [issue for issue in question.issues if issue['code'] != 'missing_answer']
    if question.correct_choice_id is None:
        question.issues = [*question.issues, {'code': 'missing_answer', 'message': 'Question has no answer',
                          'question_id': str(question.id), 'source_refs': []}]


def apply_merge(session: Session, preview_id: UUID, expected_revision: int,
                resolutions: list[MergeResolution], *, bank_id: UUID | None = None) -> MergeResult:
    if bank_id is None:
        bank_id = require(session, MergeOperation, preview_id).bank_id
    else:
        require_in_bank(session, MergeOperation, preview_id, bank_id)
    bank = lock_bank(session, bank_id)
    operation = require_in_bank(session, MergeOperation, preview_id, bank_id)
    rows = {r['entry_id']: r for r in operation.preview_rows}
    normalized = normalized_resolutions(resolutions, rows)
    if operation.state == 'applied':
        if operation.resolutions != normalized:
            fail(409, 'resolution_conflict', 'Preview was applied with different resolutions')
        return MergeResult(operation_id=operation.id, revision=operation.applied_revision)
    if operation.state != 'preview':
        fail(409, 'invalid_operation_state', 'Only previews can be applied')
    check_revision(bank.revision, expected_revision)
    check_revision(operation.preview_bank_revision, expected_revision)
    job = require_in_bank(session, ImportJob, operation.import_job_id, bank.id)
    changes = {}
    proposals = {}
    questions = {}
    references = {}
    for resolution in normalized:
        if resolution['action'] == 'skip':
            continue
        row = rows[resolution['entry_id']]
        target = resolution['question_id']
        if target is None or target not in row['candidate_question_ids']:
            fail(422, 'invalid_target', 'Select a question from the preview candidates')
        qid = UUID(target)
        if qid not in questions:
            questions[qid] = require_in_bank(session, Question, qid, bank.id)
        question = questions[qid]
        entry = require_in_bank(session, AnswerEntry, UUID(resolution['entry_id']), bank.id)
        if entry.document_id != job.document_id and entry.import_job_id != job.id:
            fail(409, 'invalid_entry', 'Answer entry no longer belongs to this import')
        answer = choice_for_label(session, qid, entry.choice_label)
        if entry.choice_label is not None and answer is None:
            fail(409, 'invalid_choice_label', 'Answer label does not identify a choice')
        if answer is None and not row['explanation']:
            fail(409, 'empty_entry', 'Entry has no answer or explanation')
        proposed = {}
        if answer is not None:
            proposed['correct_choice_id'] = str(answer)
        if row['explanation']:
            proposed['explanation'] = text_runs(row['explanation'])
        for field, after in proposed.items():
            key = (qid, field)
            if key in proposals and proposals[key] != after:
                fail(409, 'merge_conflict', 'Entries propose different values for the same field')
            proposals[key] = after
            before = field_value(question, field)
            if before == after:
                continue
            replace = resolution['replace_answer' if field == 'correct_choice_id' else 'replace_explanation']
            if before and not replace:
                fail(409, 'merge_conflict', f'Replacing {field} requires explicit resolution')
            changes[key] = {'question_id': str(qid), 'field': field, 'before': before, 'after': after}
        references.setdefault(qid, []).extend(entry.source_refs)
    # Validate the complete plan before changing any question, even for service callers.
    changed_ids = {qid for qid, field in changes}
    for (qid, field), change in changes.items():
        value = change['after']
        setattr(questions[qid], field, UUID(value) if field == 'correct_choice_id' and value else value)
    for qid in changed_ids:
        q = questions[qid]
        sync_missing_answer(q)
        q.source_refs = [*q.source_refs]
        for ref in references[qid]:
            if ref not in q.source_refs:
                q.source_refs = [*q.source_refs, ref]
        q.revision += 1
    bank.revision += 1
    operation.state = 'applied'
    operation.resolutions = normalized
    operation.changes = list(changes.values())
    operation.applied_revision = bank.revision
    session.flush()
    return MergeResult(operation_id=operation.id, revision=bank.revision)


def undo_items(session: Session, operation: MergeOperation) -> list[UndoFieldDiff]:
    items = []
    for change in operation.changes or []:
        question = get_in_bank(session, Question, UUID(change['question_id']), operation.bank_id)
        if question is None:
            fail(409, 'question_missing', 'A merged question no longer exists in this bank')
        current = field_value(question, change['field'])
        items.append(UndoFieldDiff(**change, current=current, conflict=current != change['after']))
    return items


def preview_undo(session: Session, operation_id: UUID, expected_revision: int) -> UndoPreview:
    operation = require(session, MergeOperation, operation_id)
    bank = lock_bank(session, operation.bank_id, expected_revision)
    operation = require(session, MergeOperation, operation_id)
    if operation.state != 'applied':
        fail(409, 'invalid_operation_state', 'Only applied merges can be undone')
    return UndoPreview(operation_id=operation.id, bank_revision=bank.revision, items=undo_items(session, operation))


def undo_merge(session: Session, operation_id: UUID, expected_revision: int,
               resolutions: list[UndoResolution]) -> BankDetail:
    preview = preview_undo(session, operation_id, expected_revision)
    operation = require(session, MergeOperation, operation_id)
    items = {(item.question_id, item.field): item for item in preview.items}
    decisions = {}
    for resolution in resolutions:
        key = (resolution.question_id, resolution.field)
        if key not in items or key in decisions:
            fail(422, 'invalid_resolution', 'Undo fields must be distinct and belong to the operation')
        decisions[key] = resolution.action
    restores = []
    for key, item in items.items():
        if item.conflict and key not in decisions:
            fail(409, 'undo_conflict', 'Changed fields require an explicit undo resolution')
        if decisions.get(key) == 'keep_current' or item.current == item.before:
            continue
        if item.field == 'correct_choice_id' and item.before is not None:
            choice = session.get(Choice, UUID(item.before))
            if choice is None or choice.question_id != item.question_id:
                fail(409, 'invalid_answer', 'The original answer choice no longer exists')
        restores.append(item)
    changed = {}
    for item in restores:
        if item.question_id not in changed:
            changed[item.question_id] = require_in_bank(session, Question, item.question_id, operation.bank_id)
        value = item.before
        setattr(changed[item.question_id], item.field,
                UUID(value) if item.field == 'correct_choice_id' and value else value)
    for q in changed.values():
        sync_missing_answer(q)
        q.revision += 1
    bank = lock_bank(session, operation.bank_id, expected_revision)
    bank.revision += 1
    operation.state = 'undone'
    operation.undone_revision = bank.revision
    session.flush()
    return get_bank(session, bank.id)
