from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session, joinedload

from app.db import acquire_write_lock, is_sqlite_session
from app.imports.schemas import ChapterDraft, ChoiceDraft, Issue, QuestionDraft
from .models import Bank, Chapter, Choice, Question
from .schemas import BankDetail, BankSummary, QuestionPage


def fail(status: int, code: str, message: str):
    raise HTTPException(status_code=status, detail={'code': code, 'message': message, 'details': None})


def require(session: Session, model, identifier):
    row = session.get(model, identifier, populate_existing=True)
    if row is None:
        fail(404, 'not_found', 'Resource not found')
    return row


def require_owned_bank(session: Session, bank_id: UUID, user_id: UUID) -> Bank:
    bank = require(session, Bank, bank_id)
    if bank.owner_id != user_id:
        fail(404, 'not_found', 'Resource not found')
    return bank


def require_owned_resource(session: Session, model, identifier, user_id: UUID):
    resource = require(session, model, identifier)
    require_owned_bank(session, resource.bank_id, user_id)
    return resource


def get_in_bank(session: Session, model, identifier: UUID, bank_id: UUID):
    return session.scalar(select(model).where(model.id == identifier, model.bank_id == bank_id)
                          .execution_options(populate_existing=True))


def require_in_bank(session: Session, model, identifier: UUID, bank_id: UUID):
    resource = get_in_bank(session, model, identifier, bank_id)
    if resource is None:
        fail(404, 'not_found', 'Resource not found')
    return resource


def check_revision(actual: int, expected: int):
    if actual != expected:
        fail(409, 'stale_revision', 'Dữ liệu đã thay đổi. Hãy tải lại trước khi chỉnh sửa.')


def lock_bank(session: Session, bank_id: UUID, expected: int | None = None) -> Bank:
    acquire_write_lock(session)
    bank = session.scalar(select(Bank).where(Bank.id == bank_id).with_for_update().execution_options(populate_existing=True))
    if bank is None:
        fail(404, 'not_found', 'Bank not found')
    if expected is not None:
        check_revision(bank.revision, expected)
    return bank


def get_bank(session: Session, bank_id: UUID) -> BankDetail:
    from app.imports.models import SourceDocument
    from app.imports.schemas import SourceDocumentSummary
    bank = require(session, Bank, bank_id)
    chapters = session.scalars(select(Chapter).where(Chapter.bank_id == bank_id).order_by(Chapter.order, Chapter.id)).all()
    array_len = func.json_array_length if is_sqlite_session(session) else func.jsonb_array_length
    count, issues = session.execute(select(func.count(Question.id), func.coalesce(func.sum(array_len(Question.issues)), 0)).where(Question.bank_id == bank_id)).one()
    chapter_counts = dict(
        session.execute(
            select(Question.chapter_id, func.count(Question.id))
            .where(Question.bank_id == bank_id)
            .group_by(Question.chapter_id)
        ).all()
    )
    return BankDetail(id=bank.id, title=bank.title, revision=bank.revision, question_count=count, issue_count=issues,
                      created_at=bank.created_at,
                      chapters=[
                          ChapterDraft(
                              id=c.id,
                              title=c.title,
                              order=c.order,
                              question_count=int(chapter_counts.get(c.id, 0)),
                          )
                          for c in chapters
                      ],
                      sources=[SourceDocumentSummary.model_validate(s, from_attributes=True) for s in
                               session.scalars(select(SourceDocument).where(SourceDocument.bank_id == bank_id)
                                               .order_by(SourceDocument.created_at, SourceDocument.id))])


def delete_bank(session: Session, bank_id: UUID) -> list[str]:
    from app.imports.models import SourceDocument
    from app.imports.storage import resolve_stored_path
    bank = lock_bank(session, bank_id)
    from .models import ImageAsset
    documents = session.scalars(select(SourceDocument).where(SourceDocument.bank_id == bank_id)).all()
    paths = [d.storage_relpath for d in documents]
    for document in documents:
        for staged in document.image_discovery.get('staged_paths', []):
            if not staged.startswith(f'images/{bank_id}/') or not staged.endswith('.png'):
                raise ValueError('Staged image must belong to this bank')
            paths.append(staged)
            paths.append(staged[:-4] + '.tmp')
    for asset in session.scalars(select(ImageAsset).where(ImageAsset.bank_id == bank_id)):
        if asset.storage_relpath != f'images/{bank_id}/{asset.id}.png':
            raise ValueError('Image path must belong to the deleted bank and asset')
        paths.append(asset.storage_relpath)
    # Reject invalid stored paths before committing an irreversible database deletion.
    from app.config import get_settings
    for path in paths:
        resolved = resolve_stored_path(path)
        if resolved.relative_to(get_settings().data_dir.resolve()).as_posix() != path:
            raise ValueError('Stored path must be canonical, without aliases or symlinks')
    # Historical document uploads can use a staging UUID directory rather than bank_id.
    if paths and session.scalar(select(SourceDocument.id).where(
            SourceDocument.bank_id != bank_id, SourceDocument.storage_relpath.in_(paths)).limit(1)):
        raise ValueError('Stored source path is also used by another bank')
    if paths and session.scalar(select(ImageAsset.id).where(
            ImageAsset.bank_id != bank_id, ImageAsset.storage_relpath.in_(paths)).limit(1)):
        raise ValueError('Stored path is an image belonging to another bank')
    session.delete(bank)
    session.flush()
    return paths


def import_question_group(session: Session, bank_id: UUID, chapters: list[ChapterDraft], questions: list[QuestionDraft]) -> int:
    """Caller commits the group and its job checkpoint in the same transaction."""
    bank = lock_bank(session, bank_id)
    imported = 0
    for chapter in chapters:
        if session.get(Chapter, chapter.id) is None:
            last = session.scalar(select(func.max(Chapter.order)).where(Chapter.bank_id == bank_id))
            session.add(Chapter(id=chapter.id, bank_id=bank_id, title=chapter.title,
                                order=0 if last is None else last + 1))
            session.flush()
    for draft in questions:
        if session.get(Question, draft.id) is None:
            write_question(session, bank_id, validate_draft(session, bank_id, draft, None), None)
            imported += 1
    if imported:
        bank.revision += 1
    session.flush()
    return imported


def list_banks(session: Session, owner_id: UUID) -> list[BankSummary]:
    return [BankSummary.model_validate(get_bank(session, bank_id).model_dump()) for bank_id in session.scalars(select(Bank.id).where(Bank.owner_id == owner_id).order_by(Bank.id))]


def create_bank(session: Session, title: str, owner_id: UUID) -> BankDetail:
    bank = Bank(title=title, owner_id=owner_id)
    session.add(bank)
    session.flush()
    lock_bank(session, bank.id)
    return get_bank(session, bank.id)


def update_bank(session: Session, bank_id: UUID, revision: int, title: str) -> BankDetail:
    bank = lock_bank(session, bank_id, revision)
    bank.title = title
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def ordered_chapters(session: Session, bank_id: UUID):
    return list(session.scalars(select(Chapter).where(Chapter.bank_id == bank_id).order_by(Chapter.order, Chapter.id)))


def ordered_questions(session: Session, chapter_id: UUID):
    return list(session.scalars(select(Question).where(Question.chapter_id == chapter_id).order_by(Question.order, Question.id)))


def normalize(rows):
    # Order-only changes do not invalidate content drafts; the bank revision protects structure.
    for order, row in enumerate(rows):
        row.order = order


def insert_position(rows, item, before_id=None, after_id=None):
    if before_id is not None and after_id is not None:
        fail(422, 'invalid_anchor', 'Chỉ chọn chèn trước hoặc sau một mục.')
    anchor = before_id if before_id is not None else after_id
    position = len(rows)
    if anchor is not None:
        position = next((i for i, row in enumerate(rows) if row.id == anchor), -1)
        if position < 0:
            fail(422, 'invalid_anchor', 'Mục neo không thuộc chương hoặc kho này.')
        if after_id is not None:
            position += 1
    rows.insert(position, item)
    normalize(rows)


def create_chapter(session: Session, bank_id: UUID, revision: int, title: str, before_id=None, after_id=None) -> BankDetail:
    bank = lock_bank(session, bank_id, revision)
    rows = ordered_chapters(session, bank_id)
    chapter = Chapter(id=uuid4(), bank_id=bank_id, title=title, order=len(rows))
    insert_position(rows, chapter, before_id, after_id)
    session.add(chapter)
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def update_chapter(session: Session, chapter_id: UUID, revision: int, title: str, order: int) -> BankDetail:
    bank_id = require(session, Chapter, chapter_id).bank_id
    bank = lock_bank(session, bank_id, revision)
    chapter = require(session, Chapter, chapter_id)
    chapter.title = title
    rows = [row for row in ordered_chapters(session, bank_id) if row.id != chapter_id]
    rows.insert(max(0, min(order, len(rows))), chapter)
    normalize(rows)
    chapter.revision += 1
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def load_questions(session: Session, query):
    # Keep question fields and choices in one statement's snapshot at READ COMMITTED.
    query = query.options(joinedload(Question.choices)).execution_options(populate_existing=True)
    return session.scalars(query).unique()


def _bank_positions_subquery(bank_id: UUID):
    """Compute 1-based position of every question in the bank before filters or pagination."""
    return (
        select(
            Question.id.label('question_id'),
            func.row_number()
            .over(order_by=(Chapter.order, Chapter.id, Question.order, Question.id))
            .label('bank_position'),
        )
        .join(Chapter, Question.chapter_id == Chapter.id)
        .where(Question.bank_id == bank_id)
        .subquery()
    )


def question_draft(q: Question, bank_position: int | None = None) -> QuestionDraft:
    return QuestionDraft(id=q.id, chapter_id=q.chapter_id, source_number=q.source_number, bank_position=bank_position,
                         stem=q.stem, stem_images=q.stem_images or [],
                         choices=[ChoiceDraft(id=c.id, content=c.content, images=c.images or [], source_refs=c.source_refs) for c in q.choices],
                         correct_choice_id=q.correct_choice_id, explanation=q.explanation, source_refs=q.source_refs,
                         answer_evidence=q.answer_evidence, issues=q.issues, revision=q.revision,
                         choice_format_decisions=q.choice_format_decisions)


def get_question(session: Session, question_id: UUID, bank_id: UUID) -> QuestionDraft:
    positions = _bank_positions_subquery(bank_id)
    query = (
        select(Question, positions.c.bank_position)
        .join(positions, Question.id == positions.c.question_id)
        .where(Question.id == question_id, Question.bank_id == bank_id)
        .options(joinedload(Question.choices))
        .execution_options(populate_existing=True)
    )
    row = session.execute(query).unique().one_or_none()
    if row is None:
        fail(404, 'not_found', 'Resource not found')
    question, bank_position = row
    return question_draft(question, bank_position=bank_position)


def list_questions(session: Session, bank_id: UUID, chapter_id: UUID | None, issue_code: str | None, offset: int, limit: int) -> QuestionPage:
    require(session, Bank, bank_id)
    positions = _bank_positions_subquery(bank_id)
    query = (
        select(Question, positions.c.bank_position)
        .join(Chapter, Question.chapter_id == Chapter.id)
        .join(positions, Question.id == positions.c.question_id)
        .where(Question.bank_id == bank_id)
    )
    if chapter_id is not None:
        query = query.where(Question.chapter_id == chapter_id)
    if issue_code is not None:
        if is_sqlite_session(session):
            query = query.where(
                text("EXISTS (SELECT 1 FROM json_each(questions.issues) WHERE json_extract(value, '$.code') = :issue_code)")
                .bindparams(issue_code=issue_code)
            )
        else:
            query = query.where(
                text("EXISTS (SELECT 1 FROM json_array_elements(questions.issues::json) AS elem WHERE elem->>'code' = :issue_code)")
                .bindparams(issue_code=issue_code)
            )
    total = session.scalar(select(func.count()).select_from(query.with_only_columns(Question.id).subquery()))
    page = (
        query.order_by(Chapter.order, Chapter.id, Question.order, Question.id)
        .offset(offset)
        .limit(limit)
        .options(joinedload(Question.choices))
        .execution_options(populate_existing=True)
    )
    rows = session.execute(page).unique().all()
    return QuestionPage(items=[question_draft(q, bank_position=pos) for q, pos in rows], total=total)


def validate_draft(session: Session, bank_id: UUID, draft: QuestionDraft, old: Question | None, replacing: set[UUID] | None = None, *, images_checked=False) -> QuestionDraft:
    if not images_checked:
        from .image_assets import validate_image_refs
        validate_image_refs(session, bank_id, [draft])
    if get_in_bank(session, Chapter, draft.chapter_id, bank_id) is None:
        fail(422, 'invalid_chapter', 'Chapter is not in this bank')
    choice_ids = [c.id for c in draft.choices]
    if len(choice_ids) != len(set(choice_ids)):
        fail(422, 'duplicate_choice', 'Choice IDs must be distinct')
    for choice in session.scalars(select(Choice).where(Choice.id.in_(choice_ids))):
        if choice.question_id != draft.id and choice.question_id not in (replacing or set()):
            fail(422, 'invalid_choice', 'Choice belongs to another question')
    if any(key not in {str(cid) for cid in choice_ids} or value not in
           ('strip_answer_marks', 'keep_semantic') for key, value in draft.choice_format_decisions.items()):
        fail(422, 'invalid_format_decision', 'Format decisions must refer to current choices and valid actions')
    answer = draft.correct_choice_id
    if answer is not None and answer not in choice_ids:
        if old is not None and old.correct_choice_id == answer:
            answer = None
        else:
            fail(422, 'invalid_answer', 'Answer must belong to the question choices')
    issues = [i for i in draft.issues if i.code != 'missing_answer']
    if answer is None:
        issues.append(Issue(code='missing_answer', message='Question has no answer', question_id=draft.id))
    return draft.model_copy(update={'correct_choice_id': answer, 'issues': issues})


def write_question(session: Session, bank_id: UUID, draft: QuestionDraft, old: Question | None) -> None:
    data = draft.model_dump(mode='json')
    if old is None:
        last = session.scalar(select(func.max(Question.order)).where(Question.chapter_id == draft.chapter_id))
        old = Question(id=draft.id, bank_id=bank_id, revision=1, order=0 if last is None else last + 1)
        session.add(old)
    else:
        old.revision += 1
    old.chapter_id = draft.chapter_id
    old.correct_choice_id = draft.correct_choice_id
    for field in ('source_number', 'stem', 'stem_images', 'explanation', 'source_refs', 'answer_evidence', 'issues', 'choice_format_decisions'):
        setattr(old, field, data[field])
    session.flush()
    existing = {c.id: c for c in session.scalars(select(Choice).where(Choice.question_id == draft.id))}
    for cid, choice in existing.items():
        if cid not in {c.id for c in draft.choices}:
            session.delete(choice)
    for order, choice in enumerate(draft.choices):
        row = existing.get(choice.id)
        if row is None:
            row = Choice(id=choice.id, question_id=draft.id, revision=1)
            session.add(row)
        else:
            row.revision += 1
        row.order = order
        row.images = data['choices'][order]['images']
        row.content = data['choices'][order]['content']
        row.source_refs = data['choices'][order]['source_refs']
    session.flush()


def save_question(session: Session, bank_id: UUID, draft: QuestionDraft, expected_revision: int | None, before_id=None, after_id=None) -> QuestionDraft:
    bank = lock_bank(session, bank_id)
    if expected_revision is None:
        old = None
        # The draft supplies a new primary key on creation. Check uniqueness before writing.
        if session.scalar(select(Question.id).where(Question.id == draft.id)) is not None:
            fail(409, 'question_exists', 'Question ID already exists')
    else:
        old = require_in_bank(session, Question, draft.id, bank_id)
        check_revision(old.revision, expected_revision)
    validated = validate_draft(session, bank_id, draft, old)
    previous_chapter = old.chapter_id if old is not None else None
    destination = ordered_questions(session, draft.chapter_id) if old is None or previous_chapter != draft.chapter_id else []
    write_question(session, bank_id, validated, old)
    if old is None:
        insert_position(destination, session.get(Question, draft.id), before_id, after_id)
    elif previous_chapter != draft.chapter_id:
        destination.append(old)
        normalize(destination)
        normalize(ordered_questions(session, previous_chapter))
    bank.revision += 1
    session.flush()
    return get_question(session, draft.id, bank_id)


def move_row(rows, identifier, direction):
    position = next(i for i, row in enumerate(rows) if row.id == identifier)
    neighbor = position + (-1 if direction == 'up' else 1)
    if 0 <= neighbor < len(rows):
        rows[position], rows[neighbor] = rows[neighbor], rows[position]
    normalize(rows)


def question_position(session: Session, question_id: UUID, bank_id: UUID):
    question = require_in_bank(session, Question, question_id, bank_id)
    ids = list(session.scalars(select(Question.id).where(Question.chapter_id == question.chapter_id,
                    Question.bank_id == bank_id).order_by(Question.order, Question.id)))
    index = ids.index(question_id)
    return {'index': index, 'total': len(ids), 'previous_id': ids[index-1] if index else None,
            'next_id': ids[index+1] if index+1 < len(ids) else None}


def move_question(session: Session, question_id: UUID, revision: int, direction: str) -> BankDetail:
    bank_id = require(session, Question, question_id).bank_id
    bank = lock_bank(session, bank_id, revision)
    question = require_in_bank(session, Question, question_id, bank_id)
    move_row(ordered_questions(session, question.chapter_id), question_id, direction)
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def move_chapter(session: Session, chapter_id: UUID, revision: int, direction: str) -> BankDetail:
    bank_id = require(session, Chapter, chapter_id).bank_id
    bank = lock_bank(session, bank_id, revision)
    require_in_bank(session, Chapter, chapter_id, bank_id)
    move_row(ordered_chapters(session, bank_id), chapter_id, direction)
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def delete_question(session: Session, question_id: UUID, bank_revision: int, revision: int) -> BankDetail:
    bank_id = require(session, Question, question_id).bank_id
    bank = lock_bank(session, bank_id, bank_revision)
    question = require_in_bank(session, Question, question_id, bank_id)
    check_revision(question.revision, revision)
    chapter_id = question.chapter_id
    session.delete(question)
    session.flush()
    normalize(ordered_questions(session, chapter_id))
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def delete_chapter(session: Session, chapter_id: UUID, revision: int, action: str, target_chapter_id=None) -> BankDetail:
    bank_id = require(session, Chapter, chapter_id).bank_id
    bank = lock_bank(session, bank_id, revision)
    chapter = require_in_bank(session, Chapter, chapter_id, bank_id)
    questions = ordered_questions(session, chapter_id)
    if action == 'empty_only' and questions:
        fail(422, 'chapter_not_empty', 'Chương có câu hỏi. Hãy chọn chuyển câu hoặc xóa kèm câu.')
    if action == 'move_questions':
        target = get_in_bank(session, Chapter, target_chapter_id, bank_id) if target_chapter_id else None
        if target is None or target.id == chapter_id:
            fail(422, 'invalid_chapter', 'Chọn một chương khác trong cùng kho để chuyển câu.')
        destination = ordered_questions(session, target.id)
        for question in questions:
            question.chapter_id = target.id
            question.revision += 1
        normalize(destination + questions)
    elif action == 'delete_questions':
        for question in questions:
            session.delete(question)
    elif action != 'empty_only':
        fail(422, 'invalid_action', 'Thao tác xóa chương không hợp lệ.')
    session.flush()
    session.delete(chapter)
    session.flush()
    normalize(ordered_chapters(session, bank_id))
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)


def source_units(value) -> set[tuple]:
    """Compare references per block so splitting a multi-block ref is allowed."""
    units = set()
    if isinstance(value, dict):
        if 'document_id' in value and 'block_ids' in value:
            for block in value['block_ids'] or [None]:
                units.add((value['document_id'], block, value.get('page'), tuple(value['bbox']) if value.get('bbox') else None))
        else:
            for child in value.values():
                units.update(source_units(child))
    elif isinstance(value, list):
        for child in value:
            units.update(source_units(child))
    return units


def restructure(session: Session, bank_id: UUID, expected_revision: int, question_ids: list[UUID], source_block_ids: list[str], replacements: list[QuestionDraft]) -> BankDetail:
    bank = lock_bank(session, bank_id, expected_revision)
    if len(question_ids) != len(set(question_ids)) or len(replacements) != len({q.id for q in replacements}):
        fail(422, 'duplicate_question', 'Question IDs must be distinct')
    originals = {qid: require_in_bank(session, Question, qid, bank_id) for qid in question_ids}
    replacing = set(originals)
    from .image_assets import validate_image_refs
    validate_image_refs(session, bank_id, replacements)
    validated = []
    all_choices = []
    for draft in replacements:
        existing = originals.get(draft.id)
        if existing is None and session.scalar(select(Question.id).where(Question.id == draft.id)) is not None:
            fail(422, 'invalid_question', 'Replacement ID already exists')
        validated.append(validate_draft(session, bank_id, draft, existing, replacing, images_checked=True))
        all_choices.extend(c.id for c in draft.choices)
    if len(all_choices) != len(set(all_choices)):
        fail(422, 'duplicate_choice', 'Replacements cannot share choice IDs')
    before = source_units([get_question(session, qid, bank_id).model_dump(mode='json') for qid in originals])
    after = source_units([q.model_dump(mode='json') for q in validated])
    if not before.issubset(after) or not set(source_block_ids).issubset({unit[1] for unit in after}):
        fail(422, 'source_loss', 'Restructure must preserve original source references')
    chapter_orders = {}
    for chapter_id in {q.chapter_id for q in originals.values()} | {q.chapter_id for q in validated}:
        rows = list(session.scalars(select(Question).where(Question.chapter_id == chapter_id).order_by(Question.order, Question.id)))
        anchor = next((i for i, q in enumerate(rows) if q.id in replacing), len(rows))
        remaining = [q.id for q in rows if q.id not in replacing]
        chapter_orders[chapter_id] = remaining[:anchor] + [q.id for q in validated if q.chapter_id == chapter_id] + remaining[anchor:]
    revisions = {qid: q.revision for qid, q in originals.items()}
    for q in originals.values():
        session.delete(q)
    session.flush()
    for draft in validated:
        write_question(session, bank_id, draft, None)
        if draft.id in revisions:
            session.get(Question, draft.id).revision = revisions[draft.id] + 1
    for ids in chapter_orders.values():
        for order, qid in enumerate(ids):
            session.get(Question, qid).order = order
    bank.revision += 1
    session.flush()
    return get_bank(session, bank_id)
