from uuid import UUID

from fastapi import APIRouter, Response

from app.auth.dependencies import CurrentUser
from app.library.service import require_owned_bank
from app.library.routes import DB, mutate
from app.library.schemas import ErrorResponse
from . import service
from .schemas import CreateExamRequest, ExamDetail, ExamSummary, ExamValidationReport, PublishExamRequest, UpdateExamRequest

router = APIRouter(prefix='/api/v1', responses={code: {'model': ErrorResponse} for code in (404, 409, 422)})


@router.get('/banks/{bank_id}/exams', response_model=list[ExamSummary])
def exams(bank_id: UUID, session: DB, user: CurrentUser):
    require_owned_bank(session, bank_id, user.id)
    return service.list_exams(session, bank_id, user_id=user.id)


@router.post('/banks/{bank_id}/exams', status_code=201, response_model=ExamDetail)
def create_exam(bank_id: UUID, body: CreateExamRequest, session: DB, user: CurrentUser):
    require_owned_bank(session, bank_id, user.id)
    return mutate(session, service.create_exam, bank_id, body)


@router.get('/exams/{id}', response_model=ExamDetail)
def exam(id: UUID, session: DB, user: CurrentUser):
    service.require_owned_exam(session, id, user.id)
    return service.get_exam(session, id, user_id=user.id)


@router.patch('/exams/{id}', response_model=ExamDetail)
def update_exam(id: UUID, body: UpdateExamRequest, session: DB, user: CurrentUser):
    service.require_owned_exam(session, id, user.id)
    return mutate(session, service.update_exam, id, body)


@router.delete('/exams/{id}', status_code=204, response_class=Response)
def delete_exam(id: UUID, session: DB, user: CurrentUser):
    service.require_owned_exam(session, id, user.id)
    mutate(session, service.delete_exam, id)
    return Response(status_code=204)


@router.post('/exams/{id}/validate', response_model=ExamValidationReport)
def validate_exam(id: UUID, session: DB, user: CurrentUser):
    service.require_owned_exam(session, id, user.id)
    return service.validate_exam(session, id)


@router.post('/exams/{id}/publish', response_model=ExamDetail)
def publish_exam(id: UUID, body: PublishExamRequest, session: DB, user: CurrentUser):
    service.require_owned_exam(session, id, user.id)
    return mutate(session, service.publish_exam, id, body.revision)
