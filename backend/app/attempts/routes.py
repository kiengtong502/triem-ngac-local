import re
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Request

from app.auth.dependencies import CurrentUser, get_optional_user
from app.auth.models import User
from app.auth.security import TAKER_COOKIE, verify_taker_cookie
from app.exams.service import require_owned_exam
from app.library.routes import DB
from app.library.schemas import ErrorResponse
from . import service
from .schemas import (AttemptItemView, AttemptResultView, AttemptSessionView, AttemptSummary,
                      SaveAnswerRequest, StartAttemptRequest, NonRepeatingProgress)

router = APIRouter(prefix='/api/v1', responses={code: {'model': ErrorResponse} for code in (401, 403, 404, 409, 422)})
OptionalUser = Annotated[User | None, Depends(get_optional_user)]


def _transaction(session, operation, *args, **kwargs):
    try:
        result = operation(session, *args, **kwargs)
        session.commit()
        return result
    except service.FinalizedConflict:
        # A late write must fail without rolling back the server's automatic submission.
        session.commit()
        raise
    except Exception:
        session.rollback()
        raise


def _attempt_transaction(session, request, user, operation, attempt_id, *args, owner_only=False, **kwargs):
    browser_id = verify_taker_cookie(request.cookies.get(TAKER_COOKIE, ''))

    def authorized(db):
        service.require_attempt_access(db, attempt_id, user.id if user else None,
                                       UUID(browser_id) if browser_id else None, owner_only=owner_only)
        return operation(db, attempt_id, *args, **kwargs)

    return _transaction(session, authorized)


@router.post('/exams/{id}/attempts', response_model=AttemptSessionView)
def start_attempt(id: UUID, session: DB, user: CurrentUser, body: StartAttemptRequest | None = None):
    require_owned_exam(session, id, user.id)
    return _transaction(session, service.start_or_resume_attempt, id, user_id=user.id,
                        restart_after_round=body.restart_after_round if body else None)


@router.get('/exams/{id}/draw-progress', response_model=NonRepeatingProgress | None)
def get_draw_progress(id: UUID, session: DB, user: CurrentUser):
    require_owned_exam(session, id, user.id)
    return service.get_draw_progress(session, id, user.id)


@router.get('/exams/{id}/attempts', response_model=list[AttemptSummary])
def list_attempts(id: UUID, session: DB, user: CurrentUser):
    return _transaction(session, service.list_exam_attempts, id, owner_id=user.id)


@router.get('/attempts/{id}', response_model=AttemptSessionView)
def get_attempt(id: UUID, request: Request, session: DB, user: OptionalUser):
    return _attempt_transaction(session, request, user, service.get_attempt_session, id)


@router.put('/attempts/{id}/answers/{item_id}', response_model=AttemptItemView)
def save_answer(id: UUID, item_id: UUID, body: SaveAnswerRequest, request: Request, session: DB, user: OptionalUser):
    return _attempt_transaction(session, request, user, service.save_answer, id, item_id, body.selected_choice_id)


@router.post('/attempts/{id}/items/{item_id}/check', response_model=AttemptItemView)
def check_item(id: UUID, item_id: UUID, request: Request, session: DB, user: OptionalUser):
    return _attempt_transaction(session, request, user, service.check_practice_item, id, item_id)


@router.post('/attempts/{id}/submit', response_model=AttemptResultView)
def submit_attempt(id: UUID, request: Request, session: DB, user: OptionalUser):
    browser_id = verify_taker_cookie(request.cookies.get(TAKER_COOKIE, ''))
    return _attempt_transaction(
        session, request, user, service.submit_attempt, id,
        user_id=user.id if user else None,
        browser_id=UUID(browser_id) if browser_id else None,
    )


@router.get('/attempts/{id}/result', response_model=AttemptResultView)
def get_result(id: UUID, request: Request, session: DB, user: OptionalUser):
    browser_id = verify_taker_cookie(request.cookies.get(TAKER_COOKIE, ''))
    return _attempt_transaction(
        session, request, user, service.get_attempt_result, id,
        user_id=user.id if user else None,
        browser_id=UUID(browser_id) if browser_id else None,
    )


@router.get('/attempts/{id}/creator-result', response_model=AttemptResultView)
def get_creator_result(id: UUID, request: Request, session: DB, user: OptionalUser):
    return _attempt_transaction(session, request, user, service.get_attempt_result, id,
                                owner_only=True, creator_view=True)


@router.post('/attempts/{id}/retry-wrong', response_model=AttemptSessionView)
def retry_wrong(id: UUID, request: Request, session: DB, user: OptionalUser):
    browser_id = verify_taker_cookie(request.cookies.get(TAKER_COOKIE, ''))
    return _attempt_transaction(
        session, request, user, service.retry_wrong_attempt, id,
        user_id=user.id if user else None,
        browser_id=UUID(browser_id) if browser_id else None,
    )


INLINE_IMAGE_TOKEN_RE = re.compile(r'\[\[img:([A-Za-z0-9_-]+)(?:\|\d+)?\]\]')


@router.get('/attempts/{id}/items/{item_id}/images/{asset_id}')
def get_item_image(id: UUID, item_id: UUID, asset_id: UUID, request: Request, session: DB, user: OptionalUser):
    from app.exams.models import Exam
    from app.library.models import ImageAsset
    from app.library.image_assets import image_response

    def read(db, attempt_id):
        item = service._require_item(db, attempt_id, item_id)
        attempt = service.require(db, service.Attempt, attempt_id)
        refs = [*(item.stem_images or []), *(r for c in item.choices for r in (c.get('images') or []))]
        allowed_ids = {r['asset_id'] for r in refs}
        if item.explanation and (attempt.state != 'in_progress' or item.checked_at is not None):
            exp_text = ''.join(r.get('text', '') for r in item.explanation if isinstance(r, dict))
            allowed_ids.update(INLINE_IMAGE_TOKEN_RE.findall(exp_text))
        if str(asset_id) not in allowed_ids:
            service.fail(404, 'not_found', 'Image not found')
        asset = service.require(db, ImageAsset, asset_id)
        if asset.bank_id != service.require(db, Exam, attempt.exam_id).bank_id:
            service.fail(404, 'not_found', 'Image not found')
        return image_response(asset)

    return _attempt_transaction(session, request, user, read, id)
