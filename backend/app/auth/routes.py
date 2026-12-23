from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.orm import Session

from app.config import get_settings
from app.db import get_session
from . import service
from .dependencies import require_user
from .models import User
from .schemas import LoginRequest, RegisterRequest, UserView
from .security import SESSION_COOKIE

router = APIRouter(prefix='/api/v1/auth')
DB = Annotated[Session, Depends(get_session)]


def set_session_cookie(response: Response, token: str):
    settings = get_settings()
    response.set_cookie(SESSION_COOKIE, token, max_age=settings.session_ttl_days * 86400,
                        httponly=True, samesite='lax', path='/', secure=settings.cookie_secure)


@router.post('/register', response_model=UserView, status_code=201)
def register(body: RegisterRequest, response: Response, session: DB):
    user, token = service.register_user(session, body)
    set_session_cookie(response, token)
    return user


@router.post('/login', response_model=UserView)
def login(body: LoginRequest, response: Response, session: DB):
    user, token = service.login_user(session, body)
    set_session_cookie(response, token)
    return user


@router.post('/logout', status_code=204)
def logout(request: Request, session: DB):
    service.logout_session(session, request.cookies.get(SESSION_COOKIE))
    response = Response(status_code=204)
    response.delete_cookie(SESSION_COOKIE, path='/', httponly=True, samesite='lax', secure=get_settings().cookie_secure)
    return response


@router.get('/me', response_model=UserView)
def me(user: Annotated[User, Depends(require_user)]):
    return user
