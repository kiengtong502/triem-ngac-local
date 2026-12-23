from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends

from app.auth.dependencies import CurrentUser, get_optional_user, get_or_issue_taker_browser_id
from app.auth.models import User
from app.attempts.routes import _transaction
from app.attempts.schemas import AttemptSessionView
from app.library.routes import DB
from app.library.schemas import ErrorResponse
from . import service
from .schemas import (CreateShareLinkRequest, ToggleShareLinkRequest, ShareLinkView, SharedExamInfo,
                      StartSharedAttemptRequest, MyAttemptSummary)

router = APIRouter(prefix='/api/v1', responses={code: {'model': ErrorResponse} for code in (401, 403, 404, 409, 422)})
OptionalUser = Annotated[User | None, Depends(get_optional_user)]
BrowserId = Annotated[str, Depends(get_or_issue_taker_browser_id)]


@router.get('/exams/{id}/share-link', response_model=ShareLinkView | None)
def get_link(id: UUID, session: DB, user: CurrentUser):
    return _transaction(session, service.get_share_link, id, user.id)


@router.post('/exams/{id}/share-link', response_model=ShareLinkView)
def create_link(id: UUID, body: CreateShareLinkRequest, session: DB, user: CurrentUser):
    return _transaction(session, service.get_or_create_share_link, id, user.id, rotate=body.rotate)


@router.patch('/exams/{id}/share-link', response_model=ShareLinkView)
def toggle_link(id: UUID, body: ToggleShareLinkRequest, session: DB, user: CurrentUser):
    return _transaction(session, service.toggle_share_link, id, user.id, body.is_active)


@router.get('/shared/{token}', response_model=SharedExamInfo, response_model_exclude_unset=True)
def shared_info(token: str, session: DB, user: OptionalUser, browser_id: BrowserId):
    return _transaction(session, service.get_shared_exam_info, token, user, UUID(browser_id))


@router.post('/shared/{token}/attempts', response_model=AttemptSessionView)
def start_shared(token: str, session: DB, user: OptionalUser, browser_id: BrowserId,
                 body: StartSharedAttemptRequest | None = None):
    body = body or StartSharedAttemptRequest()
    return _transaction(session, service.start_shared_attempt, token, user, UUID(browser_id), body.taker_display_name,
                        restart_after_round=body.restart_after_round)


@router.get('/my/attempts', response_model=list[MyAttemptSummary])
def my_attempts(session: DB, user: CurrentUser):
    return _transaction(session, service.list_my_attempts, user.id)
