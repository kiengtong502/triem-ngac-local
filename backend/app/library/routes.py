from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from sqlalchemy.orm import Session

from app.auth.dependencies import CurrentUser
from app.db import get_session
from app.imports.schemas import QuestionDraft
from . import service
from .models import Chapter, Question
from .preview import build_clean_preview
from .schemas import (BankDetail, BankSummary, CleanQuestion, CreateBank, CreateChapter, CreateQuestion,
                      ErrorResponse, QuestionPage, RestructureRequest, RestructureResult, SourcePageLinks,
                      UpdateBank, UpdateChapter, UpdateQuestion, MoveRequest, QuestionPosition)

router = APIRouter(prefix='/api/v1', responses={code: {'model': ErrorResponse} for code in (404, 409, 422)})
DB = Annotated[Session, Depends(get_session)]


def mutate(session: Session, operation, *args):
    try:
        result = operation(session, *args)
        session.commit()
        return result
    except Exception:
        session.rollback()
        raise


@router.get('/banks', response_model=list[BankSummary])
def banks(session: DB, user: CurrentUser):
    return service.list_banks(session, user.id)


@router.post('/banks', response_model=BankDetail)
def create_bank(body: CreateBank, session: DB, user: CurrentUser):
    return mutate(session, service.create_bank, body.title, user.id)


@router.get('/banks/{id}', response_model=BankDetail)
def bank(id: UUID, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    return service.get_bank(session, id)


@router.get('/banks/{id}/source-page-links', response_model=SourcePageLinks)
def source_page_links(id: UUID, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    return service.get_source_page_links(session, id)


@router.delete('/banks/{id}', status_code=204, response_class=Response)
def delete_bank(id: UUID, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    from app.imports.storage import delete_stored_uploads
    paths = mutate(session, service.delete_bank, id)
    delete_stored_uploads(paths)
    return Response(status_code=204)


@router.patch('/banks/{id}', response_model=BankDetail)
def update_bank(id: UUID, body: UpdateBank, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    return mutate(session, service.update_bank, id, body.revision, body.title)


@router.post('/banks/{id}/chapters', response_model=BankDetail)
def create_chapter(id: UUID, body: CreateChapter, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    return mutate(session, service.create_chapter, id, body.bank_revision, body.title, body.before_id, body.after_id)


@router.patch('/chapters/{id}', response_model=BankDetail)
def update_chapter(id: UUID, body: UpdateChapter, session: DB, user: CurrentUser):
    service.require_owned_resource(session, Chapter, id, user.id)
    return mutate(session, service.update_chapter, id, body.bank_revision, body.title, body.order)


@router.get('/banks/{id}/questions', response_model=QuestionPage)
def questions(id: UUID, session: DB, user: CurrentUser, chapter_id: UUID | None = None, issue_code: str | None = None,
              offset: Annotated[int, Query(ge=0)] = 0, limit: Annotated[int, Query(ge=1, le=100)] = 50):
    service.require_owned_bank(session, id, user.id)
    return service.list_questions(session, id, chapter_id, issue_code, offset, limit)


@router.get('/questions/{id}', response_model=QuestionDraft)
def question(id: UUID, session: DB, user: CurrentUser):
    bank_id = service.require_owned_resource(session, Question, id, user.id).bank_id
    return service.get_question(session, id, bank_id)


@router.get('/questions/{id}/position', response_model=QuestionPosition)
def question_position(id: UUID, session: DB, user: CurrentUser):
    bank_id = service.require_owned_resource(session, Question, id, user.id).bank_id
    return service.question_position(session, id, bank_id)


@router.post('/banks/{id}/questions', response_model=QuestionDraft)
def create_question(id: UUID, body: CreateQuestion, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    def operation(db):
        service.lock_bank(db, id, body.bank_revision)
        return service.save_question(db, id, body.question, None, body.before_id, body.after_id)
    return mutate(session, operation)


@router.delete('/questions/{id}', response_model=BankDetail)
def delete_question(id: UUID, session: DB, user: CurrentUser, bank_revision: Annotated[int, Query(ge=1)], revision: Annotated[int, Query(ge=1)]):
    service.require_owned_resource(session, Question, id, user.id)
    return mutate(session, service.delete_question, id, bank_revision, revision)


@router.delete('/chapters/{id}', response_model=BankDetail)
def delete_chapter(id: UUID, session: DB, user: CurrentUser, bank_revision: Annotated[int, Query(ge=1)],
                   action: Literal['empty_only', 'move_questions', 'delete_questions'] = 'empty_only', target_chapter_id: UUID | None = None):
    service.require_owned_resource(session, Chapter, id, user.id)
    return mutate(session, service.delete_chapter, id, bank_revision, action, target_chapter_id)


@router.post('/questions/{id}/move', response_model=BankDetail)
def move_question(id: UUID, body: MoveRequest, session: DB, user: CurrentUser):
    service.require_owned_resource(session, Question, id, user.id)
    return mutate(session, service.move_question, id, body.bank_revision, body.direction)


@router.post('/chapters/{id}/move', response_model=BankDetail)
def move_chapter(id: UUID, body: MoveRequest, session: DB, user: CurrentUser):
    service.require_owned_resource(session, Chapter, id, user.id)
    return mutate(session, service.move_chapter, id, body.bank_revision, body.direction)


@router.put('/questions/{id}', response_model=QuestionDraft)
def update_question(id: UUID, body: UpdateQuestion, session: DB, user: CurrentUser):
    bank_id = service.require_owned_resource(session, Question, id, user.id).bank_id
    def operation(db):
        if id != body.question.id:
            service.fail(422, 'invalid_question', 'Question ID must match the URL')
        return service.save_question(db, bank_id, body.question, body.revision)
    return mutate(session, operation)


@router.post('/banks/{id}/restructure', response_model=RestructureResult)
def restructure(id: UUID, body: RestructureRequest, session: DB, user: CurrentUser):
    service.require_owned_bank(session, id, user.id)
    def operation(db):
        bank = service.restructure(db, id, body.bank_revision, body.question_ids, body.source_block_ids, body.replacements)
        return RestructureResult(revision=bank.revision, question_ids=[q.id for q in body.replacements])
    return mutate(session, operation)


@router.get('/questions/{id}/preview', response_model=CleanQuestion)
def question_preview(id: UUID, session: DB, user: CurrentUser):
    bank_id = service.require_owned_resource(session, Question, id, user.id).bank_id
    return build_clean_preview(service.get_question(session, id, bank_id))
