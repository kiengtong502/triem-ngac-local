from typing import Annotated
from uuid import uuid4

from fastapi import Depends, Request, Response
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_session
from app.library.service import fail
from .models import User
from .security import SESSION_COOKIE, TAKER_COOKIE, sign_taker_cookie, verify_taker_cookie
from .service import get_or_create_local_user, get_user_by_session_token


def get_optional_user(request: Request, session: Annotated[Session, Depends(get_session)]) -> User | None:
    if get_settings().auth_mode == 'local':
        return get_or_create_local_user(session)
    return get_user_by_session_token(session, request.cookies.get(SESSION_COOKIE))


def require_user(user: Annotated[User | None, Depends(get_optional_user)]) -> User:
    if user is None:
        fail(401, 'unauthenticated', 'Login required')
    return user


CurrentUser = Annotated[User, Depends(require_user)]


def get_or_issue_taker_browser_id(request: Request, response: Response) -> str:
    taker_id = verify_taker_cookie(request.cookies.get(TAKER_COOKIE, ''))
    if taker_id is None:
        taker_id = str(uuid4())
        response.set_cookie(TAKER_COOKIE, sign_taker_cookie(taker_id), max_age=90 * 86400,
                            httponly=True, samesite='lax', path='/', secure=get_settings().cookie_secure)
    return taker_id
